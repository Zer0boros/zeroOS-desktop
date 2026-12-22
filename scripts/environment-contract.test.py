"""Source-only contract qualification; all mutations use disposable fixtures."""
import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/environment_contract.py'


class ContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='zeroos-contract-', dir='/private/tmp')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.contracts = {}
        for profile, name in [('installed', 'installed-run56'), ('development', 'development')]:
            value = json.loads((ROOT / ('scripts/environment-contracts/' + name + '-v1.json')).read_text())
            self.contracts[profile] = value
            for ref in value['sources'].values():
                target = self.root / ref['path']
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / ref['path'], target)
        self.home = self.root / 'home'
        self.home.mkdir()
        (self.home / 'sentinel').write_text('untouched')

    def run_contract(self, value, profile, extra=()):
        path = self.root / 'contract.json'
        path.write_text(json.dumps(value))
        return self.cli(['--profile', profile, '--contract', str(path),
                         '--source-root', str(self.root), *extra])

    def cli(self, args):
        return subprocess.run([sys.executable, '-E', '-s', '-B', str(SCRIPT), *args],
                              cwd=self.root, text=True, capture_output=True,
                              env={**os.environ, 'HOME': str(self.home),
                                   'PYTHONPATH': '/missing-contract-test-poison',
                                   'PYTHONUSERBASE': str(self.home / 'user-site')})

    def reject(self, value, profile='installed'):
        result = self.run_contract(value, profile)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('FAIL', result.stderr)
        self.assertNotIn('Traceback', result.stderr)

    def change_source(self, value, key, mutate):
        ref = value['sources'][key]
        path = self.root / ref['path']
        data = json.loads(path.read_text())
        mutate(data)
        path.write_text(json.dumps(data))
        ref['sha256'] = hashlib.sha256(path.read_bytes()).hexdigest()

    def test_valid_profiles_resolve_existing_authorities_without_runtime(self):
        self.assertTrue(SCRIPT.is_file(), 'validator implementation is missing')
        for profile in self.contracts:
            with self.subTest(profile=profile):
                result = self.run_contract(self.contracts[profile], profile)
                self.assertEqual(result.returncode, 0, result.stderr)
                value = json.loads(result.stdout)
                self.assertEqual(value['profile'], profile)
                self.assertEqual(value['roles'], ['api', 'ui'])
                self.assertEqual(value['ports'], [8787, 8080])
                self.assertEqual(value['node']['version'], 'v24.19.0')
                if profile == 'installed':
                    self.assertEqual(value['releaseID'], 'zeroos-run56-20261010')
                    self.assertEqual(value['buildVersion'], '56')
                    self.assertEqual(value['frontendDigest'], '717ce45d1e2e5f17de765ffdf7cb7a12a40dff4507a350e7684b0bbce2a95c1d')
                    self.assertEqual(value['runtimeInventorySha256'], '8d1950bd987b6ff2376e8f5d861cbd989a131ac302ae060d1780bcd607c8ce85')
                else:
                    self.assertNotIn('runtimeInventorySha256', value)

    def test_malformed_schema_required_and_unknown_fields(self):
        base = self.contracts['installed']
        for schema in (True, 0, 2, '1', None):
            self.reject({**base, 'schema': schema})
        for key in ('schema', 'profile', 'launchProfile', 'sources', 'releaseID', 'anchors'):
            value = copy.deepcopy(base)
            del value[key]
            self.reject(value)
        for value in ([], None, 'contract', {**base, 'surprise': 1}):
            self.reject(value)

    def test_invalid_json_is_a_clean_failure(self):
        path = self.root / 'bad.json'
        path.write_text('{')
        result = self.cli(['--profile', 'installed', '--contract', str(path)])
        self.assertEqual(result.returncode, 1)
        self.assertNotIn('Traceback', result.stderr)

    def test_missing_or_invalid_fingerprint_and_provenance(self):
        for fingerprint in (None, '', '8d1950bd', 'g' * 64, 'A' * 64, 123):
            value = copy.deepcopy(self.contracts['installed'])
            value['anchors']['runtimeInventorySha256'] = fingerprint
            self.reject(value)
        for field in ('runtimeInventorySha256', 'provenance'):
            value = copy.deepcopy(self.contracts['installed'])
            del value['anchors'][field]
            self.reject(value)
        value = copy.deepcopy(self.contracts['installed'])
        value['anchors']['provenance']['releaseID'] = 'older-release'
        self.reject(value)

    def test_release_profile_identity_mismatch_even_with_rehashed_reference(self):
        value = copy.deepcopy(self.contracts['installed'])
        self.change_source(value, 'releaseProfile', lambda p: p.update(releaseID='older-release'))
        self.reject(value)

    def test_installation_frontend_mismatch_even_with_rehashed_reference(self):
        value = copy.deepcopy(self.contracts['installed'])
        self.change_source(value, 'installationProfile', lambda p: p.update(frontendDigest='0' * 64))
        self.reject(value)

    def test_critical_source_pins_remain_owned_by_profiles(self):
        for key, field in [('releaseProfile', 'launcherSha256'),
                           ('releaseProfile', 'controllerIntentsSha256'),
                           ('installationProfile', 'installationToolSha256'),
                           ('installationProfile', 'controllerReleaseSourceSha256')]:
            value = copy.deepcopy(self.contracts['installed'])
            self.change_source(value, key, lambda p: p.update({field: '0' * 64}))
            self.reject(value)
            shutil.copyfile(ROOT / value['sources'][key]['path'], self.root / value['sources'][key]['path'])

    def test_source_hash_missing_tamper_and_wrong_path(self):
        for profile, base in self.contracts.items():
            for key in base['sources']:
                value = copy.deepcopy(base)
                value['sources'][key]['sha256'] = '0' * 64
                self.reject(value, profile)
            value = copy.deepcopy(base)
            value['sources']['runtimeManifest']['path'] = '../outside'
            self.reject(value, profile)
        path = self.root / 'runtime-manifest.json'
        path.write_text(path.read_text() + ' ')
        self.reject(self.contracts['development'], 'development')
        path.unlink()
        self.reject(self.contracts['development'], 'development')

    def test_explicit_selection_profile_mismatch_and_no_dev_installed_anchor(self):
        for args in ([], ['--profile', 'unsupported']):
            self.assertEqual(self.cli(args).returncode, 2)
        self.reject(self.contracts['installed'], 'development')
        value = copy.deepcopy(self.contracts['development'])
        value['launchProfile'] = 'packaged-desktop'
        self.reject(value, 'development')
        value = copy.deepcopy(self.contracts['development'])
        value['anchors'] = self.contracts['installed']['anchors']
        self.reject(value, 'development')

    def test_source_override_cannot_report_roles_from_a_different_helper(self):
        value = copy.deepcopy(self.contracts['development'])
        path = self.root / value['sources']['launchProfiles']['path']
        path.write_text(path.read_text().replace('(8787, 8080)', '(9876, 9090)'))
        value['sources']['launchProfiles']['sha256'] = hashlib.sha256(path.read_bytes()).hexdigest()
        self.reject(value, 'development')

    def test_optional_fields_do_not_require_optional_resources(self):
        for profile, base in self.contracts.items():
            value = copy.deepcopy(base)
            value.pop('optionalResources')
            value['notes'] = 'Optional note'
            result = self.run_contract(value, profile)
            self.assertEqual(result.returncode, 0, result.stderr)
            value['optionalResources'] = ['models', 'mlx-runtime']
            result = self.run_contract(value, profile)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)['optionalResources'],
                             {'models': 'NOT_APPLICABLE', 'mlx-runtime': 'NOT_APPLICABLE'})
            for optional in (None, ['unknown'], ['models', 'models'], 'models'):
                self.reject({**value, 'optionalResources': optional}, profile)
            self.reject({**value, 'notes': 1}, profile)

    def test_no_writes_import_cache_or_external_file_reads(self):
        def snapshot(root):
            return {str(p.relative_to(root)): (p.stat().st_ino, p.stat().st_mtime_ns,
                    p.stat().st_mode, p.read_bytes() if p.is_file() else None)
                    for p in [root, *root.rglob('*')]}
        # The test writes its inputs before starting the read-only consumer.
        path = self.root / 'contract.json'
        path.write_text(json.dumps(self.contracts['installed']))
        before = snapshot(self.root)
        script_before = snapshot(ROOT / 'scripts')
        # A child audit hook refuses every write and every read outside the
        # fixture/checkout/stdlib. It catches installed/HOME/Downloads probes.
        code = """import os,runpy,sys
from pathlib import Path
allowed = [Path(p).resolve() for p in sys.argv[1:4]]
def audit(event,args):
    if event == 'open':
        name,mode,flags = args
        if isinstance(name,(str,bytes,os.PathLike)):
            p = Path(os.fsdecode(name)).resolve()
            if not any(p == root or root in p.parents for root in allowed):
                raise AssertionError('external read: ' + str(p))
        if (mode and any(c in mode for c in 'wax+')) or flags & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC):
            raise AssertionError('write attempted')
    if event in ('os.mkdir','os.chmod','os.remove','os.rename','os.rmdir','subprocess.Popen','socket.connect','socket.bind'):
        raise AssertionError('side effect: ' + event)
sys.addaudithook(audit)
sys.path.insert(0,sys.argv[4])
sys.argv = [sys.argv[5],*sys.argv[6:]]
runpy.run_path(sys.argv[0],run_name='__main__')
"""
        for profile in ('installed', 'development'):
            path.write_text(json.dumps(self.contracts[profile]))
            before = snapshot(self.root)
            result = subprocess.run([sys.executable, '-E', '-s', '-B', '-c', code,
                                     str(self.root), str(ROOT / 'scripts'), sys.base_prefix,
                                     str(ROOT / 'scripts'), str(SCRIPT), '--profile', profile,
                                     '--contract', str(path), '--source-root', str(self.root)],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(snapshot(self.root), before)
        self.assertEqual(snapshot(ROOT / 'scripts'), script_before)
        self.assertFalse(list(self.root.rglob('__pycache__')))


if __name__ == '__main__':
    unittest.main()
