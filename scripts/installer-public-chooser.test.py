"""Public installer branch selection, with no filesystem or runtime owners invoked."""

from dataclasses import replace
import os
from pathlib import Path
import stat
import tempfile
import types
import unittest
from unittest.mock import call, patch

from installer_public_chooser import AppPair, AppsOwner, CheckResult, InstallFence, InstallerObservations, choose_check


EMPTY = InstallerObservations(
    delivery_verified=True, platform_supported=True, finder_busy=False,
    install_fence=InstallFence.ABSENT, pending_recovery=False,
    applications_path='/Applications', destination_writable=True, app_pair=AppPair.ABSENT, apps_owner=None,
    has_installation_record=False, has_local_workspace=False, has_runtime_or_history=False,
    ports_free=True,
)
INSTALLED = replace(EMPTY, app_pair=AppPair.PRESENT, apps_owner=AppsOwner.THIS_LOGIN,
                    has_installation_record=True,
                    has_local_workspace=True, has_runtime_or_history=True)


class PublicChooserTests(unittest.TestCase):
    def test_clean_verified_mac_selects_the_install_check(self):
        self.assertIs(choose_check(EMPTY), CheckResult.CHECK_INSTALL)

    def test_verified_app_presence_and_record_select_the_update_check(self):
        self.assertIs(choose_check(INSTALLED), CheckResult.CHECK_UPDATE)

    def test_unverified_delivery_precedes_all_other_observations(self):
        for verification in (False, None):
            with self.subTest(verification=verification):
                observed = replace(EMPTY, delivery_verified=verification, finder_busy=True, pending_recovery=True)
                self.assertIs(choose_check(observed), CheckResult.DELIVERY_UNVERIFIED)

    def test_unsupported_platform_and_busy_worker_refuse(self):
        self.assertIs(choose_check(replace(EMPTY, platform_supported=False)), CheckResult.PLATFORM_UNSUPPORTED)
        self.assertIs(choose_check(replace(EMPTY, finder_busy=True)), CheckResult.FINDER_BUSY)

    def test_interrupted_update_is_recovery_even_with_zero_or_one_app(self):
        for pair in AppPair:
            with self.subTest(pair=pair):
                observed = replace(EMPTY, app_pair=pair, pending_recovery=True)
                self.assertIs(choose_check(observed), CheckResult.RECOVERY_REQUIRED)

    def test_partial_installation_has_no_fresh_fallback(self):
        observed = replace(EMPTY, app_pair=AppPair.PARTIAL, apps_owner=AppsOwner.THIS_LOGIN)
        self.assertIs(choose_check(observed), CheckResult.PARTIAL_INSTALL)

    def test_unverified_install_fence_stays_fenced(self):
        observed = replace(EMPTY, install_fence=InstallFence.UNVERIFIED)
        self.assertIs(choose_check(observed), CheckResult.FENCED)

    def test_pending_recovery_does_not_override_an_unverified_fence(self):
        observed = replace(EMPTY, install_fence=InstallFence.UNVERIFIED, pending_recovery=True)
        self.assertIs(choose_check(observed), CheckResult.FENCED)

    def test_matching_fence_uses_its_own_publication_and_record(self):
        states = {
            InstallFence.NO_PUBLICATION: CheckResult.SETUP_INTERRUPTED,
            InstallFence.REVERSED: CheckResult.SETUP_INTERRUPTED,
            InstallFence.PENDING: CheckResult.RECOVERY_REQUIRED,
            InstallFence.COMMITTED_WITHOUT_RECORD: CheckResult.INSTALL_RECORD_MISSING,
            InstallFence.COMMITTED_WITH_RECORD: CheckResult.INSTALL_FENCE_REMAINS,
        }
        for fence, expected in states.items():
            for base in (EMPTY, INSTALLED):
                with self.subTest(fence=fence, pair=base.app_pair):
                    self.assertIs(choose_check(replace(base, install_fence=fence)), expected)

    def test_known_pending_recovery_overrides_matching_interrupted_setup(self):
        observed = replace(EMPTY, install_fence=InstallFence.NO_PUBLICATION, pending_recovery=True)
        self.assertIs(choose_check(observed), CheckResult.RECOVERY_REQUIRED)

    def test_home_applications_cannot_be_used_for_either_branch(self):
        for base in (EMPTY, INSTALLED):
            with self.subTest(pair=base.app_pair):
                observed = replace(base, applications_path='/Users/synthetic/Applications')
                self.assertIs(choose_check(observed), CheckResult.DESTINATION_UNSUPPORTED)

    def test_destination_requires_a_plain_string(self):
        class PathAlias(str):
            pass

        observed = replace(EMPTY, applications_path=PathAlias('/Applications'))
        self.assertIs(choose_check(observed), CheckResult.DESTINATION_UNSUPPORTED)

    def test_unwritable_destination_refuses_before_either_branch(self):
        for base in (EMPTY, INSTALLED):
            with self.subTest(pair=base.app_pair):
                self.assertIs(choose_check(replace(base, destination_writable=False)),
                              CheckResult.DESTINATION_NOT_WRITABLE)

    def test_both_apps_without_this_logins_record_do_not_offer_install(self):
        for workspace in (False, True, None, 1):
            with self.subTest(workspace=workspace):
                observed = replace(INSTALLED, has_installation_record=False, has_local_workspace=workspace)
                self.assertIs(choose_check(observed), CheckResult.ENROLLMENT_MISSING)

    def test_other_login_precedes_seal_workspace_and_writability(self):
        for pair in (AppPair.PRESENT, AppPair.PARTIAL):
            for seal in (False, True, None):
                for workspace in (False, True, None):
                    for writable in (False, True, None):
                        with self.subTest(pair=pair, seal=seal, workspace=workspace, writable=writable):
                            observed = replace(INSTALLED, app_pair=pair, apps_owner=AppsOwner.OTHER_LOGIN,
                                               has_installation_record=seal, has_local_workspace=workspace,
                                               destination_writable=writable)
                            self.assertIs(choose_check(observed), CheckResult.ANOTHER_LOGIN)

    def test_unrecognised_app_owner_cannot_establish_another_login(self):
        for pair in (AppPair.PRESENT, AppPair.PARTIAL):
            with self.subTest(pair=pair):
                observed = replace(INSTALLED, app_pair=pair, apps_owner=AppsOwner.UNRECOGNISED)
                self.assertIs(choose_check(observed), CheckResult.ENROLLMENT_MISSING)

    def test_missing_or_malformed_owner_observation_refuses(self):
        for pair in (AppPair.PRESENT, AppPair.PARTIAL):
            for owner in (None, 'this-login', True):
                with self.subTest(pair=pair, owner=owner):
                    observed = replace(INSTALLED, app_pair=pair, apps_owner=owner)
                    self.assertIs(choose_check(observed), CheckResult.INSPECTION_UNAVAILABLE)

    def test_malformed_app_pair_cannot_establish_another_login(self):
        class AlwaysEqual:
            def __eq__(self, other):
                return True

        observed = replace(INSTALLED, app_pair=AlwaysEqual(), apps_owner=AppsOwner.OTHER_LOGIN)
        self.assertIs(choose_check(observed), CheckResult.INSPECTION_UNAVAILABLE)

    def test_app_owner_is_ignored_when_no_apps_exist(self):
        for owner in (None, *AppsOwner):
            with self.subTest(owner=owner):
                self.assertIs(choose_check(replace(EMPTY, apps_owner=owner)), CheckResult.CHECK_INSTALL)

    def test_fence_and_recovery_precede_owner_observation(self):
        observed = replace(INSTALLED, apps_owner=AppsOwner.OTHER_LOGIN)
        for fence in InstallFence:
            with self.subTest(fence=fence):
                expected = CheckResult.FENCED if fence is InstallFence.UNVERIFIED else CheckResult.RECOVERY_REQUIRED
                self.assertIs(choose_check(replace(observed, install_fence=fence, pending_recovery=True)), expected)
                if fence is not InstallFence.ABSENT:
                    self.assertIs(choose_check(replace(observed, install_fence=fence)),
                                  choose_check(replace(INSTALLED, install_fence=fence)))

    def test_destination_path_precedes_owner_observation(self):
        observed = replace(INSTALLED, apps_owner=AppsOwner.OTHER_LOGIN,
                           applications_path='/Users/synthetic/Applications')
        self.assertIs(choose_check(observed), CheckResult.DESTINATION_UNSUPPORTED)

    def test_no_apps_with_leftovers_or_busy_ports_refuses(self):
        # 206 integration: the screen names the ZeroOS folder only when one is there (earlier-files otherwise).
        for field in ('has_installation_record', 'has_local_workspace', 'has_runtime_or_history'):
            with self.subTest(field=field):
                self.assertIs(choose_check(replace(EMPTY, **{field: True})),
                              CheckResult.EARLIER_INSTALLATION if field == 'has_local_workspace' else CheckResult.EARLIER_FILES)
        self.assertIs(choose_check(replace(EMPTY, ports_free=False)), CheckResult.PORTS_IN_USE)

    def test_unknown_observations_do_not_offer_an_install_or_update(self):
        for field in ('platform_supported', 'finder_busy', 'install_fence', 'pending_recovery', 'applications_path',
                      'destination_writable', 'app_pair', 'has_installation_record', 'has_local_workspace',
                      'has_runtime_or_history', 'ports_free'):
            with self.subTest(field=field):
                self.assertIs(choose_check(replace(EMPTY, **{field: None})), CheckResult.INSPECTION_UNAVAILABLE)

        for field in ('install_fence', 'pending_recovery', 'destination_writable', 'has_installation_record'):
            with self.subTest(field=field, app_pair='present'):
                self.assertIs(choose_check(replace(INSTALLED, **{field: None})), CheckResult.INSPECTION_UNAVAILABLE)

    def test_apps_update_admission_results_are_never_chooser_branches(self):
        # 205 S3 B1: these come only from the read-only Update admission after CHECK_UPDATE.
        from installer_public_chooser import CHECK_BRANCHES, check_writability
        wire = {CheckResult.CHECK_APPS_UPDATE: 'check-apps-update', CheckResult.UP_TO_DATE: 'up-to-date',
                CheckResult.INSTALLED_NEWER: 'installed-newer', CheckResult.START_UNSUPPORTED: 'start-unsupported',
                CheckResult.SELECTION_CHANGED: 'selection-changed',
                CheckResult.INSTALLATION_IN_USE: 'installation-in-use'}
        for result, value in wire.items():
            with self.subTest(result=result):
                self.assertEqual(result.value, value)
                self.assertNotIn(result, CHECK_BRANCHES)
                self.assertIs(check_writability(result, False), result)
        observations = [EMPTY, INSTALLED, replace(INSTALLED, destination_writable=False),
                        replace(INSTALLED, has_installation_record=False), replace(EMPTY, ports_free=False)]
        self.assertFalse({choose_check(observed) for observed in observations} & set(wire))

    def test_truthy_non_boolean_seal_cannot_offer_update(self):
        observed = replace(INSTALLED, has_installation_record=1)
        self.assertIs(choose_check(observed), CheckResult.INSPECTION_UNAVAILABLE)


