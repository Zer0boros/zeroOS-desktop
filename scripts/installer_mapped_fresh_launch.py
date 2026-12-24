"""Read-only committed Fresh observation for the launcher under its installation lock."""
from hashlib import sha256
import json
import os
from pathlib import Path
from typing import NamedTuple
import uuid

import installer_transaction as tx
from installer_enrollment import _archive_digest, seal_path
from installer_fresh_runtime_receipt import committed_archive_record
from installer_maintenance_engine import canonical, checked_sha, private_directory, read_file
from installer_runtime_contents import DESCRIPTOR, MAX_DESCRIPTOR, RUNTIME, project_runtime_rows, verified_descriptor
from installer_runtime_package import MAX_INVENTORY, _check_tree, _metadata, _opened
import native_installation as installer
from zeroos_doctor import proof_rows


_APPLICATIONS = Path('/Applications')
_ERROR = 'The installed Fresh publication does not match this release.'


def _check(condition):
    if not condition:
        raise ValueError(_ERROR)


class ApplicationsChanged(ValueError):
    """A separate startup proof is required. All other consumers still refuse."""


def _corroborate_seal(seal, path, raw, pin, releases, volume, *, authenticated_digest=None, replacement=None):
    # The launcher has no Keychain authority. The installed seal corroborates the exact
    # receipt bytes here. Only the issuer authenticates the seal for maintenance writes.
    private_directory(seal.parent.parent)
    private_directory(seal.parent)
    seal_raw = read_file(seal)
    if authenticated_digest is not None:
        _check(sha256(seal_raw).hexdigest() == checked_sha(authenticated_digest))
    envelope = json.loads(seal_raw)
    _check(canonical(envelope) == seal_raw and set(envelope) == {'body', 'mac'})
    checked_sha(envelope['mac'])
    body = envelope['body']['enrollment']
    artifacts = {'apps': {uuid.UUID(path.stem).hex: sha256(raw).hexdigest()}, 'checkpoints': {}}
    _check(type(body['format']) is int and body['format'] == 2 and body['installed'] == pin
           and body['folders']['maintenance'] == volume.identity_at(seal.parent.parent)
           and body['folders']['releases'] == volume.identity_at(releases)
           and body['archive'] == _archive_digest({}, artifacts) and read_file(seal) == seal_raw)
    saved = body['folders']['applications']
    current = volume.identity_at(_APPLICATIONS)
    if replacement is None:
        if saved != current:
            raise ApplicationsChanged(_ERROR)
    else:
        _check(authenticated_digest is not None and current == replacement and saved != current
               and type(saved) is list and len(saved) == 2 and type(saved[0]) is int
               and saved[0] == current[0] and type(saved[1]) is int and 0 < saved[1] < 2**64)
    return body


def observe_committed(path, raw, *, home, release, inventory_pin, volume):
    return _committed(path, raw, home=home, release=release, inventory_pin=inventory_pin, volume=volume)


