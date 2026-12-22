"""Stopped-root checkpoint primitives for a future installer maintenance child.

The caller must own the verified package, selection, locks, and child retirement.
There is deliberately no command, launcher switch, or installed update entry point.
"""
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

import installer_transaction as transaction
from backup_inventory import CHUNK_SIZE, Identity, InventoryError, _open_relative, _root_fd, _same_scan, _scan


_CLONE_FLAGS = 0x0001 | 0x0004 | 0x0008  # CLONE_NOFOLLOW, CLONE_ACL, CLONE_NOFOLLOW_ANY.
_MAX_PATHS = 65536
_PROVENANCE = b'com.apple.provenance'
_FIELDS = {'schema', 'binding', 'phase', 'parent', 'operation', 'live', 'snapshot', 'inventory'}


def _directory_id(path, *, private=False):
    if path.resolve(strict=True) != path:
        raise ValueError('Checkpoint directory is not canonical.')
    info = path.lstat()
    mode = stat.S_IMODE(info.st_mode)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or mode & 0o022 or (private and mode != 0o700):
        raise ValueError('Checkpoint directory is not owned and private to this operation.')
    return [info.st_dev, info.st_ino]


def _binding(receipt, live, app_binding):
    return hashlib.sha256(json.dumps([str(receipt), str(live), app_binding]).encode()).hexdigest()


def _paths(receipt, live):
    if not receipt.is_absolute() or not live.is_absolute() or not transaction.RECEIPT_NAME.fullmatch(receipt.name):
        raise ValueError('An exact app receipt and stopped root are required.')
    if receipt.is_relative_to(live) or live.name.startswith('.zeroos-installer-'):
        raise ValueError('Checkpoint cannot overlap the selected data or its journal.')
    operation = live.parent / ('.zeroos-installer-checkpoint-' + receipt.stem)
    return operation, operation/'snapshot', operation/'failed-data', operation/'checkpoint.json'


def _inventory(root):
    try:
        return _hash_tree(root)
    except InventoryError:
        raise ValueError('The checkpoint requires a stable tree without links or unsupported entries.') from None


def _mac_metadata_reader():
    if sys.platform != 'darwin':
        raise ValueError('An APFS clone is required for the update checkpoint.')
    library = ctypes.CDLL(None, use_errno=True)
    attributes = library.flistxattr
    attributes.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int]
    attributes.restype = ctypes.c_ssize_t
    get_attribute = library.fgetxattr
    get_attribute.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32, ctypes.c_int]
    get_attribute.restype = ctypes.c_ssize_t
    get_acl = library.acl_get_fd_np
    get_acl.argtypes = [ctypes.c_int, ctypes.c_int]
    get_acl.restype = ctypes.c_void_p
    free_acl = library.acl_free
    free_acl.argtypes = [ctypes.c_void_p]
    free_acl.restype = ctypes.c_int

    def metadata(fd, info):
        if info.st_flags or info.st_uid != os.getuid():
            raise ValueError('Checkpoint refused unsupported metadata.')
        # macOS adds provenance to ordinary objects. Bind those bytes without
        # exposing them. Unknown, compressed or unbounded attributes refuse.
        show_compression = 0x0020  # XATTR_SHOWCOMPRESSION
        names = ctypes.create_string_buffer(len(_PROVENANCE) + 1)
        attribute_bytes = attributes(fd, names, len(names), show_compression)
        provenance = None
        if attribute_bytes != 0:
            if attribute_bytes != len(names) or names.raw != _PROVENANCE + b'\0':
                raise ValueError('Checkpoint refused unsupported metadata.')
            value = ctypes.create_string_buffer(1024)
            size = get_attribute(fd, _PROVENANCE, value, len(value), 0, 0)
            if not 0 < size <= len(value):
                raise ValueError('Checkpoint refused unsupported metadata.')
            provenance = hashlib.sha256(value.raw[:size]).hexdigest()
        ctypes.set_errno(0)
        acl = get_acl(fd, 0x0100)  # ACL_TYPE_EXTENDED
        if acl:
            free_acl(acl)
            raise ValueError('Checkpoint refused unsupported metadata.')
        if ctypes.get_errno() != errno.ENOENT:
            raise ValueError('Checkpoint refused unsupported metadata.')
        # APFS preserves file timestamps. Directory times reflect the clone's new tree.
        modified = info.st_mtime_ns if stat.S_ISREG(info.st_mode) else None
        return [stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid, modified, provenance]

    return metadata


