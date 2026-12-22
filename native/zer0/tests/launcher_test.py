"""Synthetic launcher adapter checks. Never invoke installed services or GUI."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
import launcher

class NativeLauncherTests(unittest.TestCase):
    def test_native_handoff_does_not_open_browser(self):
        with mock.patch.object(launcher.subprocess, 'Popen', side_effect=AssertionError('GUI launch')):
            launcher.open_browser(Path('/synthetic'), enabled=False)

    def test_default_handoff_preserved(self):
        child = mock.Mock()
        with mock.patch.object(launcher.subprocess, 'Popen', return_value=child) as spawn, mock.patch.object(launcher.threading, 'Thread'), mock.patch.object(launcher, 'mark'), mock.patch.object(launcher, 'identity_explicitly_disabled', return_value=False):
            launcher.open_browser(Path('/synthetic'))
            self.assertEqual(spawn.call_args.args[0], ['open', 'http://127.0.0.1:8080'])

    def test_disabled_identity_carries_one_private_entry_without_logging_it(self):
        entry = 'x' * 43
        with mock.patch.object(launcher, 'identity_explicitly_disabled', return_value=True), \
                mock.patch.object(launcher, 'request', return_value={'entry': entry}) as request, \
                mock.patch.object(launcher.subprocess, 'Popen') as spawn, \
                mock.patch.object(launcher.threading, 'Thread') as thread, mock.patch.object(launcher, 'mark') as mark, \
                mock.patch.object(launcher, '_open_legacy_browser_url', return_value=0) as native_open:
            launcher.open_browser(Path('/synthetic'))
            request.assert_called_once_with('/session/entry', 'POST', timeout=3, limit=4096)
            spawn.assert_not_called()
            thread.call_args.kwargs['target']()
            self.assertTrue(native_open.call_args.args[0].endswith('#entry=' + entry + '&mode=legacy'))
            self.assertTrue(entry not in repr(mark.call_args_list))

    def test_disabled_identity_refusal_does_not_open_an_unauthorized_tab(self):
        with mock.patch.object(launcher, 'identity_explicitly_disabled', return_value=True), \
                mock.patch.object(launcher, 'request', return_value={'entry': 'bad'}), \
                mock.patch.object(launcher.subprocess, 'Popen') as spawn, mock.patch.object(launcher, 'mark') as mark:
            launcher.open_browser(Path('/synthetic'))
            spawn.assert_not_called()
            mark.assert_called_once_with(Path('/synthetic'), 'browser_open_failed')

    def test_native_flag_reaches_existing_main_only(self):
        with mock.patch.object(launcher, 'main', return_value=7) as main:
            self.assertEqual(launcher.cli(['--no-browser']), 7)
            main.assert_called_once_with(browser_handoff=False)
        with mock.patch.object(launcher, 'main', return_value=0) as main:
            self.assertEqual(launcher.cli([]), 0)
            main.assert_called_once_with(browser_handoff=True)

    def test_occupied_port_never_adopts_or_spawns(self):
        with tempfile.TemporaryDirectory() as root:
            before = Path.cwd()
            try:
                with mock.patch.object(launcher, 'ROOT', Path(root)), mock.patch.object(launcher, 'port_busy', return_value=True), mock.patch.object(launcher.subprocess, 'Popen', side_effect=AssertionError('spawn')), mock.patch.object(launcher, 'log'):
                    self.assertEqual(launcher.main(browser_handoff=False), 1)
            finally:
                os.chdir(before)

    def test_cleanup_calls_existing_graceful_owner_before_exact_children(self):
        children = [mock.Mock(), mock.Mock()]
        events = []
        with mock.patch.object(launcher, 'graceful_stop', side_effect=lambda child: events.append(('graceful', child)) or False), mock.patch.object(launcher, 'terminate_groups', side_effect=lambda owned: events.append(('groups', owned))), mock.patch.object(launcher, 'log'):
            self.assertFalse(launcher.cleanup_owned_processes(children))
        self.assertEqual(events, [('graceful', children[0]), ('groups', children[::-1])])

    def test_shared_health_never_confirms_launcher_ownership(self):
        with mock.patch.object(launcher, 'request', return_value={'ok': True, 'service': 'zeroos-supervisor-api', 'launcherSessionValid': False}):
            self.assertFalse(launcher.owned_api())

    def test_signal_requests_existing_cleanup_not_direct_kill(self):
        launcher.requested_exit = False
        try:
            launcher.on_signal(None, None)
            self.assertTrue(launcher.requested_exit)
        finally:
            launcher.requested_exit = False

if __name__ == '__main__':
    unittest.main()
