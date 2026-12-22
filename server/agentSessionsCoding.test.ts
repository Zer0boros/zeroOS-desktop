import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mock, test } from 'node:test';
import * as runtime from './agentSessions.js';
import * as contracts from './agentSessionContracts.js';
import { durableWrite, rootIdentity } from './lifecycleStoreIO.js';

// Owner transition fixtures supply trusted admission independently of the
// Coding reservation. The adapter suite exercises the real lease guard.
const coding = await import('./codingAgent.js');
mock.module(new URL('./codingAgent.ts', import.meta.url).href, { namedExports: { ...coding, assertCodingRuntimeLease: () => {} } });

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const taskId = 'task_00000000-0000-4000-8000-000000000001';
const projectId = 'proj_00000000-0000-4000-8000-000000000002';
async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-runtime-coding-')));
  const task = { id: taskId, projectId, prompt: 'Synthetic source', targetPaths: ['src/a.js'], createdAt: 123, updatedAt: 123, status: 'queued', evidence: [] };
  const submission = { version: 1 as const, sha256: sha(JSON.stringify(['coding-submission', 1, taskId, projectId, 123, 'Synthetic source', ['src/a.js']])) };
  const origin: contracts.CodingTaskOrigin = { kind: 'coding-task', version: 1, taskId, projectId, submission, dataRoot: await rootIdentity(root) };
  const grant: contracts.CodingCandidateGrant = { capability: 'coding.task.candidate', operation: 'generate', version: 1, taskId, projectId, submission,
    repository: { path: '/synthetic/repo', device: 1, inode: 3, commonPath: '/synthetic/repo/.git', commonDevice: 1, commonInode: 4 },
    projectPath: '/synthetic/repo/src', roots: ['src'], approvalScope: sha('scope'), grantedAt: 5, policyRef: 'coding.task.create', worktreePath: '/synthetic/.zeroos/coding-worktrees/' + taskId };
  const envelope: contracts.CodingEnvelope = { principal: 'local-owner', approval: 'unenabled', capabilities: [grant] };
  const store = { schemaVersion: 1, savedAt: 1, projects: [{ id: projectId, name: 'Synthetic', path: '/synthetic/repo/src', realPath: '/synthetic/repo', allowedRoots: ['src'], registeredAt: 1, baseBranch: 'main' }], tasks: [task] };
  await fs.mkdir(path.join(root, 'coding'));
  await fs.writeFile(path.join(root, 'coding/store.json'), JSON.stringify(store));
  const request = { callId: `ac_${randomUUID()}`, capability: 'coding.task.candidate' as const, version: 1 as const, operation: 'generate' as const, taskId, projectId, submission };
  return { root, origin, envelope, request, store, file: path.join(root, runtime.agentSessionFile) };
}

test('fixed Coding request accepts only server identity and hashes exact versioned fields', () => {
  assert.equal(typeof contracts.parseCodingCallRequest, 'function');
  const request = { callId: 'ac_00000000-0000-4000-8000-000000000003', capability: 'coding.task.candidate', version: 1, operation: 'generate', taskId, projectId, submission: { version: 1, sha256: 'a'.repeat(64) } };
  assert.deepEqual(contracts.parseCodingCallRequest(request), request);
  assert.equal(contracts.codingCallTargetDigest(request as contracts.CodingCallRequest), sha(JSON.stringify(['coding-candidate-request', 1, request.callId, 'coding.task.candidate', 1, 'generate', taskId, projectId, 1, 'a'.repeat(64)])));
  for (const extra of ['executor', 'callback', 'path', 'command', 'permission', 'targetDigest']) assert.throws(() => contracts.parseCodingCallRequest({ ...request, [extra]: 'forbidden' }));
  for (const edit of [{ callId: 'caller' }, { capability: 'shell' }, { version: 2 }, { operation: 'merge' }, { submission: { version: 2, sha256: 'a'.repeat(64) } }]) assert.throws(() => contracts.parseCodingCallRequest({ ...request, ...edit }));
});

test('Coding opening shares absence owner and admission creates only v2 without generic execution', async () => {
  assert.equal(typeof runtime.openCodingAgentSessions, 'function');
  const f = await fixture(), legacy = await runtime.openAgentSessions(f.root), owner = await runtime.openCodingAgentSessions(f.root);
  assert.equal(owner, legacy);
  assert.equal(await runtime.validateAgentSessions(f.root), null);
  await assert.rejects(fs.stat(path.dirname(f.file)), /ENOENT/);
  const s = await owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null });
  assert.equal((await owner.snapshot())?.schemaVersion, 2);
  await assert.rejects(runtime.openAgentSessions(f.root), /v2.*unenabled/);
  await assert.rejects(owner.start(s.id), /Coding|v2/);
  await assert.rejects(owner.requestCall(s.id, { capability: 'coding.task.candidate', operation: 'generate', targetDigest: sha('caller'), grantIndex: 0 }), /Coding|v2/);
  await owner.startCoding(s.id);
  const call = await owner.requestCodingCall(s.id, f.request);
  assert.equal(call.id, f.request.callId);
  assert.equal(call.grantIndex, 0);
  await owner.attemptCodingCall(s.id, call.id);
  assert.equal((await owner.requireCodingRunnable(s.id)).id, s.id);
  assert.deepEqual((await owner.snapshot())!.sessions[0].calls[0].executor, { executorId: 'coding.task.candidate/generate', buildId: 'v1' });
  await assert.rejects(owner.attemptCall(s.id, call.id, { executorId: 'caller', buildId: null }), /Coding|v2/);
  await assert.rejects(owner.requestCodingCall(s.id, { ...f.request, callId: `ac_${randomUUID()}` }), /one|already/);
  await assert.rejects(owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null }), /already/);
});