def _committed(path, raw, *, home, release, inventory_pin, volume, replacement=None, digest_pin=None):
    """Corroborate an observation, without reading the enrollment credential or granting recovery."""
    import installer_fresh as fresh
    from installer_mapped_fresh_publication import read_completion_attempt

    row = committed_archive_record(raw)
    placement = row['placement']
    target = placement['target']
    support = home/installer.SUPPORT
    slots = installer.targets(_APPLICATIONS, home, release.name)
    _check(path.parent == support/'installer-history' and slots['runtime'] == release
           and target['inventorySHA256'] == checked_sha(inventory_pin) and placement['uid'] == os.getuid()
           and target['volumeUUID'] == volume.mount_identity()[0])
    receipt_id = volume.identity_at(path)
    _check(receipt_id is not None and tx._read_private_record(path) == raw)
    for step, identity in zip(row['steps'], row['identities']):
        destination = slots[step.removeprefix('publish-')]
        _check(volume.identity_at(destination) == identity and destination.lstat().st_uid == os.getuid())
    if os.path.lexists(support/fresh.FRESH_INVENTORY_PARTIAL):
        raise ValueError(_ERROR)

    pin = target['manifestSHA256']
    private_directory(support/'installer-starting')
    kept = read_file(support/'installer-starting'/(pin+'.json'), fresh.MAX_KEPT_MANIFEST)
    _check(sha256(kept).hexdigest() == pin)
    manifest = json.loads(kept)
    _check(manifest['releaseID'] == release.name and manifest['runtimeInventorySha256'] == inventory_pin)
    with _opened(None, release.parent, directory=True) as (parent, info):
        inventory, _ = _metadata(parent, slots['inventory'].name, info.st_dev, MAX_INVENTORY)
    _check(sha256(inventory).hexdigest() == inventory_pin)
    with _opened(None, release, directory=True) as (shell, info):
        descriptor, _ = _metadata(shell, DESCRIPTOR, info.st_dev, MAX_DESCRIPTOR)
        _check(RUNTIME not in os.listdir(shell))
    rows = list(proof_rows(inventory).values())
    decoded = verified_descriptor(descriptor, rows)
    digest = decoded['installedDigest']
    _check(digest == target['installedDigest'])
    runtime = support/'runtimes'/'mlx'
    for directory in (runtime.parent, runtime):
        private_directory(directory)
    data_uuid = target['volumeUUID']
    _check(volume.identity_at(runtime) == [data_uuid, target['parentFileID']]
           and volume.identity_at(runtime/digest) == [data_uuid, target['digestFileID']]
           and (runtime/digest).lstat().st_uid == os.getuid())

    fence = support/fresh.FRESH_ATTEMPT
    seal = seal_path(support/'installer-cutover')
    has_fence, has_seal = os.path.lexists(fence), os.path.lexists(seal)
    _check(has_fence or has_seal)
    if replacement is not None:
        _check(has_seal and not has_fence)
    if has_fence:
        import installer_apply as apply

        attempt = read_completion_attempt(support)
        _check(attempt['schema'] == 3 and attempt['placement'] == placement
               and attempt['placementSHA256'] == row['placementSHA256']
               and attempt['manifestSHA256'] == pin and attempt['attemptNonce'] == placement['attempt']
               and attempt['applyAnchor']['receipt'] == path.name and attempt['dataVolumeUUID'] == data_uuid)
        staged = installer.staging_slots(support, _APPLICATIONS, release.name, path.stem)
        moves = apply._moves(slots, staged, None, publish_zvid=False, retain_zvid=False)
        _check(all(volume.identity_at(move.source) is None for move in moves))
        parents = tx._fresh_publication_scope(path, moves, volume, data_uuid)
        package = (None, pin, attempt['helperIdentity'])
        _check(fresh.unified_install_approval(package, os.getuid(), volume.mount_identity(),
                                              attempt['attemptNonce']) == attempt['approval'])
        anchors = tx._fresh_anchors([package[1:], None, os.getuid(), attempt['applyAnchor'], {
            'attempt': attempt['attemptNonce'], 'approval': attempt['approval'],
            'placementSHA256': row['placementSHA256'],
        }], parents)
        _check(tx._bound(moves, anchors) == row['binding'] and read_completion_attempt(support) == attempt)
    if has_seal:
        _corroborate_seal(seal, path, raw, pin, release.parent, volume,
                          authenticated_digest=digest_pin, replacement=replacement)
    # This observation now supplies an executable. Match the bytes, not just
    # the installed directory identities, before handing it to the API.
    with _opened(None, runtime, directory=True) as (parent, info):
        _check(volume.identity(parent) == [data_uuid, target['parentFileID']])
        with _opened(parent, digest, directory=True, device=info.st_dev) as (mapped, _):
            _check(volume.identity(mapped) == [data_uuid, target['digestFileID']])
            _check_tree(parent, digest, project_runtime_rows(rows), info.st_dev)
    _check(volume.identity_at(path) == receipt_id and tx._read_private_record(path) == raw
           and os.path.lexists(fence) == has_fence and os.path.lexists(seal) == has_seal)
    return runtime/digest/decoded['interpreter']


class AppsUpdate(NamedTuple):
    fresh: str
    interpreter: Path


