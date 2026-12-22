"""N14 (SetupScriptEngineer RECEIPT-S2): the REVIEW2 S1/S2 heal outcomes are part of the closed startup-capture
vocabulary, with fixed result words only. Drives heal_stale_run with an opt-in StartupCapture in a temp runtime and
reads its launcher.jsonl. Limit: in main() the stale-run cleanup runs before the capture is opened, so a real Start
records these only once a capture is active at that point (see NORMAL-FIX-NOTE-v5).
Routine-safe: temp folders, injected alive/command_of/kill/sleep and /health; no process is signalled."""
import json, signal, sys, tempfile, unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher

OLD, API, UI = 999601, 999602, 999603


class HealCaptureEvents(unittest.TestCase):
    def heal(self, states, *, api_exits=True, record=None):
        rt = Path(tempfile.mkdtemp())
        for name, pid in (('launcher', OLD), ('api', API), ('ui', UI)):
            (rt / (name + '.pid')).write_text(str(pid))
        if record is not None:
            (rt / launcher.HEAL_RECORD).write_text(json.dumps(dict(record, apiPid=API)))
        live, calls = {API, UI}, []
        def kill(pid, sig):
            if sig == signal.SIGKILL or pid == UI or api_exits: live.discard(pid)
        def request(path, *a, **k):
            calls.append(1); state = states[min(len(calls), len(states)) - 1]
            return {} if state is None else {'ok': True, 'service': 'zeroos-supervisor-api', 'launcherSessionValid': False, 'lifecycle': state}
        cap = launcher.StartupCapture(rt)
        with mock.patch.object(launcher, 'capture', cap), mock.patch.object(launcher, 'request', request):
            launcher.heal_stale_run(rt, alive=lambda pid: pid in live, command_of=lambda pid: str(launcher.ROOT), kill=kill, sleep=lambda s: None)
        return [json.loads(l) for l in cap.path.read_text().splitlines()]

    def events(self, rows):
        return [(r['event'], r.get('result')) for r in rows if r['event'].startswith('stale_run_heal')]

    def test_vocabulary(self):
        self.assertTrue({'stale_run_heal_refused', 'stale_run_heal_cap_reached'} <= launcher.CAPTURE_EVENTS)

    def test_refused_while_stopping_is_recorded_with_its_word(self):
        self.assertEqual(self.events(self.heal(['stopping'])), [('stale_run_heal_refused', 'stopping')])

    def test_refused_while_starting_is_recorded(self):
        self.assertEqual(self.events(self.heal(['starting'])), [('stale_run_heal_refused', 'starting')])

    def test_cap_reached_is_recorded(self):
        rows = self.heal(['starting', None, None], record={'firstRefusedAt': 0, 'refusals': 3})
        self.assertIn(('stale_run_heal_cap_reached', 'starting'), self.events(rows))

    def test_already_signalled_and_still_stopping_are_recorded(self):
        self.assertEqual(self.events(self.heal(['starting'], record={'signalledAt': 1})), [('stale_run_heal_refused', 'already_signalled')])
        rows = self.heal(['recovery', 'stopping', 'stopping'], api_exits=False)
        self.assertIn(('stale_run_heal_refused', 'still_stopping'), self.events(rows))

    def test_an_unknown_result_word_is_dropped(self):
        rt = Path(tempfile.mkdtemp()); cap = launcher.StartupCapture(rt)
        cap.event('stale_run_heal_refused', result='/Users/someone/x')
        rows = [json.loads(l) for l in cap.path.read_text().splitlines()]
        self.assertEqual([r.get('result') for r in rows if r['event'] == 'stale_run_heal_refused'], [None])


if __name__ == '__main__':
    unittest.main()
