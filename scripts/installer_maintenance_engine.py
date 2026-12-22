"""Journaled cutover sequencing, shared by the installed and disposable owners."""
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
import fcntl
from hashlib import sha256
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import stat
import time

from installer_transaction import _sync
from installer_checkpoint_set import WITNESS_WARNINGS, WitnessRefusal, observe_witness, verify_witness
from installer_fixture_scope import maintenance_test_root


from installer_update_progress import UpdateCancelled


TX = re.compile(r'[0-9a-f]{32}\Z')
SHA = re.compile(r'[0-9a-f]{64}\Z')
FORWARD = (
    'approved', 'space-checked', 'stopping', 'old-stopped', 'quiet-verified', 'checkpoint-pending',
    'checkpointed', 'apps-swapping', 'apps-swapped', 'migrated', 'maintenance-armed',
    'maintenance-entered', 'checks-passed', 'doors-opening', 'doors-open', 'committed',
)
CANCELLABLE_STAGES = FORWARD[1:FORWARD.index('doors-opening')+1]
REVERSE = ('rollback-started', 'data-restored', 'apps-restored', 'old-verified', 'rolled-back')
TERMINAL = ('aborted', 'rolled-back', 'committed')
PREVIOUS_START_WARNINGS = ('previous-startup-unavailable','previous-startup-timeout')
CUTOVER_WARNINGS = WITNESS_WARNINGS + PREVIOUS_START_WARNINGS
REASONS = ('space', 'stop', 'quiet', 'checkpoint', 'publication', 'migration', 'start',
           'attestation', 'doors', 'activation', 'handoff', 'interrupted', 'recovery')
MARKER = '.zeroos-maintenance-pending'
MAX_RECORD = 65536
# The 205 apps-only Update (gate 2026-12-06): no checkpoint, migration or data restore stages.
APPS_ONLY_FORWARD = (
    'approved', 'space-checked', 'stopping', 'old-stopped', 'quiet-verified', 'runtime-placing', 'runtime-placed',
    'apps-swapping', 'apps-swapped', 'maintenance-armed', 'maintenance-entered', 'checks-passed', 'doors-opening',
    'doors-open', 'committed',
)
# B4a: a Cancel is honoured only before the first app move. The check before recording apps-swapping
# is the last one; after it the update finishes safely (rollback still follows any failure).
APPS_ONLY_CANCELLABLE_STAGES = APPS_ONLY_FORWARD[1:APPS_ONLY_FORWARD.index('apps-swapping')+1]
APPS_ONLY_REVERSE = ('rollback-started', 'apps-restored', 'old-verified', 'rolled-back')
APPS_ONLY_DOORS = 'doors'


class CutoverRefusal(ValueError):
    pass


def canonical(row):
    return (json.dumps(row, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False)+'\n').encode()


def digest(data):
    return sha256(data).hexdigest()


def fixture_root(value):
    try:
        return maintenance_test_root(value)
    except (OSError, ValueError):
        raise CutoverRefusal('Select a disposable maintenance test root.') from None


def private_directory(path):
    info = path.lstat()
    if (path.resolve(strict=True) != path or not stat.S_ISDIR(info.st_mode)
            or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700):
        raise CutoverRefusal('The maintenance directory is unavailable or unsafe.')
    return [info.st_dev, info.st_ino]


def read_file(path, limit=MAX_RECORD):
    if path.parent.resolve(strict=True) != path.parent:
        raise CutoverRefusal('The maintenance file parent changed.')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        before = os.fstat(handle.fileno())
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid() or before.st_nlink != 1
                or stat.S_IMODE(before.st_mode) != 0o600 or not 0 < before.st_size <= limit):
            raise CutoverRefusal('The maintenance file is unavailable or unsafe.')
        raw = handle.read(before.st_size+1)
        after = os.fstat(handle.fileno())
        leaf = path.lstat()
        identify = lambda entry: (entry.st_dev, entry.st_ino, entry.st_mode, entry.st_nlink,
                                  entry.st_size, entry.st_mtime_ns, entry.st_ctime_ns)
        if len(raw) != before.st_size or identify(before) != identify(after) or identify(before) != identify(leaf):
            raise CutoverRefusal('The maintenance file changed.')
        return raw


def read_object(path):
    raw = read_file(path)
    value = json.loads(raw)
    if not isinstance(value, dict) or canonical(value) != raw:
        raise CutoverRefusal('The maintenance record is invalid.')
    return value


def replace_record(path, value):
    previous = path.lstat()
    if not stat.S_ISREG(previous.st_mode) or previous.st_nlink != 1 or previous.st_uid != os.getuid():
        raise CutoverRefusal('The recorded maintenance destination changed.')
    scratch = path.with_name(path.name+'.tmp-'+secrets.token_hex(16))
    place_record(scratch,value)
    try:
        if not os.path.samestat(path.lstat(),previous):
            raise CutoverRefusal('The recorded maintenance destination changed.')
        os.replace(scratch,path)
        _sync(path.parent)
    finally:
        if os.path.lexists(scratch):
            scratch.unlink()
            _sync(path.parent)


def place_record(path, value):
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    fd = os.open(path, flags, 0o600)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(canonical(value))
        handle.flush()
        os.fsync(handle.fileno())
    _sync(path.parent)


