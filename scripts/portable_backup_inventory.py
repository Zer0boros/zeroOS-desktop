"""Closed streamed plaintext inventory for the authenticated portable backup worker.

The stream must come from the authenticated frame reader. The staging directory
is private and cannot be published without final archive and compatible-reader checks.
"""
from hashlib import sha256
import datetime
import json
import os
from pathlib import Path
import re
import stat
import struct

from backup_inventory import (
    CHUNK_SIZE, MANIFEST_LIMIT, Identity, InventoryError, _canonical_relative,
    _clear_restore, _collision_key, _hash_regular, _mkdir_relative,
    _new_restore_directory, _object_id, _open_absolute_directory, _open_relative,
    _read_regular, _root_fd, _same_scan, _scan, excluded_data_tree,
)

MAGIC = b'zeroOS portable inventory v1\n'
RECORD = struct.Struct('>BHQ')
MAX_PATH_BYTES = 1024
MAX_ENTRIES = 65536
MAX_INDEX_BYTES = 16 * 1024 * 1024
MAX_INFO_BYTES = 64 * 1024
MAX_FILE_BYTES = 2 * 1024 ** 4
MAX_STREAM_BYTES = 4 * 1024 ** 4
MANIFEST = 'MANIFEST.sha256'
INFO = 'INFO.json'
SERVICE_DIRECTORIES = frozenset(('Service', 'Service/p3', 'Service/legacy'))
SERVICE_FILES = {
    'Service/config.json': 8192,
    'Service/p3/intent.json': 1024,
    'Service/p3/bundle.json': 8192,
    'Service/p3/node-enrollment.json': 1024,
    'Service/p3/ca.pem': 65536,
    'Service/p3/ca-key.pem': 16384,
    'Service/p3/leaf.pem': 65536,
    'Service/p3/leaf-key.pem': 16384,
    'Service/p3/tailscaled.state': 1024 * 1024,
    'Service/p3/credentials.json': 4096,
    'Service/p3/portable-revocations.json': 2 * 1024 * 1024,
    'Service/legacy/certificate.pem': 65536,
    'Service/legacy/private-key.pem': 16384,
    'Service/legacy/intermediate.pem': 65536,
    'Service/legacy/intermediate-key.pem': 16384,
}


def invalid(message):
    raise InventoryError(f'Portable backup inventory refused: {message}')


class PathBudget:
    def __init__(self):
        self.entries = 0
        self.path_bytes = 0

    def add(self, path):
        size = len(path.encode('utf-8'))
        self.entries += 1
        self.path_bytes += size
        if size > MAX_PATH_BYTES or self.entries > MAX_ENTRIES or self.path_bytes > MAX_INDEX_BYTES:
            invalid('path inventory limit exceeded')


def file_limit(relative, kind):
    if relative == 'Data' or relative in SERVICE_DIRECTORIES:
        if kind != 1:
            invalid('directory expected')
        return 0
    if relative.startswith('Data/'):
        if excluded_data_tree(relative.removeprefix('Data/'), kind == 1) or relative.endswith('/.DS_Store'):
            invalid('excluded data path')
        return MAX_FILE_BYTES if kind == 2 else 0
    if kind == 2:
        limit = {INFO: MAX_INFO_BYTES, MANIFEST: MANIFEST_LIMIT}.get(relative, SERVICE_FILES.get(relative))
        if limit is not None:
            return limit
    invalid('unknown internal path')


