"""Build-only checks; --release additionally compiles the complete retained X3 candidate."""
import argparse
import os
from pathlib import Path
import plistlib
import runpy
import subprocess
import tempfile
import unittest

from installer_issuer_runtime import ISSUER_APP, ISSUER_EXECUTABLE, ISSUER_INFO, ISSUER_RUNTIME, verify_portable_runtime
from installer_release_description import DESCRIPTION_MEMBER


ROOT = Path(__file__).resolve().parents[1]
BUILD = runpy.run_path(str(ROOT/'scripts/installer-entry-build.py'))
FIX = runpy.run_path(str(ROOT/'scripts/installer-public-native-trust.test.py'))


class IssuerFixture(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory()
        self.addCleanup(area.cleanup)
        self.root = Path(area.name).resolve()
        self.issuer = self.root/ISSUER_APP

    def stage(self, **changes):
        options = dict(official_signing=FIX['signing'](), release_members=FIX['candidate_members'](), engine_version='2')
        options.update(changes)
        return BUILD['stage_unified_issuer'](ROOT, self.root, self.issuer, **options)


class IssuerSandboxTests(IssuerFixture):
    def test_offline_children_can_build_issuer_outside_protected_destination(self):
        import json
        from unittest.mock import patch
        import installer_owned_signed_python as signed

        # The real build sandbox denies writes below /Users. Deny writes below
        # this disposable release destination as well, without touching /Users.
        fixture_deny = json.dumps(str(self.root))
        profile = (ROOT/'scripts/deny-build-network.sb').read_text() + (
            '(deny file-write* (subpath ' + fixture_deny + '))')
        framework = self.root/signed.AREA/signed.FRAMEWORK
        stdlib = framework/'lib/python3.12'
        stdlib.mkdir(parents=True)
        (stdlib/'LICENSE.txt').write_text('Synthetic license fixture.')
        (self.root/signed.AREA/'notices').mkdir()
        binding = {'fixture': True}
        (self.root/'backend-release.json').write_text(json.dumps({'ownedPython': binding}))
        observed = []

        def run_child(command):
            tool = Path(command[0]).name
            observed.append(tool)
            if tool == 'python3.12':
                outputs = list(map(str, command[-2:]))
            else:
                self.assertEqual(tool, 'xcrun')
                self.assertEqual(command[1], 'clang')
                self.assertEqual(command[-2], '-o')
                outputs = [str(command[-1])]
            produce = "from pathlib import Path; import sys; [Path(p).write_bytes(b'fixture') for p in sys.argv[1:]]"
            result = subprocess.run(['/usr/bin/sandbox-exec', '-p', profile, '/usr/bin/python3',
                '-I', '-B', '-c', produce, *outputs], check=False, capture_output=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))

        producer = BUILD['stage_unified_issuer']
        with patch.dict(producer.__globals__, run=run_child), \
                patch.object(signed, 'measure_signed_python', return_value=binding), \
                patch.object(signed, 'issuer_paths', return_value={}):
            self.assertEqual(self.stage(), self.issuer)
        self.assertEqual(observed, ['python3.12', 'xcrun'])
        binary = self.issuer/ISSUER_EXECUTABLE
        self.assertEqual(binary.read_bytes(), b'fixture')
        self.assertEqual(binary.stat().st_mode & 0o777, 0o755)
        self.assertFalse(any(self.root.glob('.zeroos-issuer-*')))


