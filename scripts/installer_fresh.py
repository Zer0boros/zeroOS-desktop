"""Finder-only fresh Setup composition; never updates, adopts, or removes state."""
from contextlib import contextmanager
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import signal
import stat
import subprocess
import sys
import time
import uuid

import installer_apply
import native_installation as installer
import qualification
from desktop_release import resolve_owned_node
from installer_finder import _progress, single_finder_writer, screen
from installer_issuer_runtime import issuer_bundle
from installer_maintenance_engine import (
    MAX_RECORD, canonical, checked_sha, private_directory, place_record, replace_record, read_object, remove_if,
)
from installer_maintenance_transport import inspect_process
from installer_plan import BLOCKERS, inspect_plan
from installer_transaction import RECEIPT_NAME, assert_no_pending, report
from release_preflight import installed_release

ERRORS = (OSError, ValueError, TypeError, KeyError, RuntimeError, subprocess.SubprocessError)
FRESH_PAYLOAD = Path('Contents/Resources/fresh-package')
OFFER_SECONDS = 600
FRESH_ATTEMPT = 'finder-fresh-attempt.json'
FRESH_INVENTORY_PARTIAL = '.finder-fresh-attempt.inventory.partial'
MAX_KEPT_MANIFEST = 4*1024*1024


class InstallCancelled(ValueError):
    """F6 (gate 2026-12-07-205-install-cancel §4.4): the Owner's Cancel at P0-P4, or a Decline. Nothing was installed."""


class InstallStopped(ValueError):
    """F6 §4.1: a Cancel read at S1, after the commit and before the seal. Finish completes the installation."""


def verified_inputs(package, *, sealed_members=None):
    root, pin, helper = package
    options = {} if sealed_members is None else {'sealed_members': sealed_members}
    manifest = installer.verify_package(root, pin, helper, **options)
    installer.verify_fresh_package_form(root, manifest)
    profile = manifest['releaseProfile']
    if not installer.installable_profile(profile) or profile['schema'] != 3:
        raise ValueError('Fresh Setup requires a production account binding.')
    policy = profile['identity']
    if policy['schema'] != 2:
        raise ValueError('Fresh Setup requires an account-free production policy.')
    actual = qualification.actual_account()
    home = qualification.real(Path(actual['home']),actual['uid'],'directory')
    applications = installer.deployment_destination(manifest['installationProfile'],profile,manifest['localSigning'])
    # 206 fix 8 (gate 2026-12-08-206-data-folder-name): the one data folder, the same name Check looks for.
    if applications != Path('/Applications') or policy['workspace'] != 'ZeroOS':
        raise ValueError('Fresh Setup requires the supported fixed destination.')
    return home, installer.directory(applications), manifest


def offer_path(home, package):
    folder = home/installer.SUPPORT/'finder-fresh-offers'
    folder.mkdir(mode=0o700,exist_ok=True)
    private_directory(folder)
    return folder/(installer.digest(package[1])+'.json')


def blocked(plan=None):
    detail = 'This installer requires a new workspace and empty normal installation destinations. Existing files are preserved.'
    if plan and plan.get('blockers'):
        detail = ' '.join(BLOCKERS.get(code,'This installation check needs attention.') for code in plan['blockers'])
    return screen('blocked','Setup needs attention',detail)


def fresh_plan(package):
    value = inspect_plan(package[0],package[1],helper=package[2])
    return value, value.get('path')=='fresh' and value.get('status')=='plan-only' and value.get('blockers')==[]


def attempt_path(home):
    # Account-wide, not package-specific: a different delivery cannot bypass an
    # interrupted Setup. No public action removes an incomplete attempt.
    return home/installer.SUPPORT/'finder-fresh-attempt.json'


def admit_setup(home, applications, manifest):
    """Held-lock checks; never recursively test-lock installation.lock."""
    slots = installer.targets(applications,home,manifest['releaseID'])
    from identity_selection import DATA_FOLDER

    workspace = manifest['releaseProfile']['identity']['workspace']
    occupied = (qualification.zeroos_workspace_present(home)
                if workspace == DATA_FOLDER else os.path.lexists(home/workspace))
    if occupied or any(os.path.lexists(path) for path in slots.values()):
        raise ValueError('A fresh destination became occupied.')
    releases = slots['runtime'].parent
    if os.path.lexists(releases) and any(installer.directory(releases).iterdir()):
        raise ValueError('An earlier runtime is present.')
    assert_no_pending(home/installer.SUPPORT/'installer-history')
    qualification.require_free_ports()


def admit_unified_setup(home, applications, manifest):
    """The verified unified branch repeats C12 while holding the installation lock."""
    import login_binding
    from installer_floor_paths import require_no_floor_evidence

    support = home/installer.SUPPORT
    for name in ('installer-cutover', 'installer-history',
                 login_binding.RECORD, login_binding.PARTIAL, FRESH_ATTEMPT, FRESH_INVENTORY_PARTIAL):
        if os.path.lexists(support/name):
            raise ValueError('Earlier installer files are present.')
    with _fresh_fence_directory(support) as parent:
        require_no_floor_evidence(parent)
        admit_setup(home, applications, manifest)
        require_no_floor_evidence(parent)
        with _private_child(parent, 'installer-starting') as kept:
            if kept is None:
                return None
            if os.listdir(kept):
                raise ValueError('Earlier installer files are present.')
            identity = _check_child(parent, 'installer-starting', kept)
            return identity.st_dev, identity.st_ino


