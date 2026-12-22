"""206 fix 8 (gate docs/architecture-gates/2026-12-08-206-data-folder-name.md): new installs keep their data in ~/ZeroOS.

The one rule: the installer never writes into, renames, moves or deletes a ZeroOS (or zeroos: the Mac ignores case) that was
already there. Disposable scratch homes only; the real ~/ZeroOS is never read or touched. Each class names its gate case.
"""
from contextlib import ExitStack
from dataclasses import replace
import os
from pathlib import Path
import runpy
import shutil
import stat
import tempfile
import unittest
from unittest.mock import patch

import identity_selection as ids
import installer_chooser_layout as layout
import installer_fresh as fresh
import login_binding
import native_installation
import release_profile_mint as rpm
from installer_public_chooser import CheckResult

HERE = Path(__file__).resolve().parent
NAME = 'ZeroOS'
OTHER_SPELLINGS = ['zeroos', 'ZEROOS', 'zeroOS', 'ZeroOs', 'Zeroos']


def snapshot(top):
    """Every entry under ``top`` (and ``top`` itself) by lstat identity and content; links are read, never followed."""
    rows = {}
    paths = [Path(top)]
    for folder, names, files in os.walk(top, followlinks=False):
        paths += [Path(folder)/name for name in [*names, *files]]
    for path in paths:
        info = path.lstat()
        content = None
        if stat.S_ISLNK(info.st_mode):
            content = os.readlink(path)
        elif stat.S_ISREG(info.st_mode):
            content = path.read_bytes()
        rows[str(path.relative_to(top))] = (info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns,
                                            info.st_nlink, content)
    return rows


def case_insensitive(directory):
    probe = Path(tempfile.mkdtemp(prefix='Case-Probe-', dir=directory))
    try:
        return Path(str(probe).lower()).exists() and Path(str(probe).upper()).exists()
    finally:
        probe.rmdir()


