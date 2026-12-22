import {parseScopedSnapshotGrant,scopedSecuritySource,type ScopedSnapshotGrant,type ScopedSecuritySnapshot,type ScopedSecurityReport} from './agentSessionContracts.js';
import {validateSecurityCheckV2} from './codingSecurity.js';
import type {SecurityCheckV2} from '../shared/codingSecurity.js';
import {isDocumentResearchSession, type DocumentResearchSession,type DocumentResearchGrant,type DocumentExchange} from './agentSessionContracts.js';
import type {DocumentEvidence} from '../shared/contracts/documentResearch.js';
import type { LegacyVersionedAgentSessionStore } from './agentSessionContracts.js';
import { callerHash, callerId, callerRequire as callerMust, type CallerRef } from './callerContracts.js';
import type { CallerRuntimeSession } from './codingCallerRuntimeForms.js';
import { isCallerSession } from './codingCallerRuntimeForms.js';
import { expiryBytesDigest } from './codingWorkspaceExpiryForms.js';
import type { ThreadExpiry } from './codingWorkspaceExpiryForms.js';
import { expiryRuntimePost } from './codingWorkspaceExpiryRuntime.js';
import { isWorkspaceSession, parseWorkspaceOrigin, parseWorkspaceEnvelope, parseWorkspaceReceipt, type WorkspaceSession, type WorkspaceOrigin, type WorkspaceEnvelope, type WorkspaceReceipt } from './agentSessionContracts.js';
import { isPhaseSession, makeReviewTarget, parseCandidateSnapshotGrant, type PhaseSession, type ReviewTarget, type SnapshotGrant, type PhaseExchange, type PhaseAssessment, type PhaseResult, type SecuritySnapshot, type SecurityReport } from './agentSessionContracts.js';
import { isResearchSession, parseResearchGrant, parseReviewRootEnvelope, researchBytes, researchHash, RESEARCH_LIMITS, type ResearchSession, type ResearchGrant, type ResearchSnapshot, type ResearchExchange, type ResearchClaim, type ResearchResult } from './agentSessionContracts.js';
import fs from 'node:fs/promises';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { durableWrite, read, rootIdentity } from './lifecycleStoreIO.js';
import { eventReason, envelopeSubset, parseReviewerInput, type ReviewerInput, type EventReason, parseAgentSessionStore, normalizeAgentSessionStore, encodeAgentSessionStore, parseCallRequest, parseEnvelope, parseMessageReference, parseCodingTaskOrigin, type VersionedAgentSessionStore, type RuntimeOrigin, type AgentSessionStore, type AgentSession, type MessageReference, type Envelope, type ProviderIdentity, type CallRequest, type ExecutorIdentity, type EventKind, type CallResult, parseCodingEnvelope, parseCodingCallRequest, codingCallTargetDigest, parseCodingCandidateResult, type CodingCallRequest, type CodingTaskOrigin, type CodingEnvelope, type CodingSession, type CodingCandidateResult, type AgentEvent } from './agentSessionContracts.js';
import { sameRecorded, sameRoot } from './fsIdentity.js';
/** Stored Coding origin vs one rebuilt now: v2 roots ignore only the boot-scoped device; v1 stays exact. */
const sameCodingOrigin = (stored: CodingTaskOrigin, given: CodingTaskOrigin) =>
  (given.dataRoot.volume ? sameRecorded(stored.dataRoot, given.dataRoot) : sameRoot(stored.dataRoot, given.dataRoot))
  && isDeepStrictEqual({ ...stored, dataRoot: null }, { ...given, dataRoot: null });

const directory = 'agent-sessions';
export const agentSessionFile = `${directory}/store.json`;
const owners = new Map<string, Promise<AgentSessionOwner>>();
type Storage = { write?: typeof durableWrite };
/** Typed refusal only for the interruption classifier's live/unconfirmed work guard. */
export class CodingInterruptionWorkPendingError extends Error {
  constructor() { super('Coding interruption Runtime work remains live or unconfirmed.'); }
}
class CodingFenceError extends Error {}
class ResearchFenceError extends Error {}
export type ResearchLease = { check: (publication: boolean) => Promise<void>; fence: () => void };
type WorkspaceLease = ResearchLease & { settle: () => Promise<void> };
class CodingReceiptError extends Error {}
function unavailable(): never { throw new Error('Runtime record unavailable: required persistence failed.'); }

/** Missing directory is pre-feature. Once the directory exists its coherent
 * generation is required, including after a failed first publication. */
async function readStore(root: string): Promise<{ bytes: string | null; store: VersionedAgentSessionStore | null }> {
  await rootIdentity(root);
  try {
    const stat = await fs.lstat(path.join(root, directory));
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Runtime store unavailable: invalid directory.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { bytes: null, store: null };
    throw error;
  }
  const bytes = await read(root, agentSessionFile);
  if (bytes === null) throw new Error('Runtime store unavailable: expected generation missing.');
  const store = parseAgentSessionStore(JSON.parse(bytes) as unknown);
  return { bytes, store };
}
export type OriginAvailability = { status: 'AVAILABLE' } | { status: 'ORIGIN_UNAVAILABLE'; reason: 'UNKNOWN' };
export type CodingInterruptionClassification = {
  grant: import('./agentSessionContracts.js').CodingCandidateGrant;
  kind: 'historical' | 'current_terminal';
  sessionId: string;
  incarnation: string;
  lifecycle: CodingSession['lifecycle'];
};
async function resolveReference(root: string, reference: MessageReference, role: 'user' | 'assistant') {
  const ref = parseMessageReference(reference);
  const { readConversationWorkspaceAt } = await import('./conversations.js');
  const workspace = await readConversationWorkspaceAt(root,ref.access);if(!workspace)return null;
  const conversation = workspace.conversations.find(c => c.id === ref.conversationId);
  const message = conversation?.messages.find(m => m.id === ref.messageId);
  if (!conversation || !message || message.role !== role || createHash('sha256').update(message.content).digest('hex') !== ref.sha256) return null;
  const projects = await (await import('./projects.js')).conversationProjectRecords(root);
  if (conversation.projectId && !projects.some(p => p.id === conversation.projectId&&(!p.experience||p.experience===(conversation.experience??'zeroos')))) return null;
  return { conversation, message, projects };
}
export async function agentOriginAvailability(root: string, origin: RuntimeOrigin): Promise<OriginAvailability> {
  if ('kind' in origin && origin.kind === 'coding-caller-origin') {
    const coding=await import('./codingAgent.js'),store=await coding.readCodingWorkspaceStore(root);const e=store.caller?.executions.find(e=>e.id===origin.executionId);
    const thread=store.threads.find(t=>t.id===origin.threadId),turn=thread?.turns.find(t=>t.id===origin.turnId);const {callerSubmissionSha}=await import('./codingCallerForms.js');
    return e&&turn&&thread?.workspaceId===origin.workspaceId&&turn.requestSha===origin.requestSha&&callerSubmissionSha(turn.requestSha,e.selection)===origin.submissionSha&&e.incarnation===origin.incarnation&&e.turnId===origin.turnId&&e.threadId===origin.threadId?{status:'AVAILABLE'}:{status:'ORIGIN_UNAVAILABLE',reason:'UNKNOWN'};
  }
  if ('kind' in origin && origin.kind === 'coding-workspace-turn') {
    const { workspaceOriginAvailable } = await import('./codingWorkspace.js');
    return await workspaceOriginAvailable(root, parseWorkspaceOrigin(origin)) ? { status: 'AVAILABLE' } : { status: 'ORIGIN_UNAVAILABLE', reason: 'UNKNOWN' };
  }
  if ('kind' in origin) {
    const ref = parseCodingTaskOrigin(origin);
    const { readCodingTaskOrigin } = await import('./codingAgent.js');
    const found = await readCodingTaskOrigin(root, ref.taskId);
    // found carries this boot's observation; legacy v1 origins compare exactly (may be unavailable after renumbering).
    return found && sameRoot(ref.dataRoot, found.dataRoot) && isDeepStrictEqual({ ...found, dataRoot: null }, { ...ref, dataRoot: null }) ? { status: 'AVAILABLE' } : { status: 'ORIGIN_UNAVAILABLE', reason: 'UNKNOWN' };
  }
  return await resolveReference(root, origin, 'user') ? { status: 'AVAILABLE' } : { status: 'ORIGIN_UNAVAILABLE', reason: 'UNKNOWN' };
}
async function requireOrigin(root: string, origin: MessageReference) {
  const found = await resolveReference(root, origin, 'user');
  if (!found) throw new Error('Runtime origin reference unavailable.');
  const { effectiveConversationState } = await import('./conversationLifecycle.js');
  if (effectiveConversationState(found.conversation, found.projects) !== 'active') throw new Error('Runtime origin is not runnable.');
  return found.message.content;
}
async function validateReference(root: string, reference: MessageReference, role: 'user' | 'assistant') {
  if (!await resolveReference(root, reference, role)) throw new Error('Runtime canonical reference unavailable or changed.');
}
export async function validateCallerAgentSessions(root:string):Promise<VersionedAgentSessionStore|null>{return (await readStore(root)).store;}
export async function validateAgentSessions(root: string): Promise<LegacyVersionedAgentSessionStore | null> {
  const store=await validateCallerAgentSessions(root);if(store?.sessions.some(isCallerSession))throw new Error('CALLER_REQUIRES_EXPLICIT_READER');return store as LegacyVersionedAgentSessionStore|null;
}

/** Read-only recovery disposition. Canonical historical events remain intact.
 * No executable callback, provider or result-publication dependency exists.
 * No historical maximum is treated as a present effective grant. */
export async function recoverAgentSessions(root: string) {
  const store = await validateCallerAgentSessions(root);
  return Promise.all((store?.sessions ?? []).map(async s => ({
    sessionId: s.id,
    originAvailability: await agentOriginAvailability(root, s.origin),
    runnable: false,
    lifecycle: ['admitted', 'running', 'cancelling'].includes(s.lifecycle) ? 'interrupted' as const : s.lifecycle,
    cancelFence: s.cancelFence,
    ...((isResearchSession(s)||isDocumentResearchSession(s)) ? { generationOutcome: s.claim ? 'returned' : s.exchange ? 'unknown' : 'not_attempted' } : isPhaseSession(s) && s.roleContract.kind === 'reviewer' ? { generationOutcome: s.assessment ? 'returned' : s.exchange ? 'unknown' : 'not_attempted' } : {}),
    calls: isCallerSession(s)?s.calls.map(c=>({id:c.id,outcome:c.settlement==='confirmed'?'confirmed':c.dispatch==='attempted'?'unknown':'not_attempted'})):s.calls.map(c => ({ id: c.id, outcome: c.outcome === 'attempted' ? 'unknown' as const : c.outcome })),
    effectiveCapabilities: [] as never[],
  })));
}

/** Explicit internal owner acquisition only. No production route or startup path
 * calls this factory. The registry serializes all writers to a canonical root. */
export async function openAgentSessions(root: string, storage: Storage = {}) {
  const owner = await acquireOwner(root, storage);
  return owner.legacyView();
}
/** Trusted internal Coding entry point; opening alone creates no store. */
export async function openCodingAgentSessions(root: string, storage: Storage = {}) {
  return acquireOwner(root, storage);
}
export async function openResearchAgentSessions(root: string, storage: Storage = {}) { return acquireOwner(root, storage); }
async function acquireOwner(root: string, storage: Storage) {
  const identity = await rootIdentity(root);
  let owner = owners.get(identity.path);
  if (!owner) {
    owner = readStore(identity.path).then(initial => new AgentSessionOwner(identity, initial, storage.write ?? durableWrite));
    owners.set(identity.path, owner);
  }
  return owner;
}
function legacyWriterState(initial: { bytes: string | null; store: VersionedAgentSessionStore | null }) {
  if (initial.store?.schemaVersion === 2) throw new Error('Runtime v2 execution unenabled.');
  return { bytes: initial.bytes, store: initial.store };
}

