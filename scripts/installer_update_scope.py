"""Read and bind the existing authenticated scope of an enrolled Update."""
from dataclasses import dataclass
import hmac
import os
from pathlib import Path
import re
import stat

from installer_maintenance_engine import (
    CutoverRefusal, canonical, checked_sha, checked_transaction, private_directory, read_object,
)


REFUSAL = 'The installed update or its recovery could not be verified.'
HELPER_IDENTITY = re.compile(r'[0-9a-f]{64}:[0-9a-f]{40}')


def _scope_mac(key, row):
    return hmac.new(key, b'installed-scope\0' + canonical(row), 'sha256').hexdigest()


# The 205 apps-only Update (gate 2026-12-06, lead decisions A1/A2): one content-addressed runtime
# placement per side, in the shape of installer_runtime_reuse._ENTRY.
APPS_ONLY_SCOPE = 4
RUNTIME_PLACEMENT = ('manifestSHA256', 'inventorySHA256', 'installedDigest',
                     'volumeUUID', 'parentFileID', 'digestFileID')


def _runtime_placement(value, manifest):
    if type(value) is not dict or set(value) != set(RUNTIME_PLACEMENT) or value['manifestSHA256'] != manifest:
        raise CutoverRefusal(REFUSAL)
    for name in RUNTIME_PLACEMENT[:3]:
        checked_sha(value[name])
    for name, bits in (('volumeUUID', 128), ('parentFileID', 64), ('digestFileID', 64)):
        if type(value[name]) is not int or not 0 < value[name] < 1 << bits:
            raise CutoverRefusal(REFUSAL)
    return value


# B4c (b), gate 2026-12-07 §5 and lead decision (2): the user-facing version of the attempt's target
# installer, for the refusal text of any other installer only. Closed charset and length, under the scope
# MAC, never compared for any decision (the package pins decide).
TARGET_VERSION = re.compile(r'[0-9]{1,4}(?:\.[0-9]{1,4}){0,3}')


def target_version(value):
    if type(value) is not str or not TARGET_VERSION.fullmatch(value):
        raise CutoverRefusal(REFUSAL)
    return value


_STORE = re.compile(r'[A-Za-z0-9-]{1,80}')
_EXTERNAL_UUID = re.compile(r'[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}')
_INODE = re.compile(r'[1-9][0-9]{0,19}')


def data_identity_token(value):
    """Startup disk ``[volumeUUID, fileID]`` or ``["external", uuid, inode, storeId]`` (D10 gate item 1)."""
    if (type(value) is list and len(value) == 2 and all(type(n) is int for n in value)
            and 0 < value[0] < 1 << 128 and 0 < value[1] < 1 << 64):
        return value
    if (type(value) is list and len(value) == 4 and value[0] == 'external'
            and all(type(part) is str for part in value[1:]) and _EXTERNAL_UUID.fullmatch(value[1])
            and _INODE.fullmatch(value[2]) and int(value[2]) <= 2**64 - 1 and _STORE.fullmatch(value[3])):
        return value
    raise CutoverRefusal(REFUSAL)


def apps_only_selection(selected):
    """The closed v4 ``selected`` set (D10 gate item 3), written from 205-A on."""
    keys = {'data', 'config', 'zvid', 'dataIdentity', 'dataStore', 'configSha256'}
    if type(selected) is not dict or set(selected) not in (keys, keys | {'adoptedFrom'}):
        raise CutoverRefusal(REFUSAL)
    _absolute_folder(selected['data'])
    _absolute_folder(selected['config'])
    data_identity_token(selected['dataIdentity'])
    checked_sha(selected['configSha256'])
    if (selected['zvid'] != [False, None] or type(selected['zvid'][0]) is not bool
            or type(selected['dataStore']) is not str or not _STORE.fullmatch(selected['dataStore'])):
        raise CutoverRefusal(REFUSAL)
    if 'adoptedFrom' in selected:
        adopted = selected['adoptedFrom']
        if (type(adopted) is not dict or set(adopted) != {'path', 'identity', 'store'}
                or type(adopted['store']) is not str or not _STORE.fullmatch(adopted['store'])):
            raise CutoverRefusal(REFUSAL)
        _absolute_folder(adopted['path'])
        data_identity_token(adopted['identity'])
    return selected


def apps_only_runtime(row):
    """Structure of a schema-4 apps-only scope body. It grants nothing without its scope MAC.

    The launcher has no scope key. It uses only the target placement it reads here and then
    byte-checks that runtime against its own pinned inventory.
    """
    try:
        if (type(row) is not dict
                or set(row) != {'schema','transaction','action','packages','selected','runtime','targetVersion'}
                or type(row['schema']) is not int or row['schema'] != APPS_ONLY_SCOPE
                or row['action'] != 'update-apps' or type(row['packages']) is not list or len(row['packages']) != 2
                or any(type(pins) is not list or len(pins) != 2 for pins in row['packages'])):
            raise CutoverRefusal(REFUSAL)
        runtime = row['runtime']
        if type(runtime) is not dict or set(runtime) != {'prior', 'target'}:
            raise CutoverRefusal(REFUSAL)
        (target, _), (prior, _) = row['packages']
        apps_only_selection(row['selected'])
        target_version(row['targetVersion'])
        _runtime_placement(runtime['target'], checked_sha(target))
        _runtime_placement(runtime['prior'], checked_sha(prior))
    except (TypeError, KeyError, ValueError):
        raise CutoverRefusal(REFUSAL) from None
    return runtime


