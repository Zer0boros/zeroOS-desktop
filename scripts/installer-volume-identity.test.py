"""Qualify the installer's APFS object observations on generated, disposable disk images."""
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest

import installer_volume_identity as identity


Images = runpy.run_path(str(Path(__file__).with_name('installer-external-root.test.py')))['Images']


class VolumeTests(unittest.TestCase):
    def test_public_system_data_mount(self):
        mount = Path('/System/Volumes/Data')
        with identity.system_data_volume() as volume:
            root = volume.identity_at(mount)
            self.assertEqual(volume.mount_identity(), root)
            self.assertGreater(root[0], 0)
            self.assertEqual(root[1], mount.lstat().st_ino)
        with self.assertRaises(ValueError):
            volume.mount_identity()
        print('PASS: the public installer API recognizes the system Data mount.', flush=True)

    def test_remount_and_slot_boundaries(self):
        if sys.platform != 'darwin' or os.getuid() == 0:
            self.fail('Use a non-root macOS login for this disposable APFS check.')
        with tempfile.TemporaryDirectory(dir='/private/tmp', prefix='zeroos-external-test-') as folder:
            primary, other = Images(Path(folder)), Images(Path(folder))
            image, reserve = primary.create(), other.create()
            with primary.attach(image) as data, identity._opened_volume(primary.mount) as volume:
                data.mkdir(parents=True, mode=0o700)
                old_device = data.stat().st_dev
                slot = data/'inventory'
                slot.write_bytes(b'synthetic')
                with slot.open('rb') as held:
                    original = volume.identity(held.fileno())
                    self.assertEqual(original, volume.identity_at(slot))
                    self.assertTrue(all(type(number) is int for number in original))
                    self.assertGreater(original[0], 0)
                    self.assertLess(original[0], 1 << 128)
                    self.assertEqual(original[1], slot.stat().st_ino)
                    slot.rename(data/'kept')
                    self.assertIsNone(volume.identity_at(slot))
                    slot.write_bytes(b'synthetic')
                    self.assertNotEqual(original, volume.identity_at(slot))
                    self.assertEqual(original, volume.identity(held.fileno()))
                root = volume.mount_identity()
                self.assertEqual(root, volume.identity_at(primary.mount))
                directory = volume.identity_at(data)
                (data/'alias').symlink_to(slot)
                with self.assertRaises((OSError, ValueError)):
                    volume.identity_at(data/'alias')
                (data/'alias-parent').symlink_to(data, target_is_directory=True)
                with self.assertRaises((OSError, ValueError)):
                    volume.identity_at(data/'alias-parent'/'inventory')
                os.link(slot, data/'hardlink')
                with self.assertRaises(ValueError):
                    volume.identity_at(slot)
                with self.assertRaises(FileNotFoundError):
                    volume.identity_at(data/'missing-parent'/'child')
                with self.assertRaises(ValueError):
                    with identity._opened_volume(data):
                        self.fail('An arbitrary directory is not a mount root.')
            with other.attach(reserve) as alternate, identity._opened_volume(other.mount) as foreign:
                alternate.mkdir(parents=True, mode=0o700)
                foreign_root = foreign.identity_at(other.mount)
                self.assertEqual(foreign_root[1], root[1])
                self.assertNotEqual(foreign_root[0], root[0])
                with primary.attach(image) as data, identity._opened_volume(primary.mount) as current:
                    self.assertNotEqual(data.stat().st_dev, old_device)
                    self.assertEqual(current.mount_identity(), root)
                    self.assertEqual(current.identity_at(data), directory)
                    self.assertEqual(current.identity_at(data/'kept'), original)
                    with self.assertRaises(ValueError):
                        current.identity_at(alternate)
            self.assertFalse(os.path.lexists(primary.mount))
            self.assertFalse(os.path.lexists(other.mount))
        print('PASS: APFS object identities survived a real mount-device change.', flush=True)
        print('PASS: foreign volumes, replacement files and unsafe slot names were distinguished.', flush=True)


if __name__ == '__main__':
    if sys.argv[1:] != ['--qualify-disposable-identities']:
        raise SystemExit('Run only the explicit disposable volume identity qualification.')
    unittest.main(argv=[sys.argv[0], '-v'])
