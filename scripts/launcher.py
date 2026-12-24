#!/usr/bin/env python3
"""Own only the processes this launcher creates; Supervisor owns lifecycle."""
import base64
import hashlib
import stat
import fcntl
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import threading
import time
import urllib.request
import secrets
import sys
import tempfile
import math
import re

import raw_log_retention
from controller_intents import ControllerIntents, LauncherLifecycleOrder
from controller_startup import ControllerStartupPublisher
from owned_runtime import resolve_owned_node, RuntimeProvisioningError
from launch_profiles import launch_profile
from frontend_resources import resolve_frontend, frontend_ready
from startup_progress import StartupProgress, StartupFailure, StartupPolicy
from raw_log_retention import (
    RAW_LOG_AGGREGATE_LIMIT,
    RAW_LOG_MAX_SETTLED,
    RAW_LOG_OMITTED_MARKER,
    RAW_LOG_ROLE_LIMIT,
    RawLogRetention,
    RawLogRetentionError,
    ensure_runtime_directory,
)

ROOT = Path(__file__).resolve().parent.parent
API = 'http://127.0.0.1:8787'
SESSION = secrets.token_urlsafe(32)
STARTUP_TIMEOUT = 30
SHUTDOWN_TIMEOUT = 90
requested_exit = False
capture = None
controller_output = False
lifecycle_order = LauncherLifecycleOrder()

# Closed vocabulary: diagnostics never serialize exceptions, requests or content.
CAPTURE_EVENTS = frozenset('''capture_start capture_end trace_limit
launcher_start launcher_lock_acquire_begin launcher_lock_acquired port_checks_begin port_checks_end
api_process_spawn_begin api_process_start ui_process_spawn_begin ui_process_start
api_endpoint_available ui_endpoint_available browser_open_failed browser_open_issued
browser_open_returned browser_open_return_unknown lifecycle_starting main_assistant_hot
ready_gate_passed ready_gate_not_reached_before_shutdown readiness_start check_begin check_end
readiness_timeout readiness_cancelled readiness_success child_exit launcher_error launcher_refused
cleanup_begin cleanup_end shutdown_timeout owned_terminate_begin owned_terminate_end
stale_run_heal_refused stale_run_heal_cap_reached'''.split())  # N14: REVIEW2 S1/S2 heal outcomes


class StartupCapture:
    """Opt-in, bounded metadata only. No stdout, credentials or environment dump."""
    MAX_EVENTS = 2048
    MAX_BYTES = 1024 * 1024

    def __init__(self, runtime):
        parent = runtime / 'startup-captures'
        parent.mkdir(mode=0o700, exist_ok=True)
        self.directory = Path(tempfile.mkdtemp(prefix='attempt-', dir=parent))
        self.path = self.directory / 'launcher.jsonl'
        self.started_ns = time.monotonic_ns()
        self.sequence = 0
        self.disabled = False
        self.lock = threading.Lock()
        self.event('capture_start')

    def event(self, event, **fields):
        with self.lock:
            self._event(event, **fields)

    def _event(self, event, **fields):
        if self.disabled or event not in CAPTURE_EVENTS:
            return
        try:
            values = {}
            for key, value in fields.items():
                if key == 'phase' and value in ('api', 'ui', 'launcher', 'cleanup'):
                    values[key] = value
                elif key == 'result' and value in ('ready', 'not_ready', 'error', 'cancelled', 'success', 'failure', 'refused', 'not_verified',
                                                    'already_signalled', 'still_stopping', 'starting', 'stopping'):  # N14: heal outcomes, fixed words
                    values[key] = value
                elif key in ('peer_pid', 'exit_code', 'started_mono_ns', 'deadline_mono_ns', 'check_index', 'duration_ms') and type(value) in (int, float) and math.isfinite(value):
                    values[key] = value
            limited = self.sequence >= self.MAX_EVENTS - 1
            now_ns = time.monotonic_ns()
            row = dict(schema=1, attempt=self.directory.name, role='launcher', pid=os.getpid(),
                       event='trace_limit' if limited else event, sequence=self.sequence,
                       wall_epoch_ns=time.time_ns(), clock_domain=f'python.monotonic:{os.getpid()}',
                       monotonic_ns=now_ns, elapsed_ms=(now_ns-self.started_ns)/1e6, **values)
            if event == 'capture_start':
                row['runtime_version'] = '.'.join(map(str, sys.version_info[:3]))
            data = (json.dumps(row, separators=(',', ':')) + '\n').encode()
            fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
            try:
                if os.fstat(fd).st_size + len(data) > self.MAX_BYTES:
                    raise OSError('capture limit')
                if os.write(fd, data) != len(data):
                    raise OSError('partial capture write')
            finally:
                os.close(fd)
            self.sequence += 1
            self.disabled = limited
        except (OSError, ValueError, TypeError, OverflowError):
            self.disabled = True
            log('Startup capture incomplete: trace write unavailable.', flush=True)


def capture_event(event, **fields):
    if capture is not None:
        capture.event(event, **fields)


def log(*args, **kwargs):
    # Closing Terminal can make stdout unavailable; cleanup must still run.
    try:
        print(*args, **dict(kwargs, **({'file': sys.stderr} if controller_output else {})))
    except OSError:
        pass


def mark(runtime, label, **fields):
    """Legacy wall-clock marker, plus opt-in process-local monotonic capture."""
    if label.startswith('browser_open_returned:'):
        try:
            capture_event('browser_open_returned', exit_code=int(label.split(':')[1]))
        except ValueError:
            pass
    else:
        capture_event(label, **fields)
    try:
        with (runtime / 'startup-timing.log').open('a') as trace:
            trace.write(f'{time.time():.3f} {label}\n')
    except OSError:
        pass


def on_signal(_signum, _frame):
    global requested_exit
    requested_exit = True


def request(path, method='GET', *, timeout=1, limit=None, body=None):
    try:
        headers = {'X-ZeroOS-Session': SESSION}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        request = urllib.request.Request(API + path, method=method, headers=headers,
                                         data=None if body is None else json.dumps(body).encode())
        with urllib.request.urlopen(request, timeout=timeout) as response:
            if limit is None:
                return json.load(response)
            data = response.read(limit + 1)
            return json.loads(data) if len(data) <= limit else {}
    except (OSError, ValueError):
        return {}


def owned_api(*, timeout=None):
    health = request('/health') if timeout is None else request('/health', timeout=timeout, limit=65536)
    return (
        isinstance(health, dict)
        and health.get('ok') is True
        and health.get('service') == 'zeroos-supervisor-api'
        and health.get('launcherSessionValid') is True
    )


def identity_explicitly_disabled():
    """Only the existing guarded metadata response permits legacy host Start.

    Refusal, unavailable Identity and transport errors never imply disabled.
    This is command selection, not authentication or permission.
    """
    result = request('/identity/context', timeout=3, limit=65536)
    data = result.get('data') if isinstance(result, dict) else None
    return (isinstance(result, dict) and result.get('ok') is True and isinstance(data, dict)
            and data.get('status') == 'unavailable' and data.get('state') == 'disabled')


def owned_lifecycle_summary():
    """Reuse the existing public projection; never fabricate detailed Admin facts."""
    health = request('/health', timeout=1, limit=65536)
    if (isinstance(health, dict) and health.get('ok') is True
            and health.get('service') == 'zeroos-supervisor-api'
            and health.get('launcherSessionValid') is True
            and health.get('lifecycle') in ('off', 'starting', 'ready', 'active',
                                           'stopping', 'startup_failed', 'recovery')):
        return {'lifecycle': health['lifecycle'], 'shutdownComplete': health['lifecycle'] == 'off' and health.get('shutdownComplete') is True}
    return {}


def poll_owned_lifecycle(*, browser_start, bounded):
    # The public summary already validates the owned API identity. Fetch it
    # once; never replace a fresh authority check with cross-poll cached state.
    if browser_start:
        return owned_lifecycle_summary()
    if not owned_api():
        return {}
    return request('/lifecycle/status', limit=65536) if bounded else request('/lifecycle/status')


def start_zeroos_once():
    """Explicit controller intent only, after readiness; Supervisor owns the transition."""
    if not owned_api(timeout=3):
        raise RuntimeError('Supervisor Start refused: owned API identity is not verified. No Start was sent.')
    with lifecycle_order.lock:
        # Health validation may have overlapped an accepted private Shutdown.
        # Keep this guard through the bounded POST response so a later Shutdown
        # delivers its stop after the irreversible Start, never before it.
        if requested_exit or lifecycle_order.shutdown_committed:
            return None
        result = request('/lifecycle/start', 'POST', timeout=3, limit=65536)
        lifecycle = result.get('lifecycle') if isinstance(result, dict) else None
        if lifecycle not in ('starting', 'ready', 'active'):
            raise RuntimeError('Supervisor Start outcome unavailable or refused. No automatic retry; inspect zeroOS status.')
        return lifecycle


def port_busy(port):
    with socket.socket() as sock:
        return sock.connect_ex(('127.0.0.1', port)) == 0


def owned_child_exited(children):
    # Same short-circuit polling order as the original any(...), with identity.
    for child in children:
        code = child.poll()
        if code is not None:
            capture_event('child_exit', peer_pid=child.pid, exit_code=code)
            return True
    return False


