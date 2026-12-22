"""Explicit macOS qualification. One private launchd label and test-signed child per run."""
import hashlib
import os
from pathlib import Path
import plistlib
import re
import secrets
import socket
import subprocess
import sys
import tempfile
from time import monotonic, sleep

import installer_maintenance_transport as maintenance
from installer_maintenance_gate import ClosedClientGate
from installer_maintenance_peer import peer_cdhash
from validation_network import deny_build_arguments, loopback_job_arguments


_TEST_FACTS = {'schema': 1, 'jobsStarted': False, 'phoneBuilt': False}
_TEST_DOOR = b'{"fixture":"launchd exact-data door stamp"}\n'
_CLANG = '#include <stdio.h>\nextern int Py_BytesMain(int,char **);\nint main(int n,char **a){return Py_BytesMain(n,a);}\n'
_RETRY = 15


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _run(args, *, required=True):
    result = subprocess.run(args, capture_output=True, timeout=30, stdin=subprocess.DEVNULL,
                            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})
    if required and result.returncode != 0:
        raise RuntimeError(result.stderr.decode('utf8', 'replace')[-2000:])
    return result


def _cdhash(executable):
    result = _run(['/usr/bin/codesign', '--display', '--verbose=4', '--arch', 'arm64', str(executable)])
    [digest] = [line[7:] for line in result.stderr.decode().splitlines() if line.startswith('CDHash=')]
    return digest


def _build(root):
    runtime = Path(sys.base_prefix)
    frameworks = runtime.parents[2]
    source = root/'fixture.c'
    source.write_text(_CLANG)
    binary = root/'MaintenanceFixture'
    _run(deny_build_arguments(['/usr/bin/clang', str(source), '-F', str(frameworks), '-framework', 'Python3',
                               '-Wl,-rpath,'+str(frameworks), '-o', str(binary)]))
    _run(deny_build_arguments(['/usr/bin/codesign', '--force', '--sign', '-', '--identifier',
                               'local.zeroos.maintenance-fixture', str(binary)]))
    return binary


def _wait_checked(probe):
    until = monotonic()+_RETRY
    while monotonic() < until:
        result = probe()
        if result is not None:
            return result
        sleep(.03)
    raise RuntimeError('The disposable launchd fixture did not reach its expected state.')


def _req(port, verb=b'POST'):
    with socket.create_connection(('127.0.0.1', port), timeout=1) as client:
        client.sendall(verb+b' /fixture HTTP/1.1\r\nHost: loopback\r\nUpgrade: websocket\r\n\r\n')
        answer = b''
        while len(answer) < 512:
            block = client.recv(512-len(answer))
            if not block:
                return answer
            answer += block
        raise RuntimeError('The closed gate returned more than its fixed response.')


def _stage(address, tx, ticket, target, engine_pid, engine_cdhash, stamp_sha):
    root = Path(address).parent
    with ClosedClientGate() as gate:
        # The engine treats this port as an untrusted hint and verifies the
        # gate before and after the authenticated stamp on the bound stage.
        (root/'client-port').write_text(str(gate.port))
        maintenance.serve_maintenance(
            address, tx, ticket, target, maintenance.inspect_process(int(engine_pid)),
            peer_cdhash(engine_cdhash), lambda: {**_TEST_FACTS, 'gateClosed': gate.closed, 'port': gate.port},
            lambda data: maintenance.persist_door_stamp(root, tx, data), gate.activate,
            door_sha256=stamp_sha, timeout=8)


def _pid(service):
    result = _run(['/bin/launchctl', 'print', service], required=False)
    matches = re.findall(r'^\s*pid = (\d+)$', result.stdout.decode(), re.M)
    if result.returncode != 0 or len(matches) != 1:
        return None
    return int(matches[0])


def _exact_listener(pid, port):
    # Parent sees a direct PID/port association independently of the stage hint.
    result = _run(['/usr/sbin/lsof','-nP','-a','-p',str(pid),'-i4TCP','-sTCP:LISTEN','-Fpn'], required=False)
    return result.returncode == 0 and [line for line in result.stdout.decode().splitlines() if not line.startswith('f')] == ['p'+str(pid), 'n127.0.0.1:'+str(port)]



def _tether(root, service, process, pipe, disarm):
    root = maintenance._root(root)
    prefix = 'gui/'+str(os.getuid())+'/local.zeroos.maintenance-fixture.'
    if (not service.startswith(prefix) or not re.fullmatch('[0-9a-f]{24}', service[len(prefix):])
            or not (root/'job.plist').is_file()
            or plistlib.loads((root/'job.plist').read_bytes()).get('Label') != service.split('/')[-1]):
        raise RuntimeError('Unknown launchd test service refused.')

    def retire_owned():
        status = _run(['/bin/launchctl', 'print', service], required=False)
        paths = re.findall(r'^\s*path = (.+)$', status.stdout.decode(), re.M)
        if status.returncode != 0 or paths != [str(root/'job.plist')]:
            return False
        current = _pid(service)
        if current is not None and current != process:
            return False
        _run(['/bin/launchctl', 'bootout', service])

        def group_empty():
            try:
                os.killpg(process, 0)
            except ProcessLookupError:
                return True
            return None

        return _wait_checked(group_empty) is True and _run(['/bin/launchctl', 'print', service], required=False).returncode != 0

    def recover():
        # Recovery's caller and production rollback are separate. This record
        # proves that a separate tether exercised the retirement boundary first.
        with (root/'tether-recovery-requested').open('xb') as receipt:
            receipt.write(b'retirement-confirmed\n')
            receipt.flush()
            os.fsync(receipt.fileno())

    maintenance.watch_tether(pipe, disarm, retire_owned, recover, deadline=monotonic()+12)


