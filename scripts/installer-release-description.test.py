"""Format, custody and carried-source tests for signed release description v1."""
from copy import deepcopy
from hashlib import sha256
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import installer_release_description as description
from installer_update_policy import _decode as decode_kind_one


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii')


def row(**overrides):
    return {
        'manifestSHA256': '1'*64, 'buildVersion': '69204', 'productCommit': '2'*40,
        'productTree': '3'*40, 'manifest': 'mac-or-carried', 'adapter': None, **overrides,
    }


def private_row():
    return row(manifestSHA256='0'*64, buildVersion='69203', manifest='mac', adapter='local-69203-v1')


def release(**overrides):
    return {
        'format': 'zeroos-release-description', 'version': 1, 'engine': 1,
        'target': {
            'releaseID': 'zeroos-release-69205', 'buildVersion': '69205',
            'productCommit': '4'*40, 'productTree': '5'*40,
            'runtimeInventorySha256': '6'*64, 'matchedManifestSha256': '7'*64,
        },
        'appsPayloadSha256': '8'*64,
        'starts': [private_row(), row()],
        'steps': [],
        **overrides,
    }


class SchemaTests(unittest.TestCase):
    def assertInvalid(self, raw):
        with self.assertRaises(description.DescriptionRefusal):
            description.decode(raw)

    def test_roundtrip_and_kind_one_refusal(self):
        value = release()
        raw = encoded(value)
        self.assertEqual(description.decode(raw), value)
        with self.assertRaises(ValueError):
            decode_kind_one(raw)

    def test_closed_top_level_and_nested_keys(self):
        for object_at in (lambda value: value, lambda value: value['target'], lambda value: value['starts'][1]):
            original = object_at(release())
            for key in original:
                value = release()
                del object_at(value)[key]
                with self.subTest(key=key):
                    self.assertInvalid(encoded(value))
            value = release()
            object_at(value)['unexpected'] = 1
            self.assertInvalid(encoded(value))
        for key in ('machineSalt', 'machineDigest', 'issuedAt', 'expiresAt'):
            with self.subTest(legacy_key=key):
                self.assertInvalid(encoded(release(**{key: '0'})))

    def test_refuses_noncanonical_duplicate_malformed_and_non_bytes(self):
        raw = encoded(release())
        for alternative in (
            raw + b'\n', b' ' + raw, raw.replace(b'"engine":1,', b'"engine":1,"engine":1,'),
            raw.replace(b'"engine":1,', b'"engine":true,"engine":1,'),
            json.dumps(release()).encode('ascii'), raw.replace(b'zeroos-release-69205', b'zeroos-rel\xc3\xa9ase'),
            b'\xff', b'[]', b'null', b'', b'['*2000, bytearray(raw), raw.decode('ascii'),
        ):
            with self.subTest(alternative=repr(alternative[:75])):
                self.assertInvalid(alternative)

    def test_refuses_future_versions_and_migrations_plainly(self):
        with self.assertRaisesRegex(description.DescriptionRefusal, 'Use that installer or a newer one'):
            description.decode(encoded(release(version=2)))
        for overrides in ({'engine': 2}, {'steps': [{'from': '69204', 'to': '69205'}]}):
            with self.subTest(overrides=overrides):
                with self.assertRaisesRegex(description.DescriptionRefusal, 'This update needs a newer installer'):
                    description.decode(encoded(release(**overrides)))
        for key, invalid in [('format', 'other'), ('version', True), ('version', 0), ('version', '2'),
                             ('engine', True), ('engine', 0), ('engine', 1.0), ('steps', {})]:
            with self.subTest(key=key, invalid=invalid):
                self.assertInvalid(encoded(release(**{key: invalid})))

    def test_target_and_source_patterns_and_digest(self):
        for key, invalid in {
            'releaseID': 'not/a-release', 'buildVersion': '069205', 'productCommit': 'A'*40,
            'productTree': 'C'*40, 'runtimeInventorySha256': '0'*63, 'matchedManifestSha256': 'g'*64,
        }.items():
            value = release()
            value['target'][key] = invalid
            with self.subTest(target_key=key):
                self.assertInvalid(encoded(value))
        for key, invalid in {
            'manifestSHA256': 'A'*64, 'buildVersion': 69204, 'productCommit': '0'*41, 'productTree': 'g'*40,
        }.items():
            with self.subTest(start_key=key):
                self.assertInvalid(encoded(release(starts=[row(**{key: invalid})])))
        self.assertInvalid(encoded(release(appsPayloadSha256='0'*63)))

    def test_starts_sort_by_digest_unique_and_strictly_precede_target(self):
        for starts in ({}, [row(), private_row()], [row(), row(buildVersion='69199')],
                       [row(buildVersion='69205')], [row(buildVersion='69206')]):
            with self.subTest(starts=starts):
                self.assertInvalid(encoded(release(starts=starts)))
        value = release(starts=[row(buildVersion='9')])
        value['target']['buildVersion'] = '10'
        self.assertEqual(description.decode(encoded(value)), value)
        same_build = release(starts=[row(), row(manifestSHA256='f'*64)])
        self.assertEqual(description.decode(encoded(same_build)), same_build)

    def test_limit_on_count_and_serialized_bytes(self):
        starts = [row(manifestSHA256=f'{number:064x}', buildVersion='1') for number in range(65)]
        value = release(starts=starts[:60])
        value['target']['releaseID'] = 'x'*25
        self.assertEqual(len(encoded(value)), 16*1024)
        self.assertEqual(description.decode(encoded(value)), value)
        value['target']['releaseID'] += 'x'
        self.assertEqual(len(encoded(value)), 16*1024+1)
        self.assertInvalid(encoded(value))

        # Even the smallest 64 rows exceed 16 KiB, so isolate the independent count guard.
        with patch.object(description, 'DESCRIPTION_LIMIT', 32*1024):
            self.assertEqual(len(description.decode(encoded(release(starts=starts[:64])))['starts']), 64)
            self.assertInvalid(encoded(release(starts=starts)))

    def test_mode_and_adapter_are_closed(self):
        for start in (
            row(manifest='other'), row(manifest='mac'), row(adapter='another-adapter'),
            row(adapter='local-69203-v1'), row(manifest='mac', adapter='local-69203-v1'),
            dict(private_row(), manifest='mac-or-carried'),
            row(buildVersion='69203'), row(manifest=[]), row(adapter=[]),
        ):
            with self.subTest(start=start):
                self.assertInvalid(encoded(release(starts=[start])))
        self.assertInvalid(encoded(release(starts=[private_row(), dict(private_row(), manifestSHA256='1'*64)])))


