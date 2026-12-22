"""live-typing-1 (Owner, 16 Nov 2026 18:10 CET): the worker's visible reply text in progress frames, with fakes.

No model, no MLX, no network (model imports are blocked by the shared batch fixture). Covers: the preview grows as
deltas; a half-typed '<think' is held back; thinking text is never sent; a stray closing tag withdraws the preview
once; two accounts in one batch only ever get their own text; a multi-byte character is never split; the exclusive
path's text frames are throttled to 50 ms (smooth-stream-1; was 0.25 s) while token-only frames stay at 1 s.
"""
import threading
import unittest
from unittest.mock import patch

import mlxBatchWorker_test as bw  # noqa: E402  (installs the model-import block and the BatchGenerator fake)
import mlxWorkerProtocol as protocol_module
from mlxWorkerProtocol import ReplyText, TEXT_WITHDRAWN, WorkerProtocol, final_visible_text, hold_back_tag

worker = bw.worker


def reader(_unused):
    seen = []
    text = ReplyText(final_visible_text, lambda: ''.join(seen))
    return seen, text


class ReplyTextTests(unittest.TestCase):
    def test_the_preview_grows_as_deltas_of_the_full_visible_text(self):
        seen, text = reader([])
        out = []
        for part in ['Hel', 'lo', ' world', '.']:
            seen.append(part)
            out.append(text.take())
        self.assertEqual(out, ['Hel', 'lo', ' world', '.'])
        self.assertIsNone(text.take(), 'nothing new, nothing sent')

    def test_a_half_typed_think_tag_is_held_back(self):
        for raw, kept in [('Hi <', 'Hi '), ('Hi <th', 'Hi '), ('Hi <THIN', 'Hi '), ('Hi </thi', 'Hi '), ('Hi <b', 'Hi <b'),
                          ('a < b', 'a < b'), ('x<think>', 'x<think>'), ('no tag', 'no tag')]:
            self.assertEqual(hold_back_tag(raw), kept, raw)
        seen, text = reader([])
        seen.append('Answer <thi')
        self.assertEqual(text.take(), 'Answer')
        seen.append('s is fine')
        self.assertEqual(text.take(), ' <this is fine')

    def test_thinking_text_is_never_sent(self):
        seen, text = reader([])
        seen.append('<think>private plan')
        self.assertIsNone(text.take(), 'an open think block shows nothing')
        seen.append(' more private</think>')
        self.assertIsNone(text.take())
        seen.append('Public answer')
        self.assertEqual(text.take(), 'Public answer')
        self.assertEqual(text.sent, worker.strip_generated_thinking(''.join(seen)))
        # R-2 (BA audit affc282, fail closed): a think block opened after visible text withdraws the preview at once
        # (it is not held: a Stop inside it saves nothing), and nothing more is sent for this reply.
        seen.append(' <think>secret')
        self.assertIs(text.take(), TEXT_WITHDRAWN)
        seen.append('</think> end')
        self.assertIsNone(text.take())
        self.assertNotIn('secret', text.sent)
        self.assertNotIn('private', text.sent)

    def test_a_stray_closing_tag_withdraws_the_preview_once(self):
        seen, text = reader([])
        seen.append('looks public')
        self.assertEqual(text.take(), 'looks public')
        seen.append('</think>Real answer')   # the final rule makes everything before the tag private
        self.assertIs(text.take(), TEXT_WITHDRAWN)
        seen.append(' more')
        self.assertIsNone(text.take(), 'nothing more is sent for this reply')
        self.assertEqual(worker.strip_generated_thinking(''.join(seen)), 'Real answer more')


class ByteTokenizer(bw.Tokenizer):
    """Byte-level fake: one token per UTF-8 byte, decoded like a byte-level BPE (incomplete bytes -> U+FFFD)."""
    def decode(self, tokens):
        return bytes(tokens).decode('utf-8', errors='replace')


