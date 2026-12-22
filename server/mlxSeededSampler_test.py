"""B1: per-request seeded sampling on the caller (Build) text path. No model, no MLX (imports blocked).

mlx is not importable on the review box, so the sampler is tested as a pure function through its injectable
`rng` (a deterministic, explicit-key stand-in for mx.random.key/split/categorical). The real MlxKeyRandom
adapter is exercised only on a Mac with mlx installed (not run here).
"""
import hashlib
import importlib.abc
import importlib.util
import math
import pathlib
import random
import sys
import threading
import types
import unittest
from unittest.mock import Mock, patch

sys.dont_write_bytecode = True


class BlockModels(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'mlx', 'mlx_lm', 'mlx_vlm', 'mflux', 'transformers', 'huggingface_hub'}:
            raise AssertionError('Real model import forbidden: ' + fullname)


sys.meta_path.insert(0, BlockModels())
_spec = importlib.util.spec_from_file_location('seed_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
worker = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(worker)


class Logits:
    """Tiny stand-in for an mx.array of log-probabilities (supports `* scalar`)."""

    def __init__(self, values):
        self.values = list(values)

    def __mul__(self, scale):
        return Logits(v * scale for v in self.values)


class KeyRandom:
    """Explicit-key PRNG with the mx.random contract used by make_seeded_sampler: key(seed), split(key), categorical."""

    def __init__(self):
        self.calls = []

    @staticmethod
    def _derive(key, tag):
        return int.from_bytes(hashlib.sha256(f'{key}:{tag}'.encode()).digest()[:8], 'big')

    def key(self, seed):
        self.calls.append(('key', seed))
        return self._derive('root', seed)

    def split(self, key):
        self.calls.append(('split', key))
        return self._derive(key, 0), self._derive(key, 1)

    def categorical(self, logits, key):
        self.calls.append(('categorical', key))
        top = max(logits.values)
        weights = [math.exp(v - top) for v in logits.values]
        draw = random.Random(key).random() * sum(weights)
        for index, weight in enumerate(weights):
            draw -= weight
            if draw < 0:
                return index
        return len(weights) - 1


# Synthetic log-probabilities: 6 near-equal candidates so temperature 0.2 still leaves real choice.
LOGITS = [Logits([-1.0, -1.05, -1.1, -1.02, -1.08, -1.04]), Logits([-2.0, -2.01, -2.03, -2.02, -2.0, -2.05])]


def draw(seed, n=48, temperature=0.2, rng=None):
    sampler = worker.make_seeded_sampler(temperature, seed, rng=rng or KeyRandom())
    return [sampler(LOGITS[i % 2]) for i in range(n)]


class SeededSamplerTests(unittest.TestCase):
    def test_same_seed_same_tokens(self):
        self.assertEqual(draw(7), draw(7))
        self.assertEqual(draw(2 ** 32 - 1), draw(2 ** 32 - 1))

    def test_different_seed_differs(self):
        self.assertNotEqual(draw(7), draw(8))
        self.assertNotEqual(draw(0), draw(1))

    def test_each_token_uses_a_fresh_split_key_and_temperature_scaling(self):
        rng = KeyRandom()
        seen = []
        rng_categorical = rng.categorical
        rng.categorical = lambda logits, key: (seen.append((logits.values, key)), rng_categorical(logits, key))[1]
        sampler = worker.make_seeded_sampler(0.2, 5, rng=rng)
        sampler(Logits([1.0, 2.0]))
        sampler(Logits([1.0, 2.0]))
        self.assertEqual(rng.calls[0], ('key', 5))
        self.assertEqual([v for v, _ in seen], [[5.0, 10.0], [5.0, 10.0]], 'logits scaled by 1/temperature')
        self.assertNotEqual(seen[0][1], seen[1][1], 'a new subkey per token')

    def test_per_request_state_no_leak_across_interleaved_requests_or_global_random(self):
        expected_a, expected_b = draw(11), draw(12)
        state = random.getstate()
        a = worker.make_seeded_sampler(0.2, 11, rng=KeyRandom())
        b = worker.make_seeded_sampler(0.2, 12, rng=KeyRandom())
        got_a, got_b = [], []
        for i in range(48):
            got_a.append(a(LOGITS[i % 2]))
            got_b.append(b(LOGITS[i % 2]))
        self.assertEqual((got_a, got_b), (expected_a, expected_b))
        self.assertEqual(random.getstate(), state, 'no process-global RNG is read or advanced')

    def test_non_positive_temperature_refused(self):
        with self.assertRaises(ValueError):
            worker.make_seeded_sampler(0, 1, rng=KeyRandom())

    def test_request_seed_validation(self):
        self.assertIsNone(worker.request_seed({}))
        for ok in (0, 1, 2 ** 32 - 1):
            self.assertEqual(worker.request_seed({'seed': ok}), ok)
        for bad in (-1, 2 ** 32, 1.0, 1.5, True, False, None, '1', [1]):
            with self.assertRaisesRegex(ValueError, 'Invalid generation seed', msg=repr(bad)):
                worker.request_seed({'seed': bad})


class SeededWorkerPathTests(unittest.TestCase):
    def setUp(self):
        self.stack = []
        for name, value in [('load_model', Mock()), ('build_prompt', Mock(return_value='synthetic')),
                            ('admit_chat_prompt', Mock(return_value='synthetic')), ('response_metrics', Mock(return_value={})),
                            ('make_json_object_processor', Mock(return_value=Mock(assert_complete=Mock())))]:
            p = patch.object(worker, name, value)
            p.start()
            self.stack.append(p)
        self.stream = patch.object(worker, 'stream_text', return_value=('{"kind":"x"}', None, False))
        self.generate = self.stream.start()
        self.stack.append(self.stream)

    def tearDown(self):
        for p in reversed(self.stack):
            p.stop()

    def request(self, **extra):
        return dict(mode='coding', maxTokens=64, temperature=0.2, requireContextAdmission=True, callerResponseFormat='json-object', **extra)

    def test_seed_reaches_stream_text_and_is_echoed(self):
        result = worker.generate_chat(self.request(seed=42), threading.Event())
        self.assertEqual(self.generate.call_args.kwargs['seed'], 42)
        self.assertEqual(self.generate.call_args.kwargs['temperature'], 0.2)
        self.assertEqual((result['seed'], result['temperature']), (42, 0.2))

    def test_unseeded_call_is_unchanged(self):
        result = worker.generate_chat(self.request(), threading.Event())
        self.assertNotIn('seed', self.generate.call_args.kwargs)
        self.assertNotIn('seed', result)
        self.assertNotIn('temperature', result)

    def test_invalid_or_misplaced_seed_never_generates(self):
        for req in (self.request(seed=-1), self.request(seed=2 ** 32), self.request(seed=0.5),
                    dict(mode='chat', maxTokens=64, temperature=0.7, seed=1)):
            with self.assertRaises(ValueError):
                worker.generate_chat(req, threading.Event())
        self.generate.assert_not_called()

    def test_batch_rows_refuse_a_seed(self):
        with self.assertRaisesRegex(ValueError, 'Invalid batch generation request'):
            worker.batch_prepare(dict(mode='chat', maxTokens=64, temperature=0.7, requireContextAdmission=True, seed=3))


class StreamTextSamplerTests(unittest.TestCase):
    """stream_text picks make_sampler(temp=...) exactly as before when unseeded, the seeded sampler otherwise."""

    def run_stream(self, **kwargs):
        used = []

        def generate(model, tokenizer, **kw):
            used.append(kw['sampler'])
            yield types.SimpleNamespace(text='ok')
        lm = types.ModuleType('mlx_lm')
        lm.stream_generate = generate
        samples = types.ModuleType('mlx_lm.sample_utils')
        samples.make_sampler = Mock(return_value='global-sampler')
        worker.model, worker.tokenizer = object(), object()
        with patch.dict(sys.modules, {'mlx_lm': lm, 'mlx_lm.sample_utils': samples}), \
                patch.object(worker, 'make_seeded_sampler', Mock(return_value='seeded-sampler')) as seeded:
            self.assertEqual(worker.stream_text('p', 8, 0.2, threading.Event(), **kwargs)[0], 'ok')
        return used, samples.make_sampler, seeded

    def test_unseeded(self):
        used, make, seeded = self.run_stream()
        make.assert_called_once_with(temp=0.2)
        seeded.assert_not_called()
        self.assertEqual(used, ['global-sampler'])

    def test_seeded(self):
        used, make, seeded = self.run_stream(seed=99)
        make.assert_not_called()
        seeded.assert_called_once_with(0.2, 99)
        self.assertEqual(used, ['seeded-sampler'])


if __name__ == '__main__':
    unittest.main()
