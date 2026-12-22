"""Checked start, signed history exchange, and reopen ordering for the enrolled installer."""
from contextlib import ExitStack, nullcontext
from dataclasses import replace
from io import BytesIO, StringIO
import json
import shutil
from pathlib import Path
import runpy
import subprocess
import sys
from types import SimpleNamespace
import unittest
import uuid
from unittest.mock import Mock, patch

import installer_enrolled_cutover as cutover
import installer_finder
import installer_fresh
import installer_maintenance_engine as maintenance
import installer_plan
import installer_production_issuer as issuer
import installer_starting_release
import installer_transaction as publication
import native_installation as installation
import release_preflight
from installer_cutover import SignedUpdateRequest
from installer_release_description import DESCRIPTION_MEMBER, DESCRIPTION_RESOURCE, carried_member
from installer_signing_trust import official_requirement, read_manifest_signing
from installer_update_policy import _encoded, _target
from rollback_kit import inventory, inventory_digest


FIXTURES = runpy.run_path(str(Path(__file__).with_name('installer-enrolled-history.test.py')))
ROLE_IDS = dict(zip(installation.APPS, installation.IDENTIFIERS))
ROLE_IDS.update(helper='fixture.helper', issuer='fixture.issuer', carrier='fixture.carrier', outer='fixture.outer')
SIGNING = {'schema': 2, 'kind': 'developer-id', 'team': 'FIXTUREABC', 'identifiers': ROLE_IDS,
           'entitlementProfile': '0'*64}
EXPECTED_LINE = read_manifest_signing({'schema': 3, 'signing': SIGNING})
ISSUER_PINS = {'issuerCDHash': '2'*40, 'issuerSHA256': '3'*64, 'issuerProfileSHA256': '4'*64}
HELPER = FIXTURES['OLD_HELPER']
SCOPE = '5'*64


def official_fixture():
    class OfficialFixture(FIXTURES['CanonicalEnrolledHistoryTests']):
        def release(self, release_id, build):
            manifest, slots, staged = super().release(release_id, build)
            runtime = staged['runtime']
            # The signed release fixture includes the two program trees archived by installer retention.
            for tree in ('node_modules', 'runtime'):
                (runtime/tree).mkdir(exist_ok=True)
            tool = runtime/'scripts/native_installation.py'
            tool.write_bytes(b'# pinned release installer adapter fixture\n')
            rows = inventory(runtime)
            staged['inventory'].write_bytes(issuer.canonical({'schema': 1, 'files': rows, 'digest': inventory_digest(rows)}))
            controller = staged['controller']/'Contents/Resources/zeroos-controller.json'
            controller_binding = json.loads(controller.read_bytes())
            controller_binding['runtimeInventorySha256'] = installation.sha(staged['inventory'])
            controller.write_bytes(issuer.canonical(controller_binding))
            profile = manifest['releaseProfile']
            source_hash = '6'*64
            layout = {'schema': 2, 'layout': 'application-support', 'frontendDigest': profile['frontendDigest'],
                      'baseCommit': profile['productCommit'], 'baseTree': profile['productTree'],
                      'controllerReleaseSourceSha256': source_hash, 'installationToolSha256': installation.sha(tool),
                      'deployment': {'kind': 'current-account-retained', 'applications': '/Applications'}}
            source = {'productCommit': profile['productCommit'], 'productTree': profile['productTree'],
                      'controllerSourceHashes': {'native/zeroos/ControllerRelease.swift': source_hash}}
            helper_hash, helper_cdh = HELPER.split(':')
            manifest.update(schema=3, layout='application-support', frontendDigest=profile['frontendDigest'],
                            installationProfile=layout, sourceBinding=source, matchedManifestSha256='7'*64,
                            runtimeInventorySha256=controller_binding['runtimeInventorySha256'],
                            signing=SIGNING, releaseDescriptionSHA256='8'*64,
                            cutover=ISSUER_PINS, keyHelper={'identifier': ROLE_IDS['helper'], 'sha256': helper_hash,
                                                           'cdhash': helper_cdh})
            manifest['apps']['zeroOS.app'] = inventory(staged['controller'])
            return manifest, slots, staged

    return OfficialFixture()

class FixtureDelivery(issuer._AuthenticatedEnrolledDelivery):
    """The test suite supplies its synthetic package verifier at the platform boundary."""
    def __init__(self, package, home, applications, signing, members, verifier):
        self.package, self.home, self.applications = package, home, applications
        self.signing, self.sealed_members = signing, members
        self._fixture_verifier = verifier

    def _check_live(self):
        pass

    def target_manifest_bytes(self):
        return (self.package[0]/'installation-package.json').read_bytes()

    def _verified_manifest(self):
        return self._fixture_verifier()


class EnrolledDeliveryTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(issuer, '_AuthenticatedEnrolledDelivery', FixtureDelivery))
        self.verify_artifact = stack.enter_context(patch('installer_signing_trust.verify_official_artifact'))
        self.verify_helper = stack.enter_context(patch.object(installer_starting_release, '_verify_official_helper'))
        stack.enter_context(patch.object(installer_starting_release, '_validate_official_helper_pin'))

        # The actual Fresh enrollment writer's official signing context is still gated.
        # Supply the independently selected test line only to that fixture bootstrap.
        verify = release_preflight.installed_release
        self.setup = official_fixture()
        self.addCleanup(self.setup.doCleanups)
        with patch.object(release_preflight, 'installed_release', side_effect=lambda home, applications, *, trusted:
                          verify(home, applications, trusted=trusted, expected_signing=EXPECTED_LINE)):
            self.setup.setUp()
        self.verify_artifact.reset_mock()
        self.authority = self.setup.fresh.authority

        def read_key(*, create=False):
            self.assertIs(create, False)
            return b'k'*32

        self.authority.receipt_key.side_effect = read_key
        self.volume = self.setup.fresh.volume
        self.receipt = self.setup.request.receipt
        self.home = self.setup.home
        self.previous = self.setup.request.previous

    def delivery(self, prior, *, keep, target=None):
        prior_raw = issuer.canonical(prior)
        prior_sha = issuer.digest(prior_raw)
        if keep:
            with installation.installation_lock(self.home, self.setup.account['uid']):
                installer_fresh.write_kept_manifest(self.setup.support, prior_sha, prior_raw)
        target_helper = FIXTURES['HELPER']
        root = self.home/'incoming'
        if target is None:
            profile = {**prior['releaseProfile'], 'releaseID': 'next-fixture', 'buildVersion': '125'}
            target = {**prior, 'releaseID': profile['releaseID'], 'releaseProfile': profile}
        else:
            profile = target['releaseProfile']
            pin = target['keyHelper']
            target_helper = pin['sha256']+':'+pin['cdhash']
            root = self.home/('incoming-'+profile['releaseID'])
        desc = {'format': 'zeroos-release-description', 'version': 1, 'engine': 1, 'steps': [],
                'target': _target(profile, target['runtimeInventorySha256'], target['matchedManifestSha256']),
                'appsPayloadSha256': '9'*64,
                'starts': [{'manifestSHA256': prior_sha, 'buildVersion': prior['releaseProfile']['buildVersion'],
                            'productCommit': prior['releaseProfile']['productCommit'],
                            'productTree': prior['releaseProfile']['productTree'],
                            'manifest': 'mac-or-carried', 'adapter': None}]}
        member = _encoded(desc)
        mirror = root/DESCRIPTION_RESOURCE
        mirror.parent.mkdir(parents=True)
        mirror.write_bytes(member)
        target['releaseDescriptionSHA256'] = issuer.digest(member)
        raw = issuer.canonical(target)
        (root/'installation-package.json').write_bytes(raw)
        package = (root, issuer.digest(raw), target_helper)
        members = {DESCRIPTION_MEMBER: member, carried_member(prior_sha): prior_raw}
        return issuer._AuthenticatedEnrolledDelivery(package, self.home, self.setup.applications,
                                                      EXPECTED_LINE, members, lambda: target), prior_sha

    def missing_apps_driver(self, delivery, request):
        selected = issuer._ordinary_selected(self.setup.old.old_slots['runtime'])
        scope = {'data': selected['root'], 'config': selected['configurationDirectory'],
                 'zvid': [False, None]}
        return issuer.EnrolledMissingAppsDriver(request, delivery, scope, self.authority, b'k'*32)

    def test_missing_apps_action_controls_the_bound_publication_without_retaining_an_app(self):
        delivery, prior_sha = self.delivery(self.setup.prior, keep=True)
        variants = (('place-apps', (None, *delivery.package[1:]), ('viewer', 'controller')),
                    ('update-apps-absent', (None, prior_sha, HELPER),
                     ('inventory', 'runtime', 'viewer', 'controller')))
        for action, previous, roles in variants:
            request = SignedUpdateRequest(action, self.receipt, delivery.package, previous, schema=4)
            with self.subTest(action=action):
                driver = self.missing_apps_driver(delivery, request)
                self.assertEqual(driver.data, self.setup.old.data)
                self.assertEqual(driver.config, self.setup.old.config)
                self.assertEqual(driver.anchors[-1], ['missing-apps-v1', action])
                self.assertEqual(driver.moves, tuple(publication.Move('publish-'+role, driver.staged[role],
                                                                      driver.slots[role]) for role in roles))
                self.assertFalse(driver.receipt.exists())
                self.assertFalse(driver.staged['controller'].parent.exists())
                with self.assertRaises(maintenance.CutoverRefusal):
                    driver.verify_retained()

    def test_missing_apps_driver_rejects_ordinary_or_unmatched_signed_request_pins(self):
        delivery, prior_sha = self.delivery(self.setup.prior, keep=True)
        request = SignedUpdateRequest('update-apps-absent', self.receipt, delivery.package,
                                      (None, prior_sha, HELPER), schema=4)
        for changed in (replace(request, schema=3), replace(request, action='update'),
                        replace(request, action='place-apps'),
                        replace(request, previous=(None, prior_sha, '9'*64+':'+'0'*40)),
                        replace(request, previous=(None, '9'*64, HELPER)),
                        replace(request, previous=(self.home/'hidden', prior_sha, HELPER)),
                        replace(request, incoming=(delivery.package[0], 'e'*64, HELPER))):
            with self.subTest(request=changed), self.assertRaises(maintenance.CutoverRefusal):
                self.missing_apps_driver(delivery, changed)

    def stage_fixture(self):
        delivery, _ = self.delivery(self.setup.prior, keep=True)
        for role, app in (('controller', 'zeroOS.app'), ('viewer', 'ZER0.app')):
            installed = self.setup.old.old_slots[role]
            shutil.copytree(installed, delivery.package[0]/app)
            installed.rename(installed.with_name(installed.name+'.synthetic-original'))
        request = SignedUpdateRequest('place-apps', self.receipt, delivery.package,
                                      (None, *delivery.package[1:]), schema=4)
        driver = self.missing_apps_driver(delivery, request)
        cutover.layout(driver.root, create=True)
        driver.use_enrolled_records(b'k'*32, self.volume, self.setup.reference)
        driver.held = ('synthetic-test-lock',)
        return driver

    def test_equal_placement_stages_and_discards_only_the_same_private_apps(self):
        driver = self.stage_fixture()
        pins = [driver.old_slots[role].with_name(driver.old_slots[role].name+'.synthetic-original')
                for role in ('controller', 'viewer')]
        self.verify_helper.reset_mock()
        self.verify_artifact.reset_mock()
        stage = driver.stage_missing_apps(self.volume)
        self.verify_helper.assert_called_once()
        roles = [call.args[2] for call in self.verify_artifact.call_args_list]
        self.assertEqual(roles, ['zeroOS.app', 'ZER0.app'])
        for role in roles:
            self.assertTrue(official_requirement(EXPECTED_LINE, role))
        self.assertTrue(driver.staged['controller'].is_dir())
        self.assertTrue(driver.staged['viewer'].is_dir())
        self.assertFalse(driver.staged['runtime'].parent.exists())
        self.assertFalse(driver.receipt.exists())
        stage.discard()
        self.assertFalse(driver.staged['controller'].parent.exists())
        self.assertTrue(all(path.is_dir() for path in pins))
        with self.assertRaises(ValueError):
            stage.discard()

    def test_stage_name_is_a_symlink_when_discard_begins(self):
        import os
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        root = driver.staged['controller'].parent
        saved = root.with_name(root.name+'.saved')
        root.rename(saved)
        root.symlink_to(saved, target_is_directory=True)
        with patch.object(os, 'unlink') as unlink, self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        unlink.assert_not_called()
        self.assertTrue(root.is_symlink())
        self.assertTrue((saved/'zeroOS.app').is_dir())

    def test_each_claim_is_compared_before_the_next_leaf_moves(self):
        import installer_missing_apps_stage_claim as claims
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        moves, checked = [], []
        rename = claims.backup_inventory._rename_restore_exclusive
        verify = claims.Claim.verify_leaf
        def move(parent, name, directory, target):
            self.assertEqual(moves, checked)
            rename(parent, name, directory, target)
            moves.append(target)
        def compare(claim, name, expected, **kwargs):
            verify(claim, name, expected, **kwargs)
            if len(checked) < len(moves):
                self.assertEqual(name, moves[-1])
                checked.append(name)
        with patch.object(claims.backup_inventory, '_rename_restore_exclusive', move), \
                patch.object(claims.Claim, 'verify_leaf', compare):
            stage.discard()
        self.assertGreater(len(moves), 1)
        self.assertEqual(moves, checked)

    def test_unavailable_single_link_proof_stops_before_unlink(self):
        import os
        import installer_missing_apps_stage_claim as claims
        from installer_checkpoint_retire_files import RetentionHold
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        root = driver.staged['controller'].parent
        with ExitStack() as stack:
            parent = os.open(root.parent, os.O_RDONLY | os.O_DIRECTORY)
            stack.callback(os.close, parent)
            identity = tuple(self.volume.identity_at(root))
            entries = claims.inventory(parent, root.name, self.volume, identity)
            claim = claims.Claim(stack, parent, root.name, lambda: None, self.volume, identity, entries)
            claim.park()
            name, expected = next(iter(claim.parked.items()))
            latest = []
            named, fstat = claims._named, os.fstat
            def checked_name(directory, leaf, fd):
                named(directory, leaf, fd)
                if directory == claim.fd and leaf == name:
                    latest.append(fd)
            def observed(fd):
                if latest and fd == latest[-1]:
                    return SimpleNamespace(st_nlink=2)
                return fstat(fd)
            with patch.object(claims, '_named', checked_name), patch.object(os, 'fstat', observed), \
                    patch.object(os, 'unlink', side_effect=AssertionError('unlink before single-link proof')) as unlink, \
                    self.assertRaises(RetentionHold):
                claim.verify_leaf(name, expected, remove=True)
            unlink.assert_not_called()
            self.assertIn(name, os.listdir(claim.fd))

    def check_directory_mode_change(self, attribute):
        import os
        import installer_missing_apps_stage_claim as claims
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        park = claims.Claim.park

        def changed(claim):
            os.fchmod(getattr(claim, attribute), 0o750)
            park(claim)

        with patch.object(claims.Claim, 'park', changed), self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        for app in ('controller', 'viewer'):
            self.assertTrue(any(p.is_file() for p in driver.staged[app].rglob('*')))
        self.assertFalse(driver.receipt.exists())

    def test_root_mode_drift_after_census_stops_cleanup(self):
        self.check_directory_mode_change('root')

    def test_claim_mode_drift_after_creation_stops_cleanup(self):
        self.check_directory_mode_change('fd')

    def test_exclusive_claim_mkdir_collision_stops_before_parking(self):
        import os
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        with patch.object(os, 'mkdir', side_effect=FileExistsError) as mkdir, \
                patch('backup_inventory._rename_restore_exclusive') as rename, \
                self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        self.assertEqual(mkdir.call_count, 1)
        self.assertEqual(mkdir.call_args.args[1], 0o700)
        self.assertIsInstance(mkdir.call_args.kwargs['dir_fd'], int)
        rename.assert_not_called()
        self.assertFalse(driver.receipt.exists())

    def test_interruption_after_one_claim_preserves_every_leaf(self):
        import backup_inventory
        import os
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        root = driver.staged['controller'].parent
        def leaves():
            return {p.lstat().st_ino for p in root.rglob('*') if p.is_file()}
        before = leaves()
        rename = backup_inventory._rename_restore_exclusive
        claimed = []
        def stop_after_first(*args):
            if claimed:
                raise InterruptedError()
            rename(*args)
            claimed.append(args[-1])
        with patch.object(backup_inventory, '_rename_restore_exclusive', side_effect=stop_after_first), \
                patch.object(os, 'unlink') as unlink, self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        self.assertEqual(len(claimed), 1)
        unlink.assert_not_called()
        self.assertEqual(leaves(), before)
        self.assertFalse(driver.receipt.exists())
        with self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()

    def test_uncertain_rename_preserves_the_claim_without_unlink(self):
        import backup_inventory
        import os
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        rename = backup_inventory._rename_restore_exclusive
        def uncertain(*args):
            rename(*args)
            raise OSError('fixture: outcome unknown')
        with patch.object(backup_inventory, '_rename_restore_exclusive', side_effect=uncertain), \
                patch.object(os, 'unlink') as unlink, self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        unlink.assert_not_called()
        claim, = driver.staged['controller'].parent.glob('.claim-*')
        self.assertEqual(len(list(claim.iterdir())), 1)
        self.assertFalse(driver.receipt.exists())

    def test_occupied_claim_leaf_is_kept_on_exclusive_rename(self):
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        with patch('secrets.token_hex', side_effect=lambda n: 'b' * (2*n)), self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        claimed = driver.staged['controller'].parent/('.claim-' + 'b'*24)/('b'*32)
        self.assertTrue(claimed.is_file())
        self.assertFalse(driver.receipt.exists())

    def test_parent_identity_disagreement_before_claim_refuses_without_moving_a_file(self):
        import installer_missing_apps_stage_claim as claims
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        park = claims.Claim.park
        def disagree(claim):
            with patch.object(self.volume, 'identity_at', return_value=None):
                park(claim)
        with patch.object(claims.Claim, 'park', disagree), patch('backup_inventory._rename_restore_exclusive') as rename, \
                self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        rename.assert_not_called()
        self.assertFalse(driver.receipt.exists())

    def test_exclusive_claim_creation_refuses_existing_symlink(self):
        import os
        import installer_missing_apps_stage_claim as claims
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        captured, = stage._stages
        root = captured.path
        outside = self.home/'unrelated-directory'
        outside.mkdir()
        (outside/'keep').write_bytes(b'preserved')
        name = '.claim-' + 'e'*24
        (root/name).symlink_to(outside, target_is_directory=True)
        parent = os.open(root.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            with ExitStack() as stack, patch('secrets.token_hex', return_value='e'*24), self.assertRaises(FileExistsError):
                claims.Claim(stack, parent, root.name, lambda: None, self.volume,
                             captured.identity, dict(captured.inventory))
        finally:
            os.close(parent)
        self.assertTrue((root/name).is_symlink())
        self.assertEqual((outside/'keep').read_bytes(), b'preserved')

    def test_claim_parent_observation_must_match_stage_descriptor(self):
        import os
        import installer_missing_apps_stage_claim as claims
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        park = claims.Claim.park
        real_stat = os.stat
        mismatch = self.home.stat()
        def verify_parent(claim):
            def observed(name, *args, **kwargs):
                if name == '..' and kwargs.get('dir_fd') == claim.fd:
                    return mismatch
                return real_stat(name, *args, **kwargs)
            with patch.object(os, 'stat', side_effect=observed):
                park(claim)
        with patch.object(claims.Claim, 'park', verify_parent), patch('backup_inventory._rename_restore_exclusive') as rename, \
                self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        rename.assert_not_called()
        self.assertFalse(driver.receipt.exists())

    def test_claim_on_unverified_volume_refuses_before_parking(self):
        import os
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        identity = self.volume.identity
        root = driver.staged['controller'].parent
        def observed(fd):
            current = identity(fd)
            if any(path.lstat().st_ino == os.fstat(fd).st_ino for path in root.glob('.claim-*')):
                return [None, current[1]]
            return current
        with patch.object(self.volume, 'identity', side_effect=observed), \
                patch('backup_inventory._rename_restore_exclusive') as rename, self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        rename.assert_not_called()
        self.assertFalse(driver.receipt.exists())

    def test_claim_census_handles_links_and_bounds_open_descriptors_by_depth(self):
        from contextlib import contextmanager
        import os
        import installer_missing_apps_stage_claim as claims
        from installer_missing_apps_stage import MissingAppsStage, _Stage
        driver = self.stage_fixture()
        root = driver.staged['controller'].parent
        root.mkdir(mode=0o700)
        branch = root/'branch'
        branch.mkdir()
        original = self.home/'unrelated'
        original.write_bytes(b'preserved')
        (branch/'link').symlink_to(original)
        for i in range(32):
            (branch/str(i)).write_bytes(bytes([i]))
        held = peak = 0
        opened = claims._opened
        @contextmanager
        def measured(*args):
            nonlocal held, peak
            with opened(*args) as entry:
                held += 1
                peak = max(held, peak)
                try:
                    yield entry
                finally:
                    held -= 1
        root_id = tuple(self.volume.identity_at(root))
        with patch.object(claims, '_opened', measured):
            parent = os.open(root.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                entries = claims.inventory(parent, root.name, self.volume, root_id)
            finally:
                os.close(parent)
            stage = _Stage(root, tuple(self.volume.identity_at(root.parent)), root_id, tuple(entries.items()))
            MissingAppsStage(driver, self.volume, [stage]).discard()
        self.assertLessEqual(peak, 4)
        self.assertEqual(held, 0)
        self.assertFalse(root.exists())
        self.assertEqual(original.read_bytes(), b'preserved')

    def test_unavailable_exclusive_claim_keeps_all_private_files(self):
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        with patch('backup_inventory._rename_restore_exclusive', side_effect=FileExistsError), self.assertRaises(ValueError):
            stage.discard()
        self.assertTrue(driver.staged['controller'].is_dir())
        self.assertTrue(driver.staged['viewer'].is_dir())
        self.assertFalse(driver.receipt.exists())

    def test_occupied_claim_namespace_is_preserved(self):
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        with patch('secrets.token_hex', return_value='a' * 24):
            occupied = driver.staged['controller'].parent / ('.claim-' + 'a' * 24)
            occupied.mkdir(mode=0o700)
            with self.assertRaises(ValueError):
                stage.discard()
        self.assertTrue(occupied.is_dir())
        self.assertTrue(driver.staged['viewer'].is_dir())
        self.assertFalse(driver.receipt.exists())

    def test_foreign_stage_entry_refuses_without_removing_it(self):
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        root = driver.staged['controller'].parent
        opaque = root/'not-created-by-this-attempt'
        opaque.write_bytes(b'preserve')
        with self.assertRaises(ValueError):
            stage.discard()
        self.assertEqual(opaque.read_bytes(), b'preserve')
        self.assertTrue(driver.staged['viewer'].is_dir())

    def test_replaced_stage_root_refuses_without_removing_it(self):
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        root = driver.staged['controller'].parent
        opaque = root/'not-created-by-this-attempt'
        root.rename(root.with_name(root.name+'-old'))
        root.mkdir(mode=0o700)
        opaque.write_bytes(b'replacement')
        with self.assertRaises(ValueError):
            stage.discard()
        self.assertEqual(opaque.read_bytes(), b'replacement')
        self.assertTrue((root.with_name(root.name+'-old')/'ZER0.app').is_dir())

    def test_extra_entry_from_inside_the_copy_is_never_adopted_for_cleanup(self):
        driver = self.stage_fixture()
        original = shutil.copytree
        def copy_with_extra(source, target, *args, **kwargs):
            value = original(source, target, *args, **kwargs)
            parent = Path(target).parent
            if parent == driver.staged['controller'].parent:
                (parent/'unknown').write_bytes(b'preserve')
            return value
        with patch.object(shutil, 'copytree', side_effect=copy_with_extra), self.assertRaises(ValueError):
            driver.stage_missing_apps(self.volume)
        self.assertEqual((driver.staged['controller'].parent/'unknown').read_bytes(), b'preserve')
        self.assertFalse(driver.receipt.exists())

    def forward_stage_fixture(self):
        import desktop_release
        target, _, source = self.setup.release('next-verified-fixture', '125')
        delivery, prior = self.delivery(self.setup.prior, keep=True, target=target)
        root = delivery.package[0]
        (root/'releases').mkdir()
        for role, app in (('controller', 'zeroOS.app'), ('viewer', 'ZER0.app')):
            shutil.copytree(source[role], root/app)
            installed = self.setup.old.old_slots[role]
            installed.rename(installed.with_name(installed.name+'.synthetic-original'))
        shutil.copytree(source['runtime'], root/'releases'/target['releaseID'])
        shutil.copy2(source['inventory'], root/'release-inventory.json')
        request = SignedUpdateRequest('update-apps-absent', self.receipt, delivery.package,
                                      (None, prior, HELPER), schema=4)
        driver = self.missing_apps_driver(delivery, request)
        cutover.layout(driver.root, create=True)
        driver.use_enrolled_records(b'k'*32, self.volume, self.setup.reference)
        driver.held = ('synthetic-test-lock',)
        with patch.object(desktop_release, 'verify_release') as verify:
            stage = driver.stage_missing_apps(self.volume)
        verify.assert_called_once_with(driver.staged['runtime'], driver.staged['inventory'],
                                       profile=target['releaseProfile'])
        self.assertEqual(installation.sha(driver.staged['inventory']), target['runtimeInventorySha256'])
        self.assertTrue(driver.old_slots['runtime'].exists())
        return driver, stage

    def test_absent_forward_stages_verified_runtime_and_inventory_with_the_apps(self):
        driver, stage = self.forward_stage_fixture()
        stage.discard()
        self.assertFalse(driver.staged['runtime'].parent.exists())
        self.assertTrue(driver.old_slots['runtime'].exists())

    def test_both_stages_are_checked_before_disposition_of_either(self):
        import installer_missing_apps_stage_claim as claims
        import os
        driver, stage = self.forward_stage_fixture()
        seen = []
        verify = claims.Claim.verify_all
        def observe(claim):
            seen.append(claim.root_name)
            verify(claim)
            if len(seen) == 2:
                raise OSError('unavailable final stage observation')
        with patch.object(claims.Claim, 'verify_all', observe), patch.object(os, 'unlink') as unlink, \
                self.assertRaises(maintenance.CutoverRefusal):
            stage.discard()
        self.assertEqual(seen, [driver.staged[role].parent.name for role in ('controller', 'runtime')])
        unlink.assert_not_called()
        self.assertFalse(driver.receipt.exists())

    def verify_missing_apps_publication(self, driver):
        owner = driver.app_publication
        ids = {move.destination: self.volume.identity_at(move.source) for move in driver.moves}
        driver.verify_offer(driver.new_hash)
        owner.begin()
        owner.publish_closed()
        self.assertEqual(owner.verified_record()['state'], 'checking-startup')
        with self.assertRaises(ValueError):
            owner.reverse()
        self.assertEqual(owner.verified_record()['state'], 'checking-startup')
        owner.commit_checked()
        self.assertEqual(owner.verified_record()['state'], 'committed')
        self.assertTrue(all(self.volume.identity_at(path) == inode for path, inode in ids.items()))
        self.assertFalse(driver.retained.exists())

    def test_equal_placement_publishes_and_commits_only_apps(self):
        driver = self.stage_fixture()
        driver.stage_missing_apps(self.volume)
        before = {role: self.volume.identity_at(driver.old_slots[role]) for role in ('runtime', 'inventory')}
        with patch.object(release_preflight, 'installed_release', return_value=(driver.incoming, None, None)):
            self.verify_missing_apps_publication(driver)
        self.assertEqual(before, {role: self.volume.identity_at(driver.old_slots[role]) for role in before})
        ordinary = driver.records.publication(driver.moves)
        with self.assertRaises(ValueError):
            ordinary.read(driver.receipt)

    def test_forward_placement_commits_without_retaining_a_missing_pair(self):
        driver, _ = self.forward_stage_fixture()
        previous = self.volume.identity_at(driver.old_slots['runtime'])
        with patch.object(release_preflight, 'installed_release', return_value=(driver.incoming, None, None)):
            self.verify_missing_apps_publication(driver)
        self.assertEqual(self.volume.identity_at(driver.old_slots['runtime']), previous)

    def test_last_window_leaf_substitution_is_reported_as_a_hold(self):
        import installer_checkpoint_retire_files as removal
        driver = self.stage_fixture()
        stage = driver.stage_missing_apps(self.volume)
        changed = []
        original_unlink = removal.os.unlink
        def substitute(name, *, dir_fd=None):
            if not changed and dir_fd is not None:
                saved = driver.applications/'substitution-original'
                removal.os.rename(name, saved, src_dir_fd=dir_fd)
                fd = removal.os.open(name, removal.os.O_CREAT|removal.os.O_WRONLY, 0o600, dir_fd=dir_fd)
                removal.os.close(fd)
                changed.append(saved)
            original_unlink(name, dir_fd=dir_fd)
        with patch.object(removal.os, 'unlink', side_effect=substitute), self.assertRaises(ValueError):
            stage.discard()
        self.assertEqual(len(changed), 1)
        self.assertTrue(changed[0].exists())
        self.assertTrue(driver.staged['controller'].parent.exists())
        self.assertFalse(driver.receipt.exists())

    def check(self, delivery, prior_sha):
        def signed_exchange(command, *, input, **options):
            self.assertEqual(command[1:], ['--installed-cutover-outcome'])
            with patch.object(sys, 'stdin', SimpleNamespace(buffer=BytesIO(input))), patch.object(sys, 'stdout', StringIO()) as output:
                result = issuer.main(command[1:], enrolled_delivery=delivery)
            if result:
                raise subprocess.CalledProcessError(result, command)
            observed = json.loads(output.getvalue())
            self.assertEqual(observed['incoming'], list(delivery.package[1:]))
            self.assertEqual(observed['previous'], [prior_sha, HELPER])
            return subprocess.CompletedProcess(command, 0, stdout=output.getvalue().encode())

        installed_entry = str(delivery.package[0]/'ZeroOSInstaller.app/Contents/MacOS/installer-entry')
        snapshot = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        with (patch.object(issuer.subprocess, 'run', side_effect=signed_exchange),
              patch.object(issuer, 'verified_issuer', return_value=ISSUER_PINS['issuerSHA256']),
              patch.object(issuer, 'inspect_process', return_value=SimpleNamespace(executable=installed_entry)),
              patch.object(issuer, 'MacAuthority', return_value=self.authority),
              patch('installer_volume_identity.system_data_volume') as mounted):
            mounted.return_value.__enter__.return_value = self.volume
            result = installer_plan.inspect_enrolled_start(delivery, prior_sha)
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), snapshot)
        return result

    def test_check_accepts_bound_first_start_from_a_private_kept_copy(self):
        delivery, prior_sha = self.delivery(self.setup.prior, keep=True)
        self.assertEqual(delivery.start(prior_sha).source, 'kept')
        result = self.check(delivery, prior_sha)
        self.assertEqual(result['status'], 'plan-only', result)
        self.assertEqual(result['installedBuild'], '123')
        self.verify_helper.assert_called_once()
        self.authority.receipt_key.assert_called_once_with(create=False)

    def test_check_accepts_bound_history_start_from_the_carried_copy(self):
        _, _, active, _ = self.committed_fixture(release_id='canonical-active', build='124')
        delivery, prior_sha = self.delivery(active, keep=False)
        self.assertEqual(delivery.start(prior_sha).source, 'carried')
        result = self.check(delivery, prior_sha)
        self.assertEqual(result['status'], 'plan-only', result)
        self.assertEqual(result['installedBuild'], '124')

    def reopen_request(self, delivery, prior_sha, *, pending):
        journal, _ = FIXTURES['EnrolledHistoryTests']._v2_history(
            self.setup, self.setup.reference, delivery.package[1], pending=pending)
        receipt = str(uuid.UUID(hex=journal.stem))+'.json'
        return SignedUpdateRequest('recover', receipt, delivery.package, (None, prior_sha, HELPER), schema=3)

    def test_reopen_authenticates_the_scope_while_the_app_pair_is_mixed(self):
        delivery, prior_sha = self.delivery(self.setup.prior, keep=False)
        request = self.reopen_request(delivery, prior_sha, pending=True)
        pair = self.setup.applications
        (pair/'zeroOS.app').rename(self.home/'interrupted-controller')
        snapshot = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        with (patch.object(issuer, '_running_entry'),
              patch.object(release_preflight, 'installed_release', side_effect=AssertionError('live pair'))):
            result = issuer._read_enrolled_outcome(request, delivery, self.volume, self.authority)
        self.assertEqual(result['state'], 'recovery-required')
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), snapshot)
        self.authority.receipt_key.assert_called_once_with(create=False)

    def test_reopen_refuses_a_bad_scope_mac_before_app_verification(self):
        delivery, prior_sha = self.delivery(self.setup.prior, keep=False)
        request = self.reopen_request(delivery, prior_sha, pending=True)
        tx = uuid.UUID(request.receipt[:-5]).hex
        scoped = self.setup.root/'v2/maintenance-history'/(tx+'.scope')
        scope = issuer.read_object(scoped)
        issuer.place_record(scoped.with_suffix('.bad'), {**scope, 'mac': '0'*64})
        scoped.with_suffix('.bad').replace(scoped)
        with (patch.object(issuer, '_running_entry'),
              patch.object(release_preflight, 'installed_release', side_effect=AssertionError('live pair'))):
            with self.assertRaises(issuer.CutoverRefusal):
                issuer._read_enrolled_outcome(request, delivery, self.volume, self.authority)

    def signed_reopen(self, request, delivery, incoming, *, verify_live_pair=False):
        def signed_exchange(command, *, input, **options):
            self.assertEqual(command[1:], ['--installed-cutover-outcome'])
            with (patch.object(sys, 'stdin', SimpleNamespace(buffer=BytesIO(input))),
                  patch.object(sys, 'stderr', StringIO()), patch.object(sys, 'stdout', StringIO()) as output):
                result = issuer.main(command[1:], enrolled_delivery=delivery)
            if result:
                raise subprocess.CalledProcessError(result, command)
            return subprocess.CompletedProcess(command, 0, stdout=output.getvalue().encode())

        entry = delivery.package[0]/'ZeroOSInstaller.app/Contents/MacOS/installer-entry'
        verify = nullcontext() if verify_live_pair else patch.object(
            release_preflight, 'installed_release', side_effect=AssertionError('live pair'))
        with (patch.object(issuer.subprocess, 'run', side_effect=signed_exchange),
              patch.object(issuer, 'verified_issuer', return_value=ISSUER_PINS['issuerSHA256']),
              patch.object(issuer, 'inspect_process', return_value=SimpleNamespace(executable=str(entry))),
              patch.object(issuer, 'MacAuthority', return_value=self.authority),
              patch('installer_volume_identity.system_data_volume', return_value=nullcontext(self.volume)), verify):
            return issuer.read_outcome(request, self.home, self.setup.applications, incoming, self.setup.prior)

    def test_unknown_pending_marker_or_history_cannot_be_claimed_by_this_update(self):
        request, delivery, incoming, _ = self.committed_fixture()
        tx = uuid.UUID(request.receipt[:-5]).hex
        history = self.setup.root/'v2/maintenance-history'
        journal = history/(tx+'.json')
        row = maintenance.read_object(journal)
        # Match the real transaction and binding; the extra kind is still unknown.
        unknown = {'transaction':tx, 'scope':cutover.EnrolledCutover.marker_scope,
                   'binding':row['binding'], 'kind':'future-operation'}
        finder = installer_finder.FinderAttempt(self.home, self.setup.applications, delivery.package,
                                                request.previous, incoming, self.setup.prior)
        def outcome(name):
            self.assertEqual(name, request.receipt)
            return self.signed_reopen(request, delivery, incoming, verify_live_pair=True)

        self.assertEqual(outcome(request.receipt)['state'], 'committed-stage-retired')
        # Give the future-format record a valid MAC. A rejected stale MAC would
        # mask accidental admission by the schema guard.
        engine = self.committed_engine
        def census():
            return issuer._pending_enrolled_attempt(engine, b'k'*32, self.volume, self.setup.reference)
        self.assertIsNone(census())
        future = {**row, 'schema':99}
        future['mac'] = engine._journal_mac(future)
        unknown_entry = history/(tx+'.future')
        entries = [(self.setup.root/'pending.json', unknown), (self.setup.old.data/maintenance.MARKER, unknown),
                   (unknown_entry, unknown), (journal, future)]
        for path, content in entries:
            with self.subTest(path=path.name):
                if path == journal:
                    maintenance.replace_record(path, content)
                else:
                    maintenance.place_record(path, content)
                try:
                    snapshot = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
                    # Pin the authority that sees each unknown format before
                    # the signed issuer's independent checks can mask its loss.
                    if path == unknown_entry:
                        with self.assertRaises(maintenance.CutoverRefusal):
                            census()
                    if path == journal:
                        with self.assertRaisesRegex(maintenance.CutoverRefusal, 'journal is invalid'):
                            engine._read(tx)
                    with patch.object(finder, 'outcome', side_effect=outcome):
                        for action in ('check', 'update', 'open'):
                            result = finder.display(action, request.receipt, None)
                            self.assertEqual(result, {
                                'state':'uncertain', 'title':'The update result is unconfirmed',
                                'detail':'Keep zeroOS closed. Use Check again to see whether the update finished.',
                                'receipt':request.receipt})
                            self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), snapshot)
                    self.authority.confirm.assert_not_called()
                finally:
                    if path == journal:
                        maintenance.replace_record(path, row)
                    else:
                        path.unlink()
        self.assertEqual(outcome(request.receipt)['state'], 'committed-stage-retired')

    def test_marker_arriving_after_signed_result_prevents_finder_open(self):
        request, delivery, incoming, _ = self.committed_fixture()
        finder = installer_finder.FinderAttempt(self.home, self.setup.applications, delivery.package,
                                                request.previous, incoming, self.setup.prior)
        # Allow the real issuer to finish its signed read. A marker arrives
        # before Finder acquires its own lock to offer or dispatch Open.
        report = self.signed_reopen(request, delivery, incoming, verify_live_pair=True)
        self.assertEqual(report['state'], 'committed-stage-retired')
        marker = self.setup.root/'pending.json'
        history = self.setup.support/'installer-history'
        publication_receipt = history/(str(uuid.uuid4())+'.json')
        original = publication.LEGACY_PUBLICATION.read(next(history.glob('*.json')))
        pending = {**original, 'state':'checking-startup'}
        for path, body in ((marker, {'kind':'unrecognised'}), (publication_receipt, pending)):
            with self.subTest(path=path.name):
                if path == marker:
                    maintenance.place_record(path, body)
                else:
                    publication.LEGACY_PUBLICATION.write(path, body)
                try:
                    before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
                    with (patch.object(finder, 'outcome', return_value=report),
                          patch.object(installer_finder, 'selected', return_value=True) as selected,
                          patch.object(installer_finder.subprocess, 'run') as open_app):
                        for action in ('check','update','open'):
                            result = finder.display(action, request.receipt, None)
                            self.assertEqual(result['state'], 'stopped')
                            self.assertIn('another operation may be in progress', result['detail'])
                            self.assertNotIn('action', result)
                            self.assertNotIn('token', result)
                        selected.assert_not_called()
                        open_app.assert_not_called()
                    self.authority.confirm.assert_not_called()
                    self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)
                finally:
                    path.unlink()
        with (patch.object(finder, 'outcome', return_value=report),
              patch.object(installer_finder, 'selected', return_value=False),
              patch.object(installer_finder.subprocess, 'run') as open_app):
            result = finder.display('open', request.receipt, None)
            self.assertEqual(result['state'], 'uncertain')
            self.assertNotIn('action', result)
            open_app.assert_not_called()

    def test_reopening_older_file_cannot_take_a_foreign_pending_update(self):
        request, delivery, incoming, _ = self.committed_fixture()
        foreign_previous = (None, *delivery.package[1:])
        foreign_request = replace(self.setup.request, previous=foreign_previous)
        with (patch.object(self.setup, 'request', foreign_request),
              patch.object(self.setup.old, 'old_hash', foreign_previous[1])):
            FIXTURES['EnrolledHistoryTests']._v2_history(self.setup, self.setup.reference, 'c'*64, pending=True)
        before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        with (patch.object(issuer, '_running_entry'),
              patch.object(release_preflight, 'installed_release', side_effect=AssertionError('live pair'))):
            direct = issuer._read_enrolled_outcome(request, delivery, self.volume, self.authority)
        self.assertEqual(direct['state'], 'foreign-recovery-hold')
        self.assertFalse(direct['stamped'])

        signed = self.signed_reopen(request, delivery, incoming)
        self.assertEqual(signed, direct)
        screen = installer_finder.stopped(request.receipt, signed)
        self.assertEqual(screen['state'], 'stopped')
        self.assertEqual(screen['title'], 'Another update needs attention')
        self.assertEqual(screen['detail'],
                         'This installer cannot continue while another zeroOS update needs attention. '
                         'Keep zeroOS closed. Your installation files were kept.')
        self.assertNotIn('action', screen)
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

    def test_busy_primary_lock_returns_signed_busy_without_key_app_or_write(self):
        delivery, prior_sha = self.delivery(self.setup.prior, keep=False)
        request = self.reopen_request(delivery, prior_sha, pending=True)
        incoming = delivery.checked_manifest(delivery.package)
        before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        primary = self.setup.support/'installation.lock'
        with issuer.lock_descriptions((primary,), create_missing=False):
            outcome = self.signed_reopen(request, delivery, incoming)
        self.authority.receipt_key.assert_not_called()
        self.verify_artifact.assert_not_called()
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)
        self.assertIsNotNone(outcome)
        self.assertEqual(outcome['state'], 'busy')
        self.assertEqual(outcome['transaction'], uuid.UUID(request.receipt[:-5]).hex)

    def test_receipt_replacement_at_first_reverse_write_preserves_recovery_frontier(self):
        import installer_apply
        captured = []
        init = cutover.EnrolledCutover.__init__
        def remember(engine, *args, **kwargs):
            init(engine, *args, **kwargs)
            captured.append(engine)
        with patch.object(cutover.EnrolledCutover, '__init__', remember):
            request, delivery, incoming, _ = self.committed_fixture(interrupt_at_app_swap=True)
        engine = captured[-1]
        driver = engine.driver
        record, plan = engine._read(driver.tx)
        engine._advance(record, 'rollback-started', 'interrupted')
        engine._advance(record, 'data-restored')
        persisted = [engine._path(driver.tx), engine.pending, engine.data/maintenance.MARKER]
        before = [p.read_bytes() for p in persisted]
        def slots():
            return [self.volume.identity_at(p) for move in driver.moves for p in (move.source, move.destination)]
        expected_slots = slots()
        path = driver.receipt
        original = path.read_bytes()
        files = set(path.parent.iterdir())
        records = driver.app_publication.records
        write = records.write
        replaced = []
        def substitute(p, body):
            if not replaced:
                other = path.with_suffix('.copy')
                other.write_bytes(original)
                other.chmod(0o600)
                other.replace(path)
                replaced.append(self.volume.identity_at(path))
            return write(p, body)
        with (patch.object(records, 'write', substitute), patch.object(driver, 'retire'),
              patch.object(driver, 'assert_quiet'), patch.object(engine, '_bound_checkpoint'),
              patch.object(engine, '_rollback_custody'), patch.object(installer_apply, '_verify_retained_originals')):
            with self.assertRaises(ValueError):
                engine._recover(record, plan, 'interrupted')
        self.assertEqual([path.read_bytes(), self.volume.identity_at(path)], [original, replaced[0]])
        self.assertEqual(slots(), expected_slots)
        self.assertEqual(set(path.parent.iterdir()), files)
        self.assertEqual([p.read_bytes() for p in persisted], before)
        self.assertEqual(engine._read(driver.tx)[0]['events'][-1], 'data-restored')
        with self.assertRaises(ValueError):
            engine.assert_normal_start_allowed()
        outcome = self.signed_reopen(request, delivery, incoming)
        self.assertEqual(outcome['state'], 'recovery-required')
        self.assertIn('This update needs recovery. Keep zeroOS closed.',
                      installer_apply.SignedUpdateFailure(path, outcome).explanation)

    def test_mid_swap_is_busy_then_requires_recovery_by_the_same_attempt(self):
        request, delivery, incoming, _ = self.committed_fixture(interrupt_at_app_swap=True)
        installed_apps = [(self.setup.applications/name).is_dir() for name in installation.APPS]
        self.assertEqual(sum(installed_apps), 1)
        tx = uuid.UUID(request.receipt[:-5]).hex
        journal = self.setup.root/'v2'/'maintenance-history'/(tx+'.json')
        self.assertEqual(maintenance.read_object(journal)['events'][-1], 'apps-swapping')
        before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)

        primary = self.setup.support/'installation.lock'
        with issuer.lock_descriptions((primary,), create_missing=False):
            busy = self.signed_reopen(request, delivery, incoming)
        self.assertEqual((busy['transaction'], busy['state']), (tx, 'busy'))
        self.authority.receipt_key.assert_not_called()
        self.verify_artifact.assert_not_called()
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

        interrupted = self.signed_reopen(request, delivery, incoming)
        self.assertEqual((interrupted['transaction'], interrupted['state']), (tx, 'recovery-required'))
        self.assertEqual(interrupted['events'][-1], 'apps-swapping')
        self.authority.receipt_key.assert_called_once_with(create=False)
        self.authority.confirm.assert_not_called()
        self.verify_artifact.assert_not_called()
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

    def brand_new_reopen(self):
        delivery, prior_sha = self.delivery(self.setup.prior, keep=False)
        request = SignedUpdateRequest('recover', str(uuid.uuid4())+'.json', delivery.package,
                                      (None, prior_sha, HELPER), schema=3)
        return request, delivery, delivery.checked_manifest(delivery.package)

    def test_fresh_enrolled_brand_new_attempt_reports_not_started_without_a_scope(self):
        request, delivery, incoming = self.brand_new_reopen()
        tx = uuid.UUID(request.receipt[:-5]).hex
        for empty_v2 in (False, True):
            with self.subTest(empty_v2=empty_v2):
                if empty_v2:
                    with installation.installation_lock(self.home, self.setup.account['uid']):
                        cutover.layout(self.setup.root, create=True)
                self.assertEqual((self.setup.root/'v2').exists(), empty_v2)
                before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
                outcome = self.signed_reopen(request, delivery, incoming)
                self.verify_artifact.assert_not_called()
                self.authority.confirm.assert_not_called()
                self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)
                expected = {'transaction':tx, 'state':'not-started', 'events':[],
                            'reason':None, 'warnings':[], 'stamped':False}
                self.assertEqual(outcome, expected)
                self.assertEqual(self.legacy_signed_settlement(request, incoming), expected)
                self.assertEqual(self.legacy_signed_settlement(request, incoming, enrolled=False), expected)
                self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

    def test_fresh_pending_receipt_without_v2_refuses_before_reading_the_key(self):
        request, delivery, incoming = self.brand_new_reopen()
        stage, target = self.home/'fresh-stage', self.home/'fresh-target'
        stage.mkdir(mode=0o700)
        target.mkdir(mode=0o700)
        moves = []
        for step in publication.STEPS[2:]:
            item = stage/step
            if step == 'publish-inventory':
                item.write_bytes(b'pending Fresh inventory fixture')
            else:
                item.mkdir(mode=0o700)
            moves.append(publication.Move(step, item, target/step))
        pending = self.setup.history/(str(uuid.uuid4())+'.json')
        with installation.installation_lock(self.home, self.setup.account['uid']):
            publication.begin(pending, moves, anchors=['interrupted Fresh preparation fixture'])
        self.assertEqual(publication.report(pending)['state'], 'prepared')
        self.assertFalse((self.setup.root/'v2').exists())
        before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        with patch.object(issuer, '_running_entry'):
            with self.assertRaisesRegex(ValueError, 'installation was interrupted'):
                issuer._read_enrolled_outcome(request, delivery, self.volume, self.authority)
        self.assertIsNone(self.signed_reopen(request, delivery, incoming))
        self.authority.receipt_key.assert_not_called()
        self.verify_artifact.assert_not_called()
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

    def test_no_scope_and_own_orphan_artifact_never_reports_not_started(self):
        request, delivery, incoming = self.brand_new_reopen()
        stage = installation.staging_slots(self.setup.support, self.setup.applications,
                                            incoming['releaseID'], request.receipt[:-5])['controller'].parent
        stage.mkdir(mode=0o700)
        for orphan in ('stage','publication'):
            with self.subTest(orphan=orphan):
                if orphan == 'publication':
                    stage.rmdir()
                    with installation.installation_lock(self.home, self.setup.account['uid']):
                        stores = cutover.layout(self.setup.root, create=True)
                        maintenance.place_record(stores/'publications'/request.receipt, {'orphan':'fixture'})
                before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
                outcome = self.signed_reopen(request, delivery, incoming)
                self.assertTrue(outcome is None or 'recovery' in outcome['state'], outcome)
                self.verify_artifact.assert_not_called()
                self.authority.confirm.assert_not_called()
                self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

    def test_exact_scope_without_journal_is_signed_abandoned_preparation(self):
        delivery, prior_sha = self.delivery(self.setup.prior, keep=False)
        request = SignedUpdateRequest('recover', str(uuid.uuid4())+'.json', delivery.package,
                                      (None, prior_sha, HELPER), schema=3)
        incoming = delivery.checked_manifest(delivery.package)
        selected = issuer._ordinary_selected(self.setup.old.old_slots['runtime'])
        scope = {'data':selected['root'], 'config':selected['configurationDirectory'], 'zvid':[False, None]}
        with installation.installation_lock(self.home, self.setup.account['uid']):
            stores = cutover.layout(self.setup.root, create=True)
            scope_key = cutover.derived_key(b'k'*32, self.volume, self.setup.root, self.setup.reference, 'scope')
            issuer._authenticated_context(stores, request, scope_key, scope)
        tx = uuid.UUID(request.receipt[:-5]).hex
        self.assertEqual([path.name for path in (stores/'maintenance-history').iterdir()], [tx+'.scope'])
        self.assertEqual(list((stores/'publications').iterdir()), [])
        before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        outcome = self.signed_reopen(request, delivery, incoming)
        self.assertEqual(outcome, {'transaction':tx, 'state':'not-started', 'events':[],
                                  'reason':'preparation', 'warnings':[], 'stamped':False})
        self.authority.receipt_key.assert_called_once_with(create=False)
        self.assertEqual(self.legacy_signed_settlement(request, incoming), outcome)
        self.verify_artifact.assert_not_called()
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

    def test_preexisting_fresh_fence_holds_reopen_before_reading_the_update_key(self):
        delivery, prior_sha = self.delivery(self.setup.prior, keep=False)
        request = self.reopen_request(delivery, prior_sha, pending=True)
        (self.setup.support/installer_fresh.FRESH_ATTEMPT).write_bytes(b'{}')
        with patch.object(issuer, '_running_entry'):
            with self.assertRaisesRegex(issuer.CutoverRefusal, 'unfinished installation'):
                issuer._read_enrolled_outcome(request, delivery, self.volume, self.authority)
        self.authority.receipt_key.assert_not_called()

    def test_live_schema_three_recovery_refuses_without_the_signed_mutation_owner(self):
        from installer_cutover import signed_update_request_bytes

        delivery, prior_sha = self.delivery(self.setup.prior, keep=False)
        request = self.reopen_request(delivery, prior_sha, pending=True)
        input_stream = SimpleNamespace(buffer=BytesIO(signed_update_request_bytes(request)))
        before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        with (patch.object(sys, 'stdin', input_stream), patch.object(sys, 'stderr', StringIO()),
              patch.object(issuer, 'MacAuthority', side_effect=AssertionError('mutation owner'))):
            self.assertEqual(issuer.main(['--installed-cutover'], enrolled_delivery=delivery), 1)
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

    def committed_fixture(self, *, prior=None, release_id='next-fixture', build='125',
                          write_stamp=True, wrong_binding=False, wrong_plan=False, interrupt_at_app_swap=False):
        prior = self.setup.prior if prior is None else prior
        incoming, slots, prepared = self.setup.release(release_id, build)
        delivery, prior_sha = self.delivery(prior, keep=False, target=incoming)
        previous = delivery.start(prior_sha).previous
        receipt = installer_finder.receipt_for(delivery.package, previous, 0)
        request = SignedUpdateRequest('recover', receipt, delivery.package, previous, schema=3)
        prior_runtime = installation.targets(self.setup.applications, self.home, prior['releaseID'])['runtime']
        selected = issuer._ordinary_selected(prior_runtime)
        scope = {'data':selected['root'], 'config':selected['configurationDirectory'], 'zvid':[False, None]}
        key = b'k'*32
        with installation.installation_lock(self.home, self.setup.account['uid']):
            driver = issuer.InstalledDriver(request, self.home, self.setup.applications, incoming, prior,
                                            scope, self.authority, key, expected_signing=EXPECTED_LINE)
            stores = cutover.layout(self.setup.root, create=True)
            scope_key = cutover.derived_key(key, self.volume, self.setup.root, self.setup.reference, 'scope')
            issuer._authenticated_context(stores, request, scope_key, scope)
            driver.use_enrolled_records(key, self.volume, self.setup.reference)
            driver.retained.mkdir(mode=0o700, parents=True)
            driver.staged['runtime'].parent.mkdir(mode=0o700)
            for role, staged in prepared.items():
                staged.rename(driver.staged[role])
            (driver.staged['runtime']/'.zeroos-runtime/launcher.lock').touch(mode=0o600)
            engine = cutover.EnrolledCutover(driver, key, self.volume, self.setup.reference)
            anchors = driver.anchors
            if wrong_binding:
                anchors = [['e'*64, anchors[0][1]], *anchors[1:]]
            previous = 'f'*64 if wrong_plan else driver.old_hash
            plan = maintenance.Plan(driver.tx, previous, driver.new_hash, *[n*64 for n in '123456'], 0)
            stamp = {'transaction':plan.transaction, 'release':incoming['releaseID'], 'token':'9'*64}
            events = list(maintenance.FORWARD)
            if interrupt_at_app_swap:
                events = events[:events.index('apps-swapping')+1]
            record = {'schema':2, 'approval':'7'*64, 'root':engine._root_identity(),
                      'scope':engine._directory_scope(), 'plan':plan.__dict__,
                      'events':events, 'reason':None if interrupt_at_app_swap else 'handoff', 'checkpoint':'3'*64,
                      'stamp':maintenance.digest(maintenance.canonical(stamp)), 'warnings':[]}
            record['binding'] = maintenance.digest(maintenance.canonical(
                [record['plan'], record['root'], record['approval'], record['stamp']]))
            record['mac'] = engine._journal_mac(record)
            # These real moves and receipt MACs use disposable apps. The approved
            # plan and frontiers are a fixture, without launching either app.
            records = driver.app_publication.records
            options = {'anchors':anchors, 'records':records}
            if interrupt_at_app_swap:
                maintenance.place_record(engine._path(driver.tx), record)
                maintenance.place_record(engine.pending, engine._marker(record))
                maintenance.place_record(engine.data/maintenance.MARKER, engine._marker(record))
                publication.begin(driver.receipt, driver.moves, **options)
                rename = records.rename

                def stop_after_first_rename(*args):
                    rename(*args)
                    raise InterruptedError('Fixture stopped after the first publish rename.')

                with patch.object(records, 'rename', side_effect=stop_after_first_rename):
                    with self.assertRaises(InterruptedError):
                        publication.publish_closed(driver.receipt, driver.moves, **options)
            else:
                publication.begin(driver.receipt, driver.moves, **options)
                publication.publish_closed(driver.receipt, driver.moves, **options)
                publication.commit_checked(driver.receipt, driver.moves, **options)
                maintenance.place_record(engine._path(driver.tx), record)
                if write_stamp:
                    maintenance.place_record(engine._stamp_path(plan), stamp)
        if not interrupt_at_app_swap:
            self.setup.shipped.frontend['helper'] = slots['runtime']/'assets/helper'

        self.committed_engine = engine
        return request, delivery, incoming, engine._stamp_path(plan)

    def _prepared_rollback(self, *, moved):
        engines, originals = [], []
        initialize, begin = cutover.EnrolledCutover.__init__, publication.begin
        def remember(engine, *args, **kwargs):
            initialize(engine, *args, **kwargs)
            engines.append(engine)
        def record(path, *args, **kwargs):
            begin(path, *args, **kwargs)
            originals.append(path.read_bytes())
        with ExitStack() as stack:
            stack.enter_context(patch.object(cutover.EnrolledCutover, '__init__', remember))
            stack.enter_context(patch.object(publication, 'begin', record))
            if not moved:
                stack.enter_context(patch.object(publication, 'publish_closed', side_effect=InterruptedError))
            request, delivery, incoming, _ = self.committed_fixture(interrupt_at_app_swap=True)
        engine = engines[-1]
        if moved:
            engine.driver.receipt.write_bytes(originals[-1])
        row, plan = engine._read(engine.driver.tx)
        engine._advance(row, 'rollback-started', 'interrupted')
        engine._advance(row, 'data-restored')
        return engine, row, plan, request, delivery, incoming

    def test_restored_prepared_receipt_cannot_certify_a_displaced_pair(self):
        engine, row, plan, request, delivery, incoming = self._prepared_rollback(moved=True)
        driver = engine.driver
        def identities():
            return [self.volume.identity_at(m.source) if m.source.exists() else None for m in driver.moves]
        markers = (engine.pending,engine.data/maintenance.MARKER)
        marker_bytes = [p.read_bytes() for p in markers]
        before = (driver.receipt.read_bytes(), self.volume.identity_at(driver.receipt), identities())
        with (patch.object(driver, 'retire'), patch.object(driver, 'assert_quiet'),
              patch.object(engine, '_bound_checkpoint'), patch.object(engine, '_rollback_custody'),
              patch('installer_apply._verify_retained_originals')):
            with self.assertRaises((ValueError, OSError)):
                engine._recover(row, plan, 'interrupted')
        self.assertEqual(engine._read(driver.tx)[0]['events'][-1], 'data-restored')
        self.assertEqual((driver.receipt.read_bytes(), self.volume.identity_at(driver.receipt), identities()), before)
        self.assertEqual([p.read_bytes() for p in markers],marker_bytes)
        with self.assertRaises(ValueError):
            engine.assert_normal_start_allowed()
        outcome = self.signed_reopen(request, delivery, incoming)
        self.assertEqual(outcome['state'], 'recovery-required')
        self.assertIn('This update needs recovery. Keep zeroOS closed.',
                      issuer.installer_apply.SignedUpdateFailure(driver.receipt, outcome).explanation)

    def test_foreign_pending_false_frontier_cannot_be_recovered_or_updated_over(self):
        engines = []
        initialize = cutover.EnrolledCutover.__init__
        def remember(engine, *args, **kwargs):
            initialize(engine, *args, **kwargs)
            engines.append(engine)
        with patch.object(cutover.EnrolledCutover, '__init__', remember):
            request, delivery, incoming, _ = self.committed_fixture()
            own_engine = engines[-1]
            foreign_previous = (None, *delivery.package[1:])
            foreign_request = replace(self.setup.request, previous=foreign_previous)
            with (patch.object(self.setup, 'request', foreign_request),
                  patch.object(self.setup.old, 'old_hash', foreign_previous[1])):
                path, row = FIXTURES['EnrolledHistoryTests']._v2_history(
                    self.setup, self.setup.reference, 'c'*64, pending=True)
        engine = engines[-1]
        row.update(events=list(maintenance.FORWARD[:maintenance.FORWARD.index('apps-swapping')+1]) +
                   ['rollback-started', 'data-restored', 'apps-restored'], reason='interrupted', checkpoint='3'*64)
        row['mac'] = engine._journal_mac(row)
        maintenance.replace_record(path, row)
        engine._read(path.stem)
        for marker in (engine.pending,engine.data/maintenance.MARKER):
            maintenance.place_record(marker,engine._marker(row))
        before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        with self.assertRaises(maintenance.CutoverRefusal):
            engine.assert_normal_start_allowed()
        own_plan = own_engine._read(own_engine.driver.tx)[1]
        with (issuer.lock_descriptions((self.setup.support/'installation.lock',),create_missing=False) as held,
              patch.object(own_engine.driver,'held',held)):
            with self.assertRaisesRegex(maintenance.CutoverRefusal,'Another or unknown cutover'):
                own_engine.recover(own_engine.driver.tx)
            with self.assertRaises(maintenance.CutoverRefusal):
                own_engine.run(own_plan,None,None)
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup),before)
        result = self.signed_reopen(request, delivery, incoming)
        self.assertEqual(result['state'], 'foreign-recovery-hold')
        self.assertFalse(result['stamped'])
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

    def test_wrong_but_present_controller_does_not_certify_the_previous_pair(self):
        engine, row, plan, _, _, _ = self._prepared_rollback(moved=True)
        driver = engine.driver
        displaced = next(m.source for m in driver.moves if m.step == 'retain-controller')
        displaced.mkdir()
        (displaced / 'wrong-app').write_text('fixture')
        with (patch.object(driver, 'assert_quiet'), patch.object(driver, 'retire'),
              patch.object(engine, '_bound_checkpoint'), patch.object(engine, '_rollback_custody'),
              patch.object(driver, 'verify_previous',
              side_effect=AssertionError('attempted mutating health check'))):
            with self.assertRaises((ValueError, OSError)):
                engine._recover(row, plan, 'interrupted')
        self.assertEqual(engine._read(driver.tx)[0]['events'][-1], 'data-restored')
        self.assertEqual((displaced / 'wrong-app').read_text(), 'fixture')

    def test_existing_false_reverse_frontiers_refuse_before_acting(self):
        engine, row, plan, _, _, _ = self._prepared_rollback(moved=True)
        driver = engine.driver
        for stage in ('apps-restored', 'old-verified', 'rolled-back'):
            with self.subTest(stage=stage):
                engine._advance(row, stage)
                paths = (engine._path(driver.tx), driver.receipt, engine.pending, engine.data/maintenance.MARKER)
                apps = (driver.slots['controller'],driver.slots['viewer'])
                def app_ids():
                    return [self.volume.identity_at(p) if p.exists() else None for p in apps]
                original_apps = app_ids()
                before = [(p.read_bytes(), self.volume.identity_at(p)) for p in paths]
                with (patch.object(driver, 'verify_previous', side_effect=AssertionError('mutating health check')),
                      patch.object(engine, '_check_previous_start', side_effect=AssertionError('service start')),
                      patch.object(engine, '_clear', side_effect=AssertionError('marker clear'))):
                    with self.assertRaises((ValueError, OSError)):
                        engine._recover(row, plan, 'interrupted')
                self.assertEqual(app_ids(),original_apps)
                self.assertEqual([(p.read_bytes(), self.volume.identity_at(p)) for p in paths], before)

    def test_genuine_prepared_receipt_can_reverse_and_verify(self):
        engine, row, plan, _, _, _ = self._prepared_rollback(moved=False)
        driver = engine.driver
        with (patch.object(driver, 'assert_quiet'), patch.object(driver, 'retire'),
              patch.object(engine, '_bound_checkpoint'), patch.object(engine, '_rollback_custody'),
              patch.object(engine, '_check_previous_start', return_value=()),
              patch('installer_apply._verify_retained_originals', side_effect=lambda *args: driver._assert_pair(driver.prior)),
              patch('installer_startup.check_release'), patch.object(driver, 'facts', return_value=plan.facts), patch.object(driver, 'witness', return_value=plan.witness)):
            engine._recover(row, plan, 'interrupted')
        self.assertEqual(engine._read(driver.tx)[0]['events'][-1], 'rolled-back')
        self.assertFalse(engine.pending.exists() or (engine.data/maintenance.MARKER).exists())

    def interrupted_settlement(self, request, incoming, *, rollback):
        request = replace(request, action='update')
        selected = issuer._ordinary_selected(self.setup.old.old_slots['runtime'])
        scope = {'data':selected['root'], 'config':selected['configurationDirectory'], 'zvid':[False, None]}
        key = b'k'*32
        paths = issuer.installation_lock_paths(self.setup.support, Path(scope['config']), Path(scope['data']))
        with issuer.lock_descriptions(paths, create_missing=False) as held, ExitStack() as stack:
            driver = issuer.InstalledDriver(request, self.home, self.setup.applications, incoming, self.setup.prior,
                                            scope, self.authority, key, expected_signing=EXPECTED_LINE)
            driver.held = held
            stores = cutover.layout(self.setup.root, create=True)
            scope_key = cutover.derived_key(key, self.volume, self.setup.root, self.setup.reference, 'scope')
            issuer._authenticated_context(stores, request, scope_key, scope)
            driver.use_enrolled_records(key, self.volume, self.setup.reference)
            engine = cutover.EnrolledCutover(driver, key, self.volume, self.setup.reference)
            plan = maintenance.Plan(driver.tx, driver.old_hash, driver.new_hash, *[n*64 for n in '123456'], 0)
            self.authority.confirm.return_value = '7'*64
            stack.enter_context(patch.object(driver, 'verify_offer'))
            stack.enter_context(patch.object(driver, 'stop'))
            stack.enter_context(patch.object(driver, 'assert_quiet', return_value=True))
            stack.enter_context(patch.object(driver, 'witness', return_value=plan.witness))
            stack.enter_context(patch.object(driver, 'retire', return_value=True))
            stack.enter_context(patch.object(driver, 'check_previous_start', return_value=()))
            stack.enter_context(patch.object(driver, 'verify_previous',
                                             side_effect=lambda _: driver._assert_pair(self.setup.prior)))
            early_failure = None if rollback else OSError('Disposable attempt interrupted before checkpoint')
            stack.enter_context(patch.object(driver, 'check_space', return_value=None, side_effect=early_failure))
            with patch.object(engine, '_select', side_effect=OSError('Interrupted before publishing apps')) as publish:
                result = engine.run(plan, None, self.authority)
                if rollback:
                    publish.assert_called_once_with(plan.previous, plan.target)
                else:
                    publish.assert_not_called()
        self.authority.reset_mock()
        return result

    def legacy_signed_settlement(self, request, incoming, *, enrolled=True):
        old_request = replace(request, schema=2, previous=(self.home/'legacy-package', *request.previous[1:]))
        volume = self.volume if enrolled else None
        return issuer._read_settlement(
            old_request, self.home, self.setup.applications, incoming, self.setup.prior, self.authority, volume)

    def signed_settlements(self, request, delivery, incoming):
        baseline = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)

        def observe(read):
            try:
                return read()
            except (OSError, ValueError) as error:
                return {'state':'refused', 'fixtureError':str(error)}

        with patch.object(issuer, '_running_entry'):
            public = observe(lambda: issuer._read_enrolled_outcome(request, delivery, self.volume, self.authority))
        verify = release_preflight.installed_release
        # The enrolled legacy reducer receives already-admitted releases. Its
        # fixture pair is official, so inject the independent line at the existing
        # platform-preflight boundary without replacing verification or any record read.
        def verify_fixture(home, applications, *, trusted, expected_signing=EXPECTED_LINE):
            return verify(home, applications, trusted=trusted, expected_signing=expected_signing)

        with patch.object(release_preflight, 'installed_release', side_effect=verify_fixture):
            signed = observe(lambda: self.legacy_signed_settlement(request, incoming))
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), baseline)
        self.authority.confirm.assert_not_called()
        return public, signed

    def assert_not_settled(self, results):
        for reader, result in zip(('public','enrolled signed'), results):
            with self.subTest(reader=reader):
                self.assertIn(result['state'], ('refused','recovery-required','committed-recovery-required'), result)

    def test_current_bound_commit_agrees_with_enrolled_signed_settlement(self):
        request, delivery, incoming, _ = self.committed_fixture()
        public, signed = self.signed_settlements(request, delivery, incoming)
        self.assertEqual(public, signed)
        self.assertEqual((signed['state'], signed['reason'], signed['stamped']),
                         ('committed-stage-retired', 'handoff', True))

    def test_completed_rollback_agrees_with_enrolled_signed_settlement(self):
        request, delivery, incoming = self.brand_new_reopen()
        settled = self.interrupted_settlement(request, incoming, rollback=True)
        self.assertEqual((settled['state'], settled['reason'], settled['stamped']), ('rolled-back', 'publication', False))
        self.assertEqual(self.signed_settlements(request, delivery, incoming), (settled, settled))

    def test_aborted_attempt_agrees_with_enrolled_signed_settlement(self):
        request, delivery, incoming = self.brand_new_reopen()
        settled = self.interrupted_settlement(request, incoming, rollback=False)
        self.assertEqual((settled['state'], settled['reason'], settled['stamped']), ('aborted', 'space', False))
        self.assertEqual(self.signed_settlements(request, delivery, incoming), (settled, settled))

    def test_missing_and_corrupt_durable_stamp_hold_in_both_readers(self):
        request, delivery, incoming, stamp = self.committed_fixture(write_stamp=False)
        for corrupt in (False, True):
            with self.subTest(corrupt=corrupt):
                if corrupt:
                    maintenance.place_record(stamp, {'corrupt':'fixture stamp'})
                self.assert_not_settled(self.signed_settlements(request, delivery, incoming))

    def test_validly_maced_commit_with_wrong_attempt_binding_holds_in_both_readers(self):
        request, delivery, incoming, _ = self.committed_fixture(wrong_binding=True)
        self.assert_not_settled(self.signed_settlements(request, delivery, incoming))

    def test_authentic_journal_with_different_plan_predecessor_holds_in_both_readers(self):
        request, delivery, incoming, _ = self.committed_fixture(wrong_plan=True)
        self.assert_not_settled(self.signed_settlements(request, delivery, incoming))

    def test_chained_commit_reopens_older_build_as_historical_and_refuses_its_open_token(self):
        older, delivery, older_manifest, _ = self.committed_fixture()
        finder = installer_finder.FinderAttempt(self.home, self.setup.applications, delivery.package,
                                                older.previous, older_manifest, self.setup.prior)

        def selected(home, applications, manifest):
            result, _, _ = release_preflight.installed_release(home, applications, trusted=manifest,
                                                              expected_signing=EXPECTED_LINE)
            return result['status'] == 'PASS' and result['releaseID'] == manifest['releaseID']

        def current_outcome(receipt):
            self.assertEqual(receipt, older.receipt)
            return self.signed_reopen(older, delivery, older_manifest, verify_live_pair=True)

        with (patch.object(finder, 'outcome', side_effect=current_outcome),
              patch.object(installer_finder, 'selected', side_effect=selected)):
            offered = finder.display('check', None, None)
        self.assertEqual((offered['state'], offered['action'], offered['token']),
                         ('installed', 'open', older.receipt))

        _, _, latest, _ = self.committed_fixture(prior=older_manifest, release_id='later-fixture', build='126')
        latest_slots = installation.targets(self.setup.applications, self.home, latest['releaseID'])
        self.assertTrue(latest_slots['runtime'].is_dir())
        self.assertFalse((self.setup.root/'retention'/'used-releases').exists())
        self.assertTrue(selected(self.home, self.setup.applications, latest))
        older_slots = installation.targets(self.setup.applications, self.home, older_manifest['releaseID'])
        # Simulate payload retirement while preserving the original receipt parents.
        older_slots['runtime'].rename(self.home/'retired-older-runtime')
        older_slots['inventory'].rename(self.home/'retired-older-inventory')
        baseline = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        self.verify_artifact.reset_mock()
        reports = []

        def historical_outcome(receipt):
            self.assertEqual(receipt, older.receipt)
            observed = self.signed_reopen(older, delivery, older_manifest)
            reports.append(observed)
            return observed

        with (patch.object(finder, 'outcome', side_effect=historical_outcome),
              patch.object(installer_finder, 'selected', side_effect=AssertionError('live older pair')),
              patch.object(installer_finder.subprocess, 'run', side_effect=AssertionError('stale Open launch'))):
            reopened = finder.display('open', offered['token'], None)
        self.assertEqual(len(reports), 1)
        self.assertEqual((reports[0]['state'], reports[0]['stamped']), ('historical', True))
        self.assertEqual(reopened['title'], 'A later update is installed')
        self.assertEqual(reopened['state'], 'stopped')
        self.assertNotIn('action', reopened)
        self.assertNotIn('token', reopened)
        self.verify_artifact.assert_not_called()
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), baseline)

    def test_check_holds_on_foreign_unverifiable_publication_before_live_app_preflight(self):
        prior_request, _, active, _ = self.committed_fixture(release_id='canonical-active', build='124')
        body = self.setup.root/'v2'/'publications'/prior_request.receipt
        body.write_bytes(b'foreign publication without authentic bytes')
        delivery, prior_sha = self.delivery(active, keep=False)
        self.verify_artifact.reset_mock()
        before = FIXTURES['EnrolledHistoryTests'].snapshot(self.setup)
        result = self.check(delivery, prior_sha)
        with self.subTest(check='plan'):
            self.assertEqual(result['status'], 'blocked', result)
            self.assertIn('MAINTENANCE_HISTORY_UNAVAILABLE', result['blockers'])
        with self.subTest(check='before app preflight'):
            self.verify_artifact.assert_not_called()
        self.authority.confirm.assert_not_called()
        self.assertEqual(FIXTURES['EnrolledHistoryTests'].snapshot(self.setup), before)

    def test_signed_history_resolver_pins_the_request_before_reading_any_start(self):
        fixture, _ = self.delivery(self.setup.prior, keep=False)
        mismatched = SignedUpdateRequest('review-enrolled-history', self.receipt,
            (fixture.package[0], 'e'*64, fixture.package[2]), self.previous, schema=3)
        with patch('installer_starting_release.read_start') as load:
            with self.assertRaises(issuer.CutoverRefusal):
                issuer._resolve_enrolled_history(mismatched, delivery=fixture)
            load.assert_not_called()

    def test_signed_history_resolution_refuses_different_previous_helper(self):
        fixture, prior_sha = self.delivery(self.setup.prior, keep=False)
        request = SignedUpdateRequest('review-enrolled-history', self.receipt, fixture.package,
                                      (None, prior_sha, 'b'*64+':'+'c'*40), schema=3)
        with self.assertRaises(issuer.CutoverRefusal):
            issuer._resolve_enrolled_history(request, delivery=fixture)
        self.verify_helper.assert_not_called()