class DestinationObserverTests(unittest.TestCase):
    def setUp(self):
        import installer_chooser_destination
        self.observer = installer_chooser_destination
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.apps = Path(self.scratch.name).resolve() / 'Applications'
        self.apps.mkdir()
        # This class isolates the destination/owner and final writability stages.
        from installer_public_chooser import application_candidate
        self.mock(self.observer, 'observed_application_candidate', side_effect=application_candidate)
        self.mock(self.observer, '_APPLICATIONS', self.apps)
        self.mock(self.observer.qualification, 'actual_account', return_value={'uid': os.getuid()})

    def mock(self, obj, name, *args, **kwargs):
        change = patch.object(obj, name, *args, **kwargs)
        self.addCleanup(change.stop)
        return change.start()

    def check(self, observations=EMPTY):
        return self.observer.check_destination(observations)

    def test_L100_keep_data_branch_requires_a_writable_destination(self):
        from installer_public_chooser import check_writability
        keep = CheckResult.CHECK_INSTALL_KEEP_DATA
        self.assertIs(check_writability(keep, True), keep)
        self.assertIs(check_writability(keep, False), CheckResult.DESTINATION_NOT_WRITABLE)
        self.assertIs(check_writability(keep, None), CheckResult.INSPECTION_UNAVAILABLE)

    def test_L100_destination_forwards_only_an_injected_join(self):
        keep = CheckResult.CHECK_INSTALL_KEEP_DATA
        join = object()
        seen = []
        def candidate(observed, **options):
            seen.append(options)
            return keep if options else CheckResult.EARLIER_INSTALLATION
        self.mock(self.observer, 'observed_application_candidate', side_effect=candidate)
        self.assertIs(self.check(), CheckResult.EARLIER_INSTALLATION)
        self.assertIs(self.observer.check_destination(EMPTY, missing_apps=join), keep)
        os.chmod(self.apps, 0o500)
        self.addCleanup(os.chmod, self.apps, 0o700)
        self.assertIs(self.observer.check_destination(EMPTY, missing_apps=join), CheckResult.DESTINATION_NOT_WRITABLE)
        self.assertEqual(seen, [{}, {'missing_apps': join}, {'missing_apps': join}])

    def test_existing_app_names_determine_presence_and_staging_is_ignored(self):
        (self.apps/'.zeroos-stage-example').mkdir()
        (self.apps/'Unrelated.app').mkdir()
        self.assertIs(self.check(), CheckResult.CHECK_INSTALL)
        (self.apps/'ZER0.app').mkdir()
        self.assertIs(self.check(), CheckResult.PARTIAL_INSTALL)
        (self.apps/'zeroOS.app').mkdir()
        self.assertIs(self.check(), CheckResult.ENROLLMENT_MISSING)
        self.assertIs(self.check(INSTALLED), CheckResult.CHECK_UPDATE)

    def test_one_slot_on_disk_is_partial_under_any_owner(self):
        (self.apps/'zeroOS.app').mkdir()
        known = types.SimpleNamespace(pw_uid=os.getuid())
        account = self.mock(self.observer.qualification, 'actual_account', return_value={'uid': os.getuid()+1})
        with patch.object(self.observer.pwd, 'getpwuid', return_value=known):
            self.assertIs(self.check(), CheckResult.ANOTHER_LOGIN)
        with patch.object(self.observer.pwd, 'getpwuid', side_effect=KeyError):
            self.assertIs(self.check(), CheckResult.ENROLLMENT_MISSING)
        with patch.object(self.observer.pwd, 'getpwuid', side_effect=OSError):
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
        account.return_value = {'uid': os.getuid()}
        self.assertIs(self.check(), CheckResult.PARTIAL_INSTALL)

    def assert_pair_has_other_login(self, owners):
        rows = [types.SimpleNamespace(st_mode=stat.S_IFDIR, st_uid=uid) for uid in owners]
        with patch.object(self.observer, '_slot_stats', return_value=rows), \
                patch.object(self.observer.qualification, 'actual_account', return_value={'uid': 501}), \
                patch.object(self.observer.pwd, 'getpwuid', return_value=types.SimpleNamespace(pw_uid=61235)):
            self.assertIs(self.check(INSTALLED), CheckResult.ANOTHER_LOGIN)

    def test_this_and_another_login_give_another_login_in_both_slot_orders(self):
        for owners in ((501, 61235), (61235, 501)):
            with self.subTest(owners=owners):
                self.assert_pair_has_other_login(owners)

    def test_root_and_another_login_give_another_login_in_both_slot_orders(self):
        for owners in ((0, 61235), (61235, 0)):
            with self.subTest(owners=owners):
                self.assert_pair_has_other_login(owners)

    def test_symlink_to_existing_folder_cannot_be_a_sealed_app_slot(self):
        other = self.apps/'OtherFolder'
        other.mkdir()
        (self.apps/'zeroOS.app').symlink_to(other, target_is_directory=True)
        (self.apps/'ZER0.app').mkdir()
        self.assertIs(self.check(INSTALLED), CheckResult.INSPECTION_UNAVAILABLE)

    def test_root_ownership_is_unrecognised_even_with_a_passwd_entry(self):
        present = (types.SimpleNamespace(st_mode=stat.S_IFDIR, st_uid=0),)
        with patch.object(self.observer.pwd, 'getpwuid', side_effect=AssertionError):
            self.assertIs(self.observer._bundle_owner(present), AppsOwner.UNRECOGNISED)

    def test_named_symlink_and_non_bundle_entry_hold_even_with_a_seal(self):
        (self.apps/'zeroOS.app').symlink_to(self.apps/'Elsewhere')
        (self.apps/'ZER0.app').touch()
        self.assertIs(self.check(INSTALLED), CheckResult.INSPECTION_UNAVAILABLE)
        self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)

    def test_enumeration_or_slot_access_error_cannot_be_observed_as_empty(self):
        with patch.object(self.observer.os, 'scandir', side_effect=PermissionError):
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
        system_stat = os.stat
        def unreadable_slot(path, *args, **kwargs):
            if path == 'zeroOS.app' and kwargs.get('dir_fd') is not None:
                raise PermissionError('synthetic slot access denied')
            return system_stat(path, *args, **kwargs)
        with patch.object(self.observer.os, 'stat', side_effect=unreadable_slot):
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)

    def test_disappearing_or_symlinked_destination_is_unavailable(self):
        elsewhere = self.apps.with_name('elsewhere')
        self.apps.rename(elsewhere)
        self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
        self.apps.symlink_to(elsewhere, target_is_directory=True)
        self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)

    def test_prior_refusal_or_pending_recovery_never_reads_apps(self):
        with patch.object(self.observer, '_slot_stats', side_effect=AssertionError), \
                patch.object(self.observer.os, 'scandir', side_effect=AssertionError), \
                patch.object(self.observer.os, 'access', side_effect=AssertionError):
            for observation, result in (
                (replace(EMPTY, pending_recovery=True), CheckResult.RECOVERY_REQUIRED),
                (replace(EMPTY, install_fence=InstallFence.UNVERIFIED), CheckResult.FENCED),
                (replace(EMPTY, finder_busy=True), CheckResult.FINDER_BUSY),
                (replace(EMPTY, applications_path='/elsewhere'), CheckResult.DESTINATION_UNSUPPORTED),
                (replace(EMPTY, delivery_verified=False), CheckResult.DELIVERY_UNVERIFIED),
            ):
                with self.subTest(result=result):
                    self.assertIs(self.check(observation), result)

    def test_only_the_selected_destination_is_probed_and_only_for_candidates(self):
        for state, expected in ((EMPTY, CheckResult.CHECK_INSTALL), (INSTALLED, CheckResult.CHECK_UPDATE)):
            if state is INSTALLED:
                for name in ('zeroOS.app', 'ZER0.app'):
                    (self.apps/name).mkdir()
            for answer, result in ((True, expected), (False, CheckResult.DESTINATION_NOT_WRITABLE),
                                   (None, CheckResult.INSPECTION_UNAVAILABLE)):
                def access(path, mode, *, dir_fd):
                    self.assertEqual(path, '.')
                    self.assertEqual(mode, os.W_OK | os.X_OK)
                    self.assertTrue(os.path.samestat(self.apps.stat(), os.fstat(dir_fd)))
                    return answer
                with self.subTest(expected=expected, answer=answer), \
                        patch.object(self.observer.os, 'access', side_effect=access) as checked:
                    self.assertIs(self.check(state), result)
                    checked.assert_called_once()
        with patch.object(self.observer.os, 'access', side_effect=AssertionError):
            self.assertIs(self.check(EMPTY), CheckResult.ENROLLMENT_MISSING)

    def test_folder_replaced_during_probe_cannot_return_a_candidate(self):
        def replace_folder(*_args, **_kwargs):
            self.apps.rename(self.apps.with_name('moved'))
            self.apps.mkdir()
            return True
        with patch.object(self.observer.os, 'access', side_effect=replace_folder):
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)


