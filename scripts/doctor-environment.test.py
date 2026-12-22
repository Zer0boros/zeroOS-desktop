"""Synthetic OFF environment checks; never select actual installed applications or HOME."""
import importlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import unittest
from unittest import mock

import bundle_signing
import zeroos_doctor

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('run2_fixture', ROOT / 'scripts/zeroos-doctor.test.py')
FIXTURES = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(FIXTURES)


class EnvironmentTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue((ROOT / 'scripts/doctor_environment.py').is_file(), 'Environment checks are missing')
        self.env = importlib.import_module('doctor_environment')
        self.fixture = FIXTURES.DoctorTests('test_valid_anchored_inventory_and_internal_links')
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.home = self.fixture.home
        self.apps = self.fixture.area / 'Applications'
        self.apps.mkdir()
        self.contract = self.fixture.contract
        self.host = dict(platform='darwin', architecture='arm64', ProductVersion='15.0.1')
        self.bindings = {
            'zeroOS.app': {'schema': 2, 'layout': 'application-support',
                          'releaseID': 'zeroos-run56-20261010',
                          'frontendDigest': '717ce45d1e2e5f17de765ffdf7cb7a12a40dff4507a350e7684b0bbce2a95c1d',
                          'runtimeInventorySha256': self.contract['anchors']['runtimeInventorySha256'],
                          'backendManifestSha256': '1' * 64,
                          'controllerIntentsSha256': '6a9265a02408beff5543ca4778ec5e924aeaea682b00463edfc0c85080dbcb0b',
                          'controllerStartupSha256': '2' * 64},
            'ZER0.app': {'schema': 2, 'releaseID': 'zeroos-run56-20261010',
                         'frontendDigest': '717ce45d1e2e5f17de765ffdf7cb7a12a40dff4507a350e7684b0bbce2a95c1d'},
        }
        for app, identity in [('zeroOS.app', 'local.zeroos.controller.development'),
                              ('ZER0.app', 'local.zeroos.zer0.development')]:
            contents = self.apps / app / 'Contents'
            (contents / 'Resources').mkdir(parents=True)
            (contents / 'Info.plist').write_bytes(plistlib.dumps(dict(CFBundleIdentifier=identity,
                CFBundleVersion='56', CFBundlePackageType='APPL', LSMinimumSystemVersion='13.0')))
            self.write_binding(app)

    def binding_path(self, app):
        name = 'zeroos-controller.json' if app == 'zeroOS.app' else 'zer0-release.json'
        return self.apps / app / 'Contents/Resources' / name

    def write_binding(self, app):
        self.binding_path(app).write_text(json.dumps(self.bindings[app]))

    def inspect(self, **overrides):
        options = dict(home=self.home, uid=501, environment_home=str(self.home),
                       platform_info=self.host, applications=self.apps, contract=self.contract)
        options.update(overrides)
        # Execute the existing verify_app helper, replacing only its OS tool boundary.
        with mock.patch.object(bundle_signing.subprocess, 'run', return_value=None) as signature:
            result = self.env.inspect_environment('installed', **options)
        return result, signature

    def expect_check(self, key, status, code, **overrides):
        result, _ = self.inspect(**overrides)
        self.assertEqual(result['checks'][key]['status'], status, result)
        self.assertEqual(result['checks'][key]['code'], code, result)
        return result

    def test_valid_host_apps_and_exact_strict_signature_commands(self):
        result, signature = self.inspect()
        self.assertEqual(result['status'], 'PASS', result)
        self.assertEqual(result['scope'], 'off-environment-only')
        self.assertEqual(result['checks']['host']['code'], 'HOST_COMPATIBLE')
        self.assertEqual(result['checks']['account']['code'], 'ACCOUNT_VERIFIED')
        for key in ('controller', 'viewer'):
            self.assertEqual(result['checks'][key]['code'], 'APPLICATION_VERIFIED')
            self.assertEqual(result['checks'][key]['signatureAssurance'], 'STRICT_INTEGRITY_ONLY_NOT_NOTARIZATION')
        self.assertNotIn('inventory', result['checks'])
        self.assertEqual(signature.call_args_list, [mock.call(['/usr/bin/codesign', '--verify', '--strict', '--verbose=2',
            str(self.apps / app)], check=True) for app in ('zeroOS.app', 'ZER0.app')])

    def test_source_owned_host_floor_architecture_and_platform(self):
        for change, code in [({'ProductVersion': '12.9'}, 'MACOS_TOO_OLD'),
                             ({'architecture': 'x86_64'}, 'HOST_ARCHITECTURE_MISMATCH'),
                             ({'platform': 'linux'}, 'HOST_PLATFORM_MISMATCH')]:
            self.expect_check('host', 'FAIL', code, platform_info={**self.host, **change})
        self.expect_check('host', 'PASS', 'HOST_COMPATIBLE', platform_info={**self.host, 'ProductVersion': '13.0'})
        self.expect_check('host', 'UNKNOWN', 'HOST_VERSION_UNAVAILABLE', platform_info={**self.host, 'ProductVersion': 'unknown'})

    def test_uid_home_mismatch_missing_and_symlink_conditions(self):
        self.expect_check('account', 'FAIL', 'UID_FORBIDDEN', uid=0)
        self.expect_check('account', 'FAIL', 'HOME_MISMATCH', environment_home=str(self.fixture.area / 'other-home'))
        self.expect_check('account', 'FAIL', 'HOME_MISSING', environment_home='')
        original = self.home.with_name('real-home')
        self.home.rename(original)
        self.home.symlink_to(original, target_is_directory=True)
        self.expect_check('account', 'FAIL', 'HOME_SYMLINK')

    def test_missing_apps_and_wrong_bundle_metadata(self):
        shutil.rmtree(self.apps / 'zeroOS.app')
        self.expect_check('controller', 'FAIL', 'APP_MISSING')
        path = self.apps / 'ZER0.app/Contents/Info.plist'
        info = plistlib.loads(path.read_bytes())
        for field, bad, code in [('CFBundleIdentifier', 'other.bundle', 'APP_IDENTIFIER_MISMATCH'),
                                  ('CFBundleVersion', '55', 'APP_BUILD_VERSION_MISMATCH'),
                                  ('LSMinimumSystemVersion', '12.0', 'APP_MINIMUM_OS_MISMATCH')]:
            path.write_bytes(plistlib.dumps({**info, field: bad}))
            self.expect_check('viewer', 'FAIL', code)

    def test_controller_and_viewer_bindings(self):
        for app, key in [('zeroOS.app', 'controller'), ('ZER0.app', 'viewer')]:
            original = dict(self.bindings[app])
            for field, bad, code in [('releaseID', 'older-release', 'APP_RELEASE_ID_MISMATCH'),
                                      ('frontendDigest', '0' * 64, 'APP_FRONTEND_DIGEST_MISMATCH'),
                                      ('schema', True, 'APP_BINDING_INVALID')]:
                self.bindings[app] = {**original, field: bad}
                self.write_binding(app)
                self.expect_check(key, 'FAIL', code)
            self.bindings[app] = original
            self.write_binding(app)
        self.bindings['zeroOS.app']['runtimeInventorySha256'] = '0' * 64
        self.write_binding('zeroOS.app')
        self.expect_check('controller', 'FAIL', 'CONTROLLER_PROOF_BINDING_MISMATCH')
        self.bindings['zeroOS.app']['runtimeInventorySha256'] = self.contract['anchors']['runtimeInventorySha256']
        self.bindings['zeroOS.app']['controllerIntentsSha256'] = '0' * 64
        self.write_binding('zeroOS.app')
        self.expect_check('controller', 'FAIL', 'CONTROLLER_INTENTS_BINDING_MISMATCH')

    def test_signature_failure_unavailability_and_metadata_errors(self):
        options = dict(home=self.home, uid=501, environment_home=str(self.home),
                       platform_info=self.host, applications=self.apps, contract=self.contract)
        for error, status, code in [(subprocess.CalledProcessError(1, 'codesign'), 'FAIL', 'SIGNATURE_VERIFICATION_FAILED'),
                                    (FileNotFoundError('codesign unavailable'), 'UNKNOWN', 'SIGNATURE_UNAVAILABLE'),
                                    (PermissionError('denied'), 'UNKNOWN', 'SIGNATURE_UNAVAILABLE')]:
            with mock.patch.object(bundle_signing.subprocess, 'run', side_effect=error):
                result = self.env.inspect_environment('installed', **options)
            self.assertEqual(result['checks']['controller']['status'], status, result)
            self.assertEqual(result['checks']['controller']['code'], code, result)
        path = self.apps / 'zeroOS.app/Contents/Info.plist'
        path.write_bytes(b'not plist')
        self.expect_check('controller', 'FAIL', 'APP_METADATA_INVALID')
        path.write_bytes(b'<?xml version="1.0"?><plist><dict><key>broken</key>')
        self.expect_check('controller', 'FAIL', 'APP_METADATA_INVALID')

    def test_bundle_resource_and_executable_symlink_escapes(self):
        bundle = self.apps / 'zeroOS.app'
        saved = self.apps / 'saved-zeroOS.app'
        bundle.rename(saved)
        bundle.symlink_to(saved, target_is_directory=True)
        self.expect_check('controller', 'FAIL', 'APP_SYMLINK')
        bundle.unlink()
        saved.rename(bundle)
        path = self.binding_path('zeroOS.app')
        saved_data = path.read_bytes()
        path.unlink()
        path.symlink_to(self.fixture.canonical / 'private-sentinel')
        self.expect_check('controller', 'FAIL', 'APP_SYMLINK_ESCAPE')
        path.unlink()
        path.write_bytes(saved_data)
        (bundle / 'Contents/MacOS').mkdir()
        (bundle / 'Contents/MacOS/zeroOS').symlink_to(self.fixture.canonical / 'private-sentinel')
        self.expect_check('controller', 'FAIL', 'APP_SYMLINK_ESCAPE')

    def test_inventory_opt_in_calls_accepted_checker_once_with_original_scope(self):
        with mock.patch.object(self.env, 'inspect_inventory', wraps=zeroos_doctor.inspect_inventory) as inventory:
            result, _ = self.inspect(include_inventory=True)
        self.assertEqual(result['scope'], 'off-environment-and-inventory')
        self.assertEqual(result['checks']['inventory'], self.fixture.inspect())
        self.assertEqual(inventory.call_count, 1)

    def test_observation_error_classification_and_aggregation(self):
        with mock.patch.object(self.env.rollback_kit, 'platform_tuple', side_effect=OSError('unavailable')):
            result, _ = self.inspect(platform_info=None)
        self.assertEqual(result['checks']['host']['status'], 'UNKNOWN', result)
        self.assertEqual(result['checks']['host']['code'], 'HOST_OBSERVATION_UNAVAILABLE')
        self.assertEqual(result['status'], 'UNKNOWN')
        with mock.patch.object(self.env, 'real_path', side_effect=PermissionError('unreadable')):
            self.expect_check('account', 'UNKNOWN', 'HOME_UNREADABLE')
        result = self.expect_check('account', 'FAIL', 'UID_FORBIDDEN', uid=0, include_inventory=True)
        self.assertEqual(result['status'], 'FAIL')
        self.assertEqual(result['checks']['inventory']['status'], 'UNKNOWN')
        self.assertEqual(result['checks']['inventory']['code'], 'ACCOUNT_UNVERIFIED')

    def test_cli_requires_environment_before_include_inventory(self):
        result = subprocess.run([sys.executable, '-E', '-s', '-B', str(ROOT / 'scripts/zeroos_doctor.py'),
                                 '--profile', 'installed', '--include-inventory'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)

    def test_audited_extended_cli_is_inert_with_only_read_only_tool_boundaries_replaced(self):
        fixture_path = self.fixture.area / 'contract.json'
        fixture_path.write_text(json.dumps(self.contract))
        def snapshot(root):
            result = {}
            for p in [root, *root.rglob('*')]:
                item = p.lstat()
                result[str(p.relative_to(root))] = (item.st_ino, item.st_mtime_ns, item.st_mode,
                    os.readlink(p) if p.is_symlink() else p.read_bytes() if p.is_file() else None)
            return result
        before = snapshot(self.fixture.area)
        source_before = snapshot(ROOT / 'scripts')
        code = r'''import os,sys,json,runpy,pwd,subprocess
from pathlib import Path
from types import SimpleNamespace
scripts,area,home,apps,fixture = map(Path,sys.argv[1:6])
sys.path.insert(0,str(scripts))
import environment_contract,doctor_environment,bundle_signing
value = json.loads(fixture.read_text())
original = environment_contract.read_json
environment_contract.read_json = lambda p: value if Path(p)==scripts/'environment-contracts/installed-run56-v1.json' else original(p)
pwd.getpwuid = lambda uid: SimpleNamespace(pw_dir=str(home))
os.getuid = lambda: 501
doctor_environment.APPLICATIONS = apps
doctor_environment.rollback_kit.platform_tuple = lambda: dict(platform='darwin',architecture='arm64',ProductVersion='15.0.1')
def signature(args,check):
    if args not in [['/usr/bin/codesign','--verify','--strict','--verbose=2',str(apps/name)] for name in ('zeroOS.app','ZER0.app')] or check is not True:
        raise AssertionError('unexpected process/tool request')
bundle_signing.subprocess.run = signature
allowed = (scripts.parent,area,Path(sys.base_prefix))
forbidden = (home/'ZeroOS',home/'.zeroos',home/'Library/Application Support/zeroOS/releases/older-release')
def audit(event,args):
    if event=='open':
        name,mode,flags=args
        if (mode and any(c in mode for c in 'wax+')) or flags & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC):
            raise AssertionError('write attempted')
        if isinstance(name,(str,bytes,os.PathLike)):
            p=Path(os.fsdecode(name)).resolve()
            if not any(p==a or a in p.parents for a in allowed) or any(p==a or a in p.parents for a in forbidden):
                raise AssertionError('external/private read')
    if event in ('os.scandir','os.listdir'):
        p=Path(args[0]).resolve()
        if any(p==a or a in p.parents for a in forbidden): raise AssertionError('private traversal')
    if event.startswith('socket.') or event in ('subprocess.Popen','fcntl.flock','fcntl.lockf','os.mkdir','os.chmod','os.remove','os.rename','os.rmdir','os.link','os.symlink','os.truncate'):
        raise AssertionError('side effect '+event)
sys.addaudithook(audit)
sys.argv=[str(scripts/'zeroos_doctor.py'),'--profile','installed','--environment','--include-inventory']
runpy.run_path(sys.argv[0],run_name='__main__')
'''
        result = subprocess.run([sys.executable, '-E', '-s', '-B', '-c', code, str(ROOT / 'scripts'),
                                 str(self.fixture.area), str(self.home), str(self.apps), str(fixture_path)],
                                text=True, capture_output=True, timeout=10,
                                env={**os.environ, 'HOME': str(self.home), 'PYTHONPATH': str(self.fixture.runtime / 'scripts')})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['status'], 'PASS')
        self.assertEqual(snapshot(self.fixture.area), before)
        self.assertEqual(snapshot(ROOT / 'scripts'), source_before)
        self.assertFalse(list(self.fixture.area.rglob('__pycache__')))


if __name__ == '__main__':
    unittest.main()
