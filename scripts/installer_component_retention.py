"""Bound obsolete rollback payloads in the disposable component lane.

The component worker holds its exclusive lock around registration and pruning.
The backends retain authority over journal and whole-payload verification.
"""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from itertools import groupby
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid

from backup_inventory import _rename_restore_exclusive
from installer_component_artifacts import fingerprint, stable_file, valid_digest
from installer_fixture_scope import component_test_root
from installer_transaction import _sync


_OPERATIONS = {'mlx': re.compile(r'[0-9a-f]{32}\Z'), 'omlx': re.compile(r'candidate-[0-9a-f]{32}\Z')}
_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
_REFUSAL = 'The disposable rollback copy could not be proved safe to prune.'


def _id(info):
    return [info.st_dev, info.st_ino]


def _private(path):
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700
            or info.st_uid != os.getuid() or path.resolve(strict=True) != path):
        raise ValueError(_REFUSAL)
    return _id(info)


def _pair(value):
    return isinstance(value, list) and len(value) == 2 and all(type(item) is int and item > 0 for item in value)


def receipt_stamp(path):
    with stable_file(path, 8192) as (file, count):
        info = os.fstat(file.fileno())
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
            raise ValueError(_REFUSAL)
        return [_id(info), hashlib.sha256(file.read(count)).hexdigest()]


def _certificates(root, component, *, create=False):
    pattern = _OPERATIONS[component]
    directory = root/('.'+component+'-retention')
    if not os.path.lexists(directory):
        if not create:
            return directory, None, []
        directory.mkdir(mode=0o700)
        _sync(root)
    root_id = _private(root)
    directory_id = _private(directory)
    if directory_id[0] != root_id[0]:
        raise ValueError(_REFUSAL)
    records = []
    for path in directory.iterdir():
        if path.suffix != '.json' or not pattern.fullmatch(path.stem):
            continue
        try:
            with stable_file(path, 4096) as (file,count):
                info = os.fstat(file.fileno())
                if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
                    continue
                record = json.loads(file.read(count))
            if (not isinstance(record,dict) or set(record) != {'schema','order','root','receipt','parent','payload','inventory'}
                    or type(record['schema']) is not int or record['schema'] != 1 or record['root'] != root_id
                    or type(record['order']) is not int or not 0 < record['order'] < 2**63
                    or not _pair(record['parent']) or not _pair(record['payload'])
                    or not valid_digest(record['inventory'])
                    or not isinstance(record['receipt'],list) or len(record['receipt']) != 2
                    or not _pair(record['receipt'][0]) or not valid_digest(record['receipt'][1])):
                continue
            records.append((record['order'], path.stem, record, fingerprint(info)))
        except (OSError, ValueError, RecursionError):
            continue
    return directory, directory_id, records


def bind_archive(root, component, operation, receipt, stamp, payload, parent_id, payload_id):
    """Seal the exact terminal receipt and payload, allowing only a matching retry."""
    root = component_test_root(root)
    if (not _OPERATIONS[component].fullmatch(operation) or root not in receipt.parents
            or root not in payload.parents or receipt_stamp(receipt) != stamp
            or _private(payload.parent) != parent_id):
        raise ValueError(_REFUSAL)
    info = payload.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or _id(info) != payload_id:
        raise ValueError(_REFUSAL)
    with _directory(None,payload,info) as fd:
        closure = _digest(_inventory(fd,info.st_dev,budget=[100_000]))
    directory, directory_id, records = _certificates(root,component,create=True)
    binding = dict(schema=1,root=_private(root),receipt=stamp,parent=parent_id,
                   payload=payload_id,inventory=closure)
    for order,registered,record,_ in records:
        if registered == operation:
            if record != dict(binding,order=order):
                raise ValueError(_REFUSAL)
            _sync(directory)
            return
    order = max((record[0] for record in records), default=0)+1
    if order >= 2**63:
        raise ValueError(_REFUSAL)
    # Publish only complete proof without replacing an occupied seal. A crash
    # before publication leaves a private temporary file which is never read.
    name = operation+'.json'
    temporary = '.'+operation+'-'+uuid.uuid4().hex+'.tmp'
    with _directory(None,directory,directory.lstat()) as parent:
        if _id(os.fstat(parent)) != directory_id:
            raise ValueError(_REFUSAL)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(temporary,flags,0o600,dir_fd=parent)
        original = os.fstat(fd)
        try:
            with os.fdopen(fd,'w') as file:
                json.dump(dict(binding,order=order),file,sort_keys=True)
                file.write('\n')
                file.flush()
                os.fsync(file.fileno())
            written = _named(parent,temporary)
            if written is None or not os.path.samestat(written,original):
                raise ValueError(_REFUSAL)
            _rename_restore_exclusive(parent,temporary,parent,name)
            os.fsync(parent)
        finally:
            remaining = _named(parent,temporary)
            if remaining is not None and os.path.samestat(remaining,original):
                os.unlink(temporary,dir_fd=parent)


@dataclass(frozen=True)
class Retained:
    receipt: Path
    payload: Path
    verify: object
    rollback_order: int | None = None


