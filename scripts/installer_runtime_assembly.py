"""Assemble an unsigned, prestripped runtime in a disposable offline workspace."""
import argparse
from contextlib import contextmanager, ExitStack
import fcntl
from hashlib import sha256
import json
import os
import stat
from uuid import uuid4

from backup_inventory import _rename_restore_exclusive
from desktop_release import development_residue, release_inventory_bytes
from installer_fixture_scope import component_test_root
from installer_owned_python import _MAGIC
from installer_runtime_contents import (
    DESCRIPTOR, RUNTIME, MAX_BYTES, MAX_ROWS, RuntimeContentsError, _METADATA,
    _resolve_alias, decode_canonical, decode_descriptor, path_parts, verified_descriptor,
)
from native_installation import digest, release_id
from rollback_kit import encoded, inventory_digest


_LOCK_LIMIT = 1024 * 1024
_INVENTORY_LIMIT = 16 * 1024 * 1024
_CHUNK = 1024 * 1024
_LOCK_KEYS = {'format', 'version', 'descriptor', 'treeDigest', 'bytecode', 'sources'}
_SOURCE_KEYS = {'name', 'version', 'artifact', 'sha256', 'notices'}
_NOTICE_KEYS = {'original', 'shipped', 'sha256', 'license', 'source'}


def _require(condition, message):
    if not condition:
        raise RuntimeContentsError(message)


def _identity(item):
    return item.st_dev, item.st_ino, item.st_mode, item.st_nlink, item.st_size, item.st_mtime_ns, item.st_ctime_ns


@contextmanager
def _directory(parent, name, device, *, moved_to=None, removed=False):
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        info = os.fstat(fd)
        _require(info.st_dev == device and info.st_uid == os.getuid(), 'Runtime directory crosses workspace custody.')
        yield fd
        if not removed:
            target_parent, target_name = moved_to if moved_to is not None else (parent, name)
            _entry_identity(target_parent, target_name, fd)
    finally:
        os.close(fd)


@contextmanager
def _regular(parent, name, device, limit):
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    _require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_dev == device
             and info.st_uid == os.getuid() and info.st_size <= limit,
             'Unsafe or oversized runtime file.')
    fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=parent)
    with os.fdopen(fd, 'rb') as stream:
        _require(_identity(info) == _identity(os.fstat(fd)), 'Runtime file changed before opening.')
        yield stream, info
        _require(_identity(info) == _identity(os.fstat(fd))
                 == _identity(os.stat(name, dir_fd=parent, follow_symlinks=False)),
                 'Runtime file changed during assembly.')


def _measure(stream, size, destination=None):
    """Hash the opened bytes and optionally copy exactly those bytes."""
    total, checksum, magic = 0, sha256(), b''
    for chunk in iter(lambda: stream.read(_CHUNK), b''):
        if total == 0:
            magic = chunk[:4]
        total += len(chunk)
        _require(total <= size, 'Runtime file grew during assembly.')
        checksum.update(chunk)
        if destination is not None:
            destination.write(chunk)
    _require(total == size, 'Runtime file length changed during assembly.')
    return checksum.hexdigest(), magic.hex() in _MAGIC


def _pinned_file(root_fd, relative, device, expected):
    names = path_parts(relative)
    with ExitStack() as stack:
        parent = root_fd
        for name in names[:-1]:
            parent = stack.enter_context(_directory(parent, name, device))
        with _regular(parent, names[-1], device, MAX_BYTES) as (stream, info):
            measured, _ = _measure(stream, info.st_size)
    _require(measured == expected, 'Runtime build input or original notice digest differs.')


def _build_lock(inputs, device, expected):
    with _regular(inputs, 'runtime-lock.json', device, _LOCK_LIMIT) as (stream, _):
        raw = stream.read(_LOCK_LIMIT + 1)
    _require(sha256(raw).hexdigest() == expected, 'Independent runtime build lock digest differs.')
    row = decode_canonical(raw, _LOCK_LIMIT)
    _require(type(row) is dict and set(row) == _LOCK_KEYS
             and row['format'] == 'zeroos-ai-runtime-build-lock'
             and type(row['version']) is int and row['version'] == 1 and row['bytecode'] == 'none'
             and type(row['descriptor']) is dict and set(row['descriptor']) == _METADATA,
             'Unsupported runtime build lock.')
    digest(row['treeDigest'])
    return row


