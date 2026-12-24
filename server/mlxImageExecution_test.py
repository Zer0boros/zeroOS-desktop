"""Model-free image lifecycle regression; run with the installed MLX Python.

Only the heavyweight mflux constructor is replaced. The real worker image
load/cache/generate/unload functions, protocol dispatch and MLX arithmetic run.
"""
import importlib.util
import io
import json
import pathlib
import subprocess
import sys
import tempfile
import threading
import traceback
import types
import unittest
from unittest.mock import patch

import mlx.core as mx
from mlxWorkerProtocol import WorkerProtocol


class Output(io.StringIO):
    def __init__(self):
        super().__init__()
        self.condition = threading.Condition()

    def write(self, text):
        with self.condition:
            n = super().write(text)
            self.condition.notify_all()
            return n

    def reply(self, identifier):
        with self.condition:
            def found():
                return next((r for r in self.rows() if r['id'] == identifier), None)
            if not self.condition.wait_for(found, 5):
                raise AssertionError('Missing reply: ' + identifier)
            return found()

    def rows(self):
        return [json.loads(line) for line in self.getvalue().splitlines()]


class ImageExecutionTests(unittest.TestCase):
    def test_klein_uses_selected_variant_only(self):
        config = sys.modules['mflux.models.common.config.model_config'].ModelConfig
        config.flux2_klein_4b = lambda: '4b'
        config.flux2_klein_9b = lambda: '9b'
        variants = sys.modules['mflux.models.flux2.variants']
        view = self.worker.media_files['image']
        for size in ('4b', '9b'):
            for bits in (4, 8):
                profile = f'flux2-klein-{size}-{bits}bit-mlx'
                self.worker.media_files['image'] = view
                self.worker.IMAGE_MODEL = 'synthetic'
                self.worker.media_files['image'].profile['id'] = profile
                with patch.object(variants, 'Flux2Klein', wraps=variants.Flux2Klein) as load:
                    self.worker.load_image_model()
                    load.assert_called_once_with(model_config=size, model_path='.')
                self.worker.check_image_size(1024, 1024, None)
                if size != '4b' or bits != 4:
                    with self.assertRaisesRegex(ValueError, 'resolution'):
                        self.worker.check_image_size(2048, 1152, None)
                self.worker.unload_image_model()
        self.worker.media_files['image'] = view
        self.worker.IMAGE_MODEL = 'synthetic'
        self.worker.media_files['image'].profile['id'] = 'unknown'
        with self.assertRaises(ValueError):
            self.worker.load_image_model()

    def setUp(self):
        spec = importlib.util.spec_from_file_location('s07_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
        self.worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.worker)
        selection = {'profile':'flux2-klein-4b-4bit-mlx','name':'synthetic'}
        def make_view(selected):
            return types.SimpleNamespace(selection=selected,profile={'id':selected['profile'],'role':'image'},
                                         path=pathlib.Path('.'), recheck=lambda: None, close=lambda: None)
        self.worker.authority.require_media = lambda req, role: selection
        projected = patch('mlxMediaModel.MediaModelFiles', side_effect=make_view)
        projected.start()
        self.addCleanup(projected.stop)
        # Tests may start at inference, after the runtime parent has bound the files.
        self.worker.media_files['image'] = make_view(selection)
        self.worker.IMAGE_MODEL = 'synthetic'
        self.worker.image_status = lambda: (True, 'synthetic')
        self.trace = []
        self.entered, self.release = threading.Event(), threading.Event()
        self.release.set()
        self.fail_init = self.fail_generation = False
        test = self

        class Renderer:
            def __init__(self, **kwargs):
                test.trace.append(('init', threading.current_thread()))
                if test.fail_init:
                    raise ValueError('initialization failure')
                self.lazy = mx.arange(4, stream=mx.cpu)
                self.hooks = []
                self.callbacks = types.SimpleNamespace(register=self.hooks.append)

            def generate_image(self, **kwargs):
                test.trace.append(('generate', threading.current_thread()))
                test.entered.set()
                if not test.release.wait(5):
                    raise AssertionError('Generation barrier timed out')
                for observer in self.hooks:
                    observer.call_in_loop(t=0, latents=self.lazy)
                test.completed_steps = getattr(test, 'completed_steps', 0) + 1
                if test.fail_generation:
                    raise ValueError('generation failure')
                try:
                    mx.eval(self.lazy)
                except Exception:
                    traceback.print_exc()
                    raise
                test.assertEqual(self.lazy.tolist(), [0, 1, 2, 3])
                # Retain a new lazy graph between requests, not only initialized weights.
                self.lazy = mx.arange(4, stream=mx.cpu)
                return types.SimpleNamespace(image=types.SimpleNamespace(size=(kwargs["width"], kwargs["height"])),
                                             save=lambda *args, **kw: None)

            def __del__(self):
                test.trace.append(('destroy', threading.current_thread()))

        config = types.ModuleType('mflux.models.common.config.model_config')
        config.ModelConfig = types.SimpleNamespace(flux2_klein_4b=lambda: None)
        variants = types.ModuleType('mflux.models.flux2.variants')
        variants.Flux2Klein = Renderer
        self.modules = patch.dict(sys.modules, {config.__name__: config, variants.__name__: variants})
        self.modules.start()
        self.out = Output()
        self.protocol = WorkerProtocol(self.out, self.worker.handle_sync, self.worker.run_generation)
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(self.modules.stop)

    def tearDown(self):
        self.release.set()
        self.protocol.serve(io.StringIO(''))

    def send(self, identifier, op, **fields):
        req = dict(protocol=1, id=identifier, op=op, **fields)
        if op == 'image':
            req.update(prompt='synthetic', outputPath=self.temp.name + '/out.png', seed=42)
        self.protocol.dispatch(req)
        return self.out.reply(identifier)

    def load(self, identifier='load'):
        self.assertTrue(self.send(identifier, 'load_capability', capability='image')['ok'])

    def test_host_working_set_and_exact_large_output(self):
        for budget, allowed in ((18, False), (256, True)):
            with self.subTest(budget=budget), patch.object(mx, 'device_info', return_value={
                    'max_recommended_working_set_size': budget * 1024**3}):
                reply = self.send(f'large-{budget}', 'image', width=3840, height=2160)
                self.assertEqual(reply['ok'], allowed, reply)
                if allowed:
                    self.assertEqual((reply['width'], reply['height']), (3840, 2160))
                else:
                    self.assertIn('estimated', reply['error'])
        self.assertEqual(sum(kind == 'generate' for kind, _ in self.trace), 1)

    def test_busy_large_host_keeps_its_live_memory_reserve(self):
        with patch.object(mx, 'device_info', return_value={'max_recommended_working_set_size': 256 * 1024**3}):
            self.worker.image_resident_bytes = 5 * 1024**3
            with self.assertRaisesRegex(ValueError, 'estimated 40 GiB'):
                self.worker.check_image_size(3840, 2160, 30 * 1024**3)
            self.worker.check_image_size(3840, 2160, 35 * 1024**3)

    def test_real_lazy_arithmetic_repeated_use_and_unload_reload_have_one_owner(self):
        self.load()
        for name in ('first', 'second'):
            result = self.send(name, 'image')
            self.assertTrue(result['ok'], result)
        self.assertEqual(sum(kind == 'init' for kind, _ in self.trace), 1)
        self.assertTrue(self.send('unload', 'unload_capability', capability='image')['ok'])
        self.load('reload')
        self.assertTrue(self.send('third', 'image')['ok'])
        self.send('unload2', 'unload_capability', capability='image')
        owners = [thread for _, thread in self.trace]
        self.assertTrue(all(thread is owners[0] for thread in owners), self.trace)
        self.assertIsNot(owners[0], threading.current_thread())
        self.assertEqual(sum(kind == 'destroy' for kind, _ in self.trace), 2)

    def test_initialization_and_generation_failures_do_not_break_owner(self):
        self.fail_init = True
        self.assertFalse(self.send('bad-load', 'load_capability', capability='image')['ok'])
        self.fail_init = False
        self.load()
        self.fail_generation = True
        self.assertFalse(self.send('bad-image', 'image')['ok'])
        self.fail_generation = False
        self.assertTrue(self.send('recovered', 'image')['ok'])
        self.send('unload', 'unload_capability', capability='image')
        self.assertTrue(all(t is self.trace[0][1] for _, t in self.trace), self.trace)

    def test_cancel_busy_and_stale_cancel_keep_control_responsive(self):
        self.load();self.release.clear()
        self.protocol.dispatch(dict(protocol=1,id='active',op='image',prompt='synthetic',outputPath=self.temp.name+'/out'))
        self.assertTrue(self.entered.wait(5))
        self.assertFalse(self.send('busy', 'image')['ok'])
        self.assertFalse(self.send('busy-unload', 'unload_capability', capability='image')['ok'])
        self.assertFalse(self.send('wrong', 'cancel', targetId='old')['cancelled'])
        self.assertTrue(self.send('cancel', 'cancel', targetId='active')['cancelled'])
        self.assertFalse(self.send('still-busy', 'image')['ok'])
        self.release.set()
        result=self.out.reply('active')
        self.assertTrue(result['cancelled']);self.assertNotIn('imagePath',result)
        self.assertEqual(getattr(self, 'completed_steps', 0), 0, 'Stop should leave the loop at its first checkpoint')
        self.assertFalse(self.send('late', 'cancel', targetId='active')['cancelled'])
        self.assertTrue(self.send('next', 'image')['ok'])
        self.assertEqual(sum(k=='generate' for k,_ in self.trace),2)
        self.assertEqual(self.completed_steps, 1)
        self.assertEqual(len(self.worker.image_model.hooks), 1)

    def test_eof_teardown_runs_on_image_owner(self):
        self.load();owner=self.trace[0][1]
        self.protocol.serve(io.StringIO(''))
        self.assertIn(('destroy', owner), self.trace)
        self.assertFalse(owner.is_alive())

    def test_cancel_before_owner_dequeues_never_initializes_or_generates(self):
        gate = threading.Event()
        original_start = threading.Thread.start
        def delayed_start(thread):
            original_run = thread.run
            def delayed_run():
                if not gate.wait(5):
                    return
                original_run()
            thread.run = delayed_run
            return original_start(thread)
        with patch.object(threading.Thread, 'start', delayed_start):
            self.protocol.dispatch(dict(protocol=1,id='queued',op='image',prompt='synthetic',outputPath=self.temp.name+'/out'))
        self.assertTrue(self.send('cancel-queued', 'cancel', targetId='queued')['cancelled'])
        self.assertFalse(self.send('rejected', 'image')['ok'])
        gate.set()
        self.assertTrue(self.out.reply('queued')['cancelled'])
        self.assertEqual(self.trace, [])
        self.assertTrue(self.send('later', 'image')['ok'])
        self.assertEqual([k for k,_ in self.trace], ['init','generate'])

    def test_image_load_is_busy_and_control_can_cancel_until_native_return(self):
        entered, release = threading.Event(), threading.Event()
        def sync(req):
            if req['op']=='load_capability':
                entered.set()
                if not release.wait(5):raise AssertionError('load barrier timeout')
            return {'ok': True}
        out=Output();p=WorkerProtocol(out,sync,lambda r,c:{'ok':True})
        try:
            p.dispatch(dict(protocol=1,id='load',op='load_capability',capability='image'))
            self.assertTrue(entered.wait(5))
            p.dispatch(dict(protocol=1,id='cancel',op='cancel',targetId='load'))
            self.assertTrue(out.reply('cancel')['cancelled'])
            p.dispatch(dict(protocol=1,id='busy',op='image'))
            self.assertFalse(out.reply('busy')['ok'])
            self.assertNotIn('load',[r['id'] for r in out.rows()])
            release.set()
            self.assertTrue(out.reply('load')['cancelled'])
        finally:
            release.set();p.serve(io.StringIO(''))

    def test_thread_start_failure_releases_admission_without_loading(self):
        with patch.object(threading.Thread, 'start', side_effect=RuntimeError('thread unavailable')):
            self.assertFalse(self.send('start-fail','load_capability',capability='image')['ok'])
        self.assertEqual(self.trace, [])
        self.load('retry')
        self.assertTrue(self.send('image','image')['ok'])

    def test_chat_and_vision_keep_transient_generation_and_main_sync_context(self):
        calls=[];out=Output()
        def sync(req):
            calls.append((req['op'],threading.current_thread()));return {'ok':True}
        def generate(req,cancelled):
            calls.append((req['op'],threading.current_thread()));return {'ok':True}
        p=WorkerProtocol(out,sync,generate)
        for op in ('health','chat','vision'):
            p.dispatch(dict(protocol=1,id=op,op=op));self.assertTrue(out.reply(op)['ok'])
        self.assertIs(calls[0][1],threading.current_thread())
        self.assertIsNot(calls[1][1],calls[2][1])
        self.assertTrue(all(t is not threading.current_thread() for _,t in calls[1:]))
        p.serve(io.StringIO(''))

    def test_process_exits_bounded_when_image_native_stub_never_returns(self):
        code = '''
import io,sys,threading
sys.path.insert(0,sys.argv[1])
from mlxWorkerProtocol import WorkerProtocol
entered=threading.Event()
def native(req,cancel):
    entered.set();threading.Event().wait()
out=io.StringIO();p=WorkerProtocol(out,lambda r:{'ok':True},native)
p.dispatch(dict(protocol=1,id='blocked',op='image'))
assert entered.wait(2)
p.serve(io.StringIO(''))
assert not out.getvalue()
'''
        result=subprocess.run([sys.executable,'-B','-c',code,str(pathlib.Path(__file__).parent)],capture_output=True,text=True,timeout=5)
        self.assertEqual(result.returncode,0,result.stderr)

    def test_closed_worker_drops_native_completion_without_early_success(self):
        self.load();self.release.clear()
        self.protocol.dispatch(dict(protocol=1,id='active',op='image',prompt='synthetic',outputPath=self.temp.name+'/out'))
        self.assertTrue(self.entered.wait(5))
        self.protocol.serve(io.StringIO(''))
        self.assertNotIn('active',[r['id'] for r in self.out.rows()])
        self.release.set()
        owner=self.trace[0][1]
        if owner is not threading.current_thread():owner.join(5)
        self.assertNotIn('active',[r['id'] for r in self.out.rows()])


if __name__ == '__main__':
    unittest.main()
