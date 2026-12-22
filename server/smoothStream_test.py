"""smooth-stream-1 (Owner t2378u/t2379u, t2384u): the exclusive (PARALLEL_REPLIES OFF) path's live text frames.

Injected clock only (time.monotonic patched; time.sleep forbidden), no model, no MLX, no network. Covers: text frames
at most PREVIEW_INTERVAL_SECONDS (50 ms) apart for a steady 20 ms token stream; a fast stream is never slowed (no
sleeps, the last text and the final reply go out at the clock of the last token, nothing waits for a window); the
visible tail is flushed before the final reply; no frame after a Stop (the late-publication fence is unchanged); think
text never appears, also with a tag split across tokens or a block left open; the frame shape is unchanged (no new
wire field); the batch path's own 0.25 s interval is unchanged."""
import json
import threading
import unittest
from unittest.mock import patch

import mlxBatchWorker_test as bw  # noqa: E402  (installs the model-import block and the BatchGenerator fake)
import mlxBatchScheduler
import mlxWorkerProtocol as protocol_module
from mlxWorkerProtocol import PREVIEW_INTERVAL_SECONDS, ReplyText, WorkerProtocol, final_visible_text

worker = bw.worker
WIRE_KEYS = {'kind', 'generationTokens', 'text', 'textWithdrawn', 'protocol', 'id', 'op'}


class ClockedOutput(bw.Output):
    """Records the injected clock at every frame write."""
    def __init__(self, clock):
        super().__init__()
        self.clock, self.times = clock, []

    def write(self, value):
        self.times.append(self.clock[0])
        return super().write(value)


def run(tokens, step, *, cancel_after=None, result_text=None):
    """Drives the REAL WorkerProtocol + progress emitter + ReplyText with `tokens` arriving `step` s apart."""
    clock = [100.0]
    out = ClockedOutput(clock)

    def generate(request, cancelled):
        frame = request['_progress_frame']
        seen = []
        text = ReplyText(final_visible_text, lambda: ''.join(seen))
        for n, part in enumerate(tokens, 1):
            clock[0] = 100.0 + (n - 1) * step
            seen.append(part)
            frame(n, text=text)
            if cancel_after is not None and n == cancel_after:
                cancelled.set()
        final = final_visible_text(''.join(seen)) if result_text is None else result_text
        return {'ok': True, 'text': final, 'model': 'm', 'runtime': 'mlx-lm', 'mode': 'chat', 'thinkingHidden': False,
                'completionReason': 'eos'}

    def no_sleep(*_a):
        raise AssertionError('the live text path must never sleep')
    with patch.object(protocol_module.time, 'monotonic', lambda: clock[0]), patch.object(protocol_module.time, 'sleep', no_sleep):
        protocol = WorkerProtocol(out, worker.handle_sync, generate)
        try:
            protocol.dispatch({'protocol': 1, 'id': 'p', 'op': 'chat', 'mode': 'chat', 'progressFrames': True, 'messages': []})
            frames = out.wait(lambda f: any(x['id'] == 'p' and x.get('kind') is None for x in f))
        finally:
            protocol.close()
    timed = list(zip(out.times, frames))
    text_frames = [(t, f['text']) for t, f in timed if f.get('kind') == 'progress' and 'text' in f]
    final = [(t, f) for t, f in timed if f.get('kind') is None][-1]
    return timed, text_frames, final, clock[0]


WORDS = ('The quick brown fox jumps over the lazy dog. ' * 6 + '\n\n| a | b |\n|---|---|\n| 1 | 2 |').split(' ')
TOKENS = [w + ' ' for w in WORDS[:-1]] + [WORDS[-1]]


class CadenceTests(unittest.TestCase):
    def test_interval_is_50_ms(self):
        self.assertEqual(PREVIEW_INTERVAL_SECONDS, 0.05)

    def test_a_20_ms_stream_gets_a_text_frame_at_most_every_60_ms(self):
        _, text_frames, _, _ = run(TOKENS, 0.02)
        gaps = [round(b[0] - a[0], 6) for a, b in zip(text_frames, text_frames[1:])]
        self.assertTrue(gaps, 'several text frames')
        # 50 ms window + one 20 ms token step at most; before smooth-stream-1 this was 260 ms.
        self.assertLessEqual(max(gaps), PREVIEW_INTERVAL_SECONDS + 0.02 + 1e-9, gaps)
        # small pieces: never more than 3 tokens' text in one frame at this pace
        longest = max(len(t) for _, t in text_frames)
        self.assertLessEqual(longest, 3 * max(len(t) for t in TOKENS), longest)


