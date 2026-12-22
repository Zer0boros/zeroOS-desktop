/**
 * B8 (L7) needs-you and steer.
 *
 * Owns: Needs-you reason/options shapes, plain-rule steer|queue prediction,
 * pending delivery records (flip/cancel until delivery), prediction/flip logs
 * (via caller-supplied audit), and the ARE step-boundary consume contract.
 *
 * Does NOT own: the build-loop call site (ARE wires `onStepBoundary`), pause
 * cards / prediction chip UI (Mac/Screens), or a second task machine.
 *
 * Cite CC:110 (`conversationController.canSend`) — Send must never be blocked
 * while a Build is busy; mid-task text becomes a pending delivery here.
 */
import { randomUUID } from 'node:crypto';

export const NEEDS_YOU_REASON_CODES = [
  'three_strike',
  'unclear',
  'owner_pause',
  'steer_now',
  'repeated_refusal',
  'invalid_streak',
] as const;
export type NeedsYouReasonCode = (typeof NEEDS_YOU_REASON_CODES)[number];

export type NeedsYouOption = { id: string; label: string };

/** Durable Needs-you card on a paused Build task. Releases model admission. */
export type NeedsYouState = {
  version: 1;
  reasonCode: NeedsYouReasonCode;
  /** Owner-facing one-line reason (DG/WDE copy may replace later). */
  reason: string;
  options: NeedsYouOption[];
  pausedAt: number;
  /** Status the task held when the pause was requested (observation only). */
  previousStatus: string;
};

export type SteerPrediction = 'steer' | 'queue';
export type SteerDeliveryMode = 'steer' | 'queue' | 'steer_now';

/** Pending mid-task message, changeable until delivery. */
export type PendingDelivery = {
  version: 1;
  id: string;
  text: string;
  /** Current effective mode (after any Owner flip). */
  mode: SteerDeliveryMode;
  /** First plain-rule prediction before any flip. */
  predicted: SteerPrediction;
  predictionBasis: string;
  flipped: boolean;
  createdAt: number;
  /** null until ARE (or steer-now path) consumes it. */
  deliveredAt: number | null;
  /** Engine-written timeline line, set at delivery. */
  engineLine: string | null;
};

export type StepBoundaryAction =
  | { action: 'continue' }
  | { action: 'pause'; reasonCode: NeedsYouReasonCode; reason: string }
  | {
      action: 'deliver';
      delivery: PendingDelivery;
      /** Injected user+engine lines for the next model turn / timeline. */
      userText: string;
      engineLine: string;
    };

