"""Stage 4: Developer ID seal of both product apps over a built matched pair (build-paired.py).

No Owner signing identity exists in tests. Mechanics run the exact production codesign command with the
identity swapped for ad-hoc; the production verifiers then refuse those ad-hoc seals. The genuine Developer ID
positive control uses the pinned Node named by ZEROOS_QUALIFICATION_NODE (the registrar passes it); without it the
control fails.
"""
from contextlib import ExitStack
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import installer_official_helper_pin as official_helper
import installer_signing_trust as trust
import key_helper_pin
from installer_issuer_runtime import ISSUER_ID
from installer_maintenance_engine import canonical
from installer_owned_native_paths import RELEASE_NATIVE
from installer_public_signing import public_signing_line
from rollback_kit import inventory, inventory_digest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('stage4_paired_builder', ROOT/'native/zeroos/build-paired.py')
builder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(builder)
VIEWER_SPEC = importlib.util.spec_from_file_location('stage4_viewer_tools', ROOT/'native/zer0/build-release.py')
viewer_tools = importlib.util.module_from_spec(VIEWER_SPEC)
VIEWER_SPEC.loader.exec_module(viewer_tools)

TEAM = 'FIXTUREABC'
IDENTITY = 'a'*40
APPS = {'zeroOS.app': 'local.zeroos.controller.development', 'ZER0.app': 'local.zeroos.zer0.development'}
RELEASE = 'zeroos-69204-fixture'
INTENTS = b'# fixture intents\n'
ENGINE = 7  # the approved minimum issuer engine, a plain release input
NODE_SHA256 = '27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1'  # pinned Node 24.19.0 (runtime-manifest.json)
ADHOC_FLAGS = key_helper_pin.REQUIRED_FLAGS | 0x2  # ad-hoc mechanics only: runtime plus the ad-hoc bit
VERIFIED = {'fixture': 'release verification'}
builder_verify_app = builder.verify_app


def line(team=TEAM, kind='developer-id', **overrides):
    identifiers = {**APPS, 'helper': key_helper_pin.IDENTIFIER, 'issuer': ISSUER_ID,
                   'carrier': 'local.zeroos.update-delivery', 'outer': 'local.zeroos.installer.delivery', **overrides}
    descriptor = {'schema': 2, 'kind': kind, 'identifiers': identifiers, 'entitlementProfile': 'e'*64}
    if kind == 'developer-id':
        descriptor['team'] = team
        return public_signing_line(descriptor)
    descriptor['selfSigner'] = 'ad-hoc'
    descriptor['identifiers'] = {role: value+'.self' for role, value in identifiers.items()}
    return trust.read_manifest_signing({'schema': 3, 'signing': descriptor})


def profile(team=TEAM, owned=True):
    value = {'schema': 3, 'releaseID': RELEASE, 'productCommit': 'a'*40, 'productTree': 'b'*40, 'frontendDigest': '1'*64,
             'launcherSha256': '2'*64, 'controllerIntentsSha256': sha256(INTENTS).hexdigest(), 'productInventorySha256': '4'*64,
             'buildVersion': '69204', 'qualifiedInventorySha256': '5'*64, 'frontendHelperSha256': '6'*64,
             'identity': {'schema': 2, 'mode': 'production-required', 'scope': 'production', 'binding': 'login-record-v1',
                          'namespace': None, 'workspace': 'zeroos-qualification'}}
    if owned:
        value['ownedPython'] = {'version': '3.12.14', 'team': team, 'native': {name: '7'*64 for name in RELEASE_NATIVE},
                                'launcherSha256': '8'*64}
    return value


def run(*argv):
    subprocess.run(argv, check=True, capture_output=True, stdin=subprocess.DEVNULL, timeout=120)


def flags(path):
    text = subprocess.run(['/usr/bin/codesign', '-d', '--verbose=2', str(path)], capture_output=True, text=True,
                          check=True).stderr
    return int(re.findall(r'flags=0x([0-9a-f]+)\(', text)[0], 16)


def designated(path):
    text = subprocess.run(['/usr/bin/codesign', '-d', '-r-', str(path)], capture_output=True, text=True, check=True)
    return re.findall(r'^designated => (.+)$', text.stdout+text.stderr, re.M)


def compiled(requirement):
    with tempfile.TemporaryDirectory(prefix='zeroos-stage4-dr-') as scratch:
        return trust._compiled(requirement, Path(scratch)/'dr', trust._command)


class Fixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tools = tempfile.TemporaryDirectory(prefix='zeroos-stage4-tools-')
        tools = Path(cls.tools.name).resolve()
        (tools/'main.c').write_text('int main(void){return 0;}\n')
        cls.exe = tools/'exe'
        run('/usr/bin/xcrun', 'clang', '-target', 'arm64-apple-macos13.0', '-o', str(cls.exe), str(tools/'main.c'))

    @classmethod
    def tearDownClass(cls):
        cls.tools.cleanup()

    def setUp(self):
        scope = tempfile.TemporaryDirectory(prefix='zeroos-stage4-')
        self.addCleanup(scope.cleanup)
        self.root = Path(scope.name).resolve()
        self.line = line()
        self.profile = profile()

    def executable(self, path, identifier=None):
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(self.exe, path)
        path.chmod(0o755)
        if identifier:
            run('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', '--options', 'runtime',
                '--identifier', identifier, str(path))
        return path

    def stage_two(self, identifier=key_helper_pin.IDENTIFIER, team=TEAM):
        """Stage 2 output: the separately signed K1 helper and its component lock in viewer staging."""
        viewer = self.root/'stage-2-leaves/ZER0.app'
        helper = self.executable(viewer/key_helper_pin.HELPER_RELATIVE, identifier)
        raw = helper.read_bytes()
        code = key_helper_pin.code_signature(raw)
        lock = official_helper.canonical_lock(sha256(raw).hexdigest(), 4, 69204)
        (viewer/'Contents/Resources').mkdir()
        (viewer/'Contents/Resources'/official_helper.COMPONENT_RESOURCE).write_bytes(lock)
        pin = {'schema': 2, 'kind': 'developer-id', 'team': team, 'role': 'helper', 'identifier': code['identifier'],
               'helperVersion': 4, 'arch': 'arm64', 'size': len(raw), 'sha256': sha256(raw).hexdigest(),
               'cdhash': code['cdhash'], 'codeDirectoryFlags': code['flags'], 'componentLockSHA256': sha256(lock).hexdigest()}
        return viewer, pin

    def pair(self):
        """A matched pair as build_matched leaves it: ad-hoc seals and the committed local helper."""
        pair = self.root/'pair'
        release = pair/'releases'/RELEASE
        (release/'scripts').mkdir(parents=True)
        (release/'backend-release.json').write_bytes(b'{"fixture": true}\n')
        (release/'scripts/controller_intents.py').write_bytes(INTENTS)
        (release/'scripts/controller_startup.py').write_bytes(b'# fixture startup\n')
        python = release/'runtime/python/bin/zeroos-python'
        python.parent.mkdir(parents=True)
        python.write_bytes(b'owned python launcher stand-in, signed in stage 2\n')
        (pair/'release-inventory.json').write_bytes(b'{"fixture": "runtime inventory"}\n')
        shutil.copy2(pair/'release-inventory.json', pair/'releases'/(RELEASE+'.inventory.json'))
        identity = builder.native_identity_policy(self.profile['identity'])
        for app, executable in (('zeroOS.app', 'zeroOS'), ('ZER0.app', 'ZER0')):
            contents = pair/app/'Contents'
            self.executable(contents/'MacOS'/executable)
            (contents/'Resources').mkdir()
            info = {'CFBundleIdentifier': APPS[app], 'CFBundleExecutable': executable, 'CFBundlePackageType': 'APPL',
                    'CFBundleVersion': '69204', 'LSMinimumSystemVersion': '26.2', 'ZeroOSIdentity': identity}
            (contents/'Info.plist').write_bytes(plistlib.dumps(info))
        builder.write_json(pair/'zeroOS.app/Contents/Resources/zeroos-controller.json', {
            'schema': 3, 'releaseID': RELEASE, 'backendManifestSha256': builder.sha(release/'backend-release.json'),
            'frontendDigest': '1'*64, 'layout': 'paired-sibling',
            'runtimeInventorySha256': builder.sha(pair/'releases'/(RELEASE+'.inventory.json')),
            'controllerIntentsSha256': builder.sha(release/'scripts/controller_intents.py'),
            'controllerStartupSha256': builder.sha(release/'scripts/controller_startup.py')})
        builder.write_json(pair/'ZER0.app/Contents/Resources/zer0-release.json',
                           {'schema': 2, 'releaseID': RELEASE, 'frontendDigest': '1'*64})
        self.executable(pair/'ZER0.app'/key_helper_pin.HELPER_RELATIVE, 'local.fixture.committed-helper')
        for app in APPS:
            builder.seal_app(pair/app)
        sections = builder.sections(pair/'ZER0.app/Contents/MacOS/ZER0')
        builder.write_json(pair/'viewer-build-manifest.json', {
            'files': viewer_tools.file_inventory(pair/'ZER0.app'), 'sectionsUnchanged': sections,
            'signing': 'LOCAL_ADHOC_STRICT_PASS; no Developer ID signing or notarization',
            'releaseSigning': {'team': TEAM, 'generatedSha256': sha256(viewer_tools.release_signing_source(TEAM)).hexdigest()}})
        builder.write_json(pair/'paired-build-manifest.json', {
            'schema': 1, 'releaseProfile': self.profile, 'productSourceCommit': 'a'*40, 'productSourceTree': 'b'*40,
            'sourceHashes': {'backend-release.json': builder.sha(release/'backend-release.json')},
            'controllerFiles': inventory(pair/'zeroOS.app'), 'controllerSignature': 'LOCAL_ADHOC_STRICT_PASS',
            'viewerSignature': 'LOCAL_ADHOC_STRICT_PASS', 'notarization': 'NOT RUN', 'releaseVerification': VERIFIED})
        return pair

    def adhoc_seal(self, command):
        """The production command exactly, with only the identity swapped for ad-hoc (no Owner key here)."""
        self.assertEqual(command[:4], ['/usr/bin/codesign', '--force', '--sign', IDENTITY])
        self.sealed.append(Path(command[-1]).name)
        run(*command[:3], '-', *command[4:])

    def adhoc_verify(self, app, role, expected):
        """Fixture stand-in for the Developer ID reader: real sealed-DR equality, strict check, flags and entitlements."""
        requirement = trust.official_requirement(expected, role)
        trust._verify_official_code(app, requirement, 'identifier "'+dict(expected.identifiers)[role]+'"', trust._command)
        self.assertEqual(flags(app), ADHOC_FLAGS)
        raw = subprocess.run(['/usr/bin/codesign', '-d', '--entitlements', '-', '--xml', str(app)],
                             capture_output=True, check=True).stdout
        self.assertEqual(plistlib.loads(raw) if raw else {},
                         {'com.apple.security.device.audio-input': True} if role == 'ZER0.app' else {})
        self.verified.append(role)

    def strict(self, app):
        """bundle_signing.verify_app on the ad-hoc output: an ad-hoc seal cannot satisfy its own official DR, so the
        fixture checks the same strict seal against the identifier only. Input pairs keep the real check."""
        app = Path(app)
        if self.root/'out' not in app.parents:
            return builder_verify_app(app)
        trust._verify_official_code(app, trust.official_requirement(self.line, app.name),
                                    'identifier "'+APPS[app.name]+'"', trust._command)
        self.strict_checks.append(app.name)

    def production(self, stack, seal=None):
        self.sealed, self.verified, self.helper_checks, self.strict_checks = [], [], [], []
        stack.enter_context(patch.object(builder, 'verify_app', side_effect=self.strict))
        stack.enter_context(patch.object(builder, 'verify_release', return_value=VERIFIED))
        stack.enter_context(patch.object(key_helper_pin, 'REQUIRED_FLAGS', ADHOC_FLAGS))
        stack.enter_context(patch.object(builder, '_seal', side_effect=seal or self.adhoc_seal))
        stack.enter_context(patch.object(builder, 'verify_production_app', side_effect=self.adhoc_verify))
        stack.enter_context(patch.object(official_helper, 'verify_viewer_helper',
                                         side_effect=lambda viewer, pin, expected: self.helper_checks.append((viewer, pin))))


class SigningCommandTests(Fixture):
    def test_production_command_is_developer_id_hardened_timestamped_with_the_official_requirement(self):
        for role in APPS:
            app = self.root/role
            command = builder.production_seal_command(app, role, self.line, IDENTITY)
            extra = ['--entitlements', str(ROOT/'native/zer0/ZER0-hardened.entitlements')] if role == 'ZER0.app' else []
            self.assertEqual(command, ['/usr/bin/codesign', '--force', '--sign', IDENTITY, '--timestamp', '--options', 'runtime',
                                       *extra, '--requirements', '=designated => '+trust.official_requirement(self.line, role),
                                       str(app)])
            self.assertIn('certificate leaf[subject.OU] = "'+TEAM+'"', command[-2])
        with self.assertRaises(ValueError):
            builder.production_seal_command(self.root/'helper', 'helper', self.line, IDENTITY)

    def test_identity_is_a_certificate_fingerprint_never_ad_hoc_or_a_name(self):
        self.assertEqual(builder.production_seal_command(self.root/'zeroOS.app', 'zeroOS.app', self.line, 'AB'*20)[3], 'AB'*20)
        for identity in ('-', '', None, 'a'*39, 'a'*41, 'g'*40, 'Developer ID Application: Fixture ('+TEAM+')', ' '+'a'*40):
            with self.subTest(identity=identity), self.assertRaises(ValueError):
                builder.production_seal_command(self.root/'zeroOS.app', 'zeroOS.app', self.line, identity)


class ProductionVerifierControls(Fixture):
    """The real production verifier refuses every non-Developer ID seal (negative controls)."""

    def bundle(self, role):
        app = self.root/role
        executable = 'zeroOS' if role == 'zeroOS.app' else 'ZER0'
        self.executable(app/'Contents/MacOS'/executable)
        (app/'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': APPS[role],
                                                                'CFBundleExecutable': executable}))
        return app

    def test_unsigned_ad_hoc_and_wrong_team_bundles_are_refused(self):
        for role in APPS:
            with self.subTest(role=role, case='unsigned'):
                app = self.bundle(role)
                with self.assertRaisesRegex(ValueError, 'designated requirement is missing'):
                    builder.verify_production_app(app, role, self.line)
            for case, team, reason in (('ad-hoc with the official requirement', TEAM, 'could not be verified'),
                                       ('wrong team', 'OTHERTEAM1', 'designated requirement differs')):
                with self.subTest(role=role, case=case):
                    command = builder.production_seal_command(app, role, line(team), IDENTITY)
                    run(*command[:3], '-', *command[4:])
                    self.assertEqual(flags(app), ADHOC_FLAGS)
                    with self.assertRaisesRegex(ValueError, reason):
                        builder.verify_production_app(app, role, self.line)
            shutil.rmtree(app)

    def test_verifier_refuses_a_role_name_that_differs_from_the_bundle(self):
        app = self.bundle('zeroOS.app')
        with self.assertRaises(ValueError):
            builder.verify_production_app(app, 'ZER0.app', self.line)


