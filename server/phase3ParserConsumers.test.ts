import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mock, test } from 'node:test';
import { coding, controls, fixture, sessions, supervisor, config, home, fs, path } from './codingRuntimeLifecycle.fixture.js';
import * as contracts from './agentSessionContracts.js';
// Fixture captures HOME before the actual consumer graph is loaded.
assert.equal(config.configFilePath(), path.join(home, '.zeroos/config.json'));
const executionAttempts: string[] = [];
const forbidden = (name: string) => async () => { executionAttempts.push(name); throw new Error(`Parser consumer attempted ${name}`); };
mock.module(new URL('./codingAgent.ts', import.meta.url).href, { namedExports: { ...coding, readResearchText: forbidden('Research source read'), readCandidateInspection: forbidden('candidate reader') } });
for (const [name, exports] of [['researchRuntime', ['runResearch']], ['agentReviewer', ['runReviewer', 'runResearchReview']], ['securityRuntime', ['runSecurity']]] as const) {
    const actual = await import(`./${name}.js`);
    mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports: { ...actual, ...Object.fromEntries(exports.map(key => [key, forbidden(key)])) } });
}
const { validateLifecycleIntegrity } = await import('./lifecycleIntegrity.js');
const { inventory, validateDestination } = await import('./relocationValidation.js');
const { qualifyRestoredRoot } = await import('./restoreQualification.js');
const { createBackupService } = await import('./backup.js');
const { captureDataRoot } = await import('./backupCapture.js');
const { OrdinaryOperations } = await import('./ordinaryOperations.js');
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
const provider = { provider: 'local-mlx', model: 'synthetic', runtime: 'mlx-lm' };
const projectId = id('proj'), taskId = id('task');
const sourceScope: contracts.ResearchGrant = { capability: 'coding.project.text', version: 1, operation: 'read', policyRef: 'coding.project.read', projectId,
    dataRoot: { path: '/synthetic/ZeroOS', dev: 1, ino: 2 }, repository: { path: '/synthetic/repo', dev: 1, ino: 3, gitDev: 1, gitIno: 4 },
    projectPath: '/synthetic/repo', roots: ['src'], files: ['src/a.txt'], approvalScope: sha('scope'), grantedAt: 1 };
