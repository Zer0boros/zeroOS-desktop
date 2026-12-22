"""Content-addressed AI runtime of the 205 apps-only Update (gate 2026-12-06, lead decision A2).

``support/runtimes/mlx/<installedDigest>`` is named by its content and never written after it is
placed. When the target release names a digest that is not placed yet, the packaged runtime is
copied after approval into a private ``.partial-<transaction>`` beside the placed digests. The same
parent keeps the later rename inside one folder, so the copy keeps its file ID (recorded in the v4
scope before the journal) and the read-only tree needs no write access to move. The journal stage
``runtime-placing`` renames it to its digest. An already placed digest is reused only after its bytes
match the target's own pinned inventory; its name proves nothing. Nothing here removes a runtime:
abort and rollback leave every digest folder in place, and only retention retires a superseded one
after a later successful Update.
"""
from contextlib import contextmanager
from hashlib import sha256
import os
import stat

from backup_inventory import _rename_restore_exclusive
from installer_maintenance_engine import CutoverRefusal, checked_transaction
from installer_runtime_contents import (DESCRIPTOR, MAX_DESCRIPTOR, RUNTIME, RuntimeContentsError,
                                        project_runtime_rows, verified_descriptor)
from installer_runtime_fresh_stage import _copy_rows, _stage_shell
from installer_runtime_package import (
    MAX_INVENTORY, _DIRECTORY, _bound_runtime_inventory, _check_tree, _metadata, _opened, _packaged_runtime,
)
from zeroos_doctor import proof_rows


REFUSAL = 'The app runtime of this update could not be verified. Nothing was changed.'


def _require(condition):
    if not condition:
        raise CutoverRefusal(REFUSAL)


def partial_name(transaction):
    return '.partial-' + checked_transaction(transaction)


@contextmanager
def _digest_parent(support, volume):
    """Hold ``runtimes`` and ``runtimes/mlx``: owned, private and on the support folder's volume."""
    uid = os.getuid()
    with _opened(None, support, directory=True) as (base, info):
        _require(info.st_uid == uid and not info.st_mode & 0o022)
        with _opened(base, 'runtimes', directory=True, device=info.st_dev) as (runtimes, runtimes_info):
            # The digest parent itself changes (partial, rename): hold it by identity, not by its state.
            parent = os.open('mlx', _DIRECTORY, dir_fd=runtimes)
            try:
                parent_info = os.fstat(parent)
                _require(os.path.samestat(parent_info, os.stat('mlx', dir_fd=runtimes, follow_symlinks=False))
                         and parent_info.st_dev == info.st_dev)
                _require(all(item.st_uid == uid and stat.S_IMODE(item.st_mode) == 0o700
                             for item in (runtimes_info, parent_info)))
                identity = volume.identity(parent)
                _require(identity is not None)
                yield parent, info.st_dev, identity
                _require(volume.identity(parent) == identity
                         and os.path.samestat(os.fstat(parent), os.stat('mlx', dir_fd=runtimes, follow_symlinks=False)))
            finally:
                os.close(parent)


def _member(parent, name, volume):
    """The identity of one directory member, or None. Never follows a link."""
    try:
        fd = os.open(name, _DIRECTORY, dir_fd=parent)
    except FileNotFoundError:
        return None
    try:
        info = os.fstat(fd)
        _require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
                 and os.path.samestat(info, os.stat(name, dir_fd=parent, follow_symlinks=False)))
        return volume.identity(fd)
    finally:
        os.close(fd)


def _verified_tree(parent, name, runtime_rows, device, volume):
    with _opened(parent, name, directory=True, device=device) as (child, info):
        _require(info.st_uid == os.getuid())
        identity = volume.identity(child)
        _check_tree(parent, name, runtime_rows, device)
        _require(volume.identity(child) == identity)
    return identity


def _entry(manifest, inventory, digest, parent, child):
    _require(parent[0] == child[0])
    return {'manifestSHA256': manifest, 'inventorySHA256': inventory, 'installedDigest': digest,
            'volumeUUID': parent[0], 'parentFileID': parent[1], 'digestFileID': child[1]}


def installed_placement(support, shell, inventory, inventory_pin, manifest_pin, volume):
    """The prior side: an installed release shell, its pinned inventory and the bytes of its digest folder."""
    try:
        with _opened(None, inventory.parent, directory=True) as (folder, info):
            raw, _ = _metadata(folder, inventory.name, info.st_dev, MAX_INVENTORY)
        _require(sha256(raw).hexdigest() == inventory_pin)
        with _opened(None, shell, directory=True) as (release, info):
            descriptor, _ = _metadata(release, DESCRIPTOR, info.st_dev, MAX_DESCRIPTOR)
            _require(RUNTIME not in os.listdir(release))
        rows = list(proof_rows(raw).values())
        digest = verified_descriptor(descriptor, rows)['installedDigest']
        with _digest_parent(support, volume) as (parent, device, parent_id):
            child = _verified_tree(parent, digest, project_runtime_rows(rows), device, volume)
        return _entry(manifest_pin, inventory_pin, digest, parent_id, child)
    except (OSError, ValueError, TypeError, KeyError, RuntimeContentsError) as error:
        raise CutoverRefusal(REFUSAL) from error


