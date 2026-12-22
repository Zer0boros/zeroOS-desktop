import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RouteContext } from './routes/types.js';
import { coding, permissions, controls, response, fixture, git, sessions, fs, path } from './codingRuntime.fixture.js';
const route = await import('./routes/coding.js');
async function request(action: string, body: Record<string, unknown>) {
 let status = 0; let task!: import('./codingAgent.js').CodingTask;
 await route.handle({ req: { method: 'POST' }, res: {}, url: new URL(`/coding/tasks/${action}`, 'http://localhost'),
  readJson: async () => body, sendJson: (_res: unknown, code: number, value: { data: typeof task }) => { status = code; task = value.data; },
 } as unknown as RouteContext);
 if(status>=400)throw new Error('HTTP refusal '+status);
 return { status, task };
}
async function create(projectId: string) {
 assert.equal((await request('create', { projectId, prompt: 'Synthetic integrated negative qualification' })).status, 202);
 const deadline = Date.now() + 10_000;
 while ((await coding.listStatus()).activeTaskId) {
  assert.ok(Date.now() < deadline, 'synthetic operation failed to settle');
  await new Promise(resolve => setTimeout(resolve, 10));
 }
 return (await coding.listStatus()).tasks[0];
}
const addition = (name: string, text: string, mode = '100644') => `diff --git a/${name} b/${name}\nnew file mode ${mode}\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1 @@\n+${text}\n`;

test('Slice4 actual create route rejects invalid binary special outside secret and unsupported TypeScript candidates', async () => {
 const original = response.patch;
 try {
  for (const [kind, patch] of [
   ['invalid', 'not a patch'],
   ['binary', addition('src/new.txt', 'synthetic\u0000binary')],
   ['symlink', addition('src/link.txt', '/synthetic/outside', '120000')],
   ['outside', addition('outside.txt', 'outside approved src')],
   ['secret', addition('src/new.txt', 'AKIA' + 'A'.repeat(16))],
   ['typescript', addition('src/new.ts', 'export const value = 2;')],
  ]) {
   const f = await fixture(); response.patch = patch;
   const task = await create(f.project.id); assert.equal(task.status, 'failed', kind); assert.equal(task.binding, undefined, kind);
   const state = await sessions.validateAgentSessions(f.root); assert.equal(state!.sessions.length, 1, kind);
   const s = state!.sessions[0]; assert.equal(s.calls.length, 1, kind); assert.equal(s.lifecycle, 'failed', kind);
   assert.equal(s.terminalResult, null, kind); assert.equal(s.events.some(e => e.kind === 'COMPLETED'), false, kind);
   assert.equal(controls.providerCalls, 1, kind); assert.equal(controls.worktreeAdds, 1, kind);
   assert.equal(await git(f.repo, 'status', '--porcelain'), '', kind);
   await assert.rejects(request('review', { id: task.id, decision: 'approve', candidateDigest: '0'.repeat(64) }));
   if (kind === 'secret') assert.equal(task.evidence.find(e => e.label === 'Secret scan')?.ok, false);
   if (kind === 'typescript') assert.equal(task.evidence.find(e => e.label === 'TypeScript')?.ok, false);
  }
 } finally { response.patch = original; }
});

test('Slice4 actual route rechecks revoked and narrowed PE after provider without a new candidate effect', async () => {
 for (const loss of ['revoked', 'narrowed'] as const) {
  const f = await fixture(); let frozen: unknown;
  controls.providerHold = async () => {
   frozen = (await sessions.validateAgentSessions(f.root))!.sessions[0].envelope;
   if (loss === 'revoked') await permissions.revokeProject(f.project.id);
   else await permissions.grantProject({ projectId: f.project.id, path: f.repo, allowedRoots: ['src/base.txt'] });
  };
  const task = await create(f.project.id); assert.notEqual(task.status, 'review_ready'); assert.equal(task.binding, undefined);
  const state = await sessions.validateAgentSessions(f.root); assert.equal(state!.sessions.length, 1);
  const s = state!.sessions[0]; assert.deepEqual(s.envelope, frozen); assert.notEqual(s.lifecycle, 'completed'); assert.equal(s.terminalResult, null);
  assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1); assert.equal(controls.patchEffects, 0);
  assert.equal(await git(f.repo, 'status', '--porcelain'), '');
 }
});

test('Slice4 completed Runtime cannot authorize stale digest changed candidate repository base or old approval', async () => {
 for (const change of ['digest', 'candidate', 'repository', 'base', 'approved-candidate'] as const) {
  const f = await fixture(), task = await create(f.project.id); assert.equal(task.status, 'review_ready');
  const runtimeFile = path.join(f.root, 'agent-sessions/store.json'), runtimeBefore = await fs.readFile(runtimeFile, 'utf8');
  if (change === 'approved-candidate') assert.equal((await request('review', { id: task.id, decision: 'approve', candidateDigest: task.binding!.digest })).task.status, 'approved');
  if (change === 'candidate' || change === 'approved-candidate') await fs.writeFile(path.join(task.worktreePath!, 'src/new.js'), 'export const value = 999;\n');
  if (change === 'base') await git(f.repo, 'commit', '--allow-empty', '-m', 'synthetic changed base');
  if (change === 'repository') {
   await fs.rename(path.join(f.repo, '.git'), path.join(f.repo, '.git-original'));
   await fs.cp(path.join(f.repo, '.git-original'), path.join(f.repo, '.git'), { recursive: true });
  }
  const beforeHead = await git(f.repo, 'rev-parse', 'HEAD'), beforeStatus = await git(f.repo, 'status', '--porcelain');
  await assert.rejects(request(change === 'approved-candidate' ? 'merge' : 'review', {
   id: task.id, decision: 'approve', confirm: true, candidateDigest: change === 'digest' ? '0'.repeat(64) : task.binding!.digest,
  }));
  assert.equal(await git(f.repo, 'rev-parse', 'HEAD'), beforeHead); assert.equal(await git(f.repo, 'status', '--porcelain'), beforeStatus);
  await assert.rejects(fs.lstat(path.join(f.repo, 'src/new.js')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(runtimeFile, 'utf8'), runtimeBefore);
  assert.equal(controls.providerCalls, 1); assert.equal(controls.worktreeAdds, 1);
 }
});
