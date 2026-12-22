import {useEffect,useRef,useState} from 'react';
import type {OwnerReviewController,RecoveryState} from '../state/ownerReviewController';
export function RecoveryReview({controller,state}:{controller:OwnerReviewController;state:RecoveryState}){
  const review=state.review;
  return review?<RecoveryDialog key={review.ticket.reviewId+String(review.retry)} controller={controller} review={review}/>:null;
}
function RecoveryDialog({controller,review}:{controller:OwnerReviewController;review:NonNullable<RecoveryState['review']>}){
  const dialog=useRef<HTMLDialogElement>(null),[action,setAction]=useState(''),ticket=review.ticket,reason=controller.recoveryConfirmReason(action);
  useEffect(()=>{const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;dialog.current?.showModal();return()=>{if(opener?.isConnected)opener.focus();else document.getElementById('zer0-stage')?.focus();};},[]);
  return <dialog ref={dialog} className="zer0-owner-review zer0-recovery-review" aria-labelledby="zer0-recovery-title" onCancel={e=>{e.preventDefault();controller.cancelRecovery();}}>
    <h2 id="zer0-recovery-title">Review {ticket.kind==='workspace'?'Project':ticket.kind==='check-job'?'CHECK':'caller'} recovery</h2>
    <p>The backend inspected this incident. Choose one of its offered actions, read its consequence, then explicitly confirm.</p>
    {review.retry&&<p>Outcome not confirmed. This review retains the original action, ticket and idempotency identity. It does not create a new attempt.</p>}
    <dl className="zer0-record-facts"><dt>Project ID</dt><dd>{review.origin.workspaceId}</dd><dt>Root binding</dt><dd>{review.origin.rootBinding}</dd><dt>Target ID</dt><dd>{ticket.targetId}</dd><dt>Original historical state</dt><dd>{ticket.summary.originalState}</dd><dt>Effective recovery state</dt><dd>{ticket.summary.effectiveState}</dd><dt>Project isolated</dt><dd>{ticket.summary.workspaceIsolated?'Yes':'No'}</dd><dt>CHECK blocked</dt><dd>{ticket.summary.checkBlocked?'Yes':'No'}</dd><dt>Review ID</dt><dd>{ticket.reviewId}</dd><dt>Expires at</dt><dd>{new Date(ticket.expiresAt).toISOString()}</dd></dl>
    <p className="zer0-source-caption">The backend holds the bound source proofs. This review cannot be reused after expiry or a context/source change.</p>
    {ticket.actions.length?<fieldset><legend>Actions offered by this review</legend>{ticket.actions.map((a,i)=><label className="zer0-recovery-choice" key={a}><span><input type="radio" name="recovery-action" value={a} checked={action===a} disabled={review.retry&&controller.getSnapshot().recovery.attempt?.body.action!==a} onChange={()=>setAction(a)}/>{a}</span><span>{ticket.consequences[i].replaceAll('workspace','Project')}</span></label>)}</fieldset>:<p>No action was offered. There is no recovery confirmation available.</p>}
    {reason&&action&&<p role="status">{reason}</p>}<p>Historical source records remain historical. Recovery does not start a task or CHECK, issue a fresh permission grant, or Continue automatically.</p>
    <div className="zer0-owner-review-actions"><button type="button" onClick={controller.cancelRecovery}>Cancel</button>{ticket.actions.length>0&&<button type="button" className="zer0-principal" disabled={!action||!!reason} onClick={()=>void controller.confirmRecovery(action)}>Confirm selected recovery action</button>}</div>
  </dialog>;
}
