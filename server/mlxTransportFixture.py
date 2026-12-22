"""Fake-only subprocess fixture for the real worker/protocol; never loads weights."""
import importlib.abc
import importlib.util
import os
import pathlib
import sys
import types

sys.dont_write_bytecode = True


class BlockModels(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'mlx', 'mlx_lm', 'mlx_vlm', 'mflux', 'transformers', 'huggingface_hub', 'llguidance'}:
            raise AssertionError('Real model/library import forbidden: ' + fullname)


sys.meta_path.insert(0, BlockModels())
spec = importlib.util.spec_from_file_location('fixture_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
w = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)
fixture_args = frozenset(sys.argv[1:])
expected_view = (sys.argv[sys.argv.index('--fixture-expected-view') + 1]
                 if '--fixture-expected-view' in fixture_args else None)


def diagnostic(stage):
    if '--bad-snapshot' in fixture_args:
        return
    print('[WARNING] synthetic library stdout: ' + stage, flush=True)
    os.write(1, ('synthetic native fd1: ' + stage + '\n').encode())


def load(path, **kwargs):
    if expected_view is not None:
        assert str(path) == expected_view
    assert kwargs['lazy'] is False
    weights = pathlib.Path(path, 'model.safetensors')
    expected = b'fixture'
    if '--fixture-first-run' in fixture_args:
        header = b'{"layer":{"dtype":"F32","shape":[1,2],"data_offsets":[0,8]}}'
        expected = len(header).to_bytes(8, 'little') + header + bytes(8)
    assert weights.stat().st_size == len(expected) and weights.read_bytes() == expected
    if '--change-file-during-load' in fixture_args:
        # Only the disposable byte fixture can pass the content and path checks above.
        assert '--fixture-expected-view' in fixture_args
        weights.write_bytes(b'fixture updated')
    assert kwargs['tokenizer_config'] == {'trust_remote_code':False}
    diagnostic('load')
    if '--load-error' in fixture_args:
        raise RuntimeError('synthetic load failure')
    tokenizer = types.SimpleNamespace(
        chat_template='enable_thinking <think></think>', model_max_length=4096,
        encode=lambda text, **kw: list(range(len(text))),
        apply_chat_template=lambda messages, **kw: 'synthetic prompt',
    )
    return object(), tokenizer


def stream_generate(*args, **kwargs):
    diagnostic('generate')
    text = ('{"kind":"zer0.caller-response","version":1,"type":"CALL","request":{"family":"READ","op":"list","scopeId":"source","relativeDirectory":"src","cursor":null,"maxEntries":200}}'
            if 'logits_processors' in kwargs else '<think>synthetic private</think>fixture answer')
    yield types.SimpleNamespace(text=text, prompt_tokens=16, generation_tokens=8,
                               prompt_tps=1., generation_tps=1., peak_memory=0., finish_reason='stop')


lm = types.ModuleType('mlx_lm')
lm.load, lm.stream_generate = load, stream_generate
sampler = types.ModuleType('mlx_lm.sample_utils')
sampler.make_sampler = lambda **kw: None
core = types.ModuleType('mlx.core')
core.default_device = lambda: 'synthetic'
mlx = types.ModuleType('mlx')
mlx.core = core
sys.modules.update({'mlx_lm': lm, 'mlx_lm.sample_utils': sampler, 'mlx': mlx, 'mlx.core': core})
w.vision_status = lambda: (False, 'synthetic-vision')
w.image_status = lambda: (False, 'synthetic-image')
w.make_json_object_processor = lambda *args, **kwargs: types.SimpleNamespace(assert_complete=lambda: None)
if '--bad-snapshot' in fixture_args:
    original_sync = w.handle_sync
    def invalid_identity(request):
        result = original_sync(request)
        if request['op'] == 'load':
            result.update(modelPath='/synthetic/snapshot', modelSnapshot='invalid-commit')
        return result
    w.handle_sync = invalid_identity
if fixture_args & {'--wrong-receipt-for-chat', '--wrong-receipt-for-count_tokens'}:
    class OtherModelReply(w.WorkerProtocol):
        def reply(self, identity, result):
            if '--wrong-receipt-for-' + identity.operation in fixture_args and result.get('ok') is True:
                assert len(result['modelReceipt']) == 64
                result = dict(result, modelReceipt='0' * 64)
            super().reply(identity, result)
    w.WorkerProtocol = OtherModelReply

if '--corrupt-protocol' in fixture_args:
    class CorruptProtocol(w.WorkerProtocol):
        def reply(self, identity, result):
            if identity.operation == 'load':
                self.output.write('not a JSON envelope\n')
                self.output.flush()
            super().reply(identity, result)
    w.WorkerProtocol = CorruptProtocol
sys.argv = [sys.argv[0]] + (['--private-model-channel'] if '--private-model-channel' in sys.argv else [])
w.main()