def _committed_apps_update(cutover, history, transaction, row, volume):
    """One committed apps-only Update row, its door stamp and its v4 scope, read structurally.

    The launcher has no Keychain key, so no MAC is verified here (as with the seal). The issuer
    authenticated these records when it wrote them; the running runtime is byte-checked below.
    """
    from installer_maintenance_engine import APPS_ONLY_DOORS, APPS_ONLY_FORWARD, Plan, digest, read_object
    from installer_update_scope import apps_only_runtime

    fields = {'schema', 'binding', 'approval', 'root', 'scope', 'plan', 'events', 'reason', 'stamp',
              'checkpoint', 'warnings', 'mac'}
    _check(set(row) == fields and row['schema'] == 2 and row['events'] == list(APPS_ONLY_FORWARD)
           and row['checkpoint'] is None and row['root'] == volume.identity_at(cutover))
    plan = Plan(**row['plan'])
    plan.validate_update_apps()
    for name in ('mac', 'approval', 'stamp'):
        checked_sha(row[name])
    _check(plan.transaction == transaction and row['binding'] == digest(canonical(
        [row['plan'], row['root'], row['approval'], row['stamp']])))
    doors = cutover/APPS_ONLY_DOORS
    private_directory(doors)
    _check(digest(read_file(doors/('.zeroos-maintenance-door-'+transaction), 4096)) == row['stamp'])
    envelope = read_object(history/(transaction+'.scope'))
    _check(set(envelope) == {'body', 'mac'})
    checked_sha(envelope['mac'])
    body = envelope['body']
    runtime = apps_only_runtime(body)
    _check(body['transaction'] == transaction and [pins[0] for pins in body['packages']] == [plan.target, plan.previous]
           and row['scope']['data'] == body['selected']['dataIdentity'])
    return plan, runtime['target']


def observe_apps_update(*, home, release, inventory_pin, volume):
    """Return the committed apps-only Update chain that selected this release, or None.

    205 lead decision A1: the update receipt is the committed ``update-apps`` journal row and its
    v4 scope; installer-history and the enrollment seal stay those of the original Fresh install.
    Rows that never committed select nothing. The selected row must be the end of a single chain of
    committed updates from the sealed Fresh release, so a superseded release refuses.
    """
    import installer_fresh as fresh
    from installer_maintenance_engine import TX, read_object

    support = home/installer.SUPPORT
    cutover = support/'installer-cutover'
    history = cutover/'v2'/'maintenance-history'
    if not os.path.lexists(history):
        return None
    private_directory(cutover)
    private_directory(history)
    edges = {}
    for path in sorted(history.iterdir()):
        if path.suffix != '.json':
            continue
        _check(TX.fullmatch(path.stem))
        row = read_object(path)
        if type(row.get('plan')) is not dict or row['plan'].get('action') != 'update-apps':
            continue
        if type(row.get('events')) is not list or row['events'][-1:] != ['committed']:
            continue
        plan, placement = _committed_apps_update(cutover, history, path.stem, row, volume)
        _check(plan.previous not in edges)
        edges[plan.previous] = (plan.target, placement)
    if not edges:
        return None
    slots = installer.targets(_APPLICATIONS, home, release.name)
    _check(slots['runtime'] == release)
    selected = []
    private_directory(support/'installer-starting')
    for target, placement in edges.values():
        try:
            kept = read_file(support/'installer-starting'/(target+'.json'))
        except FileNotFoundError:
            continue
        _check(sha256(kept).hexdigest() == target)
        manifest = json.loads(kept)
        if manifest['releaseID'] == release.name and manifest['runtimeInventorySha256'] == inventory_pin:
            selected.append((target, placement))
    if not selected:
        return None
    _check(len(selected) == 1)
    target, placement = selected[0]
    seal = seal_path(cutover)
    private_directory(seal.parent)
    envelope = json.loads(read_file(seal))
    fresh_pin = checked_sha(envelope['body']['enrollment']['installed'])
    cursor, seen = fresh_pin, set()
    while cursor in edges:
        _check(cursor not in seen)
        seen.add(cursor)
        cursor = edges[cursor][0]
    _check(cursor == target and len(seen) == len(edges))

    # The mapped runtime that this release will execute: placement, descriptor and exact bytes.
    _check(placement['inventorySHA256'] == checked_sha(inventory_pin))
    _check(not os.path.lexists(support/fresh.FRESH_INVENTORY_PARTIAL) and not os.path.lexists(support/fresh.FRESH_ATTEMPT))
    with _opened(None, release.parent, directory=True) as (parent, info):
        inventory, _ = _metadata(parent, slots['inventory'].name, info.st_dev, MAX_INVENTORY)
    _check(sha256(inventory).hexdigest() == inventory_pin)
    with _opened(None, release, directory=True) as (shell, info):
        descriptor, _ = _metadata(shell, DESCRIPTOR, info.st_dev, MAX_DESCRIPTOR)
        _check(RUNTIME not in os.listdir(shell))
    rows = list(proof_rows(inventory).values())
    decoded = verified_descriptor(descriptor, rows)
    digest = decoded['installedDigest']
    _check(digest == placement['installedDigest'])
    runtime = support/'runtimes'/'mlx'
    for directory in (runtime.parent, runtime):
        private_directory(directory)
    data_uuid = placement['volumeUUID']
    _check(volume.mount_identity()[0] == data_uuid
           and volume.identity_at(runtime) == [data_uuid, placement['parentFileID']]
           and volume.identity_at(runtime/digest) == [data_uuid, placement['digestFileID']]
           and (runtime/digest).lstat().st_uid == os.getuid())
    with _opened(None, runtime, directory=True) as (parent, info):
        _check(volume.identity(parent) == [data_uuid, placement['parentFileID']])
        with _opened(parent, digest, directory=True, device=info.st_dev) as (mapped, _):
            _check(volume.identity(mapped) == [data_uuid, placement['digestFileID']])
            _check_tree(parent, digest, project_runtime_rows(rows), info.st_dev)
    return AppsUpdate(fresh_pin, runtime/digest/decoded['interpreter'])