def _verify_build_inputs(inputs, device, row, descriptor, runtime_rows):
    pinned_packages = dict(descriptor['packages'])
    _require('python' not in pinned_packages, 'Python belongs to the runtime lock base, not its packages.')
    pinned_packages['python'] = descriptor['python']
    sources = row['sources']
    _require(type(sources) is list and 0 < len(sources) <= 512,
             'Invalid runtime build inputs.')
    expected, artifacts, shipped = {}, set(), set()
    retained = {item['path']: item for item in runtime_rows}
    with _directory(inputs, 'artifacts', device) as archive_dir, _directory(inputs, 'notices', device) as notice_dir:
        for source in sources:
            _require(type(source) is dict and set(source) == _SOURCE_KEYS
                     and all(type(source[key]) is str and source[key] for key in ('name', 'version', 'artifact'))
                     and source['name'] not in expected and source['artifact'] not in artifacts
                     and len(path_parts(source['artifact'])) == 1 and type(source['notices']) is list
                     and source['notices'], 'Invalid or duplicate runtime source input.')
            expected[source['name']] = source['version']
            artifacts.add(source['artifact'])
            _pinned_file(archive_dir, source['artifact'], device, digest(source['sha256']))
            for notice in source['notices']:
                _require(type(notice) is dict and set(notice) == _NOTICE_KEYS
                         and all(type(notice[key]) is str and notice[key].strip()
                                 for key in ('original', 'shipped', 'source', 'license'))
                         and path_parts(notice['shipped'])[0] == 'notices'
                         and notice['shipped'] not in shipped, 'Invalid or duplicate runtime notice.')
                checksum = digest(notice['sha256'])
                _pinned_file(notice_dir, notice['original'], device, checksum)
                shipped.add(notice['shipped'])
                actual = retained.get(notice['shipped'], {})
                _require(actual.get('type') == 'file' and actual.get('sha256') == checksum,
                         'Expected notice is absent or altered in the prepared runtime.')
    _require(all(expected.get(name) == version for name, version in pinned_packages.items()),
             'Pinned build inputs do not cover the descriptor versions.')


def _entry_identity(parent, name, fd):
    _require(_identity(os.stat(name, dir_fd=parent, follow_symlinks=False)) == _identity(os.fstat(fd)),
             'Runtime assembly directory changed names.')


def _entry_present(parent, name):
    try:
        os.stat(name, dir_fd=parent, follow_symlinks=False)
        return True
    except FileNotFoundError:
        return False


@contextmanager
def _scratch(root, device):
    name = '.runtime-assembly-' + uuid4().hex
    os.mkdir(name, 0o700, dir_fd=root)
    with _directory(root, name, device, removed=True) as stage:
        try:
            yield stage
        finally:
            _entry_identity(root, name, stage)
            _empty_scratch(stage, device)
            os.rmdir(name, dir_fd=root)


def _empty_scratch(parent, device):
    os.fchmod(parent, 0o700)
    for name in os.listdir(parent):
        info = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if stat.S_ISDIR(info.st_mode):
            with _directory(parent, name, device) as child:
                _empty_scratch(child, device)
            os.rmdir(name, dir_fd=parent)
        else:
            os.unlink(name, dir_fd=parent)


def _stream_exclusive(parent, name):
    fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_WRONLY, 0o600, dir_fd=parent)
    return os.fdopen(fd, 'wb')


