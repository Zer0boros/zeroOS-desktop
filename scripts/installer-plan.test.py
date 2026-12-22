"""Source-only installer preview checks with synthetic package and host observations."""
import html
import json
import os
import runpy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import installer_plan as plan
from login_binding import create, expected_record


class InstallerPlanTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='zeroos-installer-plan-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve(strict=True)
        self.home = self.root / 'synthetic-home'
        self.applications = self.home / 'Applications'
        self.applications.mkdir(parents=True)
        (self.home / 'Library').mkdir()
        self.package = self.root / 'candidate'; self.package.mkdir()
        self.previous = self.root / 'previous'; self.previous.mkdir()
        self.uid = os.getuid() or 501
        self.login = {'uid': self.uid, 'username': 'synthetic', 'home': str(self.home)}
        self.binding = {'schema': 2, 'mode': 'production-required', 'scope': 'production',
                        'binding': 'login-record-v1', 'namespace': None, 'workspace': 'FixtureWorkspace'}

        def manifest(build, location):
            proof = json.dumps({'files': [{'bytes': 1024}]}).encode()
            (location / 'release-inventory.json').write_bytes(proof)
            return {'releaseID': f'fixture-{build}',
                    'releaseProfile': {'schema': 3, 'buildVersion': str(build), 'identity': self.binding.copy()},
                    'installationProfile': {'schema': 1}, 'localSigning': {'synthetic': True},
                    'runtimeInventorySha256': plan.sha256(proof).hexdigest(),
                    'apps': {name: [{'bytes': 512}] for name in plan.installer.APPS}}

        self.incoming = manifest(69194, self.package)
        self.outgoing = manifest(69193, self.previous)
        self.old_runtime = self.home / plan.installer.SUPPORT / 'releases' / 'fixture-69193'

        def verify(location, digest, helper=None):
            if location == self.package and digest == 'a' * 64 and helper == 'candidate-pin':
                return self.incoming
            if location == self.previous and digest == 'b' * 64 and helper == 'previous-pin':
                return self.outgoing
            raise ValueError('The synthetic verifier refused private-sensitive-marker')

        self.mock(plan, '_supported_mac', return_value=True)
        self.real_package_verifier = plan.installer.verify_package
        self.verifier = self.mock(plan.installer, 'verify_package', side_effect=verify)
        self.mock(plan.qualification, 'actual_account', return_value=self.login)
        self.mock(plan.installer, 'deployment_destination', return_value=self.applications)
        self.installed = self.mock(plan.release_preflight, 'installed_release', return_value=(
            {'status': 'PASS', 'releaseID': 'fixture-69193', 'buildVersion': '69193'}, {}, self.old_runtime))
        self.off = self.mock(plan.release_preflight, 'observe_identity_off', return_value={'status': 'PASS'})
        self.port = self.mock(plan, 'observe_listener', side_effect=plan.ObservationError('LISTENER_ABSENT'))
        self.mock(plan.installer, 'install', side_effect=AssertionError('preview cannot call install'))
        self.mock(plan.installer, 'rollback', side_effect=AssertionError('preview cannot call rollback'))

    def mock(self, owner, name, **kwargs):
        spy = patch.object(owner, name, **kwargs)
        self.addCleanup(spy.stop)
        return spy.start()

    def inspect(self, **kwargs):
        return plan.inspect_plan(self.package, 'a' * 64, helper='candidate-pin', **kwargs)

    def bind_login(self):
        with plan.installer.installation_lock(self.home, self.uid):
            create(expected_record(self.login, self.binding['workspace']))

    def pair(self):
        self.bind_login()
        for app in plan.installer.APPS:
            (self.applications / app).mkdir()

    def matched(self, **kwargs):
        return self.inspect(previous_package=self.previous, previous_sha='b' * 64,
                            previous_helper='previous-pin', **kwargs)

    def test_description_plan_uses_pinned_read_only_proof_with_no_previous_path(self):
        import io
        import installer_production_issuer as issuer
        from installer_cutover import read_signed_entry_request

        self.pair()
        self.incoming['releaseProfile']['buildVersion'] = '69204'
        self.outgoing['releaseProfile']['buildVersion'] = '69203'
        self.installed.return_value[0]['buildVersion'] = '69203'
        self.incoming.update(cutover={}, releaseDescriptionSHA256='c'*64)
        incoming = (self.package, 'a'*64, '1'*64+':'+'2'*40)
        previous = (None, 'b'*64, '3'*64+':'+'4'*40)
        inputs = issuer._VerifiedHistoryInputs(self.home, self.applications, self.incoming,
                                               self.outgoing, incoming, previous, None)
        members = {'fixture': b'description'}
        signer_entry = self.package/'verified-issuer'
        proof = {'state': 'history-verified', 'enrollment': 'e'*64,
                 'incoming': list(incoming[1:]), 'previous': list(previous[1:])}
        responses = []

        def exchange(command, *, input, **options):
            self.assertEqual(command, [str(signer_entry), '--installed-cutover-outcome'])
            request = read_signed_entry_request(io.BytesIO(input), read_only=True)
            self.assertEqual((request.schema, request.incoming, request.previous), (3, incoming, previous))
            self.assertEqual(request.action, 'review-enrolled-history')
            responses.append(request)
            from subprocess import CompletedProcess
            return CompletedProcess(command, 0, stdout=issuer.canonical(proof))

        with (patch.object(plan.installer, 'verify_package', return_value=self.incoming) as verify,
              patch.object(plan.installer, 'verify_description_start') as match,
              patch.object(issuer, '_expected_entry', return_value=signer_entry),
              patch.object(issuer.subprocess, 'run', side_effect=exchange),
              patch.object(issuer, 'review_history', side_effect=AssertionError('legacy history')),
              patch.object(plan.installer_update_policy, 'allows_scoped_update',
                           side_effect=AssertionError('legacy authorization'))):
            options = dict(helper=incoming[2], previous_package=None, previous_sha=previous[1],
                           previous_helper=previous[2], adopt=False, move=False)
            result = plan._inspect_pair(*incoming[:2], **options, sealed_members=members,
                                        verified_start=inputs)
            self.assertEqual(result['status'], 'plan-only', result)
            match.assert_called_once_with(members, previous[1], self.outgoing)
            verify.assert_called_once_with(*incoming, sealed_members=members)
            proof['previous'][0] = '0'*64
            self.assertEqual(plan._inspect_pair(*incoming[:2], **options, sealed_members=members,
                                                verified_start=inputs)['status'], 'blocked')
            self.assertEqual(len(responses), 2)
            options['previous_sha'] = '0'*64
            self.assertEqual(plan._inspect_pair(*incoming[:2], **options, sealed_members=members,
                                                verified_start=inputs)['status'], 'blocked')
            self.assertEqual(len(responses), 2)

    def test_planner_checks_built_description_and_matches_the_installed_start(self):
        from hashlib import sha256
        from installer_release_description import DESCRIPTION_MEMBER
        import installer_production_issuer as issuer
        import local_signing

        self.pair()
        profile = self.outgoing['releaseProfile']
        profile.update(buildVersion='69203', productCommit='1'*40, productTree='2'*40)
        self.outgoing['localSigning'] = local_signing.descriptor('4'*64, '1'*40)
        self.outgoing['keyHelper'] = {'certificateSHA1': '1'*40, 'sha256': '2'*64, 'cdhash': '3'*40}
        self.installed.return_value[0]['buildVersion'] = profile['buildVersion']
        # Put the installed login through Setup and resolve its actual data root.
        self.old_runtime.mkdir(parents=True)
        plan.installer.write(self.old_runtime/'identity-build.json', self.binding)
        plan.installer.write(self.old_runtime/'backend-release.json', {
            'identityPolicySha256': plan.installer.sha(self.old_runtime/'identity-build.json'),
        })
        data = Path(plan.qualification.prepare(self.old_runtime, account=self.login))
        layout = runpy.run_path(str(Path(__file__).with_name('u28-fresh-layout2.test.py')))
        layout['product_create'](data)
        plan.qualification.finish(self.old_runtime, account=self.login)
        self.assertEqual(Path(plan.identity_selection.select(self.old_runtime, account=self.login)['root']), data)
        prior_raw = plan.installer.encoded(self.outgoing)
        previous = (None, sha256(prior_raw).hexdigest(), '2'*64+':'+'3'*40)
        prepared_package = runpy.run_path(str(Path(__file__).with_name('installer-joined-package.fixture.py')))['prepared_package']
        with (patch.object(plan.installer, 'verify_package', self.real_package_verifier),
              prepared_package(self.root/'joined', self.binding, previous_digest=previous[1],
                               previous_profile=profile) as built):
            incoming, manifest, _, members = built
            inputs = issuer._VerifiedHistoryInputs(self.home, self.applications, manifest, self.outgoing,
                                                    incoming, previous, None)
            options = dict(helper=incoming[2], previous_package=None, previous_sha=previous[1],
                           previous_helper=previous[2], adopt=False, move=False, verified_start=inputs)
            with patch.object(issuer, 'review_enrolled_history', return_value='history-verified') as history:
                result = plan._inspect_pair(*incoming[:2], sealed_members=members, **options)
                self.assertEqual((result['path'], result['status']), ('update', 'plan-only'), result)
                history.assert_called_once()
                changed_members = {**members, DESCRIPTION_MEMBER: members[DESCRIPTION_MEMBER]+b' '}
                blocked = plan._inspect_pair(*incoming[:2], sealed_members=changed_members, **options)
                self.assertEqual(blocked['blockers'], ['PACKAGE_UNVERIFIED'])
                profile['productTree'] = '9'*40
                blocked = plan._inspect_pair(*incoming[:2], sealed_members=members, **options)
                self.assertEqual(blocked['blockers'], ['PREVIOUS_INSTALL_UNVERIFIED', 'LIVE_UPDATES_DISABLED'])
                history.assert_called_once()

    def installed_69194_pair(self):
        self.pair()
        self.outgoing['releaseProfile']['buildVersion'] = '69194'
        self.incoming['releaseProfile']['buildVersion'] = '69195'
        self.installed.return_value = (
            {'status': 'PASS', 'releaseID': 'fixture-69193', 'buildVersion': '69194'}, {}, self.old_runtime)

    def test_fresh_and_move_are_read_only_handoffs(self):
        before = sorted(p.relative_to(self.root) for p in self.root.rglob('*'))
        fresh = self.inspect()
        self.assertEqual(fresh, {'schema': 1, 'path': 'fresh', 'status': 'plan-only',
                                 'incomingBuild': '69194', 'installedBuild': None, 'blockers': [],
                                 'zVid': plan.zvid_preflight()})
        fresh_page = plan.render_html(fresh)
        self.assertIn('Finish Setup first so your workspace is ready.', fresh_page)
        self.assertIn('This check made no changes. See the zeroOS FAQ on GitHub.', fresh_page)
        self.assertNotIn('supplied this package', fresh_page)
        self.assertIn('<dt>Currently installed</dt><dd>Not installed yet</dd>', fresh_page)
        self.assertIn('<dt>New version</dt><dd>69194</dd>', fresh_page)
        move = self.inspect(move=True)
        self.assertEqual(move['path'], 'move')
        move_page = plan.render_html(move)
        self.assertIn('This computer will receive your workspace from an encrypted backup.', move_page)
        self.assertIn('On this computer, restore that backup in Backup &amp; Recovery.', move_page)
        self.assertIn('You’ll be asked to approve this computer before it can reconnect.', move_page)
        self.assertEqual(before, sorted(p.relative_to(self.root) for p in self.root.rglob('*')))
        self.installed.assert_not_called()
        self.off.assert_not_called()

    def test_verified_package_reports_reviewed_zvid_and_supported_host(self):
        self.incoming['zVid'] = {**plan.installer.ZVID_PIN, 'regularBytes': 100}
        host = self.mock(plan, 'supports_zvid', return_value=False)
        refused = self.inspect()
        self.assertEqual(refused['blockers'], ['ZVID_MAC_UNSUPPORTED'])
        self.assertEqual(refused['zVid']['package'], 'verified-in-paired-package')
        self.assertIn('macOS 27.2', plan.render_html(refused))
        host.return_value = True
        report = self.inspect()
        self.assertFalse(report['blockers'])
        rendered = plan.render_html(report)
        self.assertIn('zVid version 0.2.6 is included and verified in this package.', rendered)
        self.assertNotIn('needs a separately verified package', rendered)

    def test_offline_omlx_preflight_identifies_exact_bytes_and_refuses_replacement_links(self):
        image = self.root/'arbitrary-copy-name.dmg'
        image.write_bytes(b'trusted synthetic disk image')
        pin = {'schema':2, 'arch':'arm64', 'platform':'darwin', 'version':'0.8.2',
               'artifactSha256':plan.sha256(image.read_bytes()).hexdigest()}
        report = self.inspect()
        report['omlxFile'] = plan.inspect_omlx_file(image, pin)
        self.assertEqual(report['omlxFile'], {'state':'matches-pinned-image', 'testedVersion':'0.8.2'})
        self.assertIn('The file matches the tested image', plan.render_html(report))
        image.write_bytes(b'changed')
        self.assertEqual(plan.inspect_omlx_file(image, pin)['state'], 'unrecognized-image')
        alias = self.root/'aliased.dmg'
        alias.symlink_to(image)
        self.assertEqual(plan.inspect_omlx_file(alias, pin)['state'], 'unavailable')

    def test_update_and_adoption_require_exact_installed_release_and_off_proof(self):
        self.pair()
        self.assertEqual(self.inspect()['blockers'], ['PREVIOUS_PACKAGE_REQUIRED', 'LIVE_UPDATES_DISABLED'])
        self.assertEqual(self.matched()['path'], 'update')
        self.installed.assert_called_with(self.home, self.applications, trusted=self.outgoing)
        self.off.assert_called_with(self.home, self.old_runtime, self.binding, self.outgoing)
        self.assertEqual(self.matched(adopt=True)['path'], 'adopt')
        self.assertEqual(self.inspect(move=True)['blockers'], ['MOVE_DESTINATION_OCCUPIED'])
        self.off.return_value = {'status': 'UNKNOWN'}
        refused = self.matched()
        self.assertEqual(refused['blockers'], ['OFF_NOT_PROVEN', 'LIVE_UPDATES_DISABLED'])
        paused = plan.render_html(refused)
        self.assertIn('The installer couldn’t confirm that zeroOS shut down.', paused)
        self.assertNotIn('open this installer again', paused)
        with patch.object(plan.installer_update_policy, 'LIVE_UPDATES_ENABLED', True):
            active = self.matched()
            self.assertEqual(active['blockers'], ['OFF_NOT_PROVEN'])
            self.assertIn('Use Shut down in zeroOS, then run the update check again.', plan.render_html(active))
        self.port.assert_not_called()

    def test_verified_update_and_adoption_previews_still_show_the_production_pause(self):
        self.pair()
        for adopt in (False, True):
            with self.subTest(adopt=adopt):
                report = self.matched(adopt=adopt)
                self.assertEqual(report['status'], 'blocked')
                self.assertEqual(report['blockers'], ['LIVE_UPDATES_DISABLED'])
                page = plan.render_html(report)
                self.assertIn('This check could not confirm that this package is authorized for this update.', page)
                # Owner L310: the FAQ pointer, never "Ask the person who supplied it".
                self.assertIn('authorized for this update. See the zeroOS FAQ on GitHub.', page)
                self.assertNotIn('continue in the zeroOS Installer', page)
                self.assertIn('<dt>Currently installed</dt><dd>69193</dd>', page)

    def test_missing_69194_backup_is_shown_before_update_with_the_pause(self):
        self.installed_69194_pair()
        for adopt in (False, True):
            with self.subTest(adopt=adopt):
                report = self.matched(adopt=adopt)
                self.assertEqual(report['status'], 'blocked')
                self.assertEqual(report['blockers'], ['ROLLBACK_BACKUP_REQUIRED', 'LIVE_UPDATES_DISABLED'])
                page = plan.render_html(report)
                self.assertIn(html.escape(plan.ROLLBACK_BACKUP_69194), page)
                self.assertNotIn('continue in the zeroOS Installer', page)
                self.assertNotIn(str(self.root), page)

    def test_verified_69194_backup_disables_only_the_backup_blocker(self):
        self.installed_69194_pair()
        previous_selection = {'root': str(self.root / 'prior-scope')}
        selection = {'root': str(self.root / 'data')}
        self.mock(plan.identity_selection, '_selected', new=previous_selection)

        def select_runtime(_runtime):
            plan.identity_selection._selected = selection
            return selection

        select = self.mock(plan.identity_selection, 'select', side_effect=select_runtime)
        verify = self.mock(plan, 'require_69194_backup', return_value=object())
        self.assertEqual(self.matched()['blockers'], ['LIVE_UPDATES_DISABLED'])
        select.assert_called_once_with(self.old_runtime)
        verify.assert_called_once_with(selection)
        self.assertIs(plan.identity_selection._selected, previous_selection)
        with patch.object(plan.installer_update_policy, 'LIVE_UPDATES_ENABLED', True):
            available = self.matched()
            self.assertEqual(available['status'], 'plan-only')
            self.assertEqual(available['blockers'], [])
            verify.side_effect = plan.RollbackBackupRefusal('private-sensitive-marker')
            refused = self.matched()
            self.assertEqual(refused['status'], 'blocked')
            self.assertEqual(refused['blockers'], ['ROLLBACK_BACKUP_REQUIRED'])
            rendered = plan.render_html(refused)
            self.assertIn(html.escape(plan.ROLLBACK_BACKUP_69194), rendered)
            self.assertNotIn('private-sensitive-marker', rendered)
            self.assertNotIn(str(self.root), rendered)
            self.assertIs(plan.identity_selection._selected, previous_selection)

    def test_backup_gate_is_scoped_to_a_newer_update_from_verified_69194(self):
        verify = self.mock(plan, 'require_69194_backup', side_effect=AssertionError('unexpected backup access'))
        self.assertEqual(self.inspect()['path'], 'fresh')
        self.installed_69194_pair()
        self.incoming['releaseProfile']['buildVersion'] = '69194'
        self.assertIn('SAME_BUILD', self.matched()['blockers'])
        self.incoming['releaseProfile']['buildVersion'] = '69195'
        self.installed.return_value = (
            {'status': 'PASS', 'releaseID': 'fixture-69193', 'buildVersion': '69193'}, {}, self.old_runtime)
        self.outgoing['releaseProfile']['buildVersion'] = '69193'
        self.assertEqual(self.matched()['blockers'], ['LIVE_UPDATES_DISABLED'])
        verify.assert_not_called()

    def test_scoped_grant_allows_only_update_and_keeps_backup_and_off_checks(self):
        self.installed_69194_pair()
        backup = self.mock(plan, '_rollback_backup_blocker', return_value=('ROLLBACK_BACKUP_REQUIRED',))
        allowed = self.mock(plan.installer_update_policy, 'allows_scoped_update', return_value=True)
        self.assertEqual(self.matched()['blockers'], ['ROLLBACK_BACKUP_REQUIRED'])
        allowed.assert_called_once_with(self.package, (self.previous, 'b'*64, 'previous-pin'),
                                        self.incoming, self.outgoing)
        allowed.reset_mock()
        self.assertEqual(self.matched(adopt=True)['blockers'], ['ROLLBACK_BACKUP_REQUIRED', 'LIVE_UPDATES_DISABLED'])
        allowed.assert_not_called()
        backup.return_value = ()
        self.off.return_value = {'status': 'UNKNOWN'}
        self.assertEqual(self.matched()['blockers'], ['OFF_NOT_PROVEN'])

    def test_signed_update_plan_shows_remounted_history_before_approval(self):
        from installer_maintenance_engine import place_record, private_directory
        self.pair()
        self.incoming['cutover'] = {}
        self.mock(plan.installer_update_policy, 'allows_scoped_update', return_value=True)
        root = self.home / plan.installer.SUPPORT / 'installer-cutover'
        history = root / 'maintenance-history'
        root.mkdir(mode=0o700, parents=True)
        history.mkdir(mode=0o700)
        device, inode = private_directory(root)
        place_record(history / ('a'*32 + '.json'), {'schema': 1, 'root': [device, inode]})
        control = self.matched()
        self.assertEqual((control['status'], control['blockers']), ('plan-only', []))
        record = history / ('b'*32 + '.json')
        place_record(record, {'schema': 1, 'root': [device + 1, inode]})
        before = record.read_bytes()
        result = self.matched()
        self.assertEqual(result['status'], 'blocked')
        self.assertEqual(result['blockers'], ['MAINTENANCE_ROOT_CHANGED'])
        self.assertIn(plan.BLOCKERS['MAINTENANCE_ROOT_CHANGED'], plan.render_html(result))
        self.assertEqual(record.read_bytes(), before)

    def test_signed_update_plan_refuses_unreadable_history_without_following_links(self):
        self.pair()
        self.incoming['cutover'] = {}
        self.mock(plan.installer_update_policy, 'allows_scoped_update', return_value=True)
        root = self.home / plan.installer.SUPPORT / 'installer-cutover'
        root.mkdir(mode=0o700, parents=True)
        history = root / 'maintenance-history'
        history.mkdir(mode=0o700)
        (history / ('c'*32 + '.json')).symlink_to(self.root / 'missing')
        self.assertEqual(self.matched()['blockers'], ['MAINTENANCE_HISTORY_UNAVAILABLE'])

    def test_same_build_and_older_package_refuse(self):
        self.pair()
        self.incoming['releaseProfile']['buildVersion'] = '69193'
        self.assertEqual(self.matched()['blockers'], ['SAME_BUILD', 'LIVE_UPDATES_DISABLED'])
        self.incoming['releaseProfile']['buildVersion'] = '69192'
        older = self.matched()
        self.assertEqual(older['blockers'], ['OLDER_PACKAGE', 'LIVE_UPDATES_DISABLED'])
        page = plan.render_html(older)
        self.assertIn('Use a newer package that supports the installed version.', page)
        self.assertNotIn('Use Recovery to return', page)
        self.off.assert_not_called()

    def test_bound_account_and_workspace_refuse_incompatible_updates(self):
        self.incoming['releaseProfile']['identity']['account'] = 'different-target'
        self.assertEqual(self.inspect(move=True)['blockers'], ['PACKAGE_SCOPE'])
        self.incoming['releaseProfile']['identity'] = self.binding.copy()
        self.pair()
        self.outgoing['releaseProfile']['identity']['workspace'] = 'PriorWorkspace'
        self.assertEqual(self.matched()['blockers'], ['BINDING_CHANGED', 'LIVE_UPDATES_DISABLED'])
        self.outgoing['releaseProfile']['identity']['workspace'] = self.binding['workspace']
        self.outgoing['keyHelper'] = {'fingerprint': 'different-fixture'}
        self.assertEqual(self.matched()['blockers'], ['BINDING_CHANGED', 'LIVE_UPDATES_DISABLED'])
        self.off.assert_not_called()

    def test_partial_apps_dangling_links_and_unverified_pairs_refuse(self):
        (self.applications / 'zeroOS.app').symlink_to(self.root / 'missing')
        self.assertEqual(self.inspect()['blockers'], ['PARTIAL_INSTALL'])
        (self.applications / 'ZER0.app').mkdir()
        self.assertEqual(self.matched()['blockers'], ['ACCOUNT_BINDING', 'LIVE_UPDATES_DISABLED'])
        self.bind_login()
        self.installed.side_effect = ValueError('private-sensitive-marker')
        result = self.matched()
        self.assertEqual(result['blockers'], ['PREVIOUS_INSTALL_UNVERIFIED', 'LIVE_UPDATES_DISABLED'])
        self.assertNotIn('private-sensitive-marker', plan.render_html(result))
        self.assertNotIn(str(self.root), plan.render_html(result))

    def test_existing_workspace_and_incoming_slots_are_not_fresh(self):
        self.assertEqual(self.inspect(adopt=True)['blockers'], ['ADOPTION_NOT_FOUND', 'LIVE_UPDATES_DISABLED'])
        self.assertEqual(self.matched()['blockers'], ['PREVIOUS_PACKAGE_NOT_INSTALLED'])
        workspace = self.home / self.binding['workspace']
        workspace.symlink_to(self.root / 'unknown-workspace')
        self.assertEqual(self.inspect()['blockers'], ['EXISTING_WORKSPACE'])
        self.assertEqual(self.inspect(move=True)['blockers'], ['EXISTING_WORKSPACE'])
        workspace.unlink()
        targets = plan.installer.targets(self.applications, self.home, self.incoming['releaseID'])
        targets['inventory'].parent.mkdir(parents=True)
        targets['inventory'].write_text('unknown')
        self.assertEqual(self.inspect()['blockers'], ['INCOMING_SLOTS_PRESENT'])
        targets['inventory'].unlink()
        (targets['runtime'].parent / 'unselected-old').mkdir()
        self.assertEqual(self.inspect()['blockers'], ['EARLIER_RUNTIME_PRESENT'])

    def test_untrusted_inputs_and_unsupported_host_fail_closed(self):
        self.assertEqual(plan.inspect_plan(self.package, 'different', helper='candidate-pin')['blockers'],
                         ['PACKAGE_UNVERIFIED'])
        self.incoming['localSigning'] = None
        self.assertEqual(self.inspect()['blockers'], ['PACKAGE_SCOPE'])
        self.verifier.reset_mock()
        with patch.object(plan, '_supported_mac', return_value=False):
            self.assertEqual(self.inspect()['blockers'], ['MAC_UNSUPPORTED'])
        self.verifier.assert_not_called()

    def test_space_and_passive_port_observation_report_bounded_failures(self):
        with patch.object(plan.shutil, 'disk_usage', return_value=type('Disk', (), {'free': 500})()):
            short = self.inspect()
            self.assertIn('NO_FREE_SPACE', short['blockers'])
            self.assertIn('Free some space, then run the installation check again.', plan.render_html(short))
        (self.package / 'release-inventory.json').write_text('changed')
        self.port.side_effect = None
        self.port.return_value = {'port': 8787}
        self.assertEqual(self.inspect()['blockers'], ['SPACE_UNAVAILABLE', 'PORTS_BUSY'])
        self.port.side_effect = plan.ObservationError('PROCESS_UNATTRIBUTABLE')
        self.assertIn('PORTS_UNAVAILABLE', self.inspect()['blockers'])

    def test_static_capture_has_no_actions_and_escapes_text(self):
        report = self.inspect()
        report['incomingBuild'] = '<script>hostile</script>'
        rendered = plan.render_html(report)
        self.assertNotIn('<script>', rendered)
        self.assertIn('&lt;script&gt;hostile&lt;/script&gt;', rendered)
        self.assertNotIn('<form', rendered)
        self.assertNotIn('<button', rendered)

    def test_zvid_metadata_is_numeric_and_cannot_authorize_installation(self):
        expected = ('0.2.6', '20261112.2004')
        attempts = [((None, None), 'unknown'), (('0.2.6', '20261312.2004'), 'unknown'),
                    (('0.2.6', '20261112.2400'), 'unknown'), (('0.2.6', '20261112.2360'), 'unknown'),
                    (('0.2.6', '20261112.0000'), 'stale'), (('0.2.6', '20261112.2359'), 'meets-minimum'),
                    (('0.2.6', '20261112.bad'), 'unknown'), (('0.2.6', '20261024.0907'), 'stale'),
                    (('0.2.6', '20261112.0907'), 'stale'), (('0.2.5', '20261112.2010'), 'stale'),
                    (('0.2.6', '20261112.2010'), 'meets-minimum'), (expected, 'meets-minimum')]
        for (version, build), status in attempts:
            with self.subTest(build=build, version=version):
                report = self.inspect(zvid_version=version, zvid_build=build)
                video = report['zVid']
                self.assertEqual((video['minimumVersion'], video['minimumBuild']), expected)
                self.assertEqual(video['status'], status)
                self.assertEqual(video['package'], 'trusted-package-required')
                self.assertIn('zVid needs a separately verified package', plan.render_html(report))


