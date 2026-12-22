"""Source trust fixtures. Calls to Apple's tools are verification/compilation only."""
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
import plistlib
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import installer_finder_delivery as delivery
import installer_public_signing as public
import installer_unified_entry as unified_entry
import local_signing
import installer_signing_trust as trust

TEAM = 'FIXTUREABC'
OTHER_TEAM = 'FIXTUREXYZ'
ROLES = {
    'zeroOS.app': 'local.zeroos.controller.development',
    'ZER0.app': 'local.zeroos.zer0.development',
    'helper': 'local.zeroos.zer0.keyhelper',
    'issuer': 'local.zeroos.installer.entry',
    'carrier': 'local.zeroos.update-delivery',
    'outer': 'local.zeroos.installer.delivery',
}


def official(**changes):
    return {'schema': 2, 'kind': 'developer-id', 'team': TEAM, 'identifiers': dict(ROLES),
            'entitlementProfile': 'a'*64, **changes}


def contributor(signer='ad-hoc'):
    return {'schema': 2, 'kind': 'self', 'selfSigner': signer,
            'identifiers': {role: identifier+'.self' for role, identifier in ROLES.items()},
            'entitlementProfile': 'b'*64}


def manifest(signing):
    return {'schema': 3, 'signing': signing}


class SignatureFixture:
    """An Apple verifier double with generated certificate and code observations."""

    def __init__(self, requirement, **changes):
        self.compiled = []
        self.checked = []
        self.requirement = requirement
        self.metadata = dict(identifier=ROLES['issuer'], team=TEAM, apple_anchor=True,
                             intermediate=True, application_leaf=True, valid=True,
                             version='2')
        self.metadata.update(changes)

    def __call__(self, *argv):
        if argv[0] == '/usr/bin/csreq':
            self.compiled.append(argv)
            return trust._command(*argv)
        if argv[:3] == ('/usr/bin/codesign', '--display', '-r-'):
            return self.requirement
        if argv[:3] != ('/usr/bin/codesign', '--verify', '--strict'):
            raise AssertionError(argv)
        self.checked.append(argv)
        text = argv[3]
        m = self.metadata
        predicates = [f'identifier "{m["identifier"]}"', f'certificate leaf[subject.OU] = "{m["team"]}"',
                      'anchor apple generic', 'certificate 1[field.1.2.840.113635.100.6.2.6]',
                      'certificate leaf[field.1.2.840.113635.100.6.1.13]']
        # A fake Apple/Developer ID trust result is orthogonal to a matching stored DR.
        numeric = 'info[CFBundleVersion]' not in text or f'info[CFBundleVersion] = "{m["version"]}"' in text
        if not (m['valid'] and m['apple_anchor'] and m['intermediate'] and m['application_leaf']
                and all(part in text for part in predicates) and numeric):
            raise trust.SigningTrustError('Fixture strict verification rejected code.')
        return ''


