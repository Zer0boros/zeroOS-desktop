"""S-2 (real worker process): the actual MLX worker protocol, scheduler and stdout framing, with the mlx-lm
BatchGenerator contract fake from mlxBatchWorker_test.py. Used only by parallelRepliesWorkerS2.test.ts.

No model, no MLX, no network: model imports stay blocked (BlockModels). Each byte the test writes to fd 4 lets the
fake engine finish one step (a held step is a long prompt-read chunk); prompts are read one token per step, and
liveness frames are unthrottled so every completed step is visible. EOF on fd 4 lets the engine run freely.
"""
import os
import sys
import threading
import types

import mlxBatchWorker_test as fake

worker = fake.worker
steps = fake.Steps()


def control():
    with os.fdopen(4, 'rb', buffering=0) as source:
        while True:
            chunk = source.read(64)
            if not chunk:
                steps.set()
                return
            steps.release(len(chunk))


threading.Thread(target=control, name='s2-steps', daemon=True).start()
worker.context_window_tokens = lambda: 100000
worker.supports_thinking = lambda: False
lm = types.ModuleType('mlx_lm')
lm.load = lambda path, **kwargs: (object(), fake.Tokenizer())
sample = types.ModuleType('mlx_lm.sample_utils')
sample.make_sampler = lambda temp: ('sampler', temp)
generate = types.ModuleType('mlx_lm.generate')


def make(model, stop_tokens=None, prefill_batch_size=None, completion_batch_size=None, prefill_step_size=None):
    if (prefill_batch_size, completion_batch_size, prefill_step_size) != (1, 32, 2048):
        raise RuntimeError('unexpected BatchGenerator arguments')
    engine = fake.FakeBatchGenerator(lambda prompt: fake.SCRIPTS[chr(prompt[0])], prefill_step=1)
    engine.gate = steps
    return engine


generate.BatchGenerator = make
sys.modules.update({'mlx_lm': lm, 'mlx_lm.sample_utils': sample, 'mlx_lm.generate': generate})
_factory = worker.batch_factory


def unthrottled(protocol):
    scheduler = _factory(protocol)
    scheduler.progress_interval = 0
    scheduler.preview_interval = 0
    return scheduler


worker.batch_factory = unthrottled
worker.main()
