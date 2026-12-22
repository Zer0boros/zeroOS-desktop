"""Offline restore promotion on disposable synthetic roots only.

Opt-in Backup/Restore script test: it executes the Run56 reader's backup, verify and restore
scripts (materialized from Git object 6e5d7f01) against synthetic HOME/data/backups. It never
reads ~/ZeroOS, ~/.zeroos, Desktop backups, installed apps or installed runtimes.
Run: TMPDIR=<dir> ZEROOS_TEST_OWNED_NODE=<Run56-pinned node> ZEROOS_TEST_NODE_MODULES=<node_modules> \
     /usr/bin/python3 -B scripts/restore-promotion.test.py
"""
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import restore_promotion as rp  # noqa: E402

RUN56_COMMIT = '6e5d7f010a19dee97b55628a148086135de1c8b7'
CAPTURE = """
import path from "node:path";
import { pathToFileURL } from "node:url";
const { captureDataRoot } = await import(pathToFileURL(path.join(process.cwd(), "server", "backupCapture.ts")).href);
const capture = await captureDataRoot(process.env.T_SOURCE, { temporaryRoot: process.env.T_STAGING, includeRuntime: false,
  now: () => new Date("2026-10-16T16:11:27.975Z") });
process.stdout.write(`${capture.stagingRoot}\\t${capture.dataRoot}\\t${capture.capturedAt}\\n`);
"""


class Crash(Exception):
    pass