class IssuerStagingTests(IssuerFixture):
    def test_owned_release_key_set_requires_every_vendor_leaf(self):
        import rollback_python as rollback
        from installer_owned_native_paths import RELEASE_NATIVE
        binding = dict(version='3.12.14',team='ZEROOSTEST',native=dict.fromkeys(RELEASE_NATIVE,'a'*64),launcherSha256='b'*64)
        self.assertEqual(len(rollback.owned_keys(binding)),len(RELEASE_NATIVE)+1)
        binding['native'].pop('vendor/libcrypto.3.dylib')
        with self.assertRaises(ValueError):
            rollback.owned_keys(binding)
        with self.assertRaises(ValueError):
            rollback.release_keys({'buildVersion':'69204'})
        self.assertEqual(rollback.release_keys({'buildVersion':'69203'}),rollback.KEYS)

    def test_nested_vendor_copy_is_checked_and_extra_members_refused(self):
        from installer_issuer_runtime import verify_native_files
        source=self.root/'source';source.write_bytes(b'fixture')
        runtime=self.root/'native';(runtime/'vendor').mkdir(parents=True)
        copy=runtime/'vendor/library';copy.write_bytes(source.read_bytes())
        accepted={'vendor/library':('',source)}
        self.assertEqual(verify_native_files(runtime,accepted),runtime)
        copy.write_bytes(b'changed')
        with self.assertRaises(ValueError):
            verify_native_files(runtime,accepted)
        copy.write_bytes(source.read_bytes())
        (runtime/'extra').mkdir()
        with self.assertRaises(ValueError):
            verify_native_files(runtime,accepted)

    def test_projection_verifies_by_path_and_as_nested_app_code(self):
        import json
        import shutil
        from unittest.mock import patch
        import installer_owned_sign_release as signing
        # Construct only the deployed code shapes from public macOS fixture input.
        outer = self.root/'Fixture.app'
        output = outer/'Contents/Resources/runtime/python'
        output.parent.mkdir(parents=True)
        def app(bundle):
            exe = bundle/'Contents/MacOS/Fixture'
            exe.parent.mkdir(parents=True)
            shutil.copyfile('/usr/bin/true',exe)
            exe.chmod(0o755)
            (bundle/'Contents/Info.plist').write_bytes(plistlib.dumps(dict(CFBundleExecutable='Fixture',
                CFBundleIdentifier='test.zeroos.shape', CFBundlePackageType='APPL',CFBundleVersion='1')))
        app(outer)
        resources = json.loads((ROOT/'scripts/installer_owned_release_files.json').read_text())
        def seed(_, target):
            version = target/signing.FRAMEWORK
            (version/'Resources').mkdir(parents=True)
            shutil.copyfile('/usr/bin/true',version/'Python')
            (version/'Python').chmod(0o755)
            if (signing.FRAMEWORK/'Resources/Info.plist').as_posix() in resources:
                (version/'Resources/Info.plist').write_bytes(plistlib.dumps(dict(CFBundleExecutable='Python',
                    CFBundleIdentifier='test.zeroos.core',CFBundlePackageType='FMWK',CFBundleVersion='1')))
            nested = version/'Resources/Python.app'
            app(nested)
            (nested/'Contents/MacOS/Fixture').rename(nested/'Contents/MacOS/Python')
            info = nested/'Contents/Info.plist'
            info.write_bytes(plistlib.dumps({**plistlib.loads(info.read_bytes()),'CFBundleExecutable':'Python'}))
        def local_sign(path,_):
            subprocess.run(['codesign','--force','--sign','-','--options','runtime',path],check=True,capture_output=True)
        names = ('Python','Resources/Python.app/Contents/MacOS/Python')
        with patch.object(signing,'prepare',seed), patch.object(signing,'sign_code',local_sign), \
                patch.object(signing,'ISSUER_LOAD_ORDER',names[:1]), patch.object(signing,'RELEASE_NATIVE',names), \
                patch.object(signing,'measure_signed_python',return_value={}):
            signing.sign(self.root,output,FIX['signing'](),'a'*40)
        local_sign(outer,None)
        for target in (output/signing.FRAMEWORK/'Python',output/signing.FRAMEWORK/'Resources/Python.app',outer):
            subprocess.run(['codesign','--verify','--strict','--deep',target],capture_output=True,check=True)

    def test_release_tooling_is_excluded_and_runtime_path_list_available(self):
        from installer_runtime_members import build_only_member
        for path in ('scripts/installer_owned_sign_release.py','scripts/installer_owned_signed_python.py',
                     'scripts/installer_owned_issuer_freeze.py','scripts/installer_owned_projection.py',
                     'scripts/owned-python-inputs/directories.json','native/zeroos/InstallerOwnedPythonCheck.m'):
            self.assertTrue(build_only_member(path),path)
        self.assertFalse(build_only_member('scripts/installer_owned_native_paths.py'))

    def test_owned_image_issuer_vendor_must_equal_release_member(self):
        import installer_image_build_inventory as image
        release=image._RELEASES+'fixture'
        framework=release+'/runtime/python/Python.framework/Versions/3.12/'
        name='vendor/libcrypto.3.dylib'
        source={'type':'file','sha256':'a'*64,'bytes':32,'mode':0o755}
        copy={**source,'mode':0o555}
        rows={release:{'type':'directory'},framework+'Python':source,framework+name:source,
              image._ISSUER_NATIVE+'vendor':{'type':'directory','mode':0o755},image._ISSUER_NATIVE+name:copy}
        self.assertEqual(image._producer_modes(rows)[image._ISSUER_NATIVE+name],('file',0o555))
        rows[image._ISSUER_NATIVE+name]={**copy,'sha256':'b'*64}
        with self.assertRaises(ValueError):
            image._producer_modes(rows)

    def test_requires_official_inputs_and_canonical_engine_floor(self):
        for change in (dict(official_signing=None), dict(release_members={}), dict(engine_version='1'),
                       dict(engine_version=True), dict(engine_version='02')):
            with self.subTest(change=change), self.assertRaises((ValueError,TypeError)):
                self.stage(**change)
            self.assertEqual(list(self.root.iterdir()), [])

    def test_missing_retained_framework_publishes_no_bundle(self):
        with self.assertRaises((OSError,ValueError)):
            self.stage()
        self.assertEqual(list(self.root.iterdir()), [])

    def test_builder_reports_transient_engine_inputs_before_removing_its_folders(self):
        # 205 X9: stage 5 measures the inputs the builder used; they exist only in its temporary folders.
        import json
        from unittest.mock import patch
        import installer_owned_signed_python as signed
        framework = self.root/signed.AREA/signed.FRAMEWORK
        stdlib = framework/'lib/python3.12'
        stdlib.mkdir(parents=True)
        (stdlib/'LICENSE.txt').write_text('Synthetic license fixture.')
        (self.root/signed.AREA/'notices').mkdir()
        module = self.root/'module-source'
        module.write_bytes(b'synthetic native module')
        binding = {'fixture': True}
        (self.root/'backend-release.json').write_text(json.dumps({'ownedPython': binding}))
        built = []

        def run_child(command):
            tool = Path(command[0]).name
            outputs = command[-2:] if tool == 'python3.12' else [command[-1]]
            for output in outputs:
                Path(output).write_bytes(('fixture '+Path(output).name).encode())
            built.append([str(part) for part in command])

        reported = []
        def observe(value):
            # The temporary build folder still exists when the builder reports.
            self.assertTrue(Path(built[0][-2]).exists())
            # The program the builder compiled into its header is the one it reports.
            compiled = (Path(built[0][-2]).parent/'installer-entry-pins.h').read_text()
            self.assertEqual(compiled, BUILD['_program_header'](value['program'], qualification=False,
                             unified_official=True, official_signing=FIX['signing']()))
            reported.append(value)

        producer = BUILD['stage_unified_issuer']
        with patch.dict(producer.__globals__, run=run_child), \
                patch.object(signed, 'measure_signed_python', return_value=binding), \
                patch.object(signed, 'issuer_paths', return_value={'Python': ('', module)}), \
                patch.dict(producer.__globals__, verify_native_files=lambda runtime, files: runtime), \
                patch('installed_controller_handoff.code_directory_hash', return_value='ab'*20), \
                patch.dict(producer.__globals__, _signature_range=lambda path: (0, 1)):
            self.assertEqual(self.stage(observe=observe), self.issuer)
        self.assertFalse(Path(built[0][-2]).exists())
        value, = reported
        self.assertEqual(set(value), {'program', 'nativeEntrySource', 'nativeFinderSource', 'nativeActionTable',
                                      'buildSettings', 'frozenStdlib', 'frozenStdlibHeader', 'nativePinsHeader', 'nativeModules'})
        self.assertTrue(value['program'].startswith("DATA='"))
        self.assertEqual(value['frozenStdlib'], b'fixture stdlib.bin')
        self.assertEqual(value['frozenStdlibHeader'], b'fixture installer-entry-stdlib.h')
        self.assertIn(b'"Python"', value['nativePinsHeader'])
        self.assertEqual(value['nativeModules'], {'Python': b'synthetic native module'})
        self.assertEqual(value['nativeEntrySource'], (ROOT/'native/zeroos/InstallerEntry.m').read_bytes())
        self.assertEqual(value['nativeActionTable'], (ROOT/'native/zeroos/InstallerEntryActions.h').read_bytes())
        settings = json.loads(value['buildSettings'])
        self.assertEqual(settings['engineVersion'], '2')
        self.assertEqual([Path(c[0]).name for c in settings['commands']], ['python3.12', 'xcrun'])
        text = value['buildSettings'].decode()
        for temporary in (built[0][-2].rsplit('/', 1)[0], str(self.root), str(ROOT)):
            self.assertNotIn(temporary, text)

    def test_existing_staged_bundle_is_preserved(self):
        self.issuer.mkdir()
        member = self.issuer/'existing'
        member.write_bytes(b'keep')
        with self.assertRaises(ValueError):
            self.stage()
        self.assertEqual(list(self.issuer.iterdir()), [member])
        self.assertEqual(member.read_bytes(), b'keep')


