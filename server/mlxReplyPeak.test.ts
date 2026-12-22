import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {withReplyMetrics, type AIRuntimeStatus} from './mlxRuntime.js';

/** Standard-library fake modules only; the Python harness blocks real ML imports. */
test('MLX worker reports each reply\'s own peak in GiB and never a worker-lifetime figure', async () => {
  const result = await promisify(execFile)('python3', ['-B', 'server/mlxReplyPeak_test.py'],
    {cwd: process.cwd(), env: {PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR}, timeout: 10000});
  assert.match(result.stderr, /Ran 5 tests/); assert.match(result.stderr, /\nOK\n/);
});

test('runtime status keeps only the last completed run\'s measured speed and peak, with its finish time', () => {
  const previous = {state: 'ready', model: 'synthetic', loaded: true, activeMode: 'chat', lastReplyAt: 1_000,
    lastInferencePeakGb: 14, lastGenerationTps: 20} as AIRuntimeStatus;
  assert.deepEqual(withReplyMetrics(previous, {generationTps: 41.5, peakMemoryGb: 6.5}, 2_000),
    {state: 'ready', model: 'synthetic', loaded: true, activeMode: 'chat', lastReplyAt: 2_000, lastGenerationTps: 41.5, lastInferencePeakGb: 6.5});
  for (const value of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const next = withReplyMetrics(previous, {generationTps: value, peakMemoryGb: value}, 3_000);
    assert.equal('lastGenerationTps' in next, false, `${value} is not this reply's speed`);
    assert.equal('lastInferencePeakGb' in next, false, `${value} is not this reply's peak`);
    assert.equal(next.lastReplyAt, 3_000, 'the unmeasured reply is still the last completed one');
    assert.equal(next.activeMode, 'chat', 'other readings are untouched');
  }
  const speedOnly = withReplyMetrics(previous, {generationTps: 12}, 4_000);
  assert.deepEqual([speedOnly.lastGenerationTps, 'lastInferencePeakGb' in speedOnly], [12, false], 'figures are cleared independently');
  assert.deepEqual([previous.lastReplyAt, previous.lastGenerationTps, previous.lastInferencePeakGb], [1_000, 20, 14], 'not mutated');
  assert.ok(Math.abs(withReplyMetrics(previous, {}).lastReplyAt! - Date.now()) < 5_000, 'defaults to the completion time');
});
