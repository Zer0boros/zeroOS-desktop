"""Prospective expiry of enrolled, paired transaction snapshots after a newer verified success."""
from hashlib import sha256
import hmac
import json
import os
import subprocess
import tempfile
from pathlib import Path

from installer_checkpoint_retire_files import MAX_BYTES, visit
from installer_checkpoint_set import CheckpointSet, checkpoint_binding_digest
from installer_enrolled_cutover import complete_layout, derived_key
from installer_enrollment import read_enrollment
from installer_maintenance_engine import ( assert_no_cutover_marker, canonical, private_directory,
                                         read_file, read_object)
from installer_retained_sets import _verify_checkpoint
from installer_retention import Budget, RetentionHold, _lineage, _place, _scope, _sync, read_register, replace_record
from installer_transaction import EnrolledReceipts
from installer_retention_custody import check_name, check_parent, held_leaf, hold_reason, open_parent, remove_inventory, sync_parent, write_bytes

ROLES = ('data', 'config')
PARKED = 'retiring-snapshot'


def require(value, reason='checkpoint-retention-unverified'):
    if not value:
        raise RetentionHold(reason)


def _folder(path):
    if not os.path.lexists(path):
        path.mkdir(mode=0o700)
        _sync(path.parent)
    private_directory(path)


def _stamp(view, path, body):
    key = derived_key(view.key, view.volume, view.root, view.enrollment, 'checkpoint-expiry-v1')
    ident = [path.parent.name, path.name, view.volume.identity_at(path.parent), body]
    return hmac.digest(key, canonical(ident), 'sha256').hex()


def _write(view, path, body, *, first=False):
    value = {'body': body, 'mac': _stamp(view, path, body)}
    (_place if first else replace_record)(path, value)


def _read(view, path):
    value = read_object(path)
    require(set(value) == {'body', 'mac'} and isinstance(value['mac'], str)
            and hmac.compare_digest(_stamp(view, path, value['body']), value['mac']))
    return value['body']


def _current(view):
    engine = view.engine
    require(complete_layout(engine.root))
    body, _ = read_enrollment(engine.root, view.key, view.volume)
    require(sha256(canonical(body)).hexdigest() == view.enrollment)
    assert_no_cutover_marker(engine.root, engine.data)
    engine.assert_normal_start_allowed()
    engine.driver.assert_quiet()
    chain, failed = _lineage(engine)
    register = read_register(view)
    require(register is not None, 'checkpoint-protection-register-unavailable')
    pinned = set(register['pinned']) | set(register['holds']) | failed | {chain[0].previous, chain[0].target}
    return chain, pinned


def _bind(view, plan):
    engine = view.engine
    row, actual, _ = engine.read_history_journal(plan.transaction)
    scope = _scope(engine, plan.transaction)
    require(actual == plan and [pin[0] for pin in scope['packages']] == [plan.target, plan.previous])
    records = EnrolledReceipts(engine.root, plan.transaction, view.key, view.enrollment, view.volume)
    cp = CheckpointSet.for_installed_selection(engine.root.parent, plan.transaction, data=engine.data,
                                              configuration=engine.driver.config, records=records)
    require(set(os.listdir(cp.history)) == {'receipt.json'})
    proof = cp._load()
    require(checkpoint_binding_digest(proof) == row['checkpoint']
            and all(slot['state'] == 'sealed' and slot['originalID'] == row['scope'][role]
                    for role, slot in proof['slots'].items()))
    birth = {'v': 1, 'retention': 'until-newer-verified-pair', 'transaction': plan.transaction,
             'previous': plan.previous, 'target': plan.target, 'checkpoint': row['checkpoint']}
    return cp, proof, row, birth


def _slot(cp, proof, role):
    record = proof['slots'][role]
    op = cp._operation(role)
    require(cp.storage.identity(op.parent) == record['parentID'] and
            cp.storage.identity(op, private=True) == record['operationID'] and
            cp.storage.identity(cp.locations[role]) == record['originalID'])
    return op, record


def _inventory(view, cp, proof, role, leaf, *, expected=None, purge=False, check, point):
    op, slot = _slot(cp, proof, role)
    with cp.storage.folder(op, slot['operationID']) as fd:
        def boundary():
            check()
            require(cp.storage.identity(op, private=True) == slot['operationID']
                    and cp.storage.slot(op / leaf) == slot['snapshotID'])
        return visit(fd, leaf, slot['snapshotID'], view.volume, expected=expected, purge=purge,
                     tick=boundary, point=point)


def _save_inventory(view, folder, sets):
    # The file contains only digests of relative paths and entry properties. Its digest is sealed in the intent.
    raw = canonical(sets)
    require(len(raw) <= MAX_BYTES, 'checkpoint-inventory-budget')
    digest = sha256(raw).hexdigest()
    # An abandoned pre-intent inventory can never authorize a write. Never overwrite a different file.
    target = folder / ('inventory-' + digest)
    if os.path.lexists(target):
        with open_parent(folder) as parent, held_leaf(parent, target.name) as fd:
            require(os.fstat(fd).st_size == len(raw) and os.pread(fd, len(raw)+1, 0) == raw,
                    'checkpoint-inventory-changed')
            check_name(parent, target.name, fd)
            sync_parent(parent)
            check_parent(folder, parent)
    else:
        write_bytes(target, raw, scratch_prefix='inventory.tmp-')
    return digest


