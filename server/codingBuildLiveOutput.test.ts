/**
 * int-1120 (B): task.liveOutput.tokens — a display-only live count of generated tokens for the ZER0 Build step in
 * progress (client contract: shared/buildObservation.ts liveOutput, LiveSteps liveTokensLabel, plan item A2).
 * It increases during a step, resets between steps, is absent when not generating, carries a number only (never
 * text), and Coding / ZER0 chat still receive no preview text.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { newBuildProgressWithPlan, runBuildLoop, type BuildCallerHooks, type BuildProgress } from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

const SECRET_TEXT = 'PRIVATE_FILE_BODY_DO_NOT_LEAK';

/** Fake provider: per turn, reports the scripted counts through the hook, then settles that turn's action. */
function tokenProvider(script: { counts: unknown[][]; actions: Record<string, unknown>[] }) {
  let turn = 0; const queue = [...script.actions]; const late: ((n: number) => void)[] = [];
  const provider = {
    id: 'local-mlx',
    status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'fixture' }),
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (messages: AIRuntimeMessage[], _s: unknown, _signal: AbortSignal, hooks: BuildCallerHooks) => {
      hooks.inspectWire(JSON.stringify({ messages, schema: hooks.responseSchema }));
      await hooks.beforeDispatch();
      assert.equal(typeof hooks.onOutputTokens, 'function', 'Build turns forward the live token hook');
      for (const n of script.counts[turn] ?? []) (hooks.onOutputTokens as (n: unknown) => void)(n);
      late.push(hooks.onOutputTokens!);
      turn += 1;
      const action = queue.shift(); assert.ok(action, 'script exhausted');
      return { text: JSON.stringify({ kind: 'zeroos.build-action', version: 2, ...action }),
        provider: 'local-mlx', model: 'fixture', runtime: 'fixture', mode: 'coding', callerResponseFormat: 'json-object' };
    },
  } as unknown as ModelProvider;
  return { provider, late };
}

async function run(counts: unknown[][], actions: Record<string, unknown>[], withSink = true) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-live-')));
  await fs.mkdir(path.join(root, 'app'));
  const saved: BuildProgress[] = []; const seen: (number | undefined)[] = [];
  const fake = tokenProvider({ counts, actions });
  try {
    await runBuildLoop({
      progress: newBuildProgressWithPlan(), worktree: root, roots: ['app'], prompt: 'live tokens',
      allowed: rel => rel === 'app' || rel.startsWith('app/'), checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async p => { saved.push(p); }, provider: fake.provider, unconfirmed: () => {}, modelSeen: async () => {},
      ...(withSink ? { onLiveOutput: (t: number | undefined) => { seen.push(t); } } : {}),
    });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
  return { seen, saved, late: fake.late };
}

test('live tokens increase during a Build step and reset (undefined) between steps', async () => {
  const f = await run([[1, 256, 512], [1, 256]], [
    { action: 'WRITE', path: 'app/a.js', text: `// ${SECRET_TEXT}\n`, note: 'Writing.' },
    { action: 'FINAL', summary: 'done' },
  ]);
  assert.deepEqual(f.seen, [undefined, 1, 256, 512, undefined, undefined, 1, 256, undefined]);
  assert.equal(f.saved.at(-1)!.stopReason, 'final');
  // A late report from a settled turn is ignored: the count belongs to its own step only.
  const before = f.seen.length; f.late[0](768); f.late[1](768); assert.equal(f.seen.length, before);
});

test('live tokens: only positive safe integers pass; never text', async () => {
  const f = await run([[0, -1, 1.5, Number.NaN, Infinity, '12', SECRET_TEXT, { tokens: 3 }, 256]], [{ action: 'FINAL', summary: 'done' }]);
  assert.deepEqual(f.seen, [undefined, 256, undefined]);
  assert.ok(f.seen.every(v => v === undefined || typeof v === 'number'));
  assert.ok(!JSON.stringify(f.saved).includes('"liveOutput"'), 'the count is never journaled into Build progress');
});

test('live tokens: absent sink means no hook and today\'s run', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-live-none-')));
  await fs.mkdir(path.join(root, 'app')); let hookSeen: unknown = 'unset';
  const provider = { id: 'local-mlx', status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'fixture' }),
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (m: AIRuntimeMessage[], _s: unknown, _g: AbortSignal, hooks: BuildCallerHooks) => {
      hooks.inspectWire(JSON.stringify({ m, schema: hooks.responseSchema })); await hooks.beforeDispatch(); hookSeen = hooks.onOutputTokens;
      return { text: JSON.stringify({ kind: 'zeroos.build-action', version: 2, action: 'FINAL', summary: 'done' }),
        provider: 'local-mlx', model: 'fixture', runtime: 'fixture', mode: 'coding', callerResponseFormat: 'json-object' };
    } } as unknown as ModelProvider;
  try {
    await runBuildLoop({ progress: newBuildProgressWithPlan(), worktree: root, roots: ['app'], prompt: 'x',
      allowed: rel => rel === 'app' || rel.startsWith('app/'), checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async () => {}, provider, unconfirmed: () => {}, modelSeen: async () => {} });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
  assert.equal(hookSeen, undefined);
});

test('projection: liveOutput {tokens} only while active and positive; hashed into the revision; number only', async () => {
  const src = await fs.readFile(new URL('./codingBuildObservation.ts', import.meta.url), 'utf8');
  assert.match(src, /const revision=hash\(\[[^;\r\n]*,liveTokens\?\?null[,\]]/, 'live count is part of the task-page revision');
  assert.match(src, /\.\.\.\(liveTokens!==undefined\?\{liveOutput:\{tokens:liveTokens\}\}:\{\}\)/);
  assert.match(src, /options\.active&&Number\.isSafeInteger\(options\.liveOutputTokens\)&&options\.liveOutputTokens!>0/);
  const shared = await fs.readFile(new URL('../shared/buildObservation.ts', import.meta.url), 'utf8');
  assert.match(shared, /liveOutput\?:\{tokens:number\};/, 'client contract (UI lane A2) unchanged');
});

test('no preview text: Coding wires only the numeric count; ZER0 chat and Coding still get no note preview', async () => {
  const agent = await fs.readFile(new URL('./codingAgent.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(agent, /onNotePreview/, 'Coding never wires the B3 note preview');
  assert.match(agent, /onLiveOutput: tokens => \{ if \(tokens === undefined\) buildLiveOutputTokens\.delete\(taskId\); else buildLiveOutputTokens\.set\(taskId, tokens\); \}/);
  assert.match(agent, /const liveOutputTokens = active \? buildLiveOutputTokens\.get\(id\) : undefined;/);
  assert.equal(agent.match(/buildLiveOutputTokens/g)?.length, 4, 'declared, set, cleared, read: no other consumer');
  const obs = await fs.readFile(new URL('./codingBuildObservation.ts', import.meta.url), 'utf8');
  assert.match(obs, /previewAvailable:false\}/, 'task view still advertises no preview');
  const mlx = await fs.readFile(new URL('./mlxRuntime.ts', import.meta.url), 'utf8');
  assert.equal(mlx.match(/p\.onTokens\?\.\(/g)?.length, 1); assert.match(mlx, /p\.onTokens\?\.\(gen\)/, 'only the validated numeric gen is reported');
  const build = await fs.readFile(new URL('./codingBuild.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(build, /onLiveOutput[^\n]*(chargedTokens|reply\.text|note)/, 'never a reservation or text');
});