class ProductionSealTests(Fixture):
    def seal(self, pair, stage, pin, profile=None, **changes):
        options = dict(expected=self.line, identity=IDENTITY, helper_viewer=stage, helper_pin=pin, minimum_engine=ENGINE)
        options.update(changes)
        return builder.seal_production(pair, self.root/'out', profile or self.profile, **options)

    def test_seals_both_apps_and_regenerates_the_matched_manifest_from_final_bytes(self):
        pair = self.pair()
        stage, pin = self.stage_two()
        input_digest = inventory_digest(inventory(pair))
        old_helper = (pair/'ZER0.app'/key_helper_pin.HELPER_RELATIVE).read_bytes()
        with ExitStack() as stack:
            self.production(stack)
            evidence = self.seal(pair, stage, pin)
            out = self.root/'out'
            self.assertEqual(sorted(self.sealed), sorted(APPS))
            self.assertEqual(sorted(self.verified), sorted([*APPS, *APPS]))  # after sealing and in the final pair check
            self.assertEqual([check[0] for check in self.helper_checks], [out/'ZER0.app', out/'ZER0.app'])
            self.assertEqual(sorted(self.strict_checks), sorted(APPS))
            # Previously signed K1 helper: inserted byte-exact, untouched by the parent seal (bytes and CDHash).
            helper = (out/'ZER0.app'/key_helper_pin.HELPER_RELATIVE).read_bytes()
            self.assertEqual(helper, (stage/key_helper_pin.HELPER_RELATIVE).read_bytes())
            self.assertNotEqual(helper, old_helper)
            self.assertEqual(key_helper_pin.code_signature(helper)['cdhash'], pin['cdhash'])
            self.assertEqual((out/'ZER0.app/Contents/Resources'/official_helper.COMPONENT_RESOURCE).read_bytes(),
                             (stage/'Contents/Resources'/official_helper.COMPONENT_RESOURCE).read_bytes())
            # Runtime (owned Python included) byte-identical to the input pair.
            self.assertEqual(inventory_digest(inventory(out/'releases')), inventory_digest(inventory(pair/'releases')))
            self.assertEqual((out/'release-inventory.json').read_bytes(), (pair/'release-inventory.json').read_bytes())
            for role in APPS:
                self.assertEqual(compiled(*designated(out/role)), compiled(trust.official_requirement(self.line, role)))
                self.assertEqual((out/role/'Contents/Info.plist').read_bytes(), (pair/role/'Contents/Info.plist').read_bytes())
            manifest = json.loads((out/'paired-build-manifest.json').read_text())
            viewer = json.loads((out/'viewer-build-manifest.json').read_text())
            self.assertEqual(manifest['controllerFiles'], inventory(out/'zeroOS.app'))
            self.assertEqual(viewer['files'], viewer_tools.file_inventory(out/'ZER0.app'))
            self.assertEqual(viewer['sectionsUnchanged'], builder.sections(out/'ZER0.app/Contents/MacOS/ZER0'))
            self.assertEqual((manifest['controllerSignature'], manifest['viewerSignature'], viewer['signing']),
                             (builder.PRODUCTION_SIGNATURE,)*3)
            self.assertEqual(manifest['productionSigning'], {'team': TEAM, 'identifiers': APPS, 'keyHelper': pin,
                             'sealedFrom': builder.sha(pair/'paired-build-manifest.json'), 'minimumEngine': ENGINE})
            self.assertEqual(manifest['releaseVerification'], VERIFIED)
            self.assertEqual(evidence, {'matchedManifestSha256': builder.sha(out/'paired-build-manifest.json'),
                                        'runtimeInventorySha256': builder.sha(out/'release-inventory.json'),
                                        'team': TEAM, 'keyHelper': pin['sha256']+':'+pin['cdhash'], 'minimumEngine': ENGINE})
            # Controller binding and cutover were written before the single seal, in the reader's exact bytes.
            for name, raw in builder.production_controller_files(out, self.profile, self.line, ENGINE).items():
                self.assertEqual((out/'zeroOS.app'/name).read_bytes(), raw)
            self.assertFalse((pair/'zeroOS.app'/builder._CUTOVER_FILE).exists())
            # The production pair is accepted only with its line; the local path still refuses it, and vice versa.
            builder.verify_matched_pair(out, self.profile, expected=self.line)
            with self.assertRaisesRegex(ValueError, 'Controller binding mismatch'):
                builder.verify_matched_pair(out, self.profile)
            with self.assertRaises(ValueError):
                builder.verify_matched_pair(out, self.profile, expected=line('OTHERTEAM1'))
            with self.assertRaises(ValueError):
                builder.verify_matched_pair(pair, self.profile, expected=self.line)
            builder.verify_matched_pair(pair, self.profile)
        self.assertEqual(inventory_digest(inventory(pair)), input_digest)

    def test_sealed_controller_reopens_through_the_package_reader(self):
        import installer_official_package as reader
        pair = self.pair()
        stage, pin = self.stage_two()
        with ExitStack() as stack:
            self.production(stack)
            self.seal(pair, stage, pin)
        out = self.root/'out'
        with self.assertRaisesRegex(ValueError, 'Controller intents differ'):
            builder.production_controller_files(out, dict(self.profile, controllerIntentsSha256='3'*64), self.line, ENGINE)
        descriptor = {'schema': 2, 'kind': 'developer-id', 'team': TEAM, 'entitlementProfile': 'e'*64,
                      'identifiers': dict(self.line.identifiers)}
        manifest = {'schema': 3, 'signing': descriptor, 'releaseProfile': self.profile, 'keyHelper': pin,
                    'apps': {app: inventory(out/app) for app in APPS},
                    'runtimeInventorySha256': builder.sha(out/'release-inventory.json')}
        runtime = out/'releases'/RELEASE
        with ExitStack() as stack:
            # Only the Developer ID signature reads are substituted; the reader's binding and cutover checks are real.
            stack.enter_context(patch.object(reader, '_verify_app_signature'))
            stack.enter_context(patch.object(reader.helper, 'verify_viewer_helper', return_value=official_helper.VerifiedHelper(
                pin['sha256']+':'+pin['cdhash'], 69204)))
            reader._verified_apps(out, manifest, self.line, runtime, ENGINE)
            with self.assertRaises(ValueError):
                reader._verified_apps(out, manifest, self.line, runtime, ENGINE-1)
            cutover = out/'zeroOS.app'/builder._CUTOVER_FILE
            # The reader regenerates everything except the issuer floor, which the app seal protects.
            cutover.write_bytes(cutover.read_bytes().replace(b'"qualification": false', b'"qualification": true'))
            manifest['apps']['zeroOS.app'] = inventory(out/'zeroOS.app')
            with self.assertRaises(ValueError):
                reader._verified_apps(out, manifest, self.line, runtime, ENGINE)

    def test_admission_refuses_before_any_copy_or_signature(self):
        pair = self.pair()
        stage, pin = self.stage_two()
        team, line_kind, identity, helper = ('signing team differs', 'public installer role identities',
                                             'certificate SHA-1', 'key helper cannot be verified')
        cases = {
            'release team differs': (team, dict(profile=profile(team='OTHERTEAM1'))),
            'no owned Python team': (team, dict(profile=profile(owned=False))),
            'self-signed line': (line_kind, dict(expected=line(kind='self'))),
            'not a signing line': (line_kind, dict(expected={'kind': 'developer-id', 'team': TEAM})),
            'ad-hoc identity': (identity, dict(identity='-')),
            'identity by name': (identity, dict(identity='Developer ID Application')),
            'helper pin of another team': (helper, dict(helper_pin=dict(pin, team='OTHERTEAM1'))),
            'helper pin not schema 2': (helper, dict(helper_pin=dict(pin, schema=1))),
            'app identifiers differ from the bundles': ('App identifier differs',
                                                        dict(expected=line(**{'zeroOS.app': 'local.zeroos.controller'}))),
        }
        scope = 'requires a production release profile'
        preview = dict(profile(), identity={'schema': 1, 'mode': 'production-required', 'scope': 'preview',
                       'account': 'fixture', 'uid': 501, 'home': '/private/tmp/fixture', 'namespace': 'zeroos-p2-preview-fixture'})
        qualification = {key: value for key, value in profile().items() if key != 'identity'}
        qualification.update(schema=2, qualification={'schema': 2, 'account': 'fixture', 'uid': 501, 'home': '/private/tmp/fixture'})
        cases['preview profile'] = (scope, dict(profile=preview))
        cases['qualification (non-production) profile'] = (scope, dict(profile=qualification))
        engine = 'invalid cutover binding'
        for value in (None, True, 1, 0, 10**9, '7', 7.0):
            cases['minimumEngine %r' % (value,)] = (engine, dict(minimum_engine=value))
        for name, (reason, changes) in cases.items():
            with self.subTest(case=name), ExitStack() as stack:
                self.production(stack)
                with self.assertRaisesRegex(ValueError, reason):
                    self.seal(pair, stage, pin, **changes)
                self.assertEqual(self.sealed, [])
                self.assertFalse((self.root/'out').exists())

    def test_stage_two_helper_must_still_match_its_pin(self):
        pair = self.pair()
        for case, reason in (('re-signed after its pin', 'key helper cannot be verified'),
                             ('unsigned', 'key helper cannot be verified'),
                             ('lock differs', 'key helper cannot be verified'), ('extra helper', 'helper staging differs')):
            with self.subTest(case=case), ExitStack() as stack:
                shutil.rmtree(self.root/'stage-2-leaves', ignore_errors=True)
                stage, pin = self.stage_two()
                helper = stage/key_helper_pin.HELPER_RELATIVE
                if case == 're-signed after its pin':
                    run('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', '--options', 'runtime',
                        '--identifier', 'local.fixture.other', str(helper))
                elif case == 'unsigned':
                    shutil.copy2(self.exe, helper)
                    run('/usr/bin/codesign', '--remove-signature', str(helper))
                elif case == 'lock differs':
                    (stage/'Contents/Resources'/official_helper.COMPONENT_RESOURCE).write_bytes(b'{}\n')
                else:
                    self.executable(stage/'Contents/Helpers/second-helper', key_helper_pin.IDENTIFIER)
                self.production(stack)
                with self.assertRaisesRegex(ValueError, reason):
                    self.seal(pair, stage, pin)
                self.assertEqual(self.sealed, [])
                self.assertFalse((self.root/'out').exists())

    def test_parent_seal_that_touches_the_nested_helper_is_refused(self):
        pair = self.pair()
        stage, pin = self.stage_two()

        def deep_seal(command):
            # A seal that also re-signs nested code (what a deep seal would do) changes the K1 bytes.
            if Path(command[-1]).name == 'ZER0.app':
                # Ad-hoc signing is deterministic, so re-sign with different options to model a changed nested seal.
                run('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', '--identifier',
                    key_helper_pin.IDENTIFIER, str(Path(command[-1])/key_helper_pin.HELPER_RELATIVE))
            self.adhoc_seal(command)

        with ExitStack() as stack:
            self.production(stack, seal=deep_seal)
            with self.assertRaisesRegex(ValueError, 'helper'):
                self.seal(pair, stage, pin)
            manifest = json.loads((self.root/'out/paired-build-manifest.json').read_text())
            self.assertEqual(manifest['controllerSignature'], 'LOCAL_ADHOC_STRICT_PASS')
            with self.assertRaises(ValueError):
                builder.verify_matched_pair(self.root/'out', self.profile, expected=self.line)

    def test_runtime_changed_during_sealing_is_refused(self):
        pair = self.pair()
        stage, pin = self.stage_two()

        def touching_seal(command):
            self.adhoc_seal(command)
            python = self.root/'out/releases'/RELEASE/'runtime/python/bin/zeroos-python'
            python.write_bytes(python.read_bytes()+b'#')

        with ExitStack() as stack:
            self.production(stack, seal=touching_seal)
            with self.assertRaisesRegex(ValueError, 'runtime'):
                self.seal(pair, stage, pin)

    def test_output_must_be_fresh_and_outside_the_source(self):
        pair = self.pair()
        stage, pin = self.stage_two()
        (self.root/'out').mkdir()
        with ExitStack() as stack:
            self.production(stack)
            with self.assertRaisesRegex(ValueError, 'Fresh'):
                self.seal(pair, stage, pin)
            with self.assertRaisesRegex(ValueError, 'Fresh'):
                builder.seal_production(pair, ROOT/'stage4-output', self.profile, expected=self.line, identity=IDENTITY,
                                        helper_viewer=stage, helper_pin=pin, minimum_engine=ENGINE)
            self.assertEqual(self.sealed, [])


