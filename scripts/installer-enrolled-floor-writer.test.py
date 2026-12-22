"""Public Update forward and interrupted paths on the canonical disposable layout."""
from contextlib import ExitStack
from dataclasses import replace
import hmac
import json
import os
import uuid
from pathlib import Path
import runpy
import shutil
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch, Mock

import installer_enrolled_cutover as cutover
import installer_fresh_engine_floor as fresh
from installer_floor_admission import HOLD, selected_floor
import installer_maintenance_engine as engine
import installer_production_issuer as issuer
import installer_public_signing as public
import installer_signing_trust as trust
import installer_transaction as publication
from installer_enrolled_floor_writer import EnrolledFloorWriter
from installer_engine_floor import read_witness, read_floor

APPLY_STOP = issuer.InstalledDriver.stop
DELIVERY = runpy.run_path(str(Path(__file__).with_name('installer-enrolled-delivery.test.py')))


class PowerLoss(BaseException):
    pass


class EnrolledFloorWriterTests(unittest.TestCase):
    # 206 integration: these fixtures leave no ZeroOS entry in the home folder, so a held Check is earlier-files.
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.stack = stack
        self.cases = DELIVERY['EnrolledDeliveryTests']()
        scope = self.cases.committed_fixture.__globals__
        stack.enter_context(patch.dict(scope['SIGNING']['identifiers'], public.PUBLIC_ROLES))
        self.line = trust.read_manifest_signing({'schema':3, 'signing':scope['SIGNING']})
        stack.enter_context(patch.dict(scope, EXPECTED_LINE=self.line))
        self.addCleanup(self.cases.doCleanups)
        self.cases.setUp()
        setup = self.cases.setup
        self.key = b'k'*32
        self.ref = setup.reference
        self.volume = self.cases.volume
        incoming, _, self.prepared = setup.release('next-fixture', '125')
        delivery, prior_sha = self.cases.delivery(setup.prior, keep=False, target=incoming)
        self.delivery = delivery
        previous = delivery.start(prior_sha).previous
        receipt = DELIVERY['installer_finder'].receipt_for(delivery.package, previous, 0)
        request = DELIVERY['SignedUpdateRequest']('update', receipt, delivery.package, previous, schema=3)
        prior_runtime = issuer.installer.targets(setup.applications, setup.home, setup.prior['releaseID'])['runtime']
        selected = issuer._ordinary_selected(prior_runtime)
        self.scope = {'data':selected['root'], 'config':selected['configurationDirectory'], 'zvid':[False,None]}
        self.driver = issuer.InstalledDriver(request, setup.home, setup.applications, incoming, setup.prior,
                                           self.scope, self.cases.authority, self.key, expected_signing=self.line)
        with issuer.installer.installation_lock(setup.home, setup.account['uid']):
            self.stores = cutover.layout(setup.root, create=True)
            self.driver.use_enrolled_records(self.key, self.volume, self.ref)
            base = self.base = cutover.EnrolledCutover(self.driver, self.key, self.volume, self.ref)
        self.issuer = {'identifier':public.ISSUER_ID, 'role':'issuer', 'team':self.line.team,
                       'engine':3, 'executableSHA256':self.driver.incoming['cutover']['issuerSHA256']}
        def observe(line):
            self.assertEqual(line, self.line)
            return dict(self.issuer)
        self.observe = observe
        self.support = base.root.parent
        self.folder = self.support/fresh.WITNESSES
        self.folder.mkdir(mode=0o700)
        self.witness = self.folder/(self.driver.tx+'.json')
        self.path = self.support/fresh.FLOOR
        self.initial_nonce = uuid.uuid4().hex
        initial_receipt, = (self.support/'installer-history').glob('*.json')
        initial_issuer = {**self.issuer,'engine':2}
        initial = {'format':1, 'kind':'fresh', 'root':base._root_identity(), 'enrollment':self.ref,
                   'transaction':self.initial_nonce, 'priorFloor':None, 'issuer':initial_issuer,
                   'target':self.driver.old_hash, 'settlement':{'nonce':self.initial_nonce,
                   'receiptSHA256':engine.digest(initial_receipt.read_bytes())}}
        key = cutover.derived_key(self.key, self.volume, base.root, self.ref, 'engine-witness-v1')
        initial_path = self.folder/(self.initial_nonce+'.json')
        engine.place_record(initial_path, {'body':initial, 'mac':hmac.digest(key,engine.canonical(initial),'sha256').hex()})
        prior = {'format':1, 'root':base._root_identity(), 'enrollment':self.ref,
                 'settledBy':engine.digest(initial_path.read_bytes()), 'writer':initial_issuer, 'floor':2}
        seal = cutover.derived_key(self.key, self.volume, base.root, self.ref, 'engine-floor-v1')
        engine.place_record(self.path, {'body':prior,'mac':hmac.digest(seal,engine.canonical(prior),'sha256').hex()})
        self.before = self.path.read_bytes()
        locks = issuer.installation_lock_paths(self.support, self.driver.config, self.driver.data)
        self.lock_stack = stack.enter_context(ExitStack())
        self.driver.held = self.lock_stack.enter_context(issuer.lock_descriptions(locks, create_missing=False))
        self.authority = self.cases.authority
        self.authority.confirm.side_effect = lambda plan:engine.digest(engine.canonical(plan.__dict__))
        self.mock_host()
        self.writer = self.make_writer()

    def make_writer(self):
        return EnrolledFloorWriter(self.driver, self.key, self.volume, self.ref,
                                   verified_issuer=self.observe)

    def mock_host(self):
        driver = self.driver
        for name in ('check_space', 'stop', 'assert_quiet', 'retire'):
            self.stack.enter_context(patch.object(driver, name, return_value=True))
        self.stack.enter_context(patch.object(driver, 'verify_offer'))
        self.stack.enter_context(patch.object(driver, 'check_previous_start', return_value=()))
        self.stack.enter_context(patch.object(driver, 'witness', return_value={'trust':'5'*64, 'vpn':'6'*64}))
        self.stack.enter_context(patch('restore_promotion.require_clean_off'))
        self.stack.enter_context(patch('installer_apply._verify_retained_originals'))
        # No executable is shipped by the synthetic pair. Keep the actual pair,
        # selection and facts checks in InstalledDriver.verify_previous.
        self.stack.enter_context(patch('installer_startup.check_release'))
        self.plan = engine.Plan(driver.tx, driver.old_hash, driver.new_hash, **driver.facts(previous=True), migration_bytes=0)
        def start(plan, stamp):
            api = Mock()
            api.challenge.return_value = 'a'*64
            def opening(_):
                path = self.writer._stamp_path(plan)
                path.write_bytes(stamp)
                path.chmod(0o600)
                return engine.digest(stamp)
            api.open.side_effect = opening
            return api
        self.stack.enter_context(patch.object(driver, 'start_closed', side_effect=start))

    def prepare(self):
        approval = self.writer.approve_before_staging(self.plan)
        self.kept = self.support/'installer-starting'/(self.driver.new_hash+'.json')
        def stage(*args, **kwargs):
            # All byte copies must already be durable before the first stage operation.
            source = self.driver.request.incoming[0]/'installation-package.json'
            self.assertEqual(self.kept.read_bytes(), source.read_bytes())
            driver = self.driver
            driver.retained.mkdir(mode=0o700, parents=True)
            driver.staged['runtime'].parent.mkdir(mode=0o700)
            for role, staged in self.prepared.items():
                staged.rename(driver.staged[role])
            (driver.staged['runtime']/'.zeroos-runtime/launcher.lock').touch(mode=0o600)
        issuer._authenticated_context(self.stores,self.driver.request,self.base.scope_key,self.scope)
        with patch.object(issuer.installer,'stage_installation',side_effect=stage):
            issuer._stage_approved_update(self.driver, self.plan, self.ref, approval)

    def apply(self):
        self.prepare()
        return self.writer.run(self.plan)

    def recover(self):
        self.driver.request = replace(self.driver.request, action='recover')
        self.writer = self.make_writer()
        return self.writer.recover(self.driver.tx)

    def floor(self):
        return read_floor(self.path.read_bytes(), self.key, self.volume, self.base.root, self.ref, expected_team=self.line.team)

    def witness_body(self):
        return read_witness(self.witness.read_bytes(), self.key, self.volume, self.base.root, self.ref, expected_team=self.line.team)

    def _pause_update(self, stage, *, before=False):
        advance = self.writer._advance
        def at_frontier(record, current, *args, **kwargs):
            if current == stage and before:
                raise PowerLoss
            advance(record, current, *args, **kwargs)
            if current == stage:
                raise PowerLoss

        with patch.object(self.writer, '_advance', side_effect=at_frontier), self.assertRaises(PowerLoss):
            self.apply()
    def _remove_app_pair(self, parent):
        for app in issuer.installer.APPS:
            shutil.rmtree(parent/app)

    def _expect_missing_apps_hold(self, *, stage='apps-swapped', stamped=False, remove_previous=False):
        self._pause_update('doors-open' if stamped else stage, before=stamped)
        self._remove_app_pair(self.driver.retained if remove_previous else self.driver.applications)
        self.driver.request = replace(self.driver.request, action='recover')
        journal = self.base._path(self.driver.tx)
        markers = (self.base.pending, self.driver.data/engine.MARKER)
        objects = (journal, self.driver.receipt, *markers)
        before = {path: path.read_bytes() if path.exists() else None for path in objects}
        retirement_count = self.driver.retire.call_count
        restores = []
        advance = self.base._advance
        def observe_restore(checkpoint, *args, **kwargs):
            restores.append(checkpoint)
            return restore(checkpoint, *args, **kwargs)

        restore = issuer.CheckpointSet.restore
        with (patch.object(issuer.CheckpointSet, 'restore', observe_restore),
              patch.object(self.base, '_advance', wraps=advance) as progresses,
              self.assertRaises((ValueError, OSError))):
            self.base.recover(self.driver.tx)
        after = {path: path.read_bytes() if path.exists() else None for path in objects}
        stages = [call.args[1] for call in progresses.call_args_list]
        self.assertEqual((len(restores), stages, after == before), (0, [], True),
                         'public hold must precede all recovery writes')
        self.assertEqual(self.driver.retire.call_count, retirement_count, 'public hold must precede retirement')

    def test_L107_stopping_update_then_missing_previous_apps_holds_in_place(self):
        self._expect_missing_apps_hold(stage='stopping')

    def test_N110_genuine_no_effects_at_space_checked_reaches_existing_abort(self):
        self._pause_update('space-checked')
        self._remove_app_pair(self.driver.applications)
        self.assertFalse(self.driver.receipt.exists())
        self.assertFalse((self.driver.data/engine.MARKER).exists())
        self.driver.request = replace(self.driver.request, action='recover')
        with patch.object(issuer.CheckpointSet, 'restore') as restore:
            result = self.base.recover(self.driver.tx)
        self.assertEqual(result['state'], 'aborted')
        self.assertFalse(self.base.pending.exists())
        self.assertFalse(self.driver.receipt.exists())
        restore.assert_not_called()

    def test_L106_unfinished_reverse_missing_incoming_apps_holds_before_restore(self):
        self._expect_missing_apps_hold()

    def test_L106_unfinished_stamped_missing_incoming_apps_holds_before_advance(self):
        self._expect_missing_apps_hold(stamped=True)

    def test_L106_unfinished_reverse_missing_previous_pair_holds_before_restore(self):
        self._expect_missing_apps_hold(remove_previous=True)

    def _missing_apps_observed(self):
        from installer_public_chooser import AppPair, InstallFence, InstallerObservations
        return InstallerObservations(delivery_verified=True, platform_supported=True, finder_busy=False,
            install_fence=InstallFence.ABSENT, pending_recovery=False, applications_path='/Applications',
            destination_writable=True, app_pair=AppPair.ABSENT, apps_owner=None, has_installation_record=None,
            has_local_workspace=None, has_runtime_or_history=None, ports_free=True)

    def _finish_then_delete_apps(self, housekeeping=False):
        result = self.apply()
        self.assertEqual(result['state'], 'committed')
        if housekeeping:
            self._housekeeping(result)
        self.assertFalse(self.base.pending.exists())
        self.assertFalse((self.driver.data/engine.MARKER).exists())
        for app in issuer.installer.APPS:
            shutil.rmtree(self.driver.applications/app)
        self.assertIsNone(issuer._pending_enrolled_attempt(self.base, self.key, self.volume, self.ref))
        # Release the fixture's handles; the admission takes its own installation locks.
        self.lock_stack.close()
        self.driver.held = None
        self.confirmations = self.authority.confirm.call_count

    def _tree(self):
        home = self.cases.setup.home
        return {str(path.relative_to(home)): (path.lstat().st_ino, path.lstat().st_mode,
                path.read_bytes() if path.is_file() and not path.is_symlink() else None)
                for path in sorted(home.rglob('*'))}

    def _admit(self, delivery, *, issuer_fields=None, real_runtime=False):
        from installer_missing_apps_admission import missing_apps_admission
        running = {**self.issuer, 'engine':5,
                   'executableSHA256':delivery.checked_manifest(delivery.package)['cutover']['issuerSHA256'],
                   **(issuer_fields or {})}
        runtime = issuer.installer.targets(self.driver.applications, self.driver.home,
                                           self.driver.incoming['releaseID'])['runtime']
        self.absent_runtime_calls = []
        if real_runtime:
            return missing_apps_admission(delivery, self.volume, self.authority, lambda: dict(running))
        def absent_runtime(*args, **kwargs):
            self.absent_runtime_calls.append((args, kwargs))
            return runtime
        with patch('installer_starting_release.verify_absent_runtime', side_effect=absent_runtime):
            return missing_apps_admission(delivery, self.volume, self.authority, lambda: dict(running))

    def _choose(self, join):
        from installer_chooser_layout import observed_application_candidate
        with patch('qualification.actual_account', return_value=self.cases.setup.account):
            return observed_application_candidate(self._missing_apps_observed(), missing_apps=join)

    def _retrying_install_after_settled_failure(self, stage, expected):
        from installer_public_chooser import CheckResult
        from installer_finder import receipt_for
        self._pause_update(stage)
        if expected == 'aborted':
            self._remove_app_pair(self.driver.applications)
        self.driver.request = replace(self.driver.request, action='recover')
        self.assertEqual(self.base.recover(self.driver.tx)['state'], expected)
        if expected == 'rolled-back':
            self._remove_app_pair(self.driver.applications)
        self.lock_stack.close()
        self.driver.held = None
        before = self._tree()
        key_calls = self.authority.confirm.call_count
        observed = []
        from installer_floor_admission import missing_apps_install_floor
        def floor(driver, *args):
            observed.append(driver.request.receipt)
            return missing_apps_install_floor(driver, *args)
        with patch('installer_floor_admission.missing_apps_install_floor', side_effect=floor):
            result = self._choose(lambda: self._admit(self.delivery, real_runtime=True))
        self.assertIs(result, CheckResult.CHECK_INSTALL_KEEP_DATA)
        self.assertEqual(observed, [receipt_for(self.delivery.package, self.driver.request.previous, 1)])
        with patch('installer_finder.MAX_ATTEMPTS', 1):
            self.assertIs(self._choose(lambda: self._admit(self.delivery, real_runtime=True)),
                          CheckResult.EARLIER_FILES)
        self.assertEqual(self.authority.confirm.call_count, key_calls)
        self.assertEqual(self._tree(), before)

    def test_L100_retry_after_no_effects_abort_advances_the_receipt_ordinal(self):
        self._retrying_install_after_settled_failure('space-checked', 'aborted')

    def test_L100_retry_after_full_rollback_advances_the_receipt_ordinal(self):
        self._retrying_install_after_settled_failure('apps-swapped', 'rolled-back')

    def test_L100_refuses_to_advance_an_offline_rollback(self):
        from installer_public_chooser import CheckResult
        self._pause_update('apps-swapped')
        self.driver.request = replace(self.driver.request, action='recover')
        with patch.object(self.driver, 'check_previous_start', return_value=('previous-startup-unavailable',)):
            self.assertEqual(self.base.recover(self.driver.tx)['state'], 'rolled-back-offline')
        self._remove_app_pair(self.driver.applications)
        self.lock_stack.close()
        self.driver.held = None
        before = self._tree()
        self.assertIs(self._choose(lambda: self._admit(self.delivery, real_runtime=True)),
                      CheckResult.EARLIER_FILES)
        self.assertEqual(self._tree(), before)

    def test_L100_advances_authenticated_stopped_preparation(self):
        from installer_public_chooser import CheckResult
        from installer_finder import receipt_for
        self.prepare()
        self.assertFalse(self.base._path(self.driver.tx).exists())
        self.base.assert_abandoned_preparation(self.driver.tx)
        self._remove_app_pair(self.driver.applications)
        self.lock_stack.close()
        self.driver.held = None
        before = self._tree()
        observed = []
        from installer_floor_admission import missing_apps_install_floor
        def floor(driver, *args):
            observed.append(driver.request.receipt)
            return missing_apps_install_floor(driver, *args)
        with patch('installer_floor_admission.missing_apps_install_floor', side_effect=floor):
            self.assertIs(self._choose(lambda: self._admit(self.delivery, real_runtime=True)),
                          CheckResult.CHECK_INSTALL_KEEP_DATA)
        self.assertEqual(observed, [receipt_for(self.delivery.package, self.driver.request.previous, 1)])
        self.assertEqual(self._tree(), before)

        read = issuer.read_enrolled_scope
        def read_held_variant(*args, **kwargs):
            scope = read(*args, **kwargs)
            return replace(scope, action='update-apps-absent') if scope.transaction == self.driver.tx else scope
        # The future scope reader must report its authenticated action. A held
        # new variant must never inherit the ordinary preparation disposition.
        with patch.object(issuer, 'read_enrolled_scope', side_effect=read_held_variant):
            self.assertIs(self._choose(lambda: self._admit(self.delivery, real_runtime=True)),
                          CheckResult.EARLIER_FILES)
        self.assertEqual(self._tree(), before)

    def test_L100_refuses_unaccounted_staging_for_the_available_ordinal(self):
        from installer_public_chooser import CheckResult
        from installer_finder import receipt_for
        self._finish_then_delete_apps()
        same = (None, *self.delivery.package[1:])
        name = receipt_for(self.delivery.package, same, 0)
        for parent in (self.support, self.driver.applications):
            with self.subTest(stage_side=parent.name):
                staging = parent/('.zeroos-stage-'+name[:-5])
                staging.mkdir(mode=0o700)
                before = self._tree()
                self.assertIs(self._choose(lambda: self._admit(self.delivery, real_runtime=True)),
                              CheckResult.EARLIER_FILES)
                self.assertEqual(self._tree(), before)
                self.assertTrue(staging.is_dir())
                staging.rmdir()

    def test_L100_listed_unreadable_start_uses_explicit_refusal(self):
        from installer_public_chooser import CheckResult
        from installer_starting_release import StartRefusal
        self._finish_then_delete_apps()
        later, _, _ = self.cases.setup.release('later-official', '127')
        delivery, _ = self.cases.delivery(self.driver.incoming, keep=False, target=later)
        before = self._tree()
        with patch.object(type(delivery), 'start', side_effect=StartRefusal('synthetic unavailable')):
            self.assertIs(self._choose(lambda: self._admit(delivery)), CheckResult.START_UNVERIFIED)
        self.assertEqual(self._tree(), before)

    def test_L100_requires_actual_authenticated_delivery_type(self):
        self._finish_then_delete_apps()
        fields = {name: getattr(self.delivery, name)
                  for name in ('package', 'home', 'applications', 'signing', 'sealed_members')}
        imitation = SimpleNamespace(**fields, checked_manifest=self.delivery.checked_manifest, start=self.delivery.start)
        before = self._tree()
        with patch.object(self.authority, 'receipt_key', wraps=self.authority.receipt_key) as key:
            with self.assertRaises(engine.CutoverRefusal):
                self._admit(imitation)
            key.assert_not_called()
        self.assertEqual(self._tree(), before)

    def test_L100_refuses_an_untyped_admission_before_chooser_offers_install(self):
        from installer_public_chooser import CheckResult
        self._finish_then_delete_apps()
        before = self._tree()
        self.assertIs(self._choose(lambda: SimpleNamespace(kind='same-release')), CheckResult.EARLIER_FILES)
        self.assertEqual(self._tree(), before)

    def test_L100_refuses_fresh_fence_or_incomplete_layout_before_opening_key(self):
        from installer_fresh import FRESH_ATTEMPT
        self._finish_then_delete_apps()
        fence = self.support/FRESH_ATTEMPT
        with patch.object(self.authority, 'receipt_key', wraps=self.authority.receipt_key) as key:
            with patch.object(cutover, 'complete_layout', return_value=False):
                with self.assertRaises(engine.CutoverRefusal):
                    self._admit(self.delivery)
                key.assert_not_called()
            engine.place_record(fence, {'synthetic':True})
            with self.assertRaises(engine.CutoverRefusal):
                self._admit(self.delivery)
            key.assert_not_called()
        self.assertEqual(engine.read_object(fence), {'synthetic':True})

    def test_missing_apps_writer_requires_the_admitted_ordinal_under_live_locks(self):
        from installer_cutover import SignedUpdateRequest
        from installer_finder import receipt_for
        from installer_missing_apps_admission import admitted_missing_apps_writer
        self._finish_then_delete_apps()
        package = self.delivery.package
        previous = (None, *package[1:])
        receipt = receipt_for(package, previous, 0)
        request = SignedUpdateRequest('place-apps', receipt, package, previous, schema=4)
        running = {**self.issuer, 'engine': 5,
                   'executableSHA256': self.delivery.checked_manifest(package)['cutover']['issuerSHA256']}
        before = self._tree()
        for candidate in (replace(request, receipt=receipt_for(package, previous, 1)),
                          replace(request, schema=3), replace(request, action='update')):
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                with admitted_missing_apps_writer(candidate, self.delivery, self.volume, self.authority,
                                                  lambda: running):
                    self.fail('unexpected writer')
        with admitted_missing_apps_writer(request, self.delivery, self.volume, self.authority,
                                          lambda: running) as (writer, admission, key):
            self.assertTrue(writer.held)
            self.assertEqual(writer.tx, uuid.UUID(receipt[:-5]).hex)
            self.assertEqual(writer.request, request)
            self.assertEqual(admission.floor, engine.digest(self.path.read_bytes()))
            self.assertEqual(key, self.key)
            with writer.require_custody():
                self.assertEqual(writer.data, self.driver.data)
        with self.assertRaises(ValueError), writer.require_custody():
            self.fail('custody survived release')
        self.assertEqual(before, self._tree())
        self.assertEqual(self.authority.confirm.call_count, self.confirmations)

    def test_newer_model_store_refuses_before_floor_writer_consent(self):
        library = self.driver.config/'model-library.json'
        library.write_bytes(b'{"version":2}')
        before = self.authority.confirm.call_count
        with self.assertRaisesRegex(engine.CutoverRefusal, 'can.t read'):
            self.writer.approve_before_staging(self.plan)
        self.assertEqual(self.authority.confirm.call_count, before)
        self.assertEqual(library.read_bytes(), b'{"version":2}')

    def test_newer_model_store_refuses_at_missing_apps_entry_before_consent(self):
        from installer_cutover import SignedUpdateRequest
        from installer_finder import receipt_for
        from installer_missing_apps_writer import install_missing_apps
        self._finish_then_delete_apps()
        library = self.driver.config/'model-library.json'
        library.write_bytes(b'{"version":2}')
        info = library.stat()
        prior = (None, *self.delivery.package[1:])
        for action in ('place-apps', 'update-apps-absent'):
            with self.subTest(action=action):
                delivery = self.delivery
                if action == 'update-apps-absent':
                    target, _, _ = self.cases.setup.release('next-absent', '126')
                    delivery, _ = self.cases.delivery(self.driver.incoming, keep=False, target=target)
                package = delivery.package
                request = SignedUpdateRequest(action, receipt_for(package, prior, 0), package, prior, schema=4)
                running = {**self.issuer, 'engine': 5,
                           'executableSHA256': delivery.checked_manifest(package)['cutover']['issuerSHA256']}
                before = self._tree()
                with patch('installer_missing_apps_writer._Writer') as writer:
                    with self.assertRaisesRegex(engine.CutoverRefusal, 'can.t read'):
                        install_missing_apps(request, delivery, self.volume, self.authority, lambda: running)
                writer.assert_not_called()
                self.authority.approve_missing_apps.assert_not_called()
                self.assertEqual(self.authority.confirm.call_count, self.confirmations)
                self.assertEqual((library.read_bytes(), library.stat().st_ino, library.stat().st_mtime_ns),
                                 (b'{"version":2}', info.st_ino, info.st_mtime_ns))
                self.assertEqual(before, self._tree())

    def test_missing_apps_approval_binds_model_settings_floor_and_original_runtime(self):
        from installer_cutover import SignedUpdateRequest
        from installer_finder import receipt_for
        from installer_missing_apps_admission import admitted_missing_apps_writer
        from installer_missing_apps_consent import consent_digest
        self._finish_then_delete_apps()
        package = self.delivery.package
        previous = (None, *package[1:])
        request = SignedUpdateRequest('place-apps', receipt_for(package, previous, 0), package, previous, schema=4)
        running = {**self.issuer, 'engine': 5,
                   'executableSHA256': self.delivery.checked_manifest(package)['cutover']['issuerSHA256']}
        with admitted_missing_apps_writer(request, self.delivery, self.volume, self.authority, lambda: running) as opened:
            writer, admission, key = opened
            with patch.object(writer, 'assert_quiet'), patch.object(writer, 'witness', return_value=self.plan.witness), \
                    patch('installer_missing_apps_consent.require_clean_off', return_value={'sha256': 'c'*64}):
                plan = engine.Plan(writer.tx, writer.old_hash, writer.new_hash, **writer.facts(previous=True),
                                   migration_bytes=0, action=request.action)
                def pin(stamp='e'*64):
                    return consent_digest(writer, self.volume, key, admission, plan, stamp)
                original = pin()
                self.assertNotEqual(original, pin('f'*64))
                library = writer.config/'model-library.json'
                self.assertFalse(library.exists())
                library.write_bytes(b'{"roles":{}}')
                self.assertNotEqual(original, pin())
                library.unlink()
                self.assertEqual(original, pin())
                runtime = writer.old_slots['runtime']
                observed = self.volume.identity_at
                with patch.object(self.volume, 'identity_at',
                                  side_effect=lambda p: [observed(p)[0], observed(p)[1]+1] if p == runtime else observed(p)):
                    self.assertNotEqual(original, pin())
                old_floor = self.path.read_bytes()
                self.path.write_bytes(b'invalid')
                with self.assertRaises(ValueError):
                    pin()
                self.path.write_bytes(old_floor)
                self.assertEqual(original, pin())
        self.assertEqual(self.authority.confirm.call_count, self.confirmations)

    def test_issuer_same_release_last_cancel_uses_actual_approval_staging_and_discard(self):
        from installer_cutover import SignedUpdateRequest
        from installer_finder import receipt_for
        from installer_missing_apps_writer import install_missing_apps
        for role, name in (('viewer', 'ZER0.app'), ('controller', 'zeroOS.app')):
            shutil.copytree(self.prepared[role], self.delivery.package[0]/name)
        self._finish_then_delete_apps()
        package = self.delivery.package
        previous = (None, *package[1:])
        request = SignedUpdateRequest('place-apps', receipt_for(package, previous, 0), package, previous, schema=4)
        running = {**self.issuer, 'engine': 5,
                   'executableSHA256': self.delivery.checked_manifest(package)['cutover']['issuerSHA256']}
        progress = SimpleNamespace(poll=Mock(side_effect=[False, True]), accept=Mock(), close=Mock())
        consent = self.authority.approve_missing_apps
        consent.side_effect = lambda action, pin: pin
        def private_tree(folder):
            return {p.relative_to(folder): (p.lstat().st_ino, p.read_bytes() if p.is_file() else None)
                    for p in folder.rglob('*')}
        before = [private_tree(p) for p in (self.driver.data, self.driver.config, self.driver.slots['runtime'])]
        with patch.object(issuer.EnrolledMissingAppsDriver, 'assert_quiet'), \
                patch.object(issuer.EnrolledMissingAppsDriver, 'witness', return_value=self.plan.witness), \
                patch('installer_missing_apps_consent.require_clean_off', return_value={'sha256': 'c'*64}):
            outcome = install_missing_apps(request, self.delivery, self.volume, self.authority, lambda: running, progress)
        self.assertEqual((outcome['events'], outcome['reason'], outcome['stamped']),
                         (['approved', 'aborted'], 'interrupted', False))
        consent.assert_called_once()
        self.assertEqual(consent.call_args.args[0], 'place-apps')
        self.assertEqual(self.authority.confirm.call_count, self.confirmations)
        self.assertEqual(before, [private_tree(p) for p in (self.driver.data, self.driver.config, self.driver.slots['runtime'])])
        self.assertFalse(any((self.driver.applications/name).exists() for name in issuer.installer.APPS))
        self.assertFalse((self.driver.applications/('.zeroos-stage-'+request.receipt[:-5])).exists())
        self.assertFalse(self.base.pending.exists())
        progress.accept.assert_called_once()
        progress.close.assert_not_called()

    def _complete_missing_apps(self, forward, retry=False, native=False, after_abort=None, edit_settings=False, housekeeping=False):
        from installer_cutover import SignedUpdateRequest
        from installer_finder import receipt_for
        if forward:
            target, _, source = self.cases.setup.release('third-fixture', '126')
            delivery, _ = self.cases.delivery(self.driver.incoming, keep=False, target=target)
            runtime_input = delivery.package[0]/'releases'/target['releaseID']
            runtime_input.parent.mkdir()
            shutil.copytree(source['runtime'], runtime_input)
            shutil.copy2(source['inventory'], delivery.package[0]/'release-inventory.json')
        else:
            delivery, source = self.delivery, self.prepared
        for role, name in (('viewer', 'ZER0.app'), ('controller', 'zeroOS.app')):
            shutil.copytree(source[role], delivery.package[0]/name)
        if housekeeping and not forward:
            root = delivery.package[0]
            (root/'releases').mkdir()
            shutil.copytree(source['runtime'], root/'releases'/self.driver.incoming['releaseID'])
            shutil.copy2(source['inventory'], root/'release-inventory.json')
        self._finish_then_delete_apps(housekeeping=housekeeping)
        old_floor = self.path.read_bytes()
        package = delivery.package
        previous = (None, *self.delivery.package[1:])
        action = 'update-apps-absent' if forward else 'place-apps'
        request = SignedUpdateRequest(action, receipt_for(package, previous, 0), package, previous, schema=4)
        running = {**self.issuer, 'engine': 5,
                   'executableSHA256': delivery.checked_manifest(package)['cutover']['issuerSHA256']}
        progress = SimpleNamespace(poll=Mock(side_effect=[False, False, True]), accept=Mock(), close=Mock())
        self.authority.approve_missing_apps.side_effect = lambda action, pin: pin
        prior_runtime = self.volume.identity_at(self.driver.slots['runtime'])
        library = self.driver.config/'model-library.json'
        saved = json.dumps({'version': 1, 'folders': [], 'approvals': [], 'overrides': [],
                            'assignments': {'chat': None, 'research': None, 'coding': None},
                            'autoPick': False}).encode()
        changed = saved.replace(b'false', b'true')
        library.write_bytes(saved)
        from installer_missing_apps_writer import _Preparation
        if retry or after_abort:
            cancel = SimpleNamespace(poll=Mock(side_effect=[False, True]), accept=Mock(), close=Mock())
            stopped = self._run_placement(request, delivery, running, cancel)
            self.assertEqual((stopped['events'], stopped['reason']), (['approved', 'aborted'], 'interrupted'))
            cancel.accept.assert_called_once()
            self.assertEqual(self.path.read_bytes(), old_floor)
            if after_abort is not None:
                return after_abort(request, delivery, running)
            if edit_settings:
                library.write_bytes(changed)
                settings = self.driver.config/'config.json'
                settings.write_bytes(settings.read_bytes()+b'\n')
            request = replace(request, receipt=receipt_for(package, previous, 1))
        budgets = []
        writer = []
        measure = _Preparation.has_space
        def under_original_locks(preparation, before_staging):
            with preparation.driver.require_custody():
                writer[:] = [preparation.driver]
                self.assertEqual(self.authority.approve_missing_apps.call_args.args[0], action)
                budgets.append((before_staging, preparation.engine.pending.exists(),
                               (preparation.engine.history/(preparation.plan.transaction+'.scope')).exists()))
                return measure(preparation, before_staging)
        from contextlib import ExitStack
        from installer_missing_apps_progress import NativePlacementProgress
        frames = []
        def exchange(frame):
            version, variant, approval, verb = frame.decode('ascii').split(' ')
            self.assertEqual((version, variant, approval), ('zeroos-placement/1', action,
                             self.authority.approve_missing_apps.call_args.args[1]))
            if verb == 'installed':
                self.assertIsNone(writer[0].held)
                self.assertFalse(self.base.pending.exists())
            frames.append(verb)
            return 1
        with ExitStack() as stack:
            stack.enter_context(patch.object(_Preparation, 'has_space', under_original_locks))
            if native:
                stack.enter_context(patch('installer_missing_apps_progress.NativePlacementProgress',
                    side_effect=lambda action, pin: NativePlacementProgress(action, pin, exchange=exchange)))
            outcome = self._run_placement(request, delivery, running, None if native else progress)
        self.assertEqual(budgets, [(True, False, False), (False, False, True),
                                   (False, True, True), (False, True, True)])
        if retry:
            self.assertNotEqual(*[call.args[1] for call in self.authority.approve_missing_apps.call_args_list])

        self.assertEqual((outcome['state'], outcome['reason'], outcome['stamped']), ('committed', 'handoff', True))
        self.assertEqual(self.volume.identity_at(self.driver.slots['runtime']), prior_runtime)
        self.assertEqual(library.read_bytes(), changed if edit_settings else saved)
        self.assertEqual(self.path.read_bytes() != old_floor, forward)
        self.assertTrue(all((self.driver.applications/name).is_dir() for name in issuer.installer.APPS))
        self.assertFalse(self.base.pending.exists())
        self.assertFalse((self.driver.data/engine.MARKER).exists())
        if native:
            self.assertEqual(frames, ['begin', 'poll', 'poll', 'close', 'installed', 'finish'])
        else:
            self.assertEqual(progress.poll.call_count, 2)
            progress.close.assert_called_once()
            progress.accept.assert_not_called()
        return delivery, request

    def _run_placement(self, request, delivery, running, progress):
        from installer_missing_apps_writer import install_missing_apps
        with patch.object(issuer.EnrolledMissingAppsDriver, 'stop', APPLY_STOP), \
                patch.object(issuer.EnrolledMissingAppsDriver, 'assert_quiet'), \
                patch.object(issuer.EnrolledMissingAppsDriver, 'witness', return_value=self.plan.witness), \
                patch.object(issuer.EnrolledMissingAppsDriver, 'start_closed', side_effect=self.driver.start_closed.side_effect), \
                patch.object(issuer.EnrolledMissingAppsDriver, 'retire', return_value=True), \
                patch('installer_missing_apps_consent.require_clean_off', return_value={'sha256': 'c'*64}):
            try:
                return install_missing_apps(request, delivery, self.volume, self.authority, lambda: running, progress)
            except engine.CutoverRefusal as error:
                if error.__context__ is not None:
                    raise AssertionError('The fixture stopped inside the missing-apps writer') from error.__context__
                raise

    def test_issuer_same_release_finishes_with_existing_floor(self):
        self._complete_missing_apps(False)

    def test_issuer_absent_forward_settles_new_floor(self):
        self._complete_missing_apps(True)

    def test_same_tip_replacement_does_not_create_a_retention_generation(self):
        import installer_retention as retention
        from installer_checkpoint_expiry import _bind
        delivery, request = self._complete_missing_apps(False)
        locks = issuer.installation_lock_paths(self.support, self.driver.config, self.driver.data)
        with issuer.lock_descriptions(locks, create_missing=False) as held:
            self.driver.held = held
            try:
                view = retention.EnrolledHistory(self.base, self.key, self.volume, self.ref,
                                                self.driver.applications, self.driver.home)
                chain, protected = retention._lineage(self.base)
                self.assertEqual([edge.transaction for edge in chain], [self.plan.transaction])
                self.assertFalse(protected)
                self.assertIn(request.incoming[1], retention._known_packages(view))
                checkpoint, proof, row, birth = _bind(view, chain[0])
                self.assertEqual((row['reason'], birth['transaction']), ('handoff', self.plan.transaction))
            finally:
                self.driver.held = None

    def _housekeeping(self, result):
        import installer_release_payloads as payloads
        from installer_retention import EnrolledHistory
        from rollback_kit import inventory
        def verify_package(view, path, digest, helper):
            raw = (path/'installation-package.json').read_bytes()
            self.assertEqual(engine.digest(raw), digest)
            manifest = json.loads(raw)
            self.assertEqual(helper, manifest['keyHelper']['sha256']+':'+manifest['keyHelper']['cdhash'])
            self.assertEqual(engine.digest((path/'release-inventory.json').read_bytes()), manifest['runtimeInventorySha256'])
            self.assertEqual({name: inventory(path/name) for name in issuer.installer.APPS}, manifest['apps'])
            issuer.installer.immutable_runtime(path/'releases'/manifest['releaseID'], path/'release-inventory.json')
            return manifest
        # This fixture's synthetic volume contains just its disposable home. Its metadata spool
        # must share that volume, outside all selected, installation and publication folders.
        temporary = tempfile.TemporaryDirectory
        def private_spool(*args, **kwargs):
            if kwargs.get('prefix') in ('zeroos-retirement-inventory-', 'zeroos-checkpoint-inventory-'):
                kwargs['dir'] = self.driver.home
            return temporary(*args, **kwargs)
        with (patch.object(EnrolledHistory, 'verify', return_value=None),
              patch.object(EnrolledHistory, 'verify_package', verify_package),
              patch.object(tempfile, 'TemporaryDirectory', private_spool)):
            outcome = payloads.post_success(self.base, self.key, self.volume, self.ref,
                                            self.driver.applications, self.driver.home, result)
        self.assertNotIn('hold', outcome, outcome)
        return outcome

    def _two_ordinary_successors(self, forward, *, named_package=False):
        from installer_cutover import SignedUpdateRequest
        from installer_finder import receipt_for
        import installer_release_payloads as payloads
        import installer_retention as retention
        delivered, placement = self._complete_missing_apps(forward, housekeeping=True)
        prior = delivered.checked_manifest(delivered.package)
        if not forward:
            self._remove_app_pair(self.driver.applications)
            second = replace(placement, receipt=receipt_for(delivered.package, placement.previous, 1))
            running = {**self.issuer, 'engine': 5, 'executableSHA256': prior['cutover']['issuerSHA256']}
            progress = SimpleNamespace(poll=Mock(return_value=False), accept=Mock(), close=Mock())
            self.assertEqual(self._run_placement(second, delivered, running, progress)['state'], 'committed')
        placed_ids = {role: self.volume.identity_at(self.driver.slots[role]) for role in ('controller', 'viewer')}
        data, config = self.driver.data, self.driver.config
        library = (config/'model-library.json').read_bytes()
        data_id, config_id = self.volume.identity_at(data), self.volume.identity_at(config)
        placed_tx = uuid.UUID(placement.receipt[:-5]).hex
        generation_tx = placed_tx if forward else self.plan.transaction
        shelf = self.base.root/'retention'/'used-releases'/generation_tx
        anchor_file = shelf/'anchor.json'
        self.assertTrue(anchor_file.exists(), 'settled version births register their own published generation')
        birth_bytes = anchor_file.read_bytes()
        previous_path = delivered.package[0]
        operations = []
        for number in (1, 2):
            target, _, self.prepared = self.cases.setup.release('ordinary-after-'+str(number), str(126+number))
            next_delivery, start_pin = self.cases.delivery(prior, keep=False, target=target)
            previous = next_delivery.start(start_pin).previous
            if named_package:
                previous = (previous_path, *previous[1:])
            request = SignedUpdateRequest('update', receipt_for(next_delivery.package, previous, 0),
                                         next_delivery.package, previous, schema=2 if named_package else 3)
            if named_package:
                root = next_delivery.package[0]
                (root/'releases').mkdir()
                shutil.copytree(self.prepared['runtime'], root/'releases'/target['releaseID'])
                shutil.copy2(self.prepared['inventory'], root/'release-inventory.json')
                for role in placed_ids:
                    shutil.copytree(self.prepared[role], root/self.driver.slots[role].name)
            driver = issuer.InstalledDriver(request, self.cases.setup.home, self.cases.setup.applications,
                                            target, prior, self.scope, self.authority, self.key, expected_signing=self.line)
            locks = issuer.installation_lock_paths(self.support, config, data)
            with issuer.lock_descriptions(locks, create_missing=False) as held:
                driver.held = held
                self.driver = driver
                try:
                    driver.use_enrolled_records(self.key, self.volume, self.ref)
                    self.base = cutover.EnrolledCutover(driver, self.key, self.volume, self.ref)
                    self.issuer.update(engine=7, executableSHA256=target['cutover']['issuerSHA256'])
                    self.mock_host()
                    if named_package:
                        # The existing enrolled, path-named request can register a full predecessor package.
                        self.writer = self.base
                        issuer._authenticated_context(self.stores, request, self.base.scope_key, self.scope)
                        driver.retained.mkdir(mode=0o700, parents=True)
                        driver.staged['runtime'].parent.mkdir(mode=0o700)
                        for role, staged in self.prepared.items():
                            staged.rename(driver.staged[role])
                        (driver.staged['runtime']/'.zeroos-runtime/launcher.lock').touch(mode=0o600)
                        result = self.base.run(self.plan, None, self.authority)
                    else:
                        self.writer = self.make_writer()
                        result = self.apply()
                    self.assertEqual((result['state'], result['reason'], result['stamped']), ('committed','handoff',True))
                    operations.insert(0, driver.tx)
                    lineage, _ = retention._lineage(self.base)
                    self.assertEqual([edge.transaction for edge in lineage[:number]], operations)
                    self.assertEqual(len(lineage), number+1+int(forward))
                    if number == 1:
                        view = retention.EnrolledHistory(self.base, self.key, self.volume, self.ref,
                                                        driver.applications, driver.home)
                        generation = lineage[1]
                        _, original = retention._publication(view, generation.transaction,
                                                            retention._scope(self.base, generation.transaction), {})
                        anchor = {'apps': {role: original['publish-'+role][1] for role in placed_ids},
                                  'appFiles': {role: prior['apps'][driver.slots[role].name] for role in placed_ids}}
                        # The disposable app fixture has real signed inventories but no signing identity.
                        with patch.object(view, 'verify', return_value=None):
                            retained = payloads.pair_at_retained_slots(view, generation, lineage[0], anchor,
                                                                      {}, retention.Budget())
                            self.assertEqual({role: slot[1] for role, slot in retained.items()}, placed_ids)
                            if not forward and not named_package:
                                from installer_missing_apps_history import read_terminal_placement
                                def changed(observation, role):
                                    row, *rest = observation
                                    previous = row['scope'][role]
                                    return ({**row, 'scope': {**row['scope'], role: [previous[0], previous[1]+1]}}, *rest)
                                history = self.base.read_history_journal
                                for owner in ('generation', 'placement', 'successor'):
                                    for role in ('data', 'config', 'releases'):
                                        def journal(tx):
                                            result = history(tx)
                                            bound = generation if owner == 'generation' else lineage[0]
                                            return changed(result, role) if owner != 'placement' and tx == bound.transaction else result
                                        def placed(*args):
                                            result = read_terminal_placement(*args)
                                            return changed(result, role) if owner == 'placement' else result
                                        with (self.subTest(owner=owner, role=role),
                                              patch.object(self.base, 'read_history_journal', side_effect=journal),
                                              patch('installer_missing_apps_history.read_terminal_placement', side_effect=placed),
                                              self.assertRaises(retention.RetentionHold)):
                                            payloads.pair_at_retained_slots(view, generation, lineage[0], anchor,
                                                                            {}, retention.Budget())
                            wrong = {**anchor, 'apps': dict(anchor['apps'], controller=['stale', 8])}
                            with self.assertRaises(retention.RetentionHold):
                                payloads.pair_at_retained_slots(view, generation, lineage[0], wrong,
                                                                {}, retention.Budget())
                    summary = self._housekeeping(result)
                    self.assertEqual(anchor_file.read_bytes(), birth_bytes, 'immutable original anchor')
                    if number == 2:
                        if named_package:
                            self.assertEqual(summary['retiredReleases'], [delivered.checked_manifest(delivered.package)['releaseID']], summary)
                            self.assertEqual(summary['checkpointRetention']['retiredPairs'], 1, summary)
                            for role, folder in (('data', data), ('config', config)):
                                operation = folder.parent/('.zeroos-maintenance-'+operations[1]+'-'+role)
                                self.assertFalse((operation/'snapshot').exists())
                            self.assertTrue((shelf/payloads.RETIRED_RECORD).exists())
                        else:
                            self.assertTrue((shelf/'state.json').exists(), summary)
                            self.assertFalse((shelf/payloads.RETIRED_RECORD).exists())
                            current_view = retention.EnrolledHistory(self.base, self.key, self.volume, self.ref,
                                                                     driver.applications, driver.home)
                            with patch.object(current_view, 'verify', return_value=None):
                                located = payloads.checked_lookup(current_view, placement.incoming[1])
                            self.assertEqual({role: self.volume.identity_at(located[role]) for role in placed_ids}, placed_ids)
                    self.assertEqual(self.volume.identity_at(data), data_id)
                    self.assertEqual(self.volume.identity_at(config), config_id)
                    self.assertEqual((config/'model-library.json').read_bytes(), library)
                finally:
                    driver.held = None
            prior, previous_path = target, next_delivery.package[0]

    def test_verified_full_package_allows_retirement_after_same_tip_placement(self):
        self._two_ordinary_successors(False, named_package=True)

    def test_two_ordinary_updates_follow_a_same_tip_placement(self):
        self._two_ordinary_successors(False)

    def test_two_ordinary_updates_follow_a_forward_placement(self):
        self._two_ordinary_successors(True)

    def test_fresh_retry_binds_current_settings_after_a_genuine_abort(self):
        self._complete_missing_apps(True, retry=True, edit_settings=True)

    def test_no_effects_abort_leaves_ordinary_retention_protection_unchanged(self):
        import installer_retention as retention
        def checked(request, delivery, running):
            locks = issuer.installation_lock_paths(self.support, self.driver.config, self.driver.data)
            with issuer.lock_descriptions(locks, create_missing=False) as held:
                self.driver.held = held
                try:
                    chain, protected = retention._lineage(self.base)
                    self.assertEqual([edge.transaction for edge in chain], [self.plan.transaction])
                    self.assertEqual(protected, set())
                finally:
                    self.driver.held = None
        self._complete_missing_apps(True, after_abort=checked)

    def test_ordinary_abort_readers_refuse_a_different_selected_config_directory(self):
        from installer_cutover import SignedUpdateRequest

        def check(stopped, delivery, running):
            incoming = delivery.checked_manifest(stopped.incoming)
            prior = delivery.start(stopped.previous[1]).manifest
            modern = SignedUpdateRequest('recover', stopped.receipt, stopped.incoming, stopped.previous, schema=3)
            older = SignedUpdateRequest('recover', stopped.receipt, stopped.incoming,
                                        (self.driver.home/'prior-fixture', *stopped.previous[1:]), schema=2)
            def read_modern():
                return issuer._read_enrolled_outcome(modern, delivery, self.volume, self.authority)
            def read_older():
                return issuer._read_settlement(older, delivery.home, delivery.applications,
                                               incoming, prior, self.authority, self.volume)

            config = self.driver.config
            replacement = delivery.home/'new-config-fixture'
            shutil.copytree(config, replacement)
            observe = self.volume.identity_at
            original_id, replacement_id = observe(config), observe(replacement)
            self.assertEqual(original_id[0], replacement_id[0])
            self.assertNotEqual(original_id[1], replacement_id[1])
            before = self._tree()
            approvals = self.authority.approve_missing_apps.call_count
            stable_directory = cutover.EnrolledCutover._stable_directory
            def selected_directory(cutover_engine, path):
                # Observe the second physical folder through the normal stable-directory reader.
                return stable_directory(cutover_engine, replacement if path == config else path)
            with patch.object(issuer, '_running_entry'):
                for version, reader in ((3, read_modern), (2, read_older)):
                    with self.subTest(schema=version):
                        self.assertEqual(reader()['events'], ['approved', 'aborted'])
                        with (patch.object(cutover.EnrolledCutover, '_stable_directory', selected_directory),
                              self.assertRaises(issuer.CutoverRefusal)):
                            reader()
            self.assertEqual(self.authority.approve_missing_apps.call_count, approvals)
            self.assertEqual(self._tree(), before)
        self._complete_missing_apps(True, after_abort=check)

    def test_ordinary_update_can_advance_past_a_cancelled_forward_placement(self):
        from installer_cutover import SignedUpdateRequest
        from installer_finder import advances_update_ordinal, receipt_for
        for role, name in (('viewer', 'ZER0.app'), ('controller', 'zeroOS.app')):
            shutil.copytree(self.prepared[role], self.delivery.package[0]/name)
        def checked(stopped, delivery, running):
            package = self.delivery.package
            previous = (None, *package[1:])
            same = SignedUpdateRequest('place-apps', receipt_for(package, previous, 0), package, previous, schema=4)
            same_issuer = dict(running, executableSHA256=self.delivery.checked_manifest(package)['cutover']['issuerSHA256'])
            progress = SimpleNamespace(poll=Mock(return_value=False), accept=Mock(), close=Mock())
            self.assertEqual(self._run_placement(same, self.delivery, same_issuer, progress)['state'], 'committed')
            incoming = delivery.checked_manifest(stopped.incoming)
            before = self._tree()
            approvals = self.authority.approve_missing_apps.call_count
            def signed(name):
                request = SignedUpdateRequest('recover', name, stopped.incoming, stopped.previous, schema=3)
                return self.cases.signed_reopen(request, delivery, incoming, verify_live_pair=True)
            first = signed(stopped.receipt)
            self.assertIsNotNone(first)
            self.assertEqual((first['state'], first['events'], first['reason'], first['stamped']),
                             ('aborted', ['approved','aborted'], 'interrupted', False))
            self.assertTrue(advances_update_ordinal(first))
            second = signed(receipt_for(stopped.incoming, stopped.previous, 1))
            self.assertEqual(second['state'], 'not-started')
            self.assertFalse(advances_update_ordinal(second))
            import installer_finder as finder
            prior = delivery.start(stopped.previous[1]).manifest
            old = SignedUpdateRequest('recover', stopped.receipt, stopped.incoming,
                                      (self.driver.home/'prior-fixture', *stopped.previous[1:]))
            self.assertEqual(issuer._read_settlement(old, delivery.home, delivery.applications,
                                                      incoming, prior, self.authority, self.volume), first)
            next_name = receipt_for(stopped.incoming, stopped.previous, 1)
            offers = []
            def reopened(request, *_):
                self.assertEqual(request.schema, 3)
                offers.append(request.receipt)
                return self.cases.signed_reopen(request, delivery, incoming, verify_live_pair=True)
            attempt = finder.FinderAttempt(delivery.home, delivery.applications, stopped.incoming,
                                           stopped.previous, incoming, prior)
            plan = {'path':'update', 'status':'plan-only', 'blockers':[],
                    'incomingBuild':incoming['releaseProfile']['buildVersion'],
                    'installedBuild':prior['releaseProfile']['buildVersion']}
            from tempfile import TemporaryDirectory
            with TemporaryDirectory() as offer_dir, patch.object(finder, 'read_outcome', side_effect=reopened), \
                 patch.object(finder, 'current_plan', return_value=plan), \
                 patch.object(finder, 'offer_file', return_value=Path(offer_dir)/'offer.json'):
                result = attempt.display('check', None, None)
            self.assertEqual((result['state'], result['action']), ('ready', 'update'))
            self.assertEqual(offers, [stopped.receipt, next_name])
            self.assertEqual(self._tree(), before)
            self.assertEqual(self.authority.approve_missing_apps.call_count, approvals)
        self._complete_missing_apps(True, after_abort=checked)

    def test_native_result_is_delivered_after_publication_and_releasing_original_locks(self):
        self._complete_missing_apps(False, native=True)

    def test_same_release_retry_after_verified_pre_marker_abort(self):
        self._complete_missing_apps(False, retry=True)

    def test_forward_retry_after_verified_pre_marker_abort(self):
        self._complete_missing_apps(True, retry=True)

    def _read_later_placement(self, forward):
        delivery, request = self._complete_missing_apps(forward)
        from installer_missing_apps_history import read_committed_placement
        from installer_update_scope import read_enrolled_scope
        tx = uuid.UUID(request.receipt[:-5]).hex
        locks = issuer.installation_lock_paths(self.support, self.driver.config, self.driver.data)
        with issuer.lock_descriptions(locks, create_missing=False) as held:
            self.driver.held = held
            try:
                scope = read_enrolled_scope(self.base.history, tx, self.base.scope_key, allow_missing_apps=True)
                def read():
                    return read_committed_placement(self.base, scope, self.key, self.volume, self.ref)
                row, plan, publication = read()
                self.assertEqual((row['reason'], plan.action, publication['state']), ('handoff', request.action, 'committed'))
                self.assertNotEqual(tx, self.driver.tx)
                # Subsequent app placement changes the live slots. Historical evidence stays readable.
                viewer = self.driver.applications/'ZER0.app'
                viewer.rename(viewer.with_name('old-viewer'))
                viewer.mkdir()
                self.assertEqual(read(), (row, plan, publication))
                stamp = self.base._stamp_path(plan)
                stamp.write_bytes(b'damaged fixture stamp')
                with self.assertRaises(ValueError):
                    read()
            finally:
                self.driver.held = None

    def test_read_historical_same_release_placement_from_later_request(self):
        self._read_later_placement(False)

    def test_read_historical_forward_placement_from_later_request(self):
        self._read_later_placement(True)

    def test_two_independently_approved_same_release_placements_use_consecutive_ordinals(self):
        from installer_finder import receipt_for
        from installer_missing_apps_admission import _held_admission
        delivery, first = self._complete_missing_apps(False)
        running = {**self.issuer, 'engine': 5,
                   'executableSHA256': delivery.checked_manifest(delivery.package)['cutover']['issuerSHA256']}
        old_floor = self.path.read_bytes()
        original_runtime = self.volume.identity_at(self.driver.slots['runtime'])
        witness_files = {file.name: file.read_bytes() for file in self.folder.iterdir()}
        for ordinal in (1, 2):
            self._remove_app_pair(self.driver.applications)
            before = self._tree()
            approvals = self.authority.approve_missing_apps.call_count
            with _held_admission(delivery, self.volume, self.authority, lambda: running) as (observed, checked, _):
                self.assertEqual(observed.tip, first.previous[1])
                name = receipt_for(first.incoming, first.previous, ordinal)
                self.assertEqual(checked.request.receipt, name)
            self.assertEqual(self._tree(), before)
            self.assertEqual(self.authority.approve_missing_apps.call_count, approvals)
            self.assertEqual(self.path.read_bytes(), old_floor)
            self.assertEqual(self.volume.identity_at(self.driver.slots['runtime']), original_runtime)
            self.assertEqual({file.name: file.read_bytes() for file in self.folder.iterdir()}, witness_files)
            if ordinal == 1:
                request = replace(first, receipt=name)
                progress = SimpleNamespace(poll=Mock(return_value=False), accept=Mock(), close=Mock())
                result = self._run_placement(request, delivery, running, progress)
                self.assertEqual((result['state'], result['reason']), ('committed', 'handoff'))
                pins = [call.args[1] for call in self.authority.approve_missing_apps.call_args_list]
                self.assertEqual(len(pins), 2)
                self.assertNotEqual(*pins)

    def test_damaged_settlement_evidence_prevents_a_new_same_release_offer(self):
        from installer_public_chooser import CheckResult
        delivery, request = self._complete_missing_apps(False)
        self._remove_app_pair(self.driver.applications)
        tx = uuid.UUID(request.receipt[:-5]).hex
        history = self.base.history
        receipts = (history/(tx+'.scope'), history/(tx+'.json'), history.parent/'publications'/request.receipt,
                    history.parent/'checkpoints'/tx/'receipt.json', self.driver.data/('.zeroos-maintenance-door-'+tx))
        approvals = self.authority.approve_missing_apps.call_count
        for path in receipts:
            raw = path.read_bytes()
            try:
                path.write_bytes(b'unreadable fixture record')
                before = self._tree()
                with self.subTest(path=path.name):
                    self.assertIs(self._choose(lambda: self._admit(delivery, real_runtime=True)), CheckResult.EARLIER_FILES)
                    self.assertEqual(self._tree(), before)
            finally:
                path.write_bytes(raw)
        self.assertEqual(self.authority.approve_missing_apps.call_count, approvals)
        self.assertIs(self._choose(lambda: self._admit(delivery, real_runtime=True)), CheckResult.CHECK_INSTALL_KEEP_DATA)

    def test_after_a_completed_forward_placement_the_new_tip_can_offer_same_release(self):
        delivery, request = self._complete_missing_apps(True)
        self._remove_app_pair(self.driver.applications)
        before = self._tree()
        approved = self.authority.approve_missing_apps.call_count
        result = self._admit(delivery, real_runtime=True)
        self.assertEqual((result.kind, result.tip, result.floor),
                         ('same-release', request.incoming[1], engine.digest(self.path.read_bytes())))
        self.assertEqual(self.authority.approve_missing_apps.call_count, approved)
        self.assertEqual(self._tree(), before)

    def test_earlier_ordinal_binds_the_original_helper_as_well_as_the_manifest(self):
        from installer_missing_apps_admission import _next_receipt
        delivery, request = self._complete_missing_apps(False)
        altered = '8'*64+':'+'8'*40
        self.assertNotEqual(altered, request.incoming[2])
        with self.assertRaises(engine.CutoverRefusal):
            _next_receipt(self.base, (delivery.package[0], request.incoming[1], altered),
                          (None, request.previous[1], altered))

    def test_next_check_refuses_an_occupied_ordinal_beyond_a_gap(self):
        from installer_finder import receipt_for
        from installer_missing_apps_admission import _next_receipt
        self._finish_then_delete_apps()
        package = self.delivery.package
        previous = (None, *package[1:])
        name = receipt_for(package, previous, 1)
        (self.base.history/(uuid.UUID(name[:-5]).hex+'.scope')).write_bytes(b'incomplete fixture')
        with self.assertRaises(engine.CutoverRefusal):
            _next_receipt(self.base, package, previous)

    def test_L100_rechecks_tip_before_returning_a_read_only_admission(self):
        self._finish_then_delete_apps()
        with patch('installer_enrollment.enrolled_history_tip',
                   side_effect=[self.driver.new_hash, 'f'*64]):
            with self.assertRaises(engine.CutoverRefusal):
                self._admit(self.delivery)

    def test_L100_joins_only_exact_approved_start_pins(self):
        from installer_missing_apps_admission import _classify
        self._finish_then_delete_apps()
        incoming = self.delivery.checked_manifest(self.delivery.package)
        with self.assertRaises(engine.CutoverRefusal):
            _classify(self.delivery, self.delivery.package, {**incoming,'releaseID':'changed'}, self.driver.new_hash)
        with patch.object(type(self.delivery), 'start', return_value=SimpleNamespace(previous=(None,'a'*64,'helper'))):
            with self.assertRaises(engine.CutoverRefusal):
                _classify(self.delivery, self.delivery.package, incoming, 'b'*64)

    def test_L100_enrollment_and_pending_observation_stop_before_tip(self):
        self._finish_then_delete_apps()
        with patch('installer_enrollment.enrolled_history_tip') as tip:
            with patch('installer_enrollment.verified_enrollment', return_value='f'*64):
                with self.assertRaises(engine.CutoverRefusal):
                    self._admit(self.delivery)
            tip.assert_not_called()
            with patch.object(issuer,'_pending_enrolled_attempt', return_value='f'*32):
                with self.assertRaises(engine.CutoverRefusal):
                    self._admit(self.delivery)
            tip.assert_not_called()

    def test_L100_refuses_artifacts_appearing_at_the_final_driver_check(self):
        self._finish_then_delete_apps()
        inspect = cutover.EnrolledCutover.assert_normal_start_allowed
        orphan = self.stores/'publications'/(str(uuid.uuid4())+'.json')
        def observe_then_plant(owner):
            inspect(owner)
            engine.place_record(orphan, {'synthetic':True})
        with patch.object(cutover.EnrolledCutover, 'assert_normal_start_allowed', observe_then_plant), \
                patch('installer_floor_admission.missing_apps_install_floor', return_value='0'*64) as floor:
            with self.assertRaises(engine.CutoverRefusal):
                self._admit(self.delivery)
            floor.assert_not_called()
        self.assertEqual(engine.read_object(orphan), {'synthetic':True})

    def test_L100_refuses_process_record_without_a_journal_before_floor(self):
        from installer_enrollment import enrolled_history_tip
        self._finish_then_delete_apps()
        orphan = self.base.history/(uuid.uuid4().hex+'.api')
        def tip_then_drift(*args):
            tip = enrolled_history_tip(*args)
            if not orphan.exists():
                engine.place_record(orphan, {'synthetic':True})
            return tip
        with patch('installer_enrollment.enrolled_history_tip', side_effect=tip_then_drift), \
                patch('installer_floor_admission.missing_apps_install_floor', return_value='0'*64) as floor:
            with self.assertRaises(engine.CutoverRefusal):
                self._admit(self.delivery)
            floor.assert_not_called()
        self.assertEqual(engine.read_object(orphan), {'synthetic':True})

    def _no_offer_after_interrupted_manual_deletion(self, stage, *, stamped=False, remove_previous=False):
        from installer_public_chooser import CheckResult
        self._pause_update(stage, before=stamped)
        self._remove_app_pair(self.driver.applications)
        if remove_previous:
            self._remove_app_pair(self.driver.retained)
        self.lock_stack.close()
        self.driver.held = None
        before = self._tree()
        self.assertIs(self._choose(lambda: self._admit(self.delivery)), CheckResult.EARLIER_FILES)
        self.assertEqual(self._tree(), before)

    def test_L100_interrupted_stamped_deletion_never_exposes_offer(self):
        self._no_offer_after_interrupted_manual_deletion('doors-open', stamped=True)

    def test_L100_interrupted_missing_previous_pair_never_exposes_offer(self):
        self._no_offer_after_interrupted_manual_deletion('apps-swapped', remove_previous=True)

    def test_L100_interrupted_stopping_deletion_never_exposes_offer(self):
        self._no_offer_after_interrupted_manual_deletion('stopping')

    def test_L100_finished_update_with_both_apps_deleted_reaches_install_offer(self):
        from installer_public_chooser import CheckResult
        import installer_missing_apps_admission as admission

        self._finish_then_delete_apps()
        before = self._tree()
        result = self._choose(lambda: self._admit(self.delivery))
        self.assertEqual(result, CheckResult.CHECK_INSTALL_KEEP_DATA,
                         'a normally finished history must reach the L100 Install offer, never the Fresh branch')
        self.assertNotEqual(result, CheckResult.CHECK_INSTALL)
        admitted = self._admit(self.delivery)
        self.assertEqual((admitted.kind, admitted.tip, admitted.previous),
                         (admission.SAME_RELEASE, self.driver.new_hash, (self.driver.new_hash, self.delivery.package[2])))
        self.assertEqual((admitted.data, admitted.config), (str(self.driver.data), str(self.driver.config)))
        self.assertEqual(admitted.floor, engine.digest(self.path.read_bytes()))
        self.assertEqual(len(self.absent_runtime_calls), 1)
        self.assertEqual(self._tree(), before, 'admission is read-only')
        self.assertEqual(self.authority.confirm.call_count, self.confirmations, 'no approval during admission')

    def test_L100_unwired_entry_without_join_keeps_interim_stop(self):
        from installer_public_chooser import CheckResult
        self._finish_then_delete_apps()
        self.assertEqual(self._choose(None), CheckResult.EARLIER_FILES)

    def test_L100_listed_forward_edge_admits_from_the_authenticated_tip(self):
        import installer_missing_apps_admission as admission
        self._finish_then_delete_apps()
        later, _, _ = self.cases.setup.release('later-official', '127')
        delivery, tip = self.cases.delivery(self.driver.incoming, keep=False, target=later)
        self.assertEqual(tip, self.driver.new_hash)
        before = self._tree()
        admitted = self._admit(delivery)
        self.assertEqual((admitted.kind, admitted.tip, admitted.previous[0]),
                         (admission.FORWARD_EDGE, self.driver.new_hash, self.driver.new_hash))
        self.assertEqual(admitted.incoming[0], delivery.package[1])
        self.assertEqual(self._tree(), before)
        self.assertEqual(self.authority.confirm.call_count, self.confirmations, 'no approval during admission')

    def test_L100_unlisted_tip_reports_installer_mismatch_without_writes(self):
        from installer_public_chooser import CheckResult
        self._finish_then_delete_apps()
        other, _, _ = self.cases.setup.release('unrelated-official', '128')
        # This download lists only the original release, not the settled tip.
        delivery, listed = self.cases.delivery(self.cases.setup.prior, keep=False, target=other)
        self.assertNotEqual(listed, self.driver.new_hash)
        before = self._tree()
        self.assertEqual(self._choose(lambda: self._admit(delivery)), CheckResult.INSTALLER_DOES_NOT_MATCH)
        self.assertEqual(self._tree(), before)
        self.assertEqual(self.authority.confirm.call_count, self.confirmations, 'no approval during admission')

    def test_L100_changed_running_issuer_keeps_interim_stop(self):
        from installer_public_chooser import CheckResult
        self._finish_then_delete_apps()
        before = self._tree()
        for fields in ({'engine':2}, {'executableSHA256':'0'*64}):
            with self.subTest(fields=fields):
                self.assertEqual(self._choose(lambda: self._admit(self.delivery, issuer_fields=fields)),
                                 CheckResult.EARLIER_FILES)
        self.assertEqual(self._tree(), before)

    def test_L100_reappearing_app_slot_is_not_admitted(self):
        from installer_maintenance_engine import CutoverRefusal
        self._finish_then_delete_apps()
        (self.driver.applications/issuer.installer.APPS[0]).mkdir()
        with self.assertRaises(CutoverRefusal):
            self._admit(self.delivery)

    def test_L100_without_the_enrollment_seal_the_join_is_never_consulted(self):
        from installer_enrollment import seal_path
        from installer_public_chooser import CheckResult
        self._finish_then_delete_apps()
        seal = seal_path(self.base.root)
        kept = self.cases.setup.home/'kept-seal-fixture'
        seal.rename(kept)
        self.addCleanup(kept.rename, seal)
        join = Mock(side_effect=AssertionError('join must not run without a seal'))
        self.assertEqual(self._choose(join), CheckResult.EARLIER_FILES)
        join.assert_not_called()

    def test_C3_unfinished_update_with_deleted_apps_is_never_admitted(self):
        from installer_public_chooser import CheckResult
        self._pause_update('apps-swapped')
        self._remove_app_pair(self.driver.applications)
        self.lock_stack.close()
        self.driver.held = None
        markers = (self.base.pending, self.driver.data/engine.MARKER)
        self.assertTrue(any(path.exists() for path in markers))
        before = self._tree()
        self.assertEqual(self._choose(lambda: self._admit(self.delivery)), CheckResult.EARLIER_FILES)
        self.assertEqual(self._tree(), before)

    def test_normal_engine_records_witness_then_floor_then_clears(self):
        result = self.apply()
        self.assertEqual(result['state'], 'committed', result)
        self.assertEqual(self.witness_body()['settlement']['journalBinding'], self.writer._read(self.driver.tx)[0]['binding'])
        self.assertEqual(self.floor()['settledBy'], engine.digest(self.witness.read_bytes()))
        self.assertFalse(self.writer.pending.exists())
        self.assertFalse((self.driver.data/engine.MARKER).exists())

    def assert_next_admitted(self, *, rolled_back):
        self.lock_stack.close()
        self.driver.held = None
        prior = self.driver.prior if rolled_back else self.driver.incoming
        incoming, _, _ = self.cases.setup.release('later-official', '127')
        incoming['cutover'] = {**incoming['cutover'], 'issuerSHA256':'c'*64}
        newer_issuer = {**self.issuer, 'engine':5, 'executableSHA256':'c'*64}
        self.assertNotEqual(newer_issuer['executableSHA256'], self.driver.incoming['cutover']['issuerSHA256'])
        delivery, pin = self.cases.delivery(prior, keep=False, target=incoming)
        request = replace(self.driver.request, receipt=str(uuid.uuid4())+'.json', action='update',
                          incoming=delivery.package, previous=delivery.start(pin).previous)
        self.assertNotEqual(request.incoming[1], self.driver.new_hash)
        runtime = issuer.installer.targets(self.cases.setup.applications, self.cases.home, prior['releaseID'])['runtime']
        self.cases.setup.shipped.frontend['helper'] = runtime/'assets/helper'
        selection = issuer._ordinary_selected(runtime)
        scope = {'data':selection['root'], 'config':selection['configurationDirectory'], 'zvid':[False,None]}
        next_driver = issuer.InstalledDriver(request,self.cases.home,self.cases.setup.applications,
                                            incoming,prior,scope,self.cases.authority,self.key,expected_signing=self.line)
        locks = issuer.installation_lock_paths(self.support, next_driver.config, next_driver.data)
        with issuer.lock_descriptions(locks, create_missing=False) as held:
            next_driver.held = held
            accepted = selected_floor(next_driver, self.volume, self.key, self.ref, lambda:newer_issuer)
        self.assertEqual(accepted, engine.digest(self.path.read_bytes()))

    def interrupt_witness(self, *, temporary_only):
        rename = fresh._rename_restore_exclusive
        def crash(src_fd, source, dst_fd, target):
            if target == self.witness.name:
                self.assertEqual(self.writer._read(self.driver.tx)[0]['events'][-1], 'checks-passed')
                if not temporary_only:
                    rename(src_fd, source, dst_fd, target)
                raise PowerLoss
            return rename(src_fd, source, dst_fd, target)
        with patch.object(fresh, '_rename_restore_exclusive', side_effect=crash), self.assertRaises(PowerLoss):
            self.apply()
        self.assertTrue(self.writer.pending.exists())
        self.assertEqual(self.witness.exists(), not temporary_only)
        self.assertEqual(self.path.read_bytes(), self.before)

    def test_interruption_with_only_witness_temporary_recovers_prior_and_keeps_scratch(self):
        self.interrupt_witness(temporary_only=True)
        scratch, = self.folder.glob(self.driver.tx+'.tmp-*')
        before = scratch.read_bytes()
        self.assertEqual(self.recover()['state'], 'rolled-back')
        self.assertEqual(self.path.read_bytes(), self.before)
        self.assertEqual(scratch.read_bytes(), before)
        self.assertFalse(self.witness.exists())
        self.assert_next_admitted(rolled_back=True)

    def test_final_witness_before_doors_rolls_back_without_floor_write(self):
        self.interrupt_witness(temporary_only=False)
        raw = self.witness.read_bytes()
        other = replace(self.driver.request, receipt=str(uuid.uuid4())+'.json')
        with patch.object(self.driver, 'request', other), patch.object(self.driver, 'tx', uuid.UUID(other.receipt[:-5]).hex):
            with self.assertRaisesRegex(engine.CutoverRefusal, 'needs recovery'):
                selected_floor(self.driver, self.volume, self.key, self.ref, lambda:self.issuer)
        self.assertEqual(self.recover()['state'], 'rolled-back')
        self.assertEqual(self.path.read_bytes(), self.before)
        self.assertEqual(self.witness.read_bytes(), raw)
        self.assert_next_admitted(rolled_back=True)

    def test_interruption_after_rollback_journal_rechecks_previous_then_clears(self):
        self.interrupt_witness(temporary_only=False)
        advance = EnrolledFloorWriter._advance
        def crash(writer, record, stage, *args, **kwargs):
            advance(writer, record, stage, *args, **kwargs)
            if stage == 'rolled-back':
                raise PowerLoss
        with patch.object(EnrolledFloorWriter, '_advance', crash), self.assertRaises(PowerLoss):
            self.recover()
        self.assertTrue(self.writer.pending.exists())
        self.assertEqual(self.recover()['state'], 'rolled-back')
        self.assertEqual(self.path.read_bytes(), self.before)

        self.assert_next_admitted(rolled_back=True)

    def test_committed_before_floor_recovers_from_exact_witness_with_original_replaced(self):
        with patch.object(self.writer.floor, 'settle', side_effect=PowerLoss), self.assertRaises(PowerLoss):
            self.apply()
        self.assertEqual(self.writer._read(self.driver.tx)[0]['events'][-1], 'committed')
        self.assertEqual(self.path.read_bytes(), self.before)
        self.issuer = {**self.issuer,'engine':4,'executableSHA256':'b'*64}
        with patch('installer_floor_admission.selected_floor', side_effect=AssertionError('new admission during recovery')):
            result = self.recover()
        self.assertTrue(result['stamped'])
        self.assertFalse(self.writer.pending.exists())
        self.assertEqual(self.floor()['writer'], self.issuer)
        self.assert_next_admitted(rolled_back=False)

    def test_partial_floor_temporary_resumes_and_preserves_partial_bytes(self):
        replace_file = os.replace
        before = []
        def crash(source, target, **kwargs):
            if target == fresh.FLOOR:
                path = self.support/source
                with path.open('r+b') as handle:
                    handle.truncate(7)
                before.append((path,path.read_bytes()))
                raise PowerLoss
            return replace_file(source,target,**kwargs)
        with patch.object(os, 'replace', side_effect=crash), self.assertRaises(PowerLoss):
            self.apply()
        self.assertEqual(self.path.read_bytes(), self.before)
        self.assertTrue(self.recover()['stamped'])
        self.assertEqual(self.floor()['settledBy'], engine.digest(self.witness.read_bytes()))
        self.assertEqual(before[0][0].read_bytes(), before[0][1])
        self.assert_next_admitted(rolled_back=False)

    def test_floor_durable_before_marker_clearing_recovery_reuses_identical_floor(self):
        remove = engine.remove_if
        def crash(path, marker):
            remove(path,marker)
            if path == self.driver.data/engine.MARKER:
                raise PowerLoss
        with patch.object(engine, 'remove_if', side_effect=crash), self.assertRaises(PowerLoss):
            self.apply()
        self.assertTrue(self.writer.pending.exists())
        self.assertFalse((self.driver.data/engine.MARKER).exists())
        identity = self.volume.identity_at(self.path)
        before = self.path.read_bytes()
        self.assertTrue(self.recover()['stamped'])
        self.assertEqual((self.volume.identity_at(self.path), self.path.read_bytes()), (identity, before))
        self.assertFalse(self.writer.pending.exists())

        self.assert_next_admitted(rolled_back=False)

    def test_missing_own_witness_after_doors_never_falls_back_to_reversible_recovery(self):
        with patch.object(self.writer.floor, 'settle', side_effect=PowerLoss), self.assertRaises(PowerLoss):
            self.apply()
        self.witness.unlink()
        with self.assertRaisesRegex(engine.CutoverRefusal, 'needs recovery'):
            self.recover()
        self.assertTrue(self.writer.pending.exists())
        self.assertEqual(self.path.read_bytes(), self.before)

    def test_own_recovery_without_witness_requires_independent_prior_and_preserves_markers(self):
        self.interrupt_witness(temporary_only=True)
        (self.folder/(self.initial_nonce+'.json')).unlink()
        with self.assertRaises(engine.CutoverRefusal):
            self.recover()
        self.assertTrue(self.writer.pending.exists())
        self.assertEqual(self.writer._read(self.driver.tx)[0]['events'][-1], 'checks-passed')

    def test_rejects_unverified_running_digest_and_failed_or_foreign_line_before_approval(self):
        for observed in (None, {**self.issuer, 'executableSHA256':'e'*64},
                         {**self.issuer, 'team':'OTHER12345'}, {**self.issuer, 'identifier':'other.issuer'}):
            with self.subTest(observed=observed):
                self.observe = lambda line: observed
                self.writer = self.make_writer()
                with self.assertRaises(ValueError):
                    self.apply()
        self.authority.confirm.assert_not_called()
        self.assertFalse(self.writer._path(self.driver.tx).exists())

    def test_scratch_only_unsafe_entry_holds_before_rollback(self):
        self.interrupt_witness(temporary_only=True)
        scratch, = self.folder.glob(self.driver.tx+'.tmp-*')
        scratch.chmod(0o644)
        with self.assertRaisesRegex(engine.CutoverRefusal, 'needs recovery'):
            self.recover()
        self.assertTrue(self.writer.pending.exists())
        self.assertEqual(self.writer._read(self.driver.tx)[0]['events'][-1], 'checks-passed')
        self.assertEqual(self.path.read_bytes(), self.before)

    def test_unadmitted_writer_cannot_run_over_approved_staging(self):
        self.prepare()
        other_writer = self.make_writer()
        with self.assertRaisesRegex(engine.CutoverRefusal, 'Nothing was changed'):
            other_writer.run(self.plan)
        self.assertFalse(self.writer._path(self.driver.tx).exists())
        self.assertFalse(self.witness.exists())

    def test_writer_independently_checks_observed_executable(self):
        self.issuer['executableSHA256'] = '8'*64
        with self.assertRaisesRegex(engine.CutoverRefusal, 'Nothing was changed'):
            self.writer.floor.issuer()

    def test_changed_floor_after_approval_never_enters_engine(self):
        self.prepare()
        _, body, issuer_row = self.writer._floor_and_issuer('held')
        with patch.object(self.writer, '_floor_and_issuer', return_value=('8'*64,body,issuer_row)), \
                patch.object(cutover.EnrolledCutover, 'run', side_effect=AssertionError('unexpected engine entry')):
            with self.assertRaisesRegex(engine.CutoverRefusal, 'Nothing was changed'):
                self.writer.run(self.plan)
        self.assertFalse(self.writer.pending.exists())

    def test_no_pending_receipt_on_recovery_reports_plain_hold(self):
        with self.assertRaises(engine.CutoverRefusal) as refusal:
            self.recover()
        self.assertEqual(str(refusal.exception), HOLD)
        self.assertEqual(self.path.read_bytes(), self.before)
        self.assertFalse(self.writer.pending.exists())
        self.authority.confirm.assert_not_called()

    def test_run_recheck_before_engine_reports_plain_hold(self):
        self.prepare()
        with patch.object(self.writer, '_root_identity', return_value=[]):
            with self.assertRaises(engine.CutoverRefusal) as refusal:
                self.writer.run(self.plan)
        self.assertEqual(str(refusal.exception), HOLD)
        self.assertFalse(self.writer.pending.exists())

    def test_self_line_refused_before_manifest_inspection(self):
        with patch.object(self.driver, 'expected_signing', replace(self.line,kind='self')), \
                patch('installer_floor_admission.read_manifest_signing',side_effect=AssertionError('unexpected inspection')):
            with self.assertRaises(engine.CutoverRefusal):
                selected_floor(self.driver,self.volume,self.key,self.ref,lambda:self.issuer)

    def test_witness_filename_checked_before_history_reconciliation(self):
        original = self.folder/(self.initial_nonce+'.json')
        original.rename(self.folder/(uuid.uuid4().hex+'.json'))
        with patch('installer_floor_admission._settled',side_effect=AssertionError('unexpected reconciliation')):
            with self.assertRaises(engine.CutoverRefusal):
                selected_floor(self.driver,self.volume,self.key,self.ref,lambda:self.issuer)

    def test_recovery_checks_observed_predecessor_before_engine(self):
        self.interrupt_witness(temporary_only=False)
        self.driver.request = replace(self.driver.request,action='recover')
        writer = self.make_writer()
        _, previous, current = writer._floor_and_issuer('held')
        with patch.object(writer,'_floor_and_issuer',return_value=('8'*64,previous,current)), \
                patch.object(cutover.EnrolledCutover,'recover',side_effect=AssertionError('unexpected recovery entry')):
            with self.assertRaises(engine.CutoverRefusal):
                writer.recover(self.driver.tx)

    def test_recovery_checks_witness_journal_and_target_before_engine(self):
        self.interrupt_witness(temporary_only=False)
        self.driver.request = replace(self.driver.request,action='recover')
        writer = self.make_writer()
        read = writer.floor._record
        for field in ('journalBinding','target'):
            def observed(path, decoder):
                identity, raw, body = read(path, decoder)
                if path == self.witness:
                    if field == 'target':
                        body = dict(body,target='8'*64)
                    else:
                        body = dict(body,settlement=dict(body['settlement'],journalBinding='8'*64))
                return identity,raw,body
            with self.subTest(field=field), patch.object(writer.floor,'_record',side_effect=observed), \
                    patch.object(cutover.EnrolledCutover,'recover',side_effect=AssertionError('unexpected recovery entry')):
                with self.assertRaises(engine.CutoverRefusal):
                    writer.recover(self.driver.tx)

    def test_checked_plan_is_consumed_once_and_bound_to_its_original_fields(self):
        self.prepare()
        altered = replace(self.plan, migration_bytes=self.plan.migration_bytes+1)
        for plan in (altered,self.plan):
            with self.assertRaisesRegex(engine.CutoverRefusal, 'Nothing was changed'):
                self.writer.run(plan)
        self.assertFalse(self.writer._path(self.driver.tx).exists())

    def test_approved_run_does_not_repeat_new_admission_over_its_staged_scope(self):
        self.prepare()
        with patch('installer_floor_admission.selected_floor', side_effect=AssertionError('second admission')):
            self.assertEqual(self.writer.run(self.plan)['state'], 'committed')
        self.assertEqual(self.floor()['settledBy'], engine.digest(self.witness.read_bytes()))

    def test_missing_initial_witness_refuses_before_prompt_even_with_matching_floor_bytes(self):
        origin = self.folder/(self.initial_nonce+'.json')
        origin.unlink()
        with self.assertRaisesRegex(engine.CutoverRefusal, 'Nothing was changed'):
            self.apply()
        self.authority.confirm.assert_not_called()
        self.assertFalse(self.driver.receipt.exists())
        self.assertFalse(self.writer._path(self.driver.tx).exists())

    def test_refused_native_confirmation_leaves_no_consumable_approval_or_staged_pair(self):
        self.authority.confirm.side_effect = lambda plan:'0'*64
        with self.assertRaises(engine.CutoverRefusal) as refusal:
            self.writer.approve_before_staging(self.plan)
        self.assertEqual(str(refusal.exception), HOLD)
        self.authority.confirm.assert_called_once()
        with self.assertRaises(engine.CutoverRefusal):
            self.writer.run(self.plan)
        self.assertFalse(self.driver.retained.exists())
        self.assertFalse((self.support/'installer-starting'/(self.driver.new_hash+'.json')).exists())
        self.assertFalse(self.writer._path(self.driver.tx).exists())

    def test_denied_approval_cannot_publish_a_kept_copy_or_stage(self):
        target = self.support/'installer-starting'/(self.driver.new_hash+'.json')
        with patch.object(issuer.installer,'stage_installation') as stage:
            with self.assertRaises(engine.CutoverRefusal):
                issuer._stage_approved_update(self.driver,self.plan,self.ref,'0'*64)
        stage.assert_not_called()
        self.assertFalse(target.exists())
        self.assertFalse(self.driver.receipt.exists())

    def test_source_manifest_change_after_approval_creates_no_kept_copy_or_staged_pair(self):
        source = self.driver.request.incoming[0]/'installation-package.json'
        source.write_bytes(source.read_bytes()+b' ')
        with self.assertRaises(engine.CutoverRefusal):
            self.prepare()
        self.authority.confirm.assert_called_once()
        self.assertFalse(self.kept.exists())
        self.assertFalse(self.driver.retained.exists())
        self.assertFalse(self.driver.receipt.exists())

    def test_prepared_target_with_removed_copy_refuses_before_mutation(self):
        self.prepare()
        self.kept.unlink()
        with self.assertRaisesRegex(engine.CutoverRefusal, 'Nothing was changed'):
            self.writer.run(self.plan)
        self.assertFalse(self.driver.receipt.exists())
        self.assertFalse(self.writer._path(self.driver.tx).exists())

    def test_copy_changed_at_app_publication_is_preserved_and_pair_is_never_swapped(self):
        self.prepare()
        original_advance = self.writer._advance
        def change(record, stage, *args, **kwargs):
            original_advance(record, stage, *args, **kwargs)
            if stage == 'apps-swapping':
                self.kept.write_bytes(b'changed outside the installer')
        with patch.object(self.writer,'_advance',side_effect=change):
            self.assertEqual(self.writer.run(self.plan)['state'], 'rolled-back')
        self.assertEqual(self.kept.read_bytes(), b'changed outside the installer')
        self.assertFalse(self.driver.receipt.exists())
        self.assertEqual(self.path.read_bytes(), self.before)

    def test_missing_rolled_back_target_hint_holds_and_preserves_receipt_and_floor(self):
        self.interrupt_witness(temporary_only=True)
        self.assertEqual(self.recover()['state'], 'rolled-back')
        self.kept.unlink()
        before = (self.driver.receipt.read_bytes(),self.path.read_bytes())
        with self.assertRaisesRegex(engine.CutoverRefusal, 'Nothing was changed'):
            self.assert_next_admitted(rolled_back=True)
        self.assertEqual((self.driver.receipt.read_bytes(),self.path.read_bytes()), before)
        self.assertFalse(self.kept.exists())

    def test_corrupt_rolled_back_target_hint_holds_and_preserves_all_evidence(self):
        self.interrupt_witness(temporary_only=False)
        self.assertEqual(self.recover()['state'], 'rolled-back')
        self.kept.write_bytes(b'{')
        before = [p.read_bytes() for p in (self.kept,self.driver.receipt,self.path,self.witness)]
        with self.assertRaisesRegex(engine.CutoverRefusal, 'Nothing was changed'):
            self.assert_next_admitted(rolled_back=True)
        self.assertEqual([p.read_bytes() for p in (self.kept,self.driver.receipt,self.path,self.witness)], before)

    def test_no_legacy_or_mismatched_policy_fallback(self):
        self.driver.request = replace(self.driver.request, schema=2)
        with self.assertRaises(engine.CutoverRefusal) as refusal:
            self.make_writer()
        self.assertEqual(str(refusal.exception), HOLD)
        self.driver.request = replace(self.driver.request, schema=3)
        self.driver.expected_signing = replace(self.line, kind='self')
        with self.assertRaises(ValueError):
            self.make_writer()
        self.driver.expected_signing = replace(self.line, team='OTHER12345')
        with self.assertRaises(engine.CutoverRefusal) as refusal:
            self.make_writer()
        self.assertEqual(str(refusal.exception), HOLD)


if __name__ == '__main__':
    unittest.main()
