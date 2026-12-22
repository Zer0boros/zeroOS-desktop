/**
 * B18 return-context helpers (Screens half).
 *
 * Ready-since: show only when the observation already has ready timing
 * (readyAt / readySinceAt / returnContext.readyAt, else task.updatedAt when
 * status is review_ready|approved). Relative English only — Design ACCEPT.
 *
 * Away banner: prefer observation returnContext.away; else client session-gap:
 *  - document was hidden ≥60s (injected hiddenMs), OR
 *  - age at first paint ≥5 min AND no prior focus for this task id in sessionStorage.
 *
 * No Apply/Approve gates. BE owns AG refusal surface — do not reimplement.
 */
import {RETURN_CONTEXT_COPY as C} from './returnContextCopy';

export const RETURN_AWAY_HIDDEN_MS = 60_000;
export const RETURN_AWAY_STALE_MS = 5 * 60_000;
const FOCUS_PREFIX = 'zer0.returnContext.focused:';

/** Observation fields Screens may read for ready timing / away (optional until BE lands). */
export type ReturnContextObservation = {
  id: string;
  status: string;
  updatedAt: number;
  readyAt?: number;
  readySinceAt?: number;
  returnContext?: {away?: boolean; readyAt?: number};
};

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export type ReturnContextView = {
  readySince: string | null;
  away: string | null;
  error: string | null;
};

export type BuildReturnContextInput = {
  task: ReturnContextObservation;
  now?: number;
  /** Injected: how long visibility was hidden overlapping ready transition. */
  hiddenMs?: number;
  /** When true, skip away banner (e.g. inbox row detail). */
  suppressAway?: boolean;
  storage?: StorageLike | null;
};

function isFiniteTs(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/** Ready statuses that may show return-context (Ready surfaces). */
export function isReadySurfaceStatus(status: string): boolean {
  return status === 'review_ready' || status === 'approved';
}

/**
 * Resolve ready timestamp from observation only.
 * Prefer explicit ready fields; else updatedAt on Ready surfaces.
 * Returns null when observation has no ready timing → UI shows nothing.
 */
export function resolveReadyAt(task: ReturnContextObservation): number | null {
  if (isFiniteTs(task.readySinceAt)) return task.readySinceAt;
  if (isFiniteTs(task.readyAt)) return task.readyAt;
  if (isFiniteTs(task.returnContext?.readyAt)) return task.returnContext!.readyAt!;
  if (isReadySurfaceStatus(task.status) && isFiniteTs(task.updatedAt)) return task.updatedAt;
  return null;
}

/** Plain-English relative for Design ACCEPT (never "just now"). */
export function formatReadyRelative(readyAt: number, now: number): string {
  const delta = Math.max(0, now - readyAt);
  if (delta < 60_000) return C.relatives.moment;
  if (delta < 3_600_000) {
    const n = Math.max(1, Math.floor(delta / 60_000));
    return C.relatives.min(n);
  }
  if (delta < 86_400_000) {
    const n = Math.max(1, Math.floor(delta / 3_600_000));
    return C.relatives.hours(n);
  }
  const n = Math.max(1, Math.floor(delta / 86_400_000));
  return C.relatives.days(n);
}

export function focusStorageKey(taskId: string): string {
  return `${FOCUS_PREFIX}${taskId}`;
}

export function hasPriorFocus(taskId: string, storage: StorageLike | null | undefined): boolean {
  if (!storage) return false;
  try {
    return !!storage.getItem(focusStorageKey(taskId));
  } catch {
    return false;
  }
}

/** Mark task focused in this session (after first paint of Ready surface). */
export function noteTaskFocused(taskId: string, storage: StorageLike | null | undefined, now = Date.now()): void {
  if (!storage) return;
  try {
    storage.setItem(focusStorageKey(taskId), String(now));
  } catch {
    /* private mode / quota — ignore */
  }
}

/**
 * Session-gap / observation away signal.
 * Documented in NOTES: prefer returnContext.away; else hidden≥60s; else stale≥5min without prior focus.
 */
export function shouldShowAwayBanner(opts: {
  taskId: string;
  readyAt: number;
  now?: number;
  returnAway?: boolean;
  hiddenMs?: number;
  storage?: StorageLike | null;
}): boolean {
  if (opts.returnAway === true) return true;
  if ((opts.hiddenMs ?? 0) >= RETURN_AWAY_HIDDEN_MS) return true;
  const now = opts.now ?? Date.now();
  const age = now - opts.readyAt;
  // Stale-without-focus needs session storage so we can record focus after first paint.
  if (opts.storage && age >= RETURN_AWAY_STALE_MS && !hasPriorFocus(opts.taskId, opts.storage)) return true;
  return false;
}


/** Read optional ready-timing fields if BE/observation already attached them (no shared type change). */
export function observationFromTask(task: {
  id: string;
  status: string;
  updatedAt: number;
  readyAt?: number;
  readySinceAt?: number;
  returnContext?: {away?: boolean; readyAt?: number};
}): ReturnContextObservation {
  const out: ReturnContextObservation = {id: task.id, status: task.status, updatedAt: task.updatedAt};
  if (isFiniteTs(task.readySinceAt)) out.readySinceAt = task.readySinceAt;
  if (isFiniteTs(task.readyAt)) out.readyAt = task.readyAt;
  if (task.returnContext && typeof task.returnContext === 'object') out.returnContext = task.returnContext;
  return out;
}

/** Build copy lines for EndingCard / Ready inbox detail. Never throws outward. */
export function buildReturnContextView(input: BuildReturnContextInput): ReturnContextView {
  try {
    const now = input.now ?? Date.now();
    const readyAt = resolveReadyAt(input.task);
    if (readyAt == null) return {readySince: null, away: null, error: null};
    const readySince = C.readySince(formatReadyRelative(readyAt, now));
    if (input.suppressAway) return {readySince, away: null, error: null};
    const away = shouldShowAwayBanner({
      taskId: input.task.id,
      readyAt,
      now,
      returnAway: input.task.returnContext?.away,
      hiddenMs: input.hiddenMs,
      storage: input.storage,
    })
      ? C.away
      : null;
    return {readySince, away, error: null};
  } catch {
    return {readySince: null, away: null, error: C.error};
  }
}

/** Memory storage for unit tests (sessionStorage-shaped). */
export function memoryStorage(seed?: Record<string, string>): StorageLike {
  const map = new Map<string, string>(Object.entries(seed ?? {}));
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
  };
}
