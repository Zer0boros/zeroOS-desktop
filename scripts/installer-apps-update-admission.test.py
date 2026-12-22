"""Read-only apps-only Update admission (205 gate L2/X1) on a real Fresh enrollment, and its Check results."""
from contextlib import nullcontext
import os
from pathlib import Path
import runpy
import shutil
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import installer_fresh
import installer_fresh_engine_floor as fresh_floor
import installer_maintenance_engine as maintenance
import installer_official_actions as actions
import installer_production_issuer as issuer
import native_installation as installation
from installer_public_chooser import CheckResult
from installer_signing_trust import read_manifest_signing

FLOOR = runpy.run_path(str(Path(__file__).with_name('installer-floor-admission.test.py')))


def admission_module():
    import installer_apps_update_admission
    return installer_apps_update_admission


class AppsUpdateAdmissionTests(unittest.TestCase):
    """The installed release's own kept manifest is the start. The description starts list is never read."""

    def setUp(self):
        self.base = FLOOR['FloorAdmissionTests']()
        self.addCleanup(self.base.doCleanups)
        self.base.setUp()
        self.setup = self.base.setup
        self.authority = self.base.fixture.authority
        self.volume = self.base.volume
        self.line = self.base.origin.line
        self.home = self.setup.home
        self.support = self.setup.support
        # The write-free proof below covers the selected data and configuration too.
        for folder in (self.setup.old.data, self.setup.old.config):
            self.assertTrue(Path(folder).is_relative_to(self.home))
        # S5-C: the issuer derives this login from the system account database (its HOME is not set); the fixture's
        # login record names the fixture account. create=True keeps the RED run of these tests meaningful.
        patcher = patch.object(admission_module(), '_login_account', create=True, return_value=self.setup.account)
        patcher.start()
        self.addCleanup(patcher.stop)

    def keep(self, manifest):
        """Fresh and each committed Update keep their own target manifest (installer_fresh.py:110)."""
        raw = maintenance.canonical(manifest)
        pin = maintenance.digest(raw)
        with installation.installation_lock(self.home, os.getuid()):
            installer_fresh.write_kept_manifest(self.support, pin, raw)
        return pin

    def target(self, release_id, build, **changes):
        manifest, _, _ = self.setup.release(release_id, build)
        for field, value in changes.items():
            manifest[field] = value
        return manifest

    def delivery(self, target, *, line=None):
        """A clean-install-only description: zero starts, nothing carried (installer_release_description.py:113)."""
        from installer_release_description import DESCRIPTION_MEMBER, DESCRIPTION_RESOURCE
        from installer_update_policy import _encoded, _target
        profile = target['releaseProfile']
        root = self.home/('incoming-'+profile['releaseID'])
        description = {'format': 'zeroos-release-description', 'version': 1, 'engine': 1, 'steps': [],
                       'target': _target(profile, target['runtimeInventorySha256'], target['matchedManifestSha256']),
                       'appsPayloadSha256': '9'*64, 'starts': []}
        member = _encoded(description)
        mirror = root/DESCRIPTION_RESOURCE
        mirror.parent.mkdir(parents=True)
        mirror.write_bytes(member)
        target['releaseDescriptionSHA256'] = issuer.digest(member)
        raw = issuer.canonical(target)
        (root/'installation-package.json').write_bytes(raw)
        pin = target['keyHelper']
        package = (root, issuer.digest(raw), pin['sha256']+':'+pin['cdhash'])
        return issuer._AuthenticatedEnrolledDelivery(package, self.home, self.setup.applications,
                                                      line or self.line, {DESCRIPTION_MEMBER: member}, lambda: target)

    def running(self, target):
        return lambda: {**self.base.identity, 'engine': 5, 'executableSHA256': target['cutover']['issuerSHA256']}

    def admit(self, delivery, target):
        module = admission_module()
        with (patch.object(issuer._AuthenticatedEnrolledDelivery, 'start',
                           side_effect=AssertionError('the v1 starts list was consulted')),
              patch('installer_starting_release.read_start',
                    side_effect=AssertionError('the v1 starts list was consulted'))):
            before = self.base.origin._tree(self.home)
            try:
                return module.apps_update_admission(delivery, self.volume, self.authority, self.running(target))
            finally:
                self.assertEqual(self.base.origin._tree(self.home), before)
                self.authority.confirm.assert_not_called()

    def check(self, delivery, target):
        module = admission_module()
        before = self.base.origin._tree(self.home)
        result = module.check_result(delivery, self.volume, self.authority, self.running(target))
        self.assertEqual(self.base.origin._tree(self.home), before)
        return result

    def assert_refused(self, delivery, target, refusal, result):
        module = admission_module()
        with self.assertRaises(getattr(module, refusal)):
            self.admit(delivery, target)
        self.assertIs(self.check(delivery, target), result)

    def test_unlisted_authenticated_fresh_tip_is_eligible_without_writes(self):
        module = admission_module()
        tip = self.keep(self.setup.prior)
        self.assertEqual(tip, self.setup.request.previous[1])
        target = self.target('apps-update-b', '124')
        delivery = self.delivery(target)
        observed = self.admit(delivery, target)
        self.assertEqual(observed.kind, module.ELIGIBLE)
        self.assertEqual((observed.tip, observed.previous, observed.incoming),
                         (tip, (tip, self.setup.request.previous[2]), tuple(delivery.package[1:])))
        self.assertEqual((observed.installed_build, observed.target_build), ('123', '124'))
        self.assertEqual(observed.floor, maintenance.digest((self.support/fresh_floor.FLOOR).read_bytes()))
        self.assertEqual((observed.data, observed.config), (str(self.setup.old.data), str(self.setup.old.config)))
        self.assertIs(self.check(delivery, target), CheckResult.CHECK_APPS_UPDATE)

    def test_committed_history_tip_is_eligible(self):
        module = admission_module()
        self.base.stage_update()
        tip = self.keep(self.base.prior)
        target = self.target('apps-update-c', '150')
        delivery = self.delivery(target)
        observed = self.admit(delivery, target)
        self.assertEqual((observed.kind, observed.tip, observed.installed_build), (module.ELIGIBLE, tip, '126'))
        self.assertIs(self.check(delivery, target), CheckResult.CHECK_APPS_UPDATE)

    def test_same_build_is_already_up_to_date(self):
        module = admission_module()
        self.keep(self.setup.prior)
        target = self.target('rebuilt-same-build', '123')
        delivery = self.delivery(target)
        self.assertNotEqual(delivery.package[1], self.setup.request.previous[1])
        observed = self.admit(delivery, target)
        self.assertEqual((observed.kind, observed.floor), (module.UP_TO_DATE, None))
        self.assertIs(self.check(delivery, target), CheckResult.UP_TO_DATE)

    def test_higher_installed_build_is_refused(self):
        module = admission_module()
        self.keep(self.setup.prior)
        target = self.target('older-target', '122')
        delivery = self.delivery(target)
        observed = self.admit(delivery, target)
        self.assertEqual((observed.kind, observed.floor), (module.INSTALLED_NEWER, None))
        self.assertIs(self.check(delivery, target), CheckResult.INSTALLED_NEWER)

    def test_other_team_identity_or_key_helper_is_unsupported(self):
        from installer_starting_release import _MANIFEST_FIELDS
        self.assertIn('keyHelper', _MANIFEST_FIELDS)
        self.keep(self.setup.prior)
        base = self.target('binding-probe', '124')
        other_signing = {**base['signing'], 'team': 'OTHERTEAM9'}
        cases = {
            'team': ({'signing': other_signing}, read_manifest_signing({'schema': 3, 'signing': other_signing})),
            'identity': ({'releaseProfile': {**base['releaseProfile'],
                                             'identity': {**base['releaseProfile']['identity'],
                                                          'workspace': 'another-workspace'}}}, None),
            'keyHelper': ({'keyHelper': {**base['keyHelper'], 'sha256': 'e'*64}}, None),
        }
        for name, (changes, line) in cases.items():
            with self.subTest(binding=name):
                target = self.target('binding-'+name, '124', **changes)
                delivery = self.delivery(target, line=line)
                self.assert_refused(delivery, target, 'StartUnsupported', CheckResult.START_UNSUPPORTED)

    def test_kept_manifest_bytes_not_matching_the_tip_are_refused(self):
        tip = self.keep(self.setup.prior)
        kept = self.support/'installer-starting'/(tip+'.json')
        kept.write_bytes(maintenance.canonical({**self.setup.prior, 'releaseID': 'substituted-start'}))
        target = self.target('apps-update-substituted', '124')
        self.assert_refused(self.delivery(target), target, 'StartUnverified', CheckResult.START_UNVERIFIED)

    def test_missing_kept_manifest_or_enrollment_is_unsupported(self):
        from installer_enrollment import seal_path
        target = self.target('apps-update-unkept', '124')
        delivery = self.delivery(target)
        self.assert_refused(delivery, target, 'StartUnsupported', CheckResult.START_UNSUPPORTED)
        self.keep(self.setup.prior)
        seal = seal_path(self.setup.root)
        seal.rename(self.home/'moved-enrollment-seal.json')
        self.assert_refused(delivery, target, 'StartUnsupported', CheckResult.START_UNSUPPORTED)

    def test_missing_engine_floor_is_refused(self):
        self.keep(self.setup.prior)
        (self.support/fresh_floor.FLOOR).unlink()
        target = self.target('apps-update-floorless', '124')
        self.assert_refused(self.delivery(target), target, 'StartUnverified', CheckResult.START_UNVERIFIED)

    def test_replaced_data_folder_is_a_changed_selection(self):
        self.keep(self.setup.prior)
        data = Path(self.setup.old.data)
        moved = data.with_name(data.name+'-moved')
        data.rename(moved)
        shutil.copytree(moved, data, symlinks=True)
        data.chmod(0o700)
        target = self.target('apps-update-moved', '124')
        self.assert_refused(self.delivery(target), target, 'SelectionChanged', CheckResult.SELECTION_CHANGED)

    def running_zeroos(self):
        # The running launcher holds the installation lock for its whole life (launcher.py:852-873).
        return issuer.lock_descriptions((self.support/'installation.lock',), create_missing=False)

    def test_running_zeroos_gets_update_available_from_a_lock_free_double_read(self):
        # S3 review C2: Check never refuses because zeroOS runs. Two lock-free reads, no writes.
        module = admission_module()
        self.keep(self.setup.prior)
        target = self.target('apps-update-in-use', '124')
        delivery = self.delivery(target)
        reads = []
        admit = module._admit

        def counted(*args, **kwargs):
            reads.append(kwargs.get('locked', True))
            return admit(*args, **kwargs)

        with self.running_zeroos(), patch.object(module, '_admit', side_effect=counted):
            self.assertIs(self.check(delivery, target), CheckResult.CHECK_APPS_UPDATE_RUNNING)
        # B4a-3: Check uses only the lock-free double read; it never makes a locked attempt.
        self.assertEqual(reads, [False, False])
        with self.running_zeroos():
            with self.assertRaises(BlockingIOError):
                self.admit(delivery, target)

    def test_b4a3_check_never_takes_a_lock_so_a_zeroos_launch_never_refuses(self):
        # B4a-3 (lead decision on the B4a review, finding 3): Check uses only the lock-free double read. At
        # every point where an admission read would hold its locks, a zeroOS launcher acquiring its own locks
        # (launcher.py _hold_lock, LOCK_EX|LOCK_NB; LAUNCHER_OWNED on refusal) must succeed.
        from contextlib import ExitStack, contextmanager
        import launcher
        module = admission_module()
        self.keep(self.setup.prior)
        target = self.target('apps-update-b4a3', '124')
        delivery = self.delivery(target)
        locks = module._locks
        launches = []

        @contextmanager
        def launch_during(locked, paths, **options):
            with locks(locked, paths, **options) as held:
                with ExitStack() as stack:
                    for path in paths:
                        if os.path.lexists(path):  # A launcher creates missing ones; Check's tree stays unchanged.
                            launcher._hold_lock(stack, Path(path), set())
                    launches.append(len(paths))
                yield held

        with (patch.object(module, '_locks', side_effect=launch_during),
              patch.object(issuer, 'lock_descriptions', side_effect=AssertionError('Check took a lock'))):
            self.assertIs(self.check(delivery, target), CheckResult.CHECK_APPS_UPDATE)
        self.assertEqual(len(launches), 4)  # two reads, each with its primary and its full lock set
        with self.running_zeroos():
            self.assertTrue(module.installation_in_use(self.home))
        self.assertFalse(module.installation_in_use(self.home))

    def test_b4a3_a_settled_refusal_with_zeroos_off_keeps_its_own_check_result(self):
        # B4a-3: without the locked attempt, two agreeing lock-free reads with zeroOS OFF report their own
        # refusal (as the locked read did); only while the installation lock is held do they say "check again".
        module = admission_module()
        for refusal, expected in ((module.SelectionChanged('fixture'), CheckResult.SELECTION_CHANGED),
                                  (module.RecoveryRequired('fixture'), CheckResult.RECOVERY_REQUIRED)):
            with self.subTest(refusal=type(refusal).__name__):
                with (patch.object(module, 'installation_in_use', return_value=False),
                      patch.object(module, '_admit', side_effect=[refusal, refusal]) as admit,
                      patch.object(module, '_records_digest', return_value='r'*64)):
                    self.assertIs(module.check_result(SimpleNamespace(home=None), 'volume', 'authority', 'issuer'), expected)
                self.assertEqual([call.kwargs['locked'] for call in admit.call_args_list], [False, False])

    def test_running_zeroos_up_to_date_and_newer_are_reported_lock_free(self):
        self.keep(self.setup.prior)
        for build, expected in (('123', CheckResult.UP_TO_DATE), ('122', CheckResult.INSTALLED_NEWER)):
            with self.subTest(build=build):
                target = self.target('apps-update-running-'+build, build)
                with self.running_zeroos():
                    self.assertIs(self.check(self.delivery(target), target), expected)

    def test_a_marker_or_installer_operation_while_locks_are_busy_says_check_again(self):
        self.keep(self.setup.prior)
        target = self.target('apps-update-busy-marker', '124')
        delivery = self.delivery(target)
        pending = self.setup.root/'pending.json'
        pending.write_bytes(b'{}')
        self.addCleanup(pending.unlink)
        # A fake installer operation in progress: it holds the lock and has its pending record.
        with self.running_zeroos():
            self.assertIs(self.check(delivery, target), CheckResult.CHECK_AGAIN)

    def test_any_difference_between_the_two_lock_free_reads_says_check_again(self):
        import dataclasses
        module = admission_module()
        self.keep(self.setup.prior)
        target = self.target('apps-update-moving', '124')
        delivery = self.delivery(target)
        admit = module._admit
        for change in ('observation', 'records'):
            with self.subTest(change=change):
                calls = []

                def second_differs(*args, **kwargs):
                    observed = admit(*args, **kwargs)
                    calls.append(observed)
                    if len(calls) == 2 and change == 'observation':
                        return dataclasses.replace(observed, floor='0'*64)
                    return observed

                digest = module._observation_digest
                digests = []

                def changing_digest(*args):
                    digests.append(digest(*args))
                    return digests[-1] + ('x' if change == 'records' and len(digests) == 2 else '')

                with (self.running_zeroos(), patch.object(module, '_admit', side_effect=second_differs),
                      patch.object(module, '_observation_digest', side_effect=changing_digest)):
                    self.assertIs(self.check(delivery, target), CheckResult.CHECK_AGAIN)
                self.assertEqual(len(calls), 2)

    def alter(self, path):
        """Change one byte of an installed file; restored at cleanup."""
        original, mode = path.read_bytes(), path.stat().st_mode
        path.chmod(mode | 0o200)
        path.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
        def restore():
            path.write_bytes(original)
            path.chmod(mode)
        self.addCleanup(restore)
        return restore

    def installed_members(self):
        applications = self.setup.applications
        runtime = installation.targets(applications, self.home, self.setup.prior['releaseID'])['runtime']
        def first(bundle):
            return next(item for item in sorted(bundle.rglob('*'))
                        if item.is_file() and not item.is_symlink() and item.stat().st_size)
        return {'zeroOS.app': first(applications/'zeroOS.app'), 'ZER0.app': first(applications/'ZER0.app'),
                'runtime adapter': runtime/'scripts/native_installation.py'}

    def assert_changed(self, delivery, target, app):
        module = admission_module()
        with self.assertRaises(getattr(module, 'InstallationChanged', ())) as raised:
            self.admit(delivery, target)
        self.assertEqual(raised.exception.app, app)
        self.assertEqual(self.check(delivery, target), (CheckResult('installation-changed'), app))

    def test_altered_installed_apps_or_runtime_are_changed_and_name_the_app(self):
        # S3 review C3 (M4), S5-C F2 (204 VM row 5): an altered installed app or runtime is reported as changed,
        # naming the app (the runtime belongs to zeroOS), never as "could not verify" or "up to date".
        self.keep(self.setup.prior)
        target = self.target('apps-update-altered', '124')
        delivery = self.delivery(target)
        members = self.installed_members()
        for name, app in (('zeroOS.app', 'zeroOS'), ('ZER0.app', 'ZER0'), ('runtime adapter', 'zeroOS')):
            with self.subTest(member=name):
                restore = self.alter(members[name])
                self.assert_changed(delivery, target, app)
                restore()
        restores = [self.alter(members['zeroOS.app']), self.alter(members['ZER0.app'])]
        self.assert_changed(delivery, target, 'both')
        for restore in restores:
            restore()
        self.assertIs(self.check(delivery, target), CheckResult.CHECK_APPS_UPDATE)

    def test_up_to_date_and_newer_are_reported_only_after_a_live_verify(self):
        # S3 review C3 (finding 9), S5-C F2: "up to date, open it" is never shown over changed apps.
        self.keep(self.setup.prior)
        self.alter(self.installed_members()['ZER0.app'])
        for build in ('123', '122'):
            with self.subTest(build=build):
                target = self.target('apps-update-damaged-'+build, build)
                self.assert_changed(self.delivery(target), target, 'ZER0')

    def damage_record(self, how):
        """S5-C F4: change this login's record one way; restored at the end of the case."""
        import login_binding
        record = self.support/login_binding.RECORD
        original = record.read_bytes()
        aside = self.home/'login-binding-aside.json'
        if how == 'malformed':
            record.write_bytes(original[:-2])
        elif how == 'other workspace':
            record.write_bytes(original.replace(b'"zeroos-qualification"', b'"another-workspace"'))
        elif how == 'missing':
            record.rename(aside)
        elif how == 'symlink':
            record.rename(aside)
            record.symlink_to(aside)
        elif how == 'hard link':
            os.link(record, aside)
        elif how == 'wrong mode':
            record.chmod(0o644)
        def restore():
            if record.is_symlink():
                record.unlink()
            if aside.exists() and not record.exists():
                aside.rename(record)
            elif aside.exists():
                aside.unlink()
            record.chmod(0o600)
            record.write_bytes(original)
        return restore

    def assert_damaged(self, delivery, target):
        with self.assertRaises(getattr(admission_module(), 'RecordDamaged', ())):
            self.admit(delivery, target)
        self.assertIs(self.check(delivery, target), CheckResult('record-damaged'))

    def test_a_damaged_login_record_is_record_damaged_never_up_to_date(self):
        # S5-C F4 (204 VM row 9): the login record the installed zeroOS needs is read strictly before any result.
        self.keep(self.setup.prior)
        for build in ('124', '123'):
            target = self.target('apps-update-record-'+build, build)
            delivery = self.delivery(target)
            for how in ('malformed', 'other workspace', 'missing', 'symlink', 'hard link', 'wrong mode'):
                with self.subTest(build=build, record=how):
                    restore = self.damage_record(how)
                    try:
                        self.assert_damaged(delivery, target)
                    finally:
                        restore()
            self.assertIs(self.check(delivery, target),
                          CheckResult.CHECK_APPS_UPDATE if build == '124' else CheckResult.UP_TO_DATE)

    def test_a_login_record_outside_the_verified_volume_is_record_damaged(self):
        # S5-C F4: the record must be on the verified system Data volume.
        import login_binding
        self.keep(self.setup.prior)
        target = self.target('apps-update-record-volume', '124')
        delivery = self.delivery(target)
        record = self.support/login_binding.RECORD
        observe = self.volume.identity_at

        def elsewhere(path):
            if Path(path) == record:
                raise ValueError('fixture: the record is on another volume')
            return observe(path)

        with patch.object(self.volume, 'identity_at', side_effect=elsewhere):
            self.assert_damaged(delivery, target)
        self.assertIs(self.check(delivery, target), CheckResult.CHECK_APPS_UPDATE)

    def test_records_changed_during_the_observation_are_unverified(self):
        # S3 review C3 (M5): the end-of-observation re-read refuses a kept manifest or enrollment that changed.
        import installer_floor_admission
        from installer_enrollment import seal_path
        tip = self.keep(self.setup.prior)
        target = self.target('apps-update-torn', '124')
        delivery = self.delivery(target)
        kept = self.support/'installer-starting'/(tip+'.json')
        seal = seal_path(self.setup.root)
        floor = installer_floor_admission.selected_floor
        for name, path in (('kept manifest', kept), ('enrollment', seal)):
            with self.subTest(record=name):
                original = path.read_bytes()

                def change_during(*args, **kwargs):
                    result = floor(*args, **kwargs)
                    path.write_bytes(original + b' ')
                    return result

                with patch.object(installer_floor_admission, 'selected_floor', side_effect=change_during):
                    with self.assertRaises(admission_module().StartUnverified):
                        admission_module().apps_update_admission(delivery, self.volume, self.authority,
                                                                 self.running(target))
                path.write_bytes(original)
        self.assertIs(self.check(delivery, target), CheckResult.CHECK_APPS_UPDATE)