@contextmanager
def _fresh_fence_directory(support):
    identity = private_directory(support)
    fd = os.open(support, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if [info.st_dev, info.st_ino] != identity or not os.path.samestat(info, support.lstat()):
            raise ValueError('Fresh setup storage changed.')
        yield fd
    finally:
        os.close(fd)


def _check_child(parent, name, child):
    """Verify the current directory entry through a pinned parent."""
    from login_binding import _same_entry

    info = os.fstat(child)
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700
            or not _same_entry(parent, name, info)):
        raise ValueError('The private installer folder changed or is unsafe.')
    return info


@contextmanager
def _private_child(parent, name):
    try:
        child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    except FileNotFoundError:
        yield None
        return
    except OSError as exc:
        raise ValueError('The private installer folder could not be verified.') from exc
    try:
        _check_child(parent, name, child)
        yield child
    finally:
        os.close(child)


def _declared_file(path, temporary, raw):
    return {'path':str(path), 'temporary':str(temporary), 'size':len(raw), 'sha256':hashlib.sha256(raw).hexdigest()}


def read_unified_install_offer(home, package, token):
    """Check the scoped Check→Install offer without introducing a write."""
    folder = home/installer.SUPPORT/'finder-fresh-offers'
    private_directory(folder)
    path = folder/(checked_sha(package[1])+'.json')
    offer = read_object(path)
    if (set(offer) != {'version','token','created'} or type(offer['version']) is not int
            or offer['version'] != 1 or type(offer['created']) is not int
            or not 0 <= time.time()-offer['created'] <= OFFER_SECONDS
            or type(offer['token']) is not str or not re.fullmatch('[a-f0-9]{64}', offer['token'])
            or type(token) is not str or not re.fullmatch('[a-f0-9]{64}', token)
            or not hmac.compare_digest(token, offer['token'])):
        raise ValueError('The Fresh install offer expired or changed.')
    return path, offer


def unified_install_approval(package, uid, volume, attempt_nonce):
    """Bind the install approval to the issuer's current, process-local observation."""
    _, manifest, helper = package
    if (type(uid) is not int or uid <= 0 or uid != os.getuid()
            or type(volume) is not list or len(volume) != 2
            or type(volume[0]) is not int or not 0 < volume[0] < 1 << 128
            or type(volume[1]) is not int or not 0 < volume[1] < 1 << 64
            or type(helper) is not str or not re.fullmatch('[a-f0-9]{64}:[a-f0-9]{40}', helper)
            or type(attempt_nonce) is not str or not re.fullmatch('[a-f0-9]{32}', attempt_nonce)):
        raise ValueError('The Fresh install approval has invalid scope.')
    body = {'domain':'zeroos/install-approval/v1', 'action':'install',
            'manifest':checked_sha(manifest), 'helper':helper, 'uid':uid,
            'volume':volume, 'attemptNonce':attempt_nonce}
    return hashlib.sha256(canonical(body)).hexdigest()


def _stable_volume_identity(identity, volume_uuid):
    return (type(identity) is list and len(identity) == 2
            and type(identity[0]) is int and identity[0] == volume_uuid
            and type(identity[1]) is int and 0 < identity[1] < 1 << 64)


def _validate_apply_anchor(anchor, volume_uuid):
    refusal = 'The Fresh Apply anchor could not be verified.'
    if (type(anchor) is not dict or set(anchor) != {'version', 'receipt', 'selection', 'parents'}
            or type(anchor['version']) is not int or anchor['version'] != 1
            or type(anchor['receipt']) is not str or not RECEIPT_NAME.fullmatch(anchor['receipt'])):
        raise ValueError(refusal)
    selection, parents = anchor['selection'], anchor['parents']
    if (type(selection) is not dict
            or set(selection) != {'configSHA256', 'configIdentity', 'workspaceIdentity', 'identitySHA256'}
            or type(parents) is not dict or set(parents) != {'applications', 'support', 'releases', 'history'}):
        raise ValueError(refusal)
    checked_sha(selection['configSHA256'])
    checked_sha(selection['identitySHA256'])
    identities = [selection['configIdentity'], selection['workspaceIdentity'], parents['applications'], parents['support']]
    identities.extend(parents[role] for role in ('releases', 'history') if parents[role] is not None)
    if any(not _stable_volume_identity(identity, volume_uuid) for identity in identities):
        raise ValueError(refusal)