class NameRuleTests(unittest.TestCase):
    """Proof 1 and 2: exactly ZeroOS is added to the frozen workspace rule; every other spelling stays refused."""

    def policy(self, workspace):
        return {'schema':2, 'mode':'production-required', 'scope':'production', 'binding':'login-record-v1',
                'namespace':None, 'workspace':workspace}

    def test_exactly_ZeroOS_is_a_valid_workspace(self):
        self.assertTrue(ids.valid_workspace(NAME))
        self.assertEqual(ids.validate_policy(self.policy(NAME))['workspace'], NAME)
        self.assertTrue(native_installation.installable_profile({'schema':3, 'identity':self.policy(NAME)}))

    def test_other_spellings_and_reserved_names_stay_refused(self):
        for workspace in [*OTHER_SPELLINGS, 'ZeroOS ', ' ZeroOS', 'ZeroOS\n', '.ZeroOS', 'ZeroOS-P2-Preview-x',
                          'Library', 'Documents', 'Desktop', 'Downloads', 'Applications']:
            with self.subTest(workspace=workspace):
                self.assertFalse(ids.valid_workspace(workspace))
                with self.assertRaisesRegex(ValueError, 'Invalid Identity release policy'):
                    ids.validate_policy(self.policy(workspace))
                self.assertFalse(native_installation.installable_profile({'schema':3, 'identity':self.policy(workspace)}))

    def test_zeroos_qualification_stays_valid_for_developer_tooling(self):
        self.assertTrue(ids.valid_workspace('zeroos-qualification'))

    def test_minting_accepts_ZeroOS_and_refuses_other_spellings_before_any_work(self):
        # The workspace rule runs first; an accepted name only then reaches the (absent) source checkout.
        with self.assertRaises(OSError):
            rpm.mint('/nonexistent-source', 'HEAD', '/nonexistent-qualified', 'r1', '1', NAME)
        for workspace in OTHER_SPELLINGS:
            with self.subTest(workspace=workspace), self.assertRaisesRegex(ValueError, 'Invalid production workspace binding'):
                rpm.mint('/nonexistent-source', 'HEAD', '/nonexistent-qualified', 'r1', '1', workspace)

    def test_login_record_for_ZeroOS_is_written_and_read_back(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-data-folder-login-', dir='/private/tmp') as area:
            home = Path(area).resolve()
            account = {'uid':os.getuid(), 'username':'fixture', 'home':str(home)}
            record = login_binding.expected_record(account, NAME)
            with native_installation.installation_lock(home, os.getuid()):
                login_binding.create(record)
            self.assertEqual(login_binding.read(record), record)
            for workspace in OTHER_SPELLINGS:
                with self.subTest(workspace=workspace), self.assertRaises(ValueError):
                    login_binding.expected_record(account, workspace)
            self.assertFalse((home/NAME).exists())


class FixedNameTests(unittest.TestCase):
    """Proof 3 and 8: Setup's fixed name and Check's fixed name are the same, and both are ZeroOS."""

    def setUp(self):
        area = tempfile.TemporaryDirectory(prefix='zeroos-data-folder-fixed-', dir='/private/tmp')
        self.addCleanup(area.cleanup)
        self.home = Path(area.name).resolve()
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.account = {'uid':os.getuid(), 'username':'fixture', 'home':str(self.home)}
        installer = fresh.installer
        stack.enter_context(patch.object(installer, 'verify_package', side_effect=lambda *a, **k: self.manifest))
        stack.enter_context(patch.object(installer, 'verify_fresh_package_form'))
        stack.enter_context(patch.object(installer, 'deployment_destination', return_value=Path('/Applications')))
        stack.enter_context(patch.object(installer, 'directory', side_effect=lambda path: Path(path)))
        stack.enter_context(patch.object(fresh.qualification, 'actual_account', return_value=self.account))

    def verified(self, workspace):
        self.manifest = {'releaseID':'fixture', 'installationProfile':{}, 'localSigning':None,
                         'releaseProfile':{'schema':3, 'identity':{'schema':2, 'mode':'production-required',
                                                                   'scope':'production', 'binding':'login-record-v1',
                                                                   'namespace':None, 'workspace':workspace}}}
        return fresh.verified_inputs((self.home, 'a'*64, 'helper'))

    def test_setup_accepts_ZeroOS(self):
        home, applications, manifest = self.verified(NAME)
        self.assertEqual((home, applications), (self.home, Path('/Applications')))
        self.assertEqual(manifest['releaseProfile']['identity']['workspace'], NAME)

    def test_setup_refuses_the_old_name_and_other_spellings(self):
        for workspace in ['zeroos-qualification', 'lab-fresh']:
            with self.subTest(workspace=workspace), self.assertRaisesRegex(ValueError, 'supported fixed destination'):
                self.verified(workspace)

    def test_check_and_setup_name_the_same_folder(self):
        self.assertEqual(ids.DATA_FOLDER, NAME)
        self.assertEqual(self.verified(ids.DATA_FOLDER)[2]['releaseProfile']['identity']['workspace'], ids.DATA_FOLDER)
        self.assertTrue(ids.valid_workspace(ids.DATA_FOLDER))


class CheckExistingFolderTests(unittest.TestCase):
    """Proof 4 (cases A, B, C): a ZeroOS that was already there stops Check, and nothing in the home changes."""

    def setUp(self):
        import installer_chooser_destination
        import installer_plan
        self.observer = installer_chooser_destination
        area = tempfile.TemporaryDirectory(prefix='zeroos-data-folder-check-', dir='/private/tmp')
        self.addCleanup(area.cleanup)
        self.top = Path(area.name).resolve()
        self.apps = self.top/'Applications'
        self.apps.mkdir()
        self.home = self.top/'home'
        self.home.mkdir(mode=0o700)
        self.login = {'uid':os.getuid(), 'username':'fixture', 'home':str(self.home)}
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(self.observer, '_APPLICATIONS', self.apps))
        stack.enter_context(patch.object(self.observer.qualification, 'actual_account', return_value=self.login))
        self.listener = stack.enter_context(patch.object(
            installer_plan, 'observe_listener', side_effect=installer_plan.ObservationError('LISTENER_ABSENT')))

    def check(self):
        from installer_public_chooser import AppPair, InstallFence, InstallerObservations
        return self.observer.check_destination(InstallerObservations(
            delivery_verified=True, platform_supported=True, finder_busy=False, install_fence=InstallFence.ABSENT,
            pending_recovery=False, applications_path='/Applications', destination_writable=True,
            app_pair=AppPair.ABSENT, apps_owner=None, has_installation_record=False, has_local_workspace=False,
            has_runtime_or_history=False, ports_free=True))

    def folder_with_a_file(self):
        (self.home/NAME).mkdir()
        (self.home/NAME/'notes.txt').write_bytes(b'earlier zeroOS data')

    def plain_file(self):
        (self.home/NAME).write_bytes(b'not a folder')

    def link(self):
        (self.top/'elsewhere').mkdir()
        (self.home/NAME).symlink_to(self.top/'elsewhere')

    def dangling_link(self):
        (self.home/NAME).symlink_to(self.top/'absent')

    def lower_case_folder(self):
        (self.home/'zeroos').mkdir()
        (self.home/'zeroos'/'notes.txt').write_bytes(b'earlier data, lower-case name')

    def older_layout(self):
        # Older zeroOS: the data root itself is ~/ZeroOS and its settings live in ~/.zeroos beside it.
        for name in ('conversations', 'memory', 'knowledge', 'assets', 'models'):
            (self.home/NAME/name).mkdir(parents=True)
        (self.home/NAME/'conversations'/'chat.json').write_bytes(b'{"older":true}')
        (self.home/'.zeroos').mkdir()
        (self.home/'.zeroos'/'config.json').write_bytes(b'{"dataRoot":"~/ZeroOS"}')

    def test_A_a_clean_home_is_offered_the_install(self):
        self.assertIs(self.check(), CheckResult.CHECK_INSTALL)
        self.assertEqual(list(self.home.iterdir()), [])

    def test_B_C_an_existing_ZeroOS_stops_check_and_changes_nothing(self):
        for name, make in (('folder with a file', self.folder_with_a_file), ('plain file', self.plain_file),
                           ('link', self.link), ('dangling link', self.dangling_link),
                           ('lower-case zeroos', self.lower_case_folder), ('older layout', self.older_layout)):
            with self.subTest(name):
                self.listener.reset_mock()
                try:
                    make()
                    before = snapshot(self.top)
                    import installer_chooser_layout as layout
                    entry = layout._entry
                    # Model a case-sensitive APFS lookup even on the default APFS volume.
                    lookup = lambda fd, slot: None if name == 'lower-case zeroos' and slot == NAME else entry(fd, slot)
                    with patch.object(layout, '_entry', side_effect=lookup):
                        self.assertIs(self.check(), CheckResult.EARLIER_INSTALLATION)
                    self.assertEqual(snapshot(self.top), before)
                    self.listener.assert_not_called()
                finally:
                    for entry in [*self.home.iterdir(), *self.top.glob('elsewhere')]:
                        if entry.is_symlink() or entry.is_file():
                            entry.unlink()
                        else:
                            shutil.rmtree(entry)


