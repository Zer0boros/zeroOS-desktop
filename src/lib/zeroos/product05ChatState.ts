/**
 * PRODUCT-05C chat presentation state (shared by clients): feedback and completion reasons.
 *
 * UI-agnostic: plain state, actions and selectors. No React, no DOM, no fetch,
 * no timers, no storage, no client-specific imports. The only imports are the
 * shared request/reply contracts, so any client (the desktop first; a second
 * client later) can consume it. Each client keeps owning its own transport and
 * generation lifecycle; it dispatches the actions below at the points listed
 * in p05/05-CHAT.md and renders from the selectors.
 *
 * Rules held here:
 * - "Working…" only after the server accepted the request (an admitting or
 *   running snapshot, or a POST response carrying one). Before that: "Sending…".
 * - STOP_REQUESTED is applied synchronously, before any cancel network await.
 * - New sends are blocked while a request is owned; Stop stays usable.
 * - "Stopped" only after a confirmed cancelled settlement. A cancel
 *   acknowledgement is not settlement; a cancel transport failure is neither
 *   a stop nor a save.
 * - The "Reply was shortened" notice only when status === 'completed' and
 *   result.completionReason === 'length', or validated canonical assistant metadata.
 *   No reason is ever inferred from token counts or invented for history.
 * - Late, stale and duplicate results are no-ops (identical state returned).
 * - Visible text is message content only; reasoning never surfaces.
 */
import type { ChatRequestOrigin, ChatRequestSnapshot, ChatRequestStatus } from '../../../shared/contracts/chatRequest';
import { isEndedEarly, isFinishedCompletionReason, type EndedEarly, type FinishedCompletionReason, type ReplyWaitReason } from '../../../shared/contracts/personalReply';

export type Product05Phase = 'idle' | 'sending' | 'waiting' | 'working' | 'stopping' | 'stop_unconfirmed';
export type Product05Completion = FinishedCompletionReason | 'unknown';
export type Product05Scope = { readonly access: ChatRequestOrigin['access']; readonly conversationId: string | undefined };

export type Product05Outcome = Readonly<{
  requestId: string;
  access: ChatRequestOrigin['access'];
  conversationId: string;
  status: Exclude<ChatRequestStatus, 'admitting' | 'running'> | 'not_started';
  /** Present only when the settling snapshot carried a finished reason. */
  completionReason?: FinishedCompletionReason;
  assistantId?: string;
  /** server-fix-1120 (b): the settling snapshot kept the typed part of a reply that ended early (with its assistant). */
  endedEarly?: EndedEarly;
  /** Recovered after a reload: presentation stays neutral (no notice). */
  historical: boolean;
}>;

export type Product05ChatState = Readonly<{
  phase: Product05Phase;
  origin: ChatRequestOrigin | null;
  /** True once an admitting/running snapshot (or POST snapshot) was observed. */
  accepted: boolean;
  stopRequested: boolean;
  cancelAcknowledged: boolean;
  connectionLost: boolean;
  waitingReason?: ReplyWaitReason;
  outcome: Product05Outcome | null;
  endedReason: Product05NotStartedReason | null;
  /** Request ids already settled; later results for them are ignored. */
  settled: readonly string[];
  /** Scroll intent is independent of every request decision. */
  followTail: boolean;
}>;

export type Product05NotStartedReason = 'not_saved' | 'not_admitted' | 'refused' | 'session_ended';

export type Product05ChatAction =
  | { type: 'SEND_STARTED'; origin: ChatRequestOrigin }
  | { type: 'SNAPSHOT_OBSERVED'; origin: ChatRequestOrigin; snapshot: ChatRequestSnapshot }
  | { type: 'STOP_REQUESTED'; origin: ChatRequestOrigin }
  | { type: 'CANCEL_ACKNOWLEDGED'; origin: ChatRequestOrigin }
  | { type: 'CANCEL_FAILED'; origin: ChatRequestOrigin }
  | { type: 'CONNECTION_LOST'; origin: ChatRequestOrigin }
  | { type: 'REQUEST_SETTLED'; origin: ChatRequestOrigin; snapshot: ChatRequestSnapshot; historical?: boolean }
  | { type: 'REQUEST_ENDED'; origin: ChatRequestOrigin; reason: Product05NotStartedReason }
  | { type: 'SCROLLED'; atBottom: boolean }
  | { type: 'OUTCOME_DISMISSED' };

export const PRODUCT05_SETTLED_MEMORY = 64;
/** Origin modes a cancel may target (all ChatRequestOrigin modes today). Contract-level, not client-specific. */
export const PRODUCT05_STOPPABLE_MODES: readonly ChatRequestOrigin['mode'][] = Object.freeze(['chat', 'reasoning', 'vision', 'image']);
const STOPPABLE_MODES = PRODUCT05_STOPPABLE_MODES;

