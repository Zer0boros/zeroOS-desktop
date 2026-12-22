"""Read the selected engine floor while the enrolled installer owns the update locks."""
from dataclasses import dataclass
import os
import re

from installer_engine_floor import _issuer, read_floor, read_witness
from installer_enrollment import _archive_digest, read_enrollment, verified_enrollment
from installer_fresh import FRESH_ATTEMPT
from installer_fresh_engine_floor import FLOOR, WITNESSES, _directory, _scratch
from installer_issuer_runtime import ISSUER_ID
from installer_legacy_evidence import read_legacy_artifact_hashes
from installer_maintenance_engine import CutoverRefusal, TX, digest, read_file
from installer_production_issuer import InstalledCutover
from installer_signing_trust import SigningDescriptor, read_manifest_signing, same_line


HOLD = 'This installer could not verify the update history. Nothing was changed. Keep zeroOS closed.'
_TEMP = re.compile(r'([a-f0-9]{32})\.tmp-[a-f0-9]{32}')


def _require(ok):
    if not ok:
        raise CutoverRefusal(HOLD)


def _settled(witnesses, floor, floor_pin, history, original, receipt):
    """Check all settlements on a public Fresh line. A journal alone cannot select a floor."""
    fresh = [(pin, body) for pin, body in witnesses.values() if body['kind'] == 'fresh']
    _require(len(fresh) == 1)
    first_pin, first = fresh[0]
    _require(first['target'] == original and first['settlement'] == {
        'nonce':first['transaction'], 'receiptSHA256':receipt})
    attempts = {attempt.tx:attempt for attempt in history.attempts}
    _require(first['transaction'] not in attempts)

    # Count committed edges from the authenticated history, regardless of which witnesses survived.
    required = set(history.committed)
    recorded = witnesses.keys() - {first['transaction']}
    _require(required <= recorded)
    _require(recorded <= attempts.keys())
    previous_by_settlement = {}
    latest = history.committed[-1] if history.committed else None
    for attempt in history.attempts:
        if attempt.tx not in recorded:
            continue
        _, witness = witnesses[attempt.tx]
        _require(witness['kind'] == 'update' and attempt.action != 'place-apps' and attempt.reached_checks_passed
                 and witness['target'] == attempt.target
                 and witness['settlement']['journalBinding'] == attempt.binding)
        reference = witness['priorFloor']
        _require(reference is not None and previous_by_settlement.setdefault(attempt.prior_commit, reference) == reference)
        # A rollback may leave new folder IDs. It still references the settlement
        # at the start of its attempt, just like every other attempt from that state.
        if attempt.prior_commit == latest:
            _require(attempt.state in ('rolled-back', 'aborted') and reference == floor_pin)
        else:
            _require(reference != floor_pin)
    _require(len(set(previous_by_settlement.values())) == len(previous_by_settlement))

    if latest is None:
        _require(history.tip == original and floor['settledBy'] == first_pin and floor['floor'] == first['issuer']['engine'])
    else:
        pin, witness = witnesses[latest]
        _require(attempts[latest].state == 'committed' and history.tip == witness['target']
                 and floor['settledBy'] == pin and floor['floor'] == floor['writer']['engine']
                 and witness['issuer']['engine'] <= floor['floor'])


@dataclass
class StoreObservation:
    floor_pin: str
    floor: dict
    witnesses: dict
    file_ids: dict
    scratch: tuple


def _read_record(path, parse, volume, root, key, reference, team, device):
    observed = volume.identity_at(path)
    _require(observed and observed[0] == device)
    raw = read_file(path, 8192)
    body = parse(raw, key, volume, root, reference, expected_team=team)
    _require(volume.identity_at(path) == observed)
    return tuple(observed), digest(raw), body