const CORRECTION =
  /\b(fix|change|instead|wrong|correct|actually|no,|don't|dont|stop|undo|revert|not that|replace|rename|use\b.+\binstead)\b/i;
const QUEUE_CUE =
  /\b(also|next|afterwards|after that|when you're done|when you are done|separately|another project|new project|once (this|that) (is )?done|after this)\b/i;
const NAME_HINT = /\b[A-Z][a-zA-Z0-9_-]{2,}\b/;

const THREE_STRIKE_OPTIONS: NeedsYouOption[] = [
  { id: 'try_another', label: 'Try another approach' },
  { id: 'give_hint', label: 'Give a hint' },
  { id: 'stop', label: 'Stop' },
];
const UNCLEAR_OPTIONS: NeedsYouOption[] = [
  { id: 'choice_a', label: 'Option A' },
  { id: 'choice_b', label: 'Option B' },
  { id: 'you_decide', label: 'You decide' },
];
const OWNER_PAUSE_OPTIONS: NeedsYouOption[] = [
  { id: 'continue', label: 'Continue' },
  { id: 'give_hint', label: 'Give a hint' },
  { id: 'stop', label: 'Stop' },
];

export function defaultOptionsFor(reasonCode: NeedsYouReasonCode): NeedsYouOption[] {
  if (reasonCode === 'three_strike' || reasonCode === 'repeated_refusal' || reasonCode === 'invalid_streak') {
    return THREE_STRIKE_OPTIONS.map(o => ({ ...o }));
  }
  if (reasonCode === 'unclear') return UNCLEAR_OPTIONS.map(o => ({ ...o }));
  return OWNER_PAUSE_OPTIONS.map(o => ({ ...o }));
}

export function defaultReasonFor(reasonCode: NeedsYouReasonCode): string {
  switch (reasonCode) {
    case 'three_strike':
      return 'The same step failed three times. Choose how to continue.';
    case 'repeated_refusal':
      return 'The same refused action was repeated. Choose how to continue.';
    case 'invalid_streak':
      return 'Too many invalid actions in a row. Choose how to continue.';
    case 'unclear':
      return 'Unclear what to build. Pick a direction or let the engine decide.';
    case 'steer_now':
      return 'Steer now cancelled the current step. Review the new direction.';
    case 'owner_pause':
    default:
      return 'Paused — Needs you.';
  }
}

/**
 * Plain-rule prediction (Fable follow-up 12 / B8):
 * - correction words or names from this task → steer
 * - "also / next / when you're done" or another project → queue
 * - no cue → steer (default)
 */
export function predictSteerOrQueue(
  text: string,
  context: { taskPrompt?: string; projectName?: string; knownNames?: string[] } = {},
): { prediction: SteerPrediction; basis: string } {
  const body = text.trim();
  if (!body) return { prediction: 'steer', basis: 'empty→steer-default' };
  if (QUEUE_CUE.test(body)) return { prediction: 'queue', basis: 'queue-cue' };
  if (/\banother project\b|\bnew project\b/i.test(body)) return { prediction: 'queue', basis: 'other-project' };
  if (CORRECTION.test(body)) return { prediction: 'steer', basis: 'correction-words' };
  const collect = (s?: string) => (s ? [...s.matchAll(new RegExp(NAME_HINT.source, 'g'))].map(m => m[0]) : []);
  const names = new Set(
    [...(context.knownNames ?? []), ...collect(context.taskPrompt), ...collect(context.projectName)].map(s => s.toLowerCase()),
  );
  for (const m of body.matchAll(new RegExp(NAME_HINT.source, 'g'))) {
    if (names.has(m[0].toLowerCase())) return { prediction: 'steer', basis: 'task-name' };
  }
  return { prediction: 'steer', basis: 'no-cue→steer-default' };
}

export function engineLineFor(mode: SteerDeliveryMode, text: string): string {
  const clipped = [...text].slice(0, 200).join('');
  if (mode === 'queue') return `Queued for after this task: ${clipped}`;
  if (mode === 'steer_now') return `Steer now — current step cancelled. New direction: ${clipped}`;
  return `Steers at next step: ${clipped}`;
}

export function buildNeedsYouState(input: {
  reasonCode: NeedsYouReasonCode;
  reason?: string;
  options?: NeedsYouOption[];
  previousStatus: string;
  pausedAt?: number;
}): NeedsYouState {
  const reasonCode = input.reasonCode;
  if (!NEEDS_YOU_REASON_CODES.includes(reasonCode)) throw new Error('Needs-you reason code is invalid.');
  const options = (input.options?.length ? input.options : defaultOptionsFor(reasonCode)).map(o => {
    if (typeof o.id !== 'string' || !o.id || o.id.length > 64 || typeof o.label !== 'string' || !o.label || o.label.length > 120) {
      throw new Error('Needs-you option is invalid.');
    }
    return { id: o.id, label: o.label };
  });
  if (options.length < 1 || options.length > 5) throw new Error('Needs-you options must be 1–5.');
  const reason = (input.reason ?? defaultReasonFor(reasonCode)).trim();
  if (!reason || reason.length > 400) throw new Error('Needs-you reason is invalid.');
  return {
    version: 1,
    reasonCode,
    reason,
    options,
    pausedAt: input.pausedAt ?? Date.now(),
    previousStatus: String(input.previousStatus || 'generating').slice(0, 40),
  };
}

export function parseNeedsYouState(value: unknown): NeedsYouState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Needs-you state is invalid.');
  const v = value as Record<string, unknown>;
  const keys = ['version', 'reasonCode', 'reason', 'options', 'pausedAt', 'previousStatus'];
  if (Object.keys(v).some(k => !keys.includes(k)) || keys.some(k => !Object.hasOwn(v, k))) throw new Error('Needs-you state keys are invalid.');
  if (v.version !== 1 || typeof v.reasonCode !== 'string' || !NEEDS_YOU_REASON_CODES.includes(v.reasonCode as NeedsYouReasonCode)) {
    throw new Error('Needs-you reason code is invalid.');
  }
  if (typeof v.reason !== 'string' || !v.reason || v.reason.length > 400) throw new Error('Needs-you reason is invalid.');
  if (!Array.isArray(v.options) || v.options.length < 1 || v.options.length > 5) throw new Error('Needs-you options are invalid.');
  const options = v.options.map(o => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('Needs-you option is invalid.');
    const row = o as Record<string, unknown>;
    if (typeof row.id !== 'string' || !row.id || row.id.length > 64 || typeof row.label !== 'string' || !row.label || row.label.length > 120) {
      throw new Error('Needs-you option is invalid.');
    }
    return { id: row.id, label: row.label };
  });
  if (!Number.isSafeInteger(v.pausedAt) || (v.pausedAt as number) < 0) throw new Error('Needs-you pausedAt is invalid.');
  if (typeof v.previousStatus !== 'string' || !v.previousStatus || v.previousStatus.length > 40) throw new Error('Needs-you previousStatus is invalid.');
  return {
    version: 1,
    reasonCode: v.reasonCode as NeedsYouReasonCode,
    reason: v.reason,
    options,
    pausedAt: v.pausedAt as number,
    previousStatus: v.previousStatus,
  };
}

