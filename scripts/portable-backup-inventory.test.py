#!/usr/bin/env python3
"""Routine-safe portable inventory tests. Only disposable paths; no services or keys."""
import io
import json
from pathlib import Path
import tempfile
import unittest
import shutil

from portable_backup_inventory import MAGIC, RECORD, InventoryError, stream_backup, unpack_backup
from portable_backup_transport import seal_backup, stage_archive


class PortableInventoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='zeroos-portable-fixture-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.source = self.root / 'original'
        (self.source / 'Data' / 'library').mkdir(parents=True)
        (self.source / 'Data' / 'library' / 'document').write_bytes(b'synthetic' * 8192)
        (self.source / 'Data' / 'runtime').mkdir()
        (self.source / 'Data' / 'runtime' / 'ledger.json').write_bytes(b'{"synthetic":true}')
        (self.source / 'INFO.json').write_text(json.dumps({
            'version': 1, 'capturedAt': '2026-11-14T07:00:00Z',
            'contentLayoutVersion': 2, 'service': 'none',
        }))

    def encode(self):
        output = io.BytesIO()
        stream_backup(self.source, output)
        return output.getvalue()

    def test_exact_relative_copy(self):
        content = self.encode()
        self.assertNotIn(str(self.root).encode(), content)
        destination = self.root / 'extracted'
        info = unpack_backup(io.BytesIO(content), destination)
        self.assertEqual(info['contentLayoutVersion'], 2)
        actual = destination / 'Data/library/document'
        self.assertEqual(actual.read_bytes(), b'synthetic' * 8192)
        self.assertEqual((destination / 'Data/runtime/ledger.json').read_bytes(), b'{"synthetic":true}')
        self.assertEqual(actual.stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.source / 'Data/library/document').read_bytes(), actual.read_bytes())

    def test_model_library_is_data_only_and_cannot_be_a_service_member(self):
        service = self.source/'Service'
        service.mkdir()
        (service/'config.json').write_bytes(b'{}')
        for version in (1, 2, 9):
            with self.subTest(version=version):
                raw = json.dumps({'version': version}).encode()
                (service/'model-library.json').write_bytes(raw)
                with self.assertRaises(InventoryError):
                    self.encode()
                (service/'model-library.json').unlink()
                (self.source/'Data/library/model-library.json').write_bytes(raw)
                target = self.root/('restored-'+str(version))
                unpack_backup(io.BytesIO(self.encode()), target)
                self.assertEqual((target/'Data/library/model-library.json').read_bytes(), raw)
                self.assertFalse((target/'Service/model-library.json').exists())

    def test_nested_model_names_and_binary_assets_round_trip(self):
        nested = self.source / 'Data/library/models'
        nested.mkdir()
        (nested / 'asset.safetensors').write_bytes(b'synthetic asset')
        (self.source / 'Data/runtime/archive.bin').write_bytes(b'synthetic binary')
        destination = self.root / 'extracted'
        unpack_backup(io.BytesIO(self.encode()), destination)
        self.assertEqual((destination / 'Data/library/models/asset.safetensors').read_bytes(), b'synthetic asset')
        self.assertEqual((destination / 'Data/runtime/archive.bin').read_bytes(), b'synthetic binary')
        (self.source / 'Data/models').mkdir()
        with self.assertRaisesRegex(InventoryError, 'excluded data path'):
            self.encode()

    def test_traversal_collision_missing_and_trailing_plaintext(self):
        def item(kind, name):
            path = name.encode()
            return RECORD.pack(kind, len(path), 0) + path
        malformed = (
            MAGIC + item(1, 'Data') + item(2, 'Data/../escape'),
            MAGIC + item(1, 'Data') + item(2, 'Data/A') + item(2, 'Data/a'),
            self.encode()[:-1],
            self.encode() + b'\0',
            self.encode().replace(b'synthetic', b'modified!', 1),
        )
        for index, content in enumerate(malformed):
            destination = self.root / f'target-{index}'
            with self.assertRaises(InventoryError):
                unpack_backup(io.BytesIO(content), destination)
            self.assertFalse(destination.exists())
        self.assertFalse((self.root / 'escape').exists())

    def test_streamed_transport_preserves_archive_and_refuses_existing_destination(self):
        node = shutil.which('node')
        self.assertIsNotNone(node)
        archive = self.root / 'zeroOS-portable-backup-20261114-070000.zeroosbackup'
        recovery_code = seal_backup(self.root, self.source, archive, lambda: None, node=node)
        before = archive.read_bytes()
        self.assertTrue(before.startswith(b'ZOSPORT1'))
        self.assertNotIn(b'synthetic' * 4, before)
        self.assertNotIn(recovery_code.encode(), before)
        other = self.root / 'restored'
        stage_archive(self.root, archive, other, recovery_code, node=node)
        self.assertEqual((other / 'Data/library/document').read_bytes(), b'synthetic' * 8192)
        self.assertEqual(archive.read_bytes(), before)
        with self.assertRaises(OSError):
            seal_backup(self.root, self.source, archive, lambda: None, node=node)
        self.assertEqual(archive.read_bytes(), before)
        with self.assertRaises(InventoryError):
            stage_archive(self.root, archive, other, recovery_code, node=node)
        self.assertEqual((other / 'Data/library/document').read_bytes(), b'synthetic' * 8192)
        wrong = self.root / 'wrong'
        with self.assertRaises(InventoryError):
            stage_archive(self.root, archive, wrong, 'A' * 43, node=node)
        self.assertFalse(wrong.exists())
        incomplete = self.root / 'zeroOS-portable-backup-20261114-070001.zeroosbackup'
        incomplete.write_bytes(before[:-45])
        unverified = self.root / 'unverified'
        with self.assertRaises(InventoryError):
            stage_archive(self.root, incomplete, unverified, recovery_code, node=node)
        self.assertFalse(unverified.exists())
        self.assertEqual(incomplete.read_bytes(), before[:-45])

    def test_source_link_or_missing_custody_refuses(self):
        link = self.source / 'Data/link'
        link.symlink_to(self.root)
        with self.assertRaises(InventoryError):
            self.encode()
        link.unlink()
        metadata = self.source / 'INFO.json'
        value = json.loads(metadata.read_text())
        value['service'] = 'p3'
        metadata.write_text(json.dumps(value))
        with self.assertRaises(InventoryError):
            self.encode()


if __name__ == '__main__':
    unittest.main()