def wait_ready(check, children, deadline, timeout_message, runtime=None, label=None, raw_log_hint='See .zeroos-runtime logs.', startup=None):
    phase = 'api' if label == 'api_endpoint_available' else 'ui' if label == 'ui_endpoint_available' else 'launcher'
    check_index = 0
    while not requested_exit:
        if startup is not None:
            startup.drain()
        if owned_child_exited(children):
            raise RuntimeError(f'A launched process exited. {raw_log_hint}')
        if time.monotonic() >= deadline:
            capture_event('readiness_timeout', phase=phase)
            raise RuntimeError(timeout_message)
        check_index += 1
        capture_event('check_begin', phase=phase, check_index=check_index)
        check_started = time.monotonic_ns()
        try:
            ready = check()
        except Exception:
            capture_event('check_end', phase=phase, check_index=check_index, result='error',
                          duration_ms=(time.monotonic_ns()-check_started)/1e6)
            raise
        capture_event('check_end', phase=phase, check_index=check_index,
                      result='ready' if ready else 'not_ready', duration_ms=(time.monotonic_ns()-check_started)/1e6)
        if ready:
            if startup is not None:
                startup.endpoint(phase, True)
            if runtime and label:
                mark(runtime, label)
            return True
        time.sleep(.2)
    capture_event('readiness_cancelled', phase=phase, result='cancelled')
    return False


def handoff_browser_when_ready(children, runtime, raw_log_hint='See .zeroos-runtime logs.', startup=None, *, probe_factory=None, browser_handoff=True, profile="development", frontend=None):
    selected = launch_profile(profile)
    if startup is not None and startup.policy is not None:
        return handoff_with_progress(startup, runtime, probe_factory, browser_handoff=browser_handoff, frontend=frontend)
    readiness_started = time.monotonic()
    api_deadline = readiness_started + STARTUP_TIMEOUT
    ui_deadline = readiness_started + STARTUP_TIMEOUT
    capture_event('readiness_start', started_mono_ns=int(readiness_started * 1e9), deadline_mono_ns=int(api_deadline * 1e9))
    if not wait_ready(
        owned_api,
        children,
        api_deadline,
        f'Owned API readiness timed out. {raw_log_hint}',
        runtime,
        'api_endpoint_available',
        raw_log_hint,
        startup,
    ):
        return False
    if "ui" in selected.roles and not wait_ready(
        (lambda **kw: frontend_ready(frontend, **kw)) if selected.name == "packaged-desktop" else ui_ready,
        children,
        ui_deadline,
        f'UI readiness timed out. {raw_log_hint}',
        runtime,
        'ui_endpoint_available',
        raw_log_hint,
        startup,
    ):
        return False
    if startup is not None:
        startup.complete()
    if "ui" in selected.roles:
        open_browser(runtime, enabled=browser_handoff)
    capture_event('readiness_success', result='success')
    return True


class EndpointProbe:
    """At most one outstanding request per role; workers never change startup state."""
    def __init__(self, check, timeout):
        self.done = threading.Event()
        self.ready = False

        def run():
            try:
                self.ready = check(timeout=timeout) is True
            except Exception:
                self.ready = False
            finally:
                self.done.set()

        threading.Thread(target=run, name='zeroos-startup-endpoint', daemon=True).start()


def handoff_with_progress(startup, runtime, probe_factory=None, *, browser_handoff=True, frontend=None):
    """Qualified-policy path. Only the launcher thread may accept readiness/handoff."""
    if not startup.guard():
        return False
    if set(startup.channels) != set(startup.profile.roles):
        startup.fail('SPAWN_ERROR')
    probe_factory = probe_factory or EndpointProbe
    probes = {}
    checks = {'api': owned_api}
    if 'ui' in startup.profile.roles:
        checks['ui'] = (lambda **kw: frontend_ready(frontend, **kw)) if startup.profile.name == 'packaged-desktop' else ui_ready
    final = False
    final_ready = set()
    while True:
        if requested_exit:
            startup.latch('CANCELLED')
            return False
        startup.drain()
        for role, check in checks.items():
            startup.guard()
            if (final and role in final_ready) or (not final and startup.channels[role].phase == 'ENDPOINT_READY'):
                continue
            probe = probes.get(role)
            if probe is None:
                probes[role] = probe_factory(check, min(1, startup.remaining()))
                probe = probes[role]
            if not probe.done.is_set():
                continue
            del probes[role]
            # Requests may complete after a deadline or child exit; never backdate success.
            if requested_exit:
                startup.latch('CANCELLED')
                return False
            startup.guard()
            if final:
                if not probe.ready:
                    startup.fail('ENDPOINT_RECHECK_FAILED', role)
                final_ready.add(role)
            else:
                startup.endpoint(role, probe.ready)
                if probe.ready:
                    mark(runtime, f'{role}_endpoint_available')
        if final and final_ready == set(startup.profile.roles):
            if requested_exit:
                startup.latch('CANCELLED')
                return False
            startup.guard()
            if startup.complete():
                if "ui" in startup.profile.roles:
                    open_browser(runtime, enabled=browser_handoff)
                capture_event('readiness_success', result='success')
                return True
        if not final and all(c.phase == 'ENDPOINT_READY' for c in startup.channels.values()):
            final = True
            continue
        time.sleep(min(.2, max(0, startup.remaining())))


def _open_legacy_browser_url(url):
    """Submit the private fragment to LaunchServices without a process argument."""
    from ctypes import CDLL, c_char_p, c_int32, c_long, c_uint32, c_void_p

    core = CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    services = CDLL('/System/Library/Frameworks/CoreServices.framework/CoreServices')
    create_url = core.CFURLCreateWithBytes
    create_url.argtypes = [c_void_p, c_char_p, c_long, c_uint32, c_void_p]
    create_url.restype = c_void_p
    release = core.CFRelease
    release.argtypes = [c_void_p]
    release.restype = None
    open_url = services.LSOpenCFURLRef
    open_url.argtypes = [c_void_p, c_void_p]
    open_url.restype = c_int32
    encoded = url.encode('utf-8')
    utf8 = 0x08000100  # kCFStringEncodingUTF8
    reference = create_url(None, encoded, len(encoded), utf8, None)
    if not reference:
        raise OSError('The browser URL could not be created.')
    try:
        return open_url(reference, None)
    finally:
        release(reference)