type LegacyAgentSessionOwner = Omit<AgentSessionOwner, 'snapshot' | 'stop' | 'legacyView' | 'admitCoding' | 'startCoding' | 'requestCodingCall' | 'attemptCodingCall' | 'requireCodingRunnable' | 'completeCodingCall' | 'completeCoding' | 'failCodingCall' | 'failCoding'> & {
  snapshot(): Promise<AgentSessionStore | null>;
  stop(target: { sessionId: string; incarnation: string }): Promise<AgentSession>;
};
class AgentSessionOwner {
  private tail: Promise<void> = Promise.resolve();
  private failed = false;
  private closed = false;
  private expiryMaintenance = false;
  private readonly signals = new Map<string, AbortController>();
  private readonly owned = new Map<string, Set<Promise<unknown>>>();
  private readonly unconfirmed = new Set<string>();
  private readonly researchLeases = new Map<string, ResearchLease>();
  private readonly reviewerInputs = new Map<string, ReviewerInput>();
  private closing: Promise<void> | undefined;
  private readonly callerChecks = new Set<string>();
  private readonly callers = new Map<string, WorkspaceLease>();
  private readonly incarnation = `ai_${randomUUID()}`;
  constructor(private readonly identity: Awaited<ReturnType<typeof rootIdentity>>, private current: { bytes: string | null; store: VersionedAgentSessionStore | null }, private readonly write: typeof durableWrite) {}

  async withExpiryMaintenance<T>(action:()=>Promise<T>):Promise<T> {
    (await import('./supervisor.js')).assertThreadExpiryControl(this.identity.path);
    if(this.expiryMaintenance)throw new Error('THREAD_EXPIRY_CONTROL_BUSY');
    this.expiryMaintenance=true;
    try {await this.tail;if(this.failed)unavailable();if(this.owned.size||this.unconfirmed.size)throw new Error('THREAD_EXPIRY_RUNTIME_WORK_PENDING');return await action();}
    finally{this.expiryMaintenance=false;}
  }
  async retireThreadHistory(intent:ThreadExpiry) {
    (await import('./supervisor.js')).assertThreadExpiryControl(this.identity.path);
    if(!this.expiryMaintenance||this.failed)unavailable();await this.tail;
    if(this.owned.size||this.unconfirmed.size)throw new Error('THREAD_EXPIRY_RUNTIME_WORK_PENDING');
    const expiry=await import('./codingWorkspaceExpiry.js'),coding=await import('./codingAgent.js');
    const c=await coding.readCodingWorkspaceStore(this.identity.path);await expiry.validatePendingExpiry(this.identity.path,c,false);
    if(JSON.stringify(c.threadExpiry)!==JSON.stringify(intent))throw new Error('THREAD_EXPIRY_SOURCE_CHANGED');
    const disk=await readStore(this.identity.path);if(disk.bytes!==this.current.bytes)throw new Error('THREAD_EXPIRY_RUNTIME_CHANGED');
    const digest=expiryBytesDigest(disk.bytes);
    if(digest===intent.runtimeBefore){
      const thread=c.threads.find(t=>t.id===intent.threadId)!;
      for(const turn of thread.turns)await (await import('./codingWorkspace.js')).assertWorkspaceCompletionEvidence(this.identity.path,c,thread.id,turn,true);
      const post=expiryRuntimePost(disk.store,thread,c.writes.filter(w=>thread.turns.some(u=>u.id===w.turnId)),c.caller);
      if(expiryBytesDigest(post===null?null:encodeAgentSessionStore(post))!==intent.runtimeAfter)throw new Error('THREAD_EXPIRY_RUNTIME_CHANGED');
    }
    if(digest===intent.runtimeAfter){if(disk.bytes!==null){const file=await fs.open(path.join(this.identity.path,agentSessionFile),'r');try{await file.sync();}finally{await file.close();}const dir=await fs.open(path.join(this.identity.path,directory),'r');try{await dir.sync();}finally{await dir.close();}}return;}
    if(digest!==intent.runtimeBefore)throw new Error('THREAD_EXPIRY_RUNTIME_CHANGED');
    const thread=c.threads.find(t=>t.id===intent.threadId)!;
    const post=expiryRuntimePost(disk.store,thread,c.writes.filter(w=>thread.turns.some(u=>u.id===w.turnId)),c.caller);
    const bytes=post===null?null:encodeAgentSessionStore(post);if(expiryBytesDigest(bytes)!==intent.runtimeAfter)throw new Error('THREAD_EXPIRY_RUNTIME_CHANGED');
    if(bytes===null)return;
    try{await this.write(this.identity.path,agentSessionFile,bytes);this.current={bytes,store:post};}catch(error){this.failed=true;throw error;}
  }

