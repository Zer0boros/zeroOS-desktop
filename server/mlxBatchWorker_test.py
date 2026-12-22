"""parallel-gen-1: batched phone replies in the MLX worker, with a fake of mlx-lm 0.32.2 BatchGenerator.

No model, no MLX, no network: model imports are blocked. The fake keeps BatchGenerator's contract
(insert -> uids, next -> (prompt responses, generation responses), remove(uids), close; prompts are read
one chunk per step, every generating reply gets one token per step; finish_reason "stop" on EOS (token not
kept) or "length" at max_tokens (token kept)). Events/conditions only, no sleeps.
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
            raise AssertionError('Model import forbidden: ' + fullname)


sys.meta_path.insert(0, BlockModels())
_spec = importlib.util.spec_from_file_location('batch_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
worker = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(worker)
from mlxWorkerProtocol import WorkerProtocol  # noqa: E402
from mlxBatchScheduler import BatchScheduler  # noqa: E402

EOS = 0


class FakeBatchGenerator:
    """Contract fake of mlx_lm.generate.BatchGenerator (0.32.2, generate.py:1486-1857)."""
    instances = []

    def __init__(self, script_for, prefill_step=4):
        self.script_for = script_for
        self.prefill_step = prefill_step
        self.uid_count = 0
        self.prompting = []      # [uid, remaining prompt tokens, max_tokens, script]
        self.generating = {}     # uid -> [count, max_tokens, script]
        self.removed = []
        self.closed = False
        self.steps = 0
        self.max_concurrent = 0
        self.fail_on_step = None
        self.gate = None         # optional threading.Event each step waits for
        FakeBatchGenerator.instances.append(self)

    def insert(self, prompts, max_tokens=None, samplers=None, **_):
        assert not self.closed
        uids = []
        for prompt, cap in zip(prompts, max_tokens):
            uid = self.uid_count
            self.uid_count += 1
            self.prompting.append([uid, len(prompt), cap, list(self.script_for(prompt))])
            uids.append(uid)
        return uids

    def remove(self, uids):
        self.removed.extend(uids)
        self.prompting = [p for p in self.prompting if p[0] not in uids]
        for uid in uids:
            self.generating.pop(uid, None)

    def close(self):
        self.closed = True


def _next(self):
    if self.gate is not None:
        assert self.gate.wait(5), 'test gate never opened'
    self.steps += 1
    if self.fail_on_step is not None and self.steps >= self.fail_on_step:
        raise RuntimeError('synthetic Metal failure')
    generation = []
    for uid in list(self.generating):
        state = self.generating[uid]
        script = state[2]
        token = script[state[0]] if state[0] < len(script) else 7
        state[0] += 1
        finish = 'stop' if token == EOS else 'length' if state[0] >= state[1] else None
        generation.append(types.SimpleNamespace(uid=uid, token=token, finish_reason=finish))
        if finish is not None:
            del self.generating[uid]
    prompts = []
    if self.prompting:  # prefill batch 1: one chunk of one prompt per step
        head = self.prompting[0]
        head[1] -= min(self.prefill_step, head[1])
        prompts.append(types.SimpleNamespace(uid=head[0], progress=(0, 0), end_of_segment=head[1] == 0,
                                             end_of_prompt=head[1] == 0))
        if head[1] == 0:
            self.prompting.pop(0)
            self.generating[head[0]] = [0, head[2], head[3]]
    self.max_concurrent = max(self.max_concurrent, len(self.generating) + len(self.prompting))
    return prompts, generation


FakeBatchGenerator.next = _next


class Steps:
    """A step gate: each release(n) lets the fake engine complete n more steps."""
    def __init__(self):
        self.semaphore = threading.Semaphore(0)

    def wait(self, timeout):
        return self.semaphore.acquire(timeout=timeout)

    def release(self, n):
        for _ in range(n):
            self.semaphore.release()

    def set(self):
        self.release(100000)


class Tokenizer:
    eos_token_ids = {EOS}
    chat_template = ''

    def apply_chat_template(self, messages, **kwargs):
        return 'SERIALIZED:' + ''.join(m['content'] for m in messages)

    def encode(self, prompt, add_special_tokens):
        # The prompt's first character after the prefix picks a script (see SCRIPTS); ten tokens long.
        return [ord(prompt[len('SERIALIZED:')])] + [5] * 9

    def decode(self, tokens):
        return ''.join(chr(ord('a') + t % 26) for t in tokens)


# Token scripts by first prompt character. EOS ends a reply; 7 repeats otherwise.
SCRIPTS = {'A': [1, 2, 3, EOS], 'B': [4, 5, 6, 7, 8, EOS], 'L': [9] * 50, 'S': [10] * 1000}


class Output(io.StringIO):
    def __init__(self):
        super().__init__()
        self.condition = threading.Condition()

    def write(self, value):
        with self.condition:
            n = super().write(value)
            self.condition.notify_all()
            return n

    def frames(self):
        return [json.loads(line) for line in self.getvalue().splitlines()]

    def wait(self, predicate, timeout=5):
        with self.condition:
            if not self.condition.wait_for(lambda: predicate(self.frames()), timeout=timeout):
                raise AssertionError('frame barrier not reached: ' + self.getvalue()[-400:])
            return self.frames()

    def final(self, request_id):
        found = [f for f in self.frames() if f['id'] == request_id and f.get('kind') is None]
        return found[-1] if found else None


def chat(request_id, content, max_tokens=2700, **extra):
    return {'protocol': 1, 'id': request_id, 'op': 'chat', 'mode': 'chat', 'batch': True, 'maxTokens': max_tokens,
            'requireContextAdmission': True, 'temperature': 0.7, 'messages': [{'role': 'user', 'content': content}], **extra}


class BatchWorkerTests(unittest.TestCase):
    def setUp(self):
        FakeBatchGenerator.instances = []
        worker.model = object()
        worker.tokenizer = Tokenizer()
        worker.load_model = lambda: 0.0
        worker.context_window_tokens = lambda: 100000
        worker.supports_thinking = lambda: False
        lm = types.ModuleType('mlx_lm')
        sample = types.ModuleType('mlx_lm.sample_utils')
        sample.make_sampler = lambda temp: ('sampler', temp)
        generate = types.ModuleType('mlx_lm.generate')
        self.gate = None
        def make(model, stop_tokens=None, prefill_batch_size=None, completion_batch_size=None, prefill_step_size=None):
            self.assertEqual(stop_tokens, [[EOS]])
            # S-2: prompt reading is chunked explicitly (2048 tokens per step, the mlx-lm and stream_generate default).
            self.assertEqual((prefill_batch_size, completion_batch_size, prefill_step_size), (1, 32, 2048))
            engine = FakeBatchGenerator(lambda prompt: SCRIPTS[chr(prompt[0])])
            engine.gate = self.gate
            return engine
        generate.BatchGenerator = make
        modules = patch.dict(sys.modules, {'mlx_lm': lm, 'mlx_lm.sample_utils': sample, 'mlx_lm.generate': generate})
        modules.start()
        self.addCleanup(modules.stop)
        self.out = Output()
        self.protocol = WorkerProtocol(self.out, worker.handle_sync, worker.run_generation, batch_factory=worker.batch_factory)
        self.addCleanup(self.protocol.close)

    def finals(self, *ids):
        return self.out.wait(lambda frames: all(any(f['id'] == i and f.get('kind') is None for f in frames) for i in ids))

    def test_two_accounts_share_one_batch_and_each_gets_its_own_reply(self):
        self.gate = threading.Event()
        self.protocol.dispatch(chat('a', 'A'))
        self.protocol.dispatch(chat('b', 'B'))
        self.gate.set()
        self.finals('a', 'b')
        a, b = self.out.final('a'), self.out.final('b')
        self.assertEqual((a['ok'], a['text'], a['completionReason'], a['finishReason']), (True, 'bcd', 'eos', 'stop'))
        self.assertEqual((b['ok'], b['text'], b['completionReason']), (True, 'efghi', 'eos'))
        self.assertEqual((a['runtime'], a['mode'], a['thinkingHidden'], a['promptTokens'], a['generationTokens']), ('mlx-lm', 'chat', False, 10, 4))
        engine = FakeBatchGenerator.instances[0]
        self.assertEqual(len(FakeBatchGenerator.instances), 1, 'one engine for both replies')
        self.assertEqual(engine.max_concurrent, 2, 'both replies were in the batch together')
        self.assertTrue(self.out.wait(lambda f: engine.closed), 'an empty batch closes its engine (wired limit restored)')
        self.assertEqual(self.protocol.batch_members, {})

    def test_token_cap_ends_with_length_and_keeps_the_last_token(self):
        self.protocol.dispatch(chat('l', 'L', max_tokens=3))
        self.finals('l')
        final = self.out.final('l')
        self.assertEqual((final['text'], final['completionReason'], final['generationTokens']), ('jjj', 'length', 3))

    def test_stop_removes_only_that_reply_and_keeps_the_worker_and_the_other_reply(self):
        # N-7 (audit, 4/100): with a free-running engine 'S' could reach its 2700-token cap in the step the Stop
        # landed, which settles it cancelled without engine.remove (correct, but not what this test pins). The step
        # gate holds the engine at its first step until the Stop is acknowledged, so the removal is deterministic.
        self.gate = Steps()
        self.protocol.dispatch(chat('s', 'S'))
        self.protocol.dispatch(chat('a', 'A'))
        self.out.wait(lambda frames: any(f['id'] == 's' and f.get('kind') == 'progress' for f in frames))
        self.protocol.dispatch({'protocol': 1, 'id': 'c1', 'op': 'cancel', 'targetId': 's'})
        self.out.wait(lambda frames: self.out.final('c1') is not None)
        self.gate.set()
        self.finals('s', 'a', 'c1')
        self.assertEqual(self.out.final('c1'), {'ok': True, 'cancelled': True, 'targetId': 's', 'protocol': 1, 'id': 'c1', 'op': 'cancel'})
        self.assertEqual(self.out.final('s'), {'ok': False, 'cancelled': True, 'error': 'Generation cancelled', 'completionReason': 'cancelled', 'protocol': 1, 'id': 's', 'op': 'chat'})
        self.assertEqual(self.out.final('a')['completionReason'], 'eos', 'the other reply finishes normally')
        engine = FakeBatchGenerator.instances[0]
        self.assertEqual(engine.removed, [0], 'only the stopped uid is removed')
        self.assertFalse(self.protocol.closed, 'Stop does not retire the worker')
        # The worker stays usable: a new reply joins a fresh engine.
        self.protocol.dispatch(chat('next', 'A'))
        self.finals('next')
        self.assertEqual(self.out.final('next')['text'], 'bcd')

    def test_a_reply_waiting_behind_another_prompt_read_still_gets_liveness_frames(self):
        # S-2: 'B' waits in the engine queue while 'L' reads its prompt (prefill batch 1, here one token per step);
        # every completed step still sends B a progress frame, so B never reaches Node's stall limit because of
        # another account's long prompt.
        self.gate = Steps()
        self.protocol.dispatch(chat('l', 'L', max_tokens=40))
        self.out.wait(lambda f: any(x['id'] == 'l' and x.get('kind') == 'progress' for x in f))
        engine = FakeBatchGenerator.instances[0]
        engine.prefill_step = 1
        self.protocol.batch.progress_interval = 0      # unthrottled, to observe every step
        self.protocol.dispatch(chat('b', 'B'))
        self.gate.release(1)                           # step 1; B is admitted after it
        b_frames = lambda f: sum(1 for x in f if x['id'] == 'b' and x.get('kind') == 'progress')
        before = b_frames(self.out.wait(lambda f: b_frames(f) >= 1))
        self.gate.release(3)
        self.out.wait(lambda f: b_frames(f) >= before + 3)
        self.assertEqual(engine.prompting[0][0], 0, "L's prompt is still being read")
        self.assertEqual([p[0] for p in engine.prompting], [0, 1], 'B waits behind it')
        self.gate.release(10000)
        self.finals('l', 'b')
        self.assertEqual(self.out.final('b')['completionReason'], 'eos')

    def test_stop_before_admission_never_inserts(self):
        self.gate = threading.Event()
        self.protocol.dispatch(chat('a', 'A'))
        self.out.wait(lambda f: any(x['id'] == 'a' and x.get('kind') == 'progress' for x in f))
        engine = FakeBatchGenerator.instances[0]
        self.protocol.dispatch(chat('late', 'B'))
        self.protocol.dispatch({'protocol': 1, 'id': 'c', 'op': 'cancel', 'targetId': 'late'})
        self.gate.set()
        self.finals('a', 'late')
        self.assertTrue(self.out.final('late')['cancelled'])

    def test_progress_frames_carry_a_token_count_and_only_this_replys_visible_text(self):
        # live-typing-1 (was: token count only): a frame may also carry 'text', the new visible text of this reply.
        self.protocol.batch.progress_interval = 0
        self.protocol.batch.preview_interval = 0
        self.protocol.dispatch(chat('l', 'L', max_tokens=40))
        self.finals('l')
        frames = [f for f in self.out.frames() if f['id'] == 'l' and f.get('kind') == 'progress']
        self.assertGreaterEqual(len(frames), 1)
        for frame in frames:
            self.assertLessEqual(set(frame), {'kind', 'generationTokens', 'protocol', 'id', 'op', 'text'})
            self.assertIsInstance(frame['generationTokens'], int)
        typed = ''.join(f.get('text', '') for f in frames)
        self.assertTrue(typed and self.out.final('l')['text'].startswith(typed), 'the preview is a prefix of the final reply')

    def test_exclusive_work_is_refused_while_the_batch_runs_and_token_counting_still_works(self):
        self.gate = threading.Event()
        self.protocol.dispatch(chat('a', 'A'))
        for rid, op, extra in (('x1', 'chat', {'mode': 'coding', 'messages': []}), ('x2', 'vision', {'mode': 'vision'}),
                               ('x3', 'image', {'mode': 'image'}), ('x4', 'load_capability', {'capability': 'image'}),
                               ('x5', 'unload_capability', {'capability': 'vision'})):
            self.protocol.dispatch({'protocol': 1, 'id': rid, 'op': op, **extra})
        self.protocol.dispatch({'protocol': 1, 'id': 'n', 'op': 'count_tokens', 'messages': [{'role': 'user', 'content': 'A'}]})
        frames = self.finals('x1', 'x2', 'x3', 'x4', 'x5', 'n')
        for rid in ('x1', 'x2', 'x3', 'x4', 'x5'):
            self.assertEqual(self.out.final(rid)['error'], 'MLX worker is already generating', rid)
        self.assertEqual(self.out.final('n')['promptTokens'], 10)
        self.gate.set()
        self.finals('a')
        self.assertTrue(self.out.final('a')['ok'])

    def test_a_batch_reply_is_refused_while_exclusive_work_runs(self):
        entered, release = threading.Event(), threading.Event()
        def generate(request, cancelled):
            entered.set()
            self.assertTrue(release.wait(5))
            return {'ok': True, 'text': 'x', 'model': 'm', 'runtime': 'mlx-lm', 'mode': 'coding', 'thinkingHidden': False}
        protocol = WorkerProtocol(self.out, worker.handle_sync, generate, batch_factory=worker.batch_factory)
        self.addCleanup(protocol.close)
        protocol.dispatch({'protocol': 1, 'id': 'coding', 'op': 'chat', 'mode': 'coding', 'messages': []})
        self.assertTrue(entered.wait(5))
        protocol.dispatch(chat('phone', 'A'))
        release.set()
        self.finals('phone', 'coding')
        self.assertEqual(self.out.final('phone')['error'], 'MLX worker is already generating')
        self.assertEqual(FakeBatchGenerator.instances, [], 'no engine was built')

    def test_the_batch_is_capped_at_its_limit(self):
        self.gate = threading.Event()
        self.protocol.batch_limit = 2
        for rid in ('a', 'b', 'c'):
            self.protocol.dispatch(chat(rid, 'A'))
        self.finals('c')
        self.assertEqual(self.out.final('c')['error'], 'MLX batch is full')
        self.gate.set()
        self.finals('a', 'b')

    def test_engine_failure_fails_every_reply_in_the_batch_then_a_fresh_engine_serves_the_next(self):
        self.gate = threading.Event()
        self.protocol.dispatch(chat('a', 'S'))
        self.protocol.dispatch(chat('b', 'S'))
        self.out.wait(lambda f: len(FakeBatchGenerator.instances) == 1)
        FakeBatchGenerator.instances[0].fail_on_step = 4
        self.gate.set()
        self.finals('a', 'b')
        for rid in ('a', 'b'):
            final = self.out.final(rid)
            self.assertEqual((final['ok'], final['completionReason']), (False, 'failed'))
            # batch-failure-1 (CR 69183 L-2): a fixed code and plain copy, never the engine's text.
            self.assertEqual((final['error'], final['code']), ("Chat isn't working. Contact your Admin.", 'MLX_BATCH_FAILED'))
        self.assertTrue(FakeBatchGenerator.instances[0].closed)
        self.protocol.dispatch(chat('c', 'A'))
        self.finals('c')
        self.assertEqual(self.out.final('c')['text'], 'bcd')
        self.assertEqual(len(FakeBatchGenerator.instances), 2)

    def test_invalid_batch_requests_fail_without_an_engine_slot(self):
        self.protocol.dispatch(chat('j', 'A', callerResponseFormat='json-object'))
        self.protocol.dispatch({**chat('r', 'A'), 'mode': 'reasoning'})
        self.protocol.dispatch({**chat('n', 'A'), 'requireContextAdmission': False})
        self.finals('j', 'r', 'n')
        for rid in ('j', 'r', 'n'):
            self.assertEqual(self.out.final(rid)['error'], 'Invalid batch generation request')
        self.assertEqual(self.protocol.batch_members, {})

    def test_close_cancels_every_member_and_publishes_nothing_after_close(self):
        self.gate = threading.Event()
        self.protocol.dispatch(chat('a', 'S'))
        self.out.wait(lambda f: len(FakeBatchGenerator.instances) == 1)
        self.gate.set()
        self.protocol.close()
        self.assertIsNone(self.out.final('a'), 'no reply after the worker closes')
        self.assertFalse(self.protocol.batch.thread.is_alive())

    def test_exclusive_phone_chat_sends_progress_frames_when_asked(self):
        seen = []
        def generate(request, cancelled):
            frame = request['_progress_frame']
            frame(0, force=True)
            frame(1)          # throttled (inside the 1 s interval)
            seen.append(True)
            return {'ok': True, 'text': 'x', 'model': 'm', 'runtime': 'mlx-lm', 'mode': 'chat', 'thinkingHidden': False, 'completionReason': 'eos'}
        out = Output()
        protocol = WorkerProtocol(out, worker.handle_sync, generate)
        protocol.dispatch({'protocol': 1, 'id': 'p', 'op': 'chat', 'mode': 'chat', 'progressFrames': True, 'messages': []})
        frames = out.wait(lambda f: any(x['id'] == 'p' and x.get('kind') is None for x in f))
        progress = [f for f in frames if f.get('kind') == 'progress']
        self.assertEqual(progress, [{'kind': 'progress', 'generationTokens': 0, 'protocol': 1, 'id': 'p', 'op': 'chat'}])
        self.assertEqual(seen, [True])

    def test_generate_chat_reports_prompt_reading_and_tokens_to_the_frame(self):
        calls, texts = [], []
        def frame(n, text=None):
            calls.append(n)
            if text is not None:
                texts.append(text.take())
        def stream_generate(model, tokenizer, prompt, max_tokens, prompt_progress_callback=None, **kwargs):
            prompt_progress_callback(0, 10)
            prompt_progress_callback(10, 10)
            yield types.SimpleNamespace(text='hi', token=1, prompt_tokens=10, prompt_tps=1.0, generation_tokens=1, generation_tps=1.0, peak_memory=0.0, finish_reason=None)
            yield types.SimpleNamespace(text='', token=EOS, prompt_tokens=10, prompt_tps=1.0, generation_tokens=2, generation_tps=1.0, peak_memory=0.0, finish_reason='stop')
        sys.modules['mlx_lm'].stream_generate = stream_generate
        result = worker.generate_chat({'op': 'chat', 'mode': 'chat', 'maxTokens': 2700, 'requireContextAdmission': True,
                                       'messages': [{'role': 'user', 'content': 'A'}], '_progress_frame': frame},
                                      threading.Event())
        self.assertEqual((result['text'], result['completionReason']), ('hi', 'eos'))
        self.assertEqual(calls, [0, 0, 1, 2])
        # live-typing-1: token frames hand the protocol the reply's visible text (a delta per take()).
        self.assertEqual(texts, ['hi', None])
        # A wire value under the private key is never called.
        result = worker.generate_chat({'op': 'chat', 'mode': 'chat', 'maxTokens': 2700, 'requireContextAdmission': True,
                                       'messages': [{'role': 'user', 'content': 'A'}], '_progress_frame': 'not callable'}, threading.Event())
        self.assertTrue(result['ok'])


class SchedulerUnitTests(unittest.TestCase):
    def test_finish_failure_settles_failed_and_keeps_scheduling(self):
        settled, done = [], threading.Event()
        engine = FakeBatchGenerator(lambda prompt: [1, EOS])
        def finish(member, reason):
            raise RuntimeError('no safe answer')
        def settle(identity, cancelled, result):
            settled.append((identity, result))
            done.set()
        scheduler = BatchScheduler(lambda: engine, lambda request: ([1, 2], 10, None), finish, settle, lambda *a: None)
        scheduler.join('id', {}, threading.Event())
        self.assertTrue(done.wait(5))
        scheduler.close()
        self.assertEqual(settled, [('id', {'ok': False, 'error': 'no safe answer'})])


if __name__ == '__main__':
    unittest.main()