class CheckResultTests(unittest.TestCase):
    """Each admission outcome has exactly one Check result. None of them is an action."""

    def test_each_outcome_maps_to_one_check_result(self):
        module = admission_module()
        def observed(kind):
            return module.AppsUpdateAdmission(kind, 'a'*64, ('b'*64, 'helper'), ('a'*64, 'helper'), '123', '124',
                                              'c'*64, None, '/data', '/config')
        outcomes = [
            (SimpleNamespace(kind=module.ELIGIBLE), CheckResult.START_UNVERIFIED),
            (observed(module.ELIGIBLE), CheckResult.CHECK_APPS_UPDATE),
            (observed(module.UP_TO_DATE), CheckResult.UP_TO_DATE),
            (observed(module.INSTALLED_NEWER), CheckResult.INSTALLED_NEWER),
            (module.StartUnsupported('fixture'), CheckResult.START_UNSUPPORTED),
            (module.StartUnverified('fixture'), CheckResult.START_UNVERIFIED),
            (module.SelectionChanged('fixture'), CheckResult.SELECTION_CHANGED),
            (module.RecoveryRequired('fixture'), CheckResult.RECOVERY_REQUIRED),
            (maintenance.CutoverRefusal('fixture'), CheckResult.START_UNVERIFIED),
            (OSError('fixture'), CheckResult.START_UNVERIFIED),
            (ValueError('fixture'), CheckResult.START_UNVERIFIED),
            (observed('unknown'), CheckResult.START_UNVERIFIED),
        ]
        # S5-C: a changed app names itself; a damaged login record has its own result.
        changed = getattr(module, 'InstallationChanged', None)
        for refusal in ((changed.__subclasses__() if changed else []) + [getattr(module, 'RecordDamaged', None)]):
            if refusal is not None:
                app = getattr(refusal, 'app', None)
                outcomes.append((refusal('fixture'), (CheckResult('installation-changed'), app) if app
                                 else CheckResult('record-damaged')))
        self.assertEqual(len(outcomes), 16)
        # B4a-3: with zeroOS OFF (installation lock free) the two agreeing lock-free reads map as the
        # locked read did; the locked attempt itself is gone from Check.
        delivery = SimpleNamespace(home=None)
        for outcome, expected in outcomes:
            with self.subTest(outcome=outcome):
                with (patch.object(module, 'installation_in_use', return_value=False),
                      patch.object(module, 'apps_update_admission', side_effect=AssertionError('locked read')),
                      patch.object(module, '_admit', side_effect=[outcome, outcome]) as admit,
                      patch.object(module, '_records_digest', return_value='r'*64),
                      patch.object(module, '_observation_digest', return_value='d'*64)):
                    self.assertEqual(module.check_result(delivery, 'volume', 'authority', 'issuer'), expected)
                self.assertEqual(admit.call_args_list, [unittest.mock.call(delivery, 'volume', 'authority', 'issuer',
                                                                           locked=False)]*2)

    def test_a_record_change_during_the_first_read_says_check_again_even_when_stable_by_the_second(self):
        # B4a-4 (review finding 4): the digest must cover the bytes each read rested on, not only the
        # bytes present after it. A record changed during read 1 and unchanged by read 2 is a doubt.
        import hashlib
        from installer_enrollment import seal_path
        module = admission_module()
        scratch = Path(tempfile.mkdtemp(prefix='zeroos-apps-update-moving-')).resolve()
        self.addCleanup(shutil.rmtree, scratch)
        support = scratch/installation.SUPPORT
        seal = seal_path(support/'installer-cutover')
        starting = support/'installer-starting'
        for folder in (seal.parent, starting):
            folder.mkdir(mode=0o700, parents=True)
        seal.write_bytes(b'{"enrollment":"before"}')
        kept = b'{"kept":true}'
        tip = hashlib.sha256(kept).hexdigest()
        (starting/(tip+'.json')).write_bytes(kept)
        observed = module.AppsUpdateAdmission(module.ELIGIBLE, tip, ('b'*64, 'helper'), (tip, 'helper'), '123',
                                              '124', 'c'*64, None, '/data', '/config')
        delivery = SimpleNamespace(home=scratch)
        for during in ('nothing', 'first', 'second'):
            with self.subTest(change_during=during):
                seal.write_bytes(b'{"enrollment":"before"}')
                calls = []

                def read(*args, **kwargs):
                    calls.append(kwargs['locked'])
                    if during == ('first', 'second')[len(calls)-1]:
                        # The record changes while this read runs and stays changed afterwards.
                        seal.write_bytes(b'{"enrollment":"after!"}')
                    return observed

                with (patch.object(module, 'installation_in_use', return_value=True),
                      patch.object(module, '_admit', side_effect=read)):
                    result = module.check_result(delivery, 'volume', 'authority', 'issuer')
                self.assertEqual(calls, [False, False])
                self.assertIs(result, CheckResult.CHECK_APPS_UPDATE_RUNNING if during == 'nothing'
                              else CheckResult.CHECK_AGAIN)

    def test_a_continuation_is_never_run_from_a_lock_free_read(self):
        # B4a-4 (review C2e): only the locked admission may run the Update's continuation.
        module = admission_module()
        then = Mock()
        # The right type with nothing inside: only the guard can refuse it as unverified.
        delivery = object.__new__(issuer._AuthenticatedEnrolledDelivery)
        with self.assertRaises(module.StartUnverified):
            module._admit(delivery, 'volume', 'authority', 'issuer', locked=False, then=then)
        then.assert_not_called()

    def test_busy_locks_map_each_lock_free_double_read_to_one_check_result(self):
        # S3 review C2: identical lock-free reads decide; any refusal other than a stable unsupported or
        # unverified start, or any difference, says "check again". None of them is an action.
        module = admission_module()
        def observed(kind):
            return module.AppsUpdateAdmission(kind, 'a'*64, ('b'*64, 'helper'), ('a'*64, 'helper'), '123', '124',
                                              'c'*64, None, '/data', '/config')
        cases = [
            ((observed(module.ELIGIBLE),)*2, CheckResult.CHECK_APPS_UPDATE_RUNNING),
            ((observed(module.UP_TO_DATE),)*2, CheckResult.UP_TO_DATE),
            ((observed(module.INSTALLED_NEWER),)*2, CheckResult.INSTALLED_NEWER),
            ((observed(module.ELIGIBLE), observed(module.UP_TO_DATE)), CheckResult.CHECK_AGAIN),
            ((module.StartUnsupported('fixture'),)*2, CheckResult.START_UNSUPPORTED),
            ((module.StartUnverified('fixture'),)*2, CheckResult.START_UNVERIFIED),
            ((OSError('fixture'),)*2, CheckResult.START_UNVERIFIED),
            ((module.SelectionChanged('fixture'),)*2, CheckResult.CHECK_AGAIN),
            ((module.RecoveryRequired('fixture'),)*2, CheckResult.CHECK_AGAIN),
            ((observed(module.ELIGIBLE), module.StartUnverified('fixture')), CheckResult.CHECK_AGAIN),
            ((observed('unknown'),)*2, CheckResult.START_UNVERIFIED),
        ]
        for reads, expected in cases:
            with self.subTest(reads=reads):
                with (patch.object(module, 'installation_in_use', return_value=True),
                      patch.object(module, '_admit', side_effect=list(reads)) as admit,
                      patch.object(module, '_records_digest', return_value='r'*64),
                      patch.object(module, '_observation_digest', return_value='d'*64)):
                    self.assertIs(module.check_result(SimpleNamespace(home=None), 'volume', 'authority', 'issuer'), expected)
                self.assertEqual(admit.call_count, 2)
                for call in admit.call_args_list:
                    self.assertIs(call.kwargs['locked'], False)

    def test_a_changed_or_damaged_installation_is_reported_while_zeroos_runs(self):
        # S5-C: zeroOS never changes its own apps or this login's record, so two agreeing lock-free reads report
        # them with zeroOS running too; reads that differ still say "check again".
        module = admission_module()
        cases = [
            ((module.Zer0Changed('fixture'),)*2, (CheckResult.INSTALLATION_CHANGED, 'ZER0')),
            ((module.ZeroOSChanged('fixture'),)*2, (CheckResult.INSTALLATION_CHANGED, 'zeroOS')),
            ((module.PairChanged('fixture'),)*2, (CheckResult.INSTALLATION_CHANGED, 'both')),
            ((module.RecordDamaged('fixture'),)*2, CheckResult.RECORD_DAMAGED),
            ((module.Zer0Changed('fixture'), module.ZeroOSChanged('fixture')), CheckResult.CHECK_AGAIN),
            ((module.RecordDamaged('fixture'), module.StartUnverified('fixture')), CheckResult.CHECK_AGAIN),
        ]
        for in_use in (True, False):
            for reads, expected in cases:
                with self.subTest(in_use=in_use, reads=reads):
                    with (patch.object(module, 'installation_in_use', return_value=in_use),
                          patch.object(module, '_admit', side_effect=list(reads)),
                          patch.object(module, '_records_digest', return_value='r'*64)):
                        self.assertEqual(module.check_result(SimpleNamespace(home=None), 'volume', 'authority',
                                                             'issuer'), expected)

    def test_a_changed_installation_carries_its_app_to_the_check_reply(self):
        # S5-C: the changed app's name travels with the result to the Check reply (installer_unified_entry).
        module = admission_module()
        scratch = Path(tempfile.mkdtemp(prefix='zeroos-apps-update-changed-')).resolve()
        self.addCleanup(shutil.rmtree, scratch)
        delivery = SimpleNamespace(home=scratch, _held=Mock(), applications=Path('/Applications'),
                                   applications_fd=-1, running_issuer=Mock())
        with (patch.object(actions.platform, 'machine', return_value='arm64'),
              patch.object(actions.platform, 'mac_ver', return_value=('26.2', (), '')),
              patch('installer_chooser_destination._read_destination', return_value=CheckResult.CHECK_UPDATE),
              patch.object(module, 'check_result', return_value=(CheckResult.INSTALLATION_CHANGED, 'ZER0'))):
            self.assertEqual(actions._checked_destination(delivery, 'volume', Mock()),
                             (CheckResult.INSTALLATION_CHANGED, 'ZER0'))
        delivery._held.check_current.assert_called()

    def checked(self, branch):
        module = admission_module()
        scratch = Path(tempfile.mkdtemp(prefix='zeroos-apps-update-check-')).resolve()
        self.addCleanup(shutil.rmtree, scratch)
        delivery = SimpleNamespace(home=scratch, _held=Mock(), applications=Path('/Applications'),
                                   applications_fd=-1, running_issuer=Mock())
        authority = Mock()
        with (patch.object(actions.platform, 'machine', return_value='arm64'),
              patch.object(actions.platform, 'mac_ver', return_value=('26.2', (), '')),
              patch('installer_chooser_destination._read_destination', return_value=branch),
              patch.object(module, 'check_result', return_value=CheckResult.UP_TO_DATE) as admit):
            result = actions._checked_destination(delivery, 'volume', authority)
        return result, admit, delivery, authority

    def test_installed_pair_check_is_decided_by_the_admission_only(self):
        result, admit, delivery, authority = self.checked(CheckResult.CHECK_UPDATE)
        self.assertEqual(result, (CheckResult.UP_TO_DATE, None))
        admit.assert_called_once_with(delivery, 'volume', authority, delivery.running_issuer)
        delivery.running_issuer.assert_not_called()

    def test_other_destinations_never_reach_the_admission(self):
        for branch in (CheckResult.ANOTHER_LOGIN, CheckResult.PARTIAL_INSTALL, CheckResult.ENROLLMENT_MISSING,
                       CheckResult.DESTINATION_NOT_WRITABLE, CheckResult.EARLIER_INSTALLATION):
            with self.subTest(branch=branch):
                result, admit, _, _ = self.checked(branch)
                self.assertEqual(result, (branch, None))
                admit.assert_not_called()


if __name__ == '__main__':
    unittest.main()
