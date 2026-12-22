"""live-typing-1 (11)/(12), BGE S-1 / BA N-1 option 2: the REAL worker chat path (mlxRuntimeWorker.generate_chat, ReplyText, think rule) with a
fake tokenizer and a fake mlx-lm stream that the parent test drives over stdin. Never loads a model or MLX.

argv[1] = template kind:
  opens    -- (a) the rendered generation prompt ends inside an open <think> (thinking-style prompt)
  noswitch -- (b) the template has <think> but no enable_thinking switch (e.g. a thinking-only model)
  closed   -- the shipped chat case: Qwen-style template with the switch, enable_thinking=False renders a closed block
  none     -- the template never mentions <think>
stdin lines: {"chunk": "..."} generates that text; {"end": true} finishes the reply; EOF cancels it.
stdout lines: {"delta": "..."} / {"withdrawn": true} (what Node's runtime would forward), {"ack": n} after each chunk,
then {"final": ...} with generate_chat's result."""
import importlib.abc
import importlib.util
import json
import pathlib
import io
import tempfile
import sys
import threading
import types

sys.dont_write_bytecode = True


class BlockModels(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'mlx', 'mlx_lm', 'mlx_vlm', 'mflux', 'transformers', 'huggingface_hub', 'llguidance'}:
            raise AssertionError('Real model/library import forbidden: ' + fullname)


sys.meta_path.insert(0, BlockModels())
_spec = importlib.util.spec_from_file_location('start_think_worker', pathlib.Path(__file__).with_name('mlxRuntimeWorker.py'))
w = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(w)
from mlxWorkerProtocol import TEXT_WITHDRAWN  # noqa: E402

KIND = sys.argv[1]
HEAD = '<|im_start|>user\nSynthetic<|im_end|>\n<|im_start|>assistant\n'
QWEN = "{%- if enable_thinking is defined and enable_thinking is false %}<think>\n\n</think>\n\n{%- else %}<think>\n{%- endif %}"
TEMPLATES = {
    'opens': (QWEN, HEAD + '<think>\n'),
    'noswitch': ('{{ messages }}<|im_start|>assistant\n{# reasoning goes in <think> ... </think> #}', HEAD),
    'closed': (QWEN, None),   # rendered by the real build_prompt below: the switch is honoured
    'none': ('{{ messages }}<|im_start|>assistant\n', HEAD),
}
template, prompt = TEMPLATES[KIND]
out_lock = threading.Lock()


def emit(row):
    with out_lock:
        sys.stdout.write(json.dumps(row) + '\n')
        sys.stdout.flush()


w.model = object()
def render(messages, **kw):
    if prompt is not None:
        return prompt
    # the 'closed' case: what a Qwen-style template renders for the kwargs the real build_prompt passes
    return HEAD + ('<think>\n\n</think>\n\n' if kw.get('enable_thinking') is False else '<think>\n')


w.tokenizer = types.SimpleNamespace(chat_template=template, model_max_length=4096, apply_chat_template=render,
                                    encode=lambda text, **kw: list(range(len(text))))
cancel = threading.Event()


def stream_generate(*_args, **_kwargs):
    n = 0
    for line in sys.stdin:
        row = json.loads(line)
        if row.get('end'):
            yield types.SimpleNamespace(text='', generation_tokens=n, prompt_tokens=8, prompt_tps=1., generation_tps=1.,
                                        peak_memory=0., finish_reason='stop')
            return
        n += 1
        yield types.SimpleNamespace(text=row['chunk'], generation_tokens=n, prompt_tokens=8, prompt_tps=1.,
                                    generation_tps=1., peak_memory=0., finish_reason=None)
        emit({'ack': n})
    cancel.set()


lm = types.ModuleType('mlx_lm')
lm.stream_generate = stream_generate
sampler = types.ModuleType('mlx_lm.sample_utils')
sampler.make_sampler = lambda **kw: None
sys.modules.update({'mlx_lm': lm, 'mlx_lm.sample_utils': sampler})


def frame(_tokens, text=None):
    if text is None:
        return
    delta = text.take()
    if delta is TEXT_WITHDRAWN:
        emit({'withdrawn': True})
    elif delta:
        emit({'delta': delta})


try:
    from omlx.modelPin import snapshot_fingerprint
    with tempfile.TemporaryDirectory() as directory:
        root = pathlib.Path(directory).resolve()
        (root/'config.json').write_text('{"model_type":"synthetic"}')
        (root/'model.safetensors').write_bytes(b'fixture')
        pin = snapshot_fingerprint(str(root), approved_directory=True)
        epoch = 'aaaa0000-0000-4000-8000-000000000000'
        descriptor = dict(model='fixture', modelPath=str(root), modelFingerprint=pin,
                          modelSnapshot=pin[:40], locatorKind='approved-directory')
        frame_id = epoch + ':1'
        rows = [dict(schema=2, epoch=epoch, runtime='mlx-lm', model=descriptor),
                dict(id=frame_id, op='chat', mode='chat', batch=False)]
        w.authority = w.WorkerModelAdmission(io.BytesIO(b''.join(json.dumps(r).encode()+b'\n' for r in rows)))
        request = dict(protocol=1, id=frame_id, op='chat', mode='chat', maxTokens=64,
                       messages=[{'role':'user','content':'Synthetic'}], _progress_frame=frame)
        w.authority.admit(request)
        result = w.generate_chat(request, cancel)
    emit({'final': result})
except Exception as exc:  # the parent asserts on it
    emit({'final': {'ok': False, 'error': str(exc)}})
