"""Fresh v3 staging, publication and completion evidence for the authenticated issuer."""
from contextlib import contextmanager, ExitStack
from hashlib import sha256
import fcntl
import json
import os
from pathlib import Path
import stat

import installer_apply as apply
import installer_fresh as fresh
from installer_fresh_runtime_receipt import verify_receipt
from installer_runtime_contents import RUNTIME, verify_fresh_placement
from installer_runtime_package import _check_tree, _opened, _packaged_runtime
import installer_transaction as tx
import restore_promotion
from login_binding import _read_bytes, _same_entry
from rollback_kit import encoded, inventory


_ERROR = 'The mapped Fresh publication could not be verified.'


def _check(condition):
    if not condition:
        raise ValueError(_ERROR)


def _digest(raw):
    return sha256(raw).hexdigest()


def _read_mapped_fence(fd, support):
    raw, observed = _read_bytes(fd, fresh.FRESH_ATTEMPT, os.getuid(), fresh.MAX_RECORD)
    row = json.loads(raw)
    _check(type(row) is dict and type(row.get('schema')) is int and row['schema'] == 3
           and fresh.canonical(row) == raw and 'placement' in row and 'placementSHA256' in row)
    legacy = {key:value for key,value in row.items() if key not in ('placement', 'placementSHA256')}
    fresh._validate_fence(dict(legacy, schema=2), support)
    _check(row['setupState'] == 'inventory-recorded' and row['applyAnchor'] is not None)
    return row, observed


def read_completion_attempt(support):
    """Discriminate only the two Fresh fence formats under the held Finder mutex."""
    with fresh._fresh_fence_directory(support) as fd:
        raw, _ = _read_bytes(fd, fresh.FRESH_ATTEMPT, os.getuid(), fresh.MAX_RECORD)
        header = json.loads(raw)
        _check(type(header) is dict)
        decoder = _read_mapped_fence if header.get('schema') == 3 else fresh._read_fence
        fresh._require_absent_fence_scratch(fd)
        attempt, observed = decoder(fd, support)
        _check(fresh.canonical(attempt) == raw and _same_entry(fd, fresh.FRESH_ATTEMPT, observed))
        return attempt


def _advance_fence(support, prior, row):
    with fresh._fresh_fence_directory(support) as fd:
        fresh._require_absent_fence_scratch(fd)
        current, previous = fresh._read_fence(fd, support)
        _check(fresh.canonical(current) == fresh.canonical(prior))
        scratch = fresh._write_fence_member(fd, fresh.FRESH_INVENTORY_PARTIAL, fresh.canonical(row))
        current, observed = fresh._read_fence(fd, support)
        _check(fresh.canonical(current) == fresh.canonical(prior) and os.path.samestat(previous, observed)
               and _same_entry(fd, fresh.FRESH_INVENTORY_PARTIAL, scratch) and os.path.samestat(os.fstat(fd), support.lstat()))
        os.replace(fresh.FRESH_INVENTORY_PARTIAL, fresh.FRESH_ATTEMPT, src_dir_fd=fd, dst_dir_fd=fd)
        os.fsync(fd)
        _check(fresh.canonical(_read_mapped_fence(fd, support)[0]) == fresh.canonical(row))


def _located(move, volume):
    matches = [(p, volume.identity_at(p)) for p in (move.source, move.destination)]
    present = [(p, pair) for p, pair in matches if pair is not None]
    _check(len(present) == 1)
    return present[0]


