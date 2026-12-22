"""Synthetic worker checks: imports of actual ML libraries are forbidden."""
import importlib.abc
import importlib.util
import pathlib
import sys
import threading
import types
import unittest
from unittest.mock import patch

class BlockModels(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'mlx', 'mlx_lm', 'mlx_vlm', 'mflux', 'transformers', 'huggingface_hub'}:
            raise AssertionError('Real model import forbidden: ' + fullname)

sys.meta_path.insert(0, BlockModels())
spec = importlib.util.spec_from_file_location('personal_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class PersonalWorkerTests(unittest.TestCase):
    def test_each_text_generation_has_no_reused_prompt_cache(self):
        wires = []
        def generate(model, tokenizer, **kwargs):
            self.assertIn('prompt_cache', kwargs, 'explicit per-request prompt-cache policy required')
            self.assertIsNone(kwargs['prompt_cache'], 'no prior request cache may enter generation')
            wires.append(kwargs)
            yield types.SimpleNamespace(text='answer')
        mlx_lm = types.ModuleType('mlx_lm')
        mlx_lm.stream_generate = generate
        samples = types.ModuleType('mlx_lm.sample_utils')
        samples.make_sampler = lambda **kwargs: object()
        worker.model, worker.tokenizer = object(), object()
        with patch.dict(sys.modules, {'mlx_lm': mlx_lm, 'mlx_lm.sample_utils': samples}):
            for prompt in ['LOCAL SENTINEL', 'PERSONAL SENTINEL']:
                self.assertEqual(worker.stream_text(prompt, 256, 0.7, threading.Event())[0], 'answer')
        self.assertEqual([w['prompt'] for w in wires], ['LOCAL SENTINEL', 'PERSONAL SENTINEL'])
        self.assertIsNot(wires[0], wires[1])

    def test_final_answer_sanitizer_discards_private_thought(self):
        self.assertEqual(worker.strip_generated_thinking('<think>secret</think>answer'), 'answer')
        self.assertEqual(worker.strip_generated_thinking('<think>unclosed secret'), '')
        self.assertEqual(worker.strip_generated_thinking('secret</think>answer'), 'answer')

if __name__ == '__main__':
    unittest.main()
