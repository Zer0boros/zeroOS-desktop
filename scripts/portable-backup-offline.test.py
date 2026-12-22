"""External drive proofs and stopped portable export on synthetic directories only."""
from contextlib import nullcontext
import json
import os
from pathlib import Path
import shutil
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import external_data_root as drives
import identity_selection
import portable_backup_offline as offline
import portable_restore as restore
from backup_inventory import InventoryError
from portable_restore_journal import run_transition
from portable_backup_transport import seal_backup, stage_archive
from portable_creation import directory_record, facts, receipt_channel, record
from portable_restore_journal import exclusive_file


class ExternalDrive(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='zeroos-portable-external-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve() / 'drive' / 'owner' / 'Data'
        self.root.mkdir(parents=True)
        self.uuid = 'AABBCCDD-1122-3344-5566-77889900AAAA'

    def probe(self, directory):
        item = directory.lstat()
        return dict(available=True, dev=item.st_dev, ino=str(item.st_ino), owner=os.getuid(),
                    flags=drives.MNT_LOCAL, flagsExt=0, apfs=True, systemDataMount=False, uuid=self.uuid)

    def test_exact_root_and_volume_refuse_replacement_and_absence(self):
        with patch.object(drives, 'target_path', Path):
            item, uuid = drives.observe(self.root, os.getuid(), probe=self.probe)
            binding = dict(version=1, uuid=uuid, inode=str(item.st_ino), storeId='synthetic')
            self.assertEqual(drives.check(self.root, binding, os.getuid(), probe=self.probe).st_ino, item.st_ino)
            self.uuid = 'AABBCCDD-1122-3344-5566-77889900AAAB'
            with self.assertRaisesRegex(ValueError, 'replaced'):
                drives.check(self.root, binding, os.getuid(), probe=self.probe)
            self.uuid = uuid
            self.root.rename(self.root.with_name('retained'))
            with self.assertRaisesRegex(ValueError, 'missing'):
                drives.check(self.root, binding, os.getuid(), probe=self.probe)
            self.root.mkdir()
            with self.assertRaisesRegex(ValueError, 'replaced'):
                drives.check(self.root, binding, os.getuid(), probe=self.probe)

    def test_proofs_refuse_permissive_mounted_filesystems_and_paths(self):
        with patch.object(drives, 'target_path', Path):
            for changes in ({'apfs': False}, {'flags': 0}, {'flags': drives.MNT_LOCAL | drives.MNT_RDONLY},
                            {'flags': drives.MNT_LOCAL | drives.MNT_IGNORE_OWNERSHIP}, {'systemDataMount': True}):
                with self.subTest(changes=changes), self.assertRaises(ValueError):
                    drives.observe(self.root, os.getuid(), probe=lambda p: {**self.probe(p), **changes})
        for target in ('/Volumes/disk', '/Volumes/disk/.control/Data', '/tmp/escape'):
            with self.subTest(target=target), self.assertRaises(ValueError):
                drives.target_path(target)

    def test_pending_marker_refuses_even_if_dangling(self):
        (self.root / drives.PENDING_JOURNAL).symlink_to(self.root / 'missing')
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            drives.assert_no_pending(self.root)


class Export(unittest.TestCase):
    def test_capture_accepts_counts_for_fixed_classes_only(self):
        staged = {'device': 1, 'inode': 2}
        for counts, accepted in (({'models': 2}, True), ({'private-folder': 2}, False), ({'models': True}, False)):
            projection = json.dumps({'captured': True, 'excludedPaths': counts}).encode()
            process = SimpleNamespace(returncode=0, stdout=projection, stderr=b'')
            with patch.object(offline, 'resolve_owned_node', return_value=Path('/synthetic/node')), \
                 patch.object(offline, 'receipt_channel', return_value=nullcontext((10, lambda: {'root': staged}))), \
                 patch.object(offline.subprocess, 'run', return_value=process) as launch:
                run = lambda: offline.capture_stage(Path('/synthetic/release'), Path('/synthetic/stage'), [], {'sha256': 'a' * 64}, staged,'b'*64)
                if accepted:
                    self.assertEqual(run(), ({'root': staged}, counts))
                    self.assertEqual(launch.call_args.kwargs['env']['ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256'],'b'*64)
                else:
                    with self.assertRaisesRegex(ValueError, 'did not return a verified result'):
                        run()

    def test_managed_fixture_reader_pin_tracks_its_own_release(self):
        import runpy
        from restore_promotion import tree_inventory
        helper=runpy.run_path(str(Path(__file__).with_name('portable-managed-export.fixture.py')))['fixture_reader']
        with tempfile.TemporaryDirectory() as scope:
            root=Path(scope)
            first,second=root/'reader-a',root/'reader-b'
            for reader in (first,second):
                reader.mkdir()
                (reader/'worker').write_bytes(reader.name.encode())
                (reader/'node_modules').symlink_to('/synthetic/external/dependencies')
            self.assertEqual(helper(first),{'inventorySha256':tree_inventory(first)['digest']})
            self.assertNotEqual(helper(first),helper(second))
            prior=helper(first)
            (first/'worker').write_bytes(b'substituted')
            self.assertNotEqual(prior,helper(first))

    def test_qualifier_sends_verified_reader_pin_in_clean_environment(self):
        pin='b'*64
        root={'device':1,'inode':2}
        def inspect_launch(*args,**kwargs):
            self.assertEqual(kwargs['env']['ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256'],pin)
            raise RuntimeError('synthetic launch inspected')
        with patch.dict(os.environ,{'ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256':'a'*64}), \
             patch.object(restore,'resolve_owned_node',return_value=Path('/synthetic/node')), \
             patch.object(restore,'verify_private'), \
             patch.object(restore,'receipt_channel',return_value=nullcontext((10,None))), \
             patch.object(restore.subprocess,'run',side_effect=inspect_launch):
            with self.assertRaisesRegex(RuntimeError,'synthetic launch inspected'):
                restore.run_qualifier(Path('/synthetic/release'),{'custodyStage':'/synthetic/stage'},[],{'root':root,'entries':{}},None,pin)

    def test_capture_reports_only_a_recognized_diagnostic(self):
        cases = (
            (b'private fixture path\nPORTABLE_CAPTURE_FAILURE=coding-unsettled\n', 'work that has not settled'),
            (b'PORTABLE_CAPTURE_FAILURE=coding-history\n', 'Coding history could not be verified'),
            (b'PORTABLE_CAPTURE_FAILURE=private fixture path\n', 'did not return a verified result'),
            (b'private fixture path\n', 'did not return a verified result'),
        )
        for stderr, expected in cases:
            process = SimpleNamespace(returncode=1, stdout=b'', stderr=stderr)
            receive = lambda: self.fail('A failed capture must not receive a success receipt.')
            with self.subTest(stderr=stderr), \
                 patch.object(offline, 'resolve_owned_node', return_value=Path('/synthetic/node')), \
                 patch.object(offline, 'receipt_channel', return_value=nullcontext((10, receive))), \
                 patch.object(offline.subprocess, 'run', return_value=process) as run:
                with self.assertRaisesRegex(ValueError, expected) as failure:
                    offline.capture_stage(Path('/synthetic/release'), Path('/synthetic/stage'), [], {'sha256': 'a' * 64}, {},'b'*64)
                self.assertNotIn('private fixture path', str(failure.exception))
                self.assertEqual(run.call_args.kwargs['stderr'], offline.subprocess.PIPE)

    def test_approved_folder_and_stopped_source_are_actual_archive_authority(self):
        for scenario in ('ordinary', 'deny', 'foreign-before', 'foreign-after', 'replace', 'in-place', 'hardlink', 'symlink', 'partial'):
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory(prefix='zeroos-portable-export-') as temporary:
                self.exercise_export(Path(temporary).resolve(), scenario)

    def exercise_export(self, home, scenario):
        release, folder = home / 'release', home / 'Backups'
        workspace = home / 'workspace'
        configuration, root = workspace / '.zeroos', workspace / 'Data'
        for directory in (release, configuration, root, folder):
            directory.mkdir(parents=True)
        selected = dict(root=str(root), workspaceParent=str(workspace), configurationDirectory=str(configuration), home=str(home))
        lifecycle = {'sha256': 'a' * 64}
        captured_path = None

        class Channel:
            def send(self, value):
                self.last = value

            def receive(self, _deadline):
                if scenario == 'deny':
                    return {}
                return dict(action='apply', digest=self.last['digest'], nonce=self.last['binding']['nonce'])

            def live(self, _deadline=None):
                pass

        def capture(_release, stage, held, marker, expected, inventory_pin):
            self.assertEqual(inventory_pin,'b'*64)
            nonlocal captured_path
            captured_path = stage
            self.assertEqual(held, [3, 4, 5, 6])
            self.assertEqual(marker, lifecycle)
            owned = record(expected)
            owned['entries']['Data'] = directory_record(stage / 'Data')
            owned['entries']['Data/content'] = facts(exclusive_file(stage / 'Data/content', b'stopped disposable content'))
            if scenario == 'partial':
                raise ValueError('synthetic interrupted capture')
            owned['entries']['INFO.json'] = facts(exclusive_file(stage / 'INFO.json', json.dumps(dict(
                version=1, capturedAt='2026-11-14T08:00:00Z', contentLayoutVersion=2, service='none')).encode()))
            if scenario == 'foreign-before':
                (stage / 'foreign').write_text('synthetic unrelated file')
            return owned, {'models': 1, 'desktop-metadata': 2}

        node = shutil.which('node')
        channel = Channel()
        def seal(release, stage, destination, check):
            code = seal_backup(release, stage, destination, check, node=node)
            content = stage / 'Data/content'
            if scenario == 'foreign-after':
                (stage / 'foreign').write_text('synthetic unrelated file')
            elif scenario == 'replace':
                content.rename(home / 'retained-created')
                content.write_text('replacement')
            elif scenario == 'in-place':
                content.write_bytes(b'changed disposable content')
            elif scenario == 'hardlink':
                os.link(content, home / 'external-link')
            elif scenario == 'symlink':
                content.rename(home / 'retained-created')
                content.symlink_to(home / 'retained-created')
            return code

        with patch.object(offline, 'stopped_locks', return_value=nullcontext([3, 4, 5, 6])), \
             patch.object(identity_selection, 'select', return_value=selected), \
             patch.object(offline, 'clean_off', return_value=lifecycle), \
             patch.object(offline.recovery, 'require_clean_off', return_value=lifecycle), \
             patch.object(offline, 'capture_stage', side_effect=capture), \
             patch.object(offline, 'seal_backup', side_effect=seal):
            execute = lambda: offline.export_archive(channel, release, {'folder': str(folder)}, selected, {'inventorySha256':'b'*64})
            if scenario in ('deny', 'foreign-before', 'partial'):
                with self.assertRaises(ValueError):
                    execute()
                self.assertFalse(list(folder.iterdir()))
                if scenario == 'deny':
                    self.assertFalse(list(configuration.iterdir()))
                elif scenario == 'partial':
                    self.assertEqual((captured_path / 'Data/content').read_bytes(), b'stopped disposable content')
                else:
                    self.assertEqual((captured_path / 'foreign').read_text(), 'synthetic unrelated file')
                return
            result = execute()
        archive = Path(result['archive'])
        self.assertEqual(archive.parent, folder)
        self.assertEqual(result['privateStageRetained'], scenario != 'ordinary')
        self.assertEqual(result['excludedPaths'], {'models': 1, 'desktop-metadata': 2})
        self.assertEqual(captured_path.exists(), scenario != 'ordinary')
        if scenario == 'foreign-after':
            self.assertEqual((captured_path / 'foreign').read_text(), 'synthetic unrelated file')
        self.assertNotIn(result['recoveryCode'].encode(), archive.read_bytes())
        restored = home / 'isolated'
        stage_archive(release, archive, restored, result['recoveryCode'], node=node)
        self.assertEqual((restored / 'Data/content').read_bytes(), b'stopped disposable content')

    def test_unlinked_receipt_grammar_rejects_incomplete_and_aliased_records(self):
        cases = (b'', b'{', b'{"version":1,"version":1,"root":"1:2","entries":{}}',
                 b'{"version":true,"root":"1:2","entries":{}}',
                 b'{"version":1,"root":"01:2","entries":{}}',
                 b'{"version":1,"root":"1:2","entries":{"F":{"kind":"directory","id":"1:3"},"f":{"kind":"directory","id":"1:4"}}}')
        with tempfile.TemporaryDirectory(prefix='zeroos-portable-receipt-') as temporary:
            for raw in cases:
                with self.subTest(raw=raw), receipt_channel(temporary, 0, 1, 2) as (fd, read):
                    os.write(fd, raw)
                    with self.assertRaises(ValueError):
                        read()


class Restore(unittest.TestCase):
    def test_actual_authenticated_restore_actor_preserves_staging_and_publication_custody(self):
        cases = ('approve', 'deny', 'bad-code', 'after-data-rename', 'archive-foreign',
                 'data-foreign', 'data-drift', 'custody-foreign', 'custody-replaced', 'journal-pending', 'published-relocated')
        for scenario in cases:
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory(prefix='zeroos-portable-restore-') as temporary:
                self.exercise_restore(Path(temporary).resolve(), scenario)

    def exercise_restore(self, home, scenario):
        release, workspace = home / 'release', home / 'workspace'
        config, data = workspace / '.zeroos', workspace / 'data'
        plaintext = home / 'original-staging'
        for directory in (release, config, data / 'identity', plaintext / 'Data/identity', plaintext / 'Service/legacy'):
            directory.mkdir(parents=True)
        selected = dict(root=str(data), workspaceParent=str(workspace), configurationDirectory=str(config), home=str(home))
        selector = json.dumps({'dataRoot': str(data), 'layoutVersion': 2}).encode()
        (config / 'config.json').write_bytes(selector)
        (config / 'last-session.json').write_text('{"schemaVersion":1,"state":"clean"}')
        (plaintext / 'Service/config.json').write_bytes(selector)
        identity = dict(schemaVersion=2, kind='zeroos-identity', storeId='synthetic-restore', epoch=1)
        for root, operation in ((data, None), (plaintext / 'Data', '11234567-1234-4567-a123-123456789abc')):
            (root / 'identity/store.json').write_text(json.dumps(identity))
            (root / 'identity/restore-promotion.json').write_text(json.dumps(dict(
                schemaVersion=1, kind='zeroos-identity-restore', storeId=identity['storeId'],
                epoch=1 if operation else 0, operationId=operation)))
        (data / 'previous').write_bytes(b'retain previous data')
        (plaintext / 'Data/verified').write_bytes(b'authenticated data')
        for name in ('certificate.pem', 'private-key.pem', 'intermediate.pem', 'intermediate-key.pem'):
            (plaintext / 'Service/legacy' / name).write_bytes(b'disposable legacy custody')
        (plaintext / 'INFO.json').write_text(json.dumps(dict(version=1, capturedAt='2026-11-14T08:00:00Z',
                                                            contentLayoutVersion=2, service='legacy')))
        archive = home / 'zeroOS-portable-backup-20261114-080000.zeroosbackup'
        node = shutil.which('node')
        code = seal_backup(release, plaintext, archive, lambda: None, node=node)
        ciphertext = archive.read_bytes()

        def staged():
            private = next(workspace.glob('.zeroos-portable-archive-*'), None)
            moved = next(workspace.glob('.zeroos-portable-stage-*'), None)
            custody = next(config.glob('.portable-custody-*'), None)
            return private, moved, custody

        class Channel:
            def send(self, value):
                self.last = value

            def receive(self, _deadline):
                private, moved, custody = staged()
                if scenario == 'archive-foreign':
                    (private / 'unrelated').write_bytes(b'extra archive')
                if scenario == 'data-foreign':
                    (moved / 'unrelated').write_bytes(b'extra Data')
                if scenario == 'data-drift':
                    (moved / 'verified').write_bytes(b'changed Data')
                if scenario == 'custody-foreign':
                    (custody / 'unrelated').write_bytes(b'extra custody')
                if scenario == 'custody-replaced':
                    path = custody / 'private-ca/pki/authorities/local/root.crt'
                    path.rename(home / 'original-certificate')
                    path.write_bytes(b'replacement')
                if scenario in ('approve', 'journal-pending', 'published-relocated'):
                    return dict(action='apply', digest=self.last['digest'], nonce=self.last['binding']['nonce'], trustCleared=True)
                return {}

            def live(self, _deadline=None):
                pass

        def qualify(*_args):
            self.assertEqual(_args[-1],'b'*64)
            self.assertTrue((staged()[0] / 'ZeroOS/verified').is_file())
            self.assertFalse((staged()[0] / 'Data').exists())
            if scenario == 'after-data-rename':
                raise ValueError('synthetic refusal after archive Data move')
            return False

        def transition(config, workspace, record, check):
            def fail(label):
                if scenario == 'journal-pending' and label == 'publishing':
                    raise RuntimeError('synthetic interruption under a pending journal')
            outcome = run_transition(config, workspace, record, check=check, fault=fail)
            if scenario == 'published-relocated':
                data.rename(Path(record['stage']))
                for unit in record['custody']:
                    Path(unit['destination']).rename(Path(unit['source']))
            return outcome

        from portable_backup_transport import stage_archive as unpack
        def stage_archive(*args, **options):
            return unpack(*args, node=node, **options)

        channel = Channel()
        wrong = 'A' * 43 if code != 'A' * 43 else 'B' * 43
        request = {'archive': str(archive), 'destination': str(data), 'recoveryCode': wrong if scenario == 'bad-code' else code}
        with patch.object(restore, 'stopped_locks', return_value=nullcontext([])), \
             patch.object(identity_selection, 'select', return_value=selected), \
             patch.object(restore.recovery, 'require_services_absent'), \
             patch.object(restore, 'stage_archive', side_effect=stage_archive), \
             patch.object(restore, 'run_qualifier', side_effect=qualify), \
             patch.object(restore, 'run_transition', side_effect=transition):
            if scenario in ('approve', 'published-relocated'):
                self.assertEqual(restore.restore_archive(channel, release, request, selected, {'inventorySha256':'b'*64})['state'], 'completed')
            else:
                expected = {'bad-code': 'authentication', 'after-data-rename': 'refusal after archive Data move',
                            'journal-pending': 'pending journal'}.get(scenario, 'approval or remembered-key clearance')
                with self.assertRaisesRegex((ValueError, InventoryError, RuntimeError), expected):
                    restore.restore_archive(channel, release, request, selected, {'inventorySha256':'b'*64})
        private, moved, custody = staged()
        self.assertEqual(archive.read_bytes(), ciphertext)
        if scenario == 'approve':
            self.assertEqual((data / 'verified').read_bytes(), b'authenticated data')
            retained, = workspace.glob('.zeroos-portable-retained-*')
            self.assertEqual((retained / 'previous').read_bytes(), b'retain previous data')
            self.assertEqual((workspace / 'private-ca/pki/authorities/local/root.crt').read_bytes(), b'disposable legacy custody')
        elif scenario == 'published-relocated':
            retained, = workspace.glob('.zeroos-portable-retained-*')
            self.assertEqual((retained / 'previous').read_bytes(), b'retain previous data')
        else:
            self.assertEqual((data / 'previous').read_bytes(), b'retain previous data')
        if scenario == 'archive-foreign':
            self.assertEqual((private / 'unrelated').read_bytes(), b'extra archive')
        else:
            self.assertIsNone(private)
        if scenario == 'data-foreign':
            self.assertEqual((moved / 'unrelated').read_bytes(), b'extra Data')
        elif scenario == 'data-drift':
            self.assertEqual((moved / 'verified').read_bytes(), b'changed Data')
        elif scenario == 'journal-pending':
            self.assertTrue((config / drives.PENDING_JOURNAL).is_file())
            self.assertEqual((moved / 'verified').read_bytes(), b'authenticated data')
        elif scenario == 'published-relocated':
            self.assertEqual((moved / 'verified').read_bytes(), b'authenticated data')
        else:
            self.assertIsNone(moved)
        if scenario == 'custody-foreign':
            self.assertEqual((custody / 'unrelated').read_bytes(), b'extra custody')
        elif scenario == 'custody-replaced':
            self.assertEqual((custody / 'private-ca/pki/authorities/local/root.crt').read_bytes(), b'replacement')
        elif scenario in ('journal-pending', 'published-relocated'):
            self.assertEqual((custody / 'private-ca/pki/authorities/local/root.crt').read_bytes(), b'disposable legacy custody')
        else:
            self.assertIsNone(custody)


if __name__ == '__main__':
    unittest.main()