def _projection(service, moves, attempt, *, committed):
    """Match the signed package to the retained digest directory and the actual release shell."""
    volume, package, manifest = service.volume, service.package, service.manifest
    uuid = attempt['dataVolumeUUID']
    uid = os.getuid()
    with _packaged_runtime(package[0], manifest['releaseID'], manifest['runtimeInventorySha256']) as mapped:
        release, _, rows, runtime_rows, descriptor = mapped
        digest = descriptor['installedDigest']
        with _opened(None, service.support, directory=True) as (base, info):
            _check(service.support.resolve(strict=True) == service.support and info.st_uid == uid)
            device = info.st_dev
            with (_opened(base, 'runtimes', directory=True, device=device) as (root, root_info),
                  _opened(root, 'mlx', directory=True, device=device) as (parent, parent_info),
                  _opened(parent, digest, directory=True, device=device) as (child, child_info)):
                _check(all(i.st_uid == uid and stat.S_IMODE(i.st_mode) == 0o700 for i in (root_info, parent_info)))
                parent_id, child_id = volume.identity(parent), volume.identity(child)
                _check(parent_id[0] == child_id[0] == uuid and child_info.st_uid == uid)
                _check_tree(parent, digest, runtime_rows, device)
                _check(volume.identity(parent) == parent_id and volume.identity(child) == child_id)
        shell, pair = _located(moves[1], volume)
        shell_rows = [r for r in rows if r['path'] != RUNTIME and not r['path'].startswith(RUNTIME+'/')]
        with _opened(None, shell.parent, directory=True, device=device) as (parent, _):
            _check_tree(parent, shell.name, shell_rows, device, root_mode=stat.S_IMODE(os.fstat(release).st_mode),
                        post_use_shell=shell if committed else None)
        _check(volume.identity_at(shell) == pair)
    proof, _ = _located(moves[0], volume)
    _check(apply.installer.sha(proof) == manifest['runtimeInventorySha256'])
    for move in moves[2:]:
        app, pair = _located(move, volume)
        _check(inventory(app) == manifest['apps'][app.name] and volume.identity_at(app) == pair)
    return {'manifestSHA256':package[1], 'inventorySHA256':manifest['runtimeInventorySha256'],
            'installedDigest':digest, 'volumeUUID':uuid, 'parentFileID':parent_id[1], 'digestFileID':child_id[1]}


def _light_projection(service, moves, attempt):
    """X21 Light: P's owner, mode and identity checks without hashing contents (read-only committed path only).

    The digest comes from the fence's stored placement; the caller still compares that placement, the exact
    fence and receipt bytes, the receipt's slot identities and the selection after this returns.
    """
    volume, package, manifest = service.volume, service.package, service.manifest
    uuid = attempt['dataVolumeUUID']
    uid = os.getuid()
    placement = attempt['placement']
    _check(type(placement) is dict and type(placement.get('target')) is dict)
    verify_fresh_placement(encoded(placement), digest=attempt['placementSHA256'], attempt=attempt['attemptNonce'],
                           uid=uid, target=placement['target'])
    digest = placement['target']['installedDigest']
    with _opened(None, service.support, directory=True) as (base, info):
        _check(service.support.resolve(strict=True) == service.support and info.st_uid == uid)
        device = info.st_dev
        with (_opened(base, 'runtimes', directory=True, device=device) as (root, root_info),
              _opened(root, 'mlx', directory=True, device=device) as (parent, parent_info),
              _opened(parent, digest, directory=True, device=device) as (child, child_info)):
            _check(all(i.st_uid == uid and stat.S_IMODE(i.st_mode) == 0o700 for i in (root_info, parent_info)))
            parent_id, child_id = volume.identity(parent), volume.identity(child)
            _check(parent_id[0] == child_id[0] == uuid and child_info.st_uid == uid)
    for move in moves[1:]:
        _located(move, volume)
    proof, _ = _located(moves[0], volume)
    _check(apply.installer.sha(proof) == manifest['runtimeInventorySha256'])
    return {'manifestSHA256':package[1], 'inventorySHA256':manifest['runtimeInventorySha256'],
            'installedDigest':digest, 'volumeUUID':uuid, 'parentFileID':parent_id[1], 'digestFileID':child_id[1]}


class _MappedReceipts(tx._FreshPendingPublication):
    _encode_receipt = staticmethod(encoded)

    def __init__(self, path, moves, volume, parents, history, fence, anchors, recheck, creating):
        self._attach(path, moves, volume, parents, history)
        self.receipt_device = fence['dataVolumeUUID']
        self.fence, self.moves, self.anchors, self.recheck = fence, moves, anchors, recheck
        self._receipt = self._receipt_pin = None
        self._check_history()
        _check(set(os.listdir(history)) == (set() if creating else {path.name}))
        if creating:
            tx.begin(path, moves, anchors=anchors, records=self)
        else:
            raw, self._receipt_pin = self._observe_member(path.name)
            self._receipt = self._verified(raw, self._receipt_pin[1].hex())

    def _verified(self, raw, receipt_pin):
        return verify_receipt(raw, receipt_sha256=receipt_pin, placement_sha256=self.fence['placementSHA256'],
                              binding=tx._bound(self.moves, self.anchors), attempt=self.fence['attemptNonce'],
                              uid=os.getuid(), target=self.fence['placement']['target'],
                              slots={m.step:_located(m, self.volume)[1] for m in self.moves})

    def _census(self):
        self.recheck()
        _check(set(os.listdir(self._history)) == (set() if self._receipt is None else {self.path.name}))

    def read(self, path):
        self._census()
        return super().read(path)

    def write(self, path, body):
        self._census()
        if self._receipt is None:
            _check(body['version'] == 2 and body['state'] == 'prepared')
            body = dict(body, version=3, placement=self.fence['placement'], placementSHA256=self.fence['placementSHA256'])
        raw = encoded(body)
        self._verified(raw, _digest(raw))
        super().write(path, body)
        self._census()

    def rename(self, source, destination, expected):
        self._census()
        super().rename(source, destination, expected)