def _forget_inventory(view, folder, record):
    digest = record['inventory']
    path = folder / ('inventory-' + digest)
    with view.engine.driver.require_custody():
        remove_inventory(path, view.volume, record['inventoryID'], digest, MAX_BYTES)


def _load_inventory(folder, digest):
    require(isinstance(digest, str) and len(digest) == 64 and all(c in '0123456789abcdef' for c in digest))
    raw = read_file(folder / ('inventory-' + digest), MAX_BYTES)
    require(sha256(raw).hexdigest() == digest)
    sets = json.loads(raw)
    require(set(sets) == set(ROLES) and all(isinstance(sets[r], dict) for r in ROLES))
    return sets


def _retired_software(view, program, checkpoint, *, verify_contents):
    from installer_release_payloads import (PACKAGE_RECORD, RETIRED_RECORD, SOFTWARE_LIFETIME, kept_package_location, namespace,
                                           verify_kept_package, verify_record)
    require(program is not None and program.target == checkpoint.previous, 'checkpoint-software-unproven')
    folder = namespace(view) / program.transaction
    private_directory(folder)
    # Each signed record is independently bound to this exact software generation.
    anchor = verify_record(view, folder / 'anchor.json')
    state = verify_record(view, folder / 'state.json')
    receipt = verify_record(view, folder / RETIRED_RECORD)
    require(set(receipt) == {'schema', 'transaction', 'phase', 'package', 'apps', 'root', 'predictedBytes',
                             'resumedBytes', 'removedThisRun', 'retiredBytes', 'keptEntries', 'shellKept'}
            and receipt['phase'] == 'retired' and state['phase'] == 'complete'
            and receipt['transaction'] == program.transaction
            and anchor.get('softwareLifetime') == SOFTWARE_LIFETIME
            and receipt['package'] == anchor['package'] == program.target
            and receipt['root'] == anchor['root'] and receipt['apps'] == state['apps']
            and set(receipt['apps']) == {'controller','viewer'}
            and type(receipt['shellKept']) is bool and all(type(receipt[k]) is int and receipt[k] >= 0
                for k in ('predictedBytes', 'resumedBytes', 'removedThisRun', 'retiredBytes', 'keptEntries'))
            and receipt['predictedBytes'] == receipt['retiredBytes']
            and receipt['resumedBytes'] + receipt['removedThisRun'] == receipt['retiredBytes'],
            'checkpoint-software-unproven')
    kept = verify_record(view, folder / PACKAGE_RECORD)
    require(kept['package'] == program.target and kept_package_location(view, kept['path'])[1] == kept['identity'],
            'checkpoint-software-package-unavailable')
    if verify_contents:
        verify_kept_package(view, folder, anchor, program)