function ordinary(): contracts.AgentSession {
    const origin = { access: 'admin' as const, conversationId: id('conversation'), messageId: id('message'), sha256: sha('Synthetic request reference only') };
    return { id: id('as'), origin, parentId: null, provider: null, incarnation: id('ai'), lifecycle: 'admitted',
        envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [] }, calls: [], cancelFence: false,
        revision: 1, createdAt: 1, updatedAt: 1, terminalResult: null,
        events: [{ id: id('ae'), order: 1, kind: 'ENVELOPE_ADMITTED', reason: 'record_admitted', at: 1, callId: null, result: null, executor: null }] };
}
function append(session: contracts.AgentSession | contracts.ResearchSession | contracts.PhaseSession, kind: contracts.EventKind, fields: Partial<contracts.AgentEvent> = {}) {
    const event: contracts.AgentEvent = { id: id('ae'), order: session.events.length + 1, kind, reason: contracts.eventReason(kind), at: session.events.length + 1, callId: null, result: null, executor: null, ...fields };
    session.events.push(event); session.revision = session.events.length; session.updatedAt = event.at;
    if (kind === 'RUNNING') session.lifecycle = 'running';
    if (kind === 'SESSION_COMPLETED') { session.lifecycle = 'completed'; session.terminalResult = event.result as never; }
    return event;
}
function research(): contracts.ResearchSession {
    const s: contracts.ResearchSession = { ...ordinary(), provider, roleContract: { kind: 'research', version: 1 },
        envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [sourceScope] }, snapshots: [], exchange: null, claim: null, terminalResult: null };
    append(s, 'RUNNING');
    const callId = id('ac'), snapshotId = id('rs'), executor = { executorId: 'coding.project.text/read', buildId: 'v1' };
    const receipt: contracts.ResearchReadReceipt = { kind: 'research-read', version: 1, snapshotId };
    s.calls.push({ id: callId, capability: 'coding.project.text', operation: 'read', targetDigest: sha(JSON.stringify([projectId, 'src/a.txt'])), grantIndex: 0, outcome: 'completed', result: receipt, executor });
    append(s, 'REQUESTED', { callId }); append(s, 'ATTEMPTED', { callId, executor });
    const event = append(s, 'COMPLETED', { callId, result: receipt }), text = 'Synthetic immutable source\n';
    s.snapshots.push({ kind: 'research-source', version: 1, id: snapshotId, sessionId: s.id, incarnation: s.incarnation, callId, eventId: event.id, projectId,
        relativePath: 'src/a.txt', fullFile: true, bytes: Buffer.byteLength(text), sha256: sha(text), text,
        fileIdentity: { dev: 1, ino: 5, size: Buffer.byteLength(text), mtimeMs: 1, ctimeMs: 1 } });
    s.exchange = { kind: 'research-exchange', version: 1, id: id('rg'), framing: 'zeroos.research.v1', snapshotIds: [snapshotId], requestSha256: s.origin.sha256,
        requestBytesSha256: sha('Synthetic model request'), provider, config: { mode: 'chat', temperature: 0.7, maxTokens: 2048 } };
    append(s, 'MODEL_REQUESTED');
    s.claim = { kind: 'research-claim', version: 1, id: id('rc'), generationId: s.exchange.id, snapshotIds: [snapshotId], text: 'Synthetic claim', sha256: sha('Synthetic claim') };
    append(s, 'MODEL_RETURNED'); append(s, 'SESSION_COMPLETED', { result: { kind: 'research-result', version: 1, claimId: s.claim.id } });
    return s;
}
function reviews(target: contracts.ResearchSession, completed: boolean) {
    const root: contracts.PhaseSession = { ...ordinary(), provider, roleContract: { kind: 'review-root', version: 1 }, target: contracts.makeReviewTarget(target), sourceScope,
        snapshot: null, exchange: null, assessment: null, findings: null, terminalResult: null, envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [sourceScope] } };
    append(root, 'RUNNING');
    const child: contracts.PhaseSession = { ...ordinary(), provider, origin: structuredClone(root.origin), incarnation: root.incarnation, parentId: root.id,
        roleContract: { kind: 'reviewer', version: 1 }, target: structuredClone(root.target), sourceScope, snapshot: null, exchange: null, assessment: null, findings: null, terminalResult: null,
        envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [] } };
    if (completed) {
        append(child, 'RUNNING');
        child.exchange = { kind: 'reviewer-exchange', version: 1, id: id('rg'), framing: 'zeroos.reviewer.v1', snapshotIds: root.target!.snapshotIds,
            targetSha256: root.target!.sha256, requestSha256: child.origin.sha256, requestBytesSha256: sha('Synthetic Reviewer insertion'), provider, config: { mode: 'chat', temperature: 0.7, maxTokens: 2048 } };
        append(child, 'MODEL_REQUESTED');
        child.assessment = { kind: 'reviewer-assessment', version: 1, id: id('ra'), generationId: child.exchange.id, decision: 'insufficient_evidence', interpretation: 'Synthetic advisory assessment', sha256: sha(JSON.stringify(['insufficient_evidence', 'Synthetic advisory assessment'])) };
        append(child, 'MODEL_RETURNED'); append(child, 'SESSION_COMPLETED', { result: { kind: 'reviewer-assessment-ref', version: 1, resultId: child.assessment.id } });
        append(root, 'SESSION_COMPLETED', { result: { kind: 'review-result', version: 1, resultId: child.assessment.id } });
    }
    return [root, child];
}
function security(completed: boolean): contracts.PhaseSession {
    const candidate = { fingerprint: sha('candidate'), entries: [{ path: 'src/a.txt', before: null, after: { mode: '100644' as const, text: 'const password = "synthetic-secret";\n' } }], review: 'diff --git a/src/a.txt b/src/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/a.txt\n@@ -0,0 +1,1 @@\n+const password = "synthetic-secret";\n' };
    const scope: contracts.SnapshotGrant['scope'] = { dataRoot: sourceScope.dataRoot, taskId, projectId, submission: { version: 1, sha256: sha('submission') }, bindingDigest: sha('binding'), contentDigest: sha(JSON.stringify(candidate.entries)),
        repository: { path: '/synthetic/repo', device: 1, inode: 3, commonPath: '/synthetic/repo/.git', commonDevice: 1, commonInode: 4 }, projectPath: '/synthetic/repo', roots: ['src'], baseCommit: 'a'.repeat(40),
        worktreePath: '/synthetic/.zeroos/coding-worktrees/' + taskId, approvalScope: sha('approval'), grantedAt: 1 };
    const s: contracts.PhaseSession = { ...ordinary(), roleContract: { kind: 'security', version: 1 }, target: null, sourceScope: null, snapshot: null, exchange: null, assessment: null, findings: null, terminalResult: null,
        envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [{ capability: 'coding.candidate.snapshot', version: 1, operation: 'read', policyRef: 'coding.candidate.inspect', scope }] } };
    if (completed) {
        append(s, 'RUNNING');
        const callId = id('ac'), snapshotId = id('ss'), executor = { executorId: 'coding.candidate.snapshot/read', buildId: 'v1' };
        const receipt: contracts.SecurityReadReceipt = { kind: 'candidate-snapshot-ref', version: 1, snapshotId };
        s.calls.push({ id: callId, capability: 'coding.candidate.snapshot', operation: 'read', targetDigest: scope.bindingDigest, grantIndex: 0, outcome: 'completed', result: receipt, executor });
        append(s, 'REQUESTED', { callId }); append(s, 'ATTEMPTED', { callId, executor });
        const event = append(s, 'COMPLETED', { callId, result: receipt });
        s.snapshot = { kind: 'candidate-snapshot', version: 1, id: snapshotId, callId, eventId: event.id, taskId, projectId, bindingDigest: scope.bindingDigest, contentDigest: scope.contentDigest, candidate };
        const findings: contracts.SecurityFinding[] = [{ ruleId: 'secret-assignment', path: 'src/a.txt', side: 'after', line: 1, severity: 'warning', detail: 'Quoted secret-shaped assignment present.' }], coverage = { entries: 1, images: 1 };
        s.findings = { kind: 'security-report', version: 1, id: id('sf'), snapshotId, checkSetVersion: 1, coverage, findings, sha256: sha(JSON.stringify([1, coverage, findings])) };
        append(s, 'FINDINGS_RECORDED');
        append(s, 'SESSION_COMPLETED', { result: { kind: 'security-result', version: 1, resultId: s.findings.id } });
    }
    return s;
}
function store(records: contracts.AgentSessionStoreV2['sessions'], schemaVersion = 2) { return { schemaVersion, revision: records.reduce((n, s) => n + s.revision, 0), sessions: records }; }

