// B1 seed/budget lane: runBuildLoop(input, { seed?, budget?, onReport? }) with a fake provider (no model, no worker).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runBuildLoop, newBuildProgress, newBuildProgressWithPlan, BUILD_LIMITS, type BuildProgress, type BuildLoopReport, type BuildLoopOptions } from './codingBuild.js';
import type { ModelProvider } from './modelProvider.js';
import type { CallerProviderHooks } from './mlxRuntime.js';
import type { CallerSelection } from './callerContracts.js';

type Call = { selection: CallerSelection; hooks: CallerProviderHooks; wire: string };
function fakeProvider(replies: (Record<string, unknown> | string)[], metrics: (i: number) => Record<string, unknown> = i => ({ promptTps: 100 + i, generationTps: 20 + i, peakMemoryGb: 6 + i / 10 }),
  hold?: (signal: AbortSignal) => Promise<void>) {
  const calls: Call[] = [];
  const provider = {
    id: 'local-mlx',
    status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'mlx-lm', contextWindowTokens: 131072 }),
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (messages: unknown, selection: CallerSelection, signal: AbortSignal, hooks: CallerProviderHooks) => {
      const wire = JSON.stringify({ op: 'chat', messages, maxTokens: selection.maxTokens, mode: selection.mode, temperature: selection.temperature, requireContextAdmission: true, protocol: 1, id: 'fixture',
        callerResponseFormat: 'json-object', ...(hooks.responseSchema ? { callerResponseSchema: hooks.responseSchema } : {}), ...(hooks.seed !== undefined ? { seed: hooks.seed } : {}) });
      calls.push({ selection: structuredClone(selection), hooks, wire });
      hooks.inspectWire(wire); await hooks.beforeDispatch(); await hold?.(signal); signal.throwIfAborted();
      const next = replies.length > 1 ? replies.shift()! : replies[0];
      return { text: typeof next === 'string' ? next : JSON.stringify({ kind: 'zeroos.build-action', version: 1, ...next }), provider: selection.provider, model: selection.model,
        runtime: selection.runtime, mode: selection.mode, callerResponseFormat: 'json-object', thinkingHidden: false, ...metrics(calls.length) };
    },
  } as unknown as ModelProvider;
  return { provider, calls };
}
async function run(replies: (Record<string, unknown> | string)[], options?: BuildLoopOptions, extra: { metrics?: (i: number) => Record<string, unknown>; hold?: (s: AbortSignal) => Promise<void> } = {}) {
  const worktree = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'b1-seed-')));
  await fs.mkdir(path.join(worktree, 'src')); await fs.writeFile(path.join(worktree, 'src/base.txt'), 'base\n');
  const { provider, calls } = fakeProvider(replies, extra.metrics, extra.hold);
  const durable: BuildProgress[] = []; const reports: BuildLoopReport[] = []; let unconfirmed = 0;
  const opts = options === undefined ? undefined : { ...options, onReport: (r: BuildLoopReport) => { reports.push(r); options.onReport?.(r); } };
  const pending = runBuildLoop({ progress: newBuildProgressWithPlan(), worktree, roots: ['src'], prompt: 'Synthetic seeded Build', allowed: rel => rel === 'src' || rel.startsWith('src/'),
    checkpoint: async () => {}, signal: new AbortController().signal, persist: async b => { durable.push(structuredClone(b)); }, provider,
    unconfirmed: () => { unconfirmed++; }, modelSeen: async () => {} }, opts);
  return { pending, calls, durable, reports, unconfirmed: () => unconfirmed };
}
const LIST = { action: 'LIST', path: 'src' }, FINAL = { action: 'FINAL', summary: 'done' };

test('no options: request selection and hooks equal the base (no seed key), limits are BUILD_LIMITS, report FINAL', async () => {
  const r = await run([LIST, FINAL]);
  const report = await r.pending;
  assert.equal(r.calls.length, 2);
  for (const c of r.calls) {
    assert.deepEqual(Object.keys(c.hooks).sort(), ['beforeDispatch', 'contextAdmission', 'inspectWire', 'responseSchema']);
    assert.equal('seed' in c.hooks, false);
    assert.deepEqual(c.selection, { provider: 'local-mlx', model: 'fixture', runtime: 'mlx-lm', mode: 'coding', maxTokens: BUILD_LIMITS.turnTokens, temperature: 0.2 });
    assert.equal(JSON.parse(c.wire).seed, undefined);
  }
  assert.equal(report.stopReason, 'FINAL'); assert.equal(report.reason, 'final'); assert.equal(report.seed, null);
  assert.deepEqual(report.sampling, { temperature: 0.2 });
  assert.deepEqual(report.limits, { steps: BUILD_LIMITS.steps, wallMs: BUILD_LIMITS.wallMs });
  assert.equal(report.steps, 2); assert.equal(report.turns, 2);
  const last = r.durable.at(-1)!;
  assert.equal(last.stopReason, 'final'); assert.deepEqual(last.limits, { ...BUILD_LIMITS });
});