export function createPendingDelivery(
  text: string,
  context: { taskPrompt?: string; projectName?: string; knownNames?: string[] } = {},
  forceMode?: SteerDeliveryMode,
): PendingDelivery {
  const body = text.trim();
  if (body.length < 1 || body.length > 8000) throw new Error('Steer text must be 1–8000 characters.');
  const { prediction, basis } = predictSteerOrQueue(body, context);
  const mode: SteerDeliveryMode = forceMode ?? prediction;
  return {
    version: 1,
    id: `steer_${randomUUID()}`,
    text: body,
    mode,
    predicted: prediction,
    predictionBasis: basis,
    flipped: false,
    createdAt: Date.now(),
    deliveredAt: null,
    engineLine: null,
  };
}

export function parsePendingDelivery(value: unknown): PendingDelivery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Pending delivery is invalid.');
  const v = value as Record<string, unknown>;
  const keys = ['version', 'id', 'text', 'mode', 'predicted', 'predictionBasis', 'flipped', 'createdAt', 'deliveredAt', 'engineLine'];
  if (Object.keys(v).some(k => !keys.includes(k)) || keys.some(k => !Object.hasOwn(v, k))) throw new Error('Pending delivery keys are invalid.');
  if (v.version !== 1 || typeof v.id !== 'string' || !/^steer_[a-f0-9-]{36}$/.test(v.id)) throw new Error('Pending delivery id is invalid.');
  if (typeof v.text !== 'string' || v.text.length < 1 || v.text.length > 8000) throw new Error('Pending delivery text is invalid.');
  if (v.mode !== 'steer' && v.mode !== 'queue' && v.mode !== 'steer_now') throw new Error('Pending delivery mode is invalid.');
  if (v.predicted !== 'steer' && v.predicted !== 'queue') throw new Error('Pending delivery prediction is invalid.');
  if (typeof v.predictionBasis !== 'string' || !v.predictionBasis || v.predictionBasis.length > 80) throw new Error('Pending delivery basis is invalid.');
  if (typeof v.flipped !== 'boolean') throw new Error('Pending delivery flipped is invalid.');
  if (!Number.isSafeInteger(v.createdAt) || (v.createdAt as number) < 0) throw new Error('Pending delivery createdAt is invalid.');
  if (!(v.deliveredAt === null || (Number.isSafeInteger(v.deliveredAt) && (v.deliveredAt as number) >= 0))) throw new Error('Pending delivery deliveredAt is invalid.');
  if (!(v.engineLine === null || (typeof v.engineLine === 'string' && v.engineLine.length <= 400))) throw new Error('Pending delivery engineLine is invalid.');
  return v as unknown as PendingDelivery;
}