def _verified_scope(envelope, tx, key, *, allow_missing_apps=False, allow_apps_only=False):
    row = envelope.get('body')
    if set(envelope) != {'body','mac'} or not isinstance(row,dict) or type(row.get('schema')) is not int:
        raise CutoverRefusal(REFUSAL)
    fields = {'schema','transaction','packages','selected'}
    if row['schema'] == 3 and allow_missing_apps is True:
        fields.add('action')
        if row.get('action') not in ('place-apps', 'update-apps-absent'):
            raise CutoverRefusal(REFUSAL)
    elif row['schema'] == APPS_ONLY_SCOPE and allow_apps_only is True:
        fields.update(('action', 'runtime', 'targetVersion'))
        apps_only_runtime(row)
    elif row['schema'] != 1:
        raise CutoverRefusal(REFUSAL)
    if (set(row) != fields or row['transaction'] != tx or not isinstance(envelope['mac'],str)
            or not hmac.compare_digest(envelope['mac'], _scope_mac(key, row))):
        raise CutoverRefusal(REFUSAL)
    selected = row['selected']
    if row['schema'] == APPS_ONLY_SCOPE:
        return row  # apps_only_runtime above checked the closed v4 selection.
    if not isinstance(selected,dict) or set(selected) != {'data','config','zvid'}:
        raise CutoverRefusal(REFUSAL)
    return row


@dataclass(frozen=True)
class EnrolledUpdateScope:
    transaction: str
    incoming_pins: tuple[str, str]
    prior_pins: tuple[str, str]
    data: str
    config: str
    action: str = 'update'  # The existing closed schema proves an ordinary Update.


def _package_pins(entry):
    if type(entry) is not list or len(entry) != 2:
        raise CutoverRefusal(REFUSAL)
    digest, helper = entry
    if type(helper) is not str or not HELPER_IDENTITY.fullmatch(helper):
        raise CutoverRefusal(REFUSAL)
    return checked_sha(digest), helper


def _absolute_folder(value):
    if type(value) is not str or '\0' in value:
        raise CutoverRefusal(REFUSAL)
    path = Path(value)
    if not path.is_absolute() or '..' in path.parts:
        raise CutoverRefusal(REFUSAL)
    return value


def read_enrolled_scope(history, tx, scope_key, *, allow_missing_apps=False, allow_apps_only=False):
    """Use an existing v2 history and its independently derived scope key."""
    checked_transaction(tx)
    if type(scope_key) is not bytes or len(scope_key) != 32:
        raise CutoverRefusal(REFUSAL)
    history = Path(history)
    missing = None
    try:
        directory = private_directory(history)
        try:
            envelope = read_object(history/(tx+'.scope'))
        except FileNotFoundError as error:
            missing = error
        if private_directory(history) != directory:
            raise CutoverRefusal(REFUSAL)
        if missing is None:
            row = _verified_scope(envelope, tx, scope_key, allow_missing_apps=allow_missing_apps,
                                  allow_apps_only=allow_apps_only)
    except (OSError, TypeError, ValueError, RecursionError):
        raise CutoverRefusal(REFUSAL) from None
    if missing is not None:
        raise missing

    return _scope_from_row(tx, row)


def earliest_selection(history, scope_key, volume):
    """The earliest authenticated scope of the history, which names the selected folders; None when empty.

    A 205 apps-only (v4) row records the data path with its ``dataIdentity``. Its path selects only while
    it still names that folder (the identity rule of B3; the moved-folder walk is B5's).
    """
    history = Path(history)
    earliest = next(iter(sorted(history.glob('*.scope'))), None)
    if earliest is None:
        return None
    scope = read_enrolled_scope(history, earliest.stem, scope_key, allow_missing_apps=True, allow_apps_only=True)
    if scope.action == 'update-apps':
        try:
            row = _verified_scope(read_object(earliest), scope.transaction, scope_key, allow_apps_only=True)
        except (OSError, TypeError, ValueError, RecursionError):
            raise CutoverRefusal(REFUSAL) from None
        if row['schema'] != APPS_ONLY_SCOPE or row['selected']['dataIdentity'] != volume.identity_at(Path(scope.data)):
            raise CutoverRefusal(REFUSAL)
    return scope


