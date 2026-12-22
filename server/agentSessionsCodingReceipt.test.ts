import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import test, { mock } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import * as runtime from './agentSessions.js';
import * as contracts from './agentSessionContracts.js';
import { durableWrite, rootIdentity } from './lifecycleStoreIO.js';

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

// Isolate Runtime's Coding-owned receipt boundary. Real root/store IO and real
// Runtime persistence remain exercised; full candidate validation is adapter-owned.
const coding = await import('./codingAgent.js');
let receiptValidations = 0;
mock.module(new URL('./codingAgent.ts', import.meta.url).href, { namedExports: {
  ...coding, assertCodingRuntimeLease: () => {},
  verifyCodingRuntimeReceipt: async (root: string, receipt: contracts.CodingCandidateResult) => {
    receiptValidations++;
    const canonical = JSON.parse(await fs.readFile(path.join(root, 'coding/receipt-synthetic.json'), 'utf8'));
    if (!isDeepStrictEqual(canonical, receipt)) throw new Error('synthetic canonical receipt changed');
  },
} });
async function attempted(storage: Parameters<typeof runtime.openCodingAgentSessions>[1] = {}) {
  const f = await fixture(), owner = await runtime.openCodingAgentSessions(f.root, storage);
  const s = await owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null });
  await owner.startCoding(s.id); const c = await owner.requestCodingCall(s.id, f.request); await owner.attemptCodingCall(s.id, c.id);
  const receipt: contracts.CodingCandidateResult = { kind: 'coding-candidate', version: 1, taskId, projectId, submission: f.origin.submission, candidateBindingDigest: sha('bound candidate'), evidenceDigest: sha('passing evidence') };
  await fs.writeFile(path.join(f.root, 'coding/receipt-synthetic.json'), JSON.stringify(receipt));
  return { ...f, owner, s, c, receipt };
}
test('Runtime validates canonical receipt separately and requires matching completed call for session success', async () => {
  const f = await attempted();
  await assert.rejects(f.owner.completeCoding(f.s.id, f.receipt), /matching/);
  await f.owner.completeCodingCall(f.s.id, f.c.id, f.receipt);
  assert.equal((await f.owner.snapshot())!.sessions[0].lifecycle, 'running');
  let release!: () => void;
  const work = f.owner.trackWork(f.s.id, () => new Promise<void>(resolve => { release = resolve; }));
  await new Promise<void>(resolve => setImmediate(resolve));
  await assert.rejects(f.owner.completeCoding(f.s.id, f.receipt), /settled/);
  release(); await work;
  await f.owner.completeCoding(f.s.id, f.receipt);
  const saved = (await f.owner.snapshot())!.sessions[0];
  assert.equal(saved.lifecycle, 'completed'); assert.deepEqual(saved.terminalResult, f.receipt);
});
test('invalid canonical receipt refuses success but permits observed failure settlement', async () => {
  const f = await attempted(), before = await fs.readFile(f.file, 'utf8');
  await fs.writeFile(path.join(f.root, 'coding/receipt-synthetic.json'), JSON.stringify({ ...f.receipt, evidenceDigest: sha('changed') }));
  await assert.rejects(f.owner.completeCodingCall(f.s.id, f.c.id, f.receipt), /receipt/);
  assert.equal(await fs.readFile(f.file, 'utf8'), before);
  await f.owner.failCodingCall(f.s.id, f.c.id, 'invalid_result'); await f.owner.failCoding(f.s.id, 'invalid_result');
  assert.equal((await f.owner.snapshot())!.sessions[0].lifecycle, 'failed');
});
test('cancel during fresh receipt validation prevents durable Runtime success and keeps candidate evidence', async (t) => {
  const f = await attempted(), receiptFile = path.join(f.root, 'coding/receipt-synthetic.json');
  let entered!: () => void, release!: () => void, pause = true;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const resumed = new Promise<void>(resolve => { release = resolve; });
  const read = fs.readFile.bind(fs);
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
    const bytes = await read(...args);
    if (pause && String(args[0]) === receiptFile) { pause = false; entered(); await resumed; }
    return bytes;
  });
  const completing = f.owner.completeCodingCall(f.s.id, f.c.id, f.receipt); await waiting;
  const stopped = f.owner.stop({ sessionId: f.s.id, incarnation: f.s.incarnation }); release();
  await assert.rejects(completing, /cancel|fenc/i); await stopped;
  const saved = (await f.owner.snapshot())!.sessions[0];
  assert.equal(saved.lifecycle, 'cancelled'); assert.equal(saved.calls[0].outcome, 'unknown'); assert.equal(saved.terminalResult, null);
  assert.equal(saved.events.some(e => e.kind === 'COMPLETED'), false);
  assert.deepEqual(JSON.parse(await fs.readFile(receiptFile, 'utf8')), f.receipt);
});
test('receipt write admitted before cancellation remains observed call evidence and Stop drains it', async () => {
  let pause = true, entered!: () => void, release!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const resumed = new Promise<void>(resolve => { release = resolve; });
  const f = await attempted({ write: async (...args) => {
    const store = JSON.parse(args[2]);
    if (pause && store.sessions[0].events.at(-1).kind === 'COMPLETED') { pause = false; entered(); await resumed; }
    await durableWrite(...args);
  } });
  const completing = f.owner.completeCodingCall(f.s.id, f.c.id, f.receipt); await waiting;
  let settled = false; const stopped = f.owner.stop({ sessionId: f.s.id, incarnation: f.s.incarnation }).then(value => { settled = true; return value; });
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(settled, false);
  release(); await completing; await stopped;
  const saved = (await f.owner.snapshot())!.sessions[0];
  assert.equal(saved.lifecycle, 'cancelled'); assert.equal(saved.calls[0].outcome, 'completed'); assert.equal(saved.terminalResult, null);
});
test('unconfirmed execution blocks terminal success and clean close', async () => {
  const f = await attempted(); await f.owner.completeCodingCall(f.s.id, f.c.id, f.receipt);
  f.owner.markWorkUnconfirmed(f.s.id);
  await assert.rejects(f.owner.completeCoding(f.s.id, f.receipt), /settled/);
  await assert.rejects(f.owner.close(), /unconfirmed/);
  await assert.rejects(f.owner.flush(), /unavailable/);
});
test('session receipt admission rechecks tracked work after asynchronous validation', async (t) => {
  const f = await attempted(); await f.owner.completeCodingCall(f.s.id, f.c.id, f.receipt);
  const before = await fs.readFile(f.file, 'utf8'), receiptFile = f.file;
  let entered!: () => void, release!: () => void, finish!: () => void, pause = true;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const resumed = new Promise<void>(resolve => { release = resolve; });
  const read = fs.readFile.bind(fs);
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
    const bytes = await read(...args);
    if (pause && String(args[0]) === receiptFile) { pause = false; entered(); await resumed; }
    return bytes;
  });
  const completing = f.owner.completeCoding(f.s.id, f.receipt); await waiting;
  const work = f.owner.trackWork(f.s.id, () => new Promise<void>(resolve => { finish = resolve; }));
  await new Promise<void>(resolve => setImmediate(resolve)); release();
  await assert.rejects(completing, /settled/); assert.equal(await fs.readFile(f.file, 'utf8'), before);
  finish(); await work; await f.owner.completeCoding(f.s.id, f.receipt);
});

test('session disposition does not launch fresh candidate verification after tracked receipt release', async () => {
 const f = await attempted();const before=receiptValidations;
 await f.owner.trackWork(f.s.id,()=>f.owner.completeCodingCall(f.s.id,f.c.id,f.receipt));
 assert.equal(receiptValidations,before+1);await f.owner.completeCoding(f.s.id,f.receipt);assert.equal(receiptValidations,before+1);
});
