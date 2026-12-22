/** Port of 954edf5: the scoped approvedRoots text no longer reads like a LIST path, and LIST of the root still works. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUILD_SCOPED_APPROVED_ROOTS, decodeBuildTurn, newBuildProgress, runBuildLoop, type BuildProgress } from './codingBuild.js';
import type { ModelProvider } from './modelProvider.js';
import type { AIRuntimeMessage } from './mlxRuntime.js';

const action = (body: Record<string, unknown>) => JSON.stringify({ kind: 'zeroos.build-action', version: 1, ...body });

test('only LIST maps the closed root aliases to "."; other actions and other paths are unchanged', () => {
  for (const alias of ['. for root', 'LIST . for root', './', '/', '.']) {
    const turn = decodeBuildTurn(action({ action: 'LIST', path: alias }));
    assert.ok(!('actions' in turn) && turn.action === 'LIST' && turn.path === '.', alias);
  }
  assert.throws(() => decodeBuildTurn(action({ action: 'READ', path: '/' })));
  assert.throws(() => decodeBuildTurn(action({ action: 'READ', path: '. for root' })));
  assert.throws(() => decodeBuildTurn(action({ action: 'LIST', path: '. for roots' })));
  const sub = decodeBuildTurn(action({ action: 'LIST', path: 'src' }));
  assert.ok(!('actions' in sub) && sub.action === 'LIST' && sub.path === 'src');
});

test('scoped Build prompt has the new root wording, no "LIST . for root", and LIST "." / the old alias list the root', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sse-b1p2-listroot-')));
  await fs.writeFile(path.join(dir, 'a.txt'), 'a\n');
  const replies = [action({ action: 'LIST', path: '.' }), action({ action: 'LIST', path: '. for root' }), action({ action: 'FINAL', summary: 'listed' })];
  const seen: AIRuntimeMessage[][] = [];
  const status = { loaded: true, state: 'ready', model: 'm', runtime: 'mlx-lm', contextWindowTokens: 131072 };
  const provider = { id: 'local-mlx', status: () => status,
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (messages: AIRuntimeMessage[], selection: Record<string, unknown>, _signal: AbortSignal, hooks: { inspectWire: (w: string) => void; beforeDispatch: () => Promise<void> }) => {
      seen.push(structuredClone(messages));
      hooks.inspectWire(JSON.stringify({ op: 'chat', messages }));
      await hooks.beforeDispatch();
      return { text: replies.shift()!, provider: 'local-mlx', model: selection.model, runtime: selection.runtime, mode: 'coding', callerResponseFormat: 'json-object' };
    } } as unknown as ModelProvider;
  let progress: BuildProgress = newBuildProgress();
  const results: string[] = [];
  try {
    await runBuildLoop({ progress, worktree: dir, roots: [], scope: { version: 1, kind: 'repository-tree' }, prompt: 'list the root',
      allowed: (rel) => rel === '.' || !rel.startsWith('.'), checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async (p) => { progress = p; }, provider, unconfirmed: () => {}, modelSeen: async () => {} });
    for (const m of seen[0].slice(0, 2)) assert.ok(!String(m.content).includes('LIST . for root'));
    assert.equal(JSON.parse(String(seen[0][1].content)).approvedRoots, BUILD_SCOPED_APPROVED_ROOTS);
    assert.match(BUILD_SCOPED_APPROVED_ROOTS, /use path "\." for the repository root/);
    assert.deepEqual(progress.steps.map((s) => [s.action, s.path, s.outcome]), [['LIST', '.', 'confirmed'], ['LIST', '.', 'confirmed'], ['FINAL', undefined, 'confirmed']]);
    for (const turn of [1, 2]) results.push(String(seen[turn].at(-1)!.content));
    for (const r of results) assert.ok(r.includes('a.txt'), r);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('N2: batched LIST items map the same root aliases; a batch with "/" and "./" lists the root', async () => {
  const batch = (paths: string[]) => action({ actions: paths.map((p) => ({ action: 'LIST', path: p })) });
  for (const alias of ['. for root', 'LIST . for root', './', '/']) {
    const turn = decodeBuildTurn(batch([alias]));
    assert.ok('actions' in turn && turn.actions[0].action === 'LIST' && turn.actions[0].path === '.', alias);
  }
  assert.throws(() => decodeBuildTurn(action({ actions: [{ action: 'READ', path: '/' }] })));
  assert.throws(() => decodeBuildTurn(batch(['. for roots'])));

  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sse-b1p2-listroot-')));
  await fs.writeFile(path.join(dir, 'a.txt'), 'a\n');
  const replies = [batch(['/', './']), action({ action: 'FINAL', summary: 'listed' })];
  const seen: AIRuntimeMessage[][] = [];
  const status = { loaded: true, state: 'ready', model: 'm', runtime: 'mlx-lm', contextWindowTokens: 131072 };
  const provider = { id: 'local-mlx', status: () => status,
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (messages: AIRuntimeMessage[], selection: Record<string, unknown>, _signal: AbortSignal, hooks: { inspectWire: (w: string) => void; beforeDispatch: () => Promise<void> }) => {
      seen.push(structuredClone(messages));
      hooks.inspectWire(JSON.stringify({ op: 'chat', messages }));
      await hooks.beforeDispatch();
      return { text: replies.shift()!, provider: 'local-mlx', model: selection.model, runtime: selection.runtime, mode: 'coding', callerResponseFormat: 'json-object' };
    } } as unknown as ModelProvider;
  let progress: BuildProgress = newBuildProgress();
  try {
    await runBuildLoop({ progress, worktree: dir, roots: [], scope: { version: 1, kind: 'repository-tree' }, prompt: 'list the root',
      allowed: (rel) => rel === '.' || !rel.startsWith('.'), checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async (p) => { progress = p; }, provider, unconfirmed: () => {}, modelSeen: async () => {} });
    const lists = progress.steps.filter((s) => s.action === 'LIST');
    assert.ok(lists.length >= 1 && lists.every((s) => s.path === '.' && s.outcome === 'confirmed'), JSON.stringify(progress.steps));
    assert.equal(progress.steps.at(-1)!.action, 'FINAL');
    assert.equal(progress.steps.at(-1)!.outcome, 'confirmed');
    const result = String(seen[1].at(-1)!.content);
    assert.ok(result.includes('a.txt') && !result.includes('BUILD_PATH_INVALID'), result);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
