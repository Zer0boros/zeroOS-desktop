import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {validResult} from './mlxWorkerChannel.js';

/**
 * The worker's real health and load replies, built with a fake MLX core (no model, no ML imports),
 * must pass the channel's envelope check when no optional Vision/Image binding is approved.
 * Regression: the worker sent "visionModel": null / "imageModel": null, the channel rejected
 * the envelope and retired the worker on its first health or load reply.
 */
const harness = String.raw`
import importlib.abc, importlib.util, json, pathlib, sys, types
class BlockModels(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'mlx_lm', 'mlx_vlm', 'mflux', 'transformers', 'huggingface_hub'}:
            raise ImportError('Model import blocked in this test: ' + fullname)
sys.meta_path.insert(0, BlockModels())
core = types.ModuleType('mlx.core'); core.default_device = lambda: 'gpu'
pkg = types.ModuleType('mlx'); pkg.core = core
sys.modules['mlx'] = pkg; sys.modules['mlx.core'] = core
sys.path.insert(0, 'server')
spec = importlib.util.spec_from_file_location('optional_bindings_worker', pathlib.Path('server/mlxRuntimeWorker.py'))
w = importlib.util.module_from_spec(spec); spec.loader.exec_module(w)
health = w.handle_sync({'op': 'health'})
w.load_model = lambda req: 0.25
w.supports_thinking = lambda: False
load = w.handle_sync({'op': 'load'})
sys.stdout.write(json.dumps({'health': health, 'load': load}))
`;

test('worker health and load replies without optional bindings pass the channel envelope check', async () => {
  const {stdout} = await promisify(execFile)('python3', ['-I', '-B', '-c', harness],
    {cwd: process.cwd(), env: {PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR}, timeout: 20000});
  const replies = JSON.parse(stdout) as Record<'health' | 'load', Record<string, unknown>>;
  for (const op of ['health', 'load'] as const) {
    const reply = replies[op];
    for (const key of ['visionModel', 'imageModel']) {
      assert.ok(reply[key] === undefined || (typeof reply[key] === 'string' && reply[key] !== ''),
        `${op} ${key} is omitted or a non-empty name, not ${JSON.stringify(reply[key])}`);
    }
    assert.equal(validResult(reply, {op}), true, `${op} reply passes the envelope check`);
  }
});

test('the envelope check still rejects a null or non-string optional binding name', () => {
  const health = {ok: true, device: 'gpu', loaded: false, reasoningAvailable: false, visionAvailable: false, imageAvailable: false};
  assert.equal(validResult(health, {op: 'health'}), true);
  assert.equal(validResult({...health, visionModel: 'approved-vision'}, {op: 'health'}), true);
  for (const bad of [null, 7, false]) {
    assert.equal(validResult({...health, visionModel: bad}, {op: 'health'}), false);
    assert.equal(validResult({...health, imageModel: bad}, {op: 'health'}), false);
  }
});