def mapped_inventory(inventory, pin):
    """True only when the pair's own pinned inventory names an AI runtime descriptor (a mapped shell).

    The inventory is read from the pair's own slot and must equal the trusted manifest's pin, so only
    the trusted manifest can select the mapped reader. Anything else (no pin, no slot inventory, other
    bytes, another format) keeps the inline reader, which verifies the inventory itself and refuses a
    shell without its runtime: this choice can never accept what the inline reader refuses.
    Shared by the Update path and Check's live verification (206 INST-206 follow-up).
    """
    try:
        # Review R5: never block (a FIFO), and read only a regular file of this account.
        flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC
        with open(os.open(inventory, flags), 'rb') as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
                return False
            raw = source.read(MAX_INVENTORY + 1)
        return (type(pin) is str and len(raw) <= MAX_INVENTORY and sha256(raw).hexdigest() == pin
                and DESCRIPTOR in proof_rows(raw))
    except (OSError, ValueError, TypeError, KeyError):
        return False


def mapped_verifier(support, slots, manifest, manifest_pin, volume, *, refusal=REFUSAL):
    """installed_release's ``_mapped_verifier``: the shell's own slots and its content-addressed runtime
    placement, checked byte for byte against the pinned inventory (``installed_placement``)."""
    from pathlib import Path

    def verify(runtime, proof):
        if (Path(runtime), Path(proof)) != (slots['runtime'], slots['inventory']):
            raise CutoverRefusal(refusal)
        installed_placement(support, slots['runtime'], slots['inventory'],
                            manifest['runtimeInventorySha256'], manifest_pin, volume)
    return verify


def target_preflight(support, package, manifest, volume):
    """Read-only, before approval: the packaged target runtime matches its pin, and a new digest has room."""
    try:
        with _packaged_runtime(package, manifest['releaseID'], manifest['runtimeInventorySha256']) as mapped:
            descriptor = mapped[4]
            with _digest_parent(support, volume) as (parent, _, _):
                if descriptor['installedDigest'] in os.listdir(parent):
                    return descriptor['installedDigest']
                available = os.fstatvfs(parent)
                _require(available.f_bavail * available.f_frsize >= descriptor['bytes'] + descriptor['spaceMarginBytes'])
        return descriptor['installedDigest']
    except (OSError, ValueError, TypeError, KeyError, RuntimeContentsError) as error:
        raise CutoverRefusal(REFUSAL) from error


def stage_target(support, package, manifest, transaction, volume, *, residue=False):
    """After approval only: copy the target runtime to its private partial unless its digest is placed.

    Returns the target digest. A placed digest is not trusted here; ``target_placement`` checks its
    bytes before the scope record can name it. ``residue``: the caller has proven no scope record
    names this transaction, so an existing own partial is removed first (never reused unchecked).
    """
    partial = partial_name(transaction)
    try:
        with _bound_runtime_inventory(package, manifest['releaseID'], manifest['runtimeInventorySha256']) as mapped:
            release, device, _, runtime_rows, descriptor = mapped
            digest = descriptor['installedDigest']
            with _digest_parent(support, volume) as (parent, destination, parent_id):
                names = set(os.listdir(parent))
                if digest in names:
                    # Reuse has no copy that would verify the packaged source.
                    _check_tree(release, RUNTIME, runtime_rows, device)
                    return digest
                if residue and partial in names:
                    from installer_retention import _remove
                    _remove(parent, partial, destination)
                    os.fsync(parent)
                    names.discard(partial)
                _require(partial not in names)
                available = os.fstatvfs(parent)
                _require(available.f_bavail * available.f_frsize >= descriptor['bytes'] + descriptor['spaceMarginBytes'])
                os.mkdir(partial, 0o700, dir_fd=parent)
                os.fsync(parent)
                tree = os.open(partial, _DIRECTORY, dir_fd=parent)
                try:
                    identity = volume.identity(tree)
                    _require(identity is not None and identity[0] == parent_id[0])
                    with _opened(release, RUNTIME, directory=True, device=device) as (packaged, _):
                        _copy_rows(packaged, tree, runtime_rows, device)
                    _check_tree(parent, partial, runtime_rows, destination)
                    _require(volume.identity(tree) == identity
                             and os.path.samestat(os.fstat(tree), os.stat(partial, dir_fd=parent, follow_symlinks=False)))
                    os.fsync(parent)
                finally:
                    os.close(tree)
            return digest
    except (OSError, ValueError, TypeError, KeyError, RuntimeContentsError) as error:
        raise CutoverRefusal(REFUSAL) from error


