"""S1 package admission using synthetic manifests and no native build."""
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import installer_fresh
import native_installation


builder_spec = importlib.util.spec_from_file_location(
    'installer_entry_build', Path(__file__).with_name('installer-entry-build.py'))
builder = importlib.util.module_from_spec(builder_spec)
builder_spec.loader.exec_module(builder)
DESCRIPTION = 'releaseDescriptionSHA256'
DESCRIPTION_BYTES = b'{"schema":2}\n'


class PackageFormTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-package-form-')
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name).resolve()
        self.package = self.home/'package'
        self.package.mkdir()
        self.release = self.home/'fixture'
        self.release.mkdir()
        self.issuer = self.package/'ZeroOSInstaller.app'
        for name in ('zeroOS.app', 'ZER0.app', 'releases', self.issuer.name):
            (self.package/name).mkdir()
        (self.package/'release-inventory.json').touch()
        (self.package/'releases'/self.release.name).mkdir()
        self.manifest = {
            'schema': 2, 'layout': 'application-support', 'releaseID': self.release.name,
            'frontendDigest': '0'*64, 'runtimeInventorySha256': '5'*64,
            'releaseProfile': {'schema': 3, 'identity': {
                'schema': 2, 'mode': 'production-required', 'scope': 'production',
                'binding': 'login-record-v1',
                'namespace': None, 'workspace': 'ZeroOS',
            }},
            'installationProfile': {}, 'apps': {'zeroOS.app': [], 'ZER0.app': []},
            'matchedManifestSha256': '6'*64, 'sourceBinding': {}, 'localSigning': {},
            'cutover': {'issuerCDHash': '1'*40, 'issuerSHA256': '2'*64, 'issuerProfileSHA256': '3'*64},
        }

    def package_args(self):
        raw = json.dumps(self.manifest, sort_keys=True).encode()
        (self.package/'installation-package.json').write_bytes(raw)
        return self.package, sha256(raw).hexdigest(), 'synthetic-helper'

    def fresh_inputs(self, package):
        login = {'uid': os.getuid(), 'username': 'installtester', 'home': str(self.home)}
        apps = Path('/Applications')
        with (patch.object(installer_fresh.qualification, 'actual_account', return_value=login),
              patch.object(native_installation, 'deployment_destination', return_value=apps),
              patch.object(native_installation, 'directory', side_effect=lambda path: Path(path))):
            return installer_fresh.verified_inputs(package)

    def build(self, package):
        # The deliberately wrong output path proves the build reaches its next
        # check without creating an installer or invoking a native tool.
        return builder.build(self.home, self.release, self.release.name, self.home/'bad-output', '-',
                             fresh=True, fresh_package=package, fresh_signer='a'*40)

    def test_same_update_form_bytes_reach_install_and_build(self):
        args = self.package_args()
        before = (self.package/'installation-package.json').read_bytes()
        with patch.object(native_installation, 'verify_package', return_value=self.manifest) as verify:
            home, apps, manifest = self.fresh_inputs(args)
            self.assertEqual((home, apps), (self.home, Path('/Applications')))
            self.assertIs(manifest, self.manifest)
            with self.assertRaisesRegex(ValueError, 'Choose a fresh installer application bundle'):
                self.build(args)
        self.assertEqual([call.args for call in verify.call_args_list], [args, args])
        self.assertEqual((self.package/'installation-package.json').read_bytes(), before)

    def test_previous_dedicated_fresh_form_still_works(self):
        self.issuer.rmdir()
        del self.manifest['cutover']
        args = self.package_args()
        with patch.object(native_installation, 'verify_package', return_value=self.manifest):
            self.assertIs(self.fresh_inputs(args)[2], self.manifest)
            with self.assertRaisesRegex(ValueError, 'Choose a fresh installer application bundle'):
                self.build(args)

    def test_only_exact_top_level_members_are_accepted(self):
        args = self.package_args()
        self.issuer.rmdir()
        with patch.object(native_installation, 'verify_package', return_value=self.manifest):
            with self.assertRaisesRegex(ValueError, 'complete'):
                self.fresh_inputs(args)
            with self.assertRaisesRegex(ValueError, 'complete'):
                self.build(args)
            self.issuer.mkdir()
            (self.package/'unexpected').touch()
            with self.assertRaisesRegex(ValueError, 'complete'):
                self.fresh_inputs(args)
            with self.assertRaisesRegex(ValueError, 'complete'):
                self.build(args)

    def test_existing_kind_one_grant_refused_by_fresh_build_and_install(self):
        self.manifest['activationGrantSHA256'] = '4'*64
        args = self.package_args()
        with patch.object(native_installation, 'verify_package', return_value=self.manifest):
            with self.assertRaisesRegex(ValueError, 'update'):
                self.fresh_inputs(args)
            with self.assertRaisesRegex(ValueError, 'update'):
                self.build(args)

    def test_manifest_recognizes_description_pin_with_cutover(self):
        self.manifest[DESCRIPTION] = '4'*64
        native_installation._validate_package_manifest(self.manifest)

    def test_manifest_keeps_kind_one_pin(self):
        self.manifest['activationGrantSHA256'] = '4'*64
        native_installation._validate_package_manifest(self.manifest)

    def test_manifest_refuses_description_without_cutover_or_with_kind_one(self):
        self.manifest[DESCRIPTION] = '4'*64
        cutover = self.manifest.pop('cutover')
        with self.assertRaisesRegex(ValueError, 'Invalid package manifest'):
            native_installation._validate_package_manifest(self.manifest)
        self.manifest['cutover'] = cutover
        self.manifest['activationGrantSHA256'] = '4'*64
        with self.assertRaisesRegex(ValueError, 'Invalid package manifest'):
            native_installation._validate_package_manifest(self.manifest)

    def test_manifest_stays_closed_and_checks_description_digest_syntax(self):
        self.manifest[DESCRIPTION] = '4'*64
        self.manifest['unknown'] = True
        with self.assertRaisesRegex(ValueError, 'Invalid package manifest'):
            native_installation._validate_package_manifest(self.manifest)
        del self.manifest['unknown']
        self.manifest[DESCRIPTION] = True
        with self.assertRaisesRegex(ValueError, 'Invalid digest'):
            native_installation._validate_package_manifest(self.manifest)

    def test_description_pin_checks_exact_member_bytes_without_parsing(self):
        no_json = b'not json'
        for raw in (DESCRIPTION_BYTES, no_json):
            self.manifest[DESCRIPTION] = sha256(raw).hexdigest()
            native_installation.verify_release_description_pin(self.manifest, raw)
            with self.assertRaisesRegex(ValueError, 'description.*differs'):
                native_installation.verify_release_description_pin(self.manifest, raw+b' ')
        del self.manifest[DESCRIPTION]
        with self.assertRaisesRegex(ValueError, 'Invalid digest'):
            native_installation.verify_release_description_pin(self.manifest, DESCRIPTION_BYTES)

    def assert_repeated_key_refused(self, raw):
        # Pin the exact ambiguous JSON bytes independently of the verifier.
        (self.package/'installation-package.json').write_bytes(raw)
        with (patch('desktop_release.validate_profile',
                    side_effect=AssertionError('Repeated key reached profile verification')) as profile,
              self.assertRaisesRegex(native_installation.InstallationError, '^Invalid package manifest$')):
            native_installation.verify_package(self.package, sha256(raw).hexdigest(), 'synthetic-helper')
        profile.assert_not_called()

    def test_repeated_release_description_pin_refused_before_seam(self):
        raw = json.dumps(self.manifest)[:-1] + f', "{DESCRIPTION}":"bad", "{DESCRIPTION}":"{"4"*64}"'+'}'
        self.assert_repeated_key_refused(raw.encode())

    def test_repeated_manifest_key_refused_before_profile(self):
        raw = json.dumps(self.manifest).replace('"layout":', '"layout":"different","layout":', 1)
        self.assert_repeated_key_refused(raw.encode())

    def test_repeated_nested_role_refused_before_profile(self):
        raw = json.dumps(self.manifest).replace('"issuerCDHash":', '"issuerCDHash":"bad","issuerCDHash":', 1)
        self.assert_repeated_key_refused(raw.encode())

    def test_manifest_digest_and_parser_use_the_same_bytes(self):
        manifest_path = self.package/'installation-package.json'
        root, pin, helper = self.package_args()
        path_read_text = Path.read_text
        original_layout = self.manifest['layout']
        swapped = json.dumps({**self.manifest, 'layout': 'substituted'})

        def second_read(path, *args, **kwargs):
            if path == manifest_path:
                return swapped
            return path_read_text(path, *args, **kwargs)

        with (patch.object(Path, 'read_text', new=second_read),
              patch.object(native_installation, '_validate_package_manifest',
                           side_effect=ValueError('stop after parsing')) as validate,
              self.assertRaisesRegex(ValueError, 'stop after parsing')):
            native_installation.verify_package(root, pin, helper)
        self.assertEqual(validate.call_args.args[0]['layout'], original_layout)

    def test_pinned_description_refused_before_build_or_install_uses_it(self):
        self.manifest[DESCRIPTION] = sha256(DESCRIPTION_BYTES).hexdigest()
        args = self.package_args()
        with patch('desktop_release.validate_profile') as profile:
            with self.assertRaisesRegex(ValueError, 'release description is not supported'):
                installer_fresh.verified_inputs(args)
            with self.assertRaisesRegex(ValueError, 'release description is not supported'):
                self.build(args)
        profile.assert_not_called()


    def description_fixture(self):
        from installer_update_policy import _encoded, _target
        profile = self.manifest['releaseProfile']
        profile.update(releaseID='fixture', buildVersion='69204', productCommit='a'*40, productTree='b'*40)
        start = {'manifestSHA256': 'c'*64, 'buildVersion': '69203', 'productCommit': 'd'*40,
                 'productTree': 'e'*40, 'manifest': 'mac', 'adapter': 'local-69203-v1'}
        row = {'format': 'zeroos-release-description', 'version': 1, 'engine': 1,
               'target': _target(profile, self.manifest['runtimeInventorySha256'],
                                 self.manifest['matchedManifestSha256']),
               'appsPayloadSha256': 'f'*64, 'starts': [start], 'steps': []}
        resource = self.issuer/'Contents/Resources/installer-release-description-v1.json'
        resource.parent.mkdir(parents=True)
        return row, resource, _encoded

    def test_description_binds_package_and_frozen_copy_on_each_check(self):
        row, resource, encode = self.description_fixture()

        def verify(raw, sealed=None, *, early=None):
            resource.write_bytes(raw)
            self.manifest[DESCRIPTION] = sha256(raw).hexdigest()
            with patch('installer_app_payload.apps_payload_sha256', return_value='f'*64):
                return native_installation.verify_sealed_release_description(
                    self.package, self.manifest, {resource.name: raw if sealed is None else sealed},
                    generated={}, early=early)

        initial = encode(row)
        self.assertEqual(verify(initial), initial)
        with self.assertRaisesRegex(ValueError, 'sealed'):
            verify(initial, b'other bytes')
        with self.assertRaisesRegex(ValueError, 'target'):
            verify(encode({**row, 'target': {**row['target'], 'productCommit': '1'*40}}))
        with self.assertRaisesRegex(ValueError, 'app'):
            verify(encode({**row, 'appsPayloadSha256': '1'*64}))
        with self.assertRaisesRegex(ValueError, 'approval'):
            verify(initial, early=b'earlier bytes')
        self.manifest['zVid'] = {}
        with self.assertRaisesRegex(ValueError, 'zVid'):
            verify(initial)

    def test_verified_fresh_package_uses_bound_description_with_no_private_manifest(self):
        from contextlib import ExitStack
        import plistlib
        from desktop_release import native_identity_policy
        from installer_update_policy import _target, grant_path

        row, resource, encode = self.description_fixture()
        proof = self.package/'release-inventory.json'
        self.manifest['runtimeInventorySha256'] = native_installation.sha(proof)
        profile = self.manifest['releaseProfile']
        profile['frontendDigest'] = self.manifest['frontendDigest']
        row['target'] = _target(profile, self.manifest['runtimeInventorySha256'],
                                self.manifest['matchedManifestSha256'])
        raw = encode(row)
        builder._stage_unified_payload(Path(__file__).resolve().parents[1], self.issuer, {resource.name: raw})
        previous_members = {resource.name: raw}
        self.manifest[DESCRIPTION] = sha256(raw).hexdigest()
        self.manifest['installationProfile'] = {
            'layout': 'application-support', 'frontendDigest': profile['frontendDigest'],
            'controllerReleaseSourceSha256': 'd'*64,
        }
        self.manifest['sourceBinding'] = {
            'controllerSourceHashes': {'native/zeroos/ControllerRelease.swift': 'd'*64},
        }
        release = self.package/'releases'/self.release.name
        (release/'scripts').mkdir()
        for name in ('backend-release.json', 'scripts/controller_intents.py', 'scripts/controller_startup.py'):
            (release/name).write_bytes(b'{}')
        config = {'schema': 2, 'layout': 'application-support', 'releaseID': self.release.name,
                  'frontendDigest': profile['frontendDigest'], 'runtimeInventorySha256': native_installation.sha(proof)}
        for key, name in (('backendManifestSha256', 'backend-release.json'),
                          ('controllerIntentsSha256', 'scripts/controller_intents.py'),
                          ('controllerStartupSha256', 'scripts/controller_startup.py')):
            config[key] = native_installation.sha(release/name)
        cutover = {'schema': 1, 'releaseID': self.release.name, 'inventorySHA256': native_installation.sha(proof),
                   'frontendDigest': profile['frontendDigest'], 'issuerCDHash': self.manifest['cutover']['issuerCDHash'],
                   'qualification': False}
        identifiers = dict(zip(native_installation.APPS, native_installation.IDENTIFIERS))
        for app, identifier in identifiers.items():
            resources = self.package/app/'Contents/Resources'
            resources.mkdir(parents=True)
            (resources.parent/'Info.plist').write_bytes(plistlib.dumps({
                'CFBundleIdentifier': identifier, 'CFBundleVersion': profile['buildVersion'],
                'ZeroOSIdentity': native_identity_policy(profile['identity']),
            }))
        native_installation.write(self.package/'zeroOS.app/Contents/Resources/zeroos-controller.json', config)
        native_installation.write(self.package/'zeroOS.app/Contents/Resources/zeroos-cutover.json', cutover)
        native_installation.write(self.package/'ZER0.app/Contents/Resources/zer0-release.json', {
            'schema': 2, 'releaseID': self.release.name, 'frontendDigest': profile['frontendDigest'],
        })
        package = self.package_args()
        with ExitStack() as stack:
            for site, answer in {
                'desktop_release.validate_profile': profile,
                'desktop_release.verify_release': None,
                'local_signing.validate': {'applications': identifiers},
                'local_signing.verify_signed': None,
                'rollback_kit.inventory': [],
                'installer_issuer_profile.verify_profiled_issuer': None,
                'installer_issuer_runtime.verify_portable_runtime': None,
                'installed_controller_handoff.verified_issuer': self.manifest['cutover']['issuerSHA256'],
                'native_installation.helper': None,
                'installer_app_payload.apps_payload_sha256': row['appsPayloadSha256'],
                'native_installation.deployment_destination': None,
            }.items():
                stack.enter_context(patch(site, return_value=answer))
            checked = native_installation.verify_package(*package, sealed_members=previous_members)
            native_installation.verify_fresh_package_form(self.package, checked)
            self.assertEqual(checked, self.manifest)
            grant_path(self.package).write_bytes(b'kind-1')
            with self.assertRaisesRegex(ValueError, 'exactly one update authority'):
                native_installation.verify_package(*package, sealed_members=previous_members)

    def test_resource_without_pin_never_reaches_package_profile(self):
        row, resource, encode = self.description_fixture()
        resource.write_bytes(encode(row))
        root, pin, helper = self.package_args()
        with patch('desktop_release.validate_profile', side_effect=AssertionError('reached profile')):
            with self.assertRaisesRegex(ValueError, 'Unpinned installer release description'):
                native_installation.verify_package(root, pin, helper)

    def test_common_cutover_membership_verifies_single_named_release(self):
        self.package_args()
        (self.package/'releases'/self.release.name).rmdir()
        with self.assertRaisesRegex(ValueError, 'complete'):
            native_installation.verify_update_package_form(self.package, self.manifest)
        (self.package/'releases'/self.release.name).mkdir()
        native_installation.verify_update_package_form(self.package, self.manifest)
        native_installation.verify_fresh_package_form(self.package, self.manifest)
        (self.package/'releases'/'unlisted').mkdir()
        with self.assertRaisesRegex(ValueError, 'complete'):
            native_installation.verify_update_package_form(self.package, self.manifest)
        with self.assertRaisesRegex(ValueError, 'complete'):
            native_installation.verify_fresh_package_form(self.package, self.manifest)

    def test_copied_fresh_package_membership_is_independently_rechecked(self):
        package = self.package_args()
        target = self.home/'copied'
        real_copy = builder.shutil.copytree

        def changed_copy(source, destination, *args, **kwargs):
            copied = real_copy(source, destination, *args, **kwargs)
            if destination == target:
                (target/'extra').touch()
            return copied

        with (patch.object(native_installation, 'verify_package', return_value=self.manifest) as verify,
              patch.object(builder.shutil, 'copytree', side_effect=changed_copy)):
            with self.assertRaisesRegex(ValueError, 'complete installation package'):
                builder._copy_fresh_package(package[0], target, *package[1:])
        verify.assert_called_once_with(target, *package[1:])

    def test_verified_start_compares_digest_and_all_three_profile_fields(self):
        row, resource, encode = self.description_fixture()
        start = row['starts'][0]
        prior = {'releaseProfile': {field: start[field]
                 for field in ('buildVersion', 'productCommit', 'productTree')}}
        members = {resource.name: encode(row)}
        native_installation.verify_description_start(members, start['manifestSHA256'], prior)
        with self.assertRaisesRegex(ValueError, 'not listed'):
            native_installation.verify_description_start(members, '0'*64, prior)
        for field in prior['releaseProfile']:
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'not listed'):
                changed = {'releaseProfile': {**prior['releaseProfile'], field: 'wrong'}}
                native_installation.verify_description_start(members, start['manifestSHA256'], changed)

    def test_legacy_apply_and_finder_do_not_decode_a_description_as_a_grant(self):
        import installer_apply
        import installer_finder
        row, resource, encode = self.description_fixture()
        raw = encode(row)
        resource.write_bytes(raw)
        self.manifest[DESCRIPTION] = sha256(raw).hexdigest()
        package = self.package_args()
        previous = (None, 'b'*64, 'c'*64+':'+'d'*40)
        with (patch.object(installer_apply, 'allows_scoped_update',
                           side_effect=AssertionError('legacy authorization')),
              patch.object(installer_apply, '_open_package',
                           side_effect=AssertionError('legacy package path'))):
            with self.assertRaisesRegex(installer_apply.LiveUpdateDisabled, 'verified starting'):
                installer_apply._verified_apply_inputs(self.home, self.home, package, previous, None, True)
        with patch.object(installer_finder, '_decode', side_effect=AssertionError('legacy grant decoder')):
            self.assertEqual(installer_finder.coordinate('check', None, package, previous, raw)['state'],
                             'blocked')

    def test_null_prior_alone_cannot_enter_legacy_apply_or_local_recovery(self):
        import installer_apply
        from installer_release_description import DESCRIPTION_RESOURCE

        package = self.package_args()
        previous = (None, 'b'*64, 'c'*64+':'+'d'*40)
        self.assertFalse((package[0]/DESCRIPTION_RESOURCE).exists())
        with (patch.object(installer_apply, '_confirm_local_recovery',
                           side_effect=AssertionError('legacy confirmation')),
              patch.object(installer_apply, '_open_package',
                           side_effect=AssertionError('legacy package path'))):
            with self.assertRaisesRegex(installer_apply.LiveUpdateDisabled, 'verified starting'):
                installer_apply._verified_apply_inputs(self.home, self.home, package, previous, None, True)
            with self.assertRaisesRegex(ValueError, 'recovery by its signed installer'):
                installer_apply.recover_local(self.home, self.home, package,
                    'a'*32+'.json', previous=previous)

    def test_staged_unified_resource_comes_from_the_same_member_bytes(self):
        row, resource, encode = self.description_fixture()
        raw = encode(row)
        source = Path(__file__).resolve().parents[1]
        members = {resource.name: raw}
        header = builder._stage_unified_payload(source, self.issuer, members)
        self.assertIn('#define INSTALLER_UNIFIED_PAYLOAD 1', header)
        self.assertEqual(resource.read_bytes(), raw)
        with self.assertRaises(FileExistsError):
            builder._stage_unified_payload(source, self.issuer, members)
        self.assertEqual(resource.read_bytes(), raw)

    def test_carrier_freezes_exact_members_and_refuses_a_second_authority(self):
        import ast
        import base64
        import io
        import zipfile
        row, resource, encode = self.description_fixture()
        raw = encode(row)
        source = Path(__file__).resolve().parents[1]
        program = builder._payload(source, qualification=False, unified_official=True,
                                   release_members={resource.name: raw})
        data = ast.literal_eval(program.splitlines()[0].split('=', 1)[1])
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(data))) as archive:
            self.assertEqual(archive.read(resource.name), raw)
        with self.assertRaisesRegex(ValueError, 'legacy'):
            builder._payload(source, qualification=False, unified_official=True,
                             release_members={resource.name: raw}, activation_grant=b'other authority')
        with self.assertRaisesRegex(ValueError, 'unified'):
            builder._payload(source, qualification=False, release_members={resource.name: raw})

if __name__ == '__main__':
    unittest.main()
