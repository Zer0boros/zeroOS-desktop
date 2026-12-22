"""X26: remove a leftover AI runtime that holds exactly this package's signed runtime files.

Gate docs/architecture-gates/2026-12-07-205-installer-remove.md §4.2, §4.5, §5. A tree is removable only when
``support`` holds nothing but the closed list, ``runtimes/mlx`` holds at most this package's installedDigest,
and that tree passes the byte-for-byte check against the package's signed runtime rows (pinned by
runtimeInventorySha256). Removal renames ``runtimes`` exclusively to a quarantine name, re-checks its identity,
then deletes only recorded entries bottom-up through held descriptors. Unknown is never removed.
"""
from hashlib import sha256
import os
import re
import stat

from backup_inventory import _rename_restore_exclusive
from installer_finder_remove import RemoveRefusal, household_blockers, scope_digest, support_scope
from installer_maintenance_engine import canonical
from installer_runtime_package import _check_tree, _file_matches, _packaged_runtime

QUARANTINE = '.zeroos-removing-runtimes'
ALLOWED = frozenset({'runtimes', QUARANTINE, 'installation.lock', 'finder-fresh-offers', 'installer-starting'})
_OFFER = re.compile('[0-9a-f]{64}\\.json')
_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
_FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
UNPROVEN = 'The files from an earlier installation could not be proven to be this installer\'s. Nothing was removed.'


def _require(condition, text=UNPROVEN):
    if not condition:
        raise RemoveRefusal(text)


def _kind(info):
    if stat.S_ISDIR(info.st_mode):
        return 'directory'
    if stat.S_ISREG(info.st_mode):
        return 'file'
    return 'symlink' if stat.S_ISLNK(info.st_mode) else 'other'


def _private(parent, name, device, *, mode=0o700):
    fd = os.open(name, _DIR, dir_fd=parent)
    info = os.fstat(fd)
    if (not os.path.samestat(info, os.stat(name, dir_fd=parent, follow_symlinks=False))
            or info.st_uid != os.getuid() or info.st_dev != device
            or (mode is not None and stat.S_IMODE(info.st_mode) != mode)):
        os.close(fd)
        raise RemoveRefusal(UNPROVEN)
    return fd


def _check_support(support, names, device):
    """§4.2 rule 1: the closed support list, with each kept name in its expected empty or private form."""
    _require(names <= ALLOWED and (('runtimes' in names) != (QUARANTINE in names)))
    if 'installation.lock' in names:
        info = os.stat('installation.lock', dir_fd=support, follow_symlinks=False)
        _require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1)
    for name in ('finder-fresh-offers', 'installer-starting'):
        if name not in names:
            continue
        fd = _private(support, name, device)
        try:
            entries = os.listdir(fd)
            if name == 'installer-starting':
                _require(not entries)
            for entry in entries:
                info = os.stat(entry, dir_fd=fd, follow_symlinks=False)
                _require(_OFFER.fullmatch(entry) is not None and stat.S_ISREG(info.st_mode))
        finally:
            os.close(fd)


def _resume_tree(parent, digest, rows, device):
    """§4.2 Resume: every present entry is a signed row with the same type, size, SHA-256, mode or target."""
    by_path = {row['path']: row for row in rows}

    def visit(fd, path):
        for leaf in os.listdir(fd):
            relative = leaf if path == '.' else path+'/'+leaf
            row = by_path.get(relative)
            info = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
            _require(row is not None and info.st_dev == device and info.st_uid == os.getuid()
                     and _kind(info) == row['type'])
            if row['type'] == 'symlink':
                _require(os.readlink(leaf, dir_fd=fd) == row['target'] and info.st_nlink == 1)
            elif row['type'] == 'directory':
                child = _private(fd, leaf, device, mode=None)
                try:
                    _require(stat.S_IMODE(os.fstat(child).st_mode) in (0o555, 0o755))
                    visit(child, relative)
                finally:
                    os.close(child)
            else:
                child = os.open(leaf, _FILE, dir_fd=fd)
                try:
                    held = os.fstat(child)
                    _require(os.path.samestat(held, info) and held.st_nlink == 1
                             and stat.S_IMODE(held.st_mode) == row['mode'] and held.st_size == row['bytes']
                             and _file_matches(child, row))
                finally:
                    os.close(child)

    root = _private(parent, digest, device, mode=None)
    try:
        _require(stat.S_IMODE(os.fstat(root).st_mode) in (0o555, 0o755))
        visit(root, '.')
    finally:
        os.close(root)


