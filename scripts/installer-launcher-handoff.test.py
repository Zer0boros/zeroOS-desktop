"""Direct refusal tests for native descriptor custody and disposable launcher replies."""
from contextlib import ExitStack
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import plistlib
import socket
import stat
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import installer_disposable_controller as controller
import installer_launcher_handoff as handoff
import installed_controller_handoff as installed
import installer_maintenance_transport as transport
import installer_production_issuer as issuer
from installer_fixture_scope import TREE


def _launchd_fixture():
    spec=importlib.util.spec_from_file_location('launcher_qualification_fixture',
        Path(__file__).with_name('installer-maintenance-launcher.test.py'))
    fixture=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    return fixture


class OfficialCutoverBinding(unittest.TestCase):
    def setUp(self):
        self.binding = {
            'schema': 2, 'releaseID': 'zeroos-offline-fixture',
            'inventorySHA256': 'a' * 64, 'frontendDigest': 'b' * 64,
            'qualification': False,
            'issuer': {'identifier': 'local.zeroos.installer.entry', 'minimumEngine': 2},
        }

    def encode(self, **updates):
        return json.dumps({**self.binding, **updates}).encode('utf-8')

    def test_exact_official_shape(self):
        self.assertEqual(installed.decode_official_cutover_binding(self.encode()), self.binding)
        maximum = {**self.binding['issuer'], 'minimumEngine': 999_999_999}
        self.assertEqual(installed.decode_official_cutover_binding(self.encode(issuer=maximum))['issuer'], maximum)

    def test_neither_reader_admits_the_other_schema(self):
        with self.assertRaises(handoff.HandoffRefusal):
            installed._decode_cutover_binding(self.encode())
        legacy = self.binding.copy()
        del legacy['issuer']
        legacy.update(schema=1, issuerCDHash='c' * 40)
        raw = json.dumps(legacy).encode('utf-8')
        self.assertEqual(installed._decode_cutover_binding(raw), legacy)
        with self.assertRaises(handoff.HandoffRefusal):
            installed.decode_official_cutover_binding(raw)

    def test_closed_binding_and_issuer_fields(self):
        extra = {**self.binding['issuer'], 'team': 'FIXTUREABC'}
        missing = {'identifier': self.binding['issuer']['identifier']}
        wrong = {'identifier': 'local.zeroos.installer.entry.self', 'minimumEngine': 2}
        for raw in (self.encode(issuerCDHash='c' * 40), self.encode(issuer=extra),
                    self.encode(issuer=missing), self.encode(issuer=wrong), self.encode(issuer=None)):
            with self.subTest(raw=raw), self.assertRaises(handoff.HandoffRefusal):
                installed.decode_official_cutover_binding(raw)

    def test_floor_is_an_exact_bounded_integer(self):
        for floor in (True, 1, 0, -2, '2', 2.0, 1_000_000_000, None):
            with self.subTest(floor=floor), self.assertRaises(handoff.HandoffRefusal):
                installed.decode_official_cutover_binding(self.encode(issuer={
                    **self.binding['issuer'], 'minimumEngine': floor,
                }))

    def test_common_fields_keep_the_existing_shape_guards(self):
        failures = (
            {'schema': True}, {'schema': 2.0}, {'schema': 3}, {'qualification': 0},
            {'releaseID': '../release'}, {'releaseID': 'fixture\n'}, {'frontendDigest': 'B' * 64},
            {'inventorySHA256': 'a' * 63},
        )
        for update in failures:
            with self.subTest(update=update), self.assertRaises(handoff.HandoffRefusal):
                installed.decode_official_cutover_binding(self.encode(**update))

    def test_duplicate_keys_at_either_depth_are_refused(self):
        raw = self.encode()
        for source in (raw.replace(b'"schema": 2', b'"schema": 2, "schema": 2'),
                       raw.replace(b'"minimumEngine": 2', b'"minimumEngine": 2, "minimumEngine": 2')):
            self.assertNotEqual(source, raw)
            with self.subTest(source=source), self.assertRaises(handoff.HandoffRefusal):
                installed.decode_official_cutover_binding(source)

    def test_bounded_utf8_resource(self):
        raw = self.encode()
        self.assertEqual(installed.decode_official_cutover_binding(raw.ljust(4096, b' ')), self.binding)
        for source in (raw.ljust(4097, b' '), raw.decode().encode('utf-16'), raw + b'\xff', b'[]', b'',
                       b'[' * 1200 + b']' * 1200):
            with self.subTest(length=len(source)), self.assertRaises(handoff.HandoffRefusal):
                installed.decode_official_cutover_binding(source)