class ReopenOrderingTests(unittest.TestCase):
    def settlement(self):
        driver = Mock(tx='1'*32, old_hash='1'*64, new_hash='2'*64)
        driver.app_publication.report.return_value = {'state': 'committed'}
        engine = Mock(driver=driver)
        engine._read.return_value = ({'events': ['committed']},
                                     SimpleNamespace(previous=driver.old_hash, target=driver.new_hash))
        engine.report.return_value = {'state':'committed', 'reason':'handoff', 'stamped':True}
        return engine

    def test_foreign_pending_blocks_before_own_journal_or_live_pair(self):
        engine = self.settlement()
        with patch.object(issuer, '_pending_enrolled_attempt', return_value='2'*32):
            with self.assertRaisesRegex(issuer.CutoverRefusal, 'first claim'):
                issuer._classify_enrolled_attempt(engine, None, None, SCOPE)
        engine._read.assert_not_called()
        engine.driver.verify_candidate.assert_not_called()

    def test_pending_same_scope_requires_recovery_before_app_pair_validation(self):
        engine = self.settlement()
        with patch.object(issuer, '_pending_enrolled_attempt', return_value=engine.driver.tx):
            result = issuer._classify_enrolled_attempt(engine, None, None, SCOPE)
        self.assertEqual(result['state'], 'recovery-required')
        engine.driver.verify_candidate.assert_not_called()

    def test_historical_commit_cannot_use_current_open_path(self):
        engine = self.settlement()
        with (patch.object(issuer, '_pending_enrolled_attempt', return_value=None),
              patch.object(issuer, '_current_enrolled_publication', return_value={'state':'committed'}),
              patch.object(issuer, '_enrolled_commit_settled', return_value=True),
              patch('installer_enrollment.enrolled_history_tip', return_value='3'*64)):
            out = issuer._classify_enrolled_attempt(engine, None, None, SCOPE)
        self.assertEqual(out['state'], 'historical')
        engine.driver.verify_candidate.assert_not_called()

    def test_current_commit_checks_live_pair_each_time(self):
        engine = self.settlement()
        with (patch.object(issuer, '_pending_enrolled_attempt', return_value=None),
              patch.object(issuer, '_current_enrolled_publication', return_value={'state':'committed'}),
              patch.object(issuer, '_enrolled_commit_settled', return_value=True),
              patch('installer_enrollment.enrolled_history_tip', return_value=engine.driver.new_hash)):
            for _ in range(2):
                out = issuer._classify_enrolled_attempt(engine, None, None, SCOPE)
                self.assertEqual(out['state'], 'committed-stage-retired')
        self.assertEqual(engine.driver.verify_candidate.call_count, 2)


if __name__ == '__main__':
    unittest.main()
