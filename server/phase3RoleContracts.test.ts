import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as c from './agentSessionContracts.js';
import { openResearchAgentSessions, recoverAgentSessions } from './agentSessions.js';
import { rootIdentity } from './lifecycleStoreIO.js';
const provider = { provider: 'local-mlx', model: 'synthetic', runtime: 'mlx-lm' }, lease = { check: async () => {
    }, fence: () => {
    } };
async function fixture() {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'phase3-contracts-')));
    await fs.mkdir(path.join(root, 'conversations'));
    await fs.writeFile(path.join(root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, access: 'admin', revision: 1, savedAt: 1, currentId: 'c', conversations: [{ id: 'c', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages: ['research', 'review', 'security'].map(id => ({ id, role: 'user', content: id, createdAt: 1 })) }] }));
    const owner = await openResearchAgentSessions(root), origin = (id: string) => ({ access: 'admin' as const, conversationId: 'c', messageId: id, sha256: c.researchHash(id) });
    const grant: c.ResearchGrant = { capability: 'coding.project.text', version: 1, operation: 'read', policyRef: 'coding.project.read', projectId: 'proj_00000000-0000-4000-8000-000000000001', dataRoot: await rootIdentity(root), repository: { path: '/synthetic/repo', dev: 1, ino: 2, gitDev: 1, gitIno: 3 }, projectPath: '/synthetic/repo', roots: ['src'], files: ['src/a.txt'], approvalScope: c.researchHash('scope'), grantedAt: 1 };
    const s = await owner.admitResearch({ origin: origin('research'), grant, provider }, lease);
    await owner.startResearch(s.id);
    const callId = `ac_${randomUUID()}`;
    await owner.requestResearchRead(s.id, callId, 'src/a.txt');
    await owner.attemptResearchRead(s.id, callId);
    const snap = await owner.completeResearchRead(s.id, callId, { relativePath: 'src/a.txt', text: 'source', bytes: 6, sha256: c.researchHash('source'), fileIdentity: { dev: 1, ino: 4, size: 6, mtimeMs: 1, ctimeMs: 1 } });
    await owner.recordResearchExchange(s.id, { kind: 'research-exchange', version: 1, id: `rg_${randomUUID()}`, framing: 'zeroos.research.v1', snapshotIds: [snap.id], requestSha256: s.origin.sha256, requestBytesSha256: c.researchHash('wire'), provider, config: { mode: 'chat', temperature: 0.7, maxTokens: 2048 } });
    await owner.recordResearchClaim(s.id, 'claim');
    const research = await owner.completeResearch(s.id);
    return { root, owner, origin, grant, research, input: { origin: origin('review'), target: c.makeReviewTarget(research), envelope: { principal: 'local-owner' as const, approval: 'unenabled' as const, capabilities: [grant] }, provider } };
}
async function review() {
    const f = await fixture();
    const root = await f.owner.admitReviewRoot(f.input, lease);
    await f.owner.startPhase(root.id);
    const child = await f.owner.admitPhaseReviewer(root.id);
    await f.owner.startPhase(child.id);
    return { ...f, rootSession: root, child };
}
async function assessment(f: Awaited<ReturnType<typeof review>>) {
    await f.owner.recordPhaseExchange(f.child.id, { kind: 'reviewer-exchange', version: 1, id: `rg_${randomUUID()}`, framing: 'zeroos.reviewer.v1', snapshotIds: f.input.target.snapshotIds, targetSha256: f.input.target.sha256, requestSha256: f.input.origin.sha256, requestBytesSha256: c.researchHash('review-wire'), provider, config: { mode: 'chat', temperature: 0.7, maxTokens: 2048 } });
    await f.owner.recordPhaseAssessment(f.child.id, { decision: 'supported', interpretation: 'Advisory observation.' });
}
test('fresh review root and isolated empty child complete without modifying Research', async () => {
    const f = await review();
    await assessment(f);
    await f.owner.completePhase(f.child.id);
    await f.owner.completePhase(f.rootSession.id);
    const store = (await f.owner.snapshot())!;
    assert.deepEqual(store.sessions.find(s => s.id === f.research.id), f.research);
    assert.deepEqual(f.rootSession.envelope.capabilities, [f.grant]);
    assert.deepEqual(f.child.envelope.capabilities, []);
    assert.equal(store.sessions.length, 3);
    assert.equal(store.sessions[2].parentId, f.rootSession.id);
    assert.equal((await recoverAgentSessions(f.root)).every(s => !s.runnable && !s.effectiveCapabilities.length), true);
});
test('exactly one child and completed Research cannot parent', async () => {
    const f = await review();
    await assert.rejects(f.owner.admitPhaseReviewer(f.rootSession.id));
    await assert.rejects(f.owner.admitPhaseReviewer(f.research.id));
});
test('review target digest cannot be substituted', async () => {
    const f = await fixture();
    await assert.rejects(f.owner.admitReviewRoot({ ...f.input, target: { ...f.input.target, sha256: '0'.repeat(64) } }, lease));
    assert.equal((await f.owner.snapshot())!.sessions.length, 1);
});
test('review current origin must be fresh canonical Owner message', async () => {
    const f = await fixture();
    await assert.rejects(f.owner.admitReviewRoot({ ...f.input, origin: f.research.origin }, lease));
    await assert.rejects(f.owner.admitReviewRoot({ ...f.input, origin: { ...f.input.origin, sha256: '0'.repeat(64) } }, lease));
});
test('review root cannot complete before child', async () => {
    const f = await review();
    await assert.rejects(f.owner.completePhase(f.rootSession.id));
});
test('root stop propagates child but leaves completed Research unchanged', async () => {
    const f = await review();
    await f.owner.stop({ sessionId: f.rootSession.id, incarnation: f.rootSession.incarnation });
    const store = (await f.owner.snapshot())!;
    assert.deepEqual(store.sessions.find(s => s.id === f.research.id), f.research);
    assert.equal(store.sessions.find(s => s.id === f.child.id)!.lifecycle, 'cancelled');
});
test('child stop leaves root active and Research unchanged', async () => {
    const f = await review();
    await f.owner.stop({ sessionId: f.child.id, incarnation: f.child.incarnation });
    const store = (await f.owner.snapshot())!;
    assert.equal(store.sessions.find(s => s.id === f.rootSession.id)!.lifecycle, 'running');
    assert.deepEqual(store.sessions.find(s => s.id === f.research.id), f.research);
});
test('unknown provider settlement prevents successful child or root completion', async () => {
    const f = await review();
    await assessment(f);
    f.owner.markWorkUnconfirmed(f.child.id);
    await assert.rejects(f.owner.completePhase(f.child.id), /unsettled/);
    await assert.rejects(f.owner.completePhase(f.rootSession.id));
});
test('current publication authority loss refuses result without corrupting owner', async () => {
    const f = await fixture();
    let revoked = false;
    const root = await f.owner.admitReviewRoot(f.input, { check: async () => {
            if (revoked)
                throw new Error('revoked');
        }, fence: () => {
            if (revoked)
                throw new Error('revoked');
        } });
    await f.owner.startPhase(root.id);
    const child = await f.owner.admitPhaseReviewer(root.id);
    await f.owner.startPhase(child.id);
    revoked = true;
    await assert.rejects(f.owner.recordPhaseExchange(child.id, { kind: 'reviewer-exchange', version: 1, id: `rg_${randomUUID()}`, framing: 'zeroos.reviewer.v1', snapshotIds: f.input.target.snapshotIds, targetSha256: f.input.target.sha256, requestSha256: f.input.origin.sha256, requestBytesSha256: c.researchHash('wire'), provider, config: { mode: 'chat', temperature: 0.7, maxTokens: 2048 } }));
    await f.owner.stop({ sessionId: root.id, incarnation: root.incarnation });
    await f.owner.flush();
});
for (const kind of ['unknown-role', 'unknown-version', 'extra-field', 'executable-envelope', 'wrong-parent', 'source-copy', 'extra-child', 'wrong-target', 'forged-model', 'oversize'] as const)
    test(`closed Phase3 parser refuses ${kind}`, async () => {
        const f = await review(), store = structuredClone((await f.owner.snapshot())!);
        const root = store.sessions[1] as c.PhaseSession, child = store.sessions[2] as c.PhaseSession;
        if (kind === 'unknown-role')
            (root.roleContract as {
                kind: string;
            }).kind = 'other';
        if (kind === 'unknown-version')
            (root.roleContract as {
                version: number;
            }).version = 2;
        if (kind === 'extra-field')
            Object.assign(root, { executable: true });
        if (kind === 'executable-envelope')
            Object.assign(root.envelope, { capabilities: [] });
        if (kind === 'wrong-parent')
            child.parentId = f.research.id;
        if (kind === 'source-copy')
            Object.assign(root.target!, { text: 'source' });
        if (kind === 'extra-child' && store.schemaVersion === 2)
            store.sessions.push({ ...child, id: `as_${randomUUID()}` });
        if (kind === 'wrong-target')
            root.target!.sha256 = '0'.repeat(64);
        if (kind === 'forged-model')
            root.exchange = { kind: 'reviewer-exchange', version: 1, id: `rg_${randomUUID()}`, framing: 'zeroos.reviewer.v1', snapshotIds: [], targetSha256: '0'.repeat(64), requestSha256: '0'.repeat(64), requestBytesSha256: '0'.repeat(64), provider, config: { mode: 'chat', temperature: 0.7, maxTokens: 2048 } };
        if (kind === 'oversize')
            Object.assign(root.target!, { text: 'x'.repeat(1024 * 1024) });
        assert.throws(() => c.parseAgentSessionStore(store));
    });
