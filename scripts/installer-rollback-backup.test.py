"""Read-only installer rollback admission with disposable 69194-format fixtures."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import backup_inventory as inventory
import installer_rollback_backup as guard


NAME = 'zeroOS-data-backup-20261124-160000'
STAMP = '2026-11-24T16:00:00.000Z'
NOW = datetime(2026, 11, 24, 16, 3, tzinfo=timezone.utc)
OLD_EXCLUSIONS = ('runtime/ (unless --include-runtime), .zeroos/last-session.json, models/, node_modules/, '
                  'source checkout, model/cache extensions (*.safetensors, *.mlx, *.gguf, *.bin, *.pt, '
                  '*.pth, *.onnx, *.ckpt, *.model)')


class RollbackBackupTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory(prefix='zeroos-installer-backup-test-', dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        home = Path(scratch.name)
        self.source = home/'data'
        self.configuration = home/'config'
        self.configuration.mkdir(mode=0o700)
        self.status_file = self.configuration/'backup-status.json'
        self.parent = home/'Backups'
        self.backup = self.parent/NAME
        self.data = self.backup/'ZeroOS'
        self.metadata = self.backup/'BACKUP-INFO.txt'
        self.asset = self.data/'assets/note.txt'
        self.selection = {'root': str(self.source), 'configurationDirectory': str(self.configuration)}

        for name in inventory.REQUIRED_DIRECTORIES:
            (self.data/name).mkdir(parents=True, exist_ok=True)
        for name in inventory.REQUIRED_JSON:
            (self.backup/name).write_text('{}\n', encoding='utf8')
        (self.data/'.zeroos-root').write_text('zeroOS\n')
        (self.data/'.zeroos-root.json').write_text('{"product":"zeroOS","layoutVersion":1,"createdAt":"2026-11-24T00:00:00Z"}\n')
        self.asset.write_text('rollback fixture\n')
        self.identity(self.source)
        self.identity(self.data, captured=True)
        self.metadata.write_text('zeroOS data backup\nbackupSchemaVersion=2\nscope=ZeroOS\n'
            f'createdAt={STAMP}\ndataRoot={self.source}\ncaptureMode=coherent-staging\n'
            'includedRuntime=0\nruntimeExcludedByDefault=1\nmodelsExcluded=1\nsourceCheckoutExcluded=1\n'
            f'lifecycleMarkerExcluded=1\nexcludedPaths={OLD_EXCLUSIONS}\n')
        self.remanifest()
        self.status = {'state':'succeeded', 'verification':'passed', 'backupName':NAME,
                       'lastBackupFolder':str(self.parent), 'startedAt':STAMP, 'capturedAt':STAMP,
                       'verifiedAt':'2026-11-24T16:01:00.000Z', 'finishedAt':'2026-11-24T16:02:00.000Z',
                       'verificationReceipts':{NAME:{'name':NAME, 'schemaVersion':1, 'result':'passed',
                         'capturedAt':STAMP, 'attemptedAt':STAMP, 'verifiedAt':'2026-11-24T16:01:00.000Z',
                         'artifactFingerprint':None}}}
        self.record_artifact()

    def identity(self, root, *, captured=False, store='fixture-store', epoch=2):
        directory = root/'identity'
        directory.mkdir(parents=True, exist_ok=True)
        (directory/'store.json').write_text(json.dumps(
            {'schemaVersion':10, 'kind':'zeroos-identity', 'storeId':store, 'epoch':epoch})+'\n')
        (directory/'restore-promotion.json').write_text(json.dumps(
            {'schemaVersion':1, 'kind':'zeroos-identity-restore', 'storeId':store, 'epoch':epoch if captured else 0,
             'operationId':'11111111-2222-3333-4444-555555555555' if captured else None})+'\n')

    def remanifest(self):
        (self.backup/'MANIFEST.sha256').unlink(missing_ok=True)
        inventory.create_manifest(self.backup)

    def write_status(self):
        self.status_file.write_text(json.dumps(self.status, indent=2)+'\n')
        self.status_file.chmod(0o600)

    def record_artifact(self):
        root = inventory.Identity.from_stat(self.backup.lstat())
        verified, _ = inventory.verify_backup(self.backup)
        self.status['verificationReceipts'][NAME]['artifactFingerprint'] = guard._legacy_fingerprint(
            root, verified, self.metadata.read_bytes(), (self.backup/'MANIFEST.sha256').read_bytes())
        self.write_status()

    def admit(self, now=NOW):
        return guard.require_69194_backup(self.selection, now=now)

    def refused(self, now=NOW):
        with self.assertRaises(guard.RollbackBackupRefusal) as result:
            self.admit(now)
        self.assertEqual(str(result.exception), guard.ROLLBACK_BACKUP_69194)

    def test_valid_recorded_full_legacy_backup_is_stable_and_read_only(self):
        initial = self.asset.stat()
        self.assertEqual(self.admit(), self.admit())
        self.assertEqual(self.asset.stat().st_mtime_ns, initial.st_mtime_ns)

    def test_missing_record_fails_before_archive_io(self):
        self.status_file.unlink()
        with patch.object(inventory, 'verify_backup', side_effect=AssertionError('no archive I/O')):
            self.refused()

    def test_successful_manual_reverification_keeps_the_original_capture_admissible(self):
        receipt = self.status['verificationReceipts'][NAME]
        receipt.update(attemptedAt='2026-11-24T16:02:15.000Z', verifiedAt='2026-11-24T16:02:45.000Z')
        self.write_status()
        self.admit()
        receipt['verifiedAt'] = '2026-11-24T16:03:01.000Z'
        self.write_status()
        self.refused()

    def test_stale_and_future_capture_are_refused(self):
        self.refused(datetime(2026, 11, 25, 16, 0, 1, tzinfo=timezone.utc))
        self.refused(datetime(2026, 11, 24, 15, 59, tzinfo=timezone.utc))
        with patch.object(inventory, 'verify_backup', side_effect=AssertionError('no archive I/O')):
            self.refused(datetime(2026, 11, 24, 16, 1, 30, tzinfo=timezone.utc))

    def test_recorded_verification_must_pass_and_match_capture(self):
        receipt = self.status['verificationReceipts'][NAME]
        for change in ({'result':'stale'}, {'capturedAt':'2026-11-24T16:00:10.000Z'}, {'artifactFingerprint':'invalid'}):
            with self.subTest(change=change):
                self.status['verificationReceipts'][NAME] = {**receipt, **change}
                self.write_status()
                self.refused()

    def test_capture_metadata_must_keep_legacy_format_and_match_the_record(self):
        original = self.metadata.read_text()
        for change in (original.replace(OLD_EXCLUSIONS, 'none'),
                       original.replace(STAMP, '2026-11-24T16:00:10.000Z'),
                       original.replace(str(self.source), '/synthetic/elsewhere')):
            with self.subTest():
                self.metadata.write_text(change)
                inventory.verify_backup(self.backup)
                self.refused()

    def test_configuration_only_backup_is_refused(self):
        config_copy = self.backup/'.zeroos'
        config_copy.mkdir()
        (config_copy/'config.json').write_text('{"layoutVersion":1}\n')
        self.metadata.write_text(self.metadata.read_text().replace('backupSchemaVersion=2', 'backupSchemaVersion=4')
                                 +'includedConfiguration=1\ncontentLayoutVersion=1\n')
        self.remanifest()
        inventory.verify_backup(self.backup)
        self.refused()

    def test_updated_inventory_cannot_bypass_old_model_exclusions(self):
        for name in ('assets/attachment.BIN', 'projects/demo/models/example.txt'):
            with self.subTest(name=name):
                new = self.data/name
                new.parent.mkdir(parents=True, exist_ok=True)
                new.write_text('valid on newer readers\n')
                self.remanifest()
                inventory.verify_backup(self.backup)
                self.refused()

    def test_checksum_mismatch_and_symlink_are_refused(self):
        self.asset.write_text('tampered\n')
        self.refused()
        self.asset.unlink()
        self.asset.symlink_to(self.source/'identity/store.json')
        self.refused()

    def test_archive_from_another_identity_or_a_previous_epoch_is_refused(self):
        for store,epoch,captured in (('different-fixture-store',2,True),
                                    ('fixture-store',1,True), ('fixture-store',2,False)):
            with self.subTest(store=store, epoch=epoch, captured=captured):
                self.identity(self.data, store=store, epoch=epoch, captured=captured)
                self.remanifest()
                self.refused()

    def test_backup_receipt_cannot_target_an_unsafe_folder_or_name(self):
        alias = self.parent.parent/'alias'
        alias.symlink_to(self.parent)
        self.status['lastBackupFolder'] = str(alias)
        self.write_status()
        self.refused()
        self.status['lastBackupFolder'] = str(self.source)
        self.write_status()
        self.refused()
        self.status['lastBackupFolder'] = str(self.parent)
        self.status['backupName'] = '..'
        self.write_status()
        self.refused()

    def test_unchanged_copy_with_a_different_inode_requires_a_new_verification(self):
        before = self.admit()
        retained_fixture = self.parent/'prior'
        self.backup.rename(retained_fixture)
        shutil.copytree(retained_fixture, self.backup)
        self.refused()
        self.record_artifact()
        self.assertNotEqual(before, self.admit())

    def test_archive_restamp_invalidates_the_recorded_fingerprint(self):
        self.admit()
        metadata = self.metadata.stat()
        os.utime(self.metadata, ns=(metadata.st_atime_ns, metadata.st_mtime_ns+2_000_000_000))
        self.refused()

    def test_change_after_inventory_verification_is_refused(self):
        verify = inventory.verify_backup
        def race(path):
            result = verify(path)
            self.asset.write_text('replaced after verification\n')
            return result
        with patch.object(inventory, 'verify_backup', side_effect=race):
            self.refused()


if __name__ == '__main__':
    unittest.main()