class FrozenReleaseTests(Fixture):
    """S9: stage 4 builds both apps over the exact frozen stage-3 runtime, binding and inventory; never a second runtime.

    Only the two app compilers (Swift) are fixtures here; the pair layout, ad-hoc pair seal, pair verifier and the
    accepted seal_production run for real. The full release verifier is replaced by its byte/mode/link inventory
    comparison, because the fixture runtime carries no real launcher or product source."""

    def frozen(self, runtime_minimum='26.2'):
        """Stage 3 output as installer_release_freeze.freeze leaves it."""
        import frontend_resources
        from rollback_kit import encoded
        out = self.root/'stage-3-runtime'
        release = out/'releases'/RELEASE
        (release/'scripts').mkdir(parents=True)
        (release/'ai-runtime.json').write_bytes(encoded({'minimumMacOS':runtime_minimum}))
        (release/'backend-release.json').write_bytes(b'{"fixture": "frozen backend"}\n')
        (release/'scripts/controller_intents.py').write_bytes(INTENTS)
        (release/'scripts/controller_startup.py').write_bytes(b'# frozen startup\n')
        python = release/'runtime/python/bin/zeroos-python'
        python.parent.mkdir(parents=True)
        python.write_bytes(b'owned python launcher stand-in, signed in stage 2\n')
        python.parent.chmod(0o555)  # stage 3 leaves sealed runtime folders read-only
        (release/'frontend').mkdir()
        (release/'frontend/index.html').write_bytes(b'<!doctype html><title>frozen</title>\n')
        (release/'frontend/zer0.html').write_bytes(b'<!doctype html><title>frozen ZER0</title>\n')
        digest = frontend_resources.write_manifest(release/'frontend')['digest']
        self.profile = dict(profile(), frontendDigest=digest)
        builder.write_release_inventory(release, out/'release-inventory.json')
        self.binding = {'releaseID': RELEASE, 'backendManifestSha256': builder.sha(release/'backend-release.json'),
                        'frontendDigest': digest, 'helperSha256': '6'*64,
                        'sourceHashes': {p: builder.sha(release/p) for p in ('scripts/controller_intents.py',
                                                                             'scripts/controller_startup.py')},
                        'qualifiedInputInventorySha256': '5'*64, 'productSourceCommit': 'a'*40,
                        'productSourceTree': 'b'*40, 'productSourceHashes': {}, 'releaseProfile': self.profile}
        (out/'runtime-binding.json').write_bytes(encoded(self.binding))
        (out/'release-profile.json').write_bytes(encoded(self.profile))
        return out

    def inventory_only(self, root, path, *, profile=None, context='pristine'):
        """desktop_release.verify_release's byte/mode/link inventory comparison (its first, pristine step)."""
        expected = json.loads(Path(path).read_text())
        actual = inventory(Path(root))
        if actual != expected['files'] or inventory_digest(actual) != expected['digest']:
            raise ValueError('Release byte/mode/link inventory mismatch')
        if profile is not None:
            builder.validate_profile(profile)
        self.release_checks.append(Path(root))
        return VERIFIED

    def viewer(self, frontend, output_parent, release_id, *, build_version, preview_helper, minimum_macos, **options):
        """ZER0 compile stand-in with the real bundle info, release binding, local helper and release-signing record."""
        self.viewer_calls.append(dict(frontend=inventory(Path(frontend)), release_id=release_id, build_version=build_version,
                                      preview_helper=preview_helper, minimum_macos=minimum_macos, **options))
        out = Path(output_parent)/'artifacts'
        app = out/'ZER0.app'
        self.executable(app/'Contents/MacOS/ZER0')
        (app/'Contents/Resources').mkdir()
        (app/'Contents/Info.plist').write_bytes(plistlib.dumps(viewer_tools.bundle_info(build_version,
                                                                                        minimum_macos=minimum_macos)))
        digest = json.loads((Path(frontend)/'manifest.json').read_text())['digest']
        builder.write_json(app/'Contents/Resources/zer0-release.json',
                           {'schema': 2, 'releaseID': release_id, 'frontendDigest': digest})
        self.executable(app/key_helper_pin.HELPER_RELATIVE, 'local.fixture.committed-helper')
        team = options['signing_team']
        builder.write_json(out/'release-build-manifest.json', {'files': viewer_tools.file_inventory(app), 'releaseSigning': {
            'team': team, 'generatedSha256': sha256(viewer_tools.release_signing_source(team)).hexdigest()}})
        return app

    def build(self, stack):
        from types import SimpleNamespace
        from unittest.mock import Mock
        self.production(stack)
        self.viewer_calls, self.release_checks, self.local_helper_checks = [], [], []
        tools = SimpleNamespace(**dict(vars(viewer_tools), build_release=self.viewer))
        stack.enter_context(patch.object(builder.importlib.util, 'spec_from_file_location', return_value=Mock()))
        stack.enter_context(patch.object(builder.importlib.util, 'module_from_spec', return_value=tools))
        stack.enter_context(patch.object(builder, 'verify_release', side_effect=self.inventory_only))
        stack.enter_context(patch.object(builder, 'compile_controller', side_effect=lambda executable, cache=None, **_:
                                         self.executable(Path(executable))))
        stack.enter_context(patch.object(builder, 'build_icon', side_effect=lambda proof, icns, cache=None: (
            Path(proof).mkdir(parents=True), Path(icns).write_bytes(b'fixture icns\n'))))
        # The pair's post-seal local helper check (its dispatch is guarded in preview-identity.test.py).
        stack.enter_context(patch.object(key_helper_pin, 'committed_pin', return_value='committed local pin'))
        stack.enter_context(patch.object(key_helper_pin, 'verify_app_helper',
                                         side_effect=lambda app, pin, **kw: self.local_helper_checks.append((Path(app).name, pin))))
        for name in ('assemble_release', 'write_release_inventory'):  # S9 never makes a second runtime
            stack.enter_context(patch.object(builder, name, side_effect=AssertionError('second runtime: '+name)))

    def seal(self, frozen, stage, pin, **changes):
        options = dict(expected=self.line, identity=IDENTITY, helper_viewer=stage, helper_pin=pin, minimum_engine=ENGINE)
        options.update(changes)
        return builder.seal_frozen_release(frozen, self.root/'out', **options)

    def scratch(self):
        return sorted(p.name for p in self.root.iterdir() if p.name.startswith('zeroos-stage4-pair-'))

    def test_public_floor_covers_the_frozen_runtime_descriptor(self):
        frozen = self.frozen()
        descriptor = json.loads((frozen/'releases'/RELEASE/'ai-runtime.json').read_bytes())
        version = lambda value: tuple(map(int, value.split('.')))
        self.assertGreaterEqual(version(builder.public_macos_minimum(self.profile)),
                                version(descriptor['minimumMacOS']))

    def test_higher_runtime_floor_refuses_before_app_compilation(self):
        frozen = self.frozen(runtime_minimum='26.2.1')
        stage, pin = self.stage_two()
        with ExitStack() as stack:
            self.build(stack)
            with self.assertRaisesRegex(ValueError, 'runtime requires a newer macOS'):
                self.seal(frozen, stage, pin)
            self.assertFalse(self.viewer_calls)

    def test_seals_the_exact_frozen_runtime_binding_and_inventory_without_a_second_runtime(self):
        frozen = self.frozen()
        stage, pin = self.stage_two()
        before = inventory_digest(inventory(frozen))
        with ExitStack() as stack:
            self.build(stack)
            evidence = self.seal(frozen, stage, pin)
            out = self.root/'out'
            release = frozen/'releases'/RELEASE
            # The viewer is built once, for the release team, from the frozen frontend; no runtime is assembled.
            self.assertEqual(len(self.viewer_calls), 1)
            call = self.viewer_calls[0]
            self.assertEqual((call['release_id'], call['build_version'], call['preview_helper'], call['minimum_macos'],
                              call['signing_team']), (RELEASE, '69204', None, '26.2', TEAM))
            self.assertEqual(call['frontend'], inventory(release/'frontend'))
            # Runtime, inventory and binding are the frozen ones byte for byte.
            self.assertEqual(inventory(out/'releases'/RELEASE), inventory(release))
            self.assertEqual((out/'release-inventory.json').read_bytes(), (frozen/'release-inventory.json').read_bytes())
            self.assertEqual((out/'releases'/(RELEASE+'.inventory.json')).read_bytes(),
                             (frozen/'release-inventory.json').read_bytes())
            self.assertEqual(sorted(p.name for p in (out/'releases').iterdir()), [RELEASE, RELEASE+'.inventory.json'])
            manifest = json.loads((out/'paired-build-manifest.json').read_text())
            self.assertEqual({key: manifest[key] for key in self.binding}, self.binding)
            self.assertEqual(manifest['releaseProfileSha256'], builder.sha(frozen/'release-profile.json'))
            self.assertEqual(manifest['frontendResourceCount'], 2)
            self.assertEqual(manifest['releaseVerification'], VERIFIED)
            files = builder.production_controller_files(out, self.profile, self.line, ENGINE)
            config = json.loads(files[builder._CONTROLLER_FILE])
            self.assertEqual((config['runtimeInventorySha256'], config['backendManifestSha256']),
                             (builder.sha(frozen/'release-inventory.json'), self.binding['backendManifestSha256']))
            # Then the accepted stage 4 producer seals that pair with the stage-2 helper, team and engine.
            self.assertEqual(evidence, {'matchedManifestSha256': builder.sha(out/'paired-build-manifest.json'),
                                        'runtimeInventorySha256': builder.sha(frozen/'release-inventory.json'),
                                        'team': TEAM, 'keyHelper': pin['sha256']+':'+pin['cdhash'], 'minimumEngine': ENGINE})
            self.assertEqual(self.local_helper_checks, [('ZER0.app', 'committed local pin')])
            self.assertEqual(sorted(self.sealed), sorted(APPS))
            self.assertEqual((out/'ZER0.app'/key_helper_pin.HELPER_RELATIVE).read_bytes(),
                             (stage/key_helper_pin.HELPER_RELATIVE).read_bytes())
            self.assertEqual(manifest['productionSigning']['minimumEngine'], ENGINE)
            builder.verify_matched_pair(out, self.profile, expected=self.line)
        self.assertEqual(inventory_digest(inventory(frozen)), before)
        self.assertEqual(self.scratch(), [])

    def test_a_changed_frozen_runtime_inventory_or_binding_is_refused_before_any_build(self):
        from rollback_kit import encoded
        inventory_reason, binding_reason = 'inventory mismatch', 'stage-3 runtime binding differs'

        def runtime(frozen):
            python = frozen/'releases'/RELEASE/'runtime/python/bin/zeroos-python'
            python.write_bytes(python.read_bytes()+b'#')

        def proof(frozen):
            path = frozen/'release-inventory.json'
            value = json.loads(path.read_text())
            next(row for row in value['files'] if row.get('sha256'))['sha256'] = '0'*64
            builder.write_json(path, value)

        def binding(**changes):
            return lambda frozen: (frozen/'runtime-binding.json').write_bytes(encoded(dict(self.binding, **changes)))

        def recorded_profile(frozen):
            (frozen/'release-profile.json').write_bytes(encoded(dict(self.profile, buildVersion='69205')))

        cases = {
            'runtime byte changed': (inventory_reason, runtime),
            'inventory changed': (inventory_reason, proof),
            'binding backend manifest': (binding_reason, binding(backendManifestSha256='0'*64)),
            'binding release ID': (binding_reason, binding(releaseID='zeroos-other')),
            'binding frontend digest': (binding_reason, binding(frontendDigest='0'*64)),
            'binding source hash': (binding_reason, binding(sourceHashes={'scripts/controller_startup.py': '0'*64})),
            'binding release profile': (binding_reason, binding(releaseProfile=dict(profile(), buildVersion='69205'))),
            'profile differs from its binding': (binding_reason, recorded_profile),
            'binding rewritten (not the stage-3 bytes)': (binding_reason, lambda frozen: builder.write_json(
                frozen/'runtime-binding.json', self.binding)),
            'release team differs': ('signing team differs', None),
        }
        for name, (reason, mutate) in cases.items():
            with self.subTest(case=name), ExitStack() as stack:
                for path in (self.root/'stage-3-runtime', self.root/'stage-2-leaves', self.root/'out'):
                    if path.exists():
                        for folder in path.rglob('*'):
                            if folder.is_dir():
                                folder.chmod(0o755)
                        shutil.rmtree(path)
                frozen = self.frozen()
                stage, pin = self.stage_two()
                changes = {}
                if mutate:
                    mutate(frozen)
                else:
                    changes['expected'] = line('OTHERTEAM1')
                self.build(stack)
                with self.assertRaisesRegex(ValueError, reason):
                    self.seal(frozen, stage, pin, **changes)
                self.assertEqual(self.viewer_calls, [])
                self.assertEqual(self.sealed, [])
                self.assertFalse((self.root/'out').exists())
                self.assertEqual(self.scratch(), [])

    def test_build_matched_keeps_its_own_assembly_and_uses_the_same_app_builder(self):
        import ast
        tree = ast.parse((ROOT/'native/zeroos/build-paired.py').read_text())
        functions = {node.name: node for node in tree.body if isinstance(node, ast.FunctionDef)}

        def calls(name):
            return {node.func.id for node in ast.walk(functions[name])
                    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)}
        self.assertTrue({'assemble_release', 'write_release_inventory', '_matched_apps'} <= calls('build_matched'))
        self.assertIn('_matched_apps', calls('seal_frozen_release'))
        self.assertIn('seal_production', calls('seal_frozen_release'))
        self.assertFalse({'assemble_release', 'write_release_inventory'} & calls('seal_frozen_release'))
        self.assertFalse({'assemble_release', 'write_release_inventory'} & calls('_matched_apps'))


