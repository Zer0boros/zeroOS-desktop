"""Caller isolation/failure behavior; native masking is qualified separately (--runtime-grammar below)."""
import importlib.util
import json
import os
import tempfile
import pathlib
import sys
import threading
import types
import unittest
import uuid
from unittest.mock import Mock, patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
w = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)


class BoundCallerCase(unittest.TestCase):
    """Grant each positive worker call through its private pipe against a disposable artifact."""

    def setUp(self):
        from omlx.modelPin import snapshot_fingerprint
        self.epoch = str(uuid.uuid4())
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        directory = pathlib.Path(tmp.name).resolve()
        (directory / 'config.json').write_text('{"model_type":"synthetic"}')
        (directory / 'model.safetensors').write_bytes(b'synthetic fixture')
        self.fingerprint = snapshot_fingerprint(str(directory), approved_directory=True)
        descriptor = {'model':'fixture', 'modelPath':str(directory), 'modelSnapshot':self.fingerprint[:40],
                      'modelFingerprint':self.fingerprint, 'locatorKind':'approved-directory'}
        read_fd, self.write_fd = os.pipe()
        self.addCleanup(os.close, read_fd)
        self.addCleanup(os.close, self.write_fd)
        self.send_private({'schema':1, 'epoch':self.epoch, 'runtime':'mlx-lm', 'model':descriptor})
        self.admission = w.WorkerModelAdmission(w.PrivateModelPipe(read_fd))
        self.sequence = 36
        # The existing tests stub inference. Admission, the file fingerprint and the
        # operation receipt remain the production implementations.
        resident = patch.multiple(w, authority=self.admission, model=object(), tokenizer=object())
        resident.start()
        self.addCleanup(resident.stop)

    def send_private(self, row):
        frame = (json.dumps(row) + '\n').encode()
        self.assertEqual(os.write(self.write_fd, frame), len(frame))

    def generate_admitted(self, request, event):
        self.sequence += 1
        wire = dict(request, op='chat', id=self.epoch + ':' + str(self.sequence))
        self.send_private({'id':wire['id'], 'op':'chat', 'batch':wire.get('batch',False), 'mode':wire.get('mode','')})
        self.admission.admit(wire)
        return w.generate_chat(wire, event)


