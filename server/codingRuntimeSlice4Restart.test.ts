import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, controls, fixture, supervisor, sessions, barrier, runtimeState, fs, path } from './codingRuntimeLifecycle.fixture.js';

test('actual migrated Supervisor Stop/Start and Restart renew exact v2 owner incarnation without replay', async () => {
  const f = await fixture();
  async function active(prompt: string) {
    const entered = barrier(), resume = barrier(); controls.providerHold = async () => { entered.release(); await resume.promise; };
    const task = await coding.submitCodingRuntimeTask({ projectId: f.project.id, prompt }); await entered.promise;
    const owner = await sessions.openCodingAgentSessions(f.root), state = (await owner.snapshot())!.sessions.find(s => 'kind' in s.origin && s.origin.kind === 'coding-task' && s.origin.taskId === task.id)!;
    const fenced = new Promise<void>(r => owner.executionSignal(state.id).addEventListener('abort', () => r(), { once: true }));
    return { task, owner, state, fenced, resume };
  }
  const first = await active('Synthetic stop then start'); supervisor.stop(); await first.fenced; first.resume.release(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off'); const firstHistory = await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8');
  const effects = [controls.providerCalls, controls.worktreeAdds, controls.patchEffects];
  supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready');
  const owner2 = await sessions.openCodingAgentSessions(f.root); assert.notEqual(owner2, first.owner);
  assert.equal(await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8'), firstHistory);
  assert.deepEqual([controls.providerCalls, controls.worktreeAdds, controls.patchEffects], effects);
  await assert.rejects(first.owner.startCoding(first.state.id), /closed/);
  await assert.rejects(owner2.requireCodingRunnable(first.state.id), /historical/);
  await assert.rejects(owner2.trackWork(first.state.id, async () => assert.fail('old execution dispatched')), /historical/);
  const second = await active('Synthetic active restart'); assert.equal(second.owner, owner2);
  assert.notEqual(second.state.incarnation, first.state.incarnation);
  await first.owner.stop({ sessionId: first.state.id, incarnation: first.state.incarnation });
  assert.equal(owner2.executionSignal(second.state.id).aborted, false);
  const restarting = supervisor.restart(); await second.fenced; second.resume.release(); await restarting;
  assert.equal(supervisor.status().lifecycle, 'ready');
  const owner3 = await sessions.openCodingAgentSessions(f.root); assert.notEqual(owner3, owner2);
  const previous = (await owner3.snapshot())!; assert.equal(previous.sessions.length, 2);
  assert.equal(previous.sessions.every(s => s.lifecycle === 'interrupted' && s.calls[0].outcome === 'unknown' && s.terminalResult === null), true);
  await assert.rejects(owner2.startCoding(second.state.id), /closed/); await assert.rejects(owner3.requireCodingRunnable(second.state.id), /historical/);
  const counters = [controls.providerCalls, controls.worktreeAdds, controls.patchEffects]; await sessions.recoverAgentSessions(f.root);
  assert.deepEqual([controls.providerCalls, controls.worktreeAdds, controls.patchEffects], counters);
  controls.providerHold = undefined;
  const third = await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Synthetic new post restart task' });
  assert.equal(third.status, 'review_ready'); const newest = (await owner3.snapshot())!.sessions.find(s => 'kind' in s.origin && s.origin.kind === 'coding-task' && s.origin.taskId === third.id)!;
  assert.notEqual(newest.incarnation, second.state.incarnation); assert.equal(newest.lifecycle, 'completed');
  assert.equal(newest.calls.length, 1); assert.equal(controls.providerCalls, 3);
  assert.equal((await runtimeState(f.root)).id, first.state.id);
  assert.equal((await coding.listStatus()).tasks.find(t => t.id === first.task.id)!.status, 'cancelled');
  assert.equal((await coding.listStatus()).tasks.find(t => t.id === second.task.id)!.status, 'cancelled');
  supervisor.stop(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
});