def team_rule(team, identifier):
    """The production team requirement from official_requirement; only the identifier literal is the control's own
    (Node's undotted identifier `node` cannot be named by a role line)."""
    base = trust.official_requirement(line(team), 'zeroOS.app')
    return base.replace('identifier "'+APPS['zeroOS.app']+'"', 'identifier "'+identifier+'"', 1)


class GenuineDeveloperIDControl(unittest.TestCase):
    """Routine positive control on the pinned, Developer ID signed Node. Missing Node fails; it never skips."""

    def test_team_rule_and_secure_timestamp_accept_genuine_and_refuse_others(self):
        node = Path(os.environ['ZEROOS_QUALIFICATION_NODE']).resolve(strict=True)
        self.assertEqual(builder.sha(node), NODE_SHA256)

        def check(code, rule):
            trust._verify_official_code(code, rule, rule, trust._command)

        check(node, team_rule('HX7739G8FX', 'node'))
        builder.require_secure_timestamp(node)
        with tempfile.TemporaryDirectory(prefix='zeroos-stage4-control-') as scratch:
            cases = {'wrong team': (node, team_rule('OTHERTEAM1', 'node'))}
            for name, argv in (('ad-hoc', ['--force', '--sign', '-']), ('unsigned', ['--remove-signature'])):
                copy = Path(scratch)/name
                shutil.copy2(node, copy)
                run('/usr/bin/codesign', *argv, str(copy))
                cases[name] = (copy, team_rule('HX7739G8FX', 'node'))
            for name, (code, rule) in cases.items():
                with self.subTest(case=name), self.assertRaises(trust.SigningTrustError):
                    check(code, rule)
            with self.assertRaisesRegex(ValueError, 'secure Apple timestamp'):
                builder.require_secure_timestamp(Path(scratch)/'ad-hoc')


