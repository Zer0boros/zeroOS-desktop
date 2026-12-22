import importlib.abc
import importlib.util
import io
import json
import pathlib
import sys
import threading
import tempfile
from omlx.modelPin import snapshot_fingerprint
import types
import unittest
from unittest.mock import patch
from mlxWorkerProtocol import WorkerProtocol


class BlockModels(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'mlx', 'mlx_lm', 'mlx_vlm', 'mflux', 'transformers', 'huggingface_hub'}:
            raise AssertionError('Real ML/model import forbidden: ' + fullname)


sys.meta_path.insert(0, BlockModels())
spec = importlib.util.spec_from_file_location('isolated_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class Output(io.StringIO):
    def __init__(self):
        super().__init__()
        self.condition = threading.Condition()

    def write(self, value):
        with self.condition:
            result = super().write(value)
            self.condition.notify_all()
            return result

    def replies(self, count):
        with self.condition:
            if not self.condition.wait_for(lambda: len(self.getvalue().splitlines()) >= count, timeout=2):
                raise AssertionError('Reply barrier not reached')
            return [json.loads(line) for line in self.getvalue().splitlines()]


def request(identifier, op, **payload):
    return {'protocol': 1, 'id': identifier, 'op': op, **payload}


class ProtocolTests(unittest.TestCase):
    def bind(self, requests):
        area = tempfile.TemporaryDirectory()
        self.addCleanup(area.cleanup)
        root = pathlib.Path(area.name).resolve()
        (root/'config.json').write_text('{"model_type":"synthetic"}')
        (root/'model.safetensors').write_bytes(b'fixture')
        epoch='aaaa0000-0000-4000-8000-000000000000'
        pin=snapshot_fingerprint(str(root),approved_directory=True)
        descriptor={'model':'fixture','modelPath':str(root),'modelFingerprint':pin,
                    'modelSnapshot':pin[:40],'locatorKind':'approved-directory'}
        rows=[{'schema':2,'epoch':epoch,'runtime':'mlx-lm','model':descriptor}]
        for i, req in enumerate(requests,1):
            req['id']=epoch+':'+str(i)
            if req['op'] == 'load_capability':
                role = req['capability']
                rows.append(dict(id=req['id'],op=req['op'],role=role,selection={'role':role,'name':'fixture'}))
            if req['op'] in ('load','count_tokens','chat'):
                rows.append(dict(id=req['id'],op=req['op'],batch=req.get('batch',False),mode=req.get('mode','')))
        original=worker.authority
        self.addCleanup(setattr,worker,'authority',original)
        worker.authority=worker.WorkerModelAdmission(io.BytesIO(b''.join(json.dumps(row).encode()+b'\n' for row in rows)))
        return requests

    def test_sync_production_dispatch_all_operations_and_errors(self):
        # Only dependency-free synthetic backends; actual handle_sync is exercised.
        core = types.ModuleType('mlx.core')
        core.default_device = lambda: 'synthetic'
        mlx = types.ModuleType('mlx')
        mlx.core = core
        sys.modules['mlx'] = mlx
        sys.modules['mlx.core'] = core
        worker.model = object()
        worker.tokenizer = types.SimpleNamespace(encode=lambda *a, **k: [])
        worker.load_model = lambda req: 0
        worker.supports_thinking = lambda: True
        worker.context_window_tokens = lambda: 0
        worker.vision_status = lambda: (True, 'synthetic-vision')
        worker.image_status = lambda: (True, 'synthetic-image')
        def media_view(selection):
            return types.SimpleNamespace(selection=selection, profile=selection, close=lambda: None, recheck=lambda: None)
        projected = patch('mlxMediaModel.MediaModelFiles', side_effect=media_view)
        projected.start()
        self.addCleanup(projected.stop)
        worker.build_prompt = lambda *a: 'synthetic'
        worker.load_vision_model = worker.load_image_model = lambda: None
        worker.unload_vision_model = worker.unload_image_model = lambda: None
        out = Output()
        protocol = WorkerProtocol(out, worker.handle_sync, worker.run_generation,admit=worker.authority.admit)
        operations = [('health', {}), ('load', {}), ('count_tokens', {})]
        operations += [(op, {'capability': cap}) for op in ('load_capability', 'unload_capability') for cap in ('vision', 'image')]
        requests=self.bind([request('',op,**body) for op,body in operations]+[request('','load')])
        protocol.admit=worker.authority.admit
        for i, ((op, body),req) in enumerate(zip(operations,requests)):
            protocol.dispatch(req)
            result = out.replies(i + 1)[-1]
            self.assertEqual((result['id'], result['op'], result['ok']), (req['id'], op, True))
            if op == 'count_tokens':
                self.assertEqual(result['promptTokens'], 0)
        protocol.dispatch(request('bad-op', 'unknown'))
        self.assertEqual(out.replies(8)[-1]['id'], 'bad-op')
        self.assertFalse(out.replies(8)[-1]['ok'])
        worker.load_model = lambda req: (_ for _ in ()).throw(RuntimeError('synthetic load error'))
        protocol.dispatch(requests[-1])
        self.assertEqual(out.replies(9)[-1]['id'], requests[-1]['id'])
        self.assertFalse(out.replies(9)[-1]['ok'])

    def test_thread_identity_busy_and_cancel_target_ownership(self):
        out = Output()
        entered, release = threading.Event(), threading.Event()
        def generate(req, cancel):
            entered.set()
            self.assertTrue(release.wait(2))
            return {'ok': True, 'text': 'synthetic'}
        p = WorkerProtocol(out, lambda r: {'ok': True}, generate)
        original = request('generation-A', 'chat')
        p.dispatch(original)
        self.assertTrue(entered.wait(2))
        original['id'] = 'MUTATED'
        p.dispatch(request('busy-B', 'image'))
        p.dispatch(request('wrong-cancel', 'cancel', targetId='generation-old'))
        p.dispatch(request('cancel-A', 'cancel', targetId='generation-A'))
        first = out.replies(3)
        self.assertEqual([r['id'] for r in first], ['busy-B', 'wrong-cancel', 'cancel-A'])
        self.assertFalse(first[0]['ok'])
        self.assertFalse(first[1]['cancelled'])
        self.assertTrue(first[2]['cancelled'])
        release.set()
        result = out.replies(4)[-1]
        self.assertEqual(result['id'], 'generation-A')
        self.assertTrue(result['cancelled'])
        p.dispatch(request('late-cancel', 'cancel', targetId='generation-A'))
        self.assertFalse(out.replies(5)[-1]['cancelled'])
        entered.clear(); release.clear()
        p.dispatch(request('generation-C', 'vision'))
        self.assertTrue(entered.wait(2))
        p.dispatch(request('old-cancel', 'cancel', targetId='generation-A'))
        self.assertFalse(out.replies(6)[-1]['cancelled'])
        release.set()
        self.assertTrue(out.replies(7)[-1]['ok'])
        self.assertEqual(out.replies(7)[-1]['id'], 'generation-C')

    def test_stop_labels_only_chat_and_accepts_the_next_request(self):
        for op in ('chat', 'vision', 'image'):
            with self.subTest(op=op):
                out, entered = Output(), threading.Event()
                def generate(req, cancelled):
                    if req['id'] == 'first':
                        entered.set()
                        cancelled.wait(2)
                    return {'ok': True, 'text': 'synthetic'}
                p = WorkerProtocol(out, lambda req: {'ok': True}, generate)
                self.addCleanup(p.close)
                p.dispatch(request('first', op))
                self.assertTrue(entered.wait(2))
                p.dispatch(request('stop', 'cancel', targetId='first'))
                ack, result = out.replies(2)
                self.assertTrue(ack['cancelled'])
                self.assertEqual((result['id'], result['op'], result['ok'], result['cancelled']),
                                 ('first', op, False, True))
                if op == 'chat':
                    self.assertEqual(result['completionReason'], 'cancelled')
                else:
                    self.assertNotIn('completionReason', result)
                p.dispatch(request('next', 'chat'))
                after = out.replies(3)[-1]
                self.assertEqual((after['id'], after['ok']), ('next', True))

    def test_production_generation_router_threaded_success_and_failure(self):
        originals = worker.generate_chat, worker.generate_vision, worker.generate_image
        admitted = patch.object(worker, 'bind_media', return_value=types.SimpleNamespace(recheck=lambda:None))
        admitted.start()
        self.addCleanup(admitted.stop)
        try:
            worker.generate_chat = lambda req, cancel: {'ok': True, 'mode': req['mode']}
            worker.generate_vision = lambda req, cancel: {'ok': True, 'mode': 'vision'}
            worker.generate_image = lambda req, cancel: {'ok': True, 'mode': 'image'}
            out = Output(); p = WorkerProtocol(out, worker.handle_sync, worker.run_generation)
            for i, mode in enumerate(('chat', 'reasoning', 'coding', 'vision', 'image')):
                op = mode if mode in ('vision', 'image') else 'chat'
                p.dispatch(request('thread-' + mode, op, mode=mode))
                reply = out.replies(i + 1)[-1]
                self.assertEqual((reply['id'], reply['op'], reply['mode']), ('thread-' + mode, op, mode))
            worker.generate_chat = lambda *a: (_ for _ in ()).throw(RuntimeError('synthetic generation error'))
            p.dispatch(request('thread-error', 'chat'))
            result = out.replies(6)[-1]
            self.assertEqual(result['id'], 'thread-error')
            self.assertFalse(result['ok'])
        finally:
            worker.generate_chat, worker.generate_vision, worker.generate_image = originals

    def test_real_vision_and_image_reply_shapes_with_stub_backends(self):
        core = types.ModuleType('mlx.core')
        core.default_device = lambda: 'synthetic'
        core.get_peak_memory = lambda: 0
        mlx = types.ModuleType('mlx'); mlx.core = core
        sys.modules['mlx'] = mlx; sys.modules['mlx.core'] = core
        cancelled = threading.Event()
        with self.assertRaises(ValueError):
            worker.generate_vision({'images':[]}, cancelled)
        view = types.SimpleNamespace(recheck=lambda:None,profile={'id':'flux2-klein-4b-4bit-mlx'})
        vision = types.SimpleNamespace(describe=lambda *args:('synthetic vision',4,2))
        with patch.object(worker,'load_vision_model',return_value=vision), patch.object(worker,'bind_media',return_value=view):
            reply = worker.generate_vision({'images':['fixture']},cancelled)
        self.assertEqual((reply['text'],reply['runtime'],reply['generationTokens']),('synthetic vision','mlx-vlm',2))
        image = types.SimpleNamespace(image=types.SimpleNamespace(size=(512,512)),save=lambda *args,**kwargs:None)
        renderer = types.SimpleNamespace(generate_image=lambda **kwargs:image)
        with tempfile.TemporaryDirectory() as directory, patch.dict(worker.media_files, image=view), \
                patch.object(worker,'load_image_model',return_value=renderer), \
                patch.object(worker,'image_status',return_value=(True,'synthetic')):
            reply = worker.generate_image({'prompt':'synthetic','outputPath':directory+'/image.png','seed':0})
        self.assertEqual((reply['runtime'],reply['seed']),('mflux',0))

    def test_existing_large_vision_request_allowance_is_not_reduced(self):
        out = Output()
        protocol = WorkerProtocol(out, lambda req: {'ok': True}, lambda req, event: {'ok': True})
        line = json.dumps(request('large', 'health', synthetic='x' * (9 * 1024 * 1024))) + '\n'
        protocol.serve(io.StringIO(line))
        self.assertEqual(out.replies(1)[0]['id'], 'large')
        self.assertTrue(out.replies(1)[0]['ok'])

    def test_bad_input_stops_without_borrowing_active_identity(self):
        for line in ('not json\n', '{"op":"health"}\n', json.dumps(request('valid', 'health')) + '\n'):
            out = Output(); p = WorkerProtocol(out, lambda req: {'ok': True}, lambda req, event: {'ok': True})
            p.serve(io.StringIO(line))
            result = out.replies(1)[0]
            if line.startswith('{"protocol"'):
                self.assertEqual(result['id'], 'valid')
            else:
                self.assertIsNone(result['id'])
                self.assertFalse(result['ok'])

    def test_production_chat_and_reasoning_receive_their_own_event(self):
        worker.load_model = lambda req: 0
        worker.supports_thinking = lambda: True
        def media_view(selection):
            return types.SimpleNamespace(selection=selection, profile=selection, close=lambda: None, recheck=lambda: None)
        projected = patch('mlxMediaModel.MediaModelFiles', side_effect=media_view)
        projected.start()
        self.addCleanup(projected.stop)
        worker.build_prompt = lambda *a: 'synthetic'
        worker.context_window_tokens = lambda: 10000
        worker.tokenizer = types.SimpleNamespace(encode=lambda *a, **k: [1])
        own = threading.Event()
        seen = []
        def stream(prompt, max_tokens, temperature, cancel_event):
            seen.append(cancel_event)
            return ('<think>private</think>public', None, cancel_event.is_set())
        worker.stream_text = stream
        worker.model=object()
        requests=self.bind([request('', 'chat', mode=mode) for mode in ('chat','coding','reasoning','reasoning')])
        for req in requests[:-1]:
            worker.authority.admit(req)
            result = worker.generate_chat(req, own)
            self.assertTrue(result['ok'])
        self.assertEqual(len(seen), 4)
        self.assertTrue(all(event is own for event in seen))
        own.set()
        worker.authority.admit(requests[-1])
        self.assertTrue(worker.generate_chat(requests[-1], own)['cancelled'])


if __name__ == '__main__':
    unittest.main()
