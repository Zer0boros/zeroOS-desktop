"""Read-only authenticated settlement history for floor admission under installation custody."""
from collections import defaultdict
from dataclasses import dataclass, replace
import os

from installer_checkpoint_set import CheckpointSet, checkpoint_binding_digest
from installer_enrolled_cutover import EnrolledCutover, STORES, complete_layout
from installer_enrollment import read_enrollment, system_selection, verified_enrollment
from installer_maintenance_engine import APPS_ONLY_DOORS, MARKER, CutoverRefusal, TX, assert_no_cutover_marker, digest, private_directory, read_file
from installer_production_issuer import InstalledCutover, _pending_enrolled_attempt
from installer_transaction import EnrolledReceipts, RECEIPT_NAME


class PendingFloorRecovery(CutoverRefusal):
    """Only the existing transaction may settle; this is never new admission."""


def _require(condition):
    if not condition:
        raise CutoverRefusal('The installation history could not be verified. Nothing was changed. Keep zeroOS closed.')


@dataclass(frozen=True)
class FloorAttempt:
    tx: str
    state: str
    previous: str
    target: str
    binding: str
    start_data: tuple
    start_config: tuple
    end_data: tuple
    end_config: tuple
    reached_checks_passed: bool
    prior_commit: str = None
    action: str = 'update'


@dataclass(frozen=True)
class FloorHistory:
    tip: str
    committed: tuple
    attempts: tuple
    evidence: tuple

    def by_tx(self):
        return {row.tx: row for row in self.attempts}


def _snapshot(driver, volume, *, recovering=False):
    """Pin directory membership and each small piece of evidence without opening user files."""
    root = driver.root
    archive = root.parent/'installer-history'
    root_identity = tuple(volume.identity_at(root))
    pins = [(str(root), root_identity, None, ())]
    volume_id = root_identity[0]

    def observe(path, *, folder=False):
        if folder:
            private_directory(path)
        identity = volume.identity_at(path)
        _require(identity is not None and identity[0] == volume_id)
        content = None if folder else digest(read_file(path))
        entries = tuple(sorted(os.listdir(path))) if folder else ()
        _require(volume.identity_at(path) == identity)
        pins.append((str(path), tuple(identity), content, entries))
        return entries

    def history(folder, enrolled):
        for name in observe(folder, folder=True):
            path = folder/name
            _require(TX.fullmatch(path.stem) and path.suffix in ('.scope', '.json', '.api', '.controller'))
            observe(path)
            if enrolled and path.suffix == '.json':
                # Legacy stamps live in the data root; apps-only Update stamps in control storage.
                for stamp in (driver.data/('.zeroos-maintenance-door-'+path.stem),
                              root/APPS_ONLY_DOORS/('.zeroos-maintenance-door-'+path.stem)):
                    if os.path.lexists(stamp):
                        observe(stamp)

    def checkpoints(folder):
        for name in observe(folder, folder=True):
            _require(TX.fullmatch(name))
            children = observe(folder/name, folder=True)
            _require(children in ((), ('receipt.json',)))
            if children:
                observe(folder/name/'receipt.json')

    for name in observe(archive, folder=True):
        _require(RECEIPT_NAME.fullmatch(name))
        observe(archive/name)
    history(root/'maintenance-history', False)
    checkpoints(root/'checkpoints')
    base = root/'v2'
    if os.path.lexists(base):
        for name in observe(base, folder=True):
            _require(name in STORES)
            if name == 'checkpoints':
                checkpoints(base/name)
            elif name == 'maintenance-history':
                history(base/name, True)
            else:
                for receipt in observe(base/name, folder=True):
                    _require(RECEIPT_NAME.fullmatch(receipt))
                    observe(base/name/receipt)
    if recovering:
        # _pending_enrolled_attempt authenticated their contents and owner.
        # Pin the individual marker files too, including a one-marker crash.
        for marker in (root/'pending.json', driver.data/MARKER):
            if os.path.lexists(marker):
                observe(marker)
    else:
        assert_no_cutover_marker(root, driver.data)
    return tuple(sorted(pins))


