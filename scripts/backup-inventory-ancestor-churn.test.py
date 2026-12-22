#!/usr/bin/env python3
"""Ancestor walk: unrelated directory churn must not fail; a replaced ancestor must still be refused.

Deterministic: a hook on os.open acts once, after the ancestor was looked up with
os.stat and before it is opened, which is the window checked at backup_inventory.py:223.
Synthetic data only, under TMPDIR.
"""
import errno
import os
import stat
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backup_inventory as inventory  # noqa: E402


class AncestorWalkTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='zeroos-ancestor-walk-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.ancestor = self.root / 'shared'
        self.ancestor.mkdir()
        (self.ancestor / 'existing').mkdir()

    def open_with_interference(self, interfere, path=None):
        """Run the ancestor walk; call interfere() once just before 'shared' is opened."""
        real_open = os.open
        fired = []

        def hooked(name, flags, *args, **kwargs):
            if name == 'shared' and kwargs.get('dir_fd') is not None and not fired:
                fired.append(True)
                interfere()
            return real_open(name, flags, *args, **kwargs)

        with patch.object(inventory.os, 'open', side_effect=hooked):
            fd = inventory._open_absolute_directory(path or self.ancestor)
        os.close(fd)
        self.assertEqual(fired, [True], 'the interference hook did not run')

    def test_unrelated_entry_created_in_ancestor_is_not_a_change(self):
        # Another process creating an entry in a shared ancestor (e.g. /private/tmp)
        # changes its nlink, size, mtime and ctime, but not which directory it is.
        before = self.ancestor.stat()
        self.open_with_interference(lambda: (self.ancestor / 'unrelated-new-entry').mkdir())
        after = self.ancestor.stat()
        self.assertEqual((before.st_dev, before.st_ino), (after.st_dev, after.st_ino))
        self.assertNotEqual(before.st_nlink, after.st_nlink)

    def test_unrelated_entry_created_in_ancestor_prepare_output(self):
        data, source = self.root / 'data', self.root / 'source'
        data.mkdir()
        source.mkdir()
        real_open = os.open
        fired = []

        def hooked(name, flags, *args, **kwargs):
            if name == 'shared' and kwargs.get('dir_fd') is not None and not fired:
                fired.append(True)
                (self.ancestor / 'unrelated-new-entry').write_bytes(b'synthetic')
            return real_open(name, flags, *args, **kwargs)

        with patch.object(inventory.os, 'open', side_effect=hooked):
            receipt = inventory.prepare_output(self.ancestor / 'out', data, source)
        self.assertEqual(fired, [True])
        self.assertTrue((receipt.path / 'ZeroOS').is_dir())

    def test_guard_ancestor_chmodded_while_opening_is_refused(self):
        # A permission change on the ancestor itself (0700 -> 0750) between the lookup
        # and the open is a change to that directory and must still be refused.
        os.chmod(self.ancestor, 0o700)
        def change_mode():
            os.chmod(self.ancestor, 0o750)
        with self.assertRaisesRegex(inventory.InventoryError, 'output ancestor changed while opening: shared'):
            self.open_with_interference(change_mode)
        self.assertEqual(stat.S_IMODE(self.ancestor.stat().st_mode), 0o750)

    def test_guard_ancestor_replaced_by_other_directory_is_refused(self):
        def swap():
            self.ancestor.rename(self.root / 'moved-away')
            self.ancestor.mkdir()
            (self.ancestor / 'existing').mkdir()
        with self.assertRaisesRegex(inventory.InventoryError, 'output ancestor changed while opening: shared'):
            self.open_with_interference(swap)

    def test_guard_ancestor_replaced_by_symlink_is_refused(self):
        def swap():
            self.ancestor.rename(self.root / 'moved-away')
            self.ancestor.symlink_to(self.root / 'moved-away')
        with self.assertRaises(OSError) as caught:
            self.open_with_interference(swap)
        self.assertIn(caught.exception.errno, (errno.ELOOP, errno.ENOTDIR))

    def test_guard_ancestor_replaced_by_symlink_to_other_directory_is_refused(self):
        other = self.root / 'elsewhere'
        other.mkdir()
        def swap():
            self.ancestor.rename(self.root / 'moved-away')
            self.ancestor.symlink_to(other)
        with self.assertRaises(OSError) as caught:
            self.open_with_interference(swap)
        self.assertIn(caught.exception.errno, (errno.ELOOP, errno.ENOTDIR))

    def test_guard_symlinked_ancestor_is_refused_without_race(self):
        link = self.root / 'link'
        link.symlink_to(self.ancestor)
        with self.assertRaisesRegex(inventory.InventoryError, 'output ancestor is not a real directory: link'):
            fd = inventory._open_absolute_directory(link)
            os.close(fd)


if __name__ == '__main__':
    unittest.main()