async function extraOrigin(f: Awaited<ReturnType<typeof fixture>>, name: string) {
    const file = path.join(f.root, 'conversations/admin.json'), workspace = JSON.parse(await fs.readFile(file, 'utf8'));
    workspace.conversations[0].messages.push({ id: name, role: 'user', content: name, createdAt: 1 });
    workspace.revision++;
    await fs.writeFile(file, JSON.stringify(workspace));
    return f.origin(name);
}
function snapshotGrant(f: Awaited<ReturnType<typeof fixture>>): c.SnapshotGrant {
    return { capability: 'coding.candidate.snapshot', operation: 'read', version: 1, policyRef: 'coding.candidate.inspect', scope: { dataRoot: f.grant.dataRoot, taskId: 'task_00000000-0000-4000-8000-000000000002', projectId: f.grant.projectId, submission: { version: 1, sha256: c.researchHash('submission') }, bindingDigest: c.researchHash('binding'), contentDigest: c.researchHash('[]'), repository: { path: '/synthetic/repo', device: 1, inode: 2, commonPath: '/synthetic/repo/.git', commonDevice: 1, commonInode: 3 }, projectPath: '/synthetic/repo', roots: ['src'], baseCommit: 'a'.repeat(40), worktreePath: '/synthetic/.zeroos/coding-worktrees/task_00000000-0000-4000-8000-000000000002', approvalScope: f.grant.approvalScope, grantedAt: 1 } };
}
test('shared derived admission reserves review pair 2MiB and Security/Research 1MiB each without reserving child twice', async () => {
    const f = await fixture();
    const roots: c.PhaseSession[] = [];
    for (let i = 0; i < 10; i++) {
        const root = await f.owner.admitReviewRoot({ ...f.input, origin: await extraOrigin(f, `r${i}`) }, lease);
        roots.push(root);
        await f.owner.startPhase(root.id);
        await f.owner.admitPhaseReviewer(root.id);
    }
    for (let i = 0; i < 5; i++)
        await f.owner.admitSecurity({ origin: await extraOrigin(f, `s${i}`), grant: snapshotGrant(f) }, lease);
    for (let i = 0; i < 6; i++)
        await f.owner.admitResearch({ origin: await extraOrigin(f, `x${i}`), grant: f.grant, provider }, lease);
    const before = await fs.readFile(path.join(f.root, 'agent-sessions/store.json'));
    await assert.rejects(f.owner.admitSecurity({ origin: await extraOrigin(f, 'overflow'), grant: snapshotGrant(f) }, lease), /ceiling/);
    assert.deepEqual(await fs.readFile(path.join(f.root, 'agent-sessions/store.json')), before);
    await f.owner.stop({ sessionId: roots[0].id, incarnation: roots[0].incarnation });
    const admitted = await f.owner.admitSecurity({ origin: f.origin('overflow'), grant: snapshotGrant(f) }, lease);
    assert.equal(admitted.roleContract.kind, 'security');
});
test('inert Reviewer recovery distinguishes unattempted, returned and UNKNOWN generation', async () => {
    const f = await review();
    let recovery = await recoverAgentSessions(f.root);
    assert.equal(recovery.find(s => s.sessionId === f.child.id)?.generationOutcome, 'not_attempted');
    await f.owner.recordPhaseExchange(f.child.id, { kind: 'reviewer-exchange', version: 1, id: `rg_${randomUUID()}`, framing: 'zeroos.reviewer.v1', snapshotIds: f.input.target.snapshotIds, targetSha256: f.input.target.sha256, requestSha256: f.input.origin.sha256, requestBytesSha256: c.researchHash('wire'), provider, config: { mode: 'chat', temperature: 0.7, maxTokens: 2048 } });
    recovery = await recoverAgentSessions(f.root);
    assert.equal(recovery.find(s => s.sessionId === f.child.id)?.generationOutcome, 'unknown');
    assert.equal(recovery.find(s => s.sessionId === f.child.id)?.runnable, false);
    await f.owner.recordPhaseAssessment(f.child.id, { decision: 'concern', interpretation: 'Advisory.' });
    assert.equal((await recoverAgentSessions(f.root)).find(s => s.sessionId === f.child.id)?.generationOutcome, 'returned');
});
// Owner accounting uses an inert trusted Coding lease; real Coding lease integration
// remains covered by the existing adapter suites.
const codingModule = await import('./codingAgent.js');
mock.module(new URL('./codingAgent.ts', import.meta.url).href, { namedExports: { ...codingModule, assertCodingRuntimeLease: () => {
        } } });