def _scratch_observation(fd, name, owner, support):
    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
    _require(_scratch(info))
    return (support, name, owner, info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _observe_store(driver, volume, key, reference, team, device, support_fd, witness_fd):
    root, support = driver.root, driver.root.parent
    def record(path, parse):
        return _read_record(path, parse, volume, root, key, reference, team, device)
    floor_id, floor_pin, floor = record(support / FLOOR, read_floor)
    file_ids = {FLOOR:floor_id}
    witnesses = {}
    scratch = []
    for name in sorted(os.listdir(witness_fd)):
        if name.endswith('.json'):
            tx = name[:-5]
            _require(TX.fullmatch(tx))
            member_id, pin, witness = record(support / WITNESSES / name, read_witness)
            _require(witness['transaction'] == tx)
            file_ids[name] = member_id
            witnesses[tx] = (pin, witness)
        else:
            owner = _TEMP.fullmatch(name)
            _require(owner)
            scratch.append(_scratch_observation(witness_fd, name, owner[1], False))
    prefix = FLOOR + '.'
    for name in sorted(os.listdir(support_fd)):
        if name.startswith(prefix):
            owner = _TEMP.fullmatch(name[len(prefix):])
            _require(owner)
            scratch.append(_scratch_observation(support_fd, name, owner[1], True))
    return StoreObservation(floor_pin, floor, witnesses, file_ids, tuple(scratch))


def _verified_scratch(store, history, *, pending_without_witness=None):
    attempts = {attempt.tx:attempt for attempt in history.attempts}
    for in_support, _, owner, *_ in store.scratch:
        if owner in store.witnesses:
            # Final members have already been bound to an exact finished transaction.
            continue
        if owner == pending_without_witness:
            _require(not in_support)
            continue
        attempt = attempts.get(owner)
        # A cut before the final witness rename can leave only the private temporary
        # member. It cannot have started a floor write without a final witness.
        _require(not in_support and attempt is not None and attempt.action != 'place-apps' and attempt.reached_checks_passed
                 and attempt.state in ('rolled-back', 'aborted'))


def selected_floor(driver, volume, key, reference, running_issuer):
    """New public admission only. The issuer supplies independent signed inputs under custody.

    A missing floor never authorizes an update here. The bounded 69203 bridge needs
    its own verified predecessor proof before its first update can be enabled.
    """
    _require(driver.request.action == 'update')
    return _verified_floor(driver, volume, key, reference, running_issuer, recovering=False)


def missing_apps_install_floor(driver, volume, key, reference, running_issuer, verified_start):
    """Observe the ordinary settled floor for an Install over both missing app slots."""
    from installer_starting_release import VerifiedStart
    _require(driver.request.action == 'install' and type(verified_start) is VerifiedStart
             and verified_start.previous == driver.request.previous and verified_start.manifest == driver.prior)
    return _verified_floor(driver, volume, key, reference, running_issuer, recovering=False,
                           absent_start=verified_start)


def recovery_prior_floor(driver, volume, key, reference, running_issuer):
    """Prove the predecessor of the exact pending attempt before its first final witness."""
    _require(driver.request.action == 'recover')
    return _verified_floor(driver, volume, key, reference, running_issuer, recovering=True)


def _verified_floor(driver, volume, key, reference, running_issuer, *, recovering, absent_start=None):
    from installer_floor_history import PendingFloorRecovery, floor_history
    try:
        with driver.require_custody():
            line = driver.expected_signing
            _require(driver.request.schema == 3 and type(line) is SigningDescriptor and line.kind == 'developer-id'
                     and dict(line.identifiers).get('issuer') == ISSUER_ID)
            _require(same_line(read_manifest_signing(driver.incoming), line)
                     and same_line(read_manifest_signing(driver.prior), line))
            support, root = driver.root.parent, driver.root
            witnesses = support / WITNESSES
            support_id, root_id, witness_id = (volume.identity_at(p) for p in (support, root, witnesses))
            _require(support_id and root_id and witness_id and support_id[0] == root_id[0] == witness_id[0])
            legacy = InstalledCutover(driver, key)
            with (_directory(support, volume, support_id) as (support_fd, check_support),
                  _directory(witnesses, volume, witness_id) as (witness_fd, check_folder)):
                def observe():
                    check_support()
                    check_folder()
                    _require(volume.identity_at(root) == root_id and not os.path.lexists(support / FRESH_ATTEMPT))
                    _require(verified_enrollment(legacy, volume) == reference)
                    seal, seal_digest = read_enrollment(root, key, volume)
                    artifacts = read_legacy_artifact_hashes(driver)
                    _require(len(artifacts['apps']) == 1 and not artifacts['checkpoints']
                             and seal['archive'] == _archive_digest({}, artifacts))
                    receipt = next(iter(artifacts['apps'].values()))
                    history = floor_history(driver, volume, key, reference, seal, recovering=recovering)
                    _require(history.tip == driver.old_hash)
                    store = _observe_store(driver, volume, key, reference, line.team, root_id[0], support_fd, witness_fd)
                    _settled(store.witnesses, store.floor, store.floor_pin, history, seal['installed'], receipt)
                    if recovering:
                        _require(driver.tx not in store.witnesses)
                    _verified_scratch(store, history, pending_without_witness=driver.tx if recovering else None)
                    return history, store, seal_digest

                first = observe()
                if absent_start is not None:
                    from installer_starting_release import verify_absent_runtime
                    seal, seal_digest = read_enrollment(root, key, volume)
                    _require(seal_digest == first[2] and driver.prior_zvid is None and not driver.publish_zvid
                             and volume.identity_at(driver.slots['zvid']) is None)
                    folders = {'applications':seal['folders']['applications'],
                               'data':volume.identity_at(driver.data), 'config':volume.identity_at(driver.config)}
                    _require(verify_absent_runtime(driver.home, driver.applications, absent_start,
                               expected_signing=line, volume=volume, settled_folders=folders) == driver.old_slots['runtime'])
                elif not recovering:
                    driver._assert_pair(driver.prior)
                current = running_issuer()
                _issuer(current, line.team)
                if not recovering:
                    _require(current['executableSHA256'] == driver.incoming['cutover']['issuerSHA256'])
                _require(current['engine'] >= first[1].floor['floor'] and observe() == first)
                return first[1].floor_pin
    except PendingFloorRecovery:
        raise
    except (OSError, ValueError, TypeError, KeyError) as error:
        raise CutoverRefusal(HOLD) from error
