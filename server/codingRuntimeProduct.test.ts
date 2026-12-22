import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RouteContext } from './routes/types.js';
import { coding, permissions, controls, response, fixture, git, barrier, runtimeState, sessions, fs, path } from './codingRuntime.fixture.js';
const route = await import('./routes/coding.js');
async function request(pathname: string, body: Record<string, unknown> = {}, method = 'POST') {
 let status = 0; let value!: { ok: boolean; data: import('./codingAgent.js').CodingTask & Awaited<ReturnType<typeof coding.listStatus>> };
 const context = { req: { method }, res: {}, url: new URL(pathname, 'http://localhost'), sessionSecret: 'synthetic',
  sendJson: (_res: unknown, code: number, data: unknown) => { status = code; value = data as typeof value; },
  readJson: async () => body, streamUpload: async () => 0 } as unknown as RouteContext;
 assert.equal(await route.handle(context), true);
 return { status, value };
}
async function drained() {
 const deadline = Date.now() + 8_000;
 while ((await coding.listStatus()).activeTaskId) {
  assert.ok(Date.now() < deadline, 'backend Coding operation did not settle');
  await new Promise(r => setTimeout(r, 10));
 }
}

test('real product create returns durable queued202 and owns one Runtime candidate after client detach', async () => {
 const f = await fixture(), entered = barrier(), resume = barrier();
 controls.providerHold = async () => { entered.release(); await resume.promise; };
 const submitted = await request('/coding/tasks/create', { projectId: f.project.id, prompt: 'Add one synthetic JavaScript candidate', targetPaths: ['src/base.txt'] });
 assert.equal(submitted.status, 202); assert.equal(submitted.value.data.status, 'queued');
 const id = submitted.value.data.id;
 await entered.promise;
 try {
  const state = await sessions.validateAgentSessions(f.root);
  assert.equal(state?.schemaVersion, 2, 'product create must use Runtime rather than direct legacy executor');
  assert.equal(state.sessions.length, 1); assert.equal(state.sessions[0].calls.length, 1);
  assert.equal((await request('/coding/status', {}, 'GET')).value.data.tasks[0].id, id);
  assert.equal((await request('/coding/status', {}, 'GET')).value.data.tasks[0].id, id);
 } finally { resume.release(); await drained(); }
 const task = (await coding.listStatus()).tasks[0]; assert.equal(task.id, id); assert.equal(task.status, 'review_ready');
 const s = await runtimeState(f.root); assert.equal(s.lifecycle, 'completed'); assert.equal(s.calls[0].outcome, 'completed');
 assert.ok(s.terminalResult && 'taskId' in s.terminalResult); assert.equal(s.terminalResult.taskId, id); assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1);
 assert.equal(await git(f.repo, 'status', '--porcelain'), ''); assert.equal(task.review, undefined);
});

test('product cancel fences exact active Runtime and drains late provider before Coding cancellation', async () => {
 const f = await fixture(), entered = barrier(), resume = barrier();
 controls.providerHold = async () => { entered.release(); await resume.promise; };
 const submitted = await request('/coding/tasks/create', { projectId: f.project.id, prompt: 'Cancel delayed synthetic candidate' });
 await entered.promise;
 let settled = false;
 const cancellation = request('/coding/tasks/cancel', { id: submitted.value.data.id }).then(v => { settled = true; return v; });
 try { await new Promise(r => setTimeout(r, 20)); assert.equal(settled, false, 'Coding cancel must drain exact owned Runtime work'); }
 finally { resume.release(); await cancellation; await drained(); }
 const s = await runtimeState(f.root); assert.equal(s.lifecycle, 'cancelled'); assert.equal(s.calls[0].outcome, 'unknown');
 assert.equal((await coding.listStatus()).tasks[0].status, 'cancelled'); assert.equal(controls.patchEffects, 0);
});

