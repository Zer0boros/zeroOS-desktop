import {parseConversationCodingOrigin,type ConversationCodingOrigin} from '../shared/contracts/conversationCoding.js';
import {SECURITY_V2_DETAILS,compareSecurityFindings,type SecurityFindingV2,type SecurityCheckV2} from '../shared/codingSecurity.js';
import {parseDocumentEvidence,parseDocumentAnswer,type DocumentEvidence} from '../shared/contracts/documentResearch.js';
import {strictCallerJson} from './codingCallerProtocol.js';
import {parseScopedBinding,type ScopedBinding} from '../shared/contracts/scopedAccess.js';
import { isCallerSession, parseCallerRuntimeSession, type CallerRuntimeSession, type CallerOrigin } from './codingCallerRuntimeForms.js';
import { parseWorkspaceMaximum, parseWorkspaceRoot, type WorkspaceMaximum } from './codingWorkspaceForms.js';
import { persistedCodingCandidate, SECURITY_FINDING_DETAILS } from './codingCandidate.js';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { identityKeys, parseRootDataVolume, type RootDataVolume } from '../shared/contracts/fsIdentity.js';
import { sameRecordedRepository } from './fsIdentity.js';
const volume = (v: unknown) => { try { parseRootDataVolume(v); } catch { requireThat(false, 'invalid volume identity'); } };

/** Version 1 is inert execution metadata, not a capability catalogue or grant issuer. */
export type MessageReference = { access: 'user' | 'advanced' | 'admin'; conversationId: string; messageId: string; sha256: string };
export type TreeGrant = { capability: 'coding.project.tree'; version: 1; operation: 'list'; projectId: string; roots: string[]; approvalScope: string; grantedAt: number; policyRef: string };
/** B14 SEARCH grant shape — closed exact-key parsing; not admitted on the tree Envelope. */
export type SearchGrant = { capability: 'coding.project.search'; version: 1; operation: 'search'; projectId: string; roots: string[]; approvalScope: string; grantedAt: number; policyRef: string };
/** B14 draft status/diff grant shapes — task-scoped, read-only; ARE wires admission later. */
export type DraftStatusGrant = { capability: 'coding.draft.status'; version: 1; operation: 'status'; projectId: string; taskId: string; baseCommit: string; worktreePath: string; roots: string[]; approvalScope: string; grantedAt: number; policyRef: 'coding.task.create' };
export type DraftDiffGrant = { capability: 'coding.draft.diff'; version: 1; operation: 'diff'; projectId: string; taskId: string; baseCommit: string; worktreePath: string; roots: string[]; approvalScope: string; grantedAt: number; policyRef: 'coding.task.create' };
export type Envelope = { principal: 'local-owner'; approval: 'unenabled'; capabilities: TreeGrant[] };
export type ProviderIdentity = { provider: string; model: string | null; runtime: string | null };
export type ExecutorIdentity = { executorId: string; buildId: string | null };
export type Lifecycle = 'admitted' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
export type CallOutcome = 'not_attempted' | 'attempted' | 'completed' | 'failed' | 'denied' | 'unknown';
/** Untrusted requested identity is evidence, never an executable grant. */
export type CallRequest = { capability: string; operation: string; targetDigest: string; grantIndex: number | null };
export type TreeReceipt = { kind: 'tree-list'; sha256: string; entries: number };
export type ReviewerInput = { request: string; artifacts: { label: string; text: string }[]; evidence: { label: string; text: string }[] };
export type ReviewerReceipt = { kind: 'reviewer-input' | 'reviewer-finding'; sha256: string };
export type SessionResult = WorkspaceReceipt | PhaseResult | ResearchResult | MessageReference | (ReviewerReceipt & { kind: 'reviewer-finding' });
export type CallResult = WorkspaceReceipt | PhaseResult | SecurityReadReceipt | ResearchReadReceipt | ResearchResult | MessageReference | TreeReceipt | ReviewerReceipt;
export type AgentCall = CallRequest & { id: string; outcome: CallOutcome; result: CallResult | null; executor: ExecutorIdentity | null };
export type EventKind = 'FINDINGS_RECORDED' | 'MODEL_REQUESTED' | 'MODEL_RETURNED' | 'ENVELOPE_ADMITTED' | 'RUNNING' | 'REQUESTED' | 'DENIED' | 'ATTEMPTED' | 'COMPLETED' | 'FAILED' | 'UNKNOWN' | 'CANCEL_REQUESTED' | 'CANCEL_SETTLED' | 'SESSION_COMPLETED' | 'SESSION_FAILED' | 'INTERRUPTED';
export type EventReason = 'owner_request' | 'record_admitted' | 'execution_started' | 'call_requested' | 'not_granted' | 'policy_changed' | 'execution_failed' | 'invalid_result' | 'canonical_result' | 'process_interrupted' | 'cancel_settled';
const reasons: Record<EventKind, readonly EventReason[]> = { FINDINGS_RECORDED: ['canonical_result'], MODEL_REQUESTED: ['call_requested'], MODEL_RETURNED: ['canonical_result'], ENVELOPE_ADMITTED: ['record_admitted'], RUNNING: ['execution_started'], REQUESTED: ['call_requested'], DENIED: ['not_granted', 'policy_changed'], ATTEMPTED: ['execution_started'], COMPLETED: ['canonical_result'], FAILED: ['execution_failed', 'invalid_result'], UNKNOWN: ['process_interrupted'], CANCEL_REQUESTED: ['owner_request'], CANCEL_SETTLED: ['cancel_settled'], SESSION_COMPLETED: ['canonical_result'], SESSION_FAILED: ['execution_failed', 'invalid_result'], INTERRUPTED: ['process_interrupted'] };
export function eventReason(kind: EventKind): EventReason { return reasons[kind][0]; }
export type AgentEvent = { id: string; order: number; kind: EventKind; reason: EventReason; at: number; callId: string | null; result: CallResult | null; executor: ExecutorIdentity | null };
export type AgentSession = { id: string; origin: MessageReference; parentId: string | null; provider: ProviderIdentity | null; incarnation: string; lifecycle: Lifecycle; envelope: Envelope; calls: AgentCall[]; cancelFence: boolean; revision: number; createdAt: number; updatedAt: number; terminalResult: SessionResult | null; events: AgentEvent[] };
export type AgentSessionStore = { schemaVersion: 1; revision: number; sessions: AgentSession[]; description?: string };

/** Closed Coding tenant evidence. None of these types issues current permission. */
export type SubmissionIdentity = { version: 1; sha256: string };
export type CapturedDataRoot = { path: string; dev: number; ino: number; volume?: RootDataVolume };
export type CodingTaskOrigin = { kind: 'coding-task'; version: 1; taskId: string; projectId: string; submission: SubmissionIdentity; dataRoot: CapturedDataRoot };
export type CodingCandidateGrant = {
  capability: 'coding.task.candidate'; operation: 'generate'; version: 1|2;
  scopedBinding?:ScopedBinding;
  taskId: string; projectId: string; submission: SubmissionIdentity;
  repository: { path: string; device: number; inode: number; commonPath: string; commonDevice: number; commonInode: number; volume?: RootDataVolume };
  projectPath: string; roots: string[]; approvalScope: string; grantedAt: number;
  policyRef: 'coding.task.create'; worktreePath: string;
};
export type CodingCallRequest = { callId: string; capability: 'coding.task.candidate'; version: 1; operation: 'generate'; taskId: string; projectId: string; submission: SubmissionIdentity };
export type CodingCandidateResult = { kind: 'coding-candidate'; version: 1; taskId: string; projectId: string; submission: SubmissionIdentity; candidateBindingDigest: string; evidenceDigest: string };
export type CodingEnvelope = Omit<Envelope, 'capabilities'> & { capabilities: CodingCandidateGrant[] };
export type CodingSession = Omit<AgentSession, 'origin' | 'envelope' | 'calls' | 'events' | 'terminalResult'> & {
  origin: CodingTaskOrigin; envelope: CodingEnvelope;
  calls: (Omit<AgentCall, 'result'> & { result: CodingCandidateResult | null })[];
  events: (Omit<AgentEvent, 'result'> & { result: CodingCandidateResult | null })[];
  terminalResult: CodingCandidateResult | null;
};
export type AgentSessionStoreV2 = { schemaVersion: 2; revision: number; sessions: (AgentSession | CodingSession | ResearchSession | DocumentResearchSession | PhaseSession | WorkspaceSession | CallerRuntimeSession)[]; description?: string };
export type LegacyVersionedAgentSessionStore = AgentSessionStore | (Omit<AgentSessionStoreV2, 'sessions'> & { sessions: (AgentSession | CodingSession | ResearchSession | DocumentResearchSession | PhaseSession | WorkspaceSession)[] });
export type VersionedAgentSessionStore = AgentSessionStore | AgentSessionStoreV2;
export type RuntimeOrigin = MessageReference | CodingTaskOrigin | WorkspaceOrigin | CallerOrigin;
type HistoricalSession = AgentSession | CodingSession | ResearchSession | DocumentResearchSession | PhaseSession | WorkspaceSession;
type HistoricalResult = CallResult | CodingCandidateResult;

