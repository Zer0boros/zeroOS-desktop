"""Versioned release proofs use isolated sources; no installed system or service access."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import desktop_release
import environment_contract
import system_map


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class VersioningTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.original = tempfile.TemporaryDirectory(prefix='release-original-', dir='/private/tmp')
        cls.old = Path(cls.original.name)
        archive = cls.old / 'source.tar'
        subprocess.run(['/usr/bin/git', '-C', str(ROOT), 'archive', '--format=tar',
                        '--output=' + str(archive), '9a15dc0398f62a5f40c92671c291d8d294dfcbbe'], check=True)
        subprocess.run(['/usr/bin/tar', '-xf', str(archive), '-C', str(cls.old)], check=True)

    @classmethod
    def tearDownClass(cls):
        cls.original.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='release-versions-', dir='/private/tmp')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.old_contract = json.loads((self.old / 'scripts/environment-contracts/installed-run56-v1.json').read_text())
        self.value = copy.deepcopy(self.old_contract)
        self.value.update(schema=2, releaseID='zeroos-run57-20261011')
        self.value['anchors']['provenance'].update(kind='staged-release-evidence', releaseID=self.value['releaseID'])
        refs = self.value['sources']
        refs['installationProfile']['path'] = 'scripts/installation-profiles/application-support-run57-20261011.json'
        refs['releaseProfile']['path'] = 'scripts/release-profiles/zeroos-run57-20261011.json'
        for key, ref in refs.items():
            target = self.root / ref['path']
            target.parent.mkdir(parents=True, exist_ok=True)
            if key in ('installationProfile', 'releaseProfile'):
                original = self.old / self.old_contract['sources'][key]['path']
            else:
                original = ROOT / ref['path']
            shutil.copyfile(original, target)
        profile_path = self.root / refs['releaseProfile']['path']
        profile = json.loads(profile_path.read_text())
        profile.update(releaseID=self.value['releaseID'], buildVersion='57', frontendDigest='a' * 64,
                       launcherSha256=sha(ROOT / 'scripts/launcher.py'), controllerIntentsSha256=sha(ROOT / 'scripts/controller_intents.py'))
        profile_path.write_text(json.dumps(profile))
        layout_path = self.root / refs['installationProfile']['path']
        layout = json.loads(layout_path.read_text())
        layout.update(frontendDigest=profile['frontendDigest'], installationToolSha256=sha(ROOT / 'scripts/native_installation.py'), controllerReleaseSourceSha256=sha(ROOT / 'native/zeroos/ControllerRelease.swift'))
        layout_path.write_text(json.dumps(layout))
        for ref in refs.values():
            ref['sha256'] = sha(self.root / ref['path'])
        self.contract_path = 'scripts/environment-contracts/installed-run57-v2.json'
        target = self.root / self.contract_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(self.value))

    def old_authority(self):
        spec=importlib.util.spec_from_file_location('versioning_old_launch_profiles',self.old/'scripts/launch_profiles.py')
        module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
        return mock.patch.object(environment_contract,'launch_profiles',module)

    def validate_old(self):
        with self.old_authority():
            return environment_contract.validate_contract(self.old_contract,'installed',self.old)

    def validate(self, value=None):
        return environment_contract.validate_contract(self.value if value is None else value, 'installed', self.root)

    def test_original_v1_and_defaults_are_preserved(self):
        expected = self.validate_old()
        self.assertEqual(expected['releaseID'], 'zeroos-run56-20261010')
        self.assertEqual(environment_contract.CONTRACTS['installed'], 'installed-run56-v1.json')
        self.assertEqual((ROOT / 'scripts/environment-contracts/installed-run56-v1.json').read_bytes(),
                         (self.old / 'scripts/environment-contracts/installed-run56-v1.json').read_bytes())

    def test_future_installed_and_development_are_independent(self):
        expected = self.validate()
        self.assertEqual(expected['releaseID'], 'zeroos-run57-20261011')
        self.assertEqual(expected['buildVersion'], '57')
        self.assertEqual(expected['ports'], [8787, 8080, 8090])
        dev = {k: self.value[k] for k in ('schema', 'profile', 'launchProfile', 'sources')}
        dev.update(profile='development', launchProfile='development',
                   sources={key: self.value['sources'][key] for key in environment_contract.COMMON_SOURCES})
        result = environment_contract.validate_contract(dev, 'development', self.root)
        self.assertNotIn('runtimeInventorySha256', result)
        self.assertEqual(self.validate_old()['buildVersion'], '56')

    def test_future_identity_hash_and_provenance_errors_refuse(self):
        for key, change in [('path', 'scripts/installation-profiles/application-support-run55-20261010.json'),
                            ('sha256', '0' * 64)]:
            value = copy.deepcopy(self.value)
            value['sources']['installationProfile'][key] = change
            with self.subTest(key=key), self.assertRaises((ValueError, OSError)):
                self.validate(value)
        for kind in ('accepted-release-evidence', 'arbitrary-kind'):
            value = copy.deepcopy(self.value)
            value['anchors']['provenance']['kind'] = kind
            with self.assertRaises(ValueError):
                self.validate(value)
        value = copy.deepcopy(self.value)
        value['sources']['launcher']['sha256'] = '0' * 64
        with self.assertRaises(ValueError):
            self.validate(value)
        self.assertEqual(self.validate_old()['status'], 'PASS')

    def future_map(self):
        # This is a historical v2 map-format fixture, not a current application topology proof.
        value = json.loads((self.old / 'docs/infrastructure/system-map-v1.json').read_text())
        replacements = {
            'scripts/environment-contracts/installed-run56-v1.json': self.contract_path,
            'scripts/release-profiles/zeroos-run56-20261010.json': self.value['sources']['releaseProfile']['path'],
            'scripts/installation-profiles/application-support-run55-20261010.json': self.value['sources']['installationProfile']['path'],
        }
        def replace(item):
            if isinstance(item, str):
                return replacements.get(item, item)
            if isinstance(item, list):
                return [replace(v) for v in item]
            if isinstance(item, dict):
                return {replace(k): replace(v) for k, v in item.items()}
            return item
        value = replace(value)
        value.update(schema=2, id='zeroos-system-map-v2')
        for name in value['sources']:
            target = self.root / name
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(self.old / name, target)
            value['sources'][name] = sha(target)
        target = self.root / 'docs/infrastructure/system-map-run57-v2.json'
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(value))
        return value, target

    def test_future_map_is_explicit_source_only_and_drift_refuses(self):
        value, map_path = self.future_map()
        _, expected = system_map.validate_map(value, 'installed', self.root)
        self.assertEqual(expected['releaseID'], self.value['releaseID'])
        with mock.patch.object(system_map, 'ROOT', self.root):
            result = system_map.inspect_map('installed', map_path=map_path)
            self.assertEqual(result['status'], 'PASS', result)
            self.assertEqual(result['observation'], None)
            self.assertTrue(all(c['status'] == 'NOT_OBSERVED' for c in result['components']))
            # Explicit candidate maps never invoke existing live observation modes.
            result = system_map.inspect_map('installed', map_path=map_path, observation_mode='ready')
            self.assertEqual(result['code'], 'UNSUPPORTED_MAP_OBSERVATION')
        value['sources']['scripts/launcher.py'] = '0' * 64
        with self.assertRaises(ValueError):
            system_map.validate_map(value, 'installed', self.root)
        with self.old_authority():
            self.assertEqual(system_map.validate_map(json.loads((self.old / 'docs/infrastructure/system-map-v1.json').read_text()),
                                                'installed', self.old)[1]['releaseID'], 'zeroos-run56-20261010')

    def test_custom_map_cli_rejects_observations_and_outside_sources(self):
        home = self.root / 'home'
        home.mkdir()
        for extra in (['--ready'], []):
            result = subprocess.run([sys.executable, '-E', '-s', '-B', str(ROOT / 'scripts/zeroos_doctor.py'),
                                     '--profile', 'installed', '--map', '--map-file', str(self.root / 'outside.json'), *extra],
                                    env={**os.environ, 'HOME': str(home)}, capture_output=True, text=True)
            self.assertEqual(result.returncode, 2 if extra else 1)
        self.assertEqual(list(home.iterdir()), [])

    def test_packaged_gate_uses_existing_source_and_exact_launcher_name(self):
        runtime = self.root / '.zeroos-runtime'
        runtime.mkdir()
        value = desktop_release.compile_build_gate(ROOT, runtime)
        source_sha = sha(ROOT / 'server/native/coding-djob-gate.c')
        binary = runtime / ('coding-build-gate-' + source_sha)
        self.assertTrue(binary.is_file())
        self.assertEqual(binary.stat().st_mode & 0o777, 0o700)
        self.assertEqual(value['sha256'], sha(binary))
        self.assertEqual(value['sourceSha256'], source_sha)
        self.assertEqual(value['path'], '.zeroos-runtime/' + binary.name)

    def test_packaged_volume_identity_uses_existing_source_and_exact_launcher_name(self):
        runtime = self.root / '.zeroos-runtime'
        runtime.mkdir()
        value = desktop_release.compile_volume_identity(ROOT, runtime)
        source_sha = sha(ROOT / 'server/native/zeroos-volume-identity.c')
        binary = runtime / ('zeroos-volume-identity-' + source_sha)
        self.assertTrue(binary.is_file())
        self.assertEqual(binary.stat().st_mode & 0o777, 0o700)
        self.assertEqual(value, {'path': '.zeroos-runtime/' + binary.name, 'sha256': sha(binary), 'sourceSha256': source_sha})
        with self.assertRaises(ValueError):
            desktop_release.compile_volume_identity(ROOT, runtime)

    def test_candidate_map_cli_is_read_only_with_no_observations(self):
        _, path = self.future_map()
        code = r'''import os,sys,runpy
from pathlib import Path
source=Path(sys.argv[1]);fixture=Path(sys.argv[2]);sys.path.insert(0,str(source/'scripts'))
import system_map
system_map.ROOT=fixture
def audit(event,args):
    if event=='open':
        name,mode,flags=args
        if (mode and any(c in mode for c in 'wax+')) or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC):raise AssertionError('write')
        if isinstance(name,(str,bytes,os.PathLike)):
            p=Path(os.fsdecode(name)).resolve()
            if not any(p==a or a in p.parents for a in (source,fixture,Path(sys.base_prefix))):raise AssertionError('outside read')
    if event.startswith(('socket.','subprocess.')) or event in ('ctypes.dlopen','fcntl.flock','fcntl.lockf','os.mkdir','os.chmod','os.remove','os.rename','os.rmdir','os.link','os.symlink','os.truncate','os.system'):raise AssertionError('side effect '+event)
sys.addaudithook(audit)
sys.argv=[str(source/'scripts/zeroos_doctor.py'),'--profile','installed','--map','--map-file',sys.argv[3]]
runpy.run_path(sys.argv[0],run_name='__main__')
'''
        before = sorted(str(p.relative_to(self.root)) for p in self.root.rglob('*'))
        result = subprocess.run([sys.executable, '-E', '-s', '-B', '-c', code, str(ROOT), str(self.root), str(path)],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Source verification: PASS', result.stdout)
        self.assertIn('Observation: NOT_OBSERVED', result.stdout)
        self.assertIn('zeroOS System Map v2', result.stdout)
        self.assertEqual(before, sorted(str(p.relative_to(self.root)) for p in self.root.rglob('*')))

    def test_default_doctor_dispatch_keeps_existing_scopes(self):
        import zeroos_doctor
        import doctor_environment
        import doctor_ready
        import doctor_history
        import io
        for args, module, name in [([], zeroos_doctor, 'inspect_inventory'),
                                   (['--environment'], doctor_environment, 'inspect_environment'),
                                   (['--ready'], doctor_ready, 'inspect_ready'),
                                   (['--history'], doctor_history, 'inspect_history')]:
            value = dict(status='UNKNOWN', code='FIXTURE_ONLY', scope='unchanged-scope')
            with mock.patch.object(sys, 'argv', ['doctor', '--profile', 'installed', *args]), \
                 mock.patch.object(module, name, return_value=value) as inspector, mock.patch('sys.stdout', io.StringIO()):
                self.assertEqual(zeroos_doctor.main(), 3)
            inspector.assert_called_once_with('installed', **({'include_inventory': False} if args == ['--environment'] else {}))


if __name__ == '__main__':
    unittest.main()
