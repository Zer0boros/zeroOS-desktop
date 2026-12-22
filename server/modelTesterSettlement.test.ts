import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import type { ModelProvider } from './modelProvider.js';

// This test exercises the tester, fixture cancellation, Build and the reservation. No
// external scorer or model runs. An unexpected attempt to run a scorer must fail.
const sandbox = await import('./codingBenchmark/sandbox.js');
mock.module('./codingBenchmark/sandbox.js', { namedExports: { ...sandbox, networkIsolation: async () => ({
  kind: 'sandbox-exec', prefix: () => { throw new Error('No scoring command in the settlement fixture'); },
}) } });
const scoring = await import('./codingBenchmark/score.js');
mock.module('./codingBenchmark/score.js', { namedExports: { ...scoring, scoreHidden: async () => ({
  passed: 1, failed: 0, total: 1, fraction: 1, complete: true, firstFailure: null,
}) } });
const fixtures = await import('./codingBenchmark/runFixture.js');
const visited: string[] = [];
let wallMs = 0;
const runFixture: typeof fixtures.runFixture = (fixture, seed, agent, options) => {
  visited.push(fixture.id);
  // Only To-do uses the Build adapter. Other fixtures provide deterministic scores.
  const selected = fixture.id === 'todo' ? agent : {
    id: 'synthetic-score', pins: agent.pins, run: async () => ({ final: true, steps: 1, stopReason: 'final' }),
  };
  return fixtures.runFixture(fixture, seed, selected, { ...options, budgets: { maxSteps: 5, wallMs } });
};
mock.module('./codingBenchmark/runFixture.js', { namedExports: { ...fixtures, runFixture } });
const { createModelTester } = await import('./modelTester.js');

for (const cause of ['wall budget', 'Stop'] as const) {
  for (const confirmed of [false, true]) {
    test(`Model Tester ${cause} after dispatch with ${confirmed ? 'confirmed' : 'unconfirmed'} worker settlement`, { timeout: 15_000 }, async t => {
      visited.length = 0;
      wallMs = cause === 'wall budget' ? 1_500 : 10_000;
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tester-settlement-'));
      t.after(() => fs.rm(root, { recursive: true, force: true }));
      let dispatched!: () => void;
      const entered = new Promise<void>(resolve => { dispatched = resolve; });
      let dispatches = 0;
      let releases = 0;
      const generateCaller: NonNullable<ModelProvider['generateCaller']> = async (_messages, _selection, signal, hooks) => {
        assert.ok(signal);
        hooks.inspectWire('{}');
        await hooks.beforeDispatch();
        dispatches++;
        dispatched();
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        const error = new Error('Synthetic provider stopped responding');
        throw confirmed ? Object.assign(error, { cancelled: true }) : error;
      };
      const provider = {
        id: 'local-mlx', status: () => ({ model: 'synthetic', runtime: 'mlx-lm', loaded: true, state: 'ready', contextWindowTokens: 32768 }),
        countCallerTokens: async () => ({ promptTokens: 3, contextWindowTokens: 32768 }), generateCaller,
      } as unknown as ModelProvider;
      const tester = createModelTester({
        storePath: () => path.join(root, 'scores.json'), reserve: () => () => { releases++; },
        openModel: async id => ({ modelId: id, modelName: id, modelFingerprint: 'fixture', provider, release: () => {} }),
      });
      const { id } = tester.start(['model']);
      await entered;
      if (cause === 'Stop') assert.equal(tester.stop(id), true);
      await tester.drain();
      assert.equal(dispatches, 1);
      assert.equal(tester.needsRecovery(), !confirmed);
      assert.equal(releases, confirmed ? 1 : 0);
      const view = await tester.view();
      assert.ok(view.scores.find(row => row.fixtureId === 'hello')?.passed);
      if (!confirmed) {
        assert.deepEqual(visited, ['hello', 'todo']);
        assert.deepEqual(view.scores.map(row => row.fixtureId), ['hello']);
        assert.match(view.error ?? '', /could not confirm/);
        assert.throws(() => tester.start(['model']), /could not confirm/);
        await tester.recoverAfterRuntimeStop();
        assert.equal(tester.needsRecovery(), false);
        assert.equal(releases, 1);
        assert.deepEqual(visited, ['hello', 'todo']);
      } else if (cause === 'Stop') {
        assert.deepEqual(visited, ['hello', 'todo']);
        assert.deepEqual(view.scores.map(row => row.fixtureId), ['hello']);
        assert.equal(view.error, null);
      } else {
        assert.deepEqual(visited, ['hello', 'todo', 'repair', 'refactor']);
        assert.match(view.scores.find(row => row.fixtureId === 'todo')?.error ?? '', /time or step limit/);
      }
    });
  }
}
