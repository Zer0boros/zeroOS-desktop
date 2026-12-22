import os
import subprocess
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from installer_maintenance_engine import CutoverRefusal
import installer_missing_apps_space as space
from installer_missing_apps_space import Footprint, can_fit, placement_budgets


class MissingAppsSpaceTests(unittest.TestCase):
    def setUp(self):
        self.data = Footprint(7, 4096, (4096,), 1)
        self.config = Footprint(7, 4096, (1, 0), 1)
        self.apps = Footprint(9, 4096, (8193,), 2)
        self.runtime = Footprint(7, 4096, (4096, 4097), 2)

    def test_equal_tip_never_requires_an_unused_runtime_stage(self):
        initial, after = placement_budgets('place-apps', data=self.data, config=self.config,
            apps=self.apps, runtime=None, migration_bytes=0)
        self.assertEqual(after, {7: 28672})
        self.assertEqual(initial, {7: 28672, 9: 24576})
        self.assertTrue(can_fit({7: 28672, 9: 24576}, initial))
        with self.assertRaises(CutoverRefusal):
            placement_budgets('place-apps', data=self.data, config=self.config,
                apps=self.apps, runtime=self.runtime, migration_bytes=0)

    def test_absent_forward_requires_copied_runtime_again_after_staging(self):
        initial, after = placement_budgets('update-apps-absent', data=self.data, config=self.config,
            apps=self.apps, runtime=self.runtime, migration_bytes=9)
        self.assertEqual(after, {7: 61440})
        self.assertEqual(initial, {7: 90112, 9: 24576})
        self.assertFalse(can_fit({7: 61440-4096, 9: 24576}, after))
        self.assertTrue(can_fit({7: 61440, 9: 0}, after))
        self.assertFalse(can_fit({7: 90112-4096, 9: 24576}, initial))
        self.assertFalse(can_fit({7: 90112, 9: 24576-1}, initial))
        self.assertTrue(can_fit({7: 90112, 9: 24576}, initial))

    def test_shared_volume_is_one_budget_and_uses_destination_rounding(self):
        small = Footprint(7, 16384, (1,), 1)
        initial, after = placement_budgets('place-apps', data=small, config=small,
            apps=small, runtime=None, migration_bytes=0)
        self.assertEqual(after, {7: 98304})
        self.assertEqual(initial, {7: 147456})
        self.assertFalse(can_fit({7: 147455}, initial))
        with self.assertRaises(CutoverRefusal):
            placement_budgets('place-apps', data=small, config=self.config,
                apps=small, runtime=None, migration_bytes=0)

    def test_missing_or_unproven_capacity_is_not_reported_as_disk_full(self):
        with self.assertRaises(CutoverRefusal):
            can_fit({}, {7: 4096})
        with self.assertRaises(CutoverRefusal):
            can_fit({7: True}, {7: 4096})
        with self.assertRaises(CutoverRefusal):
            placement_budgets('update', data=self.data, config=self.config,
                apps=self.apps, runtime=self.runtime, migration_bytes=0)
        with self.assertRaises(CutoverRefusal):
            placement_budgets('update-apps-absent', data=self.data, config=self.config,
                apps=self.apps, runtime=None, migration_bytes=0)
        with self.assertRaises(CutoverRefusal):
            Footprint(7, 4096, (-1,), 1)


class FilesystemCapacityTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir='/private/tmp', prefix='zeroos-capacity-observation-')
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.destination = self.root/'destination'
        self.destination.mkdir()
        self.sources = self.root/'selected'
        self.sources.mkdir()
        (self.sources/'empty').mkdir()
        (self.sources/'payload').write_bytes(b'x'*4097)
        self.inventory = self.root/'inventory.json'
        self.inventory.write_bytes(b'{}')
        self.large = self.root/'outside'
        self.large.write_bytes(b'x'*32000)
        (self.sources/'uncopied-link').symlink_to(self.large)
        info = self.destination.stat()
        self.pin = (info.st_dev, info.st_ino)

    def test_reads_real_destination_and_counts_allocation_without_following_link(self):
        volume = space.observe_capacity(self.destination, self.pin)
        self.assertEqual(volume.volume, self.pin[0])
        self.assertGreater(volume.block_bytes, 0)
        self.assertGreater(volume.free_bytes, 0)
        observed = space.measure_footprint((self.sources, self.inventory), volume, extra_directories=1)
        self.assertEqual(observed.directories, 3)
        self.assertEqual(sorted(observed.regular_sizes), sorted((2, 4097, len(os.fsencode(self.large)))))
        self.assertEqual(observed.volume, self.pin[0])

    def test_checkpoint_budget_includes_resource_fork_and_directory_attributes(self):
        volume = space.observe_capacity(self.destination, self.pin)
        baseline = space.measure_footprint((self.sources,), volume)
        resource = os.urandom(96 * 1024)
        with (self.sources/'payload'/'..namedfork'/'rsrc').open('wb') as fork:
            fork.write(resource)
        attribute = 'a' * 16384
        subprocess.run(['/usr/bin/xattr', '-w', 'com.zeroos.budget', attribute, str(self.sources)], check=True)
        changed = space.measure_footprint((self.sources,), volume)
        self.assertGreaterEqual(changed.budget, baseline.budget + len(resource) + len(attribute))

    def test_signed_inventory_must_describe_the_measured_names_and_individual_sizes(self):
        from rollback_kit import inventory
        volume = space.observe_capacity(self.destination, self.pin)
        self.sources.joinpath('uncopied-link').unlink()
        rows = inventory(self.sources)
        self.assertGreater(space.measure_footprint((self.sources,), volume, inventories={self.sources: rows}).budget, 0)
        for field, value in (('path', 'another-file'), ('bytes', 4096), ('type', 'symlink')):
            changed = [dict(row, **{field: value}) if row['path'] == 'payload' else row for row in rows]
            with self.subTest(field=field), self.assertRaises(CutoverRefusal):
                space.measure_footprint((self.sources,), volume, inventories={self.sources: changed})

    def test_unavailable_metadata_is_uncertain(self):
        volume = space.observe_capacity(self.destination, self.pin)
        with patch.object(space._Native, 'attribute_lengths', side_effect=OSError), self.assertRaises(CutoverRefusal):
            space.measure_footprint((self.sources,), volume)

    def test_reads_unprivileged_blocks_and_refuses_a_replaced_or_unknown_mount(self):
        destination_read = SimpleNamespace(f_frsize=8192, f_bsize=16384, f_bavail=5, f_bfree=8, f_blocks=10)
        with patch.object(space.os, 'fstatvfs', return_value=destination_read):
            capacity = space.observe_capacity(self.destination, self.pin)
        self.assertEqual((capacity.block_bytes, capacity.free_bytes), (8192, 5*8192))
        self.destination.rename(self.root/'old')
        self.destination.mkdir()
        with self.assertRaises(CutoverRefusal):
            space.observe_capacity(self.destination, self.pin)
        with patch.object(space.os, 'fstatvfs', side_effect=OSError), self.assertRaises(CutoverRefusal):
            info = self.destination.stat()
            space.observe_capacity(self.destination, (info.st_dev, info.st_ino))

    def test_refuses_a_named_root_symlink_special_file_or_disappearing_tree(self):
        volume = space.observe_capacity(self.destination, self.pin)
        alternate = self.root/'alternate'
        alternate.symlink_to(self.sources)
        fifo = self.sources/'fifo'
        os.mkfifo(fifo)
        for paths in ((alternate,), (self.root/'missing',), (self.sources,)):
            with self.subTest(paths=paths), self.assertRaises(CutoverRefusal):
                space.measure_footprint(paths, volume)

    def test_refuses_a_tree_mutated_during_a_scan(self):
        volume = space.observe_capacity(self.destination, self.pin)
        real_list = os.listdir
        def changed(descriptor):
            if os.fstat(descriptor).st_ino == self.sources.stat().st_ino:
                entries = real_list(descriptor)
                (self.sources/'added').write_bytes(b'new')
                return entries
            return real_list(descriptor)
        with patch.object(space.os, 'listdir', side_effect=changed), self.assertRaises(CutoverRefusal):
            space.measure_footprint((self.sources,), volume)


if __name__ == '__main__':
    unittest.main()