class ReleaseSigningConstantTests(Fixture):
    """H1: the installed ZER0 requires the K1 helper of the release team, compiled in at build time."""
    LOCAL = 'identifier "local.zeroos.zer0.keyhelper" and certificate leaf = H"b4cbaf2468e0e03a0b2d7e1e17c5fc93e29a2d77"'

    def test_generated_constant_holds_only_the_validated_team(self):
        self.assertEqual(viewer_tools.release_signing_source('FIXTUREABC'),
                         b'enum ZER0ReleaseSigning {\n    static let team = "FIXTUREABC"\n}\n')
        for team in (None, '', 'fixtureabc', 'FIXTUREAB', 'FIXTUREABCD', 'FIXTURE-AB', 'FIXTURE AB', b'FIXTUREABC',
                     'Developer ID Application: Fixture (FIXTUREABC)', 'FIXTUREABC\n'):
            with self.subTest(team=team), self.assertRaisesRegex(ValueError, 'Release signing team invalid'):
                viewer_tools.release_signing_source(team)
        for options in (dict(signing_team='fixtureabc'), dict(signing_team='FIXTUREABC', preview_helper='/unused')):
            with self.subTest(options=options), self.assertRaises(ValueError):
                viewer_tools.build_release('/unused', self.root/'viewer', 'fixture', **options)
        self.assertFalse((self.root/'viewer').exists())

    def test_compile_is_unchanged_without_a_team(self):
        calls = []
        with patch.object(viewer_tools.subprocess, 'run', side_effect=lambda argv, **kw: calls.append(argv)):
            viewer_tools.compile_swift(['PreviewProfile.swift'], self.root/'out', self.root/'cache', 'ZER0')
            viewer_tools.compile_swift(['PreviewProfile.swift'], self.root/'out', self.root/'cache', 'ZER0',
                                       release_signing=self.root/'ZER0ReleaseSigning.swift')
        plain, team = calls
        self.assertNotIn('ZEROOS_RELEASE_TEAM', plain)
        flag = team.index('-D')
        self.assertEqual(team[flag:flag+2], ['-D', 'ZEROOS_RELEASE_TEAM'])
        self.assertEqual(team[:flag]+team[flag+2:], plain[:-2]+[str(self.root/'ZER0ReleaseSigning.swift')]+plain[-2:])

    def harness(self, team):
        """The real compile_swift over PreviewProfile.swift; prints the requirement or evaluates it with Security."""
        work = self.root/('harness-'+(team or 'local'))
        work.mkdir()
        (work/'main.swift').write_text('''import Foundation
import Security
let args = CommandLine.arguments
var text = PreviewProfile.helperRequirement
if args.count == 1 { print(text); exit(0) }
if args.count > 2 { text = text.replacingOccurrences(of: "identifier \\"\\(PreviewProfile.helper)\\"", with: "identifier \\"\\(args[2])\\"") }
var requirement: SecRequirement?
var code: SecStaticCode?
guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess, let requirement,
      SecStaticCodeCreateWithPath(URL(fileURLWithPath: args[1]) as CFURL, [], &code) == errSecSuccess, let code else { print("invalid"); exit(2) }
print(SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess ? "accepted" : "refused")
''')
        generated = None
        if team:
            generated = work/viewer_tools.RELEASE_SIGNING_SOURCE
            generated.write_bytes(viewer_tools.release_signing_source(team))
        viewer_tools.compile_swift(['PreviewProfile.swift', str(work/'main.swift')], work/'harness', work/'cache', 'ZER0Harness',
                                   release_signing=generated)
        return lambda *argv: subprocess.run([str(work/'harness'), *map(str, argv)], capture_output=True, text=True,
                                            check=True, timeout=30).stdout.strip()

    def test_compiled_requirement_accepts_only_the_apple_anchored_release_team(self):
        node = Path(os.environ['ZEROOS_QUALIFICATION_NODE']).resolve(strict=True)
        self.assertEqual(builder.sha(node), NODE_SHA256)
        local = self.harness(None)
        self.assertEqual(local(), self.LOCAL)  # no team: today's local form exactly
        synthetic = self.harness('FIXTUREABC')
        self.assertEqual(compiled(synthetic()), compiled(trust.official_requirement(line(), 'helper')))
        self.assertIn('certificate leaf[subject.OU] = "FIXTUREABC"', synthetic())
        genuine = self.harness('HX7739G8FX')
        helper = self.executable(self.root/'helper/zer0-key-helper', key_helper_pin.IDENTIFIER)
        adhoc_node = self.root/'node-ad-hoc'
        shutil.copy2(node, adhoc_node)
        run('/usr/bin/codesign', '--force', '--sign', '-', str(adhoc_node))
        # Genuine Developer ID positive control (Node's own identifier swapped in), then the refusals.
        self.assertEqual(genuine(node, 'node'), 'accepted')
        self.assertEqual(synthetic(node, 'node'), 'refused')  # wrong team
        self.assertEqual(genuine(adhoc_node, 'node'), 'refused')  # ad-hoc
        self.assertEqual(genuine(helper), 'refused')  # ad-hoc helper with the right identifier
        self.assertEqual(local(node, 'node'), 'refused')  # the local form never admits the release team

    def test_stage_four_refuses_a_zer0_compiled_for_another_or_no_team(self):
        pair = self.pair()
        stage, pin = self.stage_two()
        manifest_path = pair/'viewer-build-manifest.json'
        original = json.loads(manifest_path.read_text())
        good = original['releaseSigning']
        for name, value in (('no team', None), ('other team', dict(good, team='OTHERTEAM1')),
                            ('other generated file', dict(good, generatedSha256='0'*64))):
            with self.subTest(case=name), ExitStack() as stack:
                changed = dict(original)
                if value is None:
                    del changed['releaseSigning']
                else:
                    changed['releaseSigning'] = value
                builder.write_json(manifest_path, changed)
                self.production(stack)
                with self.assertRaisesRegex(ValueError, 'not compiled for the signing team'):
                    builder.seal_production(pair, self.root/'out', self.profile, expected=self.line, identity=IDENTITY,
                                            helper_viewer=stage, helper_pin=pin, minimum_engine=ENGINE)
                self.assertEqual(self.sealed, [])
                self.assertFalse((self.root/'out').exists())

    def test_final_pair_check_refuses_a_recorded_team_that_differs_from_the_line(self):
        # R-CR N2: the production branch of verify_matched_pair rechecks the compiled team on the sealed output.
        pair = self.pair()
        stage, pin = self.stage_two()
        with ExitStack() as stack:
            self.production(stack)
            builder.seal_production(pair, self.root/'out', self.profile, expected=self.line, identity=IDENTITY,
                                    helper_viewer=stage, helper_pin=pin, minimum_engine=ENGINE)
            out = self.root/'out'
            manifest_path = out/'viewer-build-manifest.json'
            original = json.loads(manifest_path.read_text())
            self.assertEqual(builder.verify_matched_pair(out, self.profile, expected=self.line), VERIFIED)  # control
            good = original['releaseSigning']
            for name, value in (('no team', None), ('other team', dict(good, team='OTHERTEAM1')),
                                ('other generated file', dict(good, generatedSha256='0'*64))):
                with self.subTest(case=name):
                    changed = dict(original)
                    if value is None:
                        del changed['releaseSigning']
                    else:
                        changed['releaseSigning'] = value
                    builder.write_json(manifest_path, changed)
                    with self.assertRaisesRegex(ValueError, 'not compiled for the signing team'):
                        builder.verify_matched_pair(out, self.profile, expected=self.line)
            builder.write_json(manifest_path, original)
            self.assertEqual(builder.verify_matched_pair(out, self.profile, expected=self.line), VERIFIED)

    def test_real_zer0_build_compiles_the_recorded_team_into_the_binary(self):
        # R-CR N1: the recorded releaseSigning must describe the compiled ZER0 binary, not only the manifest.
        frontend = self.root/'frontend'
        frontend.mkdir()
        for page in ('index.html', 'zer0.html'):
            (frontend/page).write_text('<!doctype html><title>fixture</title>\n')
        built = {}
        for team in ('FIXTUREABC', None):
            options = {} if team is None else {'signing_team': team}
            app = viewer_tools.build_release(frontend, self.root/('viewer-'+str(team)), 'fixture', **options)
            built[team] = ((app/'Contents/MacOS/ZER0').read_bytes(),
                           json.loads((app.parent/'release-build-manifest.json').read_text()))
        binary, manifest = built['FIXTUREABC']
        self.assertEqual(manifest['releaseSigning'], {
            'team': 'FIXTUREABC', 'generatedSha256': sha256(viewer_tools.release_signing_source('FIXTUREABC')).hexdigest()})
        self.assertIn(b'anchor apple generic', binary)
        self.assertIn(b'leaf[subject.OU]', binary)
        self.assertIn(b'FIXTUREABC', binary)
        self.assertNotIn(b'certificate leaf = H', binary)  # the local form is compiled out
        binary, manifest = built[None]
        self.assertNotIn('releaseSigning', manifest)
        self.assertNotIn(b'anchor apple generic', binary)
        self.assertNotIn(b'FIXTUREABC', binary)
        self.assertIn(b'certificate leaf = H', binary)

    def test_build_matched_forwards_the_team_and_otherwise_calls_the_viewer_build_as_before(self):
        import frontend_resources
        import owned_runtime
        from unittest.mock import Mock

        class Stop(Exception):
            pass
        calls = []
        for team in (None, 'FIXTUREABC'):
            with ExitStack() as stack:
                viewer = Mock()
                viewer.build_release.side_effect = lambda *a, **kw: (calls.append(kw), (_ for _ in ()).throw(Stop()))
                stack.enter_context(patch.object(builder.importlib.util, 'spec_from_file_location', return_value=Mock()))
                stack.enter_context(patch.object(builder.importlib.util, 'module_from_spec', return_value=viewer))
                stack.enter_context(patch.object(frontend_resources, 'write_manifest', return_value={}))
                stack.enter_context(patch.object(frontend_resources, 'verify_frontend'))
                stack.enter_context(patch.object(owned_runtime, 'resolve_owned_node', return_value=self.root/'node'))
                stack.enter_context(patch.object(builder.subprocess, 'run'))
                for method, result in (('load_profile', self.profile), ('verify_product_source', {}),
                                       ('verify_qualified', self.root), ('validate_p3_package_input', None)):
                    stack.enter_context(patch.object(builder, method, return_value=result))
                options = {} if team is None else {'signing_team': team}
                with self.assertRaises(Stop):
                    builder.build_matched(self.root, self.root/('pair-'+str(team)), self.root/'profile.json', **options)
        self.assertNotIn('signing_team', calls[0])
        self.assertEqual(calls[1], dict(calls[0], signing_team='FIXTUREABC'))
        with patch.object(builder, 'load_profile', return_value=dict(self.profile, identity={'scope': 'preview'})), \
                self.assertRaisesRegex(ValueError, 'Preview'):
            builder.build_matched(self.root, self.root/'pair-preview', self.root/'profile.json', signing_team='FIXTUREABC')


