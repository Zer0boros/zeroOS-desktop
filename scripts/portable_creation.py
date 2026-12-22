"""Ephemeral creator evidence for stopped Portable staging."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import stat
import tempfile

from backup_inventory import (
    InventoryError, _canonical_relative, _clear_restore, _collision_key, _new_restore_directory,
    _object_id, _open_absolute_directory, _scan,
)

MAX_RECEIPT_BYTES = 64 * 1024 * 1024
FILE_FIELDS = ('mode', 'uid', 'links', 'size', 'mtimeNs', 'ctimeNs')


def reject():
    raise ValueError('Portable private staging changed or its creation receipt is invalid.')


def facts(item):
    identity = _object_id(item)
    if item.st_uid != os.getuid():
        reject()
    if stat.S_ISDIR(item.st_mode):
        return {'kind': 'directory', 'id': identity}
    if not stat.S_ISREG(item.st_mode) or item.st_nlink != 1:
        reject()
    return dict(kind='file', id=identity, **dict(zip(FILE_FIELDS, map(str, (
        item.st_mode, item.st_uid, item.st_nlink, item.st_size, item.st_mtime_ns, item.st_ctime_ns,
    )))))


def _number(value, signed=False):
    pattern = r'(?:0|-?[1-9][0-9]{0,18})' if signed else r'(?:0|[1-9][0-9]{0,19})'
    if not isinstance(value, str) or re.fullmatch(pattern, value) is None:
        reject()
    result = int(value)
    if not (-(1 << 63) <= result < 1 << 63 if signed else 0 <= result < 1 << 64):
        reject()
    return result


def _id(value):
    if not isinstance(value, str) or len(value) > 41 or value.count(':') != 1:
        reject()
    for item in value.split(':'):
        _number(item)
    return value


def _entry(value):
    if not isinstance(value, dict):
        reject()
    if set(value) == {'kind', 'id'} and value['kind'] == 'directory':
        _id(value['id'])
        return
    if set(value) != {'kind', 'id', *FILE_FIELDS} or value['kind'] != 'file':
        reject()
    _id(value['id'])
    for key in FILE_FIELDS:
        _number(value[key], signed=key in ('mtimeNs', 'ctimeNs'))
    if not stat.S_ISREG(int(value['mode'])) or int(value['mode']) > 0o177777 \
            or value['links'] != '1' or value['uid'] != str(os.getuid()):
        reject()


def _pairs(rows):
    result = {}
    for key, item in rows:
        if key in result:
            reject()
        result[key] = item
    return result


def validate_record(value, *, delta=False):
    from portable_backup_inventory import PathBudget
    if not isinstance(value, dict) or set(value) != {'version', 'root', 'entries'} \
            or type(value['version']) is not int or value['version'] != 1 or not isinstance(value['entries'], dict):
        reject()
    _id(value['root'])
    budget, collisions, identities = PathBudget(), set(), {value['root']}
    for relative, entry in value['entries'].items():
        parts = _canonical_relative(relative)
        budget.add(relative)
        collision = _collision_key(relative)
        _entry(entry)
        parent = value['entries'].get('/'.join(parts[:-1]))
        if collision in collisions or entry['id'] in identities \
                or not delta and len(parts) > 1 and (not isinstance(parent, dict) or parent.get('kind') != 'directory'):
            reject()
        collisions.add(collision)
        identities.add(entry['id'])
    return value


def channel_fact(fd, others, *, empty=False):
    if type(fd) is not int or fd < 3:
        reject()
    item = os.fstat(fd)
    if not stat.S_ISREG(item.st_mode) or stat.S_IMODE(item.st_mode) != 0o600 \
            or item.st_nlink != 0 or item.st_uid != os.getuid() or (empty and item.st_size != 0) \
            or item.st_size > MAX_RECEIPT_BYTES or any(
                _object_id(os.fstat(other)) == _object_id(item) for other in others):
        reject()
    return item


@contextmanager
def receipt_channel(parent, *other_fds):
    # TemporaryFile is unlinked before it can be inherited. This parent owns
    # the descriptor to verified child settlement and does not reuse its role.
    with tempfile.TemporaryFile(mode='w+b', dir=parent) as owner:
        fd = owner.fileno()
        initial = channel_fact(fd, other_fds, empty=True)

        def receive(*, delta=False):
            opened = channel_fact(fd, other_fds)
            if _object_id(opened) != _object_id(initial) or opened.st_size == 0:
                reject()
            owner.seek(0)
            raw = owner.read(MAX_RECEIPT_BYTES + 1)
            after = channel_fact(fd, other_fds)
            if len(raw) != opened.st_size or (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns) != (
                    after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                reject()
            try:
                value = json.loads(raw.decode('utf-8'), object_pairs_hook=_pairs)
                return validate_record(value, delta=delta)
            except (UnicodeError, RecursionError):
                reject()

        yield fd, receive


def send_receipt(fd, value):
    raw = json.dumps(validate_record(value), ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(raw) > MAX_RECEIPT_BYTES:
        reject()
    pending = memoryview(raw)
    while pending:
        received = os.write(fd, pending)
        if received <= 0:
            reject()
        pending = pending[received:]
    os.fsync(fd)


def directory_record(path):
    parent = _open_absolute_directory(path.parent)
    try:
        created = _new_restore_directory(parent, path.name)
        try:
            entry = facts(os.fstat(created))
            os.fsync(parent)
        finally:
            os.close(created)
    finally:
        os.close(parent)
    return entry


def record(root, entries=None):
    return {'version': 1, 'root': root, 'entries': {} if entries is None else entries}


def matches(path, entry):
    if entry != facts(path.lstat()):
        reject()


def verify_private(stage, receipt):
    from portable_backup_inventory import PathBudget
    expected = receipt['entries']
    root = {'kind': 'directory', 'id': receipt['root']}
    matches(stage, root)
    observed = _scan(stage, PathBudget().add)
    if observed.identities.keys() != expected.keys():
        reject()
    for relative, entry in expected.items():
        matches(stage / relative, entry)
    matches(stage, root)


def discard_private(stage, receipt):
    """Best-effort cleanup only after complete local creator verification."""
    if receipt is None:
        return False
    try:
        verify_private(stage, receipt)
        expected = receipt['entries']
        identities = {relative: entry['id'] for relative, entry in expected.items()}

        def verify(relative, item, moved):
            original = expected.get(relative) if relative else {'kind': 'directory', 'id': receipt['root']}
            actual = facts(item)
            if moved and actual['kind'] == 'file' and original is not None:
                # The existing claim rename itself changes the inode's ctime.
                actual['ctimeNs'] = original.get('ctimeNs')
            if actual != original:
                reject()

        _clear_restore(stage, receipt['root'], identities, check=verify)
        return True
    except (OSError, ValueError, InventoryError):
        return False


def transfer(receipt, prefix):
    """Transfer only the known subtree after its sanctioned root rename."""
    entries = receipt['entries']
    root = entries.pop(prefix)
    if root['kind'] != 'directory':
        reject()
    start = prefix + '/'
    moved = [name for name in entries if name.startswith(start)]
    return record(root['id'], {name[len(start):]: entries.pop(name) for name in moved})


def move_prefix(receipt, source, destination):
    moved = transfer(receipt, source)
    entries = receipt['entries']
    if destination in entries:
        reject()
    entries[destination] = {'kind': 'directory', 'id': moved['root']}
    entries.update({destination + '/' + name: entry for name, entry in moved['entries'].items()})
