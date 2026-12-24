"""Offline synthetic snapshot selection through the real worker admission and held loader."""
from hashlib import sha256
import importlib.abc
import importlib.util
import io
import json
import os
import pathlib
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import mlxMediaModel
from omlx.modelPin import file_identity, snapshot_fingerprint


class BlockModels(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'mlx', 'mlx_lm', 'mlx_vlm', 'mflux', 'transformers', 'huggingface_hub'}:
            raise AssertionError('Real model/library import forbidden: ' + fullname)


# Importing the worker installs a startup tracer. Keep it and our import guard local to this test.
with patch.object(sys, 'meta_path', [BlockModels(), *sys.meta_path]):
    spec = importlib.util.spec_from_file_location('resolution_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
    w = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(w)

COMMIT = 'a' * 40
CANONICAL = 'synthetic/builtin-model'
EPOCH = '44444444-4444-4444-8444-444444444444'


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = pathlib.Path(tmp.name).resolve()
        self.snapshot = self.root / 'snapshots' / COMMIT
        self.snapshot.mkdir(parents=True)
        (self.snapshot / 'config.json').write_text('{"model_type":"synthetic_builtin"}')
        (self.snapshot / 'model.safetensors').write_bytes(b'synthetic test bytes')
        self.loaded = []
        self.enumerated = []
        lm, hub = types.ModuleType('mlx_lm'), types.ModuleType('huggingface_hub')

        def load(path, **kwargs):
            self.loaded.append((path, kwargs))
            return object(), types.SimpleNamespace(chat_template='', model_max_length=4096)

        def forbidden(*args, **kwargs):
            self.enumerated.append((args, kwargs))
            raise AssertionError('An approved local model must never trigger repository enumeration')

        lm.load, hub.snapshot_download = load, forbidden
        self.patch(patch.object(sys, 'meta_path', [BlockModels(), *sys.meta_path]))
        self.patch(patch.dict(sys.modules, {'mlx_lm': lm, 'huggingface_hub': hub}))
        self.patch(patch.multiple(
            w, authority=w.WorkerModelAdmission(None), MODEL='unselected', MODEL_SNAPSHOT='',
            model=None, tokenizer=None, loaded_model_path=None, loader_view=None, coding_model_pin={},
            vision_status=lambda: (False, None), image_status=lambda: (False, None),
            mlx_runtime_versions=lambda: ('fixture', 'fixture')))
        self.addCleanup(self.release_loader)
        self.addCleanup(self.assertEqual, self.enumerated, [])

    def patch(self, p):
        p.start()
        self.addCleanup(p.stop)

    def release_loader(self):
        if w.loader_view is not None:
            w.loader_view.__exit__(None, None, None)

    def descriptor(self, kind='hf-snapshot'):
        local = kind == 'approved-directory'
        pin = snapshot_fingerprint(self.snapshot, approved_directory=local)
        return {'model': CANONICAL, 'modelPath': str(self.snapshot), 'modelSnapshot': pin[:40] if local else COMMIT,
                'modelFingerprint': pin, 'locatorKind': kind}

    def admit_load(self, descriptor, *, schema=1, operation='load'):
        # Match mlxRuntime.ts's private bind and grant. Never put the pin in the public load request.
        binding = {'schema': schema, 'epoch': EPOCH, 'runtime': 'mlx-lm', 'model': descriptor}
        grant = {'id': EPOCH + ':1', 'op': operation, 'batch': False, 'mode': ''}
        read_fd, write_fd = os.pipe()
        self.addCleanup(os.close, read_fd)
        with os.fdopen(write_fd, 'wb') as channel:
            for row in (binding, grant):
                channel.write(json.dumps(row).encode() + b'\n')
        w.authority = w.WorkerModelAdmission(w.PrivateModelPipe(read_fd))
        # main() publishes identity only from the parsed private binding.
        w.MODEL = w.authority.descriptor['model']
        w.MODEL_SNAPSHOT = w.authority.descriptor['modelSnapshot']
        request = {'id': grant['id'], 'op': 'load'}
        w.authority.admit(request)
        return request

    def assert_load(self, descriptor, *, schema=1):
        result = w.handle_sync(self.admit_load(descriptor, schema=schema))
        self.assertTrue(result['ok'] and result['loaded'])
        self.assertEqual(result['model'], CANONICAL)
        self.assertEqual(result['modelPath'], str(self.snapshot))
        self.assertEqual(result['modelSnapshot'], descriptor['modelSnapshot'])
        self.assertEqual(result['codingSnapshot'], {'path': str(self.snapshot), 'revision': descriptor['modelSnapshot'],
                                                     'fingerprint': descriptor['modelFingerprint']})
        root = self.snapshot.stat()
        held = pathlib.Path('/.vol') / str(root.st_dev) / str(root.st_ino)
        self.assertTrue(held.samefile(self.snapshot))
        self.assertEqual(self.loaded, [(str(held), {'tokenizer_config': {'trust_remote_code': False}, 'lazy': False})])
        self.assertEqual(list(self.snapshot.glob('*.py')), [])

    def test_exact_pinned_target_keeps_canonical_identity_without_repository_python(self):
        self.assert_load(self.descriptor())

    def test_initial_load_and_warm_retry_have_distinct_startup_events(self):
        with patch.object(w, 'startup_event') as event:
            self.assert_load(self.descriptor())
            self.assert_load(self.descriptor())
        stages = [call.args[0] for call in event.call_args_list]
        self.assertEqual([s for s in stages if s in {
            'provider_import_begin', 'mlx_load_begin', 'mlx_load_end',
            'worker_ready', 'load_request_already_ready',
        }], ['provider_import_begin', 'mlx_load_begin', 'mlx_load_end',
             'worker_ready', 'load_request_already_ready', 'worker_ready'])

    def test_approved_local_directory_loads_offline_without_repository_python(self):
        self.snapshot = self.snapshot.rename(self.root / 'chosen-model')
        self.assert_load(self.descriptor('approved-directory'), schema=2)

    def test_missing_explicit_snapshot_refuses_without_repository_fallback(self):
        descriptor = self.descriptor()
        self.snapshot.rename(self.root / 'other-snapshot')
        request = self.admit_load(descriptor)
        with self.assertRaises(FileNotFoundError) as error:
            w.handle_sync(request)
        self.assertEqual(error.exception.filename, str(self.snapshot))
        self.assertEqual(self.loaded, [])

    def test_partial_or_mismatched_pin_refuses_before_load(self):
        valid = self.descriptor()
        for change in ({'modelSnapshot': ''}, {'modelPath': ''}, {'modelSnapshot': 'b' * 40},
                       {'modelSnapshot': 'not-a-commit'}, {'modelPath': 'relative/snapshot'},
                       {'modelFingerprint': ''}, {'locatorKind': 'repository'}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'bound model operation'):
                self.admit_load({**valid, **change})
        self.assertEqual(self.loaded, [])

    def test_unbound_directory_or_repository_cannot_select_a_model(self):
        for name in (str(self.snapshot), CANONICAL):
            with self.subTest(name=name), patch.dict(os.environ, {'ZEROOS_MAIN_MODEL': name,
                                                                  'ZEROOS_MAIN_MODEL_PATH': str(self.snapshot)}):
                request = {'id': EPOCH + ':1', 'op': 'load'}
                with self.assertRaisesRegex(ValueError, 'bound model operation'):
                    w.authority.admit(request)
                with self.assertRaisesRegex(ValueError, 'bound model operation'):
                    w.handle_sync(request)
        self.assertEqual(self.loaded, [])

    def test_grant_for_another_operation_cannot_load(self):
        with self.assertRaisesRegex(ValueError, 'bound model operation'):
            self.admit_load(self.descriptor(), operation='chat')
        self.assertEqual(self.loaded, [])

    def test_changed_after_admission_refuses_before_load(self):
        request = self.admit_load(self.descriptor())
        (self.snapshot / 'model.safetensors').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'approved model files changed'):
            w.handle_sync(request)
        self.assertEqual(self.loaded, [])

    def test_changed_during_load_never_publishes_a_model(self):
        request = self.admit_load(self.descriptor())
        original = sys.modules['mlx_lm'].load

        def changing_load(*args, **kwargs):
            result = original(*args, **kwargs)
            (self.snapshot / 'config.json').write_text('{}')
            return result

        sys.modules['mlx_lm'].load = changing_load
        with self.assertRaisesRegex(ValueError, 'approved model files changed'):
            w.handle_sync(request)
        self.assertEqual(len(self.loaded), 1)
        self.assertIsNone(w.model)
        self.assertIsNone(w.tokenizer)
        self.assertIsNone(w.loaded_model_path)
        self.assertIsNone(w.loader_view)
        self.assertEqual(w.coding_model_pin, {})