class SecureTimestampTests(Fixture):
    def test_production_app_verifier_enforces_the_secure_timestamp(self):
        import installer_official_package as reader
        app = self.root/'ZER0.app'
        self.executable(app/'Contents/MacOS/ZER0')
        (app/'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': APPS['ZER0.app'],
                                                                'CFBundleExecutable': 'ZER0'}))
        command = builder.production_seal_command(app, 'ZER0.app', self.line, IDENTITY)
        run(*command[:3], '-', *command[4:])
        # Only the reader's Developer ID read is a no-op here; the timestamp rule must still refuse.
        with patch.object(reader, '_verify_app_signature') as signature:
            with self.assertRaisesRegex(ValueError, 'secure Apple timestamp'):
                builder.verify_production_app(app, 'ZER0.app', self.line)
        signature.assert_called_once()

    def test_seal_without_a_secure_timestamp_is_refused(self):
        app = self.root/'zeroOS.app'
        self.executable(app/'Contents/MacOS/zeroOS')
        (app/'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': APPS['zeroOS.app'],
                                                                'CFBundleExecutable': 'zeroOS'}))
        command = builder.production_seal_command(app, 'zeroOS.app', self.line, IDENTITY)
        run(*command[:3], '-', *command[4:])  # the exact production call; ad-hoc gets no timestamp
        with self.assertRaisesRegex(ValueError, 'secure Apple timestamp'):
            builder.require_secure_timestamp(app)
        # codesign's own report forms: a local signing time is not a secure timestamp.
        for text, accepted in (('Signed Time=3 Dec 2026 at 10:00:00\n', False), ('Timestamp=3 Dec 2026 at 10:00:00\n', True),
                               ('Timestamp=\n', False), ('Timestamp=1\nTimestamp=2\n', False)):
            shown = subprocess.CompletedProcess([], 0, '', 'Identifier=x\n'+text)
            with self.subTest(text=text), patch.object(builder.subprocess, 'run', return_value=shown):
                if accepted:
                    builder.require_secure_timestamp(app)
                else:
                    with self.assertRaisesRegex(ValueError, 'secure Apple timestamp'):
                        builder.require_secure_timestamp(app)