class CleanInstallTests(unittest.TestCase):
    """204 ships for clean installation only: no predecessor rows; 205 lists 204 as its start."""

    def manifest(self):
        return {'releaseProfile': {'releaseID': 'zeroos-release-69204', 'buildVersion': '69204',
                                   'productCommit': '4'*40, 'productTree': '5'*40, 'identity': {}},
                'runtimeInventorySha256': '6'*64, 'matchedManifestSha256': '7'*64}

    def test_clean_install_form_decodes_without_starts_or_carried_members(self):
        value = release(starts=[])
        raw = encoded(value)
        self.assertEqual(description.decode(raw), value)
        description.verify_carried(description.decode(raw), {})
        with self.assertRaises(description.DescriptionRefusal):
            description.verify_carried(description.decode(raw), {description.carried_member('1'*64): b'{}'})

    def test_producer_writes_the_exact_clean_install_bytes_for_the_target(self):
        from installer_update_policy import _target_matches
        manifest = self.manifest()
        raw = description.clean_install_description(manifest, '8'*64)
        value = description.decode(raw)
        self.assertEqual(raw, encoded(value))
        self.assertEqual(value, {
            'format': 'zeroos-release-description', 'version': 1, 'engine': 1,
            'target': {'releaseID': 'zeroos-release-69204', 'buildVersion': '69204', 'productCommit': '4'*40,
                       'productTree': '5'*40, 'runtimeInventorySha256': '6'*64, 'matchedManifestSha256': '7'*64},
            'appsPayloadSha256': '8'*64, 'starts': [], 'steps': []})
        self.assertTrue(_target_matches(value, manifest))
        for bad in ('8'*63, None, 'G'*64):
            with self.subTest(apps=bad), self.assertRaises(description.DescriptionRefusal):
                description.clean_install_description(manifest, bad)
        broken = deepcopy(manifest)
        broken['releaseProfile']['buildVersion'] = '0204'
        with self.assertRaises(description.DescriptionRefusal):
            description.clean_install_description(broken, '8'*64)

    def test_clean_install_form_admits_no_update_start(self):
        import native_installation as installation
        raw = description.clean_install_description(self.manifest(), '8'*64)
        for previous in ('0'*64, '1'*64):
            with self.subTest(previous=previous), self.assertRaises(installation.InstallationError):
                installation.verify_description_start({description.DESCRIPTION_MEMBER: raw}, previous,
                                                      {'releaseProfile': {'buildVersion': '69203'}})

    def test_sealed_issuer_payload_accepts_the_clean_install_form(self):
        import base64, io, re, runpy, zipfile
        root = Path(__file__).resolve().parents[1]
        build = runpy.run_path(str(root/'scripts/installer-entry-build.py'))['_payload']
        trust = runpy.run_path(str(root/'scripts/installer-public-native-trust.test.py'))
        members = {description.DESCRIPTION_MEMBER: description.clean_install_description(self.manifest(), '8'*64)}
        program = build(root, qualification=False, unified_official=True, release_members=members,
                        official_signing=trust['signing']())
        data = re.search(r"DATA='([^']*)'", program).group(1)
        names = zipfile.ZipFile(io.BytesIO(base64.b64decode(data))).namelist()
        self.assertIn(description.DESCRIPTION_MEMBER, names)
        self.assertFalse([name for name in names if name.startswith('starting-manifests/')])
        from installer_release_engine import _sealed_members
        _, release_data, _ = _sealed_members(data)
        self.assertEqual(set(release_data), {description.DESCRIPTION_MEMBER})


