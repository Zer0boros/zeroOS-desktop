"""REVIEW2 N13 (BackendAuditor on 5979755): stale-heal.json is read defensively.

Wrong types, NaN or Infinity, oversize files and non-regular files (symlink, FIFO, directory) count as no
record. Start never crashes or blocks on it, and a record can never make a signal come sooner.
"""
import importlib.util, json, os, signal, sys, threading, unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('review2_s1_heal_cap', HERE / 'review2-s1-heal-cap.test.py')
s1 = importlib.util.module_from_spec(spec); spec.loader.exec_module(s1)
launcher, API = s1.launcher, s1.API
W = launcher.HEAL_REFUSAL_WINDOW
NOW = 1000.0


class HealRecord(s1.HealCap):
    test_recovery_gets_the_graceful_stop_and_start_proceeds = None
    test_busy_states_refuse_first_then_are_not_blocked_forever = None
    test_signalled_api_that_still_answers_is_never_signalled_again = None
    test_a_record_for_another_pid_does_not_carry_over = None

    def plant(self, text):
        (self.rt / launcher.HEAL_RECORD).write_text(text)

    def read(self):
        with mock.patch.object(launcher.time, 'time', lambda: NOW):
            return launcher._heal_record(self.rt, API)

    def assert_window_starts_now(self):
        """A 'starting' API is refused now and just before NOW+W, and gets its one graceful stop only at NOW+W."""
        self.assertEqual(self.start(['starting'], at=NOW), [])
        self.assertEqual(self.record()['firstRefusedAt'], NOW)
        self.assertEqual(self.start(['starting'], at=NOW + W - 1), [])
        self.assertEqual(self.killed, [])
        self.assertIn(API, self.start(['starting'], at=NOW + W))

    def test_wrong_types_never_crash_and_count_as_absent(self):
        for raw in ({'apiPid': API, 'firstRefusedAt': 'long ago', 'refusals': '2', 'lastState': 7, 'lastSeenAt': [1]},
                    {'apiPid': API, 'firstRefusedAt': True, 'refusals': -1},
                    {'apiPid': API, 'firstRefusedAt': None, 'refusals': 2.5},
                    {'apiPid': str(API), 'signalledAt': 1}, {'apiPid': True}, [API], 'x', 7, None):
            with self.subTest(raw=raw):
                self.setUp(); self.plant(json.dumps(raw))
                self.assert_window_starts_now()

    def test_nan_and_infinity_count_as_absent(self):
        for constant in ('NaN', 'Infinity', '-Infinity'):
            with self.subTest(constant=constant):
                self.setUp(); self.plant('{"apiPid": %d, "firstRefusedAt": %s, "refusals": 3}' % (API, constant))
                self.assert_window_starts_now()  # Infinity no longer disables the cap; NaN no longer fires it at once

    def test_a_first_refusal_in_the_future_counts_as_now(self):
        self.plant(json.dumps({'apiPid': API, 'firstRefusedAt': NOW + 10 * W}))
        self.assert_window_starts_now()

    def test_a_recorded_signal_stays_recorded_whatever_its_value(self):
        for value in ('yes', [], False, NOW + 10 * W):
            with self.subTest(value=value):
                self.setUp(); self.plant(json.dumps({'apiPid': API, 'signalledAt': value}))
                self.assertEqual(self.start(['recovery'], at=NOW), [])
                self.assertEqual(self.killed, [], 'never a second SIGTERM')

    def test_oversize_record_is_not_read(self):
        self.plant(json.dumps({'apiPid': API, 'firstRefusedAt': 1.0, 'pad': 'x' * launcher.HEAL_RECORD_MAX}))
        self.assertEqual(self.read(), {'apiPid': API})
        self.assert_window_starts_now()

    def test_our_own_record_stays_small_even_for_a_bogus_lifecycle(self):
        huge = 'starting' + 'x' * 10000
        self.assertEqual(self.start([huge], api_exits_on_term=False, at=NOW), [s1.API, s1.UI])  # not a busy state
        self.assertLess((self.rt / launcher.HEAL_RECORD).stat().st_size, 512)
        self.assertEqual(self.start([huge], api_exits_on_term=False, at=NOW + 1), [])  # signalledAt still read back
        self.assertEqual([s for p, s in self.killed if p == API], [signal.SIGTERM])

    def test_symlink_is_not_followed(self):
        target = self.rt / 'elsewhere.json'
        target.write_text(json.dumps({'apiPid': API, 'firstRefusedAt': 1.0, 'refusals': 9}))
        (self.rt / launcher.HEAL_RECORD).symlink_to(target)
        self.assertEqual(self.read(), {'apiPid': API})

    def test_fifo_never_blocks_start(self):
        os.mkfifo(self.rt / launcher.HEAL_RECORD)
        result = []
        reader = threading.Thread(target=lambda: result.append(self.read()), daemon=True)
        reader.start(); reader.join(5)
        if reader.is_alive():
            with open(self.rt / launcher.HEAL_RECORD, 'w'):  # unblock the reader before failing
                pass
            self.fail('opening a FIFO record blocked')
        self.assertEqual(result, [{'apiPid': API}])

    def test_directory_or_bad_bytes_never_crash(self):
        for make in (lambda p: p.mkdir(), lambda p: p.write_bytes(b'\xff\xfe{'), lambda p: p.write_text('[' * 100000)):
            with self.subTest(make=make):
                self.setUp(); make(self.rt / launcher.HEAL_RECORD)
                self.assertEqual(self.read(), {'apiPid': API})
                self.assertEqual(self.start(['starting'], at=NOW), [])


if __name__ == '__main__':
    unittest.main()
