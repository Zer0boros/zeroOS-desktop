"""REVIEW2 L3: the installer's atomic receipt write syncs the receipt's directory after the rename."""
import json, os, stat, sys, tempfile, unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parent))
import native_installation as ni


class ReceiptDurability(unittest.TestCase):
    def test_directory_fsync_follows_the_rename(self):
        with tempfile.TemporaryDirectory() as d:
            receipt = Path(d) / 'installation-x.json'; parent = os.stat(d); synced = []
            real = os.fsync
            def fsync(fd):
                info = os.fstat(fd)
                synced.append(('dir' if stat.S_ISDIR(info.st_mode) and info.st_ino == parent.st_ino else 'file', receipt.exists()))
                return real(fd)
            with mock.patch.object(ni.os, 'fsync', fsync):
                ni.write(receipt, {'state': 'prepared'})
            self.assertEqual(json.loads(receipt.read_text()), {'state': 'prepared'})
            self.assertEqual(synced, [('file', False), ('dir', True)])
            self.assertEqual(sorted(p.name for p in Path(d).iterdir()), ['installation-x.json'])


if __name__ == '__main__':
    unittest.main()