def _record(fd, path, record, children, device):
    """Every entry's file ID, type, size and ctime, read through held descriptors (same process, §4.2)."""
    names = sorted(os.listdir(fd))
    children[path] = names
    for leaf in names:
        relative = leaf if path == '.' else path+'/'+leaf
        info = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
        _require(info.st_dev == device and _kind(info) != 'other')
        record[relative] = (info.st_ino, _kind(info), info.st_size, info.st_ctime_ns)
        if stat.S_ISDIR(info.st_mode):
            child = _private(fd, leaf, device, mode=None)
            try:
                _require(os.path.samestat(os.fstat(child), info))
                _record(child, relative, record, children, device)
            finally:
                os.close(child)


def inspect(home, applications, package, manifest, volume, workspace):
    """Read-only: (D, state) for a provable leftover runtime, or RemoveRefusal. Creates and opens no key."""
    from native_installation import SUPPORT
    uuid = volume.mount_identity()[0]
    support_path = home/SUPPORT
    household_blockers(home, applications, workspace)
    identity, names = support_scope(support_path, volume, uuid)
    support = os.open(support_path, _DIR)
    try:
        info = os.fstat(support)
        device = info.st_dev
        _require(os.path.samestat(info, os.lstat(support_path)) and list(volume.identity(support)) == identity)
        _check_support(support, set(os.listdir(support)), device)
        top = 'runtimes' if 'runtimes' in names else QUARANTINE
        items = {'runtimes': None, 'quarantine': None, 'mlx': None, 'digestDir': None, 'digest': None,
                 'inventorySHA256': manifest['runtimeInventorySha256'], 'present': None}
        with _packaged_runtime(package[0], manifest['releaseID'], manifest['runtimeInventorySha256']) as mapped:
            rows, digest = mapped[3], mapped[4]['installedDigest']
            tree = _private(support, top, device)
            try:
                items['runtimes' if top == 'runtimes' else 'quarantine'] = list(volume.identity(tree))
                _require(set(os.listdir(tree)) <= {'mlx'})
                if 'mlx' in os.listdir(tree):
                    mlx = _private(tree, 'mlx', device)
                    try:
                        items['mlx'] = list(volume.identity(mlx))
                        _require(set(os.listdir(mlx)) <= {digest})
                        if digest in os.listdir(mlx):
                            if top == 'runtimes':
                                _check_tree(mlx, digest, rows, device)  # Root mode 0555; no operational allowance.
                            else:
                                _resume_tree(mlx, digest, rows, device)
                            folder = _private(mlx, digest, device, mode=None)
                            try:
                                items['digestDir'], items['digest'] = list(volume.identity(folder)), digest
                            finally:
                                os.close(folder)
                    finally:
                        os.close(mlx)
                record, children = {}, {}
                top_info = os.fstat(tree)
                record['.'] = (top_info.st_ino, 'directory', top_info.st_size, top_info.st_ctime_ns)
                _record(tree, '.', record, children, device)
            finally:
                os.close(tree)
        _require(all(value is None or value[0] == uuid
                     for value in (items['runtimes'], items['quarantine'], items['mlx'], items['digestDir'])))
        items['present'] = sha256(canonical(sorted([path, row[1], row[0]] for path, row in record.items()))).hexdigest()
        _require(os.path.samestat(os.fstat(support), os.lstat(support_path)))
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        if isinstance(error, RemoveRefusal):
            raise
        raise RemoveRefusal(UNPROVEN) from error
    finally:
        os.close(support)
    scope = scope_digest('leftover-runtime', os.getuid(), uuid, package, identity, names, items)
    return scope, {'top': top, 'items': items, 'record': record, 'children': children}


