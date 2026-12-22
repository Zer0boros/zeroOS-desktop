"""Read the packaged runtime projection before Fresh placement or Update staging."""
from contextlib import ExitStack, contextmanager
from hashlib import sha256
import os
from pathlib import Path
import platform
import re
import stat

from installer_runtime_contents import (
    DESCRIPTOR, MAX_DESCRIPTOR, RUNTIME, RuntimeContentsError, verified_runtime_projection,
)
from native_installation import release_id
from zeroos_doctor import proof_rows


MAX_INVENTORY = 16 * 1024 * 1024
# Darwin O_NOFOLLOW_ANY prevents redirects in ancestors of the already verified package.
_DIRECTORY = os.O_DIRECTORY | os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW
_NOFOLLOW_ANY = 0x20000000
_VERSION = re.compile(r'(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){1,2}')


def _require(condition, text):
    if not condition:
        raise RuntimeContentsError(text)


def _state(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_size,
            info.st_ctime_ns, info.st_mtime_ns)


@contextmanager
def _opened(parent, name, *, directory, device=None):
    flags = _DIRECTORY if directory else os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC
    if parent is None:
        flags = (flags & ~os.O_NOFOLLOW) | _NOFOLLOW_ANY
    fd = os.open(name, flags, dir_fd=parent)
    try:
        info = os.fstat(fd)
        named = os.stat(name, dir_fd=parent, follow_symlinks=False)
        _require(_state(info) == _state(named) and (device is None or info.st_dev == device),
                 'The runtime package entry changed or is on another volume.')
        _require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1,
                 'The runtime package contains an unsupported file or link.')
        yield fd, info
        _require(_state(info) == _state(os.fstat(fd)) == _state(os.stat(name, dir_fd=parent, follow_symlinks=False)),
                 'The runtime package changed during inspection.')
    finally:
        os.close(fd)


def _metadata(parent, name, device, limit):
    with _opened(parent, name, directory=False, device=device) as (fd, info):
        _require(0 < info.st_size <= limit and not info.st_mode & 0o022,
                 'Runtime metadata is unsafe or exceeds its size bound.')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            raw = stream.read(info.st_size + 1)
        _require(len(raw) == info.st_size, 'Runtime metadata changed length.')
    return raw, stat.S_IMODE(info.st_mode)


def _file_matches(fd, row):
    with os.fdopen(fd, 'rb', closefd=False) as stream:
        checksum = sha256()
        left = row['bytes']
        while left:
            chunk = stream.read(min(left, 1024 * 1024))
            _require(chunk, 'A runtime file ended early.')
            checksum.update(chunk)
            left -= len(chunk)
        return not stream.read(1) and checksum.hexdigest() == row['sha256']


def _check_tree(parent, name, rows, device, *, root_mode=0o555, post_use_shell=None):
    children = {}
    for row in rows:
        if row['path'] != '.':
            head, _, leaf = row['path'].rpartition('/')
            children.setdefault(head or '.', {})[leaf] = row

    def verify_files(directory, files):
        for leaf, row in files:
            with _opened(directory, leaf, directory=False, device=device) as (fd, info):
                _require(stat.S_IMODE(info.st_mode) == row['mode'], 'A runtime entry has an unexpected mode.')
                _require(info.st_size == row['bytes'] and _file_matches(fd, row),
                         'A runtime file differs from the signed inventory.')

    def verify_batch(directory, files):
        # Only consecutive regular siblings may share a held directory.
        if not large_tree or len(files) < 2:
            verify_files(directory, files)
            return
        width = min(4, len(files))
        try:
            while len(readers) < width - 1:
                from concurrent.futures import ThreadPoolExecutor
                # Start each single-worker pool without lending it a descriptor.
                # A startup interruption can precede thread registration.
                reader = stack.enter_context(ThreadPoolExecutor(max_workers=1))
                reader.submit(lambda: None).result()
                readers.append(reader)
            pending = [readers[i-1].submit(verify_files, directory, files[i::width])
                       for i in range(1, width)]
            verify_files(directory, files[::width])
            for future in pending:
                future.result()
        except BaseException:
            # Even an interrupted submit can have accepted work. Drain every
            # pool here, before the nested directory context can close.
            stack.close()
            raise

    def visit(directory, path):
        expected = children.get(path, {})
        actual = set(os.listdir(directory))
        if post_use_shell is not None:
            from zeroos_doctor import operational_spec
            extras = actual - set(expected)
            actual -= {leaf for leaf in extras if operational_spec(leaf if path == '.' else path+'/'+leaf, post_use_rows)}
        _require(actual == set(expected), 'The runtime directory entries differ from the inventory.')
        files = []
        for leaf, row in expected.items():
            if row['type'] == 'file':
                files.append((leaf, row))
                continue
            if files:
                verify_batch(directory, files)
                files = []
            if row['type'] == 'symlink':
                initial = os.stat(leaf, dir_fd=directory, follow_symlinks=False)
                _require(stat.S_ISLNK(initial.st_mode) and initial.st_nlink == 1 and initial.st_dev == device
                         and stat.S_IMODE(initial.st_mode) == row['mode']
                         and os.readlink(leaf, dir_fd=directory) == row['target']
                         and _state(initial) == _state(os.stat(leaf, dir_fd=directory, follow_symlinks=False)),
                         'A runtime alias differs from the signed inventory.')
                continue
            _require(row['type'] == 'directory', 'Unsupported runtime entry type.')
            with _opened(directory, leaf, directory=True, device=device) as (fd, info):
                _require(stat.S_IMODE(info.st_mode) == row['mode'], 'A runtime entry has an unexpected mode.')
                visit(fd, row['path'])
        if files:
            verify_batch(directory, files)

    with _opened(parent, name, directory=True, device=device) as (fd, info), ExitStack() as stack:
        _require(stat.S_IMODE(info.st_mode) == root_mode, 'The packaged root has an unexpected mode.')
        readers = []
        large_tree = sum(map(len, children.values())) >= 512
        if post_use_shell is not None:
            from zeroos_doctor import CheckFailure, preflight_runtime
            post_use_rows = {row['path']:row for row in rows}
            _require(os.path.samestat(info, post_use_shell.lstat()), 'The selected installed release changed.')
            try:
                preflight_runtime(post_use_shell, post_use_rows)
                visit(fd, '.')
                preflight_runtime(post_use_shell, post_use_rows)
            except CheckFailure as error:
                raise RuntimeContentsError('The installed release has unexpected operational entries.') from error
            _require(os.path.samestat(info, post_use_shell.lstat()), 'The selected installed release changed.')
        else:
            visit(fd, '.')


