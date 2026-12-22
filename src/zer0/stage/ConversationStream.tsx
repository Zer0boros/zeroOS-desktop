import type { ExecutionDetail } from '../api/productTypes';
import { ZER0Orb } from '../identity/ZER0Orb';

export function executionState(detail: ExecutionDetail): string {
  if (detail.pendingAccess || detail.outcome === 'awaiting_access') return 'Awaiting ACCESS';
  if (detail.phase === 'settling' || detail.phase === 'terminal' && !detail.publicationAcknowledged) return 'Settling · publication awaiting acknowledgement';
  if (detail.phase !== 'terminal') return detail.phase === 'running' ? 'Running' : `Admission state: ${detail.phase}`;
  const labels: Record<string, string> = { completed: 'Completed · publication acknowledged', stopped: 'Stopped', failed: 'Failed', interrupted_uncertain: 'Interrupted · outcome uncertain', budget_exhausted: 'Budget exhausted', context_limit: 'Context limit', unavailable: 'Unavailable' };
  return labels[detail.outcome ?? ''] ?? 'Outcome unavailable';
}
/** Colour is a presentation of verified facts, never a new execution state. */
export function executionTone(detail: ExecutionDetail, stale: boolean): 'neutral'|'running'|'success'|'warning'|'failure' {
  if (stale || detail.historyInert || detail.workspaceIsolated || detail.scopeBlocked || detail.recovery.requiresOwnerReview || detail.pendingAccess) return 'warning';
  if (detail.phase === 'running') return 'running';
  if (detail.phase === 'settling' || detail.phase === 'terminal' && !detail.publicationAcknowledged) return 'warning';
  if (detail.phase !== 'terminal') return 'neutral';
  if (detail.outcome === 'completed') return 'success';
  if (detail.outcome === 'failed') return 'failure';
  if (['interrupted_uncertain','budget_exhausted','context_limit','awaiting_access'].includes(detail.outcome ?? '')) return 'warning';
  return 'neutral';
}
/** Text here comes exclusively from the verified P3 execution projection. */
export function ConversationStream({ detail, stale, working = false }: { detail: ExecutionDetail; stale: boolean; working?: boolean }) {
  return <section className="zer0-conversation-stream" aria-label="Canonical conversation">
    <div className="zer0-task-state" data-tone={executionTone(detail, stale)}><span>{executionState(detail)}</span>{stale && <span>Last verified conversation · stale</span>}</div>
    <article className="zer0-request-card" aria-label="Your request"><span className="zer0-message-avatar" aria-hidden="true">Y</span><div className="zer0-message-body"><h2 className="zer0-sr-only">Your request</h2><p>{detail.requestText}</p></div></article>
    <article className="zer0-answer-card" aria-label="ZER0 public answer"><span className="zer0-answer-identity"><ZER0Orb moving={working} className="zer0-conversation-orb" /></span><div className="zer0-message-body"><h2>ZER0</h2><span className="zer0-view-description">Verified public answer</span>
      {detail.answer !== null ? <p>{detail.answer}</p> : <p className="zer0-view-description">Public answer unavailable.</p>}
    </div></article>
    {detail.pause && <div className="zer0-read-status"><p>Recorded pause: {detail.pause.reason}</p>{detail.pause.summary && <p>{detail.pause.summary}</p>}<p>Recorded next action: {detail.pause.nextAction}</p></div>}
    {(detail.historyInert || detail.recovery.requiresOwnerReview) && <p className="zer0-read-status">{detail.historyInert ? 'Inert history · recorded content only.' : 'Recovery needs your review.'} Review recovery before Continue.</p>}
    {(detail.workspaceIsolated || detail.scopeBlocked) && <p className="zer0-read-status">{detail.workspaceIsolated ? 'This Project is isolated.' : 'This Project is blocked.'} Historical request remains available for review.</p>}
    <details className="zer0-execution-details"><summary>Execution details</summary><div className="zer0-task-state"><span>Phase: {detail.phase}</span><span>Outcome: {detail.outcome ?? 'unavailable'}</span><span>Publication: {detail.publicationAcknowledged ? 'acknowledged' : 'not acknowledged'}</span></div><div className="zer0-task-state"><span>History inert: {String(detail.historyInert)}</span><span>Caller settled: {String(detail.recovery.callerSettled)}</span><span>Your review required: {String(detail.recovery.requiresOwnerReview)}</span></div></details>
  </section>;
}
