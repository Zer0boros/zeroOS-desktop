"""REVIEW2 H1: lifecycle 'off' alone is never a completed stop. Injected HTTP, clock and marker only."""
import io, json, os, sys, tempfile, unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher
from controller_intents import ControllerIntents

OWNED = {'service': 'zeroos-supervisor-api', 'launcherSessionValid': True}


class Server:
    """Supervisor model: 'off' during an OFF data-root transition; stop() is a no-op there."""
    def __init__(self, *, complete=False, stop_reply='off', after_stop_complete=False, status_refused=False):
        self.complete, self.stop_reply, self.after = complete, stop_reply, after_stop_complete
        self.status_refused, self.calls = status_refused, []
    def request(self, path, method='GET', **kw):
        self.calls.append((path, method))
        if path == '/lifecycle/stop' and method == 'POST':
            self.complete = self.complete or self.after
            return {'lifecycle': self.stop_reply}
        if path == '/health':
            return dict(OWNED, lifecycle='off', shutdownComplete=self.complete)
        if path == '/lifecycle/status':
            return {} if self.status_refused else {'lifecycle': 'off'}
        raise AssertionError(path)
    def stops(self):
        return self.calls.count(('/lifecycle/stop', 'POST'))


class ShutdownProof(unittest.TestCase):
    def marker(self, state):
        d = tempfile.TemporaryDirectory(); self.addCleanup(d.cleanup)
        path = Path(d.name) / 'last-session.json'
        if state is not None:
            path.write_text(json.dumps({'schemaVersion': 1, 'state': state}))
        return path

    def run_stop(self, server, marker, **kw):
        now = [0]
        def sleep(_): now[0] += 1
        with mock.patch.object(launcher, 'owned_api', return_value=True), mock.patch.object(launcher, 'request', server.request), \
             mock.patch.object(launcher.time, 'monotonic', lambda: now[0]), mock.patch.object(launcher.time, 'sleep', sleep), \
             mock.patch.object(launcher, 'log'), mock.patch.object(launcher, 'capture_event'), \
             mock.patch.object(launcher, 'session_marker_path', marker, create=True):
            return launcher.graceful_stop(deadline=10, **kw)

    def test_off_during_transition_is_not_clean_and_sends_exactly_one_stop(self):
        server = Server()  # OFF, not complete, stop is a no-op, marker 'running' (transition admitted)
        self.assertFalse(self.run_stop(server, self.marker('running')))
        self.assertEqual(server.stops(), 1)

    def test_off_with_unsealed_session_waits_for_the_completed_stop(self):
        server = Server(stop_reply='stopping', after_stop_complete=True)
        self.assertTrue(self.run_stop(server, self.marker('running')))
        self.assertEqual(server.stops(), 1)

    def test_completed_stop_is_clean_without_another_stop(self):
        server = Server(complete=True)
        self.assertTrue(self.run_stop(server, self.marker('running')))
        self.assertEqual(server.stops(), 0)

    def test_settled_initial_off_is_clean_after_one_no_op_stop(self):
        for state in ['clean', None]:  # sealed, or nothing ever admitted in this configuration
            with self.subTest(marker=state):
                server = Server(status_refused=True)  # Identity refuses the launcher's Admin status read
                self.assertTrue(self.run_stop(server, self.marker(state)))
                self.assertEqual(server.stops(), 1)

    def test_intent_off_reply_counts_as_the_one_stop(self):
        running = Server()
        self.assertFalse(self.run_stop(running, self.marker('running'), stop_already_requested=True, stop_reply='off'))
        self.assertEqual(running.stops(), 0)
        settled = Server()
        self.assertTrue(self.run_stop(settled, self.marker('clean'), stop_already_requested=True, stop_reply='off'))
        self.assertEqual(settled.stops(), 0)

    def test_marker_must_be_a_sealed_regular_file(self):
        target = self.marker('clean'); link = target.with_name('link.json'); os.symlink(target, link)
        self.assertFalse(launcher.sealed_session_marker(link))
        self.assertFalse(launcher.sealed_session_marker('relative/last-session.json'))
        bad = self.marker(None); bad.write_text('not json')
        self.assertFalse(launcher.sealed_session_marker(bad))

    def test_controller_intent_records_the_off_reply_as_commit_not_completion(self):
        for reply in ['off', 'stopping']:
            with self.subTest(reply=reply):
                out = io.StringIO()
                intent = ControllerIntents(lambda path, method='GET', **kw: {'lifecycle': reply}, lambda: True,
                                           io.StringIO(), out, start_reader=False)
                self.assertTrue(intent.handle({'action': 'shutdown', 'nonce': 'n', 'target': None}))
                self.assertTrue(intent.stop_requested)
                self.assertEqual(intent.stop_reply, reply)


if __name__ == '__main__':
    unittest.main()