# The real host check, kept before InstallerPlanTests.setUp replaces it with a mock.
REAL_SUPPORTED_MAC = plan._supported_mac
FLOOR_MESSAGE = 'This release requires an Apple silicon computer with macOS 26.2 or later.'


class PlannerMacOSFloorTests(unittest.TestCase):
    """The planner refuses macOS below the shipped 26.2 floor before it checks the package."""
    # Reuse the synthetic fixture without re-running the InstallerPlanTests cases.
    setUp = InstallerPlanTests.setUp
    mock = InstallerPlanTests.mock
    inspect = InstallerPlanTests.inspect

    def host(self, version, *, system='Darwin', machine='arm64'):
        for item in (patch.object(plan, '_supported_mac', REAL_SUPPORTED_MAC),
                     patch.object(plan.platform, 'system', return_value=system),
                     patch.object(plan.platform, 'machine', return_value=machine),
                     patch.object(plan.platform, 'mac_ver', return_value=(version, ('', '', ''), machine))):
            item.start()
            self.addCleanup(item.stop)

    def test_floor_message_names_macos_26_2(self):
        self.assertEqual(plan.BLOCKERS['MAC_UNSUPPORTED'], FLOOR_MESSAGE)

    def test_macos_26_1_and_older_are_refused_before_the_package_check(self):
        for version in ('26.1', '26.1.1', '26.0', '15.7.2', '14.0', '13.6.9', '13.0'):
            with self.subTest(version=version):
                self.host(version)
                self.verifier.reset_mock()
                result = self.inspect()
                self.assertEqual(result['blockers'], ['MAC_UNSUPPORTED'])
                self.assertEqual(result['status'], 'blocked')
                self.verifier.assert_not_called()
                self.assertIn(FLOOR_MESSAGE, plan.render_html(result))

    def test_macos_26_2_and_later_are_accepted(self):
        for version in ('26.2', '26.2.1', '26.3', '26.10', '27.0', '27.2.1', '28.0', '100.0'):
            with self.subTest(version=version):
                self.host(version)
                self.assertTrue(REAL_SUPPORTED_MAC())
                result = self.inspect()
                self.assertNotIn('MAC_UNSUPPORTED', result['blockers'])
                self.verifier.assert_called()

    def test_unreadable_macos_version_fails_closed(self):
        for version in ('', '26', 'unknown', '26.', '.2', '26.2.', '26.2.1.4', ' 26.2', '26.2 ',
                        '26.2beta', '\uff12\uff16.\uff12', '26.2\n'):
            with self.subTest(version=repr(version)):
                self.host(version)
                self.assertFalse(REAL_SUPPORTED_MAC())
                self.assertEqual(self.inspect()['blockers'], ['MAC_UNSUPPORTED'])

    def test_non_arm64_or_non_darwin_host_is_still_refused(self):
        for system, machine in (('Darwin', 'x86_64'), ('Darwin', 'i386'), ('Linux', 'arm64'), ('Windows', 'AMD64')):
            with self.subTest(system=system, machine=machine):
                self.host('27.2.1', system=system, machine=machine)
                self.assertFalse(REAL_SUPPORTED_MAC())
                self.assertEqual(self.inspect()['blockers'], ['MAC_UNSUPPORTED'])

    def test_planner_floor_matches_the_shipped_official_floor(self):
        import installer_official_actions as actions
        self.assertEqual(plan.MACOS_FLOOR, actions.MACOS_FLOOR)
        self.assertEqual(plan.MACOS_FLOOR, (26, 2))


if __name__ == '__main__':
    unittest.main()