  legacyView(): LegacyAgentSessionOwner {
    legacyWriterState(this.current);
    return this as unknown as LegacyAgentSessionOwner;
  }
  /** Closing already owns fencing, drain and interrupted settlement. */
  get isClosing() { return this.closed; }
  async snapshot() { await this.tail; if (this.failed) unavailable();if(this.current.store?.sessions.some(isCallerSession))throw new Error('CALLER_REQUIRES_EXPLICIT_READER'); return structuredClone(this.current.store) as LegacyVersionedAgentSessionStore|null; }
  async retirementDrained() {await this.tail;if(this.owned.size)throw new Error('Runtime actual work remains pending.');}
  /** Evidence for an explicit Coding-only disposition, never Runtime settlement.
   * Historical source objects remain byte-identical and cannot acquire work. */
  async classifyCodingInterruption(input: CodingTaskOrigin): Promise<CodingInterruptionClassification> {
    const origin = parseCodingTaskOrigin(input);
    await this.tail;
    if (this.failed || this.closed || this.expiryMaintenance) unavailable();
    if (!isDeepStrictEqual(await rootIdentity(this.identity.path), this.identity)
      || !sameRoot(origin.dataRoot, this.identity)) throw new Error('Coding interruption root changed.');
    const disk = await readStore(this.identity.path);
    if (disk.bytes !== this.current.bytes) throw new Error('Runtime generation changed outside its owner.');
    const matches = (disk.store?.sessions ?? []).filter(s =>
      'kind' in s.origin && s.origin.kind === 'coding-task' && s.origin.taskId === origin.taskId);
    if (matches.length !== 1 || !sameCodingOrigin(matches[0].origin as CodingTaskOrigin, origin))
      throw new Error('Coding interruption Runtime origin proof unavailable or ambiguous.');
    const session = matches[0];
    const envelope = parseCodingEnvelope(session.envelope, origin);
    if (envelope.capabilities.length !== 1) throw new Error('Coding interruption grant proof unavailable.');
    if (this.owned.get(session.id)?.size || this.unconfirmed.has(session.id))
      throw new CodingInterruptionWorkPendingError();
    const current = session.incarnation === this.incarnation;
    if (current && !['completed', 'cancelled', 'failed', 'interrupted'].includes(session.lifecycle))
      throw new Error('Coding interruption belongs to a current live Runtime session.');
    return { kind: current ? 'current_terminal' : 'historical', sessionId: session.id,
      incarnation: session.incarnation, lifecycle: session.lifecycle, grant: envelope.capabilities[0] };
  }
  async flush() { await this.tail; if (this.failed) unavailable(); }
  async requireRunnable(id: string) {
    await this.tail;
    if (this.failed || this.closed) unavailable();
    if (this.executionSignal(id).aborted) throw new Error('Runtime session cancelled.');
    const disk = legacyWriterState(await readStore(this.identity.path));
    if (disk.bytes !== this.current.bytes) throw new Error('Runtime generation changed outside its owner.');
    const session = this.legacySession(disk.store!, id);
    if (session.lifecycle !== 'running' || session.cancelFence) throw new Error('Runtime session is not runnable.');
    const parentTask = await requireOrigin(this.identity.path, session.origin);
    this.requireParent(disk.store!, session);
    const input = this.reviewerInputs.get(id);
    if (session.parentId !== null && !input) throw new Error('Reviewer input unavailable; historical child cannot resume.');
    if (this.executionSignal(id).aborted) throw new Error('Runtime session cancelled.');
    return { session: structuredClone(session), task: session.parentId === null ? parentTask : JSON.stringify(input) };
  }
  executionSignal(id: string) {
    let controller = this.signals.get(id);
    if (!controller) { controller = new AbortController(); this.signals.set(id, controller); }
    return controller.signal;
  }
  /** Track accepted server work, including queued calls, until its observer finishes. */
  trackWork<T>(id: string, work: () => Promise<T>): Promise<T> {
    if (this.closed || this.failed || this.expiryMaintenance || this.executionSignal(id).aborted) return Promise.reject(new Error('Runtime admission closed or cancelled.'));
    try { this.session(this.current.store!, id); } catch (error) { return Promise.reject(error); }
    const pending = Promise.resolve().then(()=>{assertRuntimeExpiryWorkAdmission(this.identity.path);if(this.expiryMaintenance)throw new Error('THREAD_EXPIRY_PENDING');return work();});
    let owned = this.owned.get(id);
    if (!owned) { owned = new Set(); this.owned.set(id, owned); }
    owned.add(pending);
    const release = () => { owned.delete(pending); if (!owned.size) this.owned.delete(id); };
    void pending.then(release, release);
    return pending;
  }
  markWorkUnconfirmed(id: string) { this.session(this.current.store!, id); this.unconfirmed.add(id); }
  private async drain(id?: string, timeoutMs = 5_000) {
    const work = id ? [...(this.owned.get(id) ?? [])] : [...this.owned.values()].flatMap(s => [...s]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Same bounded-drain convention as Coding prepareForShutdown; no kill escalation.
      await Promise.race([Promise.allSettled(work), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Runtime owned work did not drain.')), timeoutMs);
      })]);
      if (id ? this.unconfirmed.has(id) : this.unconfirmed.size > 0) throw new Error('Runtime work completion unconfirmed.');
    } finally { if (timer) clearTimeout(timer); }
  }
  /** Trusted in-process Owner Stop. Incarnation is the immutable execution generation;
   * it does not change as call/event revisions advance. No client-disconnect hook. */
  async stop(target: { sessionId: string; incarnation: string }) {
    if (Object.keys(target).sort().join(',') !== 'incarnation,sessionId') throw new Error('Invalid Runtime Stop target.');
    const s = this.session(this.current.store!, target.sessionId);
    if (s.incarnation !== target.incarnation) throw new Error('Stale Runtime Stop generation.');
    if (['completed', 'cancelled', 'failed', 'interrupted'].includes(s.lifecycle)) return structuredClone(s);
    await this.cancel(s.id);
    for (const child of this.current.store?.sessions.filter(c => c.parentId === s.id) ?? []) {
      await this.stop({ sessionId: child.id, incarnation: child.incarnation });
    }
    await this.drain(s.id);
    await this.settleCancellation(s.id);
    if (isWorkspaceSession(s)) await (this.researchLeases.get(s.id) as WorkspaceLease).settle();
    return structuredClone(this.session(this.current.store!, s.id));
  }
  close(timeoutMs = 5_000) {
    if (this.closing) return this.closing;
    this.closed = true;
    for (const s of this.current.store?.sessions ?? []) if (s.incarnation === this.incarnation || this.callerChecks.has(s.id) || this.callers.has(s.id)) {
      this.executionSignal(s.id); this.signals.get(s.id)!.abort();
    }
    this.closing = (async () => {
      try {
        await this.drain(undefined, timeoutMs);
        for(const lease of this.callers.values())await lease.settle();
        await this.flush();
        if (!this.current.store) return;
        await this.change(store => {
          for (const s of store.sessions) if (s.incarnation === this.incarnation && ['admitted', 'running', 'cancelling'].includes(s.lifecycle)) { if(isCallerSession(s))continue;this.interrupted(s); }
        }, true);
        await this.flush();
        for (const s of this.current.store.sessions) if (isWorkspaceSession(s) && s.incarnation === this.incarnation) await (this.researchLeases.get(s.id) as WorkspaceLease).settle();
      } catch (error) { this.failed = true; throw error; }
    })();
    return this.closing;
  }

  private change<T>(mutate: (store: VersionedAgentSessionStore) => T, shutdownSettlement = false, initialVersion: 1 | 2 = 1, callerCheck = false): Promise<T> {
    // Capture admission synchronously; accepted persistence still drains on close.
    if (this.expiryMaintenance || this.closed && !shutdownSettlement) return Promise.reject(new Error('Runtime admission closed.'));
    const run = this.tail.then(async () => {
      if (this.failed) unavailable();
      await assertRuntimeExpiryAdmission(this.identity.path);
      const next = structuredClone(this.current.store ?? { schemaVersion: initialVersion, revision: 0, sessions: [] });
      const result = mutate(next);
      next.revision = next.sessions.reduce((n, s) => n + s.revision, 0);
      const parsed = normalizeAgentSessionStore(next);
      if (isDeepStrictEqual(parsed, this.current.store)) return structuredClone(result);
      const codingLeases: (() => void)[] = [];
      const checkCodingLeases = () => {
        try { for (const check of codingLeases) check(); }
        catch (error) { throw new CodingFenceError('Coding current authority/root unavailable.', { cause: error }); }
      };
      // Availability gates only new executable/publication events, never historical parsing.
      for (const s of parsed.sessions) {
        const prior = this.current.store?.sessions.find(p => p.id === s.id);
        if(isCallerSession(s)?isDeepStrictEqual(s,prior):s.revision === prior?.revision) continue;
        if(isCallerSession(s)){
          const code=await (await import('./codingAgent.js')).readCodingWorkspaceStore(this.identity.path);
          // A CHECK recovery source is immutable, including terminal events.
          callerMust(!code.caller?.checkRecoveries.some(r=>r.sources.runtimeSession.id===s.id)&&!code.caller?.settlements?.some(r=>r.sources.runtimeSession.id===s.id),'RECOVERY_RUNTIME_SOURCE_IMMUTABLE');
          if(this.callers.has(s.id)){
            const e=code.caller?.executions.find(e=>e.id===s.origin.executionId);
            callerMust(e&&e.sessionId===s.id&&e.incarnation===s.incarnation&&callerHash(s.envelope.capabilities[0].maximum)===e.frozenAuthorityRef.sha256,'CALLER_ORIGIN');
            callerMust(sameRoot(s.origin.dataRoot,this.identity)&&(await agentOriginAvailability(this.identity.path,s.origin)).status==='AVAILABLE','CALLER_ROOT');
            const kind=s.events.at(-1)!.kind;
            if((s.events.at(-1)?.id!==prior?.events.at(-1)?.id||s.generations.length>(isCallerSession(prior)?prior.generations.length:0))&&['ENVELOPE_ADMITTED','RUNNING','MODEL_REQUESTED','REQUESTED','ATTEMPTED'].includes(kind))await this.callers.get(s.id)!.check(false);
            if(kind==='SESSION_COMPLETED'){
              callerMust(!this.owned.get(s.id)?.size&&!this.unconfirmed.has(s.id),'CALLER_WORK_PENDING');
              callerMust(e.phase==='settling'&&s.terminalResult?.codingProposalSha===e.publication.proposalSha&&callerHash(s.terminalResult.counters)===callerHash(e.budget),'CALLER_TERMINAL_PROPOSAL');
            }
          }else{
            if(!callerCheck||!this.callerChecks.has(s.id))throw new Error('CALLER_EXECUTION_UNAVAILABLE');
            await this.requireCallerCheckOrigin(s);
          }
          const call=s.calls.find(c=>c.id===s.events.at(-1)!.callId);
          if(call?.family==='CHECK'){
            const job=code.caller?.checkJobs.find(j=>j.id===call.requestRef.id);
            callerMust(job&&job.sessionId===s.id&&call.requestSha===(await import('./codingDjobForms.js')).checkJobSourceDigest(job)&&isDeepStrictEqual(call.authorityRef,job.authorityRef),'CHECK_CALL_BINDING');
          }
          if(s.events.at(-1)?.id!==prior?.events.at(-1)?.id&&['REQUESTED','ATTEMPTED','MODEL_REQUESTED'].includes(s.events.at(-1)!.kind)&&(this.closed||s.cancelFence||this.executionSignal(s.id).aborted))throw new CodingFenceError('Caller fenced.');
          continue;
        }
        const event = s.events.at(-1)!;
        if (['ENVELOPE_ADMITTED', 'RUNNING', 'REQUESTED', 'ATTEMPTED', 'COMPLETED', 'SESSION_COMPLETED'].includes(event.kind)) {
          if (isWorkspaceSession(s)) {
            const lease = this.researchLeases.get(s.id);
            if (!lease) throw new ResearchFenceError('Workspace lease unavailable.');
            if (event.kind !== 'COMPLETED') await lease.check(event.kind === 'SESSION_COMPLETED');
            const { verifyWorkspaceRuntimeReceipt } = await import('./codingWorkspace.js');
            if (event.result) await verifyWorkspaceRuntimeReceipt(this.identity.path, s.origin, event.result as WorkspaceReceipt);
          } else if ('kind' in s.origin) {
            await this.requireCodingOrigin(s.origin);
            const { assertCodingRuntimeLease } = await import('./codingAgent.js');
            const coding = s as CodingSession;
            codingLeases.push(() => assertCodingRuntimeLease(this.identity.path, coding.origin, coding.envelope, event.kind === 'ENVELOPE_ADMITTED'));
          }
          else await requireOrigin(this.identity.path, s.origin);
        }
        if ((isResearchSession(s) || isDocumentResearchSession(s) || isPhaseSession(s)) && ['ENVELOPE_ADMITTED','RUNNING','REQUESTED','ATTEMPTED','COMPLETED','MODEL_REQUESTED','MODEL_RETURNED','FINDINGS_RECORDED','SESSION_COMPLETED'].includes(event.kind)) {
          if ((await requireOrigin(this.identity.path, s.origin)).length > 8000) throw new ResearchFenceError('Research request exceeds bound.');
          const lease = this.researchLeases.get(s.id);
          if (!lease) throw new ResearchFenceError('Research lease unavailable.');
          await lease.check(event.kind === 'SESSION_COMPLETED' || event.kind === 'MODEL_RETURNED' || event.kind === 'FINDINGS_RECORDED');
        }
        if (event.result && !('kind' in event.result)) await validateReference(this.identity.path, event.result, 'assistant');
      }
      let firstDirectoryAdmitted = false;
      try {
        if (!isDeepStrictEqual(await rootIdentity(this.identity.path), this.identity)) throw new Error('Runtime root identity changed.');
        const disk = await readStore(this.identity.path);
        if (disk.bytes !== this.current.bytes) throw new Error('Runtime generation changed outside its owner.');
        checkCodingLeases();
        if (this.current.bytes === null) {
          firstDirectoryAdmitted = true;
          await fs.mkdir(path.join(this.identity.path, directory), { mode: 0o700 });
        }
        for (const s of parsed.sessions) {
          const prior = this.current.store?.sessions.find(p => p.id === s.id);
          if(isCallerSession(s)?isDeepStrictEqual(s,prior):s.revision === prior?.revision) continue;
          const result = s.events.at(-1)!.result;
          if (s.events.at(-1)!.kind === 'COMPLETED' && result && 'kind' in result && result.kind === 'coding-candidate') {
            const { verifyCodingRuntimeReceipt } = await import('./codingAgent.js');
            try { await verifyCodingRuntimeReceipt(this.identity.path, result); }
            catch (error) { throw new CodingReceiptError('Coding Runtime receipt unavailable.', { cause: error }); }
          }
        }
        const bytes = encodeAgentSessionStore(parsed);
        // All validation/root/store awaits have completed. Cancellation is synchronous,
        // so this exact check is adjacent to admission of the durable write.
        for (const s of parsed.sessions) if ('kind' in s.origin) {
          const prior = this.current.store?.sessions.find(p => p.id === s.id);
          if(isCallerSession(s)?isDeepStrictEqual(s,prior):s.revision === prior?.revision) continue;
          const kind = s.events.at(-1)!.kind;
          if(isCallerSession(s)){if(s.events.at(-1)?.id!==prior?.events.at(-1)?.id&&['ENVELOPE_ADMITTED','RUNNING','MODEL_REQUESTED','REQUESTED','ATTEMPTED'].includes(kind)&&(this.closed||s.cancelFence||this.executionSignal(s.id).aborted))throw new CodingFenceError('Caller fenced.');if(kind==='SESSION_COMPLETED'&&(this.owned.get(s.id)?.size||this.unconfirmed.has(s.id)))throw new CodingFenceError('Caller work pending.');continue;}
          if (isWorkspaceSession(s)) {
            if (kind !== 'COMPLETED' && ['ENVELOPE_ADMITTED', 'RUNNING', 'REQUESTED', 'ATTEMPTED', 'SESSION_COMPLETED'].includes(kind)) this.workspaceFence(s);
          } else if (['ENVELOPE_ADMITTED', 'RUNNING', 'REQUESTED', 'ATTEMPTED', 'COMPLETED', 'SESSION_COMPLETED'].includes(kind)) this.requireCodingUnfenced(s as CodingSession);
          if (kind === 'SESSION_COMPLETED' && (this.owned.get(s.id)?.size || this.unconfirmed.has(s.id))) throw new CodingFenceError('Runtime work has not settled.');
        }
        checkCodingLeases();
        for (const s of parsed.sessions) if (isResearchSession(s) || isDocumentResearchSession(s) || isPhaseSession(s)) {
          const prior = this.current.store?.sessions.find(p => p.id === s.id);
          if (s.revision !== prior?.revision && ['ENVELOPE_ADMITTED','RUNNING','REQUESTED','ATTEMPTED','COMPLETED','MODEL_REQUESTED','MODEL_RETURNED','FINDINGS_RECORDED','SESSION_COMPLETED'].includes(s.events.at(-1)!.kind)) {
            if (isPhaseSession(s)) this.phaseFence(s); else this.researchFence(s);
            if (s.lifecycle === 'completed' && (this.owned.get(s.id)?.size || this.unconfirmed.has(s.id))) throw new ResearchFenceError('Research work not settled.');
          }
        }
        await this.write(this.identity.path, agentSessionFile, bytes);
        this.current = { bytes, store: parsed };
      } catch (error) {
        // Once first creation is admitted, a missing generation is unavailable, never healthy absence.
        if (firstDirectoryAdmitted || (!(error instanceof CodingFenceError) && !(error instanceof CodingReceiptError) && !(error instanceof ResearchFenceError))) this.failed = true;
        throw error;
      }
      return structuredClone(result);
    });
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }
  /** Explicit role reader. It never claims a historical execution. */
  async callerSnapshot(){await this.tail;if(this.failed)unavailable();return structuredClone(this.current.store);}
  async admitCaller(session:CallerRuntimeSession,lease:WorkspaceLease){
    callerMust(!this.closed&&!this.failed&&session.lifecycle==='admitted'&&!this.current.store?.sessions.some(s=>s.id===session.id),'CALLER_ADMISSION');
    this.callers.set(session.id,lease);this.callerChecks.add(session.id);
    try{await this.change(store=>{callerMust(store.schemaVersion===2,'CALLER_RUNTIME_VERSION');store.sessions.push(session);},false,2,true);}catch(error){this.callers.delete(session.id);this.callerChecks.delete(session.id);throw error;}
    return structuredClone(session);
  }
  /** Only this live role's owner can append validated events. Never a disk resume. */
  async updateCaller<T>(id:string,mutate:(s:CallerRuntimeSession,event:(kind:AgentEvent['kind'],reason:AgentEvent['reason'],callId?:string)=>void)=>T){
    callerMust(this.callers.has(id),'CALLER_LIVE');
    return this.change(store=>{const s=this.callerCheckSession(store,id);return mutate(s,(kind,reason,callId)=>this.callerCheckEvent(s,kind,reason,callId??null));},this.closed,2,true);
  }
  async cancelCaller(target:{sessionId:string;incarnation:string;executionId:string}){
    callerMust(this.callers.has(target.sessionId),'CALLER_LIVE');const s=this.callerCheckSession(this.current.store!,target.sessionId);
    callerMust(s.incarnation===target.incarnation&&s.origin.executionId===target.executionId,'CALLER_STOP_TARGET');
    // Abort is synchronous; publication fences see it before the first await.
    this.executionSignal(s.id);this.signals.get(s.id)!.abort();
    await this.updateCaller(s.id,(v,event)=>{if(['admitted','running'].includes(v.lifecycle)){v.cancelFence=true;v.lifecycle='cancelling';event('CANCEL_REQUESTED','owner_request');}});
    await this.drain(s.id);return structuredClone(s);
  }
  callerFence(id:string){callerMust(this.callers.has(id)&&!this.closed&&!this.failed&&!this.executionSignal(id).aborted,'CALLER_FENCE');this.callers.get(id)!.fence();}
  /** CHECK-only live claim. A reopened historical owner cannot claim the old
   * producer: the existing cached kernel identity/incarnation must still match. */
  async claimCallerCheck(sessionId:string, jobId:string) {
    await this.tail;if(this.closed||this.failed)unavailable();
    const coding=await import('./codingAgent.js'), store=await coding.readCodingWorkspaceStore(this.identity.path);
    const job=store.caller?.checkJobs.find(j=>j.id===jobId&&j.sessionId===sessionId);
    const producer=await (await import('./codingWorkspaceRecoveryObservation.js')).workspaceRecoveryProducer();
    callerMust(job&&job.state==='reserved'&&job.resultRef===null&&job.revision===1&&isDeepStrictEqual({...producer,helper:job.producer.helper,observer:job.producer.observer},job.producer),'LIVE_CHECK_PRODUCER');
    const session=this.current.store?.sessions.find(s=>s.id===sessionId);callerMust(isCallerSession(session),'CHECK_SESSION');await this.requireCallerCheckOrigin(session);
    this.callerChecks.add(sessionId);return structuredClone(session);
  }
  private async requireCallerCheckOrigin(s:CallerRuntimeSession){
    callerMust(sameRoot(s.origin.dataRoot,this.identity),'CHECK_ROOT');
    callerMust((await agentOriginAvailability(this.identity.path,s.origin)).status==='AVAILABLE','CHECK_ORIGIN');
    const code=await (await import('./codingAgent.js')).readCodingWorkspaceStore(this.identity.path), e=code.caller?.executions.find(e=>e.id===s.origin.executionId);
    callerMust(e&&e.sessionId===s.id&&e.incarnation===s.incarnation&&e.phase==='running'&&callerHash(s.envelope.capabilities[0].maximum)===e.frozenAuthorityRef.sha256,'CHECK_EXECUTION');
  }
  private callerCheckSession(store:VersionedAgentSessionStore,id:string){const s=store.sessions.find(s=>s.id===id);callerMust(isCallerSession(s)&&this.callerChecks.has(id),'CHECK_LIVE');return s;}
  async callerCheckFence(id:string){await this.tail;if(this.failed||this.closed||this.executionSignal(id).aborted)unavailable();const disk=await readStore(this.identity.path);callerMust(disk.bytes===this.current.bytes,'CHECK_RUNTIME_GENERATION');const s=this.callerCheckSession(disk.store!,id);callerMust(s.lifecycle==='running'&&!s.cancelFence&&Date.now()<s.budget.dispatchDeadline,'CHECK_FENCE');await this.requireCallerCheckOrigin(s);return structuredClone(s);}
  trackCallerCheck<T>(id:string,work:()=>Promise<T>):Promise<T>{this.callerCheckSession(this.current.store!,id);if(this.closed||this.failed||this.executionSignal(id).aborted)return Promise.reject(new Error('CHECK_FENCED'));const pending=Promise.resolve().then(work);let owned=this.owned.get(id);if(!owned){owned=new Set();this.owned.set(id,owned);}owned.add(pending);const release=()=>{owned!.delete(pending);if(!owned!.size)this.owned.delete(id);};void pending.then(release,release);return pending;}
  private callerCheckEvent(s:CallerRuntimeSession,kind:AgentEvent['kind'],reason:AgentEvent['reason'],callId:string|null){const at=Math.max(Date.now(),s.updatedAt);s.updatedAt=at;s.events.push({id:callerId('ae'),order:s.events.length+1,kind,reason,at,callId,result:null,executor:null});s.revision=s.events.length;}
  async requestCallerCheck(id:string,input:{jobId:string;generationId:string;requestSha:string;authorityRef:CallerRef}){
    return this.change(store=>{const s=this.callerCheckSession(store,id);callerMust(s.calls.filter(c=>c.family==='CHECK').length<3&&s.calls.every(c=>c.settlement==='confirmed'),'CHECK_SLOT');const c={id:callerId('ac'),token:callerId('ct'),generationId:input.generationId,family:'CHECK' as const,operation:'run',requestRef:{owner:'coding' as const,id:input.jobId,sha256:input.requestSha},requestSha:input.requestSha,authorityRef:input.authorityRef,dispatch:'not_attempted' as const,settlement:'pending' as const,resultRef:null,resultSha:null,reason:'trusted_profile',executor:null};s.calls.push(c);s.budget.tools++;s.budget.checks++;this.callerCheckEvent(s,'REQUESTED','call_requested',c.id);return c;},false,2,true);
  }
  async attemptCallerCheck(id:string,callId:string){return this.change(store=>{const s=this.callerCheckSession(store,id),c=s.calls.find(c=>c.id===callId);callerMust(c&&c.family==='CHECK'&&c.dispatch==='not_attempted'&&c.settlement==='pending','CHECK_ATTEMPT');c.dispatch='attempted';this.callerCheckEvent(s,'ATTEMPTED','execution_started',c.id);return s.revision;},false,2,true);}
  async settleCallerCheck(id:string,callId:string,result:CallerRef|null){
    if(result){const code=await (await import('./codingAgent.js')).readCodingWorkspaceStore(this.identity.path);callerMust(code.caller?.checkJobs.some(j=>j.sessionId===id&&j.release?.runtimeCallId===callId&&j.resultRef?.sha256===result.sha256)||code.caller?.checkJobs.some(j=>j.sessionId===id&&j.release===null&&j.resultRef?.sha256===result.sha256),'CHECK_RESULT');const artifact=code.artifacts.find(a=>a.sha256===result.sha256);callerMust(artifact&&artifact.kind==='check-evidence'&&(await import('./codingWorkspaceForms.js')).workspaceHash((await read(this.identity.path,artifact.relative))??'')===result.sha256,'CHECK_RESULT_BYTES');}
    return this.change(store=>{const s=this.callerCheckSession(store,id),c=s.calls.find(c=>c.id===callId);callerMust(c&&c.family==='CHECK'&&c.settlement==='pending','CHECK_SETTLEMENT');if(result){c.settlement='confirmed';c.resultRef=result;c.resultSha=result.sha256;this.callerCheckEvent(s,'COMPLETED','canonical_result',c.id);}else{callerMust(c.dispatch==='attempted','CHECK_UNKNOWN');c.settlement='unknown';this.callerCheckEvent(s,'UNKNOWN','process_interrupted',c.id);}return structuredClone(c);},this.closed,2,true);
  }
  async stopCallerCheck(target:{sessionId:string;incarnation:string;executionId:string}){const s=this.callerCheckSession(this.current.store!,target.sessionId);callerMust(s.incarnation===target.incarnation&&s.origin.executionId===target.executionId,'CHECK_STOP_TARGET');this.executionSignal(s.id);this.signals.get(s.id)!.abort();await this.drain(s.id);}
  private session(store: VersionedAgentSessionStore, id: string) {
    const session = store.sessions.find(s => s.id === id);
    if(isCallerSession(session))throw new Error('CALLER_EXECUTION_UNAVAILABLE');
    if (!session) throw new Error('Runtime session unavailable.');
    // A reopened owner cannot continue another execution incarnation.
    if (session.incarnation !== this.incarnation) throw new Error('Runtime historical session cannot resume.');
    return session;
  }
  private legacySession(store: VersionedAgentSessionStore, id: string): AgentSession {
    const session = this.session(store, id);
    if (isResearchSession(session) || isDocumentResearchSession(session) || isPhaseSession(session)) throw new Error('Research requires trusted Research API.');
    if ('kind' in session.origin) throw new Error('Coding execution requires trusted Coding API.');
    if (store.schemaVersion !== 1) throw new Error('Runtime v2 generic execution unenabled.');
    return session as AgentSession;
  }
  private codingSession(store: VersionedAgentSessionStore, id: string): CodingSession {
    const session = this.session(store, id);
    if (store.schemaVersion !== 2 || !('kind' in session.origin) || isWorkspaceSession(session)) throw new Error('Not a Coding Runtime session.');
    return session as CodingSession;
  }
  private requireCodingUnfenced(session: CodingSession) {
    if (this.closed || session.cancelFence || this.executionSignal(session.id).aborted) throw new CodingFenceError('Coding Runtime execution cancelled or admission closed.');
  }
  private async requireCodingOrigin(origin: CodingTaskOrigin) {
    if (!sameRoot(origin.dataRoot, this.identity) || (await agentOriginAvailability(this.identity.path, origin)).status !== 'AVAILABLE') throw new Error('Coding Runtime origin unavailable or root changed.');
  }
  async requireCodingRunnable(id: string): Promise<CodingSession> {
    await this.tail;
    if (this.failed || this.closed) unavailable();
    const disk = await readStore(this.identity.path);
    if (disk.bytes !== this.current.bytes) throw new Error('Runtime generation changed outside its owner.');
    const s = this.codingSession(disk.store!, id);
    if (s.lifecycle !== 'running') throw new Error('Coding Runtime session is not runnable.');
    await this.requireCodingOrigin(s.origin);
    this.requireCodingUnfenced(s);
    return structuredClone(s);
  }

  private researchFence(s: ResearchSession | DocumentResearchSession) {
    try {
      if (this.closed || s.cancelFence || this.executionSignal(s.id).aborted) throw new Error('Research cancelled or closed.');
      const lease = this.researchLeases.get(s.id); if (!lease) throw new Error('Research lease unavailable.'); lease.fence();
    } catch (error) { throw new ResearchFenceError('Research authority/session unavailable.', { cause: error }); }
  }
  private researchSession(store: VersionedAgentSessionStore, id: string) {
    const s = this.session(store,id);
    if (store.schemaVersion !== 2 || !isResearchSession(s)) throw new Error('Not an admitted Research root.');
    return s;
  }
  async requireResearchRunnable(id: string) {
    await this.tail; if (this.failed) unavailable();
    const disk=await readStore(this.identity.path);
    if(disk.bytes!==this.current.bytes || !disk.store) throw new Error('Research Runtime generation changed.');
    const s=this.researchSession(disk.store,id);this.researchFence(s);
    if(s.lifecycle!=='running') throw new Error('Research not runnable.');
    const request=await requireOrigin(this.identity.path,s.origin);this.researchFence(s);
    if(request.length>8000) throw new Error('Research request exceeds bound.');
    return {session:structuredClone(s),request};
  }
  /** Only called with live Conversations-issued document custody, never HTTP grant objects. */
  admitDocumentResearch(input:{origin:MessageReference;grant:DocumentResearchGrant;provider:ProviderIdentity;documents:DocumentEvidence[]},lease:ResearchLease){
    const id=`as_${randomUUID()}`;this.researchLeases.set(id,lease);
    return this.change(store=>{if(store.schemaVersion!==2||!isDeepStrictEqual(input.grant.dataRoot,this.identity)||store.sessions.some(s=>s.parentId===null&&isDeepStrictEqual(s.origin,input.origin)))throw Error('Document Research root/origin unavailable.');this.reservePhaseAdmission(store,RESEARCH_LIMITS.rootBytes);const at=Date.now();const s:DocumentResearchSession={id,roleContract:{kind:'research',version:2},origin:structuredClone(input.origin),parentId:null,provider:structuredClone(input.provider),incarnation:this.incarnation,lifecycle:'admitted',envelope:{principal:'local-owner',approval:'unenabled',capabilities:[structuredClone(input.grant)]},calls:[],cancelFence:false,revision:0,createdAt:at,updatedAt:at,terminalResult:null,events:[],snapshots:[],exchange:null,claim:null};this.event(s,'ENVELOPE_ADMITTED');s.snapshots=input.documents.map(document=>({kind:'chat-document-snapshot',version:1,id:`rs_${randomUUID()}`,sessionId:id,incarnation:s.incarnation,eventId:s.events[0].id,document:structuredClone(document)}));store.sessions.push(s);return s;},false,2).catch(error=>{this.researchLeases.delete(id);throw error;});
  }
  private documentSession(store:VersionedAgentSessionStore,id:string){const s=this.session(store,id);if(!isDocumentResearchSession(s))throw Error('Document Research session required.');return s;}
  async documentResearchSnapshot(id:string){await this.tail;if(this.failed)unavailable();return structuredClone(this.documentSession(this.current.store!,id));}
  startDocumentResearch(id:string){return this.change(store=>{const s=this.documentSession(store,id);this.researchFence(s);s.lifecycle='running';this.event(s,'RUNNING');});}
  recordDocumentExchange(id:string,exchange:DocumentExchange){return this.change(store=>{const s=this.documentSession(store,id);this.researchFence(s);if(s.exchange)throw Error('Document generation already issued.');s.exchange=structuredClone(exchange);this.event(s,'MODEL_REQUESTED');});}
  recordDocumentClaim(id:string,text:string){return this.change(store=>{const s=this.documentSession(store,id);this.researchFence(s);if(!s.exchange||s.claim)throw Error('Document claim unavailable.');s.claim={kind:'research-claim',version:1,id:`rc_${randomUUID()}`,generationId:s.exchange.id,snapshotIds:s.exchange.snapshotIds,text,sha256:researchHash(text)};this.event(s,'MODEL_RETURNED');return s.claim;});}
  completeDocumentResearch(id:string){return this.change(store=>{const s=this.documentSession(store,id);this.researchFence(s);if(!s.claim||this.owned.get(id)?.size||this.unconfirmed.has(id))throw Error('Document work unsettled.');s.terminalResult={kind:'research-result',version:1,claimId:s.claim.id};s.lifecycle='completed';this.event(s,'SESSION_COMPLETED',null,s.terminalResult);return s;});}
  failDocumentResearch(id:string){return this.change(store=>{const s=this.documentSession(store,id);if(['admitted','running'].includes(s.lifecycle)){s.lifecycle='failed';this.event(s,'SESSION_FAILED');}});}
  admitResearch(input: {origin: MessageReference; grant: ResearchGrant; provider: ProviderIdentity}, lease: ResearchLease) {
    if(Object.keys(input).sort().join(',')!=='grant,origin,provider') return Promise.reject(new Error('Unsupported Research admission field.'));
    const id=`as_${randomUUID()}`; this.researchLeases.set(id,lease);
    return this.change(store=>{
      if(store.schemaVersion!==2) throw new Error('Research requires v2; no migration.');
      const origin=parseMessageReference(input.origin),grant=parseResearchGrant(input.grant);
      if(!isDeepStrictEqual(grant.dataRoot,this.identity)) throw new Error('Research captured root mismatch.');
      if(store.sessions.some(s=>s.parentId===null && isDeepStrictEqual(s.origin,origin))) throw new Error('Research origin already admitted.');
      this.reservePhaseAdmission(store,RESEARCH_LIMITS.rootBytes);
      const at=Date.now();const s:ResearchSession={id,roleContract:{kind:'research',version:1},origin,parentId:null,provider:structuredClone(input.provider),incarnation:this.incarnation,lifecycle:'admitted',envelope:{principal:'local-owner',approval:'unenabled',capabilities:[grant]},calls:[],cancelFence:false,revision:0,createdAt:at,updatedAt:at,terminalResult:null,events:[],snapshots:[],exchange:null,claim:null};
      this.event(s,'ENVELOPE_ADMITTED');store.sessions.push(s);return s;
    },false,2).catch(error=>{this.researchLeases.delete(id);throw error;});
  }
  startResearch(id:string){return this.change(store=>{const s=this.researchSession(store,id);this.researchFence(s);s.lifecycle='running';this.event(s,'RUNNING');});}
  requestResearchRead(id:string,callId:string,relativePath:string){return this.change(store=>{
    const s=this.researchSession(store,id);this.researchFence(s);const g=s.envelope.capabilities[0];
    if(!g.files.includes(relativePath) || s.calls.length>=4 || s.calls.some(c=>c.id===callId || c.targetDigest===researchHash(JSON.stringify([g.projectId,relativePath])))) throw new Error('Research read outside selected maximum or duplicate.');
    const c:ResearchSession['calls'][number]={id:callId,capability:'coding.project.text',operation:'read',targetDigest:researchHash(JSON.stringify([g.projectId,relativePath])),grantIndex:0,outcome:'not_attempted',result:null,executor:null};s.calls.push(c);this.event(s,'REQUESTED',c.id);return c;
  });}
  attemptResearchRead(id:string,callId:string){return this.change(store=>{const s=this.researchSession(store,id);this.researchFence(s);const c=s.calls.find(c=>c.id===callId);if(!c)throw new Error('Research call missing.');c.outcome='attempted';c.executor={executorId:'coding.project.text/read',buildId:'v1'};this.event(s,'ATTEMPTED',c.id,null,c.executor);});}
  completeResearchRead(id:string,callId:string,source:Pick<ResearchSnapshot,'relativePath'|'text'|'bytes'|'sha256'|'fileIdentity'>){return this.change(store=>{
    const s=this.researchSession(store,id);this.researchFence(s);const c=s.calls.find(c=>c.id===callId);if(!c || c.targetDigest!==researchHash(JSON.stringify([s.envelope.capabilities[0].projectId,source.relativePath])))throw new Error('Research source/call mismatch.');
    const snapshot:ResearchSnapshot={kind:'research-source',version:1,id:`rs_${randomUUID()}`,sessionId:id,incarnation:s.incarnation,callId,eventId:'',projectId:s.envelope.capabilities[0].projectId,fullFile:true,...structuredClone(source)};
    c.outcome='completed';c.result={kind:'research-read',version:1,snapshotId:snapshot.id};this.event(s,'COMPLETED',callId,c.result);snapshot.eventId=s.events.at(-1)!.id;s.snapshots.push(snapshot);return snapshot;
  });}
  failResearchRead(id:string,callId:string){return this.change(store=>{const s=this.researchSession(store,id),c=s.calls.find(c=>c.id===callId);if(c?.outcome==='attempted'){c.outcome='failed';this.event(s,'FAILED',callId);}},this.closed&&!!this.owned.get(id)?.size);}
  recordResearchExchange(id:string,exchange:ResearchExchange){return this.change(store=>{const s=this.researchSession(store,id);this.researchFence(s);if(s.exchange)throw new Error('Research generation already admitted.');s.exchange=structuredClone(exchange);this.event(s,'MODEL_REQUESTED');});}
  recordResearchClaim(id:string,text:string){return this.change(store=>{const s=this.researchSession(store,id);this.researchFence(s);if(!s.exchange || s.claim || text.length>16000)throw new Error('Research result unavailable or oversized.');const claim:ResearchClaim={kind:'research-claim',version:1,id:`rc_${randomUUID()}`,generationId:s.exchange.id,snapshotIds:[...s.exchange.snapshotIds],text,sha256:researchHash(text)};s.claim=claim;this.event(s,'MODEL_RETURNED');return claim;});}
  completeResearch(id:string){return this.change(store=>{const s=this.researchSession(store,id);this.researchFence(s);if(!s.claim || this.owned.get(id)?.size || this.unconfirmed.has(id))throw new Error('Research completion unsettled.');const result:ResearchResult={kind:'research-result',version:1,claimId:s.claim.id};s.terminalResult=result;s.lifecycle='completed';this.event(s,'SESSION_COMPLETED',null,result);return s;});}
  failResearch(id:string){return this.change(store=>{const s=this.researchSession(store,id);if(['admitted','running'].includes(s.lifecycle)){s.lifecycle='failed';this.event(s,'SESSION_FAILED');}});}
    private phaseFence(s: PhaseSession) {
        try {
            if (this.closed || s.cancelFence || this.executionSignal(s.id).aborted)
                throw new Error('Phase3 cancelled or closed.');
            const lease = this.researchLeases.get(s.id);
            if (!lease)
                throw new Error('Phase3 lease unavailable.');
            lease.fence();
            if (s.parentId) {
                const parent = this.current.store?.sessions.find(p => p.id === s.parentId);
                if (!parent || !isPhaseSession(parent) || parent.lifecycle !== 'running' || parent.cancelFence || this.executionSignal(parent.id).aborted)
                    throw new Error('Reviewer parent unavailable.');
            }
        }
        catch (error) {
            throw new ResearchFenceError('Phase3 authority/session unavailable.', { cause: error });
        }
    }
    private phaseSession(store: VersionedAgentSessionStore, id: string): PhaseSession {
        const s = this.session(store, id);
        if (store.schemaVersion !== 2 || !isPhaseSession(s))
            throw new Error('Not a Phase3 session.');
        return s;
    }
    private reservePhaseAdmission(store: VersionedAgentSessionStore, amount: number) {
        let reserved = 0;
        for (const s of store.sessions) {
            if (s.parentId !== null || !['admitted', 'running', 'cancelling'].includes(s.lifecycle))
                continue;
            if (isResearchSession(s))
                reserved += Math.max(0, RESEARCH_LIMITS.rootBytes - researchBytes(s));
            if (isPhaseSession(s)) {
                const size = researchBytes(s) + store.sessions.filter(c => c.parentId === s.id).reduce((n, c) => n + researchBytes(c), 0);
                reserved += Math.max(0, (s.roleContract.kind === 'review-root' ? 2 : 1) * RESEARCH_LIMITS.rootBytes - size);
            }
        }
        if (Math.max(Buffer.byteLength(this.current.bytes ?? ''), researchBytes(store)) + reserved + amount + 4096 > RESEARCH_LIMITS.storeAdmissionBytes)
            throw new Error('New Phase3 root admission ceiling exceeded.');
    }
    private newPhase(id: string, origin: MessageReference, kind: PhaseSession['roleContract']['kind'], provider: ProviderIdentity | null): PhaseSession {
        const at = Date.now();
        return { id, origin, parentId: null, roleContract: { kind, version: 1 }, provider, incarnation: this.incarnation, lifecycle: 'admitted', envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [] }, calls: [], cancelFence: false, revision: 0, createdAt: at, updatedAt: at, terminalResult: null, events: [], target: null, sourceScope: null, snapshot: null, exchange: null, assessment: null, findings: null };
    }
    admitReviewRoot(input: {
        origin: MessageReference;
        target: ReviewTarget;
        envelope: ReturnType<typeof parseReviewRootEnvelope>;
        provider: ProviderIdentity;
    }, lease: ResearchLease) {
        if (Object.keys(input).sort().join(',') !== 'envelope,origin,provider,target')
            return Promise.reject(new Error('Unsupported review admission field.'));
        const id = `as_${randomUUID()}`;
        this.researchLeases.set(id, lease);
        return this.change(store => {
            if (store.schemaVersion !== 2)
                throw new Error('Review requires v2; no migration.');
            const origin = parseMessageReference(input.origin), envelope = parseReviewRootEnvelope(input.envelope), scope = envelope.capabilities[0];
            if (!isDeepStrictEqual(scope.dataRoot, this.identity))
                throw new Error('Review root mismatch.');
            const target = store.sessions.find(s => s.id === input.target.sessionId);
            if (!target || !isResearchSession(target) || !isDeepStrictEqual(makeReviewTarget(target), input.target) || !isDeepStrictEqual(target.envelope.capabilities[0], scope))
                throw new Error('Review target unavailable.');
            if (store.sessions.some(s => s.parentId === null && isDeepStrictEqual(s.origin, origin)))
                throw new Error('Review origin already admitted.');
            this.reservePhaseAdmission(store, 2 * RESEARCH_LIMITS.rootBytes);
            const s = this.newPhase(id, origin, 'review-root', structuredClone(input.provider));
            s.target = structuredClone(input.target);
            s.envelope = envelope;
            s.sourceScope = structuredClone(scope);
            this.event(s, 'ENVELOPE_ADMITTED');
            store.sessions.push(s);
            return s;
        }, false, 2).catch(error => {
            this.researchLeases.delete(id);
            throw error;
        });
    }
    admitSecurity(input: {
        origin: MessageReference;
        grant: SnapshotGrant;
    }, lease: ResearchLease) {
        if (Object.keys(input).sort().join(',') !== 'grant,origin')
            return Promise.reject(new Error('Unsupported Security admission field.'));
        const id = `as_${randomUUID()}`;
        this.researchLeases.set(id, lease);
        return this.change(store => {
            if (store.schemaVersion !== 2)
                throw new Error('Security requires v2; no migration.');
            const origin = parseMessageReference(input.origin), grant = parseCandidateSnapshotGrant(input.grant);
            if (!isDeepStrictEqual(grant.scope.dataRoot, this.identity))
                throw new Error('Security root mismatch.');
            if (store.sessions.some(s => s.parentId === null && isDeepStrictEqual(s.origin, origin)))
                throw new Error('Security origin already admitted.');
            this.reservePhaseAdmission(store, RESEARCH_LIMITS.rootBytes);
            const s = this.newPhase(id, origin, 'security', null);
            s.envelope.capabilities = [grant];
            this.event(s, 'ENVELOPE_ADMITTED');
            store.sessions.push(s);
            return s;
        }, false, 2).catch(error => {
            this.researchLeases.delete(id);
            throw error;
        });
    }
    admitScopedSecurity(input: {
        origin: MessageReference;
        grant: ScopedSnapshotGrant;
    }, lease: ResearchLease) {
        if (Object.keys(input).sort().join(',') !== 'grant,origin')
            return Promise.reject(new Error('Unsupported Security admission field.'));
        const id = `as_${randomUUID()}`;
        this.researchLeases.set(id, lease);
        return this.change(store => {
            if (store.schemaVersion !== 2)
                throw new Error('Security requires v2; no migration.');
            const origin = parseMessageReference(input.origin), grant = parseScopedSnapshotGrant(input.grant);
            if (!isDeepStrictEqual(origin,{access:grant.scope.origin.access,conversationId:grant.scope.origin.conversationId,messageId:grant.scope.origin.userMessageId,sha256:grant.scope.origin.userTextSha256})) throw Error('Security origin mismatch.');
            if (!isDeepStrictEqual(grant.scope.dataRoot, this.identity))
                throw new Error('Security root mismatch.');
            if (store.sessions.some(s => s.parentId === null && isDeepStrictEqual(s.origin, origin) && (!isPhaseSession(s)||s.roleContract.kind!=='security'||s.roleContract.version!==2||!['completed','cancelled','failed','interrupted'].includes(s.lifecycle))))
                throw new Error('Security origin already admitted.');
            this.reservePhaseAdmission(store, RESEARCH_LIMITS.rootBytes);
            const s = this.newPhase(id, origin, 'security', null);
            s.roleContract.version=2;
            s.envelope.capabilities = [grant];
            this.event(s, 'ENVELOPE_ADMITTED');
            store.sessions.push(s);
            return s;
        }, false, 2).catch(error => {
            this.researchLeases.delete(id);
            throw error;
        });
    }
    admitPhaseReviewer(parentId: string) {
        const id = `as_${randomUUID()}`, lease = this.researchLeases.get(parentId);
        if (!lease)
            return Promise.reject(new Error('Review lease missing.'));
        this.researchLeases.set(id, lease);
        return this.change(store => {
            if (store.schemaVersion !== 2)
                throw new Error('Review requires v2.');
            const parent = this.phaseSession(store, parentId);
            this.phaseFence(parent);
            if (parent.roleContract.kind !== 'review-root' || parent.lifecycle !== 'running' || store.sessions.some(s => s.parentId === parentId))
                throw new Error('Reviewer parent unavailable or child exists.');
            const s = this.newPhase(id, structuredClone(parent.origin), 'reviewer', structuredClone(parent.provider));
            s.parentId = parentId;
            s.target = structuredClone(parent.target);
            s.sourceScope = structuredClone(parent.sourceScope);
            this.event(s, 'ENVELOPE_ADMITTED');
            store.sessions.push(s);
            return s;
        }).catch(error => {
            this.researchLeases.delete(id);
            throw error;
        });
    }
    startPhase(id: string) {
        return this.change(store => {
            const s = this.phaseSession(store, id);
            this.phaseFence(s);
            s.lifecycle = 'running';
            this.event(s, 'RUNNING');
        });
    }
    async requirePhaseRunnable(id: string) {
        await this.tail;
        if (this.failed)
            unavailable();
        const disk = await readStore(this.identity.path);
        if (disk.bytes !== this.current.bytes || !disk.store)
            throw new Error('Phase3 Runtime generation changed.');
        const s = this.phaseSession(disk.store, id);
        this.phaseFence(s);
        if (s.lifecycle !== 'running')
            throw new Error('Phase3 not runnable.');
        const request = await requireOrigin(this.identity.path, s.origin);
        this.phaseFence(s);
        if (request.length > 8000)
            throw new Error('Phase3 request exceeds bound.');
        await this.researchLeases.get(id)!.check(false);
        this.phaseFence(s);
        return { session: structuredClone(s), request };
    }
    recordPhaseExchange(id: string, exchange: PhaseExchange) {
        return this.change(store => {
            const s = this.phaseSession(store, id);
            this.phaseFence(s);
            if (s.roleContract.kind !== 'reviewer' || s.exchange)
                throw new Error('Reviewer generation unavailable.');
            s.exchange = structuredClone(exchange);
            this.event(s, 'MODEL_REQUESTED');
        });
    }
    recordPhaseAssessment(id: string, input: Pick<PhaseAssessment, 'decision' | 'interpretation'>) {
        return this.change(store => {
            const s = this.phaseSession(store, id);
            this.phaseFence(s);
            if (Object.keys(input).sort().join(',') !== 'decision,interpretation' || s.roleContract.kind !== 'reviewer' || !s.exchange || s.assessment)
                throw new Error('Reviewer output unavailable.');
            const a: PhaseAssessment = { kind: 'reviewer-assessment', version: 1, id: `ra_${randomUUID()}`, generationId: s.exchange.id, decision: input.decision, interpretation: input.interpretation, sha256: researchHash(JSON.stringify([input.decision, input.interpretation])) };
            s.assessment = a;
            this.event(s, 'MODEL_RETURNED');
            return a;
        });
    }
    requestSecurityRead(id: string, callId: string) {
        return this.change(store => {
            const s = this.phaseSession(store, id);
            this.phaseFence(s);
            if (s.roleContract.kind !== 'security' || s.calls.length)
                throw new Error('Security snapshot unavailable.');
            const c: PhaseSession['calls'][number] = { id: callId, capability: 'coding.candidate.snapshot', operation: 'read', targetDigest: (s.roleContract.version===2?parseScopedSnapshotGrant(s.envelope.capabilities[0]):parseCandidateSnapshotGrant(s.envelope.capabilities[0])).scope.bindingDigest, grantIndex: 0, outcome: 'not_attempted', result: null, executor: null };
            s.calls.push(c);
            this.event(s, 'REQUESTED', callId);
            return c;
        });
    }
    attemptSecurityRead(id: string, callId: string) {
        return this.change(store => {
            const s = this.phaseSession(store, id);
            this.phaseFence(s);
            const c = s.calls.find(c => c.id === callId);
            if (!c)
                throw new Error('Security call missing.');
            c.outcome = 'attempted';
            c.executor = { executorId: 'coding.candidate.snapshot/read', buildId: s.roleContract.version===2?'v2':'v1' };
            this.event(s, 'ATTEMPTED', callId, null, c.executor);
        });
    }
    completeSecurityRead(id: string, callId: string, candidate: import('./codingCandidate.js').CodingCandidate) {
        return this.change(store => {
            const s = this.phaseSession(store, id);
            this.phaseFence(s);
            const c = s.calls.find(c => c.id === callId);
            if (s.roleContract.kind !== 'security' || s.roleContract.version!==1 || !c || s.snapshot)
                throw new Error('Security snapshot unavailable.');
            const g = parseCandidateSnapshotGrant(s.envelope.capabilities[0]).scope;
            const snapshot: SecuritySnapshot = { kind: 'candidate-snapshot', version: 1, id: `ss_${randomUUID()}`, callId, eventId: '', taskId: g.taskId, projectId: g.projectId, bindingDigest: g.bindingDigest, contentDigest: g.contentDigest, candidate: structuredClone(candidate) };
            c.outcome = 'completed';
            c.result = { kind: 'candidate-snapshot-ref', version: 1, snapshotId: snapshot.id };
            this.event(s, 'COMPLETED', callId, c.result);
            snapshot.eventId = s.events.at(-1)!.id;
            s.snapshot = snapshot;
            return snapshot;
        });
    }
    completeScopedSecurityRead(id:string,callId:string,candidate:import('./codingCandidate.js').CodingCandidate){
      return this.change(store=>{
       const s=this.phaseSession(store,id);this.phaseFence(s);const c=s.calls.find(c=>c.id===callId);
       if(s.roleContract.kind!=='security'||s.roleContract.version!==2||!c||s.snapshot)throw Error('Scoped snapshot unavailable.');
       const g=parseScopedSnapshotGrant(s.envelope.capabilities[0]).scope;
       if(researchHash(JSON.stringify(candidate.entries))!==g.contentDigest||Buffer.byteLength(JSON.stringify(candidate))>65536)throw Error('Scoped snapshot source changed.');
       const snapshot:ScopedSecuritySnapshot={kind:'candidate-snapshot',version:2,id:`ss_${randomUUID()}`,callId,eventId:'',taskId:g.taskId,projectId:g.projectId,bindingDigest:g.bindingDigest,contentDigest:g.contentDigest,source:scopedSecuritySource(candidate)};
       c.outcome='completed';c.result={kind:'candidate-snapshot-ref',version:2,snapshotId:snapshot.id};this.event(s,'COMPLETED',callId,c.result);snapshot.eventId=s.events.at(-1)!.id;s.snapshot=snapshot;return snapshot;
      });
    }
    recordScopedSecurityFindings(id:string,input:SecurityCheckV2,candidate:import('./codingCandidate.js').CodingCandidate){
      const checked=validateSecurityCheckV2(input,candidate);
      return this.change(store=>{
       const s=this.phaseSession(store,id);this.phaseFence(s);
       if(s.roleContract.kind!=='security'||s.roleContract.version!==2||s.snapshot?.version!==2||s.findings||!isDeepStrictEqual(s.snapshot.source,scopedSecuritySource(candidate))||s.snapshot.contentDigest!==researchHash(JSON.stringify(candidate.entries)))throw Error('Scoped report source changed.');
       const report:ScopedSecurityReport={kind:'security-report',version:2,id:`sf_${randomUUID()}`,snapshotId:s.snapshot.id,...checked,sha256:researchHash(JSON.stringify([checked.checkSetVersion,checked.coverage,checked.findings]))};
       s.findings=report;this.event(s,'FINDINGS_RECORDED');return report;
      });
    }
    failSecurityRead(id: string, callId: string) {
        return this.change(store => {
            const s = this.phaseSession(store, id), c = s.calls.find(c => c.id === callId);
            if (c?.outcome === 'attempted') {
                c.outcome = 'failed';
                this.event(s, 'FAILED', callId);
            }
        }, this.closed && !!this.owned.get(id)?.size);
    }
    recordSecurityFindings(id: string, input: Pick<SecurityReport, 'checkSetVersion' | 'coverage' | 'findings'>) {
        return this.change(store => {
            const s = this.phaseSession(store, id);
            this.phaseFence(s);
            if (Object.keys(input).sort().join(',') !== 'checkSetVersion,coverage,findings' || s.roleContract.kind !== 'security' || s.roleContract.version!==1 || !s.snapshot || s.findings)
                throw new Error('Security result unavailable.');
            const report: SecurityReport = { kind: 'security-report', version: 1, id: `sf_${randomUUID()}`, snapshotId: s.snapshot.id, ...structuredClone(input), sha256: researchHash(JSON.stringify([input.checkSetVersion, input.coverage, input.findings])) };
            s.findings = report;
            this.event(s, 'FINDINGS_RECORDED');
            return report;
        });
    }
    completePhase(id: string) {
        return this.change(store => {
            const s = this.phaseSession(store, id);
            this.phaseFence(s);
            this.requireChildrenSettled(store, id);
            if (this.owned.get(id)?.size || this.unconfirmed.has(id))
                throw new Error('Phase3 completion unsettled.');
            let result: PhaseResult;
            if (s.roleContract.kind === 'security') {
                if (!s.findings)
                    throw new Error('Security report missing.');
                result = { kind: 'security-result', version: s.roleContract.version, resultId: s.findings.id };
            }
            else if (s.roleContract.kind === 'reviewer') {
                if (!s.assessment)
                    throw new Error('Reviewer assessment missing.');
                result = { kind: 'reviewer-assessment-ref', version: 1, resultId: s.assessment.id };
            }
            else {
                const child = store.sessions.find(c => c.parentId === id);
                if (!child || !isPhaseSession(child) || child.lifecycle !== 'completed' || !child.assessment)
                    throw new Error('Reviewer child incomplete.');
                result = { kind: 'review-result', version: 1, resultId: child.assessment.id };
            }
            s.terminalResult = result;
            s.lifecycle = 'completed';
            this.event(s, 'SESSION_COMPLETED', null, result);
            return s;
        });
    }
    failPhase(id: string) {
        return this.change(store => {
            const s = this.phaseSession(store, id);
            this.requireChildrenSettled(store, id);
            if (['admitted', 'running'].includes(s.lifecycle)) {
                s.lifecycle = 'failed';
                this.event(s, 'SESSION_FAILED');
            }
        });
    }
  private workspaceSession(store: VersionedAgentSessionStore, id: string): WorkspaceSession {
    const s = this.session(store, id); if (store.schemaVersion !== 2 || !isWorkspaceSession(s)) throw new Error('Not a workspace turn.'); return s;
  }
  private workspaceFence(s: WorkspaceSession) {
    const lease = this.researchLeases.get(s.id);
    if (!lease || this.closed || s.cancelFence || this.executionSignal(s.id).aborted) throw new ResearchFenceError('Workspace execution fenced.');
    lease.fence();
  }
  private workspaceCompletionFence(s: WorkspaceSession) {
    this.workspaceFence(s);
    if (this.failed) unavailable();
    if (s.lifecycle !== 'running' || this.owned.get(s.id)?.size || this.unconfirmed.has(s.id) || s.calls.some(c => ['not_attempted', 'attempted', 'unknown'].includes(c.outcome))) throw new Error('Workspace completion unconfirmed.');
  }
  /** Read-only eligibility before Coding publishes its turn receipt. Runtime still validates its own publication. */
  async checkWorkspaceCompletion(id: string) {
    await this.tail; if (this.failed) unavailable();
    const s = this.workspaceSession(this.current.store!, id); this.workspaceCompletionFence(s);
    if ((await readStore(this.identity.path)).bytes !== this.current.bytes) throw new Error('Runtime generation changed outside its owner.');
    await this.researchLeases.get(id)!.check(true);
    await this.tail; this.workspaceCompletionFence(this.workspaceSession(this.current.store!, id));
  }
  admitWorkspace(input: { origin: WorkspaceOrigin; envelope: WorkspaceEnvelope }, lease: WorkspaceLease): Promise<WorkspaceSession> {
    const id = `as_${randomUUID()}`; this.researchLeases.set(id, lease);
    return this.change(store => {
      if (store.schemaVersion !== 2) throw new Error('Workspace Runtime requires v2; no migration.');
      const origin = parseWorkspaceOrigin(input.origin), envelope = parseWorkspaceEnvelope(input.envelope, origin);
      if (!sameRoot(origin.dataRoot, this.identity) || store.sessions.some(s => isWorkspaceSession(s) && s.origin.turnId === origin.turnId)) throw new Error('Workspace origin/root duplicate/mismatch.');
      const at = Date.now(); const s: WorkspaceSession = { id, roleContract: { kind: 'coding-workspace-turn', version: 1 }, origin, envelope, parentId: null, provider: null, incarnation: this.incarnation, lifecycle: 'admitted', calls: [], cancelFence: false, revision: 0, createdAt: at, updatedAt: at, terminalResult: null, events: [] };
      this.event(s, 'ENVELOPE_ADMITTED'); store.sessions.push(s); return s;
    }, false, 2);
  }
  startWorkspace(id: string) { return this.change(store => { const s = this.workspaceSession(store, id); this.workspaceFence(s); s.lifecycle = 'running'; this.event(s, 'RUNNING'); }); }
  async checkWorkspaceCallAdmission(id: string) {
    await this.tail; if (this.failed) unavailable();
    const s = this.workspaceSession(this.current.store!, id); this.workspaceFence(s);
    if (s.calls.length >= s.envelope.capabilities[0].maximum.budgets.calls) throw new Error('Workspace Runtime call capacity reached.');
    if (s.calls.some(c => ['not_attempted', 'attempted', 'unknown'].includes(c.outcome))) throw new Error('Workspace Runtime prior call unconfirmed.');
  }
  requestWorkspaceCall(id: string, callId: string, operation: 'read' | 'create' | 'edit', targetDigest: string) {
    return this.change(store => { const s = this.workspaceSession(store, id); this.workspaceFence(s); if (s.calls.some(c => c.id === callId)) throw new Error('Duplicate workspace call.');
      s.calls.push({ id: callId, capability: 'coding.workspace', operation, targetDigest, grantIndex: 0, outcome: 'not_attempted', result: null, executor: null }); this.event(s, 'REQUESTED', callId);
    });
  }
  attemptWorkspaceCall(id: string, callId: string) { return this.change(store => { const s = this.workspaceSession(store, id); this.workspaceFence(s); const c = s.calls.find(c => c.id === callId); if (!c) throw new Error('Missing workspace call.'); c.outcome = 'attempted'; c.executor = { executorId: 'coding.workspace', buildId: 'v1' }; this.event(s, 'ATTEMPTED', callId, null, c.executor); }); }
  async settleWorkspaceCall(id: string, callId: string, receipt: WorkspaceReceipt | null, notStarted = false) {
    if (notStarted) {
      await this.tail;
      if (!receipt) throw new Error('No-start settlement requires canonical evidence.');
      const { verifyWorkspaceRuntimeReceipt } = await import('./codingWorkspace.js');
      await verifyWorkspaceRuntimeReceipt(this.identity.path, this.workspaceSession(this.current.store!, id).origin, receipt);
    }
    return this.change(store => { const s = this.workspaceSession(store, id), c = s.calls.find(c => c.id === callId); if (!c) throw new Error('Missing workspace call.'); c.outcome = notStarted ? 'failed' : receipt ? 'completed' : 'unknown'; c.result = receipt && !notStarted ? parseWorkspaceReceipt(receipt, s.origin) : null; this.event(s, notStarted ? 'FAILED' : receipt ? 'COMPLETED' : 'UNKNOWN', callId, c.result); }, this.closed && !!this.owned.get(id)?.size);
  }
  completeWorkspace(id: string, receipt: WorkspaceReceipt) { return this.change(store => { const s = this.workspaceSession(store, id); this.workspaceCompletionFence(s); s.terminalResult = parseWorkspaceReceipt(receipt, s.origin); s.lifecycle = 'completed'; this.event(s, 'SESSION_COMPLETED', null, s.terminalResult); }); }
  admitCoding(input: { origin: CodingTaskOrigin; envelope: CodingEnvelope; provider: ProviderIdentity | null }): Promise<CodingSession> {
    if (Object.keys(input).sort().join(',') !== 'envelope,origin,provider') return Promise.reject(new Error('Unsupported Coding Runtime admission field.'));
    return this.change(store => {
      if (store.schemaVersion !== 2) throw new Error('Runtime v1 refuses Coding admission; no conversion.');
      const origin = parseCodingTaskOrigin(input.origin), envelope = parseCodingEnvelope(input.envelope, origin);
      if (envelope.capabilities.length !== 1) throw new Error('Coding admission requires one frozen candidate maximum.');
      if (store.sessions.some(s => 'kind' in s.origin && 'taskId' in s.origin && s.origin.taskId === origin.taskId)) throw new Error('Runtime origin already admitted.');
      const at = Date.now();
      const s: CodingSession = { id: `as_${randomUUID()}`, origin, envelope, parentId: null, provider: structuredClone(input.provider), incarnation: this.incarnation, lifecycle: 'admitted', calls: [], cancelFence: false, revision: 0, createdAt: at, updatedAt: at, terminalResult: null, events: [] };
      this.event(s, 'ENVELOPE_ADMITTED'); store.sessions.push(s); return s;
    }, false, 2);
  }
  startCoding(id: string) {
    return this.change(store => { const s = this.codingSession(store, id); this.requireCodingUnfenced(s); s.lifecycle = 'running'; this.event(s, 'RUNNING'); });
  }
  requestCodingCall(id: string, input: CodingCallRequest) {
    const request = parseCodingCallRequest(input);
    return this.change(store => {
      const s = this.codingSession(store, id); this.requireCodingUnfenced(s);
      if (s.calls.length) throw new Error('Only one Coding request per session.');
      if (request.taskId !== s.origin.taskId || request.projectId !== s.origin.projectId || !isDeepStrictEqual(request.submission, s.origin.submission)) throw new Error('Coding request/origin mismatch.');
      const c: CodingSession['calls'][number] = { id: request.callId, capability: request.capability, operation: request.operation, targetDigest: codingCallTargetDigest(request), grantIndex: 0, outcome: 'not_attempted', result: null, executor: null };
      s.calls.push(c); this.event(s, 'REQUESTED', c.id); return c;
    });
  }
  private codingCallEvent(id: string, callId: string, kind: 'ATTEMPTED' | 'FAILED' | 'COMPLETED', receipt: CodingCandidateResult | null = null, reason: EventReason = eventReason(kind)) {
    return this.change(store => {
      const s = this.codingSession(store, id), c = s.calls.find(c => c.id === callId);
      if (!c) throw new Error('Coding Runtime call unavailable.');
      if (kind !== 'FAILED') this.requireCodingUnfenced(s);
      const executor = kind === 'ATTEMPTED' ? { executorId: 'coding.task.candidate/generate', buildId: 'v1' } : null;
      c.outcome = kind === 'ATTEMPTED' ? 'attempted' : kind === 'COMPLETED' ? 'completed' : 'failed';
      if (executor) c.executor = executor;
      c.result = receipt; this.event(s, kind, callId, receipt, executor, reason);
    }, this.closed && !!this.owned.get(id)?.size);
  }
  attemptCodingCall(id: string, callId: string) { return this.codingCallEvent(id, callId, 'ATTEMPTED'); }
  completeCodingCall(id: string, callId: string, receipt: CodingCandidateResult) { return this.codingCallEvent(id, callId, 'COMPLETED', parseCodingCandidateResult(receipt)); }
  failCodingCall(id: string, callId: string, reason: 'execution_failed' | 'invalid_result' = 'execution_failed') { return this.codingCallEvent(id, callId, 'FAILED', null, reason); }
  completeCoding(id: string, receipt: CodingCandidateResult) {
    const result = parseCodingCandidateResult(receipt);
    return this.change(store => {
      const s = this.codingSession(store, id); this.requireCodingUnfenced(s);
      if (this.owned.get(id)?.size || this.unconfirmed.has(id)) throw new Error('Runtime work has not settled.');
      if (!s.calls.some(c => c.outcome === 'completed' && isDeepStrictEqual(c.result, result))) throw new Error('Coding completion requires matching completed candidate receipt.');
      s.lifecycle = 'completed'; s.terminalResult = result; this.event(s, 'SESSION_COMPLETED', null, result);
    });
  }
  failCoding(id: string, reason: 'execution_failed' | 'invalid_result' = 'execution_failed') {
    return this.change(store => { const s = this.codingSession(store, id); s.lifecycle = 'failed'; this.event(s, 'SESSION_FAILED', null, null, null, reason); });
  }
  private requireParent(store: VersionedAgentSessionStore, child: AgentSession) {
    if (child.parentId === null) return;
    const parent = this.legacySession(store, child.parentId);
    if (parent.parentId !== null || parent.lifecycle !== 'running' || parent.cancelFence || this.executionSignal(parent.id).aborted) throw new Error('Reviewer parent is not runnable.');
  }
  private requireChildrenSettled(store: VersionedAgentSessionStore, id: string) {
    if (store.sessions.some(s => s.parentId === id && ['admitted', 'running', 'cancelling'].includes(s.lifecycle))) throw new Error('Reviewer child has not settled.');
  }
  async admitReviewer(parentId: string, rawInput: unknown, rawEnvelope: Envelope) {
    const input = parseReviewerInput(rawInput), envelope = parseEnvelope(rawEnvelope);
    return this.change(store => {
      const parent = this.legacySession(store, parentId);
      if (parent.parentId !== null || parent.lifecycle !== 'running' || parent.cancelFence || this.executionSignal(parentId).aborted) throw new Error('Reviewer parent is not runnable.');
      if (store.sessions.some(s => s.parentId === parentId)) throw new Error('Reviewer child already admitted.');
      if (!envelopeSubset(envelope, parent.envelope)) throw new Error('Reviewer child exceeds parent.');
      const at = Date.now();
      const child: AgentSession = { id: `as_${randomUUID()}`, origin: structuredClone(parent.origin), parentId, provider: structuredClone(parent.provider), incarnation: this.incarnation, lifecycle: 'admitted', envelope, calls: [], cancelFence: false, revision: 0, createdAt: at, updatedAt: at, terminalResult: null, events: [] };
      this.event(child, 'ENVELOPE_ADMITTED', null, { kind: 'reviewer-input', sha256: createHash('sha256').update(JSON.stringify(input)).digest('hex') });
      store.sessions.push(child); return child;
    }).then(child => { this.reviewerInputs.set(child.id, input); return child; });
  }
  completeReviewer(id: string, text: string) {
    if (typeof text !== 'string' || text.length > 16000) return Promise.reject(new Error('Invalid Reviewer finding.'));
    return this.change(store => {
      const s = this.legacySession(store, id); this.requireParent(store, s);
      if (!s.parentId || !this.reviewerInputs.has(id) || this.executionSignal(id).aborted || this.owned.get(id)?.size || this.unconfirmed.has(id)) throw new Error('Reviewer completion unavailable.');
      s.lifecycle = 'completed';
      s.terminalResult = { kind: 'reviewer-finding', sha256: createHash('sha256').update(text).digest('hex') };
      this.event(s, 'SESSION_COMPLETED', null, s.terminalResult);
      return { kind: 'advisory-review' as const, sessionId: s.id, parentId: s.parentId, inputSha256: (s.events[0].result as import('./agentSessionContracts.js').ReviewerReceipt).sha256, sha256: s.terminalResult.sha256, text };
    });
  }
  async failReviewer(id: string) {
    const s = this.legacySession(this.current.store!, id);
    if (!s.parentId) throw new Error('Not a Reviewer child.');
    await this.drain(id);
    if (this.executionSignal(id).aborted) return this.stop({ sessionId: id, incarnation: s.incarnation });
    await this.fail(id);
  }
  private event(s: AgentSession | CodingSession | ResearchSession | DocumentResearchSession | PhaseSession | WorkspaceSession, kind: EventKind, callId: string | null = null, result: CallResult | CodingCandidateResult | null = null, executor: ExecutorIdentity | null = null, reason: EventReason = eventReason(kind)) {
    const at = s.events.length === 0 ? s.createdAt : Math.max(Date.now(), s.updatedAt);
    (s.events as (Omit<AgentEvent, 'result'> & { result: CallResult | CodingCandidateResult | null })[]).push({ id: `ae_${randomUUID()}`, order: s.events.length + 1, kind, reason, at, callId, result, executor });
    s.updatedAt = at; s.revision = s.events.length;
  }
  admit(input: { origin: MessageReference; envelope: Envelope; provider: ProviderIdentity | null }) {
    // Closed input surface: caller cannot supply identity, parent, events or state.
    if (Object.keys(input).some(k => !['origin', 'envelope', 'provider'].includes(k))) return Promise.reject(new Error('Unsupported Runtime admission field.'));
    return this.change(store => {
      if (store.schemaVersion !== 1) throw new Error('Runtime v2 generic admission unenabled.');
      const origin = parseMessageReference(input.origin), envelope = parseEnvelope(input.envelope);
      if (store.sessions.some(s => s.parentId === null && isDeepStrictEqual(s.origin, origin))) throw new Error('Runtime origin already admitted.');
      const at = Date.now();
      const s: AgentSession = { id: `as_${randomUUID()}`, origin, envelope, parentId: null, provider: structuredClone(input.provider), incarnation: this.incarnation, lifecycle: 'admitted', calls: [], cancelFence: false, revision: 0, createdAt: at, updatedAt: at, terminalResult: null, events: [] };
      this.event(s, 'ENVELOPE_ADMITTED'); store.sessions.push(s); return s;
    });
  }
  start(id: string) { return this.change(store => { const s = this.legacySession(store, id); this.requireParent(store, s); s.lifecycle = 'running'; this.event(s, 'RUNNING'); }); }
  requestCall(id: string, request: CallRequest, reservedId = `ac_${randomUUID()}`) {
    return this.change(store => {
      const s = this.legacySession(store, id); this.requireParent(store, s); const call = { ...parseCallRequest(request), id: reservedId, outcome: 'not_attempted' as const, result: null, executor: null };
      s.calls.push(call); this.event(s, 'REQUESTED', call.id); return call;
    });
  }
  private callEvent(id: string, callId: string, kind: 'ATTEMPTED' | 'DENIED' | 'COMPLETED' | 'FAILED', result: CallResult | null = null, executor: ExecutorIdentity | null = null, reason: EventReason = eventReason(kind)) {
    return this.change(store => {
      const s = this.legacySession(store, id), c = s.calls.find(c => c.id === callId);
      if (!c) throw new Error('Runtime call unavailable.');
      c.outcome = kind === 'ATTEMPTED' ? 'attempted' : kind === 'DENIED' ? 'denied' : kind === 'COMPLETED' ? 'completed' : 'failed';
      if (kind === 'ATTEMPTED') c.executor = executor;
      c.result = result; this.event(s, kind, callId, result, executor, reason);
    }, this.closed && !!this.owned.get(id)?.size);
  }
  attemptCall(id: string, callId: string, executor: ExecutorIdentity) { return this.callEvent(id, callId, 'ATTEMPTED', null, executor); }
  denyCall(id: string, callId: string) { return this.callEvent(id, callId, 'DENIED'); }
  completeCall(id: string, callId: string, result: MessageReference) { return this.callEvent(id, callId, 'COMPLETED', result); }
  completeTreeCall(id: string, callId: string, receipt: import('./agentSessionContracts.js').TreeReceipt) { return this.callEvent(id, callId, 'COMPLETED', receipt); }
  failCall(id: string, callId: string, reason: 'execution_failed' | 'invalid_result' = 'execution_failed') { return this.callEvent(id, callId, 'FAILED', null, null, reason); }
  complete(id: string, result: MessageReference) { return this.change(store => { if (this.owned.get(id)?.size || this.unconfirmed.has(id)) throw new Error('Runtime work has not settled.'); const s = this.legacySession(store, id); this.requireChildrenSettled(store, id); if (s.parentId) throw new Error('Reviewer completion requires advisory evidence.'); s.lifecycle = 'completed'; s.terminalResult = result; this.event(s, 'SESSION_COMPLETED', null, result); }); }
  fail(id: string, reason: 'execution_failed' | 'invalid_result' = 'execution_failed') { return this.change(store => { const s = this.legacySession(store, id); this.requireChildrenSettled(store, id); s.lifecycle = 'failed'; this.event(s, 'SESSION_FAILED', null, null, null, reason); }); }
  cancel(id: string) {
    this.executionSignal(id); this.signals.get(id)!.abort();
    for (const child of this.current.store?.sessions.filter(s => s.parentId === id) ?? []) {
      this.executionSignal(child.id); this.signals.get(child.id)!.abort();
    }
    return this.change(store => {
      const target = this.session(store, id);
      for (const s of [target, ...store.sessions.filter(s => s.parentId === id)]) {
        if(isCallerSession(s))throw new Error('CALLER_EXECUTION_UNAVAILABLE');
        if (['cancelling', 'cancelled', 'completed', 'failed', 'interrupted'].includes(s.lifecycle)) continue;
        this.executionSignal(s.id); this.signals.get(s.id)!.abort();
        s.cancelFence = true; s.lifecycle = 'cancelling'; this.event(s, 'CANCEL_REQUESTED');
      }
    });
  }
  private interrupted(s: AgentSession | CodingSession | ResearchSession | DocumentResearchSession | PhaseSession | WorkspaceSession) {
    for (const c of s.calls) if (c.outcome === 'attempted') { c.outcome = 'unknown'; this.event(s, 'UNKNOWN', c.id); }
    s.lifecycle = 'interrupted'; this.event(s, 'INTERRUPTED');
  }
  interrupt(id: string) {
    return this.change(store => { this.requireChildrenSettled(store, id); this.interrupted(this.session(store, id)); });
  }
  settleCancellation(id: string) {
    return this.change(store => {
      const s = this.session(store, id);
      if (s.lifecycle === 'cancelled') return;
      if (this.owned.get(id)?.size || this.unconfirmed.has(id)) throw new Error('Runtime work has not settled.');
      for (const c of s.calls) if (c.outcome === 'attempted') { c.outcome = 'unknown'; this.event(s, 'UNKNOWN', c.id); }
      this.requireChildrenSettled(store, id);
      s.lifecycle = 'cancelled'; this.event(s, 'CANCEL_SETTLED');
    });
  }
}