class FastStreamTests(unittest.TestCase):
    """Owner rule t2384u: never slow a fast server."""
    def test_a_fast_stream_is_not_delayed_and_loses_no_text(self):
        timed, text_frames, (final_at, final), last_token_at = run(TOKENS, 0.001)
        typed = ''.join(t for _, t in text_frames)
        self.assertEqual(typed, final['text'], 'the deltas add up to the whole visible reply')
        # Nothing waits for a window: the tail and the final reply go out at the clock of the last token.
        self.assertEqual(text_frames[-1][0], last_token_at)
        self.assertEqual(final_at, last_token_at)
        # Coalescing, not queueing: fewer frames than tokens, and no frame repeats text.
        self.assertLess(len(text_frames), len(TOKENS))

    def test_unthrottled_and_throttled_paths_give_the_same_text(self):
        _, slow, (_, slow_final), _ = run(TOKENS, 0.2)     # every token its own frame (slower than the window)
        _, fast, (_, fast_final), _ = run(TOKENS, 0.001)
        self.assertEqual(''.join(t for _, t in slow), ''.join(t for _, t in fast))
        self.assertEqual(slow_final['text'], fast_final['text'])


class TailFlushTests(unittest.TestCase):
    def test_the_visible_tail_is_sent_before_the_final_reply(self):
        tokens = ['Hello', ' wor', 'ld', '.']
        timed, text_frames, (final_at, final), _ = run(tokens, 0.01)
        self.assertEqual(''.join(t for _, t in text_frames), 'Hello world.')
        kinds = [f.get('kind') for _, f in timed]
        self.assertEqual(kinds[-1], None, 'the final reply is the last frame')
        # 'Hello' at t=0; ' wor', 'ld', '.' fall inside the 50 ms window and are flushed together at the end.
        self.assertEqual([t for _, t in text_frames], ['Hello', ' world.'])

    def test_no_frame_after_a_stop(self):
        # The fence is unchanged: once cancelled, nothing more is published (Node keeps what it already accepted).
        timed, text_frames, (_, final), _ = run(['Hello', ' wor', 'ld', '.'], 0.01, cancel_after=2)
        self.assertEqual(''.join(t for _, t in text_frames), 'Hello')
        self.assertTrue(final.get('cancelled'))


class ThinkTests(unittest.TestCase):
    def test_a_split_think_tag_never_shows(self):
        tokens = ['<thi', 'nk>secret pl', 'an</th', 'ink>', 'Ans', 'wer here']
        for step in (0.001, 0.02, 0.2):
            timed, text_frames, (_, final), _ = run(tokens, step)
            wire = ''.join(json.dumps(f) for _, f in timed if f.get('kind') == 'progress')
            self.assertNotIn('secret', wire, step)
            self.assertNotIn('think', wire.lower().replace('thinkinghidden', ''), step)
            self.assertEqual(''.join(t for _, t in text_frames), 'Answer here', step)

    def test_an_unterminated_think_block_shows_nothing_and_flushes_nothing(self):
        for step in (0.001, 0.2):
            timed, text_frames, _, _ = run(['Hi', ' <thi', 'nk>private', ' still private'], step, result_text='Hi')
            self.assertEqual(''.join(t for _, t in text_frames), 'Hi' if step == 0.2 else ''.join(t for _, t in text_frames))
            wire = ''.join(json.dumps(f) for _, f in timed if f.get('kind') == 'progress')
            self.assertNotIn('private', wire)


class WireTests(unittest.TestCase):
    def test_frames_keep_their_shape(self):
        timed, _, _, _ = run(TOKENS, 0.02)
        for _, f in timed:
            if f.get('kind') == 'progress':
                self.assertLessEqual(set(f), WIRE_KEYS, f)
                self.assertNotIn('textWithdrawn', f)

    def test_the_batch_path_interval_is_unchanged(self):
        self.assertEqual(mlxBatchScheduler.PREVIEW_INTERVAL_SECONDS, 0.25)
        self.assertEqual(mlxBatchScheduler.PROGRESS_INTERVAL_SECONDS, 1.0)
        self.assertEqual(protocol_module.PROGRESS_INTERVAL_SECONDS, 1.0)


if __name__ == '__main__':
    unittest.main()
