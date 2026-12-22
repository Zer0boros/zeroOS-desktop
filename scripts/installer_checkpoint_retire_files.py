"""Describe and remove only proven survivors of a parked, previously sealed checkpoint."""
from contextlib import contextmanager
from hashlib import sha256
import os
import stat

from installer_checkpoint_walk import _Native, _DARWIN_SYMLINK, _FILE, _DIR
from installer_maintenance_engine import canonical
from installer_retention import RetentionHold

# Limit work under the installer's host locks. Larger inventories stay recoverable in place.
MAX_NODES = 125000
MAX_BYTES = 64 * 1024 ** 2


def need(condition):
    if not condition:
        raise RetentionHold('checkpoint-content-unverified')


def _stable(a, b):
    return (os.path.samestat(a, b) and a.st_mode == b.st_mode and a.st_ctime_ns == b.st_ctime_ns
            and a.st_mtime_ns == b.st_mtime_ns and a.st_size == b.st_size and a.st_nlink == b.st_nlink)


@contextmanager
def _opened(parent, name, device):
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    need(info.st_dev == device and info.st_uid == os.getuid())
    if stat.S_ISDIR(info.st_mode):
        flags = _DIR
    elif stat.S_ISREG(info.st_mode):
        flags = _FILE
    elif stat.S_ISLNK(info.st_mode):
        flags = os.O_RDONLY | _DARWIN_SYMLINK | os.O_NONBLOCK
    else:
        raise RetentionHold('checkpoint-special-file')
    fd = os.open(name, flags, dir_fd=parent)
    try:
        need(_stable(info, os.fstat(fd)))
        yield fd, info
    finally:
        os.close(fd)


def visit(parent, name, root_id, volume, *, expected=None, purge=False, tick, point=lambda _: None):
    """The exact directory gets its own blind path keys, durable file IDs and content fingerprints.

    A resumed walk verifies all surviving objects before removing any of them. Each effect checks
    its still-open object again. Never follows a symlink, crosses mounts or adopts a renamed tree.
    Missing objects are accepted only by the caller's authenticated irreversible phase.
    """
    native = _Native(tick)
    device = os.fstat(parent).st_dev
    first = {}
    link_counts = {}

    def content(fd, length):
        digest = sha256()
        while length:
            tick()
            chunk = os.read(fd, min(length, 1024 * 1024))
            need(chunk)
            digest.update(chunk)
            length -= len(chunk)
        return digest.hexdigest()

    def walk(pfd, leaf, rel, removing, ancestors):
        tick()
        with _opened(pfd, leaf, device) as (fd, info):
            if not rel:
                need(volume.identity(fd) == root_id)
            is_dir = stat.S_ISDIR(info.st_mode)
            metadata = native.metadata(fd, info)
            if is_dir:
                # Removing a verified child necessarily changes its parent's mtime.
                metadata[4] = None
                payload = 'directory'
            elif stat.S_ISLNK(info.st_mode):
                payload = ['link', sha256(os.fsencode(os.readlink(leaf, dir_fd=pfd))).hexdigest()]
            else:
                payload = ['file', info.st_size, content(fd, info.st_size)]
            key = sha256(os.fsencode(rel)).hexdigest()
            fingerprint = sha256(canonical([info.st_ino, metadata, payload])).hexdigest()
            if expected is not None:
                need(expected.get(key) == fingerprint)
            if not removing:
                need(len(first) < MAX_NODES)
                first[key] = fingerprint
                if not is_dir:
                    seen, total = link_counts.get(info.st_ino, (0, info.st_nlink))
                    need(total == info.st_nlink)
                    link_counts[info.st_ino] = (seen + 1, total)
            else:
                need(first.get(key) == fingerprint)
            need(_stable(info, os.fstat(fd)))
            if is_dir:
                for child in sorted(os.listdir(fd)):
                    walk(fd, child, rel + '/' + child, removing, ancestors + [(pfd, leaf, info)])
            tick()
            now = os.fstat(fd)
            named = os.stat(leaf, dir_fd=pfd, follow_symlinks=False)
            if removing and is_dir:
                need(os.path.samestat(now, info) and not os.listdir(fd) and os.path.samestat(now, named))
                meta = native.metadata(fd, now)
                meta[4] = None
                need(meta == metadata)
            else:
                need(_stable(info, now) and _stable(now, named))
            if removing:
                # A held child descriptor still opens its former contents after a parent is renamed.
                # Check each containing name against the original descriptor immediately at the effect.
                for container, component, old in ancestors:
                    need(os.path.samestat(os.stat(component, dir_fd=container, follow_symlinks=False), old))
                if is_dir:
                    os.rmdir(leaf, dir_fd=pfd)
                else:
                    os.unlink(leaf, dir_fd=pfd)
                os.fsync(pfd)
                point('removed-entry')

    walk(parent, name, '', False, [])
    need(all(seen == total for seen, total in link_counts.values()))
    if purge:
        need(isinstance(expected, dict))
        walk(parent, name, '', True, [])
    return first
