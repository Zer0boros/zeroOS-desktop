"""Issuer-side fixed delivery layout, with synthetic process and signature observations."""
from contextlib import ExitStack
from hashlib import sha256
import os
from pathlib import Path
import plistlib
import runpy
import tempfile
import unittest
from unittest.mock import patch

import installer_finder_delivery as carrier
import installer_signing_trust as trust
import installer_public_delivery as delivery

SIGNING = runpy.run_path(str(Path(__file__).with_name('installer-public-native-trust.test.py')))['signing']


class PublicDeliveryBindingTests(unittest.TestCase):
    def setUp(self):
        scope = tempfile.TemporaryDirectory(prefix='zeroos-delivery-binding-')
        self.addCleanup(scope.cleanup)
        self.base = Path(scope.name).resolve()
        self.outer = self.base/'AppTranslocation'/'new mount'/'d'/'Install zeroOS.app'
        self.parent = self.outer/'Contents/Resources/Installer'
        self.payload = self.parent/'payload'
        self.entry = self.payload/'ZeroOSInstaller.app/Contents/MacOS/installer-entry'
        self.entry.parent.mkdir(parents=True)
        self.entry.write_bytes(b'fixture executable')
        self.entry.chmod(0o755)
        self.manifest = self.payload/'installation-package.json'
        self.raw = b'{ "fixture": "sealed" }\n'
        self.pin = sha256(self.raw).hexdigest()
        self.manifest.write_bytes(self.raw)
        self.bundle = self.parent/carrier.CARRIER
        self.info = self.bundle/'Contents/Info.plist'
        self.info.parent.mkdir(parents=True)
        self.info.write_bytes(plistlib.dumps({**carrier.META, 'CFBundleVersion':'2',
            'IncomingManifestSHA256':self.pin}, fmt=plistlib.FMT_BINARY))
        self.expected = SIGNING()
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.process = stack.enter_context(patch.object(delivery, 'process_identity',
            return_value={'executable':str(self.entry), 'pid':os.getpid(), 'uid':os.getuid()}))
        self.outer_signature = stack.enter_context(patch.object(delivery, 'verify_official_artifact'))
        self.own = stack.enter_context(patch.object(delivery.public_signing, '_native_issuer_team',
                                                  return_value=self.expected['team']))
        self.signature = stack.enter_context(patch.object(carrier, 'verify_official_carrier_signature'))

    def read(self):
        with delivery._held_delivery(self.expected) as observed:
            return observed.raw

    def test_raw_carrier_alone_cannot_select_an_enrolled_manifest(self):
        # A separately valid installer file is insufficient without the running
        # issuer's embedded release inputs and the installed history owner.
        with self.assertRaises((trust.SigningTrustError, TypeError)):
            delivery.read_issuer_delivery_manifest(self.expected)

    def _supplied_inputs(self):
        from installer_release_description import DESCRIPTION_MEMBER
        from installer_update_policy import _encoded, _target
        helpers = runpy.run_path(str(Path(__file__).with_name('installer-starting-release.test.py')))
        value = helpers['manifest']()
        value['signing'] = self.expected
        value['keyHelper']['identifier'] = self.expected['identifiers']['helper']
        value['releaseProfile']['buildVersion'] = '69205'
        # B6c-5: the release command requires the release ID to end with -<buildVersion>.
        value['releaseID'] = value['releaseProfile']['releaseID'] = 'zeroos-release-69205'
        members = runpy.run_path(str(Path(__file__).with_name('installer-public-native-trust.test.py')))['candidate_members']()
        from installer_release_description import decode
        description = decode(members[DESCRIPTION_MEMBER])
        description['target'] = _target(value['releaseProfile'], value['runtimeInventorySha256'],
                                        value['matchedManifestSha256'])
        members[DESCRIPTION_MEMBER] = _encoded(description)
        value['releaseDescriptionSHA256'] = sha256(members[DESCRIPTION_MEMBER]).hexdigest()
        contents = self.entry.parents[1]
        resources = contents / 'Resources'
        resources.mkdir()
        (resources/DESCRIPTION_MEMBER).write_bytes(members[DESCRIPTION_MEMBER])
        (contents/'Info.plist').write_bytes(plistlib.dumps({'CFBundleVersion':'2'}))
        profile = b'synthetic all-devices profile'
        (contents/'embedded.provisionprofile').write_bytes(profile)
        value['cutover'] = {'issuerCDHash':'6'*40, 'issuerSHA256':sha256(self.entry.read_bytes()).hexdigest(),
                            'issuerProfileSHA256':sha256(profile).hexdigest()}
        return value, members

    def _publish_bytes(self, raw):
        self.manifest.write_bytes(raw)
        fields = {**carrier.META, 'CFBundleVersion':'2', 'IncomingManifestSHA256':sha256(raw).hexdigest()}
        self.info.write_bytes(plistlib.dumps(fields,fmt=plistlib.FMT_BINARY))

    def _bound(self, members):
        with delivery._held_delivery(self.expected) as opened:
            return delivery._bound_issuer(opened, members)

    def test_sealed_product_target_and_running_engine_use_separate_versions(self):
        value, members = self._supplied_inputs()
        self._publish_bytes(delivery.installation.encoded(value))
        with (patch('installer_starting_release._validate_official_helper_pin'),
              patch.object(delivery, 'self_cdhash', return_value=value['cutover']['issuerCDHash']) as live,
              patch.object(delivery, 'verify_public_issuer') as code):
            parsed, package, verified = self._bound(members)
        self.assertEqual(parsed, value)
        self.assertEqual(package[0], self.payload)
        self.assertEqual(parsed['releaseProfile']['buildVersion'], '69205')
        self.assertEqual((verified['engine'],verified['executableSHA256']), (2,value['cutover']['issuerSHA256']))
        live.assert_called_once_with(hardened=True)
        self.assertEqual(code.call_args.kwargs['observed_identity'], ('2',value['cutover']['issuerCDHash']))
        self.assertEqual(self.outer_signature.call_args.args[-2:], ('outer',self.outer))

    def _check_fixture_with_local_observations(self, value, members):
        with (patch('installer_starting_release._validate_official_helper_pin'),
              patch.object(delivery, 'self_cdhash', return_value=value['cutover']['issuerCDHash']),
              patch.object(delivery, 'verify_public_issuer')):
            return self._bound(members)

    def test_manifest_must_pin_the_frozen_release_description(self):
        value, members = self._supplied_inputs()
        self._publish_bytes(delivery.installation.encoded(value))
        self._check_fixture_with_local_observations(value, members)
        changed = {**value, 'releaseDescriptionSHA256': 'd' * 64}
        self.assertNotEqual(changed['releaseDescriptionSHA256'], value['releaseDescriptionSHA256'])
        self._publish_bytes(delivery.installation.encoded(changed))
        with self.assertRaises(trust.SigningTrustError):
            self._check_fixture_with_local_observations(changed, members)

    def test_resources_description_must_equal_the_frozen_member(self):
        from installer_release_description import DESCRIPTION_MEMBER
        value, members = self._supplied_inputs()
        self._publish_bytes(delivery.installation.encoded(value))
        self._check_fixture_with_local_observations(value, members)
        mirror = self.entry.parents[1] / 'Resources' / DESCRIPTION_MEMBER
        mirror.write_bytes(members[DESCRIPTION_MEMBER] + b'\n')
        with self.assertRaises(trust.SigningTrustError):
            self._check_fixture_with_local_observations(value, members)

    def test_public_issuer_engine_one_refuses(self):
        value, members = self._supplied_inputs()
        self._publish_bytes(delivery.installation.encoded(value))
        self._check_fixture_with_local_observations(value, members)
        info = self.entry.parents[1] / 'Info.plist'
        info.write_bytes(plistlib.dumps({'CFBundleVersion': '1'}))
        with self.assertRaises(trust.SigningTrustError):
            self._check_fixture_with_local_observations(value, members)

    def test_other_carrier_release_does_not_match_the_running_issuers_product_target(self):
        from copy import deepcopy
        value, members = self._supplied_inputs()
        with (patch('installer_starting_release._validate_official_helper_pin'),
              patch.object(delivery, 'self_cdhash', return_value=value['cutover']['issuerCDHash']),
              patch.object(delivery, 'verify_public_issuer')):
            self._publish_bytes(delivery.installation.encoded(value))
            self._bound(members)
            for other in ('69204', '69206'):
                with self.subTest(build=other):
                    changed = deepcopy(value)
                    changed['releaseProfile']['buildVersion'] = other
                    self._publish_bytes(delivery.installation.encoded(changed))
                    with self.assertRaises(trust.SigningTrustError):
                        self._bound(members)

    def test_duplicate_extra_and_noncanonical_public_manifest_are_refused(self):
        value, members = self._supplied_inputs()
        raw = delivery.installation.encoded(value)
        with (patch('installer_starting_release._validate_official_helper_pin'),
              patch.object(delivery, 'self_cdhash', return_value=value['cutover']['issuerCDHash']),
              patch.object(delivery, 'verify_public_issuer')):
            self._publish_bytes(raw)
            self._bound(members)
            for label, other in [('duplicate', b'{"schema":3,'+raw[1:]),
                                 ('extra', delivery.installation.encoded({**value,'another':0})),
                                 ('spacing', raw+b' ')]:
                with self.subTest(metadata=label):
                    self._publish_bytes(other)
                    with self.assertRaises(trust.SigningTrustError):
                        self._bound(members)

    def test_issuer_executable_code_identity_and_embedded_profile_are_all_pinned(self):
        from copy import deepcopy
        value, members = self._supplied_inputs()
        with (patch('installer_starting_release._validate_official_helper_pin'),
              patch.object(delivery, 'self_cdhash', return_value=value['cutover']['issuerCDHash']),
              patch.object(delivery, 'verify_public_issuer')):
            self._publish_bytes(delivery.installation.encoded(value))
            self._bound(members)
            for field in value['cutover']:
                with self.subTest(field=field):
                    changed = deepcopy(value)
                    changed['cutover'][field] = 'a'*len(changed['cutover'][field])
                    self._publish_bytes(delivery.installation.encoded(changed))
                    with self.assertRaises(trust.SigningTrustError):
                        self._bound(members)

    def test_outer_seal_refusal_stops_before_reading_any_package(self):
        self.outer_signature.side_effect = trust.SigningTrustError('invalid fixture outer')
        with self.assertRaises(trust.SigningTrustError):
            self.read()
        self.signature.assert_not_called()

    def test_unsigned_helper_schema_still_refuses_in_the_standalone_closure(self):
        value, members = self._supplied_inputs()
        self._publish_bytes(delivery.installation.encoded(value))
        with patch.object(delivery, 'verify_public_issuer') as verify:
            with self.assertRaises(trust.SigningTrustError):
                self._bound(members)
        verify.assert_not_called()

    def test_exact_carrier_and_manifest_selected_from_running_entry(self):
        self.assertEqual(self.read(), self.raw)
        expected = delivery.public_signing.public_signing_line(self.expected)
        self.assertEqual(self.signature.call_args.args, (expected, self.bundle, self.pin))
        self.assertGreaterEqual(self.own.call_count, 1)
        self.assertTrue(all(call.args == (trust.official_requirement(expected, 'issuer'),)
                            for call in self.own.call_args_list))
        self.assertTrue(all(call.args == (os.getpid(),) for call in self.process.call_args_list))
        self.assertGreaterEqual(self.process.call_count, 1)

    def test_manifest_digest_must_match_and_source_is_snapshot_bytes(self):
        selected = self.read()
        self.manifest.write_bytes(self.raw+b' ')
        with self.assertRaises(trust.SigningTrustError):
            self.read()
        self.assertEqual(selected, self.raw)

    def test_bytes_selected_by_the_name_must_also_belong_to_the_held_file(self):
        # Fault injection at the boundary between the two read owners. A
        # named read that sampled the correct bytes from a different object
        # must not authenticate the different manifest pinned at entry.
        self.manifest.write_bytes(b'a different held manifest')
        with patch.object(delivery, 'immutable_input', return_value=self.raw):
            with self.assertRaises(trust.SigningTrustError):
                self.read()

    def test_identity_failures_cannot_read_manifest(self):
        with patch.object(delivery, 'immutable_input', side_effect=AssertionError('manifest read')):
            self.own.return_value = 'WRONGTEAM0'
            with self.assertRaises(trust.SigningTrustError):
                self.read()
            self.signature.assert_not_called()
            self.process.assert_not_called()
            self.own.return_value = self.expected['team']
            self.signature.side_effect = trust.SigningTrustError('invalid test carrier')
            with self.assertRaises(trust.SigningTrustError):
                self.read()

    def test_caller_cannot_redirect_issuer_or_select_nearby_package(self):
        nearby = self.base/'incoming/ZeroOSInstaller.app/Contents/MacOS/installer-entry'
        nearby.parent.mkdir(parents=True)
        nearby.write_bytes(b'fixture executable')
        for path in (nearby, self.entry.with_name('other'), Path('Install zeroOS.app/installer-entry'),
                     self.base/'Other Installer.app'/self.entry.relative_to(self.outer)):
            with self.subTest(path=path):
                self.process.return_value['executable'] = str(path)
                with self.assertRaises(trust.SigningTrustError):
                    self.read()
        self.signature.assert_not_called()
        with self.assertRaises(TypeError):
            delivery.read_issuer_delivery_manifest(self.expected, self.outer)

    def test_symlink_manifest_entry_ancestors_and_carrier_are_refused(self):
        for path in (self.manifest, self.entry, self.entry.parent, self.payload, self.bundle, self.info, self.outer):
            with self.subTest(path=path):
                old = path.with_name(path.name+'-old')
                path.rename(old)
                try:
                    path.symlink_to(old)
                    with self.assertRaises(trust.SigningTrustError):
                        self.read()
                finally:
                    path.unlink()
                    old.rename(path)

    def test_unsafe_manifest_type_permissions_links_and_size_refuse(self):
        self.manifest.unlink()
        for kind in ('directory','fifo','empty','writable','two-links','oversize'):
            with self.subTest(kind=kind):
                if kind == 'directory':
                    self.manifest.mkdir()
                elif kind == 'fifo':
                    os.mkfifo(self.manifest)
                else:
                    self.manifest.write_bytes(b'' if kind == 'empty' else self.raw)
                    if kind == 'writable':
                        self.manifest.chmod(0o666)
                    if kind == 'two-links':
                        os.link(self.manifest, self.base/'second')
                    if kind == 'oversize':
                        with self.manifest.open('r+b') as out:
                            out.truncate(4*1024*1024 + 1)
                try:
                    with self.assertRaises(trust.SigningTrustError):
                        self.read()
                finally:
                    if kind == 'directory':
                        self.manifest.rmdir()
                    else:
                        self.manifest.unlink()

        self.manifest.write_bytes(self.raw)
        os.link(self.entry, self.base/'linked-entry')
        with self.assertRaises(trust.SigningTrustError):
            self.read()

    def test_equal_byte_replacements_during_carrier_check_refuse(self):
        for path in (self.manifest, self.entry, self.info):
            with self.subTest(path=path):
                def replaces(*args, **kwargs):
                    other = path.with_name('replacement')
                    other.write_bytes(path.read_bytes())
                    other.chmod(path.stat().st_mode & 0o777)
                    other.replace(path)
                self.signature.side_effect = replaces
                with self.assertRaises(trust.SigningTrustError):
                    self.read()

    def test_group_writable_package_directories_are_unavailable(self):
        for folder in (self.parent, self.payload):
            with self.subTest(folder=folder.name):
                mode = folder.stat().st_mode & 0o777
                folder.chmod(mode | 0o020)
                try:
                    with self.assertRaises(trust.SigningTrustError):
                        self.read()
                finally:
                    folder.chmod(mode)

    def test_detached_ancestor_is_still_refused_after_a_valid_observation(self):
        parent = self.base/'AppTranslocation'
        previous = self.base/'previous-mount'
        def make_new_root(*args):
            parent.rename(previous)
            parent.mkdir()
            # All sealed bundle members stay in place under the same directory.
            # Only the unsealed ancestor has changed identity for this observation.
            (previous/'new mount').rename(parent/'new mount')
        self.signature.side_effect = make_new_root
        with self.assertRaises(trust.SigningTrustError):
            self.read()

    def test_final_unsealed_ancestor_identity_must_match_held_descriptor(self):
        before = self.base.stat()
        real_stat = os.stat
        def final_identity(name, *args, **kwargs):
            result = real_stat(name, *args, **kwargs)
            if name == self.base.name and self.signature.called and os.path.samestat(result, before):
                return os.stat_result((result.st_mode, before.st_ino+1, *tuple(result)[2:]))
            return result
        with patch.object(os, 'stat', side_effect=final_identity):
            with self.assertRaises(trust.SigningTrustError):
                self.read()

    def test_held_carrier_metadata_must_match_the_bytes_seen_by_the_signature_reader(self):
        original = self.info.read_bytes()
        same_fields = plistlib.dumps(dict(reversed(list(plistlib.loads(original).items()))),
                                    fmt=plistlib.FMT_BINARY, sort_keys=False)
        self.assertNotEqual(original, same_fields)
        named_read = carrier.immutable_input
        def observations(path, **kwargs):
            return same_fields if path == self.info else named_read(path, **kwargs)
        with patch.object(carrier, 'immutable_input', side_effect=observations):
            with self.assertRaises(trust.SigningTrustError):
                self.read()

    def test_unrecognised_metadata_field_refuses_before_carrier_signature(self):
        info = plistlib.loads(self.info.read_bytes())
        self.info.write_bytes(plistlib.dumps({**info, 'UnrecognisedField': 'fixture'}, fmt=plistlib.FMT_BINARY))
        with self.assertRaises(trust.SigningTrustError):
            self.read()
        self.signature.assert_not_called()

    def test_running_executable_and_user_are_rechecked_before_return(self):
        original = self.process.return_value.copy()
        changed = {**original, 'executable':str(self.base/'elsewhere')}
        self.process.side_effect = (original, changed)
        with self.assertRaises(trust.SigningTrustError):
            self.read()
        self.process.side_effect = None
        self.process.return_value = {**original, 'uid':os.getuid()+1}
        self.signature.reset_mock()
        with self.assertRaises(trust.SigningTrustError):
            self.read()
        self.signature.assert_not_called()

    def test_view_stays_read_only_and_returns_neither_path_nor_package_authority(self):
        paths = (self.manifest, self.info, self.entry, self.payload, self.outer)
        def snapshot():
            return [(p.stat().st_ino, p.stat().st_ctime_ns, p.stat().st_mtime_ns) for p in paths]
        before = snapshot()
        self.assertIs(type(self.read()), bytes)
        self.assertEqual(snapshot(), before)
        self.entry.chmod(0o644)
        with self.assertRaises(trust.SigningTrustError):
            self.read()

    def test_changed_parent_even_with_original_contents_refuses(self):
        def replace_parent(*args, **kwargs):
            old = self.entry.parent.with_name('prior')
            self.entry.parent.rename(old)
            self.entry.parent.mkdir()
            (old/self.entry.name).rename(self.entry)
        self.signature.side_effect = replace_parent
        with self.assertRaises(trust.SigningTrustError):
            self.read()


if __name__ == '__main__':
    unittest.main()
