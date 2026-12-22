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
mock.module(new URL('./codingAgent.ts', import.meta.url).href, { namedExports: { ...coding, assertCodingRuntimeLease: () => { } } });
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
async function researchInput(f: Awaited<ReturnType<typeof fixture>>) {
    await fs.mkdir(path.join(f.root, 'conversations'));
    const request = 'Synthetic bounded root';
    await fs.writeFile(path.join(f.root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, access: 'admin', revision: 1, currentId: 'c', savedAt: 1, conversations: [{ id: 'c', title: 'fixture', createdAt: 1, updatedAt: 1, messages: [{ id: 'm', role: 'user', content: request, createdAt: 1 }] }] }));
    const grant: contracts.ResearchGrant = { capability: 'coding.project.text', version: 1, operation: 'read', policyRef: 'coding.project.read', projectId: f.origin.projectId, dataRoot: await rootIdentity(f.root), repository: { path: '/synthetic/repo', dev: 1, ino: 3, gitDev: 1, gitIno: 4 }, projectPath: '/synthetic/repo', roots: ['src'], files: ['src/a.txt'], approvalScope: sha('scope'), grantedAt: 1 };
    return { origin: { access: 'admin' as const, conversationId: 'c', messageId: 'm', sha256: sha(request) }, grant, provider: { provider: 'local-mlx', model: 'synthetic', runtime: 'mlx-lm' } };
}
test('Coding admission is exempt when serialized shared-store bytes refuse a new Research root', async () => {
    const f = await fixture(), input = await researchInput(f);
    await fs.mkdir(path.dirname(f.file));
    const bytes = JSON.stringify({ schemaVersion: 2, revision: 0, sessions: [] }) + ' '.repeat(32 * 1024 * 1024);
    await fs.writeFile(f.file, bytes);
    const owner = await runtime.openResearchAgentSessions(f.root);
    await assert.rejects(owner.admitResearch(input, { check: async () => { }, fence: () => { } }), /ceiling/);
    assert.equal(await fs.readFile(f.file, 'utf8'), bytes);
    await owner.flush();
    const coding = await owner.admitCoding({ origin: f.origin, envelope: f.envelope, provider: null });
    assert.equal(coding.origin.kind, 'coding-task');
    assert.equal((await owner.snapshot())!.sessions.length, 1);
});
test('already admitted Research cancellation settles after concurrent Coding growth exceeds admission ceiling', async () => {
    const f = await fixture(), input = await researchInput(f), owner = await runtime.openResearchAgentSessions(f.root);
    const research = await owner.admitResearch(input, { check: async () => { }, fence: () => { } });
    // Valid frozen subpaths are sufficient for owner-only accounting. The existing
    // Coding adapter suites separately prove the real reservation/PE lease.
    const large = structuredClone(f.envelope);
    large.capabilities[0].roots = Array.from({ length: 8700 }, (_, i) => 'src/' + ('x'.repeat(3900)) + i);
    await owner.admitCoding({ origin: f.origin, envelope: large, provider: null });
    assert.ok((await fs.stat(f.file)).size > 32 * 1024 * 1024);
    await owner.stop({ sessionId: research.id, incarnation: research.incarnation });
    const result = (await owner.snapshot())!.sessions.find(s => s.id === research.id)!;
    assert.equal(result.lifecycle, 'cancelled');
    assert.equal((await owner.snapshot())!.sessions.length, 2);
});