export const PRODUCT05_COPY = Object.freeze({
  sending: 'Sending…',
  working: 'Working…',
  waitingForRoom: 'Waiting for memory to free up…',
  waitingForModel: 'Waiting for the model to be available…',
  stopping: 'Stopping…',
  stoppingAcknowledged: 'Stopping… waiting for zeroOS to confirm the reply has stopped.',
  stoppingReconnecting: 'Stopping… connection lost; checking the same request again.',
  reconnecting: 'Connection lost. Completion is unconfirmed; rejoining the same request…',
  stopUnconfirmed: 'Stop was not confirmed. The reply may still be running. Use Stop again.',
  shortened: 'Reply was shortened',
  /** live-typing-1: marker under a phone reply kept after Stop (WDE's approved string). */
  replyStopped: 'Reply stopped',
  /** live-typing-1: markers under a phone reply whose typed part was kept after a time-out, stall or restart. The app's
   *  approved lines, used verbatim (curly apostrophes U+2019); the owner requires the app's lines here
   *  (16 Nov 2026). PERSONAL_FAILURE_COPY stays the copy for failures that kept no text. */
  replyTimedOutKept: 'This reply took too long and wasn’t finished. Your message is still in this chat.',
  replyStalledKept: 'This reply stopped partway and wasn’t finished. Your message is still in this chat.',
  replyRestartedKept: 'zeroOS restarted during this reply, so it wasn’t finished. Your message is still in this chat.',
  stopped: 'Stopped. No reply was saved; your message is kept.',
  interrupted: 'Interrupted. No reply was saved; your message is kept.',
  failed: 'The reply failed. Your message is kept.',
  saveFailed: 'The reply was not saved. Your message is kept.',
  notSaved: 'Your message was not saved, so nothing was sent.',
  notAdmitted: 'The request was not accepted. Nothing is running.',
  refused: 'The request was not accepted. Nothing is running.',
  sessionEnded: 'The session ended. The reply was not replayed.',
});

export const initialProduct05ChatState: Product05ChatState = Object.freeze({
  phase: 'idle', origin: null, accepted: false, stopRequested: false, cancelAcknowledged: false,
  connectionLost: false, outcome: null, endedReason: null, settled: Object.freeze([]) as readonly string[], followTail: true,
});

function sameOrigin(a: ChatRequestOrigin | null, b: ChatRequestOrigin | undefined): boolean {
  return Boolean(a && b && a.id === b.id && a.access === b.access && a.conversationId === b.conversationId
    && a.userMessageId === b.userMessageId && a.mode === b.mode && a.capability === b.capability);
}
function isTerminal(status: ChatRequestStatus): status is Product05Outcome['status'] & ChatRequestStatus {
  return status !== 'admitting' && status !== 'running';
}
function remember(settled: readonly string[], id: string): readonly string[] {
  return Object.freeze([...settled.filter(value => value !== id), id].slice(-PRODUCT05_SETTLED_MEMORY));
}
function next(state: Product05ChatState, patch: Partial<Product05ChatState>): Product05ChatState {
  return Object.freeze({ ...state, ...patch });
}
const cleared = { phase: 'idle', origin: null, accepted: false, stopRequested: false, cancelAcknowledged: false, connectionLost: false, waitingReason: undefined } as const;

/** The only reader of a completion reason: the settling request snapshot. */
export function completionFromSnapshot(snapshot: ChatRequestSnapshot | null | undefined): Product05Completion {
  if (!snapshot || snapshot.status !== 'completed' || snapshot.result?.ok !== true) return 'unknown';
  const reason = snapshot.result.completionReason;
  return isFinishedCompletionReason(reason) ? reason : 'unknown';
}