def _entry(root, name, expected, is_file, metadata):
    # Even a FIFO substituted between scan and open cannot block verification.
    flags = os.O_RDONLY | os.O_NONBLOCK
    if not is_file:
        flags |= os.O_DIRECTORY
    descriptor = _open_relative(root, name, flags)
    try:
        info = os.fstat(descriptor)
        if Identity.from_stat(info) != expected:
            raise ValueError('Checkpoint entry changed while reading.')
        details = metadata(descriptor, info)
        digest = None
        if is_file:
            checksum = hashlib.sha256()
            remaining = info.st_size
            while remaining:
                block = os.read(descriptor, min(remaining, CHUNK_SIZE))
                if not block:
                    raise ValueError('Checkpoint entry changed while reading.')
                checksum.update(block)
                remaining -= len(block)
            digest = checksum.hexdigest()
        if Identity.from_stat(os.fstat(descriptor)) != expected:
            raise ValueError('Checkpoint entry changed while reading.')
        return [name, 'file' if is_file else 'directory', details, info.st_size if is_file else None, digest]
    finally:
        os.close(descriptor)


def _hash_tree(root):
    root_id = _directory_id(root)
    count = 0

    def bound(relative):
        nonlocal count
        count += 1
        if count > _MAX_PATHS or len(relative.encode('utf-8')) > 2048:
            raise ValueError('Checkpoint inventory is too large.')

    metadata = _mac_metadata_reader()
    before = _scan(root, bound)
    files = set(before.files)
    details = hashlib.sha256()
    fd = _root_fd(root)
    try:
        root_info = os.fstat(fd)
        details.update(json.dumps(['root', metadata(fd, root_info)]).encode() + b'\n')
        for name, info in sorted(before.identities.items()):
            if info.device != root_id[0]:
                raise ValueError('Checkpoint must stay on one volume.')
            details.update(json.dumps(_entry(fd, name, info, name in files, metadata)).encode() + b'\n')
        count = 0
        _same_scan(before, _scan(root, bound))
        if ([root_info.st_dev, root_info.st_ino] != root_id or _directory_id(root) != root_id
                or Identity.from_stat(root.lstat()) != Identity.from_stat(root_info)):
            raise ValueError('The checkpoint root changed while it was read.')
    finally:
        os.close(fd)
    return details.hexdigest()


def _clone(source, destination, parent_id, operation_id):
    if sys.platform != 'darwin':
        raise ValueError('An APFS clone is required for the update checkpoint.')
    clone = ctypes.CDLL(None, use_errno=True).clonefileat
    clone.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint32]
    clone.restype = ctypes.c_int
    source_parent = _root_fd(source.parent)
    try:
        target_parent = _root_fd(destination.parent)
        try:
            if ([os.fstat(source_parent).st_dev, os.fstat(source_parent).st_ino] != parent_id
                    or [os.fstat(target_parent).st_dev, os.fstat(target_parent).st_ino] != operation_id):
                raise ValueError('The checkpoint folder changed before cloning.')
            if clone(source_parent, os.fsencode(source.name), target_parent, os.fsencode(destination.name), _CLONE_FLAGS):
                raise OSError(ctypes.get_errno(), 'Could not create the APFS checkpoint.')
        finally:
            os.close(target_parent)
    finally:
        os.close(source_parent)


def prepare_checkpoint(receipt, live):
    """Clone after the app journal has been prepared and before any app move."""
    operation, snapshot, _, metadata = _paths(receipt, live)
    app = transaction._record(receipt)
    if app['state'] != 'prepared' or not set(transaction.RETAIN[:2]) <= set(app['steps']):
        raise ValueError('A prepared update receipt with its prior app pair is required.')
    parent_id, live_id = _directory_id(live.parent), _directory_id(live)
    if parent_id[0] != live_id[0]:
        raise ValueError('Data on a distinct volume needs its own update qualification.')
    original = _inventory(live)
    operation.mkdir(mode=0o700)
    operation_id = _directory_id(operation, private=True)
    _clone(live, snapshot, parent_id, operation_id)
    snapshot_id = _directory_id(snapshot)
    if (snapshot_id[0] != live_id[0] or snapshot_id == live_id
            or _inventory(snapshot) != original or _inventory(live) != original
            or _directory_id(live) != live_id):
        raise ValueError('The stopped root and APFS checkpoint do not match.')
    transaction._sync(snapshot)
    transaction._sync(live.parent)
    transaction._write(metadata, dict(schema=1, binding=_binding(receipt, live, app['binding']), phase='prepared',
                                      parent=parent_id, operation=operation_id, live=live_id, snapshot=snapshot_id,
                                      inventory=original))


