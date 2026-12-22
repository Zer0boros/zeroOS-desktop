/** Synthetic storage fault qualification; no project/tool/provider execution. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';
import { callerFixture } from './codingCallerFixture.js';
import { callerHash, callerId, type CallerRef } from './callerContracts.js';
import { callerAccessDigest, callerProposalSha, type CallerAccess } from './codingCallerForms.js';
import { workspaceHash } from './codingWorkspaceForms.js';
const root = process.argv[2], mode = process.argv[3];
assert.match(path.basename(root), /^run32-(access|decline)-/);
await fs.mkdir(root, { recursive: true });
await fs.mkdir(root + '-workspace', { recursive: true });
const configPath = path.join(root, 'fixture-config.json');
await fs.writeFile(configPath, JSON.stringify({ dataRoot: root }));
const io = await import('./lifecycleStoreIO.js');
let armed = false;
mock.module(new URL('./lifecycleStoreIO.ts', import.meta.url).href, { namedExports: { ...io, durableWrite: async (r: string, relative: string, bytes: string) => {
            if (armed && (mode === 'ack-fail' && relative === 'coding/store.json' || mode === 'prune-fail' && relative === 'permissions/store.json')) {
                armed = false;
                throw new Error('RUN32_SYNTHETIC_SYNC_FAILURE');
            }
            return io.durableWrite(r, relative, bytes);
        } } });
const config = await import('./config.js');
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: { ...config, configFilePath: () => configPath, readConfig: async () => ({ dataRoot: root }) } });
mock.module(new URL('./ordinaryOperations.ts', import.meta.url).href, { namedExports: { ordinaryOperations: { acquire: () => ({ prepare: async () => { }, release: () => { } }) } } });
mock.module(new URL('./dataRoot.ts', import.meta.url).href, { namedExports: { acquireDataRootMutation: () => () => { } } });
if (mode === 'setup') {
    const f = callerFixture(root);
    const st = await fs.stat(root + '-workspace');
    Object.assign(f.grant.root, { path: root + '-workspace', dev: st.dev, ino: st.ino });
    const data = await io.rootIdentity(root);
    f.session.origin.dataRoot = data;
    const immutable = { kind: 'caller-access' as const, version: 1 as const, id: f.ids.access, threadId: f.ids.thread, turnId: f.ids.turn, executionId: f.ids.execution, callId: f.ids.call, target: { rootIdentity: f.grant.root, relative: 'src/a.ts', existingIdentity: { dev: 1, ino: 20 }, prospectiveParentIdentity: null }, extent: 'file' as const, operation: 'read' as const, profileId: null, reason: 'Read one selected source', sourcePeRevision: 1 };
    const a: CallerAccess = { ...immutable, requestDigest: callerAccessDigest(immutable), state: 'pending', decisionRef: null, ackDigest: null };
    f.coding.caller.access = [a];
    f.execution.pendingAccessId = a.id;
    f.execution.phase = 'terminal';
    f.execution.outcome = 'awaiting_access';
    f.execution.reservedCapacity.released = true;
    f.execution.frozenAuthorityRef.sha256 = callerHash(f.maximum);
    const checkpoint = JSON.stringify({ reason: 'awaiting_access', summaryRef: null, completedEvidenceRefs: [], unresolvedRefs: [], nextAction: 'continue' });
    const sha = workspaceHash(checkpoint);
    const ref: CallerRef = { owner: 'coding', id: sha, sha256: sha };
    f.execution.checkpointRef = ref;
    f.coding.artifacts.push({ sha256: sha, kind: 'caller-evidence', bytes: Buffer.byteLength(checkpoint), relative: `coding/tasks/workspace-artifacts/${sha}`, allocation: { turnId: f.ids.turn, state: 'present' } });
    const gid = callerId('cg'), requestRef: CallerRef = { owner: 'coding', id: a.id, sha256: a.requestDigest };
    f.session.generations = [{ id: gid, index: 1, recipeRef: requestRef, recipeSha: requestRef.sha256, wireSha: 'a'.repeat(64), providerSelectionSha: callerHash(f.execution.selection), dispatch: 'attempted', settlement: 'returned', responseSha: 'b'.repeat(64), responseKind: 'CALL', responseRef: requestRef, tokenAdmission: { counterRequestId: 'counter', counterDispatch: 'attempted', counterSettlement: 'confirmed', inputTokens: 20, capacity: 1000, outputReserve: 256, wireBytes: 300, templateIdentity: 'synthetic' }, startedAt: 1, settledAt: 2 }];
    f.session.calls = [{ id: a.callId, token: 'one-use-token', generationId: gid, family: 'ACCESS', operation: 'propose', requestRef, requestSha: a.requestDigest, authorityRef: f.execution.frozenAuthorityRef, dispatch: 'attempted', settlement: 'confirmed', resultRef: requestRef, resultSha: requestRef.sha256, reason: 'pending_access', executor: { executorId: 'synthetic-owner', buildId: null } }];
    f.execution.budget.generations = 1;
    f.execution.budget.tools = 1;
    f.execution.budget.pendingAccess = 1;
    f.session.budget = { ...f.execution.budget };
    f.execution.publication.proposedOutcome = 'awaiting_access';
    f.execution.publication.proposalSha = callerProposalSha(f.execution);
    f.session.terminalResult = { executionId: f.execution.id, outcome: 'awaiting_access', codingProposalSha: f.execution.publication.proposalSha, publicAnswerRef: null, checkpointRef: ref, unresolvedRefs: [], counters: f.session.budget };
    f.session.lifecycle = 'completed';
    f.session.reservedBytes = 0;
    for (const [i, kind] of (['RUNNING', 'MODEL_REQUESTED', 'MODEL_RETURNED', 'REQUESTED', 'ATTEMPTED', 'COMPLETED', 'SESSION_COMPLETED'] as const).entries())
        f.session.events.push({ id: callerId('ae'), order: i + 2, kind, reason: kind === 'RUNNING' || kind === 'ATTEMPTED' ? 'execution_started' : kind === 'MODEL_REQUESTED' || kind === 'REQUESTED' ? 'call_requested' : 'canonical_result', at: i + 2, callId: ['REQUESTED', 'ATTEMPTED', 'COMPLETED'].includes(kind) ? a.callId : null, result: null, executor: null });
    f.session.revision = 8;
    f.session.updatedAt = 8;
    f.execution.publication.acknowledged = true;
    f.execution.publication.runtimeTerminalSha = callerHash(f.session.terminalResult);
    f.coding.reservations[0].state = 'released';
    for (const dir of ['coding/tasks/workspace-artifacts', 'permissions', 'agent-sessions'])
        await fs.mkdir(path.join(root, dir), { recursive: true });
    await fs.writeFile(path.join(root, `coding/tasks/workspace-artifacts/${sha}`), checkpoint);
    await fs.writeFile(path.join(root, 'coding/store.json'), JSON.stringify(f.coding));
    await fs.writeFile(path.join(root, 'permissions/store.json'), JSON.stringify(f.pe));
    await fs.writeFile(path.join(root, 'agent-sessions/store.json'), JSON.stringify({ schemaVersion: 2, revision: f.session.revision, sessions: [f.session] }));
    await fs.writeFile(path.join(root, 'fixture.json'), JSON.stringify({ ids: f.ids, grant: { ...f.grant, id: callerId('cg'), operations: ['read'], checkProfiles: [], scopes: [{ id: 'requested-file', kind: 'file', path: 'src/a.ts' }] }, target: a.target }));
}
else {
    const meta = JSON.parse(await fs.readFile(path.join(root, 'fixture.json'), 'utf8'));
    const pe = await import('./permissions.js'), code = await import('./codingAgent.js'), foundation = await import('./codingCallerFoundation.js');
    const beforeCode = await fs.readFile(path.join(root, 'coding/store.json'), 'utf8');
    const input = { requestId: meta.ids.access, decision: (mode === 'decline' ? 'decline' : 'accept') as 'accept' | 'decline', expectedRevision: 1, grant: mode === 'decline' ? null : meta.grant };
    if (mode === 'stale-target') {
        const before = await fs.readFile(path.join(root, 'permissions/store.json'), 'utf8');
        await assert.rejects(pe.decideCallerAccess(root, input, async () => ({ ...meta.target, existingIdentity: { dev: 1, ino: 99 } })), /STALE_TARGET/);
        assert.equal(await fs.readFile(path.join(root, 'permissions/store.json'), 'utf8'), before);
    }
    else if (mode === 'stale-revision') {
        await assert.rejects(pe.decideCallerAccess(root, { ...input, expectedRevision: 0 }, async () => meta.target), /STALE_REVISION/);
    }
    else if (mode === 'revoke') {
        const maximum = await pe.freezeCallerAuthorityAtRoot(root, meta.ids.ws, [meta.ids.grant]);
        const signal = pe.projectAuthoritySignal(`workspace:${root}:${meta.ids.ws}`);
        const revocation = pe.revokeCallerGrant(root, meta.ids.ws, meta.ids.grant);
        assert.equal(signal.aborted, true);
        await revocation;
        const request = { workspaceId: meta.ids.ws, root: maximum.root, operation: 'check' as const, relative: 'src/a.ts', profile: maximum.grants[0].source === 'caller' ? (maximum.grants[0].grant as import('./callerAuthorityForms.js').CallerGrant).checkProfiles[0] : null, requiredInputs: ['src/a.ts'] };
        assert.equal(await pe.callerAuthorityAtRoot(root, maximum, request), false);
    }
    else if (mode === 'ack-fail' || mode === 'retry' || mode === 'decline') {
        const d = await pe.decideCallerAccess(root, input, async () => meta.target);
        const granted = await pe.readCallerPermissions(root);
        assert.equal(granted.callerDecisions!.length, 1);
        assert.equal(granted.callerGrants!.length, mode === 'decline' ? 1 : 2);
        assert.deepEqual(await pe.decideCallerAccess(root, input, async () => { throw new Error('duplicate must not retarget'); }), d);
        assert.equal((await pe.readCallerPermissions(root)).revision, granted.revision);
        await assert.rejects(pe.decideCallerAccess(root, { ...input, decision: mode === 'decline' ? 'accept' : 'decline' }, async () => meta.target), /DECISION_CONFLICT/);
        if (mode === 'ack-fail') {
            armed = true;
            await assert.rejects(foundation.acknowledgeCallerDecision(root, d), /SYNC_FAILURE/);
            assert.equal(await fs.readFile(path.join(root, 'coding/store.json'), 'utf8'), beforeCode);
            assert.equal((await pe.readCallerPermissions(root)).callerDecisions!.length, 1);
            assert.equal(code.workspaceRecoveryOwnerFailed(), true);
        }
        else {
            await foundation.acknowledgeCallerDecision(root, d);
            const a = (await code.readCodingWorkspaceStore(root)).caller!.access[0];
            assert.equal(a.ackDigest, callerHash(d));
            assert.equal(a.state, mode === 'decline' ? 'declined' : 'accepted');
            await foundation.acknowledgeCallerDecision(root, d);
            if (mode === 'decline')
                await pe.pruneCallerDecision(root, a.id, a.ackDigest!);
        }
    }
    else if (mode === 'prune-fail' || mode === 'prune-retry') {
        const a = (await code.readCodingWorkspaceStore(root)).caller!.access[0];
        assert.ok(a.ackDigest);
        if (mode === 'prune-fail') {
            armed = true;
            await assert.rejects(pe.pruneCallerDecision(root, a.id, a.ackDigest), /SYNC_FAILURE/);
            assert.equal((await pe.readCallerPermissions(root)).callerDecisions!.length, 1);
        }
        else {
            await pe.pruneCallerDecision(root, a.id, a.ackDigest);
            await pe.pruneCallerDecision(root, a.id, a.ackDigest);
            assert.equal((await pe.readCallerPermissions(root)).callerDecisions!.length, 0);
            assert.equal((await pe.readCallerPermissions(root)).callerGrants!.length, 2);
        }
    }
    if (['decline', 'prune-retry'].includes(mode))
        await foundation.validateCallerFoundation(root, true);
    else
        await assert.rejects(foundation.validateCallerFoundation(root, true), /CALLER_UNRESOLVED|ACCESS_UNRESOLVED/); // acknowledged checkpoints are inert, never a new loop
    const runtime = await (await import('./agentSessions.js')).recoverAgentSessions(root);
    assert.equal(runtime[0].runnable, false);
    console.log(JSON.stringify({ mode, peRevision: (await pe.readCallerPermissions(root)).revision, grantCount: (await pe.readCallerPermissions(root)).callerGrants!.length, autorun: false }));
}
