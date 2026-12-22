import type { SuperTelemetry } from '../../shared/contracts/helper2Rb3';

export const SYSTEM_REFRESH_MS = 5_000;
export type SystemSnapshot = { data: SuperTelemetry | null; busy: boolean; error: string; now: number };
type Timer = ReturnType<typeof setTimeout>;
type Dependencies = {
  read: () => Promise<SuperTelemetry>;
  admitted: () => boolean;
  onError: (error: unknown) => void;
  now?: () => number;
  schedule?: (run: () => void, delay: number) => Timer;
  cancel?: (timer: Timer) => void;
};

/** Memory-only observation. The existing personal client owns authentication and request deadlines. */
export function createSystemMonitor(deps: Dependencies) {
  const now = deps.now ?? Date.now, schedule = deps.schedule ?? setTimeout, cancel = deps.cancel ?? clearTimeout;
  let state: SystemSnapshot = { data: null, busy: false, error: '', now: now() };
  let active = false, visible = true, pending = false, epoch = 0, timer: Timer | undefined;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<SystemSnapshot>) => { state = { ...state, ...patch, now: now() }; listeners.forEach(fn => fn()); };
  const clearTimer = () => { if (timer !== undefined) cancel(timer); timer = undefined; };
  const allowed = () => active && visible && deps.admitted();
  async function refresh() {
    if (!active || !visible || pending) return;
    clearTimer();
    if (!deps.admitted()) { publish({ data: null, busy: false, error: '' }); return; }
    const at = epoch;
    pending = true;
    publish({ busy: true, error: '' });
    try {
      const data = await deps.read();
      if (at === epoch && allowed()) publish({ data, error: '' });
    } catch (error) {
      if (at === epoch && allowed()) {
        publish({ data: null, error: error instanceof Error ? error.message : 'Server status could not be checked.' });
        deps.onError(error);
      }
    } finally {
      pending = false;
      if (at === epoch && active) {
        if (!deps.admitted()) publish({ data: null, busy: false, error: '' });
        else publish({ busy: false });
      }
      if (allowed()) timer = schedule(() => { timer = undefined; void refresh(); }, SYSTEM_REFRESH_MS);
    }
  }
  return {
    snapshot: () => state,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    start() { if (active) return; active = true; void refresh(); },
    refresh,
    visibility(value: boolean) {
      if (visible === value) return;
      visible = value; epoch++; clearTimer();
      // Hide the old snapshot while suspended; the next foreground observation must be fresh.
      publish({ data: null, busy: false, error: '' });
      if (value) void refresh();
    },
    stop() { active = false; epoch++; clearTimer(); publish({ data: null, busy: false, error: '' }); },
  };
}
