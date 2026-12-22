"""X26 leftover-runtime remover on disposable homes (gate 2026-12-07-205-installer-remove §4.2, §5, §6)."""
from hashlib import sha256
import os
from pathlib import Path
import runpy
import shutil
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ASSEMBLY = runpy.run_path(str(Path(__file__).with_name('installer-runtime-assembly.test.py')))
RELEASE = ASSEMBLY['RELEASE']
UUID = 0x9389219c64b74d009a2956365911f41a


def tree(root):
    if not os.path.lexists(root):
        return None
    rows = {}
    for path in (root, *sorted(root.rglob('*'))):
        info = path.lstat()
        rows[str(path.relative_to(root))] = (info.st_ino, stat.S_IMODE(info.st_mode),
                                             path.read_bytes() if path.is_file() and not path.is_symlink() else None)
    return rows


class LeftoverRuntimeTests(unittest.TestCase):
    def setUp(self):
        import native_installation as installation
        from installer_runtime_fresh_stage import _stage_digest
        self.fixture = ASSEMBLY['BuildWorkspace'](self)
        result = self.fixture.assemble()
        self.manifest = {'releaseID': RELEASE, 'runtimeInventorySha256': result['runtimeInventorySha256']}
        self.package = (self.fixture.package, 'e'*64, 'a'*64+':'+'c'*40)
        self.home = self.fixture.root/'home'
        self.apps = self.fixture.root/'Applications'
        self.apps.mkdir()
        self.support = self.home/installation.SUPPORT
        self.mlx = self.support/'runtimes'/'mlx'
        self.mlx.mkdir(parents=True, mode=0o700)
        for folder in (self.support, self.support/'runtimes'):
            folder.chmod(0o700)
        self.volume = SimpleNamespace(identity=lambda fd: [UUID, os.fstat(fd).st_ino], mount_identity=lambda: [UUID, 1])
        fd = os.open(self.mlx, os.O_RDONLY | os.O_DIRECTORY)
        try:
            _stage_digest(self.fixture.package, self.manifest, fd, '0'*32, self.volume, self.volume.identity(fd))
        finally:
            os.close(fd)
        self.digest, = os.listdir(self.mlx)
        self.quarantine = self.support/'.zeroos-removing-runtimes'

    def check(self):
        import installer_leftover_runtime as leftover
        return leftover.inspect(self.home, self.apps, self.package, self.manifest, self.volume, 'zeroos-qualification')

    def remove(self, scope=None):
        import installer_leftover_runtime as leftover
        scope = self.check()[0] if scope is None else scope
        leftover.remove(self.home, self.apps, self.package, self.manifest, self.volume, 'zeroos-qualification', scope)

    def install_refuses(self):
        import installer_fresh_coordinator as coordinator
        owner = SimpleNamespace(package=self.package, manifest=self.manifest, support=self.support)
        with self.assertRaisesRegex(ValueError, 'earlier AI runtime'):
            coordinator._FreshCoordinator._fresh_runtime(owner)

    def assert_clean(self):
        self.assertEqual(sorted(os.listdir(self.support)), [])

    def test_exact_leftover_is_removed_and_nothing_else(self):
        (self.support/'installation.lock').write_bytes(b'')
        (self.support/'installation.lock').chmod(0o600)
        before = tree(self.fixture.package)
        scope, state = self.check()
        self.assertRegex(scope, '^[0-9a-f]{64}$')
        self.assertEqual(state['items']['digest'], self.digest)
        self.remove(scope)
        self.assertEqual(sorted(os.listdir(self.support)), ['installation.lock'])
        self.assertEqual(tree(self.fixture.package), before)

    def test_interrupted_removal_resumes_and_install_refuses_meanwhile(self):
        import installer_leftover_runtime as leftover
        real_unlink, real_rmdir, real_rename = os.unlink, os.rmdir, leftover._rename_restore_exclusive
        files = sum(1 for p in (self.support/'runtimes').rglob('*') if not p.is_dir())
        for name in ('after the rename', 'after the first unlink', 'after the third unlink', 'before the last rmdir'):
            with self.subTest(name):
                self.setUp()
                calls = []
                def counted(real, kind):
                    def call(*args, **kwargs):
                        if kind == 'rmdir' and name == 'before the last rmdir' and args[0] == leftover.QUARANTINE:
                            raise InterruptedError('fixture power cut')
                        result = real(*args, **kwargs)
                        calls.append(kind)
                        if ((name == 'after the rename' and kind == 'rename')
                                or (name == 'after the first unlink' and calls.count('unlink') == 1)
                                or (name == 'after the third unlink' and calls.count('unlink') == 3)):
                            raise InterruptedError('fixture power cut')
                        return result
                    return call
                with (patch.object(leftover, '_rename_restore_exclusive', side_effect=counted(real_rename, 'rename')),
                      patch.object(os, 'unlink', side_effect=counted(real_unlink, 'unlink')),
                      patch.object(os, 'rmdir', side_effect=counted(real_rmdir, 'rmdir'))):
                    with self.assertRaises(InterruptedError):
                        self.remove()
                self.assertTrue(self.quarantine.is_dir())
                self.assertFalse(os.path.lexists(self.support/'runtimes'))
                self.install_refuses()
                scope, state = self.check()
                self.assertEqual(state['top'], leftover.QUARANTINE)
                self.remove(scope)
                self.assert_clean()
        self.assertGreater(files, 3)

    def test_resume_refuses_an_entry_not_in_the_signed_rows(self):
        import installer_leftover_runtime as leftover
        real = os.unlink
        def stop(*args, **kwargs):
            real(*args, **kwargs)
            raise InterruptedError('fixture power cut')
        with patch.object(os, 'unlink', side_effect=stop), self.assertRaises(InterruptedError):
            self.remove()
        digest = self.quarantine/'mlx'/self.digest
        for name, change, undo in (
                ('extra file', lambda: (digest/'notes.txt').write_bytes(b'x'), lambda: (digest/'notes.txt').unlink()),
                ('runtimes beside the quarantine', lambda: (self.support/'runtimes').mkdir(mode=0o700),
                 lambda: (self.support/'runtimes').rmdir())):
            with self.subTest(name):
                change()
                before = tree(self.support)
                with self.assertRaises(leftover.RemoveRefusal):
                    self.check()
                with self.assertRaises(leftover.RemoveRefusal):
                    self.remove('0'*64)
                self.assertEqual(tree(self.support), before)
                undo()
        self.remove()
        self.assert_clean()

    def test_resume_refuses_a_same_size_file_with_one_changed_byte(self):
        import installer_leftover_runtime as leftover
        rename = leftover._rename_restore_exclusive
        def stop_after_rename(*args, **kwargs):
            rename(*args, **kwargs)
            raise InterruptedError('fixture power cut')
        with patch.object(leftover, '_rename_restore_exclusive', side_effect=stop_after_rename):
            with self.assertRaises(InterruptedError):
                self.remove()
        scope, state = self.check()
        self.assertEqual(state['top'], leftover.QUARANTINE)
        folder = self.quarantine/'mlx'/self.digest
        member = next(path for path in sorted(folder.rglob('*'))
                      if path.is_file() and not path.is_symlink() and path.stat().st_size)
        info, raw = member.stat(), member.read_bytes()
        member.chmod(stat.S_IMODE(info.st_mode) | stat.S_IWUSR)
        member.write_bytes(bytes([raw[0] ^ 1]) + raw[1:])
        member.chmod(stat.S_IMODE(info.st_mode))
        actual = member.stat()
        self.assertEqual((actual.st_ino, actual.st_size, actual.st_mode), (info.st_ino, info.st_size, info.st_mode))
        before = tree(self.support)
        with self.assertRaises(leftover.RemoveRefusal):
            self.check()
        with self.assertRaises(leftover.RemoveRefusal):
            self.remove(scope)
        self.assertEqual(tree(self.support), before)

    def test_deletion_stops_on_a_swapped_directory_and_keeps_it(self):
        import installer_leftover_runtime as leftover
        scope, _ = self.check()
        real = os.unlink
        swapped = []
        def swap(*args, **kwargs):
            if not swapped:
                # Another process replaces a not yet visited folder with an identical copy (a new file ID).
                site = sorted(p for p in (self.quarantine/'mlx'/self.digest).rglob('*') if p.is_dir())[-1]
                swapped.append(site)
                site.parent.chmod(0o755)
                old = site.with_name(site.name+'.old')
                site.rename(old)
                shutil.copytree(old, site, symlinks=True)
            return real(*args, **kwargs)
        with patch.object(os, 'unlink', side_effect=swap), self.assertRaises(leftover.RemoveRefusal):
            self.remove(scope)
        self.assertTrue(swapped[0].is_dir())
        self.assertTrue(self.quarantine.is_dir())

    def test_rmdir_proved_by_name_absence(self):
        import installer_leftover_runtime as leftover
        with patch.object(os, 'rmdir', return_value=None), self.assertRaises(leftover.RemoveRefusal):
            self.remove()
        self.assertTrue(self.quarantine.is_dir())

    def test_runtimes_swapped_between_locked_check_and_rename_stops(self):
        import installer_leftover_runtime as leftover
        real = leftover._rename_restore_exclusive
        foreign = self.fixture.root/'foreign'
        foreign.mkdir(mode=0o700)
        (foreign/'notes.txt').write_bytes(b'owner notes')
        def swap(*args):
            (self.support/'runtimes').rename(self.fixture.root/'original-runtimes')
            foreign.rename(self.support/'runtimes')
            return real(*args)
        with patch.object(leftover, '_rename_restore_exclusive', side_effect=swap):
            with self.assertRaises(leftover.RemoveRefusal):
                self.remove()
        # Nothing deleted, no rename back; the next Check cannot prove the quarantine and refuses.
        self.assertEqual((self.quarantine/'notes.txt').read_bytes(), b'owner notes')
        self.assertFalse(os.path.lexists(self.support/'runtimes'))
        self.assertTrue((self.fixture.root/'original-runtimes'/'mlx'/self.digest).is_dir())
        with self.assertRaises(leftover.RemoveRefusal):
            self.check()


if __name__ == '__main__':
    unittest.main()
