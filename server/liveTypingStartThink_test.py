"""live-typing-1 (11)/(12), BGE S-1 / BA N-1 (audit 94fce31, option 2): the live preview, and with it the kept partial,
is off for a whole reply when (a) the rendered chat prompt ends inside an open <think> block, or (b) the chat template
has <think> but no enable_thinking switch (mlxRuntimeWorker.supports_thinking, :402-406). The shipped chat case (a
template with the switch, enable_thinking=False) is unchanged. BGE's 7 think cases (TEST-live-typing-1-affc282-BGE.md
§4) streamed in their own chunks and 1, 3 and 7 characters at a time through the REAL ReplyText. No model (the shared
batch fixture blocks model imports)."""
import re
import types
import unittest

import mlxBatchWorker_test as bw  # noqa: E402
from mlxWorkerProtocol import ReplyText, TEXT_WITHDRAWN, final_visible_text, preview_disabled

worker = bw.worker
QWEN = "{%- if enable_thinking is defined and enable_thinking is false %}<think>\n\n</think>\n\n{%- else %}<think>\n{%- endif %}"
NO_SWITCH = "{{ messages }}<|im_start|>assistant\n{# reasoning in <think> ... </think> #}"
HEAD = '<|im_start|>user\nx<|im_end|>\n<|im_start|>assistant\n'
BGE = [
    ('split-tags', ['<thi', 'nk>SECRET-A reasoning', '</th', 'ink>The ', 'answer is 42.']),
    ('unclosed', ['<think>', 'SECRET-B still', ' thinking']),
    ('nested', ['<think>a<think>', 'SECRET-C', '</think>c SECRET-D</think>', 'Final C.']),
    ('uppercase', ['<THINK>SECRET-E</Think>', 'Final E.']),
    ('mid-reply', ['Start ', '<think>SECRET-F</think>', ' end.']),
    ('close-only', ['SECRET-G prelude', '</think>', 'Final G.']),
    ('split-close-upper', ['<Think>SECRET-H', '</THI', 'NK>Final ', 'H.']),
]
PARTIAL = re.compile(r'<\s*/?\s*t(h(i(n(k)?)?)?)?\s*$', re.I)


def run(parts, disabled):
    seen, views, withdrawn, shown = [], [], False, ''
    text = ReplyText(final_visible_text, lambda: ''.join(seen), disabled=disabled)
    for part in parts:
        seen.append(part)
        delta = text.take()
        if delta is TEXT_WITHDRAWN:
            withdrawn = True
        elif delta:
            shown += delta
            views.append(shown)
    return views, withdrawn


def splits(raw, chunks):
    return [('chunks', chunks)] + [(str(n), [raw[i:i + n] for i in range(0, len(raw), n)]) for n in (1, 3, 7)]