class PrivateStageCopyTests(unittest.TestCase):
    def setUp(self):
        import installer_release_freeze as freeze
        self.freeze=freeze
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base=Path(temp.name).resolve()
        self.source=self.base/'source'
        self.source.mkdir()
        self.target=self.base/'payload'
        self.file=self.source/'large data'
        self.file.write_bytes(bytes(range(256))*4096)
        self.file.chmod(0o755)
        (self.source/'small').write_bytes(b'ordinary file')
        (self.source/'link').symlink_to(self.file.name)
        (self.source/'empty').mkdir(mode=0o700)

    def test_copy_is_independent_and_preserves_inventory_and_links(self):
        before=inventory(self.source)
        self.freeze.copy_stage_tree(self.source,self.target)
        self.assertEqual(before,inventory(self.target))
        out=self.target/self.file.name
        self.assertFalse(out.samefile(self.file))
        self.assertEqual(os.readlink(self.target/'link'),self.file.name)
        out.write_bytes(b'sealed')
        self.assertEqual(before,inventory(self.source))
        with self.assertRaises(FileExistsError):
            self.freeze.copy_stage_tree(self.source,self.target)
        self.assertEqual(out.read_bytes(),b'sealed')

    def test_unsupported_clone_falls_back_to_normal_copy(self):
        import errno
        for code in (errno.EXDEV,errno.ENOTSUP):
            with self.subTest(code=code), patch.object(self.freeze,'_clone_stage_file',side_effect=OSError(code,'unsupported')) as clone:
                out=self.base/str(code)
                self.freeze.copy_stage_tree(self.source,out)
                self.assertEqual(1,clone.call_count)
                self.assertEqual(inventory(self.source),inventory(out))
                self.assertFalse(self.file.samefile(out/self.file.name))

    def test_clone_refuses_to_overwrite_and_propagates_storage_failures(self):
        import errno
        for code in (errno.EEXIST,errno.ENOSPC,errno.EACCES,errno.EIO):
            with self.subTest(code=code), patch.object(self.freeze,'_clone_stage_file',side_effect=OSError(code,'denied')):
                out=self.base/str(code)
                with self.assertRaises(shutil.Error):
                    self.freeze.copy_stage_tree(self.source,out)
                self.assertFalse((out/self.file.name).exists())


if __name__ == '__main__':
    unittest.main()
