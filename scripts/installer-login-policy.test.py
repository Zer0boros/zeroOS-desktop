"""Account-free policy and local-login proof for installer readers."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import desktop_release
import identity_selection
import installer_apply
import installer_fresh
import login_binding
import native_installation
import qualification
import release_profile_mint
from native_installation import SUPPORT, installable_profile, installation_lock


class LoginPolicyTests(unittest.TestCase):
    POLICY = {'schema': 2, 'mode': 'production-required', 'scope': 'production',
              'binding': 'login-record-v1', 'namespace': None, 'workspace': 'ZeroOS'}

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir='/private/tmp', prefix='zeroos-login-policy-')
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.login = {'uid': os.getuid(), 'username': 'installtester', 'home': str(self.home)}
        self.old_production = {**{k: v for k, v in self.POLICY.items() if k != 'binding'},
                               'schema': 1, 'uid': os.getuid(), 'account': 'installtester', 'home': str(self.home)}

    def bind(self, login=None):
        expected = login_binding.expected_record(login or self.login, self.POLICY['workspace'])
        with installation_lock(self.home, os.getuid()):
            login_binding.create(expected)

    def test_public_policy_and_native_projection_have_no_account_information(self):
        self.assertEqual(identity_selection.validate_policy(self.POLICY), self.POLICY)
        self.assertEqual(desktop_release.native_identity_policy(self.POLICY), {**self.POLICY, 'namespace': ''})
        self.assertTrue(installable_profile({'schema': 3, 'identity': self.POLICY}))
        self.assertTrue(installable_profile({'schema': 3, 'identity': self.old_production}))
        self.assertEqual(identity_selection.validate_policy(self.old_production), self.old_production)

    def test_public_policy_is_closed_and_cannot_claim_a_package_login(self):
        for changes in ({'account': 'installtester'}, {'uid': 501}, {'home': '/synthetic'}, {'schema': True},
                        {'workspace': 'Desktop'}, {'namespace': ''}, {'binding': 'unknown'}, {'scope': 'preview'}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                identity_selection.validate_policy({**self.POLICY, **changes})
        with self.assertRaisesRegex(ValueError, 'older than'):
            identity_selection.validate_policy({**self.POLICY, 'binding': 'login-record-v2'})

    def test_public_account_requires_the_canonical_record_and_matches_the_actual_login(self):
        with patch.object(identity_selection, 'actual_account', return_value=self.login):
            with self.assertRaises(login_binding.LoginBindingError):
                identity_selection.bound_account(self.POLICY)
            self.assertFalse((self.home/SUPPORT).exists())
            self.bind()
            self.assertEqual(identity_selection.bound_account(self.POLICY), self.login)
            with self.assertRaises(ValueError):
                identity_selection.bound_account({**self.POLICY, 'workspace': 'different'})
            with self.assertRaises(ValueError):
                identity_selection.bound_account(self.POLICY, account={**self.login, 'uid': os.getuid()+1})
            with self.assertRaises(ValueError):
                identity_selection.bound_account(self.POLICY, account={**self.login, 'username': 'different'})

    def test_old_production_is_parse_only_and_exact_preview_still_resolves(self):
        with self.assertRaisesRegex(ValueError, 'This zeroOS was built for one fixed login. Use the zeroOS installer to update it.'):
            identity_selection.bound_account(self.old_production, account=self.login)
        preview = {**self.old_production, 'scope': 'preview', 'namespace': 'zeroos-p2-preview-abc'}
        del preview['workspace']
        self.assertEqual(identity_selection.bound_account(preview, account=self.login), self.login)
        with self.assertRaises(ValueError):
            identity_selection.bound_account(preview, account={**self.login, 'username': 'different'})

    def test_setup_owner_requires_record_and_a_fresh_workspace(self):
        release = self.home/'release'
        workspace = self.home/self.POLICY['workspace']
        with patch.object(qualification, 'production_policy', return_value=self.POLICY):
            with self.assertRaises(login_binding.LoginBindingError):
                qualification.setup_context(release, self.login)
            self.assertFalse(workspace.exists())
            self.bind()
            self.assertEqual(qualification.setup_context(release, self.login)[2], workspace)
            workspace.mkdir()
            with self.assertRaisesRegex(ValueError, 'already exists'):
                qualification.setup_context(release, self.login)
            self.assertEqual(qualification.production_context(release, self.login)[2], workspace)

    def test_recovery_and_deployment_take_the_login_from_its_record(self):
        apps = Path('/Applications')
        manifest = {'releaseProfile': {'schema': 3, 'identity': self.POLICY},
                    'installationProfile': {}, 'localSigning': True}
        with (patch.object(identity_selection, 'actual_account', return_value=self.login),
              patch.object(native_installation, 'deployment_destination', return_value=apps),
              patch.object(qualification, 'require_free_ports') as ports):
            with self.assertRaises(login_binding.LoginBindingError):
                installer_apply._verify_recovery_destination(manifest, self.home, apps)
            self.bind()
            installer_apply._verify_recovery_destination(manifest, self.home, apps)
            for home, destination in ((self.home, self.home/'Applications'), (self.home/'other', apps)):
                with self.subTest(home=home, destination=destination), self.assertRaises(ValueError):
                    installer_apply._verify_recovery_destination(manifest, home, destination)
            with self.assertRaises(ValueError):
                installer_apply._verify_recovery_destination(
                    {**manifest, 'releaseProfile': {'schema': 3, 'identity': self.old_production}}, self.home, apps)
            config = self.home/self.POLICY['workspace']/'.zeroos'
            config.mkdir(parents=True)
            (config/'config.json').write_text('{}')
            native_installation.qualification_destination(manifest, self.home, apps, self.home, os.getuid())
            ports.assert_called_once()
            with self.assertRaises(native_installation.InstallationError):
                native_installation.qualification_destination(manifest, self.home, apps, self.home, os.getuid()+1)

    def test_fresh_package_parse_has_no_record_dependency(self):
        apps = Path('/Applications')
        package = self.home/'fresh-payload'
        release = 'fixture-release'
        (package/'releases'/release).mkdir(parents=True)
        for name in ('zeroOS.app', 'ZER0.app', 'release-inventory.json', 'installation-package.json'):
            (package/name).touch()
        manifest = {'releaseID': release, 'releaseProfile': {'schema': 3, 'identity': self.POLICY},
                    'installationProfile': {}, 'localSigning': True}
        real_directory = native_installation.directory

        def fixture_directory(path):
            return apps if path == apps else real_directory(path)

        with (patch.object(qualification, 'actual_account', return_value=self.login),
              patch.object(native_installation, 'verify_package', return_value=manifest),
              patch.object(native_installation, 'deployment_destination', return_value=apps),
              patch.object(native_installation, 'directory', side_effect=fixture_directory),
              patch.object(login_binding, 'read', side_effect=AssertionError('Check must reach a pending fence'))):
            self.assertEqual(installer_fresh.verified_inputs((package, 'a'*64, 'fixture')),
                             (self.home, apps, manifest))
            manifest['releaseProfile']['identity'] = self.old_production
            with self.assertRaisesRegex(ValueError, 'account-free'):
                installer_fresh.verified_inputs((package, 'a'*64, 'fixture'))
        self.assertFalse((self.home/SUPPORT).exists())

    def test_mint_emits_a_policy_without_login_arguments(self):
        mint = release_profile_mint
        required_hashes = {'scripts/launcher.py': '1'*64, 'scripts/controller_intents.py': '2'*64}
        from installer_owned_native_paths import RELEASE_NATIVE
        import installer_owned_signed_python
        import runpy
        signing = runpy.run_path(str(Path(__file__).with_name('installer-public-native-trust.test.py')))['signing']()
        binding = dict(version='3.12.14',team=signing['team'],native=dict.fromkeys(RELEASE_NATIVE,'a'*64),launcherSha256='b'*64)
        with (patch.object(mint.subprocess, 'check_output', side_effect=['a'*40, 'b'*40]),
              patch.object(mint, 'product_hashes', return_value=required_hashes),
              patch.object(installer_owned_signed_python, 'measure_signed_python', return_value=binding) as measure,
              patch.object(desktop_release, 'resolve_frontend', return_value={'digest': '3'*64, 'helper': self.home}),
              patch.object(desktop_release, 'sha', return_value='4'*64),
              patch.object(desktop_release, 'verify_product_source'),
              patch.object(desktop_release, 'verify_qualified')):
            profile = mint.mint(self.home, 'HEAD', self.home, 'fixture', '69204', self.POLICY['workspace'],official_signing=signing)
        measure.assert_called_once_with(self.home,signing)
        self.assertEqual(profile['ownedPython'],binding)
        self.assertEqual(profile['identity'], self.POLICY)
        self.assertFalse({'uid', 'account', 'home'} & profile['identity'].keys())


if __name__ == '__main__':
    unittest.main()
