"""Remove entries from the verified Setup inventory under Install custody."""
from contextlib import ExitStack
import hashlib
import os
from pathlib import PurePosixPath
import stat


def _check(value):
    if not value:
        raise ValueError('The workspace changed during removal. Removal stopped.')


def remove_item(home, workspace_name, entries, relative, volume, recheck):
    """Keep ancestors and the target open until the descriptor-relative unlink is synced."""
    row = entries[relative]
    path = PurePosixPath(relative)
    _check(not path.is_absolute() and '..' not in path.parts)
    parts = (workspace_name, *path.parts)
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with ExitStack() as held:
        parent = os.open(home, flags | os.O_DIRECTORY)
        held.callback(os.close, parent)
        links = [(None, home, parent)]
        for index, name in enumerate(parts):
            expected_path = '/'.join(parts[1:index+1]) or '.'
            expected = entries[expected_path]
            directory = expected['type'] == 'directory'
            child = os.open(name, flags | (os.O_DIRECTORY if directory else 0), dir_fd=parent)
            held.callback(os.close, child)
            info = os.fstat(child)
            _check(volume.identity(child) == expected['identity'] and info.st_uid == os.getuid())
            links.append((parent, name, child))
            if index < len(parts)-1:
                _check(directory)
                parent = child
        recheck()
        info = os.fstat(child)
        _check(info.st_size == row['size'])
        if directory:
            _check(not os.listdir(child))
        else:
            _check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
            digest = hashlib.sha256()
            for chunk in iter(lambda: os.read(child, 262144), b''):
                digest.update(chunk)
            _check(digest.hexdigest() == row['sha256'])
        for ancestor, component, fd in links:
            named = os.stat(component, dir_fd=ancestor, follow_symlinks=False)
            _check(os.path.samestat(named, os.fstat(fd)))
        now = os.fstat(child)
        _check((now.st_ctime_ns, now.st_mtime_ns, now.st_mode, now.st_nlink, now.st_size)
               == (info.st_ctime_ns, info.st_mtime_ns, info.st_mode, info.st_nlink, info.st_size))
        if directory:
            os.rmdir(parts[-1], dir_fd=parent)
        else:
            os.unlink(parts[-1], dir_fd=parent)
        os.fsync(parent)
        if directory:
            # APFS keeps a nonzero link count on an open, removed directory.
            _check(parts[-1] not in os.listdir(parent))
        else:
            _check(os.fstat(child).st_nlink == 0)
        del entries[relative]
        parent_path = str(path.parent)
        if relative != '.':
            _check(volume.identity(parent) == entries[parent_path]['identity'])
            entries[parent_path] = {**entries[parent_path], 'size':os.fstat(parent).st_size}
        for ancestor, component, fd in links[:-1]:
            _check(os.path.samestat(os.stat(component, dir_fd=ancestor, follow_symlinks=False), os.fstat(fd)))
        recheck()