/** Existing lifecycle owners call these hooks; neither acquires/creates a store. */
export async function flushAgentSessions(root: string) {
  const key = await fs.realpath(root);
  const owner = owners.get(key);
  if (owner) await (await owner).flush();
}
export async function closeAgentSessionAdmission(root: string) {
  const key = await fs.realpath(root);
  const owner = owners.get(key);
  if (owner) {
    await (await owner).close();
    // Retire only the successfully closed generation; stale closers cannot remove its replacement.
    if (owners.get(key) === owner) owners.delete(key);
  }
}

export async function workspaceRuntimeRetirementDrained(root:string) {
 const key=(await rootIdentity(root)).path,owner=owners.get(key);if(owner)await (await owner).retirementDrained();
}

async function assertRuntimeExpiryAdmission(root:string) {const bytes=await read(root,'coding/store.json');if(bytes!==null){const value=JSON.parse(bytes);const store=(await import('./codingAgent.js')).parseCodingStore(value);if((store.schemaVersion===4||store.schemaVersion===5)){if(store.threadExpiry)throw new Error('THREAD_EXPIRY_PENDING');}}}

/** Keep tracked callbacks on their existing first-microtask schedule while fencing
 * fresh-process pending expiry before any work is invoked. Full store validation
 * remains at mutation/receipt admission. Never follow owner-store links here. */
function assertRuntimeExpiryWorkAdmission(root:string) {
 let file=root;
 for(const part of ['coding','store.json']){
  file=path.join(file,part);
  try{if(lstatSync(file).isSymbolicLink())throw new Error('Runtime Coding authority is linked.');}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
 }
 if(!lstatSync(file).isFile())throw new Error('Runtime Coding authority is not regular.');
 const value=JSON.parse(readFileSync(file,'utf8'));
 if((value.schemaVersion===4||value.schemaVersion===5)&&value.threadExpiry!==null)throw new Error('THREAD_EXPIRY_PENDING');
}