/** Flip steer↔queue until delivery. steer_now is sticky until cancel. */
export function flipPendingDelivery(pending: PendingDelivery): PendingDelivery {
  if (pending.deliveredAt !== null) throw new Error('Delivered steer cannot be flipped.');
  if (pending.mode === 'steer_now') throw new Error('Steer-now pending cannot be flipped; Cancel or wait for delivery.');
  const mode: SteerDeliveryMode = pending.mode === 'steer' ? 'queue' : 'steer';
  return { ...pending, mode, flipped: true };
}

export function markDelivered(pending: PendingDelivery, at = Date.now()): PendingDelivery {
  if (pending.deliveredAt !== null) return pending;
  const engineLine = engineLineFor(pending.mode, pending.text);
  return { ...pending, deliveredAt: at, engineLine };
}

/**
 * ARE step-boundary contract.
 *
 * Call at the start of each build-loop turn (before the next model generation),
 * after a confirmed/refused step has been journaled. BE owns the pending record;
 * ARE owns *when* this runs inside `codingBuild.ts`.
 *
 * Return values:
 * - continue — no pending, keep looping
 * - deliver  — inject userText + engineLine into the turn / timeline, clear pending
 * - pause    — reserved (Needs-you entered outside the loop via pause API)
 *
 * Queue-mode pending is NOT delivered at the step boundary; it waits until the
 * current task settles (ARE/BE follow-up: hand to successor / post-task queue).
 */
export function stepBoundaryActionFromPending(pending: PendingDelivery | null | undefined): StepBoundaryAction {
  if (!pending || pending.deliveredAt !== null) return { action: 'continue' };
  if (pending.mode === 'queue') return { action: 'continue' };
  const delivered = markDelivered(pending);
  return {
    action: 'deliver',
    delivery: delivered,
    userText: delivered.text,
    engineLine: delivered.engineLine!,
  };
}

/** Observation projection for Mac/Screens (chip + Needs-you card). */
export type NeedsYouView = {
  reasonCode: NeedsYouReasonCode;
  reason: string;
  options: NeedsYouOption[];
  pausedAt: number;
};
export type PendingDeliveryView = {
  id: string;
  text: string;
  mode: SteerDeliveryMode;
  predicted: SteerPrediction;
  predictionBasis: string;
  flipped: boolean;
  createdAt: number;
  /** Chip copy hint before send/delivery. */
  chip: 'Steers at next step' | 'Runs after this task' | 'Steer now';
  changeable: boolean;
};

export function needsYouView(state: NeedsYouState | undefined): NeedsYouView | undefined {
  if (!state) return undefined;
  return { reasonCode: state.reasonCode, reason: state.reason, options: state.options.map(o => ({ ...o })), pausedAt: state.pausedAt };
}

export function pendingDeliveryView(pending: PendingDelivery | undefined): PendingDeliveryView | undefined {
  if (!pending || pending.deliveredAt !== null) return undefined;
  const chip =
    pending.mode === 'queue' ? 'Runs after this task' : pending.mode === 'steer_now' ? 'Steer now' : 'Steers at next step';
  return {
    id: pending.id,
    text: pending.text,
    mode: pending.mode,
    predicted: pending.predicted,
    predictionBasis: pending.predictionBasis,
    flipped: pending.flipped,
    createdAt: pending.createdAt,
    chip,
    changeable: pending.mode !== 'steer_now',
  };
}
