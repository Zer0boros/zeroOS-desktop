"""Offline oMLX updates for a fixed, disposable native Controller scope.

The signed caller holds the component lock from prepare through native approval
and apply. This backend never runs the oMLX executable or accepts a destination
inside the real installation. Ordinary launch and recovery do not read its journal.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import subprocess
import uuid

from backup_inventory import _rename_restore_exclusive
from installer_component_artifacts import (
    ComponentArtifactError, canonical_path, fingerprint, hash_artifact,
    stable_file, valid_digest, version_tuple,
)
from installer_component_retention import Retained, bind_archive, prune_archives
from installer_fixture_scope import component_test_root
from installer_transaction import _identity, _sync, _write
from installer_zvid import _inventory
from rollback_kit import inventory_digest


_APP = 'oMLX.app'
_IDENTIFIER = 'app.omlx'
_INTERPRETER = 'Python/cpython-3.11/bin/python3.11'
_TEAM = re.compile(r'[A-Z0-9]{10}\Z')
_CDHASH = re.compile(r'[0-9a-f]{40}\Z')
_OPERATION = re.compile(r'candidate-[0-9a-f]{32}\Z')
_ENV = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}
_MAX_BUNDLE_BYTES = 4 * 1024**3
_FRONTIERS = {
    'prepared': (0,), 'retaining': (0, 1), 'publishing': (0, 1, 2),
    'checking': (2,), 'committed': (2,), 'reverting': (0, 1, 2), 'rolled-back': (0,),
}


class OmlxUpdateError(ValueError):
    """A bounded component status suitable for the Controller."""


def _private(path):
    try:
        canonical_path(path)
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700 or info.st_uid != os.getuid():
            raise OmlxUpdateError('The oMLX update needs a private folder.')
        return [info.st_dev, info.st_ino]
    except (OSError, ComponentArtifactError):
        raise OmlxUpdateError('The oMLX update folder is unavailable.') from None


def _root(value):
    try:
        root = component_test_root(value)
    except (OSError, ValueError, TypeError):
        raise OmlxUpdateError('The oMLX update is restricted to a disposable test folder.') from None
    _private(root)
    return root


def _command(arguments, message, *, timeout=180):
    try:
        result = subprocess.run(
            arguments, check=True, capture_output=True, stdin=subprocess.DEVNULL, env=_ENV, timeout=timeout,
        )
        if len(result.stdout) + len(result.stderr) > 256 * 1024:
            raise OmlxUpdateError(message)
        return result
    except (OSError, subprocess.SubprocessError):
        raise OmlxUpdateError(message) from None


def _volume(path, parent_device):
    info = path.lstat()
    return stat.S_ISDIR(info.st_mode) and info.st_dev != parent_device


@contextmanager
def _read_only_image(image, mount):
    mount.mkdir(mode=0o700)
    parent_device = _private(mount.parent)[0]
    failure = 'The approved oMLX image could not be mounted read-only.'
    try:
        result = _command([
            '/usr/bin/hdiutil', 'attach', str(image), '-readonly', '-verify',
            '-mount', 'required', '-mountpoint', str(mount), '-noautoopen', '-nobrowse', '-plist',
        ], failure)
        try:
            entities = plistlib.loads(result.stdout)['system-entities']
            mounted = [item['mount-point'] for item in entities if 'mount-point' in item]
            if (mounted != [str(mount)] or not _volume(mount, parent_device)
                    or not os.statvfs(mount).f_flag & os.ST_RDONLY):
                raise OmlxUpdateError(failure)
        except (ValueError, TypeError, KeyError, AttributeError, OSError, plistlib.InvalidFileException):
            raise OmlxUpdateError(failure) from None
        yield mount / _APP
    finally:
        if _volume(mount, parent_device):
            _command(['/usr/bin/hdiutil', 'detach', str(mount)],
                     'The temporary oMLX image could not be detached.', timeout=60)
            if _volume(mount, parent_device):
                raise OmlxUpdateError('The temporary oMLX image is still attached.')


def _identity_pair(value):
    return isinstance(value, list) and len(value) == 2 and all(type(item) is int and item > 0 for item in value)


def _signature_field(display, key, pattern):
    values = [line[len(key) + 1:] for line in display.splitlines() if line.startswith(key + '=')]
    if len(values) != 1 or not pattern.fullmatch(values[0]):
        raise OmlxUpdateError('The oMLX application signature could not be verified.')
    return values[0]


def _read_bundle(path, pin=None, *, team=None):
    """Bind the vendor seal and a bounded file inventory without running the bundle."""
    try:
        path = canonical_path(path)
        root_fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            identity = _identity(path)
            if [os.fstat(root_fd).st_dev, os.fstat(root_fd).st_ino] != identity:
                raise OmlxUpdateError('The oMLX application moved during verification.')
            info = path / 'Contents' / 'Info.plist'
            with stable_file(info, 64 * 1024) as (file, count):
                metadata = file.read(count)
            value = plistlib.loads(metadata)
            if value['CFBundleIdentifier'] != _IDENTIFIER:
                raise OmlxUpdateError('The selected application is not oMLX.')
            version = value['CFBundleShortVersionString']
            version_tuple(version)
            if pin is not None:
                seal = path / 'Contents' / '_CodeSignature' / 'CodeResources'
                interpreter = path / 'Contents' / 'Resources' / _INTERPRETER
                with stable_file(interpreter, _MAX_BUNDLE_BYTES) as (file, _):
                    executable = os.fstat(file.fileno()).st_mode & 0o111
                if (version != pin.version or hashlib.sha256(metadata).hexdigest() != pin.app_info_sha256
                        or hash_artifact(seal, expected_size=pin.app_seal_bytes) != pin.app_seal_sha256
                        or not executable):
                    raise OmlxUpdateError('The oMLX application differs from the signed release.')
            rows, _ = _inventory(root_fd, max_entries=100_000, max_bytes=_MAX_BUNDLE_BYTES)
            for row in rows:
                if row['mode'] & (stat.S_ISUID | stat.S_ISGID):
                    raise OmlxUpdateError('The oMLX application contains an unsupported file mode.')
                if row['type'] == 'symlink' and (Path(row['target']).is_absolute()
                        or not (path / row['path']).resolve(strict=True).is_relative_to(path)):
                    raise OmlxUpdateError('The oMLX application contains an outside link.')
            requirement = ('identifier "app.omlx" and anchor apple generic'
                           ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists')
            if team is not None:
                if not _TEAM.fullmatch(team):
                    raise OmlxUpdateError('The previous oMLX vendor is unknown.')
                requirement += f' and certificate leaf[subject.OU] = "{team}"'
            failure = 'The oMLX application signature could not be verified.'
            _command(['/usr/bin/codesign', '--verify', '--deep', '--strict', '--all-architectures',
                      '-R=' + requirement, str(path)], failure)
            signature = _command(['/usr/bin/codesign', '--display', '--verbose=4',
                                  '--arch', 'arm64', str(path)], failure)
            display = (signature.stdout + signature.stderr).decode('utf-8', 'replace')
            cdhash = _signature_field(display, 'CDHash', _CDHASH)
            vendor = _signature_field(display, 'TeamIdentifier', _TEAM)
            if ((pin is not None and cdhash != pin.app_cdhash) or (team is not None and vendor != team)
                    or _identity(path) != identity or canonical_path(path) != path):
                raise OmlxUpdateError('The oMLX application signature differs from the approved app.')
            return {'id': identity, 'version': version, 'sha256': inventory_digest(rows),
                    'cdhash': cdhash, 'team': vendor}
        finally:
            os.close(root_fd)
    except OmlxUpdateError:
        raise
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, plistlib.InvalidFileException):
        raise OmlxUpdateError('The oMLX application could not be verified.') from None


def _image_binding(stage, root, pin):
    if (pin.component != 'omlx' or len(pin.artifacts) != 1 or pin.app_bundle_id != _IDENTIFIER
            or not valid_digest(pin.app_info_sha256) or not valid_digest(pin.app_seal_sha256)
            or not isinstance(pin.app_cdhash, str)
            or not _CDHASH.fullmatch(pin.app_cdhash)):
        raise OmlxUpdateError('There is no signed oMLX component pin.')
    stage = Path(stage).absolute()
    if root not in stage.parents:
        raise OmlxUpdateError('The approved oMLX image is outside the disposable folder.')
    _private(stage)
    asset = pin.artifacts[0]
    if Path(asset.name).name != asset.name or not asset.name.endswith('.dmg'):
        raise OmlxUpdateError('The oMLX disk image pin is invalid.')
    image = stage / asset.name
    try:
        before = image.lstat()
        if (stat.S_IMODE(before.st_mode) != 0o400 or before.st_uid != os.getuid()
                or hash_artifact(image, expected_size=asset.size) != asset.sha256
                or fingerprint(image.lstat()) != fingerprint(before)):
            raise OmlxUpdateError('The approved oMLX image changed before use.')
        return image, list(fingerprint(before))
    except (OSError, ComponentArtifactError):
        raise OmlxUpdateError('The approved oMLX image could not be verified.') from None


def _bundle_binding(value):
    if (not isinstance(value, dict) or set(value) != {'id', 'version', 'sha256', 'cdhash', 'team'}
            or not _identity_pair(value['id']) or not valid_digest(value['sha256'])
            or not isinstance(value['cdhash'], str) or not _CDHASH.fullmatch(value['cdhash'])
            or not isinstance(value['team'], str) or not _TEAM.fullmatch(value['team'])):
        raise OmlxUpdateError('The recorded oMLX app identity could not be verified.')
    version_tuple(value['version'])
    return value


class _Update:
    def __init__(self, root, pin, record, *, stage=None, recovery=False, terminal=None):
        self.root = root
        self.pin = pin
        self.record = record
        self.stage = stage
        self.recovery = recovery
        self.terminal = terminal
        operation = record['operation']
        self.live = root / 'Applications' / _APP
        self.candidate = root / 'omlx-candidates' / operation / _APP
        self.previous = root / 'omlx-previous' / operation / _APP
        self.receipt = root / 'omlx-component-receipt.json'

    @property
    def binding(self):
        return json.loads(json.dumps({
            'component': 'omlx', 'action': 'recover' if self.recovery else 'update',
            'version': self.pin.version, 'artifactSha256': self.pin.artifacts[0].sha256,
            'record': self.record, 'terminalReceipt': self.terminal[1] if self.terminal else None,
        }, sort_keys=True))

    def _folders(self):
        return [_private(path) for path in (self.root, self.live.parent, self.candidate.parent, self.previous.parent)]

    def _frontier(self, *, verify=True):
        if self._folders() != self.record['folders']:
            raise OmlxUpdateError('An oMLX update folder has changed.')
        old, new = self.record['old'], self.record['new']
        prior_id = old['id'] if old else None
        slots = (self.live, self.candidate, self.previous)
        actual = [_identity(path) for path in slots]
        known = {0: [prior_id, new['id'], None], 2: [new['id'], None, prior_id]}
        if old:
            known[1] = [None, new['id'], prior_id]
        matches = [state for state, identities in known.items() if identities == actual]
        if not matches or matches[0] not in _FRONTIERS[self.record['state']]:
            raise OmlxUpdateError('An oMLX slot contains an unrecognised application.')
        if verify:
            if _read_bundle(slots[actual.index(new['id'])], self.pin, team=new['team']) != new:
                raise OmlxUpdateError('The candidate oMLX app changed.')
            if old and _read_bundle(slots[actual.index(prior_id)], team=new['team']) != old:
                raise OmlxUpdateError('The previous oMLX app changed.')
        return matches[0]

    def _move(self, source, destination, expected):
        self._frontier(verify=False)
        folders = (self.root, self.live.parent, self.candidate.parent, self.previous.parent)
        with ExitStack() as opened:
            descriptors = []
            for parent in (source.parent, destination.parent):
                fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                opened.callback(os.close, fd)
                info = os.fstat(fd)
                if [info.st_dev, info.st_ino] != self.record['folders'][folders.index(parent)]:
                    raise OmlxUpdateError('An oMLX update folder has changed.')
                descriptors.append(fd)
            source_fd, destination_fd = descriptors
            candidate = os.stat(source.name, dir_fd=source_fd, follow_symlinks=False)
            if not stat.S_ISDIR(candidate.st_mode) or [candidate.st_dev, candidate.st_ino] != expected:
                raise OmlxUpdateError('An oMLX application was replaced.')
            _rename_restore_exclusive(source_fd, source.name, destination_fd, destination.name)
            os.fsync(source_fd)
            os.fsync(destination_fd)

    def _write_state(self, state):
        self.record = {**self.record, 'state': state}
        _write(self.receipt, self.record)

    def _recover(self):
        at = self._frontier()
        if self.record['state'] == 'rolled-back':
            return 'recovered'
        self._write_state('reverting')
        if at == 2:
            self._move(self.live, self.candidate, self.record['new']['id'])
            at = self._frontier(verify=False)
        if at == 1:
            self._move(self.previous, self.live, self.record['old']['id'])
        if self._frontier() != 0:
            raise OmlxUpdateError('The previous oMLX state could not be verified.')
        self._write_state('rolled-back')
        return 'recovered'

    def _verify_terminal(self):
        if self.terminal is None:
            if os.path.lexists(self.receipt):
                raise OmlxUpdateError('An unexpected oMLX update receipt appeared.')
        elif _terminal_receipt(self.root) != self.terminal:
            raise OmlxUpdateError('The earlier oMLX receipt changed after preparation.')

    def _archive_terminal(self):
        record, expected = self.terminal
        history = self.root / 'omlx-receipt-history'
        history.mkdir(mode=0o700, exist_ok=True)
        history_id = _private(history)
        name = record['operation'] + '.json'
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        with ExitStack() as opened:
            source = os.open(self.root, flags)
            opened.callback(os.close, source)
            destination = os.open(history, flags)
            opened.callback(os.close, destination)
            for fd, identity in ((source, self.record['folders'][0]), (destination, history_id)):
                info = os.fstat(fd)
                if [info.st_dev, info.st_ino] != identity:
                    raise OmlxUpdateError('The oMLX receipt folder changed.')
            current = os.stat(self.receipt.name, dir_fd=source, follow_symlinks=False)
            if list(fingerprint(current)) != expected['identity']:
                raise OmlxUpdateError('The earlier oMLX receipt was replaced.')
            _rename_restore_exclusive(source, self.receipt.name, destination, name)
            os.fsync(destination)
            os.fsync(source)
        if record['state'] == 'rolled-back':
            try:
                bind_archive(self.root,'omlx',record['operation'],history/name,
                             [expected['identity'][:2],expected['sha256']],
                             self.root/'omlx-candidates'/record['operation']/_APP,
                             record['folders'][2],record['new']['id'])
            except (OSError, ValueError):
                # The exact archive remains available without pruning authority.
                pass

    def cleanup(self):
        """Only discard this attempt's exact unpublished vendor copy."""
        if self.recovery or self.record['state'] != 'prepared':
            return
        if not os.path.lexists(self.candidate.parent) and not os.path.lexists(self.previous.parent):
            return
        if os.path.lexists(self.receipt):
            # Any active receipt for this attempt, or an unrecognised one, wins
            # over cleanup. An unchanged historical terminal receipt is safe.
            if self.terminal is None or _read_record(self.root)[1] != self.terminal[1]:
                return
        if self._folders() != self.record['folders'] or os.path.lexists(self.previous):
            return
        mount = self.candidate.parent / 'mount'
        if os.path.lexists(mount):
            mount_info = mount.lstat()
            if (not stat.S_ISDIR(mount_info.st_mode) or mount_info.st_dev != self.record['folders'][2][0]
                    or any(mount.iterdir())):
                return
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        if os.path.lexists(self.candidate):
            fd = os.open(self.candidate, flags)
            try:
                info = os.fstat(fd)
                if [info.st_dev, info.st_ino] != self.record['new']['id']:
                    return
                rows, _ = _inventory(fd, max_entries=100_000, max_bytes=_MAX_BUNDLE_BYTES)
                if (inventory_digest(rows) != self.record['new']['sha256']
                        or self._folders() != self.record['folders']
                        or _identity(self.candidate) != self.record['new']['id']):
                    return
                # The scan checked the whole tree and refused any nested volume.
                # Python's fd-based remover never follows vendor symlinks.
                if not shutil.rmtree.avoids_symlink_attacks:
                    raise OmlxUpdateError('The platform cannot clean a private oMLX stage safely.')
                shutil.rmtree(self.candidate)
            finally:
                os.close(fd)
        if mount.is_dir() and not mount.is_symlink():
            mount.rmdir()
        if not any(self.candidate.parent.iterdir()):
            self.candidate.parent.rmdir()
        if not any(self.previous.parent.iterdir()):
            self.previous.parent.rmdir()
        _sync(self.candidate.parent.parent)
        _sync(self.previous.parent.parent)

    def apply(self):
        """Called once after native approval while its exclusive lock is held."""
        if self.recovery:
            current = _load_record(self.root, self.pin)
            if current != self.record:
                raise OmlxUpdateError('The oMLX recovery receipt changed before approval completed.')
            return self._recover()
        self._verify_terminal()
        _, image = _image_binding(self.stage, self.root, self.pin)
        if image != self.record['image']:
            raise OmlxUpdateError('The approved oMLX image changed before publication.')
        self._frontier()
        old, new = self.record['old'], self.record['new']
        if old and all(old[key] == new[key] for key in ('version', 'sha256', 'cdhash', 'team')):
            self.cleanup()
            return 'already-current'
        if self.terminal is not None:
            self._archive_terminal()
        self._write_state('prepared')
        try:
            if old:
                self._write_state('retaining')
                self._move(self.live, self.previous, old['id'])
                self._frontier(verify=False)
            self._write_state('publishing')
            self._move(self.candidate, self.live, new['id'])
            self._write_state('checking')
            self._frontier()
            self._write_state('committed')
        except Exception:
            self.record = _load_record(self.root, self.pin)
            if self.record['state'] == 'committed':
                self._frontier()
                return 'updated'
            self._recover()
            raise OmlxUpdateError('The oMLX update failed and the prior state was restored.') from None
        return 'updated'