def open_browser(runtime, *, enabled=True):
    """Issue the browser request without making LaunchServices part of startup."""
    if not enabled:
        return  # Native host replaces only the presentation handoff.
    url = 'http://127.0.0.1:8080'
    if identity_explicitly_disabled():
        response = request('/session/entry', 'POST', timeout=3, limit=4096)
        entry = response.get('entry') if isinstance(response, dict) else None
        if not isinstance(entry, str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', entry):
            mark(runtime, 'browser_open_failed')
            return
        def record_legacy_handoff():
            try:
                code = _open_legacy_browser_url(url + '/#entry=' + entry + '&mode=legacy')
                mark(runtime, f'browser_open_returned:{code}')
            except (AttributeError, OSError):
                mark(runtime, 'browser_open_failed')

        mark(runtime, 'browser_open_issued')
        threading.Thread(target=record_legacy_handoff, name='zeroos-browser-open', daemon=True).start()
        return
    try:
        browser = subprocess.Popen(
            ['open', url],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except OSError:
        mark(runtime, 'browser_open_failed')
        return
    mark(runtime, 'browser_open_issued')

    def record_return():
        try:
            code = browser.wait()
            mark(runtime, f'browser_open_returned:{code}')
        except OSError:
            mark(runtime, 'browser_open_return_unknown')

    threading.Thread(target=record_return, name='zeroos-browser-open', daemon=True).start()


def ui_ready(*, timeout=None):
    try:
        for url, marker in [('http://127.0.0.1:8080', b'Private local AI'), ('http://127.0.0.1:8090/zer0.html', b'zer0-root')]:
            with urllib.request.urlopen(url, timeout=1 if timeout is None else timeout) as response:
                data = response.read(65537)
                if len(data) > 65536 or marker not in data:
                    return False
        return True
    except OSError:
        return False


# The bound configuration directory's lifecycle marker (restore_promotion.require_clean_off convention),
# set by main() from the Identity selection; the Admin status path is only a fallback.
session_marker_path = None


def sealed_session_marker(path):
    """Read-only proof that no OFF session or OFF mutation is admitted: the Supervisor's own
    session marker is sealed 'clean' (or absent: nothing was ever admitted in this root).
    Every admitted OFF management session and OFF data-root mutation marks it 'running' first."""
    path = str(path) if isinstance(path, Path) else path
    if not isinstance(path, str) or not path.startswith('/'):
        return False
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return True
    except OSError:
        return False
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return False
        data = os.read(fd, 65537)
    finally:
        os.close(fd)
    try:
        marker = json.loads(data) if len(data) <= 65536 else None
    except ValueError:
        return False
    return isinstance(marker, dict) and marker.get('schemaVersion') == 1 and marker.get('state') == 'clean'


def graceful_stop(api_child=None, *, deadline=None, stop_already_requested=False, stop_reply=None):
    """Clean only on positive proof. Lifecycle 'off' alone is not a completed stop: the Supervisor
    also reports 'off' during OFF maintenance (data-root transitions) and with an unsealed OFF
    management session. Proof is the owned /health shutdownComplete, or, for an OFF that one
    explicit stop request left unchanged, the Supervisor's sealed session marker."""
    deadline = time.monotonic() + SHUTDOWN_TIMEOUT if deadline is None else deadline
    sent = stop_already_requested
    off_stop = None  # the one stop request sent for an OFF that is not yet a completed stop
    while time.monotonic() < deadline:
        if api_child is not None and api_child.poll() is not None:
            api_child.wait()
            return False  # dead API is retired, never proof of a clean lifecycle seal
        if owned_api():
            status = request('/lifecycle/status')
            state = status.get('lifecycle')
            health = None
            if state is None:
                # Identity may refuse the detailed Admin read. This existing public
                # summary is usable only for the same positively owned API session.
                health = request('/health', limit=65536)
                if health.get('service') == 'zeroos-supervisor-api' and health.get('launcherSessionValid') is True:
                    state = health.get('lifecycle')
            if state == 'off':
                if health is None:
                    health = request('/health', limit=65536)
                if (health.get('service') == 'zeroos-supervisor-api' and health.get('launcherSessionValid') is True
                        and health.get('lifecycle') == 'off' and health.get('shutdownComplete') is True):
                    return True
                if off_stop is None and stop_already_requested:
                    off_stop = {'lifecycle': stop_reply}  # the one stop was delivered by the controller intent
                if off_stop is None:
                    result = request('/lifecycle/stop', 'POST')
                    off_stop = result if isinstance(result, dict) else {}
                    sent = True
                elif (off_stop.get('ok') is not False and off_stop.get('lifecycle') == 'off'
                        and sealed_session_marker(session_marker_path or status.get('sessionMarkerPath'))):
                    # That stop found nothing to seal and no OFF session or OFF mutation is admitted.
                    return True
            elif not sent and state in ('starting', 'ready', 'active', 'recovery', 'startup_failed'):
                result = request('/lifecycle/stop', 'POST')
                sent = result.get('lifecycle') in ('stopping', 'off')
        # Unknown status, recovery and an unproven OFF are never treated as verified OFF.
        time.sleep(.2)
    log('Shutdown timeout: OFF was not verified; next start may require Recovery.', flush=True)
    capture_event('shutdown_timeout', result='not_verified')
    return False


def terminate_groups(children):
    # Each group was created by start_new_session; no port/name/global process kills.
    for child in children:
        capture_event('owned_terminate_begin', peer_pid=child.pid)
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if all(child.poll() is not None for child in children):
            break
        time.sleep(.1)
    for child in children:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        child.wait()
        capture_event('owned_terminate_end', peer_pid=child.pid, exit_code=child.returncode)


def cleanup_owned_processes(children, *, deadline=None, stop_already_requested=False, stop_reply=None, runtime=None):
    capture_event('cleanup_begin')
    runtime = SIGNAL_RECORD_RUNTIME if runtime is None else runtime
    lifecycle_off = graceful_stop(children[0] if children else None,
                                 **({} if deadline is None else {'deadline': deadline}),
                                 **({'stop_already_requested': True, 'stop_reply': stop_reply} if stop_already_requested else {}))
    try:
        if children:
            note_api_signalled(runtime, children[0].pid)  # REVIEW2 S2: children[0] is the 'api' child
        terminate_groups(children[::-1])
    except Exception as exc:
        log(f'Launcher-owned process cleanup failed: {exc}', flush=True)
        capture_event('cleanup_end', result='failure')
        return False
    if runtime is not None:
        (runtime / HEAL_RECORD).unlink(missing_ok=True)  # every owned group was SIGKILLed and reaped
    if lifecycle_off:
        log('Verified lifecycle OFF and launcher-owned process cleanup.', flush=True)
    capture_event('cleanup_end', result='success' if lifecycle_off else 'not_verified')
    return lifecycle_off


class PackagedHelpersDamaged(RuntimeError):
    """A required helper or its release inventory failed verification before spawn."""


def pinned_release_rows(release, inventory_pin):
    from qualification import real
    from installer_runtime_package import MAX_INVENTORY
    from zeroos_doctor import proof_rows

    inventory = real(release.parent / (release.name + '.inventory.json'), os.getuid(), 'file')
    with inventory.open('rb') as stream:
        raw = stream.read(MAX_INVENTORY + 1)
    if len(raw) > MAX_INVENTORY or hashlib.sha256(raw).hexdigest() != inventory_pin:
        raise ValueError('Inventory binding differs')
    return proof_rows(raw)


def packaged_tool_environment(runtime, node, inventory_pin):
    """Bind the three shipped executables to the inventory verified by the native controller."""
    from qualification import real

    release = runtime.parent
    uid = os.getuid()
    damaged = 'The zeroOS installation is damaged. Please reinstall zeroOS.'
    try:
        rows = pinned_release_rows(release, inventory_pin)
    except (OSError, ValueError, TypeError, KeyError) as error:
        raise PackagedHelpersDamaged(damaged) from error

    env = {}
    if rows.get('personal-access.json',{}).get('type')=='file':
        env['ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256'] = inventory_pin
    # The Controller authenticated this inventory. Bind oMLX's real executables
    # to these post-signing digests for every launch in this server session.
    base = 'runtime/python/Python.framework/Versions/3.12/'
    python_members = [base+name for name in ('bin/python3.12','Python','Resources/Python.app/Contents/MacOS/Python')]
    if all(rows.get(name,{}).get('type') == 'file' for name in python_members):
        env['ZEROOS_RELEASE_OMLX_PYTHON_PINS'] = ','.join(rows[name]['sha256'] for name in python_members)
    # This is optional on older releases. A proof of absence never grants model approval.
    member = 'shared/first-run-model-variants.json'
    if member in rows:
        try:
            row = rows[member]
            catalog = real(release/member, uid, 'file')
            with catalog.open('rb') as stream:
                info = os.fstat(stream.fileno())
                if (row['type'] != 'file' or info.st_nlink != 1 or info.st_uid != uid
                        or stat.S_IMODE(info.st_mode) != row['mode'] or info.st_size != row['bytes']
                        or not 0 < info.st_size <= 32768):
                    raise ValueError('Model-variant inventory differs.')
                contents = stream.read(info.st_size+1)
                model_pin = hashlib.sha256(contents).hexdigest()
                if (len(contents) == info.st_size and model_pin == row['sha256']
                        and os.path.samestat(catalog.lstat(), info) and os.fstat(stream.fileno()).st_ctime_ns == info.st_ctime_ns):
                    env['ZEROOS_RELEASE_MODEL_VARIANTS_SHA256'] = model_pin
                    env['ZEROOS_RELEASE_MODEL_VARIANTS_BYTES'] = base64.b64encode(contents).decode('ascii')
        except (OSError, ValueError, TypeError, KeyError):
            pass
    roles = [('coding-recovery-observer', 'RECOVERY_OBSERVER'),
             ('coding-build-gate', 'BUILD_GATE'), ('zeroos-volume-identity', 'VOLUME_IDENTITY')]
    for prefix, role in roles:
        try:
            [name] = [path for path in rows if re.fullmatch(r'\.zeroos-runtime/' + prefix + '-[0-9a-f]{64}', path)]
            binary = real(release / name, uid, 'file')
            row = rows[name]
            with binary.open('rb') as stream:
                info = os.fstat(stream.fileno())
                if (row['type'] != 'file' or info.st_nlink != 1 or info.st_uid != uid
                        or stat.S_IMODE(info.st_mode) != row['mode'] or not info.st_mode & stat.S_IXUSR
                        or info.st_size != row['bytes'] or not 0 < info.st_size <= 4 * 1024 * 1024):
                    raise ValueError('Helper metadata differs')
                digest = hashlib.sha256(stream.read(info.st_size + 1)).hexdigest()
                if digest != row['sha256'] or not os.path.samestat(info, binary.lstat()):
                    raise ValueError('Helper binding differs')
            env['ZEROOS_' + role + '_PATH'] = str(binary)
            env['ZEROOS_' + role + '_SHA256'] = digest
            if role == 'BUILD_GATE':
                env['ZEROOS_BUILD_NODE_PATH'] = str(Path(node).resolve())
        except (OSError, ValueError, KeyError, TypeError) as error:
            if role == 'RECOVERY_OBSERVER':
                raise PackagedHelpersDamaged(damaged) from error
            feature = 'Build RUN' if role == 'BUILD_GATE' else 'Restart-stable folder identity'
            log(f'{feature} unavailable. Reinstall zeroOS to restore this helper.', flush=True)
    return env


def fixed_recovery_observer(runtime):
    """Build only the local trusted source, bind bytes before control-plane READY."""
    source = ROOT / 'server/native/coding-check-helper.c'
    source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
    binary = runtime / ('coding-recovery-observer-' + source_hash)
    if not binary.exists():
        fd, temporary = tempfile.mkstemp(prefix='observer-build-', dir=runtime)
        os.close(fd)
        subprocess.run(['/usr/bin/clang', '-Wall', '-Wextra', '-Werror', '-O2', str(source), '-o', temporary], check=True)
        if hashlib.sha256(source.read_bytes()).hexdigest() != source_hash:
            raise RuntimeError('Trusted observer source changed during build')
        os.chmod(temporary, 0o700)
        os.rename(temporary, binary)
    info = binary.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or binary.resolve() != binary or not info.st_mode & 0o111:
        raise RuntimeError('Trusted observer binary is unsafe')
    return str(binary), hashlib.sha256(binary.read_bytes()).hexdigest()


def build_run_environment(runtime, node):
    """Bind the trusted Build RUN gate and Node image, or omit them.

    Same build-and-bind pattern as the recovery observer. Any failure leaves
    RUN unavailable to the Supervisor; it never blocks launch or substitutes
    an unsandboxed path.
    """
    try:
        source = ROOT / 'server/native/coding-djob-gate.c'
        source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
        binary = runtime / ('coding-build-gate-' + source_hash)
        if not binary.exists():
            fd, temporary = tempfile.mkstemp(prefix='gate-build-', dir=runtime)
            os.close(fd)
            subprocess.run(['/usr/bin/clang', '-Wall', '-Wextra', '-Werror', '-O2', str(source), '-o', temporary], check=True)
            if hashlib.sha256(source.read_bytes()).hexdigest() != source_hash:
                raise RuntimeError('Trusted gate source changed during build')
            os.chmod(temporary, 0o700)
            os.rename(temporary, binary)
        info = binary.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or binary.resolve() != binary or not info.st_mode & 0o111:
            raise RuntimeError('Trusted gate binary is unsafe')
        return {'ZEROOS_BUILD_GATE_PATH': str(binary),
                'ZEROOS_BUILD_GATE_SHA256': hashlib.sha256(binary.read_bytes()).hexdigest(),
                'ZEROOS_BUILD_NODE_PATH': str(Path(node).resolve())}
    except Exception as error:  # RUN stays unavailable; launch continues.
        log(f'Build RUN unavailable: {error}', flush=True)
        return {}


def volume_identity_environment(runtime):
    """Bind the read-only volume identity helper, or omit it.

    Same build-and-bind pattern as the Build RUN gate. Without it the Supervisor
    keeps boot-scoped (v1) folder identity and refuses restart-stable (v2)
    records; it never blocks launch or substitutes another identity source.
    """
    try:
        source = ROOT / 'server/native/zeroos-volume-identity.c'
        source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
        binary = runtime / ('zeroos-volume-identity-' + source_hash)
        if not binary.exists():
            fd, temporary = tempfile.mkstemp(prefix='volume-identity-build-', dir=runtime)
            os.close(fd)
            subprocess.run(['/usr/bin/clang', '-Wall', '-Wextra', '-Werror', '-O2', str(source), '-o', temporary], check=True)
            if hashlib.sha256(source.read_bytes()).hexdigest() != source_hash:
                raise RuntimeError('Volume identity source changed during build')
            os.chmod(temporary, 0o700)
            os.rename(temporary, binary)
        info = binary.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or binary.resolve() != binary or not info.st_mode & 0o111:
            raise RuntimeError('Volume identity binary is unsafe')
        return {'ZEROOS_VOLUME_IDENTITY_PATH': str(binary),
                'ZEROOS_VOLUME_IDENTITY_SHA256': hashlib.sha256(binary.read_bytes()).hexdigest()}
    except Exception as error:  # v2 identity stays unavailable; launch continues.
        log(f'Volume identity unavailable: {error}', flush=True)
        return {}


# 69169 N2: this build ships with phone-node cleanup ON. Set to False to ship it off; then the flag is never set.
P3_REMOVE_TAILNET_NODE_DEFAULT = True
P3_REMOVE_TAILNET_NODE_FLAG = 'ZEROOS_P3_REMOVE_TAILNET_NODE'
RELEASE_MLX_PYTHON = 'ZEROOS_RELEASE_MLX_PYTHON'


def server_only_environment(name, env):
    """Only this launch decides N2, and only for the zeroOS server ('api') child; no other child ever inherits it.
    REVIEW2 L4: the launcher session secret likewise reaches only the 'api' child, the one consumer that
    validates it (server/index.ts); the frontend never reads it."""
    env = dict(env)
    env.pop(P3_REMOVE_TAILNET_NODE_FLAG, None)
    if name != 'api':
        env.pop('ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256',None)
        env.pop(RELEASE_MLX_PYTHON, None)
        env.pop('ZEROOS_RELEASE_OMLX_PYTHON_PINS', None)
        env.pop('ZEROOS_RELEASE_MODEL_VARIANTS_SHA256', None)
        env.pop('ZEROOS_RELEASE_MODEL_VARIANTS_BYTES', None)
        env.pop('ZEROOS_LAUNCHER_SESSION', None)
    if name == 'api' and P3_REMOVE_TAILNET_NODE_DEFAULT:
        env[P3_REMOVE_TAILNET_NODE_FLAG] = '1'
    return env


def spawn_owned_service(args, env, descriptors=(), *, stdin=subprocess.DEVNULL,
                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=None):
    """Spawn an attributed service with no ambient descriptors and its own process group."""
    return subprocess.Popen(args, env=env, stdin=stdin, stdout=stdout, stderr=stderr, cwd=cwd,
                            start_new_session=True, close_fds=True, pass_fds=tuple(descriptors))


def launch_commands(root, node, profile="development", frontend=None):
    """Absolute release entries; UI imports Vite in this same Node process."""
    root = Path(root).resolve()
    common = [node, '--require', str(root / 'scripts/startup-preload.cjs')]
    entry = str(root / 'scripts/startup-entry.mjs')
    api = ('api', [*common, '--import', str(root / 'node_modules/tsx/dist/loader.mjs'), entry, 'api'])
    selected = launch_profile(profile)
    if selected.name == 'packaged-backend':
        return (api,)
    if selected.name == 'packaged-desktop':
        frontend = frontend or resolve_frontend(root)
        return (api, ('ui', [str(frontend['helper']), '--manifest', str(frontend['manifest']), '--digest', frontend['digest']]))
    return (api, ('ui', [*common, entry, 'ui', '--host', '127.0.0.1', '--port', '8080', '--strictPort']))


class LayerOneRefusal(Exception):
    pass


# B4c (b2), gate 2026-12-07 §5 (F2), a 205-A reader part: over the installer's pending.json only, the
# launcher refuses with its own exit code, which the app shows as its own message. It reads nothing else.
UPDATE_INTERRUPTED_EXIT = 22
# SW-2 (INSTALLER-MISSING-APPS-RECOVERY-01): pending.json also comes from an interrupted Install over missing
# apps, which no 205 installer can repair; the text names what is true for every pending.json cause.
# 206 (Owner L310): errors point to the FAQ on the zeroOS GitHub page. One place: add the FAQ address here once it
# is public (ControllerHost.swift repeats this text exactly; a test checks both).
SEE_FAQ = ' See the zeroOS FAQ on GitHub.'
UPDATE_INTERRUPTED = ('zeroOS cannot start because an installation or update did not finish. zeroOS cannot repair this yet. '
                      'Your data is safe.' + SEE_FAQ)


class InstallationCheckRequired(LayerOneRefusal):
    pass


class UpdateInterrupted(LayerOneRefusal):
    pass


LAUNCHER_OWNED = 'A launcher already owns this project. No processes changed.'
SUPPORT = 'Library/Application Support/zeroOS'


UNSAFE_LOCK = 'A zeroOS lock cannot be checked safely. No processes changed.'


def _open_lock(path):
    """Open (creating 0600, independent of the umask) one lock file without following a link. Refuse a non-regular,
    foreign-owned or hard-linked file. An own, regular, single-link lock that is group/world writable (e.g. 0664 from
    an older launch under umask 002) is repaired to 0600 on the opened descriptor instead of refused (C08 N1)."""
    try:
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    except OSError:
        raise LayerOneRefusal(UNSAFE_LOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
            raise LayerOneRefusal(UNSAFE_LOCK)
        if info.st_mode & 0o022:
            try:
                os.fchmod(fd, 0o600)
            except OSError:
                raise LayerOneRefusal(UNSAFE_LOCK)
    except BaseException:
        os.close(fd)
        raise
    return fd


def _hold_lock(stack, path, seen):
    """Open (see _open_lock) and flock one lock file without blocking."""
    fd = _open_lock(path)
    stack.callback(os.close, fd)
    info = os.fstat(fd)
    if (info.st_dev, info.st_ino) in seen:
        return  # The same lock file reached twice (e.g. this release): a second flock would refuse ourselves.
    seen.add((info.st_dev, info.st_ino))
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise LayerOneRefusal(LAUNCHER_OWNED)


def verify_preview_parent(controller):
    """Match the live native parent to the code directory of the verified sibling app."""
    from doctor_ready import process_identity
    from installed_controller_handoff import code_directory_hash
    from preview_identity import FIRST_USER, requirement

    executable = controller / 'Contents/MacOS/zeroOS'
    pid = os.getppid()
    live_parent = process_identity(pid)
    if live_parent['uid'] != os.getuid() or live_parent['executable'] != str(executable):
        raise ValueError('Start this preview using its own controller.')
    try:
        expected = f'({requirement(FIRST_USER.controller)}) and cdhash H"{code_directory_hash(executable)}"'
        subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '-R='+expected, str(pid)],
                       check=True, capture_output=True, stdin=subprocess.DEVNULL, timeout=15)
    except subprocess.SubprocessError as error:
        raise ValueError('The running preview controller signature could not be verified.') from error
    if os.getppid() != pid or process_identity(pid) != live_parent:
        raise ValueError('The preview controller changed during verification.')


def verify_first_user_pair(release, inventory_pin, selection):
    """The host receipt grants no interpreter to this signed, paired development controller."""
    import plistlib
    from preview_identity import FIRST_USER, verify_requirement
    from local_signing import verify_hardened
    from identity_selection import policy, bound_account
    from installer_runtime_contents import DESCRIPTOR, RUNTIME

    home = Path(selection['home'])
    workspace = home / FIRST_USER.namespace
    pair = release.parent.parent
    controller = pair / 'zeroOS.app'
    resources = controller / 'Contents' / 'Resources'
    if (selection.get('scope') != 'preview' or selection.get('namespace') != FIRST_USER.namespace
            or selection.get('workspaceParent') != str(workspace)
            or selection.get('root') != str(workspace/'data') or selection.get('configurationDirectory') != str(workspace/'.zeroos')
            or release.resolve(strict=True) != release or release.parent.name != 'releases'
            or (home/SUPPORT) in release.parents or Path('/Applications') in release.parents
            or controller.resolve(strict=True) != controller):
        raise ValueError('The first-user preview must use its own pair and workspace.')
    identity = policy(release)
    bound_account(identity)
    if any(selection.get(key) != value for key, value in identity.items()):
        raise ValueError('The selected preview account differs from its release.')

    # Read the expected binding before signature verification. Verify the signed controller and confirm
    # the same resource bytes are present after the check.
    info = plistlib.loads((controller/'Contents/Info.plist').read_bytes())
    binding_file = resources/'zeroos-controller.json'
    binding_raw = binding_file.read_bytes()
    binding = json.loads(binding_raw)
    if (info.get('CFBundleVersion') != FIRST_USER.build or info.get('ZeroOSPreviewIdentity') != FIRST_USER.marker
            or info.get('ZeroOSIdentity') != identity or binding.get('schema') != 3
            or binding.get('layout') != 'paired-sibling' or binding.get('releaseID') != release.name
            or binding.get('runtimeInventorySha256') != inventory_pin
            or binding.get('backendManifestSha256') != hashlib.sha256((release/'backend-release.json').read_bytes()).hexdigest()):
        raise ValueError('The first-user preview differs from the signed controller binding.')
    try:
        verify_requirement(controller, FIRST_USER.controller)
        verify_hardened(controller)
    except subprocess.CalledProcessError as error:
        raise ValueError('The preview controller signature could not be verified.') from error
    if (binding_raw != binding_file.read_bytes() or info != plistlib.loads((controller/'Contents/Info.plist').read_bytes())):
        raise ValueError('The signed preview binding changed during verification.')
    verify_preview_parent(controller)
    rows = pinned_release_rows(release, inventory_pin)
    if (any(name in (DESCRIPTOR, RUNTIME) or name.startswith(RUNTIME+'/') for name in rows)
            or any(os.path.lexists(release/name) for name in (DESCRIPTOR, RUNTIME))):
        raise ValueError('An installer-mapped runtime requires its own installed receipt.')


def hold_layer_one_locks(stack, *, home, configuration, own_lock, data=None, mapped_release=None,
                         first_user_selection=None, media_host=None):
    """Connection08 Layer 1 (C08-Q19/Q20): for the launcher's whole life hold the installation lock, the identity
    maintenance lock and every installed release's launcher lock, so installs, rollbacks, identity setup, restore
    promotion and a second launcher of another release are refused while zeroOS runs. Launcher only: no installer
    change and no descriptor is passed to the server (descriptors are non-inheritable). Non-blocking throughout."""
    own = os.fstat(own_lock.fileno())
    seen = {(own.st_dev, own.st_ino)}
    mapped_python = None
    support = Path(home) / SUPPORT if home else None
    if first_user_selection is not None:
        from qualification import real
        try:
            if support is None:
                raise ValueError('Missing host support directory.')
            real(support, os.getuid(), 'directory')
            directory = support.lstat()
            host_lock = support / 'installation.lock'
            _hold_lock(stack, host_lock, seen)
            lock_info = host_lock.lstat()
            if (not os.path.samestat(directory, support.lstat())
                    or (lock_info.st_dev, lock_info.st_ino) not in seen):
                raise ValueError('The host installation lock changed.')
        except (OSError, ValueError) as error:
            raise LayerOneRefusal(UNSAFE_LOCK) from error
    elif support is not None and support.is_dir() and not support.is_symlink():
        _hold_lock(stack, support / 'installation.lock', seen)
    if configuration:
        _hold_lock(stack, Path(configuration) / 'identity-maintenance.lock', seen)
    releases = support / 'releases' if support is not None else None
    if releases is not None and releases.is_dir() and not releases.is_symlink():
        for release in sorted(releases.iterdir()):
            if release.is_symlink() or not release.is_dir():
                continue
            runtime = release / '.zeroos-runtime'
            if runtime.is_symlink() or not runtime.is_dir():
                raise LayerOneRefusal(f'Release {release.name} lacks its runtime folder; no processes changed.')
            _hold_lock(stack, runtime / 'launcher.lock', seen)
    if support is not None:
        from installer_maintenance_engine import assert_no_cutover_marker
        from installer_transaction import assert_no_pending
        if os.path.lexists(support / 'installer-cutover' / 'pending.json'):
            raise UpdateInterrupted(UPDATE_INTERRUPTED)
        try:
            assert_no_cutover_marker(support / 'installer-cutover',Path(data) if data else None)
            update, superseded = None, []
            def observe_mapped(path, raw):
                nonlocal mapped_python
                from installer_mapped_fresh_launch import observe_committed, observe_superseded
                from installer_volume_identity import system_data_volume

                if mapped_python is not None or superseded:
                    raise ValueError('More than one mapped runtime was selected.')
                with system_data_volume() as volume:
                    release, inventory_pin = mapped_release
                    if update is not None:
                        # A committed apps-only Update selected this release (205 decision A1).
                        observe_superseded(path, raw, home=Path(home), release=release, fresh=update.fresh,
                                           volume=volume)
                        superseded.append(path)
                        return
                    from installer_mapped_fresh_launch import ApplicationsChanged, verify_replaced_parent
                    try:
                        mapped_python = observe_committed(path, raw, home=Path(home), release=release,
                                                          inventory_pin=inventory_pin, volume=volume)
                    except ApplicationsChanged as mismatch:
                        message = 'The apps in Applications need an installation check.'
                        if media_host is None or not data or not configuration:
                            raise InstallationCheckRequired(message) from mismatch
                        try:
                            mapped_python, media_host.media_workspace = verify_replaced_parent(
                                path, raw, home=Path(home), release=release, inventory_pin=inventory_pin,
                                data=Path(data), config=Path(configuration), volume=volume)
                        except (OSError, ValueError, KeyError, TypeError, RuntimeError,
                                subprocess.SubprocessError) as error:
                            raise InstallationCheckRequired(message) from error
                        return
                    if media_host is not None:
                        # Failure to prove media setup cannot close Chat, Coding or recovery.
                        from installer_mapped_fresh_launch import verified_media_selection
                        try:
                            media_host.media_workspace = verified_media_selection(
                                path, raw, home=Path(home), release=release, inventory_pin=inventory_pin,
                                data=Path(data), config=Path(configuration), volume=volume)
                        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
                            media_host.media_workspace = None

            history = support / 'installer-history'
            if first_user_selection is not None:
                from installer_fresh import FRESH_ATTEMPT, FRESH_INVENTORY_PARTIAL
                if any(os.path.lexists(support/name) for name in (FRESH_ATTEMPT, FRESH_INVENTORY_PARTIAL)):
                    raise ValueError('A Fresh installation is unfinished.')
                if mapped_release is None:
                    raise ValueError('The first-user preview needs its signed pair inventory.')
                verify_first_user_pair(*mapped_release, first_user_selection)
                assert_no_pending(history)
            elif mapped_release is None:
                def observe_unmapped(path, raw):
                    # INST-206: a mapped install's runtime is selected only with this release's pin, so a
                    # launch without one still refuses (as in 205), though the history reader now reads it.
                    raise ValueError('The mapped installation needs its release pin.')

                assert_no_pending(history, observe_mapped_launch=observe_unmapped)
            else:
                from installer_mapped_fresh_launch import observe_apps_update
                from installer_volume_identity import system_data_volume

                with system_data_volume() as volume:
                    update = observe_apps_update(home=Path(home), release=mapped_release[0],
                                                 inventory_pin=mapped_release[1], volume=volume)
                assert_no_pending(history, observe_mapped_launch=observe_mapped)
                if update is not None:
                    if len(superseded) != 1:
                        raise ValueError('The original installation receipt is missing.')
                    mapped_python = update.interpreter
                if mapped_python is None:
                    from installer_runtime_contents import DESCRIPTOR, RUNTIME

                    rows = pinned_release_rows(*mapped_release)
                    if any(name in (DESCRIPTOR, RUNTIME) or name.startswith(RUNTIME + '/') for name in rows):
                        raise ValueError('The mapped installation receipt is missing.')
        except (OSError, ValueError, TypeError, KeyError, RecursionError) as error:
            raise LayerOneRefusal('An unfinished installation needs recovery before zeroOS can start.') from error
    return len(seen) - 1, mapped_python


def layer_one_scope(selection):
    """Home and configuration directory the locks bind to; legacy-disabled has no configuration lock."""
    if selection.get('mode') == 'legacy-disabled':
        import pwd
        return pwd.getpwuid(os.getuid()).pw_dir, None
    return selection.get('home'), selection.get('configurationDirectory')


# REVIEW2 S1: only states that end on their own. 'recovery' does not; it takes the ordinary graceful signal stop,
# which the server's signal path runs from recovery and which keeps the recovery evidence (signalShutdown.ts).
HEAL_BUSY_STATES = ('starting', 'stopping')
# REVIEW2 S2: 'stopping' is already in its graceful stop, usually because the previous launcher sent the one SIGTERM
# the server handles (process.once); another would end it at once. It is never signalled, even past the cap.
HEAL_NEVER_SIGNAL_STATES = ('stopping',)
HEAL_REFUSAL_WINDOW = 120  # seconds of 'starting' refusals for one leftover API before it gets the graceful stop anyway
HEAL_RECORD = 'stale-heal.json'


HEAL_RECORD_MAX = 4096


def _heal_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _heal_record(runtime, api_pid):
    """This runtime's record of refusals and signals for one leftover API pid; anything unreadable starts afresh.

    REVIEW2 N13: only a regular file of at most HEAL_RECORD_MAX bytes is read; a symlink, FIFO, directory or
    device is never read or blocked on (O_NOFOLLOW | O_NONBLOCK, then fstat). Strict JSON only (no NaN or
    Infinity). Each field is checked on its own and a bad one counts as absent; nothing here can crash Start.
    It can never make a signal come sooner: a first refusal in the future counts as now (the window starts
    again), and a signal that was recorded stays recorded whatever its value. Our own records stay far below
    the size cap (lastState is cut to 64 characters).
    """
    fresh = {'apiPid': api_pid}
    try:
        fd = os.open(runtime / HEAL_RECORD, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        return fresh
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > HEAL_RECORD_MAX:
            return fresh
        data = os.read(fd, HEAL_RECORD_MAX + 1)
    except OSError:
        return fresh
    finally:
        os.close(fd)
    if len(data) > HEAL_RECORD_MAX:
        return fresh
    def _no_constant(name):
        raise ValueError(name)
    try:
        raw = json.loads(data.decode('utf-8'), parse_constant=_no_constant)
    except (ValueError, UnicodeDecodeError, RecursionError):
        return fresh
    if not isinstance(raw, dict) or type(raw.get('apiPid')) is not int or raw['apiPid'] != api_pid:
        return fresh
    now, record = time.time(), dict(fresh)
    if _heal_number(raw.get('firstRefusedAt')):
        record['firstRefusedAt'] = min(raw['firstRefusedAt'], now)
    if type(raw.get('refusals')) is int and raw['refusals'] >= 0:
        record['refusals'] = raw['refusals']
    if isinstance(raw.get('lastState'), str):
        record['lastState'] = raw['lastState'][:64]
    if _heal_number(raw.get('lastSeenAt')):
        record['lastSeenAt'] = raw['lastSeenAt']
    if raw.get('signalledAt') is not None:
        record['signalledAt'] = raw['signalledAt'] if _heal_number(raw['signalledAt']) else now
    if isinstance(raw.get('by'), str):
        record['by'] = raw['by'][:16]
    return record


def _write_heal_record(runtime, record):
    temporary = runtime / f'.{HEAL_RECORD}.{os.getpid()}.{secrets.token_hex(8)}'
    try:
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'w') as stream:
            json.dump(record, stream)
        os.replace(temporary, runtime / HEAL_RECORD)
    except OSError:
        temporary.unlink(missing_ok=True)


SIGNAL_RECORD_RUNTIME = None  # set by main() for its own cleanup; callers outside main() record nothing


def note_api_signalled(runtime, api_pid):
    """REVIEW2 S2: before this launcher sends the API its SIGTERM, record it, so a later Start that finds the API
    still answering (this launcher died before its SIGKILL) never sends a second one."""
    if runtime is not None and api_pid:
        _write_heal_record(runtime, {'apiPid': api_pid, 'signalledAt': time.time(), 'by': 'launcher'})


def heal_stale_run(runtime, *, alive=None, command_of=None, kill=os.kill, sleep=time.sleep, health=None):
    """Owner t519u: a previous run that died uncleanly cleans itself up on Start.

    Only processes recorded by this release's own pid files, whose launcher is gone
    and whose command line names this release root, are stopped. Returns their pids.

    REVIEW2 L1: the leftover API's public /health lifecycle is read first. While it is
    starting or stopping nothing is stopped and the run is reported. Otherwise
    SIGTERM asks it for its ordinary graceful stop; an API that still answers after the
    wait is never force-killed (its pid file is kept, so a later Start can heal again).

    REVIEW2 S1: refusals of 'starting' are capped. They are recorded per API pid in
    stale-heal.json, and once HEAL_REFUSAL_WINDOW has passed since the first one the API gets
    the graceful stop anyway (a first SIGTERM mid-start is the server's ordinary cooperative stop).
    The API is signalled at most once: its SIGTERM handler runs once (process.once), and a
    second SIGTERM would end it at once, mid-flush or mid-seal. So an API that was already
    signalled, by this healer or by the previous launcher (note_api_signalled), and still
    answers is reported, never signalled again.

    REVIEW2 S2: 'stopping' is never signalled, not even past the cap: it is already in its
    graceful stop, and on the usual stale-run path the previous launcher's SIGTERM started it.
    A handled SIGTERM normally shows as 'stopping' (supervisor.stop() sets it from starting,
    ready, active and recovery). It can also leave 'recovery' (or another state) behind: when
    stop() was a no-op during a root transition or a live recovery run, or when the stop
    itself failed and dirty retirement then failed too (process stays up, exitCode 1). Those
    cases are covered by the previous launcher's signalledAt record. A SIGTERM from outside
    zeroOS (someone's own kill) cannot be seen here; a still-answering API is never SIGKILLed.
    """
    def _health():
        reply = request('/health', limit=65536)
        if (isinstance(reply, dict) and reply.get('ok') is True and reply.get('service') == 'zeroos-supervisor-api'
                and isinstance(reply.get('lifecycle'), str)):
            return reply['lifecycle']
        return None
    health = health or _health
    def _alive(pid):
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
    def _command(pid):
        try:
            return subprocess.run(['/bin/ps', '-o', 'command=', '-p', str(pid)], capture_output=True, text=True, timeout=5).stdout
        except (OSError, subprocess.SubprocessError):
            return ''
    alive = alive or _alive
    command_of = command_of or _command
    def _pid(name):
        try:
            value = (runtime / (name + '.pid')).read_text().strip()
            return int(value) if value.isdigit() else None
        except OSError:
            return None
    launcher_pid = _pid('launcher')
    if launcher_pid is None or (launcher_pid != os.getpid() and alive(launcher_pid)):
        return []
    healed = []
    api_pid = _pid('api')
    api_owned = bool(api_pid and alive(api_pid) and str(ROOT) in command_of(api_pid))
    record = _heal_record(runtime, api_pid) if api_owned else None
    if api_owned:
        state = health()
        if state is not None:
            state = state[:64]  # REVIEW2 N13: bounded in the record and the log
        now = time.time()
        if state is not None and record.get('signalledAt') is not None:
            # Its one graceful stop was already requested and it still answers: never a second signal.
            record.update(lastState=state[:64], lastSeenAt=now); _write_heal_record(runtime, record)
            log(f'A previous zeroOS run was asked to shut down and is still {state}; it was not stopped again. '
                'Wait for it to finish, or restart this computer, then start again.', flush=True)
            capture_event('stale_run_heal_refused', result='already_signalled')
            return []
        if state in HEAL_BUSY_STATES:
            first = record.setdefault('firstRefusedAt', now)
            if state in HEAL_NEVER_SIGNAL_STATES or now - first < HEAL_REFUSAL_WINDOW:
                record.update(refusals=record.get('refusals', 0) + 1, lastState=state[:64], lastSeenAt=now)
                _write_heal_record(runtime, record)
                if now - first < HEAL_REFUSAL_WINDOW:
                    log(f'A previous zeroOS run is still {state}; it was not stopped. Wait for it to finish, then start again.', flush=True)
                else:
                    log(f'A previous zeroOS run has been {state} for a while; it was not stopped. '
                        'Wait for it to finish, or restart this computer, then start again.', flush=True)
                capture_event('stale_run_heal_refused', result=state)
                return []
            capture_event('stale_run_heal_cap_reached', result=state)  # its graceful stop follows
        record.update(lastState=state if state is None else state[:64], lastSeenAt=now)
    for name in ('api', 'ui'):
        pid = _pid(name)
        if pid and alive(pid) and str(ROOT) in command_of(pid):
            if pid == api_pid:
                record.update(signalledAt=time.time()); _write_heal_record(runtime, record)
            try:
                kill(pid, signal.SIGTERM)
                healed.append(pid)
            except OSError:
                pass
    for _ in range(50):
        if not any(alive(pid) for pid in healed):
            break
        sleep(.1)
    still_stopping = api_pid in healed and alive(api_pid) and health() is not None
    for pid in healed:
        if pid == api_pid and still_stopping:
            continue  # answering: its own graceful stop is running; never hard-kill it
        if alive(pid):
            try:
                kill(pid, signal.SIGKILL)
            except OSError:
                pass
    if still_stopping:
        log('A previous zeroOS run is still shutting down; it was not force-stopped. Wait for it to finish, then start again.', flush=True)
        capture_event('stale_run_heal_refused', result='still_stopping')
    for name in ('ui',) if still_stopping else ('launcher', 'api', 'ui'):
        (runtime / (name + '.pid')).unlink(missing_ok=True)
    if not still_stopping:
        (runtime / HEAL_RECORD).unlink(missing_ok=True)
    if healed and not still_stopping:  # REVIEW2 N10: one truthful line, not both
        log('Cleaned up an interrupted previous run.', flush=True)
    return healed


def heal_stale_run_under_lock(runtime):
    """REVIEW2 L1: the stale-run cleanup runs only while this launch holds the project's launcher.lock, so it can
    never act on the processes of a launcher that is starting or running. Busy or unsafe lock: no cleanup here;
    the ordinary lock acquisition below refuses as before. The cleanup itself is unchanged."""
    try:
        fd = _open_lock(runtime / 'launcher.lock')
    except LayerOneRefusal:
        return None
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return None
        return heal_stale_run(runtime)
    finally:
        os.close(fd)  # released before the ordinary acquisition; a later healer finds no stale launcher.pid


def main(*, startup_policy=None, browser_handoff=True, profile="development", start_zeroos=False, controller_intents=False, host_entry=False):
    from qualification import require_free_ports
    if profile == 'packaged-desktop':
        from pwd import getpwuid
        from installer_maintenance_engine import assert_no_cutover_marker
        if os.path.lexists(Path(getpwuid(os.getuid()).pw_dir)/SUPPORT/'installer-cutover'/'pending.json'):
            log(UPDATE_INTERRUPTED)
            return UPDATE_INTERRUPTED_EXIT
        try:
            assert_no_cutover_marker(Path(getpwuid(os.getuid()).pw_dir)/SUPPORT/'installer-cutover')
        except (OSError,ValueError):
            log('An unfinished installation needs recovery before zeroOS can start.')
            return 1
    runtime = ROOT / '.zeroos-runtime'
    phone_recovery = False
    if runtime.is_dir() and not runtime.is_symlink():
        stale = (runtime / 'launcher.pid').exists()
        heal_stale_run_under_lock(runtime)
        if stale and not (runtime / 'launcher.pid').exists():
            # A previous run that died before Shut down may have left the phone path up; remove only ours.
            phone_recovery = True
    from identity_selection import select
    selection = select(ROOT)
    from preview_identity import FIRST_USER
    first_user = selection.get('scope') == 'preview' and selection.get('namespace') == FIRST_USER.namespace
    if first_user and not host_entry:
        log('Start this preview using its own controller.')
        return 1
    if selection['mode'] != 'legacy-disabled':  # Before private lane, runtime writes or child startup.
        require_free_ports()
    global requested_exit, controller_output, session_marker_path
    controller_output = controller_intents
    intents = None
    host_lane = None
    if host_entry and (not controller_intents or profile != "packaged-desktop" or browser_handoff or not start_zeroos):
        raise ValueError("Native host entry requires the retained controller profile")
    startup_publisher = None
    selected = launch_profile(profile)
    if start_zeroos and selected.name != 'packaged-desktop':
        raise ValueError('One-shot zeroOS Start requires the packaged-desktop controller profile')
    if controller_intents:
        if selected.name != 'packaged-desktop' or browser_handoff or not start_zeroos:
            raise ValueError('Private intents require the owned native controller profile')
        def confirmed_exit():
            global requested_exit
            requested_exit = True
        if host_entry:
            from host_entry import HostLane
            host_lane = HostLane.from_controller(sys.stdin, defer=True)
            import atexit
            atexit.register(host_lane.close)
        startup_publisher = ControllerStartupPublisher.from_stderr()
        intents = ControllerIntents(request, owned_api, sys.stdin, sys.stdout, shutdown_requested=confirmed_exit, order=lifecycle_order, on_disconnect=host_lane.close_writer if host_lane else lambda: None)
    # UNARMED for ordinary CLI launches. Qualified policy may be supplied explicitly
    # by a future approved caller; environment variables cannot activate timing.
    global capture
    if startup_policy is not None and not isinstance(startup_policy, StartupPolicy):
        raise ValueError('Explicit StartupPolicy required; production timing remains unarmed')
    capture = None
    os.chdir(ROOT)
    runtime = ROOT / '.zeroos-runtime'
    try:
        ensure_runtime_directory(runtime)
    except RawLogRetentionError:
        log('Private runtime directory unavailable or unsafe. No processes changed.', flush=True)
        return 1
    if os.environ.get('ZEROOS_STARTUP_CAPTURE') == '1':
        try:
            capture = StartupCapture(runtime)
            log(f'Startup capture: {capture.directory}', flush=True)
        except OSError:
            log('Startup capture incomplete: attempt directory unavailable.', flush=True)
    mark(runtime, 'launcher_start')
    # Keep lock file in place: unlinking a flock file creates a second lock domain.
    import contextlib
    try:  # C08 N1: 0600 regardless of the umask, no link following; a writable own lock is repaired, not refused.
        lock_fd = _open_lock(runtime / 'launcher.lock')
    except LayerOneRefusal as error:
        capture_event('launcher_refused', result='refused')
        capture_event('capture_end', exit_code=1)
        log(str(error))
        return 1
    with os.fdopen(lock_fd, 'a') as lock, contextlib.ExitStack() as layer_one:
        mark(runtime, 'launcher_lock_acquire_begin')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            capture_event('launcher_refused', result='refused')
            capture_event('capture_end', exit_code=1)
            log('A launcher already owns this project. No processes changed.')
            return 1
        try:
            home, configuration = layer_one_scope(selection)
            session_marker_path = Path(configuration) / 'last-session.json' if configuration else None
            installed_pin = os.environ.get('ZEROOS_RELEASE_HELPER_INVENTORY_SHA256')
            mapped = ((ROOT, installed_pin) if selected.name == 'packaged-desktop' and installed_pin else None)
            preview_context = {'first_user_selection': selection} if first_user else {}
            if host_lane is not None and selection.get('scope') == 'production' and not first_user:
                preview_context['media_host'] = host_lane
            _, mapped_python = hold_layer_one_locks(layer_one, home=home, configuration=configuration,
                                                     own_lock=lock, data=selection.get('root'), mapped_release=mapped,
                                                     **preview_context)
            if selection.get('mode') == 'production-required':
                try:
                    if select(ROOT) != selection:
                        raise ValueError('Selected configuration or data folder changed.')
                except (OSError, ValueError, KeyError, TypeError) as error:
                    raise LayerOneRefusal(str(error)) from error
        except LayerOneRefusal as error:
            layer_one.close()
            code = 23 if isinstance(error, InstallationCheckRequired) else (
                UPDATE_INTERRUPTED_EXIT if isinstance(error, UpdateInterrupted) else 1)
            capture_event('launcher_refused', result='refused')
            capture_event('capture_end', exit_code=code)
            log(str(error))
            return code
        if phone_recovery:
            import phone_link
            phone_link.heal(log, selection=selection)
        mark(runtime, 'launcher_lock_acquired')
        mark(runtime, 'port_checks_begin')
        ports_in_use = any(port_busy(port) for port in selected.ports)
        mark(runtime, 'port_checks_end')
        if ports_in_use:
            capture_event('launcher_refused', result='refused')
            capture_event('capture_end', exit_code=1)
            log('API/UI port already occupied. Close the existing session first. No processes changed.')
            return 1
        try:
            node = resolve_owned_node(ROOT)
        except RuntimeProvisioningError as error:
            capture_event('launcher_refused', result='refused')
            capture_event('capture_end', exit_code=1)
            log(str(error))
            return 1
        if not (ROOT / 'node_modules/tsx/dist/loader.mjs').is_file():
            capture_event('launcher_refused', result='refused')
            capture_event('capture_end', exit_code=1)
            log('Release loader dependencies are missing. No packages installed.')
            return 1
        frontend = None
        if selected.name == "packaged-desktop":
            try:
                frontend = resolve_frontend(ROOT)
            except (ValueError, OSError) as error:
                log(str(error), flush=True)
                return 1
        try:
            raw_attempt = RawLogRetention(runtime).begin(profile=selected.name)
        except RawLogRetentionError:
            capture_event('launcher_refused', result='refused')
            capture_event('capture_end', exit_code=1)
            log('Private raw-log capacity or path safety check failed. No processes changed.', flush=True)
            return 1
        raw_log_hint = raw_attempt.diagnostic_hint()
        log(raw_log_hint, flush=True)
        children = []
        exit_code = 0
        handoff_completed = False
        browser_start = False
        spawn_failed = False
        cleanup_confirmed = None
        startup_failed = False
        phone_started = []
        startup = StartupProgress(raw_attempt.directory.name, SESSION, startup_policy, profile=selected.name)
        try:
            (runtime / 'launcher.pid').write_text(str(os.getpid()))
            env = dict(os.environ, ZEROOS_LAUNCHER_SESSION=SESSION)
            env.pop('ZEROOS_HOST_LANE_FD', None)
            env.pop('ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256',None)
            env.pop(RELEASE_MLX_PYTHON, None)
            inventory_pin = env.pop('ZEROOS_RELEASE_HELPER_INVENTORY_SHA256', None)
            env.pop('ZEROOS_RELEASE_OMLX_PYTHON_PINS', None)
            env.pop('ZEROOS_RELEASE_MODEL_VARIANTS_SHA256', None)
            env.pop('ZEROOS_RELEASE_MODEL_VARIANTS_BYTES', None)
            for key in ('ZEROOS_BUILD_GATE_PATH', 'ZEROOS_BUILD_GATE_SHA256', 'ZEROOS_BUILD_NODE_PATH',
                        'ZEROOS_VOLUME_IDENTITY_PATH', 'ZEROOS_VOLUME_IDENTITY_SHA256'):
                env.pop(key, None)
            if selected.name != 'development' or ROOT.parent.name == 'releases' or os.path.lexists(ROOT / 'backend-release.json'):
                env.update(packaged_tool_environment(runtime, node, inventory_pin))
                if mapped_python is not None:
                    env[RELEASE_MLX_PYTHON] = os.fspath(mapped_python)
            else:
                observer_path, observer_sha = fixed_recovery_observer(runtime)
                env.update(ZEROOS_RECOVERY_OBSERVER_PATH=observer_path, ZEROOS_RECOVERY_OBSERVER_SHA256=observer_sha)
                env.update(build_run_environment(runtime, node))
                env.update(volume_identity_environment(runtime))
            # Only this launch may supply capture identity to its children.
            for key in ('ZEROOS_STARTUP_CAPTURE', 'ZEROOS_STARTUP_ATTEMPT', 'ZEROOS_STARTUP_ROLE', 'ZEROOS_STARTUP_TRACE_PATH'):
                env.pop(key, None)
            lifecycle_marked = False
            model_hot_marked = False
            ready_marked = False
            shutdown_marked = False
            for name, args in launch_commands(ROOT, node, profile=selected.name, frontend=frontend):
                if requested_exit:
                    break
                channel = startup.start(name)
                mark(runtime, f'{name}_process_spawn_begin')
                child_env = dict(env, ZEROOS_STARTUP_TRACE_PATH=str(runtime / (name + '-startup.log')))
                child_env = channel.environment(child_env)
                child_env = server_only_environment(name, child_env)
                host_fds = ()
                if name == 'api' and host_lane is not None:
                    child_env = host_lane.environment(child_env)
                    host_fds = (host_lane.read_fd,)
                if capture is not None:
                    child_env.update(ZEROOS_STARTUP_CAPTURE='1', ZEROOS_STARTUP_ATTEMPT=capture.directory.name,
                                     ZEROOS_STARTUP_ROLE=name, ZEROOS_STARTUP_TRACE_PATH=str(capture.directory / (name + '.jsonl')))
                try:
                    child = spawn_owned_service(args, child_env, (channel.write_fd, *host_fds))
                    if name == 'api' and host_lane is not None:
                        host_lane.release_reader()
                except Exception:
                    spawn_failed = True
                    startup.latch('SPAWN_ERROR', name)
                    raise
                children.append(child)
                startup.attach(name, child)
                if child.stdout is None:
                    raise RuntimeError('Launched process output channel unavailable.')
                raw_attempt.start_collector(name, child.stdout)
                startup.guard()
                mark(runtime, f'{name}_process_start', peer_pid=child.pid)
                (runtime / (name + '.pid')).write_text(str(child.pid))
            # Browser handoff requires both endpoints from this launch attempt.
            # It remains independent of lifecycle, model loading and optional telemetry.
            if not requested_exit and handoff_browser_when_ready(children, runtime, raw_log_hint, startup, browser_handoff=browser_handoff, profile=selected.name, frontend=frontend):
                handoff_completed = True
                if host_entry:
                    import phone_link
                    phone_started = phone_link.up(log, selection=selection)
                # Native entry selects the existing signed browser Start unless
                # guarded Identity metadata explicitly confirms legacy disabled mode.
                browser_start = host_entry and not identity_explicitly_disabled()
                if browser_start:
                    log('Start belongs to trusted browser entry; no launcher Start sent.', flush=True)
                if start_zeroos and not requested_exit and not browser_start:
                    lifecycle = start_zeroos_once()
                    if lifecycle is not None:
                        log('Explicit zeroOS Start sent once; Supervisor reports ' + lifecycle + '.', flush=True)
                    else:
                        log('Explicit zeroOS Start cancelled by shutdown before delivery.', flush=True)
                log(('zeroOS Launcher v1.2 · Supervisor startup requested by its native controller.\n' if start_zeroos else 'zeroOS Launcher v1.2 · use Start zeroOS in the browser.\n') +
                      ('Confirmed browser Shutdown or native Shutdown closes this launcher session. Initial OFF alone is not a shutdown receipt. ' if browser_start else 'Shut down zeroOS will close this launcher session. ') +
                      'Ctrl+C requests graceful shutdown.', flush=True)
            while not requested_exit:
                if owned_child_exited(children):
                    raise RuntimeError(f'A launched process exited unexpectedly. {raw_log_hint}')
                state = poll_owned_lifecycle(browser_start=browser_start, bounded=bool(startup_publisher))
                if state:
                    if startup_publisher:
                        startup_publisher.publish(state)
                    lifecycle = state.get('lifecycle')
                    if lifecycle == 'starting' and not lifecycle_marked:
                        lifecycle_marked = True
                        mark(runtime, 'lifecycle_starting')
                    runtime_status = state.get('runtime') or {}
                    if runtime_status.get('loaded') is True and not model_hot_marked:
                        model_hot_marked = True
                        mark(runtime, 'main_assistant_hot')
                    if lifecycle in ('ready', 'active') and not ready_marked:
                        ready_marked = True
                        mark(runtime, 'ready_gate_passed')
                    if lifecycle == 'off' and (state.get('shutdownComplete') is True if browser_start else state.get('shutdownCompletedAt')) and not shutdown_marked:
                        shutdown_marked = True
                        mark(runtime, 'ready_gate_not_reached_before_shutdown')
                        log('Clean shutdown completed; closing launcher.', flush=True)
                        break
                elif startup_publisher:
                    startup_publisher.publish({})
                time.sleep(.3)
        except Exception as exc:
            startup_failed = not handoff_completed
            if isinstance(exc, StartupFailure):
                startup.latch(exc.reason, exc.role)
            else:
                startup.latch('STARTUP_ERROR')
            capture_event('launcher_error', result='error')
            log(str(exc), flush=True)
            exit_code = 21 if controller_intents and isinstance(exc, PackagedHelpersDamaged) else 1
        finally:
            if requested_exit and not handoff_completed:
                startup.latch('CANCELLED')
            startup.close()
            if children:
                log('Waiting for graceful zeroOS shutdown (up to 90 seconds)...', flush=True)
                global SIGNAL_RECORD_RUNTIME
                SIGNAL_RECORD_RUNTIME = runtime  # REVIEW2 S2: this launch records its SIGTERM to its own API
                try:
                    cleanup_confirmed = cleanup_owned_processes(children,
                        **({'deadline': intents.deadline, 'stop_already_requested': intents.stop_requested, 'stop_reply': intents.stop_reply} if intents is not None and intents.deadline is not None else {}))
                finally:
                    SIGNAL_RECORD_RUNTIME = None
                startup.cleanup_result = cleanup_confirmed
                if not cleanup_confirmed:
                    exit_code = 1
            if phone_started:
                import phone_link
                phone_link.down(phone_started, log)
            for name in ('launcher', *selected.roles):
                (runtime / (name + '.pid')).unlink(missing_ok=True)
            if spawn_failed:
                raw_outcome = 'spawn_failed'
            elif requested_exit and not handoff_completed:
                raw_outcome = 'aborted'
            elif exit_code == 0 and handoff_completed and cleanup_confirmed is not False:
                raw_outcome = 'success'
            else:
                raw_outcome = 'failed'
            raw_settlement = raw_attempt.settle(raw_outcome)
            log('Startup progress outcome: ' + json.dumps(startup.summary(), sort_keys=True), flush=True)
            if not raw_settlement.settled or not raw_settlement.capture_complete:
                log(f'Raw startup evidence incomplete. {raw_log_hint}', flush=True)
        log('Launcher exited. Window closure follows your Terminal profile.', flush=True)
        # Retained native controller only: failure remains nonzero, but its
        # pre-handoff attempt positively completed the existing cleanup contract.
        # Post-handoff phone retirement has no equivalent positive result yet.
        if (controller_intents and startup_failed and not handoff_completed
                and not spawn_failed and not requested_exit
                and cleanup_confirmed is True
                and raw_settlement.settled and raw_settlement.capture_complete):
            exit_code = 20
        capture_event('capture_end', exit_code=exit_code)
        return exit_code


def cli(argv=None):
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--no-browser', action='store_true', help='Keep existing service custody; native host supplies the UI window.')
    parser.add_argument('--profile', choices=('development', 'packaged-backend', 'packaged-desktop'), default='development')
    parser.add_argument('--start-zeroos', action='store_true', help='Explicit packaged-desktop controller intent: request Supervisor Start once after owned API readiness.')
    parser.add_argument('--controller-intents', action='store_true', help='Private inherited native-controller intent channel; no credentials cross it.')
    parser.add_argument('--host-entry', action='store_true', help='Bounded pre-intent native key handshake; no browser credentials.')
    args = parser.parse_args(argv)
    if args.host_entry and not args.controller_intents:
        parser.error('--host-entry requires --controller-intents')
    if args.controller_intents:
        if args.profile != 'packaged-desktop' or not args.no_browser or not args.start_zeroos:
            parser.error('--controller-intents requires packaged-desktop --no-browser --start-zeroos')
        return main(browser_handoff=False, profile=args.profile, start_zeroos=True, controller_intents=True, host_entry=args.host_entry)
    if args.start_zeroos:
        if args.profile != 'packaged-desktop':
            parser.error('--start-zeroos requires --profile packaged-desktop')
        return main(browser_handoff=not args.no_browser, profile=args.profile, start_zeroos=True)
    if args.profile == 'development':
        return main(browser_handoff=not args.no_browser)
    return main(browser_handoff=not args.no_browser, profile=args.profile)


if __name__ == '__main__':
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, on_signal)
    raise SystemExit(cli())
