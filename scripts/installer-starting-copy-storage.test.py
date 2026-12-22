"""N3 kept-manifest write and read after interruption and a disposable APFS remount."""
from hashlib import sha256
import os
from pathlib import Path
import runpy
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch

import backup_inventory
from installer_fresh import write_kept_manifest
from installer_starting_release import _read_kept
from native_installation import SUPPORT


Images = runpy.run_path(str(Path(__file__).with_name('installer-external-root.test.py')))['Images']


class Interrupted(BaseException):
    pass


class StartingCopyStorageTests(unittest.TestCase):
    def test_kept_copy_replays_and_keeps_custody_across_remount(self):
        if sys.platform != 'darwin' or os.getuid() == 0:
            self.fail('Use a non-root macOS login for explicit disposable storage qualification.')
        raw = b'{"fixture":"synthetic manifest"}\n'
        digest = sha256(raw).hexdigest()
        with tempfile.TemporaryDirectory(dir='/private/tmp', prefix='zeroos-external-test-') as name:
            primary, reserve = Images(Path(name)), Images(Path(name))
            image, blank = primary.create(), reserve.create()
            with primary.attach(image) as home:
                support = home/SUPPORT
                support.mkdir(parents=True, mode=0o700)
                folder = support/'installer-starting'
                final = folder/(digest+'.json')
                partial = folder/('.'+digest+'.json.partial')
                old_device = support.stat().st_dev
                parent_id = support.stat().st_ino
                fsync = os.fsync

                def interrupt_before_parent_sync(fd):
                    if os.fstat(fd).st_ino == parent_id:
                        raise Interrupted()
                    return fsync(fd)

                with patch('os.fsync', side_effect=interrupt_before_parent_sync), self.assertRaises(Interrupted):
                    write_kept_manifest(support, digest, raw)
                self.assertTrue(folder.is_dir())
                self.assertFalse(os.path.lexists(partial))
                self.assertFalse(os.path.lexists(final))

                rename = backup_inventory._rename_restore_exclusive
                folder_id = folder.stat().st_ino
                events = []

                def record_sync(fd):
                    fsync(fd)
                    events.append(('fsync', os.fstat(fd).st_ino))

                def interrupt_after_publish(*args):
                    self.assertIn(('fsync', parent_id), events)
                    rename(*args)
                    events.append(('publish', folder_id))
                    raise Interrupted()

                with patch('os.fsync', side_effect=record_sync), \
                        patch.object(backup_inventory, '_rename_restore_exclusive', side_effect=interrupt_after_publish), \
                        self.assertRaises(Interrupted):
                    write_kept_manifest(support, digest, raw)
                self.assertFalse(os.path.lexists(partial))
                self.assertEqual(final.read_bytes(), raw)
                self.assertEqual(events[-1], ('publish', folder_id))

                events.clear()
                with patch('os.fsync', side_effect=record_sync):
                    write_kept_manifest(support, digest, raw)
                self.assertEqual(events, [('fsync', parent_id), ('fsync', folder_id)])
                original_id = final.stat().st_ino

            with reserve.attach(blank), primary.attach(image) as home:
                support = home/SUPPORT
                folder = support/'installer-starting'
                final = folder/(digest+'.json')
                self.assertNotEqual(support.stat().st_dev, old_device)
                self.assertEqual(_read_kept(home, digest), raw)
                self.assertEqual(final.name, digest+'.json')
                directory, kept = folder.lstat(), final.lstat()
                self.assertEqual(directory.st_ino, folder_id)
                self.assertEqual((kept.st_ino, kept.st_uid, kept.st_nlink), (original_id, os.getuid(), 1))
                self.assertEqual((stat.S_IMODE(directory.st_mode), stat.S_IMODE(kept.st_mode)), (0o700, 0o600))
            self.assertFalse(os.path.lexists(primary.mount))
            self.assertFalse(os.path.lexists(reserve.mount))
        print('PASS: the same private kept manifest survived interrupted publication and an APFS device-number change.',
              flush=True)


if __name__ == '__main__':
    if sys.argv[1:] != ['--qualify-disposable-starting-copy']:
        raise SystemExit('Run only the explicit disposable kept-manifest qualification.')
    unittest.main(argv=[sys.argv[0], '-v'])
