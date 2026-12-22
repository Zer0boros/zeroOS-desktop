"""REVIEW2 S1 (BackendAuditor on a9a08d3): no leftover API state blocks Start forever.

- 'recovery' gets the ordinary graceful signal stop at once, and Start proceeds.
- 'starting' refuses at first; once HEAL_REFUSAL_WINDOW has passed since the first refusal (recorded per
  API pid) it gets the graceful stop too. ('stopping' is never signalled: REVIEW2 S2, review2-s2-*.test.py.)
- An API is signalled at most once and is never SIGKILLed while it answers.
"""
import json, signal, sys, tempfile, unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher

API, UI, OLD = 999202, 999203, 999201


class HealCap(unittest.TestCase):
    def setUp(self):
        self.rt = Path(tempfile.mkdtemp())
        for name, pid in (('launcher', OLD), ('api', API), ('ui', UI)):
            (self.rt / (name + '.pid')).write_text(str(pid))
        self.live, self.killed, self.now = {API, UI}, [], [1000.0]

    def start(self, states, *, api_exits_on_term=True, at=None):
        if at is not None: self.now[0] = at
        calls = []
        def kill(pid, sig):
            self.killed.append((pid, sig))
            if sig == signal.SIGKILL or pid == UI or api_exits_on_term: self.live.discard(pid)
        def request(path, *args, **kwargs):
            self.assertEqual(path, '/health'); calls.append(1); state = states[min(len(calls), len(states)) - 1]
            return {} if state is None else {'ok': True, 'service': 'zeroos-supervisor-api', 'launcherSessionValid': False, 'lifecycle': state}
        with mock.patch.object(launcher, 'request', request), mock.patch.object(launcher.time, 'time', lambda: self.now[0]):
            return launcher.heal_stale_run(self.rt, alive=lambda pid: pid in self.live, command_of=lambda pid: str(launcher.ROOT),
                                           kill=kill, sleep=lambda s: None)

    def record(self):
        path = self.rt / launcher.HEAL_RECORD
        return json.loads(path.read_text()) if path.exists() else None

    def test_recovery_gets_the_graceful_stop_and_start_proceeds(self):
        healed = self.start(['recovery'])
        self.assertEqual(sorted(healed), [API, UI])
        self.assertIn((API, signal.SIGTERM), self.killed)
        self.assertNotIn((API, signal.SIGKILL), self.killed)
        self.assertEqual(list(self.rt.iterdir()), [], 'pid files and record cleared, so the new launch goes on')

    def test_busy_states_refuse_first_then_are_not_blocked_forever(self):
        for state in ('starting',):  # REVIEW2 S2: 'stopping' never takes the cap
            with self.subTest(state=state):
                self.setUp()
                self.assertEqual(self.start([state], at=1000.0), [])
                self.assertEqual(self.start([state], at=1000.0 + launcher.HEAL_REFUSAL_WINDOW - 1), [])
                self.assertEqual(self.killed, [])
                record = self.record()
                self.assertEqual((record['apiPid'], record['refusals'], record['lastState'], record['firstRefusedAt']), (API, 2, state, 1000.0))
                healed = self.start([state], at=1000.0 + launcher.HEAL_REFUSAL_WINDOW)
                self.assertEqual(sorted(healed), [API, UI])
                self.assertEqual(sorted(self.killed), [(API, signal.SIGTERM), (UI, signal.SIGTERM)])
                self.assertEqual(list(self.rt.iterdir()), [])

    def test_signalled_api_that_still_answers_is_never_signalled_again(self):
        self.start(['ready', 'stopping'], api_exits_on_term=False)  # graceful stop requested; it keeps answering
        self.assertEqual(self.killed.count((API, signal.SIGTERM)), 1)
        self.assertIsNotNone(self.record()['signalledAt'])
        for later in (2000.0, 9000.0):
            self.assertEqual(self.start(['recovery'], api_exits_on_term=False, at=later), [])
        self.assertEqual(self.killed.count((API, signal.SIGTERM)), 1, 'its SIGTERM handler runs once; a second would end it at once')
        self.assertNotIn((API, signal.SIGKILL), self.killed)
        self.assertTrue((self.rt / 'api.pid').exists())

    def test_a_record_for_another_pid_does_not_carry_over(self):
        (self.rt / launcher.HEAL_RECORD).write_text(json.dumps({'apiPid': 1234, 'firstRefusedAt': 0, 'signalledAt': 1}))
        self.assertEqual(self.start(['starting'], at=1000.0), [])
        self.assertEqual(self.record()['apiPid'], API)
        self.assertEqual(self.killed, [])


if __name__ == '__main__':
    unittest.main()
