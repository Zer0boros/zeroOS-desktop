"""Read-only inherited maintenance history for a prospective one-login enrollment plan.

The caller supplies the independently verified installed package and holds installation
custody. This partial observation grants no authority to start, resume or recover.
"""
from dataclasses import dataclass
import hmac
import os
import re

from installer_maintenance_engine import (
    CutoverRefusal, TERMINAL, TX, assert_no_cutover_marker, canonical, checked_sha,
    digest, private_directory, read_object,
)
from installer_production_issuer import _verified_scope


@dataclass(frozen=True)
class ObservedLegacyHistory:
    digests: dict
    records: dict


def _identity(pair):
    if not isinstance(pair, list) or len(pair) != 2 or any(type(part) is not int or part <= 0 for part in pair):
        raise CutoverRefusal('An earlier update has an invalid folder identity.')
    return tuple(pair)


# This identifier is reserved for the signed enrollment record. UUID4 update IDs
# cannot generate it. A pre-existing colliding file is refused at initial review.
ENROLLMENT_TX = '00000000000000000000000000000000'


def _files(history, expected_seal=None):
    before = history.lstat()
    names = {}
    for entry in history.iterdir():
        if entry.name == ENROLLMENT_TX + '.json' and expected_seal is not None:
            if digest(canonical(read_object(entry))) != expected_seal:
                raise CutoverRefusal('The installation enrollment record changed.')
            continue
        if entry.stem == ENROLLMENT_TX or not TX.fullmatch(entry.stem) or entry.suffix not in ('.json', '.scope', '.controller', '.api'):
            raise CutoverRefusal('An unknown maintenance record needs review.')
        info = entry.lstat()
        names[(entry.stem, entry.suffix)] = (info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns)
    after = history.lstat()
    if not os.path.samestat(before, after) or before.st_ctime_ns != after.st_ctime_ns:
        raise CutoverRefusal('The maintenance history changed during verification.')
    return names


def _check_lineage(committed, inactive, installed):
    targets = {}
    sources = set()
    for previous, target in committed:
        if target in targets or previous in sources:
            raise CutoverRefusal('Earlier updates do not form one installation history.')
        targets[target] = previous
        sources.add(previous)
    if installed not in targets or installed in sources:
        raise CutoverRefusal('Earlier updates do not end at the installed package.')
    seen = set()
    current = installed
    while current in targets and current not in seen:
        seen.add(current)
        current = targets[current]
    if current in seen or len(seen) != len(committed) or not inactive <= (seen | {current}):
        raise CutoverRefusal('Earlier updates include a disconnected installation history.')


def observe_terminal_history(engine, installed):
    """Return authenticated per-file digests and terminal states without changing any record."""
    with engine._custody():
        return _observe_locked(engine, checked_sha(installed))


def _observe_locked(engine, installed):
    helper = engine.driver.request.previous[2]
    if not isinstance(helper, str) or not re.fullmatch(r'[0-9a-f]{64}:[0-9a-f]{40}', helper):
        raise CutoverRefusal('The verified predecessor lacks a complete helper identity.')
    assert_no_cutover_marker(engine.root, engine.data)
    current_root = tuple(private_directory(engine.root))
    history_identity = private_directory(engine.history)
    current_scope = {role: _identity(pair) for role, pair in engine._directory_scope().items()}
    if history_identity[0] != current_root[0] or any(pair[0] != current_root[0] for pair in current_scope.values()):
        raise CutoverRefusal('All selected folders must be on the verified installation volume.')
    entries = _files(engine.history)
    transactions = sorted({tx for tx, _ in entries})
    results, records, committed, inactive = {}, {}, [], set()
    old_device = None
    for tx in transactions:
        if (tx, '.json') not in entries or (tx, '.scope') not in entries:
            raise CutoverRefusal('An earlier update is missing a matching authenticated record.')
        raw_row = read_object(engine._path(tx))
        row_digest = digest(canonical(raw_row))
        row, plan = engine._authenticated_journal(tx, raw_row)
        state = row['events'][-1]
        old_root = _identity(row['root'])
        if old_device is None:
            old_device = old_root[0]
        if (type(row['schema']) is not int or row['schema'] != 1 or state not in TERMINAL or plan.action != 'update'
                or old_root != (old_device, current_root[1])
                or any(_identity(row['scope'][role]) != (old_device, current_scope[role][1]) for role in current_scope)):
            raise CutoverRefusal('An earlier update is unfinished or belongs to a different selection.')

        envelope = read_object(engine.history / (tx + '.scope'))
        scope = _verified_scope(envelope, tx, engine.receipt_key)
        packages, selected = scope['packages'], scope['selected']
        if (type(scope['schema']) is not int or not isinstance(packages, list) or len(packages) != 2
                or any(not isinstance(pins, list) or len(pins) != 2 for pins in packages)
                or [checked_sha(pins[0]) for pins in packages] != [plan.target, plan.previous]
                or any(pins[1] != helper for pins in packages)
                or not isinstance(selected['zvid'], list) or len(selected['zvid']) != 2
                or type(selected['zvid'][0]) is not bool
                or selected['zvid'][1] is not None and not isinstance(selected['zvid'][1], dict)
                or selected['data'] != str(engine.data) or selected['config'] != str(engine.driver.config)):
            raise CutoverRefusal('The earlier update scope does not match its signed plan.')
        result = {'journal': row_digest, 'scope': digest(canonical(envelope)), 'state': state}
        for role in ('controller', 'api'):
            if (tx, '.' + role) in entries:
                process = read_object(engine.history / (tx + '.' + role))
                if set(process) != {'body', 'mac'} or not isinstance(process['body'], dict):
                    raise CutoverRefusal('The earlier installer process record is invalid.')
                message = canonical([tx, role, process['body']])
                expected = hmac.digest(engine.receipt_key, b'installed-process\0' + message, 'sha256').hex()
                if not hmac.compare_digest(checked_sha(process['mac']), expected):
                    raise CutoverRefusal('The earlier installer process record is unauthenticated.')
                result[role] = digest(canonical(process))
        results[tx] = result
        records[tx] = {'journal': row, 'scope': scope}
        if state == 'committed':
            committed.append((plan.previous, plan.target))
        else:
            inactive.add(plan.previous)

    _check_lineage(committed, inactive, installed)
    assert_no_cutover_marker(engine.root, engine.data)
    if (tuple(private_directory(engine.root)) != current_root or private_directory(engine.history) != history_identity
            or engine._directory_scope() != {role: list(pair) for role, pair in current_scope.items()}
            or _files(engine.history) != entries):
        raise CutoverRefusal('The selected folders or earlier records changed during verification.')
    return ObservedLegacyHistory(results, records)


def read_legacy_hashes(engine, expected_seal):
    """Recheck archived bytes during new-format recovery, independent of mutable live slots."""
    checked_sha(expected_seal)
    history_id = private_directory(engine.history)
    names = _files(engine.history, expected_seal)
    result = {}
    for tx, extension in sorted(names):
        row = read_object(engine.history / (tx + extension))
        result.setdefault(tx, {})[extension] = digest(canonical(row))
    if _files(engine.history, expected_seal) != names or private_directory(engine.history) != history_id:
        raise CutoverRefusal('The maintenance archive changed.')
    return result


def archive_hashes(observation):
    extensions = {'journal': '.json', 'scope': '.scope', 'api': '.api', 'controller': '.controller'}
    return {tx: {extensions[name]: pin for name, pin in values.items() if name in extensions}
            for tx, values in observation.digests.items()}
