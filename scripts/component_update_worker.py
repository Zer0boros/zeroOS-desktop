"""Single-use component worker for the signed macOS qualification companion."""
from contextlib import contextmanager
import ctypes
import fcntl
from hashlib import sha256
import importlib
import json
import os
from pathlib import Path
import secrets
from select import select
import stat
import subprocess
import sys
from time import monotonic

from installer_fixture_scope import component_test_root
from installer_component_artifacts import (
    load_component_pin, stage_approved_component, valid_digest,
)


LIMIT = 16384
COMPONENTS = {'mlx': 'installer_mlx_component', 'omlx': 'installer_omlx_component'}
APP_NAME = 'zeroOS Component Test.app'
QUALIFICATION = 'installer-component-qualification-v1'


class PreviousIntact(ValueError):
    """The update stopped before publication and the prior receipt still verifies."""


def require_private_directory(directory):
    info = directory.lstat()
    if (not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700 or info.st_uid != os.getuid()
            or directory.resolve(strict=True) != directory):
        raise ValueError('The component test folder is not private.')
    return info


def _parent_executable():
    # Check kernel-reported parent, never process argv or a request-supplied executable.
    library = ctypes.CDLL('/usr/lib/libproc.dylib')
    lookup = library.proc_pidpath
    lookup.argtypes = (ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32)
    lookup.restype = ctypes.c_int
    name = ctypes.create_string_buffer(4096)
    if lookup(os.getppid(), name, len(name)) <= 0:
        raise ValueError('Open the signed component test app.')
    return Path(os.fsdecode(name.value))


def qualify_parent(worker):
    worker = Path(worker).absolute()
    app = worker.parents[3]
    root = component_test_root(app.parent)
    parent = app/'Contents/MacOS/ComponentTest'
    if (app.name != APP_NAME
            or worker.resolve(strict=True) != worker or _parent_executable() != parent or os.getuid() == 0):
        raise ValueError('Open the signed component test app in its disposable folder.')
    info = require_private_directory(root)
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict',
                    '-R=identifier "local.zeroos.component-test"', str(app)],
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   env={'PATH': '/usr/bin:/bin'}, timeout=30, check=True)
    binding = json.loads((app/'Contents/Resources/component-test.json').read_bytes())
    if (not isinstance(binding, dict) or set(binding) != {'profile', 'root', 'inventorySha256'} or binding['profile'] != QUALIFICATION
            or binding['root'] != [info.st_dev, info.st_ino] or not valid_digest(binding['inventorySha256'])):
        raise ValueError('The signed component test folder does not match.')
    return root, app/'Contents/Resources/offline/release', binding['inventorySha256']


@contextmanager
def component_lock(root):
    path = root/'component.lock'
    fd = os.open(path, os.O_CREAT | os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) != 0o600 or not os.path.samestat(info, path.lstat())):
            raise ValueError('The component operation lock is not valid.')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def _decode_row(line):
    if not line.endswith(b'\n') or len(line) >= LIMIT:
        raise ValueError('The native confirmation was interrupted.')
    value = json.loads(line)
    if not isinstance(value, dict):
        raise ValueError('The component request was invalid.')
    return value


class PipeRows:
    """Keep wire bytes in one bounded buffer instead of mixing select/BufferedReader."""

    def __init__(self, fd):
        self.fd = fd
        self.buffer = bytearray()

    def read(self, timeout):
        deadline = monotonic() + timeout
        while True:
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise ValueError('Confirmation expired.')
            end = self.buffer.find(b'\n')
            if end >= 0:
                line = bytes(self.buffer[:end + 1])
                del self.buffer[:end + 1]
                return _decode_row(line)
            if len(self.buffer) >= LIMIT:
                raise ValueError('The native confirmation was interrupted.')
            if not select([self.fd], [], [], remaining)[0]:
                raise ValueError('Confirmation expired.')
            block = os.read(self.fd, LIMIT - len(self.buffer))
            if not block:
                raise ValueError('The native confirmation was interrupted.')
            self.buffer.extend(block)


def read_row(stream):
    return stream.read(120) if isinstance(stream, PipeRows) else _decode_row(stream.readline(LIMIT))


def stage_stamp(stage, pin):
    info = require_private_directory(stage)
    rows = []
    expected = {item.name for item in pin.artifacts}
    if {item.name for item in stage.iterdir()} != expected:
        raise ValueError('The verified component files changed.')
    for item in pin.artifacts:
        leaf = (stage/item.name).lstat()
        if (not stat.S_ISREG(leaf.st_mode) or leaf.st_nlink != 1 or leaf.st_uid != os.getuid()
                or stat.S_IMODE(leaf.st_mode) != 0o400):
            raise ValueError('A verified component file changed.')
        rows.append((item.name, item.sha256, leaf.st_dev, leaf.st_ino, leaf.st_size, leaf.st_mtime_ns, leaf.st_ctime_ns))
    return (info.st_dev, info.st_ino, rows)


def await_input(requests, timeout):
    if not isinstance(requests, PipeRows):
        raise TypeError('A bounded native approval pipe is required.')
    return requests.read(timeout)