export function reduceProduct05Chat(state: Product05ChatState, action: Product05ChatAction): Product05ChatState {
  switch (action.type) {
    case 'SCROLLED':
      return state.followTail === action.atBottom ? state : next(state, { followTail: action.atBottom });
    case 'OUTCOME_DISMISSED':
      return state.outcome ? next(state, { outcome: null, endedReason: null }) : state;
    case 'SEND_STARTED':
      if (state.origin || state.settled.includes(action.origin.id)) return state;
      return next(state, { ...cleared, phase: 'sending', origin: action.origin, outcome: null, endedReason: null });
    case 'SNAPSHOT_OBSERVED': {
      if (!sameOrigin(state.origin, action.origin) || !sameOrigin(action.origin, action.snapshot.origin)) return state;
      if (isTerminal(action.snapshot.status)) return state; // Settlement arrives only via REQUEST_SETTLED.
      const stopRequested = state.stopRequested || action.snapshot.cancellationRequested === true;
      const phase: Product05Phase = state.phase === 'stop_unconfirmed' && !action.snapshot.cancellationRequested
        ? 'stop_unconfirmed' : stopRequested ? 'stopping' : action.snapshot.phase === 'waiting' ? 'waiting' : 'working';
      const waitingReason = phase === 'waiting' ? action.snapshot.waitingReason : undefined;
      if (state.accepted && !state.connectionLost && state.phase === phase && state.stopRequested === stopRequested
        && state.waitingReason === waitingReason) return state;
      return next(state, { accepted: true, connectionLost: false, phase, stopRequested, waitingReason });
    }
    case 'STOP_REQUESTED':
      if (!sameOrigin(state.origin, action.origin) || !canStopRaw(state)) return state;
      return next(state, { phase: 'stopping', stopRequested: true, cancelAcknowledged: false });
    case 'CANCEL_ACKNOWLEDGED':
      if (!sameOrigin(state.origin, action.origin) || state.phase !== 'stopping' || state.cancelAcknowledged) return state;
      return next(state, { cancelAcknowledged: true });
    case 'CANCEL_FAILED':
      if (!sameOrigin(state.origin, action.origin) || state.phase !== 'stopping') return state;
      return next(state, { phase: 'stop_unconfirmed', cancelAcknowledged: false });
    case 'CONNECTION_LOST':
      if (!sameOrigin(state.origin, action.origin) || state.connectionLost) return state;
      return next(state, { connectionLost: true });
    case 'REQUEST_SETTLED': {
      const { snapshot } = action;
      if (!sameOrigin(state.origin, action.origin) || !sameOrigin(action.origin, snapshot.origin)
        || state.settled.includes(action.origin.id) || !isTerminal(snapshot.status)) return state;
      const reason = completionFromSnapshot(snapshot);
      const outcome: Product05Outcome = Object.freeze({
        requestId: action.origin.id, access: action.origin.access, conversationId: action.origin.conversationId,
        status: snapshot.status as Product05Outcome['status'], historical: action.historical === true,
        ...(reason === 'unknown' ? {} : { completionReason: reason }),
        ...(snapshot.assistant?.id ? { assistantId: snapshot.assistant.id } : {}),
        ...(snapshot.assistant?.id && isEndedEarly(snapshot.result?.endedEarly) ? { endedEarly: snapshot.result!.endedEarly } : {}),
      });
      return next(state, { ...cleared, outcome, endedReason: null, settled: remember(state.settled, action.origin.id) });
    }
    case 'REQUEST_ENDED': {
      if (!sameOrigin(state.origin, action.origin) || state.settled.includes(action.origin.id)) return state;
      const outcome: Product05Outcome = Object.freeze({ requestId: action.origin.id, access: action.origin.access,
        conversationId: action.origin.conversationId, status: 'not_started', historical: false });
      return next(state, { ...cleared, outcome, settled: remember(state.settled, action.origin.id), endedReason: action.reason });
    }
  }
}

function canStopRaw(state: Product05ChatState): boolean {
  return Boolean(state.origin && state.accepted && STOPPABLE_MODES.includes(state.origin.mode)
    && (state.phase === 'working' || state.phase === 'waiting' || state.phase === 'stop_unconfirmed'));
}
function inScope(origin: { access: string; conversationId: string } | null | undefined, scope: Product05Scope): boolean {
  return Boolean(origin && origin.access === scope.access && origin.conversationId === scope.conversationId);
}

/** New sends are blocked while any request is owned (not only the visible one). */
export function canSend(state: Product05ChatState): boolean { return state.origin === null; }

/** Stop for the visible conversation. Independent of scroll position. */
export function canStop(state: Product05ChatState, scope: Product05Scope): boolean {
  return canStopRaw(state) && inScope(state.origin, scope);
}
/** Stop control stays present (disabled) while stopping, so the control does not vanish under the pointer. */
export function stopVisible(state: Product05ChatState, scope: Product05Scope): boolean {
  return Boolean(state.origin && state.accepted && inScope(state.origin, scope) && STOPPABLE_MODES.includes(state.origin.mode));
}

export type Product05ComposerStatus = Readonly<{ kind: Product05Phase | 'reconnecting' | 'outcome'; text: string; tone: 'neutral' | 'warning' }>;