def observe_finished(path, raw, *, home, volume, releases=None):
    """INST-206: whether a version-3 Fresh receipt records a finished installation. Read-only; grants nothing.

    Finished means: the exact bytes are a committed archive record of this login, no Fresh attempt marker
    remains (an unfinished attempt has first claim on Finish), and the installed seal corroborates these
    exact receipt bytes and the installer folders. Anything else is unfinished. Whether the installed apps
    and runtime still match is a separate question that each caller answers itself (the launcher with
    ``observe_committed``, Check with its live verification), so a changed installation keeps its own message.
    The seal is corroborated structurally here; callers that write authenticate it with the Keychain key.
    """
    import installer_fresh

    row = committed_archive_record(raw)
    placement = row['placement']
    support = home/installer.SUPPORT
    receipt_id = volume.identity_at(path)
    _check(path.parent == support/'installer-history' and placement['uid'] == os.getuid()
           and receipt_id is not None and tx._read_private_record(path) == raw
           and not os.path.lexists(support/installer_fresh.FRESH_ATTEMPT))
    _corroborate_seal(seal_path(support/'installer-cutover'), path, raw, placement['target']['manifestSHA256'],
                      support/'releases' if releases is None else releases, volume)
    _check(volume.identity_at(path) == receipt_id and tx._read_private_record(path) == raw)
    return placement


def observe_media_workspace(path, raw, *, home, release, inventory_pin, data, config, volume, authenticated_digest, replacement=None):
    """Match the issuer-authenticated Fresh seal to this launch under the launcher's installation locks.

    The caller has already checked the installed slot bytes with observe_committed.
    The digest must come from the verified live enrollment reader for this launch.
    This check does not reopen the mapped runtime tree or enumerate workspace files.
    """
    import installer_fresh as fresh
    from installer_enrollment import _fresh_archive_directories
    from installer_maintenance_engine import assert_no_cutover_marker

    checked_sha(authenticated_digest)
    support = home/installer.SUPPORT
    root = support/'installer-cutover'
    history = support/'installer-history'
    _check(path.parent == history and release.parent == support/'releases')
    private_directory(history)
    placement = committed_archive_record(raw)['placement']
    target = placement['target']
    volume_uuid = volume.mount_identity()[0]
    _check(placement['uid'] == os.getuid() and target['volumeUUID'] == volume_uuid
           and target['inventorySHA256'] == checked_sha(inventory_pin))

    def observe():
        assert_no_cutover_marker(root, data)
        _check(all(not os.path.lexists(support/name) for name in (fresh.FRESH_ATTEMPT, fresh.FRESH_INVENTORY_PARTIAL)))
        exists, _, directories = _fresh_archive_directories(root, volume, volume_uuid)
        _check(exists)
        with os.scandir(history) as entries:
            first = next(entries, None)
            _check(first is not None and first.name == path.name and next(entries, None) is None)
        _check(tx._read_private_record(path) == raw)
        body = _corroborate_seal(seal_path(root), path, raw, target['manifestSHA256'],
                                 release.parent, volume, authenticated_digest=authenticated_digest,
                                 replacement=replacement)
        identities = {role: volume.identity_at(folder) for role, folder in (('data', data), ('config', config))}
        _check(all(pair is not None and pair[0] == volume_uuid and body['folders'][role] == pair
                   for role, pair in identities.items()))
        return directories, identities, volume.identity_at(path)

    before = observe()
    _check(before == observe())
    return before[1]


