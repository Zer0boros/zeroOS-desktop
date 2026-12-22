"""Private copy and verification during Fresh preparation. No installed-path or receipt writer."""
from hashlib import sha256
import os
import re
import stat

from backup_inventory import _rename_restore_exclusive
from installer_runtime_contents import RUNTIME
from installer_runtime_package import (
    _DIRECTORY, _bound_runtime_inventory, _check_tree, _opened, _packaged_runtime, _require, _state,
)


class InstallCopyProgress:
    """Report each whole percent of bytes written into the private staging area."""

    def __init__(self, total, emit):
        self.total = total
        self.emit = emit
        self.written = 0
        self.percent = 0

    def copied(self, count):
        self.written += count
        percent = min(100, 100 * self.written // self.total) if self.total else 0
        if percent > self.percent:
            self.percent = percent
            self.emit(0x80 + percent)


def _copy_rows(source, target, rows, device, *, omit_mapped_payload=False, progress=None):
    """Traverse the packaged and private stage directories through held fds only."""
    children = {}
    root_mode = None
    for row in rows:
        path = row['path']
        if path == '.':
            root_mode = row['mode']
        else:
            parent, _, name = path.rpartition('/')
            children.setdefault(parent or '.', {})[name] = row

    def visit(directory, output, path, mode):
        expected = children.get(path, {})
        names = set(expected)
        if path == '.' and omit_mapped_payload:
            names.add(RUNTIME)
        _require(set(os.listdir(directory)) == names and stat.S_IMODE(os.fstat(directory).st_mode) == mode,
                 'The packaged entries changed before copying.')
        for name, row in expected.items():
            kind = row['type']
            if kind == 'symlink':
                info = os.stat(name, dir_fd=directory, follow_symlinks=False)
                target = os.readlink(name, dir_fd=directory)
                _require(stat.S_ISLNK(info.st_mode) and info.st_dev == device and info.st_nlink == 1
                         and stat.S_IMODE(info.st_mode) == row['mode'] and target == row['target']
                         and _state(info) == _state(os.stat(name, dir_fd=directory, follow_symlinks=False)),
                         'A packaged alias changed during staging.')
                os.symlink(target, name, dir_fd=output)
                os.chmod(name, row['mode'], dir_fd=output, follow_symlinks=False)
                continue
            with _opened(directory, name, directory=kind == 'directory', device=device) as (opened, info):
                _require(stat.S_IMODE(info.st_mode) == row['mode'], 'A packaged entry mode changed.')
                if kind == 'directory':
                    os.mkdir(name, 0o700, dir_fd=output)
                    child = os.open(name, _DIRECTORY, dir_fd=output)
                    try:
                        visit(opened, child, row['path'], row['mode'])
                        _require(os.path.samestat(os.fstat(child), os.stat(name, dir_fd=output, follow_symlinks=False)),
                                 'The staged runtime directory changed.')
                    finally:
                        os.close(child)
                else:
                    _require(info.st_size == row['bytes'], 'A packaged file length changed.')
                    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
                    with os.fdopen(os.open(name, flags, 0o600, dir_fd=output), 'wb') as copied:
                        checksum = sha256()
                        left = row['bytes']
                        while left:
                            chunk = os.read(opened, min(left, 1024 * 1024))
                            _require(chunk, 'A packaged file ended early.')
                            written = copied.write(chunk)
                            if progress is not None:
                                progress.copied(written)
                            checksum.update(chunk)
                            left -= len(chunk)
                        _require(not os.read(opened, 1) and checksum.hexdigest() == row['sha256'],
                                 'A packaged file changed during staging.')
                        copied.flush()
                        os.fchmod(copied.fileno(), row['mode'])
                        os.fsync(copied.fileno())
        os.fchmod(output, mode)
        os.fsync(output)

    _require(stat.S_IMODE(os.fstat(target).st_mode) == 0o700 and not os.listdir(target),
             'The private staging directory is unavailable.')
    visit(source, target, '.', root_mode)


def _private_stage(parent, volume, expected_parent):
    info = os.fstat(parent)
    _require(volume.identity(parent) == expected_parent and not os.listdir(parent),
             'The approved private runtime stage changed or is occupied.')
    _require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700,
             'The approved private runtime stage is unsafe.')
    return info.st_dev