export function composerStatus(state: Product05ChatState, scope: Product05Scope): Product05ComposerStatus | null {
  if (state.origin) {
    if (!inScope(state.origin, scope)) return null;
    switch (state.phase) {
      case 'sending': return { kind: 'sending', text: PRODUCT05_COPY.sending, tone: 'neutral' };
      case 'stopping': return { kind: 'stopping', tone: state.connectionLost ? 'warning' : 'neutral', text: state.connectionLost
        ? PRODUCT05_COPY.stoppingReconnecting : state.cancelAcknowledged ? PRODUCT05_COPY.stoppingAcknowledged : PRODUCT05_COPY.stopping };
      case 'stop_unconfirmed': return { kind: 'stop_unconfirmed', text: PRODUCT05_COPY.stopUnconfirmed, tone: 'warning' };
      case 'waiting': return state.connectionLost
        ? { kind: 'reconnecting', text: PRODUCT05_COPY.reconnecting, tone: 'warning' }
        : { kind: 'waiting', text: state.waitingReason === 'memory' ? PRODUCT05_COPY.waitingForRoom : PRODUCT05_COPY.waitingForModel, tone: 'neutral' };
      case 'working': return state.connectionLost
        ? { kind: 'reconnecting', text: PRODUCT05_COPY.reconnecting, tone: 'warning' }
        : { kind: 'working', text: PRODUCT05_COPY.working, tone: 'neutral' };
      default: return null;
    }
  }
  const outcome = state.outcome;
  if (!outcome || outcome.historical || !inScope(outcome, scope)) return null;
  const text = outcomeText(state);
  return text ? { kind: 'outcome', text, tone: outcome.status === 'cancelled' ? 'neutral' : 'warning' } : null;
}

function outcomeText(state: Product05ChatState): string | null {
  const outcome = state.outcome!;
  // server-fix-1120 (b): a kept reply's own line (endedEarlyLine, under the message) says what happened; the composer's
  // "No reply was saved" / "The reply failed" would contradict the saved text.
  if (outcome.endedEarly) return null;
  switch (outcome.status) {
    case 'completed': return null; // Shortened is a per-message notice, not a composer status.
    case 'cancelled': return PRODUCT05_COPY.stopped;
    case 'interrupted': return PRODUCT05_COPY.interrupted;
    case 'failed': return PRODUCT05_COPY.failed;
    case 'save_failed': return PRODUCT05_COPY.saveFailed;
    case 'not_started': {
      const reason = state.endedReason;
      return reason === 'not_saved' ? PRODUCT05_COPY.notSaved : reason === 'session_ended' ? PRODUCT05_COPY.sessionEnded
        : reason === 'refused' ? PRODUCT05_COPY.refused : PRODUCT05_COPY.notAdmitted;
    }
  }
}

/** Completion for a rendered assistant message. Unknown unless this page settled it. */
export function completionForMessage(state: Product05ChatState, messageId: string): Product05Completion {
  const outcome = state.outcome;
  if (!outcome || outcome.historical || outcome.status !== 'completed' || outcome.assistantId !== messageId) return 'unknown';
  return outcome.completionReason ?? 'unknown';
}

/** The only gate for "Reply was shortened". */
export function showShortenedNotice(state: Product05ChatState, messageId: string): boolean {
  const outcome = state.outcome;
  return Boolean(outcome && !outcome.historical && outcome.status === 'completed'
    && outcome.completionReason === 'length' && outcome.assistantId === messageId);
}

/** The transcript may follow new output only when the user has not scrolled away. */
export function shouldFollowTail(state: Product05ChatState): boolean { return state.followTail; }

/** Visible message text: canonical content only. Reasoning/thinking fields never surface. */
export function visibleText(message: { readonly content?: unknown } | null | undefined): string {
  return typeof message?.content === 'string' ? message.content : '';
}

/** server-fix-1120 (b): the line under a reply that ended early and kept its typed part. The phone page's approved lines
 *  (personal/main.ts endedEarlyLine), reused verbatim; no new copy. Anything else: no line. */
export function endedEarlyLine(message: { role?: unknown; endedEarly?: unknown } | null | undefined): string | null {
  if (message?.role !== 'assistant' || !isEndedEarly(message.endedEarly)) return null;
  switch (message.endedEarly) {
    case 'stopped': return PRODUCT05_COPY.replyStopped;
    case 'timed-out': return PRODUCT05_COPY.replyTimedOutKept;
    case 'stalled': return PRODUCT05_COPY.replyStalledKept;
    case 'restarted': return PRODUCT05_COPY.replyRestartedKept;
  }
}

/** Validated canonical assistant metadata survives fresh-reader reopen. Absence stays unknown. */
export function savedCompletion(message: {role?:unknown; error?:unknown; completionReason?:unknown}): Product05Completion {
  return message.role === 'assistant' && message.error === undefined && isFinishedCompletionReason(message.completionReason) ? message.completionReason : 'unknown';
}