def remove_if(path, expected):
    try:
        observed = read_object(path)
    except FileNotFoundError:
        return
    if observed != expected:
        raise CutoverRefusal('A foreign pending marker must remain in place.')
    path.unlink()
    _sync(path.parent)


def checked_sha(value):
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise CutoverRefusal('An exact release or proof fingerprint is required.')
    return value


def checked_transaction(value):
    if not isinstance(value, str) or not TX.fullmatch(value):
        raise CutoverRefusal('An exact maintenance transaction is required.')
    return value


def directory_scope(root):
    return {name:private_directory(root/name) for name in ('data','config','releases')}


def protected_manifest(root, release):
    checked_sha(release)
    slot = root/'releases'/release
    private_directory(slot)
    manifest = read_file(slot/'release.json')
    if digest(manifest) != release:
        raise CutoverRefusal('The disposable release fingerprint changed.')
    return manifest


def active_release(root):
    value = read_object(root/'current.json')
    if set(value) != {'release'}:
        raise CutoverRefusal('The current release selector is invalid.')
    release = checked_sha(value['release'])
    protected_manifest(root, release)
    return release


@contextmanager
def installer_lock(root):
    private_directory(root)
    path = root/'maintenance.lock'
    fd = os.open(path, os.O_RDONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1
                or stat.S_IMODE(info.st_mode) != 0o600 or not os.path.samestat(info, path.lstat())):
            raise CutoverRefusal('The maintenance lock changed.')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


@dataclass(frozen=True)
class Plan:
    transaction: str
    previous: str
    target: str
    identity: str
    pairings: str
    schema: str
    routes: str
    trust: str
    vpn: str
    migration_bytes: int
    action: str = 'update'
    evidence: str = None

    def _validate_common(self):
        checked_transaction(self.transaction)
        for name in ('previous','target','identity','pairings','schema','routes','trust','vpn'):
            checked_sha(getattr(self,name))
        if type(self.migration_bytes) is not int or not 0 <= self.migration_bytes <= 2**50:
            raise CutoverRefusal('This is not an exact disposable cutover plan.')

    def validate(self):
        self._validate_common()
        if self.previous == self.target or self.action not in ('update','apply','rollback'):
            raise CutoverRefusal('This is not an exact disposable cutover plan.')
        if self.action=='update':
            if self.evidence is not None:
                raise CutoverRefusal('The release update cannot use a self-fix evidence record.')
        else:
            checked_sha(self.evidence)

    def validate_update_apps(self):
        self._validate_common()
        if (self.action != 'update-apps' or self.previous == self.target
                or self.migration_bytes != 0 or self.evidence is not None):
            raise CutoverRefusal('This is not an exact apps-only update plan.')

    def validate_missing_apps(self):
        self._validate_common()
        same_release = self.previous == self.target
        if (self.action not in ('place-apps', 'update-apps-absent')
                or same_release != (self.action == 'place-apps')
                or same_release and self.migration_bytes != 0 or self.evidence is not None):
            raise CutoverRefusal('This is not an exact Install-over-missing-apps plan.')

    @property
    def facts(self):
        return {key:getattr(self,key) for key in ('identity','pairings','schema','routes','trust','vpn')}

    @property
    def witness(self):
        return {key:getattr(self,key) for key in ('trust','vpn')}


def grant_for_fixture(root, plan, fixture_key, *, now=time.time):
    """Test approval helper. Production would use independent native authority."""
    root = fixture_root(root)
    (plan.validate_update_apps if plan.action == 'update-apps' else plan.validate)()
    if not isinstance(fixture_key, bytes) or len(fixture_key) != 32:
        raise CutoverRefusal('A disposable approval key is required.')
    body = {'scope': 'disposable-maintenance-v1', 'root':private_directory(root),
            'plan': plan.__dict__, 'expires':int(now())+120}
    return {'body':body,'mac':hmac.new(fixture_key,b'approval\0'+canonical(body),'sha256').hexdigest()}


def validate_grant(root, plan, grant, fixture_key, now):
    if not isinstance(grant,dict) or set(grant) != {'body','mac'} or not isinstance(grant['body'],dict):
        raise CutoverRefusal('The fixture has no matching approval.')
    body = grant['body']
    expiry = body.get('expires')
    if (not isinstance(fixture_key,bytes) or len(fixture_key)!=32 or type(expiry) is not int
            or not now() < expiry <= now()+120 or set(body) != {'scope','root','plan','expires'}
            or body['scope']!='disposable-maintenance-v1' or body['root']!=private_directory(root)
            or body['plan']!=plan.__dict__
            or not hmac.compare_digest(checked_sha(grant['mac']), hmac.new(fixture_key,b'approval\0'+canonical(body),'sha256').hexdigest())):
        raise CutoverRefusal('The fixture approval expired or does not match the exact cutover.')
    return digest(canonical(grant))


