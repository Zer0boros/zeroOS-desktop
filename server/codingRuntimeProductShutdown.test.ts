import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, controls, fixture, supervisor, sessions, ordinary, barrier, runtimeState, marker, fs, path } from './codingRuntimeLifecycle.fixture.js';

test('real Supervisor fences migrated product work, drains provider, persists both owners, then seals', async () => {
  const f = await fixture(), entered = barrier(), resume = barrier();
  controls.providerHold = async () => { entered.release(); await resume.promise; };
  const task = await coding.submitCodingRuntimeTask({ projectId: f.project.id, prompt: 'Synthetic product shutdown' });
  assert.equal(task.status, 'queued'); await entered.promise;
  const owner = await sessions.openCodingAgentSessions(f.root), live = await runtimeState(f.root);
  assert.equal(live.calls[0].outcome, 'attempted'); const before = await marker();
  const signal = owner.executionSignal(live.id);
  const fenced = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  supervisor.stop();
  await fenced;
  assert.equal(supervisor.status().lifecycle, 'stopping'); assert.equal(supervisor.canAcceptAIRequests(), false);
  assert.equal(ordinary.ordinaryOperations.acquire(), null);
  assert.equal(owner.executionSignal(live.id).aborted, true);
  await assert.rejects(coding.submitCodingRuntimeTask({ projectId: f.project.id, prompt: 'Rejected after shutdown' }), /Supervisor/);
  assert.equal(await marker(), before, 'no seal while the admitted provider remains outstanding');
  resume.release(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off', supervisor.status().message);
  assert.ok(supervisor.status().shutdownCompletedAt);
  assert.equal((await coding.listStatus()).tasks.find(t => t.id === task.id)!.status, 'cancelled');
  const stopped = await runtimeState(f.root); assert.equal(stopped.lifecycle, 'interrupted');
  assert.equal(stopped.calls[0].outcome, 'unknown'); assert.equal(stopped.terminalResult, null);
  assert.equal(stopped.events.some(e => e.kind === 'SESSION_COMPLETED'), false);
  assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1); assert.equal(controls.patchEffects, 0);
  await assert.rejects(fs.stat(path.join(f.repo, 'src/new.txt')), { code: 'ENOENT' });
  assert.equal((await sessions.recoverAgentSessions(f.root))[0].runnable, false);
  assert.notEqual(await marker(), before);
});

test('human Merge applying intent drains through real Supervisor without Runtime undo or replay', async () => {
  controls.providerHold = undefined; const f = await fixture();
  const task = await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Synthetic human candidate' });
  assert.equal(task.status, 'review_ready'); await coding.reviewTask(task.id, 'approve', '', task.binding!.digest);
  const runtimeBefore = await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8');
  const entered = barrier(), resume = barrier();
  controls.captureHook = async directory => {
    if (directory === f.repo && await fs.stat(path.join(f.repo, 'src/new.txt')).then(() => true, () => false)) {
      controls.captureHook = undefined; entered.release(); await resume.promise;
    }
  };
  const applying = coding.mergeTask(task.id, task.binding!.digest).then(() => null, error => error);
  await entered.promise;
  assert.equal((await coding.listStatus()).tasks.find(t => t.id === task.id)!.status, 'applying');
  supervisor.stop(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(supervisor.status().lifecycle, 'stopping'); resume.release();
  assert.match(String(await applying), /cancelled/); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off', supervisor.status().message);
  const failed = (await coding.listStatus()).tasks.find(t => t.id === task.id)!;
  assert.equal(failed.status, 'failed'); assert.equal(failed.mergedAt, undefined);
  assert.match(failed.error!.change, /reconcil/i);
  assert.equal(await fs.readFile(path.join(f.repo, 'src/new.txt'), 'utf8'), 'synthetic candidate\n');
  assert.equal(await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8'), runtimeBefore);
  const fresh = await import(new URL('./codingAgent.js?human-shutdown-recovery', import.meta.url).href) as typeof coding;
  assert.equal((await fresh.listStatus()).tasks.find(t => t.id === task.id)!.status, 'failed');
  assert.equal((await sessions.recoverAgentSessions(f.root))[0].runnable, false);
  assert.equal(await fs.readFile(path.join(f.repo, 'src/new.txt'), 'utf8'), 'synthetic candidate\n');
});
