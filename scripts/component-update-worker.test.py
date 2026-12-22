from hashlib import sha256
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import component_update_worker as worker
from installer_component_artifacts import Artifact, ComponentPin


class ComponentWorkerTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='component-worker-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.bytes = b'verified component bytes'
        artifact = Artifact('oMLX.dmg', sha256(self.bytes).hexdigest(), len(self.bytes))
        self.pin = ComponentPin('omlx', '0.8.2', (artifact,))
        self.source = self.root/'selected.dmg'
        self.source.write_bytes(self.bytes)
        self.events = []
        self.effects = []
        self.stage = None
        self.cleanups = []
        self.retention_checks = 0
        self.outcome = 'updated'
        self.prior_verified = False
        self.request = {'operation': 'update', 'component': 'omlx', 'selected': str(self.source)}

    def prepare(self, root, stage, pin):
        self.assertEqual(root, self.root)
        self.assertEqual(pin, self.pin)
        self.stage = stage
        return SimpleNamespace(binding={'slot':'test'}, apply=lambda: self.effect(self.outcome),
                               cleanup=lambda: self.cleanups.append(stage))

    def prepare_recovery(self, root, pin):
        self.assertEqual(root, self.root)
        self.assertEqual(pin, self.pin)
        return SimpleNamespace(binding={'slot':'test','frontier':'publishing'}, apply=lambda: self.effect('recovered'))

    def effect(self, outcome):
        self.effects.append(outcome)
        return outcome

    def prune_retained(self, root):
        self.assertEqual(root, self.root)
        with self.assertRaises(BlockingIOError), worker.component_lock(root):
            self.fail('The component lock did not cover retention.')
        self.retention_checks += 1

    def run_worker(self, callback=None, times=None):
        def approve(_stream, timeout):
            self.assertEqual(timeout, 120)
            value = {'kind': 'approve', 'digest': self.events[-1]['digest']}
            return callback(value) if callback else value
        backend = SimpleNamespace(prepare=self.prepare, prepare_recovery=self.prepare_recovery,
                                  prune_retained=self.prune_retained,
                                  prove_previous=lambda _root: self.prior_verified)
        clock = iter(times or [0, 1])
        with patch.object(worker, 'load_component_pin', return_value=self.pin):
            worker.perform(io.BytesIO(json.dumps(self.request).encode()+b'\n'), self.events.append,
                           self.root, self.root/'release', 'a'*64, now=lambda: next(clock),
                           load=lambda _: backend, await_approval=approve)

    def test_verified_copy_and_one_use_approval(self):
        self.run_worker()
        self.assertEqual(self.effects, ['updated'])
        first = self.events[0]['digest']
        with self.assertRaisesRegex(ValueError, 'cancelled, expired or changed'):
            self.run_worker(lambda value: {**value, 'digest': first})
        self.assertEqual(self.effects, ['updated'])

    def test_denial_and_expiry_leave_destination_alone(self):
        with self.assertRaisesRegex(ValueError, 'cancelled, expired or changed'):
            self.run_worker(lambda value: {**value,'kind':'cancel'})
        with self.assertRaisesRegex(ValueError, 'cancelled, expired or changed'):
            self.run_worker(times=[0,120])
        self.assertEqual(self.effects, [])

    def test_staged_file_change_after_challenge_refuses(self):
        def substitute(value):
            leaf = self.stage/'oMLX.dmg'
            leaf.chmod(0o600)
            leaf.write_bytes(b'other wheel or image')
            leaf.chmod(0o400)
            return value
        with self.assertRaisesRegex(ValueError, 'approved component files changed'):
            self.run_worker(substitute)
        self.assertEqual(self.effects, [])

    def test_recovery_needs_its_own_fresh_approval(self):
        self.request = {'operation': 'recover', 'component': 'omlx'}
        with self.assertRaisesRegex(ValueError, 'cancelled, expired or changed'):
            self.run_worker(lambda value: {**value, 'digest': 'b'*64})
        self.run_worker()
        self.assertEqual(self.effects, ['recovered'])
        self.assertEqual(self.events[-1], {'kind': 'finished', 'result': 'recovered'})

    def test_second_worker_cannot_prepare_while_lock_held(self):
        with worker.component_lock(self.root):
            with self.assertRaises(BlockingIOError):
                self.run_worker()
        self.assertEqual(self.events, [])
        self.assertEqual(self.effects, [])

    def test_cancel_expiry_and_noop_clean_but_success_keeps_its_input(self):
        for cancel, timing in ((lambda row: {**row, 'kind':'cancel'}, None), (None, [0,120])):
            with self.assertRaises(ValueError):
                self.run_worker(cancel, timing)
            self.assertIn(self.stage, self.cleanups)
            self.assertFalse(self.stage.exists())
        self.outcome = 'already-current'
        self.run_worker()
        self.assertIn(self.stage,self.cleanups)
        self.assertFalse(self.stage.exists())
        self.outcome = 'updated'
        self.run_worker()
        self.assertNotIn(self.stage,self.cleanups)
        self.assertTrue(self.stage.is_dir())

    def test_mlx_cancel_and_expiry_discard_only_the_private_wheel_copy(self):
        selection = self.root/'verified-wheels'
        selection.mkdir()
        names = ['mlx-0.32.4-cp312-macosx.whl', 'mlx_lm-0.32.2-py3-none-any.whl']
        artifacts = []
        for name in names:
            data = name.encode()
            (selection/name).write_bytes(data)
            artifacts.append(Artifact(name, sha256(data).hexdigest(), len(data)))
        self.pin = ComponentPin('mlx', '0.32.4', tuple(artifacts))
        self.request = {'operation': 'update', 'component': 'mlx', 'selected': str(selection)}

        for decision, timing in ((lambda row: {**row, 'kind': 'cancel'}, None), (None, [0,120])):
            with self.subTest(timing=timing), self.assertRaisesRegex(ValueError, 'cancelled, expired or changed'):
                self.run_worker(decision, timing)
            self.assertFalse(self.stage.exists())

        def substitute(decision):
            (self.stage/'unrecognized').write_text('preserve')
            return decision

        with self.assertRaisesRegex(ValueError, 'verified component files changed'):
            self.run_worker(substitute)
        self.assertEqual((self.stage/'unrecognized').read_text(), 'preserve')
        self.assertEqual([(selection/name).read_bytes() for name in names], [name.encode() for name in names])
        self.assertEqual(self.effects, [])
        self.assertEqual(self.retention_checks, 0)

    def test_retention_runs_only_under_the_lock_and_cannot_replace_a_verified_result(self):
        self.outcome = 'already-current'
        self.run_worker()
        self.assertEqual(self.retention_checks, 0)

        self.outcome = 'updated'
        self.run_worker()
        self.assertEqual(self.retention_checks, 1)

        with patch.object(self, 'effect', side_effect=ValueError('update failed after approval')):
            with self.assertRaisesRegex(ValueError, 'update failed after approval'):
                self.run_worker()
        self.assertEqual(self.retention_checks, 2)

        self.request = {'operation': 'recover', 'component': 'omlx'}
        with patch.object(self, 'prune_retained', side_effect=ValueError('unverified history')):
            self.run_worker()
        self.assertEqual(self.events[-1], {'kind': 'finished', 'result': 'recovered'})

    def test_replaced_private_input_is_preserved_even_after_refusal(self):
        def replaced(decision):
            (self.stage/'unknown').write_bytes(b'keep')
            return decision
        with self.assertRaisesRegex(ValueError, 'verified component files changed'):
            self.run_worker(replaced)
        self.assertEqual((self.stage/'unknown').read_bytes(),b'keep')
        self.assertEqual(self.effects, [])

    def test_wire_buffers_pipelined_rows_from_a_real_pipe(self):
        reader, writer = os.pipe()
        try:
            os.write(writer, b'{"first":1}\n{"second":2}\n')
            protocol = worker.PipeRows(reader)
            self.assertEqual(worker.read_row(protocol), {'first':1})
            self.assertEqual(worker.await_input(protocol, .2), {'second':2})
        finally:
            os.close(reader)
            os.close(writer)

    def test_unterminated_real_pipe_frame_has_a_deadline(self):
        reader, writer = os.pipe()
        try:
            os.write(writer, b'{"partial":true}')
            with self.assertRaisesRegex(ValueError,'expired'):
                worker.await_input(worker.PipeRows(reader), .03)
        finally:
            os.close(reader)
            os.close(writer)

    def test_worker_maps_type_and_key_failures_to_closed_reply(self):
        for error in (TypeError('test'), KeyError('test')):
            rows = []
            with patch.object(worker, 'qualify_parent', side_effect=error), patch.object(worker, '_send', rows.append):
                self.assertEqual(worker.main(), 1)
            self.assertEqual(rows,[{'kind':'refused'}])

    def test_prior_intact_is_only_reported_for_a_proved_prepublication_refusal(self):
        self.source.write_bytes(b'not the approved bytes')
        with self.assertRaises(ValueError):
            self.run_worker()
        self.assertEqual(self.events, [])
        self.prior_verified = True
        with self.assertRaises(worker.PreviousIntact):
            self.run_worker()
        self.assertEqual(self.events, [])
        self.source.write_bytes(self.bytes)
        with patch.object(self, 'effect', side_effect=ValueError('unknown final state')):
            with self.assertRaisesRegex(ValueError, 'unknown final state'):
                self.run_worker()
        self.assertEqual([event['kind'] for event in self.events], ['approval'])

        wire = []
        with patch.object(worker, 'qualify_parent', return_value=()), \
                patch.object(worker, 'perform', side_effect=worker.PreviousIntact), \
                patch.object(worker, '_send', wire.append):
            self.assertEqual(worker.main(), 1)
        self.assertEqual(wire, [{'kind': 'previous-intact'}])

    def test_substituted_root_does_not_certify_the_previous_version(self):
        self.prior_verified = True
        moved = self.root.with_name(self.root.name+'-prior')
        def substitute(decision):
            self.root.rename(moved)
            self.root.mkdir(mode=0o700)
            return decision
        try:
            with self.assertRaisesRegex(ValueError, 'destination changed'):
                self.run_worker(substitute)
            self.assertEqual([event['kind'] for event in self.events], ['approval'])
            self.assertEqual(self.effects, [])
        finally:
            self.root.rmdir()
            moved.rename(self.root)

    def test_shell_entry_refuses_before_reading_a_request(self):
        script = Path(worker.__file__).resolve()
        result = subprocess.run(['/usr/bin/python3','-B',str(script)],input=b'{}\n',
                                stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout), {'kind':'refused'})
        self.assertEqual(result.stderr, b'')


if __name__ == '__main__':
    unittest.main()
