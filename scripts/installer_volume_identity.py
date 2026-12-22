"""Descriptor-bound APFS identities for stored installer evidence on the system Data volume.

Callers retain responsibility for path ownership, permission and transaction checks.
Device numbers are compared only within the current mount. The durable pair is the
volume UUID as an unsigned 128-bit integer, followed by the object's unsigned file ID.
"""
from contextlib import contextmanager
import ctypes
import os
from pathlib import Path
import stat
import struct


_DATA_MOUNT = Path('/System/Volumes/Data')
# Darwin sys/fcntl.h. The pinned Python 3.9 does not export O_NOFOLLOW_ANY.
_OPEN = os.O_RDONLY | 0x20000000 | os.O_NONBLOCK | os.O_CLOEXEC
# Darwin sys/attr.h and sys/mount.h.
_RETURNED = 0x80000000
_VOLUME_INFO = 0x80000000
_MOUNT_POINT = 0x00001000
_MOUNT_FLAGS = 0x00004000
_VOLUME_UUID = 0x00040000
_FS_TYPE_NAME = 0x00100000
_LOCAL_MOUNT = 0x00001000


def _volume_uuid(fd, mount):
    wanted = _MOUNT_POINT | _MOUNT_FLAGS | _VOLUME_UUID | _FS_TYPE_NAME
    request = struct.pack('=HH5I', 5, 0, _RETURNED, _VOLUME_INFO | wanted, 0, 0, 0)
    result = ctypes.create_string_buffer(8192)
    getter = ctypes.CDLL(None, use_errno=True).fgetattrlist
    getter.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_ulong]
    getter.restype = ctypes.c_int
    if getter(fd, request, result, len(result), 0):
        raise OSError(ctypes.get_errno(), 'The mounted volume identity is unavailable.')

    # Each attrreference_t points from its own first byte into the variable data.
    # Darwin returns attributes in bit order after the returned-attribute header.
    header = struct.Struct('=I5I')
    fixed = struct.Struct('=I5IiII16siI')
    (length, common, volume, directory, file, fork, mount_offset, mount_size, flags,
     raw_uuid, name_offset, name_size) = fixed.unpack_from(result)
    if ((common, volume, directory, file, fork) != (_RETURNED, wanted, 0, 0, 0)
            or not fixed.size <= length <= len(result) or not flags & _LOCAL_MOUNT):
        raise ValueError('A verified local filesystem mount is required.')

    def attribute(reference, offset, size):
        start = reference + offset
        if start < fixed.size or size < 1 or start + size > length:
            raise ValueError('Invalid filesystem attributes.')
        return result.raw[start:start + size]

    # A firmlink can make the system Data mount report the same st_dev as its
    # parent. The kernel's mountpoint on this descriptor identifies the true root.
    if attribute(header.size, mount_offset, mount_size) != os.fsencode(mount) + b'\0':
        raise ValueError('The selected directory is not its filesystem mount root.')
    number = int.from_bytes(raw_uuid, 'big')
    if not number or attribute(fixed.size - 8, name_offset, name_size) != b'apfs\0':
        raise ValueError('A local APFS volume with a verified UUID is required.')
    return number


class _MountedVolume:
    def __init__(self, mount, fd):
        self._mount, self._fd = mount, fd
        self._uuid = _volume_uuid(fd, mount)

    def identity(self, fd):
        """Identify an open directory or singly linked regular file on the held volume."""
        if self._fd is None:
            raise ValueError('The volume observation is closed.')
        root = os.fstat(self._fd)
        item = os.fstat(fd)
        if (not os.path.samestat(root, self._mount.lstat()) or root.st_dev != item.st_dev
                or not 0 < item.st_ino < 1 << 64
                or not (stat.S_ISDIR(item.st_mode) or stat.S_ISREG(item.st_mode) and item.st_nlink == 1)):
            raise ValueError('The open object is outside the selected volume or has an unsupported type.')
        return [self._uuid, item.st_ino]

    def mount_identity(self):
        """Read the pinned mount root for a process-local approval, not a recovery record."""
        return self.identity(self._fd)

    def identity_at(self, path):
        """Open a selected slot without following symlinks. Only an absent final name returns None."""
        path = Path(path)
        if not path.is_absolute() or '..' in path.parts or not path.name:
            raise ValueError('An absolute object slot is required.')
        parent = os.open(path.parent, _OPEN | os.O_DIRECTORY)
        try:
            try:
                descriptor = os.open(path.name, _OPEN, dir_fd=parent)
            except FileNotFoundError:
                # The missing slot also needs a verified parent before it can enter a receipt.
                self.identity(parent)
                if not os.path.samestat(os.fstat(parent), path.parent.lstat()):
                    raise ValueError('The selected parent changed during inspection.')
                return None
            try:
                result = self.identity(descriptor)
                if (not os.path.samestat(os.fstat(descriptor), path.lstat())
                        or not os.path.samestat(os.fstat(parent), path.parent.lstat())):
                    raise ValueError('The selected slot changed during inspection.')
                return result
            finally:
                os.close(descriptor)
        finally:
            os.close(parent)


@contextmanager
def _opened_volume(mount):
    """Anchor a mount. The public factory fixes its production pathname."""
    mount = Path(mount)
    fd = os.open(mount, _OPEN | os.O_DIRECTORY)
    try:
        observer = _MountedVolume(mount, fd)
        try:
            observer.identity(fd)
            yield observer
        finally:
            observer._fd = None
    finally:
        os.close(fd)


def system_data_volume():
    """Pin the running system's writable Data volume for the duration of installer custody."""
    return _opened_volume(_DATA_MOUNT)
