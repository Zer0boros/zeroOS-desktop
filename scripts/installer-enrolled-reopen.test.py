"""N2 predicate tests with real authenticated records in disposable storage."""
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import uuid

import installer_maintenance_engine as maintenance
import installer_finder
import installer_production_issuer as issuer
import installer_transaction as publication
import native_installation as installation
from installer_cutover import SignedUpdateRequest
from installer_enrolled_cutover import EnrolledCutover, layout


KEY = b'k'*32
REFERENCE = '9'*64
HELPER = 'a'*64+':'+'b'*40
PREVIOUS_HELPER = 'c'*64+':'+'d'*40
FOREIGN_HOLD = ('This installer cannot continue while another zeroOS update needs attention. '
                'Keep zeroOS closed. Your installation files were kept.')


class TestVolume:
    @staticmethod
    def identity_at(path):
        try:
            state = path.lstat()
        except FileNotFoundError:
            return None
        return [17, state.st_ino]


class EnrolledReopenPredicateTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-n2-predicates-', dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name)
        self.applications = self.home/'Applications'
        self.data = self.home/'fixture-workspace/data'
        self.config = self.home/'fixture-workspace/.zeroos'
        self.support = self.home/installation.SUPPORT
        self.root = self.support/'installer-cutover'
        for path in (self.applications, self.data, self.config, self.root, self.support/'releases'):
            path.mkdir(mode=0o700, parents=True)
        layout(self.root, create=True)
        self.volume = TestVolume()
        self.authority = Mock()
        self.selection = {'data': str(self.data), 'config': str(self.config), 'zvid': [False, None]}

    def driver(self, before, after, *, prior_helper=PREVIOUS_HELPER):
        prior = {'releaseID': f'fixture-{before}'}
        incoming = {'releaseID': f'fixture-{after}'}
        prior_sha = maintenance.digest(maintenance.canonical(prior))
        incoming_sha = maintenance.digest(maintenance.canonical(incoming))
        request = SignedUpdateRequest('recover', str(uuid.uuid4())+'.json',
                                      (self.home/incoming['releaseID'], incoming_sha, HELPER),
                                      (None, prior_sha, prior_helper), schema=3)
        driver = issuer.InstalledDriver(request, self.home, self.applications, incoming, prior,
                                         self.selection, self.authority, KEY)
        for path in (driver.retained, driver.staged['runtime'].parent):
            path.mkdir(mode=0o700, parents=True)
        driver.held = {'fixture-record-custody': object()}
        driver.use_enrolled_records(KEY, self.volume, REFERENCE)
        engine = EnrolledCutover(driver, KEY, self.volume, REFERENCE)
        issuer._authenticated_context(layout(self.root), request, engine.scope_key, self.selection)
        return engine

    def journal(self, engine, *, state='committed', stamp='present', pending=False):
        driver = engine.driver
        plan = maintenance.Plan(driver.tx, driver.old_hash, driver.new_hash, *[n*64 for n in '123456'], 0)
        if state == 'aborted':
            events = ['approved', 'aborted']
        elif state in maintenance.REVERSE:
            events = [*maintenance.FORWARD[:maintenance.FORWARD.index('apps-swapping')+1],
                      *maintenance.REVERSE[:maintenance.REVERSE.index(state)+1]]
        else:
            events = list(maintenance.FORWARD[:maintenance.FORWARD.index(state)+1])
        raw_stamp = b'synthetic durable open stamp for '+driver.tx.encode('ascii')
        row = {'schema': 2, 'root': engine._root_identity(), 'scope': engine._directory_scope(),
               'approval': '7'*64, 'stamp': maintenance.digest(raw_stamp), 'events': events,
               'reason': 'handoff' if state == 'committed' else None,
               'checkpoint': '8'*64 if 'checkpointed' in events else None,
               'plan': plan.__dict__}
        row['binding'] = maintenance.digest(maintenance.canonical(
            [row['plan'], row['root'], row['approval'], row['stamp']]))
        row['mac'] = engine._journal_mac(row)
        path = engine._path(driver.tx)
        if path.exists():
            maintenance.replace_record(path, row)
        else:
            maintenance.place_record(path, row)
        if stamp != 'missing' and state == 'committed':
            path = engine._stamp_path(plan)
            path.write_bytes(raw_stamp if stamp == 'present' else b'invalid stamp')
            path.chmod(0o600)
        if pending:
            maintenance.place_record(engine.pending, engine._marker(row))
        return row

    def receipt(self, engine, *, state='committed', change=None):
        current = engine.driver.app_publication
        moves, anchors = current.moves, current.anchors
        steps = [move.step for move in moves]
        body = {'version': 2, 'binding': publication._bound(moves, anchors), 'steps': steps,
                'state': state, 'intent': {'committed':len(steps), 'prepared':0}.get(state,1),
                'undone': 0, 'failure': None, 'identities': [[17, 100+i] for i in range(len(steps))]}
        if change == 'anchors':
            mismatched = [anchors[0], ['2'*64, '3'*64+':'+'4'*40], *anchors[2:]]
            body['binding'] = publication._bound(moves, mismatched)
        elif change == 'moves':
            body['binding'] = publication._bound(tuple(reversed(moves)), anchors)
        raw = current.records.records.encode(current.records._observe(), body)
        if change == 'unreadable':
            raw = b'invalid authenticated publication'
        current.receipt.write_bytes(raw)
        current.receipt.chmod(0o600)
        return current.receipt

    def settled_chain(self):
        older = self.driver('A', 'B')
        newer = self.driver('B', 'C', prior_helper=HELPER)
        self.assertEqual(older.driver.request.incoming[1:], newer.driver.request.previous[1:])
        for engine in (older, newer):
            self.journal(engine)
            self.receipt(engine)
        return older, newer

    def snapshot(self):
        return {path.relative_to(self.home): (path.lstat().st_ino, path.lstat().st_mode,
                                             path.read_bytes() if path.is_file() else None)
                for path in self.home.rglob('*')}

    def classify(self, engine, *, tip=None, check_pair=False):
        before = self.snapshot()
        try:
            with (patch('installer_enrollment.enrolled_history_tip',
                        return_value=engine.driver.new_hash if tip is None else tip),
                  patch.object(engine.driver, 'verify_candidate') as live):
                try:
                    return issuer._classify_enrolled_attempt(engine, KEY, self.volume, REFERENCE)
                finally:
                    if check_pair:
                        live.assert_called_once_with()
                    else:
                        live.assert_not_called()
        finally:
            self.assertEqual(self.snapshot(), before)
            self.assertEqual(self.authority.mock_calls, [])

    def assert_current_attempt_held(self, engine):
        try:
            result = self.classify(engine)
        except ValueError:
            return
        self.assertIn(result['state'], ('committed-recovery-required', 'recovery-required'))

    def test_committed_handoff_requires_a_durable_stamp(self):
        engine = self.driver('A', 'B')
        self.journal(engine, stamp='missing')
        self.receipt(engine)
        self.assert_current_attempt_held(engine)

    def test_corrupt_stamp_refuses_even_with_an_exact_committed_publication(self):
        engine = self.driver('A', 'B')
        self.journal(engine, stamp='corrupt')
        self.receipt(engine)
        self.assert_current_attempt_held(engine)

    def test_exact_stamped_current_and_historical_commits_use_distinct_paths(self):
        engine = self.driver('A', 'B')
        self.journal(engine)
        self.receipt(engine)
        self.assertEqual(self.classify(engine, check_pair=True)['state'], 'committed-stage-retired')
        historical = self.classify(engine, tip='e'*64)
        self.assertEqual(historical['state'], 'historical')
        self.assertNotIn('offer', historical)

    def test_publication_with_a_valid_mac_for_other_move_order_or_pins_holds(self):
        engine = self.driver('A', 'B')
        self.journal(engine)
        for change in ('moves', 'anchors'):
            with self.subTest(change=change):
                self.receipt(engine, change=change)
                self.assert_current_attempt_held(engine)

    def test_an_authenticated_publication_with_a_replaced_parent_never_settles(self):
        engine = self.driver('A', 'B')
        self.journal(engine)
        self.receipt(engine)
        original = engine.driver.retained
        original.rename(original.parent/'displaced-previous')
        original.mkdir(mode=0o700)
        self.assert_current_attempt_held(engine)

    def test_current_pending_prepublication_without_a_receipt_still_has_custody(self):
        engine = self.driver('A', 'B')
        self.journal(engine, state='approved')
        self.assertEqual(self.classify(engine)['state'], 'recovery-required')

    def test_missing_receipt_at_authenticated_apps_swapping_frontier_refuses(self):
        engine = self.driver('A', 'B')
        self.journal(engine, state='apps-swapping', pending=True)
        self.assertFalse(engine.driver.receipt.exists())
        with self.assertRaises(issuer.CutoverRefusal):
            self.classify(engine)

    def test_committed_with_own_marker_never_allows_open(self):
        engine = self.driver('A', 'B')
        self.journal(engine, pending=True)
        self.receipt(engine)
        self.assertEqual(self.classify(engine)['state'], 'recovery-required')

    def test_absence_is_allowed_at_authenticated_abort_before_publication(self):
        engine = self.driver('A', 'B')
        self.journal(engine, state='aborted')
        self.assertEqual(self.classify(engine)['state'], 'aborted')

    def test_apps_restored_can_precede_reversal_of_the_prepared_receipt(self):
        engine = self.driver('A', 'B')
        self.journal(engine, state='apps-restored')
        self.receipt(engine, state='prepared')
        self.assertEqual(self.classify(engine)['state'], 'recovery-required')

    def test_verified_rollback_cannot_still_have_a_prepared_receipt(self):
        engine = self.driver('A', 'B')
        for state in ('old-verified', 'rolled-back'):
            with self.subTest(state=state):
                self.journal(engine, state=state)
                self.receipt(engine, state='prepared')
                with self.assertRaises(issuer.CutoverRefusal):
                    self.classify(engine)

    def test_foreign_terminal_journal_with_nonterminal_or_unreadable_publication_holds(self):
        engine = self.driver('A', 'B')
        self.journal(engine)
        self.receipt(engine)
        foreign = self.driver('B', 'C', prior_helper=HELPER)
        self.journal(foreign)
        foreign.driver.slots['runtime'].mkdir(mode=0o700)
        for change in (None, 'unreadable'):
            with self.subTest(change=change):
                self.receipt(foreign, state='publishing', change=change)
                with self.assertRaises(issuer._ForeignAttemptHold):
                    self.classify(engine)

    def test_foreign_committed_journal_without_a_required_publication_holds(self):
        engine = self.driver('A', 'B')
        self.journal(engine)
        self.receipt(engine)
        foreign = self.driver('B', 'C', prior_helper=HELPER)
        self.journal(foreign)
        with self.assertRaises(issuer._ForeignAttemptHold):
            self.classify(engine)

    def test_foreign_committed_bound_publication_requires_its_own_durable_stamp(self):
        engine, foreign = self.settled_chain()
        foreign.driver.slots['runtime'].mkdir(mode=0o700)
        tip = foreign.driver.new_hash
        self.assertEqual(self.classify(engine, tip=tip)['state'], 'historical')
        _, plan = foreign._read(foreign.driver.tx)
        foreign._stamp_path(plan).unlink()
        with self.subTest(stamp='missing'), self.assertRaises(issuer._ForeignAttemptHold):
            self.classify(engine, tip=tip)
        self.journal(foreign, stamp='corrupt')
        with self.subTest(stamp='corrupt'), self.assertRaises(issuer._ForeignAttemptHold):
            self.classify(engine, tip=tip)

    def test_foreign_terminal_with_an_authenticated_nonterminal_receipt_holds(self):
        current = self.driver('A', 'B')
        self.journal(current)
        self.receipt(current)
        foreign = self.driver('B', 'C', prior_helper=HELPER)
        self.journal(foreign, state='rolled-back')
        self.receipt(foreign, state='prepared')
        foreign.driver.slots['runtime'].mkdir(mode=0o700)
        with self.assertRaises(issuer._ForeignAttemptHold):
            self.classify(current)

    def test_orphan_publication_holds_before_open(self):
        engine = self.driver('A', 'B')
        self.journal(engine)
        self.receipt(engine)
        orphan = self.driver('B', 'C')
        self.receipt(orphan)
        with self.assertRaisesRegex(issuer.CutoverRefusal, 'An unrecognized update publication'):
            self.classify(engine)

    def test_foreign_active_attempt_with_no_authenticated_witness_has_plain_hold_copy(self):
        engine = self.driver('A', 'B')
        self.journal(engine)
        self.receipt(engine)
        foreign = self.driver('B', 'C')
        self.journal(foreign, state='apps-swapping', pending=True)
        self.receipt(foreign, state='publishing')
        with self.assertRaises(issuer._ForeignAttemptHold) as notice:
            self.classify(engine)
        self.assertEqual(str(notice.exception), FOREIGN_HOLD)

    def test_foreign_committed_body_cannot_supply_its_own_missing_witness(self):
        engine, foreign = self.settled_chain()
        self.assertFalse(foreign.driver.slots['runtime'].exists())
        with self.assertRaises(issuer._ForeignAttemptHold):
            self.classify(engine, tip=foreign.driver.new_hash)

    def test_exact_foreign_publication_uses_unique_release_directory_hint_for_historical_result(self):
        engine, foreign = self.settled_chain()
        release_c = foreign.driver.slots['runtime']
        for path in (release_c, engine.driver.slots['runtime'],
                     release_c.with_name('aaa-decoy'), release_c.with_name(release_c.name+'-decoy')):
            path.mkdir(mode=0o700)
        history = self.classify(engine, tip=foreign.driver.new_hash)
        self.assertEqual(history['state'], 'historical')
        self.assertNotIn('offer', history)

    def test_release_directory_hint_cannot_excuse_replaced_foreign_slot_parent(self):
        engine, foreign = self.settled_chain()
        foreign.driver.slots['runtime'].mkdir(mode=0o700)
        parent = foreign.driver.retained
        parent.rename(parent.with_name('displaced-previous'))
        parent.mkdir(mode=0o700)
        with self.assertRaises(issuer._ForeignAttemptHold):
            self.classify(engine, tip=foreign.driver.new_hash)

    def test_finder_foreign_hold_keeps_plain_message_and_ignores_stale_open_token(self):
        driver = self.driver('A', 'B').driver
        name = installer_finder.receipt_for(driver.request.incoming, driver.request.previous, 0)
        report = {'state': 'foreign-recovery-hold', 'transaction': driver.tx,
                  'events': [], 'reason': None, 'warnings': [], 'stamped': False}
        attempt = SimpleNamespace(home=self.home, package=driver.request.incoming, previous=driver.request.previous,
                                  outcome=Mock(return_value=report), installed_screen=Mock())
        view = installer_finder.FinderAttempt.display(attempt, 'open', name, None)
        self.assertEqual(view['state'], 'stopped')
        self.assertEqual(view['title'], 'Another update needs attention')
        self.assertEqual(view['detail'], FOREIGN_HOLD)
        self.assertNotIn('action', view)
        self.assertNotIn('token', view)
        attempt.outcome.assert_called_once_with(name)
        attempt.installed_screen.assert_not_called()

    def test_finder_historical_result_ignores_a_stale_open_token(self):
        driver = self.driver('A', 'B').driver
        name = installer_finder.receipt_for(driver.request.incoming, driver.request.previous, 0)
        report = {'state': 'historical', 'transaction': driver.tx,
                  'events': list(maintenance.FORWARD), 'reason': 'handoff', 'warnings': [], 'stamped': True}
        attempt = SimpleNamespace(home=self.home, package=driver.request.incoming, previous=driver.request.previous,
                                  outcome=Mock(return_value=report), installed_screen=Mock())
        view = installer_finder.FinderAttempt.display(attempt, 'open', name, None)
        self.assertNotIn('action', view)
        self.assertNotIn('token', view)
        attempt.outcome.assert_called_once_with(name)
        attempt.installed_screen.assert_not_called()


