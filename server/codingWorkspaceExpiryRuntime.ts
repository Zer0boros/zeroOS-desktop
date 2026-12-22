import {callerHistoryInert} from './codingCallerSettlementForms.js';
import { isCallerSession } from './codingCallerRuntimeForms.js';
/** Pure Runtime-owned post-image planning; no second storage authority. */
import { isWorkspaceSession, parseAgentSessionStore, type VersionedAgentSessionStore } from './agentSessionContracts.js';
import type { WorkspaceThread, WorkspaceWrite } from './codingWorkspaceForms.js';
export function expiryRuntimePost(store: VersionedAgentSessionStore | null, thread: WorkspaceThread, writes: WorkspaceWrite[], caller?:import('./codingCallerForms.js').CallerFields) {
    const ids = new Set(thread.turns.map(u => u.sessionId)), turns = new Set(thread.turns.map(u => u.id)), references = new Set([...turns, ...writes.map(w => w.id)]);
    for(const e of caller?.executions??[])if(turns.has(e.turnId))references.add(e.id);for(const e of caller?.evidence??[])if(turns.has(e.turnId))references.add(e.id);
    for(const j of caller?.checkJobs??[])if(turns.has(j.turnId)){references.add(j.id);references.add(j.snapshotRef.id);if(j.resultRef)references.add(j.resultRef.id);}
    if (ids.has(null) || ids.size !== thread.turns.length)
        throw new Error('THREAD_EXPIRY_RUNTIME_RELATIONSHIP');
    const target = (store?.sessions ?? []).filter(s => (isWorkspaceSession(s)||isCallerSession(s)) && s.origin.threadId === thread.id);
    if (target.length !== ids.size || target.some(s => !ids.has(s.id) || !(isWorkspaceSession(s)||isCallerSession(s)) || s.origin.workspaceId !== thread.workspaceId || !turns.has(s.origin.turnId) || s.parentId !== null || (isCallerSession(s)&&callerHistoryInert(caller,s.origin.executionId)?false:s.lifecycle !== 'completed' || (isCallerSession(s)?s.calls.some(c=>c.settlement!=='confirmed'):s.calls.some(c => !['completed', 'failed'].includes(c.outcome))))))
        throw new Error('THREAD_EXPIRY_RUNTIME_RELATIONSHIP');
    const survivors = (store?.sessions ?? []).filter(s => !ids.has(s.id));
    for (const s of survivors) {
        if ((isWorkspaceSession(s)||isCallerSession(s)) && turns.has(s.origin.turnId))
            throw new Error('THREAD_EXPIRY_OUTSIDE_REFERENCE');
        if (s.parentId && ids.has(s.parentId) || 'target' in s && s.target && ids.has(s.target.sessionId))
            throw new Error('THREAD_EXPIRY_OUTSIDE_REFERENCE');
        if(isCallerSession(s)){const refs=[...s.calls.flatMap(c=>[c.requestRef,c.resultRef]),s.terminalResult?.publicAnswerRef,s.terminalResult?.checkpointRef].filter(r=>r!==null&&r!==undefined);if(refs.some(r=>references.has(r.id)))throw new Error('THREAD_EXPIRY_OUTSIDE_REFERENCE');}
        if (isWorkspaceSession(s))
            for (const r of [...s.calls.map(c => c.result), ...s.events.map(e => e.result), s.terminalResult])
                if (r && 'kind' in r && r.kind === 'workspace-evidence' && (turns.has(r.turnId) || references.has(r.referenceId)))
                    throw new Error('THREAD_EXPIRY_OUTSIDE_REFERENCE');
    }
    if (!store)
        return null;
    return parseAgentSessionStore({ ...store, sessions: survivors, revision: survivors.reduce((n, s) => n + s.revision, 0) });
}
