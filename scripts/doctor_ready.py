"""Explicit READY observations: unauthenticated loopback reads plus passive attribution."""
import ctypes
import http.client
import io
import json
from pathlib import Path
import subprocess
import socket
import sys
import time

import desktop_release
import environment_contract
import frontend_resources
import native_installation
import owned_runtime
from doctor_environment import check, inspect_account
from zeroos_doctor import ROOT, CONTRACT, CheckFailure, real_path


class ObservationError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class BSDInfo(ctypes.Structure):
    # macOS SDK sys/proc_info.h proc_bsdinfo: only PID, UID and start time are used.
    _fields_ = [('ids', ctypes.c_uint32 * 12), ('comm', ctypes.c_char * 16),
                ('name', ctypes.c_char * 32), ('extra', ctypes.c_uint32 * 6),
                ('started', ctypes.c_uint64 * 2)]


def process_identity(pid):
    """Existing macOS kernel read APIs; no argv, process environment or credentials."""
    try:
        if sys.platform != 'darwin' or type(pid) is not int or pid <= 0:
            raise ObservationError('PROCESS_UNATTRIBUTABLE')
        library = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
        library.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
        library.proc_pidinfo.restype = ctypes.c_int
        library.proc_pidpath.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
        library.proc_pidpath.restype = ctypes.c_int
        def identity():
            info = BSDInfo()
            size = ctypes.sizeof(info)
            if size != 136 or library.proc_pidinfo(pid, 3, 0, ctypes.byref(info), size) != size:
                raise ObservationError('PROCESS_UNATTRIBUTABLE')
            if info.ids[3] != pid or not info.started[0]:
                raise ObservationError('PROCESS_UNATTRIBUTABLE')
            return dict(pid=pid, uid=int(info.ids[5]), started=list(info.started))
        before = identity()
        buffer = ctypes.create_string_buffer(4096)
        length = library.proc_pidpath(pid, buffer, len(buffer))
        if not 0 < length < len(buffer):
            raise ObservationError('PROCESS_UNATTRIBUTABLE')
        executable = buffer.value.decode('utf-8')
        if not Path(executable).is_absolute() or before != identity():
            raise ObservationError('PROCESS_UNATTRIBUTABLE')
        return dict(before, executable=executable)
    except (OSError, AttributeError, UnicodeError):
        raise ObservationError('PROCESS_UNATTRIBUTABLE')


def lsof_device_cache_args():
    """Use -Di only when a bounded, target-free version query accepts it."""
    try:
        result = subprocess.run(['/usr/sbin/lsof', '-Di', '-v'], capture_output=True, timeout=1, check=False,
                                env={'PATH': '/usr/bin:/usr/sbin:/bin:/sbin', 'LC_ALL': 'C'})
        if len(result.stdout) > 65536 or len(result.stderr) > 65536:
            raise ObservationError('LISTENER_OBSERVATION_UNAVAILABLE')
        if result.returncode == 0 and not result.stdout and result.stderr.startswith(b'lsof version information:'):
            return ['-Di']
        if (result.returncode != 0 and not result.stdout
                and result.stderr.split(b'\n', 1)[0] == b'lsof: unsupported option: -D'):
            return []
        raise ObservationError('LISTENER_OBSERVATION_UNAVAILABLE')
    except (OSError, subprocess.SubprocessError):
        raise ObservationError('LISTENER_OBSERVATION_UNAVAILABLE')


def observe_listener(port):
    """Passive IPv4 LISTEN metadata only; no port connection or process mutation."""
    try:
        args = lsof_device_cache_args()
        result = subprocess.run(['/usr/sbin/lsof', '-nP'] + args + ['-a', '-i4TCP:' + str(port),
                                 '-sTCP:LISTEN', '-Fpn'], capture_output=True, timeout=1, check=False,
                                env={'PATH': '/usr/bin:/usr/sbin:/bin:/sbin', 'LC_ALL': 'C'})
        if result.stderr or len(result.stdout) > 65536 or result.returncode not in (0, 1):
            raise ObservationError('LISTENER_OBSERVATION_UNAVAILABLE')
        if not result.stdout:
            raise ObservationError('LISTENER_ABSENT')
        if result.returncode != 0:
            raise ObservationError('LISTENER_OBSERVATION_UNAVAILABLE')
        pid, candidates = None, set()
        for line in result.stdout.decode('utf-8').splitlines():
            if line.startswith('p'):
                pid = int(line[1:])
                if pid <= 0:
                    raise ValueError('Invalid PID')
            elif line.startswith('n') and line[1:] in ('127.0.0.1:' + str(port), '*:' + str(port)):
                if pid is None:
                    raise ValueError('Missing PID')
                candidates.add(pid)
        if not candidates:
            raise ObservationError('LISTENER_ABSENT')
        if len(candidates) != 1:
            raise ObservationError('LISTENER_AMBIGUOUS')
        return process_identity(candidates.pop())
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        if isinstance(error, ObservationError):
            raise
        raise ObservationError('LISTENER_OBSERVATION_UNAVAILABLE')