def write(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def uid(prefix, n):
    return prefix + '_%08x-0000-4000-8000-%012x' % (n, n)


def pe3_store(base):
    """Run56 PE v3: one active and one revoked grant of each kind (project, workspace, caller)."""
    root = {'path': str(base / 'workspace-folder'), 'dev': 1, 'ino': 2}
    workspace = {'workspaceId': uid('ws', 9), 'root': root, 'scopes': [{'kind': 'root', 'path': ''}], 'operations': ['read'], 'grantedAt': 1}
    caller = {'kind': 'caller-grant', 'version': 1, 'workspaceId': uid('ws', 9), 'root': root, 'operations': ['read'],
              'scopes': [{'id': 'source', 'kind': 'subtree', 'path': 'src'}], 'checkProfiles': [], 'grantedAt': 1}
    return {'schemaVersion': 3, 'principal': 'local-owner', 'revision': 4, 'savedAt': 1, 'callerDecisions': [],
            'grants': [{'projectId': 'p-active', 'path': str(base / 'project'), 'allowedRoots': ['.'], 'grantedAt': 1},
                       {'projectId': 'p-revoked', 'path': str(base / 'old'), 'allowedRoots': ['.'], 'grantedAt': 1, 'revokedAt': 2}],
            'workspaceGrants': [dict(workspace, id=uid('ws', 2), revision=2, revokedAt=None),
                                dict(workspace, id=uid('ws', 1), revision=1, revokedAt=3)],
            'callerGrants': [dict(caller, id=uid('cg', 3), revision=3, revokedAt=None),
                             dict(caller, id=uid('cg', 4), revision=4, revokedAt=4)]}


def checkpoint_root(root, approvals=False, pe=None):
    for name in ('assets', 'biovault', 'coding', 'continuity', 'conversations', 'deployment', 'knowledge',
                 'library', 'memory', 'permissions', 'projects', 'storage'):
        (root / name).mkdir(parents=True, exist_ok=True)
    write(root / '.zeroos-root', '')
    write(root / '.zeroos-root.json', '{"product":"zeroOS","layoutVersion":1,"createdAt":"2026-09-06T00:00:00Z"}\n')
    for access in ('admin', 'user'):
        write(root / f'conversations/{access}.json', json.dumps({'schemaVersion': 1, 'revision': 0, 'access': access,
                                                                  'currentId': '', 'conversations': [], 'savedAt': 1}) + '\n')
    write(root / 'memory/memories.json', '{"schemaVersion":1,"memories":[],"savedAt":1}\n')
    write(root / 'continuity/state.json', '{"status":"ok"}\n')
    write(root / 'conversations/sentinel.txt', 'checkpoint\n')
    # Legacy schema-1 semantic index: Run56 qualifies it as Derived Recall DEGRADED (A-04).
    write(root / 'conversations/semantic-index-user.json', '{"schemaVersion":1,"entries":[]}\n')
    if approvals:
        write(root / 'permissions/store.json', json.dumps({'schemaVersion': 1, 'principal': 'local-owner', 'savedAt': 1, 'grants': [
            {'projectId': 'p-active', 'path': str(root.parent / 'project'), 'allowedRoots': ['.'], 'grantedAt': 1},
            {'projectId': 'p-revoked', 'path': str(root.parent / 'old'), 'allowedRoots': ['.'], 'grantedAt': 1, 'revokedAt': 2}]}) + '\n')
    if pe is not None:
        write(root / 'permissions/store.json', json.dumps(pe) + '\n')


class PromotionFixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        modules = Path(os.environ.get('ZEROOS_TEST_NODE_MODULES', ROOT / 'node_modules')).resolve()
        node = os.environ.get('ZEROOS_TEST_OWNED_NODE', '')
        pinned = json.loads(subprocess.run(['git', '-C', str(ROOT), 'show', RUN56_COMMIT + ':runtime-manifest.json'], check=True,
                                           stdout=subprocess.PIPE).stdout)
        if not (modules / 'tsx/dist/loader.mjs').is_file() or not os.path.isfile(node) or rp.sha(node) != pinned['sha256']:
            raise unittest.SkipTest('ZEROOS_TEST_OWNED_NODE (Run56-pinned Node) and tsx dependencies are required')
        cls.base = Path(os.path.realpath(tempfile.mkdtemp(prefix='restore-promotion-', dir=os.environ['TMPDIR'])))
        reader = cls.base / 'releases' / 'zeroos-run56-20261010'
        reader.mkdir(parents=True)
        archive = subprocess.run(['git', '-C', str(ROOT), 'archive', '--format=tar', RUN56_COMMIT], check=True, stdout=subprocess.PIPE).stdout
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            tar.extractall(reader)
        (reader / 'node_modules').symlink_to(modules)
        # The Run56 reader keeps its own runtime-manifest.json; only the pinned Node bytes are staged.
        target = reader / 'runtime/node/bin/node'
        target.parent.mkdir(parents=True)
        shutil.copy2(node, target)
        cls.reader = reader
        cls.backups = {}
        for variant in ('plain', 'approvals', 'grants3'):
            source = cls.base / ('checkpoint-' + variant) / 'ZeroOS'
            checkpoint_root(source, approvals=variant == 'approvals', pe=pe3_store(cls.base) if variant == 'grants3' else None)
            cls.backups[variant] = cls.make_backup(source, cls.base / ('backup-' + variant))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.base, ignore_errors=True)

    @classmethod
    def make_backup(cls, source, output):
        staging = output.parent / (output.name + '-staging')
        staging.mkdir()
        env = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'HOME': str(cls.base / 'backup-home'), 'TMPDIR': str(cls.base),
               'T_SOURCE': str(source), 'T_STAGING': str(staging)}
        node = str(cls.reader / 'runtime/node/bin/node')
        line = subprocess.run([node, '--import', 'tsx', '--input-type=module'], input=CAPTURE, cwd=cls.reader, env=env,
                              check=True, stdout=subprocess.PIPE, universal_newlines=True).stdout.strip()
        capture_parent, capture_root, captured_at = line.split('\t')
        env.update(ZEROOS_DATA_ROOT=capture_root, ZEROOS_BACKUP_ORIGINAL_ROOT=str(source),
                   ZEROOS_BACKUP_STAGING_ROOT=capture_parent, ZEROOS_BACKUP_CAPTURED_AT=captured_at)
        subprocess.run([str(cls.reader / 'scripts/backup-zeroos-data.sh'), '--output', str(output)], env=env, check=True,
                       stdout=subprocess.DEVNULL)
        return output

    def setUp(self):
        self.home = Path(tempfile.mkdtemp(prefix='home-', dir=self.base))
        self.live = self.home / 'ZeroOS'
        source = self.base / 'checkpoint-plain' / 'ZeroOS'
        shutil.copytree(source, self.live, symlinks=True)
        # The forward root the newer release would have left behind.
        write(self.live / 'conversations/user.json', '{"schemaVersion":5,"revision":9,"access":"user","currentId":"","conversations":[],"savedAt":9}\n')
        write(self.live / 'coding/store.json', '{"schemaVersion":6,"contentVersion":1}\n')
        write(self.live / 'conversations/sentinel.txt', 'forward\n')
        write(self.live / 'runtime/mlx/pyvenv.cfg', 'home = /usr/bin\n')
        write(self.live / 'runtime/session.json', '{"runtime":"machine-local"}\n')
        (self.live / 'runtime/mlx/bin').mkdir(parents=True, exist_ok=True)
        (self.live / 'runtime/mlx/bin/python3.12').symlink_to('/usr/bin/python3')
        write(self.live / 'models/recall/model.txt', 'synthetic model\n')
        write(self.home / '.zeroos/config.json', json.dumps({'dataRoot': str(self.live), 'layoutVersion': 1}) + '\n')
        write(self.home / '.zeroos/last-session.json', json.dumps({'schemaVersion': 1, 'sessionId': 's', 'state': 'clean',
                                                                   'cleanShutdownAt': '2026-10-16T16:13:34Z'}) + '\n')
        self.lock = self.home / rp.SUPPORT / 'releases/zeroos-run56-20261010/.zeroos-runtime/launcher.lock'
        write(self.lock, '')
        self.ports = (free_port(),)
        self.before = rp.tree_inventory(self.live)
        self.before_identity = rp.identity(self.live)
        self.config_bytes = (self.home / '.zeroos/config.json').read_bytes()

    def run_promote(self, variant='plain', **overrides):
        backup = self.backups[variant]
        arguments = dict(backup=backup, manifest_sha=rp.sha(backup / 'MANIFEST.sha256'), live=self.live, reader=self.reader,
                         reader_inventory_sha='0' * 64, home=self.home, ports=self.ports,
                         verify_reader=lambda reader, digest: {'path': str(reader), 'releaseID': 'synthetic-run56-source',
                                                               'productCommit': RUN56_COMMIT, 'inventorySha256': digest})
        arguments.update(overrides)
        return rp.promote(**arguments)

    def journals(self):
        return [r for _d, r in rp.operations(self.home)]

    def assert_live_untouched(self):
        self.assertEqual(rp.identity(self.live), self.before_identity)
        self.assertEqual(rp.tree_inventory(self.live)['digest'], self.before['digest'])
        self.assertEqual([p for p in self.home.iterdir() if '.retained-' in p.name], [])
        self.assertEqual((self.home / '.zeroos/config.json').read_bytes(), self.config_bytes)

    def assert_promoted(self, record, backup='plain'):
        self.assertEqual(record['state'], 'completed')
        retained = Path(record['retained']['path'])
        self.assertEqual(rp.identity(retained), self.before_identity)
        self.assertEqual(rp.retained_fingerprint(record), self.before['digest'])  # forward root byte-for-byte, sealed read-only (C08-Q17)
        self.assertNotEqual(rp.identity(self.live), self.before_identity)  # fresh root identity
        self.assertEqual((self.live / 'conversations/sentinel.txt').read_text(), 'checkpoint\n')
        for name in rp.CARRIED:
            self.assertEqual(rp.read_only_inventory(rp.tree_inventory(self.live / name)['rows'])['digest'], rp.tree_inventory(retained / name)['digest'])
        self.assertEqual(os.readlink(self.live / 'runtime/mlx/bin/python3.12'), '/usr/bin/python3')
        self.assertEqual((self.home / '.zeroos/config.json').read_bytes(), self.config_bytes)
        self.assertEqual(json.loads((self.home / '.zeroos/last-session.json').read_text())['state'], 'clean')
        self.assertEqual(rp.store_versions(self.live)['conversations/user.json'], 1)
        self.assertFalse((self.live / 'coding/store.json').exists())
        for relative in ('conversations/admin.json', 'memory/memories.json', 'permissions/store.json'):
            original = self.backups[backup] / 'ZeroOS' / relative
            if original.exists():
                self.assertEqual((self.live / relative).read_bytes(), original.read_bytes())