test('product preflight rejects missing/revoked/stale approval and unsafe targets before Runtime', async () => {
 for (const refusal of ['missing', 'revoked', 'stale', 'invalid', 'symlink', 'outside'] as const) {
  const f = await fixture(); const body: Record<string, unknown> = { projectId: f.project.id, prompt: 'Refuse synthetic invalid submission', targetPaths: ['src/base.txt'] };
  if (refusal === 'missing') { const file = path.join(f.root, 'permissions/store.json'); const store = JSON.parse(await fs.readFile(file, 'utf8')); store.grants = []; await fs.writeFile(file, JSON.stringify(store)); }
  if (refusal === 'revoked') await permissions.revokeProject(f.project.id);
  if (refusal === 'stale') body.expectedScope = 'stale-synthetic-scope';
  if (refusal === 'invalid') body.targetPaths = ['src/not-source.bin'];
  if (refusal === 'outside') body.targetPaths = ['../outside.txt'];
  if (refusal === 'symlink') { await fs.symlink(path.join(f.repo, 'src/base.txt'), path.join(f.repo, 'src/alias.txt')); body.targetPaths = ['src/alias.txt']; }
  let rejected = false;
  try { const result = await request('/coding/tasks/create', body); rejected = result.status >= 400; }
  catch { rejected = true; }
  assert.equal(rejected, true, refusal);
  assert.equal(await sessions.validateAgentSessions(f.root), null, refusal);
  assert.equal((await coding.listStatus()).tasks.length, 0, refusal); assert.equal(controls.providerCalls, 0); assert.equal(controls.worktreeAdds, 0);
 }
});

test('cancel before Runtime admission has no candidate effects and settles exact queued task', async t => {
 const f = await fixture(), entered = barrier(), resume = barrier(), stat = fs.lstat.bind(fs); let held = false;
 t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => {
  if (!held && String(args[0]) === path.join(f.root, 'agent-sessions')) { held = true; entered.release(); await resume.promise; }
  return stat(...args);
 });
 const submitted = await request('/coding/tasks/create', { projectId: f.project.id, prompt: 'Fence before synthetic admission' });
 await entered.promise;
 const cancellation = request('/coding/tasks/cancel', { id: submitted.value.data.id });
 // Let cancel read the exact captured task before releasing the admission check.
 await new Promise(r => setTimeout(r, 20)); resume.release();
 assert.equal((await cancellation).value.data.status, 'cancelled'); await drained();
 assert.equal(await sessions.validateAgentSessions(f.root), null); assert.equal(controls.worktreeAdds, 0); assert.equal(controls.providerCalls, 0);
});

test('repeated exact cancel is safe and stale task/incarnation cannot stop later task', async () => {
 const f = await fixture(), entered = barrier(), resume = barrier();
 controls.providerHold = async () => { entered.release(); await resume.promise; };
 const first = await request('/coding/tasks/create', { projectId: f.project.id, prompt: 'Cancel first synthetic candidate' }); await entered.promise;
 const old = await runtimeState(f.root);
 const a = request('/coding/tasks/cancel', { id: first.value.data.id }); const b = request('/coding/tasks/cancel', { id: first.value.data.id });
 await new Promise(r => setTimeout(r, 20)); resume.release(); await a; await b; await drained();
 const nextEntered = barrier(), nextResume = barrier(); controls.providerHold = async () => { nextEntered.release(); await nextResume.promise; };
 const second = await request('/coding/tasks/create', { projectId: f.project.id, prompt: 'Keep later synthetic execution running' }); await nextEntered.promise;
 try {
  const owner = await sessions.openCodingAgentSessions(f.root), all = await sessions.validateAgentSessions(f.root); const current = all!.sessions[1];
  await request('/coding/tasks/cancel', { id: first.value.data.id });
  await assert.rejects(owner.stop({ sessionId: current.id, incarnation: `${current.incarnation}-stale` }), /Stale/);
  await owner.stop({ sessionId: old.id, incarnation: old.incarnation });
  assert.equal(owner.executionSignal(current.id).aborted, false);
  assert.equal((await coding.listStatus()).activeTaskId, second.value.data.id);
 } finally { nextResume.release(); await drained(); }
 const all = await sessions.validateAgentSessions(f.root); assert.equal(all!.sessions[1].lifecycle, 'completed'); assert.equal(all!.sessions.length, 2);
 assert.equal(controls.providerCalls, 2);
});