class CarriedTests(unittest.TestCase):
    def manifest(self):
        return {
            'releaseProfile': {
                'buildVersion': '69204', 'productCommit': '2'*40, 'productTree': '3'*40,
                'identity': {'schema': 2, 'mode': 'production-required'},
            },
            'keyHelper': {'identifier': 'local.zeroos.zer0.keyhelper'},
        }

    def inputs(self, raw):
        digest = sha256(raw).hexdigest()
        value = release(starts=sorted([row(manifestSHA256=digest), private_row()],
                                      key=lambda start: start['manifestSHA256']))
        return description.decode(encoded(value)), description.carried_member(digest)

    def assertInvalidManifest(self, raw):
        value, name = self.inputs(raw)
        with self.assertRaises(description.DescriptionRefusal):
            description.verify_carried(value, {name: raw})

    def test_verify_declared_copy_while_private_copy_is_absent(self):
        raw = (json.dumps(self.manifest(), indent=2) + '\n').encode('utf-8')
        value, name = self.inputs(raw)
        self.assertEqual(name, f'starting-manifests/{sha256(raw).hexdigest()}.json')
        description.verify_carried(value, {name: raw})
        description.verify_carried(description.decode(encoded(release(starts=[private_row()]))), {})

    def test_checks_every_copy(self):
        first = self.manifest()
        second = deepcopy(first)
        second['releaseProfile']['buildVersion'] = '69202'
        members = {}
        starts = []
        for manifest in (first, second):
            profile = manifest['releaseProfile']
            raw = encoded(manifest)
            digest = sha256(raw).hexdigest()
            members[description.carried_member(digest)] = raw
            starts.append(row(manifestSHA256=digest, buildVersion=profile['buildVersion']))
        value = description.decode(encoded(release(starts=sorted(starts, key=lambda start: start['manifestSHA256']))))
        description.verify_carried(value, members)
        members[description.carried_member(starts[0]['manifestSHA256'])] = b'{}'
        with self.assertRaises(description.DescriptionRefusal):
            description.verify_carried(value, members)

    def test_missing_undeclared_private_extra_and_digest_mismatch_refuse(self):
        raw = encoded(self.manifest())
        value, name = self.inputs(raw)
        for members in (
            {}, {name: raw+b'\n'}, {name: raw, description.carried_member('0'*64): b'{}'},
            {name: raw, 'starting-manifests/nested/malformed.json': b'{}'}, {name+'.backup': raw},
        ):
            with self.subTest(members=list(members)):
                with self.assertRaises(description.DescriptionRefusal):
                    description.verify_carried(value, members)

    def test_each_carried_profile_field_is_verified_after_digest(self):
        for key, invalid in (('buildVersion', '69201'), ('productCommit', 'a'*40), ('productTree', 'b'*40)):
            manifest = self.manifest()
            manifest['releaseProfile'][key] = invalid
            with self.subTest(field=key):
                self.assertInvalidManifest(encoded(manifest))

    def test_carried_manifest_refuses_private_fields_even_when_digest_matches(self):
        for field in ('account', 'uid', 'home', 'localSigning', 'keyHelper'):
            manifest = self.manifest()
            if field in ('account', 'uid', 'home'):
                manifest['releaseProfile']['identity'][field] = 'synthetic-only'
            elif field == 'localSigning':
                manifest['localSigning'] = {}
            else:
                manifest['keyHelper']['certificateSHA1'] = 'f'*40
            with self.subTest(field=field):
                self.assertInvalidManifest(encoded(manifest))

    def test_carried_manifest_refuses_duplicate_invalid_and_unbounded_input(self):
        raw = encoded(self.manifest())
        for bad in (
            raw.replace(b'"releaseProfile":{', b'"releaseProfile":{},"releaseProfile":{'),
            raw.replace(b'"buildVersion":"69204"', b'"buildVersion":"69204","buildVersion":"69204"'),
            b'{"releaseProfile":[]}', b'{"releaseProfile":{"invalid":NaN}}', b'\xff', b'{}',
            b' '*4*1024*1024+raw,
        ):
            with self.subTest(bad=bad[:100]):
                self.assertInvalidManifest(bad)

    def test_carried_member_rejects_unsanitized_digest(self):
        for digest in ('../private', 'a'*65, 'A'*64, None):
            with self.subTest(digest=digest):
                with self.assertRaises(description.DescriptionRefusal):
                    description.carried_member(digest)


class ResourceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.package = Path(temporary.name).resolve()
        self.resource = self.package/description.DESCRIPTION_RESOURCE
        self.resource.parent.mkdir(parents=True)

    def test_package_resource_name_and_optional_bytes(self):
        self.assertEqual(description.DESCRIPTION_MEMBER, self.resource.name)
        self.assertEqual(self.resource.relative_to(self.package),
                         Path('ZeroOSInstaller.app/Contents/Resources/installer-release-description-v1.json'))
        self.assertIsNone(description.read_resource(self.package))
        self.resource.write_bytes(encoded(release()))
        self.assertEqual(description.read_resource(self.package), encoded(release()))

    def test_signed_bundle_resource_can_be_read_by_another_login(self):
        from unittest.mock import patch
        from installer_launcher_handoff import immutable_input
        raw = encoded(release())
        self.resource.write_bytes(raw)
        with patch('installer_launcher_handoff.os.getuid', return_value=os.getuid()+1):
            with self.assertRaises(ValueError):
                immutable_input(self.resource)
            self.assertEqual(description.read_resource(self.package), raw)

    def test_resource_custody_refuses_links_and_shared_writable_files(self):
        target = self.package/'target'
        target.write_bytes(encoded(release()))
        for case in ('hard link', 'symlink', 'dangling symlink', 'writable by group'):
            with self.subTest(case=case):
                if case == 'hard link':
                    os.link(target, self.resource)
                elif case == 'symlink':
                    self.resource.symlink_to(target)
                elif case == 'dangling symlink':
                    self.resource.symlink_to(target.with_name('missing'))
                else:
                    self.resource.write_bytes(target.read_bytes())
                    self.resource.chmod(0o664)
                try:
                    with self.assertRaises(description.DescriptionRefusal):
                        description.read_resource(self.package)
                finally:
                    self.resource.unlink()

    def test_resource_refuses_empty_oversize_and_symlink_ancestor(self):
        for raw in (b'', b'x'*(16*1024+1)):
            with self.subTest(size=len(raw)):
                self.resource.write_bytes(raw)
                with self.assertRaises(description.DescriptionRefusal):
                    description.read_resource(self.package)
        self.resource.write_bytes(encoded(release()))
        linked_package = self.package/'linked'
        linked_package.symlink_to(self.package, target_is_directory=True)
        with self.assertRaises(description.DescriptionRefusal):
            description.read_resource(linked_package)


if __name__ == '__main__':
    unittest.main()
