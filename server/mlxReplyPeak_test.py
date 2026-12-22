"""Per-reply MLX peak memory: dependency-free fakes only; real model imports are blocked."""
import importlib.abc
import importlib.util
import io
import json
import os
import pathlib
import sys
import tempfile
import threading
import types
import unittest
from unittest.mock import patch

from omlx.modelPin import snapshot_fingerprint

GIB = 1024 ** 3


class BlockModels(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'mlx', 'mlx_lm', 'mlx_vlm', 'mflux', 'transformers', 'huggingface_hub'}:
            raise AssertionError('Model import forbidden: ' + fullname)


sys.meta_path.insert(0, BlockModels())
spec = importlib.util.spec_from_file_location('peak_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class FakeCore(types.ModuleType):
    """MLX's counter semantics: peak follows active memory and only a reset lowers it."""
    def __init__(self, resettable=True):
        super().__init__('mlx.core')
        self.active = 0
        self.peak = 0
        self.resets = 0
        if resettable:
            self.reset_peak_memory = self._reset

    def allocate(self, size):
        self.active += size
        self.peak = max(self.peak, self.active)

    def free(self, size):
        self.active -= size

    def _reset(self):
        self.resets += 1
        self.peak = 0

    def get_peak_memory(self):
        return self.peak


class ReplyPeakTests(unittest.TestCase):
    def setUp(self):
        self.core = FakeCore()
        self.reply_bytes = []
        # Bind two sequential requests to the same synthetic resident model.
        area = tempfile.TemporaryDirectory()
        self.addCleanup(area.cleanup)
        root = pathlib.Path(area.name).resolve()
        (root / 'config.json').write_text('{"model_type":"synthetic"}')
        (root / 'model.safetensors').write_bytes(b'fixture')
        pin = snapshot_fingerprint(str(root), approved_directory=True)
        descriptor = dict(model='fixture', modelPath=str(root), modelFingerprint=pin,
                          modelSnapshot=pin[:40], locatorKind='approved-directory')
        epoch = 'aaaa0000-0000-4000-8000-000000000000'
        ids = [epoch + ':1', epoch + ':2']
        self.request_ids = iter(ids)
        rows = [dict(schema=2, epoch=epoch, runtime='mlx-lm', model=descriptor)]
        rows.extend(dict(id=key, op='chat', batch=False, mode='chat') for key in ids)
        stream = io.BytesIO(b''.join(json.dumps(row).encode() + b'\n' for row in rows))
        self.addCleanup(setattr, worker, 'authority', worker.authority)
        worker.authority = worker.WorkerModelAdmission(stream)
        worker.model = object()
        worker.context_window_tokens = lambda: 1_000_000
        worker.supports_thinking = lambda: True
        worker.build_prompt = lambda messages, mode: 'SERIALIZED:' + ''.join(m['content'] for m in messages)
        worker.tokenizer = types.SimpleNamespace(encode=lambda prompt, **kwargs: [1] * len(prompt))

        def stream(prompt, max_tokens, **kwargs):
            transient = self.reply_bytes.pop(0)
            self.core.allocate(transient)
            self.core.free(transient)
            # mlx_lm reports the worker-lifetime high-water mark in decimal GB; it must never be shown as this reply's.
            last = types.SimpleNamespace(finish_reason='stop', generation_tokens=1, peak_memory=99.0,
                                         prompt_tokens=len(prompt), prompt_tps=1.0, generation_tps=1.0)
            return ('private</think>' if max_tokens == 32 else 'answer'), last, False
        worker.stream_text = stream
        env = patch.dict('os.environ', {}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        self.use_core(self.core)
        # Resident weights plus an earlier, larger reply: the lifetime high-water mark is 14 GiB.
        self.core.allocate(5 * GIB)
        self.core.allocate(9 * GIB)
        self.core.free(9 * GIB)

    def use_core(self, core):
        parent = types.ModuleType('mlx')
        parent.core = core
        modules = patch.dict(sys.modules, {'mlx': parent, 'mlx.core': core})
        modules.start()
        self.addCleanup(modules.stop)

    def chat(self):
        request = {'id': next(self.request_ids), 'op': 'chat', 'mode': 'chat',
                   'messages': [{'role': 'user', 'content': 'owner'}],
                   'maxTokens': 10, 'requireContextAdmission': True}
        worker.authority.admit(request)
        return worker.generate_chat(request, threading.Event())

    def test_each_chat_reply_reports_its_own_peak_in_gib(self):
        self.reply_bytes = [2 * GIB, 1 * GIB]
        first, second = self.chat(), self.chat()
        self.assertEqual(first['peakMemoryGb'], 7.0)
        self.assertEqual(second['peakMemoryGb'], 6.0)
        self.assertEqual(self.core.resets, 2)

    def test_reasoning_reports_one_peak_across_thinking_and_answer(self):
        self.reply_bytes = [3 * GIB, 1 * GIB]
        result = worker.generate_reasoning([{'role': 'user', 'content': 'owner'}], 10, 32, threading.Event())
        self.assertEqual(result['peakMemoryGb'], 8.0)
        self.assertEqual(self.core.resets, 1)

    def test_image_reports_peak_of_that_render(self):
        rendered = []

        def render(**kwargs):
            self.core.allocate(4 * GIB)
            self.core.free(4 * GIB)
            rendered.append(kwargs)
            image = types.SimpleNamespace(size=(kwargs['width'], kwargs['height']))
            return types.SimpleNamespace(image=image, save=lambda path, overwrite: None)
        worker.image_status = lambda: (True, None)
        worker.load_image_model = lambda: types.SimpleNamespace(generate_image=render)
        profile = types.SimpleNamespace(profile={'id': 'flux2-klein-4b-4bit-mlx', 'role': 'image'})
        with patch.dict(worker.media_files, image=profile), tempfile.TemporaryDirectory() as folder:
            result = worker.generate_image({'prompt': 'synthetic', 'outputPath': os.path.join(folder, 'out', 'image.png')})
        self.assertEqual(len(rendered), 1)
        self.assertEqual(result['peakMemoryGb'], 9.0)
        self.assertEqual(self.core.resets, 1)

    def test_without_a_per_reply_window_no_peak_is_reported(self):
        legacy = FakeCore(resettable=False)
        legacy.allocate(14 * GIB)
        self.core = legacy
        self.use_core(legacy)
        self.reply_bytes = [2 * GIB]
        self.assertNotIn('peakMemoryGb', self.chat(), 'a lifetime figure is never relabelled as this reply')

    def test_unmeasured_or_unavailable_peak_is_omitted(self):
        self.core.allocate = lambda size: None
        self.reply_bytes = [2 * GIB]
        self.assertNotIn('peakMemoryGb', self.chat(), 'zero after reset is not a measurement')
        modules = patch.dict(sys.modules)
        modules.start()
        self.addCleanup(modules.stop)
        sys.modules.pop('mlx', None)
        sys.modules.pop('mlx.core', None)
        self.reply_bytes = [2 * GIB]
        self.assertNotIn('peakMemoryGb', self.chat(), 'no MLX counter means no figure')


if __name__ == '__main__':
    unittest.main()