def _discard_stage(root, stage, pin, expected, identity):
    """Release only the worker's verified private input copy, without walking outside it."""
    if (stage.parent != root or not os.path.samestat(require_private_directory(root), identity)
            or stage_stamp(stage, pin) != expected):
        return
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    root_fd = os.open(root, flags)
    try:
        if not os.path.samestat(os.fstat(root_fd), identity):
            return
        fd = os.open(stage.name, flags, dir_fd=root_fd)
        try:
            facts = os.fstat(fd)
            if (facts.st_dev, facts.st_ino) != expected[:2] or set(os.listdir(fd)) != {row[0] for row in expected[2]}:
                return
            for name, _, dev, ino, size, mtime, ctime in expected[2]:
                leaf = os.stat(name, dir_fd=fd, follow_symlinks=False)
                if (not stat.S_ISREG(leaf.st_mode) or leaf.st_nlink != 1 or leaf.st_uid != os.getuid()
                        or stat.S_IMODE(leaf.st_mode) != 0o400
                        or (leaf.st_dev, leaf.st_ino, leaf.st_size, leaf.st_mtime_ns, leaf.st_ctime_ns)
                        != (dev, ino, size, mtime, ctime)):
                    return
            for name, *_ in expected[2]:
                os.unlink(name, dir_fd=fd)
            os.fsync(fd)
        finally:
            os.close(fd)
        if os.path.samestat(os.stat(stage.name, dir_fd=root_fd, follow_symlinks=False), facts):
            os.rmdir(stage.name, dir_fd=root_fd)
            os.fsync(root_fd)
    finally:
        os.close(root_fd)


def perform(requests, respond, root, release, inventory_sha, *, now=monotonic,
            load=importlib.import_module, await_approval=await_input):
    """One selected component and one fresh response on this worker's inherited pipe."""
    request = read_row(requests)
    component, operation = request.get('component'), request.get('operation')
    if (not isinstance(component, str) or component not in COMPONENTS
            or operation not in ('update', 'recover')
            or set(request) != ({'component', 'operation', 'selected'} if operation == 'update' else {'component', 'operation'})):
        raise ValueError('Choose a supported component operation.')
    selection = request.get('selected')
    if operation == 'update' and (not isinstance(selection, str) or not Path(selection).is_absolute() or '\0' in selection):
        raise ValueError('Choose the approved local component files.')
    pin = load_component_pin(release, inventory_sha, component)
    backend = load(COMPONENTS[component])
    with component_lock(root):
        identity = require_private_directory(root)
        stage = before = prepared = result = None
        applying = False
        try:
            if operation == 'update':
                stage = stage_approved_component(pin, selection, root)
                before = stage_stamp(stage, pin)
                prepared = backend.prepare(root, stage, pin)
                if stage_stamp(stage, pin) != before:
                    raise ValueError('The verified component changed while preparing.')
            else:
                prepared = backend.prepare_recovery(root, pin)
                before = None
            details = json.dumps({
                'nonce': secrets.token_hex(32), 'component': component, 'version': pin.version,
                'operation': operation, 'inventory': inventory_sha,
                'verifiedFiles': [(item.name,item.sha256,item.size) for item in pin.artifacts],
                'stage': before, 'destination': prepared.binding,
            }, separators=(',', ':'), sort_keys=True, allow_nan=False).encode('utf8')
            digest = sha256(details).hexdigest()
            expiry = now() + 120
            respond({'kind': 'approval', 'component': component, 'operation': operation, 'version': pin.version, 'digest': digest})
            decision = await_approval(requests, 120)
            if (set(decision) != {'kind', 'digest'} or decision.get('kind') != 'approve'
                    or decision.get('digest') != digest or now() >= expiry):
                raise ValueError('Confirmation cancelled, expired or changed.')
            if not os.path.samestat(require_private_directory(root), identity):
                raise ValueError('The component destination changed.')
            if stage is not None and stage_stamp(stage, pin) != before:
                raise ValueError('The approved component files changed.')
            applying = True
            result = prepared.apply()
            if result not in ('updated', 'recovered', 'already-current'):
                raise ValueError('The outcome could not be verified.')

        except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError, RuntimeError):
            if operation == 'update' and not applying:
                try:
                    unchanged = (os.path.samestat(require_private_directory(root),identity)
                                 and backend.prove_previous(root)
                                 and os.path.samestat(require_private_directory(root),identity))
                except (AttributeError, ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError, RuntimeError):
                    unchanged = False
                if unchanged:
                    raise PreviousIntact('The verified previous version is still in place.') from None
            raise
        finally:
            if operation == 'update' and (not applying or result == 'already-current'):
                try:
                    if prepared is not None and callable(getattr(prepared, 'cleanup', None)):
                        prepared.cleanup()
                    if stage is not None and before is not None:
                        _discard_stage(root, stage, pin, before, identity)
                except (OSError, ValueError, RuntimeError):
                    # Preserve an unsafe/raced stage. Cleanup never rewrites the
                    # independently confirmed component outcome or the rejection.
                    pass
            if applying and result != 'already-current':
                try:
                    if os.path.samestat(require_private_directory(root), identity):
                        backend.prune_retained(root)
                except (OSError, ValueError, KeyError, TypeError, RuntimeError):
                    # An automatic rollback can still qualify old history.
                    # Retention never replaces the result of an update.
                    pass
        respond({'kind': 'finished', 'result': result})


def _send(value):
    sys.stdout.write(json.dumps(value, separators=(',', ':')) + '\n')
    sys.stdout.flush()


def main():
    try:
        scope = qualify_parent(__file__)
        perform(PipeRows(sys.stdin.fileno()), _send, *scope)
    except PreviousIntact:
        _send({'kind': 'previous-intact'})
        return 1
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError, RuntimeError, ImportError):
        _send({'kind': 'refused'})
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
