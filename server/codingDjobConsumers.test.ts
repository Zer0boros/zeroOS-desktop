/** Pure post-image consumer qualification from actual synthetic CHECK history.
 * Scripted FINAL post-image is test data, not caller/model execution. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { callerId, callerHash } from './callerContracts.ts';
import { callerProposalSha, assertCallerExpiry, assertCallerQuiescent } from './codingCallerForms.ts';
import { parseCodingStore } from './codingAgent.ts';
import { parseAgentSessionStore } from './agentSessionContracts.ts';
import { validateCallerFoundation } from './codingCallerFoundation.ts';
import { expiryRuntimePost } from './codingWorkspaceExpiryRuntime.ts';
import { removeExpiryBundle } from './codingWorkspaceExpiry.ts';
import { rootIdentity } from './lifecycleStoreIO.ts';
import { recoverAgentSessions } from './agentSessions.ts';
import { isCallerSession } from './codingCallerRuntimeForms.ts';
import { workspaceHash, type WorkspaceFields, type WorkspaceRecoveryFields } from './codingWorkspaceForms.ts';
async function fixture() {
    const source = process.env.ZEROOS_DJOB_HISTORY_EVIDENCE!;
    assert.ok(source);
    const native = JSON.parse(await fs.readFile(source, 'utf8'));
    assert.equal(native.result.status, 'CONFIRMED_PASSED');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run33-history-')));
    await fs.cp(native.root, root, {
        recursive: true
    });
    const code = parseCodingStore(native.code), runtime = parseAgentSessionStore(native.runtime);
    const e = code.caller!.executions[0], s = runtime.sessions.find(s => isCallerSession(s))!;
    assert.ok(isCallerSession(s));
    s.origin.dataRoot = await rootIdentity(root);
    const answer = 'Synthetic FINAL post-image for inert CHECK history';
    const sha = workspaceHash(answer), ref = {
        owner: 'coding' as const, id: sha, sha256: sha
    };
    code.artifacts!.push({
        sha256: sha, bytes: Buffer.byteLength(answer), kind: 'caller-text', relative: 'coding/tasks/workspace-artifacts/' + sha, allocation: {
            state: 'present', turnId: e.turnId
        }
    });
    await fs.writeFile(path.join(root, 'coding/tasks/workspace-artifacts', sha), answer);
    e.phase = 'terminal';
    e.outcome = 'completed';
    e.publicAnswerRef = ref;
    e.budget.generations++;
    e.reservedCapacity.released = true;
    e.publication.proposedOutcome = 'completed';
    e.publication.proposalSha = callerProposalSha(e);
    const g = {
        ...s.generations[0], id: callerId('gg'), index: 2, responseKind: 'FINAL' as const, responseSha: sha, responseRef: ref, startedAt: s.updatedAt + 1, settledAt: s.updatedAt + 2
    };
    s.generations.push(g);
    s.budget = {
        ...e.budget
    };
    for (const kind of ['MODEL_REQUESTED', 'MODEL_RETURNED', 'SESSION_COMPLETED'] as const) {
        s.updatedAt++;
        s.events.push({
            id: callerId('ae'), order: s.events.length + 1, kind, reason: kind === 'MODEL_REQUESTED' ? 'call_requested' : 'canonical_result', at: s.updatedAt, callId: null, result: null, executor: null
        });
    }
    s.revision = s.events.length;
    s.lifecycle = 'completed';
    s.terminalResult = {
        executionId: e.id, outcome: 'completed', codingProposalSha: e.publication.proposalSha, publicAnswerRef: ref, checkpointRef: null, unresolvedRefs: [], counters: {
            ...e.budget
        }
    };
    s.reservedBytes = 0;
    e.publication.runtimeTerminalSha = callerHash(s.terminalResult);
    e.publication.acknowledged = true;
    code.threads![0].turns[0].state = 'completed';
    code.reservations![0].state = 'released';
    runtime.revision = s.revision;
    const save = async () => {
        await fs.writeFile(path.join(root, 'coding/store.json'), JSON.stringify(code));
        await fs.writeFile(path.join(root, 'agent-sessions/store.json'), JSON.stringify(runtime));
    };
    await save();
    return {
        root, code, runtime, e, s, save
    };
}
test('new settled CHECK history is inert, clean-parseable, expiry-compatible and never resumed', async () => {
    const f = await fixture();
    parseCodingStore(f.code);
    parseAgentSessionStore(f.runtime);
    await validateCallerFoundation(f.root, true);
    assertCallerQuiescent(f.code.caller);
    assert.equal((await recoverAgentSessions(f.root))[0].runnable, false);
    const turns = new Set([f.e.turnId]);
    assertCallerExpiry(f.code.caller, turns, f.code as typeof f.code & WorkspaceFields & WorkspaceRecoveryFields);
    assert.equal(expiryRuntimePost(f.runtime, f.code.threads![0], [], f.code.caller)!.sessions.length, 0);
    removeExpiryBundle(f.code as typeof f.code & WorkspaceFields, {
        threadId: f.e.threadId, artifacts: []
    } as unknown as Parameters<typeof removeExpiryBundle>[1]);
    assert.equal(f.code.caller!.checkJobs.length, 0);
    assert.equal(f.code.caller!.resources.length, 0);
});
test('UNKNOWN/cleanup pending block clean and expiry, mixed PE2 cannot authorize populated CHECK', async () => {
    const f = await fixture();
    const j = f.code.caller!.checkJobs[0], r = f.code.caller!.resources[0];
    j.state = 'unknown';
    r.state = 'unknown';
    r.retainedBytes = 42;
    r.cleanupProofRef = null;
    parseCodingStore(f.code);
    assert.throws(() => assertCallerQuiescent(f.code.caller));
    assert.throws(() => assertCallerExpiry(f.code.caller, new Set([f.e.turnId]), f.code as typeof f.code & WorkspaceFields & WorkspaceRecoveryFields));
    await f.save();
    await assert.rejects(validateCallerFoundation(f.root, true));
    r.state = 'cleanup_pending';
    parseCodingStore(f.code);
    assert.throws(() => assertCallerQuiescent(f.code.caller));
    const pe = JSON.parse(await fs.readFile(path.join(f.root, 'permissions/store.json'), 'utf8'));
    delete pe.callerGrants;
    delete pe.callerDecisions;
    pe.schemaVersion = 2;
    await fs.writeFile(path.join(f.root, 'permissions/store.json'), JSON.stringify(pe));
    await assert.rejects(validateCallerFoundation(f.root), /MIXED_PAIR|PE_BINDING|CHECK_PE3/);
});
test('snapshot manifest and canonical result bytes are required authority; altered blobs refuse clean history', async () => {
    const f = await fixture();
    const j = f.code.caller!.checkJobs[0], snapshot = JSON.parse(await fs.readFile(path.join(f.root, 'coding/tasks/workspace-artifacts', j.snapshotRef.sha256), 'utf8'));
    const m = snapshot.manifestRef[0].sha256;
    await fs.writeFile(path.join(f.root, 'coding/tasks/workspace-artifacts', m), '[]');
    await assert.rejects(validateCallerFoundation(f.root, true), /CONTENT_BYTES|CHECK_MANIFEST/);
});