def _read_record(root, pin=None, *, archive=None):
    try:
        with stable_file(archive if archive is not None else root/'omlx-component-receipt.json', 8192) as (file, count):
            info = os.fstat(file.fileno())
            if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
                raise OmlxUpdateError('The oMLX recovery receipt is not private.')
            raw = file.read(count)
            value = json.loads(raw)
            stamp = {'identity': list(fingerprint(info)), 'sha256': hashlib.sha256(raw).hexdigest()}
        if (not isinstance(value, dict) or set(value) != {'schema', 'operation', 'state', 'pin', 'folders',
                                                        'image', 'old', 'new'}
                or type(value['schema']) is not int or value['schema'] != 1
                or not isinstance(value['operation'], str) or not _OPERATION.fullmatch(value['operation'])
                or not isinstance(value['pin'], list) or len(value['pin']) != 3
                or not valid_digest(value['pin'][1]) or not isinstance(value['pin'][2], str)
                or not _CDHASH.fullmatch(value['pin'][2])
                or pin is not None and value['pin'] != [pin.version, pin.artifacts[0].sha256, pin.app_cdhash]
                or value['state'] not in _FRONTIERS
                or not isinstance(value['folders'], list) or len(value['folders']) != 4
                or not all(_identity_pair(item) for item in value['folders'])
                or len({tuple(item) for item in value['folders']}) != 4
                or not isinstance(value['image'], list) or len(value['image']) != 7
                or not all(type(item) is int and item >= 0 for item in value['image'])):
            raise OmlxUpdateError('The oMLX recovery receipt is invalid.')
        new = _bundle_binding(value['new'])
        if new['version'] != value['pin'][0] or new['cdhash'] != value['pin'][2]:
            raise OmlxUpdateError('The oMLX recovery receipt belongs to a different release.')
        if value['old'] is not None:
            old = _bundle_binding(value['old'])
            if (old['id'] == new['id'] or old['team'] != new['team']
                    or version_tuple(old['version']) > version_tuple(new['version'])):
                raise OmlxUpdateError('The previous app does not match the oMLX recovery receipt.')
        elif value['state'] == 'retaining':
            raise OmlxUpdateError('There is no previous app to retain.')
        return value, stamp
    except OmlxUpdateError:
        raise
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        raise OmlxUpdateError('The oMLX recovery receipt could not be verified.') from None


