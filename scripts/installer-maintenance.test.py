"""Disposable APFS transactions and a private loopback health fixture."""
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from threading import Thread
import unittest
from unittest.mock import patch

import installer_maintenance_checkpoint as checkpoint
from installer_maintenance_health import ExpectedHealth, verify_maintenance_health
from installer_startup import StartupFailure
import installer_transaction as journal


class PowerLoss(BaseException):
    pass


class AccidentalState(Exception):
    pass


def digest(value):
    return hashlib.sha256(value).hexdigest()


class MaintenanceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if sys.platform != 'darwin':
            raise unittest.SkipTest('These transaction fixtures require the macOS APFS clone and no-replace rename.')

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='zeroos-maintenance-', dir=os.environ.get('TMPDIR') or '/private/tmp')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.live = self.root/'live-data'
        self.live.mkdir(mode=0o700)
        self.payload = self.live/'conversations.json'
        self.payload.write_text('baseline')
        self.identity = self.live/'identity'
        self.identity.mkdir(mode=0o700)
        (self.identity/'store.json').write_text('{"pairings":["synthetic"]}')
        history = self.root/'history'
        history.mkdir(mode=0o700)
        self.receipt = history/'1cd45870-af65-4595-8702-ab0e81ced236.json'
        self.operation = self.root/('.zeroos-installer-checkpoint-' + self.receipt.stem)
        self.anchors = ['synthetic update with private maintenance']
        self.moves = []
        for step in journal.STEPS:
            role = step.split('-', 1)[1]
            active = self.root/role
            direction = step.split('-', 1)[0]
            source, target = (active, self.root/step) if direction == 'retain' else (self.root/step, active)
            source.mkdir(mode=0o700)
            (source/'payload').write_text(step)
            self.moves.append(journal.Move(step, source, target))
        journal.begin(self.receipt, self.moves, anchors=self.anchors)
        self.state = []

    def restore(self):
        result = checkpoint.restore_checkpoint(self.receipt, self.live, assert_retired=self.retired)
        self.state.append(result)

    def retired(self):
        if getattr(self, 'worker', None) is not None and self.worker.poll() is None:
            raise AccidentalState('The synthetic maintenance child is still running.')

    def mutate(self):
        # This exact child touches only one file in the synthetic selected root
        # and has no other subprocess or any network authority.
        cmd = [sys.executable, '-I', '-B', '-c',
               "from pathlib import Path;import sys;Path(sys.argv[1]).write_text('candidate-written')",
               str(self.payload)]
        with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as self.worker:
            self.assertEqual(self.worker.wait(timeout=10), 0)

    def assert_restored(self):
        self.assertEqual(journal.report(self.receipt)['state'], 'rolled-back')
        self.assertEqual(self.payload.read_text(), 'baseline')
        self.assertEqual((self.identity/'store.json').read_text(), '{"pairings":["synthetic"]}')
        for role in ('controller', 'viewer'):
            self.assertEqual((self.root/role/'payload').read_text(), 'retain-'+role)
        self.assertEqual((self.operation/'failed-data/conversations.json').read_text(), 'candidate-written')

    def test_rejected_start_restores_data_and_both_apps_and_preserves_failed_bytes(self):
        checkpoint.prepare_checkpoint(self.receipt, self.live)

        def unhealthy():
            self.mutate()
            raise StartupFailure('startup-unhealthy')

        with self.assertRaisesRegex(ValueError, 'rolled back'):
            journal.publish(self.receipt, self.moves, anchors=self.anchors, check_startup=unhealthy, verify_originals=self.restore)
        self.assertEqual(self.state, ['data-restored'])
        self.assert_restored()

    def test_unsupported_probe_output_cannot_block_restoring_the_old_tree(self):
        checkpoint.prepare_checkpoint(self.receipt, self.live)

        def unhealthy():
            self.mutate()
            (self.live/'candidate-link').symlink_to(self.root/'controller')
            raise StartupFailure('startup-unhealthy')

        with self.assertRaisesRegex(ValueError, 'rolled back'):
            journal.publish(self.receipt, self.moves, anchors=self.anchors, check_startup=unhealthy, verify_originals=self.restore)
        self.assert_restored()
        self.assertFalse(os.path.lexists(self.live/'candidate-link'))
        self.assertTrue((self.operation/'failed-data/candidate-link').is_symlink())

    def test_success_leaves_stopped_clone_and_prevents_snapshot_restore(self):
        checkpoint.prepare_checkpoint(self.receipt, self.live)
        journal.publish(self.receipt, self.moves, anchors=self.anchors, check_startup=self.mutate, verify_originals=self.restore)
        self.assertEqual(journal.report(self.receipt)['state'], 'committed')
        self.assertEqual((self.operation/'snapshot/conversations.json').read_text(), 'baseline')
        self.assertEqual(self.payload.read_text(), 'candidate-written')
        with self.assertRaisesRegex(ValueError, 'uncommitted'):
            self.restore()
        self.assertEqual(self.payload.read_text(), 'candidate-written')

    def test_pre_start_failure_never_renames_original_root(self):
        checkpoint.prepare_checkpoint(self.receipt, self.live)
        root_id = self.live.stat().st_ino

        def never_starts():
            self.fail('An app publication failure must precede startup.')

        with patch.object(journal, '_rename', side_effect=OSError('simulated publication failure')), \
                self.assertRaisesRegex(ValueError, 'rolled back'):
            journal.publish(self.receipt, self.moves, anchors=self.anchors,
                            check_startup=never_starts, verify_originals=self.restore)
        self.assertEqual(self.state, ['data-unchanged'])
        self.assertEqual(root_id, self.live.stat().st_ino)

    def replay_after_rename(self, name):
        checkpoint.prepare_checkpoint(self.receipt, self.live)
        rename = journal._rename

        def lose_power(source, destination, expected):
            rename(source, destination, expected)
            if destination.name == name:
                raise PowerLoss()

        def unhealthy():
            self.mutate()
            raise StartupFailure('startup-unhealthy')

        with patch.object(journal, '_rename', side_effect=lose_power), self.assertRaises(PowerLoss):
            journal.publish(self.receipt, self.moves, anchors=self.anchors, check_startup=unhealthy, verify_originals=self.restore)
        self.assertEqual(journal.report(self.receipt)['state'], 'rolling-back')
        journal.recover(self.receipt, self.moves, anchors=self.anchors, verify_originals=self.restore)
        journal.recover(self.receipt, self.moves, anchors=self.anchors, verify_originals=self.restore)
        self.assertEqual(self.state, ['data-restored'])
        self.assert_restored()

    def test_replay_after_retaining_failed_data(self):
        self.replay_after_rename('failed-data')

    def test_replay_after_placing_verified_clone(self):
        self.replay_after_rename('live-data')

    def test_tampered_checkpoint_keeps_failed_live_and_does_not_restore_apps(self):
        checkpoint.prepare_checkpoint(self.receipt, self.live)

        def unhealthy():
            self.mutate()
            (self.operation/'snapshot/conversations.json').write_text('tampered clone')
            raise StartupFailure('startup-unhealthy')

        with self.assertRaisesRegex(ValueError, 'incomplete'):
            journal.publish(self.receipt, self.moves, anchors=self.anchors, check_startup=unhealthy, verify_originals=self.restore)
        self.assertEqual(journal.report(self.receipt)['state'], 'rollback-incomplete')
        self.assertEqual(self.payload.read_text(), 'candidate-written')
        self.assertEqual((self.root/'controller/payload').read_text(), 'publish-controller')
        self.assertEqual((self.root/'retain-controller/payload').read_text(), 'retain-controller')
        self.assertFalse((self.operation/'failed-data').exists())

    def test_unknown_data_occupant_is_preserved(self):
        checkpoint.prepare_checkpoint(self.receipt, self.live)

        def unhealthy():
            self.live.rename(self.root/'fixture-original')
            self.live.mkdir(mode=0o700)
            self.payload.write_text('unknown occupant')
            raise StartupFailure('startup-unhealthy')

        with self.assertRaisesRegex(ValueError, 'incomplete'):
            journal.publish(self.receipt, self.moves, anchors=self.anchors, check_startup=unhealthy, verify_originals=self.restore)
        self.assertEqual(self.payload.read_text(), 'unknown occupant')
        self.assertEqual((self.root/'fixture-original/conversations.json').read_text(), 'baseline')
        self.assertEqual(journal.report(self.receipt)['state'], 'rollback-incomplete')

    def test_active_child_blocks_snapshot_and_app_reversal(self):
        checkpoint.prepare_checkpoint(self.receipt, self.live)
        cmd = [sys.executable, '-I', '-B', '-c', 'import time;time.sleep(30)']

        def still_live():
            raise StartupFailure('startup-timeout')

        with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as self.worker:
            try:
                with self.assertRaisesRegex(ValueError, 'incomplete'):
                    journal.publish(self.receipt, self.moves, anchors=self.anchors, check_startup=still_live, verify_originals=self.restore)
                self.assertEqual(journal.report(self.receipt)['state'], 'rollback-incomplete')
                self.assertFalse((self.operation/'failed-data').exists())
                self.assertEqual(self.payload.read_text(), 'baseline')
            finally:
                self.worker.terminate()
                self.worker.wait(timeout=10)
        journal.recover(self.receipt, self.moves, anchors=self.anchors, verify_originals=self.restore)
        self.assertEqual(journal.report(self.receipt)['state'], 'rolled-back')
        self.assertEqual(self.state, ['data-restored'])
        self.assertEqual(self.payload.read_text(), 'baseline')

    def test_checkpoint_refuses_extended_attributes_and_acls(self):
        commands = (
            ['/usr/bin/xattr', '-w', 'com.zeroos.checkpointFixture', 'fixture', str(self.live)],
            ['/usr/bin/xattr', '-d', 'com.zeroos.checkpointFixture', str(self.live)],
            ['/bin/chmod', '+a', 'everyone allow read', str(self.payload)],
        )
        subprocess.run(commands[0], check=True)
        with self.assertRaisesRegex(ValueError, 'unsupported metadata'):
            checkpoint.prepare_checkpoint(self.receipt, self.live)
        subprocess.run(commands[1], check=True)
        subprocess.run(commands[2], check=True)
        with self.assertRaisesRegex(ValueError, 'unsupported metadata'):
            checkpoint.prepare_checkpoint(self.receipt, self.live)
        self.assertFalse(self.operation.exists())

    def test_checkpoint_refuses_a_leaf_replaced_with_fifo_during_open(self):
        original = os.open
        replaced = False

        def change_leaf(path, flags, *args, **kwargs):
            nonlocal replaced
            if path == self.payload.name and not replaced:
                self.assertTrue(flags & os.O_NONBLOCK, 'A malicious FIFO would block this open.')
                self.payload.unlink()
                os.mkfifo(self.payload)
                replaced = True
            return original(path, flags, *args, **kwargs)

        with patch.object(os, 'open', side_effect=change_leaf), \
                self.assertRaisesRegex(ValueError, 'changed while reading'):
            checkpoint.prepare_checkpoint(self.receipt, self.live)
        self.assertTrue(replaced)
        self.assertFalse(self.operation.exists())

    def test_linked_data_cannot_be_checkpointed(self):
        (self.live/'link').symlink_to(self.root/'controller')
        with self.assertRaisesRegex(ValueError, 'without links'):
            checkpoint.prepare_checkpoint(self.receipt, self.live)
        self.assertFalse(self.operation.exists())