def _terminal(engine, key, volume, reference, tx, releases):
    row, plan, _ = engine.read_history_journal(tx)
    events = row['events']
    state = events[-1]
    _require(state in ('committed', 'rolled-back', 'aborted') and row['scope']['releases'] == releases)
    _require(engine._has_stamp(row, plan) == (state == 'committed'))
    start_data = tuple(row['scope']['data'])
    start_config = tuple(row['scope']['config'])
    end_data, end_config = start_data, start_config
    receipts = EnrolledReceipts(engine.root, tx, key, reference, volume)
    if os.path.lexists(receipts.checkpoint_path.parent):
        _require('checkpoint-pending' in events)
    if row['checkpoint'] is not None or os.path.lexists(receipts.checkpoint_path):
        checkpoint = CheckpointSet.for_installed_selection(engine.root.parent, tx, data=engine.data,
                                                            configuration=engine.driver.config, records=receipts)
        proof = checkpoint._load()
        # A crash can publish the checkpoint before recording 'checkpointed'. The
        # resulting authenticated abort can keep that sealed proof, without advancing.
        _require(row['checkpoint'] is None or checkpoint_binding_digest(proof) == row['checkpoint'])
        _require(proof['witness'] == plan.witness)
        for role, slot in proof['slots'].items():
            _require(slot['originalID'] == row['scope'][role] and
                     slot['state'] == ('restored' if state == 'rolled-back' else 'sealed'))
        if state == 'rolled-back':
            end_data = tuple(proof['slots']['data']['snapshotID'])
            end_config = tuple(proof['slots']['config']['snapshotID'])
    return FloorAttempt(tx, state, plan.previous, plan.target, row['binding'], start_data, start_config,
                        end_data, end_config, 'checks-passed' in events, action=plan.action)


def _chain(start, selected, rows, evidence):
    """A rollback can replace both folders while keeping the previous package and its floor."""
    by_start = defaultdict(list)
    for row in rows:
        by_start[(row.previous, row.start_data, row.start_config)].append(row)
    cursor = start
    seen = set()
    attempts = []
    committed = []
    while cursor in by_start:
        _require(cursor not in seen)
        seen.add(cursor)
        following = []
        last_commit = committed[-1] if committed else None
        for row in by_start.pop(cursor):
            attempts.append(replace(row, prior_commit=last_commit))
            target = row.target if row.state == 'committed' else row.previous
            end = (target, row.end_data, row.end_config)
            if end != cursor:
                following.append((row, end))
        if not following:
            break
        _require(len(following) == 1)
        row, cursor = following[0]
        if row.state == 'committed':
            committed.append(row.tx)
        _require(cursor not in seen)
    _require(not by_start and cursor == selected)
    return FloorHistory(cursor[0], tuple(committed), tuple(sorted(attempts, key=lambda row: row.tx)), evidence)


def floor_history(driver, volume, key, reference, seal, *, recovering=False):
    """Return no authority unless every observed outcome and the selected tip agree."""
    with driver.require_custody():
        if not recovering:
            system_selection(driver, volume)
        legacy = InstalledCutover(driver, key)
        actual, _ = read_enrollment(driver.root, key, volume)
        _require(seal == actual and verified_enrollment(legacy, volume) == reference)
        complete = complete_layout(driver.root)
        if recovering:
            _require(complete and driver.request.action == 'recover')
        if complete:
            engine = EnrolledCutover(driver, key, volume, reference)
            # Authenticate the scope, marker and publication before routing a matching attempt.
            pending = _pending_enrolled_attempt(engine, key, volume, reference)
            if recovering:
                _require(pending == driver.tx)
                pending_row, plan = engine._read(pending)
                _require(plan.previous == driver.old_hash and plan.target == driver.new_hash
                         and 'doors-opening' not in pending_row['events']
                         and pending_row['scope']['releases'] == seal['folders']['releases'])
            elif pending is not None:
                raise PendingFloorRecovery('This update needs recovery. Keep zeroOS closed.')
        evidence = _snapshot(driver, volume, recovering=recovering)
        rows = []
        if complete:
            for path in engine.history.glob('*.json'):
                if recovering and path.stem == driver.tx:
                    continue
                rows.append(_terminal(engine, key, volume, reference, path.stem, seal['folders']['releases']))
        start = (seal['installed'], tuple(seal['folders']['data']), tuple(seal['folders']['config']))
        if recovering:
            # The in-flight attempt can already have moved the selected folders.
            # Its verified journal identifies the last settled selection.
            selected = (plan.previous, tuple(pending_row['scope']['data']), tuple(pending_row['scope']['config']))
        else:
            selected = (driver.old_hash, tuple(volume.identity_at(driver.data)), tuple(volume.identity_at(driver.config)))
        _require(_snapshot(driver, volume, recovering=recovering) == evidence)
        return _chain(start, selected, rows, evidence)