class CallerStructuredTests(BoundCallerCase):
    def setUp(self):
        super().setUp()
        self.stack = []
        for name, value in [('load_model', Mock()), ('build_prompt', Mock(return_value='synthetic')),
                            ('admit_chat_prompt', Mock(return_value='synthetic')),
                            ('response_metrics', Mock(return_value={}))]:
            p = patch.object(w, name, value)
            p.start()
            self.stack.append(p)
        self.processor = Mock()
        self.processor.assert_complete = Mock()
        self.factory = patch.object(w, 'make_json_object_processor', return_value=self.processor, create=True)
        self.make = self.factory.start()
        self.stack.append(self.factory)
        self.raw = '{"kind":"zer0.caller-response","version":1,"type":"FINAL","text":"<think>literal</think>","evidenceIds":[]}'
        self.stream = patch.object(w, 'stream_text', return_value=(self.raw, None, False))
        self.generate = self.stream.start()
        self.stack.append(self.stream)

    def tearDown(self):
        for p in reversed(self.stack):
            p.stop()

    def request(self, **extra):
        return dict(mode='coding', maxTokens=2048, temperature=0, requireContextAdmission=True, **extra)

    def test_caller_mask_is_required_and_raw_json_is_not_sanitized(self):
        result = self.generate_admitted(self.request(callerResponseFormat='json-object'), threading.Event())
        self.make.assert_called_once_with(w.model, w.tokenizer, None, build_caller=False)
        self.assertEqual(self.generate.call_args.kwargs['logits_processors'], [self.processor])
        self.processor.assert_complete.assert_called_once()
        self.assertEqual(result['text'], self.raw)
        self.assertEqual(result['callerResponseFormat'], 'json-object')
        self.assertEqual(result['modelReceipt'], self.fingerprint)

    def test_caller_without_private_grant_never_starts_generation(self):
        wire = dict(self.request(callerResponseFormat='json-object'), op='chat', id=self.epoch + ':37')
        with self.assertRaisesRegex(ValueError, 'bound model operation'):
            w.generate_chat(wire, threading.Event())
        self.make.assert_not_called()
        self.generate.assert_not_called()

    def test_initialization_failure_has_no_generation_or_fallback(self):
        self.make.side_effect = RuntimeError('synthetic grammar init failure')
        with self.assertRaisesRegex(RuntimeError, 'grammar init failure'):
            self.generate_admitted(self.request(callerResponseFormat='json-object'), threading.Event())
        self.generate.assert_not_called()

    def test_mask_failure_has_no_second_generation(self):
        self.generate.side_effect = RuntimeError('synthetic mask failure')
        with self.assertRaisesRegex(RuntimeError, 'mask failure'):
            self.generate_admitted(self.request(callerResponseFormat='json-object'), threading.Event())
        self.assertEqual(self.generate.call_count, 1)

    def test_incomplete_grammar_fails_explicitly(self):
        self.processor.assert_complete.side_effect = RuntimeError('incomplete JSON object')
        with self.assertRaisesRegex(RuntimeError, 'incomplete JSON object'):
            self.generate_admitted(self.request(callerResponseFormat='json-object'), threading.Event())

    def test_cancelled_generation_never_claims_structured_success(self):
        self.generate.return_value = (None, None, True)
        result = self.generate_admitted(self.request(callerResponseFormat='json-object'), threading.Event())
        self.assertFalse(result['ok'])
        self.assertTrue(result['cancelled'])
        self.processor.assert_complete.assert_not_called()

    def test_ordinary_chat_and_coding_do_not_initialize_mask(self):
        for mode in ['chat', 'coding']:
            self.generate_admitted(dict(mode=mode), threading.Event())
        self.make.assert_not_called()
        self.assertNotIn('logits_processors', self.generate.call_args.kwargs)

    def test_trusted_full_schema_is_forwarded_to_existing_mask(self):
        schema = {'type': 'object', 'additionalProperties': False,
                  'properties': {'action': {'const': 'FINAL'}}, 'required': ['action']}
        self.generate_admitted(self.request(callerResponseFormat='json-object', callerResponseSchema=schema), threading.Event())
        self.make.assert_called_once_with(w.model, w.tokenizer, schema, build_caller=False)

    def test_only_build_action_grammar_limits_formatting_whitespace(self):
        import mlxCallerStructured
        matcher = Mock()
        matcher.return_value.is_error.return_value = False
        matcher.return_value.is_accepting.return_value = True
        modules = {
            'llguidance': types.SimpleNamespace(LLMatcher=matcher),
            'llguidance.hf': types.SimpleNamespace(from_tokenizer=Mock()),
            'llguidance.numpy': types.SimpleNamespace(allocate_token_bitmask=Mock(), fill_next_token_bitmask=Mock()),
            'llguidance.mlx': types.SimpleNamespace(apply_token_bitmask=Mock()),
        }
        model = types.SimpleNamespace(args={'vocab_size': 128})
        tokenizer = types.SimpleNamespace(_tokenizer=None, eos_token_ids=[0])
        self.make.side_effect = mlxCallerStructured.make_json_object_processor
        def stream(*args, **kwargs):
            kwargs['logits_processors'][0](None, None)
            return self.raw, None, False
        self.generate.side_effect = stream
        action = {'properties': {'kind': {'const': 'zeroos.build-action'}}}
        other = {'properties': {'kind': {'const': 'other'}}}
        cases = [({'anyOf': [action, action]}, True),
                 ({'anyOf': [action, other]}, False),
                 ({'type': 'object'}, False),
                 (None, False)]
        with patch.dict(sys.modules, modules), patch.object(w, 'model', model), patch.object(w, 'tokenizer', tokenizer):
            for schema, build in cases:
                with self.subTest(schema=schema):
                    matcher.grammar_from_json_schema.reset_mock()
                    extra = {} if schema is None else {'callerResponseSchema': schema}
                    self.generate_admitted(self.request(op='chat', callerResponseFormat='json-object', **extra), threading.Event())
                    expected = {'type': 'object'} if schema is None else schema
                    if build:
                        matcher.grammar_from_json_schema.assert_called_once_with(
                            expected, overrides={'whitespace_pattern': r'[ \t\r\n]{0,32}'})
                    else:
                        matcher.grammar_from_json_schema.assert_called_once_with(expected)

    def test_schema_without_structured_request_or_unbounded_shape_has_no_generation(self):
        for req in [dict(mode='coding', callerResponseSchema={}),
                    self.request(callerResponseFormat='json-object', callerResponseSchema=[]),
                    self.request(callerResponseFormat='json-object', callerResponseSchema={'x': 'a' * 16385})]:
            with self.assertRaisesRegex(ValueError, 'structured response schema'):
                self.generate_admitted(req, threading.Event())
        self.generate.assert_not_called()

    def test_marker_is_rejected_outside_caller_contract(self):
        for request in [dict(mode='chat', callerResponseFormat='json-object'),
                        dict(mode='reasoning', callerResponseFormat='json-object'),
                        dict(mode='coding', callerResponseFormat='text'),
                        dict(mode='coding', callerResponseFormat='json-object')]:
            with self.assertRaisesRegex(ValueError, 'caller structured'):
                self.generate_admitted(request, threading.Event())
        self.generate.assert_not_called()