def build_and_check(release):
    members, descriptor = FIX['candidate_members'](), FIX['signing']()
    with tempfile.TemporaryDirectory(prefix='zeroos-unified-issuer-', dir='/private/tmp') as folder:
        outer = Path(folder)/'Install zeroOS.app'
        BUILD['stage_unified_presenter'](ROOT,outer,official_signing=descriptor)
        package = outer/'Contents/Resources/Installer/payload'
        package.mkdir(parents=True)
        issuer = package/ISSUER_APP
        assert BUILD['stage_unified_issuer'](ROOT,release,issuer,release_members=members,
            official_signing=descriptor,engine_version='2') == issuer
        assert plistlib.loads((issuer/'Contents/Info.plist').read_bytes()) == {**ISSUER_INFO, 'CFBundleVersion':'2'}
        assert (issuer/'Contents/Resources'/DESCRIPTION_MEMBER).read_bytes() == members[DESCRIPTION_MEMBER]
        public_directories = (outer, outer/'Contents', outer/'Contents/MacOS', issuer, issuer/'Contents',
                              issuer/'Contents/MacOS', issuer/'Contents/Resources', issuer/ISSUER_RUNTIME)
        for directory in public_directories:
            assert directory.stat().st_mode & 0o777 == 0o755, directory
        for public_file in (outer/'Contents/Info.plist', issuer/'Contents/Info.plist', issuer/'Contents/Resources'/DESCRIPTION_MEMBER):
            assert public_file.stat().st_mode & 0o777 == 0o644, public_file
        for binary in (outer/'Contents/MacOS/zeroos-installer', issuer/ISSUER_EXECUTABLE):
            assert binary.stat().st_mode & 0o777 == 0o755, binary
        from installer_owned_signed_python import measure_signed_python,issuer_paths,AREA,FRAMEWORK
        from installer_issuer_runtime import verify_native_files
        signed=measure_signed_python(release,descriptor)
        verify_native_files(issuer/ISSUER_RUNTIME,issuer_paths(release/AREA/FRAMEWORK,signed))
        for member in (issuer/ISSUER_RUNTIME).rglob('*'):
            assert member.stat().st_mode & 0o777 == (0o755 if member.is_dir() else 0o555), member
        binary = issuer/ISSUER_EXECUTABLE
        symbols = subprocess.check_output(['/usr/bin/nm','-gU',binary],text=True)
        for name in ('zeroos_installer_own_identity','zeroos_installer_parent_presenter',
                     'zeroos_installer_approve_missing_apps','zeroos_installer_placement_progress'):
            assert '_'+name in symbols, name
        # Malformed request only: this build cannot reach the journal key, UI, account selection or writer.
        completed = subprocess.run([binary,'--finder-check'],input=b'invalid\n',capture_output=True,timeout=60,
                                   env={'PATH':'/usr/bin:/bin'})
        assert (completed.returncode,completed.stdout)==(2,b''), (completed.returncode,completed.stderr)
        print('Unsigned unified issuer compiled; frozen Python rejected the malformed Check. Both staging entries compose.')


def check_registration(module):
    """Fail if selecting the two classes would omit or duplicate a discovered case."""
    loader = unittest.defaultTestLoader

    def ids(suite):
        for case in suite:
            if isinstance(case, unittest.TestSuite):
                yield from ids(case)
            else:
                yield case.id()

    routine = list(ids(loader.loadTestsFromTestCase(module.IssuerStagingTests)))
    native = list(ids(loader.loadTestsFromTestCase(module.IssuerSandboxTests)))
    discovered = list(ids(loader.loadTestsFromModule(module)))
    if (len(routine) != 9 or len(native) != 1
            or not native[0].endswith('.IssuerSandboxTests.test_offline_children_can_build_issuer_outside_protected_destination')
            or len(set(routine + native)) != 10 or sorted(routine + native) != sorted(discovered)):
        raise ValueError('Issuer test registration must cover every discovered case exactly once.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument('--release', type=Path)
    options, rest = parser.parse_known_args()
    if options.release:
        previous_umask = os.umask(0o077)
        try:
            build_and_check(options.release.resolve(strict=True))
        finally:
            os.umask(previous_umask)
    else:
        import sys
        check_registration(sys.modules[__name__])
        unittest.main(argv=[__file__, *rest])