function requireThat(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(`Runtime record unavailable: ${what}.`); }
function object(value: unknown, keys: string[]): Record<string, unknown> {
  requireThat(value && typeof value === 'object' && !Array.isArray(value), 'expected object');
  const v = value as Record<string, unknown>;
  requireThat(Object.keys(v).every(k => keys.includes(k)), 'unknown field');
  requireThat(keys.filter(k => k !== 'description').every(k => Object.hasOwn(v, k)), 'missing field');
  return v;
}
function token(v: unknown): asserts v is string { requireThat(typeof v === 'string' && /^[\w.:/-]{1,240}$/.test(v), 'invalid identity'); }
function digest(v: unknown) { requireThat(typeof v === 'string' && /^[a-f0-9]{64}$/.test(v), 'invalid digest'); }
function integer(v: unknown) { requireThat(Number.isSafeInteger(v) && (v as number) >= 0, 'invalid integer'); }
function identity(v: unknown, prefix: string) { requireThat(typeof v === 'string' && new RegExp(`^${prefix}_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`).test(v), 'invalid server identity'); }
function array(v: unknown): asserts v is unknown[] { requireThat(Array.isArray(v), 'expected array'); }
function canonicalPath(value: unknown): asserts value is string {
  requireThat(typeof value === 'string' && value.length <= 4096 && path.isAbsolute(value) && path.normalize(value) === value && !/[\x00-\x1f]/.test(value), 'invalid canonical path');
}
function submissionIdentity(value: unknown): SubmissionIdentity {
  const r = object(value, ['version', 'sha256']);
  requireThat(r.version === 1, 'unsupported submission version'); digest(r.sha256);
  return structuredClone(r) as SubmissionIdentity;
}
export function parseCodingTaskOrigin(value: unknown): CodingTaskOrigin {
  const r = object(value, ['kind', 'version', 'taskId', 'projectId', 'submission', 'dataRoot']);
  requireThat(r.kind === 'coding-task' && r.version === 1, 'unsupported Coding origin');
  identity(r.taskId, 'task'); identity(r.projectId, 'proj'); submissionIdentity(r.submission);
  const root = object(r.dataRoot, identityKeys(r.dataRoot, ['path', 'dev', 'ino']));
  canonicalPath(root.path); integer(root.dev); integer(root.ino); if (root.volume !== undefined) volume(root.volume);
  return structuredClone(r) as CodingTaskOrigin;
}
export function parseCodingCandidateGrant(value: unknown): CodingCandidateGrant {
  const v=value as {version?:unknown};
  const g = object(value, ['capability', 'operation', 'version', 'taskId', 'projectId', 'submission', 'repository', 'projectPath', 'roots', 'approvalScope', 'grantedAt', 'policyRef', 'worktreePath',...(v?.version===2?['scopedBinding']:[])]);
  requireThat(g.capability === 'coding.task.candidate' && g.operation === 'generate' && (g.version === 1||g.version===2) && g.policyRef === 'coding.task.create', 'unsupported Coding candidate authority');
  identity(g.taskId, 'task'); identity(g.projectId, 'proj'); submissionIdentity(g.submission);
  digest(g.approvalScope); integer(g.grantedAt);
  const repository = object(g.repository, identityKeys(g.repository, ['path', 'device', 'inode', 'commonPath', 'commonDevice', 'commonInode']));
  canonicalPath(repository.path); canonicalPath(repository.commonPath);
  for (const key of ['device', 'inode', 'commonDevice', 'commonInode']) integer(repository[key]);
  if (repository.volume !== undefined) volume(repository.volume);
  canonicalPath(g.projectPath); canonicalPath(g.worktreePath);
  requireThat(g.projectPath === repository.path || g.projectPath.startsWith(repository.path + path.sep), 'selected project outside repository');
  requireThat(g.worktreePath.endsWith(path.sep + path.join('.zeroos', 'coding-worktrees', g.taskId as string)), 'invalid owned worktree path');
  requireThat(g.worktreePath !== repository.path && !g.worktreePath.startsWith(repository.path + path.sep), 'worktree overlaps primary repository');
  if(g.version===2){const b=parseScopedBinding(g.scopedBinding);requireThat(b.revokedAt===null&&b.projectId===g.projectId&&sameRecordedRepository(b.repository,g.repository as CodingCandidateGrant['repository'])&&b.repository.path===g.projectPath&&b.grantedAt===g.grantedAt,'scoped binding mismatch');}
  array(g.roots); requireThat((g.version===2?g.roots.length===0:g.roots.length > 0) && new Set(g.roots).size === g.roots.length, 'invalid Coding roots');
  for (const root of g.roots) requireThat(typeof root === 'string' && root.length > 0 && root.length <= 4096 && !root.includes('\\') && !/[\x00-\x1f]/.test(root) && !path.posix.isAbsolute(root) && path.posix.normalize(root) === root && !root.split('/').some(p => p === '.' || p === '..'), 'invalid relative Coding root');
  for (const root of g.roots) {
    const full = path.join(repository.path, root as string);
    requireThat(full === g.projectPath || full.startsWith(g.projectPath + path.sep), 'Coding root outside selected project');
  }
  return structuredClone(g) as CodingCandidateGrant;
}
export function parseCodingCandidateResult(value: unknown): CodingCandidateResult {
  const r = object(value, ['kind', 'version', 'taskId', 'projectId', 'submission', 'candidateBindingDigest', 'evidenceDigest']);
  requireThat(r.kind === 'coding-candidate' && r.version === 1, 'unsupported Coding result');
  identity(r.taskId, 'task'); identity(r.projectId, 'proj'); submissionIdentity(r.submission);
  digest(r.candidateBindingDigest); digest(r.evidenceDigest);
  return structuredClone(r) as CodingCandidateResult;
}
/** Fixed server request. Paths, callbacks and executable authority are forbidden. */
export function parseCodingCallRequest(value: unknown): CodingCallRequest {
  const r = object(value, ['callId', 'capability', 'version', 'operation', 'taskId', 'projectId', 'submission']);
  identity(r.callId, 'ac'); identity(r.taskId, 'task'); identity(r.projectId, 'proj'); submissionIdentity(r.submission);
  requireThat(r.capability === 'coding.task.candidate' && r.version === 1 && r.operation === 'generate', 'unsupported Coding request');
  return structuredClone(r) as CodingCallRequest;
}
export function codingCallTargetDigest(value: CodingCallRequest): string {
  const r = parseCodingCallRequest(value);
  return createHash('sha256').update(JSON.stringify(['coding-candidate-request', 1, r.callId, r.capability, r.version, r.operation, r.taskId, r.projectId, r.submission.version, r.submission.sha256]), 'utf8').digest('hex');
}
function isCodingOrigin(value: RuntimeOrigin): value is CodingTaskOrigin { return 'kind' in value && value.kind === 'coding-task'; }
function parseOrigin(value: unknown, version: 1 | 2): RuntimeOrigin {
  return version === 2 && value && typeof value === 'object' && 'kind' in value ? parseCodingTaskOrigin(value) : parseMessageReference(value);
}
export function parseCodingEnvelope(value: unknown, origin: CodingTaskOrigin): CodingEnvelope {
  const e = object(value, ['principal', 'approval', 'capabilities']);
  requireThat(e.principal === 'local-owner' && e.approval === 'unenabled', 'unsupported authority/approval');
  array(e.capabilities); requireThat(e.capabilities.length <= 1, 'only one candidate maximum');
  for (const raw of e.capabilities) {
    const grant = parseCodingCandidateGrant(raw);
    requireThat(matchesCodingIdentity(grant, origin), 'Coding grant/origin mismatch');
  }
  return structuredClone(e) as CodingEnvelope;
}
function matchesCodingIdentity(value: { taskId: string; projectId: string; submission: SubmissionIdentity }, origin: CodingTaskOrigin) {
  return value.taskId === origin.taskId && value.projectId === origin.projectId && isDeepStrictEqual(value.submission, origin.submission);
}
function historicalResult(value: unknown, origin: RuntimeOrigin): HistoricalResult {
  if ('kind' in origin && origin.kind === 'coding-workspace-turn') return parseWorkspaceReceipt(value, origin);
  if (!isCodingOrigin(origin)) return parseCallResult(value);
  const r = parseCodingCandidateResult(value);
  requireThat(matchesCodingIdentity(r, origin), 'Coding result/origin mismatch');
  return r;
}
function terminalResult(value: unknown, session: HistoricalSession): SessionResult | CodingCandidateResult {
  if (isWorkspaceSession(session)) return parseWorkspaceReceipt(value, session.origin);
  if (isPhaseSession(session)) return phaseReference(value,session.roleContract.version) as PhaseResult;
  if (isResearchSession(session) || isDocumentResearchSession(session)) return researchReference(value, 'research-result') as ResearchResult;
  if (isCodingOrigin(session.origin)) return historicalResult(value, session.origin) as CodingCandidateResult;
  return sessionResult(value, session.parentId !== null);
}
export function parseMessageReference(v: unknown): MessageReference {
  const r = object(v, ['access', 'conversationId', 'messageId', 'sha256']);
  requireThat(['user', 'advanced', 'admin'].includes(String(r.access)), 'invalid access');
  token(r.conversationId); token(r.messageId); digest(r.sha256);
  return structuredClone(r) as MessageReference;
}
export function parseCallResult(value: unknown): CallResult {
  if (value && typeof value === 'object' && 'kind' in value) {
    if (value.kind === 'reviewer-input' || value.kind === 'reviewer-finding') {
      const r = object(value, ['kind', 'sha256']); digest(r.sha256);
      return structuredClone(r) as ReviewerReceipt;
    }
    const r = object(value, ['kind', 'sha256', 'entries']);
    requireThat(r.kind === 'tree-list', 'unsupported result'); digest(r.sha256); integer(r.entries);
    requireThat((r.entries as number) <= 200, 'excessive tree receipt');
    return structuredClone(r) as TreeReceipt;
  }
  return parseMessageReference(value);
}
export function parseReviewerInput(value: unknown): ReviewerInput {
  const r = object(value, ['request', 'artifacts', 'evidence']);
  requireThat(typeof r.request === 'string' && r.request.trim().length > 0 && r.request.length <= 8000, 'invalid review request');
  for (const entries of [r.artifacts, r.evidence]) {
    array(entries); requireThat(entries.length <= 16, 'excessive review inputs');
    for (const entry of entries) {
      const item = object(entry, ['label', 'text']);
      requireThat(typeof item.label === 'string' && item.label.trim().length > 0 && item.label.length <= 200, 'invalid review label');
      requireThat(typeof item.text === 'string' && item.text.length <= 16000, 'invalid review payload');
    }
  }
  requireThat(Buffer.byteLength(JSON.stringify(r)) <= 65536, 'excessive review input');
  return structuredClone(r) as ReviewerInput;
}
function sessionResult(value: unknown, child: boolean): SessionResult {
  if (!child) return parseMessageReference(value);
  const receipt = parseCallResult(value);
  requireThat('kind' in receipt && receipt.kind === 'reviewer-finding', 'invalid Reviewer finding');
  return receipt as SessionResult;
}
function executor(v: unknown) { if (v === null) return; const e = object(v, ['executorId', 'buildId']); token(e.executorId); if (e.buildId !== null) token(e.buildId); }
export function parseEnvelope(v: unknown): Envelope {
  const e = object(v, ['principal', 'approval', 'capabilities']);
  requireThat(e.principal === 'local-owner' && e.approval === 'unenabled', 'unsupported authority/approval');
  array(e.capabilities);
  for (const value of e.capabilities) {
    const g = object(value, ['capability', 'version', 'operation', 'projectId', 'roots', 'approvalScope', 'grantedAt', 'policyRef']);
    requireThat(g.capability === 'coding.project.tree' && g.version === 1 && g.operation === 'list', 'unsupported capability/operation');
    token(g.projectId); digest(g.approvalScope); token(g.policyRef); integer(g.grantedAt); array(g.roots);
    requireThat(g.roots.length > 0 && new Set(g.roots).size === g.roots.length, 'invalid roots');
    for (const root of g.roots) requireThat(typeof root === 'string' && root.length <= 4096 && path.isAbsolute(root) && path.normalize(root) === root && !/[\x00-\x1f]/.test(root), 'invalid frozen root');
  }
  requireThat(new Set(e.capabilities.map(g => JSON.stringify(g))).size === e.capabilities.length, 'duplicate grant');
  return structuredClone(e) as Envelope;
}
export function envelopeSubset(childInput: unknown, parentInput: unknown): boolean {
  const child = parseEnvelope(childInput), parent = parseEnvelope(parentInput);
  return child.capabilities.every(c => parent.capabilities.some(p => c.capability === p.capability && c.version === p.version && c.operation === p.operation && c.projectId === p.projectId && c.approvalScope === p.approvalScope && c.grantedAt === p.grantedAt && c.policyRef === p.policyRef && c.roots.every(r => p.roots.some(pr => r === pr || r.startsWith(pr.endsWith(path.sep) ? pr : pr + path.sep)))));
}
/** Shared wire/evidence bounds; reject rather than sanitize the requested name. */
export function parseRequestedAction(capability: unknown, operation: unknown): { capability: string; operation: string } {
  function requestedToken(value: unknown, limit: number): asserts value is string {
    requireThat(typeof value === 'string' && value.length > 0 && value.length <= limit && !/[^\w.:/-]/.test(value), 'invalid requested identity');
  }
  requestedToken(capability, 80); requestedToken(operation, 40);
  return { capability, operation };
}
export function parseCallRequest(v: unknown): CallRequest {
  const c = object(v, ['capability', 'operation', 'targetDigest', 'grantIndex']);
  parseRequestedAction(c.capability, c.operation);
  digest(c.targetDigest); if (c.grantIndex !== null) integer(c.grantIndex);
  return structuredClone(c) as CallRequest;
}

/** Validate the closed state/event relationship; never truncate a bad tail. */
export function parseAgentSessionStoreV1(value: unknown): AgentSessionStore {
  return parseStore(value, 1) as AgentSessionStore;
}
/** Stored bytes. v3 = v2 whose Coding origins or candidate grants carry a restart-stable
 * (v2) identity; it is held in memory as v2. Older stored versions never carry one. */