class CommonDestinationTests(unittest.TestCase):
    def setUp(self):
        import installer_chooser_destination
        import installer_plan
        self.observer = installer_chooser_destination
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.top = Path(self.scratch.name).resolve()
        self.apps = self.top/'Applications'
        self.apps.mkdir()
        self.home = self.top/'home'
        self.home.mkdir(mode=0o700)
        self.support = self.home/'Library/Application Support/zeroOS'
        self.login = {'uid':os.getuid(), 'username':'fixture', 'home':str(self.home)}
        self.patch(self.observer, '_APPLICATIONS', self.apps)
        self.account = self.patch(self.observer.qualification, 'actual_account', return_value=self.login)
        self.listener = self.patch(installer_plan, 'observe_listener', side_effect=installer_plan.ObservationError('LISTENER_ABSENT'))

    def patch(self, obj, name, *args, **kwargs):
        change = patch.object(obj, name, *args, **kwargs)
        self.addCleanup(change.stop)
        return change.start()

    def check(self, observations=EMPTY):
        return self.observer.check_destination(observations)

    def test_empty_private_kept_directory_is_the_only_reusable_shape(self):
        self.support.mkdir(parents=True)
        kept = self.support/'installer-starting'
        kept.mkdir(mode=0o700)
        self.assertIs(self.check(), CheckResult.CHECK_INSTALL)
        kept.chmod(0o755)
        self.assertIs(self.check(), CheckResult.EARLIER_FILES)
        kept.chmod(0o700)
        (kept/'unexpected').touch()
        self.assertIs(self.check(), CheckResult.EARLIER_FILES)

    def test_kept_directory_filled_during_port_check_refuses(self):
        self.support.mkdir(parents=True)
        kept = self.support/'installer-starting'
        kept.mkdir(mode=0o700)
        def changed():
            (kept/'unexpected').touch()
            return None
        with patch('installer_plan._port_blocker', side_effect=changed):
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)

    def test_clean_login_overrides_injected_residue_and_creates_nothing(self):
        observed = replace(EMPTY, has_installation_record=True, has_local_workspace=True,
                           has_runtime_or_history=True, ports_free=False)
        self.assertIs(self.check(observed), CheckResult.CHECK_INSTALL)
        self.assertEqual(self.listener.call_args_list, [call(8787), call(8080), call(8090)])
        self.assertEqual(set(self.home.iterdir()), set())

    def test_old_install_names_and_runtime_slots_block_before_port_observation(self):
        from installer_fresh import FRESH_ATTEMPT, FRESH_INVENTORY_PARTIAL
        import login_binding
        self.support.mkdir(parents=True, mode=0o700)
        for name in ('installer-cutover', 'installer-history', 'installer-starting',
                     login_binding.RECORD, login_binding.PARTIAL, FRESH_ATTEMPT, FRESH_INVENTORY_PARTIAL):
            with self.subTest(name=name):
                path = self.support/name
                path.symlink_to(self.top/'absent')
                expected = CheckResult.FENCED if name in (FRESH_ATTEMPT,FRESH_INVENTORY_PARTIAL) else CheckResult.EARLIER_FILES
                self.assertIs(self.check(), expected)
                self.assertTrue(path.is_symlink())
                path.unlink()
        (self.support/'releases').mkdir()
        (self.support/'releases/another-release').mkdir()
        self.assertIs(self.check(), CheckResult.EARLIER_FILES)
        self.listener.assert_not_called()

    def test_check_support_folder_and_empty_release_container_alone_are_allowed(self):
        (self.support/'releases').mkdir(parents=True,mode=0o700)
        (self.support/'finder-fresh-offers').mkdir()
        (self.support/'installation.lock').touch(mode=0o600)
        self.assertIs(self.check(), CheckResult.CHECK_INSTALL)
        self.assertEqual(sorted(p.name for p in self.support.iterdir()),
                         ['finder-fresh-offers','installation.lock','releases'])

    def test_floor_or_witness_store_alone_is_prior_installation_evidence(self):
        from installer_fresh_engine_floor import FLOOR, WITNESSES
        self.support.mkdir(parents=True)
        for name in (FLOOR, WITNESSES):
            with self.subTest(name=name):
                slot = self.support/name
                slot.symlink_to(self.top/'absent')
                self.assertIs(self.check(), CheckResult.EARLIER_FILES)
                self.assertTrue(slot.is_symlink())
                slot.unlink()
        self.listener.assert_not_called()

    def test_unavailable_floor_is_not_absent(self):
        from installer_floor_paths import FLOOR
        self.support.mkdir(parents=True)
        genuine = os.stat

        def inspect(name, *args, **kwargs):
            if name == FLOOR and kwargs.get('dir_fd') is not None:
                raise PermissionError('synthetic unreadable floor')
            return genuine(name, *args, **kwargs)

        with patch.object(os, 'stat', side_effect=inspect):
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
        self.listener.assert_not_called()

    def test_orphan_engine_floor_scratch_is_prior_evidence(self):
        from installer_floor_paths import FLOOR
        self.support.mkdir(parents=True)
        scratch = self.support/(FLOOR+'.'+'1'*32+'.tmp-'+'2'*32)
        scratch.write_bytes(b'earlier engine floor')
        self.assertIs(self.check(), CheckResult.EARLIER_FILES)
        self.assertEqual(scratch.read_bytes(), b'earlier engine floor')
        self.listener.assert_not_called()

    def test_finder_sidecars_alone_in_support_do_not_block(self):
        self.support.mkdir(parents=True, mode=0o700)
        store = self.support/'.DS_Store'
        sidecar = self.support/'._item'
        store.write_bytes(b'Finder metadata')
        sidecar.symlink_to(self.top/'absent')
        self.assertIs(self.check(), CheckResult.CHECK_INSTALL)
        self.assertEqual(store.read_bytes(), b'Finder metadata')
        self.assertTrue(sidecar.is_symlink())

    def test_floor_that_appears_while_check_reads_ports_blocks_fresh_offer(self):
        from installer_fresh_engine_floor import FLOOR
        from installer_plan import ObservationError
        self.support.mkdir(parents=True)
        slot = self.support/FLOOR
        def verify_ports(*args, **kwargs):
            if not slot.exists():
                slot.touch(mode=0o600)
            raise ObservationError('LISTENER_ABSENT')
        self.listener.side_effect = verify_ports
        self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
        self.assertTrue(slot.is_file())
        self.assertIs(self.check(), CheckResult.EARLIER_FILES)

    def test_symlinked_support_ancestor_never_supplies_empty_observations(self):
        outside = self.top/'elsewhere'
        outside.mkdir()
        (self.home/'Library').symlink_to(outside, target_is_directory=True)
        self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
        self.assertEqual(list(outside.iterdir()), [])
        self.listener.assert_not_called()

    def test_unreadable_runtime_directory_is_unknown_and_writability_is_never_used(self):
        releases = self.support/'releases'
        releases.mkdir(parents=True)
        original = os.scandir
        def unreadable(fd):
            if isinstance(fd, int) and os.path.samestat(os.fstat(fd), releases.stat()):
                raise PermissionError('synthetic runtime inventory unavailable')
            return original(fd)
        with patch.object(self.observer.os, 'scandir', side_effect=unreadable), \
                patch.object(self.observer.os, 'access', side_effect=AssertionError):
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
        self.listener.assert_not_called()

    def test_required_ports_distinguish_occupied_and_unobserved_before_writability(self):
        import installer_plan
        with patch.object(self.observer.os, 'access', side_effect=AssertionError):
            self.listener.side_effect = None
            self.listener.return_value = object()
            self.assertIs(self.check(), CheckResult.PORTS_IN_USE)
            self.listener.side_effect = installer_plan.ObservationError('PROCESS_UNATTRIBUTABLE')
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)

    def test_support_appears_while_observing_ports_requires_another_check(self):
        import installer_plan
        def appeared(_port):
            self.support.mkdir(parents=True, mode=0o700, exist_ok=True)
            raise installer_plan.ObservationError('LISTENER_ABSENT')
        self.listener.side_effect = appeared
        self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)

    def test_incomplete_fence_never_selects_update_with_a_seal(self):
        from installer_enrollment import seal_path
        from installer_fresh import FRESH_INVENTORY_PARTIAL
        for name in ('zeroOS.app','ZER0.app'):
            (self.apps/name).mkdir()
        seal = seal_path(self.support/'installer-cutover')
        seal.parent.mkdir(parents=True, mode=0o700)
        seal.touch(mode=0o600)
        seal.write_bytes(b'presence placeholder')
        (self.support/FRESH_INVENTORY_PARTIAL).touch()
        self.assertIs(self.check(), CheckResult.FENCED)
        self.listener.assert_not_called()

    def test_present_pair_requires_a_real_seal_at_the_existing_canonical_name(self):
        from installer_enrollment import seal_path
        for name in ('zeroOS.app','ZER0.app'):
            (self.apps/name).mkdir()
        self.assertIs(self.check(INSTALLED), CheckResult.ENROLLMENT_MISSING)
        self.assertFalse(self.support.exists())
        seal = seal_path(self.support/'installer-cutover')
        seal.parent.mkdir(parents=True,mode=0o700)
        seal.touch(mode=0o600)
        seal.write_bytes(b'presence only; downstream issuer authenticates')
        self.assertIs(self.check(EMPTY), CheckResult.CHECK_UPDATE)
        seal.unlink()
        seal.symlink_to(self.top/'missing')
        self.assertIs(self.check(INSTALLED), CheckResult.INSPECTION_UNAVAILABLE)
        self.listener.assert_not_called()

    def test_loose_or_hardlinked_seal_gives_inspection_unavailable(self):
        from installer_enrollment import seal_path

        for name in ('zeroOS.app', 'ZER0.app'):
            (self.apps/name).mkdir()
        seal = seal_path(self.support/'installer-cutover')
        seal.parent.mkdir(parents=True, mode=0o700)
        seal.touch(mode=0o600)
        seal.chmod(0o644)
        with self.subTest(mode='0644'):
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
        seal.chmod(0o600)
        os.link(seal, self.top/'linked-seal')
        with self.subTest(links=2):
            self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
        self.listener.assert_not_called()

    def test_existing_support_or_home_replaced_during_port_check_is_unavailable(self):
        import installer_plan

        self.support.mkdir(parents=True, mode=0o700)
        for folder in (self.support, self.home):
            with self.subTest(folder=folder.name):
                saved = self.top/'original-folder'
                def replace_once(_port):
                    if not saved.exists():
                        folder.rename(saved)
                        folder.mkdir(mode=0o700)
                    raise installer_plan.ObservationError('LISTENER_ABSENT')

                self.listener.side_effect = replace_once
                try:
                    self.assertIs(self.check(), CheckResult.INSPECTION_UNAVAILABLE)
                finally:
                    if saved.exists():
                        folder.rmdir()
                        saved.rename(folder)

    def test_workspace_alone_with_no_support_folder_holds_before_ports(self):
        # 206 fix 8 (gate 2026-12-08-206-data-folder-name): Check looks for the data folder ZeroOS.
        (self.home/'ZeroOS').mkdir()
        self.assertFalse(self.support.exists())
        self.assertIs(self.check(), CheckResult.EARLIER_INSTALLATION)
        self.listener.assert_not_called()
        self.assertFalse(self.support.exists())

    def test_same_login_partial_other_login_and_pending_do_not_probe_private_layout(self):
        (self.apps/'ZER0.app').mkdir()
        self.assertIs(self.check(), CheckResult.PARTIAL_INSTALL)
        self.account.return_value = {'uid':os.getuid()+1}
        self.assertIs(self.check(), CheckResult.ANOTHER_LOGIN)
        self.assertIs(self.check(replace(EMPTY, pending_recovery=True)), CheckResult.RECOVERY_REQUIRED)
        self.assertEqual(list(self.home.iterdir()), [])
        self.listener.assert_not_called()

    def test_real_setup_and_identity_layout_remains_held_with_no_apps(self):
        import runpy
        import identity_selection
        layout = runpy.run_path(str(Path(__file__).with_name('u28-fresh-layout2.test.py')))
        fixture = layout['Base']()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.production()
        fixture.fresh()
        selected = identity_selection.select(fixture.release, account=fixture.account)
        self.assertEqual(selected['workspaceParent'], str(fixture.home/'zeroos-qualification'))
        self.assertEqual(selected['root'], str(fixture.home/'zeroos-qualification/data'))
        self.account.return_value = fixture.account
        before = layout['tree'](fixture.home)
        self.assertIs(self.check(), CheckResult.EARLIER_FILES)
        self.assertEqual(layout['tree'](fixture.home), before)
        self.listener.assert_not_called()


if __name__ == '__main__':
    unittest.main()