@contextmanager
def _new_stage(parent, name, volume, volume_uuid):
    from installer_enrollment import _fresh_volume_identity
    from installer_missing_apps_stage import _pinned_parent

    expected = tuple(_fresh_volume_identity(volume, volume_uuid, parent))
    with _pinned_parent(parent/name, volume, expected) as (directory, check):
        os.mkdir(name, 0o700, dir_fd=directory)
        os.fsync(directory)
        child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
        try:
            identity = volume.identity(child)
            _check(identity is not None and identity[0] == volume_uuid and volume.identity_at(parent/name) == identity)
            yield child, identity
            check()
            _check(volume.identity_at(parent/name) == identity)
            os.fsync(child)
            os.fsync(directory)
        finally:
            os.close(child)


def _stage_new(service, attempt, path, staged, slots, held, emit):
    from installer_runtime_fresh_stage import InstallCopyProgress, _copy_rows, _stage_digest, _stage_shell
    from installer_runtime_package import MAX_INVENTORY, _metadata

    package, manifest, volume = service.package, service.manifest, service.volume
    uuid = attempt['dataVolumeUUID']
    current = apply.observe_fresh_apply_anchor(service.home, service.applications, package, manifest,
                                               volume, uuid, path.name, lock_stack=held)
    _check(current == attempt['applyAnchor'])

    def read_inventory():
        with _opened(None, package[0], directory=True) as (source, info):
            data, mode = _metadata(source, 'release-inventory.json', info.st_dev, MAX_INVENTORY)
        _check(_digest(data) == manifest['runtimeInventorySha256'])
        return data, mode

    progress = None
    if emit is not None:
        from zeroos_doctor import proof_rows

        inventory_bytes, _ = read_inventory()
        size = len(inventory_bytes) + sum(row['bytes'] for row in proof_rows(inventory_bytes).values()
                                          if row['type'] == 'file')
        size += sum(row['bytes'] for name in apply.installer.APPS for row in manifest['apps'][name]
                    if row['type'] == 'file')
        progress = InstallCopyProgress(size, emit)
        emit(0xe5)  # AI runtime
    runtime_parent = service.support/'runtimes'
    with _new_stage(service.support, runtime_parent.name, volume, uuid):
        with _new_stage(runtime_parent, 'mlx', volume, uuid) as (parent, identity):
            _stage_digest(package[0], manifest, parent, attempt['attemptNonce'], volume, identity, progress=progress)
    if emit is not None:
        emit(0xe6)  # zeroOS support files
    stage = staged['runtime'].parent
    with _new_stage(stage.parent, stage.name, volume, uuid) as (parent, identity):
        _stage_shell(package[0], manifest, parent, volume, identity, progress=progress)
        data, mode = read_inventory()
        fd = os.open(staged['inventory'].name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                     0o600, dir_fd=parent)
        with os.fdopen(fd, 'wb') as stream:
            written = stream.write(data)
            stream.flush()
            if progress is not None:
                progress.copied(written)
            os.fchmod(fd, mode)
            os.fsync(fd)
    apps = staged['controller'].parent
    with _new_stage(apps.parent, apps.name, volume, uuid):
        for code, name in enumerate(apply.installer.APPS, start=0xe7):
            if emit is not None:
                emit(code)  # zeroOS, then ZER0
            with (_opened(None, Path(package[0])/name, directory=True) as (source, info),
                  _new_stage(apps, name, volume, uuid) as (target, _)):
                _copy_rows(source, target, manifest['apps'][name], info.st_dev, progress=progress)
    if emit is not None:
        emit(0xe9)  # all copy work finished, checking the staged files
    if service.expected_signing is not None:
        from installer_official_package import _verify_app_signature
        from installer_signing_trust import read_manifest_signing
        from installer_starting_release import _verify_official_helper

        signing = service.expected_signing
        actual = read_manifest_signing(manifest)
        for role in ('controller', 'viewer'):
            _verify_app_signature(staged[role], signing, actual)
        _verify_official_helper(staged['viewer'], manifest['keyHelper'], signing)
    else:
        apply.installer.helper(manifest, staged['viewer'], manifest['localSigning'], package[2])
    if current['parents']['releases'] is None:
        with _new_stage(service.support, slots['runtime'].parent.name, volume, uuid):
            pass
    with _new_stage(service.support, path.parent.name, volume, uuid):
        pass


