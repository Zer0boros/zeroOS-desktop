"""Normal source launch paths refuse a pending Update in a disposable installation."""
import os
import runpy
import unittest
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import launcher


REFUSAL = 'An unfinished installation needs recovery before zeroOS can start.'
# B4c (b2), gate 2026-12-07 §5 (F2): over pending.json only, its own exit code and text (a 205-A reader part).
INTERRUPTED = 'zeroOS cannot start because an installation or update did not finish. zeroOS cannot repair this yet. Your data is safe. See the zeroOS FAQ on GitHub.'


class PendingUpdateStartTests(unittest.TestCase):
    def setUp(self):
        suite = runpy.run_path(str(Path(__file__).with_name('installer-enrolled-history.test.py')))
        self.install = suite['CanonicalEnrolledHistoryTests']()
        self.addCleanup(self.install.doCleanups)
        self.install.setUp()
        self.marker = self.install.root / 'pending.json'
        release = self.install.old.old_slots['runtime']
        self.runtime = release / '.zeroos-runtime'
        self.runtime.mkdir(mode=0o700, exist_ok=True)
        self.addCleanup(os.chdir, Path.cwd())
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(launcher, 'ROOT', release))
        self.stack.enter_context(patch('pwd.getpwuid', return_value=SimpleNamespace(
            pw_name='fixture', pw_dir=str(self.install.home))))
        self.stack.enter_context(patch('qualification.require_free_ports'))
        self.stack.enter_context(patch.object(launcher, 'controller_output', False))
        self.stack.enter_context(patch.object(launcher, 'session_marker_path', None))
        self.log = self.stack.enter_context(patch.object(launcher, 'log'))
        self.spawn = self.stack.enter_context(patch.object(
            launcher.subprocess, 'Popen', side_effect=AssertionError('child start')))
        self.request = self.stack.enter_context(patch.object(
            launcher, 'request', side_effect=AssertionError('Supervisor request')))

    def publish(self):
        self.marker.write_bytes(b'pending transaction')
        self.original = self.marker.stat()

    def refused(self, args, *, code=22, text=INTERRUPTED):
        self.log.reset_mock()
        self.assertEqual(launcher.cli(args), code)
        self.log.assert_any_call(text)
        self.assertTrue(os.path.samestat(self.original, self.marker.stat()))
        self.assertEqual(self.marker.read_bytes(), b'pending transaction')
        self.spawn.assert_not_called()
        self.request.assert_not_called()

    def test_controller_host_and_desktop_modes_refuse_before_healing(self):
        self.publish()
        desktop = ['--profile', 'packaged-desktop']
        controller = ['--no-browser', '--start-zeroos', '--controller-intents']
        with patch.object(launcher, 'heal_stale_run_under_lock', side_effect=AssertionError('healing before refusal')):
            for flags in ([], ['--no-browser'], ['--start-zeroos'], ['--no-browser', '--start-zeroos'],
                          controller, [*controller, '--host-entry']):
                with self.subTest(flags=flags):
                    self.refused(desktop + flags)
        self.marker.unlink()
        with patch.object(launcher, 'heal_stale_run_under_lock', side_effect=StopIteration):
            with self.assertRaises(StopIteration):
                launcher.cli(desktop + controller + ['--host-entry'])

    def test_backend_and_development_launches_refuse_under_lock(self):
        self.publish()
        for profile in ('packaged-backend', 'development'):
            for options in ([], ['--no-browser']):
                with self.subTest(profile=profile, options=options):
                    self.refused(['--profile', profile, *options])

    def test_desktop_rechecks_marker_published_after_the_initial_check(self):
        hold_locks = launcher.hold_layer_one_locks

        def publish_then_lock(stack, **kwargs):
            self.publish()
            return hold_locks(stack, **kwargs)

        with patch.object(launcher, 'hold_layer_one_locks', side_effect=publish_then_lock) as locked:
            self.refused(['--profile', 'packaged-desktop', '--start-zeroos'])
            locked.assert_called_once()


    def test_only_pending_json_gets_the_interrupted_update_exit_code(self):
        # The data marker keeps exit 1 and today's text; the launcher reads no journal or key for either.
        import installer_maintenance_engine as engine
        self.marker = Path(self.install.old.data) / engine.MARKER
        self.publish()
        with (patch('installer_maintenance_engine.read_object', side_effect=AssertionError('journal read')),
              patch('installer_maintenance_engine.Cutover._read', side_effect=AssertionError('journal read'))):
            self.refused(['--profile', 'packaged-desktop', '--start-zeroos'], code=1, text=REFUSAL)
        self.marker.unlink()
        self.marker = self.install.root / 'pending.json'
        self.publish()
        with patch('installer_maintenance_engine.read_object', side_effect=AssertionError('journal read')):
            self.refused(['--profile', 'packaged-desktop', '--start-zeroos'])


if __name__ == '__main__':
    unittest.main()
