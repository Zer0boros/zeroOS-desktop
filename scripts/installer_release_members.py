"""Reconcile logical mounted entries against independently approved release rows."""
from hashlib import sha256
import os
import stat


def verify_mounted_members(root_fd, expected):
    """The S9 caller must bind and hold the read-only mount of the exact approved image.

    Rows are keyed by relative path, with (kind, mode, digest) values. Directories
    have no content digest. Symlink digests cover the raw target, without following it.
    This checks ordinary filesystem entries, not extended attributes or unused image bytes.
    """
    return _walk_members(root_fd, expected, None)


def verify_observed_members(root_fd, expected, observe):
    """Verify every pinned member and inspect its held descriptor, including the root."""
    if not callable(observe):
        raise ValueError('Release member observer is required.')
    return _walk_members(root_fd, expected, observe)


def native_attribute_names_and_acl(native, fd):
    """Observe names and the existence of an ACL without reading attribute values."""
    with native.access_list(fd) as (acl, _size):
        return bool(acl), [name for name, _length in native.attribute_lengths(fd)]


def verify_clean_build_members(root_fd, expected, sizes, *, observe=None):
    """Pre-sign disk images must have an exact size inventory and no extended metadata."""
    from installer_checkpoint_walk import _Native

    if (type(expected) is not dict or type(sizes) is not dict or set(sizes) != set(expected) | {'.'}
            or any(type(n) is not int or n < 0 for n in sizes.values()) or sizes['.'] != 0):
        raise ValueError('The approved disk image size inventory differs.')
    native = _Native()

    def compare(path, fd, info):
        if path == '.' and stat.S_IMODE(info.st_mode) != 0o755:
            raise ValueError('The approved disk image root mode differs.')
        if (0 if stat.S_ISDIR(info.st_mode) else info.st_size) != sizes[path]:
            raise ValueError('The approved disk image member size differs.')
        acl, attrs = native_attribute_names_and_acl(native, fd)
        if info.st_flags or acl:
            raise ValueError('Disk image members must have no flags or ACLs.')
        if attrs:
            raise ValueError('Disk image members must have no extended attributes.')
        if observe is not None:
            observe(path,fd,info)

    return verify_observed_members(root_fd, expected, compare)


def verify_mounted_metadata_and_members(root_fd, expected, metadata_pins):
    """Bind every member and its native metadata digest. 205 X22: no content is scanned here."""
    from installer_checkpoint_walk import _Native
    from rollback_kit import encoded

    if type(expected) is not dict or type(metadata_pins) is not dict or set(metadata_pins) != set(expected) | {'.'}:
        raise ValueError('The approved release member metadata set differs.')
    native = _Native()

    def compare(path, fd, info):
        observed = sha256(encoded(native.metadata(fd, info))).hexdigest()
        if metadata_pins[path] != observed:
            raise ValueError('Release member metadata differs from its approval.')

    return _walk_members(root_fd, expected, compare)


def _walk_members(root_fd, expected, compare):
    refusal = 'Release member inventory could not be verified.'
    def require(ok):
        if not ok:
            raise ValueError(refusal)

    def identity(info):
        return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_size,
                info.st_mtime_ns, info.st_ctime_ns)

    root = os.fstat(root_fd)
    require(stat.S_ISDIR(root.st_mode) and type(expected) is dict and 0 < len(expected) <= 250000)
    seen = set()

    def walk(directory, prefix, depth):
        require(depth <= 128)
        before = identity(os.fstat(directory))
        with os.scandir(directory) as entries:
            for entry in entries:
                name = entry.name
                path = prefix + name
                require(path in expected and path not in seen)
                seen.add(path)
                info = os.stat(name, dir_fd=directory, follow_symlinks=False)
                require(info.st_dev == root.st_dev)
                mode = stat.S_IMODE(info.st_mode)
                if stat.S_ISLNK(info.st_mode):
                    if compare is not None:
                        from installer_checkpoint_walk import _DARWIN_SYMLINK
                        fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | _DARWIN_SYMLINK, dir_fd=directory)
                        try:
                            require(identity(os.fstat(fd)) == identity(info))
                            compare(path, fd, info)
                            require(identity(os.fstat(fd)) == identity(info))
                        finally:
                            os.close(fd)
                    link = os.readlink(name, dir_fd=directory)
                    target = os.fsencode(link)
                    require(expected[path] == ('link', mode, sha256(target).hexdigest()))
                else:
                    is_directory = stat.S_ISDIR(info.st_mode)
                    require(is_directory or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1))
                    flags = os.O_DIRECTORY if is_directory else os.O_NONBLOCK
                    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | flags, dir_fd=directory)
                    try:
                        require(identity(os.fstat(fd)) == identity(info))
                        if compare is not None:
                            compare(path, fd, info)
                        if is_directory:
                            require(expected[path] == ('directory', mode, None))
                            walk(fd, path+'/', depth+1)
                        else:
                            digest = sha256()
                            while True:
                                block = os.read(fd, 1024*1024)
                                if not block:
                                    break
                                digest.update(block)
                            require(expected[path] == ('file', mode, digest.hexdigest()))
                        require(identity(os.fstat(fd)) == identity(info))
                    finally:
                        os.close(fd)
                require(identity(os.stat(name, dir_fd=directory, follow_symlinks=False)) == identity(info))
        require(identity(os.fstat(directory)) == before)

    try:
        if compare is not None:
            compare('.', root_fd, root)
        walk(root_fd, '', 0)
        require(identity(os.fstat(root_fd)) == identity(root))
        require(seen == expected.keys())
    except (OSError, UnicodeError):
        raise ValueError(refusal) from None
    return len(seen)