class ModelLibraryPromotion(PromotionFixture):
    """Use the current source reader on synthetic layout-1 data for L53."""
    @classmethod
    def setUpClass(cls):
        cls.reader = ROOT
        if not (ROOT/'runtime/node/bin/node').is_file():
            raise unittest.SkipTest('Stage the source reader with its owned Node runtime first.')
        cls.temporary = tempfile.TemporaryDirectory(dir=os.environ['TMPDIR'])
        cls.addClassCleanup(cls.temporary.cleanup)
        cls.base = Path(cls.temporary.name).resolve()
        # Promotion seals retained directories read-only. Reopen only real fixture
        # directories for cleanup; never follow a carried runtime symlink.
        def unseal_fixture_directories():
            for directory, _, _ in os.walk(cls.base, followlinks=False):
                fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                try:
                    os.fchmod(fd, 0o700)
                finally:
                    os.close(fd)
        cls.addClassCleanup(unseal_fixture_directories)
        source = cls.base/'checkpoint-plain/ZeroOS'
        checkpoint_root(source)
        cls.backups = {'plain': cls.make_backup(source, cls.base/'backup-current')}

    def test_after_renaming_live_recovery_restores_the_original_root(self):
        self.check_model_library_recovery('after-rename-live', 'retaining', 'rolled_back')

    def test_live_model_library_survives_interrupted_promotion_and_recovery(self):
        self.check_model_library_recovery('after-rename-staging', 'promoting', 'completed')

    def check_model_library_recovery(self, boundary, interrupted_state, terminal_state):
        library = self.home/'.zeroos/model-library.json'
        data = b'{"version":1,"folders":[],"approvals":[],"assignments":{"chat":null,"coding":null,"research":null},"overrides":[],"autoPick":false}'
        library.write_bytes(data)
        before = library.stat()
        model = self.live/'models/recall/model.txt'
        model_before = model.stat()
        free = shutil.disk_usage(self.live).free
        self.assertGreater(free, model_before.st_size)
        self.assertEqual(model.read_bytes(), b'synthetic model\n')
        def interrupt(point):
            if point == boundary:
                raise Crash()
        with self.assertRaises(Crash):
            self.run_promote(fault=interrupt, verify_reader=lambda reader, digest: {
                'path': str(reader), 'releaseID': 'synthetic-current-source',
                'productCommit': '0'*40, 'inventorySha256': digest})
        record, = self.journals()
        self.assertEqual(record['state'], interrupted_state)
        self.assertEqual(self.live.exists(), boundary == 'after-rename-staging')
        self.assertEqual((self.home/'.zeroos/config.json').read_bytes(), self.config_bytes)
        recovered = rp.recover(live=self.live, operation_id=record['operationId'], home=self.home, ports=self.ports)
        durable, = self.journals()
        self.assertEqual((recovered['state'], durable['state'], durable['history'][-1]['state']),
                         (terminal_state, terminal_state, terminal_state))
        self.assertEqual((self.home/'.zeroos/config.json').read_bytes(), self.config_bytes)
        if terminal_state == 'completed':
            self.assert_promoted(durable)
        else:
            self.assert_live_untouched()
        self.assertEqual((model.read_bytes(), model.stat().st_size), (b'synthetic model\n', model_before.st_size))
        self.assertEqual(os.path.samestat(model_before, model.stat()), terminal_state == 'rolled_back')
        self.assertEqual(library.read_bytes(), data)
        self.assertTrue(os.path.samestat(before, library.stat()))
        print('Model bytes carried:', model_before.st_size, 'free bytes before promotion:', free)


