import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mock, type TestContext } from 'node:test';

export const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-product-lifecycle-')));
mock.module('node:os', { namedExports: { ...os, homedir: () => home }, defaultExport: { ...os, homedir: () => home } });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
const noop = async () => {};
const runtime = () => ({ state: 'ready', loaded: true, reasoningAvailable: true, model: 'synthetic', runtime: 'synthetic' });
export const controls = { providerCalls: 0, worktreeAdds: 0, patchEffects: 0,
  providerHold: undefined as (() => Promise<void>) | undefined,
  captureHook: undefined as ((directory: string) => Promise<void>) | undefined };
stub('modelProvider', { ModelProviderError: class ModelProviderError extends Error {}, localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => runtime(),
  stop: async () => ({ state: 'stopped', loaded: false }), cancel: noop,
  chat: async () => { controls.providerCalls++; await controls.providerHold?.(); return { text:
    'diff --git a/src/new.txt b/src/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/new.txt\n@@ -0,0 +1 @@\n+synthetic candidate\n', model: 'synthetic', runtime: 'synthetic' }; } } });
stub('ramPolice', { sample: async () => ({ pressureLevel: 'normal' }), ensureMonitor: async () => ({ totalGb: 32, pressureLevel: 'normal', swap: { usedGb: 0 } }), stopMonitor: noop });
stub('semanticRecall', { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop });
stub('storageTelemetry', { storageTelemetry: { start: noop, stop: noop, close: noop } });
stub('purgeMaintenance', { startPurgeMaintenance: noop, closePurgeMaintenance: noop });
const actualGit = await import('./codingGit.js');
stub('codingGit', { ...actualGit, runCodingGit: async (...args: Parameters<typeof actualGit.runCodingGit>) => {
  if (args[1][0] === 'worktree' && args[1][1] === 'add') controls.worktreeAdds++;
  if (args[1][0] === 'apply' && !args[1].includes('--check')) controls.patchEffects++;
  return actualGit.runCodingGit(...args);
} });
const candidate = await import('./codingCandidate.js');
stub('codingCandidate', { ...candidate, captureCodingCandidate: async (...args: Parameters<typeof candidate.captureCodingCandidate>) => {
  await controls.captureHook?.(args[0]); return candidate.captureCodingCandidate(...args);
}, captureCodingPrimary: async (...args: Parameters<typeof candidate.captureCodingPrimary>) => {
  await controls.captureHook?.(args[0]); return candidate.captureCodingPrimary(...args);
} });
export const coding = await import('./codingAgent.js');
export const permissions = await import('./permissions.js');
export const config = await import('./config.js');
export const sessions = await import('./agentSessions.js');
export const supervisor = await import('./supervisor.js');
export const integrity = await import('./stateIntegrity.js');
export const ordinary = await import('./ordinaryOperations.js');
const exec = promisify(execFile);
export const git = async (repo: string, ...args: string[]) => (await exec('/usr/bin/git', ['-C', repo, '-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', ...args])).stdout.trim();
export async function fixture() {
  const root = await fs.mkdtemp(path.join(home, 'data-'));
  await config.writeConfig({ dataRoot: root, layoutVersion: 1 });
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'ready', JSON.stringify(supervisor.status()));
  const repo = await fs.mkdtemp(path.join(home, 'repo-')); await fs.mkdir(path.join(repo, 'src'));
  await fs.writeFile(path.join(repo, 'src/base.txt'), 'base\n');
  await git(repo, 'init', '-b', 'main'); await git(repo, 'add', '.'); await git(repo, 'commit', '-m', 'synthetic base');
  const project = await coding.registerProject({ path: repo, allowedRoots: ['src'] });
  await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ['src'] });
  return { root, repo, project };
}
export function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
export async function runtimeState(root: string) { return (await sessions.validateAgentSessions(root))!.sessions[0]; }
export async function marker() { return fs.readFile(integrity.sessionMarkerPath(), 'utf8'); }
export async function failedShutdown(t: TestContext, fault: 'provider' | 'runtime' | 'coding') {
  const f = await fixture(), entered = barrier(), resume = barrier(); let injected = false;
  controls.providerHold = async () => { entered.release(); await resume.promise;
    if (fault === 'provider') { injected = true; throw new Error('Synthetic provider settlement unknown'); } };
  const rename = fs.rename.bind(fs);
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    const target = String(args[1]);
    if (fault === 'runtime' && target === path.join(f.root, 'agent-sessions/store.json')) {
      const store = JSON.parse(await fs.readFile(args[0], 'utf8'));
      if (store.sessions[0]?.lifecycle === 'interrupted') { injected = true; throw new Error('Synthetic required Runtime persistence failure'); }
    }
    if (fault === 'coding' && target === path.join(f.root, 'coding/store.json')) {
      const store = JSON.parse(await fs.readFile(args[0], 'utf8'));
      if (store.tasks[0]?.status === 'cancelled') { injected = true; throw new Error('Synthetic Coding finalization failure'); }
    }
    return rename(...args);
  });
  const task = await coding.submitCodingRuntimeTask({ projectId: f.project.id, prompt: `Synthetic ${fault} failure` });
  await entered.promise; const owner = await sessions.openCodingAgentSessions(f.root), live = await runtimeState(f.root);
  const before = await marker(), signal = owner.executionSignal(live.id);
  const fenced = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  supervisor.stop(); await fenced; resume.release(); await supervisor.waitForCurrentTransition();
  assert.equal(injected, true); assert.equal(supervisor.status().lifecycle, 'recovery', supervisor.status().message);
  assert.equal(supervisor.status().shutdownCompletedAt, null); assert.equal(await marker(), before);
  assert.equal(ordinary.ordinaryOperations.acquire(), null); assert.equal(supervisor.canAcceptAIRequests(), false);
  assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1); assert.equal(controls.patchEffects, 0);
  // A failed Runtime close leaves Supervisor in recovery before Coding's
  // already-owned terminal write necessarily drains. Snapshot only after that
  // operation retires; recovery below must not be blamed for its pending write.
  const deadline = Date.now() + 5_000;
  while (coding.codingActualOperationPending() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(coding.codingActualOperationPending(), false, 'Coding terminal write did not drain');
  const bytes = await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8');
  const fresh = await import(new URL(`./codingAgent.js?failed-shutdown-${fault}`, import.meta.url).href) as typeof coding;
  assert.ok((await fresh.listStatus()).tasks.find(t => t.id === task.id));
  const recovered = await sessions.recoverAgentSessions(f.root); assert.equal(recovered[0].runnable, false);
  assert.notEqual(recovered[0].lifecycle, 'completed'); assert.equal(recovered[0].calls[0].outcome, 'unknown');
  assert.equal(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'), bytes);
  assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1);
  if (fault === 'coding') {
    assert.match(supervisor.status().message, /finalization failed/);
    const readiness = await coding.codingRuntimeCutoverReadiness();
    assert.equal(readiness.ready, false); assert.match(readiness.reason!, /finalization failed/i);
  }
}
export { fs, path };
