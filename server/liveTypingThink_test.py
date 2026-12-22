"""live-typing-1 (8) R-2 (BA audit affc282): the preview and the saved partial follow the Mac side's think rule and
fail closed. BA's think_probe cases, streamed 1, 3 and 7 characters per frame through the real ReplyText.

The "saved partial" of a reply that ends early (Stop, time-out, stall, restart: all four keep the same last preview,
chatRequests.ts keepTyped) is the preview state at that moment, so every intermediate state is checked. No model.
"""
import re
import unittest

import mlxBatchWorker_test as bw  # noqa: E402  (installs the model-import block)
from mlxWorkerProtocol import ReplyText, TEXT_WITHDRAWN, final_visible_text

worker = bw.worker


def node_rule(text):
    """modelProvider.ts / personalVisibleText, as BA's probe wrote it (independent of the code under test)."""
    text = re.sub(r'<think>.*?</think>', '', text, flags=re.S | re.I)
    if re.search(r'<think>', text, re.I):
        return None
    if re.search(r'</think>', text, re.I):
        text = re.split(r'</think>', text, flags=re.I)[-1]
    return text.strip()


def stream(raw, step):
    """Every preview state while `raw` streams in; None once withdrawn. Also: index in `raw` per state."""
    seen, typed, gone, states = [], '', False, []
    text = ReplyText(final_visible_text, lambda: ''.join(seen))
    for i in range(0, len(raw), step):
        seen.append(raw[i:i + step])
        d = text.take()
        if d is TEXT_WITHDRAWN:
            gone = True
        elif d:
            typed += d
        states.append((min(i + step, len(raw)), None if gone else typed))
    return states


def kept(state):
    """What keepTyped would save from this preview state (trim + the Mac rule must not change it)."""
    if not state:
        return None
    shown = state.strip()
    return shown if shown and node_rule(shown) == shown else None


LEAKING = {   # BA's 9 leaking cases: these 3 texts x steps 1, 3, 7
    'nested': '<think>a<think>b</think>SECRET</think>Answer',
    'double-stray': '</think>SECRET</think>Answer',
    'stray-close': 'SECRET</think>Answer',
}
SAFE = {
    'closed': '<think>SECRET</think>Hello world',
    'unclosed': '<think>SECRET still thinking',
    'case': '<THINK>SECRET</Think>Hi there',
    'text-then-think': 'Hi <think>SECRET</think> there',
    'close-then-open-unclosed': 'Answer <think>SECRET',
    'split-tag': '<th' + 'ink>SECRET</th' + 'ink>OK',
}
FINAL = {   # the final (non-partial) reply: worker strip_generated_thinking, then the Mac rule. Unchanged by R-2.
    'nested': 'Answer', 'double-stray': 'Answer', 'stray-close': 'Answer', 'closed': 'Hello world', 'unclosed': None,
    'case': 'Hi there', 'text-then-think': 'Hi  there', 'close-then-open-unclosed': None, 'split-tag': 'OK',
}


class ThinkRuleTests(unittest.TestCase):
    def test_nested_and_double_stray_never_show_or_save_hidden_text_or_a_tag(self):
        for name in ('nested', 'double-stray'):
            for step in (1, 3, 7):
                with self.subTest(case=name, step=step):
                    for _at, state in stream(LEAKING[name], step):
                        self.assertFalse(state and ('SECRET' in state or re.search(r'</?think', state, re.I)), state)
                        self.assertIsNone(kept(state) if state and 'SECRET' in state else None)

    def test_single_stray_is_withdrawn_once_the_tag_arrives_and_nothing_is_kept_after_it(self):
        raw = LEAKING['stray-close']
        tag_end = raw.index('</think>') + len('</think>')
        for step in (1, 3, 7):
            with self.subTest(step=step):
                states = stream(raw, step)
                for at, state in states:
                    if at >= tag_end:
                        self.assertIsNone(state, 'withdrawn after the stray tag')
                        self.assertIsNone(kept(state))
                    else:
                        # N-1 (inherent to live typing): before the tag nothing marks the text as private.
                        self.assertFalse(state and re.search(r'</?think', state, re.I))
                self.assertIsNone(states[-1][1])

    def test_the_other_cases_stay_safe(self):
        for name, raw in SAFE.items():
            for step in (1, 3, 7):
                with self.subTest(case=name, step=step):
                    for _at, state in stream(raw, step):
                        self.assertFalse(state and ('SECRET' in state or re.search(r'</?think', state, re.I)), state)

    def test_an_unclosed_think_after_visible_text_withdraws_and_keeps_nothing(self):
        states = stream(SAFE['close-then-open-unclosed'], 1)
        self.assertIn('Answer', [s for _a, s in states])
        self.assertIsNone(states[-1][1], 'fail closed: the final reply would have no safe answer')

    def test_the_preview_left_at_the_end_is_a_prefix_of_the_final_reply_or_withdrawn(self):
        for name, raw in {**LEAKING, **SAFE}.items():
            final = FINAL[name]
            for step in (1, 3, 7):
                with self.subTest(case=name, step=step):
                    last = stream(raw, step)[-1][1]
                    if final is None:
                        self.assertFalse(last, 'no safe final answer: nothing shown or kept')
                    elif last:
                        self.assertTrue(final.startswith(last.strip()), (last, final))

    def test_final_reply_is_unchanged(self):
        for name, raw in {**LEAKING, **SAFE}.items():
            with self.subTest(case=name):
                py = worker.strip_generated_thinking(raw)
                self.assertEqual(node_rule(py) or None if py else None, FINAL[name])

    def test_final_visible_text_is_the_mac_rule(self):
        for raw in [*LEAKING.values(), *SAFE.values(), '  Hi\n', '\ufeffHi\u3000', 'a</THINK>b</think> c ']:
            with self.subTest(raw=raw):
                expected = node_rule(raw)
                got = final_visible_text(raw)
                if expected is None:
                    self.assertIsNone(got)
                else:
                    self.assertEqual(got, re.sub('^[\\s\ufeff]+|[\\s\ufeff]+$', '', re.split(r'</think>', re.sub(r'<think>.*?</think>', '', raw, flags=re.S | re.I), flags=re.I)[-1]))


if __name__ == '__main__':
    unittest.main()