test('cutover readiness blocks stale active statuses and active reservation without disposition', async () => {
 const f = await fixture(); assert.deepEqual(await coding.codingRuntimeCutoverReadiness(), { ready: true });
 const file = path.join(f.root, 'coding/store.json'), original = await fs.readFile(file, 'utf8');
 for (const status of ['queued', 'preparing', 'generating', 'applying', 'testing'] as const) {
  const store = JSON.parse(original); store.tasks = [{ id: `legacy_${status}`, projectId: f.project.id, prompt: 'Historical stale task', targetPaths: [], status, createdAt: 1, updatedAt: 1, evidence: [] }];
  const before = JSON.stringify(store); await fs.writeFile(file, before);
  assert.equal((await coding.codingRuntimeCutoverReadiness()).ready, false, status);
  await assert.rejects(request('/coding/tasks/create', { projectId: f.project.id, prompt: 'Do not take over stale history' }), /cutover not ready/);
  assert.equal(await fs.readFile(file, 'utf8'), before); assert.equal(await sessions.validateAgentSessions(f.root), null);
 }
 await fs.writeFile(file, original);
 const entered = barrier(), resume = barrier(); controls.providerHold = async () => { entered.release(); await resume.promise; };
 await request('/coding/tasks/create', { projectId: f.project.id, prompt: 'Reserved candidate blocks cutover' }); await entered.promise;
 try { assert.equal((await coding.codingRuntimeCutoverReadiness()).ready, false); }
 finally { resume.release(); await drained(); }
 assert.equal((await coding.codingRuntimeCutoverReadiness()).ready, false, 'existing Runtime blocks first-write cutover');
});

test('old terminal tasks remain readable without Runtime or execution', async () => {
 const f = await fixture(), file = path.join(f.root, 'coding/store.json'), store = JSON.parse(await fs.readFile(file, 'utf8'));
 store.tasks = ['merged', 'discarded', 'failed', 'cancelled', 'rejected'].map((status, i) => ({ id: `old_${status}`, projectId: f.project.id, prompt: 'Historical terminal candidate', targetPaths: [], status, createdAt: i + 1, updatedAt: i + 1, evidence: [] }));
 await fs.writeFile(file, JSON.stringify(store));
 const observed = (await request('/coding/status', {}, 'GET')).value.data.tasks;
 assert.deepEqual(observed.map((task: {status: string}) => task.status).sort(), ['cancelled', 'discarded', 'failed', 'merged', 'rejected']);
 for (const status of ['discarded', 'failed', 'cancelled']) assert.equal((await request('/coding/tasks/cancel', { id: `old_${status}` })).value.data.status, status);
 assert.equal(await sessions.validateAgentSessions(f.root), null); assert.equal(controls.worktreeAdds, 0); assert.equal(controls.providerCalls, 0);
});

test('historical review_ready approval/merge and discard keep Coding human ownership without Runtime', async () => {
 const f = await fixture(); const submitted = await coding.createTask({ projectId: f.project.id, prompt: 'Legacy human candidate for merge' }); await drained();
 let task = (await coding.listStatus()).tasks.find(t => t.id === submitted.id)!; assert.equal(task.status, 'review_ready');
 assert.equal(await sessions.validateAgentSessions(f.root), null);
 const approved = await request('/coding/tasks/review', { id: task.id, decision: 'approve', candidateDigest: task.binding!.digest }); assert.equal(approved.value.data.status, 'approved');
 const merged = await request('/coding/tasks/merge', { id: task.id, confirm: true, candidateDigest: task.binding!.digest }); assert.equal(merged.value.data.status, 'merged');
 assert.equal(await fs.readFile(path.join(f.repo, 'src/new.js'), 'utf8'), 'export const value = 2;\n'); assert.equal(await sessions.validateAgentSessions(f.root), null);
 // A separate repository keeps a second old candidate's base and human controls exact.
 const discardFixture = await fixture(); await coding.createTask({ projectId: discardFixture.project.id, prompt: 'Legacy human candidate for discard' }); await drained();
 task = (await coding.listStatus()).tasks[0]; const discarded = await request('/coding/tasks/discard', { id: task.id }); assert.equal(discarded.value.data.status, 'discarded');
 assert.equal(await sessions.validateAgentSessions(discardFixture.root), null);
});

