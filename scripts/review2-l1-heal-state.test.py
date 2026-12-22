"""REVIEW2 L1 (second half): a leftover API's lifecycle is read before stale-run cleanup.

Mid-operation (starting, stopping, recovery): nothing is stopped and the pid files stay.
Otherwise SIGTERM (its ordinary graceful stop); an API still answering after the wait is never SIGKILLed.
"""
import signal, sys, tempfile, unittest
from unittest import mock
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher

API, UI, OLD = 999102, 999103, 999101


class HealReadsState(unittest.TestCase):
    def runtime(self):
        d = Path(tempfile.mkdtemp())
        for name, pid in (('launcher', OLD), ('api', API), ('ui', UI)):
            (d / (name + '.pid')).write_text(str(pid))
        return d

    def heal(self, rt, states, *, api_exits_on_term=True):
        live, killed, calls = {API, UI}, [], []
        def kill(pid, sig):
            killed.append((pid, sig))
            if sig == signal.SIGKILL or pid == UI or api_exits_on_term: live.discard(pid)
        def request(path, *args, **kwargs):
            # The leftover API's public /health, as the launcher reads it (no injected seam, so a revert is observable).
            self.assertEqual(path, '/health'); calls.append(1); state = states[min(len(calls), len(states)) - 1]
            return {} if state is None else {'ok': True, 'service': 'zeroos-supervisor-api', 'launcherSessionValid': False, 'lifecycle': state}
        with mock.patch.object(launcher, 'request', request):
            healed = launcher.heal_stale_run(rt, alive=lambda pid: pid in live, command_of=lambda pid: str(launcher.ROOT),
                                             kill=kill, sleep=lambda s: None)
        return healed, killed

    def test_mid_operation_api_is_not_stopped(self):
        for state in ('starting', 'stopping'):  # REVIEW2 S1: 'recovery' takes the graceful stop (review2-s1-heal-cap)
            rt = self.runtime()
            healed, killed = self.heal(rt, [state])
            self.assertEqual((healed, killed), ([], []), state)
            self.assertEqual(sorted(p.name for p in rt.iterdir() if p.suffix == '.pid'), ['api.pid', 'launcher.pid', 'ui.pid'], state)

    def test_settled_api_gets_a_graceful_stop(self):
        rt = self.runtime()
        healed, killed = self.heal(rt, ['ready'])
        self.assertEqual(sorted(healed), [API, UI])
        self.assertEqual(sorted(killed), [(API, signal.SIGTERM), (UI, signal.SIGTERM)])
        self.assertEqual(list(rt.iterdir()), [])

    def test_answering_api_after_the_wait_is_never_force_killed(self):
        rt = self.runtime()
        healed, killed = self.heal(rt, ['active', 'stopping'], api_exits_on_term=False)
        self.assertNotIn((API, signal.SIGKILL), killed)
        self.assertIn((API, signal.SIGTERM), killed)
        self.assertTrue((rt / 'api.pid').exists() and (rt / 'launcher.pid').exists(), 'a later Start can heal again')

    def test_unanswering_hung_api_is_still_cleaned_up(self):
        rt = self.runtime()
        healed, killed = self.heal(rt, [None], api_exits_on_term=False)
        self.assertIn((API, signal.SIGKILL), killed)
        self.assertEqual(list(rt.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