def _retire(view, head, plan, program, folder, scratch, budget, verify_latest, point):
    cp, proof, row, birth = _bind(view, plan)
    require(_read(view, folder / 'birth.json') == birth)
    intent = folder / 'intent.json'

    def check():
        require(budget.left(), 'checkpoint-retirement-time-limit')

    def authorized():
        chain, protected = _current(view)
        require(chain[0] == head and plan in chain[1:] and plan.previous not in protected)
        require(_bind(view, plan)[3] == birth)
        _retired_software(view, program, plan, verify_contents=False)

    if os.path.lexists(intent):
        record = _read(view, intent)
        require(set(record) == {'v', 'birth', 'phase', 'inventory', 'inventoryID', 'started'} and record['v'] == 1
                and record['started'] in ([], ['data'], list(ROLES))
                and (record['phase'] != 'park' or not record['started'])
                and record['birth'] == birth['checkpoint'] and record['phase'] in ('park', 'purge', 'done'))
        if record['phase'] == 'done':
            require(record['started'] == list(ROLES))
            _forget_inventory(view, folder, record)
            return False
        _retired_software(view, program, plan, verify_contents=False)
        verify_latest()
        sets = _load_inventory(folder, record['inventory'])
        require(view.volume.identity_at(folder / ('inventory-' + record['inventory'])) == record['inventoryID'])
    else:
        _retired_software(view, program, plan, verify_contents=False)
        verify_latest()
        _verify_checkpoint(cp, row['checkpoint'], row['scope'], scratch, enrolled=True, check=check)
        sets = {role: _inventory(view, cp, proof, role, 'snapshot', check=check, point=point) for role in ROLES}
        # The inventory is valid exclusively for the actual sealed contents, including attrs and ignored files.
        _verify_checkpoint(cp, row['checkpoint'], row['scope'], scratch, enrolled=True, check=check)
        digest = _save_inventory(view, folder, sets)
        record = {'v': 1, 'birth': birth['checkpoint'], 'phase': 'park', 'inventory': digest,
                  'inventoryID': view.volume.identity_at(folder / ('inventory-' + digest)), 'started': []}
        authorized()
        _write(view, intent, record, first=True)
        point('intent')

    def where(role):
        op, slot = _slot(cp, proof, role)
        present = set(os.listdir(op))
        require('manifest' in present and present <= {'manifest', 'snapshot', PARKED})
        original, parked = cp.storage.slot(op / 'snapshot'), cp.storage.slot(op / PARKED)
        require(not (original and parked) and all(item in (None, slot['snapshotID']) for item in (original, parked)))
        return op, slot, original, parked

    def flush_roles(parked):
        # Read and flush the verified operation descriptors even on replay. An earlier process
        # can have renamed/removed an entry and exited before its containing-directory fsync.
        for role in ROLES:
            op, slot, original, observed = where(role)
            wanted = slot['snapshotID'] if parked else None
            require(original is None and observed == wanted)
            entries = {'manifest', PARKED} if parked else {'manifest'}
            with cp.storage.folder(op, slot['operationID']) as fd:
                os.fsync(fd)
                require(set(os.listdir(fd)) == entries and where(role)[2:] == (None, wanted))

    if record['phase'] == 'park':
        for role in ROLES:
            op, slot, original, parked = where(role)
            require(bool(original) != bool(parked))
            name = 'snapshot' if original else PARKED
            actual = _inventory(view, cp, proof, role, name, expected=sets[role], check=check, point=point)
            require(actual == sets[role])
        if any(where(role)[2] is not None for role in ROLES):
            _retired_software(view, program, plan, verify_contents=True)
        for role in ROLES:
            op, slot, original, parked = where(role)
            if original:
                authorized()
                cp.storage.move(op/'snapshot', op/PARKED, slot['snapshotID'], slot['operationID'],
                                slot['operationID'], view.engine.driver.assert_quiet)
                point('parked-' + role)
        authorized()
        flush_roles(True)
        record = dict(record, phase='purge')
        _write(view, intent, record)
        point('purge')

    # Verify both sets of survivors before starting more irreversible work in either role.
    for role in ROLES:
        op, slot, original, parked = where(role)
        require(original is None and (parked is not None or role in record['started']))
        if parked:
            actual = _inventory(view, cp, proof, role, PARKED, expected=sets[role], check=check, point=point)
            if role not in record['started']:
                require(actual == sets[role])
    # The external kept package may also have changed after a previous or interrupted verified
    # software retirement. Check it again at the irreversible boundary after surveying survivors.
    if any(where(role)[3] is not None for role in ROLES):
        _retired_software(view, program, plan, verify_contents=True)
    for role in ROLES:
        authorized()
        op, slot, original, parked = where(role)
        require(original is None and (parked is not None or role in record['started']))
        if parked:
            if role not in record['started']:
                record = dict(record, started=record['started'] + [role])
                _write(view, intent, record)
                point('starting-' + role)
            _inventory(view, cp, proof, role, PARKED, expected=sets[role], purge=True, check=check, point=point)
            point('removed-' + role)
    flush_roles(False)
    record = dict(record, phase='done')
    _write(view, intent, record)
    point('done')
    _forget_inventory(view, folder, record)
    return True


def after_verified_update(view, result, *, verify_latest, budget=None, fault=None):
    """Sole intended caller is the signed issuer during its actual completed handoff; failures defer maintenance."""
    point = fault or (lambda _: None)
    budget = budget or Budget()
    try:
        require(isinstance(result, dict) and result.get('state') == 'committed' and result.get('reason') == 'handoff'
                and result.get('stamped') is True and result.get('transaction') == view.engine.driver.tx)
        with view.engine.driver.require_custody():
            chain, protected = _current(view)
            head = chain[0]
            cp, proof, row, birth = _bind(view, head)
            top = view.root / 'prospective-checkpoint-retention-v1'
            _folder(top)
            folder = top/head.transaction
            _folder(folder)
            marker = folder/'birth.json'
            with tempfile.TemporaryDirectory(prefix='zeroos-checkpoint-inventory-', dir='/private/tmp') as temp:
                scratch = Path(temp)
                if os.path.lexists(marker):
                    require(_read(view, marker) == birth)
                else:
                    _write(view, marker, birth, first=True)
                    point('birth')
                by_target = {entry.target: entry for entry in chain}
                kept, retired = [], 0
                for plan in chain[1:]:
                    if retired >= 2 or not budget.left():
                        break
                    job = top / plan.transaction
                    if plan.previous in protected or not os.path.lexists(job/'birth.json'):
                        continue
                    private_directory(job)
                    try:
                        retired += int(_retire(view, head, plan, by_target.get(plan.previous), job, scratch, budget, verify_latest, point))
                    except (ValueError, OSError, RetentionHold, KeyError, TypeError, subprocess.SubprocessError) as refusal:
                        kept.append(hold_reason(refusal, 'checkpoint-set-unverified'))
                return {'retiredPairs': retired, 'held': kept, 'latestKept': True}
    except (ValueError, OSError, KeyError, TypeError, RetentionHold, subprocess.SubprocessError) as refusal:
        return {'retiredPairs': 0, 'hold': hold_reason(refusal, 'checkpoint-inventory-unverified')}