def _load_record(root, pin):
    return _read_record(root, pin)[0]


def _terminal_receipt(root):
    record, stamp = _read_record(root)
    if record['state'] not in ('committed', 'rolled-back'):
        raise OmlxUpdateError('Recover the interrupted oMLX update before trying again.')
    _Update(root, None, record)._frontier()
    return record, stamp


def prove_previous(root):
    root = _root(root)
    if not os.path.lexists(root/'omlx-component-receipt.json'):
        return False
    record, _ = _terminal_receipt(root)
    return record['state'] == 'committed' or record['old'] is not None


def prepare(root, stage, pin):
    """Prepare the exact disposable app candidates and a fresh-approval binding."""
    root = _root(root)
    image, image_id = _image_binding(stage, root, pin)
    terminal = _terminal_receipt(root) if os.path.lexists(root / 'omlx-component-receipt.json') else None
    operation = 'candidate-' + uuid.uuid4().hex
    record = {'schema': 1, 'operation': operation, 'state': 'prepared', 'image': image_id,
              'pin': [pin.version, pin.artifacts[0].sha256, pin.app_cdhash]}
    update = _Update(root, pin, record, stage=stage, terminal=terminal)
    for path in (update.live.parent, update.candidate.parent.parent, update.previous.parent.parent):
        path.mkdir(mode=0o700, exist_ok=True)
        _private(path)
    for path in (update.candidate.parent, update.previous.parent):
        path.mkdir(mode=0o700)
    record['folders'] = update._folders()
    if len({item[0] for item in record['folders']}) != 1:
        raise OmlxUpdateError('The oMLX update folders must share a volume.')
    with _read_only_image(image, update.candidate.parent / 'mount') as application:
        mounted = _read_bundle(application, pin)
        if os.path.lexists(update.candidate):
            raise OmlxUpdateError('The oMLX staging slot is already occupied.')
        _command(['/usr/bin/ditto', '-X', '--rsrc', '--extattr', '--qtn', '--acl',
                  str(application), str(update.candidate)],
                 'The approved oMLX application could not be staged.')
    new = _read_bundle(update.candidate, pin)
    if any(new[key] != mounted[key] for key in ('version', 'sha256', 'cdhash', 'team')):
        raise OmlxUpdateError('The staged oMLX application differs from the approved image.')
    if terminal and terminal[0]['new']['team'] != new['team']:
        raise OmlxUpdateError('The oMLX vendor differs from the retained receipt.')
    old = _read_bundle(update.live, team=new['team']) if os.path.lexists(update.live) else None
    if old and version_tuple(old['version']) > version_tuple(new['version']):
        raise OmlxUpdateError('The approved oMLX image would replace a newer version.')
    record.update(old=old, new=new)
    _sync(update.candidate.parent)
    _sync(update.previous.parent)
    _sync(root)
    update._frontier(verify=False)
    return update


