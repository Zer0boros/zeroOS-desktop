"""Production worker composition with dependency-free tokenizer/generator fakes."""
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
            raise AssertionError('Model import forbidden')
sys.meta_path.insert(0, BlockModels())
spec = importlib.util.spec_from_file_location('budget_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class BudgetTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.capacity = 1000
        self.count = None
        self.fail = False
        self.private = 'private'
        worker.load_model = lambda: None
        worker.context_window_tokens = lambda: self.capacity
        worker.supports_thinking = lambda: True
        worker.build_prompt = lambda messages, mode: 'SERIALIZED:' + ''.join(m['content'] for m in messages)
        def encode(prompt, **kwargs):
            self.assertEqual(kwargs, {'add_special_tokens': False})
            if self.fail:
                raise RuntimeError('synthetic')
            return self.count if self.count is not None else [1] * len(prompt)
        worker.tokenizer = types.SimpleNamespace(encode=encode)
        def stream(prompt, max_tokens, **kwargs):
            self.calls.append((prompt, max_tokens))
            last = types.SimpleNamespace(finish_reason='stop', generation_tokens=1, peak_memory=0,
                prompt_tokens=len(prompt), prompt_tps=0, generation_tps=0)
            return (self.private + '</think>' if max_tokens == 32 else 'answer'), last, False
        worker.stream_text = stream
        self.env = patch.dict('os.environ', {}, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)
    def chat(self):
        # These tokenizer tests start after model admission. The worker protocol suite covers the binding.
        return worker._generate_bound_chat({'messages':[{'role':'user','content':'owner'}], 'mode':'chat', 'maxTokens':10,'requireContextAdmission':True}, threading.Event())
    def test_zero_and_exact_fit(self):
        self.count=[];self.capacity=10;self.chat();self.assertEqual(len(self.calls),1)
        self.calls=[];self.count=[1]*10;self.capacity=20;self.chat();self.assertEqual(len(self.calls),1)
    def test_overflow_and_small_capacity_never_stream(self):
        for cap in [9,19]:
            self.capacity=cap;self.count=[1]*10
            with self.assertRaisesRegex(RuntimeError,'capacity|too large'):self.chat()
            self.assertEqual(self.calls,[])
    def test_unknown_capacity_never_streams(self):
        self.capacity=None
        with self.assertRaisesRegex(RuntimeError,'unknown'):self.chat()
        self.assertEqual(self.calls,[])
    def test_count_failure_never_streams(self):
        self.fail=True
        with self.assertRaisesRegex(RuntimeError,'counting failed'):self.chat()
        self.assertEqual(self.calls,[])
    def test_malformed_token_sequences_never_stream(self):
        for bad in [0,{},'tokens',[None],[-1],[True]]:
            self.count=bad
            with self.assertRaisesRegex(RuntimeError,'counting failed'):self.chat()
            self.assertEqual(self.calls,[])
    def test_reasoning_final_expansion_refuses_second_stream(self):
        self.capacity=100;self.private='x'*200
        with self.assertRaisesRegex(RuntimeError,'too large'):
            worker.generate_reasoning([{'role':'user','content':'owner'}],10,32,threading.Event())
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.calls[0][1],32)
    def test_reasoning_two_pass_exact_fit_and_output_separation(self):
        prompt=worker.build_prompt([{'content':'owner'}],'reasoning')
        final=prompt+self.private+'\n</think>\n\n'
        self.capacity=max(len(prompt)+32,len(final)+20)
        result=worker.generate_reasoning([{'role':'user','content':'owner'}],20,32,threading.Event())
        self.assertEqual(self.calls,[([1]*len(prompt),32),([1]*len(final),20)])
        self.assertEqual(result['text'],'answer')
        self.assertEqual(result['promptTokens'], len(final))
        self.assertEqual(result['usagePromptTokens'], len(prompt) + len(final))
    def test_exhausted_thinking_instruction_is_counted(self):
        self.private='x'*10
        def stream(prompt,max_tokens,**kwargs):
            self.calls.append((prompt,max_tokens))
            return self.private, None, False
        worker.stream_text=stream;self.capacity=100
        with self.assertRaisesRegex(RuntimeError,'too large'):
            worker.generate_reasoning([{'role':'user','content':'owner'}],10,32,threading.Event())
        self.assertEqual(len(self.calls),1)

if __name__=='__main__':unittest.main()