export function parseAgentSessionStore(value: unknown): VersionedAgentSessionStore {
  requireThat(value && typeof value === 'object' && 'schemaVersion' in value && (value.schemaVersion === 1 || value.schemaVersion === 2 || value.schemaVersion === 3), 'unsupported version');
  if (value.schemaVersion === 3) { const v3 = parseStore({ ...value, schemaVersion: 2 }, 2); requireThat(hasStableRuntimeIdentity(v3), 'unsupported version'); return v3; }
  const store = parseStore(value, value.schemaVersion);
  requireThat(!hasStableRuntimeIdentity(store), 'restart-stable identity requires Runtime v3');
  return store;
}
function hasStableRuntimeIdentity(store: VersionedAgentSessionStore) {
  return store.sessions.some(s => 'kind' in s.origin && s.origin.kind === 'coding-task' && s.origin.dataRoot.volume !== undefined
    || 'envelope' in s && (s.envelope as { capabilities?: { repository?: { volume?: unknown }; scope?: { repository?: { volume?: unknown } } }[] }).capabilities?.some(c => c.repository?.volume !== undefined || c.scope?.repository?.volume !== undefined));
}
/** In-memory writer form (stays v2 in memory). */
export function normalizeAgentSessionStore(value: VersionedAgentSessionStore): VersionedAgentSessionStore {
  return value.schemaVersion === 2 && hasStableRuntimeIdentity(value) ? parseAgentSessionStore({ ...value, schemaVersion: 3 }) : parseAgentSessionStore(value);
}
/** The only encoder of Runtime store bytes: a store holding a v2 identity is written as v3. */
export function encodeAgentSessionStore(store: VersionedAgentSessionStore) {
  return JSON.stringify(store.schemaVersion === 2 && hasStableRuntimeIdentity(store) ? { ...store, schemaVersion: 3 } : store) + '\n';
}
function parseStore(value: unknown, version: 1 | 2): VersionedAgentSessionStore {
  const raw = object(value, ['schemaVersion', 'revision', 'sessions', 'description']);
  requireThat(raw.schemaVersion === version, 'unsupported version'); integer(raw.revision); array(raw.sessions);
  if (Object.hasOwn(raw, 'description')) requireThat(typeof raw.description === 'string' && raw.description.length <= 160 && !/[\x00-\x1f]/.test(raw.description), 'invalid inert description');
  const sessionIds = new Set<string>(), eventIds = new Set<string>(), callIds = new Set<string>();
  for (const v of raw.sessions) {
    if (v && typeof v === 'object' && 'roleContract' in v) {
      requireThat(version === 2, 'Research requires v2');
      const research = isCallerSession(v) ? parseCallerRuntimeSession(v) : isWorkspaceSession(v) ? parseWorkspaceSession(v) : isPhaseSession(v) ? parsePhaseSession(v) : isDocumentResearchSession(v) ? parseDocumentResearchSession(v) : parseResearchSession(v);
      requireThat(!sessionIds.has(research.id), 'duplicate session'); sessionIds.add(research.id);
      for (const e of research.events) { requireThat(!eventIds.has(e.id), 'duplicate event'); eventIds.add(e.id); }
      for (const c of research.calls) { requireThat(!callIds.has(c.id), 'duplicate call'); callIds.add(c.id); }
      continue;
    }
    const s = object(v, ['id', 'origin', 'parentId', 'provider', 'incarnation', 'lifecycle', 'envelope', 'calls', 'cancelFence', 'revision', 'createdAt', 'updatedAt', 'terminalResult', 'events']);
    identity(s.id, 'as'); requireThat(!sessionIds.has(s.id as string), 'duplicate session'); sessionIds.add(s.id as string);
    const origin = parseOrigin(s.origin, version); const coding = isCodingOrigin(origin);
    if (coding) requireThat(s.parentId === null, 'Coding children unenabled');
    if (s.parentId !== null) identity(s.parentId, 'as'); identity(s.incarnation, 'ai');
    if (s.provider !== null) { const p = object(s.provider, ['provider', 'model', 'runtime']); token(p.provider); if (p.model !== null) token(p.model); if (p.runtime !== null) token(p.runtime); }
    requireThat(['admitted', 'running', 'cancelling', 'completed', 'cancelled', 'failed', 'interrupted'].includes(String(s.lifecycle)), 'unknown lifecycle');
    const env = coding ? parseCodingEnvelope(s.envelope, origin) : parseEnvelope(s.envelope); requireThat(typeof s.cancelFence === 'boolean', 'invalid fence'); integer(s.revision); integer(s.createdAt); integer(s.updatedAt);
    if (s.terminalResult !== null) terminalResult(s.terminalResult, { origin, parentId: s.parentId } as HistoricalSession);
    array(s.calls); array(s.events); requireThat(s.events.length > 0 && s.revision === s.events.length, 'event revision mismatch');
    for (const cv of s.calls) {
      const c = object(cv, ['id', 'capability', 'operation', 'targetDigest', 'grantIndex', 'outcome', 'result', 'executor']);
      identity(c.id, 'ac'); requireThat(!callIds.has(c.id as string), 'duplicate call'); callIds.add(c.id as string);
      parseCallRequest({ capability: c.capability, operation: c.operation, targetDigest: c.targetDigest, grantIndex: c.grantIndex });
      if (c.grantIndex !== null) {
        const grant = env.capabilities[c.grantIndex as number];
        requireThat(grant, 'missing grant basis');
        requireThat(c.capability === grant.capability && c.operation === grant.operation, 'request/grant identity mismatch');
      }
      requireThat(['not_attempted', 'attempted', 'completed', 'failed', 'denied', 'unknown'].includes(String(c.outcome)), 'unsupported outcome');
      if (coding) requireThat(c.capability === 'coding.task.candidate' && c.operation === 'generate', 'unsupported Coding call');
      if (c.result !== null) { const result = historicalResult(c.result, origin); requireThat(coding || !('kind' in result) || result.kind === 'tree-list', 'Reviewer receipt is not a tool result'); } executor(c.executor);
    }
    for (const ev of s.events) {
      const e = object(ev, ['id', 'order', 'kind', 'reason', 'at', 'callId', 'result', 'executor']);
      requireThat(Object.hasOwn(reasons, String(e.kind)) && reasons[e.kind as EventKind].includes(e.reason as EventReason), 'unsupported event/reason');
      identity(e.id, 'ae'); requireThat(!eventIds.has(e.id as string), 'duplicate event'); eventIds.add(e.id as string);
      integer(e.order); integer(e.at); if (e.callId !== null) identity(e.callId, 'ac');
      if (e.result !== null) historicalResult(e.result, origin); executor(e.executor);
    }
    if (coding) requireThat(s.calls.length <= 1, 'only one Coding attempt');
    validateHistory(s as unknown as HistoricalSession);
  }
  const store = structuredClone(raw) as VersionedAgentSessionStore;
  requireThat(store.revision === store.sessions.reduce((n, s) => n + s.revision, 0), 'store revision mismatch');
  const roots = new Set<string>(), parents = new Set<string>();
  for (const session of store.sessions) {
    if (!session.parentId) { const originKey = isPhaseSession(session)&&session.roleContract.kind==='security'&&session.roleContract.version===2 ? JSON.stringify(['security',2,session.id]) : isCodingOrigin(session.origin) ? JSON.stringify([session.origin.dataRoot.path, session.origin.dataRoot.dev, session.origin.dataRoot.ino, session.origin.taskId]) : JSON.stringify(session.origin); requireThat(!roots.has(originKey), 'duplicate origin'); roots.add(originKey); }
    if (session.parentId !== null) {
      const parent = store.sessions.find(s => s.id === session.parentId);
      requireThat(parent && parent.parentId === null && !parents.has(parent.id), 'only one Reviewer child per root parent');
      parents.add(parent.id);
      requireThat(isDeepStrictEqual(session.origin, parent.origin) && session.incarnation === parent.incarnation, 'Reviewer lineage mismatch');
    }
    if (isPhaseSession(session) && session.target) {
      const target = store.sessions.find(s=>s.id===session.target!.sessionId);
      requireThat(target && isResearchSession(target) && isDeepStrictEqual(makeReviewTarget(target),session.target) && isDeepStrictEqual(target.envelope.capabilities[0],session.sourceScope),'review target reference changed');
      if(session.roleContract.kind==='review-root') {
        const children=store.sessions.filter(s=>s.parentId===session.id);
        requireThat(researchBytes(session)+children.reduce((n,c)=>n+researchBytes(c),0)<=2*RESEARCH_LIMITS.rootBytes,'Reviewer aggregate payload exceeded');
        if(session.lifecycle==='completed')requireThat(children.length===1 && isPhaseSession(children[0]) && children[0].lifecycle==='completed' && children[0].assessment?.id===session.terminalResult?.resultId,'review root completion missing child');
      }
    }
    const visited = new Set([session.id]); let child = session;
    while (child.parentId !== null) {
      const parent = store.sessions.find(s => s.id === child.parentId);
      requireThat(parent && !visited.has(parent.id), 'orphan/cyclic parent');
      requireThat(isPhaseSession(child) ? isPhaseSession(parent) && child.roleContract.kind === 'reviewer' && parent.roleContract.kind === 'review-root' && isDeepStrictEqual(child.target,parent.target) && isDeepStrictEqual(child.sourceScope,parent.envelope.capabilities[0]) && isDeepStrictEqual(child.provider,parent.provider) : !isPhaseSession(parent) && !isResearchSession(child) && !isResearchSession(parent) && !isCodingOrigin(child.origin) && !isCodingOrigin(parent.origin) && envelopeSubset(child.envelope as Envelope, parent.envelope as Envelope), 'child exceeds parent');
      visited.add(parent.id); child = parent;
    }
  }
  return store;
}

