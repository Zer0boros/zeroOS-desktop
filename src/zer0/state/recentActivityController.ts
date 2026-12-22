import { ProductClient } from '../api/productClient';
import type { ExecutionDetail, ExecutionRow } from '../api/productTypes';
import { loadedExecutions, selectedWorkspace, type NavigationController, type NavigationState, type PageView } from './presentation';
import type { PollClock } from './activityController';
export interface RecentActivityState { working: Readonly<Record<string, boolean>> }
const clock: PollClock = { set: (callback, delay) => setTimeout(callback, delay), clear: timer => clearTimeout(timer) };
export function verifiedConnection(connection?: NavigationState['connection']): boolean {
  return connection?.status === 'online' && connection.observation !== null && typeof connection.observation?.lifecycle === 'string' && connection.error === null;
}
export const visibleRecentRows = (state: NavigationState) => loadedExecutions(state).slice(-6).reverse();
const fresh = <T>(page: PageView<T>) => page.loaded && !page.loading && !page.stale && !page.error;
/** This is decorative activity, never Stop/Continue eligibility or authority. Unknown flags are static. */
export function rowWorking(detail: ExecutionDetail | null, row: Pick<ExecutionRow, 'executionId' | 'threadId' | 'turnId'>): boolean {
  return !!detail && detail.executionId === row.executionId && detail.threadId === row.threadId && detail.turnId === row.turnId &&
    detail.phase === 'running' && detail.live === true && detail.outcome === null && detail.pause === null && detail.pendingAccess === null &&
    detail.historyInert === false && detail.workspaceIsolated === false && detail.scopeBlocked === false &&
    detail.recovery?.callerSettled === false && detail.recovery.workspaceAction === null && detail.recovery.checkBlocked === false && detail.recovery.requiresOwnerReview === false;
}
/** Fresh, exact selected P1/P2/P3 binding. Historical detail can supply outcomes but never motion. */
export function selectedExecutionDetail(nav: NavigationState): ExecutionDetail | null {
  const project = selectedWorkspace(nav), detail = nav.detail.value, history = nav.selection.threadId ? nav.histories[nav.selection.threadId] : null;
  if (!verifiedConnection(nav.connection) || nav.screen !== 'task' || !project || !fresh(nav.workspaces) || !fresh(nav.threads) || !history || !fresh(history) || nav.detail.loading || nav.detail.stale || nav.detail.error || !detail ||
    detail.executionId !== nav.selection.executionId || detail.threadId !== nav.selection.threadId || !nav.threads.items.some(thread => thread.id === detail.threadId && thread.workspaceId === project.id) ||
    !history.items.some(row => row.executionId === detail.executionId && row.threadId === detail.threadId && row.turnId === detail.turnId)) return null;
  return detail;
}
export function selectedExecutionWorking(nav: NavigationState): boolean {
  const detail = selectedExecutionDetail(nav), project = selectedWorkspace(nav);
  return !!detail && project?.workState === 'available' && rowWorking(detail, { executionId: detail.executionId, threadId: detail.threadId, turnId: detail.turnId });
}
interface Entry {
  binding: string; row: ExecutionRow; history: PageView<ExecutionRow>; request: AbortController | null;
  timer: ReturnType<typeof setTimeout> | null; failures: number; detail: ExecutionDetail | null; working: boolean; selected: boolean;
}
/** At most six visible P3 projections. No persistence, lifecycle probe, command, or model observation. */
export class RecentActivityController {
  private state: RecentActivityState = { working: {} };
  private listeners = new Set<() => void>();
  private entries = new Map<string, Entry>();
  private unsubscribe: (() => void) | null = null;
  private visible = false;
  constructor(private readonly navigation: NavigationController, private readonly product = new ProductClient(), private readonly timers: PollClock = clock) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  attach = () => { if (!this.unsubscribe) { this.unsubscribe = this.navigation.subscribe(this.observe); this.observe(); } };
  setVisible(visible: boolean) { if (this.visible !== visible) { this.visible = visible; this.observe(); } }
  private publish() {
    const working = Object.fromEntries([...this.entries].map(([id, entry]) => [id, entry.working]));
    if (JSON.stringify(working) === JSON.stringify(this.state.working)) return;
    this.state = { working }; this.listeners.forEach(listener => listener());
  }
  private cancel(entry: Entry) {
    entry.request?.abort(); entry.request = null;
    if (entry.timer !== null) this.timers.clear(entry.timer); entry.timer = null;
  }
  private observe = () => {
    const nav = this.navigation.getSnapshot(), project = selectedWorkspace(nav);
    const eligible = !!this.unsubscribe && this.visible && verifiedConnection(nav.connection) && project?.workState === 'available' && fresh(nav.workspaces) && fresh(nav.threads);
    const wanted = new Map<string, { row: ExecutionRow; binding: string; history: PageView<ExecutionRow> }>();
    if (eligible && project) for (const row of visibleRecentRows(nav)) {
      const history = nav.histories[row.threadId];
      if (!row.executionId || !history || !fresh(history) || !nav.threads.items.some(thread => thread.id === row.threadId && thread.workspaceId === project.id)) continue;
      wanted.set(row.executionId, { row, history, binding: [project.id, project.rootBinding, row.threadId, row.turnId, row.executionId].join('|') });
    }
    for (const [id, entry] of this.entries) {
      const next = wanted.get(id);
      if (!next || next.binding !== entry.binding || next.history !== entry.history) { this.cancel(entry); this.entries.delete(id); }
    }
    for (const [id, next] of wanted) {
      let entry = this.entries.get(id);
      if (!entry) { entry = { ...next, request: null, timer: null, failures: 0, detail: null, working: false, selected: false }; this.entries.set(id, entry); }
      const selected = nav.selection.executionId === id && nav.selection.threadId === entry.row.threadId && nav.screen === 'task';
      if (selected) {
        this.cancel(entry); entry.selected = true;
        entry.detail = !nav.detail.loading && !nav.detail.stale && !nav.detail.error ? nav.detail.value : null;
        entry.working = rowWorking(entry.detail, entry.row);
      } else {
        if (entry.selected) { entry.selected = false; entry.detail = null; entry.working = false; }
        if (!entry.request && entry.timer === null && !(entry.detail?.phase === 'terminal' && entry.detail.publicationAcknowledged === true)) void this.read(id, entry);
      }
    }
    this.publish();
  };
  private async read(id: string, entry: Entry) {
    if (entry.request || this.entries.get(id) !== entry) return;
    const request = new AbortController(); entry.request = request;
    const active = () => !request.signal.aborted && this.entries.get(id) === entry && this.visible && !!this.unsubscribe;
    // Retain the last verified light during a normal bounded refresh. A failed/new binding pauses it.
    try {
      const detail = await this.product.execution(id, request.signal);
      if (!active()) return;
      entry.detail = detail; entry.working = rowWorking(detail, entry.row); entry.failures = 0;
    } catch {
      if (!active()) return;
      entry.detail = null; entry.working = false; entry.failures++;
    } finally {
      if (active()) {
        entry.request = null; this.publish();
        const delay = entry.failures ? [2000, 5000, 10000][Math.min(entry.failures - 1, 2)] : entry.working ? 1000 : 3000;
        if (!(entry.detail?.phase === 'terminal' && entry.detail.publicationAcknowledged === true)) entry.timer = this.timers.set(() => { entry.timer = null; void this.read(id, entry); }, delay);
      }
    }
  }
  dispose = () => { this.unsubscribe?.(); this.unsubscribe = null; for (const entry of this.entries.values()) this.cancel(entry); this.entries.clear(); this.publish(); };
}
