"""History qualification: real producers in disposable roots, never Owner history."""
import copy
import importlib
import io
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from raw_log_retention import RawLogRetention

ROOT = Path(__file__).resolve().parents[1]
RELEASE = 'zeroos-run56-20261010'


def snapshot(root):
    return {str(p.relative_to(root)): (p.lstat().st_ino, p.lstat().st_mtime_ns, p.lstat().st_mode,
            os.readlink(p) if p.is_symlink() else p.read_bytes() if p.is_file() else None)
            for p in [root, *root.rglob('*')]}


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='zeroos-history-test-', dir='/private/tmp')
        self.addCleanup(self.temp.cleanup)
        self.area = Path(self.temp.name)
        self.home = self.area / 'home'
        self.home.mkdir()
        self.runtime = self.home / 'Library/Application Support/zeroOS/releases' / RELEASE
        self.runtime.mkdir(parents=True)
        self.attempt_root = self.runtime / '.zeroos-runtime/raw-launch-attempts'
        env = {**os.environ, 'HOME': str(self.home), 'TMPDIR': str(self.area), 'TSX_DISABLE_CACHE': '1'}
        generated = subprocess.run(['node', '--import', 'tsx', 'scripts/doctor-history-fixtures.ts', str(self.home)],
                                   cwd=ROOT, env=env, capture_output=True, text=True, timeout=20)
        self.assertEqual(generated.returncode, 0, generated.stderr)
        self.state = self.home / '.zeroos'
        retention = RawLogRetention(self.runtime / '.zeroos-runtime', now_ns=lambda: 1791626400000000000,
                                    token_factory=lambda: 'PRIVATE_HISTORY_SENTINEL')
        attempt = retention.begin('packaged-desktop')
        for role in ('api', 'ui'):
            attempt.start_collector(role, io.BytesIO(b'PRIVATE_HISTORY_SENTINEL'))
        attempt.settle('success')
        self.metadata = attempt.directory / 'attempt.json'
        self.contract = json.loads((ROOT / 'scripts/environment-contracts/installed-run56-v1.json').read_text())

    def inspect(self, **options):
        history = importlib.import_module('doctor_history')
        return history.inspect_history('installed', home=self.home, **options)

    def check(self, key, status=None, code=None):
        result = self.inspect()
        item = result['checks'][key]
        if status:
            self.assertEqual(item['status'], status, result)
        if code:
            self.assertEqual(item['code'], code, result)
        return item

    def test_history_cli_is_explicit_and_read_only(self):
        (self.home / 'ZeroOS').mkdir()
        (self.home / 'ZeroOS/sentinel').write_text('PRIVATE_HISTORY_SENTINEL')
        (self.state / 'config.json').write_text('PRIVATE_HISTORY_SENTINEL')
        sibling = self.runtime.with_name('sibling-release')
        sibling.mkdir()
        (sibling / 'sentinel').write_text('PRIVATE_HISTORY_SENTINEL')
        (self.runtime / '.zeroos-runtime/launcher.lock').write_text('PRIVATE_HISTORY_SENTINEL')
        before, source_before = snapshot(self.area), snapshot(ROOT / 'scripts')
        code = r'''import os,sys,runpy,pwd
from pathlib import Path
from types import SimpleNamespace
scripts,home=map(Path,sys.argv[1:])
sys.path.insert(0,str(scripts))
pwd.getpwuid=lambda uid:SimpleNamespace(pw_dir=str(home))
release=home/'Library/Application Support/zeroOS/releases/zeroos-run56-20261010'
allowed=(scripts.parent,Path(sys.base_prefix))
files={home/'.zeroos'/name for name in ('last-session.json','lifecycle-audit.log','recovery.log')}
for p in (release/'.zeroos-runtime/raw-launch-attempts').iterdir():
    if p.name.startswith('attempt-'): files.add(p/'attempt.json')
directories={p for file in files for p in file.parents}
handles={}
real_open,real_dup,real_close,real_scan=os.open,os.dup,os.close,os.scandir
def opened(name,flags,mode=0o777,*,dir_fd=None):
    p=Path(name) if dir_fd is None else handles[dir_fd]/name
    if p not in (directories if flags&os.O_DIRECTORY else files):
        raise AssertionError('unselected history path')
    fd=real_open(name,flags,mode,dir_fd=dir_fd);handles[fd]=p;return fd
def duplicated(fd):
    duplicate=real_dup(fd);handles[duplicate]=handles[fd];return duplicate
def closed(fd):
    handles.pop(fd,None);return real_close(fd)
def scanned(fd):
    if handles[fd]!=release/'.zeroos-runtime/raw-launch-attempts':
        raise AssertionError('unselected directory traversal')
    return real_scan(fd)
os.open,os.dup,os.close,os.scandir=opened,duplicated,closed,scanned
def audit(event,args):
    if event=='open':
        name,mode,flags=args
        if (mode and any(c in mode for c in 'wax+')) or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC):
            raise AssertionError('write attempted')
        if isinstance(name,(str,bytes,os.PathLike)):
            p=Path(os.fsdecode(name))
            # Descriptor-relative names must be exact metadata basenames/components.
            if p.is_absolute():
                if not any(p==a or a in p.parents for a in allowed) and p not in files and not p.is_dir():
                    raise AssertionError('private read')
            elif str(p) not in ('last-session.json','lifecycle-audit.log','recovery.log','attempt.json') and not flags&os.O_DIRECTORY:
                raise AssertionError('private relative read')
    if event.startswith(('socket.','subprocess.')) or event in ('ctypes.dlopen','fcntl.flock','fcntl.lockf','os.mkdir','os.chmod',
        'os.remove','os.rename','os.rmdir','os.link','os.symlink','os.truncate','os.kill','os.system'):
        raise AssertionError('side effect '+event)
sys.addaudithook(audit)
sys.argv=[str(scripts/'zeroos_doctor.py'),'--profile','installed','--history']
runpy.run_path(sys.argv[0],run_name='__main__')
'''
        result = subprocess.run([sys.executable, '-E', '-s', '-B', '-c', code, str(ROOT / 'scripts'), str(self.home)],
            capture_output=True, text=True, timeout=10, env={**os.environ, 'HOME': str(self.home)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['scope'], 'existing-operational-history-only')
        self.assertNotIn('PRIVATE_HISTORY_SENTINEL', result.stdout)
        self.assertEqual(snapshot(self.area), before)
        self.assertEqual(snapshot(ROOT / 'scripts'), source_before)
        self.assertFalse(list(self.area.rglob('__pycache__')))

    def test_real_producer_formats_and_privacy_allowlist(self):
        result = self.inspect()
        self.assertEqual(result['status'], 'PASS', result)
        self.assertEqual(result['checks']['session']['marker'], {'schemaVersion': 1, 'state': 'running'})
        attempt = result['checks']['attempts']['attempts'][0]
        self.assertEqual((attempt['state'], attempt['outcome'], attempt['profile'], attempt['rolesStartedCount']),
                         ('settled', 'success', 'packaged-desktop', 2))
        events = result['checks']['audit']['events']
        self.assertEqual({e['kind'] for e in events}, {'model_control', 'image_inference_failure',
                                                    'backup_operation', 'temporary_restore_operation'})
        self.assertEqual(len(events), 19)
        self.assertEqual(result['checks']['recovery']['readyCount'], 1)
        self.assertEqual(result['checks']['recovery']['cleanOffCount'], 1)
        self.assertEqual(result['checks']['recovery']['unclassifiedLines'], 1)
        text = json.dumps(result)
        for private in ('PRIVATE_HISTORY_SENTINEL', str(self.home), 'message', 'sessionId', 'eventId', 'correlationId', 'a' * 64):
            self.assertNotIn(private, text)

    def test_attempt_schemas_and_missing_active_metadata(self):
        original = json.loads(self.metadata.read_text())
        for schema in (1, 2, 3):
            value = dict(original, schema=schema)
            if schema < 3:
                value.pop('profile')
            if schema == 1:
                value.pop('layout')
            self.metadata.write_text(json.dumps(value))
            item = self.check('attempts', 'PASS')['attempts'][0]
            self.assertEqual(item['schema'], schema)
            self.assertEqual(item['profile'], 'packaged-desktop' if schema == 3 else None)
        self.metadata.unlink()
        self.check('attempts', 'WARN', 'ATTEMPT_METADATA_INCOMPLETE')

    def test_missing_history_creates_nothing(self):
        shutil.rmtree(self.state)
        shutil.rmtree(self.runtime)
        before = snapshot(self.area)
        result = self.inspect()
        self.assertEqual(result['status'], 'WARN', result)
        self.assertTrue(all(v['code'] == 'HISTORY_MISSING' for v in result['checks'].values()))
        self.assertEqual(snapshot(self.area), before)

    def test_partial_tails_invalid_rows_and_recent_limits(self):
        for name, key in (('lifecycle-audit.log', 'audit'), ('recovery.log', 'recovery')):
            with (self.state / name).open('ab') as f:
                f.write(b'PRIVATE_HISTORY_SENTINEL')
            item = self.check(key, 'WARN', 'HISTORY_PARTIAL_TAIL')
            self.assertEqual(item['partialTail'], True)
        with (self.state / 'lifecycle-audit.log').open('ab') as f:
            f.write(b'\nnot JSON\n')
        item = self.check('audit', 'WARN', 'HISTORY_ROWS_UNCLASSIFIED')
        self.assertEqual(item['unclassifiedLines'], 2)

    def test_oversize_tail_is_bounded_and_counts_are_window_only(self):
        log = self.state / 'recovery.log'
        log.write_bytes(b'x' * (1024 * 1024 + 100) + b'\n' + log.read_bytes())
        item = self.check('recovery', 'WARN', 'HISTORY_TRUNCATED_VIEW')
        self.assertLessEqual(item['bytesRead'], 1024 * 1024 + 1)
        self.assertEqual(item['coverage'], 'bounded-tail')
        self.assertEqual(item['readyCount'], 1)
        self.assertEqual(item['cleanOffCount'], 1)

    def test_oversized_metadata_is_unknown_without_projection(self):
        for path, key in ((self.state / 'last-session.json', 'session'), (self.metadata, 'attempts')):
            path.write_bytes(b'x' * 4097)
            self.check(key, 'UNKNOWN', 'HISTORY_FILE_OVERSIZED')

    def test_symlinks_are_refused_at_every_selected_boundary(self):
        paths = [self.state, self.state / 'lifecycle-audit.log', self.home / 'Library', self.runtime, self.attempt_root,
                 self.metadata.parent, self.metadata]
        for index, path in enumerate(paths):
            saved = self.area / ('saved-%d' % index)
            path.rename(saved)
            path.symlink_to(saved, target_is_directory=saved.is_dir())
            result = self.inspect()
            self.assertEqual(result['status'], 'UNKNOWN', result)
            self.assertTrue(any(v['code'] == 'HISTORY_PATH_UNSAFE' for v in result['checks'].values()), result)
            path.unlink()
            saved.rename(path)

    def test_foreign_owner_and_nonregular_files_are_unknown(self):
        history = importlib.import_module('doctor_history')
        self.assertEqual(history.inspect_history('installed', home=self.home, uid=os.getuid() + 1)['status'], 'UNKNOWN')
        path = self.state / 'last-session.json'
        path.unlink()
        os.mkfifo(path)
        self.check('session', 'UNKNOWN', 'HISTORY_PATH_UNSAFE')

    def test_invalid_contract_stops_before_history_and_errors_do_not_leak(self):
        invalid = copy.deepcopy(self.contract)
        invalid['releaseID'] = 'PRIVATE_HISTORY_SENTINEL'
        result = self.inspect(contract=invalid)
        self.assertEqual(result['status'], 'UNKNOWN')
        self.assertEqual(result['code'], 'CONTRACT_INVALID')
        self.assertNotIn('PRIVATE_HISTORY_SENTINEL', json.dumps(result))
        with mock.patch('os.read', side_effect=PermissionError('PRIVATE_HISTORY_SENTINEL')):
            result = self.inspect()
        self.assertEqual(result['status'], 'UNKNOWN')
        self.assertNotIn('PRIVATE_HISTORY_SENTINEL', json.dumps(result))

    def test_history_option_is_exclusive_and_exit_semantics(self):
        import zeroos_doctor
        for args in (['--history', '--ready'], ['--history', '--environment'], ['--history', '--include-inventory']):
            with mock.patch.object(sys, 'argv', ['doctor', '--profile', 'installed', *args]), mock.patch('sys.stderr', io.StringIO()):
                with self.assertRaises(SystemExit) as caught:
                    zeroos_doctor.main()
            self.assertEqual(caught.exception.code, 2)
        self.assertEqual(zeroos_doctor.exit_code({'status': 'WARN'}), 0)
        self.assertEqual(zeroos_doctor.exit_code({'status': 'UNKNOWN'}), 3)

    def test_active_attempt_and_recent_attempt_selection(self):
        retention = RawLogRetention(self.runtime / '.zeroos-runtime', now_ns=lambda: 1791626400000000001,
                                    token_factory=lambda: 'active')
        active = retention.begin('packaged-backend')
        # Release setup-only writer handles without settling or altering its published active record.
        for collector in active.collectors.values():
            collector.finalize()
        item = self.check('attempts', 'PASS')['attempts'][0]
        self.assertEqual((item['state'], item['outcome'], item['rolesStartedCount'], item['expectedRolesCount']),
                         ('active', None, 0, 1))
        original = json.loads(self.metadata.read_text())
        for offset in range(2, 12):
            name = 'attempt-%d-older' % (original['createdWallNs'] - offset)
            directory = self.attempt_root / name
            directory.mkdir()
            value = dict(original, attempt=name, createdWallNs=original['createdWallNs'] - offset)
            (directory / 'attempt.json').write_text(json.dumps(value))
        item = self.check('attempts', 'PASS')
        self.assertEqual(len(item['attempts']), 8)
        self.assertEqual(item['availableAttempts'], 12)
        self.assertEqual(item['attempts'][0]['state'], 'active')

    def test_directory_and_log_line_limits_are_explicit(self):
        for i in range(65):
            (self.attempt_root / ('opaque-%d' % i)).mkdir()
        item = self.check('attempts', 'WARN', 'HISTORY_DIRECTORY_LIMIT')
        self.assertFalse(item['scanComplete'])
        self.assertEqual(item['attempts'], [])
        audit = self.state / 'lifecycle-audit.log'
        line = audit.read_bytes().split(b'\n', 1)[0] + b'\n'
        audit.write_bytes(b'\n' * 8193 + line)
        item = self.check('audit', 'WARN', 'HISTORY_LINE_LIMIT')
        self.assertEqual(len(item['events']), 1)

    def test_invalid_safe_fields_are_not_echoed_and_recent_events_are_bounded(self):
        audit = self.state / 'lifecycle-audit.log'
        original = [json.loads(line) for line in audit.read_text().splitlines()]
        for field in ('kind', 'action', 'at', 'outcome', 'capability'):
            malformed = dict(original[0], **{field: 'PRIVATE_HISTORY_SENTINEL'})
            audit.write_text(json.dumps(malformed) + '\n')
            item = self.check('audit', 'WARN', 'HISTORY_ROWS_UNCLASSIFIED')
            self.assertEqual(item['events'], [])
            self.assertNotIn('PRIVATE_HISTORY_SENTINEL', json.dumps(item))
        typed = dict(original[2], privatePath='PRIVATE_HISTORY_SENTINEL')
        audit.write_text(json.dumps(typed) + '\n')
        self.assertEqual(self.check('audit', 'WARN')['events'], [])
        audit.write_text((json.dumps(original[0]) + '\n') * 30)
        self.assertEqual(len(self.check('audit', 'PASS')['events']), 20)

    def test_changed_file_and_malformed_metadata_are_honest(self):
        history = importlib.import_module('doctor_history')
        real_read = os.read
        mutated = [False]
        def read(handle, size):
            data = real_read(handle, size)
            if not mutated[0]:
                mutated[0] = True
                with (self.state / 'last-session.json').open('ab') as stream:
                    stream.write(b' ')
            return data
        with mock.patch.object(history.os, 'read', side_effect=read):
            self.check('session', 'WARN', 'HISTORY_CHANGED_DURING_READ')
        self.metadata.write_text('{broken PRIVATE_HISTORY_SENTINEL')
        self.check('attempts', 'UNKNOWN', 'HISTORY_METADATA_INVALID')
        (self.state / 'last-session.json').write_text('{broken PRIVATE_HISTORY_SENTINEL')
        self.check('session', 'UNKNOWN', 'HISTORY_METADATA_INVALID')

    def test_exact_recovery_markers_require_a_complete_line(self):
        log = self.state / 'recovery.log'
        ready = log.read_bytes().split(b'\n')[0]
        log.write_bytes(ready + b'\rPRIVATE_HISTORY_SENTINEL\n')
        item = self.check('recovery', 'PASS')
        self.assertEqual(item['readyCount'], 0)
        self.assertEqual(item['unclassifiedLines'], 1)

    def test_account_and_profile_requirements_stop_before_history(self):
        history = importlib.import_module('doctor_history')
        from types import SimpleNamespace
        with mock.patch.object(history.pwd, 'getpwuid', return_value=SimpleNamespace(pw_dir=str(self.home))), \
             mock.patch.dict(os.environ, {'HOME': str(self.area / 'other')}):
            result = history.inspect_history('installed')
        self.assertEqual(result['code'], 'HOME_MISMATCH')
        self.assertNotIn('checks', result)
        self.assertEqual(history.inspect_history('development', home=self.home)['code'], 'CONTRACT_INVALID')
        saved = self.area / 'real-home'
        self.home.rename(saved)
        self.home.symlink_to(saved, target_is_directory=True)
        self.assertEqual(self.inspect()['code'], 'HISTORY_PATH_UNSAFE')


if __name__ == '__main__':
    unittest.main()
