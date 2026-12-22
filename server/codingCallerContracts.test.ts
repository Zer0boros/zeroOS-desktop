import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCodingStore } from './codingAgent.js';
import { parseAgentSessionStore, parseAgentSessionStoreV1 } from './agentSessionContracts.js';
import { callerFixture, completeCallerFixture } from './codingCallerFixture.js';
import { parseCallerCheckpoint, callerPublicText } from './codingCallerForms.js';
import { CALLER_RESERVATION, consumeCallerReservation, consumeCallerMetadata, callerHash } from './callerContracts.js';
import { parseCallerRuntimeSession, parseCallerGeneration, parseCallerTool } from './codingCallerRuntimeForms.js';
import { callerAuthorityAllows, parseCallerGrant, parseCallerAuthority } from './callerAuthorityForms.js';
const mutate = (o: unknown, change: (v: any) => void) => { const v = structuredClone(o); change(v); return v; };
test('exact caller execution binds one existing turn without duplicate request text', () => {
    const f = callerFixture();
    assert.deepEqual(parseCodingStore(f.coding), f.coding);
    for (const change of [(v: any) => v.caller.executions[0].turnId = f.ids.thread, (v: any) => v.caller.executions[0].sessionId = f.ids.turn, (v: any) => v.caller.executions[0].requestText = 'duplicate', (v: any) => v.caller.extra = true])
        assert.throws(() => parseCodingStore(mutate(f.coding, change)));
});
test('caller role explicitly parses provider-bearing outer V2 and refuses Workspace/null provider/V1', () => {
    const f = callerFixture(), v = { schemaVersion: 2, revision: 1, sessions: [f.session] };
    assert.deepEqual(parseAgentSessionStore(v), v);
    assert.throws(() => parseAgentSessionStoreV1(v));
    for (const change of [(v: any) => v.provider = null, (v: any) => v.roleContract.kind = 'coding-workspace-turn', (v: any) => v.provider.selectionSha = 'f'.repeat(64), (v: any) => v.origin.incarnation = f.ids.turn, (v: any) => v.generations = [{}], (v: any) => v.calls = [{}], (v: any) => v.terminalResult = {}])
        assert.throws(() => parseCallerRuntimeSession(mutate(f.session, change)));
});
test('checkpoint/public text bounds and ordinary allocation cannot consume terminal tail', () => { assert.doesNotThrow(() => callerPublicText('😀'.repeat(8000))); assert.throws(() => callerPublicText('x'.repeat(16001))); assert.throws(() => parseCallerCheckpoint({ reason: 'context_limit', summaryRef: null, completedEvidenceRefs: [], unresolvedRefs: [], nextAction: 'continue', extra: true })); const r = { ...CALLER_RESERVATION }; consumeCallerReservation(r, r.artifactBytes - r.terminalArtifactBytes, r.artifactSlots - r.terminalArtifactSlots); assert.throws(() => consumeCallerReservation(r, 1, 0)); consumeCallerReservation(r, 64000, 1, true); assert.throws(() => consumeCallerReservation(r, 100000, 1, true)); });
test('CHECK explicit profile/current-frozen intersection denies revoked/new broader/V2/foreign roots', () => { const f = callerFixture(), request = { workspaceId: f.ids.ws, root: f.grant.root, operation: 'check' as const, relative: 'src/a.ts', profile: f.grant.checkProfiles[0], requiredInputs: ['src/a.ts'] }; assert.equal(callerAuthorityAllows(f.maximum, f.pe, request), true); assert.equal(callerAuthorityAllows(f.maximum, { ...f.pe, callerGrants: [{ ...f.grant, revokedAt: 2 }] }, request), false); assert.equal(callerAuthorityAllows(f.maximum, { ...f.pe, callerGrants: [{ ...f.grant, revision: 2, scopes: [...f.grant.scopes, { id: 'extra', kind: 'subtree', path: 'other' }] }] }, { ...request, relative: 'other/a.ts' }), false); assert.equal(callerAuthorityAllows(f.maximum, f.pe, { ...request, root: { ...f.grant.root, ino: 99 } }), false); assert.equal(callerAuthorityAllows(f.maximum, f.pe, { ...request, requiredInputs: ['outside/config.json'] }), false); assert.throws(() => parseCallerGrant({ ...f.grant, operations: ['read'], checkProfiles: f.grant.checkProfiles })); assert.throws(() => parseCallerAuthority({ callerGrants: [], callerDecisions: Array(129).fill({}) }, 1)); const changed = { ...f.grant, checkProfiles: [{ ...f.grant.checkProfiles[0], sha256: 'b'.repeat(64) }] }; assert.equal(callerAuthorityAllows(f.maximum, { ...f.pe, callerGrants: [changed] }, request), false); });
test('generation/tool codecs reject inconsistent attempt/result and unknown fields', () => { assert.throws(() => parseCallerGeneration({})); assert.throws(() => parseCallerTool({})); const f = callerFixture(); assert.throws(() => parseCallerRuntimeSession({ ...f.session, unknown: true })); assert.notEqual(callerHash(f.session.provider), callerHash(f.execution.selection)); });
test('caller persisted lifecycle and budget must agree with its event/generation evidence', () => { const f = callerFixture(); assert.throws(() => parseCallerRuntimeSession({ ...f.session, lifecycle: 'running' })); assert.throws(() => parseCallerRuntimeSession({ ...f.session, budget: { ...f.session.budget, generations: 1 } })); assert.throws(() => parseCallerRuntimeSession({ ...f.session, events: [{ ...f.session.events[0], reason: 'owner_request' }] })); });
test('prospective caller reservation refuses near-cap state which unchanged V4 can still parse', () => {
    const f = callerFixture();
    for (let i = 0; i < 6800; i++) {
        const sha = i.toString(16).padStart(64, '0');
        f.coding.artifacts.push({ sha256: sha, kind: 'read', bytes: 8192, relative: `coding/tasks/workspace-artifacts/${sha}` });
    }
    const { caller, ...old } = f.coding;
    assert.ok(caller);
    assert.doesNotThrow(() => parseCodingStore({ ...old, schemaVersion: 4 }));
    const before = JSON.stringify(f.coding);
    assert.throws(() => parseCodingStore(f.coding), /CALLER_CAPACITY/);
    assert.equal(JSON.stringify(f.coding), before);
});
test('PE capacity codecs accept 128 exact handoffs and refuse 129 or 1025 grants', () => { const f = callerFixture(); const decisions = Array.from({ length: 128 }, () => ({ kind: 'caller-decision', version: 1, id: `pd_${crypto.randomUUID()}`, requestId: `ca_${crypto.randomUUID()}`, requestDigest: 'a'.repeat(64), decision: 'accept', principal: 'local-owner', sourceRevision: 0, resultRevision: 1, targetDigest: 'b'.repeat(64), grantRef: { owner: 'pe', id: f.grant.id, sha256: callerHash(f.grant) }, at: 1 })); assert.equal(parseCallerAuthority({ callerGrants: [f.grant], callerDecisions: decisions }, 1).callerDecisions.length, 128); assert.throws(() => parseCallerAuthority({ callerGrants: [f.grant], callerDecisions: [...decisions, { ...decisions[0], requestId: `ca_${crypto.randomUUID()}` }] }, 1), /PE_CAPACITY/); assert.throws(() => parseCallerAuthority({ callerGrants: Array(1025).fill(f.grant), callerDecisions: [] }, 1), /PE_CAPACITY/); });
test('Coding metadata reserve preserves terminal tail and bad profile authority cannot borrow another scope', () => { const r = { ...CALLER_RESERVATION }; consumeCallerMetadata(r, r.metadataBytes - r.terminalMetadataBytes); assert.throws(() => consumeCallerMetadata(r, 1)); consumeCallerMetadata(r, 16384, true); const f = callerFixture(), g = structuredClone(f.grant); g.id = `cg_${crypto.randomUUID()}`; g.scopes = [{ id: 'other', kind: 'subtree', path: 'other' }]; g.checkProfiles = [{ ...g.checkProfiles[0], id: 'another', inputScopeIds: ['other'] }]; const max = { ...f.maximum, grants: [...f.maximum.grants, { source: 'caller' as const, grant: g }] }; assert.equal(callerAuthorityAllows(max, { callerGrants: [f.grant, g] }, { workspaceId: f.ids.ws, root: f.grant.root, operation: 'check', relative: 'other/a.ts', profile: f.grant.checkProfiles[0], requiredInputs: ['other/a.ts'] }), false); });
test('read-only V2 compatibility authority never acquires CHECK', () => { const f = callerFixture(), g = { id: `ac_${crypto.randomUUID()}`, workspaceId: f.ids.ws, root: f.grant.root, scopes: [{ kind: 'subtree' as const, path: 'src' }], operations: ['read', 'create', 'edit'] as ('read' | 'create' | 'edit')[], grantedAt: 1, revokedAt: null, revision: 1 }; const frozen = { workspaceId: f.ids.ws, root: f.grant.root, grants: [{ source: 'workspace' as const, grant: g }] }, current = { workspaceGrants: [g] }; const request = { workspaceId: f.ids.ws, root: f.grant.root, relative: 'src/a.ts', operation: 'read' as const, profile: null, requiredInputs: [] }; assert.equal(callerAuthorityAllows(frozen, current, request), true); assert.equal(callerAuthorityAllows(frozen, current, { ...request, operation: 'check', profile: f.grant.checkProfiles[0] }), false); });
test('valid generation and normalized tool forms reject contradictory attempts, counters and injected mechanics', () => {
    const f = callerFixture();
    completeCallerFixture(f, 'answer', callerHash('answer'));
    const g = f.session.generations[0];
    assert.deepEqual(parseCallerGeneration(g), g);
    for (const change of [(v: any) => v.dispatch = 'not_attempted', (v: any) => v.tokenAdmission.inputTokens = 10000, (v: any) => v.tokenAdmission.outputReserve = 4097, (v: any) => v.settledAt = 0, (v: any) => v.executable = '/bin/sh'])
        assert.throws(() => parseCallerGeneration(mutate(g, change)));
    const c = { id: f.ids.call, token: 'one-use', generationId: g.id, family: 'READ', operation: 'file', requestRef: g.responseRef, requestSha: g.responseRef!.sha256, authorityRef: f.execution.frozenAuthorityRef, dispatch: 'attempted', settlement: 'confirmed', resultRef: g.responseRef, resultSha: g.responseRef!.sha256, reason: 'canonical_result', executor: { executorId: 'synthetic', buildId: null } };
    assert.deepEqual(parseCallerTool(c), c);
    for (const change of [(v: any) => v.operation = 'shell', (v: any) => v.resultSha = 'f'.repeat(64), (v: any) => v.authorityRef.owner = 'pe', (v: any) => v.argv = ['rm']])
        assert.throws(() => parseCallerTool(mutate(c, change)));
});
