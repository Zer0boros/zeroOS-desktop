"""Read-only schema-3 history with synthetic packages and independently verified pins."""
from contextlib import ExitStack, nullcontext
from dataclasses import replace
import io
import json
import os
import plistlib
from pathlib import Path
import runpy
import shutil
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import uuid

import desktop_release
import identity_selection
import installer_cutover as transport
import installer_enrolled_cutover as cutover
import installer_enrollment as enrollment
import installer_maintenance_engine as maintenance
import installer_production_issuer as issuer
import installer_transaction as publication
import installed_controller_handoff as locks
import login_binding
import native_installation as installer
import qualification
import release_preflight
import restore_promotion
from rollback_kit import inventory, inventory_digest


FIXTURES = runpy.run_path(str(Path(__file__).with_name('installer-enrollment.test.py')))
HELPER = 'a'*64 + ':' + 'b'*40
OLD_HELPER = 'c'*64 + ':' + 'd'*40


class EnrolledHistoryTests(unittest.TestCase):
    def setUp(self):
        self.fresh = FIXTURES['FreshEnrollmentTests']()
        self.fresh.setUp()
        self.addCleanup(self.fresh.doCleanups)
        self.old = self.fresh.driver
        self.support = self.old.root.parent
        self.prior = self.fresh.manifest
        self.incoming = {'releaseID': 'incoming-fixture'}
        incoming_hash = maintenance.digest(maintenance.canonical(self.incoming))
        self.old_runtime = self.old.old_slots['runtime']
        self.request = transport.SignedUpdateRequest(
            'review-enrolled-history', str(uuid.uuid4())+'.json',
            (self.old.home/'incoming', incoming_hash, HELPER),
            (None, self.old.old_hash, OLD_HELPER), schema=3)
        self.inputs = SimpleNamespace(
            home=self.old.home, applications=self.old.applications,
            incoming=self.incoming, prior=self.prior, incoming_package=self.request.incoming,
            previous_package=self.request.previous, expected_signing=None)
        (self.old_runtime/'.zeroos-runtime').mkdir(mode=0o700)
        self.lock_paths = locks.installation_lock_paths(
            self.support, self.old.config, self.old.data)
        with locks.lock_descriptions(self.lock_paths):
            pass
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(restore_promotion, 'require_clean_off', autospec=True))
        stack.enter_context(patch.object(issuer.InstalledDriver, 'stop',
                                        side_effect=AssertionError('Check must not stop zeroOS')))
        stack.enter_context(patch.object(enrollment, 'observe_enrollment',
                                        side_effect=AssertionError('Check cannot enroll')))

    def seal(self):
        reference = self.fresh.publish()
        self.fresh.authority.reset_mock()
        self.fresh.authority.receipt_key.side_effect = (
            lambda *, create: (self.assertIs(create, False), b'k'*32)[1])
        return reference

    def snapshot(self):
        return {
            path.relative_to(self.old.home): (path.lstat().st_ino, path.lstat().st_mode,
                                             path.read_bytes() if path.is_file() else None)
            for path in self.old.home.rglob('*')
        }

    def prove(self, request=None):
        before = self.snapshot()
        try:
            return issuer._prove_enrolled_history(
                self.request if request is None else request,
                issuer._VerifiedHistoryInputs(**vars(self.inputs)),
                self.fresh.volume, self.fresh.authority)
        finally:
            self.assertEqual(self.snapshot(), before)
            self.fresh.authority.confirm.assert_not_called()

    def test_authenticates_the_fresh_seal_and_binds_both_pin_pairs(self):
        reference = self.seal()
        self.assertEqual(self.prove(), {
            'state': 'history-verified', 'enrollment': reference,
            'incoming': list(self.request.incoming[1:]), 'previous': list(self.request.previous[1:])})
        self.fresh.authority.receipt_key.assert_called_once_with(create=False)
        self.assertFalse((self.old.root/'v2').exists())

    def test_absent_seal_refuses_without_reading_or_creating_key(self):
        with self.assertRaises(maintenance.CutoverRefusal):
            self.prove()
        self.fresh.authority.receipt_key.assert_not_called()

    def test_missing_lock_refuses_without_creating_it(self):
        self.seal()
        for lock in (self.support/'installation.lock', self.lock_paths[-1]):
            with self.subTest(lock=lock.name):
                lock.unlink()
                with self.assertRaises(FileNotFoundError):
                    self.prove()
                self.assertFalse(lock.exists())
                with locks.lock_descriptions((lock,)):
                    pass
        self.fresh.authority.receipt_key.assert_not_called()

    def test_refuses_a_bad_seal_mac_or_changed_legacy_archive(self):
        self.seal()
        path = enrollment.seal_path(self.old.root)
        original = path.read_bytes()
        seal = maintenance.read_object(path)
        seal['mac'] = '0'*64
        maintenance.replace_record(path, seal)
        with self.assertRaisesRegex(ValueError, 'authenticated'):
            self.prove()
        path.write_bytes(original)
        self.fresh.receipt.write_bytes(self.fresh.receipt_bytes+b' ')
        with self.assertRaisesRegex(ValueError, 'earlier installer records'):
            self.prove()

    def test_refuses_each_pin_mismatch_without_reading_key(self):
        self.seal()
        for field in ('incoming', 'previous'):
            for index in (1, 2):
                with self.subTest(field=field, pin=index):
                    part = list(getattr(self.request, field))
                    part[index] = '7'*64 if index == 1 else '7'*64+':'+'8'*40
                    with self.assertRaises(maintenance.CutoverRefusal):
                        self.prove(replace(self.request, **{field: tuple(part)}))
        self.fresh.authority.receipt_key.assert_not_called()

    def test_refuses_an_unexpected_incoming_path_or_a_prior_path(self):
        self.seal()
        for name, path in (('incoming', self.old.home/'elsewhere'),
                           ('previous', self.old.home/'fake-prior')):
            with self.subTest(field=name), self.assertRaises(maintenance.CutoverRefusal):
                self.prove(replace(self.request, **{name: (path, *getattr(self.request, name)[1:])}))
        self.fresh.authority.receipt_key.assert_not_called()

    def test_refuses_replaced_active_data_directory(self):
        self.seal()
        self.old.data.rename(self.old.data.with_name('before-replacement'))
        self.old.data.mkdir(mode=0o700)
        with self.assertRaisesRegex(ValueError, 'workspace folders'):
            self.prove()

    def test_empty_incomplete_layout_is_readable_but_nonempty_is_refused(self):
        reference = self.seal()
        staging = self.old.root/'v2'/'publications'
        staging.parent.mkdir(mode=0o700)
        staging.mkdir(mode=0o700)
        self.assertEqual(self.prove()['enrollment'], reference)
        (staging/'unexpected').write_text('unfinished')
        with self.assertRaisesRegex(ValueError, 'Incomplete enrolled storage'):
            self.prove()

    def _v2_history(self, reference, target, *, pending=False):
        root = cutover.layout(self.old.root, create=True)
        key = b'k'*32
        driver = issuer.InstalledDriver(
            self.request, self.old.home, self.old.applications, self.incoming, self.prior,
            {'data': str(self.old.data), 'config': str(self.old.config), 'zvid': [False, None]},
            self.fresh.authority, key)
        engine = cutover.EnrolledCutover(driver, key, self.fresh.volume, reference)
        tx = uuid.uuid4().hex
        plan = maintenance.Plan(tx, self.old.old_hash, target, *[n*64 for n in '123456'], 0)
        scope = {'schema': 1, 'transaction': tx,
                 'packages': [[target, HELPER], list(self.request.previous[1:])],
                 'selected': {'data': str(self.old.data), 'config': str(self.old.config), 'zvid': [False, None]}}
        maintenance.place_record(root/'maintenance-history'/(tx+'.scope'),
                                 {'body': scope, 'mac': issuer._scope_mac(engine.scope_key, scope)})
        events = ['approved'] if pending else list(maintenance.FORWARD)
        row = {'schema': 2, 'root': engine._root_identity(), 'scope': engine._directory_scope(),
               'approval': '7'*64, 'stamp': '8'*64, 'events': events, 'reason': None,
               'checkpoint': None if pending else '3'*64, 'plan': plan.__dict__}
        row['binding'] = maintenance.digest(maintenance.canonical(
            [row['plan'], row['root'], row['approval'], row['stamp']]))
        row['mac'] = engine._journal_mac(row)
        path = root/'maintenance-history'/(tx+'.json')
        maintenance.place_record(path, row)
        return path, row

    def test_checks_a_complete_authenticated_history_through_the_selected_tip(self):
        reference = self.seal()
        active_manifest = {**self.prior, 'fixtureBuild': 2}
        active_hash = maintenance.digest(maintenance.canonical(active_manifest))
        self._v2_history(reference, active_hash)
        with self.assertRaisesRegex(ValueError, 'current workspace folders'):
            self.prove()
        self.request = replace(self.request, previous=(None, active_hash, OLD_HELPER))
        self.inputs.prior = active_manifest
        self.inputs.previous_package = self.request.previous
        self.assertEqual(self.prove()['enrollment'], reference)

    def test_pending_or_tampered_v2_history_is_refused(self):
        reference = self.seal()
        path, row = self._v2_history(reference, '5'*64, pending=True)
        with self.assertRaisesRegex(ValueError, 'unfinished cutover'):
            self.prove()
        row['mac'] = '0'*64
        maintenance.replace_record(path, row)
        with self.assertRaisesRegex(ValueError, 'journal authentication'):
            self.prove()

    def test_cutover_marker_refuses_even_without_v2_layout(self):
        self.seal()
        (self.old.root/'pending.json').write_text('pending')
        with self.assertRaisesRegex(ValueError, 'unfinished cutover'):
            self.prove()
        self.fresh.authority.receipt_key.assert_not_called()

    def test_refuses_a_publication_or_checkpoint_without_an_authenticated_journal(self):
        self.seal()
        stores = cutover.layout(self.old.root, create=True)
        tx = uuid.uuid4()
        for leftover in (stores/'publications'/(str(tx)+'.json'), stores/'checkpoints'/tx.hex):
            with self.subTest(path=leftover):
                leftover.touch(mode=0o600)
                with self.assertRaises(maintenance.CutoverRefusal):
                    self.prove()
                leftover.unlink()

    def test_encoded_signed_outcome_preserves_the_null_prior_path(self):
        request = replace(self.request, action='recover')
        raw = issuer._request_bytes(request)
        self.assertIsNone(json.loads(raw)['previous'][0])
        self.assertEqual(transport.read_signed_entry_request(io.BytesIO(raw), read_only=True), request)

    def test_path_only_resolver_refuses_schema_three_before_opening_a_package(self):
        with patch.object(issuer.installer_apply, '_open_package') as opened:
            with self.assertRaises(maintenance.CutoverRefusal):
                issuer._packages(self.request)
            opened.assert_not_called()

    def test_legacy_issuer_codec_and_path_reader_refuse_a_null_prior(self):
        request = replace(self.request, action='review-history', schema=2)
        with self.assertRaises(maintenance.CutoverRefusal):
            issuer._request_bytes(request)
        with patch.object(issuer.installer_apply, '_open_package') as opened:
            with self.assertRaises(maintenance.CutoverRefusal):
                issuer._packages(request)
            opened.assert_not_called()

    def test_legacy_entry_refuses_kind_two_before_opening_a_prior_path(self):
        request = replace(self.request, action='update', schema=2,
                          previous=(self.old.home/'legacy-prior', *self.request.previous[1:]))
        manifest = {**self.incoming, 'releaseDescriptionSHA256': '3'*64}
        with patch.object(issuer.installer_apply, '_open_package', return_value=manifest) as opened:
            with self.assertRaises(maintenance.CutoverRefusal):
                issuer._packages(request)
            opened.assert_called_once_with(request.incoming)

    def test_planner_reader_accepts_only_canonical_bounded_proof_for_its_checked_start(self):
        proof = {'state': 'history-verified', 'enrollment': 'a'*64,
                 'incoming': list(self.request.incoming[1:]), 'previous': list(self.request.previous[1:])}
        responses = [(proof, 'a'*64), ({'state': 'unsupported-volume'}, 'unsupported-volume'),
                     ({**proof, 'unexpected': 1}, None),
                     ({**proof, 'previous': ['5'*64, OLD_HELPER]}, None),
                     ({**proof, 'incoming': [self.request.incoming[1], OLD_HELPER]}, None),
                     ({**proof, 'enrollment': 'invalid'}, None),
                     ({**proof, 'enrollment': 'a'*4097}, None)]
        raw_responses = [(maintenance.canonical(row), result) for row, result in responses]
        raw_responses.extend([(b' ' + maintenance.canonical(proof), None), (b'false\n', None)])
        for index, (raw, accepted) in enumerate(raw_responses):
            with self.subTest(response=index), (
                patch.object(issuer, '_expected_entry', return_value=Path('/fixture/signed-entry'))
            ), patch.object(issuer.subprocess, 'run', return_value=SimpleNamespace(stdout=raw)) as child:
                self.assertEqual(issuer.review_enrolled_history(self.request, self.incoming), accepted)
                self.assertEqual(child.call_args.args[0], ['/fixture/signed-entry', issuer.NATIVE_FLAGS[1]])
                self.assertEqual(child.call_args.kwargs['input'], transport.signed_update_request_bytes(self.request))

    def test_native_resolved_fixture_requires_verified_entry_and_reports_unsupported_volume(self):
        reference = self.seal()
        inputs = issuer._VerifiedHistoryInputs(**vars(self.inputs))
        raw = transport.signed_update_request_bytes(self.request)
        for external in (False, True):
            with self.subTest(external=external), ExitStack() as stack:
                stack.enter_context(patch.object(issuer, '_resolve_enrolled_history', return_value=inputs))
                running = stack.enter_context(patch.object(issuer, '_running_entry'))
                stack.enter_context(patch.object(issuer, 'MacAuthority', return_value=self.fresh.authority))
                stack.enter_context(patch('installer_volume_identity.system_data_volume',
                                          return_value=nullcontext(self.fresh.volume)))
                stack.enter_context(patch.object(sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(raw))))
                output = stack.enter_context(patch.object(sys, 'stdout', io.StringIO()))
                if external:
                    stack.enter_context(patch.object(enrollment, 'system_selection',
                        side_effect=enrollment.ExternalSelection('disposable external workspace')))
                self.assertEqual(issuer.main([issuer.NATIVE_FLAGS[1]]), 0)
                running.assert_called_once_with(self.request, self.incoming)
                observed = json.loads(output.getvalue())
                if external:
                    self.assertEqual(observed, {'state': 'unsupported-volume'})
                else:
                    self.assertEqual(observed['enrollment'], reference)

    def test_native_unresolved_schema3_cannot_touch_legacy_or_fabricate_proof(self):
        for action, flag in (('review-enrolled-history', issuer.NATIVE_FLAGS[1]),
                             ('recover', issuer.NATIVE_FLAGS[1]), ('recover', issuer.NATIVE_FLAGS[0]),
                             ('update', issuer.NATIVE_FLAGS[0])):
            raw = transport.signed_update_request_bytes(replace(self.request, action=action))
            with self.subTest(action=action, flag=flag), ExitStack() as stack:
                stack.enter_context(patch.object(sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(raw))))
                output = stack.enter_context(patch.object(sys, 'stdout', io.StringIO()))
                stack.enter_context(patch.object(sys, 'stderr', io.StringIO()))
                stack.enter_context(patch.object(issuer, '_packages',
                    side_effect=AssertionError('schema 3 cannot open two packages')))
                stack.enter_context(patch.object(issuer, 'MacAuthority',
                    side_effect=AssertionError('no authority before resolution')))
                self.assertEqual(issuer.main([flag]), 1)
                self.assertEqual(output.getvalue(), '')


class CanonicalEnrolledHistoryTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        directory = Path(__file__).parent
        shipped = runpy.run_path(str(directory/'release-preflight.test.py'))['VerificationTests']()
        shipped.setUp()
        self.addCleanup(shipped.doCleanups)
        self.shipped = shipped
        self.product_create = runpy.run_path(str(directory/'u28-fresh-layout2.test.py'))['product_create']
        self.home = shipped.parent.resolve()/'home'
        self.applications = self.home/'Applications'
        self.support = self.home/installer.SUPPORT
        self.root = self.support/'installer-cutover'
        self.history = self.support/'installer-history'
        for path in (self.applications, self.support/'releases', self.history):
            path.mkdir(mode=0o700, parents=True)
        self.support.chmod(0o700)
        self.workspace = 'zeroos-qualification'
        self.policy = {'schema':2, 'mode':'production-required', 'scope':'production', 'binding':'login-record-v1',
                       'namespace':None, 'workspace':self.workspace}
        self.account = {'uid':os.getuid(), 'username':'fixture', 'home':str(self.home)}
        stack.enter_context(patch.object(identity_selection, 'actual_account', return_value=self.account))
        stack.enter_context(patch.object(identity_selection, '_selected', None))
        stack.enter_context(patch.object(qualification, '_selected', None))
        self.os_signature = stack.enter_context(patch.object(release_preflight.bundle_signing, 'verify_app'))
        stack.enter_context(patch.object(issuer.InstalledDriver, 'stop',
                                        side_effect=AssertionError('Check must not stop zeroOS')))
        with installer.installation_lock(self.home, os.getuid()):
            login_binding.create(login_binding.expected_record(self.account, self.workspace))

        constructors = runpy.run_path(str(directory/'installer-transaction.test.py'))
        volume = constructors['FreshPublicationVolume'](987, self.home)
        authority = Mock()
        authority.receipt_key.return_value = b'k'*32
        self.fresh = SimpleNamespace(volume=volume, authority=authority)
        self.incoming = {'releaseID': 'incoming-fixture'}
        self.prior, prior_slots, staged_slots = self.release('canonical-start', '123')
        selected_data = qualification.prepare(staged_slots['runtime'], account=self.account)
        self.product_create(Path(selected_data))
        layout = qualification.finish(staged_slots['runtime'], account=self.account)
        data, config = Path(layout['root']), Path(layout['configurationDirectory'])
        (config/'last-session.json').write_bytes(maintenance.canonical({'schemaVersion':1, 'state':'clean'}))
        raw_manifest = maintenance.canonical(self.prior)
        self.request = transport.SignedUpdateRequest(
            'review-enrolled-history', str(uuid.uuid4())+'.json',
            (self.home/'incoming', maintenance.digest(maintenance.canonical(self.incoming)), HELPER),
            (None, maintenance.digest(raw_manifest), OLD_HELPER), schema=3)
        receipt = self.history/(str(uuid.uuid4())+'.json')
        moves = [publication.Move('publish-'+role, staged_slots[role], prior_slots[role])
                 for role in ('inventory','runtime','viewer','controller')]
        anchors = ['synthetic Fresh publication of the pinned runtime and pair']
        publication.begin(receipt, moves, anchors=anchors)
        publication.publish_closed(receipt, moves, anchors=anchors)
        publication.commit_checked(receipt, moves, anchors=anchors)
        self.shipped.frontend['helper'] = prior_slots['runtime']/'assets/helper'
        self.old = SimpleNamespace(home=self.home, applications=self.applications, root=self.root,
                                   data=data, config=config, old_slots=prior_slots, old_hash=self.request.previous[1])
        paths = locks.installation_lock_paths(self.support, config, data)
        with locks.lock_descriptions(paths):
            self.old.require_custody = lambda: nullcontext()
            self.reference = enrollment.publish_fresh_enrollment(
                self.old, volume, manifest=self.prior, manifest_bytes=raw_manifest, receipt=receipt,
                action='install', confirmation='1'*64, volume_uuid=987,
                check_attempt=Mock(), authority=authority)
        authority.reset_mock()
        self.os_signature.reset_mock()
        authority.receipt_key.side_effect = lambda *, create: (self.assertIs(create, False), b'k'*32)[1]

    def release(self, release_id, build):
        slots = installer.targets(self.applications, self.home, release_id)
        stage = self.home/('stage-'+release_id)
        stage.mkdir()
        staged = {role:stage/path.name for role,path in slots.items()}
        runtime = staged['runtime']
        shutil.copytree(self.shipped.root, runtime)
        helper = runtime/'assets/helper'
        policy = runtime/'identity-build.json'
        policy.write_bytes(maintenance.canonical(self.policy))
        closure = runtime/'qualified-input-inventory.json'
        closure.write_text('{}')
        profile = {**self.shipped.profile, 'schema':3, 'identity':self.policy, 'releaseID':release_id,
                   'buildVersion':build, 'qualifiedInventorySha256':desktop_release.sha(closure),
                   'frontendHelperSha256':desktop_release.sha(helper)}
        backend_path = runtime/'backend-release.json'
        backend = json.loads(backend_path.read_bytes())
        backend.update(releaseID=release_id, identityPolicySha256=desktop_release.sha(policy))
        backend_path.write_bytes(maintenance.canonical(backend))
        profiles = runtime/'scripts/release-profiles'
        profiles.mkdir()
        (profiles/(release_id+'.json')).write_bytes(maintenance.canonical(profile))
        (runtime/'scripts/controller_startup.py').write_text('# shipped startup fixture')
        rows = inventory(runtime)
        staged['inventory'].write_bytes(maintenance.canonical(
            {'schema':1, 'files':rows, 'digest':inventory_digest(rows)}))
        inventory_pin = desktop_release.sha(staged['inventory'])
        viewer = {'schema':2, 'releaseID':release_id, 'frontendDigest':profile['frontendDigest']}
        controller = {**viewer, 'layout':'application-support', 'runtimeInventorySha256':inventory_pin,
            'backendManifestSha256':desktop_release.sha(backend_path),
            'controllerIntentsSha256':desktop_release.sha(runtime/'scripts/controller_intents.py'),
            'controllerStartupSha256':desktop_release.sha(runtime/'scripts/controller_startup.py')}
        for role, identifier, resource, binding in zip(
                ('controller','viewer'), installer.IDENTIFIERS,
                ('zeroos-controller.json','zer0-release.json'), (controller, viewer)):
            contents = staged[role]/'Contents'
            resources = contents/'Resources'
            resources.mkdir(parents=True)
            (contents/'Info.plist').write_bytes(plistlib.dumps(
                {'CFBundleIdentifier':identifier, 'CFBundlePackageType':'APPL', 'CFBundleVersion':build}))
            (resources/resource).write_bytes(maintenance.canonical(binding))
        manifest = {'releaseID': release_id, 'releaseProfile': profile, 'runtimeInventorySha256': inventory_pin,
                    'apps': {name: inventory(staged[role]) for name,role in zip(installer.APPS, ('controller','viewer'))}}
        return manifest, slots, staged

    def prove(self, request, prior):
        inputs = issuer._VerifiedHistoryInputs(
            self.home, self.applications, self.incoming, prior, request.incoming, request.previous, None)
        before = EnrolledHistoryTests.snapshot(self)
        proof = issuer._prove_enrolled_history(request, inputs, self.fresh.volume, self.fresh.authority)
        self.assertEqual(EnrolledHistoryTests.snapshot(self), before)
        self.assertEqual(proof, {'state':'history-verified', 'enrollment':self.reference,
                                 'incoming':list(request.incoming[1:]), 'previous':list(request.previous[1:])})
        self.os_signature.assert_has_calls([
            unittest.mock.call(self.applications/name) for name in installer.APPS])
        self.fresh.authority.receipt_key.assert_called_once_with(create=False)
        self.fresh.authority.confirm.assert_not_called()

    def test_first_start_on_real_setup_and_installed_release(self):
        self.assertFalse((self.root/'v2').exists())
        self.prove(self.request, self.prior)

    def test_later_start_on_real_setup_and_installed_release(self):
        active, slots, staged = self.release('canonical-active', '124')
        active_hash = maintenance.digest(maintenance.canonical(active))
        EnrolledHistoryTests._v2_history(self, self.reference, active_hash)
        for role in ('controller','viewer'):
            slots[role].rename(self.home/('retired-'+role))
        for role,path in staged.items():
            path.rename(slots[role])
        (slots['runtime']/'.zeroos-runtime/launcher.lock').touch(mode=0o600)
        self.shipped.frontend['helper'] = slots['runtime']/'assets/helper'
        request = replace(self.request, previous=(None, active_hash, HELPER))
        self.prove(request, active)


if __name__ == '__main__':
    unittest.main()