def _validate_fence(row, support):
    import login_binding

    fields = {'schema', 'manifestSHA256', 'helperIdentity', 'started', 'approval', 'attemptNonce',
              'dataVolumeUUID', 'loginRecord', 'keptManifest', 'setupState', 'setupInventory',
              'setupInventoryTemporary', 'applyAnchor'}
    refusal = 'The Fresh setup attempt could not be verified.'
    if (type(row) is not dict or set(row) != fields or type(row['schema']) is not int or row['schema'] != 2
            or type(row['dataVolumeUUID']) is not int or not 0 < row['dataVolumeUUID'] < 1 << 128
            or type(row['started']) is not int or row['started'] < 0
            or row['setupInventoryTemporary'] != FRESH_INVENTORY_PARTIAL
            or not isinstance(row['helperIdentity'], str) or not re.fullmatch('[a-f0-9]{64}:[a-f0-9]{40}', row['helperIdentity'])
            or not isinstance(row['attemptNonce'], str) or not re.fullmatch('[a-f0-9]{32}', row['attemptNonce'])):
        raise ValueError(refusal)
    pin = checked_sha(row['manifestSHA256'])
    checked_sha(row['approval'])
    kept = support/'installer-starting'
    expected = ((row['loginRecord'], support/login_binding.RECORD, support/login_binding.PARTIAL, login_binding.MAX_RECORD),
                (row['keptManifest'], kept/(pin+'.json'), kept/('.'+pin+'.json.partial'), MAX_KEPT_MANIFEST))
    for declaration, final, temporary, limit in expected:
        if (type(declaration) is not dict or set(declaration) != {'path', 'temporary', 'size', 'sha256'}
                or declaration['path'] != str(final) or declaration['temporary'] != str(temporary)
                or type(declaration['size']) is not int or not 0 < declaration['size'] <= limit):
            raise ValueError(refusal)
        checked_sha(declaration['sha256'])
    if row['keptManifest']['sha256'] != pin:
        raise ValueError(refusal)
    if (row['setupState'] in ('not-started', 'started') and row['setupInventory'] is None
            and row['applyAnchor'] is None):
        return
    inventory = row['setupInventory']
    if row['setupState'] != 'inventory-recorded' or type(inventory) is not list or not inventory:
        raise ValueError(refusal)
    _validate_apply_anchor(row['applyAnchor'], row['dataVolumeUUID'])
    names = set()
    for entry in inventory:
        if (type(entry) is not dict or set(entry) != {'path', 'type', 'identity', 'size', 'sha256'}
                or type(entry['path']) is not str or '\0' in entry['path'] or Path(entry['path']).is_absolute()
                or '..' in Path(entry['path']).parts or Path(entry['path']).as_posix() != entry['path']
                or entry['path'] in names or type(entry['size']) is not int or entry['size'] < 0
                or not _stable_volume_identity(entry['identity'], row['dataVolumeUUID'])):
            raise ValueError(refusal)
        if entry['type'] == 'file':
            if entry['path'] == '.':
                raise ValueError(refusal)
            checked_sha(entry['sha256'])
        elif entry['type'] != 'directory' or entry['sha256'] is not None:
            raise ValueError(refusal)
        names.add(entry['path'])
    if inventory[0]['path'] != '.':
        raise ValueError(refusal)


def _read_fence(directory, support):
    from login_binding import _read_bytes

    raw, observed = _read_bytes(directory, FRESH_ATTEMPT, os.getuid(), MAX_RECORD)
    row = json.loads(raw)
    _validate_fence(row, support)
    if canonical(row) != raw:
        raise ValueError('The Fresh setup attempt is not the canonical record.')
    return row, observed


def read_unified_attempt(support):
    """Observe the fence without making it actionable or discarding interruption residue."""
    with _fresh_fence_directory(support) as directory:
        row, _ = _read_fence(directory, support)
        return row


def _write_fence_member(directory, name, raw, *, limit=MAX_RECORD):
    from login_binding import _same_entry

    if len(raw) > limit:
        raise ValueError('The Fresh setup inventory exceeds the supported bound.')
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    fd = os.open(name, flags, 0o600, dir_fd=directory)
    with os.fdopen(fd, 'wb') as handle:
        os.fchmod(fd, 0o600)
        handle.write(raw)
        handle.flush()
        os.fsync(fd)
        observed = os.fstat(fd)
        if observed.st_uid != os.getuid() or observed.st_nlink != 1 or not _same_entry(directory, name, observed):
            raise ValueError('The Fresh setup record changed before publication.')
        return observed


def _require_absent_fence_scratch(directory):
    try:
        os.stat(FRESH_INVENTORY_PARTIAL, dir_fd=directory, follow_symlinks=False)
    except FileNotFoundError:
        return
    raise ValueError('Earlier Fresh setup inventory publication is present.')


def require_unified_attempt(support, expected):
    """Match the whole approved fence and refuse partial residue under the caller's held locks."""
    from login_binding import _same_entry

    with _fresh_fence_directory(support) as directory:
        _require_absent_fence_scratch(directory)
        current, observation = _read_fence(directory, support)
        _require_absent_fence_scratch(directory)
        if (canonical(current) != canonical(expected)
                or not _same_entry(directory, FRESH_ATTEMPT, observation)
                or not os.path.samestat(os.fstat(directory), support.lstat())):
            raise ValueError('The approved Fresh attempt changed.')
        return current


