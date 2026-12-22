"""Source-only System Map drift and synthetic presentation qualification."""
import copy
import importlib
import io
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
MAP = ROOT / 'docs/infrastructure/system-map-v1.json'


def authority_dependencies(root):
    """Conservative static dependency check; source only, never import authority code."""
    found = []
    for directory in ('server', 'native', 'scripts'):
        for path in (root / directory).rglob('*'):
            if (not path.is_file() or path.suffix not in ('.ts', '.tsx', '.js', '.mjs', '.cjs', '.py', '.swift', '.sh')
                    or 'test' in path.name.lower() or path.name in ('zeroos_doctor.py', 'system_map.py')):
                continue
            if re.search(r'\bsystem_map\b|system-map-v1\.json', path.read_text(encoding='utf-8')):
                found.append(path.relative_to(root).as_posix())
    return found


class MapTests(unittest.TestCase):
    def setUp(self):
        self.module = importlib.import_module('system_map')
        self.value = json.loads(MAP.read_text())

    def test_source_map_and_all_required_components(self):
        value, expected = self.module.validate_map(self.value, 'installed', ROOT)
        ids = {row['id'] for row in value['components']}
        self.assertEqual(ids, {'controller', 'launcher', 'supervisor-api', 'frontend', 'zer0-viewer',
            'permission-engine', 'agent-runtime', 'coding', 'model-runtime', 'canonical-data',
            'lifecycle-history', 'launch-history', 'installed-runtime', 'doctor'})
        self.assertEqual(expected['roles'], ['api', 'ui'])
        self.assertEqual(expected['ports'], [8787, 8080])
        result = self.module.inspect_map('installed')
        self.assertEqual(result['sourceValidation']['status'], 'PASS')
        self.assertTrue(all(c['status'] == 'NOT_OBSERVED' for c in result['components']))
        self.assertEqual(result['observation'], None)

    def test_source_hash_and_path_drift_fail(self):
        for change in ('hash', 'path'):
            value = copy.deepcopy(self.value)
            if change == 'hash':
                value['sources']['server/index.ts'] = '0' * 64
            else:
                value['sources']['server/missing-map-source.ts'] = '0' * 64
            with self.assertRaises((ValueError, OSError)):
                self.module.validate_map(value, 'installed', ROOT)

    def test_component_and_relationship_identity_drift_fail(self):
        for change in ('duplicate', 'dangling', 'kind', 'evidence', 'owner', 'contract', 'role', 'port'):
            value = copy.deepcopy(self.value)
            if change == 'duplicate':
                value['components'][1]['id'] = value['components'][0]['id']
            elif change == 'dangling':
                value['relationships'][0]['to'] = 'missing-component'
            elif change == 'kind':
                value['relationships'][0]['relation'] = 'grants_permission'
            elif change == 'evidence':
                value['relationships'][0]['evidence']['contains'] = 'nonexistent source evidence'
            elif change == 'owner':
                value['components'][0]['owner'] = 'not-a-source'
            elif change == 'contract':
                value['environmentContract'] = 'scripts/environment-contracts/development-v1.json'
            else:
                component = next(c for c in value['components'] if c['id'] == 'supervisor-api')
                if change == 'role':
                    component['launch']['role'] = 'ui'
                else:
                    component['launch']['port'] = 9999
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.module.validate_map(value, 'installed', ROOT)

    def test_actual_port_owner_drift_fails_even_if_snapshot_hash_is_updated(self):
        import hashlib
        with tempfile.TemporaryDirectory(prefix='zeroos-map-source-', dir='/private/tmp') as area:
            root = Path(area)
            paths = set(self.value['sources']) | {'scripts/environment-contracts/installed-run56-v1.json'}
            contract = json.loads((ROOT / 'scripts/environment-contracts/installed-run56-v1.json').read_text())
            paths.update(ref['path'] for ref in contract['sources'].values())
            for relative in paths:
                path = root / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / relative, path)
            for relative, old, new in (('server/index.ts', 'ZEROOS_API_PORT ?? 8787', 'ZEROOS_API_PORT ?? 9999'),
                                        ('native/zer0/FrontendServer.swift', 'bindLoopback(port: 8080)', 'bindLoopback(port: 9999)')):
                value = copy.deepcopy(self.value)
                path = root / relative
                original = path.read_text()
                self.assertIn(old, original)
                path.write_text(original.replace(old, new))
                value['sources'][relative] = hashlib.sha256(path.read_bytes()).hexdigest()
                with self.assertRaises(ValueError):
                    self.module.validate_map(value, 'installed', root)
                path.write_text(original)

    def test_no_runtime_authority_dependency_and_deliberate_import_is_detected(self):
        self.assertEqual(authority_dependencies(ROOT), [])
        with tempfile.TemporaryDirectory(prefix='zeroos-map-import-', dir='/private/tmp') as area:
            root = Path(area)
            (root / 'server').mkdir()
            (root / 'server/authority.ts').write_text("import map from '../docs/infrastructure/system-map-v1.json';\n")
            self.assertEqual(authority_dependencies(root), ['server/authority.ts'])

    def test_ready_projection_is_scoped_and_never_propagates_health(self):
        observation = dict(mode='ready-observation', scope='ready-observation-only', status='UNKNOWN',
            code='READY_OBSERVATION_UNKNOWN', checks={
                'api': dict(scope='supervisor-health-observation', status='UNKNOWN', code='PROCESS_UNATTRIBUTABLE'),
                'frontend': dict(scope='frontend-identity-observation', status='PASS', code='FRONTEND_IDENTITY_OBSERVED')})
        import doctor_ready
        with mock.patch.object(doctor_ready, 'inspect_ready', return_value=observation) as inspector:
            result = self.module.inspect_map('installed', observation_mode='ready')
        inspector.assert_called_once_with('installed')
        components = {c['id']: c for c in result['components']}
        self.assertEqual(components['supervisor-api']['status'], 'UNKNOWN')
        self.assertEqual(components['frontend']['status'], 'PASS')
        for key in ('model-runtime', 'coding', 'permission-engine', 'launcher', 'zer0-viewer', 'canonical-data'):
            self.assertEqual(components[key]['status'], 'NOT_OBSERVED')
        self.assertEqual(result['status'], 'UNKNOWN')
        self.assertNotIn('observedLifecycle', self.module.render_map(result))

    def test_environment_projection_reuses_result_once_and_preserves_fail(self):
        observation = dict(mode='off-environment', scope='off-environment-and-inventory', status='FAIL',
            code='ENVIRONMENT_CHECK_FAILED', checks={
                'controller': dict(scope='installed-controller-identity', status='FAIL', code='SIGNATURE_VERIFICATION_FAILED'),
                'viewer': dict(scope='installed-viewer-identity', status='PASS', code='APPLICATION_VERIFIED'),
                'inventory': dict(scope='installed-inventory-only', status='UNKNOWN', code='INVENTORY_UNREADABLE')})
        import doctor_environment
        with mock.patch.object(doctor_environment, 'inspect_environment', return_value=observation) as inspector:
            result = self.module.inspect_map('installed', observation_mode='environment', include_inventory=True)
        inspector.assert_called_once_with('installed', include_inventory=True)
        components = {c['id']: c for c in result['components']}
        self.assertEqual(components['controller']['status'], 'FAIL')
        self.assertEqual(components['zer0-viewer']['status'], 'PASS')
        self.assertEqual(components['installed-runtime']['status'], 'UNKNOWN')
        self.assertEqual(components['supervisor-api']['status'], 'NOT_OBSERVED')
        self.assertEqual(result['status'], 'FAIL')

    def test_scope_mismatch_and_unsupported_overlay_cannot_pass(self):
        import doctor_ready
        observation = dict(mode='ready-observation', status='PASS', code='READY_OBSERVATION_VERIFIED', checks={
            'api': dict(scope='wrong-scope', status='PASS', code='HEALTH_OBSERVED')})
        with mock.patch.object(doctor_ready, 'inspect_ready', return_value=observation):
            result = self.module.inspect_map('installed', observation_mode='ready')
        self.assertEqual(result['status'], 'UNKNOWN')
        self.assertEqual(next(c for c in result['components'] if c['id'] == 'supervisor-api')['status'], 'UNKNOWN')
        self.assertEqual(self.module.inspect_map('installed', observation_mode='history')['status'], 'FAIL')

    def test_invalid_map_stops_before_any_observation(self):
        import doctor_ready
        value = copy.deepcopy(self.value)
        value['schema'] = 99
        with mock.patch.object(self.module, 'read_map', return_value=value), \
             mock.patch.object(doctor_ready, 'inspect_ready', side_effect=AssertionError('unapproved observation')):
            result = self.module.inspect_map('installed', observation_mode='ready')
        self.assertEqual(result['sourceValidation']['status'], 'FAIL')
        self.assertEqual(result['observation'], None)

    def test_default_cli_has_no_operational_access_or_side_effects(self):
        code = r'''import os,sys,runpy,pwd
from pathlib import Path
root=Path(sys.argv[1]);sys.path.insert(0,str(root/'scripts'))
pwd.getpwuid=lambda uid:(_ for _ in ()).throw(AssertionError('account probe'))
def audit(event,args):
    if event=='open':
        name,mode,flags=args
        if (mode and any(c in mode for c in 'wax+')) or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC):raise AssertionError('write')
        if isinstance(name,(str,bytes,os.PathLike)):
            p=Path(os.fsdecode(name)).resolve()
            if not any(p==a or a in p.parents for a in (root,Path(sys.base_prefix))):raise AssertionError('unapproved read')
    if event.startswith(('socket.','subprocess.')) or event in ('ctypes.dlopen','fcntl.flock','fcntl.lockf','os.mkdir','os.chmod','os.remove','os.rename','os.rmdir','os.link','os.symlink','os.truncate','os.system'):
        raise AssertionError('side effect '+event)
sys.addaudithook(audit)
sys.argv=[str(root/'scripts/zeroos_doctor.py'),'--profile','installed','--map']
runpy.run_path(sys.argv[0],run_name='__main__')
'''
        result = subprocess.run([sys.executable, '-E', '-s', '-B', '-c', code, str(ROOT)],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Observation: NOT_OBSERVED', result.stdout)
        self.assertIn('Source verification: PASS', result.stdout)
        self.assertIn('api=8787', result.stdout)
        self.assertIn('ui=8080', result.stdout)
        self.assertIn('permission-engine', result.stdout)
        self.assertIn('--calls-->', result.stdout)

    def test_cli_explicit_profile_and_history_overlay_limit(self):
        import zeroos_doctor
        for argv in (['--map'], ['--profile', 'installed', '--map', '--history'],
                     ['--profile', 'installed', '--map', '--include-inventory']):
            with mock.patch.object(sys, 'argv', ['doctor', *argv]), mock.patch('sys.stderr', io.StringIO()):
                with self.assertRaises(SystemExit) as caught:
                    zeroos_doctor.main()
            self.assertEqual(caught.exception.code, 2)

    def test_cli_overlay_dispatch_preserves_existing_result_exit_and_safe_details(self):
        import doctor_ready
        import doctor_environment
        import zeroos_doctor
        cases = [(['--ready'], doctor_ready, 'inspect_ready',
                  dict(mode='ready-observation', status='FAIL', code='READY_OBSERVATION_FAILED',
                       checks={'api': dict(scope='supervisor-health-observation', status='FAIL',
                           code='PORT_HELD_BY_FOREIGN_PROCESS', privateDetail='PRIVATE_MAP_SENTINEL')}), 1),
                 (['--environment', '--include-inventory'], doctor_environment, 'inspect_environment',
                  dict(mode='off-environment', status='UNKNOWN', code='ENVIRONMENT_CHECK_UNKNOWN',
                       checks={'inventory': dict(scope='installed-inventory-only', status='UNKNOWN',
                           code='INVENTORY_UNREADABLE', privateDetail='PRIVATE_MAP_SENTINEL')}), 3)]
        for args, module, function, observation, wanted_exit in cases:
            output = io.StringIO()
            with mock.patch.object(sys, 'argv', ['doctor', '--profile', 'installed', '--map', *args]), \
                 mock.patch.object(module, function, return_value=observation) as inspector, \
                 mock.patch('sys.stdout', output):
                self.assertEqual(zeroos_doctor.main(), wanted_exit)
            inspector.assert_called_once_with('installed', **({'include_inventory': True} if function == 'inspect_environment' else {}))
            self.assertNotIn('PRIVATE_MAP_SENTINEL', output.getvalue())
            self.assertIn('permission-engine (Permission Engine): NOT_OBSERVED', output.getvalue())


class MapRedTest(unittest.TestCase):
    def test_cli_declared_map_exists_without_observations(self):
        result = subprocess.run([sys.executable, '-E', '-s', '-B', str(ROOT / 'scripts/zeroos_doctor.py'),
                                 '--profile', 'installed', '--map'], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Observation: NOT_OBSERVED', result.stdout)


if __name__ == '__main__':
    unittest.main()
