"""One-off D-A manifest custody and restart proof on a disposable predecessor."""
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import stat
import tempfile
import unittest
from unittest.mock import patch

import backup_inventory
import installer_69203_start_copy as oneoff
import installer_fresh
from installer_starting_release import _read_kept
from native_installation import SUPPORT


class PowerLoss(BaseException):
    pass


class StartingCopyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.support = self.home/SUPPORT
        self.support.mkdir(parents=True, mode=0o700)
        self.folder = self.support/'installer-starting'
        self.source = self.home/'source.json'
        self.profile = {'buildVersion': '69203', 'productCommit': '4'*40, 'productTree': '5'*40}
        self.raw = json.dumps({'releaseProfile': self.profile}, indent=2).encode()
        self.pin = sha256(self.raw).hexdigest()
        self.source.write_bytes(self.raw)
        self.source.chmod(0o644)
        self.final = self.folder/(self.pin+'.json')
        self.partial = self.folder/('.'+self.pin+'.json.partial')
        fixtures = runpy.run_path(str(Path(__file__).with_name('installer-release-description.test.py')))
        self.description = fixtures['release'](starts=[fixtures['private_row']() | self.profile |
                                                      {'manifestSHA256': self.pin}])
        self.description['target']['buildVersion'] = '69204'
        self.encode = fixtures['encoded']
        self.login = patch.object(oneoff, 'actual_account', return_value={'uid': os.getuid(), 'home': str(self.home)})
        self.login.start()
        self.addCleanup(self.login.stop)

    def invoke(self, *, real_pin=False, source=None):
        def run():
            return oneoff.prepare_start_copy(self.source if source is None else source, self.encode(self.description))
        if real_pin:
            return run()
        with patch.object(oneoff, 'PRIVATE_69203_SHA256', self.pin):
            return run()

    def assert_completed(self):
        self.assertEqual(self.invoke(), self.pin)
        self.assertEqual(_read_kept(self.home, self.pin), self.raw)
        self.assertEqual(stat.S_IMODE(self.folder.stat().st_mode), 0o700)
        self.assertEqual((stat.S_IMODE(self.final.stat().st_mode), self.final.stat().st_nlink,
                          self.final.stat().st_uid), (0o600, 1, os.getuid()))

    def test_only_the_fixed_predecessor_and_69204_transition_are_eligible(self):
        self.assertEqual(oneoff.PRIVATE_69203_SHA256,
                         '95843ed0298af15237157f86282a35297bc8e95d51e7f0dd22621c8aa090e73f')
        with self.assertRaises(ValueError):
            self.invoke(real_pin=True)
        for key, value in [('manifest', 'mac-or-carried'), ('adapter', None), ('productTree', 'f'*40)]:
            previous = self.description['starts'][0][key]
            self.description['starts'][0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.invoke()
            self.description['starts'][0][key] = previous
        self.description['target']['buildVersion'] = '69205'
        with self.assertRaises(ValueError):
            self.invoke()
        self.assertFalse(self.folder.exists())

    def test_source_digest_symlink_and_size_refuse_before_destination_creation(self):
        self.source.write_bytes(self.raw+b' ')
        with self.assertRaises(ValueError):
            self.invoke()
        self.source.write_bytes(self.raw)
        link = self.home/'link'
        link.symlink_to(self.source)
        with self.assertRaises((ValueError, OSError)):
            self.invoke(source=link)
        with self.source.open('wb') as stream:
            stream.truncate(installer_fresh.MAX_KEPT_MANIFEST+1)
        with self.assertRaises((ValueError, OSError)):
            self.invoke()
        self.assertFalse(self.folder.exists())

    def test_source_with_correct_fixture_digest_still_obeys_size_bound(self):
        self.raw += b' '*(installer_fresh.MAX_KEPT_MANIFEST+1-len(self.raw))
        self.pin = sha256(self.raw).hexdigest()
        self.description['starts'][0]['manifestSHA256'] = self.pin
        self.source.write_bytes(self.raw)
        with patch.object(oneoff, 'write_kept_manifest', side_effect=AssertionError('oversize reached writer')):
            with self.assertRaises((ValueError, OSError)):
                self.invoke()
        self.assertFalse(self.folder.exists())

    def test_final_copy_requires_single_link_regular_file_and_owner_only_mode(self):
        self.folder.mkdir(mode=0o700)
        bad = self.home/'bad-final'
        bad.write_bytes(self.raw)
        bad.chmod(0o600)
        self.final.symlink_to(bad)
        with self.assertRaises((ValueError, OSError)):
            self.invoke()
        self.assertTrue(self.final.is_symlink())
        self.final.unlink()
        os.link(bad, self.final)
        with self.assertRaises((ValueError, OSError)):
            self.invoke()
        self.assertEqual(self.final.stat().st_nlink, 2)
        self.final.unlink()
        self.final.write_bytes(self.raw)
        self.final.chmod(0o644)
        with self.assertRaises((ValueError, OSError)):
            self.invoke()
        self.assertEqual(stat.S_IMODE(self.final.stat().st_mode), 0o644)

    def test_interruption_after_directory_create_is_durable_on_rerun(self):
        sync = os.fsync
        parent = self.support.stat().st_ino
        def stop_before_sync(fd):
            if os.fstat(fd).st_ino == parent:
                raise PowerLoss()
            sync(fd)
        with patch('os.fsync', side_effect=stop_before_sync), self.assertRaises(PowerLoss):
            self.invoke()
        self.assertTrue(self.folder.is_dir())
        self.assertFalse(self.final.exists())
        events = []
        def synced(fd):
            sync(fd)
            events.append(os.fstat(fd).st_ino)
        with patch('os.fsync', side_effect=synced):
            self.assert_completed()
        self.assertLess(events.index(parent), events.index(self.final.stat().st_ino))
        self.assertLess(events.index(self.final.stat().st_ino), len(events)-1)
        self.assertEqual(events[-1], self.folder.stat().st_ino)

    def test_interruption_with_prefix_before_publish_retries(self):
        def torn(directory, name, raw, *, limit):
            fd = os.open(name, os.O_CREAT|os.O_EXCL|os.O_WRONLY, 0o600, dir_fd=directory)
            with os.fdopen(fd, 'wb') as handle:
                handle.write(raw[:len(raw)//2])
            raise PowerLoss()
        with patch.object(installer_fresh, '_write_fence_member', side_effect=torn), self.assertRaises(PowerLoss):
            self.invoke()
        self.assertEqual(self.partial.read_bytes(), self.raw[:len(self.raw)//2])
        self.assert_completed()
        self.assertFalse(self.partial.exists())

    def test_interruption_with_complete_temp_before_publish_retries(self):
        with patch.object(backup_inventory, '_rename_restore_exclusive', side_effect=PowerLoss), self.assertRaises(PowerLoss):
            self.invoke()
        self.assertEqual(self.partial.read_bytes(), self.raw)
        self.assert_completed()
        self.assertFalse(self.partial.exists())

    def test_interruption_after_publish_syncs_valid_final_without_reopening_source(self):
        rename = backup_inventory._rename_restore_exclusive
        def installed(*args):
            rename(*args)
            raise PowerLoss()
        with patch.object(backup_inventory, '_rename_restore_exclusive', side_effect=installed), self.assertRaises(PowerLoss):
            self.invoke()
        self.assertEqual(self.final.read_bytes(), self.raw)
        ino = self.final.stat().st_ino
        self.source.rename(self.home/'source-unavailable')
        sync = os.fsync
        events = []
        def synced(fd):
            sync(fd)
            events.append(os.fstat(fd).st_ino)
        with patch('os.fsync', side_effect=synced):
            self.assert_completed()
        self.assertIn(self.folder.stat().st_ino, events)
        self.assertEqual(ino, self.final.stat().st_ino)

    def test_bad_directory_and_invalid_final_are_kept(self):
        self.folder.mkdir(mode=0o755)
        self.folder.chmod(0o755)
        with self.assertRaises((ValueError, OSError)):
            self.invoke()
        self.assertEqual(stat.S_IMODE(self.folder.stat().st_mode), 0o755)
        self.folder.chmod(0o700)
        self.final.write_bytes(b'other')
        self.final.chmod(0o600)
        stamp = self.final.stat()
        with self.assertRaises(ValueError):
            self.invoke()
        self.assertEqual((self.final.read_bytes(), self.final.stat().st_ino), (b'other', stamp.st_ino))

    def test_file_errors_do_not_report_the_account_or_source_path(self):
        missing = self.home/'unavailable-source'
        link = self.home/'linked-source'
        link.symlink_to(self.source)
        for source in (missing, link):
            with self.subTest(source=source.name), self.assertRaises(ValueError) as caught:
                self.invoke(source=source)
            self.assertEqual(str(caught.exception), 'The starting manifest or its storage is unavailable.')
            self.assertTrue(caught.exception.__suppress_context__)
        self.assertFalse(self.folder.exists())

    def test_valid_json_final_with_wrong_digest_refuses_in_place(self):
        self.folder.mkdir(mode=0o700)
        content = self.raw + b' '
        self.final.write_bytes(content)
        self.final.chmod(0o600)
        before = self.final.stat()
        with self.assertRaises(ValueError):
            self.invoke()
        self.assertEqual((self.final.read_bytes(), self.final.stat().st_ino), (content, before.st_ino))

    def test_unsafe_partial_is_preserved_with_its_source(self):
        self.folder.mkdir(mode=0o700)
        outside = self.home/'other-file'
        outside.write_bytes(self.raw[:8])
        outside.chmod(0o600)
        for variant in ('mode', 'hardlink', 'symlink', 'long'):
            with self.subTest(variant=variant):
                if variant == 'hardlink':
                    os.link(outside, self.partial)
                elif variant == 'symlink':
                    self.partial.symlink_to(outside)
                else:
                    self.partial.write_bytes(self.raw[:8] if variant == 'mode' else self.raw + b'x')
                    self.partial.chmod(0o644 if variant == 'mode' else 0o600)
                before = self.partial.lstat()
                content = self.partial.read_bytes()
                with self.assertRaises((ValueError, OSError)):
                    self.invoke()
                after = self.partial.lstat()
                self.assertEqual((before.st_ino, before.st_mode, before.st_nlink),
                                 (after.st_ino, after.st_mode, after.st_nlink))
                self.assertEqual(self.partial.read_bytes(), content)
                self.assertEqual(outside.read_bytes(), self.raw[:8])
                self.assertFalse(self.final.exists())
                self.partial.unlink()

    def test_invalid_partial_is_preserved(self):
        self.folder.mkdir(mode=0o700)
        self.partial.write_bytes(b'not a prefix')
        self.partial.chmod(0o600)
        with self.assertRaises(ValueError):
            self.invoke()
        self.assertEqual(self.partial.read_bytes(), b'not a prefix')
        self.assertFalse(self.final.exists())

    def test_source_is_unnecessary_if_kept_copy_is_valid_but_row_still_must_match(self):
        self.assert_completed()
        self.source.rename(self.home/'absent')
        self.description['starts'][0]['productCommit'] = 'c'*40
        with self.assertRaises(ValueError):
            self.invoke()
        self.assertEqual(self.final.read_bytes(), self.raw)


if __name__ == '__main__':
    unittest.main()
