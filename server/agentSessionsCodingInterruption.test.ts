import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { after, mock, test } from 'node:test';
import * as contracts from './agentSessionContracts.js';
const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-runtime-interruption-home-')));
process.env.HOME = home;
mock.module('node:os', { namedExports: { ...os, homedir: () => home }, defaultExport: { ...os, homedir: () => home } });
const runtime = await import('./agentSessions.js');
const { rootIdentity } = await import('./lifecycleStoreIO.js');
after(async () => { await fs.rm(home, { recursive: true, force: true }); });

// Owner transition fixtures supply trusted admission independently of the
// Coding reservation. The adapter suite exercises the real lease guard.
const coding = await import('./codingAgent.js');
mock.module(new URL('./codingAgent.ts', import.meta.url).href, { namedExports: { ...coding, assertCodingRuntimeLease: () => {} } });

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const taskId = 'task_00000000-0000-4000-8000-000000000001';
const projectId = 'proj_00000000-0000-4000-8000-000000000002';
async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(home, 'zeroos-runtime-coding-')));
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

test('classification refuses current execution and recognizes exact historical session without mutation', async () => {
  const f = await fixture(), owner = await runtime.openCodingAgentSessions(f.root);
  const session = await owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null });
  await owner.startCoding(session.id);
  const before = await fs.readFile(f.file, 'utf8');
  await assert.rejects(owner.classifyCodingInterruption(f.origin), /current|live/i);
  await runtime.closeAgentSessionAdmission(f.root);
  // Simulate persisted active state from a crashed previous incarnation.
  await fs.writeFile(f.file, before);
  const reopened = await runtime.openCodingAgentSessions(f.root);
  assert.deepEqual(await reopened.classifyCodingInterruption(f.origin), {
    kind: 'historical', sessionId: session.id, incarnation: session.incarnation, lifecycle: 'running', grant: f.envelope.capabilities[0],
  });
  assert.equal(await fs.readFile(f.file, 'utf8'), before);
  await assert.rejects(reopened.classifyCodingInterruption({ ...f.origin, submission: { version: 1, sha256: sha('changed') } }), /origin|proof/i);
  await fs.writeFile(f.file, before + ' ');
  await assert.rejects(reopened.classifyCodingInterruption(f.origin), /generation|changed/i);
});

test('classification fails closed with no Runtime proof and with live owned work even after terminal status', async () => {
  const f = await fixture(), owner = await runtime.openCodingAgentSessions(f.root);
  await assert.rejects(owner.classifyCodingInterruption(f.origin), /proof|session/i);
  const session = await owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null });
  let release!: () => void;
  const pending = owner.trackWork(session.id, () => new Promise<void>(resolve => { release = resolve; }));
  await owner.failCoding(session.id);
  await assert.rejects(owner.classifyCodingInterruption(f.origin), /work|live/i);
  release(); await pending;
  assert.deepEqual(await owner.classifyCodingInterruption(f.origin), {
    kind: 'current_terminal', sessionId: session.id, incarnation: session.incarnation, lifecycle: 'failed', grant: f.envelope.capabilities[0],
  });
  owner.markWorkUnconfirmed(session.id);
  await assert.rejects(owner.classifyCodingInterruption(f.origin), /unconfirmed|work/i);
});