class HealthTests(unittest.TestCase):
    def setUp(self):
        self.challenge = 'b' * 64
        self.zeroos = b'<h1>zeroOS synthetic frontend</h1>'
        self.zer0 = b'<h1>ZER0 synthetic frontend</h1>'
        self.expected = ExpectedHealth('a' * 64, 2, 3, 2, digest(self.zeroos), digest(self.zer0))

    def endpoint(self, route, body, *, challenge=None, status=200, duplicate=False, length=None, pause=0):
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_GET(self):
                if self.path != route or self.headers.get('X-zeroOS-maintenance') != owner.challenge:
                    self.send_error(404)
                    return
                if pause:
                    time.sleep(pause)
                self.send_response(status)
                self.send_header('X-zeroOS-maintenance', challenge or owner.challenge)
                if duplicate:
                    self.send_header('X-zeroOS-maintenance', challenge or owner.challenge)
                self.send_header('Content-Length', str(len(body) if length is None else length))
                try:
                    self.end_headers()
                    self.wfile.write(body)
                except OSError:
                    # The installer closes the socket on deadline expiry.
                    pass

        server = HTTPServer(('127.0.0.1', 0), Handler)
        thread = Thread(target=server.serve_forever, kwargs={'poll_interval':0.01}, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server.server_port

    def ports(self, *, facts=None, html=None, **kwargs):
        raw = json.dumps(self.expected.facts() if facts is None else facts).encode()
        return (self.endpoint('/__zeroos_installer/health', raw, **kwargs), self.endpoint('/', self.zeroos),
                self.endpoint('/', self.zer0 if html is None else html))

    def test_owned_loopback_facts_and_both_routes_match(self):
        verify_maintenance_health(self.ports(), self.challenge, self.expected)

    def test_different_pairings_identity_or_schema_each_refuse_health(self):
        for field, value in (('pairings', True), ('pairings', 1), ('identity', 'd'*64), ('identitySchema',4), ('dataSchema',3)):
            with self.subTest(field=field, value=value):
                facts = self.expected.facts()
                facts[field] = value
                with self.assertRaisesRegex(StartupFailure, 'startup-unhealthy'):
                    verify_maintenance_health(self.ports(facts=facts), self.challenge, self.expected)

    def test_stale_challenge_extra_header_and_unexpected_routes_refuse(self):
        for kwargs in ({'challenge':'a'*64}, {'duplicate':True}, {'status':302}, {'html':b'foreign page'}, {'length':5000}):
            with self.subTest(args=kwargs), self.assertRaisesRegex(StartupFailure, 'startup-unhealthy'):
                verify_maintenance_health(self.ports(**kwargs), self.challenge, self.expected)

    def test_stalled_probe_hits_the_deadline(self):
        ports = self.ports(pause=0.25)
        with self.assertRaisesRegex(StartupFailure, 'startup-timeout'):
            verify_maintenance_health(ports, self.challenge, self.expected, timeout=0.1)

    def test_duplicate_json_and_bad_ports_are_rejected(self):
        raw = json.dumps(self.expected.facts()).encode()
        ambiguous = raw[:-1] + b', "pairings": 2}'
        ports = (self.endpoint('/__zeroos_installer/health', ambiguous), self.endpoint('/', self.zeroos), self.endpoint('/', self.zer0))
        with self.assertRaisesRegex(StartupFailure, 'startup-unhealthy'):
            verify_maintenance_health(ports, self.challenge, self.expected)
        for bad in ((ports[0], ports[0], ports[1]), (80, ports[1], ports[2]), ('example.net', ports[1], ports[2])):
            with self.assertRaisesRegex(ValueError, 'bound maintenance'):
                verify_maintenance_health(bad, self.challenge, self.expected)


if __name__ == '__main__':
    unittest.main()
