import type { AccessLevel, ChatMessage, Conversation } from './types';
import { isSparseRecovery, materializeRecovery, recoveryProjection, sparseRecovery, type SparseRecovery } from './recoveryDelta';

export type WorkspacePayload = {
  schemaVersion: import('../../../shared/contracts/conversationSchema').ConversationSchemaVersion; organization?: import('../../../shared/contracts/conversationExperience').ConversationOrganization; access: AccessLevel; revision: number;
  currentId: string; conversations: Conversation[]; savedAt: number;
};
type Candidate = { conversations: Conversation[]; currentId: string; baseRevision: number | null };
export type SaveState = {
  revision: number | null; generation: number; pending: number;
  status: 'loading' | 'saved' | 'saving' | 'conflict' | 'error';
  message: string; candidate: Candidate | null; recovery: Candidate | null;
  sparseCandidate: SparseRecovery | null; sparseRecovery: SparseRecovery | null;
  legacyRecoveryFormat: boolean; recoveryWriteFailed: boolean;
  storageWarning: boolean;
  rawRecovery: string | null; recoveryReadFailed: boolean; hydrationRequired: boolean;
  restored: boolean; resolving: boolean; activeRequests: number;
  /** A definite refusal of one chat action, shown without locking; never persisted (WEB-REFUSAL-LOCK-01). */
  refusal?: string;
};
/**
 * Supervisor refusals of POST /conversations/{archive,delete,restore} that are raised before the workspace write
 * (ProjectStateConflict, CodingControlRefusal; see docs/architecture-gates/2026-11-27-web-chat-refusal-lock.md).
 * Status alone never qualifies: stale-revision conflicts, 400s, other 409s, 5xx and transport errors keep fail().
 */
export function definiteChatRefusal(error: unknown): error is Error & { status: 409; code: string } {
  const e = error as { status?: unknown; code?: unknown };
  return error instanceof Error && e.status === 409 && (e.code === 'PROJECT_ARCHIVED' || e.code === 'CODING_CONTROL_REFUSED')
    && error.message.trim() !== '';
}
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
const levels: AccessLevel[] = ['user', 'advanced', 'admin'];
const initial = (): SaveState => ({ revision: null, generation: 0, pending: 0, status: 'loading', message: '', candidate: null, recovery: null, sparseCandidate: null, sparseRecovery: null, legacyRecoveryFormat: false, recoveryWriteFailed: false, storageWarning: false, rawRecovery: null, recoveryReadFailed: false, hydrationRequired: false, restored: false, resolving: false, activeRequests: 0 });

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isCandidate(value: unknown): value is Candidate {
  if (!isRecord(value) || !Array.isArray(value.conversations) || typeof value.currentId !== 'string') return false;
  if (value.baseRevision !== null && (!Number.isSafeInteger(value.baseRevision) || Number(value.baseRevision) < 0)) return false;
  return value.conversations.every(conversation => isRecord(conversation)
    && typeof conversation.id === 'string'
    && typeof conversation.title === 'string'
    && typeof conversation.createdAt === 'number'
    && typeof conversation.updatedAt === 'number'
    && Array.isArray(conversation.messages)
    && conversation.messages.every(message => isRecord(message)
      && typeof message.id === 'string'
      && (message.role === 'user' || message.role === 'assistant' || message.role === 'system')
      && typeof message.content === 'string'
      && typeof message.createdAt === 'number'));
}