def _scope_from_row(tx, row):
    packages, selected = row['packages'], row['selected']
    if type(row['schema']) is not int or type(packages) is not list or len(packages) != 2:
        raise CutoverRefusal(REFUSAL)
    incoming, prior = map(_package_pins, packages)
    action = row.get('action', 'update')
    equal_release = incoming[0] == prior[0]
    if (action == 'place-apps' and incoming != prior) or (action != 'place-apps' and equal_release):
        raise CutoverRefusal(REFUSAL)
    zvid = selected['zvid']
    if type(zvid) is not list or len(zvid) != 2 or zvid[0] is not False or zvid[1] is not None:
        raise CutoverRefusal(REFUSAL)
    return EnrolledUpdateScope(tx, incoming, prior, _absolute_folder(selected['data']),
                               _absolute_folder(selected['config']), action)


def publish_missing_apps_scope(history, scope, scope_key, volume, expected_history):
    """Spend the variant's exclusive scope name in an existing, held enrollment history."""
    if (type(scope) is not EnrolledUpdateScope or scope.action not in ('place-apps', 'update-apps-absent')
            or type(scope_key) is not bytes or len(scope_key) != 32):
        raise CutoverRefusal(REFUSAL)
    tx = checked_transaction(scope.transaction)
    row = {'schema': 3, 'transaction': tx, 'action': scope.action,
           'packages': [list(scope.incoming_pins), list(scope.prior_pins)],
           'selected': {'data': scope.data, 'config': scope.config, 'zvid': [False, None]}}
    if _scope_from_row(tx, row) != scope:
        raise CutoverRefusal(REFUSAL)
    _publish_scope(history, tx, canonical({'body': row, 'mac': _scope_mac(scope_key, row)}), volume, expected_history)


def publish_apps_only_scope(history, scope, runtime, scope_key, volume, expected_history, *, selection,
                            target_version):
    """Spend an apps-only Update's exclusive v4 scope (with both runtime placements) before its journal.

    ``selection`` holds ``dataIdentity``, ``dataStore``, ``configSha256`` and, only when adopting
    (B5), ``adoptedFrom``; the closed v4 set is checked before anything is written. ``target_version``
    is the display-only ``targetVersion`` (B4c (b)).
    """
    if (type(scope) is not EnrolledUpdateScope or scope.action != 'update-apps' or type(selection) is not dict
            or type(scope_key) is not bytes or len(scope_key) != 32):
        raise CutoverRefusal(REFUSAL)
    tx = checked_transaction(scope.transaction)
    row = {'schema': APPS_ONLY_SCOPE, 'transaction': tx, 'action': scope.action,
           'packages': [list(scope.incoming_pins), list(scope.prior_pins)],
           'selected': {**selection, 'data': scope.data, 'config': scope.config, 'zvid': [False, None]},
           'runtime': runtime, 'targetVersion': target_version}
    apps_only_runtime(row)
    if _scope_from_row(tx, row) != scope:
        raise CutoverRefusal(REFUSAL)
    _publish_scope(history, tx, canonical({'body': row, 'mac': _scope_mac(scope_key, row)}), volume, expected_history)


def _publish_scope(history, tx, raw, volume, expected_history):
    path = Path(history)
    try:
        private_directory(path)
        directory = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            def check_history():
                private_directory(path)
                if (volume.identity(directory) != expected_history or volume.identity_at(path) != expected_history
                        or not os.path.samestat(os.fstat(directory), path.lstat())):
                    raise CutoverRefusal(REFUSAL)

            check_history()
            name = tx+'.scope'
            flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
            with os.fdopen(os.open(name, flags, 0o600, dir_fd=directory), 'w+b') as handle:
                handle.write(raw)
                handle.flush()
                os.fsync(handle.fileno())
                os.fsync(directory)
                check_history()
                current = os.stat(name, dir_fd=directory, follow_symlinks=False)
                handle.seek(0)
                if (not os.path.samestat(current, os.fstat(handle.fileno())) or current.st_nlink != 1
                        or current.st_uid != os.getuid() or stat.S_IMODE(current.st_mode) != 0o600
                        or handle.read(len(raw)+1) != raw):
                    raise CutoverRefusal(REFUSAL)
        finally:
            os.close(directory)
    except (OSError, RuntimeError):
        raise CutoverRefusal(REFUSAL) from None


def bind_enrolled_start(scope, verified_incoming_pins, verify_listed_start, *, expected_previous=None):
    """Read only the listed predecessor manifest named by the authenticated scope."""
    if (type(scope) is not EnrolledUpdateScope or scope.action != 'update'
            or scope.incoming_pins != verified_incoming_pins):
        raise CutoverRefusal(REFUSAL)
    previous = (None, *scope.prior_pins)
    if expected_previous is not None and previous != expected_previous:
        raise CutoverRefusal(REFUSAL)
    manifest, helper = verify_listed_start(scope.prior_pins[0])
    if type(helper) is not str or helper != scope.prior_pins[1]:
        raise CutoverRefusal(REFUSAL)
    return previous, manifest