class SigningTrustTests(unittest.TestCase):
    def setUp(self):
        self.line = trust.read_manifest_signing(manifest(official()))
        self.requirement = trust.official_requirement(self.line, 'issuer')
        self.code = Path('/private/tmp/synthetic-issuer')
        self.own = Mock(return_value=TEAM)

    def verifier(self, sealed=None, **changes):
        if sealed is None:
            sealed = 'designated => '+self.requirement+'\n'
        return SignatureFixture(sealed, **changes)

    def check_code(self, fixture, role='issuer', line=None):
        trust.verify_official_artifact(self.line, line or self.line, role, self.code, command=fixture)

    def check_peer(self, fixture, version='2', minimum=2):
        trust.verify_official_peer(self.line, self.line, 'zeroOS.app', self.own, 'issuer', self.code,
                                   observed_version=version, minimum=minimum, command=fixture)

    def test_strict_verification_has_time_to_read_large_signed_bundles(self):
        with patch.object(trust.subprocess, 'run') as run:
            trust._command('/usr/bin/codesign', '--verify', '--strict', str(self.code))
            self.assertEqual(run.call_args.kwargs['timeout'], 180)
            trust._command('/usr/bin/codesign', '--display', str(self.code))
            self.assertEqual(run.call_args.kwargs['timeout'], 30)
            run.side_effect = subprocess.TimeoutExpired('codesign', 180)
            with self.assertRaises(trust.SigningTrustError):
                trust._command('/usr/bin/codesign', '--verify', '--strict', str(self.code))

    def test_official_and_self_descriptor_are_closed_and_cannot_cross(self):
        self_line = trust.read_manifest_signing(manifest(contributor()))
        self.assertFalse(trust.same_line(self.line, self_line))
        with self.assertRaises(trust.SigningTrustError):
            trust.official_requirement(self_line, 'issuer')
        for row in (official(selfSigner='ad-hoc'), contributor() | {'team':TEAM},
                    official(extra=True), official(schema=True), official(entitlementProfile='f'),
                    contributor({'certificateSHA256':'b'*64,'certificateSHA1':'c'*40,'extra':0})):
            with self.subTest(row=row), self.assertRaises(trust.SigningTrustError):
                trust.read_manifest_signing(manifest(row))

    def test_role_set_syntax_and_separation_are_exact(self):
        roles = dict(ROLES)
        del roles['issuer']
        for row in (official(identifiers=roles), official(identifiers=ROLES | {'additional':'local.extra'}),
                    official(identifiers=ROLES | {'carrier': ROLES['issuer']}),
                    official(identifiers=ROLES | {'issuer': 'local.zeroos" or anchor trusted'}),
                    official(identifiers=ROLES | {'issuer': ROLES['issuer']+'.self'}),
                    contributor() | {'identifiers':ROLES}, official(team='badTeam'),
                    official(team=1234567890), official(team='fixtureabc'), official(team=TEAM+'\n')):
            with self.subTest(row=row), self.assertRaises(trust.SigningTrustError):
                trust.read_manifest_signing(manifest(row))
        with self.assertRaises(trust.SigningTrustError):
            trust.official_requirement(self.line, 'disk-image')

    def test_normal_reader_refuses_legacy_other_schemas_and_mixed_forms(self):
        pins = local_signing.descriptor('a'*64,'b'*40)
        legacy = {'schema':2,'localSigning':pins}
        for row in (legacy, manifest(official()) | {'localSigning':pins},
                    legacy | {'signing':official()}, {'schema':1,'localSigning':pins}, {'schema':3}, None):
            with self.subTest(row=row), self.assertRaises(trust.SigningTrustError):
                trust.read_manifest_signing(row)
        with self.assertRaises(trust.SigningTrustError):
            trust.read_manifest_signing(legacy, allow_legacy=1)
        old = trust.read_manifest_signing(legacy, allow_legacy=True)
        self.assertFalse(trust.same_line(old, self.line))
        self.assertTrue(trust.same_line(old, trust.read_manifest_signing(deepcopy(legacy), allow_legacy=True)))
        with self.assertRaises(trust.SigningTrustError):
            trust.read_manifest_signing({'schema':2,'localSigning':pins | {'applications':ROLES}}, allow_legacy=True)
        with self.assertRaises(trust.SigningTrustError):
            trust.official_requirement(old, 'issuer')

    def test_official_line_compares_roles_and_team_not_per_release_entitlements(self):
        changed = trust.read_manifest_signing(manifest(official(entitlementProfile='b'*64)))
        self.assertTrue(trust.same_line(self.line, changed))
        for descriptor in (official(team=OTHER_TEAM), official(identifiers=ROLES | {'issuer':'local.wrong.issuer'})):
            other = trust.read_manifest_signing(manifest(descriptor))
            self.assertFalse(trust.same_line(self.line, other))
            unused = Mock()
            with self.assertRaises(trust.SigningTrustError):
                self.check_code(unused, line=other)
            unused.assert_not_called()

    def test_self_line_compares_both_carried_certificate_pins(self):
        signed = {'certificateSHA256':'b'*64,'certificateSHA1':'c'*40}
        self_line = lambda signer:trust.read_manifest_signing(manifest(contributor(signer)))
        self.assertTrue(trust.same_line(self_line(signed),self_line(deepcopy(signed))))
        for other in ('ad-hoc', signed | {'certificateSHA256':'d'*64}, signed | {'certificateSHA1':'d'*40}):
            self.assertFalse(trust.same_line(self_line(signed),self_line(other)))

    def test_both_binary_compilation_and_strict_check_accept_comments(self):
        commented = self.requirement.replace('] and certificate', '] /* exists */ and certificate')
        fixture = self.verifier('designated => '+commented+'\n')
        self.check_code(fixture)
        self.assertEqual(len(fixture.compiled),2)
        self.assertEqual(len(fixture.checked),1)

    def test_matching_external_requirement_cannot_excuse_weak_own_dr(self):
        weak = 'designated => identifier "'+ROLES['issuer']+'" and anchor apple generic\n'
        with self.assertRaises(trust.SigningTrustError):
            self.check_code(self.verifier(weak))

    def test_missing_duplicate_and_unreadable_own_dr_refused(self):
        valid = 'designated => '+self.requirement+'\n'
        for text in ('', 'executable\n', valid+valid, 'designated => malformed syntax\n'):
            with self.subTest(text=text), self.assertRaises(trust.SigningTrustError):
                self.check_code(self.verifier(text))

    def test_matching_own_dr_cannot_excuse_wrong_role_or_certificate(self):
        for changes in (dict(identifier=ROLES['helper']),dict(team=OTHER_TEAM),
                        dict(valid=False),dict(application_leaf=False),dict(intermediate=False),
                        dict(apple_anchor=False)):
            with self.subTest(changes=changes), self.assertRaises(trust.SigningTrustError):
                self.check_code(self.verifier(**changes))

    def test_strict_predicate_binds_the_role_and_team_without_a_certificate_pin(self):
        fixture = self.verifier()
        self.check_code(fixture)
        self.assertEqual(len(fixture.checked), 1)
        external = fixture.checked[0][3]
        self.assertIn(f'identifier "{ROLES["issuer"]}"', external)
        self.assertIn(f'certificate leaf[subject.OU] = "{TEAM}"', external)
        self.assertNotIn('certificate leaf =', external)

    def test_command_does_not_mix_stderr_into_stdout(self):
        observed = trust._command('/bin/sh', '-c', 'echo out; echo "designated => x" >&2')
        self.assertEqual(observed, 'out\n')

    def test_implicit_requirement_cannot_be_supplied_by_a_path_on_stderr(self):
        native_run = subprocess.run
        forged = 'designated => '+self.requirement
        code = Path('/private/tmp')/('fake-code\n'+forged)
        output = '# '+forged+'\n'
        diagnostic = f'Executable={code}\nIdentifier={ROLES["issuer"]}\n'
        strict = Mock()

        def run(argv, **kwargs):
            if argv[:3] == ('/usr/bin/codesign', '--display', '-r-'):
                self.assertEqual(argv[3], str(code))
                return subprocess.CompletedProcess(argv, 0, stdout=output, stderr=diagnostic)
            if argv[0] == '/usr/bin/codesign':
                strict(argv)
                return subprocess.CompletedProcess(argv, 0, stdout='', stderr='')
            return native_run(argv, **kwargs)

        with patch.object(trust.subprocess, 'run', side_effect=run):
            with self.assertRaisesRegex(trust.SigningTrustError, 'missing or unreadable'):
                trust.verify_official_artifact(self.line, self.line, 'issuer', code)
        strict.assert_not_called()

    def test_command_refuses_nonzero_exit(self):
        with self.assertRaises(trust.SigningTrustError):
            trust._command('/usr/bin/false')

    def test_runtime_uses_independently_verified_self_and_exact_peer_version(self):
        fixture = self.verifier(version='8')
        self.check_peer(fixture,version='8')
        self.own.assert_called_once_with(trust.official_requirement(self.line,'zeroOS.app'))
        self.assertIn('info[CFBundleVersion] = "8"',fixture.checked[0][3])
        with self.assertRaises(trust.SigningTrustError):
            self.check_peer(self.verifier(version='1'),version='8')

    def test_invalid_or_missing_own_team_cannot_be_replaced_by_candidate(self):
        class EqualToEveryTeam:
            def __ne__(self, _other):
                return False

        class UnverifiedString(str):
            pass

        for own_team in (None,'',OTHER_TEAM,EqualToEveryTeam(),UnverifiedString(TEAM)):
            self.own.return_value = own_team
            fixture = Mock(wraps=self.verifier())
            with self.assertRaises(trust.SigningTrustError):
                self.check_peer(fixture)
            fixture.assert_not_called()
        self.own.side_effect = trust.SigningTrustError('Own signature verification failed.')
        fixture = Mock(wraps=self.verifier())
        with self.assertRaises(trust.SigningTrustError):
            self.check_peer(fixture)
        fixture.assert_not_called()

    def test_numeric_floor_and_shape(self):
        for value in ('abc','1','0','01','+2','2.0','2\n',' 2','9999999999','２',2,True,None):
            with self.subTest(value=value), self.assertRaises(trust.SigningTrustError):
                self.check_peer(Mock(),version=value)
        for floor in (1,'2',True,0,1000000000):
            with self.subTest(floor=floor), self.assertRaises(trust.SigningTrustError):
                self.check_peer(Mock(),minimum=floor)
        self.check_peer(self.verifier(version='10'),version='10',minimum=9)

    def test_nonissuer_refuses_noncanonical_version_and_boolean_floor(self):
        for version, minimum in (('01', 1), ('1', True)):
            with self.subTest(version=version, minimum=minimum):
                requirement = trust.official_requirement(self.line, 'helper')
                command = Mock(wraps=SignatureFixture('designated => '+requirement+'\n',
                                                       identifier=ROLES['helper'], version=version))
                with self.assertRaises(trust.SigningTrustError):
                    trust.verify_official_peer(self.line, self.line, 'zeroOS.app', self.own, 'helper',
                                               self.code, observed_version=version, minimum=minimum,
                                               command=command)
                command.assert_not_called()

    def test_native_tools_reject_unsigned_fixture_without_signing_it(self):
        with tempfile.TemporaryDirectory() as root:
            file = Path(root)/'unsigned'
            file.write_bytes(b'not signed code')
            with self.assertRaises(trust.SigningTrustError):
                trust.verify_official_artifact(self.line,self.line,'issuer',file)

    def test_apple_compiles_the_exact_version_predicate(self):
        fixture = self.verifier(version='10')
        self.check_peer(fixture,version='10',minimum=9)
        external = fixture.checked[0][3]
        with tempfile.TemporaryDirectory() as root:
            out = Path(root)/'external'
            trust._command('/usr/bin/csreq','-r'+external[2:],'-b',str(out))
            self.assertGreater(out.stat().st_size, 0)