class ProgressDiagnosticsTests(BoundCallerCase):
    def run_script(self, req, counts=None, fail_stderr=False):
        import contextlib
        import io
        from types import SimpleNamespace
        counts = counts if counts is not None else range(1, 4097)
        generated = []
        def stream(*args, **kwargs):
            for n in counts:
                generated.append(n)
                yield SimpleNamespace(text='PRIVATE_OUTPUT', prompt_tokens=31, generation_tokens=n,
                                      prompt_tps=2, generation_tps=3, peak_memory=1, finish_reason='stop')
        lm = types.ModuleType('mlx_lm'); lm.stream_generate = stream
        sampling = types.ModuleType('mlx_lm.sample_utils'); sampling.make_sampler = lambda **kw: None
        output = io.StringIO()
        if fail_stderr:
            output.write = Mock(side_effect=OSError('PRIVATE_IO_ERROR'))
        with patch.dict(sys.modules, {'mlx_lm':lm, 'mlx_lm.sample_utils':sampling}), \
             patch.object(w, 'load_model'), patch.object(w, 'build_prompt', return_value='PRIVATE_PROMPT'), \
             patch.object(w, 'admit_chat_prompt', side_effect=lambda p,n:p), \
             patch.object(w, 'make_json_object_processor', return_value=Mock(assert_complete=Mock())), \
             patch.object(w, 'context_window_tokens', return_value=8192), \
             patch.object(w, 'main_model_identity', return_value={'model':'fixture'}), \
             contextlib.redirect_stderr(output):
            result = self.generate_admitted(req, threading.Event())
        self.assertEqual(result['text'], 'PRIVATE_OUTPUT' * len(generated))
        self.assertEqual(result['generationTokens'], generated[-1])
        return result, output.getvalue()

    def request(self, **extra):
        return dict(op='chat', id=self.epoch + ':37', mode='coding', maxTokens=4096,
                    callerResponseFormat='json-object', requireContextAdmission=True,
                    callerResponseSchema={'anyOf':[{'properties':{'kind':{'const':'zeroos.build-action'}}}]}, **extra)

    def test_build_progress_counts_cadence_bounds_and_unchanged_reply(self):
        import re
        result, text = self.run_script(self.request())
        lines = text.splitlines()
        self.assertEqual(len(lines), 17)
        for line in lines:
            self.assertRegex(line, r'^\[mlx-progress\] op=37 prompt=31 gen=\d{1,9} elapsedMs=\d{1,9}$')
        self.assertEqual([int(re.search(r'gen=(\d+)', x).group(1)) for x in lines], [1]+list(range(256,4097,256)))
        self.assertNotIn('PRIVATE', text)
        self.assertEqual(result['callerResponseFormat'], 'json-object')

    def test_non_build_and_invalid_correlation_emit_nothing(self):
        base=self.request()
        for invalid_id in (37, 'PRIVATE_PATH:37', self.epoch + ':0'):
            request = dict(base, id=invalid_id)
            with self.subTest(invalid_id=invalid_id):
                self.assertIsNone(w.build_progress_observer(request, request['maxTokens']))
                with self.assertRaisesRegex(ValueError, 'bound model operation'):
                    self.admission.admit(request)
        requests=[{k:v for k,v in base.items() if k!='callerResponseSchema'},
                  dict(base,callerResponseSchema={'type':'object'})]
        requests += [{k:v for k,v in dict(base,mode=mode).items() if k not in ['callerResponseFormat','callerResponseSchema']} for mode in ['chat','coding']]
        for req in requests:
            with self.subTest(req_keys=sorted(req)):
                _,text=self.run_script(req,[1,256]);self.assertEqual(text,'')

    def test_duplicate_or_out_of_limit_counts_do_not_expand_emission(self):
        _,text=self.run_script(self.request(),[1,1,256,256,4096,4352])
        self.assertEqual(len(text.splitlines()),3)

    def test_diagnostic_pipe_failure_does_not_change_generation(self):
        result,_=self.run_script(self.request(),[1,256],True)
        self.assertTrue(result['ok']);self.assertEqual(result['generationTokens'],256)