def _delete(parent, name, fd, path, state):
    """Delete one recorded directory bottom-up; any difference stops and keeps the rest (§4.2)."""
    record, children = state['record'], state['children']
    info = os.fstat(fd)
    expected = record[path]
    _require((info.st_ino, 'directory') == expected[:2]
             and (path == '.' or (info.st_size, info.st_ctime_ns) == expected[2:])
             and os.path.samestat(info, os.stat(name, dir_fd=parent, follow_symlinks=False))
             and sorted(os.listdir(fd)) == children[path], 'The earlier files changed during removal. Removal stopped.')
    if not info.st_mode & stat.S_IWUSR:
        os.fchmod(fd, stat.S_IMODE(info.st_mode) | stat.S_IWUSR)
    for leaf in children[path]:
        relative = leaf if path == '.' else path+'/'+leaf
        row = record[relative]
        if row[1] == 'directory':
            child = os.open(leaf, _DIR, dir_fd=fd)
            try:
                _delete(fd, leaf, child, relative, state)
            finally:
                os.close(child)
            continue
        held = os.open(leaf, _FILE, dir_fd=fd) if row[1] == 'file' else None
        try:
            current = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
            _require((current.st_ino, _kind(current), current.st_size, current.st_ctime_ns) == row
                     and (held is None or os.path.samestat(os.fstat(held), current)),
                     'The earlier files changed during removal. Removal stopped.')
            os.unlink(leaf, dir_fd=fd)
            os.fsync(fd)
            _require((os.fstat(held).st_nlink == 0) if held is not None else leaf not in os.listdir(fd),
                     'An earlier file changed during removal. Removal stopped.')
        finally:
            if held is not None:
                os.close(held)
    _require(not os.listdir(fd) and os.path.samestat(os.fstat(fd), os.stat(name, dir_fd=parent, follow_symlinks=False)),
             'The earlier files changed during removal. Removal stopped.')
    os.rmdir(name, dir_fd=parent)
    os.fsync(parent)
    # APFS keeps a link count on an open removed directory: prove absence by name.
    _require(name not in os.listdir(parent), 'An earlier folder changed during removal. Removal stopped.')


def remove(home, applications, package, manifest, volume, workspace, approved_scope):
    """§4.5 steps 3-4 under the caller's Finder mutex and installation_lock: recompute D, then delete."""
    from native_installation import SUPPORT
    scope, state = inspect(home, applications, package, manifest, volume, workspace)
    if scope != approved_scope:
        raise RemoveRefusal('The earlier files changed after approval. Nothing was removed.')
    support_path = home/SUPPORT
    support = os.open(support_path, _DIR)
    try:
        _require(os.path.samestat(os.fstat(support), os.lstat(support_path)))
        if state['top'] == 'runtimes':
            expected = state['items']['runtimes']
            _rename_restore_exclusive(support, 'runtimes', support, QUARANTINE)
            os.fsync(support)
        else:
            expected = state['items']['quarantine']
        tree = os.open(QUARANTINE, _DIR, dir_fd=support)
        try:
            # A name swapped between the locked check and the rename stops here: nothing deleted, no rename back.
            _require(list(volume.identity(tree)) == expected, 'The earlier files changed before removal. Removal stopped.')
            _delete(support, QUARANTINE, tree, '.', state)
        finally:
            os.close(tree)
        os.fsync(support)
        _require(QUARANTINE not in os.listdir(support) and 'runtimes' not in os.listdir(support))
    finally:
        os.close(support)
