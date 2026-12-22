"""Exercise bounded startup children without building or launching zeroOS."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import desktop_release
import frontend_resources
import installer_startup as startup
import native_installation
import owned_runtime


class StartupTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-startup-test-')
        self.addCleanup(scratch.cleanup)
        self.scratch = Path(scratch.name).resolve()

    def run_child(self, program, expected='ready', timeout=3):
        startup._check([sys.executable, '-I', '-c', program], expected, scratch=self.scratch, timeout=timeout)

    def test_owned_probe_has_only_disposable_environment_and_no_input(self):
        self.run_child("import os, sys; assert str(os.getcwd()) == os.environ['HOME'] == os.environ['TMPDIR']; "
                       "assert sys.stdin.read() == '' and 'ZEROOS_DATA_DIR' not in os.environ; print('ready')")

    def test_nonzero_or_wrong_health_is_failure(self):
        for program, reason in (("raise SystemExit(1)", 'startup-failed'),
                                ("print('other digest')", 'startup-unhealthy')):
            with self.subTest(reason=reason), self.assertRaisesRegex(startup.StartupFailure, reason):
                self.run_child(program)

    def test_timeout_terminates_and_reaps_the_probe_before_recovery(self):
        with self.assertRaisesRegex(startup.StartupFailure, 'startup-timeout'):
            self.run_child("import time; time.sleep(30)", timeout=0.1)

    def test_clean_off_reads_utf8_marker_with_an_ascii_process_locale(self):
        config = self.scratch/'selected-configuration'
        config.mkdir()
        marker = config/'last-session.json'
        marker.write_text(json.dumps({'schemaVersion': 1, 'state': 'clean',
                                     'note': 'Stopped — app closed'}, ensure_ascii=False), encoding='utf-8')
        program = r'''
import codecs
import locale
from pathlib import Path
import sys
from unittest.mock import patch

assert codecs.lookup(locale.getpreferredencoding(False)).name == 'ascii'
sys.path.insert(0, sys.argv[1])
from restore_promotion import PromotionError, require_clean_off

config = Path(sys.argv[2])
with patch('qualification.configuration_directory', return_value=config):
    require_clean_off(config.parent)
    (config/'last-session.json').write_bytes(b'{"schemaVersion":1,"state":"clean","note":"\xff"}')
    try:
        require_clean_off(config.parent)
    except PromotionError:
        pass
    else:
        raise AssertionError('An invalid UTF-8 shutdown record was accepted.')
'''
        result = subprocess.run([sys.executable, '-I', '-B', '-S', '-X', 'utf8=0', '-c', program,
                                 str(Path(__file__).resolve().parent), str(config)],
                                env={'LC_ALL': 'C', 'HOME': str(self.scratch), 'PATH': '/usr/bin:/bin'},
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_only_verified_runtime_and_frontend_are_executed(self):
        proof = self.scratch/'inventory.json'
        proof.write_text('proof')
        (self.scratch/'runtime-manifest.json').write_text(json.dumps({'version': 'v24.19.0'}))
        manifest = {'runtimeInventorySha256': native_installation.sha(proof), 'frontendDigest': 'pinned', 'releaseProfile': {}}
        frontend = {'digest': 'pinned', 'helper': self.scratch/'frontend', 'manifest': self.scratch/'ui.json'}
        with patch.object(desktop_release, 'verify_release') as verified, \
             patch.object(owned_runtime, 'resolve_owned_node', return_value=str(self.scratch/'node')), \
             patch.object(frontend_resources, 'resolve_frontend', return_value=frontend), \
             patch.object(startup, '_check') as ran:
            startup.check_release(self.scratch, proof, manifest)
            verified.assert_called_once_with(self.scratch, proof, profile={}, context='pristine')
            self.assertEqual([call.args for call in ran.call_args_list], [
                ([str(self.scratch/'node'), '--version'], 'v24.19.0'),
                ([str(frontend['helper']), '--manifest', str(frontend['manifest']), '--digest', 'pinned', '--check-startup'], 'pinned')])
            verified.reset_mock()
            startup.check_release(self.scratch, proof, manifest, context='post-use')
            verified.assert_called_once_with(self.scratch, proof, profile={}, context='post-use')
            ran.reset_mock()
            proof.write_text('mismatched')
            with self.assertRaisesRegex(startup.StartupFailure, 'startup-unhealthy'):
                startup.check_release(self.scratch, proof, manifest)
            ran.assert_not_called()


if __name__ == '__main__':
    unittest.main()