def _validate_events(events):
    if not isinstance(events,list) or len(events)>len(FORWARD)+len(REVERSE)+1 or not events or events[0]!='approved':
        raise CutoverRefusal('The maintenance journal order is invalid.')
    last = events[-1]
    if all(phase == FORWARD[index] for index,phase in enumerate(events) if index<len(FORWARD)) and len(events)<=len(FORWARD):
        return
    if last == 'aborted' and events[:-1] == list(FORWARD[:len(events)-1]) and len(events)-1 <= FORWARD.index('checkpoint-pending')+1:
        return
    if 'rollback-started' in events:
        boundary = events.index('rollback-started')
        if (FORWARD.index('checkpointed') < boundary <= FORWARD.index('doors-opening')+1
                and events[:boundary] == list(FORWARD[:boundary])
                and events[boundary:] == list(REVERSE[:len(events)-boundary])):
            return
    raise CutoverRefusal('The maintenance journal order is invalid.')


def _validate_apps_only_events(events):
    if (not isinstance(events,list) or len(events)>len(APPS_ONLY_FORWARD)+len(APPS_ONLY_REVERSE)
            or not events or events[0]!='approved'):
        raise CutoverRefusal('The maintenance journal order is invalid.')
    if len(events)<=len(APPS_ONLY_FORWARD) and events==list(APPS_ONLY_FORWARD[:len(events)]):
        return
    # Everything before the first app move is abortable. The runtime stages only place an unselected,
    # content-addressed folder that no release selects yet (lead decision A2), so they abort too.
    if (events[-1]=='aborted' and len(events)-1<=APPS_ONLY_FORWARD.index('runtime-placed')+1
            and events[:-1]==list(APPS_ONLY_FORWARD[:len(events)-1])):
        return
    if 'rollback-started' in events:
        boundary=events.index('rollback-started')
        # Recovery aborts up to runtime-placed and rolls back only after the first app move (apps-swapping).
        if (APPS_ONLY_FORWARD.index('apps-swapping') < boundary <= APPS_ONLY_FORWARD.index('doors-opening')+1
                and events[:boundary]==list(APPS_ONLY_FORWARD[:boundary])
                and events[boundary:]==list(APPS_ONLY_REVERSE[:len(events)-boundary])):
            return
    raise CutoverRefusal('The maintenance journal order is invalid.')


