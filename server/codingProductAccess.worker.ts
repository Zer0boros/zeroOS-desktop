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
if (mode === 'setup'||mode==='setup-check') {
    const f = callerFixture(root);
    const st = await fs.stat(root + '-workspace');
    Object.assign(f.grant.root, { path: root + '-workspace', dev: st.dev, ino: st.ino });
    const data = await io.rootIdentity(root);
    f.session.origin.dataRoot = data;
    const immutable = { kind: 'caller-access' as const, version: 1 as const, id: f.ids.access, threadId: f.ids.thread, turnId: f.ids.turn, executionId: f.ids.execution, callId: f.ids.call, target: { rootIdentity: f.grant.root, relative: 'src/a.ts', existingIdentity: { dev: 1, ino: 20 }, prospectiveParentIdentity: null }, extent: 'file' as const, operation: (mode==='setup-check'?'check':'read') as 'check'|'read', profileId: mode==='setup-check'?f.grant.checkProfiles[0].id:null, reason: 'Read one selected source', sourcePeRevision: 1 };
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
 const meta=JSON.parse(await fs.readFile(path.join(root,'fixture.json'),'utf8'));
 const evidence=await import('./codingCallerEvidence.js');mock.module(new URL('./codingCallerEvidence.ts',import.meta.url).href,{namedExports:{...evidence,observeCallerTarget:async()=>meta.target}});
 mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true}});
 const pe=await import('./permissions.js'),code=await import('./codingAgent.js');
 const before=await code.readCodingWorkspaceStore(root),a=before.caller!.access[0];const preview={operations:[a.operation],scopes:[{id:a.id,kind:a.extent,path:a.target.relative}],checkProfiles:[]};
 const input={requestId:a.id,decision:(mode==='decline'?'decline':'accept') as 'accept'|'decline',expectedRevision:a.sourcePeRevision,previewDigest:mode==='decline'?null:callerHash({request:a.requestDigest,workspace:meta.ids.ws,peRevision:a.sourcePeRevision,...preview}),confirm:true as const};
 const runtime=await fs.readFile(path.join(root,'agent-sessions/store.json'));
 assert.equal(typeof pe.decideProductCallerAccess,'function');
 if(mode==='check-refuse'){await assert.rejects(pe.decideProductCallerAccess(root,input),/PROFILE_UNAVAILABLE/);assert.equal((await pe.readCallerPermissions(root)).callerGrants!.length,1);}
 else if(mode==='tamper'){await assert.rejects(pe.decideProductCallerAccess(root,{...input,previewDigest:'a'.repeat(64)}));assert.equal((await pe.readCallerPermissions(root)).callerGrants!.length,1);}
 else if(mode==='ack-fail'){armed=true;await assert.rejects(pe.decideProductCallerAccess(root,input),/SYNC_FAILURE/);assert.equal((await pe.readCallerPermissions(root)).callerGrants!.length,2);assert.equal((await code.readCodingWorkspaceStore(root)).caller!.access[0].ackDigest,null);}
 else {const result=await pe.decideProductCallerAccess(root,input);assert.equal(result.acknowledged,true);assert.equal(result.state,mode==='decline'?'declined':'accepted');const current=await pe.readCallerPermissions(root);assert.equal(current.callerDecisions!.length,0);assert.equal(current.callerGrants!.length,mode==='decline'?1:2);const after=await code.readCodingWorkspaceStore(root);assert.deepEqual(after.caller!.executions,before.caller!.executions);assert.equal(after.caller!.executions.length,1);await assert.rejects(pe.decideProductCallerAccess(root,{...input,decision:mode==='decline'?'accept':'decline',previewDigest:mode==='decline'?'a'.repeat(64):null}));}
 assert.deepEqual(await fs.readFile(path.join(root,'agent-sessions/store.json')),runtime);
}
