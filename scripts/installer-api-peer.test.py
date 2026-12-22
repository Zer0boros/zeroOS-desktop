"""Qualification of exact installed API peer lookup in disposable app slots."""
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from installed_controller_handoff import code_directory_hash
from installer_maintenance_transport import ProofError, inspect_process


_spec = importlib.util.spec_from_file_location('installer_api_peer', Path(__file__).with_name('installer-api-peer.py'))
peer = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(peer)


class InstalledPeerSelectionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='zeroos-maintenance-test-api-peer-', dir='/private/tmp')
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.system = root/'Applications'
        self.personal = root/'home/Applications'
        self.release = 'installed-fixture'
        self.inventory = '1' * 64
        self.binding = {'schema': 1, 'releaseID': self.release, 'inventorySHA256': self.inventory,
                        'frontendDigest': '2' * 64, 'issuerCDHash': 'a' * 40, 'qualification': False}

    def stage(self, directory, binding):
        pointed = directory/'zeroOS.app/Contents/Resources/zeroos-cutover.json'
        pointed.parent.mkdir(parents=True)
        if binding is not None:
            pointed.write_text(json.dumps(binding))
        return pointed

    def test_per_user_install_can_coexist_with_legacy_system_bundle(self):
        self.stage(self.system, None)
        self.stage(self.personal, self.binding)
        with patch.object(peer, '_check_signature') as signed:
            self.assertEqual(peer._matching_binding((self.system, self.personal), self.release, self.inventory),
                             self.binding)
            self.assertEqual([call.args for call in signed.call_args_list], [(self.personal/'zeroOS.app',)] * 2)

    def test_two_signed_matches_refuse(self):
        self.stage(self.system, self.binding)
        self.stage(self.personal, self.binding)
        with patch.object(peer, '_check_signature'), self.assertRaises(ValueError):
            peer._matching_binding((self.system, self.personal), self.release, self.inventory)

    def test_wrong_inventory_or_qualification_is_ineligible(self):
        self.stage(self.system, {**self.binding, 'inventorySHA256': '3' * 64})
        self.stage(self.personal, {**self.binding, 'qualification': True})
        with patch.object(peer, '_check_signature') as signed, self.assertRaises(ValueError):
            peer._matching_binding((self.system, self.personal), self.release, self.inventory)
        signed.assert_not_called()

    def test_changed_binding_cannot_inherit_verified_signature(self):
        resource = self.stage(self.personal, self.binding)
        def replace(_application):
            resource.write_text(json.dumps({**self.binding, 'issuerCDHash': 'c' * 40}))
        with patch.object(peer, '_check_signature', side_effect=replace), self.assertRaises(ValueError):
            peer._matching_binding((self.system, self.personal), self.release, self.inventory)

    def test_linked_binding_refuses_even_when_it_dangles(self):
        resource = self.stage(self.personal, None)
        resource.symlink_to('missing')
        with patch.object(peer, '_check_signature') as signed, self.assertRaises(OSError):
            peer._matching_binding((self.system, self.personal), self.release, self.inventory)
        signed.assert_not_called()

    def verify_live(self, expected_pid, expected_hash):
        # Select only the disposable account and installed app binding here.
        # The socket credential, process attribution and signature check are real.
        home = self.personal.parent
        runtime = home/'Library/Application Support/zeroOS/releases'/self.release
        runtime.mkdir(parents=True)
        (runtime/'scripts').mkdir()
        source = runtime/'scripts/installer-api-peer.py'
        source.touch()
        writer, reader = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
        with writer, reader:
            writer.sendall(b'proof')
            self.assertEqual(reader.recv(5), b'proof')
            with patch.object(peer,'__file__',str(source)), \
                 patch.object(peer,'pwd',SimpleNamespace(getpwuid=lambda _uid: SimpleNamespace(pw_dir=str(home)))), \
                 patch.object(peer,'socket',SimpleNamespace(socket=lambda *,fileno: reader)), \
                 patch.object(peer,'_matching_binding',return_value={**self.binding,'issuerCDHash':expected_hash}):
                peer.verify(self.release,self.inventory,expected_pid)

    @unittest.skipUnless(sys.platform == 'darwin' and os.getuid() != 0, 'Mac kernel peer proof required')
    def test_kernel_socket_accepts_the_exact_live_process_and_cdhash(self):
        process=inspect_process(os.getpid())
        self.verify_live(process.pid,code_directory_hash(Path(process.executable)))

    @unittest.skipUnless(sys.platform == 'darwin' and os.getuid() != 0, 'Mac kernel peer proof required')
    def test_kernel_socket_refuses_a_different_live_expected_parent_pid(self):
        process=inspect_process(os.getpid())
        with subprocess.Popen([sys.executable,'-I','-B','-c','import sys; sys.stdin.read()'],
                              stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                              env={'PATH':'/usr/bin:/bin','LC_ALL':'C'}) as child:
            try:
                self.assertEqual(inspect_process(child.pid).uid,process.uid)
                with self.assertRaises(ProofError):
                    self.verify_live(child.pid,code_directory_hash(Path(process.executable)))
            finally:
                child.stdin.close()
                child.wait(timeout=5)

    @unittest.skipUnless(sys.platform == 'darwin' and os.getuid() != 0, 'Mac kernel peer proof required')
    def test_kernel_socket_refuses_wrong_cdhash_for_the_exact_live_parent(self):
        process=inspect_process(os.getpid())
        expected=code_directory_hash(Path(process.executable))
        wrong=('a' if expected[0]!='a' else 'b')+expected[1:]
        with self.assertRaises(ProofError):
            self.verify_live(process.pid,wrong)

if __name__ == '__main__':
    unittest.main()
