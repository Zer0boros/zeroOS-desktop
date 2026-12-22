"""batch-failure-2 TEST FIXTURE (not shipped behaviour): the real MLX worker process (mlxRuntimeWorker.main, the real
WorkerProtocol, BatchScheduler and batch_factory) with a fake mlx_lm, so Node's real WorkerChannel and runtime can
spawn it on a box without MLX or a model. Used by batchFailureRestart.test.ts only.

The fake BatchGenerator gives every reply one token per step (prompt 'A...' -> tokens 1,2,3,EOS -> text 'bcd'; any
other prompt runs long, 10 ms a step). With ZEROOS_TEST_BATCH_ABORT_MARKER set and that file absent, the FIRST engine of
the first process creates the file and, once two replies decode together, returns a malformed response (no integer
token): a loop escape inside the real scheduler. A respawned process finds the file and runs normally."""
import os
import sys
import time
import types

from mlxWorkerProtocol import reserve_protocol_stdout

_OUT = reserve_protocol_stdout()
EOS = 0
_marker = os.environ.get('ZEROOS_TEST_BATCH_ABORT_MARKER', '')
_armed = bool(_marker) and not os.path.exists(_marker)
if _armed:
    with open(_marker, 'w') as handle:
        handle.write('armed\n')


class Tokenizer:
    eos_token_ids = {EOS}
    chat_template = ''
    model_max_length = 100000

    def apply_chat_template(self, messages, **kwargs):
        return 'SERIALIZED:' + ''.join(m['content'] for m in messages)

    def encode(self, prompt, add_special_tokens=False):
        return [ord(prompt[len('SERIALIZED:')])] + [5] * 9

    def decode(self, tokens):
        return ''.join(chr(ord('a') + t % 26) for t in tokens)


class FakeBatchGenerator:
    def __init__(self, model, stop_tokens=None, prefill_batch_size=None, completion_batch_size=None, prefill_step_size=None):
        global _armed
        self.armed, _armed = _armed, False
        self.uid_count = 0
        self.generating = {}

    def insert(self, prompts, max_tokens=None, samplers=None, **_):
        uids = []
        for prompt, cap in zip(prompts, max_tokens):
            script = [1, 2, 3, EOS] if prompt[0] == ord('A') else [1] * 100000
            self.generating[self.uid_count] = [0, cap, script]
            uids.append(self.uid_count)
            self.uid_count += 1
        return uids

    def remove(self, uids):
        for uid in uids:
            self.generating.pop(uid, None)

    def close(self):
        pass

    def next(self):
        if self.armed and len(self.generating) >= 2:
            return [], [types.SimpleNamespace(uid=next(iter(self.generating)), token=None, finish_reason=None)]
        generation = []
        for uid in list(self.generating):
            state = self.generating[uid]
            token = state[2][state[0]] if state[0] < len(state[2]) else 7
            state[0] += 1
            finish = 'stop' if token == EOS else 'length' if state[0] >= state[1] else None
            generation.append(types.SimpleNamespace(uid=uid, token=token, finish_reason=finish))
            if finish is not None:
                del self.generating[uid]
        if any(len(state[2]) > 4 for state in self.generating.values()):
            time.sleep(0.01)   # a long reply stays in the batch long enough for the second one to join
        return [], generation


lm = types.ModuleType('mlx_lm')
sample = types.ModuleType('mlx_lm.sample_utils')
sample.make_sampler = lambda temp: ('sampler', temp)
generate = types.ModuleType('mlx_lm.generate')
generate.BatchGenerator = FakeBatchGenerator
sys.modules.update({'mlx_lm': lm, 'mlx_lm.sample_utils': sample, 'mlx_lm.generate': generate})

import mlxRuntimeWorker as worker  # noqa: E402


def load(path, **kwargs):
    return object(), Tokenizer()


lm.load = load
worker._PROTOCOL_STDOUT = _OUT

if __name__ == '__main__':
    worker.main()