def validated_info(raw):
    def pairs(rows):
        result = {}
        for key, value in rows:
            if key in result:
                invalid('duplicate metadata field')
            result[key] = value
        return result
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=pairs)
    except (UnicodeDecodeError, ValueError):
        invalid('invalid metadata')
    if not isinstance(value, dict) or set(value) != {'version', 'capturedAt', 'contentLayoutVersion', 'service'} \
            or type(value['version']) is not int or value['version'] != 1 or type(value['contentLayoutVersion']) is not int \
            or value['contentLayoutVersion'] not in (1, 2) or value['service'] not in ('none', 'p3', 'legacy', 'legacy+p3') \
            or not isinstance(value['capturedAt'], str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z', value['capturedAt']):
        invalid('unsupported metadata')
    try:
        datetime.datetime.fromisoformat(value['capturedAt'].removesuffix('Z') + '+00:00')
    except ValueError:
        invalid('invalid timestamp')
    return value


def validate_service(info, directories, files):
    observed = {value for value in directories | files if value == 'Service' or value.startswith('Service/')}
    expected = {'Service', 'Service/config.json'}
    mode = info['service']
    if mode == 'none' and not observed:
        return
    if 'p3' in mode:
        expected.update({'Service/p3', 'Service/p3/intent.json', 'Service/p3/bundle.json', 'Service/p3/tailscaled.state',
                         'Service/p3/ca.pem', 'Service/p3/ca-key.pem', 'Service/p3/leaf.pem', 'Service/p3/leaf-key.pem'})
        expected.update(observed & {'Service/p3/node-enrollment.json', 'Service/p3/credentials.json', 'Service/p3/portable-revocations.json'})
    if 'legacy' in mode:
        expected.update({'Service/legacy', 'Service/legacy/certificate.pem', 'Service/legacy/private-key.pem'})
        intermediate = {'Service/legacy/intermediate.pem', 'Service/legacy/intermediate-key.pem'}
        if observed & intermediate:
            expected.update(intermediate)
    if observed != expected:
        invalid('missing or unexpected service custody')


def manifest_bytes(hashes):
    result = bytearray()
    for name in sorted(hashes):
        line = f'{hashes[name]}  {name}\n'.encode('utf-8')
        if len(result) + len(line) > MANIFEST_LIMIT:
            invalid('manifest limit exceeded')
        result.extend(line)
    return bytes(result)


def write_exact(output, data):
    if output.write(data) != len(data):
        invalid('short inventory write')


def stream_backup(stage, output):
    stage = Path(stage)
    initial = _scan(stage, PathBudget().add)
    if MANIFEST in initial.identities:
        invalid('staging already has a manifest')
    opened = _root_fd(stage)
    try:
        dirs, files = set(initial.directories), set(initial.files)
        if 'Data' not in dirs or INFO not in files:
            invalid('missing payload')
        info = validated_info(_read_regular(opened, INFO, initial.identities[INFO], limit=MAX_INFO_BYTES))
        validate_service(info, dirs, files)
        hashes = {}
        for relative in sorted(dirs | files):
            kind = 1 if relative in dirs else 2
            limit = file_limit(relative, kind)
            if kind == 2:
                identity = initial.identities[relative]
                if identity.size > limit:
                    invalid('file length exceeds limit')
                hashes[relative] = _hash_regular(opened, relative, identity)
        manifest = manifest_bytes(hashes)
        paths = sorted(dirs | files | {MANIFEST})
        budget = PathBudget()
        total = len(MAGIC) + RECORD.size
        for relative in paths:
            budget.add(relative)
            total += RECORD.size + len(relative.encode('utf-8'))
            if relative in files:
                total += initial.identities[relative].size
            elif relative == MANIFEST:
                total += len(manifest)
            if total > MAX_STREAM_BYTES:
                invalid('inventory length exceeds limit')
        write_exact(output, MAGIC)
        for relative in paths:
            kind = 1 if relative in dirs else 2
            size = len(manifest) if relative == MANIFEST else (initial.identities[relative].size if kind == 2 else 0)
            encoded = relative.encode('utf-8')
            write_exact(output, RECORD.pack(kind, len(encoded), size))
            write_exact(output, encoded)
            if relative == MANIFEST:
                write_exact(output, manifest)
            elif kind == 2:
                stream_file(opened, relative, initial.identities[relative], hashes[relative], output)
        _same_scan(initial, _scan(stage, PathBudget().add))
        write_exact(output, RECORD.pack(3, 0, 0))
    finally:
        os.close(opened)


def stream_file(root_fd, relative, identity, digest, output):
    fd = _open_relative(root_fd, relative)
    try:
        if Identity.from_stat(os.fstat(fd)) != identity:
            invalid('source file changed')
        h = sha256()
        remaining = identity.size
        while remaining:
            block = os.read(fd, min(CHUNK_SIZE, remaining))
            if not block:
                invalid('source file was truncated')
            h.update(block)
            write_exact(output, block)
            remaining -= len(block)
        if Identity.from_stat(os.fstat(fd)) != identity or h.hexdigest() != digest:
            invalid('source file changed during streaming')
    finally:
        os.close(fd)


def read_exact(source, size):
    data = source.read(size)
    if len(data) != size:
        invalid('truncated inventory')
    return data


def read_file(root_fd, relative, size, source, owned, created):
    *parts, name = _canonical_relative(relative)
    parent = '/'.join(parts)
    directory = _open_relative(root_fd, parent, os.O_RDONLY | os.O_DIRECTORY) if parent else os.dup(root_fd)
    try:
        if _object_id(os.fstat(directory)) != owned[parent]:
            invalid('private destination directory changed')
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
        try:
            owned[relative] = _object_id(os.fstat(fd))
            digest = sha256()
            with os.fdopen(os.dup(fd), 'wb') as output:
                while size:
                    data = read_exact(source, min(CHUNK_SIZE, size))
                    write_exact(output, data)
                    digest.update(data)
                    size -= len(data)
                output.flush()
                os.fsync(fd)
            if created is not None:
                from portable_creation import facts
                created[relative] = facts(os.fstat(fd))
            os.fsync(directory)
            return digest.hexdigest()
        finally:
            os.close(fd)
    finally:
        os.close(directory)


def unpack_backup(source, staging, *, require_authentication=lambda: None, receipt_fd=None):
    staging = Path(staging)
    if read_exact(source, len(MAGIC)) != MAGIC:
        invalid('unsupported payload header')
    parent_fd = _open_absolute_directory(staging.parent)
    try:
        destination = _new_restore_directory(parent_fd, staging.name)
    finally:
        os.close(parent_fd)
    owned = {'': _object_id(os.fstat(destination))}
    created = {} if receipt_fd is not None else None
    authenticated = False
    hashes, directories, collisions = {}, set(), set()
    budget = PathBudget()
    manifest_seen = False
    previous = ''
    total = len(MAGIC)
    try:
        while True:
            kind, path_size, length = RECORD.unpack(read_exact(source, RECORD.size))
            total += RECORD.size + path_size + length
            if total > MAX_STREAM_BYTES:
                invalid('inventory length exceeds limit')
            if kind == 3 and path_size == 0 and length == 0:
                if source.read(1):
                    invalid('trailing plaintext')
                break
            if kind not in (1, 2) or not 1 <= path_size <= MAX_PATH_BYTES:
                invalid('invalid inventory header')
            try:
                relative = read_exact(source, path_size).decode('utf-8')
            except UnicodeDecodeError:
                invalid('invalid UTF-8 path')
            parts = _canonical_relative(relative)
            budget.add(relative)
            collision = _collision_key(relative)
            if relative <= previous or collision in collisions or (len(parts) > 1 and '/'.join(parts[:-1]) not in directories):
                invalid('unordered, colliding or unowned path')
            collisions.add(collision)
            previous = relative
            if length > file_limit(relative, kind):
                invalid('file length exceeds limit')
            if kind == 1:
                _mkdir_relative(destination, relative, owned)
                if created is not None:
                    created[relative] = {'kind': 'directory', 'id': owned[relative]}
                directories.add(relative)
            else:
                digest = read_file(destination, relative, length, source, owned, created)
                if relative == MANIFEST:
                    manifest_seen = True
                else:
                    hashes[relative] = digest
        if not manifest_seen or 'Data' not in directories or INFO not in hashes:
            invalid('missing payload or manifest')
        landed = _scan(staging, PathBudget().add)
        if set(landed.identities) != set(owned) - {''}:
            invalid('different private staging inventory')
        for relative, expected in landed.identities.items():
            if _object_id(os.stat(staging / relative, follow_symlinks=False)) != owned[relative]:
                invalid('private staging identity changed')
            if relative in hashes and _hash_regular(destination, relative, expected) != hashes[relative]:
                invalid('private staging digest changed')
        if _read_regular(destination, MANIFEST, landed.identities[MANIFEST], limit=MANIFEST_LIMIT) != manifest_bytes(hashes):
            invalid('manifest differs')
        info = validated_info(_read_regular(destination, INFO, landed.identities[INFO], limit=MAX_INFO_BYTES))
        validate_service(info, directories, set(hashes))
        require_authentication()
        authenticated = True
        os.fsync(destination)
    except BaseException:
        if created is None or not authenticated:
            _clear_restore(staging, owned[''], owned)
        raise
    finally:
        os.close(destination)
    if receipt_fd is not None:
        from portable_creation import record, send_receipt, verify_private
        receipt = record(owned[''], created)
        verify_private(staging, receipt)
        send_receipt(receipt_fd, receipt)
    return info


def main(argv):
    import sys
    if len(argv) == 3 and argv[1] == 'pack':
        stream_backup(Path(argv[2]), sys.stdout.buffer)
    elif len(argv) in (4, 5) and argv[1] == 'unpack' and all(value.isascii() and value.isdecimal() and int(value) >= 3 for value in argv[3:]):
        receipt_fd = int(argv[4]) if len(argv) == 5 else None
        if receipt_fd is not None:
            from portable_creation import channel_fact
            channel_fact(receipt_fd, (0, 1, 2, int(argv[3])), empty=True)
        with os.fdopen(int(argv[3]), 'rb') as authority:
            def authenticate():
                if authority.read(2) != b'1':
                    invalid('complete encrypted archive was not authenticated')
            unpack_backup(sys.stdin.buffer, Path(argv[2]), require_authentication=authenticate, receipt_fd=receipt_fd)
    else:
        invalid('fixed pack or unpack operation required')


if __name__ == '__main__':
    import sys
    try:
        main(sys.argv)
    except (InventoryError, OSError, ValueError):
        print('Portable backup inventory could not be verified.', file=sys.stderr)
        sys.exit(1)
