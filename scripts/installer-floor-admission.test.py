"""Public Update admission from real Fresh enrollment and retained Update histories."""
from contextlib import ExitStack, contextmanager, nullcontext
from dataclasses import replace
from pathlib import Path
import runpy
import os
import unittest
from unittest.mock import patch

import installer_enrolled_cutover as cutover
import installer_fresh_engine_floor as fresh
import installer_maintenance_engine as maintenance
import installer_production_issuer as issuer
import installer_transaction as publication
from installer_update_engine_floor import UpdateFloor

INITIAL = runpy.run_path(str(Path(__file__).with_name('installer-initial-floor.test.py')))
UPDATE = runpy.run_path(str(Path(__file__).with_name('installer-update-engine-floor.test.py')))


class FloorAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.origin = INITIAL['InitialFloorTests']()
        self.addCleanup(self.origin.doCleanups)
        self.origin.setUp()
        self.fixture = self.origin.fixture
        self.setup = self.fixture.setup
        self.prior = self.setup.prior
        self.engines = []
        self.prospective = 0

        # N66 normally keeps these lock handles until its test ends. Release
        # them here so the next installer invocation acquires its own handles.
        acquire = issuer.lock_descriptions
        with ExitStack() as initial_locks:
            def fixture_custody(*args, **kwargs):
                return nullcontext(initial_locks.enter_context(acquire(*args, **kwargs)))
            with patch.object(issuer, 'lock_descriptions', side_effect=fixture_custody):
                self.initial, self.volume, self.key, self.reference, self.identity = self.origin._freshly_finished()
            self.initial.held = None

    @contextmanager
    def held(self, driver):
        paths = issuer.installation_lock_paths(driver.root.parent, driver.config, driver.data)
        with issuer.lock_descriptions(paths, create_missing=False) as handles:
            driver.held = handles
            try:
                yield driver
            finally:
                driver.held = None

    def stage_update(self, *, interrupt_witness=False):
        sequence = len(self.engines) + 1
        starting_helper = self.setup.shipped.frontend['helper']
        floor_path = self.setup.support / fresh.FLOOR
        prior_floor = maintenance.digest(floor_path.read_bytes())
        engine_number = 2 + sequence
        writer = {**self.identity, 'engine': engine_number}
        checkpoint_witness = {'trust': '5'*64, 'vpn': '6'*64}

        # The enrolled-delivery fixture publishes actual disposable app slots.
        # Seal an actual checkpoint of both Setup roots before that publication.
        instantiate = cutover.EnrolledCutover
        publish = publication.begin
        captured = []
        def make_engine(*args, **kwargs):
            engine = instantiate(*args, **kwargs)
            captured.append(engine)
            return engine

        def checkpoint_before_publish(*args, **kwargs):
            engine, = captured
            driver = engine.driver
            checkpoint = driver.checkpoint(driver.root, driver.tx)
            checkpoint.prepare(assert_quiet=lambda: True, read_witness=lambda: checkpoint_witness,
                               expected_witness=checkpoint_witness)
            return publish(*args, **kwargs)

        with (patch.object(cutover, 'EnrolledCutover', side_effect=make_engine),
              patch.object(publication, 'begin', side_effect=checkpoint_before_publish)):
            _, _, manifest, _ = self.fixture.committed_fixture(
                prior=self.prior, release_id='joined-update-'+str(sequence), build=str(125+sequence))
        engine, = captured
        driver = engine.driver
        with self.held(driver):
            # Bind the fixture's sealed journal to the checkpoint just captured.
            row, _ = engine._read(driver.tx)
            checkpoint = driver.checkpoint(driver.root, driver.tx)
            row['checkpoint'] = checkpoint.binding(originals=row['scope'])
            row['mac'] = engine._journal_mac(row)
            maintenance.replace_record(engine._path(driver.tx), row)
            stages = UPDATE['UpdateFloorTests']()
            row = stages.markers(engine)
            finish_forward = stages.rewind_fixture_to_checked(engine, row)
            witness = UpdateFloor(engine, self.key, self.reference, writer['team'], lambda: writer,
                                  lambda: prior_floor)
            if interrupt_witness:
                # A crash while writing the witness leaves only a private
                # temporary member. The authenticated rollback owns the outcome.
                temporary = self.setup.support / fresh.WITNESSES / (driver.tx+'.tmp-'+'a'*32)
                with temporary.open('xb') as f:
                    os.fchmod(f.fileno(), 0o600)
                    f.write(b'{')
                self.setup.shipped.frontend['helper'] = starting_helper
                row, plan = engine._read(driver.tx)
                verify_originals = issuer.installer_apply._verify_retained_originals
                def verify_fixture_apps(paths, prior, zvid):
                    # Retained bytes, slot ownership and journal are checked normally.
                    # The fixture has no Apple signatures or legacy signing field.
                    with patch('local_signing.verify_signed'):
                        verify_originals(paths, {**prior, 'localSigning': {}}, zvid)
                with (patch.object(driver, 'assert_quiet', return_value=True),
                      patch.object(driver, 'retire'), patch.object(driver, 'witness', return_value=plan.witness),
                      patch.object(driver, 'check_previous_start', return_value=()),
                      patch.object(driver, 'facts', return_value=plan.facts),
                      patch('installer_apply._verify_retained_originals',
                            side_effect=verify_fixture_apps),
                      patch('installer_startup.check_release')):
                    outcome = engine._recover(row, plan, 'interrupted')
                self.assertEqual(outcome['state'], 'rolled-back')
                self.assertFalse((temporary.parent/(driver.tx+'.json')).exists())
                self.assertEqual(temporary.read_bytes(), b'{')
            else:
                witness.prepare()
                finish_forward()
                witness.settle()
                engine._clear(engine._read(driver.tx)[0])
                self.prior = manifest
        self.engines.append(engine)

    def apps_scope(self, engine, *, replace_legacy=False):
        """The authenticated v4 scope an apps-only Update spends before its journal (lead decision A1)."""
        from installer_update_scope import _scope_mac
        driver = engine.driver
        path = engine.history/(driver.tx+'.scope')
        if replace_legacy:
            path.unlink()
        entry = lambda pin: {'manifestSHA256': pin, 'inventorySHA256': '5'*64, 'installedDigest': '6'*64,
                             'volumeUUID': 17, 'parentFileID': 3, 'digestFileID': 4}
        row = {'schema': 4, 'transaction': driver.tx, 'action': 'update-apps',
               'packages': [list(driver.request.incoming[1:]), list(driver.request.previous[1:])],
               'selected': {'data': str(driver.data), 'config': str(driver.config), 'zvid': [False, None],
                            'dataIdentity': self.volume.identity_at(driver.data), 'dataStore': 'fixture-store',
                            'configSha256': '9'*64},
               'runtime': {'prior': entry(driver.old_hash), 'target': entry(driver.new_hash)},
               'targetVersion': '1.2.0'}
        path.parent.mkdir(mode=0o700, exist_ok=True)
        maintenance.place_record(path, {'body': row, 'mac': _scope_mac(engine.scope_key, row)})

    def apps_journal(self, engine, events, reason):
        driver = engine.driver
        plan = maintenance.Plan(driver.tx, driver.old_hash, driver.new_hash, *[n*64 for n in '123456'], 0,
                                action='update-apps')
        stamp = {'transaction': plan.transaction, 'release': driver.incoming['releaseID'], 'token': '9'*64}
        row = {'schema': 2, 'approval': '7'*64, 'root': engine._root_identity(), 'scope': engine._directory_scope(),
               'plan': plan.__dict__, 'events': list(events), 'reason': reason, 'checkpoint': None,
               'stamp': maintenance.digest(maintenance.canonical(stamp)), 'warnings': []}
        row['binding'] = maintenance.digest(maintenance.canonical(
            [row['plan'], row['root'], row['approval'], row['stamp']]))
        row['mac'] = engine._journal_mac(row)
        path = engine._path(driver.tx)
        (maintenance.replace_record if path.exists() else maintenance.place_record)(path, row)
        return row, plan, stamp

    def stage_apps_update(self, *, before_witness=None):
        """A committed 205 apps-only Update A->B with its floor witness: control stamp, v4 scope, no data marker."""
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover
        floor_path = self.setup.support / fresh.FLOOR
        prior_floor = maintenance.digest(floor_path.read_bytes())
        writer = {**self.identity, 'engine': 3 + len(self.engines)}
        instantiate = cutover.EnrolledCutover
        captured = []

        def make_engine(*args, **kwargs):
            engine = instantiate(*args, **kwargs)
            captured.append(engine)
            return engine
        with patch.object(cutover, 'EnrolledCutover', side_effect=make_engine):
            _, self.apps_delivery, manifest, legacy_stamp = self.fixture.committed_fixture(
                prior=self.prior, release_id='apps-update-'+str(len(self.engines)+1), build=str(130+len(self.engines)))
        driver = captured[-1].driver
        with self.held(driver):
            apps = EnrolledAppsOnlyCutover(driver, self.key, self.volume, self.reference)
            legacy_stamp.unlink()
            self.apps_scope(apps, replace_legacy=True)
            row, plan, stamp = self.apps_journal(apps, maintenance.APPS_ONLY_FORWARD, 'handoff')
            apps.doors.mkdir(mode=0o700, exist_ok=True)
            maintenance.place_record(apps._stamp_path(plan), stamp)
            maintenance.place_record(apps.pending, apps._marker(row))
            finish_forward = UPDATE['UpdateFloorTests']().rewind_fixture_to_checked(apps, row)
            if before_witness is not None:
                before_witness(apps)
            witness = UpdateFloor(apps, self.key, self.reference, writer['team'], lambda: writer, lambda: prior_floor)
            witness.prepare()
            finish_forward()
            witness.settle()
            apps._clear(apps._read(driver.tx)[0])
            self.assertFalse(os.path.lexists(driver.data/maintenance.MARKER))
            self.assertFalse(os.path.lexists(legacy_stamp))
        self.prior = manifest
        self.engines.append(apps)
        return apps

    def test_install_over_missing_apps_is_admitted_after_a_committed_apps_only_update(self):
        """Review F4: end to end, Install-over-missing-apps of the release a committed apps-only Update installed."""
        from installer_missing_apps_admission import SAME_RELEASE, missing_apps_admission
        apps = self.stage_apps_update()
        driver = apps.driver
        for role in ('controller', 'viewer'):
            driver.slots[role].rename(self.setup.home/('kept-fixture-'+role))
        running = {**self.identity, 'engine': 5, 'executableSHA256': driver.incoming['cutover']['issuerSHA256']}
        before = self.origin._tree(self.setup.home)
        with patch('installer_starting_release.verify_absent_runtime', return_value=driver.slots['runtime']):
            observation = missing_apps_admission(self.apps_delivery, self.volume, self.fixture.authority,
                                                 lambda: dict(running))
        self.assertEqual((observation.kind, observation.tip), (SAME_RELEASE, driver.new_hash))
        self.assertEqual(self.origin._tree(self.setup.home), before)
        self.fixture.authority.confirm.assert_not_called()

    def test_apps_only_floor_proof_requires_the_recorded_data_folder_and_no_data_marker(self):
        """Review F5 (X19, X20): the apps-only floor witness checks the data folder identity and marker absence."""
        from installer_update_engine_floor import forward_proof

        def probe(apps):
            forward_proof(apps, committed=False)
            data = apps.driver.data
            marker = data/maintenance.MARKER
            maintenance.place_record(marker, apps._marker(apps._read(apps.driver.tx)[0]))
            with self.assertRaises(maintenance.CutoverRefusal):
                forward_proof(apps, committed=False)
            marker.unlink()
            moved = data.with_name(data.name+'-moved')
            data.rename(moved)
            data.mkdir(mode=0o700)
            try:
                with self.assertRaises(maintenance.CutoverRefusal):
                    forward_proof(apps, committed=False)
            finally:
                data.rmdir()
                moved.rename(data)
            forward_proof(apps, committed=False)
            # The v4 scope itself must name this data folder: an authenticated scope naming another one
            # refuses even though the journal's own folder check passes.
            from installer_production_issuer import _verified_scope
            from installer_update_scope import publish_apps_only_scope, read_enrolled_scope
            tx = apps.driver.tx
            path = apps.history/(tx+'.scope')
            original = path.read_bytes()
            body = _verified_scope(maintenance.read_object(path), tx, apps.scope_key, allow_apps_only=True)
            scope = read_enrolled_scope(apps.history, tx, apps.scope_key, allow_apps_only=True)
            selection = {key: body['selected'][key] for key in ('dataIdentity', 'dataStore', 'configSha256')}
            selection['dataIdentity'] = [selection['dataIdentity'][0], selection['dataIdentity'][1]+1]
            path.unlink()
            try:
                publish_apps_only_scope(apps.history, scope, body['runtime'], apps.scope_key, apps.volume,
                                        apps.volume.identity_at(apps.history), selection=selection,
                                        target_version=body['targetVersion'])
                with self.assertRaises(maintenance.CutoverRefusal):
                    forward_proof(apps, committed=False)
            finally:
                path.unlink(missing_ok=True)
                descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(descriptor, 'wb') as restored:
                    restored.write(original)
            forward_proof(apps, committed=False)
            self.probed = True
        self.stage_apps_update(before_witness=probe)
        self.assertTrue(self.probed)

    def test_next_update_after_a_committed_apps_only_update_selects_its_floor(self):
        """B3b item 2: B->C floor admission after a committed A->B apps-only Update."""
        apps = self.stage_apps_update()
        settled = maintenance.digest((self.setup.support/fresh.FLOOR).read_bytes())
        self.assertTrue((self.setup.support/fresh.WITNESSES/(apps.driver.tx+'.json')).exists())
        self.assert_selected(self.next_driver())
        self.assertEqual(maintenance.digest((self.setup.support/fresh.FLOOR).read_bytes()), settled)

    def test_a_rolled_back_apps_only_attempt_does_not_advance_the_floor(self):
        """B3b item 2: a rolled-back B->C apps-only row with its witness keeps the A->B floor."""
        from installer_engine_floor import read_witness
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover
        self.stage_apps_update()
        settled = maintenance.digest((self.setup.support/fresh.FLOOR).read_bytes())
        attempt = self.next_driver()
        with self.held(attempt):
            apps = EnrolledAppsOnlyCutover(attempt, self.key, self.volume, self.reference)
            self.apps_scope(apps)
            checked = maintenance.APPS_ONLY_FORWARD[:maintenance.APPS_ONLY_FORWARD.index('checks-passed')+1]
            row, _, _ = self.apps_journal(apps, [*checked, *maintenance.APPS_ONLY_REVERSE], 'attestation')
            writer = {**self.identity, 'engine': 4}
            service = UpdateFloor(apps, self.key, self.reference, writer['team'], lambda: writer, lambda: settled)
            body = {**service._common(), 'kind': 'update', 'transaction': attempt.tx, 'target': attempt.new_hash,
                    'settlement': {'journalBinding': row['binding']}, 'issuer': writer, 'priorFloor': settled}
            member = self.setup.support/fresh.WITNESSES/(attempt.tx+'.json')
            member.write_bytes(service._signed('engine-witness-v1', read_witness, body))
            member.chmod(0o600)
        self.assert_selected(self.next_driver())
        self.assertEqual(maintenance.digest((self.setup.support/fresh.FLOOR).read_bytes()), settled)

    def next_driver(self):
        self.prospective += 1
        manifest, _, _ = self.setup.release('probe-update-'+str(self.prospective), str(140+self.prospective))
        delivery, prior_digest = self.fixture.delivery(self.prior, keep=False, target=manifest)
        start = delivery.start(prior_digest).previous
        helpers = self.origin.fixture_module
        receipt = helpers['installer_finder'].receipt_for(delivery.package, start, 0)
        request = helpers['SignedUpdateRequest']('update', receipt, delivery.package, start, schema=3)
        scope = {'config':str(self.setup.old.config), 'data':str(self.setup.old.data), 'zvid':[False,None]}
        driver = issuer.InstalledDriver(request, self.setup.home, self.setup.applications, manifest, self.prior,
                                       scope, self.fixture.authority, self.key, expected_signing=self.origin.line)
        if (driver.root/'v2').exists():
            driver.use_enrolled_records(self.key, self.volume, self.reference)
        return driver

    def read(self, driver, *, running_issuer=None):
        from installer_floor_admission import selected_floor
        expected = {**self.identity, 'engine':5, 'executableSHA256':driver.incoming['cutover']['issuerSHA256']}
        return selected_floor(driver, self.volume, self.key, self.reference,
                              running_issuer or (lambda: expected))

    def assert_selected(self, driver):
        with self.held(driver):
            before = self.origin._tree(self.setup.home)
            expected = maintenance.digest((self.setup.support/fresh.FLOOR).read_bytes())
            self.assertEqual(self.read(driver), expected)
            self.assertEqual(self.origin._tree(self.setup.home), before)
        self.fixture.authority.confirm.assert_not_called()

    def absent_floor(self, driver, **issuer_fields):
        from installer_floor_admission import missing_apps_install_floor
        from installer_starting_release import VerifiedStart
        parked = replace(driver.request, action='install')
        start = VerifiedStart(driver.home, parked.previous, 'carried',
                              maintenance.canonical(driver.prior), driver.expected_signing)
        driver.request = parked
        observed = {**self.identity, 'engine':5,
                    'executableSHA256':driver.incoming['cutover']['issuerSHA256'], **issuer_fields}
        return missing_apps_install_floor(driver, self.volume, self.key, self.reference, lambda: observed, start)

    def test_missing_apps_floor_authenticates_the_settled_tip_without_a_live_pair(self):
        self.stage_update()
        driver = self.next_driver()
        for role in ('controller','viewer'):
            driver.old_slots[role].rename(self.setup.home/('kept-fixture-'+role))
        with self.held(driver):
            before = self.origin._tree(self.setup.home)
            expected = maintenance.digest((self.setup.support/fresh.FLOOR).read_bytes())
            with patch('installer_starting_release.verify_absent_runtime',return_value=driver.old_slots['runtime']) as verify:
                self.assertEqual(self.absent_floor(driver), expected)
            verify.assert_called_once()
            self.assertEqual(self.origin._tree(self.setup.home), before)
        self.fixture.authority.confirm.assert_not_called()

    def test_missing_apps_floor_refuses_an_older_or_different_issuer_without_approval(self):
        self.stage_update()
        driver = self.next_driver()
        for role in ('controller','viewer'):
            driver.old_slots[role].rename(self.setup.home/('kept-fixture-'+role))
        with self.held(driver), patch('installer_starting_release.verify_absent_runtime',return_value=driver.old_slots['runtime']):
            before = self.origin._tree(self.setup.home)
            for issuer_fields in ({'engine':2},{'executableSHA256':'0'*64}):
                with self.subTest(issuer_fields=issuer_fields), self.assertRaises(maintenance.CutoverRefusal):
                    self.absent_floor(driver, **issuer_fields)
                self.assertEqual(self.origin._tree(self.setup.home), before)
        self.fixture.authority.confirm.assert_not_called()

    def test_first_update_selects_fresh_floor_without_creating_v2(self):
        self.assert_selected(self.initial)
        self.assertFalse((self.initial.root/'v2').exists())

    def test_next_update_selects_first_committed_floor(self):
        self.stage_update()
        self.assert_selected(self.next_driver())

    def test_next_update_selects_second_committed_floor(self):
        self.stage_update()
        self.stage_update()
        self.assert_selected(self.next_driver())

    def assert_held(self, driver, **kwargs):
        from installer_floor_admission import HOLD
        with self.held(driver):
            before = self.origin._tree(self.setup.home)
            with self.assertRaises(maintenance.CutoverRefusal) as observed:
                self.read(driver, **kwargs)
            self.assertEqual(str(observed.exception), HOLD)
            self.assertEqual(self.origin._tree(self.setup.home), before)
        self.fixture.authority.confirm.assert_not_called()

    def test_aborted_before_checkpoint_keeps_the_fresh_floor(self):
        outcome = self.fixture.interrupted_settlement(self.initial.request, self.initial.incoming, rollback=False)
        self.assertEqual(outcome['state'], 'aborted')
        self.assert_selected(self.next_driver())

    def test_rolled_back_checkpoint_keeps_the_fresh_floor(self):
        outcome = self.fixture.interrupted_settlement(self.initial.request, self.initial.incoming, rollback=True)
        self.assertEqual(outcome['state'], 'rolled-back')
        self.assert_selected(self.next_driver())

    def test_authenticated_rollback_with_only_a_witness_temporary_keeps_the_floor(self):
        self.stage_update(interrupt_witness=True)
        previous = self.engines[0].driver
        # A new attempt of the same official release supplies independent pins
        # for the rolled-back publication even after its runtime was restored.
        earlier = previous.request
        receipt = self.origin.fixture_module['installer_finder'].receipt_for(earlier.incoming, earlier.previous, 1)
        request = replace(earlier, action='update', receipt=receipt)
        scope = {'config':str(previous.config), 'data':str(previous.data), 'zvid':[False,None]}
        retry = issuer.InstalledDriver(request, self.setup.home, self.setup.applications, previous.incoming,
                                      self.prior, scope, self.fixture.authority, self.key,
                                      expected_signing=self.origin.line)
        retry.use_enrolled_records(self.key, self.volume, self.reference)
        self.assertNotEqual(retry.tx, previous.tx)
        self.assert_selected(retry)

    def test_own_pending_settlement_goes_to_recovery_before_new_admission(self):
        # The same authentic request reopens after its commit, before either marker clears.
        with patch.object(cutover.EnrolledCutover, '_clear', autospec=True):
            self.stage_update()
        driver = self.engines[0].driver
        # The joined settlement fixture creates a recovery view. A new Update
        # for the same receipt must route to recovery before admission.
        driver.request = replace(driver.request, action='update')
        with self.held(driver):
            before = self.origin._tree(self.setup.home)
            with self.assertRaisesRegex(maintenance.CutoverRefusal, r'^This update needs recovery\. Keep zeroOS closed\.$'):
                self.read(driver)
            self.assertEqual(self.origin._tree(self.setup.home), before)
        self.fixture.authority.confirm.assert_not_called()

    def test_another_official_executable_cannot_admit_this_target(self):
        driver = self.next_driver()
        wrong = {**self.identity, 'engine':5, 'executableSHA256':'8'*64}
        self.assertNotEqual(wrong['executableSHA256'], driver.incoming['cutover']['issuerSHA256'])
        self.assert_held(driver, running_issuer=lambda:wrong)

    def test_incomplete_view_of_earlier_committed_witness_holds(self):
        import installer_floor_admission as admission

        self.stage_update()
        self.stage_update()
        driver = self.next_driver()
        self.assert_selected(driver)
        earlier = self.engines[0].driver.tx
        observe = admission._observe_store
        def incomplete_view(*args, **kwargs):
            view = observe(*args, **kwargs)
            remaining = dict(view.witnesses)
            self.assertIn(earlier, remaining)
            del remaining[earlier]
            return replace(view, witnesses=remaining)
        # Even though the latest floor and latest witness both succeed, admission
        # must account for the earlier commit named by authenticated history.
        with patch.object(admission, '_observe_store', side_effect=incomplete_view) as view:
            self.assert_held(driver)
        self.assertTrue(view.called)
        self.assert_selected(driver)

    def test_missing_retained_checkpoint_observation_holds(self):
        from installer_checkpoint_set import CheckpointSet
        self.stage_update()
        driver = self.next_driver()
        self.assert_selected(driver)
        with patch.object(CheckpointSet, '_load', side_effect=FileNotFoundError('Interrupted checkpoint read')) as read:
            self.assert_held(driver)
        read.assert_called()
        self.assert_selected(driver)

    def test_duplicate_witness_transaction_in_returned_view_holds(self):
        import installer_floor_admission as admission

        self.stage_update()
        driver = self.next_driver()
        self.assert_selected(driver)
        tx = self.engines[0].driver.tx
        decode = admission.read_witness
        seen = []
        def duplicated(*args, **kwargs):
            body = decode(*args, **kwargs)
            if body['kind'] == 'fresh':
                seen.append(body['transaction'])
                return {**body, 'transaction': tx}
            return body
        with patch.object(admission, 'read_witness', side_effect=duplicated):
            self.assert_held(driver)
        self.assertTrue(seen)

    def test_same_bytes_different_file_identity_between_observations_holds(self):
        self.stage_update()
        driver = self.next_driver()
        self.assert_selected(driver)
        member = self.setup.support / fresh.WITNESSES / (self.engines[0].driver.tx+'.json')
        initial_id = self.volume.identity_at(member)
        prior_identity = self.volume.identity_at
        switched = False
        reads_after_switch = []
        def observe_identity(path):
            if switched and path == member:
                reads_after_switch.append(path)
                return [initial_id[0], initial_id[1]+1]
            return prior_identity(path)
        def new_observation():
            nonlocal switched
            switched = True
            return {**self.identity, 'engine':5, 'executableSHA256':driver.incoming['cutover']['issuerSHA256']}
        with patch.object(self.volume, 'identity_at', side_effect=observe_identity):
            self.assert_held(driver, running_issuer=new_observation)
        self.assertTrue(reads_after_switch)
        self.assert_selected(driver)

    def assert_rechecks_directory(self, driver, folder, name):
        from installer_floor_admission import HOLD
        member = folder/name
        self.assertFalse(member.exists())
        state_after_change = []

        def observe_issuer():
            member.touch(mode=0o600, exist_ok=False)
            state_after_change.append(self.origin._tree(self.setup.home))
            return {**self.identity, 'engine':5,
                    'executableSHA256':driver.incoming['cutover']['issuerSHA256']}

        with self.held(driver):
            with self.assertRaises(maintenance.CutoverRefusal) as outcome:
                self.read(driver, running_issuer=observe_issuer)
            self.assertEqual(str(outcome.exception), HOLD)
            self.assertEqual(state_after_change, [self.origin._tree(self.setup.home)])
        self.fixture.authority.confirm.assert_not_called()

    def test_final_recheck_observes_floor_temporary_names(self):
        driver = self.next_driver()
        member, = (self.setup.support/fresh.WITNESSES).glob('*.json')
        # A harmless temporary for the verified Fresh attempt still changes
        # the directory membership during this single admission observation.
        name = f'{fresh.FLOOR}.{member.stem}.tmp-' + 'e'*32
        self.assert_rechecks_directory(driver, self.setup.support, name)

    def test_final_recheck_observes_maintenance_history_membership(self):
        self.stage_update()
        driver = self.next_driver()
        self.assert_rechecks_directory(driver, driver.root/'v2'/'maintenance-history', 'unfinished')


if __name__ == '__main__':
    unittest.main()