def _stage_digest(package, manifest, parent, attempt, volume, expected_parent, *, progress=None):
    """Create the projected digest in the caller's held, private staging directory only."""
    _require(type(attempt) is str and re.fullmatch('[0-9a-f]{32}', attempt),
             'The approved installation attempt is unavailable.')
    destination_device = _private_stage(parent, volume, expected_parent)
    partial = '.partial-' + attempt
    with _bound_runtime_inventory(package, manifest['releaseID'], manifest['runtimeInventorySha256']) as mapped:
        source, device, _, rows, descriptor = mapped
        available = os.fstatvfs(parent)
        _require(available.f_bavail * available.f_frsize >= descriptor['bytes'] + descriptor['spaceMarginBytes'],
                 'The private stage has insufficient space for the AI runtime.')
        os.mkdir(partial, 0o700, dir_fd=parent)
        os.fsync(parent)
        tree = os.open(partial, _DIRECTORY, dir_fd=parent)
        try:
            expected_tree = volume.identity(tree)
            _require(expected_tree[0] == expected_parent[0], 'The private runtime stage crosses volumes.')
            # The copy verifies every source entry against the pinned inventory as it reads.
            with _opened(source, RUNTIME, directory=True, device=device) as (packaged, _):
                _copy_rows(packaged, tree, rows, device, progress=progress)
            _check_tree(parent, partial, rows, destination_device)
            _require(volume.identity(parent) == expected_parent and volume.identity(tree) == expected_tree
                     and os.path.samestat(os.fstat(tree), os.stat(partial, dir_fd=parent, follow_symlinks=False)),
                     'The copied runtime changed before its private rename.')
            digest = descriptor['installedDigest']
            _rename_restore_exclusive(parent, partial, parent, digest)
            os.fsync(parent)
            _require(volume.identity(parent) == expected_parent and volume.identity(tree) == expected_tree
                     and os.path.samestat(os.fstat(tree), os.stat(digest, dir_fd=parent, follow_symlinks=False)),
                     'The copied runtime changed during its private rename.')
            return expected_tree
        finally:
            os.close(tree)


def _stage_shell(package, manifest, parent, volume, expected_parent, *, progress=None):
    """Create the release shell in a separate held private stage; keep the original descriptor row."""
    destination_device = _private_stage(parent, volume, expected_parent)
    identifier = manifest['releaseID']
    with _packaged_runtime(package, identifier, manifest['runtimeInventorySha256']) as mapped:
        source, device, rows, _, _ = mapped
        expected = [row for row in rows if row['path'] != RUNTIME and not row['path'].startswith(RUNTIME+'/')]
        os.mkdir(identifier, 0o700, dir_fd=parent)
        os.fsync(parent)
        shell = os.open(identifier, _DIRECTORY, dir_fd=parent)
        try:
            expected_tree = volume.identity(shell)
            _require(expected_tree[0] == expected_parent[0], 'The private release shell crosses volumes.')
            _copy_rows(source, shell, expected, device, omit_mapped_payload=True, progress=progress)
            _check_tree(parent, identifier, expected, destination_device, root_mode=os.fstat(source).st_mode & 0o7777)
            _require(volume.identity(parent) == expected_parent and volume.identity(shell) == expected_tree
                     and os.path.samestat(os.fstat(shell), os.stat(identifier, dir_fd=parent, follow_symlinks=False)),
                     'The copied release shell changed in its private stage.')
            return expected_tree
        finally:
            os.close(shell)
