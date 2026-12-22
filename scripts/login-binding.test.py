"""Test custody of the create-once production login record in synthetic homes."""
from pathlib import Path
import os
import tempfile
import unittest
from unittest.mock import patch

from installer_maintenance_engine import canonical
from native_installation import SUPPORT, installation_lock


class LoginBindingTests(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory(dir='/private/tmp', prefix='zeroos-login-binding-')
        self.addCleanup(area.cleanup)
        self.home = Path(area.name)
        self.folder = self.home/SUPPORT
        self.folder.mkdir(mode=0o700, parents=True)
        self.path = self.folder/'login-binding.json'
        self.partial = self.folder/'.login-binding.json.partial'
        self.account = {'uid':os.getuid(), 'username':'installtester', 'home':str(self.home)}
        self.body = {**self.account, 'account':self.account['username'], 'kind':'zeroos-login-binding',
                     'schema':1, 'workspace':'zeroos-qualification'}
        del self.body['username']

    def write(self, path, data):
        path.write_bytes(data)
        path.chmod(0o600)

    def create(self, body=None):
        import login_binding
        with installation_lock(self.home, os.getuid()):
            return login_binding.create(self.body if body is None else body)

    def test_equal_replay_preserves_file_identity_and_canonical_bytes(self):
        from login_binding import expected_record, read
        self.assertEqual(expected_record(self.account, self.body['workspace']), self.body)
        self.assertEqual(self.create(), self.body)
        self.assertEqual(self.path.read_bytes(), canonical(self.body))
        before = self.path.lstat()
        self.assertEqual((before.st_mode & 0o777, before.st_uid, before.st_nlink), (0o600, os.getuid(), 1))
        self.assertEqual(self.create(), self.body)
        self.assertTrue(os.path.samestat(before, self.path.lstat()))
        self.assertEqual(read(self.body), self.body)
        self.assertFalse(self.partial.exists())

    def test_read_refuses_missing_rooted_wrong_login_and_wrong_workspace(self):
        from login_binding import LoginBindingError, expected_record, read
        with self.assertRaises(LoginBindingError):
            read(self.body)
        with self.assertRaises(LoginBindingError):
            expected_record({**self.account,'uid':0},self.body['workspace'])
        self.create()
        for expected in ({**self.body,'account':'different'}, {**self.body,'workspace':'different'}):
            with self.subTest(expected=expected['workspace']), self.assertRaises(LoginBindingError):
                read(expected)

    def test_reader_and_writer_create_nothing_when_the_support_folder_is_absent(self):
        from login_binding import LoginBindingError, create, read
        self.folder.rmdir()
        before = sorted(self.home.rglob('*'))
        # The lock owner normally creates the support folder independently. Exercise the module directly.
        for operation in (read, create):
            with self.subTest(operation=operation.__name__):
                with self.assertRaises(LoginBindingError):
                    operation(self.body)
                self.assertEqual(sorted(self.home.rglob('*')), before)

    def test_equal_record_retires_only_a_custodied_partial_prefix(self):
        from login_binding import LoginBindingError
        raw = canonical(self.body)
        self.create()
        before = self.path.lstat()
        for partial, valid in ((raw[:19], True), (b'unrelated bytes', False)):
            with self.subTest(valid=valid):
                self.write(self.partial, partial)
                if valid:
                    self.assertEqual(self.create(), self.body)
                    self.assertFalse(self.partial.exists())
                else:
                    with self.assertRaises(LoginBindingError):
                        self.create()
                    self.assertEqual(self.partial.read_bytes(), partial)
                self.assertTrue(os.path.samestat(before, self.path.lstat()))
                self.assertEqual(self.path.read_bytes(), raw)

    def test_equal_record_refuses_matching_prefix_with_unsafe_custody(self):
        from login_binding import LoginBindingError
        raw = canonical(self.body)
        prefix = raw[:19]
        self.create()
        final = self.path.lstat()
        other = self.home/'outside-prefix'
        self.write(other, prefix)

        for kind in ('symlink', 'hard-link', 'mode-0644'):
            with self.subTest(kind=kind):
                if kind == 'symlink':
                    self.partial.symlink_to(other)
                elif kind == 'hard-link':
                    os.link(other, self.partial)
                else:
                    self.write(self.partial, prefix)
                    self.partial.chmod(0o644)
                partial, target = self.partial.lstat(), other.lstat()
                try:
                    with self.assertRaises(LoginBindingError):
                        self.create()
                    self.assertTrue(os.path.samestat(final, self.path.lstat()))
                    self.assertEqual(self.path.read_bytes(), raw)
                    self.assertEqual(self.partial.lstat(), partial)
                    if kind == 'symlink':
                        self.assertEqual(self.partial.readlink(), other)
                    else:
                        self.assertEqual(self.partial.read_bytes(), prefix)
                    self.assertTrue(os.path.samestat(target, other.lstat()))
                    self.assertEqual(other.lstat().st_nlink, target.st_nlink)
                    self.assertEqual(other.read_bytes(), prefix)
                finally:
                    self.partial.unlink(missing_ok=True)

    def test_different_final_record_keeps_a_valid_partial_prefix(self):
        from login_binding import LoginBindingError
        other = {**self.body, 'workspace': 'different'}
        self.create(other)
        prefix = canonical(self.body)[:19]
        self.write(self.partial, prefix)
        final, partial = self.path.lstat(), self.partial.lstat()
        with self.assertRaises(LoginBindingError):
            self.create()
        self.assertTrue(os.path.samestat(final, self.path.lstat()))
        self.assertEqual(self.path.read_bytes(), canonical(other))
        self.assertTrue(self.partial.is_file())
        self.assertTrue(os.path.samestat(partial, self.partial.lstat()))
        self.assertEqual(self.partial.read_bytes(), prefix)

    def test_final_refusal_keeps_the_original_bytes(self):
        from login_binding import LoginBindingError
        self.create()
        before = self.path.lstat()
        with self.assertRaises(LoginBindingError):
            self.create({**self.body,'workspace':'another-workspace'})
        self.assertTrue(os.path.samestat(before, self.path.lstat()))
        self.assertEqual(self.path.read_bytes(), canonical(self.body))

    def test_record_version_and_closed_canonical_body(self):
        from login_binding import LoginBindingError, NewerLoginBinding, read
        self.write(self.path, canonical({**self.body,'schema':2}))
        with self.assertRaises(NewerLoginBinding):
            read(self.body)
        for raw in (canonical({**self.body,'schema':True}), canonical({**self.body,'extra':False}),
                    canonical({key:val for key,val in self.body.items() if key!='uid'}),
                    b'{}', b' '*4097):
            self.write(self.path, raw)
            with self.subTest(raw=raw[:14]), self.assertRaises(LoginBindingError):
                read(self.body)

    def test_symlink_hard_link_and_unexpected_permissions_refuse(self):
        from login_binding import LoginBindingError, read
        other = self.folder/'other'
        self.write(other, canonical(self.body))
        self.path.symlink_to(other)
        with self.assertRaises(LoginBindingError):
            read(self.body)
        self.path.unlink()
        os.link(other, self.path)
        with self.assertRaises(LoginBindingError):
            read(self.body)
        self.path.unlink()
        self.write(self.path, canonical(self.body))
        self.path.chmod(0o644)
        with self.assertRaises(LoginBindingError):
            read(self.body)
        self.path.chmod(0o600)
        self.folder.chmod(0o770)
        with self.assertRaises(LoginBindingError):
            read(self.body)

    def test_symlinked_installation_folder_is_never_traversed(self):
        from login_binding import LoginBindingError, read
        self.create()
        other = self.folder.with_name('other')
        self.folder.rename(other)
        self.folder.symlink_to(other, target_is_directory=True)
        with self.assertRaises(LoginBindingError):
            read(self.body)
        self.assertEqual((other/self.path.name).read_bytes(), canonical(self.body))

    def test_only_the_expected_partial_prefix_can_be_replaced(self):
        from login_binding import LoginBindingError
        original = canonical(self.body)
        self.write(self.partial, b'not part of the expected record')
        with self.assertRaises(LoginBindingError):
            self.create()
        self.assertEqual(self.partial.read_bytes(), b'not part of the expected record')
        self.assertFalse(self.path.exists())
        self.write(self.partial, original[:19])
        self.assertEqual(self.create(), self.body)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertFalse(self.partial.exists())

    def test_exclusive_publish_refuses_a_competing_final_record(self):
        import login_binding
        publish = login_binding._publish_exclusive
        competing = canonical({**self.body,'workspace':'competing-workspace'})

        def publish_after_competitor(directory):
            self.write(self.path, competing)
            publish(directory)

        with (patch.object(login_binding, '_publish_exclusive', side_effect=publish_after_competitor),
              self.assertRaises(login_binding.LoginBindingError)):
            self.create()
        self.assertEqual(self.path.read_bytes(), competing)
        self.assertEqual(self.path.lstat().st_nlink, 1)
        self.assertEqual(self.partial.lstat().st_nlink, 1)

    def test_failed_rename_keeps_one_link_partial_for_retry(self):
        import login_binding
        with patch.object(login_binding, '_publish_exclusive', side_effect=OSError('fixture interruption')):
            with self.assertRaises(login_binding.LoginBindingError):
                self.create()
        self.assertFalse(self.path.exists())
        self.assertEqual(self.partial.lstat().st_nlink, 1)
        self.assertEqual(self.create(), self.body)
        self.assertEqual(self.path.lstat().st_nlink, 1)


if __name__ == '__main__':
    unittest.main()
