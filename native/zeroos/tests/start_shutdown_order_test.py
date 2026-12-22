"""Actual launcher functions with synthetic HTTP/clock/barriers; no ports/services."""
import io
import sys
import threading
import unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
import launcher
from controller_intents import ControllerIntents


class OrderingTests(unittest.TestCase):
    def setUp(self):
        launcher.requested_exit = False
        # R1 has no ordering object; identical schedules must still demonstrate RED.
        self.order = type(launcher.lifecycle_order)() if hasattr(launcher, 'lifecycle_order') else None
        if self.order is not None:
            self.patch = mock.patch.object(launcher, 'lifecycle_order', self.order)
            self.patch.start()
            self.addCleanup(self.patch.stop)
        self.addCleanup(setattr, launcher, 'requested_exit', False)
        self.calls = []
        self.state = 'off'
        self.completed = False
        # The bound configuration's sealed lifecycle marker (no OFF session or OFF mutation admitted).
        import tempfile
        marker_dir = tempfile.TemporaryDirectory(); self.addCleanup(marker_dir.cleanup)
        self.marker = Path(marker_dir.name) / 'last-session.json'
        self.marker.write_text('{"schemaVersion":1,"state":"clean"}')

    def request(self, path, method='GET', **kw):
        self.calls.append((path, method))
        if path == '/lifecycle/start': self.state = 'starting'
        if path == '/lifecycle/stop':
            # A stop from a started lifecycle completes; a stop at the initial OFF is the Supervisor's no-op.
            self.completed = self.completed or self.state != 'off'; self.state = 'off'
        if path == '/health':
            return {'service': 'zeroos-supervisor-api', 'launcherSessionValid': True, 'lifecycle': self.state, 'shutdownComplete': self.completed}
        return {'lifecycle': self.state}

    def intent(self):
        def exit_requested(): launcher.requested_exit = True
        return ControllerIntents(self.request, lambda: True, io.StringIO(), io.StringIO(),
            start_reader=False, shutdown_requested=exit_requested,
            **({'order': self.order} if self.order is not None else {}))

    def stop(self, intent):
        return intent.handle({'action': 'shutdown', 'nonce': 'confirmed', 'target': None})

    def settle(self, intent):
        with mock.patch.object(launcher, 'owned_api', return_value=True), mock.patch.object(launcher, 'request', self.request), \
             mock.patch.object(launcher.time, 'monotonic', side_effect=[0, 0, 2]), mock.patch.object(launcher.time, 'sleep'), mock.patch.object(launcher, 'log'), \
             mock.patch.object(launcher, 'session_marker_path', self.marker):
            return launcher.graceful_stop(deadline=1, stop_already_requested=intent.stop_requested, stop_reply=intent.stop_reply)

    def test_shutdown_during_owned_api_wait_fences_pending_and_future_start(self):
        entered, resume = threading.Event(), threading.Event()
        result, errors = [], []
        def owned_api(**kw):
            entered.set(); self.assertTrue(resume.wait(2)); return True
        def start():
            try: result.append(launcher.start_zeroos_once())
            except Exception as error: errors.append(error)
        intent = self.intent()
        with mock.patch.object(launcher, 'owned_api', owned_api), mock.patch.object(launcher, 'request', self.request):
            thread = threading.Thread(target=start)
            thread.start(); self.assertTrue(entered.wait(2))
            try: self.assertTrue(self.stop(intent))
            finally: resume.set(); thread.join(2)
            self.assertFalse(thread.is_alive()); self.assertEqual(errors, [])
            self.assertEqual(result, [None], 'pending Start is cancelled, not reported completed')
            self.assertIsNone(launcher.start_zeroos_once())
        self.assertNotIn(('/lifecycle/start', 'POST'), self.calls)
        self.assertTrue(self.settle(intent))
        self.assertEqual(self.calls.count(('/lifecycle/stop', 'POST')), 1)

    def test_irreversible_start_precedes_effective_shutdown(self):
        posted, resume, stop_entered = threading.Event(), threading.Event(), threading.Event()
        result, stopped, errors = [], [], []
        def request(path, method='GET', **kw):
            if path == '/lifecycle/start':
                self.request(path, method, **kw); posted.set(); self.assertTrue(resume.wait(2))
                return {'lifecycle': 'starting'}
            self.assertTrue(resume.is_set(), 'Shutdown delivery must wait for the Start response')
            return self.request(path, method, **kw)
        intent = self.intent(); intent.request = request
        def start():
            try: result.append(launcher.start_zeroos_once())
            except Exception as error: errors.append(error)
        def stop():
            stop_entered.set(); stopped.append(self.stop(intent))
        with mock.patch.object(launcher, 'owned_api', return_value=True), mock.patch.object(launcher, 'request', request):
            start_thread = threading.Thread(target=start); start_thread.start(); self.assertTrue(posted.wait(2))
            stop_thread = threading.Thread(target=stop); stop_thread.start(); self.assertTrue(stop_entered.wait(2))
            resume.set(); start_thread.join(2); stop_thread.join(2)
        self.assertFalse(start_thread.is_alive() or stop_thread.is_alive()); self.assertEqual(errors, [])
        self.assertEqual(result, ['starting']); self.assertEqual(stopped, [True])
        self.assertEqual(self.calls[:2], [('/lifecycle/start', 'POST'), ('/lifecycle/stop', 'POST')])
        self.assertTrue(self.settle(intent)); self.assertEqual(self.calls.count(('/lifecycle/stop', 'POST')), 1)

    def test_cold_start_preserves_normal_one_shot(self):
        with mock.patch.object(launcher, 'owned_api', return_value=True), mock.patch.object(launcher, 'request', self.request):
            self.assertEqual(launcher.start_zeroos_once(), 'starting')
        self.assertEqual(self.calls, [('/lifecycle/start', 'POST')])

    def test_off_and_starting_shutdown_settle_without_duplicate_stop(self):
        for state in ['off', 'starting']:
            with self.subTest(state=state):
                launcher.requested_exit = False
                self.order = type(launcher.lifecycle_order)()
                self.calls = []; self.state = state; self.completed = False; intent = self.intent()
                self.assertTrue(self.stop(intent)); self.assertTrue(self.settle(intent))
                self.assertEqual(self.calls.count(('/lifecycle/stop', 'POST')), 1)

    def test_duplicate_confirmed_shutdown_is_one_logical_flight(self):
        intent = self.intent()
        self.assertTrue(self.stop(intent)); deadline = intent.deadline
        self.assertTrue(self.stop(intent))
        self.assertEqual(intent.deadline, deadline)
        self.assertEqual(self.calls.count(('/lifecycle/stop', 'POST')), 1)

    def test_committed_flight_does_not_acknowledge_a_different_target(self):
        intent = self.intent()
        self.assertTrue(self.stop(intent)); deadline = intent.deadline
        self.assertFalse(intent.handle({'action': 'shutdown', 'nonce': 'different',
            'target': {'requestId': 'other', 'sessionId': 'session'}}))
        self.assertEqual(intent.deadline, deadline)
        self.assertEqual(self.calls.count(('/lifecycle/stop', 'POST')), 1)

if __name__ == '__main__': unittest.main()