class PublicCarrierTests(unittest.TestCase):
    def setUp(self):
        self.line = trust.read_manifest_signing(manifest(official()))
        scope = tempfile.TemporaryDirectory()
        self.addCleanup(scope.cleanup)
        self.carrier = Path(scope.name).resolve() / delivery.CARRIER
        self.contents = self.carrier / 'Contents'
        self.contents.mkdir(parents=True)
        self.metadata = self.contents / 'Info.plist'
        self.pin = 'c' * 64
        self.info = {**delivery.META, 'CFBundleVersion': '2', 'IncomingManifestSHA256': self.pin}
        self.write_info(self.info)
        self.own = Mock(return_value=TEAM)

    def write_info(self, info, *, fmt=plistlib.FMT_BINARY):
        self.metadata.write_bytes(plistlib.dumps(info, fmt=fmt))

    def verifier(self, *, role='carrier', team=TEAM, **changes):
        requirement = trust.official_requirement(self.line, 'carrier')
        return SignatureFixture('designated => '+requirement+'\n', identifier=ROLES[role], team=team, **changes)

    def verify(self, command, *, expected=None, own_role='outer'):
        return delivery.verify_public_carrier(self.carrier, expected or self.line, own_role=own_role,
                                             verify_running_signature=self.own, command=command)

    def test_exact_carrier_role_and_consumed_info_digest_are_verified(self):
        command = self.verifier()
        self.assertEqual(self.verify(command), self.pin)
        self.own.assert_called_once_with(trust.official_requirement(self.line, 'outer'))
        self.assertEqual(command.checked[0][3], '-R=(' + trust.official_requirement(self.line, 'carrier')
                         + ') and info[IncomingManifestSHA256] = "' + self.pin + '"')
        self.assertNotIn('certificate leaf =', command.checked[0][3])
        self.assertEqual(len(command.compiled), 2)
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)/'carrier'
            trust._command('/usr/bin/csreq', '-r'+command.checked[0][3][2:], '-b', str(output))
            self.assertTrue(output.read_bytes())

    def test_failed_own_authority_refuses_before_reading_candidate(self):
        for reply in (None, '', OTHER_TEAM, RuntimeError('invalid own signature')):
            self.own.reset_mock(side_effect=True, return_value=True)
            if isinstance(reply, Exception):
                self.own.side_effect = reply
            else:
                self.own.return_value = reply
            command = Mock()
            with self.subTest(reply=reply), patch.object(delivery, 'immutable_input') as read:
                with self.assertRaises(trust.SigningTrustError):
                    self.verify(command)
                read.assert_not_called()
                command.assert_not_called()

    def test_no_candidate_team_crossed_role_or_self_line_can_supply_public_trust(self):
        other = trust.read_manifest_signing(manifest(official(team=OTHER_TEAM)))
        self_signing = trust.read_manifest_signing(manifest(contributor()))
        custom_roles = {**ROLES, 'carrier':'local.zeroos.carrier-other'}
        wrong_role = trust.read_manifest_signing(manifest(official(identifiers=custom_roles)))
        for expected in (self_signing, other, wrong_role):
            command = Mock()
            with self.subTest(expected=expected), self.assertRaises(trust.SigningTrustError):
                self.verify(command, expected=expected)
            command.assert_not_called()
        for candidate in (self.verifier(role='issuer'), self.verifier(team=OTHER_TEAM),
                          self.verifier(application_leaf=False)):
            with self.assertRaises(trust.SigningTrustError):
                self.verify(candidate)
        command = Mock()
        with self.assertRaises(trust.SigningTrustError):
            self.verify(command, own_role='helper')
        command.assert_not_called()

    def test_public_carrier_has_only_fixed_binary_fields_and_no_executable_directory(self):
        for row in ({**self.info, 'PreviousManifestSHA256':'e'*64},
                    {**self.info, 'TeamIdentifier':TEAM},
                    {**self.info, 'CFBundleExecutable':'payload'},
                    {**self.info, 'CFBundleVersion':'1'},
                    {**self.info, 'IncomingManifestSHA256':'C'*64}):
            self.write_info(row)
            command = Mock()
            with self.subTest(row=row), self.assertRaises(trust.SigningTrustError):
                self.verify(command)
            command.assert_not_called()
        self.write_info(self.info, fmt=plistlib.FMT_XML)
        with self.assertRaises(trust.SigningTrustError):
            self.verify(Mock())
        self.write_info(self.info)
        (self.contents/'MacOS').mkdir()
        command = self.verifier()
        with self.assertRaises(trust.SigningTrustError):
            self.verify(command)
        self.assertEqual(command.checked, [])

    def test_carrier_rechecks_consumed_bytes_after_verification(self):
        verifier = self.verifier()

        def change_manifest_pin_during_check(*argv):
            result = verifier(*argv)
            if argv[1] == '--verify':
                self.write_info({**self.info, 'IncomingManifestSHA256':'e'*64})
            return result

        with self.assertRaisesRegex(trust.SigningTrustError, 'changed during verification'):
            self.verify(change_manifest_pin_during_check)

    def test_legacy_carrier_stays_in_its_two_package_leaf_pinned_lane(self):
        payload = self.carrier.parent/delivery.PAYLOAD
        payload.mkdir()
        incoming, previous = payload/'incoming', payload/'previous'
        incoming.mkdir()
        previous.mkdir()
        for directory in (incoming, previous):
            (directory/'installation-package.json').write_bytes(directory.name.encode('ascii'))
        self.carrier.rename(payload/delivery.CARRIER)
        self.metadata = payload/delivery.CARRIER/'Contents'/'Info.plist'
        pins = {'IncomingManifestSHA256':sha256(b'incoming').hexdigest(),
                'PreviousManifestSHA256':sha256(b'previous').hexdigest(), 'KeyHelperIdentity':'c'*64+':'+'d'*40}
        self.write_info({**delivery.META, **pins})
        signer = 'b'*40
        with patch.object(delivery, '_verify_carrier') as legacy:
            resolved = delivery.resolve(incoming, signer)
            self.assertEqual(resolved, ((incoming, pins['IncomingManifestSHA256'], pins['KeyHelperIdentity']),
                                        (previous, pins['PreviousManifestSHA256'], pins['KeyHelperIdentity'])))
            legacy.assert_called_once_with(payload/delivery.CARRIER, signer.upper(), {**delivery.META, **pins})
        self.write_info(self.info)
        with patch.object(delivery, '_verify_carrier') as legacy:
            with self.assertRaises(ValueError):
                delivery.resolve(incoming, signer)
            legacy.assert_not_called()


