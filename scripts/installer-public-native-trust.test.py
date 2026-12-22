"""Signing REV5 S3 generated trust pin and native export, without linking or signing."""
import ast
from hashlib import sha256
import json
from pathlib import Path
import re
import runpy
import subprocess
import tempfile
import unittest

from installer_release_description import DESCRIPTION_MEMBER, carried_member
from installer_signing_trust import official_requirement, read_manifest_signing
from installer_update_policy import _encoded


SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent
ENTRY = ROOT/'native/zeroos/InstallerEntry.m'
EMIT = runpy.run_path(str(SCRIPTS/'installer-entry-build.py'))['_payload_header']
TEAM = 'FIXTUREABC'
CANDIDATE_TEAM = 'FIXTUREXYZ'
TEAM_MACRO = f'#define INSTALLER_OFFICIAL_TEAM "{TEAM}"'
EXPORT = re.compile(r'\bint\s+zeroos_installer_own_team\s*\(')
SIGNATURE = re.compile(r'\bint\s+zeroos_installer_own_team\s*\(\s*'
                       r'const\s+char\s*\*\s*\w+\s*,\s*void\s*\*\s*\w+\s*,\s*size_t\s+\w+\s*\)')
LINE_MARKER = re.compile(r'^# \d+ "([^"]+)"')


def signing(team=TEAM, **changes):
    return {'schema':2, 'kind':'developer-id', 'team':team,
            'identifiers': {
                'zeroOS.app':'local.zeroos.controller.development', 'ZER0.app':'local.zeroos.zer0.development',
                'helper':'local.zeroos.zer0.keyhelper', 'issuer':'local.zeroos.installer.entry',
                'carrier':'local.zeroos.update-delivery', 'outer':'local.zeroos.installer.delivery',
            },
            'entitlementProfile':'a'*64, **changes}


def candidate_members():
    profile = {'buildVersion':'69204', 'productCommit':'3'*40, 'productTree':'4'*40}
    raw = _encoded({'releaseProfile':profile, 'signing':signing(CANDIDATE_TEAM)})
    digest = sha256(raw).hexdigest()
    description = {
        'format':'zeroos-release-description', 'version':1, 'engine':1,
        'target':{
            'releaseID':'fixture-69205', 'buildVersion':'69205', 'productCommit':'5'*40,
            'productTree':'6'*40, 'runtimeInventorySha256':'7'*64, 'matchedManifestSha256':'8'*64,
        },
        'appsPayloadSha256':'9'*64,
        'starts':[{**profile, 'manifestSHA256':digest, 'manifest':'mac-or-carried', 'adapter':None}],
        'steps':[],
    }
    return {DESCRIPTION_MEMBER:_encoded(description), carried_member(digest):raw}


def sealed_python(header):
    marker = 'static const char INSTALLER_PYTHON_PROGRAM[] =\n'
    _, found, code = header.partition(marker)
    if not found or not code.endswith(';\n'):
        raise AssertionError('The fixture header did not contain the sealed Python program.')
    return ''.join(json.loads(fragment) for fragment in code[:-2].splitlines())


def literal_dictionaries(program):
    for node in ast.walk(ast.parse(program)):
        if not isinstance(node, ast.Dict):
            continue
        try:
            yield ast.literal_eval(node)
        except (ValueError, TypeError):
            continue


def native_entry_lines(preprocessed):
    active = False
    for line in preprocessed.splitlines():
        marker = LINE_MARKER.match(line)
        if marker:
            active = marker.group(1) == str(ENTRY)
        elif active:
            yield line


