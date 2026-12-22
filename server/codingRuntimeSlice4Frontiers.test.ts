import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RouteContext } from './routes/types.js';
import { coding, controls, fixture, git, barrier, sessions, fs, path, home } from './codingRuntime.fixture.js';
import { durableWrite } from './lifecycleStoreIO.js';
const route = await import('./routes/coding.js');
async function request(action: string, body: Record<string, unknown>) {
 let status = 0; let task!: import('./codingAgent.js').CodingTask;
 await route.handle({ req: { method: 'POST' }, res: {}, url: new URL(`/coding/tasks/${action}`, 'http://localhost'),
  readJson: async () => body, sendJson: (_res: unknown, code: number, value: { data: typeof task }) => { status = code; task = value.data; },
 } as unknown as RouteContext);
 if(status>=400)throw new Error('HTTP refusal '+status);
 return { status, task };
}
async function drained() {
 const deadline = Date.now() + 10_000;
 while ((await coding.listStatus()).activeTaskId) {
  assert.ok(Date.now() < deadline, 'synthetic operation failed to settle');
  await new Promise(resolve => setTimeout(resolve, 10));
 }
 return (await coding.listStatus()).tasks[0];
}

test('Slice4 completed Runtime preserves exact history through actual Review Merge and Discard routes', async () => {
 for (const action of ['merge', 'discard'] as const) {
  const f = await fixture();
  const submitted = await request('create', { projectId: f.project.id, prompt: `Synthetic completed candidate for ${action}` });
  assert.equal(submitted.status, 202); assert.equal(submitted.task.status, 'queued');
  const task = await drained(); assert.equal(task.status, 'review_ready'); assert.equal(task.review, undefined);
  const file = path.join(f.root, 'agent-sessions/store.json'), before = await fs.readFile(file, 'utf8');
  const store = await sessions.validateAgentSessions(f.root), s = store!.sessions[0];
  assert.equal(store!.sessions.length, 1); assert.equal(s.lifecycle, 'completed'); assert.equal(s.calls.length, 1);
  assert.deepEqual(s.events.map(e => e.kind), ['ENVELOPE_ADMITTED', 'RUNNING', 'REQUESTED', 'ATTEMPTED', 'COMPLETED', 'SESSION_COMPLETED']);
  assert.equal(await git(f.repo, 'status', '--porcelain'), '');
  if (action === 'merge') {
   await assert.rejects(request('merge', { id: task.id, confirm: true, candidateDigest: task.binding!.digest }));
   assert.equal(await git(f.repo, 'status', '--porcelain'), '');
   assert.equal((await request('review', { id: task.id, decision: 'approve', candidateDigest: task.binding!.digest })).task.status, 'approved');
   assert.equal(await fs.readFile(file, 'utf8'), before);
   assert.equal((await request('merge', { id: task.id, confirm: true, candidateDigest: task.binding!.digest })).task.status, 'merged');
   assert.equal(await fs.readFile(path.join(f.repo, 'src/new.js'), 'utf8'), 'export const value = 2;\n');
  } else {
   assert.equal((await request('discard', { id: task.id })).task.status, 'discarded');
   await assert.rejects(fs.lstat(task.worktreePath!), { code: 'ENOENT' });
   assert.equal(await git(f.repo, 'status', '--porcelain'), '');
  }
  assert.equal(await fs.readFile(file, 'utf8'), before);
  assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1);
 }
});

