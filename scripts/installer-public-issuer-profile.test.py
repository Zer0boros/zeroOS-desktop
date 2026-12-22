"""Public issuer profile and signing-line fixtures with no Apple or Keychain calls."""
from datetime import datetime
from hashlib import sha256
from pathlib import Path
import plistlib
import tempfile
import unittest
from unittest.mock import Mock, patch

import installer_issuer_profile as profile
from installer_issuer_runtime import ISSUER_APP, ISSUER_EXECUTABLE, ISSUER_ID, ISSUER_INFO, ISSUER_PROFILE
import installer_signing_trust as trust


TEAM = 'FIXTUREABC'
OTHER_TEAM = 'FIXTUREXYZ'
ROLES = {
    'zeroOS.app': 'local.zeroos.controller.development',
    'ZER0.app': 'local.zeroos.zer0.development',
    'helper': 'local.zeroos.zer0.keyhelper',
    'issuer': ISSUER_ID,
    'carrier': 'local.zeroos.update-delivery',
    'outer': 'local.zeroos.installer.delivery',
}
APP = 'com.apple.application-identifier'
SIGNING_TEAM = 'com.apple.developer.team-identifier'
GROUPS = 'keychain-access-groups'
GROUP = TEAM+'.'+ISSUER_ID
CERTIFICATE = b'first synthetic leaf certificate'
SECOND_CERTIFICATE = b'second synthetic leaf certificate'
CMS = b'opaque CMS fixture pinned independently from the decoded plist'
PIN = sha256(CMS).hexdigest()


class PublicIssuerProfileTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='zeroos-public-issuer-profile-', dir='/private/tmp')
        self.addCleanup(temp.cleanup)
        self.bundle = Path(temp.name)/ISSUER_APP
        self.entry = self.bundle/ISSUER_EXECUTABLE
        self.entry.parent.mkdir(parents=True, mode=0o700)
        self.entry.write_bytes(b'disposable signed entry marker')
        self.entry.chmod(0o700)
        self.info = self.bundle/'Contents/Info.plist'
        self.info.write_bytes(plistlib.dumps({**ISSUER_INFO, 'CFBundleVersion':'2'}))
        self.embedded = self.bundle/ISSUER_PROFILE
        self.embedded.write_bytes(CMS)
        self.expected = trust.read_manifest_signing({
            'schema':3, 'signing':{'schema':2, 'kind':'developer-id', 'team':TEAM,
                                   'identifiers':ROLES, 'entitlementProfile':PIN},
        })
        self.own = Mock(return_value=TEAM)
        self.command = Mock(side_effect=self.apple_profile_command)
        self.role_command = Mock(side_effect=self.apple_role_command)
        self.decode = Mock(side_effect=self.decode_plist)
        self.certificate = CERTIFICATE
        self.entitlements = {APP:GROUP, SIGNING_TEAM:TEAM, GROUPS:[GROUP]}
        self.claims = {
            'ExpirationDate':datetime(2090, 1, 1), 'Platform':['OSX'], 'TeamIdentifier':[TEAM],
            'ProvisionsAllDevices':True, 'DeveloperCertificates':[CERTIFICATE],
            'Entitlements':{APP:TEAM+'.*', SIGNING_TEAM:TEAM, GROUPS:[TEAM+'.*']},
        }
        self.requirement = trust.official_requirement(self.expected, 'issuer')
        self.displayed_requirement = 'designated => '+self.requirement+'\n'
        self.strict_ok = True

    def decode_plist(self, path, pin, size):
        self.assertEqual((path, pin, size), (self.embedded, PIN, len(CMS)))
        self.assertEqual(path.read_bytes(), CMS)
        return plistlib.dumps(self.claims)

    def apple_profile_command(self, *argv):
        self.assertEqual(argv[-1], str(self.bundle))
        self.assertEqual(argv[0], '/usr/bin/codesign')
        if argv[1:-1] == ('--display','--entitlements','-','--xml'):
            return plistlib.dumps(self.entitlements)
        if argv[1] == '--display' and len(argv) == 4 and argv[2].startswith('--extract-certificates='):
            prefix = argv[2].split('=', 1)[1]
            Path(prefix+'0').write_bytes(self.certificate)
            return b''
        raise AssertionError(argv)

    def apple_role_command(self, *argv):
        if argv[0] == '/usr/bin/csreq':
            self.assertEqual((argv[1][:3], argv[2]), ('-r=', '-b'))
            # A stable stand-in for the compiled requirement data.
            Path(argv[3]).write_bytes(argv[1][3:].encode())
            return ''
        self.assertEqual(argv[-1], str(self.bundle))
        if argv[:3] == ('/usr/bin/codesign', '--display', '-r-'):
            return self.displayed_requirement
        if argv[:3] == ('/usr/bin/codesign', '--verify', '--strict'):
            if not self.strict_ok:
                raise trust.SigningTrustError('Fixture strict verification rejected code.')
            version = plistlib.loads(self.info.read_bytes())['CFBundleVersion']
            self.assertEqual(argv[3], f'-R=({self.requirement}) and info[CFBundleVersion] = "{version}"')
            return ''
        raise AssertionError(argv)

    def verify(self, *, role='outer', pin=PIN, expected=None):
        expected = self.expected if expected is None else expected
        return profile.verify_public_issuer(
            self.entry, expected, pin, own_role=role, verify_running_signature=self.own,
            command=self.command, role_command=self.role_command, decode=self.decode)

    def test_public_issuer_checks_verified_own_role_and_all_device_profile(self):
        for role in ('outer','issuer'):
            with self.subTest(role=role):
                self.own.reset_mock()
                self.role_command.reset_mock()
                self.assertEqual(self.verify(role=role), PIN)
                self.own.assert_called_once_with(trust.official_requirement(self.expected, role))
                commands = [args.args for args in self.role_command.call_args_list]
                self.assertEqual(sum(call[:3] == ('/usr/bin/codesign','--display','-r-') for call in commands), 1)
                self.assertEqual(sum(call[0] == '/usr/bin/csreq' for call in commands), 2)
                self.assertEqual(sum(call[:3] == ('/usr/bin/codesign','--verify','--strict') for call in commands), 1)

    def test_running_issuer_code_directory_and_measured_engine_are_in_the_signature_check(self):
        cdhash = 'b'*40
        check = self.role_command.side_effect
        seen = []
        def check_bound(*argv):
            if argv[1:3] == ('--verify', '--strict'):
                expected_rule = f'-R=({self.requirement}) and info[CFBundleVersion] = "2" and cdhash H"{cdhash}"'
                self.assertEqual(argv[3], expected_rule)
                seen.append(argv[3])
                return ''
            return check(*argv)
        def verify(identity):
            return profile.verify_public_issuer(
                self.entry, self.expected, PIN, own_role='issuer', verify_running_signature=self.own,
                command=self.command, role_command=check_bound, decode=self.decode, observed_identity=identity)
        self.assertEqual(verify(('2', cdhash)), PIN)
        self.assertEqual(len(seen), 1)
        for identity in [('3', cdhash), ('2', 'invalid'), ('2', None)]:
            with self.subTest(identity=identity):
                with self.assertRaises(trust.SigningTrustError):
                    verify(identity)
        self.assertEqual(len(seen), 1)

    def test_refuses_missing_and_nonboolean_all_device_claims(self):
        self.claims.pop('ProvisionsAllDevices')
        with self.assertRaises(ValueError):
            self.verify()
        for value in (False, 1, 'true'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.claims['ProvisionsAllDevices'] = value
                self.verify()

    def test_refuses_device_list_even_if_all_devices_is_true(self):
        for devices in ([], ['fixture-device']):
            with self.subTest(devices=devices), self.assertRaises(ValueError):
                self.claims['ProvisionedDevices'] = devices
                self.verify()

    def test_refuses_candidate_signed_team_group_or_extra_entitlement(self):
        honest = self.entitlements
        for changes in ({APP:OTHER_TEAM+'.'+ISSUER_ID, SIGNING_TEAM:OTHER_TEAM,
                         GROUPS:[OTHER_TEAM+'.'+ISSUER_ID]},
                        {GROUPS:[TEAM+'.*']}, {APP:GROUP+'.other', GROUPS:[GROUP+'.other']},
                        {SIGNING_TEAM:OTHER_TEAM}, {'get-task-allow':True}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.entitlements = {**honest, **changes}
                self.verify()

    def test_refuses_wrong_profile_platform_team_or_allowlist(self):
        scope = self.claims['Entitlements']
        for field, value in (
                ('Platform',['iOS']), ('TeamIdentifier',[OTHER_TEAM]),
                ('Entitlements',{**scope, SIGNING_TEAM:OTHER_TEAM}),
                ('Entitlements',{**scope, APP:GROUP+'.other'}),
                ('Entitlements',{**scope, GROUPS:[GROUP+'.other']})):
            with self.subTest(field=field):
                original = self.claims[field]
                self.claims[field] = value
                try:
                    with self.assertRaises(ValueError):
                        self.verify()
                finally:
                    self.claims[field] = original

    def test_refuses_missing_malformed_or_wrong_independent_profile_pin(self):
        # The descriptor's valid entitlementProfile pin cannot supply a missing argument.
        for pin in (None, '', True, PIN.upper(), '0'*64):
            self.decode.reset_mock()
            with self.subTest(pin=pin):
                with self.assertRaises(ValueError):
                    self.verify(pin=pin)
                self.decode.assert_not_called()

    def test_refuses_unlisted_candidate_signing_certificate(self):
        self.certificate = SECOND_CERTIFICATE
        with self.assertRaises(ValueError):
            self.verify()

    def test_same_team_second_listed_certificate_uses_the_same_signing_requirement(self):
        self.claims['DeveloperCertificates'].append(SECOND_CERTIFICATE)
        self.certificate = SECOND_CERTIFICATE
        self.assertEqual(self.verify(), PIN)
        self.own.assert_called_once_with(trust.official_requirement(self.expected, 'outer'))

    def test_refuses_expired_profile(self):
        self.claims['ExpirationDate'] = datetime(2000, 1, 1)
        with self.assertRaises(ValueError):
            self.verify()

    def test_wrong_unverified_or_failed_own_signature_does_no_candidate_operation(self):
        with patch.object(profile, 'public_issuer_bundle', wraps=profile.public_issuer_bundle) as candidate:
            for team in (None, '', OTHER_TEAM, 1):
                with self.subTest(team=team):
                    self.own.return_value = team
                    with self.assertRaises(ValueError):
                        self.verify()
            self.own.side_effect = trust.SigningTrustError('Fixture verifier lost its signature.')
            with self.assertRaises(ValueError):
                self.verify()
        candidate.assert_not_called()
        self.command.assert_not_called()
        self.role_command.assert_not_called()
        self.decode.assert_not_called()

    def test_unexpected_own_role_does_no_candidate_operation(self):
        with self.assertRaises(ValueError):
            self.verify(role='carrier')
        self.own.assert_not_called()
        self.command.assert_not_called()
        self.role_command.assert_not_called()
        self.decode.assert_not_called()

    def test_refuses_mismatched_sealed_requirement_and_failed_strict_signature(self):
        self.displayed_requirement = 'designated => anchor apple generic\n'
        with self.assertRaises(ValueError):
            self.verify()
        self.displayed_requirement = 'designated => '+self.requirement+'\n'
        self.strict_ok = False
        with self.assertRaises(ValueError):
            self.verify()

    def test_public_metadata_requires_canonical_version_two_or_later(self):
        for value in ('1', '02', '2.0', '1000000000', 2):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.info.write_bytes(plistlib.dumps({**ISSUER_INFO, 'CFBundleVersion':value}))
                self.verify()
        self.info.write_bytes(plistlib.dumps({**ISSUER_INFO, 'CFBundleVersion':'3'}))
        self.assertEqual(self.verify(), PIN)

    def test_refuses_profile_symlink_before_invoking_decoder(self):
        untrusted = self.embedded.with_suffix('.fixture')
        self.embedded.rename(untrusted)
        self.embedded.symlink_to(untrusted)
        with self.assertRaises((ValueError, OSError)):
            self.verify()
        self.decode.assert_not_called()

    def test_legacy_profile_route_retains_existing_device_scope_behavior(self):
        self.info.write_bytes(plistlib.dumps(ISSUER_INFO))
        self.claims.pop('ProvisionsAllDevices')
        self.claims['ProvisionedDevices'] = ['fixture-device']

        def legacy_command(*argv):
            if argv[:3] == ('/usr/bin/codesign','--verify','--strict'):
                self.assertIn('identifier "'+ISSUER_ID+'"', argv[3])
                self.assertIn('certificate leaf[subject.OU] = "'+TEAM+'"', argv[3])
                return b''
            return self.apple_profile_command(*argv)

        with patch.object(profile, '_command', side_effect=legacy_command):
            self.assertEqual(profile.verify_profiled_issuer(self.entry, PIN, decode=self.decode), PIN)


if __name__ == '__main__':
    unittest.main()