test('admitted review cancellation and Security completion settle after Coding growth; new roots refuse but Coding remains exempt', async () => {
    const f = await review();
    const candidate = { fingerprint: 'a'.repeat(64), entries: [{ path: 'src/a.txt', before: null, after: { mode: '100644' as const, text: 'safe\n' } }], review: 'diff --git a/src/a.txt b/src/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/a.txt\n@@ -0,0 +1,1 @@\n+safe\n' };
    const grant = snapshotGrant(f);
    grant.scope.contentDigest = c.researchHash(JSON.stringify(candidate.entries));
    const security = await f.owner.admitSecurity({ origin: f.origin('security'), grant }, lease);
    await f.owner.startPhase(security.id);
    const callId = `ac_${randomUUID()}`;
    await f.owner.requestSecurityRead(security.id, callId);
    await f.owner.attemptSecurityRead(security.id, callId);
    await f.owner.completeSecurityRead(security.id, callId, candidate);
    await f.owner.recordSecurityFindings(security.id, { checkSetVersion: 1, coverage: { entries: 1, images: 1 }, findings: [] });
    const scope = snapshotGrant(f).scope;
    const tasks: Record<string, unknown>[] = [];
    await fs.mkdir(path.join(f.root, 'coding'));
    async function codingAdmission(large: boolean) {
        const taskId = `task_${randomUUID()}`, prompt = 'Synthetic coding accounting', targetPaths = ['src/a.txt'];
        tasks.push({ id: taskId, projectId: scope.projectId, prompt, targetPaths, status: 'queued', createdAt: 123, updatedAt: 123, evidence: [] });
        await fs.writeFile(path.join(f.root, 'coding/store.json'), JSON.stringify({ schemaVersion: 1, savedAt: 1, projects: [{ id: scope.projectId, name: 'Synthetic', path: scope.projectPath, realPath: scope.repository.path, allowedRoots: ['src'], registeredAt: 1, baseBranch: 'main' }], tasks }));
        const submission = { version: 1 as const, sha256: c.researchHash(JSON.stringify(['coding-submission', 1, taskId, scope.projectId, 123, prompt, targetPaths])) };
        const grant: c.CodingCandidateGrant = { capability: 'coding.task.candidate', operation: 'generate', version: 1, policyRef: 'coding.task.create', taskId, projectId: scope.projectId, submission, repository: scope.repository, projectPath: scope.projectPath, roots: large ? Array.from({ length: 8700 }, (_, i) => 'src/' + 'x'.repeat(3900) + i) : ['src'], worktreePath: '/synthetic/.zeroos/coding-worktrees/' + taskId, approvalScope: scope.approvalScope, grantedAt: scope.grantedAt };
        return f.owner.admitCoding({ origin: { kind: 'coding-task', version: 1, taskId, projectId: scope.projectId, submission, dataRoot: scope.dataRoot }, envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [grant] }, provider: null });
    }
    await codingAdmission(true);
    assert.ok((await fs.stat(path.join(f.root, 'agent-sessions/store.json'))).size > 32 * 1024 * 1024);
    await assert.rejects(f.owner.admitSecurity({ origin: await extraOrigin(f, 'overflow-after-growth'), grant: snapshotGrant(f) }, lease), /ceiling/);
    assert.equal((await codingAdmission(false)).origin.kind, 'coding-task');
    assert.equal((await f.owner.completePhase(security.id)).lifecycle, 'completed');
    assert.equal((await f.owner.stop({ sessionId: f.rootSession.id, incarnation: f.rootSession.incarnation })).lifecycle, 'cancelled');
    assert.deepEqual((await f.owner.snapshot())!.sessions.find(s => s.id === f.research.id), f.research);
});
for (const mutation of ['line', 'detail', 'rule', 'order', 'executor'] as const)
    test(`Security closed evidence rejects forged ${mutation} without rescanning`, async () => {
        const f = await fixture(), candidate = { fingerprint: 'a'.repeat(64), entries: [{ path: 'src/a.txt', before: null, after: { mode: '100644' as const, text: 'safe\nsafe\n' } }], review: 'diff --git a/src/a.txt b/src/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/a.txt\n@@ -0,0 +1,2 @@\n+safe\n+safe\n' }, grant = snapshotGrant(f);
        grant.scope.contentDigest = c.researchHash(JSON.stringify(candidate.entries));
        const security = await f.owner.admitSecurity({ origin: f.origin('security'), grant }, lease);
        await f.owner.startPhase(security.id);
        const callId = `ac_${randomUUID()}`;
        await f.owner.requestSecurityRead(security.id, callId);
        await f.owner.attemptSecurityRead(security.id, callId);
        await f.owner.completeSecurityRead(security.id, callId, candidate);
        // Parser validates inert contract shape/location/order, never reruns the checks.
        await f.owner.recordSecurityFindings(security.id, { checkSetVersion: 1, coverage: { entries: 1, images: 1 }, findings: [1, 2].map(line => ({ ruleId: 'aws-access-key' as const, path: 'src/a.txt', side: 'after' as const, line, severity: 'warning' as const, detail: 'AWS access-key-shaped text present.' })) });
        const store = (await f.owner.snapshot())!, s = store.sessions.find(s => s.id === security.id) as c.PhaseSession;
        if (mutation === 'line')
            s.findings!.findings[0].line = 500;
        if (mutation === 'detail')
            s.findings!.findings[0].detail = 'raw secret copy';
        if (mutation === 'rule')
            (s.findings!.findings[0] as {
                ruleId: string;
            }).ruleId = 'custom-executable-rule';
        if (mutation === 'order')
            s.findings!.findings.reverse();
        if (mutation === 'executor') {
            s.calls[0].executor!.executorId = 'shell';
            s.events.find(e => e.kind === 'ATTEMPTED')!.executor!.executorId = 'shell';
        }
        s.findings!.sha256 = c.researchHash(JSON.stringify([1, s.findings!.coverage, s.findings!.findings]));
        assert.throws(() => c.parseAgentSessionStore(store));
    });