class SigningPinTests(unittest.TestCase):
    def test_seals_explicit_official_signing_line_in_both_native_and_python(self):
        value = signing()
        header = EMIT(ROOT, qualification=False, unified_official=True, official_signing=value)
        self.assertIn(TEAM_MACRO, header.splitlines())
        self.assertIn(value, list(literal_dictionaries(sealed_python(header))))

    def test_carried_candidate_team_cannot_supply_a_reference_pin(self):
        members = candidate_members()
        unconfigured = EMIT(ROOT, qualification=False, unified_official=True, release_members=members)
        self.assertNotIn('#define INSTALLER_OFFICIAL_TEAM', unconfigured)
        self.assertNotIn(signing(CANDIDATE_TEAM), list(literal_dictionaries(sealed_python(unconfigured))))
        configured = EMIT(ROOT, qualification=False, unified_official=True, release_members=members,
                          official_signing=signing())
        self.assertIn(TEAM_MACRO, configured.splitlines())
        observed = list(literal_dictionaries(sealed_python(configured)))
        self.assertIn(signing(), observed)
        self.assertNotIn(signing(CANDIDATE_TEAM), observed)

    def test_official_pin_refuses_invalid_or_cross_line_descriptors(self):
        self_line = signing(kind='self', selfSigner='ad-hoc',
                            identifiers={key:role+'.self' for key,role in signing()['identifiers'].items()})
        del self_line['team']
        wrong_roles = []
        for role in ('issuer', 'carrier', 'outer'):
            value = signing()
            value['identifiers'][role] = 'local.fixture.unrelated'
            wrong_roles.append(value)
        for value in (None, {}, TEAM, signing(team='fixtureabc'), signing(team=TEAM+'\n'),
                      signing(schema=True), *wrong_roles, self_line, signing(unrecognized=True)):
            with self.subTest(value=value):
                if value is None:
                    header = EMIT(ROOT, qualification=False, unified_official=True, official_signing=None)
                    self.assertNotIn('#define INSTALLER_OFFICIAL_TEAM', header)
                else:
                    with self.assertRaises(ValueError):
                        EMIT(ROOT, qualification=False, unified_official=True, official_signing=value)

    def test_legacy_modes_refuse_official_build_inputs(self):
        for options in ({'qualification':False}, {'qualification':False, 'fresh':True},
                        {'qualification':True}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                EMIT(ROOT, official_signing=signing(), **options)


class NativeOwnTeamExportTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory(prefix='zeroos-native-trust-source-')
        self.addCleanup(root.cleanup)
        self.scratch = Path(root.name)
        (self.scratch/'installer-entry-native.h').write_text(
            'static const InstallerNativePin installerNativePins[] = {{"fixture.dylib","fixture","0",1,0,1,{0}}};\n')
        (self.scratch/'installer-entry-stdlib.h').write_text(
            'extern const unsigned char zeroos_installer_stdlib[];\n'
            'static const FrozenModule installerFrozenModules[] = {{"fixture",zeroos_installer_stdlib,1}};\n')

    def clang(self, header, *, fresh=False, official=False, phase='-E'):
        (self.scratch/'installer-entry-pins.h').write_text(header)
        flags = [f'-DINSTALLER_FRESH={int(fresh)}']
        if official:
            flags.append('-DINSTALLER_UNIFIED_OFFICIAL=1')
        result = subprocess.run(
            ['/usr/bin/xcrun','clang',phase,'-target','arm64-apple-macos13.0','-fobjc-arc','-fblocks',
             '-I',str(self.scratch), *flags, str(ENTRY)], capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return '\n'.join(native_entry_lines(result.stdout))

    def test_absence_from_unpinned_official_and_legacy_modes(self):
        for fresh, qualification, official in ((False,False,False),(True,False,False),
                                               (False,True,False),(False,False,True)):
            with self.subTest(fresh=fresh, qualification=qualification, official=official):
                header = EMIT(ROOT, qualification=qualification, fresh=fresh, unified_official=official)
                self.assertNotRegex(self.clang(header, fresh=fresh, official=official), EXPORT)

    def test_team_macro_alone_cannot_enable_legacy_native_export(self):
        header = TEAM_MACRO+'\n'+EMIT(ROOT, qualification=False)
        self.assertNotRegex(self.clang(header), EXPORT)

    def test_running_engine_export_is_absent_from_nonofficial_modes(self):
        for fresh, qualification, official in ((False,False,False),(True,False,False),
                                               (False,True,False),(False,False,True)):
            with self.subTest(fresh=fresh, qualification=qualification, official=official):
                header = EMIT(ROOT, qualification=qualification, fresh=fresh, unified_official=official)
                compiled = self.clang(header, fresh=fresh, official=official)
                self.assertNotIn('zeroos_installer_own_engine', compiled)
                self.assertNotIn('zeroos_installer_own_identity', compiled)

    def test_running_engine_reads_only_the_verified_issuer_and_checks_its_exact_version(self):
        header = EMIT(ROOT, qualification=False, unified_official=True, official_signing=signing())
        native = self.clang(header, official=True)
        self.assertIn('zeroos_installer_own_engine', native)
        self.assertRegex(native, r'SecCodeCheckValidity\(self, kSecCSNoNetworkAccess, exact\)')
        self.assertRegex(native, r'SecStaticCodeCheckValidity\(disk, strict, exact\)')
        self.assertIn('info[CFBundleVersion]', native)

    def test_native_signed_version_parser_and_untrusted_running_process(self):
        header = EMIT(ROOT, qualification=False, unified_official=True, official_signing=signing())
        (self.scratch/'installer-entry-pins.h').write_text(header)
        source = self.scratch/'check.m'
        source.write_text(f'''#define main installer_main
#include "{ENTRY}"
#undef main
const unsigned char zeroos_installer_stdlib[] = {{0}};
int main(void) {{
    @autoreleasepool {{
        NSArray *invalid = @[@"", @"1", @"02", @"9999999999", @"2\\n", @"２", @2, [NSNull null],
                              [NSString stringWithCharacters:(unichar[]){{'2',0,'3'}} length:3]];
        for (id value in invalid)
            if (signedEngineNumber((__bridge CFDictionaryRef)@{{(id)kSecCodeInfoPList: @{{@"CFBundleVersion":value}}}})) return 1;
        if (signedEngineNumber((__bridge CFDictionaryRef)@{{}}) ||
            signedEngineNumber((__bridge CFDictionaryRef)@{{(id)kSecCodeInfoPList: @[]}})) return 2;
        for (NSString *value in @[@"2", @"10", @"999999999"])
            if (signedEngineNumber((__bridge CFDictionaryRef)@{{(id)kSecCodeInfoPList: @{{@"CFBundleVersion":value}}}}) != value.intValue) return 3;
        if (zeroos_installer_own_engine(INSTALLER_OFFICIAL_REQUIREMENT)) return 4;
    }}
    return 0;
}}''')
        probe = self.scratch/'check'
        subprocess.run(['/usr/bin/xcrun','clang','-fobjc-arc','-fblocks','-DINSTALLER_UNIFIED_OFFICIAL=1',
                        '-I',str(self.scratch),str(source),'-framework','AppKit','-framework','Security',
                        '-framework','LocalAuthentication','-o',str(probe)],
                       check=True, capture_output=True, timeout=30)
        subprocess.run([str(probe)], check=True, capture_output=True, timeout=10)

    def test_running_executable_vnode_and_complete_file_digest_are_both_required(self):
        header = EMIT(ROOT, qualification=False, unified_official=True, official_signing=signing())
        (self.scratch/'installer-entry-pins.h').write_text(header)
        source = self.scratch/'image.m'
        source.write_text(f'''#define main installer_main
#include "{ENTRY}"
#undef main
const unsigned char zeroos_installer_stdlib[] = {{0}};
int main(int argc, char **argv) {{
    @autoreleasepool {{
        struct proc_regionwithpathinfo region;
        if (argc != 3 || !runningImageRegion(&region)) return 1;
        int original = open(region.prp_vip.vip_path, O_RDONLY | O_NOFOLLOW_ANY);
        int copy = open(argv[2], O_RDONLY | O_NOFOLLOW_ANY);
        struct stat a, b;
        if (original < 0 || copy < 0 || fstat(original, &a) || fstat(copy, &b)) return 2;
        if (!runningBytesMatch(original, a, argv[1]) || runningBytesMatch(copy, b, argv[1])) return 3;
        char other[65];
        strlcpy(other, argv[1], sizeof other);
        other[0] = other[0] == '0' ? '1' : '0';
        if (runningBytesMatch(original, a, other)) return 4;
        NSDictionary *signing = @{{(id)kSecCodeInfoMainExecutable:
            [NSURL fileURLWithPath:@(region.prp_vip.vip_path)], (id)kSecCodeInfoIdentifier:@"local.zeroos.installer.entry"}};
        if (!signedExecutableMatches((__bridge CFDictionaryRef)signing, original) ||
            signedExecutableMatches((__bridge CFDictionaryRef)signing, copy)) return 5;
        NSMutableDictionary *different = [signing mutableCopy];
        different[(id)kSecCodeInfoIdentifier] = @"other.fixture";
        if (signedExecutableMatches((__bridge CFDictionaryRef)different, original)) return 6;
        close(copy); close(original);
        // The linker-generated fixture has no Developer ID. Exact bytes alone confer no role.
        if (zeroos_installer_own_identity(INSTALLER_OFFICIAL_REQUIREMENT, argv[1],
                                         "0123456789012345678901234567890123456789")) return 7;
    }}
    return 0;
}}''')
        probe = self.scratch/'image'
        subprocess.run(['/usr/bin/xcrun','clang','-fobjc-arc','-fblocks','-DINSTALLER_UNIFIED_OFFICIAL=1',
                        '-I',str(self.scratch),str(source),'-framework','AppKit','-framework','Security',
                        '-framework','LocalAuthentication','-o',str(probe)],
                       check=True, capture_output=True, timeout=30)
        raw = probe.read_bytes()
        copy = self.scratch/'identical-copy'
        copy.write_bytes(raw)
        subprocess.run([str(probe.resolve()), sha256(raw).hexdigest(), str(copy.resolve())], check=True,
                       capture_output=True, timeout=10)

    def test_complete_native_observation_enforces_w2_cdhash_and_running_identity(self):
        header = EMIT(ROOT, qualification=False, unified_official=True, official_signing=signing())
        (self.scratch/'installer-entry-pins.h').write_text(header)
        native = self.clang(header, official=True)
        for check in ('!signedExecutableMatches(information, image)', 'and cdhash H', 'and info[CFBundleVersion]',
                      'verifyOwnIssuer(requirement, team, sizeof team, &engine, cdhash, fd)',
                      'runningBytesMatch(fd, initial, sha256)', 'sameRunningImage(fd, initial)'):
            self.assertIn(check, native)

    def test_pinned_official_export_preprocesses_and_typechecks(self):
        header = EMIT(ROOT, qualification=False, unified_official=True, official_signing=signing())
        native = self.clang(header, official=True)
        self.assertRegex(native, SIGNATURE)
        self.assertIn(f'"{TEAM}"', native)
        self.clang(header, official=True, phase='-fsyntax-only')

    def test_official_source_uses_signed_self_identity_and_compiled_requirement(self):
        header = EMIT(ROOT, qualification=False, unified_official=True, official_signing=signing())
        native = self.clang(header, official=True)
        for api in ('SecCodeCopySelf', 'SecCodeCheckValidity', 'SecCodeCopyStaticCode',
                    'SecStaticCodeCheckValidity', 'SecCodeCopySigningInformation', 'SecRequirementCopyData'):
            with self.subTest(api=api):
                self.assertRegex(native, rf'\b{api}\s*\(')
        for value in ('kSecCodeInfoDesignatedRequirement', 'kSecCodeInfoImplicitDesignatedRequirement',
                      'kSecCodeInfoTeamIdentifier', 'kSecCSStrictValidate', 'kSecCSNoNetworkAccess'):
            with self.subTest(value=value):
                self.assertIn(value, native)
        expression = re.search(r'\bstrcmp\(requirement,\s*([^\n]+)\)\s*!=\s*0', native)
        self.assertIsNotNone(expression)
        strings = re.findall(r'"(?:\\.|[^"\\])*"', expression.group(1))
        native_requirement = ''.join(json.loads(fragment) for fragment in strings)
        expected = read_manifest_signing({'schema':3, 'signing':signing()})
        self.assertEqual(native_requirement, official_requirement(expected, 'issuer'))


if __name__ == '__main__':
    unittest.main()
