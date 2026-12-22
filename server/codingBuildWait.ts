/**
 * B2: opt-in long-poll for the existing versioned GET /coding/build/task.
 * No new events endpoint and no new state: a waiter re-runs the same read and
 * returns as soon as its revision differs from the client's, or the bounded wait
 * ends (then the ordinary `unchanged` page is returned). Waiters hold no store,
 * lock or authority; they own one timer each, released on every exit path.
 */
export const BUILD_TASK_WAIT_MAX_MS = 10_000;
/** Safety re-read when no write notification arrives (live fields, grants, other writers). */
export const BUILD_TASK_WAIT_RECHECK_MS = 1_000;
export const BUILD_TASK_WAITERS_PER_SESSION = 4;
export const BUILD_TASK_WAITERS_TOTAL = 32;

type Waiter = {key: string; wake: () => void};
const waiters = new Set<Waiter>();

/** Any Coding store publication or operation change. Never throws, never awaits. */
export function notifyBuildObservation(): void {
  for (const waiter of [...waiters]) { try { waiter.wake(); } catch { /* a waiter never fails its notifier */ } }
}

/** Inspection for tests and diagnostics only. */
export function buildTaskWaiterCount(key?: string): number {
  let n = 0; for (const w of waiters) if (key === undefined || w.key === key) n++; return n;
}

/** `wait` query value: absent means no wait. Digits only; clamped to the server bound. */
export function parseBuildTaskWait(raw: string | null): number {
  if (raw === null || raw === '') return 0;
  if (!/^\d{1,9}$/.test(raw)) throw new Error('Invalid Build observation wait.');
  return Math.min(Number(raw), BUILD_TASK_WAIT_MAX_MS);
}

type Page = {unchanged: boolean};
export type BuildTaskWaitOutcome<T> = {kind: 'page'; page: T; waited: boolean} | {kind: 'aborted'};

/**
 * Reads once; when the page is `unchanged` and a wait was asked for, waits for a
 * change, the clamp, or the signal. Over-cap requests register no waiter: they sleep
 * one recheck interval and re-read once (same page shape). Read errors propagate unchanged.
 */
export async function waitForBuildTaskPage<T extends Page>(options: {
  read: () => Promise<T>; waitMs: number; key: string; signal: AbortSignal;
  check?: () => void; now?: () => number; recheckMs?: number;
}): Promise<BuildTaskWaitOutcome<T>> {
  const {read, key, signal} = options, now = options.now ?? Date.now;
  let page = await read();
  const waitMs = Math.max(0, Math.min(options.waitMs, BUILD_TASK_WAIT_MAX_MS));
  if (!page.unchanged || waitMs === 0 || signal.aborted) return signal.aborted ? {kind: 'aborted'} : {kind: 'page', page, waited: false};
  const recheckMs = Math.max(10, options.recheckMs ?? BUILD_TASK_WAIT_RECHECK_MS);
  // CR MED-1 (51884ea): over the cap, no waiter is registered, but the request still paces the client:
  // one bounded sleep (the safety-recheck interval), then one re-read. A client re-issuing at once polls at most ~1/s.
  if (buildTaskWaiterCount(key) >= BUILD_TASK_WAITERS_PER_SESSION || waiters.size >= BUILD_TASK_WAITERS_TOTAL) {
    let timer: ReturnType<typeof setTimeout> | undefined, onAbort: (() => void) | undefined;
    try {
      await new Promise<void>(resolve => { onAbort = resolve; signal.addEventListener('abort', onAbort, {once: true}); timer = setTimeout(resolve, Math.min(waitMs, recheckMs)); });
    } finally { clearTimeout(timer); if (onAbort) signal.removeEventListener('abort', onAbort); }
    if (signal.aborted) return {kind: 'aborted'};
    options.check?.();
    page = await read();
    return signal.aborted ? {kind: 'aborted'} : {kind: 'page', page, waited: true};
  }
  const deadline = now() + waitMs;
  let wakeUp: (() => void) | null = null, pending = false;
  const waiter: Waiter = {key, wake: () => { pending = true; const w = wakeUp; wakeUp = null; w?.(); }};
  const onAbort = () => waiter.wake();
  waiters.add(waiter); signal.addEventListener('abort', onAbort, {once: true});
  try {
    for (;;) {
      const left = deadline - now();
      if (left <= 0) return {kind: 'page', page, waited: true};
      if (!pending) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await new Promise<void>(resolve => { wakeUp = resolve; timer = setTimeout(() => { wakeUp = null; resolve(); }, Math.min(left, recheckMs)); });
        clearTimeout(timer); wakeUp = null;
      }
      pending = false;
      if (signal.aborted) return {kind: 'aborted'};
      options.check?.();
      page = await read();
      if (signal.aborted) return {kind: 'aborted'};
      if (!page.unchanged) return {kind: 'page', page, waited: true};
    }
  } finally {
    waiters.delete(waiter); signal.removeEventListener('abort', onAbort); wakeUp = null;
  }
}