class PromotionTests(PromotionFixture):
    def test_promotes_qualified_checkpoint_and_retains_forward_root(self):
        record = self.run_promote()
        self.assert_promoted(record)
        self.assertEqual(record['qualification']['overall'], 'DEGRADED')
        self.assertEqual(record['qualification']['degraded'], ['Derived Recall'])
        self.assertEqual(rp.journal_path(Path(self.home / ('.zeroos-promotion-' + record['operationId']))).exists(), True)
        self.assertEqual([h['state'] for h in record['history']],
                         ['prepared', 'qualified', 'staged', 'retaining', 'retained', 'promoting', 'completed'])
        # A finished promotion leaves nothing pending; a second one is a new explicit operation.
        self.assertEqual([r['state'] for r in self.journals()], ['completed'])

    def test_refuses_missing_corrupt_and_mismatched_backup(self):
        with self.assertRaisesRegex(rp.PromotionError, 'Backup is missing'):
            self.run_promote(backup=self.base / 'absent-backup')
        with self.assertRaisesRegex(rp.PromotionError, 'does not match the supplied SHA-256'):
            self.run_promote(manifest_sha='f' * 64)
        corrupt = self.base / ('corrupt-' + self.home.name)
        shutil.copytree(self.backups['plain'], corrupt)
        write(corrupt / 'ZeroOS/conversations/sentinel.txt', 'tampered\n')
        with self.assertRaisesRegex(rp.PromotionError, 'verify-zeroos-data-backup.sh refused'):
            self.run_promote(backup=corrupt, manifest_sha=rp.sha(corrupt / 'MANIFEST.sha256'))
        self.assertEqual([r['state'] for r in self.journals()], ['abandoned'])
        self.assert_live_untouched()

    def test_refuses_unclean_off_listener_and_held_launcher_lock(self):
        marker = self.home / '.zeroos/last-session.json'
        clean = marker.read_text()
        write(marker, clean.replace('"clean"', '"running"'))
        with self.assertRaisesRegex(rp.PromotionError, 'clean OFF'):
            self.run_promote()
        write(marker, clean)
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', self.ports[0]))
            listener.listen()
            with self.assertRaisesRegex(rp.PromotionError, 'listening on port'):
                self.run_promote()
        with open(self.lock, 'a') as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(rp.PromotionError, 'launcher still holds its lock'):
                self.run_promote()
        self.assertEqual(self.journals(), [])
        self.assert_live_untouched()

    def test_refuses_wrong_path_symlink_and_unfinished_relocation(self):
        other = self.home / 'Other'
        shutil.copytree(self.live, other, symlinks=True)
        with self.assertRaisesRegex(rp.PromotionError, 'not the configured data root'):
            self.run_promote(live=other)
        alias = self.home / 'Alias'
        alias.symlink_to(self.live)
        write(self.home / '.zeroos/config.json', json.dumps({'dataRoot': str(alias), 'layoutVersion': 1}) + '\n')
        with self.assertRaisesRegex(rp.PromotionError, 'not a symlink'):
            self.run_promote(live=alias)
        (self.home / '.zeroos/config.json').write_bytes(self.config_bytes)
        write(self.live / '.zeroos-relocation-incomplete.json', '{}\n')
        with self.assertRaisesRegex(rp.PromotionError, 'unfinished data-root relocation'):
            self.run_promote()
        (self.live / '.zeroos-relocation-incomplete.json').unlink()
        self.assertEqual(self.journals(), [])
        self.assert_live_untouched()

    def test_refuses_live_identity_change_before_any_move(self):
        def swap(state):
            if state == 'staged':
                os.rename(self.live, self.home / 'Moved')
                shutil.copytree(self.home / 'Moved', self.live, symlinks=True)
        with self.assertRaisesRegex(rp.PromotionError, 'nothing was moved'):
            self.run_promote(fault=swap)
        self.assertEqual([r['state'] for r in self.journals()], ['abandoned'])
        self.assertEqual(rp.identity(self.home / 'Moved'), self.before_identity)
        self.assertEqual([p for p in self.home.iterdir() if '.retained-' in p.name], [])

    def test_refuses_staging_substitution(self):
        def substitute(state):
            if state == 'staged':
                staged = Path([r for r in self.journals() if r['state'] == 'staged'][0]['staging']['path'])
                os.rename(staged, staged.with_name('Original'))
                shutil.copytree(staged.with_name('Original'), staged, symlinks=True)
        with self.assertRaisesRegex(rp.PromotionError, 'nothing was moved'):
            self.run_promote(fault=substitute)
        self.assert_live_untouched()

    def interrupted(self, at):
        def crash(state):
            if state == at:
                raise Crash(at)
        with self.assertRaises(Crash):
            self.run_promote(fault=crash)
        record = [r for r in self.journals() if r['state'] not in rp.TERMINAL][0]
        with self.assertRaisesRegex(rp.PromotionError, 'not finished'):
            self.run_promote()
        return record['operationId']

    def recover(self, operation):
        return rp.recover(live=self.live, operation_id=operation, home=self.home, ports=self.ports)

    def test_interruption_before_live_effect_is_abandoned(self):
        for at in ('qualified', 'staged', 'retaining'):
            with self.subTest(at=at):
                operation = self.interrupted(at)
                self.assertEqual(self.recover(operation)['state'], 'abandoned')
                self.assert_live_untouched()

    def test_interruption_after_retaining_live_rolls_back_exactly(self):
        for at in ('renamed-live', 'retained', 'promoting'):
            with self.subTest(at=at):
                operation = self.interrupted(at)
                self.assertFalse(self.live.exists())
                self.assertEqual(self.recover(operation)['state'], 'rolled_back')
                self.assert_live_untouched()

    def test_interruption_after_promotion_completes(self):
        operation = self.interrupted('renamed-staging')
        record = self.recover(operation)
        self.assert_promoted(record)
        self.assertEqual(self.recover(operation)['state'], 'completed')  # terminal: idempotent report, no moves

    def test_recover_refuses_ambiguous_state(self):
        operation = self.interrupted('retained')
        self.live.mkdir()  # something else now occupies the live path
        with self.assertRaisesRegex(rp.PromotionError, 'does not match journal state'):
            self.recover(operation)
        self.live.rmdir()
        self.assertEqual(self.recover(operation)['state'], 'rolled_back')
        self.assert_live_untouched()

    def test_active_approvals_need_explicit_acknowledgement_and_pe_is_never_written(self):
        with self.assertRaisesRegex(rp.PromotionError, r'1 active folder approval'):
            self.run_promote('approvals')
        with self.assertRaisesRegex(rp.PromotionError, r'1 active folder approval'):
            self.run_promote('approvals', acknowledged_approvals=2)
        self.assertEqual([r['state'] for r in self.journals()], ['abandoned', 'abandoned'])
        self.assert_live_untouched()
        record = self.run_promote('approvals', acknowledged_approvals=1)
        self.assert_promoted(record, backup='approvals')
        self.assertEqual(record['activeApprovals'], 1)
        self.assertEqual(record['restoredPermissionsSha256'], rp.sha(self.live / 'permissions/store.json'))

    def test_plain_checkpoint_rejects_unexpected_acknowledgement(self):
        with self.assertRaisesRegex(rp.PromotionError, r'0 active folder approval'):
            self.run_promote(acknowledged_approvals=1)

    def refusal(self, variant, acknowledged):
        with self.assertRaises(rp.PromotionError) as caught:
            self.run_promote(variant, acknowledged_approvals=acknowledged)
        return str(caught.exception)

    def test_refusal_lists_every_active_run56_grant_type_before_any_move(self):
        folder = str(self.base / 'workspace-folder')
        expected = [{'type': 'project', 'projectId': 'p-active', 'path': str(self.base / 'project')},
                    {'type': 'workspace', 'id': uid('ws', 2), 'rootPath': folder},
                    {'type': 'caller', 'id': uid('cg', 3), 'rootPath': folder}]
        marker = (self.home / '.zeroos/last-session.json').read_bytes()
        for acknowledged in (None, 1, 4):  # missing or wrong acknowledgement
            message = self.refusal('grants3', acknowledged)
            self.assertIn('restores 3 active folder approval(s):', message)
            for line in ('  - project p-active: ' + str(self.base / 'project'), '  - workspace ' + uid('ws', 2) + ': ' + folder,
                         '  - caller ' + uid('cg', 3) + ': ' + folder):
                self.assertIn(line, message)
            for revoked in ('p-revoked', uid('ws', 1), uid('cg', 4)):
                self.assertNotIn(revoked, message)
            self.assertIn('will be ACTIVE again after promotion', message)
            self.assertIn('Nothing was moved; the live root is unchanged', message)
        journals = self.journals()
        self.assertEqual([r['state'] for r in journals], ['abandoned'] * 3)
        self.assertEqual([[h['state'] for h in r['history']] for r in journals], [['prepared', 'abandoned']] * 3)
        self.assert_live_untouched()
        record = self.run_promote('grants3', acknowledged_approvals=3)
        self.assert_promoted(record, backup='grants3')  # PE bytes equal the checkpoint; config unchanged
        self.assertEqual((record['activeApprovals'], record['activeApprovalList']), (3, expected))
        journal = [r for r in self.journals() if r['state'] == 'completed'][0]
        self.assertEqual((journal['activeApprovals'], journal['activeApprovalList']), (3, expected))
        self.assertEqual({k: record.get(k) for k in rp.RESULT_KEYS}['activeApprovalList'], expected)
        self.assertEqual((self.home / '.zeroos/last-session.json').read_bytes(), marker)

    def test_grant_revoked_in_forward_root_is_disclosed_as_returning_active(self):
        project = str(self.base / 'checkpoint-approvals' / 'project')
        write(self.live / 'permissions/store.json', json.dumps({'schemaVersion': 1, 'principal': 'local-owner', 'savedAt': 3, 'grants': [
            {'projectId': 'p-active', 'path': project, 'allowedRoots': ['.'], 'grantedAt': 1, 'revokedAt': 3}]}) + '\n')
        forward_pe = (self.live / 'permissions/store.json').read_bytes()
        self.before, self.before_identity = rp.tree_inventory(self.live), rp.identity(self.live)
        for acknowledged in (None, 2):
            message = self.refusal('approvals', acknowledged)
            self.assertIn('  - project p-active: ' + project, message)
            self.assertIn('An approval you revoked after the checkpoint', message)
            self.assertIn('ACTIVE again', message)
        self.assert_live_untouched()
        record = self.run_promote('approvals', acknowledged_approvals=1)
        self.assert_promoted(record, backup='approvals')  # retained forward root byte-for-byte
        self.assertEqual(record['activeApprovalList'], [{'type': 'project', 'projectId': 'p-active', 'path': project}])
        self.assertEqual((Path(record['retained']['path']) / 'permissions/store.json').read_bytes(), forward_pe)
        returned = [g for g in json.loads((self.live / 'permissions/store.json').read_text())['grants'] if g['projectId'] == 'p-active']
        self.assertNotIn('revokedAt', returned[0])  # revoked in the forward root, ACTIVE after promotion


