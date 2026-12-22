/** Synthetic caller foundation fixtures only; never imported by product code. */
import { workspaceHash } from './codingWorkspaceForms.js';
import { randomUUID } from 'node:crypto';
import { callerHash, CALLER_RESERVATION, type CallerRef } from './callerContracts.js';
import { emptyCallerFields, callerSubmissionSha, callerProposalSha, type CallerExecution } from './codingCallerForms.js';
import type { CallerGrant } from './callerAuthorityForms.js';
import type { CallerRuntimeSession } from './codingCallerRuntimeForms.js';
const id = (p: string) => `${p}_${randomUUID()}`;
export function callerFixture(root = '/private/tmp/caller-fixture-data') {
    const ids = { ws: id('ws'), thread: id('wt'), turn: id('wu'), execution: id('ce'), session: id('as'), incarnation: id('ai'), grant: id('cg'), access: id('ca'), call: id('ac') };
    const workspaceRoot = { path: root + '/workspace', dev: 1, ino: 2 };
    const selection = { provider: 'local-mlx', model: 'synthetic', runtime: 'mlx-lm', mode: 'coding' as const, maxTokens: 256, temperature: 0.35 };
    const grant: CallerGrant = { kind: 'caller-grant', version: 1, id: ids.grant, workspaceId: ids.ws, root: workspaceRoot, scopes: [{ id: 'source', kind: 'subtree', path: 'src' }], operations: ['read', 'edit', 'create', 'check'], checkProfiles: [{ id: 'offline-node24-ts59/v1', revision: 1, sha256: 'a'.repeat(64), inputScopeIds: ['source'], dependencyApprovalRefs: [] }], revision: 1, grantedAt: 1, revokedAt: null };
    const maximum = { workspaceId: ids.ws, root: workspaceRoot, grants: [{ source: 'caller' as const, grant }] };
    const execution: CallerExecution = { kind: 'caller-execution', version: 1, id: ids.execution, threadId: ids.thread, turnId: ids.turn, sessionId: ids.session, incarnation: ids.incarnation, selection, frozenAuthorityRef: { owner: 'runtime', id: ids.session, sha256: callerHash(maximum) }, previousExecutionRef: null, reason: 'owner_request', phase: 'admitted', outcome: null, publicAnswerRef: null, checkpointRef: null, evidenceRefs: [], pendingAccessId: null, jobIds: [], resourceIds: [], budget: { generations: 0, tools: 0, checks: 0, pendingAccess: 0, dispatchDeadline: 900001 }, reservedCapacity: { ...CALLER_RESERVATION }, publication: { proposedOutcome: null, proposalSha: null, runtimeTerminalSha: null, acknowledged: false } };
    const text = 'Owner request', requestSha = workspaceHash(text);
    const coding = { schemaVersion: 5 as const, projects: [], tasks: [], workspaces: [{ id: ids.ws, root: workspaceRoot, registeredAt: 1 }], threads: [{ id: ids.thread, workspaceId: ids.ws, revision: 1, turns: [{ id: ids.turn, requestText: text, requestSha, idempotencyId: 'synthetic-idempotency', sessionId: ids.session, state: 'running' as 'running' | 'completed' }] }], writes: [], artifacts: [] as import('./codingWorkspaceForms.js').WorkspaceArtifact[], reservations: [{ workspaceId: ids.ws, turnId: ids.turn, writeIds: [], state: 'active' as 'active' | 'released' }], recoverySlots: [{ turnId: ids.turn, producer: { pid: 2, sec: 1, usec: 0, pgid: 2, incarnation: ids.incarnation }, observer: { path: '/private/tmp/fixed-observer', sha256: 'a'.repeat(64) }, helper: { path: '/private/tmp/fixed-helper', sha256: 'b'.repeat(64) }, allowance: 65536 as const, claims: [], fulfilments: [] }], resolutions: [], threadExpiry: null, savedAt: 1, caller: { ...emptyCallerFields(), executions: [execution] } };
    const config = { mode: selection.mode, maxTokens: selection.maxTokens, temperature: selection.temperature };
    const session: CallerRuntimeSession = { roleContract: { kind: 'coding-caller', version: 1 }, id: ids.session, origin: { kind: 'coding-caller-origin', version: 1, dataRoot: { path: root, dev: 3, ino: 4 }, workspaceId: ids.ws, threadId: ids.thread, turnId: ids.turn, executionId: ids.execution, requestSha, submissionSha: callerSubmissionSha(requestSha, selection), incarnation: ids.incarnation }, parentId: null, provider: { provider: selection.provider, model: selection.model, runtime: selection.runtime, config, selectionSha: callerHash(selection) }, incarnation: ids.incarnation, lifecycle: 'admitted', envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [{ capability: 'coding.caller', operation: 'execute', version: 1, maximum }] }, calls: [], generations: [], cancelFence: false, revision: 1, createdAt: 1, updatedAt: 1, terminalResult: null, events: [{ id: id('ae'), order: 1, kind: 'ENVELOPE_ADMITTED', reason: 'record_admitted', at: 1, callId: null, result: null, executor: null }], budget: { ...execution.budget }, reservedBytes: 900000 };
    const pe = { schemaVersion: 3 as const, principal: 'local-owner' as const, revision: 1, grants: [], workspaceGrants: [], callerGrants: [grant], callerDecisions: [], savedAt: 1 };
    return { ids, coding, session, pe, execution, maximum, grant };
}
export function completeCallerFixture(f: ReturnType<typeof callerFixture>, answer: string, sha: string) {
    const ref: CallerRef = { owner: 'coding', id: sha, sha256: sha };
    f.coding.artifacts.push({ sha256: sha, kind: 'caller-text', bytes: Buffer.byteLength(answer), relative: `coding/tasks/workspace-artifacts/${sha}`, allocation: { turnId: f.ids.turn, state: 'present' } });
    f.coding.threads[0].turns[0].state = 'completed';
    f.coding.reservations[0].state = 'released';
    const e = f.execution;
    e.phase = 'terminal';
    e.outcome = 'completed';
    e.publication.proposedOutcome = 'completed';
    e.publicAnswerRef = ref;
    e.reservedCapacity.released = true;
    e.publication.proposalSha = callerProposalSha(e);
    const terminal = { executionId: e.id, outcome: 'completed' as const, codingProposalSha: e.publication.proposalSha, publicAnswerRef: ref, checkpointRef: null, unresolvedRefs: [], counters: { ...e.budget } };
    f.session.terminalResult = terminal;
    f.session.lifecycle = 'completed';
    e.budget.generations = 1;
    f.session.budget = { ...e.budget };
    terminal.counters = { ...e.budget };
    e.publication.proposalSha = callerProposalSha(e);
    terminal.codingProposalSha = e.publication.proposalSha;
    f.session.generations = [{ id: id('gg'), index: 1, recipeRef: { owner: 'runtime', id: id('cr'), sha256: 'a'.repeat(64) }, recipeSha: 'a'.repeat(64), wireSha: 'b'.repeat(64), providerSelectionSha: callerHash(e.selection), dispatch: 'attempted', settlement: 'returned', responseSha: 'c'.repeat(64), responseKind: 'FINAL', responseRef: ref, tokenAdmission: { counterRequestId: 'synthetic-counter', counterDispatch: 'attempted', counterSettlement: 'confirmed', inputTokens: 20, capacity: 1000, outputReserve: 256, wireBytes: 100, templateIdentity: 'synthetic' }, startedAt: 2, settledAt: 4 }];
    for (const [i, kind] of (['RUNNING', 'MODEL_REQUESTED', 'MODEL_RETURNED', 'SESSION_COMPLETED'] as const).entries())
        f.session.events.push({ id: id('ae'), order: i + 2, kind, reason: kind === 'RUNNING' ? 'execution_started' : kind === 'MODEL_REQUESTED' ? 'call_requested' : 'canonical_result', at: i + 2, callId: null, result: null, executor: null });
    f.session.revision = 5;
    f.session.updatedAt = 5;
    f.session.reservedBytes = 0;
    e.publication.runtimeTerminalSha = callerHash(terminal);
    e.publication.acknowledged = true;
}