class LocalKleinProjectionTests(unittest.TestCase):
    """Exercise the real clone and recheck path with tiny, offline, synthetic files."""

    model_id = 'flux2-klein-4b-4bit-mlx'

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = pathlib.Path(tmp.name).resolve()
        self.model = base / 'Local variant'
        self.catalog = base / 'shared/media-model-profiles.json'
        self.catalog.parent.mkdir()
        catalog = json.loads((pathlib.Path(__file__).resolve().parents[1] / 'shared/media-model-profiles.json').read_bytes())
        self.profile = next(row for row in catalog if row['id'] == self.model_id)
        self.shards = [self.model / f'transformer/{i}.safetensors' for i in range(2)]
        self.profile['localHeaders'] = []
        for row in self.profile['files']:
            path = self.model / row['file']
            path.parent.mkdir(parents=True, exist_ok=True)
            content = path.name.encode()
            if path in self.shards:
                header = json.dumps({path.stem: {'dtype': 'U8', 'shape': [4], 'data_offsets': [0, 4]}}).encode()
                self.profile['localHeaders'].append({'bytes': len(header), 'sha256': sha256(header).hexdigest()})
                content = len(header).to_bytes(8, 'little') + header + b'base'
            path.write_bytes(content)
            row.update(bytes=len(content), sha256=sha256(content).hexdigest())
        self.catalog.write_text(json.dumps(catalog))
        redirect = patch.object(mlxMediaModel, '__file__', str(base / 'server/mlxMediaModel.py'))
        redirect.start()
        self.addCleanup(redirect.stop)

    def grant(self, local=True, hashes=None):
        # Independently construct the expression shared with the supervisor.
        files = [self.model / row['file'] for row in self.profile['files']]
        stamp = sha256()
        def add(*values):
            for value in values:
                stamp.update(str(value).encode('ascii') + b'\0')
        for path in files:
            add(path.relative_to(self.model), '', *file_identity(path.lstat()), *file_identity(path.stat()))
        add('', *file_identity(self.model.stat()))
        for directory in dict.fromkeys(path.parent for path in files):
            add(directory.name, *file_identity(directory.stat()))
        grant = dict(profile=self.profile['id'], name='Synthetic', modelPath=str(self.model),
                     modelFingerprint=stamp.hexdigest())
        if local:
            pins = hashes if hashes is not None else [sha256(path.read_bytes()).hexdigest() for path in self.shards]
            grant['localTransformer'] = pins
            encoded = '\0'.join(['zeroos-local-transformer-v1', self.profile['id'], stamp.hexdigest(), *pins]).encode('ascii')
            grant['modelFingerprint'] = sha256(encoded).hexdigest()
        return grant

    def variant(self, index=0):
        path = self.shards[index]
        path.write_bytes(path.read_bytes()[:-4] + b'tune')

    def test_catalog_remains_exact_and_local_grant_requires_a_changed_payload(self):
        view = mlxMediaModel.MediaModelFiles(self.grant(local=False))
        view.close()
        with self.assertRaises(ValueError):
            mlxMediaModel.MediaModelFiles(self.grant())
        self.variant()
        with self.assertRaises(ValueError):
            mlxMediaModel.MediaModelFiles(self.grant(local=False))

    def test_local_payload_is_pinned_in_private_copy_and_on_recheck(self):
        for i in (0, 1):
            self.variant(i)
            with self.subTest(changed=i + 1):
                view = mlxMediaModel.MediaModelFiles(self.grant())
                try:
                    view.recheck()
                    private = view.path / 'transformer/0.safetensors'
                    self.assertEqual(private.read_bytes(), self.shards[0].read_bytes())
                    private.write_bytes(private.read_bytes()[:-4] + b'edit')
                    with self.assertRaises(ValueError):
                        view.recheck()
                finally:
                    view.close()
                self.assertFalse(view.path.exists())

    def test_private_worker_reuses_only_the_same_approved_variant(self):
        self.variant()
        chosen = self.grant()
        missing = {k: v for k, v in chosen.items() if k != 'localTransformer'}
        changed = dict(chosen, localTransformer=['0' * 64, '1' * 64])
        cases = [('load_capability', 'image', chosen), ('image', 'image', chosen),
                 ('image', 'image', missing), ('image', 'image', changed),
                 ('image', 'vision', chosen), ('load_capability', 'vision', chosen)]
        messages = [dict(schema=2, epoch=EPOCH, runtime='mlx-lm', model=None)]
        requests = []
        for i, (op, role, choice) in enumerate(cases, 1):
            request = dict(op=op, id=f'{EPOCH}:{i}')
            messages.append(dict(request, role=role, selection=choice))
            if op == 'load_capability':
                request['capability'] = role
            requests.append(request)
        frames = io.BytesIO(b''.join(json.dumps(m).encode() + b'\n' for m in messages))
        auth = w.WorkerModelAdmission(frames)
        with patch.object(w, 'authority', auth), patch.object(w, 'media_files', {}), \
                patch.object(sys, 'meta_path', [BlockModels(), *sys.meta_path]):
            try:
                auth.admit(requests[0])
                view = w.bind_media(requests[0], 'image')
                auth.admit(requests[1])
                self.assertIs(w.bind_media(requests[1], 'image'), view)
                for request in requests[2:4]:
                    auth.admit(request)
                    with self.assertRaises(ValueError):
                        w.bind_media(request, 'image')
                with self.assertRaises(ValueError):
                    auth.admit(requests[4])
                auth.admit(requests[5])
                with self.assertRaises(ValueError):
                    w.bind_media(requests[5], 'vision')
                self.assertIs(w.media_files['image'], view)
                view.recheck()
            finally:
                w.unload_image_model()

    def test_missing_malformed_or_reordered_catalog_headers_cannot_grant_access(self):
        self.variant(1)
        grant = self.grant()
        headers = self.profile.pop('localHeaders')
        for value in (None, [], headers[:1], headers[::-1], [dict(headers[0], bytes=True), headers[1]],
                      [dict(headers[0], sha256='0' * 64), headers[1]]):
            if value is not None:
                self.profile['localHeaders'] = value
            self.catalog.write_text(json.dumps([self.profile]))
            with self.subTest(value=value), self.assertRaises(ValueError):
                mlxMediaModel.MediaModelFiles(grant)

    def test_source_changes_invalidate_live_projection_and_stale_grant(self):
        self.variant(1)
        grant = self.grant()
        view = mlxMediaModel.MediaModelFiles(grant)
        try:
            self.variant(0)
            with self.assertRaises(ValueError):
                view.recheck()
            with self.assertRaises(ValueError):
                mlxMediaModel.MediaModelFiles(grant)
        finally:
            view.close()

    def test_untrusted_length_header_and_shard_size_even_with_fresh_hashes(self):
        self.variant()
        shard = self.shards[1]
        original = shard.read_bytes()
        for replacement in (b'\xff' * 8 + original[8:], original[:8] + b'!' + original[9:], original + b'!'):
            shard.write_bytes(replacement)
            with self.subTest(replacement=replacement), self.assertRaises(ValueError):
                mlxMediaModel.MediaModelFiles(self.grant())

    def test_no_substitution_of_payload_or_other_components(self):
        self.variant()
        pins = self.grant()['localTransformer']
        self.variant(1)
        with self.assertRaises(ValueError):
            mlxMediaModel.MediaModelFiles(self.grant(hashes=pins))
        for name in ('tokenizer/tokenizer.json', 'transformer/model.safetensors.index.json',
                     'text_encoder/0.safetensors', 'vae/0.safetensors'):
            path = self.model / name
            original = path.read_bytes()
            path.write_bytes(b'!' * len(original))
            with self.subTest(name=name), self.assertRaises(ValueError):
                mlxMediaModel.MediaModelFiles(self.grant())
            path.write_bytes(original)

    def test_reject_malformed_grants_and_unbound_fingerprints(self):
        self.variant()
        valid = self.grant()
        a, b = valid['localTransformer']
        for pins in (None, {}, [], [a], [a, b, b], [b, a], [a.upper(), b], [a, 1], [a + ' ', b]):
            with self.subTest(pins=pins), self.assertRaises(ValueError):
                mlxMediaModel.MediaModelFiles({**valid, 'localTransformer': pins})
        for change in ({'profile': 'z-image-turbo-4bit-mflux' if self.model_id.startswith('flux') else 'flux2-klein-4b-4bit-mlx'}, {'profile': 'flux2-klein-9b-4bit-mlx'},
                       {'modelFingerprint': self.grant(local=False)['modelFingerprint']}, {'other': 'x'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                mlxMediaModel.MediaModelFiles({**valid, **change})

    def test_refuse_local_grant_for_linked_shards_and_hub_snapshots(self):
        self.variant()
        shard = self.shards[0]
        target = self.model.parent / 'target'
        shard.rename(target)
        shard.symlink_to(target)
        with self.assertRaises(ValueError):
            mlxMediaModel.MediaModelFiles(self.grant())
        shard.unlink()
        target.rename(shard)
        nested = self.model.parent / 'other/snapshots' / COMMIT
        nested.parent.mkdir(parents=True)
        self.model.rename(nested)
        self.model = nested
        self.shards = [nested / 'transformer' / shard.name for shard in self.shards]
        with self.assertRaises(ValueError):
            mlxMediaModel.MediaModelFiles(self.grant())
        snapshot = nested.parents[2] / 'models--example--klein/snapshots' / COMMIT
        snapshot.parent.mkdir(parents=True)
        self.model.rename(snapshot)
        self.model = snapshot
        self.shards = [snapshot / 'transformer' / shard.name for shard in self.shards]
        with self.assertRaises(ValueError):
            mlxMediaModel.MediaModelFiles(self.grant())


class LocalZImageProjectionTests(LocalKleinProjectionTests):
    model_id = 'z-image-turbo-4bit-mflux'


if __name__ == '__main__':
    unittest.main()
