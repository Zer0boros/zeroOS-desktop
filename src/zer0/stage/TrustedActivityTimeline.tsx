import type { ActivityEvent, ExecutionDetail } from '../api/productTypes';
import { recordedReadOutcome, type ActivityState } from '../state/activityController';
import type { RetainedState } from '../state/retainedController';
import { rowWorking } from '../state/recentActivityController';
import { Check, Circle, CircleSlash, HelpCircle, Clock3, X } from 'lucide-react';
export function activityLabel(row: ActivityEvent): string {
  const operation: Record<string, string> = { read: 'READ', edit: 'WRITE', check: 'CHECK', access: 'ACCESS' };
  const stages: Record<string, string> = { REQUESTED: 'requested', ATTEMPTED: 'attempted', COMPLETED: 'call completed', FAILED: 'call failed', DENIED: 'denied', UNKNOWN: 'outcome unknown' };
  if (stages[row.event]) return `${operation[row.kind] ?? 'Operation'} ${stages[row.event]}`;
  const events: Record<string, string> = { ENVELOPE_ADMITTED: 'Admission recorded', RUNNING: 'Execution started', MODEL_REQUESTED: 'Model request dispatched', MODEL_RETURNED: 'Model response returned', CANCEL_REQUESTED: 'Stop requested', CANCEL_SETTLED: 'Cancellation settled', SESSION_COMPLETED: 'Session completion recorded', SESSION_FAILED: 'Session failure recorded', INTERRUPTED: 'Interruption recorded' };
  return events[row.event] ?? 'Observed event · unclassified';
}
type Status = 'success' | 'unsuccessful' | 'cancelled' | 'stale' | 'neutral' | 'pending' | 'ongoing';
interface Indicator { row: ActivityEvent; status: Status; label: string }
interface Props { state: ActivityState; detail?: ExecutionDetail; retained?: RetainedState; working?: boolean; trusted?: boolean; onRefresh?: () => void }
const stages = new Set(['REQUESTED', 'ATTEMPTED', 'COMPLETED', 'FAILED', 'DENIED', 'UNKNOWN']);
const barriers = new Set(['CANCEL_REQUESTED', 'CANCEL_SETTLED', 'SESSION_COMPLETED', 'SESSION_FAILED', 'INTERRUPTED']);
const readable = (state: ActivityState) => !!state.cursor && !state.loading && !state.stale && !state.error && !state.hasMore;
const pageFresh = (page: RetainedState['writes'] | RetainedState['checks']) => page.loaded && !page.loading && !page.stale && !page.error && page.nextCursor === null;
/** Present recorded calls once. Only a complete prefix and exact current P3 can prove ongoing work. */
export function activityIndicators({ state, detail, retained, working = false, trusted = true }: Props): Indicator[] {
  const fresh = trusted && readable(state);
  const prefix = fresh && state.items.every((row, index) => row.order === index + 1 && row.id === `${state.executionId}:${row.order}`);
  const exactDetail = detail?.executionId === state.executionId ? detail : undefined;
  const active = prefix && working && !!exactDetail && rowWorking(exactDetail, { executionId: exactDetail.executionId, turnId: exactDetail.turnId, threadId: exactDetail.threadId }) && !state.items.some(row => barriers.has(row.event));
  const calls = new Map<string, { rows: ActivityEvent[]; coherent: boolean }>();
  for (const row of state.items) if (row.callId && stages.has(row.event)) {
    const call = calls.get(row.callId) ?? { rows: [], coherent: true };
    if (call.rows.length && (call.rows[0].kind !== row.kind || ['COMPLETED', 'FAILED', 'DENIED', 'UNKNOWN'].includes(call.rows.at(-1)!.event))) call.coherent = false;
    call.rows.push(row); calls.set(row.callId, call);
  }
  const latestOperation = state.items.filter(row => stages.has(row.event)).at(-1);
  return state.items.flatMap(row => {
    const call = row.callId && stages.has(row.event) ? calls.get(row.callId) : null;
    if (call && call.rows.at(-1) !== row) return [];
    let status: Status = 'neutral', label = activityLabel(row);
    const canClaim = fresh && !!row.callId && !!call?.coherent;
    if (row.event === 'REQUESTED') status = 'pending';
    else if (row.event === 'ATTEMPTED' && ['read', 'edit', 'check', 'access'].includes(row.kind) && active && call?.coherent && call.rows.length === 2 && call.rows[0].event === 'REQUESTED' && latestOperation === row) { status = 'ongoing'; label = `${row.kind === 'edit' ? 'WRITE' : row.kind.toUpperCase()} in progress`; }
    else if (canClaim && ['FAILED', 'DENIED'].includes(row.event)) status = 'unsuccessful';
    else if (row.event === 'COMPLETED') {
      if (row.kind === 'access') label = 'ACCESS call settled · approval not established';
      else if (canClaim && row.kind === 'read') {
        const result = recordedReadOutcome(row);
        if (result?.version === 1) {
          const mapped: Record<string, Status> = { ok: 'success', denied: 'unsuccessful', cancelled: 'cancelled', stale: 'stale', unknown: 'neutral' };
          status = mapped[result.outcome] ?? 'neutral';
          const labels: Record<string, string> = { ok: 'READ completed', denied: 'READ denied', cancelled: 'READ cancelled', stale: 'READ stale operation', unknown: 'READ settled · outcome unknown' };
          label = labels[result.outcome] ?? label;
        }
      } else if (canClaim && exactDetail && retained?.executionId === state.executionId && row.callId && row.kind === 'edit' && pageFresh(retained.writes)) {
        const matches = retained.writes.items.filter(write => write.callId === row.callId && write.turnId === exactDetail.turnId);
        if (matches.length === 1) {
          const write = matches[0];
          if (write.notStarted) status = 'pending';
          else if (write.helperSettled && ['APPLIED', 'NO_CHANGE'].includes(write.result)) status = 'success';
          else if (['CONFLICT', 'NOT_APPLIED'].includes(write.result)) status = 'unsuccessful';
          else if (write.result === 'PENDING') status = 'pending';
          label = `WRITE · ${write.result} · retained result`;
        }
      } else if (canClaim && exactDetail && retained?.executionId === state.executionId && row.callId && row.kind === 'check' && pageFresh(retained.checks)) {
        const matches = retained.checks.items.filter(check => check.executionId === exactDetail.executionId && check.turnId === exactDetail.turnId && check.callId === row.callId);
        if (matches.length === 1) {
          const check = matches[0], result = check.effectiveResult;
          if (!check.checkBlocked) {
            if (result === 'PASS' && check.progress === 'terminal') status = 'success';
            else if (result === 'FAIL' && check.progress === 'terminal') status = 'unsuccessful';
            else if (result === 'CANCELLED' && check.progress === 'terminal') status = 'cancelled';
            else if (result === 'NOT_STARTED' || result === null) status = 'pending';
          }
          label = `CHECK · ${result ?? 'PENDING'} · historical result, current files unverified`;
        }
      }
    }
    return [{ row, status, label }];
  });
}
const statusText: Record<Status, string> = { success: 'Verified success', unsuccessful: 'Unsuccessful', cancelled: 'Cancelled', stale: 'Stale operation', neutral: 'Outcome not established', pending: 'Pending or not attempted', ongoing: 'Verified ongoing operation' };
function Marker({ status }: { status: Status }) {
  return <span className="zer0-event-mark" role="img" aria-label={statusText[status]}>{status === 'success' ? <Check size={15} /> : status === 'unsuccessful' ? <X size={15} /> : status === 'cancelled' ? <CircleSlash size={15} /> : status === 'stale' ? <Clock3 size={15} /> : status === 'neutral' ? <HelpCircle size={13} /> : <Circle size={14} className={status === 'ongoing' ? 'zer0-operation-spinner' : undefined} />}</span>;
}
export function TrustedActivityTimeline(props: Props) {
  const { state, onRefresh } = props;
  return <section className="zer0-trusted-activity" aria-label="Observed activity">
    <div className="zer0-activity-heading"><h2>Observed activity</h2>{onRefresh && <button type="button" disabled={state.loading} onClick={onRefresh}>Refresh activity</button>}</div>
    {state.stale && <p className="zer0-view-description">Last verified events · stale</p>}
    {state.error && <p role="status" className="zer0-read-error">{state.error}</p>}
    {state.loading && <p role={state.items.length ? undefined : "status"} className="zer0-view-description">Reading recorded activity…</p>}
    {!state.items.length && !state.loading && <p className="zer0-view-description">No activity observed yet.</p>}
    <ol>{activityIndicators(props).map(({ row, status, label }) => <li key={row.id} data-event={row.event} data-call-id={row.callId ?? undefined} data-status={status}>
      <Marker status={status} /><span>{label}</span>{row.at !== null && <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>}
    </li>)}</ol>
    {state.hasMore && <p className="zer0-view-description">More recorded events are being read.</p>}
    <details className="zer0-activity-diagnostics"><summary>Activity details</summary><p className="zer0-view-description">Results are not inferred from activity settlement. Checks require exact retained receipts; READ uses the trusted recorded outcome. Historical CHECK results do not establish current file freshness. ACCESS settlement is not approval.</p></details>
  </section>;
}