def prepare_recovery(root, pin):
    root = _root(root)
    record = _load_record(root, pin)
    if record['state'] == 'committed':
        raise OmlxUpdateError('The oMLX update has already committed.')
    update = _Update(root, pin, record, recovery=True)
    update._frontier()
    return update


def prune_retained(root):
    """Prune only sealed historical rolls while the component worker holds its lock."""
    root = _root(root)
    if not os.path.lexists(root/'omlx-component-receipt.json'):
        return 0
    current, _ = _read_record(root)
    if current['state'] not in ('committed','rolled-back'):
        return 0
    _Update(root,None,current)._frontier(verify=False)
    protected = (current['new']['id'],current['old']['id'] if current['old'] else None)
    history = root/'omlx-receipt-history'

    def resolve(operation, certificate):
        receipt = history/(operation+'.json')
        earlier, stamp = _read_record(root,archive=receipt)
        parent = root/'omlx-candidates'/operation
        if ([stamp['identity'][:2],stamp['sha256']] != certificate['receipt']
                or earlier['state'] != 'rolled-back' or earlier['operation'] != operation
                or earlier['folders'][0] != certificate['root'] or earlier['folders'][2] != certificate['parent']
                or earlier['new']['id'] != certificate['payload'] or earlier['new']['id'] in protected):
            return None
        candidate = earlier['new']
        return Retained(receipt,parent/_APP,lambda path:_read_bundle(path,team=candidate['team'])==candidate)

    return prune_archives(root,'omlx',resolve)
