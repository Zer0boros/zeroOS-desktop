"""READY observations against synthetic responses/processes only; never connect live."""
import ctypes
import hashlib
import http.client
import importlib
import io
import json
import os
from pathlib import Path
import subprocess
import socket
import sys
import tempfile
import time
import unittest
from unittest import mock

import zeroos_doctor

ROOT = Path(__file__).resolve().parents[1]
DIGEST = '717ce45d1e2e5f17de765ffdf7cb7a12a40dff4507a350e7684b0bbce2a95c1d'
UNSUPPORTED_LSOF_STDERR = (
    b'lsof: unsupported option: -D\n'
    b'lsof 4.91\n'
    b' latest revision: ftp://lsof.itap.purdue.edu/pub/tools/unix/lsof/\n'
    b' latest FAQ: ftp://lsof.itap.purdue.edu/pub/tools/unix/lsof/FAQ\n'
    b' latest man page: ftp://lsof.itap.purdue.edu/pub/tools/unix/lsof/lsof_man\n'
    b' usage: [-?abhlnNoOPRtUvVX] [+|-c c] [+|-d s] [+D D] [+|-f[cgG]]\n'
    b' [-F [f]] [-g [s]] [-i [i]] [+|-L [l]] [+|-M] [-o [o]] [-p s]\n'
    b' [+|-r [t]] [-s [p:s]] [-S [t]] [-T [t]] [-u s] [+|-w] [-x [fl]] [--] [names]\n'
    b'Use the ``-h\'\' option to get more help information.\n'
)
SUPPORTED_LSOF_STDERR = b'lsof version information: revision 4.91; configuration info: libproc-based\n'


class SocketFixture:
    def __init__(self, body, status=200):
        self.wire = b''
        self.response = ('HTTP/1.1 %d Fixture\r\nContent-Length: %d\r\nConnection: close\r\n\r\n' %
                         (status, len(body))).encode() + body
        self.incoming = io.BytesIO(self.response)
    def __enter__(self):
        return self
    def __exit__(self, *args):
        self.close()
    def recv(self, limit):
        return self.incoming.read(limit)
    def sendall(self, data):
        self.wire += data
    def makefile(self, *args):
        return io.BytesIO(self.response)
    def close(self):
        pass
    def settimeout(self, timeout):
        assert 0 < timeout <= 1


class ReadyTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue((ROOT / 'scripts/doctor_ready.py').is_file(), 'READY observations missing')
        self.ready = importlib.import_module('doctor_ready')
        temporary = tempfile.TemporaryDirectory(prefix='zeroos-ready-', dir='/private/tmp')
        self.addCleanup(temporary.cleanup)
        self.area = Path(temporary.name)
        self.home = self.area / 'home'
        self.home.mkdir()
        self.runtime = self.home / 'Library/Application Support/zeroOS/releases/zeroos-run56-20261010'
        self.runtime.mkdir(parents=True)
        self.executables = {'api': self.runtime / 'runtime/node/bin/node',
                            'ui': self.runtime / 'native/frontend/zeroos-frontend'}
        self.processes = {8787: dict(pid=101, uid=501, executable=str(self.executables['api']), started=[100, 1]),
                          8080: dict(pid=102, uid=501, executable=str(self.executables['ui']), started=[100, 2])}
        self.responses = {8787: dict(ok=True, service='zeroos-supervisor-api', launcherSessionValid=False, lifecycle='ready'),
                          8080: dict(service='zeroos-static-frontend', protocol=1, digest=DIGEST)}

    def inspect(self, **overrides):
        options = dict(home=self.home, uid=501, environment_home=str(self.home))
        options.update(overrides)
        sockets = []
        def connect(address, timeout):
            self.assertEqual(address[0], '127.0.0.1')
            self.assertLessEqual(timeout, 1)
            data = self.responses[address[1]]
            if isinstance(data, Exception):
                raise data
            socket = SocketFixture(json.dumps(data).encode())
            sockets.append(socket)
            return socket
        with mock.patch.object(self.ready, 'owned_executables', return_value=self.executables), \
             mock.patch.object(self.ready, 'observe_listener', side_effect=lambda port: self.processes[port]), \
             mock.patch.object(socket, 'create_connection', connect):
            result = self.ready.inspect_ready('installed', **options)
        return result, sockets

    def test_attributed_release_and_matching_digest_without_credentials(self):
        result, sockets = self.inspect()
        self.assertEqual(result['status'], 'PASS', result)
        self.assertEqual(result['scope'], 'ready-observation-only')
        self.assertEqual(result['checks']['api']['observedLifecycle'], 'ready')
        self.assertEqual(result['checks']['frontend']['observedDigest'], DIGEST)
        self.assertEqual(len(sockets), 2)
        for socket, path in zip(sockets, ('/health', '/__zeroos_frontend')):
            wire = socket.wire.decode().lower()
            self.assertTrue(wire.startswith('get ' + path + ' http/1.1\r\n'))
            self.assertNotIn('origin:', wire)
            self.assertNotIn('cookie:', wire)
            self.assertNotIn('session', wire)
            self.assertNotIn('authorization:', wire)

    def test_digest_and_service_mismatches_are_demonstrated_failures(self):
        self.responses[8080]['digest'] = '0' * 64
        result, _ = self.inspect()
        self.assertEqual(result['checks']['frontend']['code'], 'FRONTEND_DIGEST_MISMATCH')
        self.assertEqual(result['status'], 'FAIL')
        self.responses[8787]['service'] = 'foreign-api'
        result, _ = self.inspect()
        self.assertEqual(result['checks']['api']['code'], 'ENDPOINT_IDENTITY_MISMATCH')

    def test_foreign_process_even_with_perfect_response_never_passes(self):
        for change in ({'executable': '/foreign/node'}, {'uid': 502}):
            self.processes[8787].update(change)
            result, _ = self.inspect()
            self.assertEqual(result['checks']['api']['code'], 'PORT_HELD_BY_FOREIGN_PROCESS')
            self.assertEqual(result['checks']['api']['status'], 'FAIL')

    def test_unattributable_or_absent_listener_is_unknown(self):
        for code in ('LISTENER_ABSENT', 'PROCESS_UNATTRIBUTABLE', 'LISTENER_OBSERVATION_UNAVAILABLE', 'LISTENER_AMBIGUOUS'):
            with mock.patch.object(self.ready, 'observe_listener', side_effect=self.ready.ObservationError(code)), \
                 mock.patch.object(self.ready, 'owned_executables', return_value=self.executables), \
                 mock.patch.object(self.ready, 'read_endpoint', return_value=self.responses[8787]):
                result = self.ready.inspect_ready('installed', home=self.home, uid=501, environment_home=str(self.home))
            self.assertEqual(result['checks']['api']['status'], 'UNKNOWN', result)
            self.assertEqual(result['checks']['api']['code'], code)

    def test_unavailable_endpoint_or_timeout_is_unknown(self):
        for error, code in [(ConnectionRefusedError(), 'ENDPOINT_UNAVAILABLE'), (TimeoutError(), 'ENDPOINT_TIMEOUT')]:
            self.responses[8787] = error
            result, _ = self.inspect()
            self.assertEqual(result['checks']['api']['status'], 'UNKNOWN')
            self.assertEqual(result['checks']['api']['code'], code)

    def test_non_ready_lifecycle_is_reported_verbatim_without_health_inference(self):
        for lifecycle in ('off', 'starting', 'active', 'stopping', 'startup_failed', 'recovery'):
            self.responses[8787]['lifecycle'] = lifecycle
            result, _ = self.inspect()
            item = result['checks']['api']
            self.assertEqual(item['observedLifecycle'], lifecycle)
            self.assertEqual(item['code'], 'LIFECYCLE_NOT_READY')
            self.assertEqual(item['status'], 'UNKNOWN')
            self.assertNotIn('recoveryIntegrity', result)
            self.assertNotIn('modelReady', result)

    def test_process_change_during_http_is_unknown(self):
        before = self.processes[8787]
        after = {**before, 'started': [200, 1]}
        with mock.patch.object(self.ready, 'observe_listener', side_effect=[before, after]):
            result = self.ready.inspect_service('api', 8787, self.executables['api'], 501, DIGEST,
                                               request=lambda role, port: self.responses[8787])
        self.assertEqual(result['status'], 'UNKNOWN')
        self.assertEqual(result['code'], 'LISTENER_CHANGED_DURING_CHECK')

    def test_malformed_oversized_redirect_and_truncated_responses_are_unknown(self):
        cases = [(b'not json', 200, 'ENDPOINT_RESPONSE_INVALID'),
                 (b'{' + b' ' * 4096, 200, 'ENDPOINT_RESPONSE_OVERSIZED'),
                 (b'{}', 302, 'ENDPOINT_HTTP_STATUS')]
        for body, status, code in cases:
            socket = SocketFixture(body, status)
            with mock.patch.object(self.ready.socket, 'create_connection', return_value=socket):
                with self.assertRaises(self.ready.ObservationError) as caught:
                    self.ready.read_endpoint('ui', 8080)
            self.assertEqual(caught.exception.code, code)
            self.assertEqual(socket.wire.count(b'GET '), 1)
        for wire, code in [(b'HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{}', 'ENDPOINT_RESPONSE_INVALID'),
                           (b'HTTP/1.1 200 OK\r\nX-Large: ' + b'x' * 4096 + b'\r\n\r\n{}', 'ENDPOINT_RESPONSE_OVERSIZED')]:
            fixture = SocketFixture(b'{}')
            fixture.incoming = io.BytesIO(wire)
            with mock.patch.object(self.ready.socket, 'create_connection', return_value=fixture):
                with self.assertRaises(self.ready.ObservationError) as caught:
                    self.ready.read_endpoint('ui', 8080)
            self.assertEqual(caught.exception.code, code)
        self.responses[8787]['lifecycle'] = 42
        result, _ = self.inspect()
        self.assertEqual(result['checks']['api']['code'], 'ENDPOINT_RESPONSE_INVALID')

    def test_passive_listener_parser_and_kernel_observer_unavailability(self):
        command = subprocess.CompletedProcess([], 0, b'p101\nf12\nn127.0.0.1:8787\n', b'')
        with mock.patch.object(self.ready, 'lsof_device_cache_args', return_value=['-Di']), \
             mock.patch.object(self.ready.subprocess, 'run', return_value=command) as run, \
             mock.patch.object(self.ready, 'process_identity', return_value=self.processes[8787]):
            self.assertEqual(self.ready.observe_listener(8787), self.processes[8787])
        self.assertEqual(run.call_args.args[0], ['/usr/sbin/lsof', '-nP', '-Di', '-a', '-i4TCP:8787', '-sTCP:LISTEN', '-Fpn'])
        for output, error, code in [(b'', b'', 'LISTENER_ABSENT'),
                                    (b'p101\n', b'', 'LISTENER_ABSENT'),
                                    (b'p1\nn*:8787\np2\nn127.0.0.1:8787\n', b'', 'LISTENER_AMBIGUOUS'),
                                    (b'p101\nn127.0.0.1:8787\n', b'denied', 'LISTENER_OBSERVATION_UNAVAILABLE')]:
            command = subprocess.CompletedProcess([], 1 if not output else 0, output, error)
            with mock.patch.object(self.ready, 'lsof_device_cache_args', return_value=['-Di']), \
                 mock.patch.object(self.ready.subprocess, 'run', return_value=command):
                with self.assertRaises(self.ready.ObservationError) as caught:
                    self.ready.observe_listener(8787)
            self.assertEqual(caught.exception.code, code)
        with mock.patch.object(self.ready.ctypes, 'CDLL', side_effect=OSError('unavailable')):
            with self.assertRaises(self.ready.ObservationError) as caught:
                self.ready.process_identity(101)
        self.assertEqual(caught.exception.code, 'PROCESS_UNATTRIBUTABLE')

    def test_lsof_device_cache_capability_is_bounded_and_read_only(self):
        env = {'PATH': '/usr/bin:/usr/sbin:/bin:/sbin', 'LC_ALL': 'C'}
        self.assertEqual(len(UNSUPPORTED_LSOF_STDERR), 500)
        supported = subprocess.CompletedProcess([], 0, b'', SUPPORTED_LSOF_STDERR)
        unsupported = subprocess.CompletedProcess([], 1, b'', UNSUPPORTED_LSOF_STDERR)
        for response, expected in ((supported, ['-Di']), (unsupported, [])):
            with mock.patch.object(self.ready.subprocess, 'run', return_value=response) as run:
                self.assertEqual(self.ready.lsof_device_cache_args(), expected)
            self.assertEqual(run.call_args.args[0], ['/usr/sbin/lsof', '-Di', '-v'])
            self.assertEqual(run.call_args.kwargs,
                             dict(capture_output=True, timeout=1, check=False, env=env))

        malformed = subprocess.CompletedProcess([], 1, b'', b'lsof: permission denied\n')
        unrelated_first_line = subprocess.CompletedProcess(
            [], 1, b'', UNSUPPORTED_LSOF_STDERR.replace(b'unsupported option: -D', b'unsupported option: -X', 1))
        with mock.patch.object(self.ready.subprocess, 'run', return_value=malformed):
            with self.assertRaises(self.ready.ObservationError) as caught:
                self.ready.lsof_device_cache_args()
        self.assertEqual(caught.exception.code, 'LISTENER_OBSERVATION_UNAVAILABLE')
        with mock.patch.object(self.ready.subprocess, 'run', return_value=unrelated_first_line):
            with self.assertRaises(self.ready.ObservationError) as caught:
                self.ready.lsof_device_cache_args()
        self.assertEqual(caught.exception.code, 'LISTENER_OBSERVATION_UNAVAILABLE')
        with mock.patch.object(self.ready.subprocess, 'run', return_value=subprocess.CompletedProcess(
                [], 1, b'not empty', UNSUPPORTED_LSOF_STDERR)):
            with self.assertRaises(self.ready.ObservationError) as caught:
                self.ready.lsof_device_cache_args()
        self.assertEqual(caught.exception.code, 'LISTENER_OBSERVATION_UNAVAILABLE')
        oversized = subprocess.CompletedProcess([], 0, b'x' * 65537, b'')
        with mock.patch.object(self.ready.subprocess, 'run', return_value=oversized):
            with self.assertRaises(self.ready.ObservationError) as caught:
                self.ready.lsof_device_cache_args()
        self.assertEqual(caught.exception.code, 'LISTENER_OBSERVATION_UNAVAILABLE')
        with mock.patch.object(self.ready.subprocess, 'run', side_effect=subprocess.TimeoutExpired('lsof', 1)):
            with self.assertRaises(self.ready.ObservationError) as caught:
                self.ready.lsof_device_cache_args()
        self.assertEqual(caught.exception.code, 'LISTENER_OBSERVATION_UNAVAILABLE')

    def test_unsupported_di_probe_omits_flag_but_still_requires_attributed_listener(self):
        probe = subprocess.CompletedProcess([], 1, b'', UNSUPPORTED_LSOF_STDERR)
        listener = subprocess.CompletedProcess([], 0, b'p101\nn127.0.0.1:8787\n', b'')
        with mock.patch.object(self.ready.subprocess, 'run', side_effect=[probe, listener]) as run, \
             mock.patch.object(self.ready, 'process_identity', return_value=self.processes[8787]):
            self.assertEqual(self.ready.observe_listener(8787), self.processes[8787])
        self.assertEqual(run.call_args_list[0].args[0], ['/usr/sbin/lsof', '-Di', '-v'])
        self.assertEqual(run.call_args_list[1].args[0],
                         ['/usr/sbin/lsof', '-nP', '-a', '-i4TCP:8787', '-sTCP:LISTEN', '-Fpn'])

        absent = subprocess.CompletedProcess([], 1, b'', b'')
        with mock.patch.object(self.ready.subprocess, 'run', side_effect=[probe, absent]), \
             mock.patch.object(self.ready, 'process_identity', side_effect=AssertionError('must not attribute')):
            with self.assertRaises(self.ready.ObservationError) as caught:
                self.ready.observe_listener(8787)
        self.assertEqual(caught.exception.code, 'LISTENER_ABSENT')

    def test_kernel_metadata_adapter_uses_no_arguments_or_environment(self):
        def info(pid, flavor, arg, buffer, size):
            self.assertEqual((pid, flavor, arg), (101, 3, 0))
            value = ctypes.cast(buffer, ctypes.POINTER(self.ready.BSDInfo)).contents
            value.ids[3], value.ids[5] = 101, 501
            value.started[0], value.started[1] = 100, 1
            return size
        def path(pid, buffer, size):
            ctypes.memmove(buffer, b'/synthetic/node\0', 16)
            return 15
        library = mock.Mock(proc_pidinfo=mock.Mock(side_effect=info), proc_pidpath=mock.Mock(side_effect=path))
        with mock.patch.object(self.ready.ctypes, 'CDLL', return_value=library):
            result = self.ready.process_identity(101)
        self.assertEqual(result, dict(pid=101, uid=501, started=[100, 1], executable='/synthetic/node'))

    def test_wrong_home_or_release_identity_unavailable_does_not_probe(self):
        with mock.patch.object(self.ready, 'observe_listener', side_effect=AssertionError('unexpected probe')):
            result = self.ready.inspect_ready('installed', home=self.home, uid=501, environment_home='/wrong-home')
        self.assertEqual(result['status'], 'FAIL')
        self.assertEqual(result['checks']['account']['code'], 'HOME_MISMATCH')
        with mock.patch.object(self.ready, 'owned_executables', side_effect=FileNotFoundError()), \
             mock.patch.object(self.ready, 'observe_listener', side_effect=AssertionError('unexpected probe')):
            result = self.ready.inspect_ready('installed', home=self.home, uid=501, environment_home=str(self.home))
        self.assertEqual(result['status'], 'UNKNOWN')

    def test_ready_cli_is_exclusive_and_requires_explicit_profile(self):
        for args in (['--ready'], ['--profile', 'installed', '--ready', '--environment'],
                     ['--profile', 'installed', '--ready', '--include-inventory']):
            result = subprocess.run([sys.executable, '-E', '-s', '-B', str(ROOT / 'scripts/zeroos_doctor.py'), *args],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)

    def test_total_http_budget_expires_even_with_trickled_input(self):
        fixture = SocketFixture(json.dumps(self.responses[8080]).encode())
        clock = [0.0]
        def late_file(*args):
            clock[0] += 1.1
            return io.BytesIO(fixture.response)
        def late_recv(limit):
            clock[0] += 1.1
            return fixture.incoming.read(1)
        fixture.makefile, fixture.recv = late_file, late_recv
        with mock.patch.object(time, 'monotonic', side_effect=lambda: clock[0]), \
             mock.patch.object(socket, 'create_connection', return_value=fixture), \
             mock.patch.object(http.client.HTTPConnection, 'connect', lambda c: setattr(c, 'sock', fixture)):
            with self.assertRaises(self.ready.ObservationError) as caught:
                self.ready.read_endpoint('ui', 8080)
        self.assertEqual(caught.exception.code, 'ENDPOINT_TIMEOUT')

    def test_existing_runtime_helpers_verify_synthetic_executable_bytes(self):
        node = self.executables['api']
        helper = self.executables['ui']
        node.parent.mkdir(parents=True)
        helper.parent.mkdir(parents=True)
        node.write_bytes(b'synthetic node')
        node.chmod(0o700)
        helper.write_bytes(b'synthetic frontend helper')
        manifest = dict(schema=1, version='v24.19.0', platform='darwin', architecture='arm64',
                        sha256=hashlib.sha256(node.read_bytes()).hexdigest(), executable='runtime/node/bin/node')
        (self.runtime / 'runtime-manifest.json').write_text(json.dumps(manifest))
        frontend = self.runtime / 'frontend'
        frontend.mkdir()
        files = {}
        lines = ''
        for name, data in [('index.html', b'index'), ('zer0.html', b'zer0')]:
            (frontend / name).write_bytes(data)
            sha = hashlib.sha256(data).hexdigest()
            files[name] = dict(sha256=sha, size=len(data), mime='text/html; charset=utf-8')
            lines += '%s %d text/html; charset=utf-8 %s\n' % (sha, len(data), name)
        digest = hashlib.sha256(lines.encode()).hexdigest()
        helper_sha = hashlib.sha256(helper.read_bytes()).hexdigest()
        (frontend / 'manifest.json').write_text(json.dumps(dict(schema=1, protocol=1, digest=digest, files=files)))
        (self.runtime / 'frontend-service.json').write_text(json.dumps(dict(schema=1, digest=digest, helperSha256=helper_sha)))
        expected = dict(releaseID='zeroos-run56-20261010', node=manifest, frontendDigest=digest,
                        sources={'runtimeManifest': {'path': 'runtime-manifest.json'}})
        with mock.patch.object(self.ready.desktop_release, 'HELPER_SHA', helper_sha), \
             mock.patch.object(self.ready.owned_runtime.platform, 'machine', return_value='arm64'):
            self.assertEqual(self.ready.owned_executables(self.home, expected), self.executables)
            (frontend / 'index.html').write_bytes(b'tampered')
            with self.assertRaises(ValueError):
                self.ready.owned_executables(self.home, expected)

    def test_audited_ready_cli_has_no_files_locks_bytecode_or_stored_diagnostics(self):
        for path in (self.home / '.zeroos', self.home / 'ZeroOS', self.runtime / 'scripts'):
            path.mkdir()
            (path / 'sentinel').write_text('must not read')
        def snapshot(root):
            result = {}
            for p in [root, *root.rglob('*')]:
                item = p.lstat()
                result[str(p.relative_to(root))] = (item.st_ino, item.st_mtime_ns, item.st_mode,
                    os.readlink(p) if p.is_symlink() else p.read_bytes() if p.is_file() else None)
            return result
        before, source_before = snapshot(self.area), snapshot(ROOT / 'scripts')
        code = r'''import os,sys,json,runpy,pwd,socket,subprocess
from pathlib import Path
from types import SimpleNamespace
scripts,area,home = map(Path,sys.argv[1:4])
unsupported_mode=sys.argv[4]=='unsupported'
unsupported_output=bytes.fromhex(sys.argv[5])
supported_output=bytes.fromhex(sys.argv[6])
sys.path.insert(0,str(scripts))
import doctor_ready
runtime=home/'Library/Application Support/zeroOS/releases/zeroos-run56-20261010'
executables=dict(api=runtime/'runtime/node/bin/node',ui=runtime/'native/frontend/zeroos-frontend')
doctor_ready.owned_executables=lambda home,expected: executables
pwd.getpwuid=lambda uid: SimpleNamespace(pw_dir=str(home))
os.getuid=lambda:501
def process(pid):
    assert pid in (101,102)
    return dict(pid=pid,uid=501,started=[100,pid],executable=str(executables['api' if pid==101 else 'ui']))
doctor_ready.process_identity=process
def passive(args,**options):
    assert options==dict(capture_output=True,timeout=1,check=False,env={'PATH':'/usr/bin:/usr/sbin:/bin:/sbin','LC_ALL':'C'})
    if args==['/usr/sbin/lsof','-Di','-v']:
        if unsupported_mode:
            return subprocess.CompletedProcess(args,1,b'',unsupported_output)
        return subprocess.CompletedProcess(args,0,b'',supported_output)
    option=['/usr/sbin/lsof','-nP']+([] if unsupported_mode else ['-Di'])
    assert args in [option+['-a','-i4TCP:'+str(port),'-sTCP:LISTEN','-Fpn'] for port in (8787,8080)]
    port=int(next(arg for arg in args if arg.startswith('-i4TCP:'))[7:]);pid=101 if port==8787 else 102
    return subprocess.CompletedProcess(args,0,('p%d\nn127.0.0.1:%d\n'%(pid,port)).encode(),b'')
doctor_ready.subprocess.run=passive
requests=[]
class Wire:
    def __init__(self,port): self.port=port;self.data=b''
    def __enter__(self): return self
    def __exit__(self,*args): pass
    def settimeout(self,value): assert 0<value<=1
    def sendall(self,data):
        path='/health' if self.port==8787 else '/__zeroos_frontend'
        assert data==('GET '+path+' HTTP/1.1\r\nHost: 127.0.0.1:'+str(self.port)+'\r\nConnection: close\r\n\r\n').encode()
        requests.append(path)
        value=dict(ok=True,service='zeroos-supervisor-api',launcherSessionValid=False,lifecycle='ready') if self.port==8787 else dict(service='zeroos-static-frontend',protocol=1,digest='717ce45d1e2e5f17de765ffdf7cb7a12a40dff4507a350e7684b0bbce2a95c1d')
        body=json.dumps(value).encode();self.data=('HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n'%len(body)).encode()+body
    def recv(self,limit):
        data,self.data=self.data[:limit],self.data[limit:];return data
def connect(address,timeout):
    assert address[0]=='127.0.0.1' and address[1] in (8787,8080) and timeout<=1
    return Wire(address[1])
socket.create_connection=connect
allowed=(scripts.parent,area,Path(sys.base_prefix))
forbidden=(home/'.zeroos',home/'ZeroOS',runtime/'scripts')
def audit(event,args):
    if event=='open':
        name,mode,flags=args
        if (mode and any(c in mode for c in 'wax+')) or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC): raise AssertionError('write attempted')
        if isinstance(name,(str,bytes,os.PathLike)):
            p=Path(os.fsdecode(name)).resolve()
            if not any(p==a or a in p.parents for a in allowed) or any(p==a or a in p.parents for a in forbidden): raise AssertionError('private/external read')
    if event.startswith('socket.') or event in ('subprocess.Popen','ctypes.dlopen','fcntl.flock','fcntl.lockf','os.mkdir','os.chmod','os.remove','os.rename','os.rmdir','os.link','os.symlink','os.truncate','os.kill'):
        raise AssertionError('unexpected side effect '+event)
sys.addaudithook(audit)
sys.argv=[str(scripts/'zeroos_doctor.py'),'--profile','installed','--ready']
try: runpy.run_path(sys.argv[0],run_name='__main__')
except SystemExit as error:
    assert requests==['/health','/__zeroos_frontend'];raise
'''
        for mode in ('supported', 'unsupported'):
            result = subprocess.run([sys.executable, '-E', '-s', '-B', '-c', code, str(ROOT / 'scripts'),
                                     str(self.area), str(self.home), mode, UNSUPPORTED_LSOF_STDERR.hex(),
                                     SUPPORTED_LSOF_STDERR.hex()], capture_output=True, text=True, timeout=10,
                                    env={**os.environ, 'HOME': str(self.home), 'PYTHONPATH': str(self.runtime / 'scripts')})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)['status'], 'PASS')
            self.assertEqual(snapshot(self.area), before)
            self.assertEqual(snapshot(ROOT / 'scripts'), source_before)
        self.assertFalse(list(self.area.rglob('__pycache__')))


if __name__ == '__main__':
    unittest.main()
