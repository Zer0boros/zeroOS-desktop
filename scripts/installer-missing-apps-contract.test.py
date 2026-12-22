"""Contract tests for historical placement, floor observations and Finder progress."""
from contextlib import nullcontext
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import runpy
import unittest
from unittest.mock import Mock, patch
from uuid import UUID

import installer_finder as finder
import installer_floor_admission as floor
import installer_floor_history as floor_history
import installer_maintenance_engine as maintenance
import installer_missing_apps_admission as admission
import installer_missing_apps_history as history
import installer_missing_apps_writer as writer
import installer_production_issuer as issuer
import installer_update_scope as scopes
from installer_missing_apps_progress import NativePlacementProgress
from installer_missing_apps_space import Footprint, placement_budgets


class Fixture(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.scratch = Path(scratch.name).resolve()
        root = self.scratch / 'installer-cutover'
        root.mkdir(mode=0o700)
        stores = root / 'v2'
        stores.mkdir(mode=0o700)
        for folder in ('maintenance-history', 'publications', 'checkpoints'):
            (stores / folder).mkdir(mode=0o700)
        driver = SimpleNamespace(data=self.scratch/'data', config=self.scratch/'config',
                                 applications=self.scratch/'Applications', require_custody=nullcontext)
        for folder in (driver.data, driver.config, driver.applications):
            folder.mkdir(mode=0o700)
        self.engine = SimpleNamespace(root=root, history=stores/'maintenance-history', scope_key=b'k'*32,
                                      driver=driver, data=driver.data, pending=root/'pending.json')
        self.engine._path = lambda tx: self.engine.history / (tx + '.json')
        self.engine._stamp_path = lambda plan: driver.data / ('door-' + plan.transaction)
        self.engine._root_identity = lambda: [1, 2]
        self.engine._release_scope = lambda: [3, 4]
        self.engine._has_stamp = lambda row, plan: False
        self.engine.assert_abandoned_preparation = lambda tx: None
        self.key = b'k'*32
        self.enrollment = 'e'*64
        self.volume = SimpleNamespace(identity_at=lambda path: ('fixture-volume', path.stat().st_ino))
        helper = 'c'*64 + ':' + 'd'*40
        self.package = (self.scratch/'package', 'a'*64, helper)
        self.prior = (None, 'b'*64, helper)

    def record(self, path, value):
        path.write_bytes(maintenance.canonical(value))
        path.chmod(0o600)

    def tx(self, ordinal):
        return UUID(finder.receipt_for(self.package, self.prior, ordinal)[:-5]).hex

    def scope(self, ordinal, action='update-apps-absent', *, packages=None, data=None, config=None):
        tx = self.tx(ordinal)
        value = {'schema': 1 if action == 'update' else 3, 'transaction': tx,
                 'packages': [list(pins) for pins in (packages or (self.package[1:], self.prior[1:]))],
                 'selected': {'data': str(data or self.engine.data),
                              'config': str(config or self.engine.driver.config), 'zvid': [False, None]}}
        if action != 'update':
            value['action'] = action
        self.record(self.engine.history/(tx+'.scope'), {'body': value, 'mac': scopes._scope_mac(self.key, value)})
        return scopes.read_enrolled_scope(self.engine.history, tx, self.key, allow_missing_apps=True)

    def next(self):
        return admission._next_receipt(self.engine, self.package, self.prior)


class OrdinalEvidence(Fixture):
    def test_only_a_contiguous_prefix_of_valid_scopes_advances(self):
        # B06. Both scopes are readable individually. Only the gap differs.
        self.scope(1, 'update')
        with self.assertRaises(maintenance.CutoverRefusal):
            self.next()
        self.scope(0, 'update')
        self.assertEqual(self.next(), finder.receipt_for(self.package, self.prior, 2))

    def test_exhausting_all_valid_ordinals_holds(self):
        # RS-R14
        for ordinal in range(finder.MAX_ATTEMPTS):
            self.scope(ordinal, 'update')
        with self.assertRaises(maintenance.CutoverRefusal):
            self.next()

    def test_ordinary_preparation_binds_package_helpers_and_selected_paths(self):
        # RS-R2, RS-R3. Receipt naming alone does not bind helper pins or selections.
        self.scope(0, 'update')
        self.assertEqual(self.next(), finder.receipt_for(self.package, self.prior, 1))
        other = ('f'*64 + ':' + 'f'*40)
        for change in ({'packages': ((self.package[1], other), self.prior[1:])},
                       {'packages': (self.package[1:], (self.prior[1], other))},
                       {'data': self.scratch/'other-data'}, {'config': self.scratch/'other-config'}):
            with self.subTest(change=change):
                self.scope(0, 'update', **change)
                with self.assertRaises(maintenance.CutoverRefusal):
                    self.next()

    def test_ordinary_journal_must_match_action_source_and_destination(self):
        # RS-R10 and RS-R11
        scope = self.scope(0, 'update')
        self.record(self.engine._path(scope.transaction), {})
        plan = dict(previous=self.prior[1], target=self.package[1], action='update')
        self.engine.report = lambda tx: {'state': 'aborted'}
        self.engine._read = lambda tx: ({}, SimpleNamespace(**plan))
        self.assertEqual(self.next(), finder.receipt_for(self.package, self.prior, 1))
        for key, other in [('previous', 'f'*64), ('target', 'f'*64), ('action', 'place-apps')]:
            with self.subTest(field=key), patch.dict(plan, {key: other}), self.assertRaises(maintenance.CutoverRefusal):
                self.next()
        self.engine.report = lambda tx: {'state': 'committed'}
        with self.assertRaises(maintenance.CutoverRefusal):
            self.next()

    def test_only_matching_aborted_forward_placement_advances(self):
        # B07, B19. The history reader supplies the authenticated row to this caller.
        scope = self.scope(0)
        self.record(self.engine._path(scope.transaction), {})
        row = {'events': ['approved','aborted'], 'scope': {'releases': [3, 4]}}
        plan = SimpleNamespace(action=scope.action)
        self.engine.read_history_journal = lambda tx: (row, plan, None)
        self.assertEqual(self.next(), finder.receipt_for(self.package, self.prior, 1))
        with patch.dict(row, events=['approved','committed']), self.assertRaises(maintenance.CutoverRefusal):
            self.next()
        plan.action = 'place-apps'
        with self.assertRaises(maintenance.CutoverRefusal):
            self.next()


class TerminalEvidence(Fixture):
    def prepare(self, ordinal=0):
        self.scope_value = self.scope(ordinal)
        self.plan = SimpleNamespace(transaction=self.scope_value.transaction, action=self.scope_value.action,
                                    previous=self.prior[1], target=self.package[1])
        self.row = {'events': ['approved','aborted'], 'reason': 'interrupted', 'checkpoint': None,
                    'root': self.engine._root_identity(), 'scope': {'releases': self.engine._release_scope()}}
        self.record(self.engine._path(self.plan.transaction), {})
        self.engine._decode_authenticated_journal = lambda *args: (self.row, self.plan)

    def read(self):
        return history.read_terminal_placement(self.engine, self.scope_value, self.key, self.volume, self.enrollment)

    def test_reading_a_terminal_ordinal_requires_every_predecessor(self):
        # B11. Both predecessor scopes are valid authentications for the stated selection.
        self.prepare(1)
        self.scope(0)
        self.assertIsNone(self.read()[2])
        self.scope(0, config=self.scratch/'another-config')
        with self.assertRaises(maintenance.CutoverRefusal):
            self.read()

    def test_a_no_effects_abort_has_no_checkpoint_or_residual_stage(self):
        # B09, B10, B16. This tests the history consumer after journal decoding.
        self.prepare()
        self.assertIsNone(self.read()[2])
        with patch.dict(self.row, checkpoint='f'*64), self.assertRaises(maintenance.CutoverRefusal):
            self.read()
        with patch.dict(self.row, events=['approved']), self.assertRaises(maintenance.CutoverRefusal):
            self.read()
        stage = self.engine.driver.applications / ('.zeroos-stage-' + str(UUID(hex=self.plan.transaction)))
        stage.mkdir()
        with self.assertRaises(maintenance.CutoverRefusal):
            self.read()
        self.assertTrue(stage.is_dir())

    def test_pending_reader_requires_terminal_proof_and_refuses_a_placement_marker_first(self):
        # B22 and B12. Check the pending reader directly so another start check cannot mask it.
        self.prepare()
        call = lambda: issuer._pending_enrolled_attempt(self.engine, self.key, self.volume, self.enrollment)
        self.assertIsNone(call())
        with patch.object(history, 'read_terminal_placement', side_effect=maintenance.CutoverRefusal('unfinished')):
            with self.assertRaises(maintenance.CutoverRefusal):
                call()
        self.record(self.engine.pending, {'transaction': self.plan.transaction})
        with patch.object(history, 'read_terminal_placement', wraps=history.read_terminal_placement) as read:
            with self.assertRaises(maintenance.CutoverRefusal):
                call()
            read.assert_not_called()


class FloorEvidence(Fixture):
    def test_floor_history_preserves_same_release_action(self):
        # B15
        tx = self.tx(0)
        plan = SimpleNamespace(action='place-apps', previous=self.package[1], target=self.package[1])
        row = {'events': ['approved','aborted'], 'binding': 'b'*64, 'checkpoint': None,
               'scope': {'releases': [3, 4], 'data': [2, 1], 'config': [2, 3]}}
        self.engine.read_history_journal = lambda tx: (row, plan, None)
        attempt = floor_history._terminal(self.engine, self.key, self.volume, self.enrollment, tx, [3,4])
        self.assertEqual((attempt.state, attempt.action), ('aborted', 'place-apps'))

    def test_only_a_forward_attempt_may_own_the_floor_witness_temporary(self):
        # B05. The terminal state and checks-passed observation are otherwise identical.
        tx = self.tx(0)
        store = SimpleNamespace(witnesses={}, scratch=((False, 'temporary', tx),))
        attempt = SimpleNamespace(tx=tx, reached_checks_passed=True, state='rolled-back', action='update-apps-absent')
        observed = SimpleNamespace(attempts=[attempt])
        floor._verified_scratch(store, observed)
        attempt.action = 'place-apps'
        with self.assertRaises(maintenance.CutoverRefusal):
            floor._verified_scratch(store, observed)


class PresentationAndBudget(Fixture):
    def test_retry_rechecks_durable_selection_and_acknowledges_first_poll_cancel(self):
        # B08 and B17, through the same normal enrolled writer fixture as the original placement.
        helpers = runpy.run_path(str(Path(writer.__file__).with_name('installer-enrolled-floor-writer.test.py')))
        case = helpers['EnrolledFloorWriterTests']()
        self.addCleanup(case.doCleanups)
        case.setUp()

        def after_abort(stopped, delivery, running):
            self.assertEqual(case._admit(delivery, real_runtime=True).kind, 'same-release')
            original = admission._next_receipt

            def observed_previous_selection(engine, package, previous, *, latest_abort=None):
                name = original(engine, package, previous, latest_abort=latest_abort)
                self.assertEqual(len(latest_abort), 1)
                identifier = list(latest_abort[0]['data'])
                identifier[1] += 1
                latest_abort[0] = dict(latest_abort[0], data=identifier)
                return name

            # Vary only the verified prior observation at the caller boundary.
            with patch.object(admission, '_next_receipt', observed_previous_selection):
                with self.assertRaises(maintenance.CutoverRefusal):
                    case._admit(delivery, real_runtime=True)

            retry = replace(stopped, receipt=finder.receipt_for(stopped.incoming, stopped.previous, 1))
            frames = []
            def exchange(frame):
                verb = frame.split()[-1]
                frames.append(verb)
                return 2 if verb == b'poll' else 1

            def progress(action, pin):
                return NativePlacementProgress(action, pin, exchange=exchange)

            before = case._tree()
            with patch('installer_missing_apps_progress.NativePlacementProgress', progress):
                result = case._run_placement(retry, delivery, running, None)
            self.assertEqual((result['state'], result['reason'], result['events']),
                             ('not-started', 'interrupted', []))
            self.assertEqual(frames, [b'begin', b'poll', b'accept', b'cancelled', b'finish'])
            self.assertEqual(case._tree(), before)

        case._complete_missing_apps(False, after_abort=after_abort)

    def test_installed_is_emitted_only_for_closed_stamped_handoff(self):
        # B13, including direct consumer states filtered by the ordinary settlement path.
        tx = self.tx(0)
        valid = dict(transaction=tx, state='committed', reason='handoff', stamped=True)
        for closed, changes, emits in [(True, {}, True), (False, {}, False), (True, {'reason':'stop'}, False),
                (True, {'stamped':False}, False), (True, {'transaction':self.tx(1)}, False)]:
            with self.subTest(closed=closed, changes=changes):
                frames = []
                ui = NativePlacementProgress('place-apps', 'a'*64, exchange=frames.append)
                if closed:
                    ui.close()
                frames.clear()
                ui.outcome(dict(valid, **changes), tx)
                self.assertEqual(frames, [ui.prefix+b'installed'] if emits else [])

    def test_native_approval_codes_and_pins_match_the_requested_variant(self):
        # B20. Exercise the Python native bridge without opening a native panel.
        callback = Mock(return_value=1)
        library = SimpleNamespace(zeroos_installer_approve_missing_apps=callback)
        with patch.object(issuer.ctypes, 'CDLL', return_value=library):
            for action, code in [('place-apps', 1), ('update-apps-absent', 2)]:
                pin = str(code)*64
                self.assertEqual(issuer.MacAuthority.approve_missing_apps(None, action, pin), pin)
                callback.assert_called_with(code, pin.encode('ascii'))

    def test_pre_stage_writer_refuses_space_between_the_two_budgets(self):
        # B14. Both phases use the actual budget calculation and the identical amount of free space.
        driver = self.engine.driver
        driver.request = SimpleNamespace(incoming=self.package)
        driver.incoming = {'apps': {name: [] for name in writer.installation.APPS}}
        driver.staged = {'controller': self.scratch/'controller', 'viewer': self.scratch/'viewer'}
        plan = SimpleNamespace(action='place-apps', migration_bytes=0)
        preparation = writer._Preparation(self.engine, None, self.key, plan, b'', None)
        footprint = Footprint(1, 4096, (4096,), 1)
        before, after = placement_budgets('place-apps', data=footprint, config=footprint, apps=footprint,
                                          runtime=None, migration_bytes=0)
        self.assertGreater(before[1], after[1])
        capacity = SimpleNamespace(volume=1, block_bytes=4096, free_bytes=(before[1] + after[1])//2)
        with patch.object(writer, 'observe_capacity', return_value=capacity), \
                patch.object(writer, 'measure_footprint', return_value=footprint):
            self.assertFalse(preparation.has_space(True))
            self.assertTrue(preparation.has_space(False))


if __name__ == '__main__':
    unittest.main()