def _scan_tree(source, device, destination=None, *, normalize=False):
    """Measure rows through held descriptors and optionally materialize normalized runtime input."""
    normalize = normalize or destination is not None
    rows, mach_o = [], []
    total_bytes = 0

    def add(row):
        if normalize:
            _require(len(rows) < MAX_ROWS, 'Runtime inventory exceeds the row bound.')
        rows.append(row)

    def visit(directory_fd, output, relative):
        nonlocal total_bytes
        initial = os.fstat(directory_fd)
        mode = 0o555 if normalize else stat.S_IMODE(initial.st_mode)
        add({'path': relative or '.', 'type': 'directory', 'mode': mode, 'bytes': 0})
        for name in sorted(os.listdir(directory_fd)):
            path = relative + '/' + name if relative else name
            path_parts(path)
            if normalize:
                _require(not development_residue(name) and name.casefold() not in {'python.app', '.vite', '.vite-temp'}
                         and not name.casefold().endswith(('.pyc', '.pyo', '.whl', '.gguf', '.safetensors')),
                         'Runtime contains excluded build, bytecode, or model material.')
            item = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
            _require(item.st_dev == device and item.st_uid == os.getuid(),
                     'Runtime entry crosses workspace custody.')
            if stat.S_ISDIR(item.st_mode):
                with ExitStack() as stack:
                    child_fd = stack.enter_context(_directory(directory_fd, name, device))
                    child_output = None
                    if output is not None:
                        os.mkdir(name, 0o700, dir_fd=output)
                        child_output = stack.enter_context(_directory(output, name, device))
                    visit(child_fd, child_output, path)
            elif stat.S_ISLNK(item.st_mode):
                target = os.readlink(name, dir_fd=directory_fd)
                _require(_identity(item) == _identity(os.stat(name, dir_fd=directory_fd, follow_symlinks=False)),
                         'Runtime alias changed during assembly.')
                mode = stat.S_IMODE(item.st_mode)
                if normalize:
                    path_parts(target, target=True)
                    mode = 0o777
                    if output is not None:
                        os.symlink(target, name, dir_fd=output)
                        os.chmod(name, mode, dir_fd=output, follow_symlinks=False)
                raw = os.fsencode(target)
                add({'path': path, 'type': 'symlink', 'mode': mode, 'bytes': len(raw),
                     'target': target, 'sha256': sha256(raw).hexdigest()})
            else:
                _require(stat.S_ISREG(item.st_mode), 'Unsupported runtime entry.')
                with ExitStack() as stack:
                    limit = MAX_BYTES - total_bytes if normalize else MAX_BYTES
                    stream, info = stack.enter_context(_regular(directory_fd, name, device, limit))
                    _require(_identity(info) == _identity(item), 'Runtime file changed before copying.')
                    mode = stat.S_IMODE(info.st_mode)
                    copied = None
                    if normalize:
                        mode = 0o555 if mode & 0o111 else 0o444
                    if output is not None:
                        copied = stack.enter_context(_stream_exclusive(output, name))
                        os.fchmod(copied.fileno(), mode)
                    checksum, native = _measure(stream, info.st_size, copied)
                total_bytes += info.st_size
                add({'path': path, 'type': 'file', 'mode': mode, 'bytes': info.st_size, 'sha256': checksum})
                if normalize and native:
                    mach_o.append({'path': path, 'sha256': checksum})
        _require(_identity(initial) == _identity(os.fstat(directory_fd)), 'Runtime input tree changed during assembly.')
        if output is not None:
            os.fchmod(output, 0o555)

    visit(source, destination, '')
    return sorted(rows, key=lambda row: row['path']), sorted(mach_o, key=lambda row: row['path'])


def _release_links(rows):
    """Apply the existing relative, contained release-link rule without opening links."""
    indexed = {row['path']: row for row in rows}
    for path, row in indexed.items():
        if row['type'] != 'symlink':
            continue
        parents = path.split('/')[:-1]
        parts = [path.split('/')[-1]]
        followed = 0
        while parts:
            part = parts.pop()
            _require(indexed.get('/'.join(parents) or '.', {}).get('type') == 'directory',
                     'Release link traverses a non-directory.')
            if part == '..':
                _require(parents, 'Release link leaves the workspace.')
                parents.pop()
            elif part not in ('', '.'):
                target = indexed.get('/'.join([*parents, part]))
                _require(target is not None, 'Release link is dangling.')
                if target['type'] == 'symlink':
                    spelling = target['target']
                    followed += 1
                    _require(followed <= 40 and spelling and not spelling.startswith('/'),
                             'Release link is cyclic or absolute.')
                    parts.extend(reversed(spelling.split('/')))
                else:
                    parents.append(part)


def _unsigned_descriptor(row, rows):
    content_digest = inventory_digest(rows)
    _require(content_digest == row['treeDigest'], 'Prepared runtime tree differs from the independent lock.')
    raw = encoded({
        **row['descriptor'],
        'format': 'zeroos-ai-runtime',
        'version': 1,
        'contentDigest': content_digest,
        'installedDigest': content_digest,
        'files': sum(item['type'] == 'file' for item in rows),
        'bytes': sum(item['bytes'] for item in rows if item['type'] == 'file'),
    })
    return raw, decode_descriptor(raw, rows)