class BatchTextTests(unittest.TestCase):
    setUp = bw.BatchWorkerTests.setUp
    finals = bw.BatchWorkerTests.finals

    def unthrottled(self):
        self.protocol.batch.progress_interval = 0
        self.protocol.batch.preview_interval = 0

    def typed(self, rid):
        return [f.get('text') for f in self.out.frames() if f['id'] == rid and f.get('kind') == 'progress' and 'text' in f]

    def test_two_accounts_in_one_batch_only_ever_see_their_own_text(self):
        self.gate = bw.Steps()
        self.protocol.dispatch(bw.chat('a', 'A'))
        self.out.wait(lambda f: len(bw.FakeBatchGenerator.instances) == 1)
        self.unthrottled()
        self.protocol.dispatch(bw.chat('b', 'B'))
        self.gate.set()
        self.finals('a', 'b')
        a, b = ''.join(self.typed('a')), ''.join(self.typed('b'))
        self.assertTrue(a and 'bcd'.startswith(a), a)
        self.assertTrue(b and 'efghi'.startswith(b), b)
        self.assertFalse(set(a) & set('efghi') or set(b) & set('bcd'), 'no letter of the other reply ever appears')

    def test_a_multi_byte_character_is_never_split(self):
        word = 'é漢字🙂'
        bw.SCRIPTS['M'] = list(word.encode('utf-8')) + [bw.EOS]
        self.addCleanup(bw.SCRIPTS.pop, 'M')
        worker.tokenizer = ByteTokenizer()
        self.gate = bw.Steps()
        self.protocol.dispatch(bw.chat('m', 'M'))
        self.out.wait(lambda f: len(bw.FakeBatchGenerator.instances) == 1)
        self.unthrottled()
        self.gate.set()
        self.finals('m')
        parts = self.typed('m')
        self.assertGreaterEqual(len(parts), 3, parts)
        for part in parts:
            self.assertNotIn('\ufffd', part)
        typed = ''.join(parts)
        self.assertTrue(word.startswith(typed) and len(typed) >= 3, typed)
        self.assertEqual(self.out.final('m')['text'], word)

    def test_a_stopped_member_sends_no_more_text_and_the_other_keeps_typing(self):
        self.gate = bw.Steps()
        self.protocol.dispatch(bw.chat('s', 'S'))
        self.protocol.dispatch(bw.chat('a', 'B'))
        self.out.wait(lambda f: len(bw.FakeBatchGenerator.instances) == 1)
        self.unthrottled()
        self.gate.release(20)
        self.out.wait(lambda f: any(x['id'] == 's' and 'text' in x for x in f))
        self.protocol.dispatch({'protocol': 1, 'id': 'c', 'op': 'cancel', 'targetId': 's'})
        self.out.wait(lambda f: self.out.final('c') is not None)
        self.gate.set()
        self.finals('s', 'a')
        frames = self.out.frames()
        settled = next(i for i, f in enumerate(frames) if f['id'] == 's' and f.get('kind') is None)
        self.assertFalse(any(f['id'] == 's' and f.get('kind') == 'progress' for f in frames[settled:]))
        self.assertEqual(self.out.final('a')['text'], 'efghi')


class ExclusiveThrottleTests(unittest.TestCase):
    def test_text_frames_at_most_every_50_ms_token_frames_every_second(self):
        clock = [100.0]
        frames, done = [], threading.Event()

        def generate(request, cancelled):
            frame = request['_progress_frame']
            seen = []
            text = ReplyText(final_visible_text, lambda: ''.join(seen))
            for at, part in [(0.0, 'a'), (0.1, 'b'), (0.26, 'c'), (0.3, ''), (0.6, ''), (1.3, ''), (1.31, 'd')]:
                clock[0] = 100.0 + at
                seen.append(part)
                frame(1, text=text)
            return {'ok': True, 'text': 'abcd', 'model': 'm', 'runtime': 'mlx-lm', 'mode': 'chat', 'thinkingHidden': False, 'completionReason': 'eos'}
        out = bw.Output()
        with patch.object(protocol_module.time, 'monotonic', lambda: clock[0]):
            protocol = WorkerProtocol(out, worker.handle_sync, generate)
            self.addCleanup(protocol.close)
            protocol.dispatch({'protocol': 1, 'id': 'p', 'op': 'chat', 'mode': 'chat', 'progressFrames': True, 'messages': []})
            got = out.wait(lambda f: any(x['id'] == 'p' and x.get('kind') is None for x in f))
        progress = [(f.get('text'), f.get('generationTokens')) for f in got if f.get('kind') == 'progress']
        # smooth-stream-1 (50 ms): t=0 'a'; t=0.1 'b'; t=0.26 'c'; t=0.3 inside 50 ms; t=0.6 nothing new and inside
        # 1 s; t=1.3 token-only frame; t=1.31 'd' inside 50 ms, then flushed before the final reply (was: lost to the
        # preview and shown only with the final reply, with 'b'+'c' coalesced under 0.25 s).
        self.assertEqual(progress, [('a', 1), ('b', 1), ('c', 1), (None, 1), ('d', 1)])


if __name__ == '__main__':
    unittest.main()