test('product Runtime admission and REQUESTED/ATTEMPTED persistence failures never fall back', async () => {
 const { durableWrite } = await import('./lifecycleStoreIO.js');
 for (const failure of ['admission', 'REQUESTED', 'ATTEMPTED'] as const) {
  const f = await fixture(); let injected = false;
  if (failure === 'admission') {
   await fs.mkdir(path.join(f.root, 'agent-sessions')); await fs.writeFile(path.join(f.root, 'agent-sessions/store.json'), JSON.stringify({ schemaVersion: 1, revision: 0, sessions: [] }));
  } else {
   await sessions.openCodingAgentSessions(f.root, { write: async (...args) => {
    if (JSON.parse(args[2]).sessions[0]?.events.at(-1)?.kind === failure) { injected = true; throw new Error(`synthetic ${failure} persistence fault`); }
    await durableWrite(...args);
   } });
  }
  const result = await request('/coding/tasks/create', { projectId: f.project.id, prompt: `Refuse ${failure} without legacy fallback` });
  assert.equal(result.status, 202); assert.equal(result.value.data.status, 'queued'); await drained();
  const state = await sessions.validateAgentSessions(f.root); assert.equal(state!.sessions.length, failure === 'admission' ? 0 : 1);
  if (failure !== 'admission') assert.equal(injected, true);
  assert.equal((await coding.listStatus()).tasks[0].status, 'failed'); assert.equal(controls.worktreeAdds, 0); assert.equal(controls.providerCalls, 0);
  assert.equal(await git(f.repo, 'branch', '--list', 'zeroos/*'), '');
 }
});

test('product adapter execution failure retains one failed attempt and never retries legacy', async () => {
 const f = await fixture(), original = response.patch; response.patch = 'synthetic invalid patch';
 try {
  const result = await request('/coding/tasks/create', { projectId: f.project.id, prompt: 'Fail one synthetic adapter candidate' }); await drained();
  assert.equal((await coding.listStatus()).tasks[0].id, result.value.data.id); assert.equal((await coding.listStatus()).tasks[0].status, 'failed');
  const store = await sessions.validateAgentSessions(f.root); assert.equal(store!.sessions.length, 1); const s = store!.sessions[0];
  assert.equal(s.lifecycle, 'failed'); assert.equal(s.calls.length, 1); assert.equal(s.calls[0].outcome, 'failed'); assert.equal(s.terminalResult, null);
  assert.equal(controls.worktreeAdds, 1); assert.equal(controls.providerCalls, 1); assert.equal(controls.patchEffects, 0);
 } finally { response.patch = original; }
});

test('cancel during admitted task_created audit settles queued Coding without dispatch', async t => {
 const f = await fixture(), entered = barrier(), resume = barrier(), append = fs.appendFile.bind(fs); let held = false;
 t.mock.method(fs, 'appendFile', async (...args: Parameters<typeof fs.appendFile>) => {
  if (!held && String(args[0]) === path.join(f.root, 'coding/audit.log') && String(args[1]).includes('task_created')) {
   held = true; entered.release(); await resume.promise;
  }
  return append(...args);
 });
 const submitted = await request('/coding/tasks/create', { projectId: f.project.id, prompt: 'Cancel synthetic task audit boundary' });
 await entered.promise;
 const cancellation = request('/coding/tasks/cancel', { id: submitted.value.data.id });
 await new Promise(r => setTimeout(r, 20)); resume.release();
 assert.equal((await cancellation).value.data.status, 'cancelled'); await drained();
 assert.equal(await sessions.validateAgentSessions(f.root), null); assert.equal(controls.providerCalls, 0); assert.equal(controls.worktreeAdds, 0);
});
