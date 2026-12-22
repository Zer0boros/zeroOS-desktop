"""Selected per-install private route. Start/Shutdown retains Owner t519u custody.

No discovery becomes authority: the stored binding must match this CLI's Self.
All system calls use the injected runner; absent/foreign/unknown state is refused.
"""
import hashlib
import json
import os
import re
import select
import stat
import subprocess
import sys
from pathlib import Path
from private_connection import configuration
from content_layout import regular

# 206 route 2 (S8-d): zeroOS's own name service runs as this launcher's child (scripts/zeroos_dns.py). The hand-made
# LaunchAgent of this label is never created or required; when it is loaded from its exact legacy path it is booted out
# (never deleted), as 205's Shut down did every time. Gate: docs/architecture-gates/2026-12-08-206-route2-name-service.md
LABEL = 'local.zeroos.private-dns'
SCRIPTS = Path(__file__).resolve().parent
RUNTIME = SCRIPTS.parent / '.zeroos-runtime'
STATUS_NAME = 'private-dns.json'
READY_SECONDS = 5
TAILSCALE = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
SERVE_OFF = ['serve', '--tcp', '443', 'off']


def _call(args, runner, capture=False):
    try:
        r = runner(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=15, env=dict(os.environ, TAILSCALE_BE_CLI='1'))
    except (OSError, subprocess.SubprocessError):
        return None, ''
    out = getattr(r, 'stdout', None) or b''
    return r.returncode, out.decode('utf-8', 'replace') if isinstance(out, bytes) else out


def _json(args, runner):
    rc, out = _call(args, runner, True)
    if rc != 0:
        return None
    try:
        return json.loads(out) if out.strip() else {}
    except ValueError:
        return None