def begin_unified_attempt(home, support, package, expected_login, manifest_bytes, approval, attempt_nonce, volume_uuid):
    """Record the approved attempt before its login and manifest writes, under its held locks."""
    import login_binding

    pin = checked_sha(package[1])
    if (support != home/installer.SUPPORT or not isinstance(manifest_bytes,bytes)
            or not 0 < len(manifest_bytes) <= MAX_KEPT_MANIFEST
            or hashlib.sha256(manifest_bytes).hexdigest() != pin
            or login_binding._validated(expected_login)['uid'] != os.getuid()
            or expected_login['home'] != str(home)):
        raise ValueError('Fresh setup inputs changed.')
    kept = support/'installer-starting'
    row = {'schema':2, 'manifestSHA256':pin, 'helperIdentity':package[2], 'started':int(time.time()),
           'approval':approval, 'attemptNonce':attempt_nonce, 'dataVolumeUUID':volume_uuid,
           'loginRecord':_declared_file(support/login_binding.RECORD, support/login_binding.PARTIAL, canonical(expected_login)),
           'keptManifest':_declared_file(kept/(pin+'.json'), kept/('.'+pin+'.json.partial'), manifest_bytes),
           'setupState':'not-started', 'setupInventory':None, 'setupInventoryTemporary':FRESH_INVENTORY_PARTIAL,
           'applyAnchor':None}
    _validate_fence(row, support)
    with _fresh_fence_directory(support) as directory:
        _require_absent_fence_scratch(directory)
        _write_fence_member(directory, FRESH_ATTEMPT, canonical(row))
        os.fsync(directory)
        if _read_fence(directory, support)[0] != row:
            raise ValueError('The approved Fresh attempt changed before Setup.')
    return row


def advance_unified_attempt(support, prior, state, inventory=None, *, apply_anchor=None):
    """Durably publish one forward fence transition. Keep any interrupted scratch."""
    from login_binding import _same_entry

    if (prior['setupState'], state) not in (('not-started','started'), ('started','inventory-recorded')):
        raise ValueError('The Fresh setup state cannot advance.')
    row = dict(prior, setupState=state, setupInventory=inventory, applyAnchor=apply_anchor)
    _validate_fence(row, support)
    with _fresh_fence_directory(support) as directory:
        _require_absent_fence_scratch(directory)
        current, previous = _read_fence(directory, support)
        if current != prior:
            raise ValueError('The approved Fresh attempt changed.')
        scratch = _write_fence_member(directory, FRESH_INVENTORY_PARTIAL, canonical(row))
        confirmed, observation = _read_fence(directory, support)
        if (confirmed != prior or not os.path.samestat(previous, observation)
                or not _same_entry(directory, FRESH_INVENTORY_PARTIAL, scratch)
                or not os.path.samestat(os.fstat(directory), support.lstat())):
            raise ValueError('The Fresh setup record changed before publication.')
        os.replace(FRESH_INVENTORY_PARTIAL, FRESH_ATTEMPT, src_dir_fd=directory, dst_dir_fd=directory)
        os.fsync(directory)
        if _read_fence(directory, support)[0] != row:
            raise ValueError('The Fresh setup transition could not be confirmed.')
    return row


def clear_unified_attempt(support, sealed_attempt, *, fence_file_id=None, _read_completed=None):
    """Clear the exact completed attempt after the seal self-check, under the Finder mutex."""
    from login_binding import _same_entry

    with _fresh_fence_directory(support) as directory:
        _require_absent_fence_scratch(directory)
        read_completed = _read_fence if _read_completed is None else _read_completed
        current, previous = read_completed(directory, support)
        if (current != sealed_attempt or current['setupState'] != 'inventory-recorded'
                or (fence_file_id is not None and previous.st_ino != fence_file_id)
                or not _same_entry(directory, FRESH_ATTEMPT, previous)
                or not os.path.samestat(os.fstat(directory), support.lstat())):
            raise ValueError('The completed Fresh setup attempt changed.')
        os.unlink(FRESH_ATTEMPT, dir_fd=directory)
        os.fsync(directory)


_EXISTING_KEPT_COPIES = object()


