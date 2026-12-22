/** smooth-stream-1 (Owner t2378u/t2379u, t2384u): the request entry's live preview throttle (chatRequests.ts).
 *  Leading edge at once, then at most one trailing update per PREVIEW_INTERVAL_MS (was a private 250 ms). Coalescing
 *  only: `deliver` reads the latest accepted text itself, so a fast stream never queues or waits beyond one window,
 *  and nothing sleeps. `deliver` returns false when it refused (the entry is no longer running); a refusal does not
 *  start a window. Same semantics as the 250 ms code it replaces, apart from the interval. Observation only. */
export const PREVIEW_INTERVAL_MS = 50;
export type PreviewClock = { now: () => number; set: (fn: () => void, ms: number) => unknown; clear: (id: unknown) => void };
const realClock: PreviewClock = { now: () => performance.now(), set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id as ReturnType<typeof setTimeout>) };
export function createPreviewThrottle(deliver: () => boolean, clock: PreviewClock = realClock, interval = PREVIEW_INTERVAL_MS) {
  let timer: unknown;
  let lastAt = -Infinity;
  const fire = () => { timer = undefined; if (deliver()) lastAt = clock.now(); };
  return {
    push() {
      const delay = interval - (clock.now() - lastAt);
      if (delay <= 0) fire();
      else if (timer === undefined) timer = clock.set(fire, delay);
    },
    cancel() { if (timer !== undefined) clock.clear(timer); timer = undefined; },
  };
}