function validateHistory(s: HistoricalSession) {
  let lifecycle: Lifecycle = 'admitted', fence = false, terminal: SessionResult | CodingCandidateResult | null = null;
  const calls = new Map<string, { outcome: CallOutcome; result: HistoricalResult | null; executor: ExecutorIdentity | null }>();
  let at = s.createdAt;
  for (const [i, e] of s.events.entries()) {
    requireThat(e.order === i + 1 && e.at >= at, 'event order/time mismatch'); at = e.at;
    if (i === 0) requireThat(e.kind === 'ENVELOPE_ADMITTED' && e.at === s.createdAt, 'missing admission evidence');
    const call = s.calls.find(c => c.id === e.callId), prior = e.callId ? calls.get(e.callId) : undefined;
    if (['REQUESTED', 'DENIED', 'ATTEMPTED', 'COMPLETED', 'FAILED', 'UNKNOWN'].includes(e.kind)) {
      requireThat(call, 'missing call');
      if (e.kind === 'REQUESTED') {
        requireThat(lifecycle === 'running' && !fence && !prior && ![...calls.values()].some(c => ['not_attempted', 'attempted', 'unknown'].includes(c.outcome)), 'invalid requested call');
        calls.set(call.id, { outcome: 'not_attempted', result: null, executor: null });
      } else {
        requireThat(prior, 'missing requested event');
        if (e.kind === 'ATTEMPTED') {
          requireThat(lifecycle === 'running' && !fence && prior.outcome === 'not_attempted' && call.grantIndex !== null && e.executor !== null, 'attempt without grant/request');
          prior.outcome = 'attempted'; prior.executor = e.executor;
        } else if (e.kind === 'DENIED') { requireThat(prior.outcome === 'not_attempted', 'denial after attempt'); prior.outcome = 'denied'; }
        else {
          requireThat(prior.outcome === 'attempted', 'outcome without attempt');
          if (e.kind === 'COMPLETED') {
            // A late read receipt is observed call evidence, never session success.
            const lateRead = lifecycle === 'cancelling' && e.result !== null && 'kind' in e.result && (e.result.kind === 'tree-list' || isWorkspaceSession(s) && e.result.kind === 'workspace-evidence');
            requireThat((!fence && lifecycle === 'running' || lateRead) && e.result !== null, 'completion without evidence');
          }
          prior.outcome = e.kind === 'COMPLETED' ? 'completed' : e.kind === 'FAILED' ? 'failed' : 'unknown';
          prior.result = e.result;
        }
      }
    } else {
      requireThat(e.callId === null, 'unexpected call reference');
      switch (e.kind) {
        case 'ENVELOPE_ADMITTED':
          requireThat(i === 0, 'duplicate admission');
          requireThat(s.parentId === null || isPhaseSession(s) ? e.result === null : e.result !== null && 'kind' in e.result && e.result.kind === 'reviewer-input', 'invalid Reviewer admission evidence');
          break;
        case 'FINDINGS_RECORDED': requireThat(isPhaseSession(s) && s.roleContract.kind==='security' && s.findings && lifecycle==='running' && !fence && !s.events.slice(0,i).some(e=>e.kind==='FINDINGS_RECORDED'), 'invalid Security publication'); break;
        case 'MODEL_REQUESTED': requireThat((isResearchSession(s) || isDocumentResearchSession(s) || isPhaseSession(s) && s.roleContract.kind==='reviewer') && lifecycle === 'running' && !fence && s.exchange && !s.events.slice(0, i).some(e => e.kind === 'MODEL_REQUESTED'), 'invalid model admission'); break;
        case 'MODEL_RETURNED': requireThat(((isResearchSession(s) || isDocumentResearchSession(s)) && s.claim || isPhaseSession(s) && s.roleContract.kind==='reviewer' && s.assessment) && lifecycle === 'running' && !fence && s.events.slice(0, i).some(e => e.kind === 'MODEL_REQUESTED') && !s.events.slice(0, i).some(e => e.kind === 'MODEL_RETURNED'), 'invalid model result'); break;
        case 'RUNNING': requireThat(lifecycle === 'admitted' && !fence, 'invalid running transition'); lifecycle = 'running'; break;
        case 'CANCEL_REQUESTED': requireThat(['admitted', 'running'].includes(lifecycle), 'invalid cancellation'); lifecycle = 'cancelling'; fence = true; break;
        case 'CANCEL_SETTLED': requireThat(lifecycle === 'cancelling' && ![...calls.values()].some(c => c.outcome === 'attempted'), 'unsettled cancellation'); lifecycle = 'cancelled'; break;
        case 'SESSION_COMPLETED': requireThat(lifecycle === 'running' && !fence && e.result !== null && ![...calls.values()].some(c => ['not_attempted', 'attempted', 'unknown'].includes(c.outcome)), 'invalid completion'); lifecycle = 'completed'; terminal = terminalResult(e.result, s);
          if (isCodingOrigin(s.origin)) requireThat([...calls.values()].some(c => c.outcome === 'completed' && isDeepStrictEqual(c.result, terminal)), 'session completion without matching candidate receipt');
          break;
        case 'INTERRUPTED': requireThat(['admitted', 'running', 'cancelling'].includes(lifecycle) && ![...calls.values()].some(c => c.outcome === 'attempted'), 'invalid interruption'); lifecycle = 'interrupted'; break;
        case 'SESSION_FAILED': requireThat(['admitted', 'running'].includes(lifecycle), 'invalid failure'); lifecycle = 'failed'; break;
        default: throw new Error('Runtime record unavailable: unsupported event/approval.');
      }
    }
    requireThat((e.kind === 'COMPLETED' || e.kind === 'SESSION_COMPLETED' || e.kind === 'ENVELOPE_ADMITTED' && s.parentId !== null) || e.result === null, 'unexpected result');
    requireThat(e.kind === 'ATTEMPTED' || e.executor === null, 'unexpected executor');
  }
  requireThat(lifecycle === s.lifecycle && fence === s.cancelFence && at === s.updatedAt && isDeepStrictEqual(terminal, s.terminalResult), 'state/event mismatch');
  requireThat(calls.size === s.calls.length, 'missing call evidence');
  for (const c of s.calls) requireThat(isDeepStrictEqual(calls.get(c.id), { outcome: c.outcome, result: c.result, executor: c.executor }), 'call/event mismatch');
}



export function parseSearchGrant(value: unknown): SearchGrant {
  const g = object(value, ['capability', 'version', 'operation', 'projectId', 'roots', 'approvalScope', 'grantedAt', 'policyRef']);
  requireThat(g.capability === 'coding.project.search' && g.version === 1 && g.operation === 'search' && g.policyRef === 'coding.task.create', 'unsupported Search authority');
  identity(g.projectId, 'proj'); digest(g.approvalScope); integer(g.grantedAt);
  array(g.roots); requireThat(g.roots.length > 0 && new Set(g.roots).size === g.roots.length, 'invalid Search roots');
  for (const root of g.roots) requireThat(typeof root === 'string' && root.length > 0 && root.length <= 4096 && !root.includes('\\') && !/[\x00-\x1f]/.test(root) && !path.posix.isAbsolute(root) && path.posix.normalize(root) === root && !root.split('/').some(p => p === '.' || p === '..'), 'invalid relative Search root');
  return structuredClone(g) as SearchGrant;
}
function parseDraftReadGrant(value: unknown, capability: 'coding.draft.status' | 'coding.draft.diff', operation: 'status' | 'diff'): DraftStatusGrant | DraftDiffGrant {
  const g = object(value, ['capability', 'version', 'operation', 'projectId', 'taskId', 'baseCommit', 'worktreePath', 'roots', 'approvalScope', 'grantedAt', 'policyRef']);
  requireThat(g.capability === capability && g.version === 1 && g.operation === operation && g.policyRef === 'coding.task.create', 'unsupported draft read authority');
  identity(g.projectId, 'proj'); identity(g.taskId, 'task'); digest(g.approvalScope); integer(g.grantedAt);
  requireThat(typeof g.baseCommit === 'string' && /^[a-f0-9]{40,64}$/.test(g.baseCommit), 'invalid draft base commit');
  canonicalPath(g.worktreePath);
  requireThat(g.worktreePath.endsWith(path.sep + path.join('.zeroos', 'coding-worktrees', g.taskId as string)), 'invalid owned draft worktree path');
  array(g.roots); requireThat(new Set(g.roots).size === g.roots.length, 'invalid draft roots');
  for (const root of g.roots) requireThat(typeof root === 'string' && root.length > 0 && root.length <= 4096 && !root.includes('\\') && !/[\x00-\x1f]/.test(root) && !path.posix.isAbsolute(root) && path.posix.normalize(root) === root && !root.split('/').some(p => p === '.' || p === '..'), 'invalid relative draft root');
  return structuredClone(g) as DraftStatusGrant | DraftDiffGrant;
}
export function parseDraftStatusGrant(value: unknown): DraftStatusGrant {
  return parseDraftReadGrant(value, 'coding.draft.status', 'status') as DraftStatusGrant;
}
export function parseDraftDiffGrant(value: unknown): DraftDiffGrant {
  return parseDraftReadGrant(value, 'coding.draft.diff', 'diff') as DraftDiffGrant;
}