class PreviewGate(unittest.TestCase):
    def test_a_prompt_that_ends_inside_an_open_think_block(self):
        self.assertTrue(preview_disabled(HEAD + '<think>\n', QWEN))
        self.assertTrue(preview_disabled(HEAD + '<THINK>', ''))
        self.assertTrue(preview_disabled(HEAD + '<think>a</think> <think>\n', QWEN))
        self.assertTrue(preview_disabled(None, QWEN), 'a prompt that is not text cannot be checked: off')

    def test_b_a_think_template_without_the_enable_thinking_switch(self):
        self.assertTrue(preview_disabled(HEAD, NO_SWITCH))
        self.assertTrue(preview_disabled(HEAD + '<think>\n\n</think>\n\n', '<think>'))

    def test_shipped_chat_and_plain_templates_keep_the_preview(self):
        self.assertFalse(preview_disabled(HEAD + '<think>\n\n</think>\n\n', QWEN))  # enable_thinking=False
        self.assertFalse(preview_disabled(HEAD, '{{ messages }}'))
        self.assertFalse(preview_disabled(HEAD, ''))
        self.assertFalse(preview_disabled(HEAD, None), 'missing template = "" exactly as supports_thinking')

    def test_b_is_exactly_supports_thinking_false_for_a_think_template(self):
        saved = worker.tokenizer
        self.addCleanup(setattr, worker, 'tokenizer', saved)
        for template in (QWEN, NO_SWITCH, '<think>', 'enable_thinking <think>', 'plain', ''):
            worker.tokenizer = types.SimpleNamespace(chat_template=template)
            self.assertEqual(preview_disabled(HEAD, template), '<think>' in template and not worker.supports_thinking(), template)

    def test_the_real_build_prompt_for_shipped_chat_keeps_the_preview(self):
        """build_prompt passes enable_thinking=False for chat when the template has the switch (:470-478)."""
        saved = worker.tokenizer
        self.addCleanup(setattr, worker, 'tokenizer', saved)
        calls = []

        def render(messages, **kw):
            calls.append(kw)
            return HEAD + ('<think>\n\n</think>\n\n' if kw.get('enable_thinking') is False else '<think>\n')
        worker.tokenizer = types.SimpleNamespace(chat_template=QWEN, apply_chat_template=render)
        self.assertFalse(preview_disabled(worker.build_prompt([{'role': 'user', 'content': 'x'}], 'chat'), QWEN))
        self.assertIs(calls[-1]['enable_thinking'], False)
        self.assertTrue(preview_disabled(worker.build_prompt([{'role': 'user', 'content': 'x'}], 'reasoning'), QWEN))

    def test_tag_spelling_any_case_and_spaces_inside_the_brackets(self):
        """rb3-69183 (14), BA 081cf6e note 5: '<think >', '< THINK>' and friends count for (a) and (b)."""
        for open_prompt in (HEAD + '<think >\n', HEAD + '< THINK>', HEAD + '<Think\n>', HEAD + '<think>a</ think > <THINK  >\n'):
            self.assertTrue(preview_disabled(open_prompt, QWEN), repr(open_prompt))
        for closed_prompt in (HEAD + '<think >\n\n</think >\n\n', HEAD + '< THINK>\n\n< / think>\n\n', HEAD + '<think>x</THINK >'):
            self.assertFalse(preview_disabled(closed_prompt, QWEN), repr(closed_prompt))
        for template in ('{# reasoning in < Think > #}', '<THINK>', '<think >', 'enable_thinking <think >', 'enable_thinking <THINK>'):
            # supports_thinking needs an exact '<think>', so none of these gets the switch: off.
            self.assertTrue(preview_disabled(HEAD, template), template)
        self.assertFalse(preview_disabled(HEAD, 'enable_thinking <think> < THINK >'), 'the switch is passed: (b) does not apply')
        self.assertFalse(preview_disabled(HEAD, 'thinking <thinker> think'), 'not a think tag')

    def test_batch_path_fallback_probe_without_the_real_prompt_answer(self):
        """rb3-69183 (14): batch_prepare's real-prompt answer is the gate; this is the probe used only without it."""
        saved = worker.tokenizer
        self.addCleanup(setattr, worker, 'tokenizer', saved)
        for template, prompt, expected in ((QWEN, HEAD + '<think>\n', True), (QWEN, HEAD + '<think>\n\n</think>\n\n', False),
                                           (NO_SWITCH, HEAD, True), ('plain', HEAD, False)):
            worker.tokenizer = types.SimpleNamespace(chat_template=template, apply_chat_template=lambda m, _p=prompt, **k: _p,
                                                     decode=lambda tokens: 'SECRET reasoning')
            self.assertEqual(worker.batch_preview_disabled(), expected, (template, prompt))
            self.assertEqual(worker.batch_reply_text([1]).take(), None if expected else 'SECRET reasoning')
            self.assertEqual(worker.batch_reply_text([1], {}).take(), None if expected else 'SECRET reasoning')
            self.assertEqual(worker.batch_reply_text([1], {'_preview_disabled': not expected}).take(),
                             'SECRET reasoning' if expected else None, 'a real-prompt answer wins over the probe')
        worker.tokenizer = types.SimpleNamespace(chat_template=QWEN, apply_chat_template=lambda m, **k: 1 / 0)
        self.assertTrue(worker.batch_preview_disabled(), 'a template that fails to render: off')



class OpenWhenAsked(bw.Tokenizer):
    """A template with the enable_thinking switch whose generation prompt opens <think> only for some messages (BA
    081cf6e note 1, probe section D): the fixed probe message renders closed, so only the real prompt shows it."""
    chat_template = QWEN

    def apply_chat_template(self, messages, **kwargs):
        content = messages[-1]['content']
        tail = {'OPEN': '<think>\n', 'SPACED': '< Think >\n'}.get(content, '<think>\n\n</think>\n\n')
        return 'SERIALIZED:L' + content + tail          # 'L' picks the fake engine's script (bw.SCRIPTS)