def write_kept_manifest(support, pin, raw, *, admitted_directory=_EXISTING_KEPT_COPIES):
    """Keep the supplied, independently pinned manifest without replacing an earlier copy."""
    from backup_inventory import _rename_restore_exclusive
    from login_binding import _read_bytes, _same_entry

    checked_sha(pin)
    if type(raw) is not bytes or not 0 < len(raw) <= MAX_KEPT_MANIFEST or hashlib.sha256(raw).hexdigest() != pin:
        raise ValueError('The verified package manifest changed.')
    final, partial = pin+'.json', '.'+pin+'.json.partial'
    uid = os.getuid()
    with _fresh_fence_directory(support) as parent:
        if admitted_directory is None:
            # Fresh admission observed absence. An intervening mkdir is a refusal.
            os.mkdir('installer-starting', mode=0o700, dir_fd=parent)
        elif admitted_directory is _EXISTING_KEPT_COPIES:
            # The established kept-copy writer can also replay earlier writes.
            try:
                os.mkdir('installer-starting', mode=0o700, dir_fd=parent)
            except FileExistsError:
                pass
        fd = os.open('installer-starting', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        try:
            directory = _check_child(parent, 'installer-starting', fd)
            if (admitted_directory is not _EXISTING_KEPT_COPIES
                    and (os.listdir(fd) or admitted_directory not in (None, (directory.st_dev, directory.st_ino)))):
                raise ValueError('The kept manifest folder is unavailable.')
            os.fsync(parent)
            try:
                existing, _ = _read_bytes(fd, final, uid, MAX_KEPT_MANIFEST)
            except FileNotFoundError:
                existing = None
            if existing is not None and (admitted_directory is not _EXISTING_KEPT_COPIES or existing != raw):
                raise ValueError('The kept manifest differs from the verified package.')
            try:
                contents, observed = _read_bytes(fd, partial, uid, len(raw))
            except FileNotFoundError:
                pass
            else:
                if (admitted_directory is not _EXISTING_KEPT_COPIES or not raw.startswith(contents)
                        or not _same_entry(fd, partial, observed)):
                    raise ValueError('An unverified manifest temporary file is present.')
                os.unlink(partial, dir_fd=fd)
                os.fsync(fd)
            if existing is None:
                staged = _write_fence_member(fd, partial, raw, limit=MAX_KEPT_MANIFEST)
                if (not _same_entry(parent, 'installer-starting', directory)
                        or (admitted_directory is not _EXISTING_KEPT_COPIES and set(os.listdir(fd)) != {partial})
                        or not _same_entry(fd, partial, staged)):
                    raise ValueError('The kept manifest changed before publication.')
                _rename_restore_exclusive(fd, partial, fd, final)
            os.fsync(fd)
            if (not _same_entry(parent, 'installer-starting', directory)
                    or (admitted_directory is not _EXISTING_KEPT_COPIES and set(os.listdir(fd)) != {final})
                    or not os.path.samestat(os.fstat(parent), support.lstat())
                    or _read_bytes(fd, final, uid, MAX_KEPT_MANIFEST)[0] != raw):
                raise ValueError('The kept manifest could not be verified.')
        finally:
            os.close(fd)


def write_unified_records(support, attempt, expected_login, manifest_bytes, *, admitted_directory=_EXISTING_KEPT_COPIES):
    """Materialize only the bytes predeclared by the current approved fence."""
    import login_binding

    if (login_binding._validated(expected_login)['uid'] != os.getuid()
            or Path(expected_login['home'])/installer.SUPPORT != support
            or attempt['setupState'] != 'not-started'
            or read_unified_attempt(support) != attempt
            or os.path.lexists(support/FRESH_INVENTORY_PARTIAL)):
        raise ValueError('The current Fresh setup attempt changed.')
    expected = ((attempt['loginRecord'], canonical(expected_login)), (attempt['keptManifest'], manifest_bytes))
    for declaration, raw in expected:
        if type(raw) is not bytes or len(raw) != declaration['size'] or hashlib.sha256(raw).hexdigest() != declaration['sha256']:
            raise ValueError('Fresh setup no longer matches the predeclared bytes.')
    login_binding.create(expected_login)
    if read_unified_attempt(support) != attempt:
        raise ValueError('The approved Fresh attempt changed before keeping its manifest.')
    write_kept_manifest(support, attempt['manifestSHA256'], manifest_bytes, admitted_directory=admitted_directory)


def observe_unified_setup(workspace, volume, volume_uuid):
    """Inventory the exhausted Setup child's own workspace under the held lock."""
    if not workspace.is_absolute() or workspace.parent.resolve(strict=True) != workspace.parent:
        raise ValueError('The Fresh workspace parent changed.')
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    rows = []
    remaining = MAX_RECORD

    def inspect(name, relative, parent=None, depth=0):
        nonlocal remaining
        if depth > 64 or remaining <= 0:
            raise ValueError('The Fresh setup inventory exceeds the supported bound.')
        fd = os.open(name, flags, dir_fd=parent)
        try:
            first = os.fstat(fd)
            identity = volume.identity(fd)
            if first.st_uid != os.getuid() or identity[0] != volume_uuid:
                raise ValueError('A Fresh setup item is outside the verified login or volume.')
            kind = 'directory' if stat.S_ISDIR(first.st_mode) else 'file'
            digest = None
            if kind == 'file':
                if relative == '.' or not stat.S_ISREG(first.st_mode) or first.st_nlink != 1:
                    raise ValueError('A Fresh setup item has unsafe custody.')
                hasher = hashlib.sha256()
                for chunk in iter(lambda: os.read(fd, 256*1024), b''):
                    hasher.update(chunk)
                digest = hasher.hexdigest()
            row = {'path':relative, 'type':kind, 'identity':identity, 'size':first.st_size, 'sha256':digest}
            remaining -= len(canonical(row)) + 1
            if remaining <= 0:
                raise ValueError('The Fresh setup inventory exceeds the supported bound.')
            rows.append(row)
            if kind == 'directory':
                entries = sorted(os.listdir(fd))
                for child in entries:
                    inspect(child, child if relative == '.' else relative+'/'+child, parent=fd, depth=depth+1)
                if sorted(os.listdir(fd)) != entries:
                    raise ValueError('The Fresh workspace changed during inspection.')
            last = os.fstat(fd)
            named = os.stat(name, dir_fd=parent, follow_symlinks=False)
            if (not os.path.samestat(first, last) or not os.path.samestat(last, named)
                    or first.st_size != last.st_size or first.st_ctime_ns != last.st_ctime_ns
                    or volume.identity(fd) != identity):
                raise ValueError('A Fresh setup item changed during inspection.')
        finally:
            os.close(fd)

    inspect(workspace, '.')
    return rows


def group_gone(group):
    try:
        os.killpg(group,0)
    except ProcessLookupError:
        return True
    except PermissionError:
        return False
    return False


def run_setup_child(command, cwd, environment, *, timeout=120):
    """One owned session, including Setup's synchronous Python descendants."""
    process = subprocess.Popen(command,cwd=cwd,env=environment,stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
    failure = None
    try:
        if process.wait(timeout=timeout)!=0:
            failure = 'Fresh Setup failed.'
    except subprocess.TimeoutExpired:
        failure = 'Fresh Setup timed out.'
    finally:
        # An exited parent with a remaining writer is also a failed Setup.
        # Never publish based on the direct parent's exit status alone.
        if not group_gone(process.pid):
            failure = failure or 'A Setup descendant outlived its parent.'
            for sig in (signal.SIGTERM,signal.SIGKILL):
                try:
                    os.killpg(process.pid,sig)
                except ProcessLookupError:
                    break
                except PermissionError:
                    break
                deadline = time.monotonic()+2
                while time.monotonic()<deadline:
                    process.poll()  # reap our exact direct child
                    if group_gone(process.pid):
                        break
                    time.sleep(.02)
                if group_gone(process.pid):
                    break
        if not group_gone(process.pid):
            raise ValueError('Setup process retirement is unproven; retain the attempt fence.')
        process.wait()
    if failure:
        raise ValueError(failure)


def run_setup(package, home, manifest):
    runtime = package[0]/'releases'/manifest['releaseID']
    node = resolve_owned_node(runtime)
    workspace = home/manifest['releaseProfile']['identity']['workspace']
    # The existing Setup writers may write only their new workspace. They cannot
    # import aside assets, access the network or mutate another edition's files.
    policy = '(version 1)\n(allow default)\n(deny network*)\n(deny file-write*)\n'
    policy += '(allow file-write* (subpath '+json.dumps(str(workspace))+'))\n'
    command = ['/usr/bin/sandbox-exec','-p',policy,str(node),'--import',
               str(runtime/'node_modules/tsx/dist/loader.mjs'),str(runtime/'scripts/qualification-setup.mjs'),'--fresh-only']
    run_setup_child(command,runtime,{'HOME':str(home),'PATH':'/usr/bin:/bin','LC_ALL':'C',
                    'PYTHONDONTWRITEBYTECODE':'1','TSX_DISABLE_CACHE':'1'})
    # The selection owner must observe the freshly created virgin state before
    # publication. It does not infer completion from the Setup process exit alone.
    installer_apply._selection_anchor(runtime,update=False)


def verify_completed(home, applications, manifest, receipt):
    if report(receipt)['state'] != 'committed':
        raise ValueError('Publication has not committed.')
    assert_no_pending(home/installer.SUPPORT/'installer-history')
    value, _, _ = installed_release(home,applications,trusted=manifest)
    if value['status']!='PASS' or value['releaseID']!=manifest['releaseID']:
        raise ValueError('Installed package verification failed.')


@contextmanager
def _approved_unified_setup(package, home, applications, manifest, manifest_bytes, token, volume, authority, *,
                            reverify_payload, progress_enabled=False, cancellation=None):
    """Run the official coordinator's pre-Apply work while its installation lock is held."""
    import login_binding

    login = qualification.actual_account()
    uid = login['uid']
    if (login['home'] != str(home) or authority.fresh_capability() is not True
            or type(manifest_bytes) is not bytes or not 0 < len(manifest_bytes) <= MAX_KEPT_MANIFEST
            or hashlib.sha256(manifest_bytes).hexdigest() != checked_sha(package[1])
            or json.loads(manifest_bytes) != manifest):
        raise ValueError('The verified Fresh installation is unavailable.')
    offer_path_value, offer = read_unified_install_offer(home, package, token)
    attempt_nonce = secrets.token_hex(16)
    mount = volume.mount_identity()
    approval = unified_install_approval(package, uid, mount, attempt_nonce)
    if cancellation is not None:
        cancellation()
    if authority.approve_fresh('install', approval) is not True:
        raise InstallCancelled('The installation was not approved on this computer.')

    with installer.installation_lock(home, uid) as support:
        if (qualification.actual_account() != login or authority.fresh_capability() is not True
                or unified_install_approval(package, uid, volume.mount_identity(), attempt_nonce) != approval
                or read_unified_install_offer(home, package, token) != (offer_path_value, offer)):
            raise ValueError('The approved Fresh installation changed.')
        if reverify_payload() is not True:
            raise ValueError('The verified Fresh package changed after approval.')
        admitted_directory = admit_unified_setup(home, applications, manifest)
        expected = login_binding.expected_record(login, manifest['releaseProfile']['identity']['workspace'])
        if cancellation is not None:
            cancellation()
        remove_if(offer_path_value, offer)
        attempt = begin_unified_attempt(home, support, package, expected, manifest_bytes, approval, attempt_nonce, mount[0])
        if cancellation is not None:
            cancellation(attempt)
        write_unified_records(support, attempt, expected, manifest_bytes, admitted_directory=admitted_directory)
        if cancellation is not None:
            cancellation(attempt)
        started = advance_unified_attempt(support, attempt, 'started')
        _progress(progress_enabled, 4)
        run_setup(package,home,manifest)
        yield started


@contextmanager
def _unified_prepared_attempt(package, home, applications, manifest, manifest_bytes, token, volume, authority, *,
                              reverify_payload, progress_enabled=False, cancellation=None):
    with _unified_prepared_attempt_with_guard(
            package, home, applications, manifest, manifest_bytes, token, volume, authority,
            reverify_payload=reverify_payload, progress_enabled=progress_enabled, cancellation=cancellation) as (original, _):
        yield original


@contextmanager
def _unified_prepared_attempt_with_guard(package, home, applications, manifest, manifest_bytes, token, volume, authority, *,
                                         reverify_payload, progress_enabled=False, cancellation=None):
    """Keep the Finder mutex while the caller publishes and settles the approved attempt."""
    support = home/installer.SUPPORT
    workspace = home/manifest['releaseProfile']['identity']['workspace']
    with single_finder_writer(support) as guard:
        with _approved_unified_setup(
                package, home, applications, manifest, manifest_bytes, token, volume, authority,
                reverify_payload=reverify_payload, progress_enabled=progress_enabled, cancellation=cancellation) as started:
            volume_uuid = started['dataVolumeUUID']
            inventory = observe_unified_setup(workspace, volume, volume_uuid)
            new_receipt_name = str(uuid.uuid4()) + '.json'
            anchor = installer_apply.observe_fresh_apply_anchor(
                home, applications, package, manifest, volume, volume_uuid, new_receipt_name)
            if type(anchor) is not dict or anchor.get('receipt') != new_receipt_name:
                raise ValueError('The Fresh Apply anchor names a different receipt.')
            attempt = advance_unified_attempt(support, started, 'inventory-recorded', inventory, apply_anchor=anchor)
            if installer_apply.observe_fresh_apply_anchor(
                    home, applications, package, manifest, volume, volume_uuid, new_receipt_name) != anchor:
                raise ValueError('The approved Fresh Apply anchor changed.')
            fence = support/FRESH_ATTEMPT
            fence_identity = volume.identity_at(fence)
            attempt = require_unified_attempt(support, attempt)
            if (not _stable_volume_identity(fence_identity, volume_uuid)
                    or volume.identity_at(fence) != fence_identity):
                raise ValueError('The verified Fresh attempt fence changed before Apply.')
            if cancellation is not None:
                cancellation(attempt, last=True)
        _progress(progress_enabled, 5)
        yield (attempt, new_receipt_name, fence_identity), guard


def _publish_unified_fresh(package, home, applications, manifest, manifest_bytes, token, volume, authority, *,
                           reverify_payload, progress_enabled=False):
    """Run a new verified Fresh attempt through publication under one Finder mutex."""
    with _unified_prepared_attempt(
            package, home, applications, manifest, manifest_bytes, token, volume, authority,
            reverify_payload=reverify_payload, progress_enabled=progress_enabled) as (attempt, name, _):
        return installer_apply.apply_fresh_anchored(
            home, applications, package, new_receipt_name=name, attempt=attempt, volume=volume,
            reverify_payload=reverify_payload)


def coordinate(action, token, package, *, progress_enabled=False):
    if action not in ('check','install'):
        raise ValueError('Unknown fresh Setup action.')
    home, applications, manifest = verified_inputs(package)
    installer_apply.require_unmapped_fresh_package(package, manifest)
    _progress(progress_enabled, 3)
    support = home/installer.SUPPORT
    if not os.path.lexists(support):
        plan, eligible = fresh_plan(package)
        if not eligible:
            return blocked(plan)
        installer.make_owned(support,os.getuid())
    try:
        with single_finder_writer(support):
            if os.path.lexists(attempt_path(home)):
                return screen('blocked','An earlier Setup needs inspection',
                    'Keep zeroOS closed. An earlier first-time Setup has not been confirmed complete. The files from that attempt were kept.')
            plan, eligible = fresh_plan(package)
            if not eligible:
                return blocked(plan)
            path = offer_path(home,package)
            if action=='check':
                offer = {'version':1,'token':secrets.token_hex(32),'created':int(time.time())}
                if os.path.lexists(path):
                    read_object(path)
                    replace_record(path,offer)
                else:
                    place_record(path,offer)
                return screen('ready','Install zeroOS',
                    'Install zeroOS and ZER0 build '+manifest['releaseProfile']['buildVersion']+
                    ' in Applications and create a new workspace for this computer account. Models and AI runtime must be provisioned separately.',
                    action='install',token=offer['token'])
            try:
                offer = read_object(path)
                valid = (set(offer)=={'version','token','created'} and offer['version']==1
                    and type(offer['created']) is int and 0<=time.time()-offer['created']<=OFFER_SECONDS
                    and isinstance(offer['token'],str) and re.fullmatch('[a-f0-9]{64}',offer['token'])
                    and isinstance(token,str) and hmac.compare_digest(token,offer['token']))
            except ERRORS:
                valid = False
            if not valid:
                return screen('blocked','Check Setup again','The installation approval expired or changed. Check again before choosing Install.')
            remove_if(path,offer)
            receipt = None
            attempt = {'schema':1,'manifestSHA256':package[1],'helperIdentity':package[2],'started':int(time.time())}
            try:
                with installer.installation_lock(home,os.getuid()):
                    admit_setup(home,applications,manifest)
                    place_record(attempt_path(home),attempt)
                    _progress(progress_enabled, 4)
                    run_setup(package,home,manifest)
                    installer.plan(package[0],package[1],applications,home,expected_helper=package[2])
                _progress(progress_enabled, 5)
                receipt = installer_apply.apply(home,applications,package,confirm_off=True)
                _progress(progress_enabled, 6)
                verify_completed(home,applications,manifest,receipt)
                remove_if(attempt_path(home),attempt)
            except ERRORS as error:
                if isinstance(error,installer_apply.RecordedFailure):
                    receipt = error.path
                fields = {'receipt':receipt.name} if receipt is not None else {}
                return screen('stopped','Setup could not finish',
                    'Keep zeroOS closed. Setup may have created a new workspace or an installation receipt. '
                    'The files from this attempt were kept.',**fields)
            return screen('installed','zeroOS is installed',
                'The verified app pair was installed and passed its isolated startup check. Open zeroOS from Applications to continue first-time setup. '
                'No model or service has been started.',receipt=receipt.name)
    except BlockingIOError:
        return screen('busy','Setup is already running','Let the current installation finish, then check again.')


def serve(action, signer):
    try:
        if not signer or not re.fullmatch('[0-9a-fA-F]{40}',signer):
            raise ValueError('A signed fresh delivery is required.')
        raw = sys.stdin.buffer.read(130)
        progress_enabled = raw.startswith(b'progress\n')
        if progress_enabled:
            raw = raw[len(b'progress\n'):]
        token = raw.decode('ascii')
        if len(raw)>64 or (action=='install' and not re.fullmatch('[a-f0-9]{64}',token)):
            raise ValueError('Invalid fresh Setup action.')
        _progress(progress_enabled, 1)
        binary = Path(inspect_process(os.getpid()).executable)
        bundle = issuer_bundle(binary)
        requirement = ('anchor apple generic and certificate leaf = H"'+signer+'" and '
                       'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier "local.zeroos.installer.entry"')
        subprocess.run(['/usr/bin/codesign','--verify','--strict','-R='+requirement,str(bundle)],
                       stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,check=True,timeout=30)
        # This descriptor and the payload are inside the verified signed carrier.
        # No external path, mutable sidecar, download or caller-supplied pin is used.
        metadata = installer.regular(bundle/'Contents/Resources/fresh-package.json')
        if metadata.stat().st_size>4096:
            raise ValueError('Fresh package descriptor exceeds its bound.')
        delivery = json.loads(metadata.read_bytes())
        if set(delivery)!={'schema','manifestSHA256','keyHelperIdentity'} or delivery['schema']!=1:
            raise ValueError('Fresh package descriptor differs.')
        manifest_pin = installer.digest(delivery['manifestSHA256'])
        helper_pin = delivery['keyHelperIdentity']
        if not isinstance(helper_pin,str) or not re.fullmatch('[a-f0-9]{64}:[a-f0-9]{40}',helper_pin):
            raise ValueError('Fresh helper identity differs.')
        _progress(progress_enabled, 2)
        result = coordinate(action,token,(bundle/FRESH_PAYLOAD,manifest_pin,helper_pin),
                            progress_enabled=progress_enabled)
    except ERRORS:
        result = screen('blocked','Setup could not verify this installer',
                        'Use the complete signed installer prepared for this computer account. No installation was started.')
    print(json.dumps(result,sort_keys=True),flush=True)
    return 0