def _file_identity(file):
    s = file.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or s.st_nlink != 1 or s.st_mode & 0o022 or not 0 < s.st_size <= 65536 or file.resolve() != file:
        raise ValueError('Private route configuration custody differs')
    data = regular(file, 65536)
    after = file.lstat()
    if (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
        raise ValueError('Private route configuration changed')
    return (s.st_dev, s.st_ino, hashlib.sha256(data).hexdigest())


def selected_route(selection):
    """Consume the existing launcher's immutable selection; never select a node here."""
    if not isinstance(selection, dict) or selection.get('mode') != 'production-required' or selection.get('scope') != 'production' or not selection.get('personalAccess') or selection.get('personalPreview'):
        return None
    home = Path(selection['home']); base = Path(selection['workspaceParent'])
    config = Path(selection['configurationDirectory']) / 'config.json'
    if base.parent != home or config.parent != base / '.zeroos':
        raise ValueError('Private route namespace differs')
    identity = _file_identity(config)
    if list(identity[:2]) != selection.get('configIdentity') or identity[2] != selection.get('configSha256'):
        raise ValueError('Private route selection changed')
    value = configuration(json.loads(regular(config, 65536)))
    if _file_identity(config) != identity:
        raise ValueError('Private route selection changed')
    profile = value.get('privateConnection')
    if not profile or profile['version'] != 2:
        return None
    return {'binding': dict(profile['routeBinding']), 'target': '127.0.0.1:' + str(profile['listenPort']),
            'legacy': str(home / 'Library/LaunchAgents' / (LABEL + '.plist')), 'selection': dict(selection)}


def tailnet_ready(route, runner=subprocess.run):
    status = _json([TAILSCALE, 'status', '--json'], runner)
    if not isinstance(status, dict) or status.get('BackendState') != 'Running':
        return False
    own, tailnet = status.get('Self'), status.get('CurrentTailnet')
    expected = route['binding']
    return isinstance(own, dict) and isinstance(tailnet, dict) and own.get('ID') == expected['nodeId'] \
        and tailnet.get('MagicDNSSuffix') == expected['tailnetDnsName'] \
        and isinstance(own.get('TailscaleIPs'), list) and expected['ipv4'] in own['TailscaleIPs']


def serve_443(route, runner=subprocess.run):
    status = _json([TAILSCALE, 'serve', 'status', '--json'], runner)
    if not isinstance(status, dict) or not isinstance(status.get('TCP', {}), dict):
        return 'unknown'
    funnel = status.get('AllowFunnel', {})
    if not isinstance(funnel, dict) or any(str(k).endswith(':443') and v is not False for k, v in funnel.items()):
        return 'other'
    tcp = status.get('TCP', {})
    if '443' not in tcp:
        return 'none'
    return 'ours' if tcp['443'] == {'TCPForward': route['target']} else 'other'


def _legacy(route, runner):
    rc, out = _call(['/bin/launchctl', 'print', f'gui/{os.getuid()}/{LABEL}'], runner, True)
    if rc == 113:
        return 'none'
    if rc != 0:
        return 'unknown'
    paths = re.findall(r'^\s*path = (.+)$', out, re.MULTILINE)
    return 'ours' if paths == [route['legacy']] else 'other'


def _retire_legacy(route, runner):
    """Boot out the hand-made agent only when loaded from its exact legacy path; a job of any other path stays."""
    if _legacy(route, runner) == 'ours':
        rc, _ = _call(['/bin/launchctl', 'bootout', f'gui/{os.getuid()}/{LABEL}'], runner)
        if rc != 0 or _legacy(route, runner) != 'none':
            raise ValueError('Legacy private DNS job retirement unconfirmed')


def status_path():
    return RUNTIME / STATUS_NAME


def _remove_status():
    try:
        status_path().unlink()
    except FileNotFoundError:
        pass


def start_dns(route):
    """Start the name service child; return (child, first line): 'ready', 'port-busy', or '' when it said nothing."""
    child = subprocess.Popen([sys.executable, '-I', '-B', str(SCRIPTS / 'zeroos_dns.py'), '--ipv4', route['binding']['ipv4'],
                              '--status', str(status_path()), '--parent', str(os.getpid())], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, close_fds=True)
    ready, _, _ = select.select([child.stdout], [], [], READY_SECONDS)
    line = child.stdout.readline(64).decode('ascii', 'replace').strip() if ready else ''
    return child, line


def stop_dns(child):
    """True only when the child is confirmed gone."""
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(3)
        except subprocess.TimeoutExpired:
            child.kill()
            try:
                child.wait(2)
            except subprocess.TimeoutExpired:
                return False
    if child.stdout:
        child.stdout.close()
    return child.poll() is not None


def _stop_parts(route, parts, runner, child=None):
    confirmed = True
    # The child first: a failing Tailscale observation below can never leave the name service running.
    if 'dns' in parts and child is not None:
        confirmed = stop_dns(child)
    if 'serve' in parts:
        state = serve_443(route, runner) if tailnet_ready(route, runner) else 'unknown'
        if state == 'ours':
            rc, _ = _call([TAILSCALE, *SERVE_OFF], runner)
            confirmed = rc == 0 and serve_443(route, runner) == 'none' and confirmed
        elif state != 'none':
            confirmed = False
    if 'legacy' in parts:
        try:
            _retire_legacy(route, runner)
        except ValueError:
            confirmed = False
    return confirmed


def up(log=print, runner=subprocess.run, *, selection=None):
    """Return in-memory custody, distinguishing created from intentional t519u reuse."""
    route = None; created = []; reused = []; child = None; busy = False
    try:
        route = selected_route(selection)
        if not route or not os.access(TAILSCALE, os.X_OK) or not tailnet_ready(route, runner):
            raise ValueError('Explicit selected private route unavailable')
        if serve_443(route, runner) not in ('none', 'ours'):
            raise ValueError('Private route resources are foreign or unknown')
        _retire_legacy(route, runner)
        _remove_status()
        # Provisional custody starts before the spawn: a failure can follow creation.
        created.append('dns')
        child, state = start_dns(route)
        if state == 'port-busy':
            busy = True
            log('[phone] name service port is busy; Network shows what to do', flush=True)
            raise ValueError('Private DNS port busy')
        if state != 'ready' or child.poll() is not None:
            raise ValueError('Private DNS ownership unconfirmed')
        # Re-read after the await/tool boundary; never overwrite a newly conflicting handler.
        if not tailnet_ready(route, runner) or selected_route(selection) != route:
            raise ValueError('Private route selection changed')
        current = serve_443(route, runner)
        if current == 'ours':
            reused.append('serve')
        elif current == 'none':
            created.append('serve')
            rc, _ = _call([TAILSCALE, 'serve', '--bg', '--tcp', '443', 'tcp://' + route['target']], runner)
            if rc != 0 or serve_443(route, runner) != 'ours':
                raise ValueError('Private route setup unconfirmed')
        else:
            raise ValueError('Private route setup failed')
        log('[phone] selected private route ready', flush=True)
        return {'route': route, 'created': created, 'reused': reused, 'child': child}
    except (OSError, ValueError, TypeError, KeyError):
        if route:
            try:
                if not _stop_parts(route, created, runner, child):
                    log('[phone] private route rollback unconfirmed', flush=True)
            except (OSError, ValueError, TypeError, KeyError):
                log('[phone] private route rollback unconfirmed', flush=True)
        # Only the busy-port status stays for the Network page (E-R3); any other failed start never reads as answering.
        if not busy and (child is None or child.poll() is not None):
            try:
                _remove_status()
            except OSError:
                pass
        log('[phone] selected private route unavailable; no foreign configuration changed', flush=True)
        return None


def down(receipt, log=print, runner=subprocess.run):
    if not receipt:
        return
    try:
        route = receipt['route']
        if selected_route(route['selection']) != route:
            raise ValueError('Private route selection changed')
        if not _stop_parts(route, receipt['created'] + receipt['reused'], runner, receipt.get('child')):
            raise ValueError('Private route retirement unconfirmed')
        _remove_status()
    except (OSError, ValueError, TypeError, KeyError):
        log('[phone] private route cleanup unconfirmed; changed resources preserved', flush=True)


def heal(log=print, runner=subprocess.run, *, selection=None):
    """Retire only exact selected leftovers; never infer a node from discovery."""
    try:
        route = selected_route(selection)
        if route and os.access(TAILSCALE, os.X_OK) and tailnet_ready(route, runner):
            down({'route': route, 'created': [], 'reused': ['legacy', 'serve']}, log, runner)
    except (OSError, ValueError, TypeError, KeyError):
        log('[phone] private route recovery unavailable; resources preserved', flush=True)
