import { ProductClient, ProductClientError } from '../api/productClient';
import type { ActivityEvent } from '../api/productTypes';
import type { NavigationController } from './presentation';
export interface ActivityState { executionId: string | null; items: ActivityEvent[]; cursor: string | null; loading: boolean; stale: boolean; error: string | null; hasMore: boolean }
type Timer = ReturnType<typeof setTimeout>;
export interface PollClock { set: (callback: () => void, ms: number) => Timer; clear: (timer: Timer) => void }
const clock: PollClock = { set: (callback, ms) => setTimeout(callback, ms), clear: timer => clearTimeout(timer) };
const empty = (executionId: string | null): ActivityState => ({ executionId, items: [], cursor: null, loading: false, stale: false, error: null, hasMore: false });
const binding = (cursor: string | null) => cursor?.slice(0, cursor.lastIndexOf(':')) ?? null;
/** Optional v1 projection only; settlement and unrecognized fields cannot imply success. */
export function recordedReadOutcome(row: ActivityEvent): ActivityEvent['readOutcome'] {
  const value = row.readOutcome;
  return row.kind === 'read' && row.event === 'COMPLETED' && !!value && typeof value === 'object' && Object.keys(value).length === 2 && value.version === 1 && ['ok', 'denied', 'cancelled', 'stale', 'unknown'].includes(value.outcome) ? { version: 1, outcome: value.outcome } : undefined;
}
/** Bounded P4 observation folding. Cancelling this owner only cancels GETs. */
export class ActivityController {
  private state = empty(null);
  private listeners = new Set<() => void>();
  private version = 0;
  private request: AbortController | null = null;
  private timer: Timer | null = null;
  private lifecycleTimer: Timer | null = null;
  private lifecycleRequest: AbortController | null = null;
  private unsubscribe: (() => void) | null = null;
  private visible = true;
  private failures = 0;
  private finalObserved = false;
  private attempted = false;
  private lifecycleFailures = 0;
  constructor(private readonly navigation: NavigationController, private readonly product = new ProductClient(), private readonly timers = clock) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<ActivityState>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(listener => listener()); }
  select(executionId: string | null) {
    if (this.state.executionId === executionId) return;
    this.version++; this.request?.abort(); this.request = null;
    if (this.timer) this.timers.clear(this.timer); this.timer = null;
    this.failures = 0; this.finalObserved = false; this.attempted = false; this.state = empty(executionId); this.listeners.forEach(listener => listener());
  }
  append(executionId: string, rows: ActivityEvent[], cursor: string) {
    if (this.state.executionId !== executionId) this.select(executionId);
    if (typeof cursor !== 'string' || !Array.isArray(rows) || rows.length > 100) throw new ProductClientError('SOURCE_UNAVAILABLE');
    const replaced = this.state.cursor !== null && binding(cursor) !== binding(this.state.cursor);
    const byId = new Map((replaced ? [] : this.state.items).map(row => [row.id, row]));
    for (const input of rows) {
      if (!Number.isSafeInteger(input.order) || input.order < 1 || input.id !== `${executionId}:${input.order}` || typeof input.kind !== 'string' || typeof input.event !== 'string' || !(input.at === null || Number.isSafeInteger(input.at)) || !(input.callId === null || typeof input.callId === 'string')) throw new ProductClientError('SOURCE_UNAVAILABLE');
      const outcome = recordedReadOutcome(input);
      const row: ActivityEvent = { id: input.id, order: input.order, at: input.at, kind: input.kind, event: input.event, callId: input.callId, ...(outcome ? { readOutcome: outcome } : {}) };
      const old = byId.get(row.id); if (old && (old.order !== row.order || old.at !== row.at || old.kind !== row.kind || old.event !== row.event || old.callId !== row.callId || JSON.stringify(old.readOutcome) !== JSON.stringify(row.readOutcome))) throw new ProductClientError('SOURCE_UNAVAILABLE');
      byId.set(row.id, row);
    }
    this.update({ items: [...byId.values()].sort((a, b) => a.order - b.order), cursor, stale: false, error: null });
  }
  attach = () => {
    if (this.unsubscribe) return;
    this.unsubscribe = this.navigation.subscribe(this.observe); this.observe(); this.scheduleLifecycle();
  };
  setVisible(visible: boolean) { this.visible = visible; this.observe(); this.scheduleLifecycle(); }
  private observe = () => {
    const nav = this.navigation.getSnapshot(), changed = nav.selection.executionId !== this.state.executionId;
    this.select(nav.selection.executionId);
    if (nav.connection.status !== 'online') {
      this.version++; this.request?.abort(); this.request = null;
      if (this.timer) this.timers.clear(this.timer); this.timer = null;
      if (this.state.items.length && !this.state.stale || this.state.loading) this.update({ stale: !!this.state.items.length, loading: false });
      return;
    }
    if (!this.visible || nav.screen !== 'task') {
      this.version++; this.request?.abort(); this.request = null;
      if (this.timer) this.timers.clear(this.timer); this.timer = null;
      if (this.state.loading) this.update({ loading: false }); return;
    }
    if (this.state.executionId && (changed || !this.state.cursor && !this.attempted) && !this.state.loading) void this.refresh();
    else this.schedule();
  };
  private delay() {
    if (this.failures) return [2000, 5000, 10000][Math.min(this.failures - 1, 2)];
    const detail = this.navigation.getSnapshot().detail.value;
    return detail?.phase === 'running' ? 1000 : 3000;
  }
  private schedule() {
    if (this.timer) this.timers.clear(this.timer); this.timer = null;
    const nav = this.navigation.getSnapshot(), value = nav.detail.value;
    if (!this.unsubscribe || !this.visible || nav.screen !== 'task' || nav.connection.status !== 'online' || !this.state.executionId || this.state.loading) return;
    if (!this.state.hasMore && value?.executionId === this.state.executionId && value.phase === 'terminal' && value.publicationAcknowledged && !this.state.stale && this.state.cursor && this.finalObserved) return;
    this.timer = this.timers.set(() => { this.timer = null; void this.refresh(); }, this.delay());
  }
  async refresh() {
    const nav = this.navigation.getSnapshot(); this.select(nav.selection.executionId);
    const id = this.state.executionId; if (!id || this.state.loading || nav.connection.status !== 'online') return;
    const terminalAtStart = nav.detail.value?.executionId === id && nav.detail.value.phase === 'terminal' && nav.detail.value.publicationAcknowledged && !nav.detail.stale;
    const version = this.version, request = new AbortController(); this.request = request;
    const active = () => version === this.version && !request.signal.aborted && this.navigation.getSnapshot().selection.executionId === id;
    this.attempted = true; this.update({ loading: true, error: null });
    let cursor = this.state.cursor, more = false;
    try {
      for (let page = 0; page < 4; page++) {
        let result;
        try { result = await this.product.activity(id, cursor, request.signal); }
        catch (error) {
          if (!cursor || !(error instanceof ProductClientError) || !['INVALID_REQUEST', 'STALE_VIEW'].includes(error.code)) throw error;
          result = await this.product.activity(id, null, request.signal);
        }
        if (!active()) return;
        if (result.executionId !== id) throw new ProductClientError('SOURCE_UNAVAILABLE');
        this.append(id, result.activities, result.cursor);
        more = result.activities.length === 100 && result.cursor !== cursor; cursor = result.cursor;
        if (!more) break;
      }
      this.failures = 0; this.finalObserved = terminalAtStart && !more;
      this.update({ loading: false, hasMore: more });
      if (active() && !this.navigation.getSnapshot().detail.loading) await this.navigation.selectExecution(id);
    } catch {
      if (!active()) return;
      this.failures++; this.update({ loading: false, stale: !!this.state.items.length, error: 'Activity read unavailable. Last verified events retained; retrying with backoff.' });
      if (active() && !this.navigation.getSnapshot().detail.loading) await this.navigation.selectExecution(id);
    } finally {
      if (this.request === request) this.request = null;
      if (active()) this.schedule();
    }
  }
  private scheduleLifecycle() {
    if (this.lifecycleTimer) this.timers.clear(this.lifecycleTimer); this.lifecycleTimer = null;
    if (!this.unsubscribe || this.lifecycleRequest) return;
    const delay = this.lifecycleFailures ? [2000, 5000, 10000][Math.min(this.lifecycleFailures - 1, 2)] : this.visible ? 3000 : 10000;
    this.lifecycleTimer = this.timers.set(async () => {
      this.lifecycleTimer = null; const request = new AbortController(); this.lifecycleRequest = request;
      const ok = await this.navigation.refreshLifecycle(request.signal);
      if (request.signal.aborted) return;
      this.lifecycleFailures = ok ? 0 : this.lifecycleFailures + 1; this.lifecycleRequest = null; this.scheduleLifecycle();
    }, delay);
  }
  dispose = () => {
    this.unsubscribe?.(); this.unsubscribe = null; this.version++; this.request?.abort(); this.lifecycleRequest?.abort(); this.request = null; this.lifecycleRequest = null;
    if (this.timer) this.timers.clear(this.timer); if (this.lifecycleTimer) this.timers.clear(this.lifecycleTimer); this.timer = null; this.lifecycleTimer = null;
    if (this.state.loading) this.update({ loading: false });
  };
}