test('Phase3 actual parser consumers preserve historical and forward records without execution or repair', async (t) => {
    const f = await fixture(); supervisor.stop(); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'off');
    const r = research(), [reviewRoot, reviewer] = reviews(r, true), [activeRoot, activeChild] = reviews(r, false), secured = security(true);
    const codingGrant = contracts.parseCandidateSnapshotGrant(secured.envelope.capabilities[0]).scope;
    const historicalCoding: contracts.CodingSession = { ...ordinary(), origin: { kind: 'coding-task', version: 1, taskId, projectId, submission: codingGrant.submission, dataRoot: codingGrant.dataRoot }, terminalResult: null,
        envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [{ capability: 'coding.task.candidate', version: 1, operation: 'generate', policyRef: 'coding.task.create', taskId, projectId, submission: codingGrant.submission,
            repository: codingGrant.repository, projectPath: codingGrant.projectPath, roots: codingGrant.roots, approvalScope: codingGrant.approvalScope, grantedAt: codingGrant.grantedAt, worktreePath: codingGrant.worktreePath }] }, calls: [], events: ordinary().events.map(e => ({ ...e, result: null })) };
    const legacyTree = ordinary();
    legacyTree.envelope.capabilities = [{ capability: 'coding.project.tree', version: 1, operation: 'list', projectId, roots: ['/synthetic/repo/src'], approvalScope: sha('legacy-tree'), grantedAt: 1, policyRef: 'grant_fixture' }];
    // Run7: persisted interruption states coexist with completed evidence and remain inert.
    const interruptedResearch = research();
    interruptedResearch.events = interruptedResearch.events.slice(0, -2);
    interruptedResearch.claim = null; interruptedResearch.terminalResult = null;
    append(interruptedResearch, 'INTERRUPTED'); interruptedResearch.lifecycle = 'interrupted';
    const [interruptedRoot, interruptedChild] = reviews(r, true);
    interruptedRoot.events = interruptedRoot.events.slice(0, -1); interruptedRoot.terminalResult = null;
    append(interruptedRoot, 'INTERRUPTED'); interruptedRoot.lifecycle = 'interrupted';
    interruptedChild.events = interruptedChild.events.slice(0, -2);
    interruptedChild.assessment = null; interruptedChild.terminalResult = null;
    append(interruptedChild, 'INTERRUPTED'); interruptedChild.lifecycle = 'interrupted';
    const interruptedSecurity = security(true);
    interruptedSecurity.events = interruptedSecurity.events.slice(0, -2);
    interruptedSecurity.findings = null; interruptedSecurity.terminalResult = null;
    append(interruptedSecurity, 'INTERRUPTED'); interruptedSecurity.lifecycle = 'interrupted';
    const valid = new Map<string, ReturnType<typeof store>>([
        ['v1', store([ordinary()], 1)], ['legacy-tree', store([legacyTree])], ['old-v2', store([ordinary()])], ['coding-v2', store([historicalCoding])], ['research', store([r])],
        ['review-root', store([r, activeRoot])], ['reviewer-admitted', store([r, activeRoot, activeChild])], ['reviewer-completed', store([r, reviewRoot, reviewer])],
        ['research-interrupted', store([interruptedResearch])], ['reviewer-interrupted', store([r, interruptedRoot, interruptedChild])], ['security-interrupted', store([interruptedSecurity])],
        ['mixed-interrupted', store([ordinary(), legacyTree, historicalCoding, r, reviewRoot, reviewer, secured, interruptedResearch, interruptedRoot, interruptedChild, interruptedSecurity])],
        ['security-admitted', store([security(false)])], ['security-completed', store([secured])], ['mixed-v2', store([ordinary(), legacyTree, historicalCoding, r, reviewRoot, reviewer, secured])],
    ]);
    const cases = [...valid.entries()].map(([name, value]) => ({ name, value, expectedValid: true }));
    const malformed = (name: string, from: string, mutate: (value: ReturnType<typeof store>) => void) => { const value = structuredClone(valid.get(from)!); mutate(value); cases.push({ name, value, expectedValid: false }); };
    malformed('unknown-role', 'reviewer-completed', v => { (v.sessions[1] as contracts.PhaseSession).roleContract.kind = 'unsupported' as never; });
    malformed('unknown-role-version', 'security-completed', v => { (v.sessions[0] as contracts.PhaseSession).roleContract.version = 999 as never; });
    malformed('dangling-target', 'reviewer-completed', v => { (v.sessions[1] as contracts.PhaseSession).target!.snapshotIds = [id('rs')]; });
    malformed('research-as-parent', 'reviewer-completed', v => { v.sessions[2].parentId = v.sessions[0].id; });
    malformed('reviewer-tools', 'reviewer-completed', v => { (v.sessions[2] as contracts.PhaseSession).envelope.capabilities = secured.envelope.capabilities; });
    malformed('unknown-assessment', 'reviewer-completed', v => { (v.sessions[2] as contracts.PhaseSession).assessment!.decision = 'approve' as never; });
    malformed('snapshot-digest', 'security-completed', v => { const snap = (v.sessions[0] as contracts.PhaseSession).snapshot!; assert.equal(snap.version,1);if(snap.version!==1)throw Error('Expected legacy snapshot'); snap.candidate = { ...snap.candidate, entries: snap.candidate.entries.map(e => ({ ...e, after: { ...e.after!, text: e.after!.text + 'changed' } })) }; });
    malformed('unknown-finding', 'security-completed', v => { (v.sessions[0] as contracts.PhaseSession).findings!.findings[0].ruleId = 'auto-merge' as never; });
    malformed('finding-version', 'security-completed', v => { (v.sessions[0] as contracts.PhaseSession).findings!.version = 999 as never; });
    malformed('finding-digest', 'security-completed', v => { (v.sessions[0] as contracts.PhaseSession).findings!.sha256 = sha('different'); });
    const evidence = process.env.ZEROOS_PARSER_EVIDENCE_DIR;
    if (evidence) { await fs.mkdir(evidence, { recursive: true }); for (const [name, value] of valid) await fs.writeFile(path.join(evidence, `${name}.json`), JSON.stringify(value)); }
    const effects = [controls.providerCalls, controls.worktreeAdds, controls.patchEffects];
    for (const { name, value, expectedValid } of cases) await t.test(name, async () => {
        const temporaryPath = await fs.mkdtemp(path.join(home, `phase3-parser-${name}-`)), root = path.join(temporaryPath, 'ZeroOS');
        await fs.cp(f.root, root, { recursive: true });
        for (const directory of ['assets', 'biovault', 'coding', 'continuity', 'conversations', 'deployment', 'knowledge', 'library', 'memory', 'permissions', 'projects', 'agent-sessions']) await fs.mkdir(path.join(root, directory), { recursive: true });
        await fs.writeFile(path.join(root, '.zeroos-root'), '');
        await fs.writeFile(path.join(root, '.zeroos-root.json'), JSON.stringify({ product: 'zeroOS', layoutVersion: 1, createdAt: '2026-10-03T00:00:00Z' }));
        await fs.writeFile(path.join(root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, revision: 0, access: 'admin', currentId: '', conversations: [], savedAt: 1 }));
        await fs.writeFile(path.join(root, 'agent-sessions/store.json'), JSON.stringify(value));
        const before = await inventory(root);
        if (expectedValid) { assert.deepEqual(contracts.parseAgentSessionStore(value), value); await validateLifecycleIntegrity(root); await validateDestination(root, before); }
        else { assert.throws(() => contracts.parseAgentSessionStore(value)); await assert.rejects(validateLifecycleIntegrity(root)); await assert.rejects(validateDestination(root, before)); }
        const restore = await qualifyRestoredRoot({ root, temporaryPath, backupName: `synthetic-${name}`, recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-10-03T00:00:00Z', includedRuntime: false, runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });
        assert.equal(restore.services.find(s => s.service === 'Agent Runtime')?.status, expectedValid ? 'PASS' : 'FAIL', JSON.stringify(restore));
        if (expectedValid) assert.equal(restore.overall, 'PASS', JSON.stringify(restore));
        const operations = new OrdinaryOperations(); operations.open('off'); let captured = 0, packaging = 0;
        const backupHome = path.join(temporaryPath, 'backup-home');
        await fs.mkdir(path.join(backupHome, 'Desktop'), {recursive:true});
        const backup = createBackupService({ homeDir: backupHome, repoRoot: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), stateFile: path.join(temporaryPath, 'backup-status.json'),
            resolveConfig: async () => ({ dataRoot: root, layoutVersion: 1 }), operationCoordinator: operations, flushPersistentWrites: async () => {}, audit: { append: async () => {} },
            capture: async (sourceRoot, options) => { captured++; const stage = await captureDataRoot(sourceRoot, { ...options, temporaryRoot: temporaryPath }); assert.deepEqual(await inventory(stage.dataRoot), before); return stage; },
            runner: async () => { packaging++; return { exitCode: 1, stdout: '', stderr: 'Synthetic stop after parser/capture qualification' }; } });
        assert.equal((await backup.start()).accepted, true); await backup.waitForCurrentRun();
        assert.equal(captured, expectedValid ? 1 : 0); assert.equal(packaging, expectedValid ? 1 : 0);
        if (expectedValid) {
            assert.match(backup.peek().error!, /Synthetic stop after parser/);
            const recovered = await sessions.recoverAgentSessions(root);
            for (const session of recovered) { assert.equal(session.runnable, false); assert.deepEqual(session.effectiveCapabilities, []); }
        } else await assert.rejects(sessions.recoverAgentSessions(root));
        assert.deepEqual(await inventory(root), before, `${name}: validation and recovery are byte-preserving`);
        assert.deepEqual([controls.providerCalls, controls.worktreeAdds, controls.patchEffects], effects, `${name}: no execution`);
        assert.deepEqual(executionAttempts, [], `${name}: no Research/Reviewer/Security dispatch or candidate reader`);
    });
});

test('Run3: a Security snapshot scope carrying the restart-stable repository identity is Runtime v3 only', () => {
    const s = security(false), grant = s.envelope.capabilities[0] as contracts.SnapshotGrant;
    grant.scope.repository = { ...grant.scope.repository, volume: { kind: 'root-data', uuid: '11111111-2222-4333-8444-555555555555' } };
    assert.throws(() => contracts.parseAgentSessionStore(store([s])), /Runtime v3/);
    const parsed = contracts.parseAgentSessionStore(store([s], 3));
    assert.equal(parsed.schemaVersion, 2);
    assert.equal(JSON.parse(contracts.encodeAgentSessionStore(parsed)).schemaVersion, 3);
    const { volume: _v, ...legacy } = grant.scope.repository; grant.scope.repository = legacy;
    assert.throws(() => contracts.parseAgentSessionStore(store([s], 3)), /unsupported version/);
    assert.equal(contracts.parseAgentSessionStore(store([s])).schemaVersion, 2);
});
