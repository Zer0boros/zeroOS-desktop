import {parseCallerSettlement,validateCallerSettlementGraph,callerHistoryInert,type CallerSettlement} from './codingCallerSettlementForms.js';
import {parseCallerResource,type CallerResource} from './codingCallerResourceForms.js';
import { parseCheckRecovery, validateCheckRecoveryGraph, checkRecoveredReleased, callerRecoveryInert, type CheckRecovery } from './codingDjobRecoveryForms.js';
/** Coding V5 caller/history codecs. CHECK recovery remains Run34-owned. */
import { parseCheckJob, checkResourceDigest, type CheckJob } from "./codingDjobForms.js";
import { workspaceHash, type WorkspaceFields, type WorkspaceRecoveryFields, workspaceRelative } from './codingWorkspaceForms.js';
import { callerObject as obj, callerRequire as must, callerInteger as num, callerText as text, callerDigest as digest, callerRefs, parseCallerRef, parseCallerSelection, parseCallerReservation, parseCallerBudget, parseCallerTarget, parseCallerId, callerHash, CALLER_OUTCOMES, type CallerRef, type CallerSelection, type CallerReservation, type CallerBudget, type CallerOutcome, type CallerTarget } from './callerContracts.js';
import { parseCallerDecision, type CallerDecision } from './callerAuthorityForms.js';
export type CallerCheckpoint = {
    reason: 'model_requested' | CallerOutcome;
    summaryRef: CallerRef | null;
    completedEvidenceRefs: CallerRef[];
    unresolvedRefs: CallerRef[];
    nextAction: 'continue' | 'recovery' | 'select_model' | 'none';
};
export function parseCallerCheckpoint(v: unknown): CallerCheckpoint {
    const o = obj(v, ['reason', 'summaryRef', 'completedEvidenceRefs', 'unresolvedRefs', 'nextAction']);
    must([...CALLER_OUTCOMES, 'model_requested'].includes(o.reason as never));
    if (o.summaryRef !== null)
        parseCallerRef(o.summaryRef, 'coding');
    callerRefs(o.completedEvidenceRefs);
    callerRefs(o.unresolvedRefs);
    must(['continue', 'recovery', 'select_model', 'none'].includes(String(o.nextAction)) && Buffer.byteLength(JSON.stringify(o)) <= 16384, 'CHECKPOINT');
    return structuredClone(o) as CallerCheckpoint;
}
export type CallerExecution = {
    kind: 'caller-execution';
    version: 1;
    id: string;
    threadId: string;
    turnId: string;
    sessionId: string;
    incarnation: string;
    selection: CallerSelection;
    frozenAuthorityRef: CallerRef;
    previousExecutionRef: CallerRef | null;
    reason: 'owner_request' | 'follow_up' | 'continue';
    phase: 'admitted' | 'running' | 'settling' | 'terminal';
    outcome: CallerOutcome | null;
    publicAnswerRef: CallerRef | null;
    checkpointRef: CallerRef | null;
    evidenceRefs: CallerRef[];
    pendingAccessId: string | null;
    jobIds: string[];
    resourceIds: string[];
    budget: CallerBudget;
    reservedCapacity: CallerReservation;
    publication: {
        proposedOutcome: CallerOutcome | null;
        proposalSha: string | null;
        runtimeTerminalSha: string | null;
        acknowledged: boolean;
    };
};
export function callerSubmissionSha(requestSha: string, selection: CallerSelection) { return callerHash({ requestSha, selection: parseCallerSelection(selection) }); }
export function callerProposalSha(e: CallerExecution) { return callerHash({ executionId: e.id, outcome: e.publication.proposedOutcome ?? e.outcome, publicAnswerRef: e.publicAnswerRef, checkpointRef: e.checkpointRef, evidenceRefs: e.evidenceRefs, budget: e.budget }); }
export function parseCallerExecution(v: unknown): CallerExecution {
    const e = obj(v, ['kind', 'version', 'id', 'threadId', 'turnId', 'sessionId', 'incarnation', 'selection', 'frozenAuthorityRef', 'previousExecutionRef', 'reason', 'phase', 'outcome', 'publicAnswerRef', 'checkpointRef', 'evidenceRefs', 'pendingAccessId', 'jobIds', 'resourceIds', 'budget', 'reservedCapacity', 'publication']);
    must(e.kind === 'caller-execution' && e.version === 1);
    for (const k of ['id', 'threadId', 'turnId', 'sessionId', 'incarnation'])
        parseCallerId(e[k]);
    parseCallerSelection(e.selection);
    parseCallerRef(e.frozenAuthorityRef, 'runtime');
    if (e.previousExecutionRef !== null)
        parseCallerRef(e.previousExecutionRef, 'coding');
    must(['owner_request', 'follow_up', 'continue'].includes(String(e.reason)) && ['admitted', 'running', 'settling', 'terminal'].includes(String(e.phase)));
    must(e.outcome === null || CALLER_OUTCOMES.includes(e.outcome as CallerOutcome));
    must((e.phase === 'terminal') === (e.outcome !== null), 'PHASE');
    for (const k of ['publicAnswerRef', 'checkpointRef'])
        if (e[k] !== null)
            parseCallerRef(e[k], 'coding');
    callerRefs(e.evidenceRefs);
    if (e.pendingAccessId !== null)
        parseCallerId(e.pendingAccessId);
    for (const k of ['jobIds', 'resourceIds'])
        { must(Array.isArray(e[k]) && (e[k] as unknown[]).length <= (k==='jobIds'?3:19), 'JOB_BOUND'); (e[k] as unknown[]).forEach(parseCallerId); must(new Set(e[k] as string[]).size === (e[k] as string[]).length, 'JOB_DUPLICATE'); }
    parseCallerBudget(e.budget);
    const reserve = parseCallerReservation(e.reservedCapacity);
    const p = obj(e.publication, ['proposedOutcome', 'proposalSha', 'runtimeTerminalSha', 'acknowledged']);
    for (const k of ['proposalSha', 'runtimeTerminalSha'])
        if (p[k] !== null)
            digest(p[k]);
    must(typeof p.acknowledged === 'boolean');
    must(p.proposedOutcome === null || CALLER_OUTCOMES.includes(p.proposedOutcome as CallerOutcome));
    must((p.proposalSha !== null) === (p.proposedOutcome !== null), 'PROPOSAL');
    if (e.phase === 'admitted' || e.phase === 'running')
        must(p.proposedOutcome === null && !p.acknowledged && p.runtimeTerminalSha === null, 'PROPOSAL');
    if (e.phase === 'settling')
        must(p.proposedOutcome !== null && !p.acknowledged, 'PROPOSAL');
    if (p.proposalSha !== null)
        must(p.proposalSha === callerProposalSha(e as unknown as CallerExecution), 'PROPOSAL');
    if (p.acknowledged)
        must(e.phase === 'terminal' && p.proposedOutcome === e.outcome && p.runtimeTerminalSha !== null && p.proposalSha !== null);
    if (reserve.released)
        must(p.acknowledged, 'RELEASE');
    if (e.outcome === 'completed')
        must(e.publicAnswerRef !== null && e.checkpointRef === null && p.acknowledged, 'COMPLETION');
    return structuredClone(e) as CallerExecution;
}
export type CallerAccess = {
    kind: 'caller-access';
    version: 1;
    id: string;
    threadId: string;
    turnId: string;
    executionId: string;
    callId: string;
    requestDigest: string;
    target: CallerTarget;
    extent: 'file' | 'subtree';
    operation: 'read' | 'create' | 'edit' | 'check';
    profileId: string | null;
    reason: string;
    sourcePeRevision: number;
    state: 'pending' | 'accepted' | 'declined';
    decisionRef: CallerDecision | null;
    ackDigest: string | null;
};
export function callerAccessDigest(a: Omit<CallerAccess, 'requestDigest' | 'state' | 'decisionRef' | 'ackDigest'>) { return callerHash(a); }
export function parseCallerAccess(v: unknown): CallerAccess {
    const a = obj(v, ['kind', 'version', 'id', 'threadId', 'turnId', 'executionId', 'callId', 'requestDigest', 'target', 'extent', 'operation', 'profileId', 'reason', 'sourcePeRevision', 'state', 'decisionRef', 'ackDigest']);
    must(a.kind === 'caller-access' && a.version === 1);
    for (const k of ['id', 'threadId', 'turnId', 'executionId', 'callId'])
        parseCallerId(a[k]);
    parseCallerTarget(a.target);
    must(['file', 'subtree'].includes(String(a.extent)) && ['read', 'create', 'edit', 'check'].includes(String(a.operation)));
    if (a.operation === 'check')
        text(a.profileId);
    else
        must(a.profileId === null);
    text(a.reason, 1024);
    num(a.sourcePeRevision);
    must(['pending', 'accepted', 'declined'].includes(String(a.state)));
    const { requestDigest, state, decisionRef, ackDigest, ...immutable } = a;
    digest(requestDigest);
    must(requestDigest === callerHash(immutable), 'ACCESS_DIGEST');
    if (state === 'pending')
        must(decisionRef === null && ackDigest === null);
    else {
        const d = parseCallerDecision(decisionRef);
        must(d.requestId === a.id && d.requestDigest === requestDigest && d.targetDigest === callerHash(a.target) && d.sourceRevision >= Number(a.sourcePeRevision) && (state === 'accepted' ? d.decision === 'accept' : d.decision === 'decline') && ackDigest === callerHash(d), 'ACK');
    }
    return structuredClone(a) as CallerAccess;
}
export type CallerEvidence = {
    kind: 'caller-evidence';
    version: 1;
    id: string;
    turnId: string;
    scopeRef: CallerRef;
    source: {
        rootRef: CallerRef;
        relative: string;
        dev: number;
        ino: number;
        size: number;
        mtime: number;
        ctime: number;
        sha256: string;
    };
    extraction: {
        kind: 'text' | 'html' | 'pdf' | 'docx';
        sha256: string;
    };
    coverage: {
        kind: 'byte-range' | 'text-lines' | 'pdf-pages' | 'docx-paragraphs' | 'directory-page';
        start: number;
        end: number;
        total: number | null;
        complete: boolean;
    };
    contentRefs: CallerRef[];
    cursor: string | null;
    limitations: string[];
    createdAt: number;
};
export function parseCallerEvidence(v: unknown): CallerEvidence {
    const e = obj(v, ['kind', 'version', 'id', 'turnId', 'scopeRef', 'source', 'extraction', 'coverage', 'contentRefs', 'cursor', 'limitations', 'createdAt']);
    must(e.kind === 'caller-evidence' && e.version === 1);
    parseCallerId(e.id);
    parseCallerId(e.turnId);
    parseCallerRef(e.scopeRef, 'pe');
    const s = obj(e.source, ['rootRef', 'relative', 'dev', 'ino', 'size', 'mtime', 'ctime', 'sha256']);
    parseCallerRef(s.rootRef, 'coding');
    if (s.relative !== '' || (e.coverage as Record<string, unknown>).kind !== 'directory-page')
        workspaceRelative(s.relative);
    for (const k of ['dev', 'ino', 'size', 'mtime', 'ctime'])
        num(s[k]);
    num(s.size, 1048576);
    digest(s.sha256);
    const x = obj(e.extraction, ['kind', 'sha256']);
    must(['text', 'html', 'pdf', 'docx'].includes(String(x.kind)));
    digest(x.sha256);
    const c = obj(e.coverage, ['kind', 'start', 'end', 'total', 'complete']);
    must(['byte-range', 'text-lines', 'pdf-pages', 'docx-paragraphs', 'directory-page'].includes(String(c.kind)));
    num(c.start);
    num(c.end);
    if (c.total !== null)
        num(c.total);
    must(Number(c.end) >= Number(c.start) && typeof c.complete === 'boolean' && (c.total === null || Number(c.end) <= Number(c.total)));
    callerRefs(e.contentRefs, 64, 'coding');
    if (e.cursor !== null)
        text(e.cursor, 1024);
    must(Array.isArray(e.limitations) && e.limitations.length <= 16);
    e.limitations.forEach(s => text(s, 256));
    num(e.createdAt);
    return structuredClone(e) as CallerEvidence;
}
export type CallerFields = {
    version: 1 | 2;
    settlements?: CallerSettlement[];
    executions: CallerExecution[];
    evidence: CallerEvidence[];
    access: CallerAccess[];
    checkJobs: CheckJob[];
    resources: CallerResource[];
    checkRecoveries: CheckRecovery[];
};
export function emptyCallerFields(): CallerFields { return { version: 1, executions: [], evidence: [], access: [], checkJobs: [], resources: [], checkRecoveries: [] }; }
export function parseCallerFields(v: unknown, fields: WorkspaceFields): CallerFields {
    const version=(v as {version?:unknown})?.version;
    const c = obj(v, [...Object.keys(emptyCallerFields()),...(version===2?['settlements']:[])]);
    must(c.version === 1||c.version===2);
    if(c.version===2)must(Array.isArray(c.settlements)&&c.settlements.length<=10000,'SETTLEMENT_BOUND');
    for (const k of ['executions', 'evidence', 'access', 'checkJobs', 'resources', 'checkRecoveries'])
        must(Array.isArray(c[k]) && (c[k] as unknown[]).length <= 10000);
    const result:CallerFields = { version: c.version as 1|2,...(c.version===2?{settlements:(c.settlements as unknown[]).map(parseCallerSettlement)}:{}), executions: (c.executions as unknown[]).map(parseCallerExecution), evidence: (c.evidence as unknown[]).map(parseCallerEvidence), access: (c.access as unknown[]).map(parseCallerAccess), checkJobs: (c.checkJobs as unknown[]).map(parseCheckJob), resources: (c.resources as unknown[]).map(parseCallerResource), checkRecoveries: (c.checkRecoveries as unknown[]).map(parseCheckRecovery) };
    for (const rows of [result.executions, result.evidence, result.access, result.checkJobs, result.resources, result.checkRecoveries])
        must(new Set(rows.map(r => r.id)).size === rows.length, 'DUPLICATE');
    must(new Set(result.executions.map(e => e.turnId)).size === result.executions.length, 'TURN');
    for (const e of result.executions) {
        const t = fields.threads.find(t => t.id === e.threadId), u = t?.turns.find(u => u.id === e.turnId);
        must(u && u.sessionId === e.sessionId, 'TURN');
        if (e.previousExecutionRef !== null) {
            const previous = result.executions.find(x => x.id === e.previousExecutionRef!.id);
            must(previous && previous.id !== e.id && previous.threadId === e.threadId && e.previousExecutionRef.sha256 === callerProposalSha(previous), 'CONTINUATION');
        }
        for (const ref of [e.publicAnswerRef, e.checkpointRef].filter((r): r is CallerRef => r !== null))
            must(fields.artifacts.some(a => a.sha256 === ref.id && a.sha256 === ref.sha256 && a.allocation?.state !== 'reserved'), 'CONTENT');
        if (e.pendingAccessId !== null)
            must(result.access.some(a => a.id === e.pendingAccessId && a.executionId === e.id), 'ACCESS');
    }
    for (const a of result.access) {
        const e = result.executions.find(e => e.id === a.executionId);
        must(e && e.threadId === a.threadId && e.turnId === a.turnId && e.pendingAccessId === a.id, 'ACCESS_EXECUTION');
        must(result.access.filter(x => x.executionId === e.id && x.state === 'pending').length <= 1);
    }
    for (const e of result.evidence) {
        must(result.executions.some(x => x.turnId === e.turnId), 'EVIDENCE_TURN');
        for (const r of e.contentRefs)
            must(fields.artifacts.some(a => a.sha256 === r.id && a.sha256 === r.sha256), 'CONTENT');
    }
    must(result.resources.filter(r => r.state !== 'released'&&!checkRecoveredReleased(result,r.jobId)).length <= 1, 'CHECK_SLOT');
    for (const j of result.checkJobs) {
        const e = result.executions.find(e => e.id === j.executionId), r = result.resources.find(r => r.id === j.resourceRef.id);
        const t = fields.threads.find(t => t.id === e?.threadId);
        must(e && t && t.workspaceId === j.workspaceId && e.turnId === j.turnId && e.sessionId === j.sessionId && e.incarnation === j.incarnation && e.jobIds.includes(j.id) && e.resourceIds.includes(j.resourceRef.id) && j.reservationId === e.id && callerHash(e.frozenAuthorityRef) === callerHash(j.authorityRef), 'JOB_ORIGIN');
        must(r && r.purpose==='check' && r.jobId === j.id && r.turnId === j.turnId && checkResourceDigest(r) === j.resourceRef.sha256, 'JOB_RESOURCE');
        must((j.state === 'settled') === (r.state === 'released'), 'JOB_CLEAN');
        for (const ref of [j.snapshotRef, j.resultRef, r.cleanupProofRef].filter((r): r is CallerRef => r !== null)) must(fields.artifacts.some(a => a.sha256 === ref.id && a.sha256 === ref.sha256 && a.allocation?.state !== 'reserved'), 'JOB_CONTENT');
    }
    for (const r of result.resources) { if(r.purpose==='check')must(result.checkJobs.some(j => j.id === r.jobId && j.resourceRef.id === r.id), 'RESOURCE_JOB');else must(result.executions.some(e=>e.turnId===r.turnId&&e.resourceIds.includes(r.id)), 'DOCUMENT_ORIGIN');if(r.cleanupProofRef)must(fields.artifacts.some(a=>a.sha256===r.cleanupProofRef!.sha256&&a.allocation?.state!=='reserved'),'RESOURCE_PROOF'); }
    for (const e of result.executions) must(e.jobIds.length === result.checkJobs.filter(j => j.executionId === e.id).length && e.resourceIds.length === result.resources.filter(r => r.turnId === e.turnId).length, 'JOB_INDEX');
    for (const e of result.executions) {
        const owned = result.evidence.filter(x => x.turnId === e.turnId);
        must(owned.length <= 64, 'EVIDENCE_COUNT');
        must(new Set(owned.map(x => callerHash(x.source))).size <= 16, 'SOURCE_COUNT');
        must(Buffer.byteLength(JSON.stringify({ execution: e, evidence: owned, access: result.access.filter(a => a.executionId === e.id) }, null, 2)) <= 2 * 1048576, 'METADATA_CAPACITY');
    }
    for (const e of result.executions)
        for (const r of e.evidenceRefs)
            must(result.evidence.some(x => x.id === r.id && x.turnId === e.turnId && callerHash(x) === r.sha256), 'EVIDENCE_REF');
    validateCheckRecoveryGraph(result,fields);
    validateCallerSettlementGraph(result,fields);
    return result;
}
export function callerCapacityCharge(c?: CallerFields,fields?:WorkspaceFields & Partial<WorkspaceRecoveryFields>) {
    return (c?.executions ?? []).reduce((n, e) => {
        if (e.reservedCapacity.released || callerHistoryInert(c,e.id,fields)&&!callerRecoveryInert(c,e.id))
            return n;
        const r = e.reservedCapacity;
        if(callerRecoveryInert(c,e.id)){const held=c!.checkJobs.filter(j=>j.executionId===e.id&&j.state!=='settled'&&!checkRecoveredReleased(c,j.id)).length;return {artifactBytes:n.artifactBytes+held*131072,metadataBytes:n.metadataBytes+held*65536,artifactSlots:n.artifactSlots+held*2,handoffSlots:n.handoffSlots,recoveryBytes:n.recoveryBytes+held*65536};}
        return { artifactBytes: n.artifactBytes + r.artifactBytes, metadataBytes: n.metadataBytes + r.metadataBytes, artifactSlots: n.artifactSlots + r.artifactSlots, handoffSlots: n.handoffSlots + r.handoffSlots, recoveryBytes: n.recoveryBytes + r.checkRecoveryBytes };
    }, { artifactBytes: 0, metadataBytes: 0, artifactSlots: 0, handoffSlots: 0, recoveryBytes: 0 });
}
export function assertCallerQuiescent(c?: CallerFields,fields?:WorkspaceFields & Partial<WorkspaceRecoveryFields>) {
    if (c?.checkJobs.some(j => j.state !== 'settled'&&!callerRecoveryInert(c,j.executionId)) || c?.resources.some(r => r.state !== 'released'&&!(r.purpose==='check'&&callerRecoveryInert(c,c.checkJobs.find(j=>j.id===r.jobId)!.executionId))) || c?.executions.some(e => (e.phase !== 'terminal' || !e.publication.acknowledged || !e.reservedCapacity.released)&&!callerHistoryInert(c,e.id,fields)) || c?.access.some(a => a.state === 'pending' || a.ackDigest === null))
        throw new Error('CALLER_UNRESOLVED');
}
export function callerContentReferences(c: CallerFields | undefined, turns: Set<string>) {
    const associated = new Set<string>(), surviving = new Set<string>();
    for (const e of c?.executions ?? []) {
        const set = turns.has(e.turnId) ? associated : surviving;
        for (const r of [e.publicAnswerRef, e.checkpointRef])
            if (r)
                set.add(r.sha256);
    }
    for(const r of c?.resources??[])if(r.cleanupProofRef)(turns.has(r.turnId)?associated:surviving).add(r.cleanupProofRef.sha256);
    for (const e of c?.evidence ?? [])
        for (const r of e.contentRefs)
            (turns.has(e.turnId) ? associated : surviving).add(r.sha256);
    for (const j of c?.checkJobs ?? []) {
        const r = c?.resources.find(r => r.id === j.resourceRef.id), set = turns.has(j.turnId) ? associated : surviving;
        for (const ref of [j.snapshotRef, j.resultRef, r?.cleanupProofRef]) if (ref) set.add(ref.sha256);
    }
    for(const recovery of c?.checkRecoveries??[]){const set=turns.has(recovery.turnId)?associated:surviving;for(const ref of [recovery.sources.snapshot,recovery.sources.result,recovery.resultRef])if(ref)set.add(ref.sha256);}
    return { associated, surviving };
}
export function assertCallerExpiry(c: CallerFields | undefined, turns: Set<string>, fields: WorkspaceFields & Partial<WorkspaceRecoveryFields>) {
    for(const r of c?.resources??[])if(turns.has(r.turnId))must(r.state==='released','EXPIRY_RESOURCE');
    for (const j of c?.checkJobs ?? []) if (turns.has(j.turnId)) must(j.state === 'settled' && c?.resources.find(r => r.id === j.resourceRef.id)?.state === 'released', 'EXPIRY_CHECK');
    for(const r of c?.checkRecoveries??[])must(!turns.has(r.turnId)&&!turns.has(r.sources.turn.id),'EXPIRY_CHECK_RECOVERY');
    const targetEvidence = new Set((c?.evidence ?? []).filter(e => turns.has(e.turnId)).map(e => e.id));
    for (const e of c?.executions ?? [])
        if (!turns.has(e.turnId))
            must(e.evidenceRefs.every(r => !targetEvidence.has(r.id)), 'EXPIRY_OUTSIDE_METADATA');
    for (const e of c?.executions ?? [])
        if (turns.has(e.turnId)) {
            must(e.outcome === 'completed' && e.phase === 'terminal' && e.publication.acknowledged && e.reservedCapacity.released || callerHistoryInert(c,e.id,fields), 'EXPIRY');
            const a = c?.access.find(a => a.id === e.pendingAccessId);
            must(!a || a.state !== 'pending' && a.ackDigest !== null, 'EXPIRY_ACCESS');
            must(!fields.resolutions?.some(r => r.turnId === e.turnId), 'EXPIRY_RECOVERY');
        }
}
export function callerPublicText(bytes: string) { must(bytes.length <= 16000 && Buffer.byteLength(bytes) <= 64000, 'PUBLIC_TEXT'); return workspaceHash(bytes); }
