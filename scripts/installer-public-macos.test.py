"""Exercise the matched pair's real plist writes before compiling or signing an app."""
from contextlib import ExitStack
import importlib.util
import json
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import frontend_resources
import owned_runtime
import rollback_kit

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('public_matched_builder', ROOT/'native/zeroos/build-paired.py')
builder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(builder)

VIEWER_SPEC = importlib.util.spec_from_file_location('public_viewer_builder', ROOT/'native/zer0/build-release.py')
viewer_builder = importlib.util.module_from_spec(VIEWER_SPEC)
VIEWER_SPEC.loader.exec_module(viewer_builder)


class StopBeforeCompiler(Exception):
    pass


class PublicPairMinimumTests(unittest.TestCase):
    def run_builder(self, build, identity):
        profile = {'schema':3, 'releaseID':'synthetic', 'frontendDigest':'1'*64,
                   'buildVersion':build, 'identity':identity}
        with tempfile.TemporaryDirectory() as name, ExitStack() as stack:
            root = Path(name).resolve()
            output = root/'pair'
            viewer = root/'ZER0.app'
            (viewer/'Contents').mkdir(parents=True)
            viewer_plist = viewer/'Contents/Info.plist'
            viewer_plist.write_bytes(plistlib.dumps({'LSMinimumSystemVersion':'13.0','FixtureViewerField':True}))
            spec = Mock()
            stack.enter_context(patch.object(builder.importlib.util, 'spec_from_file_location', return_value=spec))
            viewer_tools = Mock()
            def build_viewer(*args, minimum_macos='13.0', **kwargs):
                info = viewer_builder.bundle_info(build, minimum_macos=minimum_macos)
                viewer_plist.write_bytes(plistlib.dumps({**info, 'FixtureViewerField':True}))
                return viewer
            viewer_tools.build_release.side_effect = build_viewer
            stack.enter_context(patch.object(builder.importlib.util, 'module_from_spec', return_value=viewer_tools))
            stack.enter_context(patch.object(frontend_resources, 'write_manifest', return_value={}))
            stack.enter_context(patch.object(frontend_resources, 'verify_frontend'))
            stack.enter_context(patch.object(owned_runtime, 'resolve_owned_node', return_value=root/'fixture-node'))
            stack.enter_context(patch.object(builder.subprocess, 'run'))
            for method, result in [('load_profile', profile), ('verify_product_source', {}),
                                   ('verify_qualified', root), ('validate_p3_package_input', None)]:
                stack.enter_context(patch.object(builder, method, return_value=result))

            def assemble(source, qualified, frontend, release, *args, **kwargs):
                (release/'scripts').mkdir(parents=True)
                for leaf in ('controller_intents.py','controller_startup.py'):
                    (release/'scripts'/leaf).write_bytes(b'')
                return {'backendManifestSha256':'2'*64}

            def inventory(release, proof):
                proof.write_bytes(b'{}')
                return {'digest':'3'*64}

            stack.enter_context(patch.object(builder, 'assemble_release', side_effect=assemble))
            stack.enter_context(patch.object(builder, 'write_release_inventory', side_effect=inventory))
            stack.enter_context(patch.object(builder, 'compile_controller', side_effect=StopBeforeCompiler))
            with self.assertRaises(StopBeforeCompiler):
                builder.build_matched(root, output, root/'profile.json')
            controller = plistlib.loads((output/'zeroOS.app/Contents/Info.plist').read_bytes())
            viewer = plistlib.loads(viewer_plist.read_bytes())
            self.assertTrue(viewer['FixtureViewerField'])
            self.assertEqual(controller['ZeroOSIdentity'], viewer['ZeroOSIdentity'])
            floor = builder.public_macos_minimum(profile) or '13.0'
            self.assertEqual(viewer_tools.build_release.call_args.kwargs.get('minimum_macos', '13.0'), floor)
            self.plists = (controller, viewer)
            return [info['LSMinimumSystemVersion'] for info in (controller, viewer)]

    def test_public_login_at_setup_pair_uses_macos_26_starting_with_69204(self):
        identity = {'schema':2,'mode':'production-required','scope':'production',
                    'binding':'login-record-v1','namespace':None,'workspace':'test-workspace'}
        for build, expected in [('69203','13.0'),('69204','26.2'),('69205','26.2')]:
            with self.subTest(build=build):
                self.assertEqual(self.run_builder(build, identity), [expected, expected])

    def test_both_apps_of_the_205_pair_show_version_0_1_and_keep_the_build_number(self):
        # L247 (Owner, 7 Dec 2026): the public version is "0.1" (then 0.2, 0.3 ...); build numbers stay separate.
        identity = {'schema':2,'mode':'production-required','scope':'production',
                    'binding':'login-record-v1','namespace':None,'workspace':'test-workspace'}
        self.run_builder('69205', identity)
        for name, info in zip(('zeroOS', 'ZER0'), self.plists):
            with self.subTest(app=name):
                self.assertEqual(info['CFBundleShortVersionString'], '0.1')
                self.assertEqual(info['CFBundleVersion'], '69205')
        about = (ROOT/'native/zer0/ZER0App.swift').read_text()
        self.assertFalse('.applicationVersion:' in about, 'ZER0 About shows the bundle version, as zeroOS does')

    def test_legacy_bound_pair_preserves_its_metadata(self):
        legacy = {'schema':1,'mode':'production-required','scope':'production','workspace':'test-workspace',
                  'account':'fixture','uid':501,'home':'/tmp/fixture','namespace':None}
        for build in ('69203','6911703'):
            with self.subTest(build=build):
                self.assertEqual(self.run_builder(build, legacy), ['13.0', '13.0'])

    def test_viewer_declares_and_compiles_for_the_same_macos_version(self):
        for floor in ('13.0', '26.2'):
            with self.subTest(floor=floor), patch.object(viewer_builder.subprocess, 'run') as command:
                self.assertEqual(viewer_builder.bundle_info(minimum_macos=floor)['LSMinimumSystemVersion'], floor)
                viewer_builder.compile_swift([], Path('viewer'), Path('cache'), 'ZER0', minimum_macos=floor)
                argv = command.call_args.args[0]
                self.assertEqual(argv[argv.index('-target')+1], 'arm64-apple-macos'+floor)

    def test_matched_verifier_refuses_either_public_app_with_a_lower_minimum(self):
        identity = {'schema':2,'mode':'production-required','scope':'production',
                    'binding':'login-record-v1','namespace':None,'workspace':'test-workspace'}
        profile = {'schema':3,'releaseID':'synthetic','buildVersion':'69204','identity':identity,
                   'productCommit':'3'*40,'productTree':'4'*40,'frontendDigest':'5'*64}
        with tempfile.TemporaryDirectory() as name, ExitStack() as stack:
            pair = Path(name).resolve()
            release = pair/'releases/synthetic'
            (release/'scripts').mkdir(parents=True)
            for path in (release/'backend-release.json', release/'scripts/controller_intents.py',
                         release/'scripts/controller_startup.py', release.parent/'synthetic.inventory.json'):
                path.write_bytes(b'')
            pin = builder.sha(release/'backend-release.json')
            (pair/'paired-build-manifest.json').write_text(json.dumps({'releaseProfile':profile,
                'productSourceCommit':profile['productCommit'], 'productSourceTree':profile['productTree']}))
            files = {}
            for app, identifier in [('zeroOS.app','controller'),('ZER0.app','zer0')]:
                contents = pair/app/'Contents'
                resources = contents/'Resources'
                resources.mkdir(parents=True)
                binding = {'schema':2,'releaseID':'synthetic','frontendDigest':profile['frontendDigest']}
                member = 'zer0-release.json'
                if identifier == 'controller':
                    member = 'zeroos-controller.json'
                    binding.update(schema=3,layout='paired-sibling',backendManifestSha256=pin,
                                   runtimeInventorySha256=pin, controllerIntentsSha256=pin,controllerStartupSha256=pin)
                (resources/member).write_text(json.dumps(binding))
                info = {'CFBundleIdentifier':'local.zeroos.'+identifier+'.development','CFBundleVersion':'69204',
                        'LSMinimumSystemVersion':'26.2','ZeroOSIdentity':builder.native_identity_policy(identity)}
                files[contents/'Info.plist'] = info
            stack.enter_context(patch.object(builder, 'validate_profile', return_value=profile))
            stack.enter_context(patch.object(builder, 'verify_release', return_value={}))
            stack.enter_context(patch.object(builder, 'verify_app'))
            for changed in files:
                with self.subTest(changed=changed.parent.parent.name):
                    for path, info in files.items():
                        path.write_bytes(plistlib.dumps({**info,'LSMinimumSystemVersion':'13.0'} if path == changed else info))
                    with self.assertRaisesRegex(ValueError, 'Public app macOS requirement differs'):
                        builder.verify_matched_pair(pair, profile)

    def test_only_read_only_check_and_profile_observation_can_run_on_an_older_mac(self):
        with tempfile.TemporaryDirectory() as name:
            client = Path(name)/'actions'
            source = r'''#include <stdio.h>
#include "InstallerEntryActions.h"
int main(int argc, char **argv) {
    if (argc != 2 || !installerEntryAllows(InstallerEntryUnifiedOfficial, argv[1])) return 2;
    puts(installerPublicActionRequiresSupportedHost(argv[1]) ? "require" : "observe");
    return 0;
}
'''
            subprocess.run(['/usr/bin/xcrun','clang','-Wall','-Werror','-I',str(ROOT/'native/zeroos'),
                            '-x','c','-','-o',str(client)], input=source, text=True, check=True, timeout=30)
            for action in ('--finder-check','--verify-provisioning-profile','--finder-open','--finder-update',
                           '--finder-install','--finder-finish','--installed-cutover','--installed-cutover-outcome'):
                with self.subTest(action=action):
                    result = subprocess.run([str(client),action], capture_output=True, check=True, timeout=5)
                    permitted = action in ('--finder-check','--verify-provisioning-profile')
                    self.assertEqual(result.stdout, b'observe\n' if permitted else b'require\n')

    def test_one_macos_floor_feeds_every_check_and_no_copy_differs(self):
        # 205 X31 / R15: the native header is the one source; each Python copy must equal it.
        with tempfile.TemporaryDirectory() as name:
            client = Path(name)/'floor'
            source = r'''#include <stdio.h>
#include "InstallerEntryActions.h"
int main(void) {
    printf("%d %d %s %d %d %d\n", ZEROOS_MACOS_FLOOR_MAJOR, ZEROOS_MACOS_FLOOR_MINOR, ZEROOS_MACOS_FLOOR_TEXT,
           installerPublicHostSupported(ZEROOS_MACOS_FLOOR_MAJOR, ZEROOS_MACOS_FLOOR_MINOR),
           installerPublicHostSupported(ZEROOS_MACOS_FLOOR_MAJOR, ZEROOS_MACOS_FLOOR_MINOR - 1),
           installerPublicHostSupported(ZEROOS_MACOS_FLOOR_MAJOR + 1, 0));
    return 0;
}
'''
            subprocess.run(['/usr/bin/xcrun','clang','-Wall','-Werror','-I',str(ROOT/'native/zeroos'),
                            '-x','c','-','-o',str(client)], input=source, text=True, check=True, timeout=30)
            major, minor, text, at, below, above = subprocess.run(
                [str(client)], capture_output=True, text=True, check=True, timeout=5).stdout.split()
        self.assertEqual((at, below, above), ('1', '0', '1'))
        self.assertEqual(text, major+'.'+minor)
        import installer_official_actions as actions
        self.assertEqual(actions.MACOS_FLOOR, (int(major), int(minor)))
        self.assertEqual(builder.PUBLIC_MACOS_FLOOR, text)
        self.assertEqual(viewer_builder.PUBLIC_MACOS_FLOOR, text)
        self.assertEqual(viewer_builder.deployment_target(text), 'arm64-apple-macos'+text)
        # No other literal copy of the floor may remain in the five places that used to carry one.
        literal = text.replace('.', r'\.')
        import re
        for path, allowed in (('native/zeroos/InstallerEntryActions.h', 0), ('native/zeroos/InstallerPublicCheck.m', 0),
                              ('scripts/installer_official_actions.py', 1), ('native/zeroos/build-paired.py', 1),
                              ('native/zer0/build-release.py', 1), ('scripts/installer_plan.py', 1)):
            with self.subTest(path=path):
                found = re.findall(r'(?<![0-9.])'+literal+r'(?![0-9])|\(\s*'+major+r'\s*,\s*'+minor+r'\s*\)',
                                   (ROOT/path).read_text())
                self.assertEqual(len(found), allowed, found)


if __name__ == '__main__':
    unittest.main()