test('v1 Coding refusal and invalid frozen maximum preserve exact store or absence', async () => {
  assert.equal(typeof runtime.openCodingAgentSessions, 'function');
  const f = await fixture(); await fs.mkdir(path.dirname(f.file));
  const bytes = JSON.stringify({ schemaVersion: 1, revision: 0, sessions: [] }); await fs.writeFile(f.file, bytes);
  const owner = await runtime.openCodingAgentSessions(f.root);
  await assert.rejects(owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null }), /v1/);
  assert.equal(await fs.readFile(f.file, 'utf8'), bytes);
  const fresh = await fixture(), empty = await runtime.openCodingAgentSessions(fresh.root);
  await assert.rejects(empty.admitCoding({ origin: fresh.origin, envelope: { ...fresh.envelope, capabilities: [] }, provider: null }));
  await assert.rejects(fs.stat(path.dirname(fresh.file)), /ENOENT/);
});

test('Coding request identity mismatch is rejected without durable evidence', async () => {
  assert.equal(typeof runtime.openCodingAgentSessions, 'function');
  const f = await fixture(), owner = await runtime.openCodingAgentSessions(f.root);
  const s = await owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null }); await owner.startCoding(s.id);
  const before = await fs.readFile(f.file, 'utf8');
  await assert.rejects(owner.requestCodingCall(s.id, { ...f.request, submission: { version: 1, sha256: sha('other') } }), /mismatch/);
  assert.equal(await fs.readFile(f.file, 'utf8'), before);
});

test('Coding cancellation after validation await prevents actual attempted write admission', async (t) => {
  assert.equal(typeof runtime.openCodingAgentSessions, 'function');
  const f = await fixture(), owner = await runtime.openCodingAgentSessions(f.root);
  const s = await owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null }); await owner.startCoding(s.id);
  const c = await owner.requestCodingCall(s.id, f.request);
  let entered!: () => void, release!: () => void, pause = true;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const resumed = new Promise<void>(resolve => { release = resolve; });
  const read = fs.readFile.bind(fs);
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
    const value = await read(...args);
    if (pause && String(args[0]) === f.file) { pause = false; entered(); await resumed; }
    return value;
  });
  const attempted = owner.attemptCodingCall(s.id, c.id); await waiting;
  const cancelled = owner.cancel(s.id); release();
  await assert.rejects(attempted, /cancel|fenc/i); await cancelled;
  assert.equal((await owner.snapshot())!.sessions[0].calls[0].outcome, 'not_attempted');
  assert.equal((await owner.snapshot())!.sessions[0].lifecycle, 'cancelling');
  await owner.settleCancellation(s.id);
});

test('Coding close shares drain and new owner cannot resume historical sessions', async () => {
  assert.equal(typeof runtime.openCodingAgentSessions, 'function');
  const f = await fixture(), owner = await runtime.openCodingAgentSessions(f.root);
  const s = await owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null }); await owner.startCoding(s.id);
  const c = await owner.requestCodingCall(s.id, f.request); await owner.attemptCodingCall(s.id, c.id);
  await runtime.closeAgentSessionAdmission(f.root);
  const reopened = await runtime.openCodingAgentSessions(f.root); assert.notEqual(reopened, owner);
  assert.equal((await reopened.snapshot())!.sessions[0].calls[0].outcome, 'unknown');
  await assert.rejects(reopened.requireCodingRunnable(s.id), /historical/);
  await assert.rejects(reopened.startCoding(s.id), /historical/);
  await assert.rejects(reopened.trackWork(s.id, async () => assert.fail('historical dispatch')), /historical/);
  const before = await fs.readFile(f.file, 'utf8'); await runtime.recoverAgentSessions(f.root);
  assert.equal(await fs.readFile(f.file, 'utf8'), before);
});

test('Coding required-write failure latches shared owner and cannot acknowledge attempted effect', async () => {
  assert.equal(typeof runtime.openCodingAgentSessions, 'function');
  const f = await fixture(); let fail = false;
  const owner = await runtime.openCodingAgentSessions(f.root, { write: async (...args) => { if (fail) throw new Error('synthetic required write failure'); await durableWrite(...args); } });
  const s = await owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null }); await owner.startCoding(s.id);
  const c = await owner.requestCodingCall(s.id, f.request); const before = await fs.readFile(f.file, 'utf8'); fail = true;
  await assert.rejects(owner.attemptCodingCall(s.id, c.id), /required write failure/);
  assert.equal(await fs.readFile(f.file, 'utf8'), before); await assert.rejects(owner.flush(), /unavailable/);
  assert.equal(await runtime.openCodingAgentSessions(f.root), owner);
});