class SetupAppearsTests(unittest.TestCase):
    """Proof 5 (case E): a ZeroOS that appears after Check stops Setup before it writes; the folder is unchanged."""

    def test_E_folder_appearing_after_check_stops_setup(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-data-folder-setup-', dir='/private/tmp') as area:
            home = Path(area).resolve()
            apps = home/'Applications'
            apps.mkdir()
            fixed = FixedNameTests('test_setup_accepts_ZeroOS')
            fixed.setUp()
            self.addCleanup(fixed.doCleanups)
            fixed.home = home
            _, _, manifest = fixed.verified(NAME)
            names = [NAME, 'zeroos']
            exists = os.path.lexists
            with patch.object(fresh.qualification, 'require_free_ports'):
                fresh.admit_setup(home, apps, manifest)  # Check's absent state: Setup may start.
                for name in names:
                    with self.subTest(name=name):
                        (home/name).mkdir()
                        (home/name/'notes.txt').write_bytes(b'appeared after Check')
                        before = snapshot(home)
                        lookup = lambda target: False if name == 'zeroos' and Path(target) == home/NAME else exists(target)
                        with patch.object(fresh.os.path, 'lexists', side_effect=lookup):
                            with self.assertRaisesRegex(ValueError, 'fresh destination became occupied'):
                                fresh.admit_setup(home, apps, manifest)
                            with patch.object(fresh.qualification, 'production_context',
                                              return_value=(None, home, home/NAME, NAME)):
                                with self.assertRaisesRegex(ValueError, 'already exists'):
                                    fresh.qualification.prepare_production(None)
                        self.assertEqual(snapshot(home), before)
                        shutil.rmtree(home/name)


# The existing disposable fixtures, kept in dicts so this module's runner does not collect their own cases.
FLOOR = runpy.run_path(str(HERE/'installer-enrolled-floor-writer.test.py'))
COORDINATOR = runpy.run_path(str(HERE/'installer-fresh-coordinator.test.py'))


def run_as_ZeroOS(owner, prop):
    """Run one existing disposable fixture with the workspace named ZeroOS instead of zeroos-qualification."""
    return patch.object(owner, 'workspace', prop, create=True)


class KeepDataTests(unittest.TestCase):
    """Proof 6 (case D): 206 installed, both apps in the Trash, the installer opened again: the keep-data offer is made.

    DEPENDS ON FIX 1 (the receipt reader, installer_transaction.py / installer_apps_update_admission.py, another branch).
    This fixture reaches the offer through the L100 admission with its own disposable records; the 205 field fault of fix 1
    is in the reader the shipped installer uses. A real-Mac case D is proven only after fix 1 is merged.
    """

    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(run_as_ZeroOS(FLOOR['DELIVERY']['FIXTURES']['CanonicalEnrolledHistoryTests'], property(lambda self: NAME, lambda self, value: None)))
        self.inner = FLOOR['EnrolledFloorWriterTests']('test_L100_finished_update_with_both_apps_deleted_reaches_install_offer')
        self.addCleanup(self.inner.doCleanups)
        self.inner.setUp()

    def test_D_keep_data_offer_for_the_installers_own_ZeroOS(self):
        inner = self.inner
        home = inner.cases.setup.home
        self.assertEqual(inner.cases.setup.workspace, NAME)
        inner._finish_then_delete_apps()
        self.assertEqual(Path(inner.driver.data), home/NAME/'data')
        self.assertEqual(Path(inner.driver.config), home/NAME/'.zeroos')
        self.assertFalse((home/'zeroos-qualification').exists())
        before = inner._tree()
        result = inner._choose(lambda: inner._admit(inner.delivery))
        self.assertIs(result, CheckResult.CHECK_INSTALL_KEEP_DATA)
        self.assertEqual(inner._tree(), before, 'the keep-data offer changes nothing')

    def test_D_without_the_installers_records_reader_the_folder_still_stops_check(self):
        inner = self.inner
        inner._finish_then_delete_apps()
        before = inner._tree()
        self.assertIs(inner._choose(None), CheckResult.EARLIER_INSTALLATION)
        self.assertEqual(inner._tree(), before)


def _coordinator_workspace():
    def get(self):
        return self.__dict__['_data_folder_workspace']

    def put(self, value):
        self.__dict__['_data_folder_workspace'] = Path(value).parent/NAME
    return property(get, put)


class RemoveAndInstallTests(unittest.TestCase):
    """Proof 7 and 9 on the real disposable Fresh coordinator (publication, seal and Remove), workspace ZeroOS."""

    def inner(self, name):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(run_as_ZeroOS(COORDINATOR['FreshCoordinatorTests'], _coordinator_workspace()))
        test = COORDINATOR['FreshCoordinatorTests'](name)
        self.addCleanup(test.doCleanups)
        test.setUp()
        self.assertEqual(test.workspace, test.fixture.home/NAME)
        self.assertEqual(test.manifest['releaseProfile']['identity']['workspace'], NAME)
        return test

    def run_existing(self, name):
        test = self.inner(name)
        getattr(test, name)()

    def test_9_whole_fresh_install_makes_ZeroOS_data_and_settings_only(self):
        test = self.inner('test_install_uses_one_approval_and_seals_before_clearing_under_finder_mutex')
        home = test.fixture.home
        before = {entry.name for entry in home.iterdir()}
        test.service().install(test.token)
        self.assertTrue((home/NAME/'data').is_dir())
        self.assertTrue((home/NAME/'.zeroos'/'config.json').is_file())
        # The data, the hidden settings and the product's own publication lock (PUBLICATION_LOCKS), nothing else.
        self.assertLessEqual({entry.name for entry in (home/NAME).iterdir()}, {'.zeroos', 'data', '.zeroos-promotion.lock'})
        self.assertEqual({entry.name for entry in home.iterdir()} - before, {NAME})
        self.assertFalse((home/'zeroos-qualification').exists())
        self.assertFalse((home/'.zeroos').exists())

    def test_9_setup_sandbox_may_write_only_ZeroOS(self):
        home = Path('/synthetic-home')
        manifest = {'releaseID':'fixture', 'releaseProfile':{'identity':{'workspace':NAME}}}
        seen = []
        with (patch.object(fresh, 'resolve_owned_node', return_value=Path('/synthetic-node')),
              patch.object(fresh, 'run_setup_child', side_effect=lambda command, *a: seen.append(command)),
              patch.object(fresh.installer_apply, '_selection_anchor')):
            fresh.run_setup((Path('/synthetic-package'), 'a'*64, 'helper'), home, manifest)
        policy = seen[0][2]
        self.assertEqual([line for line in policy.splitlines() if 'file-write' in line],
                         ['(deny file-write*)', '(allow file-write* (subpath "/synthetic-home/ZeroOS"))'])
        self.assertEqual(seen[0][-1], '--fresh-only')

    def test_7_own_folder_matching_its_saved_list_is_removed(self):
        self.run_existing('test_fenced_prepublication_remove_deletes_only_installer_created_items')

    def test_7_folder_during_setup_is_kept_until_moved_away(self):
        self.run_existing('test_remove_during_setup_never_removes_a_folder_setup_may_have_made')

    def test_7_changed_or_foreign_content_refuses_with_nothing_removed(self):
        self.run_existing('test_changed_or_added_workspace_content_refuses_with_nothing_removed')

    def test_7_foreign_content_during_setup_refuses_with_nothing_removed(self):
        self.run_existing('test_foreign_content_during_setup_refuses_with_nothing_removed')

    def test_7_a_ZeroOS_the_attempt_did_not_make_refuses_remove_and_nothing_is_removed(self):
        test = self.inner('test_remove_inspection_before_setup_requires_absence_of_workspace')
        home = test.fixture.home
        test._interrupt_with_only_fence()
        names = [NAME] + (['zeroos'] if case_insensitive(home) else [])
        for name in names:
            with self.subTest(name=name):
                (home/name).mkdir()
                (home/name/'notes.txt').write_bytes(b'not made by this attempt')
                before = test.tree()
                with self.assertRaises(ValueError):
                    test.service().inspect_remove()
                with self.assertRaises(ValueError):
                    test.service().remove()
                self.assertEqual(test.tree(), before)
                test.authority.approve_fresh.assert_not_called()
                shutil.rmtree(home/name)

    def test_7_after_a_stopped_setup_a_folder_this_attempt_cannot_prove_it_made_survives_remove(self):
        # Lead decision (review finding 1): never delete a ZeroOS this install did not provably create, even an empty one.
        # In the started state this attempt records no folder identity, so an existing ZeroOS/zeroos is never removed.
        test = self.inner('test_remove_during_setup_never_removes_a_folder_setup_may_have_made')
        home = test.fixture.home
        test.started(lambda runtime: None)  # Setup stopped before it made anything.
        names = [NAME] + (['zeroos'] if case_insensitive(home) else [])
        for name in names:
            with self.subTest(name=name):
                (home/name).mkdir(mode=0o700)  # empty, made by the person
                try:
                    before = test.tree()
                    with self.assertRaises(ValueError):
                        test.service().inspect_remove()
                    with self.assertRaises(ValueError):
                        test.service().remove()
                    self.assertTrue((home/name).is_dir())
                    self.assertEqual(test.tree(), before)
                    test.authority.approve_fresh.assert_not_called()
                finally:
                    if (home/name).is_dir():
                        (home/name).rmdir()
        # With no folder there, Remove of the stopped attempt still completes.
        before = test.tree(*test.removed())
        test.service().remove()
        test.assert_x2_removed(before)

    def test_7_leftover_runtime_remove_refuses_any_ZeroOS(self):
        from installer_finder_remove import RemoveRefusal, household_blockers
        with tempfile.TemporaryDirectory(prefix='zeroos-data-folder-remove-', dir='/private/tmp') as area:
            home = Path(area).resolve()
            apps = home/'Applications'
            apps.mkdir()
            household_blockers(home, apps, NAME)
            names = [NAME] + (['zeroos'] if case_insensitive(home) else [])
            for name in names:
                with self.subTest(name=name):
                    (home/name).mkdir()
                    before = snapshot(home)
                    with self.assertRaises(RemoveRefusal):
                        household_blockers(home, apps, NAME)
                    self.assertEqual(snapshot(home), before)
                    (home/name).rmdir()


if __name__ == '__main__':
    unittest.main()