def _digest(nodes):
    return hashlib.sha256(json.dumps(nodes,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def _named(fd, name):
    try:
        return os.stat(name,dir_fd=fd,follow_symlinks=False)
    except FileNotFoundError:
        return None


def _inventory(fd, device, *, budget, depth=0):
    if depth > 64:
        raise ValueError(_REFUSAL)
    nodes = {}
    with os.scandir(fd) as entries:
        for entry in entries:
            budget[0] -= 1
            if budget[0] < 0:
                raise ValueError(_REFUSAL)
            name = entry.name
            info = os.stat(name,dir_fd=fd,follow_symlinks=False)
            if info.st_uid != os.getuid() or info.st_dev != device:
                raise ValueError(_REFUSAL)
            children = None
            if stat.S_ISDIR(info.st_mode):
                with _directory(fd,name,info) as child:
                    children = _inventory(child,device,budget=budget,depth=depth+1)
            elif not (stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode)) or info.st_nlink != 1:
                raise ValueError(_REFUSAL)
            nodes[name] = (fingerprint(info),children)
    return nodes


@contextmanager
def _directory(parent, name, expected):
    fd = os.open(name,_DIRECTORY,dir_fd=parent)
    try:
        info = os.fstat(fd)
        if not os.path.samestat(info,expected) or info.st_uid != expected.st_uid or info.st_mode != expected.st_mode:
            raise ValueError(_REFUSAL)
        yield fd
    finally:
        os.close(fd)


def _remove(fd, nodes):
    if set(os.listdir(fd)) != set(nodes):
        raise ValueError(_REFUSAL)
    for name,(stamp,children) in nodes.items():
        before = os.stat(name,dir_fd=fd,follow_symlinks=False)
        if fingerprint(before) != stamp or before.st_uid != os.getuid():
            raise ValueError(_REFUSAL)
        if children is None:
            os.unlink(name,dir_fd=fd)  # Symlinks are removed without reading their target.
        else:
            with _directory(fd,name,before) as child:
                _remove(child,children)
            after = _named(fd,name)
            if after is None or not os.path.samestat(after,before) or not stat.S_ISDIR(after.st_mode):
                raise ValueError(_REFUSAL)
            os.rmdir(name,dir_fd=fd)
    os.fsync(fd)


def _candidate(root, note, record, *, remove):
    payload = note.payload
    if (_private(root) != record['root'] or root not in payload.parents or root not in note.receipt.parents
            or _private(payload.parent) != record['parent'] or receipt_stamp(note.receipt) != record['receipt']):
        return False
    quarantine = '.pruning-'+payload.name
    parent_info = payload.parent.lstat()
    with _directory(None,payload.parent,parent_info) as parent:
        if _id(os.fstat(parent)) != record['parent']:
            return False
        old, parked = _named(parent,payload.name), _named(parent,quarantine)
        if old is None and parked is None:
            return None  # The seal can be retired without touching a payload.
        if old is not None and parked is not None:
            return False
        name, info = (payload.name,old) if old is not None else (quarantine,parked)
        if (not stat.S_ISDIR(info.st_mode) or _id(info) != record['payload'] or info.st_uid != os.getuid()
                or info.st_dev != record['root'][0]):
            return False
        with _directory(parent,name,info) as opened:
            inventory = _inventory(opened,info.st_dev,budget=[100_000])
            if _digest(inventory) != record['inventory'] or not note.verify(payload.with_name(name)):
                return False
            if not remove:
                return True
            if (_inventory(opened,info.st_dev,budget=[100_000]) != inventory
                    or _private(root) != record['root'] or _private(payload.parent) != record['parent']
                    or receipt_stamp(note.receipt) != record['receipt']):
                return False
            if name == payload.name:
                current = _named(parent,name)
                if current is None or not os.path.samestat(current,info):
                    return False
                _rename_restore_exclusive(parent,name,parent,quarantine)
                os.fsync(parent)
            parked = _named(parent,quarantine)
            if parked is None or not os.path.samestat(parked,info):
                raise ValueError(_REFUSAL)
            _remove(opened,inventory)
            parked = _named(parent,quarantine)
            if parked is None or not os.path.samestat(parked,info):
                raise ValueError(_REFUSAL)
            os.rmdir(quarantine,dir_fd=parent)
            os.fsync(parent)
            return True


def _remove_certificate(directory, directory_id, operation, stamp):
    info = directory.lstat()
    with _directory(None,directory,info) as fd:
        opened = os.fstat(fd)
        name = operation+'.json'
        sidecar = _named(fd,name)
        if (_id(opened) != directory_id or opened.st_uid != os.getuid()
                or stat.S_IMODE(opened.st_mode) != 0o700 or sidecar is None
                or fingerprint(sidecar) != stamp or sidecar.st_uid != os.getuid()):
            raise ValueError(_REFUSAL)
        os.unlink(name,dir_fd=fd)
        os.fsync(fd)


def prune_archives(root, component, resolve):
    """Keep the newest independently verified archive, including equal-order ties.

    Current and legacy records stay protected by the backend. Interrupted
    quarantine resumes only while the whole payload still verifies. A partial
    or substituted tree is preserved under its parked name. An exact seal for
    an already absent payload can be retired after interruption; receipts stay.
    """
    root = component_test_root(root)
    directory, directory_id, records = _certificates(root,component)
    candidates = []
    for order,operation,record,stamp in records:
        try:
            note = resolve(operation,record)
            if note is not None and (component != 'mlx' or note.rollback_order is not None):
                candidates.append((note.rollback_order if component == 'mlx' else order, operation,record,stamp,note))
        except (OSError, ValueError, KeyError, TypeError, RuntimeError):
            continue
    kept, removed = False, 0
    candidates.sort(key=lambda row: row[0],reverse=True)
    for _,rows in groupby(candidates,key=lambda row:row[0]):
        intact = False
        for _,operation,record,stamp,note in rows:
            try:
                verified = _candidate(root,note,record,remove=kept)
                intact |= verified is True
                deleted = kept and verified is True
                removed += int(deleted)
                if deleted or verified is None:
                    _remove_certificate(directory,directory_id,operation,stamp)
            except (OSError, ValueError, KeyError, TypeError, RuntimeError):
                # Fail closed on changed files, unknown entries and partial erase.
                continue
        kept |= intact
    return removed
