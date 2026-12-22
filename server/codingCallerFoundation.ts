import {callerHistoryInert} from './codingCallerSettlementForms.js';
import { effectiveCheckRecovery, checkRecoveryInert, callerRecoveryInert } from './codingDjobRecoveryForms.js';
/** Read-only cross-store caller validation. Opening historical state never resumes
 * work. Mutation helpers delegate to the existing Coding/PE owners only. */
import { parseWorkspaceCheckSnapshot, checkJobSourceDigest } from './codingDjobForms.js';
import { isDeepStrictEqual } from 'node:util';
import { read } from './lifecycleStoreIO.js';
import { parseCodingStore, readCodingWorkspaceStore, allocateCodingWorkspaceArtifacts, mutateCodingWorkspaceStore } from './codingAgent.js';
import { parsePermissionStore, permissionVariant } from './permissions.js';
import { parseAgentSessionStore } from './agentSessionContracts.js';
import { isCallerSession } from './codingCallerRuntimeForms.js';
import { callerHash, callerRequire as must, consumeCallerReservation, type CallerRef } from './callerContracts.js';
import { callerPublicText, parseCallerCheckpoint, callerProposalSha, callerSubmissionSha, assertCallerQuiescent, parseCallerAccess } from './codingCallerForms.js';
import { workspaceHash, workspaceWriteSettled, scopeContains, type WorkspaceFields } from './codingWorkspaceForms.js';
import { parseCallerDecision, type CallerDecision } from './callerAuthorityForms.js';
export function callerActivationPair(codingVersion: number, permissionVersion: number) { const pair = `C${codingVersion}/PE${permissionVersion}`; return { pair, foundationCompatible: codingVersion === 5 && permissionVersion === 3, executionEnabled: codingVersion===5&&permissionVersion===3, reason: codingVersion===5&&permissionVersion===3?'CALLER_LOOP_AVAILABLE':'CALLER_PAIR_UNAVAILABLE' }; }
export async function validateCallerFoundation(root: string, clean = false) {
    const codeBytes = await read(root, 'coding/store.json'), peBytes = await read(root, 'permissions/store.json'), runtimeBytes = await read(root, 'agent-sessions/store.json');
    const code = codeBytes === null ? null : parseCodingStore(JSON.parse(codeBytes)), pe = peBytes === null ? null : parsePermissionStore(JSON.parse(peBytes)), runtime = runtimeBytes === null ? null : parseAgentSessionStore(JSON.parse(runtimeBytes));
    const pair = callerActivationPair(code?.schemaVersion ?? 1, pe ? permissionVariant(pe) : 1);
    const sessions = (runtime?.sessions ?? []).filter(isCallerSession);
    if (code?.schemaVersion !== 5) {
        must(sessions.length === 0, 'ORPHAN_RUNTIME');
        must((pe?.callerDecisions ?? []).length === 0, 'ORPHAN_DECISION');
        return pair;
    }
    must(code.caller, 'CALLER');
    if (!pair.foundationCompatible)
        must(code.caller.executions.length === 0 && code.caller.access.length === 0 && sessions.length === 0, 'MIXED_PAIR');
    const fields = code as typeof code & WorkspaceFields;
    const content = async (ref: CallerRef) => { must(ref.owner === 'coding', 'OWNER'); const a = fields.artifacts.find(a => a.sha256 === ref.id && a.sha256 === ref.sha256); must(a && a.allocation?.state !== 'reserved', 'CONTENT'); const bytes = await read(root, a.relative); must(bytes !== null && Buffer.byteLength(bytes) === a.bytes && workspaceHash(bytes) === a.sha256, 'CONTENT_BYTES'); return bytes; };
    for (const e of code.caller.executions) {
        const t = fields.threads.find(t => t.id === e.threadId)!, u = t.turns.find(u => u.id === e.turnId)!, ws = fields.workspaces.find(w => w.id === t.workspaceId)!;
        const s = sessions.find(s => s.id === e.sessionId);
        must(s && s.origin.executionId === e.id && s.origin.workspaceId === ws.id && s.origin.threadId === e.threadId && s.origin.turnId === e.turnId && s.origin.requestSha === u.requestSha && s.origin.submissionSha === callerSubmissionSha(u.requestSha, e.selection) && s.incarnation === e.incarnation, 'RUNTIME_BINDING');
        must(s.provider.selectionSha === callerHash(e.selection), 'PROVIDER');
        const maximum = s.envelope.capabilities[0].maximum;
        must(isDeepStrictEqual(maximum.root, ws.root) && e.frozenAuthorityRef.id === s.id && e.frozenAuthorityRef.sha256 === callerHash(maximum), 'FROZEN');
        for (const f of maximum.grants) {
            const current = f.source === 'caller' ? pe?.callerGrants?.find(g => g.id === f.grant.id) : pe?.workspaceGrants?.find(g => g.id === f.grant.id);
            must(current && current.workspaceId === ws.id && isDeepStrictEqual(current.root, ws.root) && current.revision >= f.grant.revision, 'PE_BINDING');
        }
        for (const job of code.caller.checkJobs.filter(j => j.executionId === e.id)) {
            must(pe && permissionVariant(pe) === 3, 'CHECK_PE3');
            const snap = parseWorkspaceCheckSnapshot(JSON.parse(await content(job.snapshotRef)));
            must(snap.workspace.id === ws.id && isDeepStrictEqual({path:snap.workspace.path,dev:snap.workspace.dev,ino:snap.workspace.ino}, ws.root) && snap.origin.threadId === e.threadId && snap.origin.turnId === e.turnId && snap.origin.executionId === e.id && snap.origin.sessionId === s.id && snap.origin.incarnation === e.incarnation && snap.authority.frozenSha === e.frozenAuthorityRef.sha256 && isDeepStrictEqual(snap.authority.profile.ref,job.profileRef), 'CHECK_SNAPSHOT');
            let manifestBytes=0;const manifest:unknown[]=[];for(const ref of snap.manifestRef){const piece=await content(ref);manifestBytes+=Buffer.byteLength(piece);const rows=JSON.parse(piece);must(Array.isArray(rows),'CHECK_MANIFEST');manifest.push(...rows);}must(manifest.length<=4096&&manifestBytes<=524288&&callerHash(manifest)===snap.manifestSha,'CHECK_MANIFEST');
            const call=s.calls.find(c=>c.family==='CHECK'&&c.requestRef.id===job.id);
            // Reservation may precede Runtime call admission; it remains unresolved.
            if(call)must(call.requestSha===checkJobSourceDigest(job)&&isDeepStrictEqual(call.authorityRef,job.authorityRef)&&(!job.release||job.release.runtimeCallId===call.id&&call.dispatch==='attempted'),'CHECK_CALL');
            if(job.resultRef){const result=JSON.parse(await content(job.resultRef));must(result.kind==='check-evidence'&&result.version===1&&result.jobId===job.id&&result.sourceSha===checkJobSourceDigest(job)&&isDeepStrictEqual(result.snapshotRef,job.snapshotRef)&&isDeepStrictEqual(result.resourceRef,job.resourceRef)&&isDeepStrictEqual(result.profileRef,job.profileRef)&&isDeepStrictEqual(result.custody,job.custody)&&isDeepStrictEqual(result.release,job.release)&&Buffer.byteLength(JSON.stringify(result))<=131072,'CHECK_RESULT');
                if(job.state==='settled')must(call&&call.settlement==='confirmed'&&isDeepStrictEqual(call.resultRef,job.resultRef)&&result.status!=='UNKNOWN'&&result.retirement.custodian===true&&result.retirement.group===true,'CHECK_SETTLED');
            }
            if(clean)must(job.state==='settled'&&code.caller.resources.find(r=>r.id===job.resourceRef.id)?.state==='released'||checkRecoveryInert(code.caller,job.id),'CHECK_UNRESOLVED');
        }
        if(clean&&callerRecoveryInert(code.caller,e.id))must(s.generations.every(g=>g.settlement==='returned'||g.dispatch==='not_attempted')&&s.calls.every(c=>c.family==='CHECK'||c.settlement==='confirmed'),'RECOVERY_CALLER_UNRESOLVED');
        if (e.publicAnswerRef !== null)
            callerPublicText(await content(e.publicAnswerRef));
        if (e.checkpointRef !== null) {
            const c = parseCallerCheckpoint(JSON.parse(await content(e.checkpointRef)));
            if (clean&&!callerHistoryInert(code.caller,e.id,fields))
                must(c.unresolvedRefs.length === 0, 'CHECKPOINT_UNRESOLVED');
            for (const ref of c.completedEvidenceRefs)
                must(code.caller.evidence.some(x => x.turnId === e.turnId && x.id === ref.id && callerHash(x) === ref.sha256), 'CHECKPOINT_EVIDENCE');
            if (c.summaryRef !== null) {
                const summary = await content(c.summaryRef);
                must(Buffer.byteLength(summary) <= 4096, 'SUMMARY');
            }
        }
        for (const evidence of code.caller.evidence.filter(x => x.turnId === e.turnId)) {
            must(evidence.source.rootRef.id === ws.id && evidence.source.rootRef.sha256 === callerHash(ws.root), 'EVIDENCE_ROOT');
            const grant = maximum.grants.find(f => f.grant.id === evidence.scopeRef.id && callerHash(f.grant) === evidence.scopeRef.sha256)?.grant;
            must(grant && grant.operations.includes('read') && scopeContains(grant.scopes, evidence.source.relative), 'EVIDENCE_SCOPE');
            for (const ref of evidence.contentRefs)
                await content(ref);
        }
        for (const call of s.calls)
            must(isDeepStrictEqual(call.authorityRef, e.frozenAuthorityRef), 'TOOL_AUTHORITY');
        if (e.publication.acknowledged) {
            must(s.terminalResult && s.terminalResult.executionId === e.id && s.terminalResult.outcome === e.outcome && s.terminalResult.codingProposalSha === callerProposalSha(e) && callerHash(s.terminalResult) === e.publication.runtimeTerminalSha && isDeepStrictEqual(s.terminalResult.publicAnswerRef, e.publicAnswerRef) && isDeepStrictEqual(s.terminalResult.checkpointRef, e.checkpointRef), 'TERMINAL');
            must(callerHash(s.terminalResult.counters) === callerHash(e.budget), 'TERMINAL_COUNTERS');
        }
        if (e.outcome === 'completed') {
            must(u.state === 'completed' && fields.reservations.find(r => r.turnId === u.id)?.state === 'released', 'COMPLETION');
            must(fields.writes.filter(w => w.turnId === u.id).every(w => workspaceWriteSettled(w) && !['intended', 'prepared', 'authorized', 'unknown', 'conflict'].includes(w.state)), 'WRITE_SETTLEMENT');
            for(const write of fields.writes.filter(w=>w.turnId===u.id)){const call=s.calls.find(c=>c.id===write.callId);must(call&&call.family==='EDIT'&&call.settlement==='confirmed'&&call.resultRef?.id===write.id&&call.resultRef.sha256===workspaceHash(JSON.stringify(write)),'CALLER_WRITE_RECEIPT');}
            must(s.calls.every(c => c.settlement === 'confirmed') && s.generations.every(g => g.settlement === 'returned'), 'SETTLEMENT');
        }
    }
    must(sessions.every(s => code.caller!.executions.some(e => e.id === s.origin.executionId && e.sessionId === s.id)), 'ORPHAN_RUNTIME');
    for (const a of code.caller.access) {
        const e = code.caller.executions.find(e => e.id === a.executionId)!, s = sessions.find(s => s.id === e.sessionId)!;
        must(s.calls.some(c => c.id === a.callId && c.family === 'ACCESS' && c.requestRef.id === a.id && c.requestSha === a.requestDigest), 'ACCESS_CALL');
        const handoff = pe?.callerDecisions?.find(d => d.requestId === a.id);
        if (a.ackDigest !== null)
            must(!handoff || callerHash(handoff) === a.ackDigest, 'PE_ACK');
        if (clean)
            must(a.state !== 'pending' && a.ackDigest !== null && !handoff, 'ACCESS_UNRESOLVED');
    }
    for (const d of pe?.callerDecisions ?? [])
        must(code.caller.access.some(a => a.id === d.requestId && a.requestDigest === d.requestDigest && callerHash(a.target) === d.targetDigest), 'DECISION_REQUEST');
    await (await import('./codingDjobRecovery.js')).validateDjobRecoveryBindings(root,fields as import('./codingAgent.js').CodingStore & WorkspaceFields,clean);
    await (await import('./codingCallerSettlement.js')).validateCallerSettlementBindings(root,fields,clean);
    if (clean)
        assertCallerQuiescent(code.caller,fields);
    return pair;
}
export async function storedCallerAnswer(root: string, input: {
    threadId: string;
    idempotencyId: string;
    submissionSha: string;
}) {
    const code = await readCodingWorkspaceStore(root);
    const turn = code.threads.find(t => t.id === input.threadId)?.turns.find(t => t.idempotencyId === input.idempotencyId);
    must(turn, 'DUPLICATE');
    const e = code.caller?.executions.find(e => e.turnId === turn.id);
    must(e && callerSubmissionSha(turn.requestSha, e.selection) === input.submissionSha, 'SUBMISSION');
    await validateCallerFoundation(root);
    const checkRecovery=code.caller!.checkJobs.filter(j=>j.executionId===e.id).map(j=>effectiveCheckRecovery(code.caller,j.id)).filter(r=>r!==undefined);if(checkRecovery.length)return {state:'uncertain' as const,outcome:'unknown' as const,executionId:e.id,recovery:checkRecovery.map(r=>({jobId:r.jobId,outcome:r.outcome,phase:r.phase,cleanup:r.cleanup.state}))};
    if (e.phase === 'settling')
        return { state: 'uncertain' as const, outcome: e.publication.proposedOutcome, executionId: e.id };
    if (e.phase !== 'terminal')
        return { state: 'active' as const, executionId: e.id };
    if (e.outcome !== 'completed')
        return { state: 'uncertain' as const, outcome: e.outcome, executionId: e.id };
    must(e.publicAnswerRef, 'ANSWER');
    const a = code.artifacts.find(a => a.sha256 === e.publicAnswerRef!.sha256)!;
    const text = await read(root, a.relative);
    must(text !== null && callerPublicText(text) === e.publicAnswerRef.sha256 && Buffer.byteLength(text) === a.bytes, 'ANSWER');
    return { state: 'completed' as const, executionId: e.id, text };
}
export async function allocateCallerContent(root: string, executionId: string, text: string, kind: 'caller-text' | 'caller-evidence' | 'check-evidence', terminal = false) {
    if (kind === 'caller-text')
        callerPublicText(text);
    const before = await readCodingWorkspaceStore(root), e = before.caller?.executions.find(e => e.id === executionId);
    must(before.schemaVersion === 5 && e, 'EXECUTION');
    const existed = new Set(before.artifacts.map(a => a.sha256));
    const [a] = await allocateCodingWorkspaceArtifacts(root, e.turnId, [{ text, kind }], (store, artifacts) => { const current = store.caller?.executions.find(e => e.id === executionId); must(current, 'EXECUTION'); const fresh = artifacts.filter(a => !existed.has(a.sha256)); consumeCallerReservation(current.reservedCapacity, fresh.reduce((n, a) => n + a.bytes, 0), fresh.length, terminal); });
    return { owner: 'coding' as const, id: a.sha256, sha256: a.sha256 };
}
export async function acknowledgeCallerDecision(root: string, receipt: CallerDecision) {
    const d = parseCallerDecision(receipt);
    await mutateCodingWorkspaceStore(root, async (store) => {
        must(store.schemaVersion === 5 && store.caller, 'VERSION');
        const a = store.caller.access.find(a => a.id === d.requestId);
        must(a && a.requestDigest === d.requestDigest && callerHash(a.target) === d.targetDigest, 'DECISION');
        if (a.ackDigest !== null) {
            must(a.ackDigest === callerHash(d), 'DECISION_CONFLICT');
            return;
        }
        const pe = await (await import('./permissions.js')).readCallerPermissions(root);
        const handoff = pe.callerDecisions?.find(p => p.requestId === a.id);
        must(handoff && callerHash(handoff) === callerHash(d), 'PE_HANDOFF');
        a.state = d.decision === 'accept' ? 'accepted' : 'declined';
        a.decisionRef = d;
        a.ackDigest = callerHash(d);
        parseCallerAccess(a);
    });
}