class QualificationAndReaderTests(unittest.TestCase):
    def test_selected_coding_checkpoint_versions_are_bound_without_running_restore(self):
        with tempfile.TemporaryDirectory(prefix='selected-reader-') as tmp:
            root = Path(tmp).resolve()
            write(root / '.zeroos-root.json', json.dumps({'product':'zeroOS','layoutVersion':1,'createdAt':'2026-11-01T00:00:00Z'}))
            write(root / '.zeroos-root', '')
            files = {'projects/index.json':5, 'projects/coding-index.json':4, 'projects/legacy-index.json':3}
            for access in ('user','advanced','admin'):
                files.update({f'conversations/{access}.json':8,f'conversations/coding-{access}.json':5,f'conversations/legacy-{access}.json':5})
            for relative, version in files.items():
                write(root / relative,json.dumps({'schemaVersion':version}))
            names = ['Data root','Identity','Conversations','Memory','Projects','Assets','Knowledge','BioVault','Continuity','Apple Health','Permissions','Deployment','Coding','Managed captures','Agent Runtime','Cross-service relationships','Derived Recall','Machine-local state']
            capability = {'contract':'zeroos-protected-checkpoint-v1','identity':'absent','storeVersions':{name:{'schemaVersion':version} for name,version in files.items()}}
            receipt = {'schemaVersion':1,'byteObjectIntegrity':'PASS','recoveryPoint':{'backupSchemaVersion':'2'},'services':[{'service':name,'status':'PASS'} for name in names],'offlinePromotion':capability}
            self.assertEqual(rp.compatible_checkpoint(root,receipt),capability)
            del capability['storeVersions']['conversations/coding-user.json']
            with self.assertRaisesRegex(rp.PromotionError,'versions changed'):
                rp.compatible_checkpoint(root,receipt)
            with self.assertRaisesRegex(rp.PromotionError,'not Run56-compatible'):
                rp.store_versions(root)

    def test_only_derived_recall_degradation_is_accepted(self):
        def receipt(*services, overall):
            return {'overall': overall, 'services': [{'service': n, 'status': st, 'message': 'm'} for n, st in services]}
        accepted = rp.accept_qualification(receipt(('Data root', 'PASS'), ('Derived Recall', 'DEGRADED'), overall='DEGRADED'), 'DEGRADED')
        self.assertEqual(accepted['degraded'], ['Derived Recall'])
        self.assertEqual(rp.reader_report('x=1\nTemporary restore: /a=b\n')['temporary'], '/a=b')
        for services, overall, reported in [((('Knowledge', 'DEGRADED'),), 'DEGRADED', 'DEGRADED'), ((('Data root', 'FAIL'),), 'FAIL', 'FAIL'),
                                            ((('Data root', 'PASS'), ('Derived Recall', 'DEGRADED')), 'PASS', 'PASS'), ((), 'PASS', 'PASS'),
                                            ((('Data root', 'PASS'),), 'PASS', 'DEGRADED')]:
            with self.assertRaises(rp.PromotionError):
                rp.accept_qualification(receipt(*services, overall=overall), reported)

    def test_reader_release_identity_is_verified_before_execution(self):
        import rollback_kit
        base = Path(os.path.realpath(tempfile.mkdtemp(prefix='reader-', dir=os.environ['TMPDIR'])))
        reader = base / 'zeroos-synthetic-1'
        for relative, text in {'scripts/launcher.py': 'launcher\n', 'scripts/controller_intents.py': 'intents\n',
                               'backend-release.json': '{"releaseID":"zeroos-synthetic-1"}\n'}.items():
            write(reader / relative, text)
        (reader / '.zeroos-runtime').mkdir()
        import desktop_release
        hashes = {'scripts/launcher.py': rp.sha(reader / 'scripts/launcher.py')}
        write(reader / 'product-source-inventory.json', json.dumps(hashes) + '\n')
        rows = rollback_kit.inventory(reader)
        inventory = base / 'zeroos-synthetic-1.inventory.json'
        write(inventory, json.dumps({'schema': 1, 'files': rows}) + '\n')
        profiles = base / 'profiles'
        write(profiles / 'zeroos-synthetic-1.json', json.dumps({
            'schema': 1, 'releaseID': 'zeroos-synthetic-1', 'productCommit': '1' * 40, 'productTree': '2' * 40,
            'frontendDigest': '3' * 64, 'launcherSha256': rp.sha(reader / 'scripts/launcher.py'),
            'controllerIntentsSha256': rp.sha(reader / 'scripts/controller_intents.py'),
            'productInventorySha256': desktop_release.source_inventory_digest(hashes), 'buildVersion': '1'}) + '\n')
        digest = rp.sha(inventory)
        self.assertEqual(rp.verify_reader_release(reader, digest, profiles)['releaseID'], 'zeroos-synthetic-1')
        write(reader / '.zeroos-runtime/launcher.lock', '')  # launcher operational state is permitted
        rp.verify_reader_release(reader, digest, profiles)
        with self.assertRaisesRegex(rp.PromotionError, 'does not match the supplied'):
            rp.verify_reader_release(reader, '0' * 64, profiles)
        write(reader / 'scripts/launcher.py', 'changed\n')
        with self.assertRaisesRegex(rp.PromotionError, 'bytes changed'):
            rp.verify_reader_release(reader, digest, profiles)
        shutil.rmtree(base)

    def test_no_replace_rename_refuses_existing_empty_directory(self):
        base = Path(tempfile.mkdtemp(prefix='rename-', dir=os.environ['TMPDIR']))
        (base / 'a').mkdir()
        (base / 'b').mkdir()
        with self.assertRaisesRegex(rp.PromotionError, 'EEXIST'):
            rp.rename_excl(base / 'a', base / 'b')
        self.assertTrue((base / 'a').is_dir())
        shutil.rmtree(base)


