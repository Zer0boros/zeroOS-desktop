"""Filesystem custody for the enrolled installer's authenticated retirement records."""
from contextlib import contextmanager, ExitStack
from hashlib import sha256
import errno
import os
import secrets
import stat

from backup_inventory import InventoryError, _open_absolute_directory, _rename_restore_exclusive


class RetentionHold(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def hold_reason(error, fallback='retention-filesystem-unverified'):
    """Keep the original reason from custody or classify a failed filesystem observation."""
    if isinstance(error, RetentionHold):
        return error.reason
    if isinstance(error, OSError):
        return {errno.ELOOP: 'retention-leaf-changed', errno.ENOENT: 'retention-leaf-changed',
                errno.ENOTDIR: 'retention-parent-changed', errno.EXDEV: 'retention-volume-changed',
                errno.EEXIST: 'retention-destination-occupied'}.get(error.errno, 'retention-filesystem-unverified')
    return fallback


@contextmanager
def open_parent(path):
    try:
        # Directory membership may change independently while its identity stays the same.
        fd = _open_absolute_directory(path, identify=lambda info: (info.st_dev, info.st_ino))
    except (OSError, InventoryError) as error:
        raise RetentionHold('retention-parent-unverified') from error
    try:
        yield fd
    finally:
        os.close(fd)


def check_parent(path, fd):
    with open_parent(path) as current:
        if not os.path.samestat(os.fstat(fd), os.fstat(current)):
            raise RetentionHold('retention-parent-changed')


def check_name(parent, name, fd):
    try:
        found = os.stat(name, dir_fd=parent, follow_symlinks=False)
    except OSError as error:
        raise RetentionHold(hold_reason(error)) from error
    if not os.path.samestat(os.fstat(fd), found):
        raise RetentionHold('retention-leaf-changed')


@contextmanager
def held_leaf(parent, name):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    try:
        info = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
            raise RetentionHold('retention-leaf-unverified')
        fd = os.open(name, flags, dir_fd=parent)
    except OSError as error:
        raise RetentionHold(hold_reason(error)) from error
    try:
        if not os.path.samestat(os.fstat(fd), info):
            raise RetentionHold('retention-leaf-changed')
        check_name(parent, name, fd)
        yield fd
    finally:
        os.close(fd)


def sync_parent(fd):
    try:
        os.fsync(fd)
    except OSError as error:
        raise RetentionHold('retention-sync-unverified') from error


def identity(volume, fd):
    try:
        result = volume.identity(fd)
        if not result or len(result) != 2:
            raise ValueError('Missing identity.')
        return list(result)
    except (OSError, ValueError, TypeError) as error:
        raise RetentionHold('retention-volume-unverified') from error


def move(source, target, volume, expected, *, moved=False, writable=False):
    """Move or authenticate the already-moved object before advancing durable state.

    ``writable`` gives an owned read-only folder owner write access first: macOS refuses to move a
    folder to another parent without it (the 205 AI runtime folders are read-only).
    """
    with open_parent(source.parent) as origin, open_parent(target.parent) as destination:
        if identity(volume, origin)[0] != expected[0] or identity(volume, destination)[0] != expected[0]:
            raise RetentionHold('retention-volume-changed')
        parent, name = (destination, target.name) if moved else (origin, source.name)
        with held_leaf(parent, name) as leaf:
            if identity(volume, leaf) != list(expected):
                raise RetentionHold('retention-identity-changed')
            check_parent(source.parent, origin)
            check_parent(target.parent, destination)
            check_name(parent, name, leaf)
            if moved:
                try:
                    other = os.stat(source.name, dir_fd=origin, follow_symlinks=False)
                except FileNotFoundError:
                    pass
                else:
                    if stat.S_ISLNK(other.st_mode) or os.path.samestat(os.fstat(leaf), other):
                        raise RetentionHold('retention-quarantine-ambiguous')
            else:
                restore = None
                info = os.fstat(leaf)
                if (writable and stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
                        and not info.st_mode & stat.S_IWUSR):
                    restore = stat.S_IMODE(info.st_mode)
                    os.fchmod(leaf, restore | stat.S_IWUSR)
                try:
                    _rename_restore_exclusive(origin, source.name, destination, target.name)
                except OSError as error:
                    # Review F2: a folder kept at its place is read-only again (best effort; restoring
                    # never widens access, and a failed restore keeps reuse refused, fail-closed).
                    if restore is not None:
                        try:
                            os.fchmod(leaf, restore)
                        except OSError:
                            pass
                    raise RetentionHold(hold_reason(error)) from error
            check_name(destination, target.name, leaf)
            sync_parent(origin)
            sync_parent(destination)
            check_parent(source.parent, origin)
            check_parent(target.parent, destination)
            check_name(destination, target.name, leaf)


def write_bytes(path, raw, *, replace=False, scratch_prefix=None):
    """Publish within one held directory. Keep the existing on-disk bytes and names."""
    with open_parent(path.parent) as parent, ExitStack() as held:
        old = held.enter_context(held_leaf(parent, path.name)) if replace else None
        if old is not None:
            info = os.fstat(old)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
                raise RetentionHold('retention-record-changed')
        scratch = (scratch_prefix or path.name+'.tmp-') + secrets.token_hex(16)
        fd = os.open(scratch, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        with os.fdopen(fd, 'wb') as stream:
            try:
                stream.write(raw)
                stream.flush()
                os.fsync(fd)
                check_parent(path.parent, parent)
                check_name(parent, scratch, fd)
                if old is None:
                    _rename_restore_exclusive(parent, scratch, parent, path.name)
                else:
                    check_name(parent, path.name, old)
                    os.replace(scratch, path.name, src_dir_fd=parent, dst_dir_fd=parent)
                    if os.fstat(old).st_nlink != 0:
                        raise RetentionHold('retention-record-changed')
                check_name(parent, path.name, fd)
                sync_parent(parent)
                check_parent(path.parent, parent)
            finally:
                try:
                    scratch_info = os.stat(scratch, dir_fd=parent, follow_symlinks=False)
                except FileNotFoundError:
                    pass
                else:
                    if os.path.samestat(scratch_info, os.fstat(fd)):
                        os.unlink(scratch, dir_fd=parent)
                        sync_parent(parent)


def remove_inventory(path, volume, expected, digest, limit):
    with open_parent(path.parent) as parent:
        try:
            os.stat(path.name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            check_parent(path.parent, parent)
            sync_parent(parent)
            return
        with held_leaf(parent, path.name) as fd:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_size > limit or identity(volume, fd) != list(expected)
                    or sha256(os.pread(fd, info.st_size+1, 0)).hexdigest() != digest
                    or os.fstat(fd).st_ctime_ns != info.st_ctime_ns):
                raise RetentionHold('checkpoint-inventory-changed')
            check_parent(path.parent, parent)
            check_name(parent, path.name, fd)
            if os.fstat(fd).st_nlink != 1:
                raise RetentionHold('checkpoint-inventory-changed')
            os.unlink(path.name, dir_fd=parent)
            if os.fstat(fd).st_nlink != 0:
                raise RetentionHold('retention-delete-unverified')
        sync_parent(parent)
        check_parent(path.parent, parent)