@contextmanager
def _publication(service, *, finder_guard, create_from=None, committed=False, stage_new=False, read_only=False,
                 content=True, emit=None):
    """Borrow the coordinator's Finder mutex and reacquire Apply/selection custody.

    The caller has already staged and synced all four Fresh slots and the digest.
    Read-only completion observes an existing receipt under the caller’s Finder mutex.
    Light (content=False, X21) skips only the package check and the content projection, and only
    on the read-only committed path: publication and pending recovery always verify contents.
    """
    _check(content is True or (content is False and read_only and committed))
    home, support, volume, package = service.home, service.support, service.volume, service.package
    uid = os.getuid()
    with ExitStack() as held:
        if finder_guard is None:
            _check(create_from is None and not read_only)
            finder_guard = held.enter_context(fresh.single_finder_writer(support))
        def verify_guard():
            fcntl.flock(finder_guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
            guard = os.fstat(finder_guard)
            _check(os.path.samestat(guard, support.lstat()) and stat.S_ISDIR(guard.st_mode)
                   and guard.st_uid == uid and guard.st_mode & 0o022 == 0)
        verify_guard()
        if not read_only:
            held.enter_context(apply.installer.installation_lock(home, uid))
            held.enter_context(restore_promotion.launcher_locks(home))
            restore_promotion.require_services_absent((8080, 8090, 8787))
        else:
            _check(committed and create_from is None and not stage_new)
        login = service._login()
        _check(login['uid'] == uid and (content is False or service.reverify_payload() is True))
        options = {} if service.sealed_members is None else {'sealed_members':service.sealed_members}
        if not read_only and service.expected_signing is None:
            _check(apply._open_package(package, **options) == service.manifest)
        manifest = service.manifest
        _check('zVid' not in manifest)
        if create_from is not None:
            original, expected_id = create_from
            attempt = fresh.require_unified_attempt(support, original)
            _check(volume.identity_at(support/fresh.FRESH_ATTEMPT) == expected_id)
        else:
            with fresh._fresh_fence_directory(support) as fd:
                fresh._require_absent_fence_scratch(fd)
                attempt, _ = _read_mapped_fence(fd, support)
        uuid = volume.mount_identity()[0]
        anchor = attempt['applyAnchor']
        _check(attempt['setupState'] == 'inventory-recorded' and attempt['dataVolumeUUID'] == uuid
               and (attempt['manifestSHA256'], attempt['helperIdentity']) == package[1:]
               and fresh.unified_install_approval(package, uid, volume.mount_identity(), attempt['attemptNonce']) == attempt['approval'])
        service._require_records(attempt, login)
        runtime = Path(package[0])/'releases'/manifest['releaseID']
        def check_selection(first=False):
            if committed:
                from installer_enrollment import _require_fresh_selection
                _require_fresh_selection(service.driver, service.driver.old_slots['runtime'])
                _check(volume.identity_at(service.driver.config/'config.json') == anchor['selection']['configIdentity']
                       and volume.identity_at(service.driver.data) == anchor['selection']['workspaceIdentity'])
            else:
                selection = apply._fresh_apply_selection(runtime, volume, lock_stack=held if first else None)
                _check(selection == anchor['selection'])
        check_selection(first=not stage_new)
        path = apply._receipt(apply._history(home), anchor['receipt'])
        slots = apply.installer.targets(service.applications, home, manifest['releaseID'])
        staged = apply.installer.staging_slots(support, service.applications, manifest['releaseID'], path.stem)
        moves = apply._moves(slots, staged, None, publish_zvid=False, retain_zvid=False)
        if stage_new:
            _stage_new(service, attempt, path, staged, slots, held, emit)
            check_selection()
            fresh.require_unified_attempt(support, attempt)
            _check(volume.identity_at(support/fresh.FRESH_ATTEMPT) == expected_id)
        parents = tx._fresh_publication_scope(path, moves, volume, uuid)
        live_parents = apply._fresh_apply_parents(home, service.applications, volume, uuid)
        _check(all(pair is None or pair == live_parents[name] for name, pair in anchor['parents'].items()))
        target = (_projection(service, moves, attempt, committed=committed) if content
                  else _light_projection(service, moves, attempt))
        proof = {'version':1, 'attempt':attempt['attemptNonce'], 'uid':uid, 'target':target, 'prior':None}
        placement_pin = _digest(encoded(proof))
        if create_from is not None:
            _check(attempt['schema'] == 2 and all(volume.identity_at(m.destination) is None for m in moves)
                   and not os.listdir(path.parent))
            row = dict(attempt, schema=3, placement=proof, placementSHA256=placement_pin)
            _advance_fence(support, attempt, row)
            attempt = row
        verify_fresh_placement(encoded(attempt['placement']), digest=attempt['placementSHA256'],
                               attempt=attempt['attemptNonce'], uid=uid, target=target)
        _check(attempt['placementSHA256'] == placement_pin)
        fence_id = volume.identity_at(support/fresh.FRESH_ATTEMPT)
        def recheck():
            verify_guard()
            service._require_records(attempt, login)
            check_selection()
            with fresh._fresh_fence_directory(support) as fd:
                fresh._require_absent_fence_scratch(fd)
                current, _ = _read_mapped_fence(fd, support)
                _check(fresh.canonical(current) == fresh.canonical(attempt))
            digest_parent = support/'runtimes'/'mlx'
            _check(volume.identity_at(support/fresh.FRESH_ATTEMPT) == fence_id
                   and volume.identity_at(digest_parent) == [uuid, target['parentFileID']]
                   and volume.identity_at(digest_parent/target['installedDigest']) == [uuid, target['digestFileID']])
        recheck()
        anchors = tx._fresh_anchors([package[1:], None, uid, anchor, {'attempt':attempt['attemptNonce'],
                                    'approval':attempt['approval'], 'placementSHA256':placement_pin}], parents)
        history = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        held.callback(os.close, history)
        records = _MappedReceipts(path, moves, volume, parents, history, attempt, anchors, recheck, create_from is not None)
        _check((records.read(path)['state'] == 'committed') == committed)
        yield records, moves, anchors


def publication(service, *, finder_guard=None, create_from=None):
    """Open a pending mapped publication. A new publication borrows its original Setup guard."""
    return _publication(service, finder_guard=finder_guard, create_from=create_from)


def publish_install(service, attempt, fence_id, finder_guard, *, emit=None):
    from installer_startup import check_verified_startup

    with _publication(service, finder_guard=finder_guard, create_from=(attempt, fence_id),
                      stage_new=True, emit=emit) as (records, moves, anchors):
        def startup():
            from installer_startup import StartupFailure

            try:
                _projection(service, moves, records.fence, committed=True)
                records.recheck()
            except (OSError, ValueError, TypeError, KeyError):
                raise StartupFailure('startup-unhealthy') from None
            check_verified_startup(moves[1].destination, service.manifest)
            records.recheck()

        tx.publish(records.path, moves, anchors=anchors, records=records,
                   verify_originals=records.recheck, check_startup=startup)
        final_fence = service.volume.identity_at(service.support/fresh.FRESH_ATTEMPT)
        return records.fence, final_fence, records.receipt_identity()


def committed_snapshot(service, *, finder_guard=None, read_only=False, content=True):
    """Read the exact committed v3 receipt under custody after ordinary use; never change the archive."""
    with _publication(service, finder_guard=finder_guard, committed=True, read_only=read_only,
                      content=content) as (records, moves, anchors):
        tx.verify_published_slots(records.path, moves, anchors=anchors, records=records)
        result = tx.report(records.path, records=records)
        identity, pin = records.receipt_identity()
        return {'receipt':records.path.name, 'receiptIdentity':list(identity), 'receiptSHA256':pin, 'result':result}


def recover_pending(service, *, verify_approval, finder_guard=None):
    """Reverse a verified pending mapped receipt under the original scoped recovery approval."""
    with publication(service, finder_guard=finder_guard) as (records, moves, anchors):
        path = records.path
        _check(verify_approval('fresh-pending-recovery', records.fence, path.name, records.receipt_device) is True)
        body = records.read(path)
        tx._require_fresh_frontier(body, moves, records)
        tx.recover(path, moves, anchors=anchors, records=records, verify_originals=records.recheck)
        return tx.report(path, records=records)
