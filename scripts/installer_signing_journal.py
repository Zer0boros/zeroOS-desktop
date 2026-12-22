"""S9 offline signing receipt. Stage evidence digests refer to independently verified inventories."""
from dataclasses import asdict, dataclass
import hashlib
import json
import re
import uuid

from installer_signing_receipt import ReceiptStore, _encoded
from installer_submission_resume import resume_submission


_STAGE = {'x2-probe': 2, 'controller-app-zip': 4, 'viewer-app-zip': 4,
          'outer-app-zip': 7, 'signed-image': 8}
_LOCKS = ('engineLock', 'productLock', 'toolchain', 'rolePolicy')


def _require(condition):
    if not condition:
        raise ValueError('Signing receipt does not match the verified release stage.')


def _pin(value):
    _require(type(value) is str and re.fullmatch('[a-f0-9]{64}', value))


def _identifier(value):
    _require(type(value) is str and str(uuid.UUID(value)) == value)


def _advance(state, event, context):
    _require(type(event) is list and event and type(event[0]) is str)
    kind = event[0]
    stage = state['completed'] + 1
    roles = state['roles']
    if kind == 'complete':
        _require(len(event) == 5)
        _, number, previous, output, evidence = event
        _require(type(number) is int and number == stage and stage <= 8)
        _require(previous == state['output'])
        _pin(output)
        _pin(evidence)
        for role in context['submissions']:
            if _STAGE[role] == stage:
                _require(role in roles and roles[role]['status'] == 'validated')
        if stage == 7 and 'outer-app-zip' in context['submissions']:
            _require(output == roles['outer-app-zip']['final'])
        if stage == 8 and context['line'] == 'official':
            _require(output == roles['signed-image']['final'])
        state.update(completed=number, output=output)
        return
    lengths = {'pending': 3, 'bound': 4, 'result': 6, 'staple': 4}
    if kind == 'pending' and len(event) == 4:
        _require(type(event[1]) is str)
        field, pattern = {'signed-image': ('unsignedSHA256', '[a-f0-9]{64}'),
                          'outer-app-zip': ('carrierCDHash', '[a-f0-9]{40}')}.get(event[1], ('', ''))
        _require(field and type(event[3]) is str and re.fullmatch(pattern, event[3]))
        state[field] = event[3]
    else:
        _require(len(event) == lengths.get(kind))
    role, submitted = event[1:3]
    _require(type(role) is str and role in context['submissions'] and _STAGE[role] == stage)
    _pin(submitted)
    record = roles.get(role)
    if kind == 'pending':
        _require(record is None)
        roles[role] = dict(version=1, artifact=role, sha256=submitted, status='pending', submissionID=None)
        return
    _require(record is not None and record['sha256'] == submitted)
    if kind == 'bound':
        _require(record['status'] == 'pending' and record['submissionID'] is None)
        _identifier(event[3])
        _require(all(r['submissionID'] != event[3] for r in roles.values()))
        record['submissionID'] = event[3]
    elif kind == 'result':
        identifier, result, log = event[3:]
        _identifier(identifier)
        _require(record['status'] == 'pending' and record['submissionID'] == identifier)
        _require(result in ('accepted', 'rejected'))
        _pin(log)
        record.update(status=result, log=log)
    else:
        _require(record['status'] == 'accepted')
        proof = event[3]
        _require(type(proof) is dict and set(proof) == set(StapleObservation.__dataclass_fields__))
        _check_staple(StapleObservation(**proof), role, record['submissionID'], submitted)
        record.update(status='validated', final=proof['final'], ticket=proof['ticket'])


@dataclass(frozen=True)
class StapleObservation:
    artifact: str
    submission_id: str
    submitted: str
    final: str
    ticket: str
    payload_before: str
    payload_after: str


def _check_staple(proof, role, submission_id, submitted):
    _require(type(proof) is StapleObservation and proof.artifact == role
             and proof.submission_id == submission_id and proof.submitted == submitted)
    _identifier(proof.submission_id)
    for pin in (proof.submitted, proof.final, proof.ticket, proof.payload_before, proof.payload_after):
        _pin(pin)
    _require(proof.payload_before == proof.payload_after)


class Journal:
    def __init__(self, store, context, *, observe_staple=None):
        # The release command supplies an independent observer over the held
        # submitted bytes, final bytes and validated ticket. No default can attest.
        self._observe_staple = observe_staple
        _require(type(context) is dict and set(context) == {
            'version', 'source', 'commandVersion', 'line', 'submissions', *_LOCKS})
        _require(type(context['version']) is int and context['version'] == 1)
        _require(type(context['commandVersion']) is int and context['commandVersion'] > 0)
        _require(type(context['source']) is str and re.fullmatch('[a-f0-9]{40}', context['source']))
        for key in _LOCKS:
            _pin(context[key])
        roles = context['submissions']
        _require(type(roles) is list and all(type(role) is str and role in _STAGE for role in roles))
        _require(len(set(roles)) == len(roles))
        _require((context['line'] == 'official' and 'signed-image' in roles)
                 or (context['line'] == 'self' and not roles))
        self.store = store
        self._context = _encoded(context)
        self.context_pin = hashlib.sha256(self._context).hexdigest()

    def create(self):
        return self.store.publish(None, dict(context=json.loads(self._context), events=[]))

    def _loaded(self):
        current = self.store.read()
        _require(current is not None)
        revision, body = current
        _require(set(body) == {'context', 'events'} and _encoded(body['context']) == self._context)
        _require(type(body['events']) is list and len(body['events']) <= 28)
        state = dict(completed=0, output=self.context_pin, roles={})
        for event in body['events']:
            _advance(state, event, body['context'])
        return revision, body, state

    def state(self):
        return self._loaded()[2]

    def _append(self, event):
        revision, body, state = self._loaded()
        _advance(state, event, body['context'])
        body['events'].append(event)
        return self.store.publish(revision, body)

    def complete(self, stage, predecessor, output, evidence):
        return self._append(['complete', stage, predecessor, output, evidence])

    def pending(self, role, source, *, observed=None):
        # The release command retains custody of these exact bytes through submission.
        source.seek(0)
        measured = hashlib.file_digest(source, 'sha256').hexdigest() if hasattr(hashlib, 'file_digest') else None
        if measured is None:
            digest = hashlib.sha256()
            for chunk in iter(lambda: source.read(1024 * 1024), b''):
                digest.update(chunk)
            measured = digest.hexdigest()
        source.seek(0)
        event = ['pending', role, measured]
        if observed is not None:
            event.append(observed)
        return self._append(event)

    def resume(self, role, source):
        record = self.state()['roles'].get(role)
        return resume_submission(record, role, source)

    def bind(self, role, submitted, identifier):
        return self._append(['bound', role, submitted, identifier])

    def result(self, role, submitted, identifier, status, log):
        return self._append(['result', role, submitted, identifier, status, log])

    def staple(self, role, submitted, final=None, ticket=None):
        record = self.state()['roles'].get(role)
        _require(record is not None and record['status'] == 'accepted' and self._observe_staple is not None)
        proof = self._observe_staple(role, record['submissionID'])
        _check_staple(proof, role, record['submissionID'], submitted)
        if role != 'outer-app-zip' or (final, ticket) != (None, None):
            _require(proof.final == final and proof.ticket == ticket)
        return self._append(['staple', role, submitted, asdict(proof)])