def _version(text):
    _require(isinstance(text, str) and _VERSION.fullmatch(text), 'The macOS version could not be verified.')
    parts = [int(value) for value in text.split('.')]
    return tuple((parts + [0])[:3])


@contextmanager
def _bound_runtime_inventory(package, identifier, expected_inventory_sha256, *, legacy=False):
    """Hold the package and release open with authenticated metadata. The caller must verify the tree."""
    identifier = release_id(identifier)
    package = Path(package)
    _require(package.is_absolute() and '..' not in package.parts, 'The selected package is not an absolute path.')
    with _opened(None, package, directory=True) as (base, package_info):
        device = package_info.st_dev
        raw, _ = _metadata(base, 'release-inventory.json', device, MAX_INVENTORY)
        _require(type(expected_inventory_sha256) is str and sha256(raw).hexdigest() == expected_inventory_sha256, 'The independently pinned runtime inventory differs.')
        by_path = proof_rows(raw)
        rows = list(by_path.values())
        with _opened(base, 'releases', directory=True, device=device) as (releases, _):
            with _opened(releases, identifier, directory=True, device=device) as (release, _):
                names = set(os.listdir(release))
                mapped = {RUNTIME, DESCRIPTOR}
                if legacy and not (set(by_path) & mapped or names & mapped
                                   or any(path.startswith(RUNTIME+'/') for path in by_path)):
                    yield None
                    return
                data, mode = _metadata(release, DESCRIPTOR, device, MAX_DESCRIPTOR)
                descriptor, runtime_rows = verified_runtime_projection(data, rows)
                _require(by_path[DESCRIPTOR]['mode'] == mode, 'The runtime descriptor mode differs from the inventory.')
                _require(platform.system() == 'Darwin' and platform.machine() == descriptor['architecture']
                         and _version(platform.mac_ver()[0]) >= _version(descriptor['minimumMacOS']),
                         'This computer does not meet the packaged runtime requirements.')
                yield release, device, rows, runtime_rows, descriptor


@contextmanager
def _packaged_runtime(package, identifier, expected_inventory_sha256, *, legacy=False):
    """Keep the package open with its verified runtime tree and inventory."""
    with _bound_runtime_inventory(package, identifier, expected_inventory_sha256, legacy=legacy) as mapped:
        if mapped is not None:
            release, device, _, runtime_rows, _ = mapped
            _check_tree(release, RUNTIME, runtime_rows, device)
        yield mapped


def inspect_packaged_runtime(package, identifier, expected_inventory_sha256):
    """Read-only observation of a mapped input; the caller owns package and inventory admission."""
    with _packaged_runtime(package, identifier, expected_inventory_sha256) as verified:
        return verified[-1]


def fresh_runtime_descriptor(package, manifest):
    """Classify the package, refusing any inconsistent declaration or runtime tree."""
    with _packaged_runtime(package[0], manifest['releaseID'], manifest['runtimeInventorySha256'], legacy=True) as mapped:
        return None if mapped is None else mapped[-1]


def require_legacy_fresh_receipt(package, identifier, expected_inventory_sha256):
    """A v2 Fresh receipt cannot record the separately placed runtime or its origin."""
    with _packaged_runtime(package, identifier, expected_inventory_sha256, legacy=True) as mapped:
        _require(mapped is None, 'Installing this AI runtime requires a newer installer.')
