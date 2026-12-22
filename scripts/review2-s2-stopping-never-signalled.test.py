"""REVIEW2 S2 (BackendAuditor on 5979755): a leftover API that is already 'stopping' is never signalled.

- 'stopping' keeps refusing and reporting, even long past HEAL_REFUSAL_WINDOW; no SIGTERM, no SIGKILL.
- 'starting' past the cap gets exactly one graceful stop, and is never signalled again while it answers.
- 'recovery' is unchanged: the graceful stop at once.
- The previous launcher records its own SIGTERM (note_api_signalled) before sending it, so an API it
  signalled that still answers, in any state, is never signalled a second time.
"""
import importlib.util, json, signal, sys, unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('review2_s1_heal_cap', HERE / 'review2-s1-heal-cap.test.py')
s1 = importlib.util.module_from_spec(spec); spec.loader.exec_module(s1)
launcher, API, UI = s1.launcher, s1.API, s1.UI
W = launcher.HEAL_REFUSAL_WINDOW


class StoppingNeverSignalled(s1.HealCap):
    test_recovery_gets_the_graceful_stop_and_start_proceeds = None
    test_busy_states_refuse_first_then_are_not_blocked_forever = None
    test_signalled_api_that_still_answers_is_never_signalled_again = None
    test_a_record_for_another_pid_does_not_carry_over = None

    def api_signals(self):
        return [sig for pid, sig in self.killed if pid == API]

    def test_stopping_is_never_signalled_even_past_the_cap(self):
        lines = []
        with mock.patch.object(launcher, 'log', lambda text, **_: lines.append(text)):
            for at in (1000.0, 1000.0 + W - 1, 1000.0 + W, 1000.0 + 10 * W, 1000.0 + 1000 * W):
                self.assertEqual(self.start(['stopping'], at=at), [])
        self.assertEqual(self.killed, [], 'neither SIGTERM nor SIGKILL')
        self.assertTrue((self.rt / 'api.pid').exists() and (self.rt / 'launcher.pid').exists())
        record = self.record()
        self.assertEqual((record['refusals'], record['lastState']), (5, 'stopping'))
        self.assertNotIn('signalledAt', record)
        self.assertIn('restart this computer', lines[-1])

    def test_starting_past_the_cap_gets_exactly_one_graceful_stop(self):
        self.assertEqual(self.start(['starting'], at=1000.0), [])
        # Past the cap: one SIGTERM; it keeps answering (now in its own stop), so Start is refused, never re-signalled.
        self.assertEqual(self.start(['starting', 'stopping'], api_exits_on_term=False, at=1000.0 + W), [API, UI])
        for at in (1000.0 + 2 * W, 1000.0 + 50 * W):
            self.assertEqual(self.start(['stopping'], api_exits_on_term=False, at=at), [])
            self.assertEqual(self.start(['starting'], api_exits_on_term=False, at=at), [])
        self.assertEqual(self.api_signals(), [signal.SIGTERM])

    def test_recovery_is_unchanged(self):
        self.assertEqual(sorted(self.start(['recovery'])), [API, UI])
        self.assertEqual(self.api_signals(), [signal.SIGTERM])
        self.assertEqual(list(self.rt.iterdir()), [])

    def test_an_api_the_previous_launcher_signalled_is_never_signalled_again(self):
        for state in ('recovery', 'ready', 'starting', 'stopping'):
            with self.subTest(state=state):
                self.setUp()
                launcher.note_api_signalled(self.rt, API)  # the previous launcher died between its SIGTERM and SIGKILL
                for at in (1000.0, 1000.0 + 10 * W):
                    self.assertEqual(self.start([state], at=at), [])
                self.assertEqual(self.killed, [])
                self.assertTrue((self.rt / 'api.pid').exists())

    def test_cleanup_records_the_api_signal_first_and_clears_it_after_reaping(self):
        children = [mock.Mock(pid=API), mock.Mock(pid=UI)]
        seen = []
        def terminate(groups):
            seen.append(self.record())
            self.assertEqual([c.pid for c in groups], [UI, API])
        with mock.patch.object(launcher, 'graceful_stop', lambda *a, **k: True), \
             mock.patch.object(launcher, 'terminate_groups', terminate), \
             mock.patch.object(launcher, 'capture_event', lambda *a, **k: None), \
             mock.patch.object(launcher, 'log', lambda *a, **k: None):
            self.assertTrue(launcher.cleanup_owned_processes(children, runtime=self.rt))
        self.assertEqual((seen[0]['apiPid'], seen[0]['by']), (API, 'launcher'))
        self.assertIsInstance(seen[0]['signalledAt'], float)
        self.assertIsNone(self.record(), 'every owned group was reaped; nothing left to guard')

    def test_cleanup_that_fails_keeps_the_signal_record(self):
        def terminate(groups): raise OSError('interrupted')
        with mock.patch.object(launcher, 'graceful_stop', lambda *a, **k: False), \
             mock.patch.object(launcher, 'terminate_groups', terminate), \
             mock.patch.object(launcher, 'capture_event', lambda *a, **k: None), \
             mock.patch.object(launcher, 'log', lambda *a, **k: None):
            self.assertFalse(launcher.cleanup_owned_processes([mock.Mock(pid=API)], runtime=self.rt))
        self.assertEqual(self.record()['apiPid'], API)

    def test_cleanup_without_a_runtime_writes_nothing(self):
        with mock.patch.object(launcher, 'graceful_stop', lambda *a, **k: True), \
             mock.patch.object(launcher, 'terminate_groups', lambda groups: None), \
             mock.patch.object(launcher, 'SIGNAL_RECORD_RUNTIME', None), \
             mock.patch.object(launcher, '_write_heal_record', mock.Mock(side_effect=AssertionError('no write'))), \
             mock.patch.object(launcher, 'capture_event', lambda *a, **k: None), \
             mock.patch.object(launcher, 'log', lambda *a, **k: None):
            self.assertTrue(launcher.cleanup_owned_processes([mock.Mock(pid=API)]))


if __name__ == '__main__':
    unittest.main()
