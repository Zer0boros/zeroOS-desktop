import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { after, mock, test } from 'node:test';
import type { BuildProgress, BuildRun } from './codingBuild.js';
import type { ModelProvider } from './modelProvider.js';
const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-released-result-')));
process.env.HOME = home;
mock.module('node:os', { namedExports: { ...os, homedir: () => home }, defaultExport: { ...os, homedir: () => home } });
after(async () => { await fs.rm(home, { recursive: true, force: true }); });
const { newBuildProgress, newBuildProgressWithPlan, runBuildLoop } = await import('./codingBuild.js');

test('released RUN with historical passed receipt cannot reach successful FINAL', async () => {
  let generations = 0;
  const saved: BuildProgress[] = [];
  const provider = {
    id: 'local-mlx', status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'fixture' }),
    countCallerTokens: async () => ({ promptTokens: 20, contextWindowTokens: 131072 }),
    generateCaller: async (_messages: unknown, _selection: unknown, _signal: AbortSignal,
      hooks: { inspectWire: (wire: string) => void; beforeDispatch: () => Promise<void> }) => {
      generations++; hooks.inspectWire('{}'); await hooks.beforeDispatch();
      return { text: JSON.stringify({ kind: 'zeroos.build-action', version: 1,
        ...(generations === 1 ? { action: 'RUN', argv: ['app/test.js'] } : { action: 'FINAL', summary: 'must not run' }) }),
        provider: 'local-mlx', model: 'fixture', runtime: 'fixture', mode: 'coding', callerResponseFormat: 'json-object' };
    },
  } as unknown as ModelProvider;
  const record: BuildRun = { id: 'br_' + randomUUID(), argv: ['app/test.js'], state: 'released', at: Date.now(), releasedAt: Date.now(),
    producer: { pid: 12345, sec: 1, usec: 0, pgid: 12345, incarnation: 'ai_' + randomUUID() }, bundle: path.join(home, 'bundle'),
    result: { status: 'passed', settlement: 'confirmed_foreground', exitCode: 0, exitSignal: null, durationMs: 1, stdout: '', stderr: '' } };
  await assert.rejects(runBuildLoop({ progress: newBuildProgressWithPlan(), worktree: home, roots: ['app'], prompt: 'Run synthetic tests',
    allowed: rel => rel.startsWith('app/'), checkpoint: async () => {}, signal: new AbortController().signal,
    persist: async progress => { saved.push(structuredClone(progress)); }, provider, unconfirmed: () => {}, modelSeen: async () => {},
    run: async (_argv, _signal, persist) => { await persist(record); return record; },
  }), /BUILD_RUN_UNKNOWN/);
  assert.equal(generations, 1);
  assert.equal(saved.at(-1)!.stopReason, 'execution_failed');
  assert.equal(saved.at(-1)!.runs![0].state, 'released');
  assert.equal(saved.at(-1)!.runs![0].result!.status, 'passed');
  assert.ok(saved.at(-1)!.steps.every(step => step.action !== 'FINAL'));
});