class LauncherHandoffRefusals(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory(prefix='zeroos-maintenance-test-handoff-', dir=TREE)
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def _release_lock(self, support, name, mode=0o600, parent_mode=0o700):
        parent = support/'releases'/name/'.zeroos-runtime'
        parent.mkdir(parents=True, mode=parent_mode)
        parent.chmod(parent_mode)
        path = parent/'launcher.lock'
        path.touch(mode=mode)
        path.chmod(mode)
        return path

    def test_as_observed_release_history_and_one_reserved_candidate_fit(self):
        support, config, data = self.root/'support', self.root/'config', self.root/'data'
        for number in range(38):
            self._release_lock(support, f'release-{number:02d}')
        self.assertEqual(len(installed.installation_lock_paths(support, config, data)), 41)
        for number in range(38, 60):
            self._release_lock(support, f'release-{number:02d}')
        self.assertEqual(len(installed.installation_lock_paths(support, config, data, reserve_candidate=True)), 63)
        self._release_lock(support, 'release-60')
        self.assertEqual(len(installed.installation_lock_paths(support, config, data)), 64)
        with self.assertRaises(handoff.HandoffRefusal):
            installed.installation_lock_paths(support, config, data, reserve_candidate=True)
        self._release_lock(support, 'release-61')
        with self.assertRaises(handoff.HandoffRefusal):
            installed.installation_lock_paths(support, config, data)

    def test_keeps_legacy_launcher_lock_mode_without_granting_shared_lock_roles(self):
        lock = self._release_lock(self.root, 'old', mode=0o644)
        with self.assertRaises(handoff.HandoffRefusal):
            with installed.lock_descriptions((lock,)):
                self.fail('A generic role accepted a legacy mode.')
        before = lock.lstat()
        with installed.lock_descriptions((lock,), legacy_launchers={lock}) as held:
            self.assertTrue(os.path.samestat(before, os.fstat(held[lock])))
            with self.assertRaises(BlockingIOError):
                with installed.lock_descriptions((lock,), legacy_launchers={lock}):
                    self.fail('A competing owner acquired an exclusive lock.')
        self.assertTrue(os.path.samestat(before, lock.lstat()))
        self.assertEqual(stat.S_IMODE(lock.lstat().st_mode), 0o644)

    def test_legacy_launcher_refuses_public_parent_writable_mode_or_alias(self):
        public = self._release_lock(self.root, 'public', mode=0o644, parent_mode=0o755)
        writable = self._release_lock(self.root, 'writable', mode=0o664)
        hard = self._release_lock(self.root, 'hard', mode=0o644)
        os.link(hard, hard.with_name('second-name'))
        symbolic = self._release_lock(self.root, 'symbolic', mode=0o644)
        symbolic.rename(symbolic.with_name('original'))
        symbolic.symlink_to(symbolic.with_name('original'))
        for lock in (public, writable, hard, symbolic):
            with self.subTest(lock=lock.parent.parent.name), self.assertRaises((handoff.HandoffRefusal, OSError)):
                with installed.lock_descriptions((lock,), legacy_launchers={lock}):
                    self.fail('A legacy launcher role acquired an unsafe lock.')

    def _job_status(self, pid=None):
        text='path = '+str(self.root/'launcher-job.plist')+'\n'
        if pid is not None:
            text+=f'pid = {pid}\n'
        return SimpleNamespace(stdout=text.encode())

    def test_startup_waits_for_the_expected_role_without_accepting_launchd_transition(self):
        fixture=_launchd_fixture()
        pid=2468
        transition=SimpleNamespace(pid=pid,group=19,executable='/usr/libexec/synthetic-launch-stub')
        expected=SimpleNamespace(pid=pid,group=pid,executable=fixture.sys.executable)
        with (patch.object(fixture,'_registered',return_value=self._job_status(pid)),
              patch.object(transport,'inspect_process',side_effect=[
                  transport.ProofError('synthetic pre-exec process'),transition,expected,transition]),
              patch.object(fixture.os,'kill',side_effect=AssertionError('no signal probe during startup'))):
            self.assertIsNone(fixture._process_info(self.root,starting=True))
            self.assertIsNone(fixture._process_info(self.root,starting=True))
            self.assertIs(fixture._process_info(self.root,starting=True),expected)
            with self.assertRaisesRegex(ValueError,'unexpected executable'):
                fixture._process_info(self.root,retiring_pid=pid)

    def test_only_the_known_retiring_pid_may_be_transiently_unverifiable(self):
        fixture=_launchd_fixture()
        pid=2468
        with (patch.object(fixture,'_registered',side_effect=[self._job_status(pid),self._job_status(),
                  self._job_status()]),
              patch.object(transport,'inspect_process',side_effect=transport.ProofError('synthetic zombie')),
              patch.object(handoff,'group_gone',side_effect=[False,True]) as group,
              patch.object(fixture.os,'kill',side_effect=AssertionError('no retirement signal probe'))):
            self.assertFalse(fixture._retiring_launchd_group_gone(self.root,pid,lambda _: False))
            group.assert_not_called()
            self.assertFalse(fixture._retiring_launchd_group_gone(self.root,pid,lambda _: False))
            self.assertTrue(fixture._retiring_launchd_group_gone(self.root,pid,lambda _: False))
            self.assertEqual([entry.args for entry in group.call_args_list],[(pid,),(pid,)])

    def test_retirement_refuses_foreign_pid_or_reused_process_identity(self):
        fixture=_launchd_fixture()
        pid=2468
        with (patch.object(fixture,'_registered',return_value=self._job_status(pid+1)),
              patch.object(transport,'inspect_process') as inspect,
              patch.object(handoff,'group_gone') as group):
            with self.assertRaisesRegex(ValueError,'unexpected process replaced'):
                fixture._retiring_launchd_group_gone(self.root,pid,lambda _: True)
            inspect.assert_not_called()
            group.assert_not_called()
        recycled=SimpleNamespace(pid=pid,group=pid,executable=fixture.sys.executable)
        with (patch.object(fixture,'_registered',return_value=self._job_status(pid)),
              patch.object(transport,'inspect_process',return_value=recycled),
              patch.object(handoff,'group_gone') as group):
            with self.assertRaisesRegex(ValueError,'changed identity'):
                fixture._retiring_launchd_group_gone(self.root,pid,lambda _: False)
            group.assert_not_called()

    def test_api_reader_refuses_malformed_and_unbound_replies(self):
        good = {'kind': 'closed', 'pid': 128, 'address': '127.0.0.1', 'port': 49123}
        invalid = (b'', b'{\n', b'\xff\n', b'[]\n', b'{}\n', b' ' * 1024,
                   *(json.dumps({**good, field: value}).encode()+b'\n' for field, value in (
                       ('pid', 129), ('kind', 'open'), ('address', '::1'), ('port', 8787),
                       ('port', '49123'), ('port', False))))

        def receive(value):
            reader, writer = socket.socketpair()
            with reader, writer:
                api = handoff.ApiProcess.__new__(handoff.ApiProcess)
                api.buffer = b''
                api.connection = reader
                api.process = SimpleNamespace(pid=128)
                writer.sendall(value)
                writer.shutdown(socket.SHUT_WR)
                return api._read('closed')

        for reply in invalid:
            with self.subTest(reply=reply[:100]), self.assertRaises(handoff.HandoffRefusal):
                receive(reply)
        self.assertEqual(receive(json.dumps(good).encode()+b'\n'), good)

    def test_controller_ready_reader_normalizes_bad_json_and_field_types(self):
        good = b'{"admin":49123,"coding":49124,"offset":1048576}\n'
        invalid = (b'', b'{\n', b'\xff\n', b'[]\n', b'{"admin":[]}\n', good.rstrip(),
                   b'{"admin":[],"coding":49124,"offset":1048576}\n',
                   b'{"admin":true,"coding":49124,"offset":1048576}\n')
        for reply in invalid:
            with self.subTest(reply=reply), self.assertRaisesRegex(handoff.HandoffRefusal, 'invalid readiness reply') as raised:
                controller._read_ready(io.BytesIO(reply))
            self.assertTrue(raised.exception.__suppress_context__)
        self.assertEqual(controller._read_ready(io.BytesIO(good)), json.loads(good))

    def _installed_inputs(self):
        app=self.root/'zeroOS.app'
        binary=app/'Contents/MacOS/zeroOS'
        binary.parent.mkdir(parents=True,mode=0o700)
        binary.write_bytes(b'packaged executable')
        binary.chmod(0o700)
        (app/'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleExecutable':'zeroOS'}))
        resource=app/'Contents/Resources/zeroos-cutover.json'
        resource.parent.mkdir(mode=0o700)
        binding={'schema':1,'releaseID':'package-fixture','inventorySHA256':'1'*64,'frontendDigest':'2'*64,
                 'issuerCDHash':'a'*40,'qualification':True}
        resource.write_text(json.dumps(binding))
        return app,binary,binding

    def _assert_no_installed_descriptors(self, app, binding, sha, signature, detail):
        with ExitStack() as stack:
            held={}
            for number in range(4):
                path=self.root/f'lease-{number}'
                fd=os.open(path,os.O_RDWR|os.O_CREAT|os.O_CLOEXEC,0o600)
                stack.callback(os.close,fd)
                held[path]=fd
            with (patch.object(installed.InstalledControllerProcess,'_pages',return_value=('1'*64,'2'*64)),
                  patch.object(installed.subprocess,'run',side_effect=signature) as verify,
                  patch.object(installed.socket,'socketpair') as private,
                  patch.object(installed,'spawn_owned_service') as spawn,
                  self.assertRaisesRegex(handoff.HandoffRefusal,'signature differs')):
                installed.InstalledControllerProcess(app,binding,'b'*40,held,'c'*32,'d'*64,
                    controller_sha256=sha,home=self.root,manifest=self.root/'manifest.json',log=None)
            private.assert_not_called()
            spawn.assert_not_called()
            self.assertEqual(verify.call_count,detail)
            self.assertTrue(all(os.lseek(fd,0,os.SEEK_CUR)==0 for fd in held.values()))

    def test_controller_wrong_sha_is_refused_before_signature_or_descriptor_offer(self):
        app,_,binding=self._installed_inputs()
        self._assert_no_installed_descriptors(app,binding,'f'*64,AssertionError('signature should not run'),0)

    def test_controller_wrong_or_invalid_signature_is_refused_before_descriptor_offer(self):
        app,binary,binding=self._installed_inputs()
        sha=hashlib.sha256(binary.read_bytes()).hexdigest()
        self._assert_no_installed_descriptors(app,binding,sha,subprocess.CalledProcessError(1,[]),1)
        self._assert_no_installed_descriptors(app,binding,sha,
            (SimpleNamespace(stderr=b''),SimpleNamespace(stderr=b'CDHash='+b'a'*40+b'\n')),2)

    def test_controller_replacement_during_static_verification_is_refused_before_spawn(self):
        app,binary,binding=self._installed_inputs()
        sha=hashlib.sha256(binary.read_bytes()).hexdigest()
        def signed_then_replaced(command,**_kwargs):
            if '--verify' in command:
                replacement=binary.with_name('replacement')
                replacement.write_bytes(binary.read_bytes())
                replacement.chmod(0o700)
                os.replace(replacement,binary)
            return SimpleNamespace(stderr=b'CDHash='+b'b'*40+b'\n')
        self._assert_no_installed_descriptors(app,binding,sha,signed_then_replaced,2)

    def test_controller_inherits_only_channel_and_wrong_live_peer_never_gets_locks(self):
        app,binary,binding=self._installed_inputs()
        with ExitStack() as stack:
            held={}
            for number in range(4):
                slot=self.root/f'transfer-{number}'
                fd=os.open(slot,os.O_RDWR|os.O_CREAT|os.O_CLOEXEC,0o600)
                stack.callback(os.close,fd)
                held[slot]=fd
            pid=2468
            starts=[]
            def spawn(command,_environment,passed,**_kwargs):
                starts.append((command,passed))
                remote=stack.enter_context(socket.socket(fileno=os.dup(passed[0])))
                remote.sendall(b'peer\n')
                return SimpleNamespace(pid=pid,poll=lambda:None,wait=lambda **_kwargs:0,returncode=0)
            with (patch.object(installed,'_verified_controller',return_value=binary),
                  patch.object(installed.InstalledControllerProcess,'_pages',return_value=()),
                  patch.object(installed,'peer_cdhash',return_value=lambda *_:False),
                  patch.object(installed,'spawn_owned_service',side_effect=spawn),
                  patch.object(installed,'inspect_process',
                               return_value=SimpleNamespace(group=pid,executable=str(binary))),
                  patch.object(installed,'_check_peer',side_effect=handoff.HandoffRefusal('wrong live peer')),
                  patch.object(installed,'group_gone',return_value=True),
                  patch.object(installed,'_send_lock_descriptions') as send,
                  self.assertRaisesRegex(handoff.HandoffRefusal,'wrong live peer')):
                installed.InstalledControllerProcess(app,binding,'b'*40,held,'c'*32,'d'*64,
                    controller_sha256='e'*64,home=self.root,manifest=self.root/'manifest.json',log=None)
            [(command,passed)]=starts
            self.assertEqual(command,[str(binary),'--installer-maintenance',str(passed[0])])
            self.assertEqual(len(passed),1)
            self.assertNotIn(passed[0],held.values())
            send.assert_not_called()

    def test_installed_close_only_accepts_cooperative_zero_exit(self):
        for module,service_type in ((installed,installed.InstalledControllerProcess),(issuer,issuer.InstalledApiProcess)):
            for name,poll,status,timeout,expected in (
                ('cooperative',None,0,False,True), ('failed',None,1,False,False),
                ('already-exited',0,0,False,False), ('fallback',None,0,True,False),
            ):
                with self.subTest(service=service_type.__name__,status=name):
                    service=object.__new__(service_type)
                    child=Mock(pid=2468,returncode=status)
                    child.poll.return_value=poll
                    child.wait.side_effect=[subprocess.TimeoutExpired('owned child',1),status] if timeout else [status]
                    service.child=child
                    service.reader=io.BytesIO()
                    service.control=io.BytesIO()
                    service.process=object()
                    service.port=8217
                    service.ports=(8216,8217)
                    with (patch.object(module,'group_gone',return_value=True) as group,
                          patch.object(module,'listener_absent',return_value=True),
                          patch.object(module,'inspect_process',return_value=service.process),
                          patch.object(issuer,'retire_child') as fallback):
                        self.assertIs(service.close(),expected)
                    self.assertIsNone(service.child)
                    group.assert_called_once_with(child.pid)
                    if timeout and module is issuer:
                        fallback.assert_called_once_with(child,service.process)
                    if timeout and module is installed:
                        child.kill.assert_called_once_with()

    def test_api_constructor_preserves_original_error_if_cleanup_fails(self):
        source = self.root/'api-source'
        for folder in (source, self.root/'home', self.root/'tmp', source/'scripts'):
            folder.mkdir(mode=0o700)
        loader = source/'node_modules/tsx/dist/loader.mjs'
        loader.parent.mkdir(parents=True, mode=0o700)
        loader.touch()
        bridge = b'fixture bridge'
        original = RuntimeError('fixture startup failed')
        cleanup = OSError('fixture cleanup failed')
        for cleanup_error in (None, cleanup):
            with (self.subTest(cleanup=cleanup_error),
                  patch.object(handoff, 'release_node', return_value=self.root/'node'),
                  patch.object(handoff, 'immutable_input', return_value=bridge),
                  patch.object(handoff, 'spawn_owned_service', side_effect=original) as spawn,
                  patch.object(handoff.ApiProcess, 'close', autospec=True, side_effect=cleanup_error) as close,
                  self.assertRaises(RuntimeError) as raised):
                handoff.ApiProcess(self.root, self.root, 'unused', 'staged',
                                   bridge_sha=hashlib.sha256(bridge).hexdigest())
            instance = close.call_args[0][0]
            if instance.connection is not None:
                instance.connection.close()
            spawn.assert_called_once()
            close.assert_called_once()
            self.assertIs(raised.exception, original)
            self.assertIs(raised.exception.__cause__, cleanup_error)

    @unittest.skipUnless(os.uname().sysname == 'Darwin', 'macOS Swift fixture')
    def test_native_refusals_close_offered_fds_without_closing_the_channel(self):
        native = Path(__file__).resolve().parents[1]/'native/zeroos'
        binary = self.root/'refused-lease-check'
        subprocess.run(['/usr/bin/xcrun', 'swiftc', '-module-cache-path', str(self.root/'swift-cache'),
                        str(native/'ControllerLockLease.swift'), str(native/'tests/ControllerLockLeaseRefusalTests.swift'),
                        '-o', str(binary)], check=True, timeout=60)
        checked = subprocess.run([str(binary)], check=True, timeout=15, text=True, capture_output=True)
        self.assertIn('closed the offered descriptors in the same process', checked.stdout)


if __name__ == '__main__':
    unittest.main()