# Explicit offline runtime qualification, never part of the routine run: the MLX runtime's own Python runs
# `-E -s -B server/mlxCallerStructured_test.py --runtime-grammar` with the exact Build schemas on stdin
# (server/mlxCallerStructured.runtime.test.ts supplies them). The real llguidance, the production processor
# and a synthetic byte tokenizer run; only the Metal logits kernel is replaced. No model or weights load.
RUNTIME_GRAMMAR = __name__ == '__main__' and sys.argv[1:] == ['--runtime-grammar']
EOS = 256


class _RuntimeGrammarCases:
    READ = '{"kind":"zeroos.build-action","version":2,"action":"READ","path":"src/a.txt"}'

    @classmethod
    def setUpClass(cls):
        import importlib.metadata
        import json
        import numpy
        from tokenizers import Tokenizer, decoders, models, pre_tokenizers
        from transformers import PreTrainedTokenizerFast
        if importlib.metadata.version('llguidance') != '1.8.0':
            raise AssertionError('Requalify the Build whitespace limit for this llguidance version.')
        cls.schemas = json.load(sys.stdin)
        if set(cls.schemas) != {'full', 'unplanned', 'firstPlan', 'afterPlanRevisionLimit'}:
            raise AssertionError('Supply the exact Build turn schemas on stdin.')
        # Byte-level vocabulary in byte order: token n is byte n and 256 ends the reply.
        keep = [*range(33, 127), *range(161, 173), *range(174, 256)]
        units = {b: chr(b) for b in keep}
        units.update({b: chr(256 + i) for i, b in enumerate(b for b in range(256) if b not in keep)})
        backend = Tokenizer(models.BPE(vocab={**{c: b for b, c in units.items()}, '<eos>': EOS}, merges=[]))
        backend.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False, use_regex=False)
        backend.decoder = decoders.ByteLevel()
        hf = PreTrainedTokenizerFast(tokenizer_object=backend, eos_token='<eos>')
        if hf.eos_token_id != EOS or hf.encode(' {\t"\r\n', add_special_tokens=False) != list(b' {\t"\r\n'):
            raise AssertionError('The synthetic byte tokenizer is not byte-aligned.')
        cls.numpy = numpy
        cls.tokenizer = types.SimpleNamespace(_tokenizer=hf, eos_token_ids=[EOS])
        cls.model = types.SimpleNamespace(args={'vocab_size': EOS + 1})
        cls.kernel = patch.dict(sys.modules, {'llguidance.mlx': types.SimpleNamespace(
            apply_token_bitmask=lambda _logits, mask: mask.copy())})
        cls.kernel.start()

    @classmethod
    def tearDownClass(cls):
        cls.kernel.stop()

    def selects_build(self, schema):
        return w.is_build_caller(dict(op='chat', mode='coding', callerResponseFormat='json-object',
                                      requireContextAdmission=True,
                                      **({} if schema is None else {'callerResponseSchema': schema})))

    def refused_at(self, schema, text):
        """Index of the first byte the real mask refuses, or None for one complete accepted reply."""
        # Same selection as generate_chat; the returned value is the real llguidance mask.
        processor = w.make_json_object_processor(self.model, self.tokenizer, schema,
                                                 build_caller=self.selects_build(schema))
        allowed = lambda mask, token: (int(mask[0, token // 32]) >> (token % 32)) & 1 == 1
        sent = [0]
        mask = processor(self.numpy.array(sent), None)
        for index, byte in enumerate(text.encode()):
            if not allowed(mask, byte):
                return index
            sent.append(byte)
            mask = processor(self.numpy.array(sent), None)
        self.assertTrue(allowed(mask, EOS))
        processor.assert_complete()
        return None

    def test_build_formatting_gap_allows_32_and_refuses_the_33rd(self):
        import json
        after_version = self.READ.index(',"action"') + 1
        for name, schema in self.schemas.items():
            with self.subTest(schema=name):
                self.assertIs(self.selects_build(schema), True)
                if name == 'firstPlan':
                    self.assertIsNotNone(self.refused_at(schema, self.READ))
                    continue
                self.assertIsNone(self.refused_at(schema, self.READ))
                self.assertIsNone(self.refused_at(schema, json.dumps(json.loads(self.READ), indent=4)))
                self.assertIsNone(self.refused_at(schema, '{' + ' \t\r\n' * 8 + self.READ[1:]))
                for gap in (' ' * 33, '\n' * 33, ' \t\r\n' * 8 + ' ', ' ' * 64):
                    self.assertEqual(self.refused_at(schema, '{' + gap + self.READ[1:]), 33)
                inner = self.READ[:after_version] + ' ' * 33 + self.READ[after_version:]
                self.assertEqual(self.refused_at(schema, inner), after_version + 32)

    def test_plan_sibling_gaps_stop_the_reproduced_space_run(self):
        def plan(gap):
            return ('{"kind":"zeroos.build-action","version":2,"action":"PLAN","items":[{"text":"Read the page"},'
                    + gap + '{"text":"Change   only   the heading"},' + gap + '{"text":"Check the result"}]}')
        sibling = plan('').index('{"text":"Change')
        for name in ('unplanned', 'full', 'firstPlan'):
            with self.subTest(schema=name):
                schema = self.schemas[name]
                for gap in ('', ' ' * 32, '\n' + ' ' * 31):
                    self.assertIsNone(self.refused_at(schema, plan(gap)))
                for gap in (' ' * 33, ' ' * 2600):
                    self.assertEqual(self.refused_at(schema, plan(gap)), sibling + 32)
        self.assertEqual(self.refused_at(self.schemas['afterPlanRevisionLimit'], plan('')), plan('').index('PLAN'))

    def test_file_text_and_plan_wording_keep_their_whitespace(self):
        import json
        code = 'def page():\n' + ' ' * 300 + 'return 1\n' + '\t' * 40 + '\r\n' * 40 + '    ' * 20
        write = json.dumps({'kind': 'zeroos.build-action', 'version': 2, 'action': 'WRITE',
                            'path': 'app/page.py', 'text': code}, separators=(',', ':'))
        for name in ('full', 'afterPlanRevisionLimit'):
            with self.subTest(schema=name):
                self.assertIsNone(self.refused_at(self.schemas[name], write))
        item = 'a' + ' ' * 70 + 'b'
        plan = json.dumps({'kind': 'zeroos.build-action', 'version': 2, 'action': 'PLAN',
                           'items': [{'text': item}, {'text': item}, {'text': item}]}, separators=(',', ':'))
        self.assertIsNone(self.refused_at(self.schemas['unplanned'], plan))

    def test_generic_caller_formatting_is_unchanged(self):
        answer = {'type': 'object', 'additionalProperties': False,
                  'properties': {'answer': {'type': 'string'}}, 'required': ['answer']}
        mixed = {'anyOf': [self.schemas['full']['anyOf'][0], answer]}
        for label, schema, text in [('object', None, '{' + ' ' * 200 + '"a":1}'),
                                    ('answer', answer, '{' + '\n' * 64 + '"answer":"ok"' + ' ' * 64 + '}'),
                                    ('mixed', mixed, '{' + ' ' * 64 + '"answer":"ok"}')]:
            with self.subTest(schema=label):
                self.assertIs(self.selects_build(schema), False)
                self.assertIsNone(self.refused_at(schema, text))


if RUNTIME_GRAMMAR:
    class RuntimeGrammarTests(_RuntimeGrammarCases, unittest.TestCase):
        pass


if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0], '-v', 'RuntimeGrammarTests'] if RUNTIME_GRAMMAR else None)
