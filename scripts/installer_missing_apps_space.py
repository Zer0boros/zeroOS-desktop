'''Capacity arithmetic for the two enrolled missing-apps actions.

Use only paths already bound by the issuer's verified package and selection.
A current volume number only groups a capacity measurement. Observations
are read-only and do not authenticate a package, journal or durable identity.
'''

from collections import Counter
from dataclasses import dataclass
import os
from pathlib import Path
import stat

from installer_checkpoint_walk import _Native, _DARWIN_SYMLINK
from installer_maintenance_engine import CutoverRefusal


REFUSAL = 'The installer could not verify the space needed for this installation.'


def _amount(value):
    if type(value) is not int or value < 0:
        raise CutoverRefusal(REFUSAL)
    return value


def _block_bytes(value):
    block = _amount(value)
    if not block or block & (block - 1):
        raise CutoverRefusal(REFUSAL)
    return block


def _round_up(size, block):
    return ((size + block - 1) // block) * block


@dataclass(frozen=True)
class Footprint:
    volume: int
    block_bytes: int
    regular_sizes: tuple
    directories: int
    additional_allocation: int = 0

    def __post_init__(self):
        _amount(self.volume)
        _block_bytes(self.block_bytes)
        if type(self.regular_sizes) is not tuple:
            raise CutoverRefusal(REFUSAL)
        _amount(self.additional_allocation)
        _amount(self.directories)
        for size in self.regular_sizes:
            _amount(size)

    @property
    def budget(self):
        block = max(4096, self.block_bytes)
        return self.additional_allocation + self.directories * block + sum(_round_up(size, block) + block for size in self.regular_sizes)


@dataclass(frozen=True)
class VolumeCapacity:
    volume: int
    block_bytes: int
    free_bytes: int


def _canonical_stat(path):
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise CutoverRefusal(REFUSAL)
    return path.lstat()


def observe_capacity(destination, pin):
    """Measure allocation in the mounted directory already pinned by the caller."""
    path = Path(destination)
    try:
        original = _canonical_stat(path)
        if (original.st_dev, original.st_ino) != pin or not stat.S_ISDIR(original.st_mode):
            raise CutoverRefusal(REFUSAL)
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if not os.path.samestat(original, os.fstat(fd)):
                raise CutoverRefusal(REFUSAL)
            reading = os.fstatvfs(fd)
            if not os.path.samestat(original, _canonical_stat(path)):
                raise CutoverRefusal(REFUSAL)
        finally:
            os.close(fd)
        block = _block_bytes(reading.f_frsize)
        available = _amount(reading.f_bavail)
        if available > _amount(reading.f_blocks):
            raise CutoverRefusal(REFUSAL)
        return VolumeCapacity(pin[0], block, available * block)
    except (OSError, RuntimeError):
        raise CutoverRefusal(REFUSAL) from None


def _metadata(item):
    return (item.st_dev, item.st_ino, item.st_mode, item.st_size,
            item.st_mtime_ns, item.st_ctime_ns, item.st_nlink)


def _copy_allocation(fd, item, block, native):
    # A fallback copy can materialize sparse data and preserves independent forks,
    # extended attributes and ACLs. Sizes come from the same descriptor as the scan.
    if _metadata(item) != _metadata(os.fstat(fd)):
        raise CutoverRefusal(REFUSAL)
    data = _round_up(item.st_size, block)
    regular = not stat.S_ISDIR(item.st_mode)
    with native.access_list(fd) as (_, acl_size):
        metadata = _round_up(acl_size, block)
    for name, length in native.attribute_lengths(fd):
        metadata += _round_up(len(name) + 1 + length, block)
    allocated = _round_up(_amount(item.st_blocks) * 512, block)
    needed = max(allocated, (data if regular else max(block, data)) + metadata)
    return max(0, needed - (data if regular else block))


def _signed_sizes(rows):
    if type(rows) is not list:
        raise CutoverRefusal(REFUSAL)
    expected = {}
    for row in rows:
        path, kind, size = row['path'], row['type'], _amount(row['bytes'])
        if type(path) is not str or path in expected or kind not in ('directory', 'file', 'symlink'):
            raise CutoverRefusal(REFUSAL)
        expected[path] = (kind, size)
    return expected


def _measure(fd, original, sizes, block, native, expected, relative):
    if expected is not None:
        kind = 'directory' if stat.S_ISDIR(original.st_mode) else 'symlink' if stat.S_ISLNK(original.st_mode) else 'file'
        if expected.pop(relative, None) != (kind, 0 if kind == 'directory' else original.st_size):
            raise CutoverRefusal(REFUSAL)
    allocation = _copy_allocation(fd, original, block, native)
    directories = 0
    if stat.S_ISDIR(original.st_mode):
        directories = 1
        for name in os.listdir(fd):
            entry = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if entry.st_dev != original.st_dev:
                raise CutoverRefusal(REFUSAL)
            if stat.S_ISDIR(entry.st_mode):
                flags = os.O_DIRECTORY | os.O_NOFOLLOW
            elif stat.S_ISLNK(entry.st_mode):
                flags = _DARWIN_SYMLINK
            elif stat.S_ISREG(entry.st_mode):
                flags = os.O_NOFOLLOW
            else:
                raise CutoverRefusal(REFUSAL)
            child = os.open(name, os.O_RDONLY | os.O_NONBLOCK | flags, dir_fd=fd)
            try:
                child_path = name if relative == '.' else relative + '/' + name
                folders, extra = _measure(child, entry, sizes, block, native, expected, child_path)
                directories += folders
                allocation += extra
            finally:
                os.close(child)
            if _metadata(entry) != _metadata(os.stat(name, dir_fd=fd, follow_symlinks=False)):
                raise CutoverRefusal(REFUSAL)
    else:
        sizes.append(original.st_size)
    if _metadata(original) != _metadata(os.fstat(fd)):
        raise CutoverRefusal(REFUSAL)
    return directories, allocation


def measure_footprint(sources, destination, *, extra_directories=0, inventories=None):
    """Measure exact bound inputs and the independently allocated metadata copied with them."""
    if type(destination) is not VolumeCapacity or not sources:
        raise CutoverRefusal(REFUSAL)
    directories = _amount(extra_directories)
    block = max(4096, _block_bytes(destination.block_bytes))
    sizes = []
    allocation = 0
    try:
        if inventories is not None and set(inventories) != set(sources):
            raise CutoverRefusal(REFUSAL)
        native = _Native()
        for source in sources:
            path = Path(source)
            original = _canonical_stat(path)
            if not (stat.S_ISDIR(original.st_mode) or stat.S_ISREG(original.st_mode)):
                raise CutoverRefusal(REFUSAL)
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                expected = None if inventories is None else _signed_sizes(inventories[path])
                folders, extra = _measure(fd, original, sizes, block, native, expected, '.')
                if expected:
                    raise CutoverRefusal(REFUSAL)
                directories += folders
                allocation += extra
            finally:
                os.close(fd)
            if _metadata(original) != _metadata(_canonical_stat(path)):
                raise CutoverRefusal(REFUSAL)
    except (OSError, RuntimeError, ValueError, TypeError, KeyError):
        raise CutoverRefusal(REFUSAL) from None
    return Footprint(destination.volume, destination.block_bytes, tuple(sizes), directories, allocation)


def placement_budgets(action, *, data, config, apps, runtime, migration_bytes):
    '''Return the before-copy budget and the identical pre/post-marker requirement.'''
    _amount(migration_bytes)
    if action == 'place-apps' and runtime is None and migration_bytes == 0:
        copies, checkpoint = (apps,), (data, config)
    elif action == 'update-apps-absent' and type(runtime) is Footprint:
        copies, checkpoint = (apps, runtime), (data, config, runtime)
    else:
        raise CutoverRefusal(REFUSAL)

    blocks = {}
    for entry in (*copies, *checkpoint):
        if type(entry) is not Footprint:
            raise CutoverRefusal(REFUSAL)
        if blocks.setdefault(entry.volume, entry.block_bytes) != entry.block_bytes:
            raise CutoverRefusal(REFUSAL)
    after = Counter()
    for entry in checkpoint:
        after[entry.volume] += entry.budget
    after[data.volume] += _round_up(migration_bytes, max(4096, data.block_bytes))
    before = after.copy()
    for entry in copies:
        before[entry.volume] += entry.budget
    return dict(before), dict(after)


def can_fit(free, requirements):
    '''A definite shortfall requires every destination reading to be known.'''
    if requirements.keys() - free.keys():
        raise CutoverRefusal(REFUSAL)
    checked = {volume: _amount(free[volume]) for volume in requirements}
    return all(checked[volume] >= needed for volume, needed in requirements.items())