/** Closed Phase3 v1 payloads inside v2. No request text or second snapshot copy. */
export const RESEARCH_LIMITS = Object.freeze({ files: 4, fileBytes: 16 * 1024, sourceBytes: 64 * 1024, resultBytes: 512 * 1024, rootBytes: 1024 * 1024, storeAdmissionBytes: 32 * 1024 * 1024 });
export type ResearchGrant = {
    capability: 'coding.project.text';
    version: 1;
    operation: 'read';
    policyRef: 'coding.project.read';
    projectId: string;
    dataRoot: CapturedDataRoot;
    repository: {
        path: string;
        dev: number;
        ino: number;
        gitDev: number;
        gitIno: number;
    };
    projectPath: string;
    roots: string[];
    files: string[];
    approvalScope: string;
    grantedAt: number;
};
export type ResearchSnapshot = {
    kind: 'research-source';
    version: 1;
    id: string;
    sessionId: string;
    incarnation: string;
    callId: string;
    eventId: string;
    projectId: string;
    relativePath: string;
    fullFile: true;
    bytes: number;
    sha256: string;
    text: string;
    fileIdentity: {
        dev: number;
        ino: number;
        size: number;
        mtimeMs: number;
        ctimeMs: number;
    };
};
export type ResearchReadReceipt = {
    kind: 'research-read';
    version: 1;
    snapshotId: string;
};
export type ResearchResult = {
    kind: 'research-result';
    version: 1;
    claimId: string;
};
export type ResearchConfig = {
    mode: 'chat';
    temperature: 0.7;
    maxTokens: 2048;
};
export type ResearchExchange = {
    kind: 'research-exchange';
    version: 1;
    id: string;
    framing: 'zeroos.research.v1';
    snapshotIds: string[];
    requestSha256: string;
    requestBytesSha256: string;
    provider: ProviderIdentity;
    config: ResearchConfig;
};
export type ResearchClaim = {
    kind: 'research-claim';
    version: 1;
    id: string;
    generationId: string;
    snapshotIds: string[];
    text: string;
    sha256: string;
};
export type ResearchSession = Omit<AgentSession, 'envelope' | 'terminalResult'> & {
    roleContract: {
        kind: 'research';
        version: 1;
    };
    envelope: {
        principal: 'local-owner';
        approval: 'unenabled';
        capabilities: ResearchGrant[];
    };
    snapshots: ResearchSnapshot[];
    exchange: ResearchExchange | null;
    claim: ResearchClaim | null;
    terminalResult: ResearchResult | null;
};
export function isResearchSession(value: unknown): value is ResearchSession { return !!value && typeof value === 'object' && 'roleContract' in value && !!value.roleContract && typeof value.roleContract==='object' && 'kind' in value.roleContract && value.roleContract.kind==='research' && 'version' in value.roleContract && value.roleContract.version===1; }
export function researchBytes(value: unknown) { return Buffer.byteLength(JSON.stringify(value)); }
export function researchHash(value: string | Buffer) { return createHash('sha256').update(value).digest('hex'); }
export function researchRelative(value: unknown): asserts value is string {
    requireThat(typeof value === 'string' && value.length > 0 && value.length <= 1024 && value === value.normalize('NFC') && value === value.trim()
        && !/[\\\x00-\x1f:]/.test(value) && !path.posix.isAbsolute(value) && value.split('/').every(p => p && p !== '.' && p !== '..'), 'invalid Research path');
}
export function parseResearchGrant(value: unknown): ResearchGrant {
    const g = object(value, ['capability', 'version', 'operation', 'policyRef', 'projectId', 'dataRoot', 'repository', 'projectPath', 'roots', 'files', 'approvalScope', 'grantedAt']);
    requireThat(g.capability === 'coding.project.text' && g.version === 1 && g.operation === 'read' && g.policyRef === 'coding.project.read', 'unsupported Research authority');
    token(g.projectId);
    digest(g.approvalScope);
    integer(g.grantedAt);
    const root = object(g.dataRoot, ['path', 'dev', 'ino']);
    canonicalPath(root.path);
    integer(root.dev);
    integer(root.ino);
    const repo = object(g.repository, ['path', 'dev', 'ino', 'gitDev', 'gitIno']);
    canonicalPath(repo.path);
    for (const k of ['dev', 'ino', 'gitDev', 'gitIno'])
        integer(repo[k]);
    canonicalPath(g.projectPath);
    requireThat(within(repo.path as string, g.projectPath as string), 'Research selection outside repository');
    array(g.roots);
    array(g.files);
    requireThat(g.roots.length > 0 && g.files.length > 0 && g.files.length <= 4 && new Set(g.files).size === g.files.length, 'invalid Research file selection');
    for (const r of g.roots) {
        researchRelative(r);
        requireThat(within(g.projectPath as string, path.join(repo.path as string, r)), 'Research root outside project');
    }
    for (const f of g.files) {
        researchRelative(f);
        requireThat(g.roots.some(r => within(path.join(repo.path as string, r as string), path.join(repo.path as string, f))), 'Research file outside roots');
    }
    return structuredClone(g) as ResearchGrant;
}
function researchReference(value: unknown, kind: 'research-read' | 'research-result') {
    const key = kind === 'research-read' ? 'snapshotId' : 'claimId';
    const r = object(value, ['kind', 'version', key]);
    requireThat(r.kind === kind && r.version === 1, 'unsupported Research result');
    identity(r[key], kind === 'research-read' ? 'rs' : 'rc');
    return structuredClone(r);
}
export function parseResearchSession(value: unknown): ResearchSession {
    const v = object(value, ['id', 'origin', 'parentId', 'provider', 'incarnation', 'lifecycle', 'envelope', 'calls', 'cancelFence', 'revision', 'createdAt', 'updatedAt', 'terminalResult', 'events', 'roleContract', 'snapshots', 'exchange', 'claim']);
    requireThat(researchBytes(v) <= RESEARCH_LIMITS.rootBytes, 'Research root payload budget exceeded');
    const role = object(v.roleContract, ['kind', 'version']);
    requireThat(role.kind === 'research' && role.version === 1, 'unsupported Research role');
    identity(v.id, 'as');
    identity(v.incarnation, 'ai');
    requireThat(v.parentId === null, 'Research children unenabled');
    parseMessageReference(v.origin);
    const provider = object(v.provider, ['provider', 'model', 'runtime']);
    token(provider.provider);
    token(provider.model);
    token(provider.runtime);
    const env = object(v.envelope, ['principal', 'approval', 'capabilities']);
    requireThat(env.principal === 'local-owner' && env.approval === 'unenabled', 'invalid Research envelope');
    array(env.capabilities);
    requireThat(env.capabilities.length === 1, 'one Research maximum required');
    const grant = parseResearchGrant(env.capabilities[0]);
    requireThat(typeof v.cancelFence === 'boolean', 'invalid Research fence');
    integer(v.revision);
    integer(v.createdAt);
    integer(v.updatedAt);
    array(v.snapshots);
    array(v.calls);
    array(v.events);
    requireThat(v.calls.length <= 4 && v.snapshots.length <= 4 && v.events.length > 0 && v.revision === v.events.length, 'invalid Research count');
    const s = v as unknown as ResearchSession, ids = new Set<string>(), files = new Set<string>();
    let total = 0;
    for (const raw of v.snapshots) {
        const snap = object(raw, ['kind', 'version', 'id', 'sessionId', 'incarnation', 'callId', 'eventId', 'projectId', 'relativePath', 'fullFile', 'bytes', 'sha256', 'text', 'fileIdentity']);
        requireThat(snap.kind === 'research-source' && snap.version === 1, 'unsupported Research evidence');
        identity(snap.id, 'rs');
        identity(snap.callId, 'ac');
        identity(snap.eventId, 'ae');
        requireThat(snap.sessionId === s.id && snap.incarnation === s.incarnation && snap.projectId === grant.projectId && typeof snap.relativePath === 'string' && grant.files.includes(snap.relativePath), 'Research snapshot binding');
        requireThat(!ids.has(snap.id as string) && !files.has(snap.relativePath), 'duplicate Research snapshot');
        ids.add(snap.id as string);
        files.add(snap.relativePath);
        requireThat(snap.fullFile === true && typeof snap.text === 'string' && Buffer.from(snap.text).toString('utf8') === snap.text && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(snap.text), 'invalid Research text');
        integer(snap.bytes);
        digest(snap.sha256);
        requireThat(snap.bytes === Buffer.byteLength(snap.text) && snap.bytes <= RESEARCH_LIMITS.fileBytes && researchHash(snap.text) === snap.sha256, 'Research snapshot digest/size');
        total += snap.bytes;
        const file = object(snap.fileIdentity, ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs']);
        integer(file.dev);
        integer(file.ino);
        integer(file.size);
        requireThat(file.size === snap.bytes && typeof file.mtimeMs === 'number' && Number.isFinite(file.mtimeMs) && typeof file.ctimeMs === 'number' && Number.isFinite(file.ctimeMs), 'invalid source identity');
        const c = s.calls.find(c => c.id === snap.callId), e = s.events.find(e => e.id === snap.eventId);
        requireThat(c?.outcome === 'completed' && c.targetDigest === researchHash(JSON.stringify([grant.projectId, snap.relativePath])) && c.result && 'kind' in c.result && c.result.kind === 'research-read' && c.result.snapshotId === snap.id && e?.callId === c.id && e.kind === 'COMPLETED', 'orphan Research snapshot');
    }
    requireThat(total <= RESEARCH_LIMITS.sourceBytes, 'Research aggregate source budget exceeded');
    const callIds = new Set<string>(), eventIds = new Set<string>();
    for (const raw of v.calls) {
        const c = object(raw, ['id', 'capability', 'operation', 'targetDigest', 'grantIndex', 'outcome', 'result', 'executor']);
        identity(c.id, 'ac');
        requireThat(!callIds.has(c.id as string), 'duplicate Research call');
        callIds.add(c.id as string);
        requireThat(c.capability === 'coding.project.text' && c.operation === 'read' && c.grantIndex === 0, 'invalid Research call authority');
        digest(c.targetDigest);
        executor(c.executor);
        requireThat(grant.files.some(f => researchHash(JSON.stringify([grant.projectId, f])) === c.targetDigest), 'Research target digest outside selection');
        requireThat(c.executor === null || isDeepStrictEqual(c.executor, { executorId: 'coding.project.text/read', buildId: 'v1' }), 'unsupported Research executor');
        requireThat(['not_attempted', 'attempted', 'completed', 'failed', 'denied', 'unknown'].includes(String(c.outcome)), 'invalid Research outcome');
        if (c.result !== null) {
            const r = researchReference(c.result, 'research-read');
            requireThat(ids.has(r.snapshotId as string), 'dangling Research snapshot');
        }
    }
    for (const raw of v.events) {
        const e = object(raw, ['id', 'order', 'kind', 'reason', 'at', 'callId', 'result', 'executor']);
        identity(e.id, 'ae');
        requireThat(!eventIds.has(e.id as string), 'duplicate Research event');
        eventIds.add(e.id as string);
        integer(e.order);
        integer(e.at);
        if (e.callId !== null)
            identity(e.callId, 'ac');
        executor(e.executor);
        requireThat(Object.hasOwn(reasons, String(e.kind)) && reasons[e.kind as EventKind].includes(e.reason as EventReason), 'invalid Research event');
        if (e.result !== null) {
            const r = researchReference(e.result, e.kind === 'SESSION_COMPLETED' ? 'research-result' : 'research-read');
            requireThat(e.kind === 'SESSION_COMPLETED' ? s.claim?.id === r.claimId : ids.has(r.snapshotId as string), 'dangling Research result');
        }
    }
    if (v.exchange !== null) {
        const x = object(v.exchange, ['kind', 'version', 'id', 'framing', 'snapshotIds', 'requestSha256', 'requestBytesSha256', 'provider', 'config']);
        requireThat(x.kind === 'research-exchange' && x.version === 1 && x.framing === 'zeroos.research.v1', 'unsupported Research exchange');
        identity(x.id, 'rg');
        digest(x.requestSha256);
        digest(x.requestBytesSha256);
        requireThat(x.requestSha256 === s.origin.sha256 && isDeepStrictEqual(x.provider, s.provider), 'Research exchange identity');
        const cfg = object(x.config, ['mode', 'temperature', 'maxTokens']);
        requireThat(cfg.mode === 'chat' && cfg.temperature === 0.7 && cfg.maxTokens === 2048, 'unsupported Research configuration');
        requireThat(isDeepStrictEqual(x.snapshotIds, s.snapshots.map(x => x.id)) && s.snapshots.length === grant.files.length, 'Research exchange snapshot references');
    }
    if (v.claim !== null) {
        const c = object(v.claim, ['kind', 'version', 'id', 'generationId', 'snapshotIds', 'text', 'sha256']);
        requireThat(c.kind === 'research-claim' && c.version === 1, 'unsupported Research claim');
        identity(c.id, 'rc');
        requireThat(s.exchange && c.generationId === s.exchange.id && isDeepStrictEqual(c.snapshotIds, s.exchange.snapshotIds), 'Research claim lineage');
        requireThat(typeof c.text === 'string' && c.text.length <= 16000 && researchHash(c.text) === c.sha256, 'Research claim digest/bound');
    }
    requireThat((s.exchange !== null) === s.events.some(e => e.kind === 'MODEL_REQUESTED') && (s.claim !== null) === s.events.some(e => e.kind === 'MODEL_RETURNED'), 'Research exchange event mismatch');
    if (s.terminalResult !== null) {
        const r = researchReference(s.terminalResult, 'research-result');
        requireThat(s.claim?.id === r.claimId, 'Research terminal claim missing');
    }
    validateHistory(s);
    return structuredClone(s);
}
function within(root: string, target: string) { return target === root || target.startsWith(root + path.sep); }

/** Phase3 advisory roles. Validation scopes never become executable review grants. */
export type ReviewTarget = {
    kind: 'research-target';
    version: 1;
    sessionId: string;
    incarnation: string;
    claimId: string;
    snapshotIds: string[];
    sha256: string;
};
export type SnapshotGrant = {
    capability: 'coding.candidate.snapshot';
    operation: 'read';
    version: 1;
    policyRef: 'coding.candidate.inspect';
    scope: import('./codingAgent.js').CandidateInspectionScope;
};
export type ScopedSnapshotScope = import('./codingAgent.js').CandidateInspectionScope & {scopedBinding:ScopedBinding;origin:ConversationCodingOrigin;draft:{id:string;revision:number}};
export type ScopedSnapshotGrant = Omit<SnapshotGrant,'version'|'scope'> & {version:2;scope:ScopedSnapshotScope};
export type SecuritySourceImage={mode:'100644'|'100755';sha256:string;lines:number};
export type ScopedSecuritySnapshot=Omit<SecuritySnapshot,'version'|'candidate'> & {version:2;source:{fingerprint:string;entries:{pathSha256:string;before:SecuritySourceImage|null;after:SecuritySourceImage|null;configuration:'settings'|'mcp'|'text'}[]}};
export type ScopedSecurityReport=Omit<SecurityReport,'version'|'checkSetVersion'|'coverage'|'findings'> & {version:2}&SecurityCheckV2;
export type PhaseExchange = Omit<ResearchExchange, 'kind' | 'framing'> & {
    kind: 'reviewer-exchange';
    framing: 'zeroos.reviewer.v1';
    targetSha256: string;
};
export type PhaseAssessment = {
    kind: 'reviewer-assessment';
    version: 1;
    id: string;
    generationId: string;
    decision: 'supported' | 'unsupported' | 'insufficient_evidence' | 'concern';
    interpretation: string;
    sha256: string;
};
export type PhaseResult = {
    kind: 'review-result' | 'reviewer-assessment-ref' | 'security-result';
    version: 1|2;
    resultId: string;
};
export type SecurityReadReceipt = {
    kind: 'candidate-snapshot-ref';
    version: 1|2;
    snapshotId: string;
};
export type SecuritySnapshot = {
    kind: 'candidate-snapshot';
    version: 1;
    id: string;
    callId: string;
    eventId: string;
    taskId: string;
    projectId: string;
    bindingDigest: string;
    contentDigest: string;
    candidate: import('./codingCandidate.js').CodingCandidate;
};
export type SecurityFinding = {
    ruleId: 'aws-access-key' | 'private-key' | 'secret-assignment';
    path: string;
    side: 'before' | 'after';
    line: number;
    severity: 'warning';
    detail: string;
};
export type SecurityReport = {
    kind: 'security-report';
    version: 1;
    id: string;
    snapshotId: string;
    checkSetVersion: 1;
    coverage: {
        entries: number;
        images: number;
    };
    findings: SecurityFinding[];
    sha256: string;
};
export type PhaseSession = Omit<AgentSession, 'envelope' | 'terminalResult'> & {
    roleContract: {
        kind: 'review-root' | 'reviewer' | 'security';
        version: 1|2;
    };
    envelope: Omit<Envelope, 'capabilities'> & {
        capabilities: (SnapshotGrant | ScopedSnapshotGrant | ResearchGrant)[];
    };
    target: ReviewTarget | null;
    sourceScope: ResearchGrant | null;
    snapshot: SecuritySnapshot | ScopedSecuritySnapshot | null;
    exchange: PhaseExchange | null;
    assessment: PhaseAssessment | null;
    findings: SecurityReport | ScopedSecurityReport | null;
    terminalResult: PhaseResult | null;
};
export function isPhaseSession(value: unknown): value is PhaseSession {
    return !!value && typeof value === 'object' && 'roleContract' in value && !!value.roleContract && typeof value.roleContract === 'object' && 'kind' in value.roleContract && ['review-root', 'reviewer', 'security'].includes(String(value.roleContract.kind));
}
export function makeReviewTarget(session: ResearchSession): ReviewTarget {
    const s = parseResearchSession(session);
    requireThat(s.lifecycle === 'completed' && s.claim && s.terminalResult, 'review target is not completed Research');
    return { kind: 'research-target', version: 1, sessionId: s.id, incarnation: s.incarnation, claimId: s.claim.id, snapshotIds: s.snapshots.map(x => x.id), sha256: researchHash(JSON.stringify(s)) };
}
/** Canonical maximum for fixed review-root reads, not a model tool envelope. */
export function parseReviewRootEnvelope(value: unknown): Omit<Envelope, 'capabilities'> & { capabilities: ResearchGrant[] } {
    const env = object(value, ['principal', 'approval', 'capabilities']);
    requireThat(env.principal === 'local-owner' && env.approval === 'unenabled', 'invalid review-root envelope');
    array(env.capabilities);
    requireThat(env.capabilities.length === 1, 'one exact review-root read maximum required');
    return { principal: 'local-owner', approval: 'unenabled', capabilities: [parseResearchGrant(env.capabilities[0])] };
}
export function parseCandidateSnapshotGrant(value: unknown): SnapshotGrant {
    const g = object(value, ['capability', 'operation', 'version', 'policyRef', 'scope']);
    requireThat(g.capability === 'coding.candidate.snapshot' && g.operation === 'read' && g.version === 1 && g.policyRef === 'coding.candidate.inspect', 'unsupported snapshot authority');
    const s = object(g.scope, ['dataRoot', 'taskId', 'projectId', 'submission', 'bindingDigest', 'contentDigest', 'repository', 'projectPath', 'roots', 'baseCommit', 'worktreePath', 'approvalScope', 'grantedAt']);
    const root = object(s.dataRoot, ['path', 'dev', 'ino']);
    canonicalPath(root.path);
    integer(root.dev);
    integer(root.ino);
    digest(s.bindingDigest);
    digest(s.contentDigest);
    requireThat(typeof s.baseCommit === 'string' && /^[a-f0-9]{40,64}$/.test(s.baseCommit), 'invalid snapshot base');
    parseCodingCandidateGrant({ capability: 'coding.task.candidate', operation: 'generate', version: 1, policyRef: 'coding.task.create', ...Object.fromEntries(['taskId', 'projectId', 'submission', 'repository', 'projectPath', 'roots', 'worktreePath', 'approvalScope', 'grantedAt'].map(k => [k, s[k]])) });
    return structuredClone(g) as SnapshotGrant;
}
export function parseScopedSnapshotGrant(value:unknown):ScopedSnapshotGrant{
 const g=object(value,['capability','operation','version','policyRef','scope']);
 requireThat(g.capability==='coding.candidate.snapshot'&&g.operation==='read'&&g.version===2&&g.policyRef==='coding.candidate.inspect','unsupported scoped snapshot');
 const s=object(g.scope,['dataRoot','taskId','projectId','submission','bindingDigest','contentDigest','repository','projectPath','roots','baseCommit','worktreePath','approvalScope','grantedAt','scopedBinding','origin','draft']);
 parseCodingTaskOrigin({kind:'coding-task',version:1,taskId:s.taskId,projectId:s.projectId,submission:s.submission,dataRoot:s.dataRoot});digest(s.bindingDigest);digest(s.contentDigest);
 requireThat(typeof s.baseCommit==='string'&&/^[a-f0-9]{40,64}$/.test(s.baseCommit),'scoped snapshot base');
 parseCodingCandidateGrant({capability:'coding.task.candidate',operation:'generate',version:2,policyRef:'coding.task.create',...Object.fromEntries(['taskId','projectId','submission','repository','projectPath','roots','worktreePath','approvalScope','grantedAt','scopedBinding'].map(k=>[k,s[k]]))});
 parseConversationCodingOrigin(s.origin);const d=object(s.draft,['id','revision']);identity(d.id,'draft');integer(d.revision);requireThat(Number(d.revision)>0,'draft revision');
 return structuredClone(g) as ScopedSnapshotGrant;
}
function phaseSnapshotGrant(value:unknown){return (value as {version?:unknown})?.version===2?parseScopedSnapshotGrant(value):parseCandidateSnapshotGrant(value);}
function phaseReference(value: unknown, version:1|2=1): PhaseResult | SecurityReadReceipt {
    requireThat(value && typeof value === 'object' && 'kind' in value, 'missing Phase3 result');
    const snapshot = value.kind === 'candidate-snapshot-ref', r = object(value, ['kind', 'version', snapshot ? 'snapshotId' : 'resultId']);
    requireThat(r.version === version && ['candidate-snapshot-ref', 'review-result', 'reviewer-assessment-ref', 'security-result'].includes(String(r.kind)), 'invalid Phase3 result');
    identity(r[snapshot ? 'snapshotId' : 'resultId'], snapshot ? 'ss' : r.kind === 'security-result' ? 'sf' : 'ra');
    return structuredClone(r) as PhaseResult | SecurityReadReceipt;
}
export function parsePhaseSession(value: unknown): PhaseSession {
    const v = object(value, ['id', 'origin', 'parentId', 'provider', 'incarnation', 'lifecycle', 'envelope', 'calls', 'cancelFence', 'revision', 'createdAt', 'updatedAt', 'terminalResult', 'events', 'roleContract', 'target', 'sourceScope', 'snapshot', 'exchange', 'assessment', 'findings']);
    requireThat(researchBytes(v) <= RESEARCH_LIMITS.rootBytes, 'Phase3 root payload budget exceeded');
    const role = object(v.roleContract, ['kind', 'version']);
    requireThat((role.version === 1 || role.version===2&&role.kind==='security') && ['review-root', 'reviewer', 'security'].includes(String(role.kind)), 'unsupported Phase3 role');
    const s = v as unknown as PhaseSession, security = role.kind === 'security', child = role.kind === 'reviewer';
    identity(s.id, 'as');
    identity(s.incarnation, 'ai');
    parseMessageReference(s.origin);
    requireThat(child ? s.parentId !== null : s.parentId === null, 'invalid Phase3 parent');
    if (s.parentId)
        identity(s.parentId, 'as');
    if (security)
        requireThat(s.provider === null, 'Security model forbidden');
    else {
        const p = object(s.provider, ['provider', 'model', 'runtime']);
        token(p.provider);
        token(p.model);
        token(p.runtime);
    }
    const env = object(s.envelope, ['principal', 'approval', 'capabilities']);
    requireThat(env.principal === 'local-owner' && env.approval === 'unenabled', 'invalid Phase3 envelope');
    array(env.capabilities);
    requireThat(env.capabilities.length === (child ? 0 : 1), 'invalid Phase3 executable envelope');
    if (security)
        requireThat(phaseSnapshotGrant(env.capabilities[0]).version===role.version,'Security grant version mismatch');
    else if (!child)
        requireThat(isDeepStrictEqual(parseReviewRootEnvelope(env).capabilities[0], s.sourceScope), 'review-root scope differs from frozen maximum');
    if(role.version===2){const o=parseScopedSnapshotGrant(s.envelope.capabilities[0]).scope.origin;requireThat(isDeepStrictEqual(s.origin,{access:o.access,conversationId:o.conversationId,messageId:o.userMessageId,sha256:o.userTextSha256}),'scoped origin binding');}
    requireThat(typeof s.cancelFence === 'boolean', 'invalid Phase3 fence');
    integer(s.revision);
    integer(s.createdAt);
    integer(s.updatedAt);
    if (security)
        requireThat(s.target === null && s.sourceScope === null && s.exchange === null && s.assessment === null, 'cross-role Security payload');
    else {
        requireThat(s.snapshot === null && s.findings === null, 'cross-role Reviewer payload');
        const t = object(s.target, ['kind', 'version', 'sessionId', 'incarnation', 'claimId', 'snapshotIds', 'sha256']);
        requireThat(t.kind === 'research-target' && t.version === 1, 'unsupported review target');
        identity(t.sessionId, 'as');
        identity(t.incarnation, 'ai');
        identity(t.claimId, 'rc');
        digest(t.sha256);
        array(t.snapshotIds);
        requireThat(t.snapshotIds.length > 0 && t.snapshotIds.length <= 4 && new Set(t.snapshotIds).size === t.snapshotIds.length, 'invalid target sources');
        for (const id of t.snapshotIds)
            identity(id, 'rs');
        parseResearchGrant(s.sourceScope);
        if (!child)
            requireThat(s.exchange === null && s.assessment === null, 'review root cannot execute model');
    }
    array(s.calls);
    array(s.events);
    requireThat(s.calls.length <= (security ? 1 : 0) && s.events.length > 0 && s.revision === s.events.length, 'invalid Phase3 counts');
    const callIds = new Set<string>(), eventIds = new Set<string>();
    for (const raw of s.calls) {
        const c = object(raw, ['id', 'capability', 'operation', 'targetDigest', 'grantIndex', 'outcome', 'result', 'executor']);
        identity(c.id, 'ac');
        requireThat(!callIds.has(c.id as string), 'duplicate Phase3 call');
        callIds.add(c.id as string);
        requireThat(c.capability === 'coding.candidate.snapshot' && c.operation === 'read' && c.grantIndex === 0, 'invalid Security call');
        digest(c.targetDigest);
        requireThat(c.targetDigest === phaseSnapshotGrant(s.envelope.capabilities[0]).scope.bindingDigest, 'snapshot call target mismatch');
        executor(c.executor);
        if (c.executor !== null) requireThat(isDeepStrictEqual(c.executor, { executorId: 'coding.candidate.snapshot/read', buildId: role.version===2?'v2':'v1' }), 'invalid Security executor');
        if (c.result !== null) {
            const r = phaseReference(c.result,s.roleContract.version);
            requireThat(r.kind === 'candidate-snapshot-ref' && r.snapshotId === s.snapshot?.id, 'dangling snapshot call');
        }
    }
    for (const raw of s.events) {
        const e = object(raw, ['id', 'order', 'kind', 'reason', 'at', 'callId', 'result', 'executor']);
        identity(e.id, 'ae');
        requireThat(!eventIds.has(e.id as string), 'duplicate Phase3 event');
        eventIds.add(e.id as string);
        integer(e.order);
        integer(e.at);
        if (e.callId !== null)
            identity(e.callId, 'ac');
        executor(e.executor);
        requireThat(Object.hasOwn(reasons, String(e.kind)) && reasons[e.kind as EventKind].includes(e.reason as EventReason), 'invalid Phase3 event');
        if (e.result !== null)
            phaseReference(e.result,s.roleContract.version);
    }
    if (s.snapshot?.version===2) {
        requireThat(security&&role.version===2,'scoped snapshot role');
        parseScopedSecuritySnapshot(s.snapshot,parseScopedSnapshotGrant(s.envelope.capabilities[0]));
        requireThat(s.calls.some(c=>c.id===s.snapshot!.callId&&c.outcome==='completed'&&c.result&&'snapshotId'in c.result&&c.result.snapshotId===s.snapshot!.id)&&s.events.some(e=>e.id===s.snapshot!.eventId&&e.callId===s.snapshot!.callId&&e.kind==='COMPLETED'&&e.result&&'snapshotId'in e.result&&e.result.snapshotId===s.snapshot!.id),'scoped snapshot linkage');
    } else if (s.snapshot) {
        requireThat(role.version===1,'legacy snapshot role');
        const snap = object(s.snapshot, ['kind', 'version', 'id', 'callId', 'eventId', 'taskId', 'projectId', 'bindingDigest', 'contentDigest', 'candidate']);
        requireThat(security && snap.kind === 'candidate-snapshot' && snap.version === 1, 'invalid snapshot');
        identity(snap.id, 'ss');
        identity(snap.callId, 'ac');
        identity(snap.eventId, 'ae');
        const g = phaseSnapshotGrant(s.envelope.capabilities[0]).scope;
        requireThat(snap.taskId === g.taskId && snap.projectId === g.projectId && snap.bindingDigest === g.bindingDigest && snap.contentDigest === g.contentDigest, 'snapshot grant mismatch');
        const candidate = object(snap.candidate, ['fingerprint', 'entries', 'review']);
        requireThat(typeof candidate.fingerprint === 'string' && typeof candidate.review === 'string' && researchBytes(candidate) <= 64 * 1024, 'snapshot size/type');
        array(candidate.entries);
        const paths = new Set<string>();
        let previous = '';
        for (const raw of candidate.entries) {
            const e = object(raw, ['path', 'before', 'after']);
            requireThat(typeof e.path === 'string', 'invalid candidate path');
            requireThat(!paths.has(e.path) && (!previous || previous < e.path), 'candidate entry order');
            previous = e.path;
            paths.add(e.path);
            requireThat(e.before !== null || e.after !== null, 'empty candidate entry');
            for (const side of [e.before, e.after])
                if (side !== null) {
                    const image = object(side, ['mode', 'text']);
                    requireThat(['100644', '100755'].includes(String(image.mode)) && typeof image.text === 'string', 'invalid candidate image');
                }
        }
        requireThat(isDeepStrictEqual(persistedCodingCandidate(candidate), candidate), 'invalid persisted candidate');
        requireThat(researchHash(JSON.stringify(candidate.entries)) === snap.contentDigest, 'snapshot content digest');
        requireThat(s.calls.some(c => c.id === snap.callId && c.outcome === 'completed' && c.result && 'kind' in c.result && c.result.kind === 'candidate-snapshot-ref' && c.result.snapshotId === snap.id) && s.events.some(e => e.id === snap.eventId && e.callId === snap.callId && e.kind === 'COMPLETED' && e.result && 'kind' in e.result && e.result.kind === 'candidate-snapshot-ref' && e.result.snapshotId === snap.id), 'snapshot evidence linkage');
    }
    if (s.exchange) {
        const x = object(s.exchange, ['kind', 'version', 'id', 'framing', 'snapshotIds', 'targetSha256', 'requestSha256', 'requestBytesSha256', 'provider', 'config']);
        requireThat(child && x.kind === 'reviewer-exchange' && x.version === 1 && x.framing === 'zeroos.reviewer.v1', 'invalid Reviewer exchange');
        identity(x.id, 'rg');
        digest(x.requestBytesSha256);
        requireThat(x.requestSha256 === s.origin.sha256 && x.targetSha256 === s.target?.sha256 && isDeepStrictEqual(x.snapshotIds, s.target?.snapshotIds) && isDeepStrictEqual(x.provider, s.provider), 'Reviewer exchange binding');
        const cfg = object(x.config, ['mode', 'temperature', 'maxTokens']);
        requireThat(cfg.mode === 'chat' && cfg.temperature === 0.7 && cfg.maxTokens === 2048, 'Reviewer config');
    }
    if (s.assessment) {
        const a = object(s.assessment, ['kind', 'version', 'id', 'generationId', 'decision', 'interpretation', 'sha256']);
        requireThat(a.kind === 'reviewer-assessment' && a.version === 1 && s.exchange && a.generationId === s.exchange.id, 'invalid Reviewer assessment');
        identity(a.id, 'ra');
        requireThat(['supported', 'unsupported', 'insufficient_evidence', 'concern'].includes(String(a.decision)) && typeof a.interpretation === 'string' && a.interpretation.length <= 16000 && researchHash(JSON.stringify([a.decision, a.interpretation])) === a.sha256, 'invalid Reviewer output');
    }
    requireThat((s.exchange !== null) === s.events.some(e => e.kind === 'MODEL_REQUESTED') && (s.assessment !== null) === s.events.some(e => e.kind === 'MODEL_RETURNED'), 'Phase3 model event mismatch');
    if(s.findings?.version===2){
        requireThat(security&&role.version===2&&s.snapshot?.version===2,'scoped report role');
        parseScopedSecurityReport(s.findings,s.snapshot as ScopedSecuritySnapshot);
    } else if (s.findings) {
        requireThat(role.version===1&&s.snapshot?.version===1,'legacy findings role');
        const f = object(s.findings, ['kind', 'version', 'id', 'snapshotId', 'checkSetVersion', 'coverage', 'findings', 'sha256']);
        requireThat(security && f.kind === 'security-report' && f.version === 1 && f.checkSetVersion === 1 && s.snapshot && f.snapshotId === s.snapshot.id, 'invalid Security report');
        identity(f.id, 'sf');
        const c = object(f.coverage, ['entries', 'images']);
        integer(c.entries);
        integer(c.images);
        requireThat(c.entries === s.snapshot.candidate.entries.length && c.images === s.snapshot.candidate.entries.reduce((n, e) => n + Number(e.before !== null) + Number(e.after !== null), 0), 'Security coverage mismatch');
        array(f.findings);
        requireThat(f.findings.length <= 16, 'Security finding limit');
        let previousFinding: SecurityFinding | null = null;
        for (const raw of f.findings) {
            const finding = object(raw, ['ruleId', 'path', 'side', 'line', 'severity', 'detail']);
            requireThat(['aws-access-key', 'private-key', 'secret-assignment'].includes(String(finding.ruleId)) && ['before', 'after'].includes(String(finding.side)) && finding.severity === 'warning', 'invalid Security finding');
            integer(finding.line);
            requireThat((finding.line as number) > 0 && typeof finding.detail === 'string' && Buffer.byteLength(finding.detail) <= 1024, 'invalid Security detail');
            const entry = s.snapshot.candidate.entries.find(e => e.path === finding.path);
            const image = entry?.[finding.side as 'before' | 'after'];
            requireThat(image && (finding.line as number) <= image.text.split('\n').length, 'finding source location missing');
            requireThat(finding.detail === SECURITY_FINDING_DETAILS[finding.ruleId as keyof typeof SECURITY_FINDING_DETAILS], 'invalid fixed Security detail');
            const current = finding as SecurityFinding;
            if (previousFinding) {
                const a = previousFinding, b = current;
                const order = a.path < b.path ? -1 : a.path > b.path ? 1 : a.side !== b.side ? (a.side === 'before' ? -1 : 1) : a.line - b.line || (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0);
                requireThat(order <= 0, 'unstable Security finding order');
            }
            previousFinding = current;
        }
        requireThat(researchHash(JSON.stringify([f.checkSetVersion, f.coverage, f.findings])) === f.sha256, 'Security findings digest');
    }
    requireThat((s.findings !== null) === s.events.some(e => e.kind === 'FINDINGS_RECORDED'), 'Security findings event mismatch');
    if (s.terminalResult) {
        const result = phaseReference(s.terminalResult,s.roleContract.version);
        requireThat(result.kind === (security ? 'security-result' : child ? 'reviewer-assessment-ref' : 'review-result'), 'cross-role terminal result');
        if (result.kind === 'security-result')
            requireThat(result.resultId === s.findings?.id, 'missing Security result');
        if (result.kind === 'reviewer-assessment-ref')
            requireThat(result.resultId === s.assessment?.id, 'missing Reviewer result');
    }
    validateHistory(s);
    return structuredClone(s);
}

/** Closed internal workspace tenant. Generic v2 remains unenabled. */
export type WorkspaceOrigin = { kind: 'coding-workspace-turn'; version: 1; workspaceId: string; threadId: string; turnId: string; requestSha: string; dataRoot: CapturedDataRoot };
export type WorkspaceReceipt = { kind: 'workspace-evidence'; version: 1; turnId: string; referenceId: string; sha256: string };
export type WorkspaceEnvelope = Omit<Envelope, 'capabilities'> & { capabilities: [{ capability: 'coding.workspace'; operation: 'turn'; version: 1; maximum: WorkspaceMaximum }] };
export type WorkspaceSession = Omit<AgentSession, 'origin' | 'envelope'> & { roleContract: { kind: 'coding-workspace-turn'; version: 1 }; origin: WorkspaceOrigin; envelope: WorkspaceEnvelope };
export function isWorkspaceSession(v: unknown): v is WorkspaceSession {
 return !!v && typeof v === 'object' && 'roleContract' in v && !!v.roleContract && typeof v.roleContract === 'object' && 'kind' in v.roleContract && v.roleContract.kind === 'coding-workspace-turn';
}
export function parseWorkspaceOrigin(v: unknown): WorkspaceOrigin {
 const r = object(v, ['kind', 'version', 'workspaceId', 'threadId', 'turnId', 'requestSha', 'dataRoot']);
 requireThat(r.kind === 'coding-workspace-turn' && r.version === 1, 'unsupported workspace origin');
 identity(r.workspaceId, 'ws'); identity(r.threadId, 'wt'); identity(r.turnId, 'wu'); digest(r.requestSha); parseWorkspaceRoot(r.dataRoot); return structuredClone(r) as WorkspaceOrigin;
}
export function parseWorkspaceReceipt(v: unknown, origin: WorkspaceOrigin): WorkspaceReceipt {
 const r = object(v, ['kind', 'version', 'turnId', 'referenceId', 'sha256']);
 requireThat(r.kind === 'workspace-evidence' && r.version === 1 && r.turnId === origin.turnId, 'workspace receipt origin mismatch'); token(r.referenceId); digest(r.sha256); return structuredClone(r) as WorkspaceReceipt;
}
export function parseWorkspaceEnvelope(v: unknown, origin: WorkspaceOrigin): WorkspaceEnvelope {
 const e = object(v, ['principal', 'approval', 'capabilities']); requireThat(e.principal === 'local-owner' && e.approval === 'unenabled', 'workspace authority mismatch'); array(e.capabilities); requireThat(e.capabilities.length === 1, 'workspace maximum required');
 const c = object(e.capabilities[0], ['capability', 'operation', 'version', 'maximum']); requireThat(c.capability === 'coding.workspace' && c.operation === 'turn' && c.version === 1, 'workspace capability mismatch');
 const m = parseWorkspaceMaximum(c.maximum); requireThat(m.workspaceId === origin.workspaceId, 'workspace maximum origin mismatch'); return structuredClone(e) as WorkspaceEnvelope;
}
function parseWorkspaceSession(v: unknown): WorkspaceSession {
 const o = object(v, ['roleContract', 'id', 'origin', 'parentId', 'provider', 'incarnation', 'lifecycle', 'envelope', 'calls', 'cancelFence', 'revision', 'createdAt', 'updatedAt', 'terminalResult', 'events']);
 const role = object(o.roleContract, ['kind', 'version']); requireThat(role.kind === 'coding-workspace-turn' && role.version === 1, 'unsupported workspace role');
 identity(o.id, 'as'); identity(o.incarnation, 'ai'); requireThat(o.parentId === null && o.provider === null, 'workspace children/provider unenabled');
 const origin = parseWorkspaceOrigin(o.origin), envelope = parseWorkspaceEnvelope(o.envelope, origin); integer(o.revision); integer(o.createdAt); integer(o.updatedAt); requireThat(typeof o.cancelFence === 'boolean', 'invalid workspace fence');
 array(o.calls); array(o.events); requireThat(o.calls.length <= envelope.capabilities[0].maximum.budgets.calls && o.events.length && o.revision === o.events.length, 'workspace budget/revision mismatch');
 for (const raw of o.calls) { const c = object(raw, ['id', 'capability', 'operation', 'targetDigest', 'grantIndex', 'outcome', 'result', 'executor']); identity(c.id, 'ac'); digest(c.targetDigest); requireThat(c.capability === 'coding.workspace' && c.grantIndex === 0 && envelope.capabilities[0].maximum.operations.includes(c.operation as never), 'workspace call outside frozen maximum'); if (c.result !== null) parseWorkspaceReceipt(c.result, origin); executor(c.executor); }
 for (const raw of o.events) { const e = object(raw, ['id', 'order', 'kind', 'reason', 'at', 'callId', 'result', 'executor']); identity(e.id, 'ae'); integer(e.order); integer(e.at); requireThat(Object.hasOwn(reasons, String(e.kind)) && reasons[e.kind as EventKind].includes(e.reason as EventReason), 'invalid workspace event'); if (e.callId !== null) identity(e.callId, 'ac'); if (e.result !== null) parseWorkspaceReceipt(e.result, origin); executor(e.executor); }
 if (o.terminalResult !== null) parseWorkspaceReceipt(o.terminalResult, origin);
 const s = structuredClone(o) as WorkspaceSession; validateHistory(s); return s;
}

/** Supplied Chat bytes, never repository/file-system authority. Version 1 history stays in its original parser. */
export type DocumentResearchGrant={capability:'chat.document.snapshot';version:1;operation:'read';origin:MessageReference;requestId:string;dataRoot:CapturedDataRoot;selectionSha256:string;documents:Omit<DocumentEvidence,'text'>[]};
export type DocumentSnapshot={kind:'chat-document-snapshot';version:1;id:string;sessionId:string;incarnation:string;eventId:string;document:DocumentEvidence};
export type DocumentExchange=Omit<ResearchExchange,'framing'>&{framing:'zeroos.research.documents.v1'};
export type DocumentResearchSession=Omit<ResearchSession,'roleContract'|'envelope'|'snapshots'|'exchange'>&{roleContract:{kind:'research';version:2};envelope:{principal:'local-owner';approval:'unenabled';capabilities:DocumentResearchGrant[]};snapshots:DocumentSnapshot[];exchange:DocumentExchange|null};
export function isDocumentResearchSession(v:unknown):v is DocumentResearchSession{return !!v&&typeof v==='object'&&'roleContract'in v&&!!v.roleContract&&typeof v.roleContract==='object'&&'kind'in v.roleContract&&v.roleContract.kind==='research'&&'version'in v.roleContract&&v.roleContract.version===2;}
export function parseDocumentResearchSession(value:unknown):DocumentResearchSession{
 const v=object(value,['id','origin','parentId','provider','incarnation','lifecycle','envelope','calls','cancelFence','revision','createdAt','updatedAt','terminalResult','events','roleContract','snapshots','exchange','claim']);
 requireThat(researchBytes(v)<=RESEARCH_LIMITS.rootBytes&&isDocumentResearchSession(v),'document Research version/budget');
 object(v.roleContract,['kind','version']);identity(v.id,'as');identity(v.incarnation,'ai');parseMessageReference(v.origin);requireThat(v.parentId===null,'document Research has no children');
 const provider=object(v.provider,['provider','model','runtime']);token(provider.provider);token(provider.model);token(provider.runtime);
 const env=object(v.envelope,['principal','approval','capabilities']);array(env.capabilities);requireThat(env.principal==='local-owner'&&env.approval==='unenabled'&&env.capabilities.length===1,'document envelope');
 const g=object(env.capabilities[0],['capability','version','operation','origin','requestId','dataRoot','selectionSha256','documents']);requireThat(g.capability==='chat.document.snapshot'&&g.version===1&&g.operation==='read'&&isDeepStrictEqual(g.origin,v.origin),'document authority');token(g.requestId);digest(g.selectionSha256);
 const root=object(g.dataRoot,['path','dev','ino']);canonicalPath(root.path);integer(root.dev);integer(root.ino);
 array(v.calls);requireThat(v.calls.length===0,'document Research exposes no tools');array(v.snapshots);array(g.documents);requireThat(v.snapshots.length>=1&&v.snapshots.length<=4,'document snapshot count');
 array(v.events);requireThat(v.events.length>0&&v.revision===v.events.length,'document admission event/revision');const first=v.events[0] as AgentEvent;
 const documents:Omit<DocumentEvidence,'text'>[]=[],ids=new Set<string>();let total=0;
 for(const [i,raw] of v.snapshots.entries()){const sn=object(raw,['kind','version','id','sessionId','incarnation','eventId','document']);requireThat(sn.kind==='chat-document-snapshot'&&sn.version===1&&sn.sessionId===v.id&&sn.incarnation===v.incarnation&&sn.eventId===first.id&&first.kind==='ENVELOPE_ADMITTED','document snapshot lineage');identity(sn.id,'rs');requireThat(!ids.has(sn.id as string),'duplicate snapshot');ids.add(sn.id as string);const d=parseDocumentEvidence(sn.document);requireThat(d.sourceId===`D${i+1}`&&researchHash(d.text)===d.textSha256,'document text identity');total+=d.textBytes;const {text,...descriptor}=d;void text;documents.push(descriptor);}
 requireThat(total<=RESEARCH_LIMITS.sourceBytes&&new Set(documents.map(d=>d.attachmentId)).size===documents.length&&isDeepStrictEqual(documents,g.documents)&&researchHash(JSON.stringify(documents))===g.selectionSha256,'document selection binding');
 requireThat(typeof v.cancelFence==='boolean','document fence');integer(v.revision);integer(v.createdAt);integer(v.updatedAt);
 const s=v as unknown as DocumentResearchSession;
 const eventIds=new Set<string>();for(const raw of v.events){const e=object(raw,['id','order','kind','reason','at','callId','result','executor']);identity(e.id,'ae');requireThat(!eventIds.has(e.id as string),'duplicate document event');eventIds.add(e.id as string);integer(e.order);integer(e.at);requireThat(e.callId===null&&e.executor===null&&typeof e.kind==='string'&&Object.hasOwn(reasons,e.kind)&&reasons[e.kind as EventKind].includes(e.reason as EventReason),'document event');if(e.result!==null){requireThat(e.kind==='SESSION_COMPLETED','document result event');const r=researchReference(e.result,'research-result');requireThat(s.claim?.id===r.claimId,'document terminal lineage');}}
 if(s.exchange){const x=object(s.exchange,['kind','version','id','framing','snapshotIds','requestSha256','requestBytesSha256','provider','config']);identity(x.id,'rg');digest(x.requestBytesSha256);requireThat(x.kind==='research-exchange'&&x.version===1&&x.framing==='zeroos.research.documents.v1'&&x.requestSha256===s.origin.sha256&&isDeepStrictEqual(x.provider,s.provider)&&isDeepStrictEqual(x.config,{mode:'chat',temperature:0.7,maxTokens:2048})&&isDeepStrictEqual(x.snapshotIds,s.snapshots.map(sn=>sn.id)),'document exchange binding');}
 if(s.claim){const c=object(s.claim,['kind','version','id','generationId','snapshotIds','text','sha256']);identity(c.id,'rc');requireThat(c.kind==='research-claim'&&c.version===1&&s.exchange&&c.generationId===s.exchange.id&&isDeepStrictEqual(c.snapshotIds,s.exchange.snapshotIds)&&typeof c.text==='string'&&Buffer.byteLength(c.text)<=16000&&researchHash(c.text)===c.sha256,'document claim binding');parseDocumentAnswer(strictCallerJson(c.text as string),s.snapshots.map(sn=>sn.document));}
 requireThat((s.exchange!==null)===s.events.some(e=>e.kind==='MODEL_REQUESTED')&&(s.claim!==null)===s.events.some(e=>e.kind==='MODEL_RETURNED'),'document exchange/claim event');
 if(s.terminalResult!==null){const r=researchReference(s.terminalResult,'research-result');requireThat(s.claim?.id===r.claimId,'document terminal claim');}validateHistory(s);return structuredClone(s);
}

/** V2 retains only source descriptors: matched credential bytes are not duplicated. */
export function scopedSecuritySource(candidate:import('./codingCandidate.js').CodingCandidate):ScopedSecuritySnapshot['source']{
 return {fingerprint:candidate.fingerprint,entries:candidate.entries.map(e=>({pathSha256:researchHash(e.path),configuration:['.claude/settings.json','.claude/settings.local.json'].includes(e.path)?'settings':e.path==='.mcp.json'?'mcp':'text',before:e.before?{mode:e.before.mode,sha256:researchHash(e.before.text),lines:e.before.text.split('\n').length}:null,after:e.after?{mode:e.after.mode,sha256:researchHash(e.after.text),lines:e.after.text.split('\n').length}:null}))};
}
function parseScopedSecuritySnapshot(raw:unknown,grant:ScopedSnapshotGrant){
 const s=object(raw,['kind','version','id','callId','eventId','taskId','projectId','bindingDigest','contentDigest','source']);
 requireThat(s.kind==='candidate-snapshot'&&s.version===2,'scoped snapshot version');identity(s.id,'ss');identity(s.callId,'ac');identity(s.eventId,'ae');
 for(const key of ['taskId','projectId','bindingDigest','contentDigest'] as const)requireThat(s[key]===grant.scope[key],'scoped snapshot maximum mismatch');
 const source=object(s.source,['fingerprint','entries']);digest(source.fingerprint);array(source.entries);requireThat(source.entries.length<=200,'snapshot entries');
 const paths=new Set<string>();for(const raw of source.entries){const e=object(raw,['pathSha256','before','after','configuration']);digest(e.pathSha256);requireThat(!paths.has(String(e.pathSha256)),'duplicate source');paths.add(String(e.pathSha256));requireThat(['settings','mcp','text'].includes(String(e.configuration))&&(e.before!==null||e.after!==null),'source descriptor');
  for(const side of [e.before,e.after])if(side!==null){const image=object(side,['mode','sha256','lines']);requireThat(image.mode==='100644'||image.mode==='100755','source mode');digest(image.sha256);integer(image.lines);requireThat(Number(image.lines)>0&&Number(image.lines)<=65537,'source lines');}
 }
}
function parseScopedSecurityReport(raw:unknown,snapshot:ScopedSecuritySnapshot){
 const f=object(raw,['kind','version','id','snapshotId','checkSetVersion','coverage','findings','sha256']);
 requireThat(f.kind==='security-report'&&f.version===2&&f.checkSetVersion===2&&f.snapshotId===snapshot.id,'scoped report version/link');identity(f.id,'sf');
 const entries=snapshot.source.entries,images=entries.reduce((n,e)=>n+Number(e.before!==null)+Number(e.after!==null),0);
 const expected={entries:entries.length,images,rules:(Object.keys(SECURITY_V2_DETAILS)as (keyof typeof SECURITY_V2_DETAILS)[]).map(ruleId=>{const applicable=entries.reduce((n,e)=>n+((ruleId==='unbounded-tool-allow'?e.configuration==='settings':ruleId==='project-mcp-autoapproval'?e.configuration!=='text':true)?Number(e.before!==null)+Number(e.after!==null):0),0);return {ruleId,images:applicable,notApplicable:images-applicable};})};
 requireThat(isDeepStrictEqual(f.coverage,expected),'scoped coverage');array(f.findings);requireThat(f.findings.length<=16,'scoped findings bound');
 const seen=new Set<string>();let previous:SecurityFindingV2|undefined;
 for(const raw of f.findings){const pointer=typeof raw==='object'&&raw!==null&&'jsonPointer'in raw;const v=object(raw,['ruleId','entryIndex','side','severity','detail',pointer?'jsonPointer':'line']);
  requireThat(typeof v.ruleId==='string'&&Object.hasOwn(SECURITY_V2_DETAILS,v.ruleId)&&v.detail===SECURITY_V2_DETAILS[v.ruleId as keyof typeof SECURITY_V2_DETAILS]&&v.severity==='warning'&&(v.side==='before'||v.side==='after'),'scoped fixed finding');integer(v.entryIndex);const e=entries[Number(v.entryIndex)],image=e?.[v.side as 'before'|'after'];requireThat(image,'scoped source missing');
  if(v.ruleId==='unbounded-tool-allow')requireThat(pointer&&e.configuration==='settings'&&typeof v.jsonPointer==='string'&&/^\/permissions\/allow\/(?:0|[1-9][0-9]{0,2})$/.test(v.jsonPointer)&&Number(v.jsonPointer.split('/').at(-1))<256,'allow location');
  else if(v.ruleId==='project-mcp-autoapproval')requireThat(pointer&&e.configuration!=='text'&&v.jsonPointer==='/enableAllProjectMcpServers','mcp location');
  else {requireThat(!pointer,'lexical location');integer(v.line);requireThat(Number(v.line)>0&&Number(v.line)<=image!.lines,'lexical line');}
  const key=JSON.stringify([v.entryIndex,v.side,v.line??null,v.jsonPointer??null,v.ruleId]);requireThat(!seen.has(key),'duplicate finding');seen.add(key);
  const finding=v as SecurityFindingV2;requireThat(!previous||compareSecurityFindings(previous,finding)<=0,'scoped finding order');previous=finding;
 }
 requireThat(f.sha256===researchHash(JSON.stringify([f.checkSetVersion,f.coverage,f.findings])),'scoped report digest');
}