function parseStoredCopies(raw: string, access: AccessLevel): { candidate: Candidate | null; recovery: Candidate | null;
  sparseCandidate: SparseRecovery | null; sparseRecovery: SparseRecovery | null; legacyRecoveryFormat: boolean } {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !('candidate' in parsed) || !('recovery' in parsed)) throw new Error('Invalid recovery envelope.');
  if (parsed.schemaVersion === 2 || parsed.schemaVersion === 3) {
    if (parsed.access !== access) throw new Error('Recovery access does not match its storage key.');
    const sparseCandidate = parsed.candidate;
    const storedRecovery = parsed.recovery;
    if (sparseCandidate !== null && (!isSparseRecovery(sparseCandidate, access)||sparseCandidate.format!==(parsed.schemaVersion===3?'sparse-v3':'sparse-v2'))) throw new Error('Invalid sparse recovery candidate.');
    if (storedRecovery !== null && !isSparseRecovery(storedRecovery, access) && !isCandidate(storedRecovery)) throw new Error('Invalid previous recovery copy.');
    if (sparseCandidate === null && storedRecovery === null) throw new Error('Empty recovery envelope.');
    const sparseRecovery = storedRecovery !== null && isSparseRecovery(storedRecovery, access) ? storedRecovery : null;
    return { candidate: sparseCandidate ? recoveryProjection(sparseCandidate) : null,
      recovery: sparseRecovery ? recoveryProjection(sparseRecovery) : storedRecovery as Candidate | null,
      sparseCandidate, sparseRecovery, legacyRecoveryFormat: false };
  }
  if ('schemaVersion' in parsed) throw new Error('Unknown recovery envelope schema.');
  const candidate = parsed.candidate;
  const recovery = parsed.recovery;
  if (candidate !== null && !isCandidate(candidate)) throw new Error('Invalid recovery candidate.');
  if (recovery !== null && !isCandidate(recovery)) throw new Error('Invalid previous recovery copy.');
  if (candidate === null && recovery === null) throw new Error('Empty recovery envelope.');
  // Legacy full-workspace bytes remain identifiable and exportable; they are
  // never silently interpreted as sparse changes.
  return { candidate, recovery, sparseCandidate: null, sparseRecovery: null, legacyRecoveryFormat: true };
}

