"""REVIEW2 N10: a leftover API still shutting down is reported once, never also as cleaned up."""
import importlib.util, sys, unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('review2_s1_heal_cap', HERE / 'review2-s1-heal-cap.test.py')
s1 = importlib.util.module_from_spec(spec); spec.loader.exec_module(s1)
launcher = s1.launcher


class HealMessage(s1.HealCap):
    test_recovery_gets_the_graceful_stop_and_start_proceeds = None
    test_busy_states_refuse_first_then_are_not_blocked_forever = None
    test_signalled_api_that_still_answers_is_never_signalled_again = None
    test_a_record_for_another_pid_does_not_carry_over = None

    def messages(self, states, **kw):
        lines = []
        with mock.patch.object(launcher, 'log', lambda text, **_: lines.append(text)):
            self.start(states, **kw)
        return lines

    def test_still_stopping_is_not_reported_as_cleaned_up(self):
        lines = self.messages(['ready', 'stopping'], api_exits_on_term=False)
        self.assertEqual(len(lines), 1, lines)
        self.assertIn('still shutting down', lines[0])

    def test_finished_cleanup_is_reported(self):
        self.assertEqual(self.messages(['ready']), ['Cleaned up an interrupted previous run.'])


if __name__ == '__main__':
    unittest.main()
