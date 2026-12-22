"""Scoped update policy regressions. All package and Mac bindings are synthetic."""
import copy
import ast
import base64
from hashlib import sha256
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile
import struct

import installer_update_policy as policy
from installer_app_payload import _check_row, _verify_signature_capabilities, executable_payload

# Installed 69200 (signed package manifest 08dec974...) and the earlier unreleased 69200 candidate.
INSTALLED_69200 = {'buildVersion': '69200', 'productCommit': '21c37e4a03fba749d72d6b9c8f30320e19365e81',
                   'productTree': 'c2923f2a715f8018a86410b715abca10e8cafc74'}
OTHER_69200 = ('69200', '4a2366d930ac33bd0b09f69a6efb05797716a1c6', '71897b50e21e786e0bcfd1b46607bc9a55c41479')
EXACT_69199 = {'buildVersion': '69199', 'productCommit': '15060003b5092ab073db74e75c9318c55e7eb981',
               'productTree': '899bb5fde55244e0efdcdbbaa9f0d5dec5aaafdf'}


class ScopedUpdateTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        self.package = Path(scratch.name)
        self.previous = (self.package/'previous', 'a'*64, 'b'*64+':'+'c'*40)
        self.prior = {'releaseProfile': {'buildVersion': '69194'}}
        self.target_profile = {'buildVersion': '69195', 'releaseID': 'synthetic-69195',
                               'productCommit': 'd'*40, 'productTree': 'e'*40}
        self.incoming = {'releaseProfile': self.target_profile, 'runtimeInventorySha256': 'f'*64,
                         'matchedManifestSha256': '1'*64, 'cutover': {}}
        self.now = 1_800_000_000
        mac = patch.object(policy, 'mac_binding', return_value='2'*64)
        self.mac = mac.start()
        self.addCleanup(mac.stop)

    def install_grant(self, raw):
        resource = policy.grant_path(self.package)
        resource.parent.mkdir(parents=True, exist_ok=True)
        resource.write_bytes(raw)
        self.incoming['activationGrantSHA256'] = sha256(raw).hexdigest()

    def seal(self):
        raw = policy.make_scoped_grant(self.previous, self.prior, self.target_profile,
                                       self.incoming['runtimeInventorySha256'],
                                       self.incoming['matchedManifestSha256'], '8'*64, now=self.now)
        self.install_grant(raw)
        return raw

    def allowed(self, *, now=None, **kwargs):
        return policy.allows_scoped_update(self.package, self.previous, self.incoming, self.prior,
                                           now=self.now if now is None else now, **kwargs)

    def test_missing_grant_is_refused_without_querying_the_machine(self):
        self.assertFalse(self.allowed())
        self.mac.assert_not_called()

    def test_exact_grant_authorizes_host_and_sealed_issuer(self):
        raw = self.seal()
        self.assertTrue(self.allowed())
        self.assertTrue(self.allowed(sealed_grant=raw))
        self.assertFalse(self.allowed(sealed_grant=None))
        self.assertFalse(self.allowed(sealed_grant=b'{}'))

    def test_relative_package_path_uses_the_same_grant(self):
        import os
        raw = self.seal()
        # A relative descendant in a temporary current directory has the same
        # canonical resource; a path containing traversal stays refused.
        child = self.package/'child'
        child.mkdir()
        self.package = child
        self.install_grant(raw)
        saved = Path.cwd()
        try:
            os.chdir(child.parent)
            self.package = Path('child')
            self.assertTrue(self.allowed(sealed_grant=raw))
            self.package = Path('child/..')/'child'
            self.assertFalse(self.allowed(sealed_grant=raw))
        finally:
            os.chdir(saved)

    def test_wrong_mac_or_changed_package_pin_is_refused(self):
        raw = self.seal()
        self.mac.return_value = '3'*64
        self.assertFalse(self.allowed(sealed_grant=raw))
        self.mac.return_value = '2'*64
        prior = self.previous
        for replacement in ((prior[0], '3'*64, prior[2]), (prior[0], prior[1], '3'*64+':'+'c'*40)):
            with self.subTest(previous=replacement[1:]):
                self.previous = replacement
                self.assertFalse(self.allowed(sealed_grant=raw))

    def test_target_and_optional_components_cannot_change(self):
        raw = self.seal()
        original = copy.deepcopy(self.incoming)
        for field, value in (('releaseID', 'different-69195'), ('buildVersion', '69196'),
                             ('productCommit', '4'*40), ('productTree', '5'*40)):
            with self.subTest(field=field):
                self.incoming = copy.deepcopy(original)
                self.incoming['releaseProfile'][field] = value
                self.assertFalse(self.allowed(sealed_grant=raw))
        for field, value in (('runtimeInventorySha256', '6'*64), ('matchedManifestSha256', '7'*64),
                             ('zVid', {})):
            with self.subTest(field=field):
                self.incoming = {**original, field: value}
                self.assertFalse(self.allowed(sealed_grant=raw))

    def test_expiry_and_future_grant_are_refused(self):
        raw = self.seal()
        self.assertFalse(self.allowed(now=self.now-1, sealed_grant=raw))
        self.assertFalse(self.allowed(now=json.loads(raw)['expiresAt'], sealed_grant=raw))

    def test_replacing_mirror_and_package_pin_cannot_replace_issuer_grant(self):
        raw = self.seal()
        new = self.seal()
        self.assertNotEqual(raw, new)
        self.assertTrue(self.allowed())
        self.assertFalse(self.allowed(sealed_grant=raw))

    def test_invalid_resource_is_refused(self):
        raw = self.seal()
        resource = policy.grant_path(self.package)
        resource.write_bytes(raw+b' ')
        self.assertFalse(self.allowed())
        self.install_grant(raw+b' ')
        self.assertFalse(self.allowed())
        self.install_grant(raw)
        resource.unlink()
        outside = self.package/'outside'
        outside.write_bytes(raw)
        resource.symlink_to(outside)
        self.assertFalse(self.allowed())

    def test_issuance_refuses_other_predecessors(self):
        with self.assertRaises(ValueError):
            policy.make_scoped_grant(self.previous, {'releaseProfile': {'buildVersion': '69193'}},
                                     self.target_profile, 'f'*64, '1'*64, '8'*64, now=self.now)

    def test_exact_installed_69195_matches_a_sealed_grant_for_69196_only(self):
        self.prior['releaseProfile'] = {'buildVersion': '69195',
            'productCommit': 'a744b402171e1694ade8d1fc3deb290bc84d74ac',
            'productTree': 'da8840a3cde1544720fb24a6b70321c892d81de2'}
        self.target_profile['buildVersion'] = '69196'
        self.target_profile['releaseID'] = 'synthetic-69196'
        self.assertFalse(policy.LIVE_UPDATES_ENABLED)
        raw = self.seal()
        self.assertTrue(self.allowed())
        self.assertTrue(self.allowed(sealed_grant=raw))
        self.assertFalse(self.allowed(sealed_grant=None))
        self.assertFalse(self.allowed(now=json.loads(raw)['expiresAt'], sealed_grant=raw))
        self.mac.return_value = '3'*64
        self.assertFalse(self.allowed(sealed_grant=raw))

    def test_69195_cannot_grant_another_predecessor_or_target(self):
        exact_prior = {'buildVersion': '69195',
            'productCommit': 'a744b402171e1694ade8d1fc3deb290bc84d74ac',
            'productTree': 'da8840a3cde1544720fb24a6b70321c892d81de2'}
        self.prior['releaseProfile'] = exact_prior.copy()
        self.target_profile['buildVersion'] = '69196'
        raw = self.seal()
        for field, value in (('buildVersion', '69196'), ('productCommit', '3'*40), ('productTree', '4'*40)):
            with self.subTest(predecessor=field):
                self.prior['releaseProfile'] = {**exact_prior, field: value}
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))
        self.prior['releaseProfile'] = exact_prior
        for build in ('69194', '69195', '69197'):
            with self.subTest(target=build):
                self.target_profile['buildVersion'] = build
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))

    def test_exact_installed_69196_matches_a_sealed_grant_for_69197_only(self):
        self.prior['releaseProfile'] = {'buildVersion': '69196',
            'productCommit': '819cf64a8a95bdd57ab221124920756817aee7d3',
            'productTree': 'dfdcde63454f3854846a1572fbdcb067ff1db381'}
        self.target_profile['buildVersion'] = '69197'
        self.target_profile['releaseID'] = 'synthetic-69197'
        self.assertFalse(policy.LIVE_UPDATES_ENABLED)
        raw = self.seal()
        self.assertTrue(self.allowed())
        self.assertTrue(self.allowed(sealed_grant=raw))
        self.assertFalse(self.allowed(sealed_grant=None))
        self.assertFalse(self.allowed(now=json.loads(raw)['expiresAt'], sealed_grant=raw))
        self.mac.return_value = '3'*64
        self.assertFalse(self.allowed(sealed_grant=raw))

    def test_69196_cannot_grant_another_predecessor_or_target(self):
        exact_prior = {'buildVersion': '69196',
            'productCommit': '819cf64a8a95bdd57ab221124920756817aee7d3',
            'productTree': 'dfdcde63454f3854846a1572fbdcb067ff1db381'}
        self.prior['releaseProfile'] = exact_prior.copy()
        self.target_profile['buildVersion'] = '69197'
        raw = self.seal()
        for field, value in (('buildVersion', '69195'), ('productCommit', '3'*40), ('productTree', '4'*40)):
            with self.subTest(predecessor=field):
                self.prior['releaseProfile'] = {**exact_prior, field: value}
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))
        self.prior['releaseProfile'] = exact_prior
        for build in ('69195', '69196', '69198'):
            with self.subTest(target=build):
                self.target_profile['buildVersion'] = build
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))

    def test_exact_installed_69197_matches_a_sealed_grant_for_69198_only(self):
        self.prior['releaseProfile'] = {'buildVersion': '69197',
            'productCommit': '0cea5ff46cbb96c59ba156c51677063ad6716974',
            'productTree': 'f2d9c929913312356fbd3f026de3e3fe59f74507'}
        self.target_profile['buildVersion'] = '69198'
        self.target_profile['releaseID'] = 'synthetic-69198'
        self.assertFalse(policy.LIVE_UPDATES_ENABLED)
        raw = self.seal()
        self.assertTrue(self.allowed())
        self.assertTrue(self.allowed(sealed_grant=raw))
        self.assertFalse(self.allowed(sealed_grant=None))
        self.assertFalse(self.allowed(now=json.loads(raw)['expiresAt'], sealed_grant=raw))
        self.mac.return_value = '3'*64
        self.assertFalse(self.allowed(sealed_grant=raw))

    def test_69197_cannot_grant_another_predecessor_or_target(self):
        exact_prior = {'buildVersion': '69197',
            'productCommit': '0cea5ff46cbb96c59ba156c51677063ad6716974',
            'productTree': 'f2d9c929913312356fbd3f026de3e3fe59f74507'}
        self.prior['releaseProfile'] = exact_prior.copy()
        self.target_profile['buildVersion'] = '69198'
        raw = self.seal()
        for field, value in (('buildVersion', '69196'), ('productCommit', '3'*40), ('productTree', '4'*40)):
            with self.subTest(predecessor=field):
                self.prior['releaseProfile'] = {**exact_prior, field: value}
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))
        self.prior['releaseProfile'] = exact_prior
        for build in ('69196', '69197', '69199'):
            with self.subTest(target=build):
                self.target_profile['buildVersion'] = build
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))

    def test_exact_installed_69198_matches_a_sealed_grant_for_69199_only(self):
        self.prior['releaseProfile'] = {'buildVersion': '69198',
            'productCommit': '1b6f5fdc1cdf3bde4ef9e13339daeeac84f05676',
            'productTree': '0ae78d02352c11fa274842acc447b221319604eb'}
        self.target_profile['buildVersion'] = '69199'
        self.target_profile['releaseID'] = 'synthetic-69199'
        self.assertFalse(policy.LIVE_UPDATES_ENABLED)
        raw = self.seal()
        self.assertTrue(self.allowed())
        self.assertTrue(self.allowed(sealed_grant=raw))
        self.assertFalse(self.allowed(sealed_grant=None))
        self.assertFalse(self.allowed(now=json.loads(raw)['expiresAt'], sealed_grant=raw))
        self.mac.return_value = '3'*64
        self.assertFalse(self.allowed(sealed_grant=raw))

    def test_69198_cannot_grant_another_predecessor_or_target(self):
        exact_prior = {'buildVersion': '69198',
            'productCommit': '1b6f5fdc1cdf3bde4ef9e13339daeeac84f05676',
            'productTree': '0ae78d02352c11fa274842acc447b221319604eb'}
        self.prior['releaseProfile'] = exact_prior.copy()
        self.target_profile['buildVersion'] = '69199'
        raw = self.seal()
        for field, value in (('buildVersion', '69197'), ('productCommit', '3'*40), ('productTree', '4'*40)):
            with self.subTest(predecessor=field):
                self.prior['releaseProfile'] = {**exact_prior, field: value}
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))
        self.prior['releaseProfile'] = exact_prior
        for build in ('69197', '69198', '69200'):
            with self.subTest(target=build):
                self.target_profile['buildVersion'] = build
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))

    def test_exact_installed_69199_matches_a_sealed_grant_for_69200_only(self):
        self.prior['releaseProfile'] = {'buildVersion': '69199',
            'productCommit': '15060003b5092ab073db74e75c9318c55e7eb981',
            'productTree': '899bb5fde55244e0efdcdbbaa9f0d5dec5aaafdf'}
        self.target_profile['buildVersion'] = '69200'
        self.target_profile['releaseID'] = 'synthetic-69200'
        self.assertFalse(policy.LIVE_UPDATES_ENABLED)
        raw = self.seal()
        self.assertTrue(self.allowed())
        self.assertTrue(self.allowed(sealed_grant=raw))
        self.assertFalse(self.allowed(sealed_grant=None))
        self.assertFalse(self.allowed(now=json.loads(raw)['expiresAt'], sealed_grant=raw))
        self.mac.return_value = '3'*64
        self.assertFalse(self.allowed(sealed_grant=raw))

    def test_69199_cannot_grant_another_predecessor_or_target(self):
        exact_prior = {'buildVersion': '69199',
            'productCommit': '15060003b5092ab073db74e75c9318c55e7eb981',
            'productTree': '899bb5fde55244e0efdcdbbaa9f0d5dec5aaafdf'}
        self.prior['releaseProfile'] = exact_prior.copy()
        self.target_profile['buildVersion'] = '69200'
        raw = self.seal()
        for field, value in (('buildVersion', '69198'), ('productCommit', '3'*40), ('productTree', '4'*40)):
            with self.subTest(predecessor=field):
                self.prior['releaseProfile'] = {**exact_prior, field: value}
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))
        self.prior['releaseProfile'] = exact_prior
        for build in ('69198', '69199', '69201'):
            with self.subTest(target=build):
                self.target_profile['buildVersion'] = build
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))

    # Package pin, key-helper pair, Mac binding and expiry are covered by the generic grant tests above.
    def test_exact_installed_69200_keeps_its_sealed_grant_for_69201(self):
        self.prior['releaseProfile'] = dict(INSTALLED_69200)
        self.target_profile['buildVersion'] = '69201'
        self.target_profile['releaseID'] = 'synthetic-69201'
        self.assertFalse(policy.LIVE_UPDATES_ENABLED)
        raw = self.seal()
        self.assertTrue(self.allowed())
        self.assertTrue(self.allowed(sealed_grant=raw))
        self.assertEqual([str(build) for build in range(69195, 69211)
                          if policy.supported_scoped_transition(INSTALLED_69200, {'buildVersion': str(build)})],
                         ['69201', '69202'])
        # The same sealed grant cannot be reused once the observed predecessor or target differs.
        for field, value in (('buildVersion', '69199'), ('productCommit', OTHER_69200[1]),
                             ('productTree', OTHER_69200[2])):
            with self.subTest(predecessor=field):
                self.prior['releaseProfile'] = {**INSTALLED_69200, field: value}
                self.assertFalse(self.allowed(sealed_grant=raw))
        self.prior['releaseProfile'] = dict(INSTALLED_69200)
        for build in ('69200', '69202'):
            with self.subTest(target=build):
                self.target_profile['buildVersion'] = build
                self.assertFalse(self.allowed(sealed_grant=raw))

    def test_69200_successors_refuse_wrong_identities_and_unqualified_targets(self):
        def refused(prior, target):
            self.assertFalse(policy.supported_scoped_transition(prior, {'buildVersion': target}))
            with self.assertRaises(ValueError):
                policy.make_scoped_grant(self.previous, {'releaseProfile': prior}, {**self.target_profile,
                                         'buildVersion': target}, 'f'*64, '1'*64, '8'*64, now=self.now)
        wrong = {
            'other 69200 candidate': dict(zip(('buildVersion', 'productCommit', 'productTree'), OTHER_69200)),
            'installed commit, other tree': {**INSTALLED_69200, 'productTree': OTHER_69200[2]},
            'other commit, installed tree': {**INSTALLED_69200, 'productCommit': OTHER_69200[1]},
            'installed source labelled 69199': {**INSTALLED_69200, 'buildVersion': '69199'},
            '69199 source labelled 69200': {**EXACT_69199, 'buildVersion': '69200'},
            'missing tree': {key: INSTALLED_69200[key] for key in ('buildVersion', 'productCommit')},
        }
        for name, prior in wrong.items():
            for target in ('69201', '69202'):
                with self.subTest(identity=name, target=target):
                    refused(prior, target)
        with self.subTest(skip='69199 to 69201'):
            refused(EXACT_69199, '69201')
        for target in ('69199', '69200', '69203', '692010'):
            with self.subTest(target=target):
                refused(INSTALLED_69200, target)

    def test_69201_scoped_grant_allows_only_its_exact_successor(self):
        previous = {'buildVersion': '69201', 'productCommit': '5ae3369310a1ae63e9d4d12e22e4be622f1f9920',
                    'productTree': '7708059a1795efc53234111e2d9285590a369b0a'}
        self.prior['releaseProfile'] = previous
        self.target_profile.update(buildVersion='69202', releaseID='synthetic-69202')
        self.assertFalse(policy.LIVE_UPDATES_ENABLED)
        self.assertFalse(self.allowed())
        raw = self.seal()
        self.assertTrue(self.allowed(sealed_grant=raw))
        for field in previous:
            with self.subTest(predecessor_field=field):
                self.prior['releaseProfile'] = {**previous, field: INSTALLED_69200[field]}
                self.assertFalse(self.allowed(sealed_grant=raw))
                with self.assertRaises(ValueError):
                    self.seal()
        self.prior['releaseProfile'] = previous
        for alternate in ('69200', '69201', '69203'):
            with self.subTest(target=alternate):
                self.target_profile['buildVersion'] = alternate
                self.assertFalse(self.allowed(sealed_grant=raw))
                with self.assertRaises(ValueError):
                    self.seal()

    def test_installed_69202_grant_for_69203_binds_exact_start_and_destination(self):
        previous = {'buildVersion': '69202', 'productCommit': 'dd0675af888c388668063b8321ed785c1b2d9531',
                    'productTree': 'c7bffe3da9c7979514fdebbf351ef59a951a64e8'}
        self.prior['releaseProfile'] = previous
        self.target_profile.update(buildVersion='69203', releaseID='synthetic-69203')
        self.assertFalse(self.allowed())
        raw = self.seal()
        self.assertTrue(self.allowed(sealed_grant=raw))
        for field in previous:
            with self.subTest(previous=field):
                self.prior['releaseProfile'] = {**previous, field: INSTALLED_69200[field]}
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))
        self.prior['releaseProfile'] = previous
        for target in ('69201', '69202', '69204'):
            with self.subTest(target=target):
                self.target_profile['buildVersion'] = target
                with self.assertRaises(ValueError):
                    self.seal()
                self.assertFalse(self.allowed(sealed_grant=raw))
        self.target_profile['buildVersion'] = '69203'
        self.previous = (self.previous[0], '7'*64, self.previous[2])
        self.assertFalse(self.allowed(sealed_grant=raw))

    def test_69202_grants_from_two_qualified_starts_are_not_interchangeable(self):
        self.target_profile.update(buildVersion='69202', releaseID='synthetic-69202')
        self.prior['releaseProfile'] = INSTALLED_69200
        from_200 = self.previous
        direct = self.seal()
        self.assertFalse(policy.LIVE_UPDATES_ENABLED)
        self.assertTrue(self.allowed(sealed_grant=direct))
        self.assertFalse(self.allowed(now=json.loads(direct)['expiresAt'], sealed_grant=direct))
        self.mac.return_value = '3'*64
        self.assertFalse(self.allowed(sealed_grant=direct))
        self.mac.return_value = '2'*64

        self.prior['releaseProfile'] = {'buildVersion': '69201',
            'productCommit': '5ae3369310a1ae63e9d4d12e22e4be622f1f9920',
            'productTree': '7708059a1795efc53234111e2d9285590a369b0a'}
        self.previous = (from_200[0], '7'*64, from_200[2])
        self.assertFalse(self.allowed(sealed_grant=direct))
        adjacent = self.seal()
        self.assertTrue(self.allowed(sealed_grant=adjacent))

        self.prior['releaseProfile'] = INSTALLED_69200
        self.previous = from_200
        self.assertFalse(self.allowed(sealed_grant=adjacent))

    def test_issuer_archive_seals_exact_approved_bytes_without_exporting_a_module(self):
        spec = importlib.util.spec_from_file_location('test_issuer_builder',
                                                      Path(__file__).with_name('installer-entry-build.py'))
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        start = Path(__file__).resolve().parents[1]
        grant = self.seal()
        for supplied in (None, grant):
            with self.subTest(authorized=supplied is not None):
                program = builder._payload(start, qualification=False, activation_grant=supplied)
                assigned = ast.parse(program).body[0]
                data = base64.b64decode(ast.literal_eval(assigned.value), validate=True)
                with zipfile.ZipFile(io.BytesIO(data)) as archive:
                    actual = archive.read(policy.GRANT_MEMBER) if policy.GRANT_MEMBER in archive.namelist() else None
                    self.assertEqual(actual, supplied)

    @staticmethod
    def executable(signature_size):
        link_start, signature_start = 128, 160
        link_size = signature_start - link_start + signature_size
        page = 16384
        header = struct.pack('<8I', 0xfeedfacf, 0x0100000c, 0, 2, 2, 88, 0, 0)
        link = struct.pack('<II16sQQQQIIII', 0x19, 72, b'__LINKEDIT', 65536,
                           (link_size+page-1)//page*page, link_start, link_size, 1, 1, 0, 0)
        signature = struct.pack('<4I', 0x1d, 16, signature_start, signature_size)
        return (header + link + signature).ljust(signature_start, b'\0') + b's' * signature_size

    def test_executable_binding_keeps_non_signature_content_and_rejects_malformed_offsets(self):
        baseline = self.executable(16)
        self.assertEqual(executable_payload(baseline), executable_payload(self.executable(20000)))
        changed = bytearray(baseline)
        changed[130] = 7
        self.assertNotEqual(executable_payload(changed), executable_payload(baseline))
        for offset, value in ((112, 128), (116, 8), (64, 4)):
            with self.subTest(offset=offset):
                invalid = bytearray(baseline)
                struct.pack_into('<I', invalid, offset, value)
                with self.assertRaises(ValueError):
                    executable_payload(invalid)

    def test_raw_inventory_row_binds_the_same_bytes_as_payload_inspection(self):
        signed = self.executable(16)
        row = {'type':'file','bytes':len(signed),'sha256':sha256(signed).hexdigest()}
        _check_row(row,signed)
        swapped=signed[:-1]+b'x'
        self.assertEqual(executable_payload(swapped),executable_payload(signed))
        with self.assertRaisesRegex(ValueError,'changed'):
            _check_row(row,swapped)

    def test_signing_envelope_refuses_added_runtime_authority(self):
        def member(tag,body):
            return struct.pack('>2I',tag,8+len(body))+body
        def envelope(flags, extra=None):
            directory=bytearray(30)
            struct.pack_into('>I',directory,4,flags)
            directory[29]=2
            members={0:member(0xfade0c02,directory),2:member(0xfade0c01,b''),65536:member(0xfade0b01,b'')}
            if extra is not None:
                members[5]=member(0xfade7171,extra)
            index, body, start = bytearray(), bytearray(), 12 + 8*len(members)
            for slot,value in members.items():
                index+=struct.pack('>2I',slot,start+len(body))
                body+=value
            return struct.pack('>3I',0xfade0cc0,start+len(body),len(members)) + index + body
        _verify_signature_capabilities(envelope(0),'zeroOS.app')
        for altered in (envelope(4), envelope(0,b'synthetic extra entitlement')):
            with self.assertRaises(ValueError):
                _verify_signature_capabilities(altered,'zeroOS.app')


class FinderDeliveryTests(unittest.TestCase):
    """Disposable delivery material only. Test signing uses no private key."""
    def setUp(self):
        import installer_finder_delivery as delivery
        import runpy
        self.delivery = delivery
        self.builder = runpy.run_path(str(Path(__file__).parent/'installer-finder-package.py'))
        tmp = tempfile.TemporaryDirectory(dir='/private/tmp')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.signer = '1'*40
        self.helper = 'b'*64+':'+'c'*40
        self.sources = []
        for name in ('incoming', 'previous'):
            folder = self.root/name
            (folder/'ZeroOSInstaller.app').mkdir(parents=True)
            raw = name.encode()
            (folder/'installation-package.json').write_bytes(raw)
            self.sources.append((folder, sha256(raw).hexdigest(), self.helper))
        self.layout = self.root/'First copy'
        self.carrier = self.builder['write_layout'](self.layout, *self.sources)

    def resolve(self, folder=None, signer=None):
        return self.delivery.resolve((folder or self.layout)/self.delivery.PAYLOAD/'incoming', signer or self.signer)

    def test_relocated_zip_resolves_the_two_exact_verified_inputs(self):
        import subprocess
        archive = self.root/'private update.zip'
        moved = self.root/'Elsewhere'
        for command in (['-c', '-k', '--norsrc', '--keepParent', self.layout, archive], ['-x', '-k', archive, moved]):
            subprocess.run(['/usr/bin/ditto', *command], check=True)
        folder = moved/self.layout.name
        with patch.object(self.delivery, '_verify_carrier') as check:
            incoming, previous = self.resolve(folder)
        self.assertEqual((incoming[1:], previous[1:]), tuple(pkg[1:] for pkg in self.sources))
        self.assertEqual((folder/self.delivery.SHORTCUT).resolve(strict=True), incoming[0]/'ZeroOSInstaller.app')
        self.assertNotEqual(previous[0], self.sources[1][0])
        self.assertEqual(check.call_args.args[:2], (folder/self.delivery.PAYLOAD/self.delivery.CARRIER, self.signer))

    def test_adhoc_carrier_cannot_supply_production_pins(self):
        import subprocess
        subprocess.run(['/usr/bin/codesign', '--sign', '-', '--identifier', self.delivery.IDENTIFIER, self.carrier], check=True)
        subprocess.run(['/usr/bin/codesign', '--verify', '--strict', self.carrier], check=True)
        with self.assertRaisesRegex(ValueError, 'fresh copy'):
            self.resolve()
        with self.assertRaisesRegex(ValueError, 'fresh copy'):
            self.resolve(signer='-')

    def test_signer_and_each_consumed_pin_are_checked_as_code_requirements(self):
        with patch.object(self.delivery.subprocess, 'run') as verify:
            self.resolve()
        argv = verify.call_args.args[0]
        for text in ('anchor apple generic', 'certificate leaf = H"'+self.signer+'"',
                     'identifier "'+self.delivery.IDENTIFIER+'"', *[p[1] for p in self.sources], self.helper):
            self.assertIn(text, argv[3])
        self.assertEqual(argv[:3], ['/usr/bin/codesign', '--verify', '--strict'])

    def test_missing_moved_out_or_redirected_package_requires_complete_folder(self):
        payload = self.layout/self.delivery.PAYLOAD
        prior = payload/'previous'
        prior.rename(self.root/'elsewhere')
        with self.assertRaisesRegex(ValueError, 'complete extracted'):
            self.resolve()
        prior.symlink_to(self.root/'elsewhere')
        with self.assertRaisesRegex(ValueError, 'complete extracted'):
            self.resolve()
        with self.assertRaisesRegex(ValueError, 'complete extracted'):
            self.delivery.resolve(self.sources[0][0], self.signer)

    def test_changed_either_manifest_refuses_after_authenticating_the_pins(self):
        with patch.object(self.delivery, '_verify_carrier'):
            for role in ('incoming', 'previous'):
                path = self.layout/self.delivery.PAYLOAD/role/'installation-package.json'
                original = path.read_bytes()
                path.write_bytes(original+b' ')
                with self.assertRaisesRegex(ValueError, 'fresh copy'):
                    self.resolve()
                path.write_bytes(original)

    def test_descriptor_cannot_supply_paths_same_pair_or_extra_fields(self):
        import plistlib
        path = self.carrier/'Contents/Info.plist'
        original = plistlib.loads(path.read_bytes())
        for fields in ({'IncomingManifestSHA256':'../somewhere'}, {'PreviousManifestSHA256':original['IncomingManifestSHA256']},
                       {'KeyHelperIdentity':None}, {'PackageLocation':'elsewhere'}):
            with self.subTest(fields=fields), patch.object(self.delivery, '_verify_carrier') as verifier:
                path.write_bytes(plistlib.dumps({**original, **fields}, fmt=plistlib.FMT_BINARY))
                with self.assertRaisesRegex(ValueError, 'fresh copy'):
                    self.resolve()
                verifier.assert_not_called()

    def test_export_requires_both_verified_packages_and_an_active_mac_grant(self):
        from unittest.mock import Mock
        # Only additional root material and recipient binding are exercised here.
        # The package verifier and actual grant have their own native tests.
        original = self.builder['check_sources']
        manifests = []
        for root, _, _ in self.sources:
            for folder in ('ZER0.app', 'zeroOS.app', 'releases/fixture'):
                (root/folder).mkdir(parents=True)
            (root/'release-inventory.json').write_text('[]')
            manifests.append({'releaseID':'fixture', 'cutover': {'issuerCDHash':'a'*40},
                              'releaseProfile':{'identity':'fixture', 'buildVersion':'1'}})
        with patch.dict(original.__globals__, verify_package=Mock(side_effect=manifests),
                        allows_scoped_update=Mock(return_value=False)):
            with self.assertRaisesRegex(ValueError, 'currently authorized'):
                original(*self.sources)
        (self.sources[0][0]/'extra.txt').write_text('unlisted')
        with patch.dict(original.__globals__, verify_package=Mock(side_effect=manifests)):
            with self.assertRaisesRegex(ValueError, 'only its verified release'):
                original(*self.sources)


if __name__ == '__main__':
    unittest.main()
