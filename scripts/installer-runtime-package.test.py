"""Read-only Fresh runtime admission using the S1 assembler's output, with synthetic bytes."""
from contextlib import contextmanager
import errno
from hashlib import sha256
import json
import os
from pathlib import Path
from types import SimpleNamespace
import runpy
import unittest
from unittest.mock import patch

from desktop_release import release_inventory_bytes
from rollback_kit import encoded, inventory


ASSEMBLY = runpy.run_path(str(Path(__file__).with_name('installer-runtime-assembly.test.py')))
RELEASE = ASSEMBLY['RELEASE']
SUPPORT = Path('Library/Application Support/zeroOS')


class RuntimePackageTests(unittest.TestCase):
    def setUp(self):
        self.fixture = ASSEMBLY['BuildWorkspace'](self)
        self.result = self.fixture.assemble()
        self.pin = self.result['runtimeInventorySha256']

    def inspect(self, *, pin=None, identifier=RELEASE):
        from installer_runtime_package import inspect_packaged_runtime
        return inspect_packaged_runtime(self.fixture.package, identifier, self.pin if pin is None else pin)

    def rewrite(self, path, raw):
        path.chmod(0o644)
        path.write_bytes(raw)
        path.chmod(0o444)

    def repin(self):
        proof = release_inventory_bytes(inventory(self.fixture.release))
        self.rewrite(self.fixture.inventory, proof)
        self.pin = sha256(proof).hexdigest()

    def expect_refusal(self, **args):
        before = ASSEMBLY['snapshot'](self.fixture.root)
        with self.assertRaises((ValueError, OSError, RuntimeError)):
            self.inspect(**args)
        self.assertEqual(ASSEMBLY['snapshot'](self.fixture.root), before)

    def test_s1_assembled_package_returns_exact_verified_descriptor_with_no_writes(self):
        before = ASSEMBLY['snapshot'](self.fixture.root)
        self.assertEqual(self.inspect(), json.loads(self.fixture.description.read_bytes()))
        self.assertEqual(ASSEMBLY['snapshot'](self.fixture.root), before)
        self.assertFalse((self.fixture.root/SUPPORT).exists())

    def test_each_admission_validates_its_inventory_subset_once_then_checks_live_files(self):
        import installer_runtime_contents as contents
        from installer_runtime_package import _bound_runtime_inventory

        rows = json.loads(self.fixture.inventory.read_bytes())['files']
        expected = contents.project_runtime_rows(rows)
        description = json.loads(self.fixture.description.read_bytes())
        with patch.object(contents, '_validate_rows', wraps=contents._validate_rows) as validate:
            with _bound_runtime_inventory(self.fixture.package, RELEASE, self.pin) as mapped:
                self.assertEqual(mapped[3], expected)
                self.assertEqual(mapped[4], description)
            self.assertEqual(validate.call_count, 1)
            self.assertEqual(self.inspect(), description)
            self.assertEqual(validate.call_count, 2)
            leaf = self.fixture.shipped/ASSEMBLY['INTERPRETER']
            self.rewrite(leaf, b'x' * leaf.stat().st_size)
            leaf.chmod(0o555)
            self.expect_refusal()
            self.assertEqual(validate.call_count, 3)

    def test_inventory_pin_and_release_selection_are_independent_inputs(self):
        self.expect_refusal(pin='0'*64)
        self.expect_refusal(identifier='../'+RELEASE)

    def test_correctly_pinned_semantically_invalid_descriptor_refuses_before_writes(self):
        origin = json.loads(self.fixture.description.read_bytes())
        for field, value in (('installedDigest', '0'*64), ('interpreter', 'not-an-executable'),
                             ('sitePackages', 'missing-site'), ('layout', 'unknown'), ('files', 9999)):
            with self.subTest(field=field):
                self.rewrite(self.fixture.description, encoded({**origin, field:value}))
                self.repin()
                self.expect_refusal()

    def test_real_platform_observation_respects_numeric_macos_floor(self):
        with patch('platform.system', return_value='Darwin'), patch('platform.machine', return_value='arm64'):
            for version, admitted in (('26.1.9',False), ('26.2',True), ('26.2.0',True),
                                      ('26.10',True), ('',False), ('26.1.99foo',False)):
                with self.subTest(version=version), patch('platform.mac_ver',return_value=(version, (), '')):
                    if admitted:
                        self.assertEqual(self.inspect()['architecture'],'arm64')
                    else:
                        self.expect_refusal()
        with patch('platform.machine', return_value='x86_64'):
            self.expect_refusal()
        with patch('platform.system', return_value='Linux'):
            self.expect_refusal()

    def test_descriptor_digest_is_checked_even_if_the_json_is_still_valid(self):
        origin = json.loads(self.fixture.description.read_bytes())
        self.rewrite(self.fixture.description, encoded({**origin,'spaceMarginBytes':0}))
        self.expect_refusal()

    def test_half_present_runtime_is_not_an_authenticated_absence(self):
        missing = self.fixture.root/'keep-fixture-bytes'
        self.fixture.description.rename(missing)
        self.repin()
        self.expect_refusal()
        missing.rename(self.fixture.description)
        self.fixture.shipped.chmod(0o755)
        self.fixture.shipped.rename(missing)
        self.repin()
        self.expect_refusal()

    def test_unexpected_and_missing_entries_or_mutated_file_bytes_refuse(self):
        tree = self.fixture.shipped
        tree.chmod(0o755)
        extra = tree/'unlisted'
        extra.write_bytes(b'')
        tree.chmod(0o555)
        self.expect_refusal()
        tree.chmod(0o755)
        extra.unlink()
        tree.chmod(0o555)
        leaf = tree/ASSEMBLY['INTERPRETER']
        raw = leaf.read_bytes()
        leaf.chmod(0o755)
        leaf.write_bytes(b'x'*len(raw))
        leaf.chmod(0o555)
        self.expect_refusal()
        leaf.chmod(0o755)
        leaf.write_bytes(raw)
        leaf.chmod(0o555)
        leaf.parent.chmod(0o755)
        leaf.unlink()
        leaf.parent.chmod(0o555)
        self.expect_refusal()

    def test_hardlinked_file_refuses_even_though_all_inventory_bytes_match(self):
        leaf = self.fixture.shipped/ASSEMBLY['INTERPRETER']
        os.link(leaf, self.fixture.root/'external-link')
        self.assertEqual(sha256(release_inventory_bytes(inventory(self.fixture.release))).hexdigest(), self.pin)
        self.expect_refusal()

    def test_same_bytes_with_unapproved_mode_refuse(self):
        (self.fixture.shipped/ASSEMBLY['INTERPRETER']).chmod(0o444)
        self.expect_refusal()

    def append_to_interpreter(self):
        leaf = self.fixture.shipped/ASSEMBLY['INTERPRETER']
        leaf.chmod(0o755)
        with leaf.open('ab') as stream:
            stream.write(b'appended after the signed prefix')
        leaf.chmod(0o555)
        return leaf

    def test_appended_file_refuses_before_reading_any_of_its_bytes(self):
        import installer_runtime_package as reader
        leaf = self.append_to_interpreter().stat()
        original_match = reader._file_matches
        body_reads = []

        def observe(fd, row):
            if os.path.samestat(leaf, os.fstat(fd)):
                body_reads.append(row['path'])
            return original_match(fd, row)

        with patch.object(reader, '_file_matches', side_effect=observe):
            self.expect_refusal()
        self.assertEqual(body_reads, [])

    def test_large_tree_overlaps_only_regular_siblings_and_settles_errors_before_close(self):
        import threading
        import installer_runtime_package as reader
        tree = self.fixture.root/'read-only-tree'
        tree.mkdir()
        for index in range(512):
            ASSEMBLY['write_file'](tree/f'input-{index:04d}', index.to_bytes(4, 'big'))
        tree.chmod(0o555)
        self.addCleanup(tree.chmod, 0o700)
        rows = inventory(tree)
        parent = os.open(tree.parent, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, parent)
        device = os.fstat(parent).st_dev
        caller = threading.current_thread()
        match = reader._file_matches

        def inspect():
            reader._check_tree(parent, tree.name, rows, device)

        seen, workers = [], set()
        started = threading.Barrier(4, timeout=5)

        def observe(fd, row):
            identity = threading.current_thread()
            if identity not in workers:
                workers.add(identity)
                started.wait()
            seen.append(row['path'])
            return match(fd, row)

        with patch.object(reader, '_file_matches', new=observe):
            inspect()
        self.assertIn(caller, workers)
        self.assertEqual(len(workers), 4)
        self.assertCountEqual(seen, [row['path'] for row in rows if row['type'] == 'file'])

        # A bad digest on any reader must refuse. A clean check afterwards must read again.
        for index in range(4):
            leaf = tree/f'input-{index:04d}'
            original = leaf.read_bytes()
            self.rewrite(leaf, b'fail')
            with self.assertRaisesRegex(ValueError, 'differs from the signed inventory'):
                inspect()
            self.rewrite(leaf, original)
        inspect()

        released, settled = threading.Event(), threading.Event()
        workers.clear()

        def fail_caller(fd, row):
            workers.add(threading.current_thread())
            if threading.current_thread() is caller:
                released.set()
                raise OSError(errno.EIO, 'test read failed')
            if not released.wait(5):
                raise AssertionError('caller failed to release worker')
            self.assertTrue(match(fd, row))
            settled.set()
            return True

        with patch.object(reader, '_file_matches', new=fail_caller):
            with self.assertRaisesRegex(OSError, 'test read failed'):
                inspect()
        self.assertTrue(settled.is_set())
        self.assertEqual(len(workers), 4)
        self.assertFalse(any(worker.is_alive() for worker in workers if worker is not caller))

    def test_two_regular_siblings_share_the_existing_lanes_only_in_a_large_tree(self):
        import threading
        import installer_runtime_package as reader
        root = self.fixture.root/'sibling-tree'
        root.mkdir()
        for name in ('a', 'b'):
            ASSEMBLY['write_file'](root/name, b'test')
        parent = os.open(root.parent, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, parent)
        device = os.fstat(parent).st_dev
        original = reader._file_matches
        seen = {}

        def observe(fd, row):
            if row['path'] in ('a', 'b'):
                seen[row['path']] = threading.current_thread()
            return original(fd, row)

        def inspect():
            seen.clear()
            root.chmod(0o555)
            try:
                with patch.object(reader, '_file_matches', new=observe):
                    reader._check_tree(parent, root.name, inventory(root), device)
            finally:
                root.chmod(0o700)
            self.assertEqual(set(seen), {'a', 'b'})

        inspect()
        self.assertEqual(set(seen.values()), {threading.current_thread()})
        for index in range(510):
            (root/f'folder-{index:04d}').mkdir()
        inspect()
        self.assertEqual(len(set(seen.values())), 2)
        self.assertIn(threading.current_thread(), seen.values())

    def test_interruption_drains_the_reader_before_closing_its_nested_directory(self):
        import installer_runtime_package as reader
        root = self.fixture.root/'held-tree'
        child = root/'child'
        child.mkdir(parents=True)
        for index in range(512):
            ASSEMBLY['write_file'](child/f'item-{index:04d}', b'test')
        for folder in (root, child):
            folder.chmod(0o555)
            self.addCleanup(folder.chmod, 0o700)
        rows = inventory(root)
        parent = os.open(root.parent, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, parent)
        device = os.fstat(parent).st_dev
        expected = child.stat()

        for stage, position in [(s, i) for s in ('startup','submit','wait') for i in (1,2,3)]:
            # An accepted job can be pending even when submit or the wait is interrupted.
            queued = []

            warmed = []
            drained = []
            def make_worker(*, max_workers):
                self.assertEqual(max_workers, 1)
                index = len(warmed) + 1
                def interrupt(at):
                    if (stage, position) == (at, index):
                        raise KeyboardInterrupt()
                def submit(verify, directory=None, files=None):
                    if directory is None:
                        interrupt('startup')
                        warmed.append(index)
                        return SimpleNamespace(result=verify)
                    self.assertIn(index, warmed)
                    queued.append((index, directory))
                    interrupt('submit')
                    return SimpleNamespace(result=lambda: interrupt('wait'))
                from contextlib import contextmanager
                @contextmanager
                def active():
                    try:
                        yield SimpleNamespace(submit=submit)
                    finally:
                        for owner, descriptor in queued:
                            if owner == index:
                                self.assertTrue(os.path.samestat(os.fstat(descriptor), expected))
                                drained.append(owner)
                return active()

            with self.subTest(stage=stage, position=position), patch(
                    'concurrent.futures.ThreadPoolExecutor', side_effect=make_worker):
                with self.assertRaises(KeyboardInterrupt):
                    reader._check_tree(parent, root.name, rows, device)
                expected_count = {'startup': 0, 'submit': position, 'wait': 3}[stage]
                self.assertEqual(len(queued), expected_count)
                self.assertCountEqual(drained, range(1, expected_count + 1))

    def test_reader_width_tracks_each_sibling_group_and_file_exactly_once(self):
        import threading
        import installer_runtime_package as reader
        tree = self.fixture.root/'variable-width'
        tree.mkdir()
        for index in range(512):
            (tree/f'empty-{index:04d}').mkdir()
        parent = os.open(tree.parent, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, parent)
        match = reader._file_matches
        for size in (0, 1, 2, 3, 5, 10):
            with self.subTest(size=size):
                for index in range(size):
                    ASSEMBLY['write_file'](tree/f'input-{index:04d}', b'test')
                rows = inventory(tree)
                seen = {}
                def observe(fd, row):
                    self.assertNotIn(row['path'], seen)
                    seen[row['path']] = threading.current_thread()
                    return match(fd, row)
                tree.chmod(0o555)
                try:
                    with patch.object(reader, '_file_matches', new=observe):
                        reader._check_tree(parent, tree.name, rows, os.fstat(parent).st_dev)
                finally:
                    tree.chmod(0o700)
                self.assertEqual(len(seen), size)
                self.assertEqual(len(set(seen.values())), min(size, 4))
                for worker in set(seen.values()) - {threading.current_thread()}:
                    self.assertFalse(worker.is_alive())
                for name in seen:
                    (tree/name).unlink()

    def test_real_reader_finishes_inside_nested_directory_when_wait_is_interrupted(self):
        import concurrent.futures
        import threading
        import installer_runtime_package as reader
        tree = self.fixture.root/'wait-interruption'
        child = tree/'child'
        child.mkdir(parents=True)
        for index in range(512):
            ASSEMBLY['write_file'](child/f'input-{index:04d}', b'test')
        for folder in (tree, child):
            folder.chmod(0o555)
            self.addCleanup(folder.chmod, 0o700)
        parent = os.open(tree.parent, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, parent)
        rows = inventory(tree)
        match = reader._file_matches
        started, release, done = threading.Event(), threading.Event(), threading.Event()
        executor = concurrent.futures.ThreadPoolExecutor
        caller = threading.current_thread()
        workers = set()
        def observe(fd, row):
            if threading.current_thread() is not caller:
                workers.add(threading.current_thread())
                if row['path'].endswith('input-0001'):
                    started.set()
                    if not release.wait(5):
                        raise AssertionError('worker never released')
            return match(fd, row)
        class WaitingReader(executor):
            def submit(self, fn, *args, **kwargs):
                future = super().submit(fn, *args, **kwargs)
                if args and args[1][0][0] == 'input-0001':
                    def interrupt():
                        if not started.wait(5):
                            raise AssertionError('reader did not start')
                        release.set()
                        raise KeyboardInterrupt()
                    future.add_done_callback(lambda f: done.set() if not f.exception() else None)
                    return SimpleNamespace(result=interrupt)
                return future
        with patch.object(reader, '_file_matches', new=observe), patch.object(
                concurrent.futures, 'ThreadPoolExecutor', WaitingReader):
            with self.assertRaises(KeyboardInterrupt):
                reader._check_tree(parent, tree.name, rows, os.fstat(parent).st_dev)
        self.assertTrue(done.is_set())
        self.assertEqual(len(workers), 3)
        self.assertFalse(any(worker.is_alive() for worker in workers))


    def test_stream_rejects_appended_bytes_even_for_a_matching_prefix(self):
        import installer_runtime_package as reader
        leaf = self.fixture.shipped/ASSEMBLY['INTERPRETER']
        rows = json.loads(self.fixture.inventory.read_bytes())['files']
        row = next(item for item in rows if item['path'] == 'ai-runtime/'+ASSEMBLY['INTERPRETER'])
        with leaf.open('rb', buffering=0) as stream:
            self.assertTrue(reader._file_matches(stream.fileno(), row))
            # Grow the very same opened file after observing its signed original size.
            self.assertEqual(os.fstat(stream.fileno()).st_size, row['bytes'])
            self.append_to_interpreter()
            stream.seek(0)
            self.assertFalse(reader._file_matches(stream.fileno(), row))

    def test_unreadable_file_stream_refuses(self):
        import installer_runtime_package as reader
        leaf = (self.fixture.shipped/ASSEMBLY['INTERPRETER']).stat()
        real_fdopen = os.fdopen
        faults = []

        def read_fails(size):
            faults.append(size)
            raise OSError(errno.EIO, 'fixture read failed')

        @contextmanager
        def opened(fd, *args, **kwargs):
            with real_fdopen(fd, *args, **kwargs) as stream:
                yield SimpleNamespace(read=read_fails) if os.path.samestat(os.fstat(fd), leaf) else stream

        with patch.object(reader.os, 'fdopen', side_effect=opened):
            self.expect_refusal()
        self.assertTrue(faults)

    def test_unreadable_directory_refuses(self):
        import installer_runtime_package as reader
        target = self.fixture.shipped/ASSEMBLY['SITE']
        parent = target.parent.stat()
        real_open = os.open
        faults = []

        def denied(name, flags, *args, **kwargs):
            fd = kwargs.get('dir_fd')
            if fd is not None and name == target.name and os.path.samestat(os.fstat(fd), parent):
                faults.append(name)
                raise PermissionError(errno.EACCES, 'fixture directory cannot be opened')
            return real_open(name, flags, *args, **kwargs)

        with patch.object(reader.os, 'open', side_effect=denied):
            self.expect_refusal()
        self.assertEqual(faults, [target.name])

    def test_outer_runtime_directory_mode_is_pinned(self):
        self.fixture.shipped.chmod(0o755)
        self.expect_refusal()

    def test_descriptor_mode_must_equal_its_inventory_mode(self):
        self.fixture.description.chmod(0o400)
        self.expect_refusal()

    def test_same_size_bytes_replaced_mid_read_refuse(self):
        import installer_runtime_package as reader
        leaf = self.fixture.shipped/ASSEMBLY['INTERPRETER']
        original = leaf.stat()
        original_match = reader._file_matches
        swaps = []

        def swap_after_digest(fd, row):
            good = original_match(fd, row)
            if os.path.samestat(original, os.fstat(fd)) and not swaps:
                leaf.parent.chmod(0o755)
                leaf.rename(self.fixture.root/'kept-original')
                leaf.write_bytes(ASSEMBLY['INTERPRETER_BYTES'])
                leaf.chmod(0o555)
                leaf.parent.chmod(0o555)
                swaps.append(True)
            return good

        with patch.object(reader, '_file_matches', side_effect=swap_after_digest):
            with self.assertRaises((ValueError, OSError)):
                self.inspect()
        self.assertEqual(swaps, [True])
        self.assertEqual(leaf.read_bytes(), (self.fixture.root/'kept-original').read_bytes())

    def test_runtime_directory_replaced_after_census_refuses(self):
        import installer_runtime_package as reader
        tree = self.fixture.shipped
        old = tree.stat()
        original_list = os.listdir
        census = []

        def swap_during_census(fd):
            entries = original_list(fd)
            if isinstance(fd, int) and os.path.samestat(old, os.fstat(fd)) and not census:
                tree.rename(tree.with_name('kept-runtime'))
                tree.mkdir(mode=0o555)
                census.append(True)
            return entries

        with patch.object(reader.os, 'listdir', side_effect=swap_during_census):
            with self.assertRaises((ValueError, OSError)):
                self.inspect()
        self.assertEqual(census, [True])
        self.assertEqual(list(tree.iterdir()), [])

    def test_descriptor_and_inventory_must_be_single_link_regular_files(self):
        for path in (self.fixture.description, self.fixture.inventory):
            with self.subTest(path=path.name):
                alternate = self.fixture.root/'alternate'
                os.link(path, alternate)
                self.expect_refusal()
                alternate.unlink()
                path.rename(alternate)
                path.symlink_to(alternate)
                self.expect_refusal()
                path.unlink()
                alternate.rename(path)

    def test_ancestor_symlink_refuses_even_if_every_packaged_byte_is_identical(self):
        from installer_runtime_package import inspect_packaged_runtime
        alias = self.fixture.root/'alias'
        alias.symlink_to(self.fixture.package.parent, target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            inspect_packaged_runtime(alias/self.fixture.package.name, RELEASE, self.pin)

    def test_venv_alias_is_verified_without_following_it(self):
        other = ASSEMBLY['BuildWorkspace'](self)
        original = other.runtime/ASSEMBLY['INTERPRETER']
        other.runtime.chmod(0o755)
        directory = other.runtime/'bin'
        directory.mkdir(mode=0o755)
        original.parent.chmod(0o755)
        original.rename(directory/'python3.12')
        original.parent.chmod(0o555)
        (directory/'python').symlink_to('python3.12')
        os.lchmod(directory/'python', 0o777)
        directory.chmod(0o555)
        other.runtime.chmod(0o555)
        from rollback_kit import inventory_digest
        other.manifest['descriptor'].update(layout='venv', interpreter='bin/python')
        other.manifest['treeDigest'] = inventory_digest(inventory(other.runtime))
        other.seal()
        self.fixture = other
        self.pin = other.assemble()['runtimeInventorySha256']
        self.assertEqual(self.inspect()['layout'], 'venv')
        alias = other.shipped/'bin/python'
        alias.parent.chmod(0o755)
        alias.unlink()
        alias.symlink_to('../../../../private-target')
        os.lchmod(alias, 0o777)
        self.assertEqual(alias.lstat().st_mode & 0o777, 0o777)
        alias.parent.chmod(0o555)
        self.expect_refusal()


if __name__ == '__main__':
    unittest.main()