class NativeTeamBridgeTests(unittest.TestCase):
    def test_native_export_is_scoped_to_the_fixed_issuer_and_produces_exact_team(self):
        def answer(requirement, output, capacity):
            self.assertEqual(requirement.decode('ascii'), trust.official_requirement(
                public.public_signing_line(official()), 'issuer'))
            self.assertEqual(capacity, 11)
            output.value = TEAM.encode('ascii')
            return 1

        native = Mock(side_effect=answer)
        process = Mock(zeroos_installer_own_team=native)
        with patch.object(public.ctypes, 'CDLL', return_value=process) as library:
            signed = public.require_running_issuer(official())
            library.assert_called_once_with(None)
        self.assertEqual(signed.team, TEAM)
        self.assertEqual(native.call_count, 1)

    def test_incomplete_or_wrong_native_result_never_allows_the_unified_operation(self):
        for result, team in ((0, TEAM), (1, ''), (1, OTHER_TEAM)):
            def answer(_requirement, output, _capacity):
                output.value = team.encode('ascii')
                return result

            process = Mock(zeroos_installer_own_team=Mock(side_effect=answer))
            with self.subTest(result=result, team=team), patch.object(public.ctypes, 'CDLL', return_value=process):
                with self.assertRaises(trust.SigningTrustError):
                    public.require_running_issuer(official())
                self.assertEqual(unified_entry.main(['--finder-install'], official_signing=official()), 76)
        with patch.object(public.ctypes, 'CDLL', return_value=object()):
            with self.assertRaises(trust.SigningTrustError):
                public.require_running_issuer(official())

    def test_running_engine_uses_the_process_symbol_and_independent_official_role(self):
        for version in (2, 9, 10, 999999999):
            check = Mock(return_value=version)
            with self.subTest(version=version), patch.object(public.ctypes, 'CDLL',
                    return_value=Mock(zeroos_installer_own_engine=check)) as library:
                self.assertEqual(public.running_issuer_engine(official()), version)
                library.assert_called_once_with(None)
                check.assert_called_once_with(trust.official_requirement(
                    public.public_signing_line(official()), 'issuer').encode('ascii'))

    def test_complete_running_identity_uses_its_own_authenticated_w2(self):
        descriptor = public.public_signing_line(official())
        digest, cdhash = '1'*64, '2'*40
        check = Mock(return_value=4)
        with patch.object(public.ctypes, 'CDLL', return_value=Mock(zeroos_installer_own_identity=check)) as library:
            observed = public.verified_running_issuer(descriptor, executable_sha256=digest, cdhash=cdhash)
        self.assertEqual(observed, {'team': TEAM, 'identifier': ROLES['issuer'], 'role':'issuer',
                                    'executableSHA256':digest, 'engine':4})
        library.assert_called_once_with(None)
        check.assert_called_once_with(trust.official_requirement(descriptor, 'issuer').encode('ascii'),
                                      digest.encode('ascii'), cdhash.encode('ascii'))

    def test_running_identity_refuses_missing_or_malformed_proof(self):
        descriptor = public.public_signing_line(official())
        for sha, cd in ((None, '2'*40), ('1'*64, '2'*40+'\n'), ('0'*63+'G', '2'*40)):
            with self.subTest(sha=sha, cd=cd), patch.object(public.ctypes, 'CDLL') as library:
                with self.assertRaises(trust.SigningTrustError):
                    public.verified_running_issuer(descriptor, executable_sha256=sha, cdhash=cd)
                library.assert_not_called()
        for result in (1, 0, True, 1000000000, '5', OSError('fixture')):
            export = Mock(side_effect=result) if isinstance(result, OSError) else Mock(return_value=result)
            with self.subTest(result=result), patch.object(public.ctypes, 'CDLL',
                    return_value=Mock(zeroos_installer_own_identity=export)), self.assertRaises(trust.SigningTrustError):
                public.verified_running_issuer(descriptor, executable_sha256='1'*64, cdhash='2'*40)
        with patch.object(public.ctypes, 'CDLL', return_value=object()), self.assertRaises(trust.SigningTrustError):
            public.verified_running_issuer(descriptor, executable_sha256='1'*64, cdhash='2'*40)

    def test_invalid_engine_or_missing_export_refuses(self):
        for version in (0, 1, -1, 1000000000, True, '2'):
            with self.subTest(version=version), patch.object(public.ctypes, 'CDLL', return_value=Mock(
                    zeroos_installer_own_engine=Mock(return_value=version))), self.assertRaises(trust.SigningTrustError):
                public.running_issuer_engine(official())
        with patch.object(public.ctypes, 'CDLL', return_value=object()), self.assertRaises(trust.SigningTrustError):
            public.running_issuer_engine(official())

    def test_verified_own_team_does_not_make_an_unwired_public_entry_actionable(self):
        with patch.object(public, 'require_running_issuer', return_value=self) as check:
            self.assertEqual(unified_entry.main(['--finder-install'], official_signing=official()), 76)
            self.assertEqual(unified_entry.main(['--finder-finish'], official_signing=official()), 76)
            # 205 S3 B4a: Update is an official action too; without release members it refuses (76). The 205
            # switch ships Update off (refused before this check); the test-only patch keeps this covered for 206.
            with patch('installer_public_chooser.APPS_UPDATE_ENABLED', True):
                self.assertEqual(unified_entry.main(['--finder-update'], official_signing=official()), 76)
            self.assertEqual(check.call_count, 3)
            check.reset_mock()
            self.assertEqual(unified_entry.main(['--finder-open'], official_signing=official()), 2)
            check.assert_not_called()


def load_tests(loader, suite, _pattern):
    # Keep the new public signing fixtures in the existing registered trust
    # group. The extra modules are trusted repository test source, never payloads.
    for filename, names in (
        ('installer-public-issuer-profile.test.py', ('PublicIssuerProfileTests',)),
        ('installer-public-native-trust.test.py', ('SigningPinTests', 'NativeOwnTeamExportTests')),
    ):
        fixtures = runpy.run_path(str(Path(__file__).with_name(filename)))
        for name in names:
            suite.addTests(loader.loadTestsFromTestCase(fixtures[name]))
    return suite


if __name__ == '__main__':
    unittest.main()