test('Slice4 actual route receipt and session persistence failures preserve candidate and recover without replay', async () => {
 for (const frontier of ['COMPLETED', 'SESSION_COMPLETED'] as const) {
  const f = await fixture(); let injected = 0;
  const owner = await sessions.openCodingAgentSessions(f.root, { write: async (...args) => {
   if (JSON.parse(args[2]).sessions[0]?.events.at(-1)?.kind === frontier) { injected++; throw new Error(`synthetic ${frontier} failure`); }
   await durableWrite(...args);
  } });
  assert.equal((await request('create', { projectId: f.project.id, prompt: `Retain candidate across ${frontier}` })).status, 202);
  const task = await drained(); assert.equal(task.status, 'review_ready'); assert.ok(task.binding); assert.equal(injected, 1);
  const original = await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8');
  const state = await sessions.validateAgentSessions(f.root); assert.equal(state!.sessions.length, 1);
  const s = state!.sessions[0]; assert.equal(s.calls.length, 1); assert.equal(s.terminalResult, null);
  assert.equal(s.calls[0].outcome, frontier === 'COMPLETED' ? 'attempted' : 'completed');
  assert.equal(s.events.some(e => e.kind === 'SESSION_COMPLETED'), false);
  await assert.rejects(owner.close(), /unavailable/);
  const copy = await fs.mkdtemp(path.join(home, 'frontier-copy-'));
  for (const directory of ['coding', 'agent-sessions']) await fs.cp(path.join(f.root, directory), path.join(copy, directory), { recursive: true });
  const recovered = await sessions.recoverAgentSessions(copy);
  assert.equal(recovered[0].runnable, false); assert.deepEqual(recovered[0].effectiveCapabilities, []);
  assert.equal(recovered[0].lifecycle, 'interrupted');
  assert.equal(recovered[0].calls[0].outcome, frontier === 'COMPLETED' ? 'unknown' : 'completed');
  const recoveredOwner = await sessions.openCodingAgentSessions(copy);
  await assert.rejects(recoveredOwner.requireCodingRunnable(s.id), /historical/);
  assert.equal(await fs.readFile(path.join(copy, 'agent-sessions/store.json'), 'utf8'), original);
  assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1);
  assert.equal(await git(f.repo, 'status', '--porcelain'), '');
  assert.equal((await request('review', { id: task.id, decision: 'approve', candidateDigest: task.binding!.digest })).task.status, 'approved');
  assert.equal(await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8'), original);
 }
});

test('Slice4 actual route initial Runtime publication fault retains unavailable footprint without fallback', async () => {
 const f = await fixture();
 const owner = await sessions.openCodingAgentSessions(f.root, { write: async () => { throw new Error('synthetic first-generation failure'); } });
 assert.equal((await request('create', { projectId: f.project.id, prompt: 'Retain failed initial generation' })).status, 202);
 assert.equal((await drained()).status, 'failed');
 assert.equal((await fs.lstat(path.join(f.root, 'agent-sessions'))).isDirectory(), true);
 await assert.rejects(sessions.validateAgentSessions(f.root), /missing/);
 await assert.rejects(owner.close(), /unavailable/);
 assert.equal(controls.providerCalls, 0); assert.equal(controls.worktreeAdds, 0);
 assert.equal(await git(f.repo, 'branch', '--list', 'zeroos/*'), '');
});

test('Slice4 concurrent create and conflicting fixed delivery cannot claim a second mutable operation', async () => {
 const f = await fixture(), entered = barrier(), resume = barrier();
 controls.providerHold = async () => { entered.release(); await resume.promise; };
 const submitted = await request('create', { projectId: f.project.id, prompt: 'One mutable owner' }); await entered.promise;
 try {
  await assert.rejects(request('create', { projectId: f.project.id, prompt: 'Conflicting second owner' }));
  await assert.rejects(request('review', { id: submitted.task.id, decision: 'approve', candidateDigest: '0'.repeat(64) }));
  const owner = await sessions.openCodingAgentSessions(f.root), s = (await sessions.validateAgentSessions(f.root))!.sessions[0];
  assert.ok('kind' in s.origin && s.origin.kind === 'coding-task');
  const { deliverCodingCandidate } = await import('./codingRuntime.js');
  const exact = { callId: s.calls[0].id, capability: 'coding.task.candidate' as const, version: 1 as const, operation: 'generate' as const,
   taskId: s.origin.taskId, projectId: s.origin.projectId, submission: s.origin.submission };
  const first = deliverCodingCandidate(owner, exact), second = deliverCodingCandidate(owner, structuredClone(exact));
  assert.equal(first, second);
  await assert.rejects(deliverCodingCandidate(owner, { ...exact, submission: { version: 1, sha256: '0'.repeat(64) } }), /conflict/i);
  for (const operation of ['shell', 'network', 'write', 'permission', 'review', 'merge', 'deploy']) {
   assert.throws(() => deliverCodingCandidate(owner, { ...exact, operation } as unknown as typeof exact));
  }
  resume.release(); await first; await second;
 } finally { resume.release(); await drained(); }
 assert.equal((await coding.listStatus()).tasks.length, 1);
 assert.equal((await sessions.validateAgentSessions(f.root))!.sessions.length, 1);
 assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1);
 assert.equal(await git(f.repo, 'status', '--porcelain'), '');
});