class Cutover:
    """Sequence authenticated state changes under the caller's deployment-specific custody."""
    marker_scope = None
    journal_schema = 1
    events_grammar = staticmethod(_validate_events)
    cancellable_stages = CANCELLABLE_STAGES

    def __init__(self, root, driver, checkpoint, *, receipt_key, now=time.time):
        self.root = root
        if not isinstance(receipt_key,bytes) or len(receipt_key)!=32:
            raise CutoverRefusal('A protected journal key is required.')
        self.receipt_key = receipt_key
        self.driver = driver
        self.checkpoint = checkpoint
        self.now = now
        self.pending = self.root/'pending.json'
        self.history = self.root/'maintenance-history'
        self.data = self.root/'data'
        self.update_progress = None

    def _root_identity(self):
        return private_directory(self.root)

    def _marker(self, record):
        return {'scope':self.marker_scope,'transaction':record['plan']['transaction'],
                'binding':record['binding']}

    def _path(self, transaction):
        return self.history/(checked_transaction(transaction)+'.json')

    def _journal_mac(self,row):
        return hmac.new(self.receipt_key,b'journal\0'+canonical({key:value for key,value in row.items() if key!='mac'}),
                        'sha256').hexdigest()

    def _read(self, transaction):
        private_directory(self.history)
        row = read_object(self._path(transaction))
        checked, plan = self._authenticated_journal(transaction, row)
        if checked['root'] != self._root_identity():
            raise CutoverRefusal('The maintenance journal belongs to a different scope.')
        return checked, plan

    def _authenticated_journal(self, transaction, row):
        """Validate signed bytes and structure. The caller must bind the root for its operation."""
        return self._decode_authenticated_journal(transaction, row, Plan.validate, _validate_events)

    def _decode_authenticated_journal(self, transaction, row, validate_plan, validate_events):
        fields={'schema','binding','approval','root','scope','plan','events','reason','stamp','checkpoint','mac'}
        if set(row) not in (fields, fields|{'warnings'}) or row['schema'] != self.journal_schema:
            raise CutoverRefusal('The maintenance journal is invalid.')
        if not hmac.compare_digest(checked_sha(row['mac']),self._journal_mac(row)):
            raise CutoverRefusal('The maintenance journal authentication failed.')
        warnings=row.setdefault('warnings',[])
        if not isinstance(warnings,list) or warnings!=[code for code in CUTOVER_WARNINGS if code in warnings]:
            raise CutoverRefusal('The maintenance warnings are invalid.')
        try:
            plan=Plan(**row['plan'])
            validate_plan(plan)
        except (TypeError, ValueError):
            raise CutoverRefusal('The maintenance journal plan is invalid.') from None
        if (plan.transaction!=transaction or not isinstance(row['scope'],dict) or set(row['scope'])!={'data','config','releases'}):
            raise CutoverRefusal('The maintenance journal belongs to a different scope.')
        checked_sha(row['stamp'])
        checked_sha(row['approval'])
        if (row['reason'] is not None and row['reason'] not in REASONS
                or row['binding']!=digest(canonical([row['plan'],row['root'],row['approval'],row['stamp']]))):
            raise CutoverRefusal('The maintenance journal binding is invalid.')
        validate_events(row['events'])
        if any(code in warnings for code in PREVIOUS_START_WARNINGS) and 'old-verified' not in row['events']:
            raise CutoverRefusal('The previous startup results are outside the rollback frontier.')
        if row['reason'] in ('activation','handoff') and row['events'][-1]!='committed':
            raise CutoverRefusal('The maintenance activation result is outside the committed frontier.')
        if 'checkpointed' in row['events']:
            checked_sha(row['checkpoint'])
        elif row['checkpoint'] is not None:
            raise CutoverRefusal('The journal claims an unsealed checkpoint.')
        return row,plan

    def _advance(self, record, stage, reason=None, *, checkpoint=None, warnings=()):
        progress = self.update_progress
        if progress is not None and stage in self.cancellable_stages:
            progress.check(stage)
        seen=(*record['warnings'],*warnings)
        new = {**record,'events':[*record['events'],stage],
               'warnings':[code for code in CUTOVER_WARNINGS if code in seen]}
        if reason is not None:
            new['reason'] = reason
        if stage=='checkpointed':
            new['checkpoint']=checked_sha(checkpoint)
        self.events_grammar(new['events'])
        self._replace_journal(record,new)
        if progress is not None:
            progress.recorded(stage)

    def _replace_journal(self, record, new):
        new['mac']=self._journal_mac(new)
        replace_record(self._path(record['plan']['transaction']),new)
        record.update(new)

    def _bound_checkpoint(self,record,plan):
        checkpoint=self.checkpoint(self.root,plan.transaction)
        if not hmac.compare_digest(checked_sha(checkpoint.binding(originals=record['scope'])),record['checkpoint']):
            raise CutoverRefusal('The sealed checkpoint no longer matches the authenticated journal.')
        return checkpoint

    def _clear(self, record):
        remove_if(self.data/MARKER,self._marker(record))
        remove_if(self.pending,self._marker(record))

    def _pending_commit(self,record):
        for path in (self.pending,self.data/MARKER):
            try:
                if read_object(path)==self._marker(record):
                    return True
            except FileNotFoundError:
                pass
        return False

    def _forward_scope(self,record):
        if self._root_identity()!=record['root'] or self._directory_scope()!=record['scope']:
            raise CutoverRefusal('The protected cutover directory identities changed.')

    def _stamp_path(self, plan):
        if plan.action == 'update-apps':
            # Apps-only Updates keep the stamp in installer-owned control storage (gate 2026-12-06).
            # Every reader of an update-apps journal, recovery or history, uses this location.
            return self.root/APPS_ONLY_DOORS/('.zeroos-maintenance-door-'+plan.transaction)
        return self.data/('.zeroos-maintenance-door-'+plan.transaction)

    def _has_stamp(self, record, plan):
        try:
            stamp=read_file(self._stamp_path(plan),4096)
        except FileNotFoundError:
            return False
        if not hmac.compare_digest(digest(stamp), record['stamp']):
            raise CutoverRefusal('The durable open stamp cannot be verified. Keep recovery stopped.')
        return True

    def _commit_publication(self):
        """Finalize an independently bound app journal, when one is present."""

    def _activate_committed(self, restricted):
        """Release listener gates after commit. True records a verified ordinary handoff."""

    def _census(self, transaction):
        """Read-only census of a journal in either grammar. Recovery keeps using its own reader."""
        private_directory(self.history)
        row = read_object(self._path(transaction))
        plan = row.get('plan')
        if isinstance(plan, dict) and plan.get('action') == 'update-apps':
            row, _ = self._decode_authenticated_journal(transaction, row, Plan.validate_update_apps,
                                                        _validate_apps_only_events)
        else:
            row, _ = self._authenticated_journal(transaction, row)
        if row['root'] != self._root_identity():
            raise CutoverRefusal('The maintenance journal belongs to a different scope.')
        return row

    def assert_normal_start_allowed(self):
        assert_no_cutover_marker(self.root, self.data)
        if not os.path.lexists(self.history):
            return
        private_directory(self.history)
        for path in self.history.iterdir():
            if path.suffix != '.json' or not TX.fullmatch(path.stem):
                continue
            row=self._census(path.stem)
            if row['events'][-1] not in TERMINAL:
                raise CutoverRefusal('An unfinished cutover requires recovery.')

    def run(self, plan, grant, authority):
        plan.validate()
        with self._custody():
            self.assert_normal_start_allowed()
            scope=self._directory_scope()
            if os.path.lexists(self._stamp_path(plan)):
                raise CutoverRefusal('The transaction already has an unknown open stamp.')
            if self._active_release()!=plan.previous:
                raise CutoverRefusal('The approved previous release is no longer selected.')
            self._verify_target(plan.target)
            approval=checked_sha(self._approve(plan,grant,authority))
            self.history.mkdir(mode=0o700,exist_ok=True)
            private_directory(self.history)
            stamp=canonical({'transaction':plan.transaction,'release':self._stamp_release(plan),'token':secrets.token_hex(32)})
            record = self._place_approved(plan, scope, approval, stamp)
            place_record(self.pending,self._marker(record))
            recovered = self._run_after_marker(plan, record, stamp,
                                               lambda: self.driver.check_space(plan.migration_bytes))
            return recovered if recovered is not None else self.report(plan.transaction)

    def _place_approved(self, plan, scope, approval, stamp):
        identity=self._root_identity()
        record={'schema':self.journal_schema,'binding':digest(canonical([plan.__dict__,identity,approval,digest(stamp)])),
                'approval':approval,'root':identity,'scope':scope,'plan':plan.__dict__,
                'events':['approved'],'reason':None,'stamp':digest(stamp),'checkpoint':None,'warnings':[]}
        record['mac']=self._journal_mac(record)
        # The exclusive transaction receipt spends this approval even if it refuses later.
        place_record(self._path(plan.transaction),record)
        return record

    def _run_after_marker(self, plan, record, stamp, check_space, *, placement=None):
        reason='space'
        try:
            if self.update_progress is not None:
                self.update_progress.recorded('approved')
            check_space()
            self._advance(record,'space-checked')
            reason='stop'
            self._advance(record,'stopping')
            self.driver.stop()
            self._advance(record,'old-stopped')
            reason='quiet'
            self.driver.assert_quiet()
            self._advance(record,'quiet-verified')
            reason='checkpoint'
            check_space()
            self._advance(record,'checkpoint-pending')
            self._forward_scope(record)
            place_record(self.data/MARKER,self._marker(record))
            checkpoint=self.checkpoint(self.root,plan.transaction)
            def seal_scope():
                self.driver.assert_quiet()
                self._forward_scope(record)

            checkpoint.prepare(assert_quiet=seal_scope,read_witness=self.driver.witness,
                               expected_witness=plan.witness)
            self._forward_scope(record)
            self._advance(record,'checkpointed',checkpoint=checkpoint.binding(originals=record['scope']))
            reason='publication'
            self._forward_scope(record)
            self._advance(record,'apps-swapping')
            if placement is None:
                self._select(plan.previous,plan.target)
            else:
                placement.publish(plan, record)
            self._advance(record,'apps-swapped')
            reason='migration'
            self._forward_scope(record)
            self.driver.migrate(plan)
            self._forward_scope(record)
            self._advance(record,'migrated')
            reason='start'
            self._advance(record,'maintenance-armed')
            restricted=self.driver.start_closed(plan,stamp)
            self._advance(record,'maintenance-entered')
            reason='attestation'
            attestation=checked_sha(restricted.challenge(plan.facts))
            self._bound_checkpoint(record,plan).verify_witness(self.driver.witness)
            self._forward_scope(record)
            self._advance(record,'checks-passed')
            reason='doors'
            self._advance(record,'doors-opening')
            if restricted.open(attestation)!=record['stamp'] or not self._has_stamp(record,plan):
                raise CutoverRefusal('The staged release did not publish its matching open proof.')
            self._forward_scope(record)
            self._advance(record,'doors-open')
            self._commit_publication()
            self._advance(record,'committed')
            reason='activation'
            if self._activate_committed(restricted) is True:
                self._forward_scope(record)
                self._replace_journal(record,{**record,'reason':'handoff'})
            if placement is not None:
                placement.settle(plan, record)
            self._clear(record)
        except Exception as error:
            if placement is not None:
                raise
            if isinstance(error, WitnessRefusal):
                return self._recover(record,plan,reason,warnings=error.warnings)
            if isinstance(error, UpdateCancelled):
                return self._recover(record,plan,'interrupted')
            return self._recover(record,plan,reason)

    def recover(self, transaction=None):
        with self._custody():
            if transaction is None:
                if os.path.lexists(self.pending):
                    transaction=read_object(self.pending).get('transaction')
                elif os.path.lexists(self.data/MARKER):
                    transaction=read_object(self.data/MARKER).get('transaction')
                else:
                    private_directory(self.history)
                    open_ids=[]
                    for path in self.history.iterdir():
                        if path.suffix=='.json' and TX.fullmatch(path.stem) and self._read(path.stem)[0]['events'][-1] not in TERMINAL:
                            open_ids.append(path.stem)
                    if len(open_ids)!=1:
                        raise CutoverRefusal('Choose the exact unfinished disposable transaction.')
                    transaction=open_ids[0]
            record,plan=self._read(checked_transaction(transaction))
            if os.path.lexists(self.pending) and read_object(self.pending)!=self._marker(record):
                raise CutoverRefusal('Another or unknown cutover is pending.')
            data_marker=self.data/MARKER
            if os.path.lexists(data_marker) and read_object(data_marker)!=self._marker(record):
                raise CutoverRefusal('A foreign pending data marker must remain in place.')
            self._verify_explicit_recovery(record, plan)
            return self._recover(record,plan,'interrupted')

    def _verify_explicit_recovery(self, record, plan):
        """Check additional custody required by this recovery authority before effects."""

    def _recover(self, record, plan, reason, *, warnings=()):
        stage=record['events'][-1]
        if stage=='committed' and reason=='activation' and record['reason'] not in ('activation','handoff'):
            self._replace_journal(record,{**record,'reason':'activation'})
        # A late Open reply may have been lost while the process was stamping.
        # Retire all candidate writers before choosing a destructive direction.
        if (stage in FORWARD[FORWARD.index('maintenance-armed'):-1]
                or stage in ('rollback-started','data-restored')
                or stage=='committed' and self._pending_commit(record)):
            self.driver.retire()
            self.driver.assert_quiet()
        stamped=self._has_stamp(record,plan)
        if stamped:
            self._forward_scope(record)
            if stage not in ('doors-opening','doors-open','committed') or self._active_release()!=plan.target:
                raise CutoverRefusal('The stored start proof is incompatible with the journal.')
            if stage=='doors-opening':
                self._advance(record,'doors-open')
            self._commit_publication()
            if stage!='committed':
                self._advance(record,'committed')
            self._recovered_commit(record)
            self._clear(record)
            return self.report(plan.transaction)
        if stage in ('committed','doors-open'):
            raise CutoverRefusal('The durable start stamp is missing. Do not restore data.')
        if stage in ('aborted','rolled-back'):
            if self._active_release()!=plan.previous:
                raise CutoverRefusal('The recovered release selector changed.')
            if stage == 'rolled-back' and self._pending_commit(record):
                self._verify_previous_pair(plan)
            self._clear(record)
            return self.report(plan.transaction)
        if stage in FORWARD[:FORWARD.index('checkpointed')]:
            self._forward_scope(record)
            # No application or migration effect can precede successful checkpointing.
            if self._active_release()!=plan.previous:
                raise CutoverRefusal('An unexpected app change prevents safe recovery.')
            if stage not in ('approved','space-checked'):
                self.driver.retire()
                self.driver.assert_quiet()
                self.driver.verify_previous(plan)
            self._advance(record,'aborted',reason,warnings=warnings)
            self._clear(record)
            return self.report(plan.transaction)

        if self._release_scope()!=record['scope']['releases']:
            raise CutoverRefusal('The protected release slots changed.')
        current=self._active_release()
        if stage in ('apps-restored','old-verified'):
            self._verify_previous_pair(plan)
            allowed=(plan.previous,)
        elif stage=='data-restored' or 'apps-swapping' in record['events'] and 'apps-swapped' not in record['events']:
            allowed=(plan.previous,plan.target)
        elif 'apps-swapped' in record['events']:
            allowed=(plan.target,)
        else:
            allowed=(plan.previous,)
        if current not in allowed:
            raise CutoverRefusal('The selected release is outside the journal frontier.')
        # Never move checkpoint or release slots until owned processes and
        # selected stores have been proven quiet.
        if stage not in REVERSE:
            self._advance(record,'rollback-started',reason,warnings=warnings)
        if stage not in REVERSE and stage not in FORWARD[FORWARD.index('maintenance-armed'):-1]:
            self.driver.retire()
            self.driver.assert_quiet()
        checkpoint = self._bound_checkpoint(record,plan)
        with self._rollback_custody(checkpoint, record['checkpoint']) as select_restored_lock:
            return self._finish_rollback(record, plan, stage, checkpoint, select_restored_lock)

    def _rollback_custody(self, checkpoint, expected_binding):
        return nullcontext(lambda: None)

    def _finish_rollback(self, record, plan, stage, checkpoint, select_restored_lock):
        if record['events'][-1]=='rollback-started':
            checkpoint.restore(assert_quiet=self.driver.assert_quiet)
            self._advance(record,'data-restored',warnings=observe_witness(self.driver.witness,plan.witness))
        if record['events'][-1]=='data-restored':
            if stage=='data-restored':
                checkpoint.restore(assert_quiet=self.driver.assert_quiet)
            current=self._active_release()
            if current!=plan.previous:
                self._select(plan.target,plan.previous)
            self._verify_previous_pair(plan)
            self._advance(record,'apps-restored')
        select_restored_lock()
        if record['events'][-1]=='apps-restored':
            self.driver.verify_previous(plan)
            warnings=(*self._check_previous_start(),*observe_witness(self.driver.witness,plan.witness))
            self._advance(record,'old-verified',warnings=warnings)
        self._advance(record,'rolled-back')
        self._clear(record)
        return self.report(plan.transaction)

    def _recovered_commit(self, record):
        """Installed recovery cannot reuse a retired service activation."""

    def _check_previous_start(self):
        """An installed reader has a separate process-start proof."""
        return ()

    def report(self, transaction):
        return self._report_checked(*self._read(transaction))

    def _report_checked(self, record, plan):
        state=record['events'][-1]
        if state=='committed' and record['reason']=='activation':
            state='committed-recovery-required' if self._pending_commit(record) else 'committed-offline'
        elif state=='rolled-back' and any(code in record['warnings'] for code in PREVIOUS_START_WARNINGS):
            state='rolled-back-offline'
        return {'transaction':plan.transaction,'state':state,
                'events':record['events'],'reason':record['reason'],'warnings':record['warnings'],
                'stamped':self._has_stamp(record,plan)}