def _case(root, binary, *, lose_engine):
    root.mkdir(mode=0o700)
    (root/'data').mkdir(mode=0o700)
    label = 'local.zeroos.maintenance-fixture.'+secrets.token_hex(12)
    domain = 'gui/'+str(os.getuid())
    service = domain+'/'+label
    tx, ticket, target = secrets.token_hex(16), secrets.token_hex(16), 'f'*64
    installer = maintenance.inspect_process(os.getpid())
    active = False
    with maintenance.MaintenanceTransport(root, tx, ticket, target, timeout=10) as listener:
        definition = root/'job.plist'
        definition.write_bytes(plistlib.dumps({
            'Label': label, 'RunAtLoad': True, 'KeepAlive': False,
            'ProgramArguments': loopback_job_arguments([str(binary), '-B', str(Path(__file__).resolve()), '--stage',
                str(listener.path), tx, ticket, target, str(installer.pid), _cdhash(installer.executable), _digest(_TEST_DOOR)]),
            'WorkingDirectory': str(root),
            'EnvironmentVariables': {'PYTHONHOME': sys.base_prefix, 'PYTHONPATH': str(Path(__file__).resolve().parent)},
            'StandardErrorPath': str(root/'stage.err'),
        }))
        try:
            _run(['/bin/launchctl', 'bootstrap', domain, str(definition)])
            active = True
            pid = _wait_checked(lambda: _pid(service))
            def verified_process():
                try:
                    candidate = maintenance.inspect_process(pid)
                    return candidate if Path(candidate.executable) == binary else None
                except maintenance.ProofError:
                    return None
            peer = _wait_checked(verified_process)
            if peer.group != pid:
                raise RuntimeError('launchd did not place the expected test child in its own group.')
            _wait_checked(lambda: (root/'client-port').stat() if (root/'client-port').is_file() else None)
            port = int((root/'client-port').read_text())
            if not _exact_listener(pid, port) or _req(port) != ClosedClientGate._CLOSED:
                raise RuntimeError('The attested process did not own the fixed closed client address.')
            session = listener.accept(peer, peer_cdhash(_cdhash(binary)))
            attestation = session.challenge({**_TEST_FACTS, 'gateClosed': True, 'port': port})
            marker = root/'data'/('.zeroos-maintenance-door-'+tx)
            if marker.exists():
                raise RuntimeError('Door stamp appeared before approval.')
            if lose_engine:
                reader, writer = os.pipe()
                try:
                    tether = subprocess.Popen(
                        [sys.executable, '-B', str(Path(__file__).resolve()), '--tether', str(root), service,
                         str(pid), str(reader), secrets.token_hex(32)],
                        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                        start_new_session=True, pass_fds=(reader,))
                finally:
                    os.close(reader)
                    os.close(writer)  # Engine's only writer disappears.
                session.abort()
                try:
                    _, error = tether.communicate(timeout=18)
                except subprocess.TimeoutExpired:
                    tether.kill()
                    tether.wait()
                    raise RuntimeError('The disposable tether did not exit.')
                if tether.returncode != 0:
                    raise RuntimeError(error.decode('utf8', 'replace')[-1000:])
                active = False  # The independent tether booted out this exact job.
                if (marker.exists() or (root/'tether-recovery-requested').read_bytes() != b'retirement-confirmed\n'
                        or _run(['/bin/launchctl', 'print', service], required=False).returncode == 0):
                    raise RuntimeError('Owner loss did not prove safe launchd and group retirement.')
                print('PASS: independent tether proved launchd label and group retirement before requesting recovery, with no stamp.', flush=True)
            else:
                stamp = session.open(attestation, _TEST_DOOR)
                if stamp != _digest(_TEST_DOOR) or marker.read_bytes() != _TEST_DOOR or _req(port) != ClosedClientGate._OPEN:
                    raise RuntimeError('Open was not bound to the exact durable stamp.')
                session.close()
                _wait_checked(lambda: True if _pid(service) is None else None)
                print('PASS: exact signed launchd peer, independent fixed 503 listener, bound stamp, and retirement.', flush=True)
        finally:
            if active:
                _run(['/bin/launchctl', 'bootout', service])
                if _run(['/bin/launchctl', 'print', service], required=False).returncode == 0:
                    raise RuntimeError('Disposable launchd label remained registered.')


def main():
    if len(sys.argv) == 9 and sys.argv[1] == '--stage':
        try:
            _stage(*sys.argv[2:])
        except maintenance.ProofError:
            # Closed-stage exit on channel EOF/refusal. No restart policy exists
            # for the disposable service; the engine still confirms exact exit.
            raise SystemExit(0) from None
    elif len(sys.argv) == 7 and sys.argv[1] == '--tether':
        root, service, process, pipe, token = sys.argv[2:]
        _tether(Path(root), service, int(process), int(pipe), bytes.fromhex(token))
    elif sys.argv[1:] == ['--qualify-disposable-launchd'] and sys.platform == 'darwin' and os.getuid() != 0:
        # The helper lives in a private test workspace. Roots are siblings so
        # the Unix socket paths retain the kernel sockaddr_un bound.
        with tempfile.TemporaryDirectory(prefix='zeroos-maint-native-', dir='/private/tmp') as scratch:
            binary = _build(Path(scratch))
            for lose_engine in (False, True):
                suffix = secrets.token_hex(8)
                _case(Path('/private/tmp/zeroos-maintenance-test-'+suffix), binary, lose_engine=lose_engine)
    else:
        raise SystemExit('Run only the explicit disposable launchd qualification.')


if __name__ == '__main__':
    main()
