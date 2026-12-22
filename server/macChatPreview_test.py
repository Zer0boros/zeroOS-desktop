"""server-fix-1120 web typing (a): a Mac Chat request (zeroOS system context + turns, mode chat, progressFrames) goes
through the same worker path as a phone reply, so its preview follows the same think rule: the REAL generate_chat,
ReplyText and preview_disabled, with a fake token stream (no model; the shared batch fixture blocks model imports).
No think text ever reaches a frame; the BGE close-only shape is withdrawn; a template that may start replies inside
reasoning sends no text at all."""
import re
import threading
import types
import unittest
from unittest.mock import patch

import mlxBatchWorker_test as bw  # noqa: E402
from mlxWorkerProtocol import TEXT_WITHDRAWN
from liveTypingStartThink_test import BGE, QWEN, NO_SWITCH, HEAD

worker = bw.worker
MAC_REQUEST = {'op': 'chat', 'mode': 'chat', 'maxTokens': 2700, 'requireContextAdmission': True, 'temperature': 0.7,
               'messages': [{'role': 'system', 'content': 'zeroOS Main Assistant context'},
                            {'role': 'user', 'content': 'earlier'}, {'role': 'assistant', 'content': 'reply'},
                            {'role': 'user', 'content': 'question'}]}


def run_mac_chat(parts, template, prompt_tail):
    shown, withdrawn, calls = [], [], []

    def frame(tokens, text=None):
        if text is None:
            return
        delta = text.take()
        if delta is TEXT_WITHDRAWN:
            withdrawn.append(tokens)
        elif delta:
            shown.append(delta)

    def fake_stream(prompt, max_tokens, temperature, cancel_event, progress=None, prompt_tick=None, **kw):
        calls.append(max_tokens)
        for i, part in enumerate(parts, 1):
            progress(types.SimpleNamespace(text=part, generation_tokens=i))
        return ''.join(parts), types.SimpleNamespace(finish_reason='stop'), False

    req = dict(MAC_REQUEST, _progress_frame=frame)
    with patch.object(worker, 'load_model', lambda: None), \
            patch.object(worker, 'build_prompt', lambda messages, mode: HEAD + prompt_tail), \
            patch.object(worker, 'admit_cancellable', lambda prompt, n, ev: prompt), \
            patch.object(worker, 'chat_template', lambda: template), \
            patch.object(worker, 'stream_text', fake_stream), \
            patch.object(worker, 'response_metrics', lambda last: {}):
        try:
            result = worker.generate_chat(req, threading.Event())
        except RuntimeError as error:  # no safe visible answer (e.g. unclosed think): the final reply fails as before
            result = {'ok': False, 'error': str(error)}
    assert calls == [2700]
    return ''.join(shown), bool(withdrawn), result


class MacChatPreviewThinkRule(unittest.TestCase):
    def test_bge_cases_never_show_think_text_on_the_shipped_chat_template(self):
        for name, parts in BGE:
            with self.subTest(case=name):
                shown, withdrawn, result = run_mac_chat(parts, QWEN, '<think>\n\n</think>\n\n')
                if name == 'close-only':
                    # N-1 residual (same as the phone): the prelude shows until the lone </think> arrives, then the
                    # preview is withdrawn (Node serves it without text and keeps nothing).
                    self.assertTrue(withdrawn, shown)
                else:
                    self.assertNotIn('SECRET', shown, name)
                self.assertIsNone(re.search(r'</?\s*think', shown, re.I), shown)
                if result.get('ok'):
                    self.assertNotIn('SECRET', result['text'])

    def test_a_reply_that_may_start_inside_reasoning_sends_no_text(self):
        for name, parts in BGE:
            for template, tail in ((QWEN, '<think>\n'), (NO_SWITCH, '')):
                with self.subTest(case=name, template=template[:12]):
                    shown, withdrawn, _ = run_mac_chat(parts, template, tail)
                    self.assertEqual((shown, withdrawn), ('', False))

    def test_plain_answer_types_in_full(self):
        shown, withdrawn, result = run_mac_chat(['Hel', 'lo ', 'world.'], QWEN, '<think>\n\n</think>\n\n')
        self.assertEqual((shown, withdrawn, result['text']), ('Hello world.', False, 'Hello world.'))


if __name__ == '__main__':
    unittest.main()