/** One instance per page, with independent state and save lineage per access. */
export class ConversationDurability {
  private states = Object.fromEntries(levels.map(a => [a, initial()])) as Record<AccessLevel, SaveState>;
  private baselines = Object.fromEntries(levels.map(a => [a, null])) as Record<AccessLevel, WorkspacePayload | null>;
  private chains = new Map<AccessLevel, Promise<unknown>>();
  private listeners = new Set<() => void>();
  constructor(private send: (access: AccessLevel, conversations: Conversation[], currentId: string, revision: number) => Promise<WorkspacePayload>, private storage?: Storage) {
    for (const a of levels) {
      this.states[a].storageWarning = !storage;
      let raw: string | null = null;
      try {
        raw = storage?.getItem(`zeroos-chat-recovery-${a}`) ?? null;
        if (raw !== null) {
          const parsed = parseStoredCopies(raw, a);
          this.states[a] = parsed.candidate
            ? { ...initial(), ...parsed, generation: parsed.sparseCandidate?.generation ?? 0, hydrationRequired: true, restored: true, status: 'conflict', message: 'An unresolved local candidate from the previous page session is available. Export it, then explicitly load the server version.' }
            : { ...initial(), ...parsed, hydrationRequired: true };
        }
      } catch { this.states[a] = { ...initial(), rawRecovery: raw, recoveryReadFailed: raw === null, hydrationRequired: true, status: 'error', restored: true, storageWarning: true, message: 'Stored recovery data could not be read safely. It is not treated as a valid recovery copy.' }; }
    }
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  get = (access: AccessLevel) => this.states[access];
  private deriveSparseFrom(access: AccessLevel, baseline: WorkspacePayload, candidate: Candidate,
    generation: number): SparseRecovery | null {
    try { return sparseRecovery(access, baseline.conversations, candidate.conversations,
      baseline.revision, generation, candidate.currentId,baseline.schemaVersion); }
    catch { return null; } // Unsupported differences remain in memory and require explicit export.
  }
  private deriveSparse(access: AccessLevel, candidate: Candidate, generation: number): SparseRecovery | null {
    const baseline = this.baselines[access];
    if (!baseline || baseline.revision !== this.get(access).revision) return null;
    return this.deriveSparseFrom(access, baseline, candidate, generation);
  }
  private update(access: AccessLevel, patch: Partial<SaveState>) {
    this.states[access] = { ...this.states[access], ...patch };
    const s = this.states[access];
    try {
      // Rejected bytes stay untouched until explicit discard; they are never
      // serialized as a validated candidate or overwritten by later updates.
      if (s.rawRecovery !== null || s.recoveryReadFailed) { /* preserve the existing key */ }
      else if (s.candidate || s.recovery) {
        if (s.candidate && !s.sparseCandidate && !s.legacyRecoveryFormat) throw new Error('No safe sparse recovery baseline.');
        if (!this.storage) throw new Error('Browser recovery storage is unavailable.');
        const payload = s.sparseCandidate || s.sparseRecovery || !s.legacyRecoveryFormat
          ? { schemaVersion: s.sparseCandidate?.format==='sparse-v3'||!s.sparseCandidate&&s.sparseRecovery?.format==='sparse-v3'?3:2, access, candidate: s.sparseCandidate, recovery: s.sparseRecovery ?? s.recovery }
          : { candidate: s.candidate, recovery: s.recovery };
        this.storage.setItem(`zeroos-chat-recovery-${access}`, JSON.stringify(payload));
        if (s.recoveryWriteFailed) this.states[access] = { ...s, recoveryWriteFailed: false };
      } else if (!s.restored) this.storage?.removeItem(`zeroos-chat-recovery-${access}`);
    } catch { this.states[access] = { ...s, storageWarning: true, recoveryWriteFailed: Boolean(s.candidate) }; }
    if (!this.states[access].candidate && this.states[access].recoveryWriteFailed)
      this.states[access] = { ...this.states[access], recoveryWriteFailed: false };
    this.listeners.forEach(listener => listener());
  }
  canEdit(access: AccessLevel) { const s = this.get(access); return !s.restored && !s.resolving && !s.hydrationRequired
    && !(s.candidate && s.recoveryWriteFailed); }
  beginGeneration(access: AccessLevel, alongsideOtherChats = false): (() => void) | null {
    const state = this.get(access);
    if (!this.canEdit(access) || state.revision === null || (!alongsideOtherChats && state.activeRequests)) return null;
    return this.attachGeneration(access);
  }
  /** Rejoining backend ownership does not clear a restored recovery copy. */
  attachGeneration(access: AccessLevel): () => void {
    this.update(access, { activeRequests: this.get(access).activeRequests + 1 });
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.update(access, { activeRequests: Math.max(0, this.get(access).activeRequests - 1) });
    };
  }
  // Canonical observation does not resolve retained unsafe data. Do not include
  // hydrationRequired: accept() must still admit valid recovery-only hydration.
  protected(access: AccessLevel, alongsideOtherChats = false) { const s = this.get(access); return Boolean(s.restored || s.candidate || s.pending || (!alongsideOtherChats && s.activeRequests) || s.resolving || s.status === 'conflict' || s.status === 'error'); }
  canonicalConversationIds(access: AccessLevel): ReadonlySet<string> {
    return new Set(this.baselines[access]?.conversations.map(conversation => conversation.id) ?? []);
  }
  ticket(access: AccessLevel) { return this.get(access).generation; }
  async settle(access: AccessLevel): Promise<void> {
    while (this.chains.has(access)) await this.chains.get(access);
  }
  acceptGeneration(access: AccessLevel, workspace: WorkspacePayload, commit?: (workspace: WorkspacePayload) => void): boolean {
    const s = this.get(access);
    if (s.candidate || s.pending || s.restored || s.resolving || s.status === 'conflict' || s.status === 'error') return false;
    if (!Number.isSafeInteger(workspace.revision) || workspace.revision < (s.revision ?? 0)) return false;
    commit?.(workspace);
    this.baselines[access] = structuredClone(workspace);
    this.update(access, { revision: workspace.revision, hydrationRequired: false, generation: s.generation + 1, status: 'saved', message: '', refusal: '' });
    return true;
  }
  accept(access: AccessLevel, workspace: WorkspacePayload, ticket: number, commit?: (workspace: WorkspacePayload) => void, alongsideOtherChats = false): boolean {
    const s = this.get(access);
    if (ticket !== s.generation || this.protected(access, alongsideOtherChats)) return false;
    if (!Number.isSafeInteger(workspace.revision) || workspace.revision < 0) { this.fail(access, new Error('Server returned no valid workspace revision.')); return false; }
    // Canonical store adoption must complete before recovery-only hydration
    // releases editing or generation admission.
    commit?.(workspace);
    this.baselines[access] = structuredClone(workspace);
    this.update(access, { revision: workspace.revision, hydrationRequired: false, generation: s.generation + 1, status: 'saved', message: '', refusal: '' });
    return true;
  }
  retain(access: AccessLevel, conversations: Conversation[], currentId: string) {
    if (this.get(access).restored) return;
    const s = this.get(access);
    const candidate = { conversations: structuredClone(conversations), currentId, baseRevision: s.revision };
    this.update(access, { candidate, sparseCandidate: this.deriveSparse(access, candidate, s.generation + 1), generation: s.generation + 1 });
  }
  retainUndeliverable(access: AccessLevel, conversations: Conversation[], currentId: string) {
    // The existing recovery candidate is the only destination for this copy.
    // Lock it against subsequent edits/saves until explicit export/resolution;
    // never insert an absent conversation into the canonical store.
    const state = this.get(access);
    const candidate = { conversations: structuredClone(conversations), currentId,
      baseRevision: state.candidate?.baseRevision ?? state.revision };
    this.update(access, { candidate, sparseCandidate: this.deriveSparse(access, candidate, state.generation + 1), generation: state.generation + 1 });
    this.update(access, { restored: true, status: 'error', message: 'The reply destination or its question is missing. The question and reply are retained in a recovery copy. Export it before explicitly loading the server version.' });
  }
  /** A rejoined reply augments only the request-owned sparse copy, never canonical state. */
  retainSparseReply(origin: { id: string; access: AccessLevel; conversationId: string; userMessageId: string },
    requestConversation: Conversation, question: ChatMessage, answer: ChatMessage): boolean {
    const state = this.get(origin.access);
    const candidate = state.sparseCandidate;
    if (!state.restored || !candidate || candidate.access !== origin.access || !origin.id
      || !origin.conversationId || question.role !== 'user' || question.id !== origin.userMessageId
      || requestConversation.id !== origin.conversationId
      || !requestConversation.messages.some(message => JSON.stringify(message) === JSON.stringify(question))
      || answer.role !== 'assistant' || !answer.id || candidate.replies?.some(reply =>
        reply.requestId === origin.id || reply.answer.id === answer.id)) return false;
    const target = candidate.changes.find(change =>
      (change.kind === 'new' ? change.conversation.id : change.conversationId) === origin.conversationId);
    if (target?.kind === 'delete') return false;
    const messages = target?.kind === 'edit' ? target.appended
      : target?.kind === 'new' || target?.kind === 'replace' ? target.conversation.messages : [];
    if (messages.some(message => message.id === answer.id)) return false;
    const next = { ...candidate, generation: state.generation + 1,
      replies: [...candidate.replies ?? [], { requestId: origin.id, conversationId: origin.conversationId,
        userMessageId: origin.userMessageId, question: structuredClone(question), answer: structuredClone(answer) }] };
    this.update(origin.access, { sparseCandidate: next, candidate: recoveryProjection(next),
      generation: next.generation, status: 'error',
      message: 'The reply was retained with the pending recovery change. Export it before loading the server version.' });
    return !this.get(origin.access).recoveryWriteFailed;
  }
  /**
   * Records a definite chat-action refusal without locking, only when nothing local is unsaved or unresolved and no other
   * durability event happened since the request was sent. Otherwise the caller keeps fail(). Returns whether it applied.
   */
  refuse(access: AccessLevel, error: unknown, ticket: number): boolean {
    const s = this.get(access);
    if (!definiteChatRefusal(error) || ticket !== s.generation || s.status !== 'saved' || s.candidate || s.pending
      || s.restored || s.resolving || s.hydrationRequired || s.rawRecovery !== null || s.recoveryReadFailed) return false;
    this.update(access, { refusal: error.message });
    return true;
  }
  /** Hands the recorded refusal to a view that shows its own guidance, so the global notice does not repeat it. */
  takeRefusal(access: AccessLevel): string {
    const refusal = this.get(access).refusal ?? '';
    if (refusal) this.update(access, { refusal: '' });
    return refusal;
  }
  /** A new chat action is being sent: an earlier refusal no longer describes the current request. */
  clearRefusal(access: AccessLevel) { if (this.get(access).refusal) this.update(access, { refusal: '' }); }
  fail(access: AccessLevel, error: unknown) {
    this.update(access, { status: (error as { status?: number })?.status === 409 ? 'conflict' : 'error', message: error instanceof Error ? error.message : 'Conversation save failed.', refusal: '' });
  }
  save(access: AccessLevel, conversations: Conversation[], currentId: string): Promise<WorkspacePayload | undefined> {
    const before = this.get(access);
    // A fresh page has no lineage to its restored transcript. Only explicit
    // resolution admits edits; same-session conflicted edits remain supported.
    if (before.restored) return Promise.resolve(undefined);
    const candidate = { conversations: structuredClone(conversations), currentId, baseRevision: before.revision };
    const generation = before.generation + 1;
    this.update(access, { candidate, sparseCandidate: this.deriveSparse(access, candidate, generation), generation });
    if (this.get(access).status === 'conflict' || this.get(access).status === 'error') return Promise.resolve(undefined);
    if (before.revision === null) { this.fail(access, new Error('Local changes are unsaved because the server workspace has not loaded. Export them before loading the server version.')); return Promise.resolve(undefined); }
    this.update(access, { pending: before.pending + 1, status: 'saving' });
    const previous = this.chains.get(access) ?? Promise.resolve();
    const next = previous.then(async () => {
      const s = this.get(access);
      if (s.status === 'conflict' || s.status === 'error') return undefined;
      // Only acknowledgements in this same uninterrupted local chain advance
      // this base. GETs and server operations cannot rebase a queued snapshot.
      const workspace = await this.send(access, candidate.conversations, currentId, s.revision!);
      if (workspace.access !== access || !Number.isSafeInteger(workspace.revision) || workspace.revision !== s.revision! + 1) throw new Error('The save acknowledgement was invalid. Export local work before loading the server version.');
      const latest = this.get(access);
      this.baselines[access] = structuredClone(workspace);
      if (latest.generation === generation && latest.status === 'saving')
        this.update(access, { revision: workspace.revision, candidate: null, sparseCandidate: null, status: 'saved', message: '' });
      else {
        const remaining = latest.candidate && { ...latest.candidate, baseRevision: workspace.revision };
        this.update(access, { revision: workspace.revision, candidate: remaining,
          sparseCandidate: remaining && this.deriveSparseFrom(access, workspace, remaining, latest.generation) });
      }
      return workspace;
    }).catch(error => { this.fail(access, error); return undefined; }).finally(() => {
      this.update(access, { pending: this.get(access).pending - 1 });
      if (this.chains.get(access) === next) this.chains.delete(access);
    });
    this.chains.set(access, next);
    return next;
  }
  async resolve(access: AccessLevel, load: () => Promise<WorkspacePayload>, commit?: (workspace: WorkspacePayload) => void): Promise<WorkspacePayload | undefined> {
    const before = this.get(access);
    if (before.activeRequests) throw new Error('Wait for the outstanding chat response before loading the server version.');
    if (before.resolving) throw new Error('The server version is already being loaded.');
    if (before.candidate && before.recovery) throw new Error('Export and explicitly discard the previous recovery copy before replacing it with the latest candidate.');
    if (before.pending) throw new Error('Wait for the current save to finish before loading the server version.');
    this.update(access, { resolving: true });
    try {
      const remote = await load();
      if (this.get(access).activeRequests) throw new Error('A chat response is still outstanding.');
      if (this.ticket(access) !== before.generation) throw new Error('Local work changed while loading. Export the latest copy and try again.');
      if (remote.access !== access || !Number.isSafeInteger(remote.revision) || remote.revision < 0) throw new Error('Server returned no valid revision.');
      const merged = before.sparseCandidate && materializeRecovery(before.sparseCandidate, access,
        remote.revision, remote.conversations);
      const previous = merged
        ? { conversations: merged, currentId: before.sparseCandidate!.currentId,
          baseRevision: before.sparseCandidate!.baseRevision }
        : before.candidate ?? this.get(access).recovery;
      // Apply the active-store replacement before releasing admission. Returning
      // a snapshot for a later UI callback would leave a generation-start gap.
      commit?.(remote);
      this.baselines[access] = structuredClone(remote);
      this.update(access, { revision: remote.revision, hydrationRequired: false, generation: before.generation + 1,
        candidate: null, sparseCandidate: null, recovery: previous,
        sparseRecovery: before.sparseCandidate ?? this.get(access).sparseRecovery,
        restored: this.get(access).rawRecovery !== null || this.get(access).recoveryReadFailed, refusal: '',
        status: 'saved', message: before.sparseCandidate && !merged
          ? 'The recovery base does not match the canonical workspace. The local changes are preserved for export only.' : '' });
      return remote;
    } finally { this.update(access, { resolving: false }); }
  }
  export(access: AccessLevel) { const s = this.get(access); return JSON.stringify({ access,
    unsaved: s.sparseCandidate ?? s.candidate, previousRecovery: s.sparseRecovery ?? s.recovery,
    ...(s.rawRecovery !== null ? { untrustedRawRecovery: s.rawRecovery, warning: 'Unvalidated browser recovery bytes; not canonical evidence or a usable transcript/revision.' } : {}) }, null, 2); }
  discardRecovery(access: AccessLevel) {
    const s = this.get(access);
    if (s.recoveryReadFailed) return; // Unknown bytes cannot be silently replaced.
    this.update(access, { recovery: null, sparseRecovery: null, rawRecovery: null,
      ...(s.rawRecovery !== null ? { restored: Boolean(s.candidate), storageWarning: false } : {}) });
  }
  needsUnloadWarning() { return levels.some(a => Boolean(this.get(a).candidate || this.get(a).recovery || this.get(a).rawRecovery !== null || this.get(a).recoveryReadFailed)); }
}
