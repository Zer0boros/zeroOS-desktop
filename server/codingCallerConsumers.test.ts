import { callerHash } from './callerContracts.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { callerFixture, completeCallerFixture } from './codingCallerFixture.js';
import { workspaceHash, type WorkspaceFields, type WorkspaceRecoveryFields } from './codingWorkspaceForms.js';
import { validateCallerFoundation, storedCallerAnswer, callerActivationPair } from './codingCallerFoundation.js';
import { callerProposalSha, callerSubmissionSha, assertCallerExpiry, callerContentReferences } from './codingCallerForms.js';
import { removeExpiryBundle } from './codingWorkspaceExpiry.js';
import { expiryRuntimePost } from './codingWorkspaceExpiryRuntime.js';
import { parseCodingStore } from './codingAgent.js';
import { parseAgentSessionStore } from './agentSessionContracts.js';
import { recoverAgentSessions, validateAgentSessions, validateCallerAgentSessions } from './agentSessions.js';
async function fixture(completed = true) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run32-consumer-'))), f = callerFixture(root);
    const text = 'Exact public answer: é\n  unchanged';
    if (completed)
        completeCallerFixture(f, text, workspaceHash(text));
    for (const d of ['coding/tasks/workspace-artifacts', 'permissions', 'agent-sessions'])
        await fs.mkdir(path.join(root, d), { recursive: true });
    if (completed)
        await fs.writeFile(path.join(root, `coding/tasks/workspace-artifacts/${workspaceHash(text)}`), text);
    const save = async () => { await fs.writeFile(path.join(root, 'coding/store.json'), JSON.stringify(f.coding)); await fs.writeFile(path.join(root, 'permissions/store.json'), JSON.stringify(f.pe)); await fs.writeFile(path.join(root, 'agent-sessions/store.json'), JSON.stringify({ schemaVersion: 2, revision: f.session.revision, sessions: [f.session] })); };
    await save();
    return { ...f, root, text, save };
}
test('exact stored duplicate answer is byte-identical; altered content/submission/terminal refuse', async () => { const f = await fixture(); await validateCallerFoundation(f.root, true); const input = { threadId: f.ids.thread, idempotencyId: 'synthetic-idempotency', submissionSha: callerSubmissionSha(f.coding.threads[0].turns[0].requestSha, f.execution.selection) }; const before = await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'); assert.deepEqual(await storedCallerAnswer(f.root, input), { state: 'completed', executionId: f.ids.execution, text: f.text }); assert.equal(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'), before); await assert.rejects(storedCallerAnswer(f.root, { ...input, submissionSha: 'f'.repeat(64) })); await fs.writeFile(path.join(f.root, f.coding.artifacts[0].relative), 'changed'); await assert.rejects(storedCallerAnswer(f.root, input), /CONTENT_BYTES/); await fs.writeFile(path.join(f.root, f.coding.artifacts[0].relative), f.text); f.session.terminalResult!.codingProposalSha = 'f'.repeat(64); await f.save(); await assert.rejects(validateCallerFoundation(f.root), /TERMINAL/); });
test('new role reads/recovery are inert; legacy runtime API refuses and clean gate denies active state', async () => { const f = await fixture(false); const bytes = await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8'); assert.equal((await validateCallerAgentSessions(f.root))!.sessions.length, 1); await assert.rejects(validateAgentSessions(f.root), /EXPLICIT_READER/); assert.equal((await recoverAgentSessions(f.root))[0].runnable, false); await assert.rejects(validateCallerFoundation(f.root, true), /CALLER_UNRESOLVED/); assert.equal(await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8'), bytes); });
test('exact C5/PE3 enables caller code; mixed pairs remain inert without migration', () => {
    for (const [c, p] of [[4, 2], [5, 2], [4, 3], [5, 3]]) {
        const pair = callerActivationPair(c, p);
        assert.equal(pair.executionEnabled, c===5&&p===3);
        assert.equal(pair.foundationCompatible, c === 5 && p === 3);
    }
});
test('whole-thread post-images remove closed ordinary caller bundle without deleting independent PE grant', async () => { const f = await fixture(); const parsed = parseCodingStore(f.coding); const runtime = parseAgentSessionStore({ schemaVersion: 2, revision: f.session.revision, sessions: [f.session] }); const turns = new Set([f.ids.turn]); assertCallerExpiry(parsed.caller, turns, parsed as typeof parsed & WorkspaceFields & WorkspaceRecoveryFields); const post = expiryRuntimePost(runtime, f.coding.threads[0], [], parsed.caller); assert.equal(post!.sessions.length, 0); const peBytes = JSON.stringify(f.pe); removeExpiryBundle(parsed as typeof parsed & WorkspaceFields, { threadId: f.ids.thread, artifacts: [{ sha256: workspaceHash(f.text), dev: 1, ino: 2 }] } as Parameters<typeof removeExpiryBundle>[1]); assert.equal(parsed.caller!.executions.length, 0); assert.equal(parsed.artifacts!.length, 0); assert.equal(parseCodingStore(parsed).schemaVersion, 5); assert.equal(JSON.stringify(f.pe), peBytes); });
test('pending/partial publication and unknown job collections refuse expiry/clean state', async () => { const f = await fixture(); const e = f.execution; e.publication.acknowledged = false; assert.throws(() => parseCodingStore(f.coding)); e.publication.acknowledged = true; e.jobIds = [`cj_${randomUUID()}`]; assert.throws(() => parseCodingStore(f.coding), /JOB_INDEX/); });
test('typed content sharing keeps outside evidence and current F3 source rule remains separate', () => { const f = callerFixture(); const sha = workspaceHash('shared'); const ref = { owner: 'coding' as const, id: sha, sha256: sha }; const evidence = { kind: 'caller-evidence' as const, version: 1 as const, id: `ev_${randomUUID()}`, turnId: f.ids.turn, scopeRef: { owner: 'pe' as const, id: f.ids.grant, sha256: 'a'.repeat(64) }, source: { rootRef: ref, relative: 'src/a.ts', dev: 1, ino: 2, size: 6, mtime: 1, ctime: 1, sha256: sha }, extraction: { kind: 'text' as const, sha256: 'b'.repeat(64) }, coverage: { kind: 'byte-range' as const, start: 0, end: 6, total: 6, complete: true }, contentRefs: [ref], cursor: null, limitations: [], createdAt: 1 }; f.coding.caller.evidence = [evidence, { ...evidence, id: `ev_${randomUUID()}`, turnId: `wu_${randomUUID()}` }]; const refs = callerContentReferences(f.coding.caller, new Set([f.ids.turn])); assert.ok(refs.associated.has(sha) && refs.surviving.has(sha)); });
test('actual clean capture, inert restored Coding/Runtime service and relocation preserve terminal caller content', async () => {
    const f = await fixture();
    for (const d of ['assets', 'biovault', 'continuity', 'conversations', 'deployment', 'knowledge', 'library', 'memory', 'projects'])
        await fs.mkdir(path.join(f.root, d), { recursive: true });
    await fs.writeFile(path.join(f.root, '.zeroos-root'), '');
    await fs.writeFile(path.join(f.root, '.zeroos-root.json'), JSON.stringify({ product: 'zeroOS', layoutVersion: 1, createdAt: '2026-10-06T00:00:00Z' }));
    await fs.writeFile(path.join(f.root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, revision: 0, access: 'admin', currentId: '', conversations: [], savedAt: 1 }));
    await fs.writeFile(path.join(f.root, 'memory/memories.json'), JSON.stringify({ schemaVersion: 1, memories: [], savedAt: 1 }));
    const before = await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8');
    const captured = await (await import('./backupCapture.js')).captureDataRoot(f.root, { temporaryRoot: path.dirname(f.root) });
    assert.equal(await fs.readFile(path.join(captured.dataRoot, 'coding/store.json'), 'utf8'), before);
    await validateCallerFoundation(captured.dataRoot, true);
    const relocation = await import('./relocationValidation.js');
    await relocation.validateDestination(captured.dataRoot, await relocation.inventory(captured.dataRoot));
    const result = await (await import('./restoreQualification.js')).qualifyRestoredRoot({ root: captured.dataRoot, temporaryPath: path.dirname(captured.dataRoot), backupName: 'synthetic-run32', recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-10-06T00:00:00Z', includedRuntime: false, runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });
    for (const name of ['Coding', 'Permissions', 'Agent Runtime']) {
        const item = result.services.find(s => s.service === name)!;
        assert.equal(item.status, 'PASS', JSON.stringify(item));
    }
    assert.equal((await recoverAgentSessions(captured.dataRoot))[0].runnable, false);
    assert.equal(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'), before);
});
test('Coding settling proposal precedes Runtime terminal and never returns a completed duplicate', async () => { const f = await fixture(); f.execution.phase = 'settling'; f.execution.outcome = null; Object.assign(f.execution.publication, { proposedOutcome: 'completed', acknowledged: false, runtimeTerminalSha: null }); f.execution.reservedCapacity.released = false; f.coding.threads[0].turns[0].state = 'running'; f.coding.reservations[0].state = 'active'; f.session.lifecycle = 'running'; f.session.terminalResult = null; f.session.events.pop(); f.session.revision--; f.session.updatedAt = f.session.events.at(-1)!.at; await f.save(); assert.doesNotThrow(() => parseCodingStore(f.coding)); await validateCallerFoundation(f.root); const answer = await storedCallerAnswer(f.root, { threadId: f.ids.thread, idempotencyId: 'synthetic-idempotency', submissionSha: callerSubmissionSha(f.coding.threads[0].turns[0].requestSha, f.execution.selection) }); assert.equal(answer.state, 'uncertain'); await assert.rejects(validateCallerFoundation(f.root, true)); });
test('mixed empty owner stores parse without migration, while a populated caller mixed pair refuses', async () => {
    const f = await fixture(false);
    f.coding.caller.executions = [];
    for (const [c, p] of [[4, 2], [5, 2], [4, 3], [5, 3]]) {
        const code: any = structuredClone(f.coding), pe: any = structuredClone(f.pe);
        code.schemaVersion = c;
        pe.schemaVersion = p;
        if (c === 4)
            delete code.caller;
        if (p === 2) {
            delete pe.callerGrants;
            delete pe.callerDecisions;
        }
        await fs.writeFile(path.join(f.root, 'coding/store.json'), JSON.stringify(code));
        await fs.writeFile(path.join(f.root, 'permissions/store.json'), JSON.stringify(pe));
        await fs.writeFile(path.join(f.root, 'agent-sessions/store.json'), JSON.stringify({ schemaVersion: 2, revision: 0, sessions: [] }));
        const before = await Promise.all(['coding', 'permissions', 'agent-sessions'].map(n => fs.readFile(path.join(f.root, n, 'store.json'))));
        assert.equal((await validateCallerFoundation(f.root)).executionEnabled, c===5&&p===3);
        assert.deepEqual(await Promise.all(['coding', 'permissions', 'agent-sessions'].map(n => fs.readFile(path.join(f.root, n, 'store.json')))), before);
    }
    f.coding.caller.executions = [f.execution];
    await f.save();
    const pe: any = { ...f.pe, schemaVersion: 2 };
    delete pe.callerGrants;
    delete pe.callerDecisions;
    await fs.writeFile(path.join(f.root, 'permissions/store.json'), JSON.stringify(pe));
    await assert.rejects(validateCallerFoundation(f.root), /MIXED_PAIR/);
});
test('acknowledged terminal counters must match the Coding proposal counters', async () => { const f = await fixture(); f.execution.budget.generations = 2; f.execution.publication.proposalSha = callerProposalSha(f.execution); f.session.terminalResult!.codingProposalSha = f.execution.publication.proposalSha; f.execution.publication.runtimeTerminalSha = callerHash(f.session.terminalResult); await f.save(); await assert.rejects(validateCallerFoundation(f.root), /COUNTERS/); });
test('PE handoff without its Coding caller owner cannot be sealed as a mixed pair', async () => { const f = await fixture(false); const code: any = structuredClone(f.coding); code.schemaVersion = 4; delete code.caller; f.pe.callerDecisions = [{ kind: 'caller-decision', version: 1, id: `pd_${randomUUID()}`, requestId: f.ids.access, requestDigest: 'a'.repeat(64), decision: 'accept', principal: 'local-owner', sourceRevision: 0, resultRevision: 1, targetDigest: 'b'.repeat(64), grantRef: { owner: 'pe', id: f.grant.id, sha256: callerHash(f.grant) }, at: 1 }] as typeof f.pe.callerDecisions; await f.save(); await fs.writeFile(path.join(f.root, 'coding/store.json'), JSON.stringify(code)); await fs.writeFile(path.join(f.root, 'agent-sessions/store.json'), JSON.stringify({ schemaVersion: 2, revision: 0, sessions: [] })); await assert.rejects(validateCallerFoundation(f.root, true), /ORPHAN_DECISION/); });
