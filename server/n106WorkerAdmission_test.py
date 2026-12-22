"""Offline first-run worker boundary. No MLX packages, model weights or network."""
import contextlib
import errno
import fcntl
import gc
import io
import json
import os
import shutil
import stat
from pathlib import Path
import tempfile
import threading
import types
import weakref
import unittest
from unittest.mock import patch

import mlxRuntimeWorker as worker
from omlx.modelPin import snapshot_fingerprint


class WorkerAdmissionTests(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory()
        self.addCleanup(area.cleanup)
        self.root = Path(area.name).resolve()
        self.target = self.root/'approved'
        self.target.mkdir()
        (self.target/'config.json').write_text('{"model_type":"synthetic"}')
        (self.target/'model.safetensors').write_bytes(b'synthetic test bytes')
        self.pin = snapshot_fingerprint(str(self.target), approved_directory=True)
        self.descriptor = {'model':'fixture', 'modelPath':str(self.target), 'modelSnapshot':self.pin[:40],
                           'modelFingerprint':self.pin,'locatorKind':'approved-directory'}
        self.epoch = '44444444-4444-4444-8444-444444444444'

    def test_environment_cannot_select_text_model_or_start_loader(self):
        with patch.dict(os.environ, {'ZEROOS_MAIN_MODEL_PATH':str(self.target),'ZEROOS_MAIN_MODEL':'fixture'}):
            for req in ({'op':'load'}, {'op':'count_tokens'}, {'op':'chat'}, {'op':'chat','batch':True}):
                with self.subTest(req=req), self.assertRaisesRegex(ValueError, 'bound model operation'):
                    if req.get('batch'):
                        worker.batch_prepare(req)
                    elif req['op']=='chat':
                        worker.generate_chat(req, threading.Event())
                    else:
                        worker.handle_sync(req)

    def test_private_grants_bind_worker_request_and_operation(self):
        bind = {'schema':1,'epoch':self.epoch,'runtime':'mlx-lm','model':self.descriptor}
        grant = {'id':self.epoch+':1','op':'load','batch':False,'mode':''}
        stream = io.BytesIO(b''.join(json.dumps(row).encode()+b'\n' for row in (bind,grant)))
        authority = worker.WorkerModelAdmission(stream)
        request = {'id':grant['id'],'op':'load'}
        authority.admit(request)
        self.assertEqual(authority.require(request, 'load'), self.descriptor)
        with self.assertRaisesRegex(ValueError, 'bound model operation'):
            authority.require(dict(request,op='count_tokens'), 'count_tokens')
        with self.assertRaisesRegex(ValueError, 'bound model operation'):
            authority.admit({'id':self.epoch+':2','op':'load'})

    def test_optional_load_never_acquires_text_or_an_ambient_optional_model(self):
        for call, role in ((worker.load_image_model, 'Imagine'), (worker.load_vision_model, 'Vision')):
            with self.assertRaisesRegex(ValueError, f'Choose an approved {role} model in Settings → Models'):
                call()

    def test_a_changed_source_cannot_validate_a_resident_operation(self):
        bound = {'schema':1,'epoch':self.epoch,'runtime':'mlx-lm','model':self.descriptor}
        grant = {'id':self.epoch+':4','op':'count_tokens','batch':False,'mode':'chat'}
        stream = io.BytesIO(b''.join(json.dumps(row).encode()+b'\n' for row in (bound,grant)))
        authority = worker.WorkerModelAdmission(stream)
        request = {'id':grant['id'],'op':'count_tokens','mode':'chat'}
        authority.admit(request)
        (self.target/'config.json').write_text('{"model_type":"different"}')
        with self.assertRaisesRegex(ValueError,'changed'):
            authority.require(request,'count_tokens')

    def make_writable_assignment(self, kind):
        files = {'config.json': b'{"model_type":"synthetic"}', 'model.safetensors': b'synthetic weight',
                 'tokenizer.json': b'{}', 'supplement.txt': b'ordinary fixture'}
        if kind == 'approved-directory':
            directory = self.root / 'chosen'
            directory.mkdir()
            for name, content in files.items():
                (directory / name).write_bytes(content)
        else:
            revision = '4' * 40
            repository = self.root / 'models--fixture--synthetic'
            directory = repository / 'snapshots' / revision
            directory.mkdir(parents=True)
            blobs = repository / 'blobs'
            blobs.mkdir()
            for index, (name, content) in enumerate(files.items(), start=1):
                blob = blobs / f'{index:064x}'
                blob.write_bytes(content)
                (directory / name).symlink_to(Path('../../blobs') / blob.name)
        pin = snapshot_fingerprint(str(directory), approved_directory=kind == 'approved-directory')
        descriptor = {'model':'fixture', 'modelPath':str(directory), 'modelSnapshot':directory.name if kind == 'hf-snapshot' else pin[:40],
                      'modelFingerprint':pin, 'locatorKind':kind}
        return directory, files, descriptor

    @contextlib.contextmanager
    def bound_load(self, descriptor, fake_load):
        grant = {'id':self.epoch+':1','op':'load','batch':False,'mode':''}
        bind = {'schema':1,'epoch':self.epoch,'runtime':'mlx-lm','model':descriptor}
        stream = io.BytesIO(b''.join(json.dumps(row).encode()+b'\n' for row in (bind, grant)))
        authority = worker.WorkerModelAdmission(stream)
        request = {'op':'load', 'id':grant['id']}
        authority.admit(request)
        lm = types.ModuleType('mlx_lm')
        lm.load = fake_load
        with patch.dict('sys.modules', {'mlx_lm':lm}), patch.multiple(
            worker, model=None, tokenizer=None, loaded_model_path=None, coding_model_pin={}, loader_view=None,
            authority=authority, MODEL=descriptor['model'], MODEL_SNAPSHOT=descriptor['modelSnapshot'],
            vision_status=lambda:(False, ''), image_status=lambda:(False, ''),
            mlx_runtime_versions=lambda:('fixture','fixture'),
        ):
            try:
                yield request
            finally:
                if worker.loader_view is not None:
                    worker.loader_view.__exit__(None, None, None)

    def held_files(self, directory, leaves):
        expected = {name:(directory / name).stat() for name in leaves}
        held = {}
        for number in os.listdir('/dev/fd'):
            fd = int(number)
            try:
                actual = os.fstat(fd)
            except OSError as e:
                if e.errno != errno.EBADF:
                    raise
                continue
            for name, info in expected.items():
                if os.path.samestat(info, actual):
                    self.assertEqual(fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE, os.O_RDONLY)
                    held[name] = fd
        self.assertEqual(set(held), set(expected))
        return held

    def test_writable_approved_directory_and_hf_snapshot_load_via_the_held_inode_view(self):
        for kind in ('approved-directory', 'hf-snapshot'):
            with self.subTest(kind=kind):
                directory, files, descriptor = self.make_writable_assignment(kind)
                self.assertFalse(os.statvfs(directory).f_flag & os.ST_RDONLY)
                root = directory.stat()
                expected_view = Path('/.vol') / str(root.st_dev) / str(root.st_ino)
                calls = []
                loaded = object()
                def load(path, *, tokenizer_config, lazy):
                    calls.append(path)
                    self.assertEqual(Path(path), expected_view)
                    self.assertFalse(lazy)
                    self.assertEqual(tokenizer_config, {'trust_remote_code':False})
                    self.held_files(directory, files)
                    for name, content in files.items():
                        with (Path(path) / name).open('rb') as first, (Path(path) / name).open('rb') as second:
                            self.assertEqual(first.read(1), content[:1])
                            self.assertEqual(second.read(), content)
                            self.assertEqual(first.read(), content[1:])
                    return loaded, object()
                with self.bound_load(descriptor, load) as request:
                    reply = worker.handle_sync(request)
                    self.assertEqual(calls, [str(expected_view)])
                    self.assertTrue(reply['loaded'])
                    self.assertIs(worker.model, loaded)
                    self.assertEqual(reply['codingSnapshot'], {
                        'path':str(directory), 'revision':descriptor['modelSnapshot'],
                        'fingerprint':descriptor['modelFingerprint']})
                    self.held_files(directory, files)

    def test_changed_during_load_discards_candidate_and_closes_every_held_file(self):
        class Candidate:
            pass
        for kind, change in [('approved-directory', 'in-place'), ('hf-snapshot', 'new-inode')]:
            with self.subTest(kind=kind, change=change):
                directory, files, descriptor = self.make_writable_assignment(kind)
                handles, pending = {}, []
                def load(path, **kwargs):
                    handles.update(self.held_files(directory, files))
                    metadata = (directory / 'supplement.txt').resolve(strict=True)
                    if change == 'in-place':
                        metadata.write_bytes(b'changed fixture!')
                    else:
                        replacement = self.root / 'replacement'
                        replacement.write_bytes(metadata.read_bytes())
                        replacement.replace(metadata)
                    first, second = Candidate(), Candidate()
                    pending.extend([weakref.ref(first), weakref.ref(second)])
                    return first, second
                with self.bound_load(descriptor, load) as request:
                    try:
                        worker.handle_sync(request)
                    except ValueError as error:
                        self.assertRegex(str(error), 'approved model files changed')
                        self.assertEqual(len(pending), 2)
                        # The protocol can still own the exception traceback while emitting its reply.
                        gc.collect()
                        self.assertTrue(all(item() is None for item in pending))
                    else:
                        self.fail('Changed files produced a load receipt.')
                    self.assertIsNone(worker.model)
                    self.assertIsNone(worker.tokenizer)
                    self.assertIsNone(worker.loaded_model_path)
                    self.assertIsNone(worker.loader_view)
                    self.assertEqual(worker.coding_model_pin, {})
                    for fd in handles.values():
                        with self.assertRaises(OSError) as exc:
                            os.fstat(fd)
                        self.assertEqual(exc.exception.errno, errno.EBADF)

    def assert_inventory_change_refuses(self, change):
        for kind in ('approved-directory', 'hf-snapshot'):
            with self.subTest(kind=kind):
                directory, files, descriptor = self.make_writable_assignment(kind)
                handles = {}
                def load(path, **kwargs):
                    handles.update(self.held_files(directory, files))
                    change(directory)
                    return object(), object()

                with self.bound_load(descriptor, load) as request:
                    with self.assertRaisesRegex(ValueError, 'approved model files changed'):
                        worker.handle_sync(request)
                    self.assertEqual(set(handles), set(files))
                    self.assertIsNone(worker.model)
                    self.assertIsNone(worker.tokenizer)
                    self.assertIsNone(worker.loaded_model_path)
                    self.assertIsNone(worker.loader_view)
                    self.assertEqual(worker.coding_model_pin, {})
                    for fd in handles.values():
                        with self.assertRaises(OSError) as exc:
                            os.fstat(fd)
                        self.assertEqual(exc.exception.errno, errno.EBADF)

    def test_ctime_only_file_metadata_change_during_load_refuses(self):
        def change(directory):
            leaf = (directory / 'supplement.txt').resolve(strict=True)
            data = leaf.read_bytes()
            before = leaf.stat()
            permissions = stat.S_IMODE(before.st_mode)
            leaf.chmod(permissions ^ stat.S_IXUSR)
            leaf.chmod(permissions)
            after = leaf.stat()
            for field in ('st_dev','st_ino','st_mode','st_nlink','st_size','st_mtime_ns'):
                self.assertEqual(getattr(before, field), getattr(after, field), field)
            self.assertNotEqual(before.st_ctime_ns, after.st_ctime_ns)
            self.assertEqual(data, leaf.read_bytes())
        self.assert_inventory_change_refuses(change)

    def test_added_inventory_member_during_load_refuses(self):
        def change(directory):
            (directory / 'new-note.txt').write_text('ordinary new note')
        self.assert_inventory_change_refuses(change)

    def test_renamed_inventory_member_during_load_refuses(self):
        def change(directory):
            (directory / 'supplement.txt').rename(directory / 'renamed-note.txt')
        self.assert_inventory_change_refuses(change)

    def test_removed_inventory_member_during_load_refuses(self):
        def change(directory):
            (directory / 'supplement.txt').unlink()
        self.assert_inventory_change_refuses(change)

    def test_replacing_then_restoring_same_member_during_load_refuses(self):
        def change(directory):
            leaf = directory / 'supplement.txt'
            before = leaf.lstat()
            data = leaf.read_bytes()
            with tempfile.TemporaryDirectory(dir=self.root) as working:
                original = Path(working) / 'original'
                replacement = Path(working) / 'replacement'
                replacement.write_bytes(b'ordinary revision')
                leaf.rename(original)
                replacement.rename(leaf)
                leaf.rename(replacement)
                original.rename(leaf)
            self.assertTrue(os.path.samestat(before, leaf.lstat()))
            self.assertEqual(leaf.read_bytes(), data)
        self.assert_inventory_change_refuses(change)

    def test_replacing_model_folder_during_load_refuses(self):
        def change(directory):
            before = directory.stat()
            replacement = directory.with_name(directory.name + '-new')
            shutil.copytree(directory, replacement, symlinks=True)
            directory.rename(directory.with_name(directory.name + '-previous'))
            replacement.rename(directory)
            self.assertFalse(os.path.samestat(before, directory.stat()))
        self.assert_inventory_change_refuses(change)

    def test_post_load_checks_held_descriptor_even_when_named_fingerprint_is_unchanged(self):
        directory, files, descriptor = self.make_writable_assignment('approved-directory')
        real_fstat = os.fstat
        held = {}
        def load(path, **kwargs):
            held.update(self.held_files(directory, files))
            return object(), object()

        def observed_fstat(fd):
            # Inject one inconsistent descriptor observation only after load has returned.
            # Both real fixture files and the granted named fingerprint stay unchanged.
            if held and fd == held['supplement.txt']:
                return real_fstat(held['tokenizer.json'])
            return real_fstat(fd)

        with self.bound_load(descriptor, load) as request, patch('os.fstat', observed_fstat):
            with self.assertRaisesRegex(ValueError, 'approved model files changed'):
                worker.handle_sync(request)
            self.assertEqual(snapshot_fingerprint(str(directory), approved_directory=True), descriptor['modelFingerprint'])
            self.assertEqual(set(held), set(files))
            self.assertIsNone(worker.model)
            self.assertIsNone(worker.loader_view)

    def test_unlinked_darwin_fd_is_unsuitable_for_independent_deferred_opens(self):
        # This is the ordinary file API contract that ruled out the unlinked COW design.
        source=self.root/'offset-fixture'
        source.write_bytes(b'abc')
        with source.open('rb',buffering=0) as held:
            source.unlink()
            path=Path('/dev/fd')/str(held.fileno())
            with path.open('rb',buffering=0) as first, path.open('rb',buffering=0) as second:
                self.assertEqual(first.read(),b'abc')
                self.assertEqual(second.read(),b'')

if __name__ == '__main__':
    unittest.main()
