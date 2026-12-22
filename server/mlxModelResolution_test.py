"""Offline synthetic snapshot selection through the real worker admission and held loader."""
import importlib.abc
import importlib.util
import json
import os
import pathlib
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

from omlx.modelPin import snapshot_fingerprint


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


if __name__ == '__main__':
    unittest.main()
