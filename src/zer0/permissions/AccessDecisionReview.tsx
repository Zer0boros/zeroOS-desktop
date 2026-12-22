import type { NavigationState } from '../state/presentation';
import { pendingAccess, normalAccessReason, type OwnerReviewController, type OwnerReviewState } from '../state/ownerReviewController';
import { ReviewDialog } from './GrantReview';
export function AccessRequestCard({controller,navigation,recoveryNotice=false}:{controller:OwnerReviewController;navigation:NavigationState;recoveryNotice?:boolean}) {
  const detail=navigation.detail.value,a=pendingAccess(detail);if(!detail?.pendingAccess)return null;
  if(!a)return <section className="zer0-access-card"><h2>ACCESS source unavailable</h2><p>The retained request could not be verified. Refresh the task.</p></section>;
  const completion=!!a.decision,acceptReason=controller.accessReason('accept'),declineReason=controller.accessReason('decline');
  const recovery=normalAccessReason(detail,a.decision??'decline');
  return <section className="zer0-access-card" aria-label="Stored ACCESS request"><h2>{completion?'Recorded ACCESS decision':'Requested access'}</h2>
    <p className="zer0-source-caption">Requested access is not granted access. Normal decisions never resume a task automatically.</p>
    <dl className="zer0-record-facts"><dt>Operation</dt><dd>{a.operation}</dd><dt>Extent / path</dt><dd>{a.extent} · {a.relativePath}</dd><dt>Stored reason</dt><dd>{a.reason}</dd>{a.profileId&&<><dt>Requested CHECK profile</dt><dd>{a.profileId}</dd></>}<dt>Request state</dt><dd>{a.state}</dd><dt>Current decision</dt><dd>{a.decision??'None recorded'}</dd><dt>Acknowledged</dt><dd>{a.acknowledged?'Yes':'No'}</dd><dt>Completion pending</dt><dd>{a.acknowledgementPending||a.completionPending?'Yes':'No'}</dd><dt>PE revision</dt><dd>{a.peRevision}</dd></dl>
    {recovery?.startsWith('Recovery unavailable')?<p role="status">{recoveryNotice?'Normal ACCESS decisions are unavailable for this interrupted publication. Use the separate recovery review near this task.':`${recovery} Recovery controls are unavailable in this view.`}</p>:<div className="zer0-access-actions">{completion?<><button type="button" disabled={!!controller.accessReason(a.decision!)} title={controller.accessReason(a.decision!)??'Review durable same-decision completion'} onClick={()=>void controller.reviewAccess(a.decision!)}>Review recorded {a.decision==='accept'?'acceptance':'decline'} completion</button>{controller.accessReason(a.decision!)&&<p>{controller.accessReason(a.decision!)}</p>}</>:<><button type="button" disabled={!!acceptReason} title={acceptReason??'Review exact requested access before acceptance'} onClick={()=>void controller.reviewAccess('accept')}>Review Accept</button><button type="button" disabled={!!declineReason} title={declineReason??'Review decline; grants no access'} onClick={()=>void controller.reviewAccess('decline')}>Review Decline</button>{acceptReason&&<p>{acceptReason}</p>}{declineReason&&declineReason!==acceptReason&&<p>{declineReason}</p>}</>}</div>}
  </section>;
}
export function AccessDecisionReview({controller,state}:{controller:OwnerReviewController;state:OwnerReviewState}) {
  const r=state.review;if(r?.kind!=='access')return null;const a=r.request;
  const title=r.completion?'recorded decision completion':r.body.decision==='accept'?'ACCESS acceptance':'ACCESS decline';
  return <ReviewDialog key={JSON.stringify(r.body)} title={title} controller={controller}>
    <p>{r.completion?'Complete the existing durable decision/ACK handoff. No fresh grant or new preview is requested. Revoked grants remain revoked.':r.body.decision==='accept'?'Authorize only this stored operation and extent, using the current server decision preview.':'Decline the stored request. This grants no access and does not claim the current target was re-observed.'}</p>
    {r.retry&&<p>Explicit same-action retry with the original request identity and frozen body.</p>}
    <dl className="zer0-record-facts"><dt>Project ID</dt><dd>{r.origin.workspaceId}</dd><dt>Root binding</dt><dd>{r.origin.rootBinding}</dd><dt>Request ID</dt><dd>{a.requestId}</dd><dt>Operation</dt><dd>{a.operation}</dd><dt>Extent / path</dt><dd>{a.extent} · {a.relativePath}</dd><dt>Stored reason</dt><dd>{a.reason}</dd>{a.profileId&&<><dt>Requested CHECK profile</dt><dd>{a.profileId}</dd></>}<dt>Decision</dt><dd>{r.body.decision}</dd><dt>Expected PE revision</dt><dd>{r.body.expectedRevision}</dd><dt>Preview digest</dt><dd>{r.body.previewDigest??'None · no fresh acceptance preview'}</dd></dl>
    {!r.completion&&r.body.decision==='accept'&&a.decisionPreview&&<><h3>Exact server preview</h3><p>Operations: {a.decisionPreview.operations.join(', ')}</p><ul>{a.decisionPreview.scopes.map(s=><li key={s.id}>{s.kind} · {s.path}</li>)}</ul></>}
    <p className="zer0-source-caption">After confirmation ZER0 rereads canonical state. Continue remains a separate explicit request.</p>
  </ReviewDialog>;
}
