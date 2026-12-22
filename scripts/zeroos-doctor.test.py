"""OFF inventory qualification using synthetic homes and synthetic proof anchors only."""
import copy
import fcntl
import hashlib
import importlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from rollback_kit import inventory, inventory_digest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/zeroos_doctor.py'
RELEASE = 'zeroos-run56-20261010'


class DoctorTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(SCRIPT.is_file(), 'Doctor entry point is missing')
        self.doctor = importlib.import_module('zeroos_doctor')
        self.temp = tempfile.TemporaryDirectory(prefix='zeroos-doctor-', dir='/private/tmp')
        self.addCleanup(self.temp.cleanup)
        self.area = Path(self.temp.name)
        self.home = self.area / 'home'
        self.releases = self.home / 'Library/Application Support/zeroOS/releases'
        self.runtime = self.releases / RELEASE
        for name in ('.zeroos-runtime', 'scripts/release-profiles', 'assets', 'server', 'lib'):
            (self.runtime / name).mkdir(parents=True, exist_ok=True)
        (self.runtime / '.zeroos-runtime/observer').write_bytes(b'sealed observer')
        (self.runtime / 'assets/content').write_bytes(b'accepted fixture content')
        (self.runtime / 'lib/current').symlink_to('../assets', target_is_directory=True)
        profile_path = 'scripts/release-profiles/' + RELEASE + '.json'
        shutil.copyfile(ROOT / profile_path, self.runtime / profile_path)
        backend = dict(schema=1, releaseID=RELEASE, pythonVersion='3.9.6',
                       pythonSha256='1' * 64, launcherSha256='2' * 64)
        (self.runtime / 'backend-release.json').write_text(json.dumps(backend))
        # These names would fail if Python imported anything from the runtime.
        (self.runtime / 'scripts/native_installation.py').write_text("raise AssertionError('installed module imported')\n")
        (self.runtime / 'scripts/zeroos_doctor.py').write_text("raise AssertionError('installed Doctor imported')\n")
        self.proof = self.releases / (RELEASE + '.inventory.json')
        self.contract = json.loads((ROOT / 'scripts/environment-contracts/installed-run56-v1.json').read_text())
        self.seal_fixture()
        self.canonical = self.home / 'ZeroOS'
        self.canonical.mkdir()
        (self.canonical / 'private-sentinel').write_bytes(b'must never read')
        (self.home / '.zeroos').mkdir()
        (self.home / '.zeroos/config.json').write_text('must never read')
        self.sibling = self.releases / 'older-release'
        self.sibling.mkdir()
        (self.sibling / 'sentinel').write_text('must never search')

    def seal_fixture(self):
        rows = inventory(self.runtime)
        value = dict(schema=1, files=rows, digest=inventory_digest(rows))
        self.proof.write_text(json.dumps(value, sort_keys=True, indent=2) + '\n')
        self.contract['anchors']['runtimeInventorySha256'] = hashlib.sha256(self.proof.read_bytes()).hexdigest()

    def inspect(self):
        return self.doctor.inspect_inventory('installed', home=self.home, contract=self.contract)

    def expect(self, status, code):
        result = self.inspect()
        self.assertEqual(result['status'], status, result)
        self.assertEqual(result['code'], code, result)
        self.assertEqual(result['scope'], 'installed-inventory-only')
        self.assertNotIn('ready', result)
        return result

    def test_valid_anchored_inventory_and_internal_links(self):
        result = self.expect('PASS', 'INVENTORY_VERIFIED')
        self.assertEqual(result['releaseID'], RELEASE)
        self.assertEqual(result['runtimeInventorySha256'], self.contract['anchors']['runtimeInventorySha256'])
        self.assertGreater(result['inventoryEntries'], 0)
        self.assertEqual(result['operationalExtras'], {'.zeroos-runtime': 0, 'server/__pycache__': 0})

    def test_missing_proof(self):
        self.proof.unlink()
        self.expect('FAIL', 'PROOF_MISSING')

    def test_tampered_proof_is_rejected_before_runtime_reads(self):
        self.proof.write_bytes(self.proof.read_bytes() + b' ')
        with mock.patch.object(self.doctor.native_installation, 'immutable_runtime', side_effect=AssertionError('runtime checked')):
            self.expect('FAIL', 'PROOF_FINGERPRINT_MISMATCH')

    def test_fingerprint_mismatch(self):
        self.contract['anchors']['runtimeInventorySha256'] = '0' * 64
        self.expect('FAIL', 'PROOF_FINGERPRINT_MISMATCH')

    def test_invalid_contract_or_unaccepted_release_stops_before_home_resolution(self):
        self.contract['releaseID'] = 'older-release'
        self.expect('FAIL', 'CONTRACT_INVALID')

    def test_changed_runtime_bytes(self):
        (self.runtime / 'assets/content').write_bytes(b'changed')
        self.expect('FAIL', 'IMMUTABLE_RUNTIME_MISMATCH')

    def test_changed_mode_and_missing_runtime_entry(self):
        path = self.runtime / 'assets/content'
        mode = path.stat().st_mode & 0o7777
        path.chmod(mode ^ 0o100)
        self.expect('FAIL', 'IMMUTABLE_RUNTIME_MISMATCH')
        path.chmod(mode)
        path.unlink()
        self.expect('FAIL', 'RUNTIME_ENTRY_MISSING')

    def test_permitted_operational_extras_are_counted_not_read(self):
        (self.runtime / '.zeroos-runtime/attempt').mkdir()
        (self.runtime / '.zeroos-runtime/attempt/api.log').write_text('opaque private log')
        (self.runtime / '.zeroos-runtime/launcher.lock').write_text('opaque lock')
        (self.runtime / 'server/__pycache__').mkdir()
        (self.runtime / 'server/__pycache__/worker.pyc').write_bytes(b'opaque cache')
        result = self.expect('PASS', 'INVENTORY_VERIFIED')
        self.assertEqual(result['operationalExtras'], {'.zeroos-runtime': 3, 'server/__pycache__': 2})

    def test_unexpected_files_and_scripts_cache_fail(self):
        for name in ('unexpected.txt', 'scripts/__pycache__/poison.pyc'):
            path = self.runtime / name
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(b'unexpected')
            self.expect('FAIL', 'UNEXPECTED_RUNTIME_CONTENT')
            path.unlink()
            if name.startswith('scripts/__pycache__/'):
                path.parent.rmdir()

    def test_incorrect_backend_and_runtime_release_profile_identity(self):
        backend_path = self.runtime / 'backend-release.json'
        original = backend_path.read_bytes()
        backend = json.loads(original)
        backend['releaseID'] = 'older-release'
        backend_path.write_text(json.dumps(backend))
        self.seal_fixture()
        self.expect('FAIL', 'RELEASE_ID_MISMATCH')
        backend_path.write_bytes(original)
        path = self.runtime / ('scripts/release-profiles/' + RELEASE + '.json')
        profile = json.loads(path.read_text())
        profile['releaseID'] = 'older-release'
        path.write_text(json.dumps(profile))
        self.seal_fixture()
        self.expect('FAIL', 'RELEASE_ID_MISMATCH')

    def test_missing_runtime_never_falls_back_to_sibling(self):
        self.runtime.rename(self.area / 'moved-runtime')
        self.expect('FAIL', 'RUNTIME_MISSING')

    def test_symlinked_home_ancestors_runtime_and_proof_fail(self):
        for path in (self.home, self.home / 'Library/Application Support', self.runtime, self.proof):
            target = path.with_name(path.name + '-saved')
            path.rename(target)
            path.symlink_to(target, target_is_directory=target.is_dir())
            self.expect('FAIL', 'PATH_SYMLINK')
            path.unlink()
            target.rename(path)

    def test_runtime_and_operational_link_escapes_fail_without_external_reads(self):
        for path in (self.runtime / 'assets/content', self.runtime / '.zeroos-runtime/private-link'):
            original = path.read_bytes() if path.exists() else None
            if path.exists():
                path.unlink()
            path.symlink_to(self.canonical / 'private-sentinel')
            self.expect('FAIL', 'SYMLINK_ESCAPE')
            path.unlink()
            if original is not None:
                path.write_bytes(original)
        (self.runtime / '.zeroos-runtime/relative-link').symlink_to('../../../../../../ZeroOS/private-sentinel')
        self.expect('FAIL', 'SYMLINK_ESCAPE')

    def test_unreadable_observation_is_unknown_not_pass(self):
        with mock.patch.object(self.doctor.native_installation, 'immutable_runtime', side_effect=PermissionError('fixture denial')):
            self.expect('UNKNOWN', 'INVENTORY_UNREADABLE')

    def test_proof_changes_during_observation_is_unknown(self):
        original = self.doctor.native_installation.immutable_runtime
        def changed(root, proof):
            original(root, proof)
            proof.write_bytes(proof.read_bytes() + b' ')
        with mock.patch.object(self.doctor.native_installation, 'immutable_runtime', side_effect=changed):
            self.expect('UNKNOWN', 'INVENTORY_CHANGED_DURING_CHECK')

    def test_anchored_malformed_proof_is_a_stable_failure(self):
        for value in ([], {'schema': 1}, {'schema': 1, 'files': [], 'digest': '0' * 64}):
            self.proof.write_text(json.dumps(value))
            self.contract['anchors']['runtimeInventorySha256'] = hashlib.sha256(self.proof.read_bytes()).hexdigest()
            self.expect('FAIL', 'PROOF_INVALID')

    def test_explicit_installed_cli_only_and_exit_mapping(self):
        for args in ([], ['--profile', 'development'], ['--profile', 'installed', '--home', str(self.home)]):
            result = subprocess.run([sys.executable, '-E', '-s', '-B', str(SCRIPT), *args], text=True, capture_output=True)
            self.assertEqual(result.returncode, 2)
        for status, code in [('PASS', 0), ('FAIL', 1), ('UNKNOWN', 3)]:
            self.assertEqual(self.doctor.exit_code({'status': status}), code)

    def test_audited_cli_has_no_writes_cache_locks_network_private_reads_or_runtime_imports(self):
        (self.runtime / '.zeroos-runtime/launcher.lock').write_text('opaque lock')
        (self.runtime / '.zeroos-runtime/api.log').write_text('opaque log')
        path = self.area / 'fixture-contract.json'
        path.write_text(json.dumps(self.contract))
        def snapshot(root):
            result = {}
            for p in [root, *root.rglob('*')]:
                st = p.lstat()
                result[str(p.relative_to(root))] = (st.st_ino, st.st_mtime_ns, st.st_mode,
                    os.readlink(p) if p.is_symlink() else p.read_bytes() if p.is_file() else None)
            return result
        before = snapshot(self.area)
        checkout_before = snapshot(ROOT / 'scripts')
        code = r'''import os,sys,runpy,json,pwd,fcntl
from pathlib import Path
from types import SimpleNamespace
scripts,area,home,runtime,proof,contract = map(Path,sys.argv[1:7])
sys.path.insert(0,str(scripts))
allowed = (scripts.parent,Path(sys.base_prefix),area)
forbidden = (home/'ZeroOS',home/'.zeroos',proof.parent/'older-release')
def audit(event,args):
    if event == 'open':
        name,mode,flags = args
        if (mode and any(c in mode for c in 'wax+')) or flags & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC):
            raise AssertionError('write attempted')
        if isinstance(name,(str,bytes,os.PathLike)):
            p = Path(os.path.abspath(os.fsdecode(name))).resolve()
            if not any(p == a or a in p.parents for a in allowed):
                raise AssertionError('external read: '+str(p))
            if any(p == a or a in p.parents for a in forbidden):
                raise AssertionError('private/sibling read: '+str(p))
            if runtime/'.zeroos-runtime' in p.parents and p.name != 'observer':
                raise AssertionError('operational content read: '+str(p))
    if event in ('os.scandir','os.listdir'):
        p = Path(args[0])
        if any(p == a or a in p.parents for a in forbidden):
            raise AssertionError('private/sibling traversal')
    if event.startswith('socket.') or event in ('subprocess.Popen','fcntl.flock','fcntl.lockf','os.mkdir','os.chmod','os.remove','os.rename','os.rmdir','os.link','os.symlink','os.truncate'):
        raise AssertionError('side effect: '+event)
sys.addaudithook(audit)
import environment_contract
fixture = json.loads(contract.read_text())
original_read = environment_contract.read_json
def read(path):
    if Path(path) == scripts/'environment-contracts/installed-run56-v1.json':
        return fixture
    return original_read(path)
environment_contract.read_json = read
pwd.getpwuid = lambda uid: SimpleNamespace(pw_dir=str(home))
sys.argv = [str(scripts/'zeroos_doctor.py'),'--profile','installed']
try:
    runpy.run_path(sys.argv[0],run_name='__main__')
except SystemExit as e:
    if e.code: raise
for name,module in sys.modules.items():
    location = getattr(module,'__file__',None)
    if location and (runtime == Path(location) or runtime in Path(location).parents):
        raise AssertionError('installed import: '+name)
'''
        lock = self.runtime / '.zeroos-runtime/launcher.lock'
        with lock.open('rb') as fd:
            # A held real synthetic flock must neither block nor change results.
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = subprocess.run([sys.executable, '-E', '-s', '-B', '-c', code,
                                     str(ROOT / 'scripts'), str(self.area), str(self.home),
                                     str(self.runtime), str(self.proof), str(path)],
                                    cwd=self.runtime / 'scripts', text=True, capture_output=True,
                                    timeout=10, env={**os.environ, 'HOME': str(self.home),
                                    'PYTHONPATH': str(self.runtime / 'scripts')})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)['status'], 'PASS')
        self.assertEqual(snapshot(self.area), before)
        self.assertEqual(snapshot(ROOT / 'scripts'), checkout_before)
        self.assertFalse(list(self.area.rglob('__pycache__')))
        # Exercise an escape under the same strict read/write audit, too.
        asset = self.runtime / 'assets/content'
        asset.unlink()
        asset.symlink_to(self.canonical / 'private-sentinel')
        before = snapshot(self.area)
        result = subprocess.run([sys.executable, '-E', '-s', '-B', '-c', code,
                                 str(ROOT / 'scripts'), str(self.area), str(self.home),
                                 str(self.runtime), str(self.proof), str(path)],
                                cwd=self.runtime / 'scripts', text=True, capture_output=True,
                                timeout=10, env={**os.environ, 'HOME': str(self.home),
                                'PYTHONPATH': str(self.runtime / 'scripts')})
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(json.loads(result.stdout)['code'], 'SYMLINK_ESCAPE')
        self.assertEqual(snapshot(self.area), before)
        self.assertEqual(snapshot(ROOT / 'scripts'), checkout_before)


if __name__ == '__main__':
    unittest.main()