SELECTION = {'dataStore': 'fixture-store', 'configSha256': '9'*64}


class AppsVolume(TestVolume):
    @staticmethod
    def identity(fd):
        return [17, os.fstat(fd).st_ino]


class AppsOnlyHistoryTests(unittest.TestCase):
    """B3: history, floor, abandoned-preparation and retention readers follow apps-only Updates (decision A1)."""

    def setUp(self):
        EnrolledReopenPredicateTests.setUp(self)
        self.volume = AppsVolume()

    def apps_driver(self, before, after, *, prior_helper=HELPER, adopted=None, data_path=None):
        from installer_update_scope import EnrolledUpdateScope, publish_apps_only_scope

        prior = {'releaseID': f'fixture-{before}'}
        incoming = {'releaseID': f'fixture-{after}'}
        prior_sha = maintenance.digest(maintenance.canonical(prior))
        incoming_sha = maintenance.digest(maintenance.canonical(incoming))
        request = SignedUpdateRequest('recover', str(uuid.uuid4())+'.json',
                                      (self.home/incoming['releaseID'], incoming_sha, HELPER),
                                      (None, prior_sha, prior_helper), schema=3)
        driver = issuer.InstalledDriver(request, self.home, self.applications, incoming, prior,
                                         self.selection, self.authority, KEY)
        driver.held = {'fixture-record-custody': object()}
        driver.use_enrolled_records(KEY, self.volume, REFERENCE)
        engine = EnrolledCutover(driver, KEY, self.volume, REFERENCE)

        def placement(pin, file_id):
            return {'manifestSHA256': pin, 'inventorySHA256': '5'*64, 'installedDigest': '6'*64,
                    'volumeUUID': 17, 'parentFileID': 3, 'digestFileID': file_id}

        scope = EnrolledUpdateScope(driver.tx, (incoming_sha, HELPER), (prior_sha, prior_helper),
                                    data_path or str(self.data), str(self.config), 'update-apps')
        publish_apps_only_scope(engine.history, scope, {'prior': placement(prior_sha, 4),
                                                        'target': placement(incoming_sha, 4)},
                                engine.scope_key, self.volume, self.volume.identity_at(engine.history),
                                selection={**SELECTION, 'dataIdentity': self.volume.identity_at(self.data),
                                           **(adopted or {})}, target_version='1.2.0')
        return engine

    def apps_journal(self, engine, state='committed', *, stamp=True):
        driver = engine.driver
        plan = maintenance.Plan(driver.tx, driver.old_hash, driver.new_hash, *[n*64 for n in '123456'], 0,
                                action='update-apps')
        swap = maintenance.APPS_ONLY_FORWARD.index('apps-swapping')+1
        events = {'committed': list(maintenance.APPS_ONLY_FORWARD), 'aborted': ['approved', 'aborted'],
                  'rolled-back': [*maintenance.APPS_ONLY_FORWARD[:swap], *maintenance.APPS_ONLY_REVERSE]}[state]
        raw_stamp = b'synthetic apps-only open stamp for '+driver.tx.encode('ascii')
        row = {'schema': 2, 'root': engine._root_identity(), 'scope': engine._directory_scope(),
               'approval': '7'*64, 'stamp': maintenance.digest(raw_stamp), 'events': events,
               'reason': {'committed': 'handoff', 'aborted': 'space', 'rolled-back': 'attestation'}[state],
               'checkpoint': None, 'plan': plan.__dict__, 'warnings': []}
        row['binding'] = maintenance.digest(maintenance.canonical(
            [row['plan'], row['root'], row['approval'], row['stamp']]))
        row['mac'] = engine._journal_mac(row)
        maintenance.place_record(engine._path(driver.tx), row)
        if stamp and state == 'committed':
            door = engine._stamp_path(plan)
            door.parent.mkdir(mode=0o700, exist_ok=True)
            door.write_bytes(raw_stamp)
            door.chmod(0o600)
        return row, plan

    def tip(self, engine):
        from installer_enrollment import enrolled_history_tip

        first = self.journals[0].driver
        body = {'installed': first.old_hash, 'folders': {'data': self.volume.identity_at(self.data),
                                                         'config': self.volume.identity_at(self.config)}}
        reference = maintenance.digest(maintenance.canonical(body))
        with patch('installer_enrollment.read_enrollment', return_value=(body, 'f'*64)):
            return enrolled_history_tip(engine, KEY, self.volume, reference)

    def test_apps_only_rows_use_their_own_grammar_scope_and_control_stamp(self):
        engine = self.apps_driver('A', 'B')
        row, plan = self.apps_journal(engine)
        read, read_plan, scope = engine.read_history_journal(engine.driver.tx)
        self.assertEqual((read, read_plan.action, scope['schema'], scope['action']), (row, 'update-apps', 4, 'update-apps'))
        door = self.root/'doors'/('.zeroos-maintenance-door-'+engine.driver.tx)
        self.assertEqual(engine._stamp_path(plan), door)
        self.assertTrue(engine._has_stamp(row, plan))
        engine.assert_normal_start_allowed()
        # The legacy recovery grammar never adopts the apps-only journal.
        with self.assertRaises(maintenance.CutoverRefusal):
            engine._read(engine.driver.tx)
        # A stamp in the data root is not the apps-only forward decision.
        door.rename(self.data/door.name)
        self.assertFalse(engine._has_stamp(row, plan))
        (self.data/door.name).rename(door)
        door.write_bytes(b'changed stamp')
        with self.assertRaises(maintenance.CutoverRefusal):
            engine._has_stamp(row, plan)

    def test_history_tip_follows_apps_only_updates_past_a_rollback(self):
        a_b = self.apps_driver('A', 'B')
        b_c = self.apps_driver('B', 'C', prior_helper=HELPER)
        self.journals = [a_b]
        self.apps_journal(a_b)
        self.apps_journal(b_c, 'rolled-back')
        # A rolled-back apps-only attempt keeps the same folders and the prior release.
        self.assertEqual(self.tip(b_c), b_c.driver.old_hash)
        again = self.apps_driver('B', 'C', prior_helper=HELPER)
        self.apps_journal(again, 'aborted')
        self.assertEqual(self.tip(again), b_c.driver.old_hash)
        last = self.apps_driver('B', 'C', prior_helper=HELPER)
        self.apps_journal(last)
        self.assertEqual(self.tip(last), b_c.driver.new_hash)
        # A committed apps-only edge whose stamp vanished is not a settled selection.
        with self.assertRaises(maintenance.CutoverRefusal):
            other = self.apps_driver('C', 'D', prior_helper=HELPER)
            self.apps_journal(other, stamp=False)
            self.tip(other)

    def test_205a_check_refuses_a_history_row_written_after_a_205b_adoption(self):
        """Review R3 (lead decision): until B5's full D10 walk, a row with adoptedFrom has a typed refusal.

        D10 gate item 3: dataIdentity must still equal the journal's data folder.
        """
        from installer_apps_update_admission import StartUnsupported
        from installer_enrollment import enrolled_history_tip

        old_folder = [17, 99]
        a_b = self.apps_driver('A', 'B', adopted={'adoptedFrom': {'path': str(self.data), 'identity': old_folder,
                                                                  'store': 'fixture-store'}})
        self.journals = [a_b]
        row, plan = self.apps_journal(a_b)
        read, _, scope = a_b.read_history_journal(a_b.driver.tx)
        self.assertEqual(scope['selected']['adoptedFrom']['identity'], old_folder)
        for start in (old_folder, self.volume.identity_at(self.data)):
            body = {'installed': a_b.driver.old_hash, 'folders': {'data': start,
                                                                  'config': self.volume.identity_at(self.config)}}
            reference = maintenance.digest(maintenance.canonical(body))
            with self.subTest(start=start), patch('installer_enrollment.read_enrollment',
                                                  return_value=(body, 'f'*64)):
                with self.assertRaises(StartUnsupported):
                    enrolled_history_tip(a_b, KEY, self.volume, reference)
        # A journal whose data folder is not the scope's dataIdentity is refused.
        changed = {**row, 'scope': {**row['scope'], 'data': [17, 98]}}
        changed['mac'] = a_b._journal_mac(changed)
        maintenance.replace_record(a_b._path(a_b.driver.tx), changed)
        with self.assertRaises(maintenance.CutoverRefusal):
            a_b.read_history_journal(a_b.driver.tx)

    def test_apps_only_rows_match_the_data_folder_by_identity_not_path(self):
        """D10 N1: readers compare selected.dataIdentity with the live token; legacy paths are unchanged."""
        import installer_retention as retention

        moved = str(self.home/'fixture-earlier-path/data')
        settled = self.apps_driver('A', 'B', data_path=moved)
        self.apps_journal(settled)
        prepared = self.apps_driver('B', 'C', prior_helper=HELPER, data_path=moved)
        self.assertEqual(retention._scope(settled, settled.driver.tx)['selected']['data'], moved)
        prepared._check_abandoned_preparation(prepared.driver.tx)
        self.assertIsNone(issuer._pending_enrolled_attempt(settled, KEY, self.volume, REFERENCE))
        other = self.apps_driver('B', 'C', prior_helper=HELPER, adopted={'dataIdentity': [17, 1]})
        with self.assertRaises(maintenance.CutoverRefusal):
            other._check_abandoned_preparation(other.driver.tx)
        with self.assertRaises(maintenance.CutoverRefusal):
            issuer._pending_enrolled_attempt(settled, KEY, self.volume, REFERENCE)
        with self.assertRaises(retention.RetentionHold):
            retention._scope(settled, other.driver.tx)

    def test_pending_census_refuses_a_replaced_data_folder_or_a_committed_row_without_its_stamp(self):
        """Review R4 (mutants M8, M9): the settled-attempt census checks each journalled apps-only row itself."""
        settled = self.apps_driver('A', 'B')
        self.apps_journal(settled)
        self.assertIsNone(issuer._pending_enrolled_attempt(settled, KEY, self.volume, REFERENCE))
        # M8: the row and its scope agree, but the live data folder is another one.
        self.data.rename(self.home/'fixture-replaced-data')
        self.data.mkdir(mode=0o700)
        with self.assertRaises(maintenance.CutoverRefusal):
            issuer._pending_enrolled_attempt(settled, KEY, self.volume, REFERENCE)
        self.data.rmdir()
        (self.home/'fixture-replaced-data').rename(self.data)
        self.assertIsNone(issuer._pending_enrolled_attempt(settled, KEY, self.volume, REFERENCE))
        # M9: a committed apps-only row whose control-storage stamp is gone is not settled.
        unstamped = self.apps_driver('B', 'C', prior_helper=HELPER)
        self.apps_journal(unstamped, stamp=False)
        with self.assertRaises(maintenance.CutoverRefusal):
            issuer._pending_enrolled_attempt(settled, KEY, self.volume, REFERENCE)

    def test_abandoned_apps_only_preparation_without_effects_is_recognized(self):
        engine = self.apps_driver('B', 'C')
        tx = engine.driver.tx
        engine._check_abandoned_preparation(tx)
        plan = maintenance.Plan(tx, engine.driver.old_hash, engine.driver.new_hash, *[n*64 for n in '123456'], 0,
                                action='update-apps')
        for door in (engine._stamp_path(plan), self.data/('.zeroos-maintenance-door-'+tx)):
            with self.subTest(door=door):
                door.parent.mkdir(mode=0o700, exist_ok=True)
                door.write_bytes(b'stamp')
                with self.assertRaises(maintenance.CutoverRefusal):
                    engine._check_abandoned_preparation(tx)
                door.unlink()
        engine._check_abandoned_preparation(tx)

    def test_floor_history_reads_an_apps_only_settlement_and_pins_its_control_stamp(self):
        from installer_floor_history import _snapshot, _terminal

        engine = self.apps_driver('A', 'B')
        row, plan = self.apps_journal(engine)
        releases = row['scope']['releases']
        attempt = _terminal(engine, KEY, self.volume, REFERENCE, engine.driver.tx, releases)
        self.assertEqual((attempt.state, attempt.action, attempt.previous, attempt.target, attempt.reached_checks_passed),
                         ('committed', 'update-apps', plan.previous, plan.target, True))
        self.assertEqual((attempt.end_data, attempt.end_config), (attempt.start_data, attempt.start_config))
        for name in ('maintenance-history', 'checkpoints'):
            (self.root/name).mkdir(mode=0o700)
        (self.support/'installer-history').mkdir(mode=0o700)
        pins = {entry[0] for entry in _snapshot(engine.driver, self.volume)}
        self.assertIn(str(engine._stamp_path(plan)), pins)
        engine._stamp_path(plan).unlink()
        with self.assertRaises(maintenance.CutoverRefusal):
            _terminal(engine, KEY, self.volume, REFERENCE, engine.driver.tx, releases)

    def run_apps_update(self, before, after, *, prior_helper=HELPER, fault=None, placements=True):
        """The real enrolled apps-only engine with test doubles only at the process and app-move boundary."""
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover
        from installer_maintenance_transport import persist_selected_door_stamp

        prior = {'releaseID': f'fixture-{before}'}
        incoming = {'releaseID': f'fixture-{after}'}
        prior_sha = maintenance.digest(maintenance.canonical(prior))
        incoming_sha = maintenance.digest(maintenance.canonical(incoming))
        request = SignedUpdateRequest('recover', str(uuid.uuid4())+'.json',
                                      (self.home/incoming['releaseID'], incoming_sha, HELPER),
                                      (None, prior_sha, prior_helper), schema=3)
        driver = issuer.InstalledDriver(request, self.home, self.applications, incoming, prior,
                                         self.selection, self.authority, KEY)
        driver.held = {'fixture-record-custody': object()}
        driver.use_enrolled_records(KEY, self.volume, REFERENCE)
        engine = EnrolledAppsOnlyCutover(driver, KEY, self.volume, REFERENCE)
        if not (self.config/'config.json').exists():
            (self.config/'config.json').write_bytes(b'{"fixture":"config"}')
        store = patch('installer_enrolled_cutover._data_store', return_value='fixture-store')
        store.start()
        self.addCleanup(store.stop)
        if placements:
            driver.apps_runtime_placements = lambda plan: {
                side: {'manifestSHA256': pin, 'inventorySHA256': '5'*64, 'installedDigest': '6'*64,
                       'volumeUUID': 17, 'parentFileID': 3, 'digestFileID': 4}
                for side, pin in (('prior', plan.previous), ('target', plan.target))}
            # Review F1: the read-only preflight before approval and the copy after it (installer-apps-runtime).
            driver.apps_runtime_preflight = lambda plan: None
            driver.stage_apps_runtime = lambda volume, residue=False: '6'*64
        plan = maintenance.Plan(driver.tx, prior_sha, incoming_sha, *[n*64 for n in '123456'], 0, action='update-apps')
        self.selected = getattr(self, 'selected', prior_sha)

        class Restricted:
            def challenge(self, facts):
                return 'b'*64

            def open(self, attestation):
                if fault == 'open':
                    raise maintenance.CutoverRefusal('fixture restricted check refused')
                persist_selected_door_stamp(self.door, plan.transaction, self.stamp)
                return maintenance.digest(self.stamp)

        def start_closed(plan, stamp, door):
            restricted = Restricted()
            restricted.door, restricted.stamp = door, stamp
            return restricted

        def select(expected, target):
            self.assertEqual(self.selected, expected)
            self.selected = target

        for name, value in (('check_apps_space', lambda plan: None), ('stop', lambda: None),
                            ('assert_quiet', lambda: None), ('start_closed', start_closed),
                            ('retire', lambda: True), ('verify_previous', lambda plan: None),
                            ('witness', lambda: plan.witness), ('place_apps_runtime', lambda target: None),
                            ('apps_target_version', lambda: '1.2.0')):
            setattr(driver, name, value)
        for name, value in (('_active_release', lambda: self.selected), ('_select', select),
                            ('_verify_target', lambda target: None), ('_approve', lambda *args: 'a'*64),
                            ('_verify_previous_pair', lambda plan: None), ('_commit_publication', lambda: None),
                            ('_activate_committed', lambda restricted: True)):
            setattr(engine, name, value)
        return engine, engine.run(plan, None, None)

    def household(self):
        return {path: (path.lstat().st_ino, path.lstat().st_mtime_ns, path.read_bytes() if path.is_file() else None)
                for folder in (self.data, self.config) for path in (folder, *folder.rglob('*'))}

    def test_enrolled_apps_only_updates_a_to_b_to_c_settle_for_every_history_reader(self):
        """Review C1: scope record, normal-start census, history tip, floor chain and retention after A->B->C."""
        import installer_retention as retention
        from installer_floor_history import _chain, _terminal

        (self.data/'record').write_bytes(b'household')
        (self.config/'config.json').write_bytes(b'{}')
        household = self.household()
        with self.assertRaises(maintenance.CutoverRefusal):
            self.run_apps_update('A', 'B', placements=False)
        self.assertEqual(list(self.root.glob('v2/maintenance-history/*')), [])
        self.assertFalse((self.root/'doors').exists())
        a_b, result = self.run_apps_update('A', 'B')
        self.journals = [a_b]
        self.assertEqual((result['state'], result['stamped']), ('committed', True))
        tx = a_b.driver.tx
        _, _, scope = a_b.read_history_journal(tx)
        self.assertEqual((scope['schema'], scope['action']), (4, 'update-apps'))
        self.assertEqual({key: scope['selected'][key] for key in ('dataIdentity', 'dataStore', 'configSha256')},
                         {'dataIdentity': self.volume.identity_at(self.data), 'dataStore': 'fixture-store',
                          'configSha256': maintenance.digest(b'{}')})
        self.assertNotIn('adoptedFrom', scope['selected'])
        self.assertFalse(a_b.pending.exists())
        EnrolledCutover(a_b.driver, KEY, self.volume, REFERENCE).assert_normal_start_allowed()
        self.assertEqual(self.tip(a_b), a_b.driver.new_hash)
        failed, result = self.run_apps_update('B', 'C', fault='open')
        self.assertEqual(result['state'], 'rolled-back')
        self.assertEqual(self.tip(failed), a_b.driver.new_hash)
        b_c, result = self.run_apps_update('B', 'C')
        self.assertEqual(result['state'], 'committed')
        self.assertEqual(self.tip(b_c), b_c.driver.new_hash)
        releases = self.volume.identity_at(self.support/'releases')
        rows = [_terminal(b_c, KEY, self.volume, REFERENCE, engine.driver.tx, releases) for engine in (a_b, failed, b_c)]
        start = (a_b.driver.old_hash, tuple(rows[0].start_data), tuple(rows[0].start_config))
        floor = _chain(start, (b_c.driver.new_hash, *start[1:]), rows, ())
        self.assertEqual((floor.tip, floor.committed), (b_c.driver.new_hash, (tx, b_c.driver.tx)))
        chain, protected = retention._lineage(b_c)
        self.assertEqual([plan.transaction for plan in chain], [b_c.driver.tx, tx])
        self.assertEqual(protected, {failed.driver.old_hash, failed.driver.new_hash})
        # The settled-attempt census used by Check, floor history and recovery sees nothing unsettled.
        self.assertIsNone(issuer._pending_enrolled_attempt(b_c, KEY, self.volume, REFERENCE))
        scoped, _ = self.run_apps_update('C', 'D', fault='open')
        scoped._path(scoped.driver.tx).unlink()
        self.assertIsNone(issuer._pending_enrolled_attempt(b_c, KEY, self.volume, REFERENCE))
        self.assertEqual(self.household(), household)
        self.assertEqual([path.name for path in self.data.iterdir()], ['record'])

    def test_next_check_and_missing_apps_admission_read_an_earliest_apps_only_scope(self):
        """Review R1: after A->B commits, every earliest-scope reader accepts the v4 row by its identity rule."""
        from installer_apps_update_admission import _earliest_selection

        a_b, result = self.run_apps_update('A', 'B')
        self.assertEqual(result['state'], 'committed')
        history = layout(self.root)/'maintenance-history'
        self.assertEqual([path.stem for path in history.glob('*.scope')], [a_b.driver.tx])
        selected = {'data': str(self.data), 'config': str(self.config), 'zvid': [False, None]}

        def readers():
            # The Check of the next Update, the outcome reader and Install-over-missing-apps.
            self.assertEqual(_earliest_selection(self.root, KEY, self.volume, REFERENCE), (self.data, self.config))
            self.assertEqual(issuer._selection_before_attempt(self.home, self.applications, None, history,
                                                              a_b.scope_key, self.volume), selected)
            from installer_update_scope import earliest_selection
            scope = earliest_selection(history, a_b.scope_key, self.volume)
            self.assertEqual((scope.data, scope.config, scope.action), (selected['data'], selected['config'],
                                                                         'update-apps'))

        readers()
        # The recorded path must still name the recorded data folder (identity rule; the move walk is B5).
        self.data.rename(self.home/'fixture-moved-data')
        self.data.mkdir(mode=0o700)
        with self.assertRaises(maintenance.CutoverRefusal):
            readers()
        self.data.rmdir()
        (self.home/'fixture-moved-data').rename(self.data)
        readers()
        # A forged v4 scope never selects folders.
        path = history/(a_b.driver.tx+'.scope')
        envelope = maintenance.read_object(path)
        maintenance.replace_record(path, {**envelope, 'mac': '0'*64})
        for reader in (lambda: _earliest_selection(self.root, KEY, self.volume, REFERENCE),
                       lambda: issuer._selection_before_attempt(self.home, self.applications, None, history,
                                                                a_b.scope_key, self.volume)):
            with self.assertRaises(maintenance.CutoverRefusal):
                reader()

    def test_missing_apps_receipt_walk_passes_a_failed_apps_only_attempt_at_its_ordinal(self):
        """Review F4: an apps-only v4 row in the Finder receipt namespace advances like an Update ordinal."""
        from installer_finder import receipt_for
        from installer_missing_apps_admission import _next_receipt

        for state, advances in (('aborted', True), ('rolled-back', True), (None, True), ('committed', False)):
            with self.subTest(state=state):
                engine = self.apps_driver('B', 'C')
                if state is not None:
                    self.apps_journal(engine, state)
                request = engine.driver.request
                name = str(uuid.UUID(engine.driver.tx)) + '.json'

                def ordinal(package, previous, number):
                    return name if number == 0 else receipt_for(package, previous, number)
                with patch('installer_finder.receipt_for', side_effect=ordinal):
                    if advances:
                        self.assertEqual(_next_receipt(engine, request.incoming, request.previous),
                                         receipt_for(request.incoming, request.previous, 1))
                    else:
                        with self.assertRaises(maintenance.CutoverRefusal):
                            _next_receipt(engine, request.incoming, request.previous)

    def test_retention_lineage_admits_a_chain_of_apps_only_updates(self):
        import installer_retention as retention

        a_b = self.apps_driver('A', 'B')
        b_c = self.apps_driver('B', 'C', prior_helper=HELPER)
        failed = self.apps_driver('B', 'C', prior_helper=HELPER)
        _, first = self.apps_journal(a_b)
        self.apps_journal(failed, 'rolled-back')
        _, second = self.apps_journal(b_c)
        chain, protected = retention._lineage(b_c)
        self.assertEqual([plan.transaction for plan in chain], [second.transaction, first.transaction])
        self.assertEqual(protected, {failed.driver.old_hash, failed.driver.new_hash})
        self.assertEqual(retention._scope(b_c, a_b.driver.tx)['schema'], 4)
        # The handoff of the current apps-only update still needs its control stamp.
        b_c._stamp_path(second).unlink()
        with self.assertRaises(retention.RetentionHold):
            retention._lineage(b_c)


if __name__ == '__main__':
    unittest.main()