def owned_executables(home, expected):
    """Reuse release-local runtime/frontend helpers; no independent inventory scan."""
    root = real_path(home / native_installation.SUPPORT / 'releases' / expected['releaseID'],
                     'directory', 'RELEASE_PATH_MISSING')
    manifest = real_path(root / expected['sources']['runtimeManifest']['path'], 'file', 'RUNTIME_MANIFEST_MISSING')
    if environment_contract.read_json(manifest) != expected['node']:
        raise ValueError('Runtime manifest differs from source authority')
    node = owned_runtime.resolve_owned_node(root)
    real_path(root / 'frontend-service.json', 'file', 'FRONTEND_MANIFEST_MISSING')
    frontend = frontend_resources.resolve_frontend(root)
    if frontend['digest'] != expected['frontendDigest'] or desktop_release.sha(frontend['helper']) != desktop_release.HELPER_SHA:
        raise ValueError('Frontend identity differs from source authority')
    return dict(api=Path(node), ui=frontend['helper'])


def read_endpoint(role, port):
    """One GET with a one-second total socket budget; bounded wire, headers and body."""
    path, limit = {'api': ('/health', 65536), 'ui': ('/__zeroos_frontend', 4096)}[role]
    deadline = time.monotonic() + 1
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=1) as connection:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ObservationError('ENDPOINT_TIMEOUT')
            connection.settimeout(remaining)
            connection.sendall(('GET ' + path + ' HTTP/1.1\r\nHost: 127.0.0.1:' + str(port) +
                                '\r\nConnection: close\r\n\r\n').encode('ascii'))
            wire = bytearray()
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ObservationError('ENDPOINT_TIMEOUT')
                connection.settimeout(remaining)
                chunk = connection.recv(min(4096, limit + 8193 - len(wire)))
                if time.monotonic() >= deadline:
                    raise ObservationError('ENDPOINT_TIMEOUT')
                if not chunk:
                    break
                wire.extend(chunk)
                header_end = wire.find(b'\r\n\r\n')
                if (len(wire) > limit + 8192 or (header_end < 0 and len(wire) > 4096)
                        or (header_end >= 0 and header_end + 4 > 4096)):
                    raise ObservationError('ENDPOINT_RESPONSE_OVERSIZED')
        class BufferedResponse:
            def makefile(self, *args):
                return io.BytesIO(wire)
        response = http.client.HTTPResponse(BufferedResponse())
        response.begin()
        if response.status != 200:
            raise ObservationError('ENDPOINT_HTTP_STATUS')
        length = response.getheader('Content-Length')
        if length is not None:
            if int(length) < 0:
                raise ObservationError('ENDPOINT_RESPONSE_INVALID')
            if int(length) > limit:
                raise ObservationError('ENDPOINT_RESPONSE_OVERSIZED')
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ObservationError('ENDPOINT_RESPONSE_OVERSIZED')
        if length is not None and len(data) != int(length):
            raise ObservationError('ENDPOINT_RESPONSE_INVALID')
        return json.loads(data)
    except TimeoutError:
        raise ObservationError('ENDPOINT_TIMEOUT')
    except OSError:
        raise ObservationError('ENDPOINT_UNAVAILABLE')
    except (ValueError, http.client.HTTPException, RecursionError) as error:
        if isinstance(error, ObservationError):
            raise
        raise ObservationError('ENDPOINT_RESPONSE_INVALID')


def listener_check(port, executable, uid):
    try:
        observation = observe_listener(port)
        if (not isinstance(observation, dict) or set(observation) != {'pid', 'uid', 'started', 'executable'}
                or type(observation['pid']) is not int or observation['pid'] <= 0
                or type(observation['uid']) is not int or not isinstance(observation['started'], list)
                or len(observation['started']) != 2 or any(type(k) is not int for k in observation['started'])
                or observation['started'][0] <= 0 or not 0 <= observation['started'][1] < 1000000
                or not isinstance(observation['executable'], str) or not Path(observation['executable']).is_absolute()):
            raise ObservationError('PROCESS_UNATTRIBUTABLE')
        if observation['uid'] != uid or observation['executable'] != str(executable):
            return check('release-executable-listener', 'FAIL', 'PORT_HELD_BY_FOREIGN_PROCESS'), observation
        return check('release-executable-listener', 'PASS', 'LISTENER_ATTRIBUTED', pid=observation['pid']), observation
    except ObservationError as error:
        return check('release-executable-listener', 'UNKNOWN', error.code), None