test('seed: every model turn carries the same validated seed; temperature unchanged; report echoes it', async () => {
  const r = await run([LIST, LIST, FINAL], { seed: 4294967295 });
  const report = await r.pending;
  assert.equal(r.calls.length, 3);
  assert.ok(r.calls.every(c => c.hooks.seed === 4294967295 && c.selection.temperature === 0.2 && JSON.parse(c.wire).seed === 4294967295));
  assert.equal(report.seed, 4294967295); assert.equal(report.stopReason, 'FINAL');
  assert.deepEqual(r.reports, [report], 'onReport receives the same report once');
});

test('per-turn worker metrics are kept as an array (not only the last value); missing metrics are null', async () => {
  const r = await run([LIST, LIST, FINAL], { seed: 1 });
  const report = await r.pending;
  assert.deepEqual(report.metrics, [1, 2, 3].map(i => ({ turn: i, promptTps: 100 + i, generationTps: 20 + i, peakMemoryGb: 6 + i / 10 })));
  const bare = await run([LIST, FINAL], {}, { metrics: i => (i === 1 ? {} : { promptTps: 5, generationTps: Number.NaN }) });
  assert.deepEqual((await bare.pending).metrics, [{ turn: 1, promptTps: null, generationTps: null, peakMemoryGb: null }, { turn: 2, promptTps: 5, generationTps: null, peakMemoryGb: null }]);
});

test("budget.steps tightens the step limit -> stopReason 'budget-steps'; durable limits stay BUILD_LIMITS", async () => {
  const r = await run([LIST], { seed: 9, budget: { steps: 3, wallMs: 1_200_000 } });
  await assert.rejects(r.pending, /BUILD_STEP_BUDGET/);
  assert.equal(r.calls.length, 3);
  const [report] = r.reports;
  assert.equal(report.stopReason, 'budget-steps'); assert.equal(report.reason, 'step_budget');
  assert.equal(report.steps, 3); assert.equal(report.turns, 3); assert.equal(report.metrics.length, 3);
  assert.deepEqual(report.limits, { steps: 3, wallMs: 1_200_000 });
  assert.equal(r.durable.at(-1)!.stopReason, 'step_budget'); assert.deepEqual(r.durable.at(-1)!.limits, { ...BUILD_LIMITS });
});

test('a budget never widens BUILD_LIMITS (each value is min(limit, budget)); harness budget 60 / 1_200_000', async () => {
  const wide = await run([FINAL], { budget: { steps: 10_000, wallMs: 99_000_000 } });
  assert.deepEqual((await wide.pending).limits, { steps: BUILD_LIMITS.steps, wallMs: BUILD_LIMITS.wallMs });
  const harness = await run([FINAL], { seed: 3, budget: { steps: 60, wallMs: 1_200_000 } });
  assert.deepEqual((await harness.pending).limits, { steps: 60, wallMs: 1_200_000 });
});

test("budget.wallMs tightens the wall clock -> stopReason 'budget-wall'", async () => {
  const hold = (signal: AbortSignal) => new Promise<void>((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
  const r = await run([LIST], { seed: 2, budget: { steps: 60, wallMs: 25 } }, { hold });
  await assert.rejects(r.pending);
  const [report] = r.reports;
  assert.equal(report.stopReason, 'budget-wall'); assert.equal(report.reason, 'time_budget');
  assert.equal(r.durable.at(-1)!.stopReason, 'time_budget');
});

test("replayed invalid reply is stopReason 'error' with internal reason 'cancelled'", async () => {
  const r = await run(['not json'], { seed: 5 });
  await assert.rejects(r.pending, /BUILD_NEEDS_YOU: Same refused action repeated/);
  assert.equal(r.reports[0].stopReason, 'error'); assert.equal(r.reports[0].reason, 'cancelled');
});

test('a throwing onReport observer cannot alter the run', async () => {
  const r = await run([FINAL], { seed: 1, onReport: () => { throw new Error('observer'); } });
  assert.equal((await r.pending).stopReason, 'FINAL');
});

test('invalid seed or budget is refused before any model turn or durable write', async () => {
  for (const options of [{ seed: -1 }, { seed: 2 ** 32 }, { seed: 1.5 }, { seed: '7' }, { seed: null }, { budget: { steps: 0, wallMs: 10 } }, { budget: { steps: 5, wallMs: 0 } },
    { budget: { steps: 1.5, wallMs: 10 } }, { budget: { steps: 5 } }, { budget: { steps: 5, wallMs: 10, tokens: 1 } }, { temperature: 0.7 }, { seed: 1, topP: 0.9 }] as unknown[]) {
    const r = await run([FINAL], options as BuildLoopOptions);
    await assert.rejects(r.pending, /CALLER_INVALID/, JSON.stringify(options));
    assert.equal(r.calls.length, 0); assert.equal(r.durable.length, 0); assert.equal(r.reports.length, 0);
  }
});