class AppsOnlyCutover:
    """The 205 apps-only Update. Combine before a deployment Cutover; it never writes household data.

    The pending record is the deployment's installer-owned ``pending.json``. The forward-decision
    stamp lives in installer-owned control storage (``<root>/doors``), never in the data root. No
    checkpoint is prepared, no data or config is copied, migrated or restored, and rollback
    reverses only the app and runtime selection, verifies it statically and ends at clean OFF.
    """
    events_grammar = staticmethod(_validate_apps_only_events)
    cancellable_stages = APPS_ONLY_CANCELLABLE_STAGES

    @property
    def doors(self):
        return self.root/APPS_ONLY_DOORS

    def _authenticated_journal(self, transaction, row):
        plan = row.get('plan') if isinstance(row, dict) else None
        if isinstance(plan, dict) and plan.get('action') == 'update-apps':
            return self._decode_authenticated_journal(transaction, row, Plan.validate_update_apps,
                                                      _validate_apps_only_events)
        # Read-only census of earlier legacy journals. Recovery below refuses them.
        return super()._authenticated_journal(transaction, row)

    def _clear(self, record):
        remove_if(self.pending,self._marker(record))

    def _pending_commit(self, record):
        try:
            return read_object(self.pending)==self._marker(record)
        except FileNotFoundError:
            return False

    def run(self, plan, grant, authority):
        plan.validate_update_apps()
        with self._custody():
            self.assert_normal_start_allowed()
            scope=self._directory_scope()
            if os.path.lexists(self._stamp_path(plan)):
                raise CutoverRefusal('The transaction already has an unknown open stamp.')
            if self._active_release()!=plan.previous:
                raise CutoverRefusal('The approved previous release is no longer selected.')
            self._verify_target(plan.target)
            # Before approval only reads: the source runtime and the prior placement (review F1).
            self._apps_preflight(plan)
            approval=checked_sha(self._approve(plan,grant,authority))
            # The runtime copy starts only after the approval; a decline leaves nothing behind.
            self._stage_runtime(plan)
            placement=self._apps_scope(plan)
            for store in (self.history,self.doors):
                store.mkdir(mode=0o700,exist_ok=True)
                private_directory(store)
            stamp=canonical({'transaction':plan.transaction,'release':self._stamp_release(plan),'token':secrets.token_hex(32)})
            # The authenticated scope record spends the transaction name before its journal.
            self._publish_apps_scope(plan,placement)
            record = self._place_approved(plan, scope, approval, stamp)
            place_record(self.pending,self._marker(record))
            recovered = self._run_apps_only(plan, record, stamp)
            return recovered if recovered is not None else self.report(plan.transaction)

    def _apps_preflight(self, plan):
        """Read-only, before approval: the deployment's runtime sources. Disposable: nothing."""

    def _stage_runtime(self, plan):
        """After approval, before the scope record: the deployment's private runtime copy. Disposable: nothing."""

    def _apps_scope(self, plan):
        """Observe, after the runtime copy, what the deployment's scope record will name. Disposable: nothing."""

    def _publish_apps_scope(self, plan, placement):
        """Write the deployment's authenticated scope record. The disposable fixture has none."""

    def _place_runtime(self, plan):
        """Place the scope's target runtime by rename (idempotent). The disposable fixture has none."""

    def _run_apps_only(self, plan, record, stamp):
        reason='space'
        try:
            if self.update_progress is not None:
                self.update_progress.recorded('approved')
            self.driver.check_apps_space(plan)
            self._advance(record,'space-checked')
            reason='stop'
            self._advance(record,'stopping')
            self.driver.stop()
            self._advance(record,'old-stopped')
            reason='quiet'
            self.driver.assert_quiet()
            self._advance(record,'quiet-verified')
            # Previous, current and new app/runtime generations stay until a later success.
            reason='space'
            self.driver.check_apps_space(plan)
            self._forward_scope(record)
            reason='publication'
            # The target AI runtime enters its content-addressed folder; nothing selects it yet.
            self._advance(record,'runtime-placing')
            self._place_runtime(plan)
            self._advance(record,'runtime-placed')
            self._advance(record,'apps-swapping')
            self._select(plan.previous,plan.target)
            self._advance(record,'apps-swapped')
            reason='start'
            self._forward_scope(record)
            self._advance(record,'maintenance-armed')
            restricted=self.driver.start_closed(plan,stamp,door=self.doors)
            self._advance(record,'maintenance-entered')
            reason='attestation'
            attestation=checked_sha(restricted.challenge(plan.facts))
            verify_witness(self.driver.witness,plan.witness)
            self._forward_scope(record)
            self._advance(record,'checks-passed')
            reason='doors'
            self._advance(record,'doors-opening')
            if restricted.open(attestation)!=record['stamp'] or not self._has_stamp(record,plan):
                raise CutoverRefusal('The staged release did not publish its matching open proof.')
            self._forward_scope(record)
            self._advance(record,'doors-open')
            self._commit_publication()
            self._advance(record,'committed')
            reason='activation'
            if self._activate_committed(restricted) is True:
                self._forward_scope(record)
                self._replace_journal(record,{**record,'reason':'handoff'})
            else:
                # Success always ends at clean OFF. The Owner starts both apps normally.
                self.driver.retire()
                self.driver.assert_quiet()
            self._clear(record)
        except Exception as error:
            if isinstance(error, WitnessRefusal):
                return self._recover(record,plan,reason,warnings=error.warnings)
            if isinstance(error, UpdateCancelled):
                return self._recover(record,plan,'interrupted')
            return self._recover(record,plan,reason)

    def _recover(self, record, plan, reason, *, warnings=()):
        if plan.action != 'update-apps':
            raise CutoverRefusal('Another or unknown cutover is pending.')
        stage=record['events'][-1]
        if stage=='committed' and reason=='activation' and record['reason'] not in ('activation','handoff'):
            self._replace_journal(record,{**record,'reason':'activation'})
        # Retire every candidate writer before choosing a direction.
        if (stage in APPS_ONLY_FORWARD[APPS_ONLY_FORWARD.index('maintenance-armed'):-1]
                or stage=='rollback-started'
                or stage=='committed' and self._pending_commit(record)):
            self.driver.retire()
            self.driver.assert_quiet()
        # Only the authenticated control stamp decides the forward direction.
        if self._has_stamp(record,plan):
            self._forward_scope(record)
            if stage not in ('doors-opening','doors-open','committed') or self._active_release()!=plan.target:
                raise CutoverRefusal('The stored start proof is incompatible with the journal.')
            if stage=='doors-opening':
                self._advance(record,'doors-open')
            self._commit_publication()
            if stage!='committed':
                self._advance(record,'committed')
            self._recovered_commit(record)
            self._clear(record)
            return self.report(plan.transaction)
        if stage in ('committed','doors-open'):
            raise CutoverRefusal('The durable start stamp is missing. Do not restore data.')
        if stage in ('aborted','rolled-back'):
            if self._active_release()!=plan.previous:
                raise CutoverRefusal('The recovered release selector changed.')
            if stage == 'rolled-back' and self._pending_commit(record):
                self._verify_previous_pair(plan)
            self._clear(record)
            return self.report(plan.transaction)
        if stage in APPS_ONLY_FORWARD[:APPS_ONLY_FORWARD.index('apps-swapping')]:
            self._forward_scope(record)
            # No app move can precede apps-swapping. A placed runtime folder is unselected and stays.
            if self._active_release()!=plan.previous:
                raise CutoverRefusal('An unexpected app change prevents safe recovery.')
            if stage not in ('approved','space-checked'):
                self.driver.retire()
                self.driver.assert_quiet()
                self.driver.verify_previous(plan)
            self._advance(record,'aborted',reason,warnings=warnings)
            self._clear(record)
            return self.report(plan.transaction)

        if self._release_scope()!=record['scope']['releases']:
            raise CutoverRefusal('The protected release slots changed.')
        current=self._active_release()
        if stage in ('apps-restored','old-verified'):
            self._verify_previous_pair(plan)
            allowed=(plan.previous,)
        elif stage=='rollback-started' or stage=='apps-swapping':
            allowed=(plan.previous,plan.target)
        else:
            allowed=(plan.target,)
        if current not in allowed:
            raise CutoverRefusal('The selected release is outside the journal frontier.')
        if stage not in APPS_ONLY_REVERSE:
            self._advance(record,'rollback-started',reason,warnings=warnings)
            if stage not in APPS_ONLY_FORWARD[APPS_ONLY_FORWARD.index('maintenance-armed'):-1]:
                self.driver.retire()
                self.driver.assert_quiet()
        if record['events'][-1]=='rollback-started':
            if self._active_release()!=plan.previous:
                self._select(plan.target,plan.previous)
            self._verify_previous_pair(plan)
            self._advance(record,'apps-restored')
        if record['events'][-1]=='apps-restored':
            # Static verification of the restored pair. The old API is never started here.
            self.driver.verify_previous(plan)
            self._advance(record,'old-verified',warnings=observe_witness(self.driver.witness,plan.witness))
        self._advance(record,'rolled-back')
        self._clear(record)
        return self.report(plan.transaction)