class InstallationProfileTests(unittest.TestCase):
    PAIR = {'releaseID': 'zeroos-restart-20261016-c39ff315', 'buildVersion': '16001',
            'productCommit': 'c39ff3156bc58c9467e61d171f58c05d054b017b', 'productTree': '84c449d96fccbbd177f9bbc39c38622e6ceea9ba',
            'frontendDigest': 'f0ab2a38edcf29569301aab8908337e31e3c7323e42c70919498084e28918e94',
            'launcherSha256': 'c799de92694bdd0cfab504e60ac6d2e35fd47b038278d65626089adc1e15adfd'}

    def test_release_profile_reproduces_the_built_pair_binding(self):
        import desktop_release
        path = ROOT / 'scripts/release-profiles/zeroos-restart-20261016-c39ff315.json'
        self.assertEqual(rp.sha(path), '9c88fd4821920d6f69f7b4396f0d899ce36e90d3c1ea52c41e9b6507b3d22151')
        profile = desktop_release.load_profile(path)
        for key, value in self.PAIR.items():
            self.assertEqual(profile[key], value)

    def test_installation_profile_is_exact_for_the_unchanged_installer(self):
        import desktop_release
        import native_installation
        layout = native_installation.layout_profile(ROOT / 'scripts/installation-profiles/application-support-restart-20261016-c39ff315.json')
        profile = desktop_release.load_profile(ROOT / 'scripts/release-profiles/zeroos-restart-20261016-c39ff315.json')
        self.assertEqual((layout['baseCommit'], layout['baseTree'], layout['frontendDigest']),
                         (profile['productCommit'], profile['productTree'], profile['frontendDigest']))
        self.assertEqual(rp.sha(ROOT / 'scripts/native_installation.py'), '12b7ba349ca1b43e54c85f1a6dee3a238f6ae6f2b61df2afe397103b6c869ea4')
        self.assertEqual(layout['controllerReleaseSourceSha256'], rp.sha(ROOT / 'native/zeroos/ControllerRelease.swift'))


if __name__ == '__main__':
    unittest.main()
