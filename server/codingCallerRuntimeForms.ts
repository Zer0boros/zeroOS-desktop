/** Runtime V2's new closed, inert caller tenant. No executable admission API. */
import type { AgentEvent, Lifecycle } from './agentSessionContracts.js';
import { parseWorkspaceRoot, type WorkspaceRoot } from './codingWorkspaceForms.js';
import { callerObject as obj, callerRequire as must, callerInteger as num, callerText as text, callerDigest as digest, parseCallerRef, callerRefs, parseCallerId, parseCallerConfig, parseCallerBudget, callerHash, CALLER_OUTCOMES, type CallerRef, type CallerConfig, type CallerBudget, type CallerOutcome } from './callerContracts.js';
import { parseFrozenCallerAuthority, type FrozenCallerAuthority } from './callerAuthorityForms.js';
export type CallerOrigin = {
    kind: 'coding-caller-origin';
    version: 1;
    dataRoot: WorkspaceRoot;
    workspaceId: string;
    threadId: string;
    turnId: string;
    executionId: string;
    requestSha: string;
    submissionSha: string;
    incarnation: string;
};
export type CallerProvider = {
    provider: string;
    model: string;
    runtime: string;
    config: CallerConfig;
    selectionSha: string;
};
export type CallerTokenAdmission = {
    counterRequestId: string;
    counterDispatch: 'not_attempted' | 'attempted';
    counterSettlement: 'pending' | 'confirmed' | 'unknown' | 'cancelled_confirmed';
    inputTokens: number | null;
    capacity: number | null;
    outputReserve: number;
    wireBytes: number;
    templateIdentity: string | null;
};
export type CallerGeneration = {
    id: string;
    index: number;
    recipeRef: CallerRef;
    recipeSha: string;
    wireSha: string;
    providerSelectionSha: string;
    dispatch: 'not_attempted' | 'attempted';
    settlement: 'pending' | 'returned' | 'protocol_failed' | 'unknown' | 'cancelled_confirmed';
    responseSha: string | null;
    responseKind: 'FINAL' | 'CALL' | 'CONTINUATION_NEEDED' | null;
    responseRef: CallerRef | null;
    tokenAdmission: CallerTokenAdmission;
    startedAt: number;
    settledAt: number | null;
};
export type CallerTool = {
    id: string;
    token: string;
    generationId: string;
    family: 'READ' | 'EDIT' | 'CHECK' | 'ACCESS';
    operation: string;
    requestRef: CallerRef;
    requestSha: string;
    authorityRef: CallerRef;
    dispatch: 'not_attempted' | 'attempted';
    settlement: 'pending' | 'confirmed' | 'unknown';
    resultRef: CallerRef | null;
    resultSha: string | null;
    reason: string;
    executor: {
        executorId: string;
        buildId: string | null;
    } | null;
};
export type CallerTerminal = {
    executionId: string;
    outcome: CallerOutcome;
    codingProposalSha: string;
    publicAnswerRef: CallerRef | null;
    checkpointRef: CallerRef | null;
    unresolvedRefs: CallerRef[];
    counters: CallerBudget;
};
export type CallerRuntimeSession = {
    roleContract: {
        kind: 'coding-caller';
        version: 1;
    };
    id: string;
    origin: CallerOrigin;
    parentId: null;
    provider: CallerProvider;
    incarnation: string;
    lifecycle: Lifecycle;
    envelope: {
        principal: 'local-owner';
        approval: 'unenabled';
        capabilities: [
            {
                capability: 'coding.caller';
                operation: 'execute';
                version: 1;
                maximum: FrozenCallerAuthority;
            }
        ];
    };
    calls: CallerTool[];
    generations: CallerGeneration[];
    cancelFence: boolean;
    revision: number;
    createdAt: number;
    updatedAt: number;
    terminalResult: CallerTerminal | null;
    events: AgentEvent[];
    budget: CallerBudget;
    reservedBytes: number;
};
export function isCallerSession(v: unknown): v is CallerRuntimeSession { return !!v && typeof v === 'object' && 'roleContract' in v && !!v.roleContract && typeof v.roleContract === 'object' && 'kind' in v.roleContract && v.roleContract.kind === 'coding-caller'; }
export function parseCallerOrigin(v: unknown): CallerOrigin {
    const o = obj(v, ['kind', 'version', 'dataRoot', 'workspaceId', 'threadId', 'turnId', 'executionId', 'requestSha', 'submissionSha', 'incarnation']);
    must(o.kind === 'coding-caller-origin' && o.version === 1);
    parseWorkspaceRoot(o.dataRoot);
    for (const k of ['workspaceId', 'threadId', 'turnId', 'executionId', 'incarnation'])
        parseCallerId(o[k]);
    digest(o.requestSha);
    digest(o.submissionSha);
    return structuredClone(o) as CallerOrigin;
}
export function parseCallerProvider(v: unknown): CallerProvider {
    const p = obj(v, ['provider', 'model', 'runtime', 'config', 'selectionSha']);
    for (const k of ['provider', 'model', 'runtime'])
        text(p[k], 256);
    const config = parseCallerConfig(p.config);
    digest(p.selectionSha);
    must(p.selectionSha === callerHash({ provider: p.provider, model: p.model, runtime: p.runtime, ...config }), 'SELECTION');
    return structuredClone(p) as CallerProvider;
}
export function parseCallerGeneration(v: unknown): CallerGeneration {
    const g = obj(v, ['id', 'index', 'recipeRef', 'recipeSha', 'wireSha', 'providerSelectionSha', 'dispatch', 'settlement', 'responseSha', 'responseKind', 'responseRef', 'tokenAdmission', 'startedAt', 'settledAt']);
    parseCallerId(g.id);
    num(g.index, 16);
    must(Number(g.index) > 0);
    parseCallerRef(g.recipeRef);
    for (const k of ['recipeSha', 'wireSha', 'providerSelectionSha'])
        digest(g[k]);
    must((g.recipeRef as CallerRef).sha256 === g.recipeSha);
    must(['not_attempted', 'attempted'].includes(String(g.dispatch)) && ['pending', 'returned', 'protocol_failed', 'unknown', 'cancelled_confirmed'].includes(String(g.settlement)));
    if (g.responseSha !== null)
        digest(g.responseSha);
    if (g.responseRef !== null)
        parseCallerRef(g.responseRef, 'coding');
    must(g.responseKind === null || ['FINAL', 'CALL', 'CONTINUATION_NEEDED'].includes(String(g.responseKind)));
    num(g.startedAt);
    if (g.settledAt !== null) {
        num(g.settledAt);
        must(Number(g.settledAt) >= Number(g.startedAt));
    }
    must((g.settlement === 'pending') === (g.settledAt === null));
    if (g.dispatch === 'not_attempted')
        must(g.responseSha === null && g.responseKind === null && g.responseRef === null && ['pending', 'cancelled_confirmed'].includes(String(g.settlement)));
    if (g.settlement === 'returned')
        must(g.dispatch === 'attempted' && g.responseSha !== null && g.responseKind !== null && g.responseRef !== null);
    const t = obj(g.tokenAdmission, ['counterRequestId', 'counterDispatch', 'counterSettlement', 'inputTokens', 'capacity', 'outputReserve', 'wireBytes', 'templateIdentity']);
    text(t.counterRequestId);
    must(['not_attempted', 'attempted'].includes(String(t.counterDispatch)) && ['pending', 'confirmed', 'unknown', 'cancelled_confirmed'].includes(String(t.counterSettlement)));
    for (const k of ['inputTokens', 'capacity'])
        if (t[k] !== null)
            num(t[k]);
    num(t.outputReserve, 4096);
    must(Number(t.outputReserve) > 0);
    num(t.wireBytes, 131072);
    if (t.templateIdentity !== null)
        text(t.templateIdentity, 256);
    if (t.counterSettlement === 'confirmed')
        must(t.inputTokens !== null);
    if(g.dispatch==='attempted')must(t.counterSettlement==='confirmed'&&t.capacity!==null&&Number(t.inputTokens)+Number(t.outputReserve)<=Number(t.capacity),'DISPATCH_TOKEN_ADMISSION');
    return structuredClone(g) as CallerGeneration;
}
export function parseCallerTool(v: unknown): CallerTool {
    const c = obj(v, ['id', 'token', 'generationId', 'family', 'operation', 'requestRef', 'requestSha', 'authorityRef', 'dispatch', 'settlement', 'resultRef', 'resultSha', 'reason', 'executor']);
    parseCallerId(c.id);
    parseCallerId(c.generationId);
    text(c.token);
    must(['READ', 'EDIT', 'CHECK', 'ACCESS'].includes(String(c.family)));
    const ops: Record<string, string[]> = { READ: ['file', 'list'], EDIT: ['create', 'edit'], CHECK: ['run'], ACCESS: ['propose'] };
    must(ops[String(c.family)].includes(String(c.operation)));
    parseCallerRef(c.requestRef, 'coding');
    digest(c.requestSha);
    must((c.requestRef as CallerRef).sha256 === c.requestSha);
    parseCallerRef(c.authorityRef, 'runtime');
    must(['not_attempted', 'attempted'].includes(String(c.dispatch)) && ['pending', 'confirmed', 'unknown'].includes(String(c.settlement)));
    if (c.resultRef !== null)
        parseCallerRef(c.resultRef, 'coding');
    if (c.resultSha !== null)
        digest(c.resultSha);
    must((c.resultRef === null) === (c.resultSha === null));
    if (c.resultRef !== null)
        must((c.resultRef as CallerRef).sha256 === c.resultSha);
    if (c.settlement === 'confirmed')
        must(c.resultRef !== null);
    if (c.settlement === 'unknown')
        must(c.dispatch === 'attempted');
    text(c.reason, 1024);
    if (c.executor !== null) {
        const e = obj(c.executor, ['executorId', 'buildId']);
        text(e.executorId, 240);
        if (e.buildId !== null)
            text(e.buildId, 240);
    }
    return structuredClone(c) as CallerTool;
}
export function parseCallerTerminal(v: unknown): CallerTerminal {
    const t = obj(v, ['executionId', 'outcome', 'codingProposalSha', 'publicAnswerRef', 'checkpointRef', 'unresolvedRefs', 'counters']);
    parseCallerId(t.executionId);
    must(CALLER_OUTCOMES.includes(t.outcome as CallerOutcome));
    digest(t.codingProposalSha);
    for (const k of ['publicAnswerRef', 'checkpointRef'])
        if (t[k] !== null)
            parseCallerRef(t[k], 'coding');
    callerRefs(t.unresolvedRefs);
    parseCallerBudget(t.counters);
    if (t.outcome === 'completed')
        must(t.publicAnswerRef !== null && t.checkpointRef === null && (t.unresolvedRefs as unknown[]).length === 0);
    return structuredClone(t) as CallerTerminal;
}
export function parseCallerRuntimeSession(v: unknown): CallerRuntimeSession {
    const s = obj(v, ['roleContract', 'id', 'origin', 'parentId', 'provider', 'incarnation', 'lifecycle', 'envelope', 'calls', 'generations', 'cancelFence', 'revision', 'createdAt', 'updatedAt', 'terminalResult', 'events', 'budget', 'reservedBytes']);
    const r = obj(s.roleContract, ['kind', 'version']);
    must(r.kind === 'coding-caller' && r.version === 1);
    parseCallerId(s.id);
    const origin = parseCallerOrigin(s.origin);
    parseCallerId(s.incarnation);
    must(origin.incarnation === s.incarnation && s.parentId === null);
    const provider = parseCallerProvider(s.provider);
    const e = obj(s.envelope, ['principal', 'approval', 'capabilities']);
    must(e.principal === 'local-owner' && e.approval === 'unenabled' && Array.isArray(e.capabilities) && e.capabilities.length === 1);
    const cap = obj(e.capabilities[0], ['capability', 'operation', 'version', 'maximum']);
    must(cap.capability === 'coding.caller' && cap.operation === 'execute' && cap.version === 1);
    const maximum = parseFrozenCallerAuthority(cap.maximum);
    must(maximum.workspaceId === origin.workspaceId);
    must(['admitted', 'running', 'cancelling', 'completed', 'cancelled', 'failed', 'interrupted'].includes(String(s.lifecycle)) && typeof s.cancelFence === 'boolean');
    num(s.createdAt);
    num(s.updatedAt);
    must(Number(s.updatedAt) >= Number(s.createdAt));
    num(s.reservedBytes, 1048576);
    parseCallerBudget(s.budget);
    must(Array.isArray(s.generations) && s.generations.length <= 16 && Array.isArray(s.calls) && s.calls.length <= 15 && Array.isArray(s.events) && s.events.length > 0 && s.events.length <= 256);
    const gens = s.generations.map(parseCallerGeneration), calls = s.calls.map(parseCallerTool);
    must(new Set(gens.map(g => g.id)).size === gens.length && new Set(calls.map(c => c.id)).size === calls.length);
    gens.forEach((g, i) => must(g.index === i + 1 && g.providerSelectionSha === provider.selectionSha));
    must(calls.every(c => gens.some(g => g.id === c.generationId && g.responseKind === 'CALL')));
    must(new Set(calls.map(c => c.generationId)).size === calls.length && calls.filter(c => c.family === 'CHECK').length <= 3);
    for (const [i, row] of s.events.entries()) {
        const event = obj(row, ['id', 'order', 'kind', 'reason', 'at', 'callId', 'result', 'executor']);
        parseCallerId(event.id);
        must(event.order === i + 1);
        num(event.at);
        must(Number(event.at) >= Number(s.createdAt) && Number(event.at) <= Number(s.updatedAt));
        must(event.result === null && event.executor === null, 'REFERENCE_EVENTS');
        must(event.callId === null || calls.some(c => c.id === event.callId));
        text(event.reason, 128);
        must(['ENVELOPE_ADMITTED', 'RUNNING', 'MODEL_REQUESTED', 'MODEL_RETURNED', 'REQUESTED', 'ATTEMPTED', 'COMPLETED', 'FAILED', 'UNKNOWN', 'CANCEL_REQUESTED', 'CANCEL_SETTLED', 'SESSION_COMPLETED', 'SESSION_FAILED', 'INTERRUPTED'].includes(String(event.kind)));
        if (i === 0)
            must(event.kind === 'ENVELOPE_ADMITTED' && event.reason === 'record_admitted' && event.at === s.createdAt);
    }
    let life: Lifecycle = 'admitted', fenced = false, modelRequested = 0, modelReturned = 0;
    const callStates = new Map<string, string>();
    const reasons: Record<string, string[]> = { ENVELOPE_ADMITTED: ['record_admitted'], RUNNING: ['execution_started'], MODEL_REQUESTED: ['call_requested'], MODEL_RETURNED: ['canonical_result'], REQUESTED: ['call_requested'], ATTEMPTED: ['execution_started'], COMPLETED: ['canonical_result'], FAILED: ['execution_failed', 'invalid_result'], UNKNOWN: ['process_interrupted'], CANCEL_REQUESTED: ['owner_request'], CANCEL_SETTLED: ['cancel_settled'], SESSION_COMPLETED: ['canonical_result'], SESSION_FAILED: ['execution_failed', 'invalid_result'], INTERRUPTED: ['process_interrupted'] };
    for (const ev of s.events as unknown as AgentEvent[]) {
        must(reasons[ev.kind]?.includes(ev.reason), 'EVENT_REASON');
        if (ev.kind === 'RUNNING') {
            must(life === 'admitted');
            life = 'running';
        }
        else if (ev.kind === 'CANCEL_REQUESTED') {
            must(['admitted', 'running'].includes(life));
            life = 'cancelling';
            fenced = true;
        }
        else if (ev.kind === 'CANCEL_SETTLED') {
            must(life === 'cancelling');
            life = 'cancelled';
        }
        else if (ev.kind === 'SESSION_COMPLETED') {
            must(life === 'running');
            life = 'completed';
        }
        else if (ev.kind === 'SESSION_FAILED') {
            must(['admitted', 'running', 'cancelling'].includes(life));
            life = 'failed';
        }
        else if (ev.kind === 'INTERRUPTED') {
            must(['admitted', 'running', 'cancelling'].includes(life));
            life = 'interrupted';
        }
        else if (ev.kind === 'MODEL_REQUESTED') {
            must(life === 'running');
            modelRequested++;
        }
        else if (ev.kind === 'MODEL_RETURNED') {
            must(life === 'running' || life === 'cancelling');
            modelReturned++;
        }
        else if (ev.callId !== null) {
            const state = callStates.get(ev.callId);
            if (ev.kind === 'REQUESTED') {
                must(life === 'running' && !state);
                callStates.set(ev.callId, 'requested');
            }
            else if (ev.kind === 'ATTEMPTED') {
                must(life === 'running' && state === 'requested');
                callStates.set(ev.callId, 'attempted');
            }
            else if (ev.kind === 'COMPLETED' || ev.kind === 'FAILED') {
                must(state === 'requested' || state === 'attempted');
                callStates.set(ev.callId, 'confirmed');
            }
            else if (ev.kind === 'UNKNOWN') {
                must(state === 'attempted');
                callStates.set(ev.callId, 'unknown');
            }
        }
    }
    must(life === s.lifecycle && fenced === s.cancelFence, 'LIFECYCLE');
    must(modelRequested === gens.filter(g => g.dispatch === 'attempted').length && modelReturned === gens.filter(g => g.settlement === 'returned' || g.settlement === 'protocol_failed').length, 'GENERATION_EVENTS');
    for (const c of calls)
        must(callStates.get(c.id) === (c.settlement === 'pending' ? (c.dispatch === 'attempted' ? 'attempted' : 'requested') : c.settlement), 'TOOL_EVENTS');
    const budget = s.budget as CallerBudget;
    must(budget.generations === gens.length && budget.tools === calls.length && budget.checks === calls.filter(c => c.family === 'CHECK').length && budget.pendingAccess === calls.filter(c => c.family === 'ACCESS').length, 'BUDGET_EVENTS');
    num(s.revision);
    must(s.revision === s.events.length && new Set(s.events.map(e => e.id)).size === s.events.length);
    if (s.terminalResult !== null) {
        const t = parseCallerTerminal(s.terminalResult);
        must(t.executionId === origin.executionId && !['admitted', 'running', 'cancelling'].includes(String(s.lifecycle)));
        must(callerHash(t.counters) === callerHash(s.budget), 'TERMINAL_COUNTERS');
        if (t.outcome === 'completed')
            must(gens.length > 0 && gens.at(-1)!.responseKind === 'FINAL' && s.lifecycle === 'completed' && calls.every(c => c.settlement === 'confirmed') && gens.every(g => g.settlement === 'returned'));
    }
    else
        must(s.lifecycle !== 'completed');
    must(Buffer.byteLength(JSON.stringify(s)) + Number(s.reservedBytes) <= 1048576, 'RUNTIME_CAPACITY');
    return structuredClone(s) as CallerRuntimeSession;
}