def assert_no_cutover_marker(root, data=None):
    """Normal launch never opens a journal or needs access to its HMAC key."""
    if os.path.lexists(root/'pending.json') or data is not None and os.path.lexists(data/MARKER):
        raise CutoverRefusal('An unfinished cutover requires recovery.')


class DisposableCutover(Cutover):
    """Only the signed qualification layouts use these fixture authorities."""
    marker_scope = 'disposable-maintenance-v1'

    def __init__(self, root, driver, checkpoint, *, receipt_key, now=time.time):
        super().__init__(fixture_root(root), driver, checkpoint, receipt_key=receipt_key, now=now)

    def _custody(self):
        return installer_lock(fixture_root(self.root))

    def _directory_scope(self):
        return directory_scope(self.root)

    def _release_scope(self):
        return private_directory(self.root/'releases')

    def _verify_previous_pair(self, plan):
        # The disposable model represents both applications by one protected release manifest.
        protected_manifest(self.root, plan.previous)
        if active_release(self.root) != plan.previous:
            raise CutoverRefusal('The protected previous release was not restored.')

    def _active_release(self):
        return active_release(self.root)

    def _verify_target(self, target):
        protected_manifest(self.root,target)

    def _approve(self, plan, grant, authority):
        return validate_grant(self.root,plan,grant,authority,self.now)

    def _stamp_release(self, plan):
        return plan.target

    def _select(self, expected, target):
        if self._active_release()!=expected:
            raise CutoverRefusal('The selected release is outside the journal frontier.')
        self._verify_target(target)
        replace_record(self.root/'current.json',{'release':target})


class DisposableAppsOnlyCutover(AppsOnlyCutover, DisposableCutover):
    """Disposable apps-only Update. Its control storage is the fixture root, beside data and config."""
