"""PRODUCT-03: callback-aware cancellation and explicit completion reasons.

No model, no MLX: a deterministic fake of mlx-lm 0.32.2 `stream_generate`
(ported control flow of mlx_lm/generate.py generate_step lines 425-466 and
stream_generate lines 701-753) drives the real worker `stream_text`, so a
cancel set during a prefill chunk is observed by the worker's
`prompt_progress_callback`. Sleep-free: every interleaving uses Events.
"""
import importlib.abc
import importlib.util
import io
import json
import pathlib
import sys
import threading
import types
import unittest
from unittest.mock import patch


class BlockModels(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'mlx', 'mlx_lm', 'mlx_vlm', 'mflux', 'transformers', 'huggingface_hub'}:
            raise AssertionError('Model import forbidden')


sys.meta_path.insert(0, BlockModels())
_spec = importlib.util.spec_from_file_location('product03_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
worker = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(worker)
from mlxWorkerProtocol import WorkerProtocol  # noqa: E402

EOS = 0
CAP = 2700  # PERSONAL_REPLY_LIMITS.maxTokens (better-chats-1: raised from 256 on Owner's GO, t696u).


class FakeMlxLm:
    """Faithful control-flow port of mlx-lm 0.32.2 generation (no tensors)."""

    def __init__(self, script, prefill_step_size=4):
        self.script = list(script)
        self.step = prefill_step_size
        self.chunks = []        # prefill chunk sizes actually computed
        self.yielded = 0        # tokens produced by generate_step
        self.calls = 0
        self.kwargs = None
        self.during_chunk = None  # hook(index) run while a prefill chunk "computes"
        self.raise_at_token = None

    def generate_step(self, prompt, max_tokens, prompt_progress_callback=None, **_):
        callback = prompt_progress_callback or (lambda *_: None)
        total = len(prompt)
        processed = 0
        callback(processed, total)                        # generate.py:429
        while total - processed > 1:                      # generate.py:430
            n = min(self.step, (total - processed) - 1)
            if self.during_chunk is not None:
                self.during_chunk(len(self.chunks))
            self.chunks.append(n)                         # _model_call on chunk
            processed += n
            callback(processed, total)                    # generate.py:444
        n = 0
        while True:                                       # generate.py:455
            if n == 0:
                callback(total, total)                    # generate.py:463
            if n == max_tokens:
                break
            if self.raise_at_token is not None and n == self.raise_at_token:
                raise RuntimeError('synthetic generator failure')
            token = self.script[n] if n < len(self.script) else 7
            self.yielded += 1
            yield token
            n += 1

    def stream_generate(self, model, tokenizer, prompt, max_tokens=CAP, **kwargs):
        self.calls += 1
        self.kwargs = kwargs
        assert isinstance(prompt, list), 'worker passes admitted token ids; no re-tokenization'
        token = None
        n = -1
        for n, token in enumerate(self.generate_step(prompt, max_tokens, **kwargs)):   # :716
            if token in tokenizer.eos_token_ids:                                       # :721
                break
            if (n + 1) == max_tokens:                                                  # :725
                break
            yield types.SimpleNamespace(text='w', token=token, prompt_tokens=len(prompt), prompt_tps=1.0,
                                        generation_tokens=n + 1, generation_tps=1.0, peak_memory=0.0,
                                        finish_reason=None)
        yield types.SimpleNamespace(text='' if token in tokenizer.eos_token_ids else 'w', token=token,
                                    prompt_tokens=len(prompt), prompt_tps=1.0, generation_tokens=n + 1,
                                    generation_tps=1.0, peak_memory=0.0,
                                    finish_reason='stop' if token in tokenizer.eos_token_ids else 'length')  # :752


class Tokenizer:
    def __init__(self, test):
        self.test = test
        self.eos_token_ids = {EOS}
        self.chat_template = ''
        self.encoded = 0
        self.on_template = None
        self.on_encode = None

    def apply_chat_template(self, messages, **kwargs):
        if self.on_template:
            self.on_template()
        return 'SERIALIZED:' + ''.join(m['content'] for m in messages)

    def encode(self, prompt, add_special_tokens):
        self.encoded += 1
        if self.on_encode:
            self.on_encode()
        return [5] * 10   # ten prompt tokens -> prefill chunks 4, 4, 1 at step 4


class Product03WorkerTests(unittest.TestCase):
    def setUp(self):
        self.cancel = threading.Event()
        self.fake = FakeMlxLm([7, 7, 7, EOS])
        worker.load_model = lambda: None
        worker.context_window_tokens = lambda: 100000
        worker.supports_thinking = lambda: True
        worker.tokenizer = Tokenizer(self)
        worker.model = object()
        lm = types.ModuleType('mlx_lm')
        lm.stream_generate = lambda *a, **k: self.fake.stream_generate(*a, **k)
        sample = types.ModuleType('mlx_lm.sample_utils')
        sample.make_sampler = lambda temp: ('sampler', temp)
        modules = patch.dict(sys.modules, {'mlx_lm': lm, 'mlx_lm.sample_utils': sample})
        modules.start()
        self.addCleanup(modules.stop)
        env = patch.dict('os.environ', {}, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def chat(self, max_tokens=CAP, mode='chat'):
        return worker.generate_chat({'op': 'chat', 'mode': mode, 'messages': [{'role': 'user', 'content': 'q'}],
                                     'maxTokens': max_tokens, 'requireContextAdmission': True, 'temperature': 0.7},
                                    self.cancel)

    def assertCancelled(self, result):
        self.assertEqual(result, {'ok': False, 'cancelled': True, 'error': 'Generation cancelled',
                                  'completionReason': 'cancelled'})

    # --- cancellation at prefill/progress boundaries -------------------------------------------
    def test_progress_callback_is_supplied_to_stream_generate(self):
        self.assertEqual(self.chat()['completionReason'], 'eos')
        self.assertTrue(callable(self.fake.kwargs.get('prompt_progress_callback')))
        self.assertEqual(self.fake.chunks, [4, 4, 1])

    def test_cancel_during_first_prefill_chunk_stops_before_next_chunk_and_any_token(self):
        seen = []
        original = self.fake.generate_step
        def spy(prompt, max_tokens, prompt_progress_callback=None, **kw):
            def cb(processed, total):
                seen.append((processed, total))
                prompt_progress_callback(processed, total)
            return original(prompt, max_tokens, prompt_progress_callback=cb, **kw)
        self.fake.generate_step = spy
        self.fake.during_chunk = lambda index: index == 0 and self.cancel.set()
        self.assertCancelled(self.chat())
        self.assertEqual(self.fake.chunks, [4], 'no further prefill chunk after the cancel boundary')
        self.assertEqual(seen, [(0, 10), (4, 10)])
        self.assertEqual(self.fake.yielded, 0)

    def test_cancel_during_last_prefill_chunk_lands_before_first_token(self):
        self.fake.during_chunk = lambda index: index == 2 and self.cancel.set()
        self.assertCancelled(self.chat())
        self.assertEqual(self.fake.chunks, [4, 4, 1])
        self.assertEqual(self.fake.yielded, 0)

    def test_threaded_cancel_op_mid_prefill_publishes_cancelled_through_protocol(self):
        entered, release, done = threading.Event(), threading.Event(), threading.Event()
        def during(index):
            if index == 1:
                entered.set()
                self.assertTrue(release.wait(5))
        self.fake.during_chunk = during

        class Output(io.StringIO):
            def write(inner, value):
                n = super().write(value)
                if '"id": "gen"' in value:
                    done.set()
                return n
        out = Output()
        protocol = WorkerProtocol(out, worker.handle_sync, worker.run_generation)
        protocol.dispatch({'protocol': 1, 'id': 'gen', 'op': 'chat', 'mode': 'chat', 'maxTokens': CAP,
                           'requireContextAdmission': True, 'messages': [{'role': 'user', 'content': 'q'}]})
        self.assertTrue(entered.wait(5))
        protocol.dispatch({'protocol': 1, 'id': 'c', 'op': 'cancel', 'targetId': 'gen'})
        release.set()
        self.assertTrue(done.wait(5))
        replies = {r['id']: r for r in map(json.loads, out.getvalue().splitlines())}
        self.assertEqual(replies['c']['cancelled'], True)
        self.assertEqual(replies['gen']['completionReason'], 'cancelled')
        self.assertTrue(replies['gen']['cancelled'])
        self.assertNotIn('text', replies['gen'])
        self.assertEqual(self.fake.chunks, [4, 4], 'cancel observed at the chunk-2 progress boundary')
        self.assertEqual(self.fake.yielded, 0)
        self.assertIsNone(protocol.active)

    def test_reasoning_cancel_mid_prefill_of_answer_pass(self):
        worker.tokenizer.chat_template = 'enable_thinking <think>'
        self.fake.during_chunk = lambda index: self.fake.calls == 2 and self.cancel.set()
        self.fake.script = [7, EOS]
        self.assertCancelled(self.chat(mode='reasoning'))
        self.assertEqual(self.fake.calls, 2)
        self.assertEqual(self.fake.chunks, [4, 4, 1, 4], 'answer pass stops at its first prefill boundary')
        self.assertEqual(self.fake.yielded, 2, 'only the thinking pass produced tokens')

    # --- tokenization boundaries -----------------------------------------------------------------
    def test_cancel_before_tokenization_never_encodes_or_generates(self):
        worker.tokenizer.on_template = self.cancel.set
        self.assertCancelled(self.chat())
        self.assertEqual(worker.tokenizer.encoded, 0)
        self.assertEqual(self.fake.calls, 0)

    def spy_stream_text(self):
        entries = []
        def spy(*a, **k):
            entries.append(1)
            return _spec_stream(*a, **k)
        worker.stream_text = spy
        self.addCleanup(lambda: setattr(worker, 'stream_text', _spec_stream))
        return entries

    def test_cancel_after_tokenization_never_generates(self):
        entries = self.spy_stream_text()
        worker.tokenizer.on_encode = self.cancel.set
        self.assertCancelled(self.chat())
        self.assertEqual(worker.tokenizer.encoded, 1)
        self.assertEqual(self.fake.calls, 0)
        # The post-tokenization check itself must stop the request: no downstream work
        # (processor setup, stream entry) may run, not merely stream_text's own entry guard.
        self.assertEqual(entries, [], 'stream_text is never entered after tokenization saw cancel')

    def test_reasoning_cancel_after_second_pass_tokenization(self):
        worker.tokenizer.chat_template = 'enable_thinking <think>'
        self.fake.script = [7, EOS]
        def encode_hook():
            if worker.tokenizer.encoded == 2:
                self.cancel.set()
        worker.tokenizer.on_encode = encode_hook
        entries = self.spy_stream_text()
        self.assertCancelled(self.chat(mode='reasoning'))
        self.assertEqual(self.fake.calls, 1, 'answer pass never starts after its tokenization saw cancel')
        self.assertEqual(len(entries), 1, 'answer-pass stream_text is never entered')

    # --- completion reason from the finish signal, never from token count --------------------------
    def test_eos_exactly_at_cap_is_eos_not_length(self):
        self.fake.script = [7] * (CAP - 1) + [EOS]
        result = self.chat()
        self.assertEqual((result['ok'], result['generationTokens'], result['finishReason']), (True, CAP, 'stop'))
        self.assertEqual(result['completionReason'], 'eos')

    def test_real_length_truncation_is_length(self):
        self.fake.script = [7] * (CAP + 5)
        result = self.chat()
        self.assertEqual((result['generationTokens'], result['finishReason']), (CAP, 'length'))
        self.assertEqual(result['completionReason'], 'length')

    def test_short_eos_is_eos(self):
        result = self.chat()
        self.assertEqual((result['generationTokens'], result['completionReason']), (4, 'eos'))

    def test_reasoning_reason_comes_from_answer_pass(self):
        worker.tokenizer.chat_template = 'enable_thinking <think>'
        self.fake.script = [7] * 300  # thinking pass truncated, answer pass also length
        result = self.chat(max_tokens=CAP, mode='reasoning')
        self.assertEqual(result['completionReason'], 'length')
        self.fake.script = [7, EOS]
        self.assertEqual(self.chat(mode='reasoning')['completionReason'], 'eos')

    def test_missing_finish_signal_gives_no_reason(self):
        worker.stream_text = lambda prompt, max_tokens, temperature, cancel_event, **k: ('answer', None, False)
        self.addCleanup(lambda: setattr(worker, 'stream_text', _spec_stream))
        self.assertNotIn('completionReason', self.chat())
        last = types.SimpleNamespace(finish_reason=None, prompt_tokens=1, generation_tokens=CAP, prompt_tps=0,
                                     generation_tps=0, peak_memory=0)
        worker.stream_text = lambda prompt, max_tokens, temperature, cancel_event, **k: ('answer', last, False)
        self.assertNotIn('completionReason', self.chat(), 'a full-cap count alone never implies length')

    # --- protocol: failure, validation, late publication ------------------------------------------
    def run_protocol(self, generate, request=None):
        out = io.StringIO()
        protocol = WorkerProtocol(out, lambda r: {}, generate)
        cancelled = threading.Event()
        from mlxWorkerProtocol import Identity
        identity = Identity('r', 'chat')
        protocol.active = (identity, cancelled)
        protocol.run_generation(identity, request or {'op': 'chat'}, cancelled)
        return json.loads(out.getvalue())

    def test_generator_failure_is_failed(self):
        self.fake.raise_at_token = 2
        reply = self.run_protocol(lambda req, ev: worker.generate_chat(
            {'op': 'chat', 'mode': 'chat', 'messages': [{'role': 'user', 'content': 'q'}], 'maxTokens': CAP}, ev))
        self.assertEqual((reply['ok'], reply['completionReason']), (False, 'failed'))
        self.assertIn('synthetic generator failure', reply['error'])

    def test_protocol_rejects_unknown_or_inconsistent_reason(self):
        for bad in [{'ok': True, 'text': 'x', 'completionReason': 'truncated'},
                    {'ok': True, 'text': 'x', 'completionReason': 'cancelled'},
                    {'ok': False, 'error': 'e', 'cancelled': True, 'completionReason': 'eos'}]:
            reply = self.run_protocol(lambda req, ev, bad=bad: dict(bad))
            self.assertEqual((reply['ok'], reply['completionReason']), (False, 'failed'), bad)
            self.assertNotIn('text', reply)

    def test_no_late_publication_after_cancel(self):
        def finishes_after_cancel(req, ev):
            ev.set()  # cancel arrives while the final reply is being assembled
            return {'ok': True, 'text': 'late answer', 'completionReason': 'eos'}
        reply = self.run_protocol(finishes_after_cancel)
        self.assertEqual(reply['completionReason'], 'cancelled')
        self.assertTrue(reply['cancelled'])
        self.assertNotIn('text', reply)


_spec_stream = worker.stream_text

if __name__ == '__main__':
    unittest.main()
