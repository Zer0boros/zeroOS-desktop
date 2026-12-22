import threading
import unittest
import io
import json
import chatBudget_test as fixture
from mlxWorkerProtocol import WorkerProtocol
worker=fixture.worker

class RemainingBudgetTests(unittest.TestCase):
    setUp=fixture.BudgetTests.setUp
    def run_request(self, mode='coding', **extra):
        return worker.generate_chat({'mode':mode,'messages':[{'role':'user','content':'complete required code or health data'}],'maxTokens':10,**extra},threading.Event())
    def test_every_text_mode_requires_admission_even_without_or_with_false_flag(self):
        for mode in ['chat','coding','reasoning']:
            for flag in [None,False]:
                with self.subTest(mode=mode,flag=flag):
                    self.capacity=1;self.calls=[]
                    with self.assertRaisesRegex(RuntimeError,'capacity'):
                        self.run_request(mode,**({} if flag is None else {'requireContextAdmission':flag}))
                    self.assertEqual(self.calls,[])
    def test_direct_coding_and_health_zero_exact_and_overflow(self):
        for mode in ['coding','chat']:
            for cost in [0,10]:
                self.count=[1]*cost;self.capacity=cost+10;self.calls=[]
                self.assertTrue(self.run_request(mode)['ok']);self.assertEqual(len(self.calls),1)
                self.calls=[];self.capacity-=1
                with self.assertRaisesRegex(RuntimeError,'capacity|too large'):self.run_request(mode)
                self.assertEqual(self.calls,[])
    def test_all_direct_modes_fail_count_and_unknown_capacity(self):
        for mode in ['chat','coding','reasoning']:
            for bad in [{},'tokens',[-1],[True]]:
                self.capacity=1000;self.count=bad;self.calls=[]
                with self.assertRaisesRegex(RuntimeError,'counting failed'):self.run_request(mode)
                self.assertEqual(self.calls,[])
            self.count=[];self.capacity=None
            with self.assertRaisesRegex(RuntimeError,'unknown'):self.run_request(mode)
            self.assertEqual(self.calls,[])
    def test_vision_refuses_small_and_large_images_without_main_capacity_fallback(self):
        worker.load_vision_model=lambda: self.fail('No processor/model may be loaded by the unqualified generator')
        for capacity in [None,0,10000000]:
            self.capacity=capacity;self.count=[]
            for images in [['synthetic'],['synthetic']*4]:
                with self.assertRaisesRegex(RuntimeError,'Vision is unavailable: multimodal context admission'):
                    worker.generate_vision({'images':images,'messages':[{'role':'user','content':'x'*10000}]})
        self.assertEqual(self.calls,[])
    def test_cancellation_during_worker_count_settles_and_next_request_runs(self):
        entered=threading.Event();release=threading.Event();done=threading.Event()
        original_stream=worker.stream_text
        # Real stream_text performs its pre-import cancellation check.
        spec=fixture.importlib.util.spec_from_file_location('cancellation_worker', fixture.pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
        actual=fixture.importlib.util.module_from_spec(spec);spec.loader.exec_module(actual)
        worker.stream_text=actual.stream_text
        def encode(prompt,**kw):
            entered.set();self.assertTrue(release.wait(2));return [1]
        worker.tokenizer.encode=encode
        class Output(io.StringIO):
            def write(self,value):
                n=super().write(value)
                if '\n' in value:done.set()
                return n
        out=Output();p=WorkerProtocol(out,worker.handle_sync,worker.run_generation)
        p.dispatch({'protocol':1,'id':'old','op':'chat','mode':'coding','messages':[{'role':'user','content':'synthetic'}],'maxTokens':10})
        self.assertTrue(entered.wait(2))
        p.dispatch({'protocol':1,'id':'cancel','op':'cancel','targetId':'old'})
        done.clear();release.set();self.assertTrue(done.wait(2))
        replies=[json.loads(line) for line in out.getvalue().splitlines()]
        self.assertTrue(next(x for x in replies if x['id']=='old')['cancelled']);self.assertIsNone(p.active)
        self.assertEqual(self.calls,[])
        worker.stream_text=original_stream;worker.tokenizer.encode=lambda *a,**k:[1]
        self.assertTrue(self.run_request()['ok']);self.assertEqual(len(self.calls),1)

if __name__=='__main__':unittest.main()