def _attempt(workspace, root_fd, device, name, expected):
    with _directory(root_fd, 'inputs', device) as inputs, _directory(root_fd, 'package', device) as package, \
         _directory(package, 'releases', device) as releases, _directory(releases, name, device) as release:
        for directory, slot in ((release, RUNTIME), (release, DESCRIPTOR), (package, 'release-inventory.json')):
            _require(not _entry_present(directory, slot), 'Runtime assembly output already exists.')
        row = _build_lock(inputs, device, expected)
        with _scratch(root_fd, device) as stage:
            os.mkdir(RUNTIME, 0o700, dir_fd=stage)
            with _directory(inputs, 'runtime', device) as source, _directory(stage, RUNTIME, device) as staged:
                rows, mach_o = _scan_tree(source, device, staged)
            raw, descriptor = _unsigned_descriptor(row, rows)
            _verify_build_inputs(inputs, device, row, descriptor, rows)

            def verify_destination():
                _entry_identity(None, str(workspace), root_fd)
                _entry_identity(root_fd, 'package', package)
                _entry_identity(package, 'releases', releases)
                _entry_identity(releases, name, release)

            with _stream_exclusive(stage, DESCRIPTOR) as output:
                output.write(raw)
                os.fchmod(output.fileno(), 0o644)
            verify_destination()
            # Complete deterministic shell and inventory checks while all new
            # entries are still private. The shell's provenance is the caller's.
            shell_rows, _ = _scan_tree(release, device)
            _release_links(shell_rows)
            new_rows = [
                {**item, 'path': RUNTIME if item['path'] == '.' else f"{RUNTIME}/{item['path']}"}
                for item in rows
            ]
            new_rows.append({'path': DESCRIPTOR, 'type': 'file', 'mode': 0o644,
                             'bytes': len(raw), 'sha256': sha256(raw).hexdigest()})
            planned = sorted(shell_rows + new_rows, key=lambda item: item['path'])
            verified_descriptor(raw, planned)
            proof = release_inventory_bytes(planned)
            _require(len(proof) <= _INVENTORY_LIMIT, 'Whole release inventory exceeds its bound.')
            with _stream_exclusive(stage, 'release-inventory.json') as output:
                output.write(proof)
                os.fchmod(output.fileno(), 0o644)

            verify_destination()
            with _directory(stage, RUNTIME, device, moved_to=(release, RUNTIME)) as staged:
                # The root must be writable while APFS changes its parent. The
                # mode is restored on the same held inode before it is inventoried.
                os.fchmod(staged, 0o700)
                _entry_identity(stage, RUNTIME, staged)
                _rename_restore_exclusive(stage, RUNTIME, release, RUNTIME)
                os.fchmod(staged, 0o555)
            _rename_restore_exclusive(stage, DESCRIPTOR, release, DESCRIPTOR)
            release_rows, _ = _scan_tree(release, device)
            _require(release_rows == planned, 'Packaged release differs from the planned inventory.')
            inventory_sha = sha256(proof).hexdigest()
            verify_destination()
            _rename_restore_exclusive(stage, 'release-inventory.json', package, 'release-inventory.json')
    interpreter = _resolve_alias(descriptor['interpreter'], {item['path']: item for item in rows})
    for entry in mach_o:
        path = entry['path']
        entry['role'] = ('interpreter' if path == interpreter else 'library'
                         if path.endswith('.dylib') else 'extension' if path.endswith('.so') else 'other')
    return {'contentDigest': descriptor['contentDigest'], 'installedDigest': descriptor['installedDigest'],
            'runtimeInventorySha256': inventory_sha, 'machO': mach_o}


def assemble_runtime(workspace, release, lock_sha256):
    """Build into the prepared package shell. Never install, relocate, or sign."""
    try:
        workspace = component_test_root(workspace)
        name, expected = release_id(release), digest(lock_sha256)
        with _directory(None, str(workspace), workspace.lstat().st_dev) as root_fd:
            fcntl.flock(root_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return _attempt(workspace, root_fd, os.fstat(root_fd).st_dev, name, expected)
    except RuntimeContentsError:
        raise
    except (OSError, ValueError) as error:
        raise RuntimeContentsError(f'Offline runtime assembly refused: {error}') from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workspace')
    parser.add_argument('release')
    parser.add_argument('lock_sha256')
    args = parser.parse_args()
    try:
        print(json.dumps(assemble_runtime(args.workspace, args.release, args.lock_sha256), sort_keys=True))
    except RuntimeContentsError as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