def inspect_service(role, port, executable, uid, digest, *, request=None):
    item = dict(scope='supervisor-health-observation' if role == 'api' else 'frontend-identity-observation', port=port)
    before, identity = listener_check(port, executable, uid)
    item['listener'] = before
    if before['status'] == 'FAIL' or before['code'] == 'LISTENER_ABSENT':
        return dict(item, status=before['status'], code=before['code'])
    response_status, response_code = 'PASS', 'HEALTH_OBSERVED' if role == 'api' else 'FRONTEND_IDENTITY_OBSERVED'
    try:
        value = (read_endpoint if request is None else request)(role, port)
        if role == 'api':
            environment_contract.object_fields(value, ('ok', 'service', 'launcherSessionValid', 'lifecycle'))
            if type(value['ok']) is not bool or type(value['launcherSessionValid']) is not bool or not isinstance(value['lifecycle'], str) or not value['lifecycle'] or len(value['lifecycle']) > 64:
                raise ObservationError('ENDPOINT_RESPONSE_INVALID')
            if value['ok'] is not True or value['service'] != 'zeroos-supervisor-api':
                raise ObservationError('ENDPOINT_IDENTITY_MISMATCH')
            item.update(observedLifecycle=value['lifecycle'], authority='unauthenticated-health-response')
            if value['lifecycle'] != 'ready':
                response_status, response_code = 'UNKNOWN', 'LIFECYCLE_NOT_READY'
        else:
            environment_contract.object_fields(value, ('service', 'protocol', 'digest'))
            environment_contract.digest(value['digest'])
            if value['service'] != 'zeroos-static-frontend' or type(value['protocol']) is not int or value['protocol'] != 1:
                raise ObservationError('ENDPOINT_IDENTITY_MISMATCH')
            item['observedDigest'] = value['digest']
            if value['digest'] != digest:
                raise ObservationError('FRONTEND_DIGEST_MISMATCH')
    except ObservationError as error:
        response_code = error.code
        response_status = 'FAIL' if error.code in ('ENDPOINT_IDENTITY_MISMATCH', 'FRONTEND_DIGEST_MISMATCH') else 'UNKNOWN'
    except (ValueError, TypeError, KeyError):
        response_status, response_code = 'UNKNOWN', 'ENDPOINT_RESPONSE_INVALID'
    after, current = listener_check(port, executable, uid)
    if after['status'] == 'FAIL':
        item['listener'] = after
        return dict(item, status='FAIL', code=after['code'])
    if before['status'] != 'PASS':
        return dict(item, status=response_status if response_status == 'FAIL' else 'UNKNOWN',
                    code=response_code if response_status == 'FAIL' else before['code'])
    if after['status'] != 'PASS' or identity != current:
        return dict(item, status='UNKNOWN', code='LISTENER_CHANGED_DURING_CHECK')
    return dict(item, status=response_status, code=response_code)


def inspect_ready(profile, *, home=None, uid=None, environment_home=None, contract=None):
    """Checkout authority; fixture overrides are Python-only, never CLI discovery."""
    result = dict(schema=1, mode='ready-observation', scope='ready-observation-only',
                  assurance='SCOPED_OBSERVATIONS_NOT_SYSTEM_HEALTH')
    checks = {}
    try:
        if profile != 'installed':
            raise ValueError('Explicit installed profile required')
        value = environment_contract.read_json(CONTRACT) if contract is None else contract
        expected = environment_contract.validate_contract(value, profile, ROOT)
    except (OSError, ValueError, TypeError, RecursionError):
        checks['contract'] = check('expected-source-identity-only', 'FAIL', 'CONTRACT_INVALID')
    else:
        result['releaseID'] = expected['releaseID']
        checks['account'], selected_home = inspect_account(uid, home, environment_home)
        if selected_home is not None:
            try:
                executables = owned_executables(selected_home, expected)
            except (OSError, CheckFailure):
                checks['release'] = check('release-executable-identity', 'UNKNOWN', 'RELEASE_IDENTITY_UNAVAILABLE')
            except (ValueError, owned_runtime.RuntimeProvisioningError):
                checks['release'] = check('release-executable-identity', 'FAIL', 'RELEASE_EXECUTABLE_IDENTITY_MISMATCH')
            else:
                for role, port in zip(expected['roles'], expected['ports']):
                    key = 'api' if role == 'api' else 'frontend'
                    checks[key] = inspect_service(role, port, executables[role], checks['account']['uid'], expected['frontendDigest'])
    statuses = {item['status'] for item in checks.values()}
    status = 'FAIL' if 'FAIL' in statuses else 'UNKNOWN' if 'UNKNOWN' in statuses else 'PASS'
    code = {'PASS': 'READY_OBSERVATION_VERIFIED', 'FAIL': 'READY_OBSERVATION_FAILED', 'UNKNOWN': 'READY_OBSERVATION_UNKNOWN'}[status]
    return dict(result, status=status, code=code, checks=checks)