def _reader_digest(raw, *, home, release, inventory_pin):
    """Run only inside the ordinary launcher's already-held original Fresh selection."""
    import re
    import subprocess
    from installer_fresh import MAX_KEPT_MANIFEST
    from installer_issuer_runtime import ISSUER_ID
    from installer_launcher_handoff import immutable_input
    from installer_public_signing import public_signing_line
    from installer_signing_trust import official_requirement
    from installed_controller_handoff import code_directory_hash

    target = committed_archive_record(raw)['placement']['target']
    kept = read_file(home/installer.SUPPORT/'installer-starting'/(target['manifestSHA256']+'.json'), MAX_KEPT_MANIFEST)
    _check(sha256(kept).hexdigest() == target['manifestSHA256'])
    manifest = json.loads(kept)
    _check(manifest['releaseID'] == release.name and manifest['runtimeInventorySha256'] == inventory_pin)
    profile = manifest['releaseProfile']
    expected = public_signing_line(manifest['signing'])
    build = profile['buildVersion']
    _check(type(build) is str and re.fullmatch(r'[1-9][0-9]{0,8}', build))
    _check(profile['ownedPython']['team'] == expected.team)
    controller = _APPLICATIONS/'zeroOS.app'
    from doctor_ready import process_identity
    parent_pid = os.getppid()
    parent = process_identity(parent_pid)
    controller_executable = controller/'Contents/MacOS/zeroOS'
    _check(parent['uid'] == os.getuid() and parent['executable'] == str(controller_executable))
    controller_members = manifest['apps']['zeroOS.app']
    def verify_member(subject, relative_path, limit):
        rows = [r for r in controller_members if r['type'] == 'file' and r['path'] == relative_path]
        _check(len(rows) == 1)
        pin = checked_sha(rows[0]['sha256'])
        _check(sha256(immutable_input(subject, limit=limit, require_owner=False)).hexdigest() == pin)
        return pin

    verify_member(controller_executable, 'Contents/MacOS/zeroOS', 64*1024*1024)
    env = {'PATH':'/usr/bin:/bin', 'LC_ALL':'C'}
    parent_requirement = (f'({official_requirement(expected, "zeroOS.app")})'
                          f' and cdhash H"{code_directory_hash(controller_executable)}" and info[CFBundleVersion] = "{build}"')
    subprocess.run(['/usr/bin/codesign','--verify','--strict','-R='+parent_requirement,str(parent_pid)],
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   check=True, timeout=8, env=env)
    relative = 'Contents/Helpers/EnrollmentReader.app/Contents/MacOS/EnrollmentReader'
    executable = controller/relative
    reader_pin = verify_member(executable, relative, 1024*1024)
    pin_file = controller/'Contents/Resources/enrollment-reader.sha256'
    _check(immutable_input(pin_file, limit=128, require_owner=False) == (reader_pin+'\n').encode('ascii'))
    # kernel validation binds the subprocess to the exact small helper the sealed controller ships.
    cdhash = code_directory_hash(executable)
    requirement = (f'({official_requirement(expected, "issuer")}) and cdhash H"{cdhash}"'
                   f' and info[CFBundleExecutable] = "EnrollmentReader" and info[CFBundleVersion] = "{build}"')
    _check(dict(expected.identifiers)['issuer'] == ISSUER_ID)
    with subprocess.Popen([str(executable)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=env) as child:
        try:
            subprocess.run(['/usr/bin/codesign','--verify','--strict','-R='+requirement,str(child.pid)],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           check=True, timeout=8, env=env)
            _check(child.poll() is None and verify_member(executable, relative, 1024*1024) == reader_pin)
            response, _ = child.communicate(b'R', timeout=5)
            _check(child.returncode == 0 and re.fullmatch(rb'[a-f0-9]{64}\n', response))
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()
    _check(os.getppid() == parent_pid and process_identity(parent_pid) == parent)
    return response[:-1].decode('ascii')


def verified_media_selection(path, raw, *, home, release, inventory_pin, data, config, volume):
    digest = _reader_digest(raw, home=home, release=release, inventory_pin=inventory_pin)
    return _media_proof(path, raw, home=home, release=release, inventory_pin=inventory_pin,
                        data=data, config=config, volume=volume, authenticated_digest=digest)


def _media_proof(path, raw, *, data, config, volume, **options):
    ids = observe_media_workspace(path, raw, data=data, config=config, volume=volume, **options)
    # BigInt-safe, short-lived identities. The API checks the same named directories when it writes.
    proof = []
    for role, directory in (('data',data),('config',config)):
        observed = directory.lstat()
        _check(observed.st_ino == ids[role][1] and volume.identity_at(directory) == ids[role])
        proof.extend((str(observed.st_dev), str(observed.st_ino)))
    return proof


def observe_superseded(path, raw, *, home, release, fresh, volume):
    """The original Fresh receipt after committed apps-only Updates: committed, sealed, not live.

    Its slot identities belong to the replaced generation and are not checked here.
    """
    placement = observe_finished(path, raw, home=home, volume=volume, releases=release.parent)
    _check(placement['target']['manifestSHA256'] == fresh)


def _require_system_parent(info):
    import stat
    _check(_APPLICATIONS == Path('/Applications') and info.st_uid == 0 and info.st_gid == 80
           and stat.S_IMODE(info.st_mode) in (0o755, 0o775))


def _verify_pair(manifest):
    from installer_public_signing import public_signing_line
    from installer_signing_trust import read_manifest_signing, verify_official_artifact
    from installed_controller_handoff import code_directory_hash
    from rollback_kit import inventory

    expected = public_signing_line(manifest['signing'])
    candidate = read_manifest_signing(manifest)
    for name in installer.APPS:
        app = _APPLICATIONS/name
        before = code_directory_hash(app)
        _check(inventory(app) == manifest['apps'][name])
        verify_official_artifact(expected, candidate, name, app)
        _check(code_directory_hash(app) == before)


def verify_replaced_parent(path, raw, *, home, release, inventory_pin, data, config, volume):
    """Start only. Never rewrite the saved parent or grant maintenance authority."""
    import installer_fresh as fresh
    support = home/installer.SUPPORT
    row = committed_archive_record(raw)
    target = row['placement']['target']
    args = dict(home=home, release=release, inventory_pin=inventory_pin)
    with _opened(None, _APPLICATIONS, directory=True) as (fd, info):
        _require_system_parent(info)
        current = volume.identity(fd)
        _check(current[0] == target['volumeUUID'] and current == volume.identity_at(_APPLICATIONS))
        receipt_id = volume.identity_at(path)
        slots = installer.targets(_APPLICATIONS, home, release.name)

        def stable():
            _check(volume.identity_at(_APPLICATIONS) == current and volume.identity_at(path) == receipt_id
                   and tx._read_private_record(path) == raw and not os.path.lexists(support/fresh.FRESH_ATTEMPT)
                   and not os.path.lexists(support/fresh.FRESH_INVENTORY_PARTIAL))
            for step, identity in zip(row['steps'], row['identities']):
                child = slots[step.removeprefix('publish-')]
                _check(volume.identity_at(child) == identity and child.lstat().st_uid == os.getuid())

        stable()
        digest = _reader_digest(raw, **args)
        pin = target['manifestSHA256']
        kept = read_file(support/'installer-starting'/(pin+'.json'), fresh.MAX_KEPT_MANIFEST)
        _check(sha256(kept).hexdigest() == pin)
        media = dict(**args, data=data, config=config, volume=volume, replacement=current, authenticated_digest=digest)
        proof = _media_proof(path, raw, **media)
        _verify_pair(json.loads(kept))
        interpreter = _committed(path, raw, **args, volume=volume, replacement=current, digest_pin=digest)
        _check(_media_proof(path, raw, **media) == proof)
        stable()
        return interpreter, proof