class BatchRealPrompt(unittest.TestCase):
    """rb3-69183 (14), BA 081cf6e notes 1 and 2: the REAL batch worker path (WorkerProtocol -> BatchScheduler ->
    batch_prepare -> batch_reply_text, fake engine) gates each reply on its own rendered prompt."""
    finals = bw.BatchWorkerTests.finals

    def setUp(self):
        # the shared batch setUp replaces these worker globals; put them back so the PreviewGate tests see the real ones
        for name in ('model', 'tokenizer', 'load_model', 'context_window_tokens', 'supports_thinking'):
            self.addCleanup(setattr, worker, name, getattr(worker, name))
        bw.BatchWorkerTests.setUp(self)

    def typed(self, rid):
        return [f['text'] for f in self.out.frames() if f['id'] == rid and f.get('kind') == 'progress' and 'text' in f]

    def test_each_batch_reply_is_gated_on_its_own_rendered_prompt(self):
        worker.tokenizer = OpenWhenAsked()
        self.assertFalse(worker.batch_preview_disabled(), 'the probe alone would keep the preview on')
        self.protocol.batch.progress_interval = 0
        self.protocol.batch.preview_interval = 0
        for rid, content in (('open', 'OPEN'), ('spaced', 'SPACED'), ('shipped', 'closed')):
            self.protocol.dispatch(bw.chat(rid, content, max_tokens=12))
        self.finals('open', 'spaced', 'shipped')
        for rid in ('open', 'spaced'):
            progress = [f for f in self.out.frames() if f['id'] == rid and f.get('kind') == 'progress']
            self.assertTrue(progress, rid + ': liveness frames still go out')
            self.assertEqual(self.typed(rid), [], rid + ': a reply whose real prompt ends inside <think> shows nothing')
            self.assertEqual(self.out.final(rid)['text'], 'j' * 12, rid + ': the final reply is unchanged')
        shown = ''.join(self.typed('shipped'))
        self.assertTrue(shown and ('j' * 12).startswith(shown), 'shipped chat (closed think block) keeps the preview')

    def test_a_stopped_gated_batch_reply_has_sent_no_text_to_keep(self):
        worker.tokenizer = OpenWhenAsked()
        self.gate = bw.Steps()
        self.protocol.dispatch(bw.chat('open', 'OPEN', max_tokens=1000))
        self.out.wait(lambda f: len(bw.FakeBatchGenerator.instances) == 1)
        self.protocol.batch.progress_interval = 0
        self.protocol.batch.preview_interval = 0
        self.gate.release(20)
        self.out.wait(lambda f: sum(1 for x in f if x['id'] == 'open' and x.get('kind') == 'progress') >= 5)
        self.protocol.dispatch({'protocol': 1, 'id': 'c', 'op': 'cancel', 'targetId': 'open'})
        self.gate.set()
        self.finals('open', 'c')
        self.assertTrue(self.out.final('open')['cancelled'])
        self.assertEqual(self.typed('open'), [], 'Stop: no preview text was ever sent, so nothing can be kept')


def make(name, chunks):
    def test(self):
        raw = ''.join(chunks)
        final = worker.strip_generated_thinking(raw)
        for mode, parts in splits(raw, chunks):
            self.assertEqual(run(parts, True), ([], False), f'{name}/{mode}: a gated reply shows nothing, ever')
            views, withdrawn = run(parts, False)  # not gated: the R-2 rules (commit 8)
            leaks = [v for v in views if 'SECRET-' in v or re.search(r'</?\s*think', v, re.I) or PARTIAL.search(v)]
            if name == 'close-only':
                # N-1 (BA S-1): without the gate the text before a lone </think> shows until the tag arrives, then is
                # withdrawn. Only a template that starts replies in reasoning produces this shape, and that is gated.
                self.assertTrue(views and withdrawn, f'{name}/{mode}: {views}')
            else:
                self.assertEqual(leaks, [], f'{name}/{mode}: leaked {leaks[:3]}')
            self.assertNotIn('SECRET-', final)
    return test


for _name, _chunks in BGE:
    setattr(PreviewGate, 'test_bge_' + _name.replace('-', '_'), make(_name, _chunks))

if __name__ == '__main__':
    unittest.main()