def _read(metadata, expected):
    from content_layout import regular
    try:
        info = metadata.lstat()
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
            raise ValueError()
        record = json.loads(regular(metadata, 2048))
        if (set(record) != _FIELDS or type(record['schema']) is not int or record['schema'] != 1
                or record['binding'] != expected or record['phase'] not in ('prepared', 'restoring', 'restored')
                or not re.fullmatch('[a-f0-9]{64}', record['inventory'])):
            raise ValueError()
        ids = [record[key] for key in ('parent', 'operation', 'live', 'snapshot')]
        if any(not isinstance(item, list) or len(item) != 2 or any(type(v) is not int or v <= 0 for v in item) for item in ids):
            raise ValueError()
        if len({tuple(item) for item in ids}) != 4 or len({item[0] for item in ids}) != 1:
            raise ValueError()
        return record
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        raise ValueError('The stopped checkpoint receipt is unavailable or invalid.') from None


def restore_checkpoint(receipt, live, *, assert_retired):
    """Replay only the two recorded no-replace renames, before app reversal.

    The installer, not a journal or model, supplies the retired-child and client
    fence check. A production caller must also hold the original stopped locks.
    """
    app = transaction._record(receipt)
    if app['state'] not in ('rolling-back', 'rollback-incomplete'):
        raise ValueError('Data restoration requires an uncommitted rollback.')
    operation, snapshot, failed, metadata = _paths(receipt, live)
    operation_id = _directory_id(operation, private=True)
    record = _read(metadata, _binding(receipt, live, app['binding']))
    if operation_id != record['operation'] or _directory_id(live.parent) != record['parent']:
        raise ValueError('Checkpoint or live parent directory changed.')
    assert_retired()

    paths = (live, snapshot, failed)
    levels = (
        (record['live'], record['snapshot'], None),
        (None, record['snapshot'], record['live']),
        (record['snapshot'], None, record['live']),
    )

    def topology():
        return tuple(_directory_id(path) if os.path.lexists(path) else None for path in paths)

    def move(source, target, expected):
        assert_retired()
        if _directory_id(operation, private=True) != operation_id or _directory_id(live.parent) != record['parent']:
            raise ValueError('Checkpoint directories changed before restoration.')
        transaction._rename(source, target, expected)

    observed = topology()
    if observed not in levels:
        raise ValueError('A checkpoint or data slot was replaced. Nothing will be overwritten.')
    position = levels.index(observed)
    if (record['phase'] == 'prepared' and position != 0
            or record['phase'] == 'restored' and position != 2):
        raise ValueError('Data slots changed outside the recorded rollback.')
    if _inventory(live if position == 2 else snapshot) != record['inventory']:
        raise ValueError('Verified checkpoint bytes changed.')

    # The app journal knows whether startup was attempted. After an attempted
    # start, move the exact failed root aside without reading its contents.
    # Even unchanged file bytes cannot prove the probe left metadata intact.
    if record['phase'] == 'prepared' and app['failure'] not in transaction.STARTUP_FAILURES:
        if _inventory(live) != record['inventory']:
            raise ValueError('Data changed before maintenance startup.')
        return 'data-unchanged'
    if record['phase'] != 'restored':
        record['phase'] = 'restoring'
        transaction._write(metadata, record)
        if position == 0:
            move(live, failed, record['live'])
        if position < 2:
            move(snapshot, live, record['snapshot'])
        if topology() != levels[2] or _inventory(live) != record['inventory']:
            raise ValueError('The restored root does not match the stopped checkpoint.')
        transaction._sync(live.parent)
        transaction._sync(operation)
        record['phase'] = 'restored'
        transaction._write(metadata, record)
    return 'data-restored'