def stage_release_shell(support, package, manifest, runtime_slot, inventory_slot, volume):
    """After approval only: the target release shell (no AI runtime payload) and its pinned inventory.

    B4c (c), gate 2026-12-07: the apps-only Update never makes a full inline runtime copy
    (``stage_installation``); the AI runtime is the engine's own private copy (``stage_target``). Both
    go into a new private ``.zeroos-stage-<token>`` folder under the support folder, the layout the
    publication expects (``native_installation.staging_slots``). On any failure this call removes the
    folder it created. Returns that folder's identity.
    """
    stage = runtime_slot.parent
    _require(stage.parent == support and stage.name.startswith('.zeroos-stage-') and inventory_slot.parent == stage
             and runtime_slot.name == manifest['releaseID'] and inventory_slot.name == 'inventory.json')
    identity = None
    try:
        # The support folder changes here (a new member), so it is held by identity, not by its state.
        base = os.open(support, _DIRECTORY)
        try:
            info = os.fstat(base)
            _require(info.st_uid == os.getuid() and not info.st_mode & 0o022
                     and os.path.samestat(info, os.stat(support, follow_symlinks=False)))
            os.mkdir(stage.name, 0o700, dir_fd=base)
            os.fsync(base)
            fd = os.open(stage.name, _DIRECTORY, dir_fd=base)
            try:
                identity = volume.identity(fd)
                _require(identity is not None
                         and os.path.samestat(os.fstat(fd), os.stat(stage.name, dir_fd=base, follow_symlinks=False)))
                _stage_shell(package, manifest, fd, volume, identity)
                with _opened(None, package, directory=True) as (source, source_info):
                    raw, mode = _metadata(source, 'release-inventory.json', source_info.st_dev, MAX_INVENTORY)
                _require(sha256(raw).hexdigest() == manifest['runtimeInventorySha256'])
                output = os.open(inventory_slot.name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600,
                                 dir_fd=fd)
                with os.fdopen(output, 'wb') as stream:
                    stream.write(raw)
                    stream.flush()
                    os.fchmod(stream.fileno(), mode)
                    os.fsync(stream.fileno())
                _require(volume.identity(fd) == identity)
                os.fsync(fd)
            finally:
                os.close(fd)
        finally:
            os.close(base)
        return identity
    except (OSError, ValueError, TypeError, KeyError, RuntimeContentsError) as error:
        if identity is not None:
            try:
                discard_stage(stage, identity, volume)
            except Exception:
                pass  # The folder stays for inspection; it is never selected.
        raise CutoverRefusal(REFUSAL) from error


def discard_stage(path, identity, volume):
    """Remove one private stage folder this attempt created, only while it is the same folder (identity).

    Read-only members (a release shell) are made owner-writable only to remove them. Never follows a
    link or crosses a volume. Returns True when removed, False when absent or replaced.
    """
    from installer_retention import _remove

    parent = os.open(path.parent, _DIRECTORY)
    try:
        info = os.fstat(parent)
        _require(os.path.samestat(info, os.stat(path.parent, follow_symlinks=False)))
        if _member(parent, path.name, volume) != identity:
            return False
        _remove(parent, path.name, info.st_dev)
        os.fsync(parent)
    finally:
        os.close(parent)
    return True


def discard_partial(support, transaction, volume):
    """Remove this attempt's own ``.partial-<transaction>`` (B4a-1). The caller holds the exclusive locks and
    has proven that no journal or pending record names the transaction. Returns True when removed."""
    from installer_retention import _remove

    name = partial_name(transaction)
    with _digest_parent(support, volume) as (parent, device, _):
        if _member(parent, name, volume) is None:
            return False
        _remove(parent, name, device)
        os.fsync(parent)
    return True


def target_placement(support, package, manifest, manifest_pin, transaction, volume):
    """Read-only: the placed digest (reuse) or this transaction's partial, matched to the target's pinned bytes."""
    partial = partial_name(transaction)
    try:
        with _packaged_runtime(package, manifest['releaseID'], manifest['runtimeInventorySha256']) as mapped:
            _, _, _, runtime_rows, descriptor = mapped
            digest = descriptor['installedDigest']
            with _digest_parent(support, volume) as (parent, device, parent_id):
                names = set(os.listdir(parent))
                name = digest if digest in names else partial
                _require(name in names)
                child = _verified_tree(parent, name, runtime_rows, device, volume)
        return _entry(manifest_pin, manifest['runtimeInventorySha256'], digest, parent_id, child)
    except (OSError, ValueError, TypeError, KeyError, RuntimeContentsError) as error:
        raise CutoverRefusal(REFUSAL) from error


def place_target(support, target, transaction, volume):
    """Journal stage ``runtime-placing``: rename the partial to its digest, or confirm the placed folder.

    Idempotent. The folder must be the exact one the authenticated scope named (file IDs).
    """
    partial = partial_name(transaction)
    digest = target['installedDigest']
    expected = [target['volumeUUID'], target['digestFileID']]
    try:
        with _digest_parent(support, volume) as (parent, _, parent_id):
            _require(parent_id == [target['volumeUUID'], target['parentFileID']])
            placed = _member(parent, digest, volume)
            if placed is None:
                _require(_member(parent, partial, volume) == expected)
                _rename_restore_exclusive(parent, partial, parent, digest)
                os.fsync(parent)
                placed = _member(parent, digest, volume)
            _require(placed == expected)
    except (OSError, ValueError, TypeError, KeyError, RuntimeContentsError) as error:
        raise CutoverRefusal(REFUSAL) from error
