import { useEffect, useRef, type ReactNode } from 'react';
import type { OwnerReviewController, OwnerReviewState } from '../state/ownerReviewController';
export function ReviewDialog({title,children,controller}:{title:string;children:ReactNode;controller:OwnerReviewController}) {
  const dialog=useRef<HTMLDialogElement>(null),reason=controller.confirmReason();
  useEffect(()=>{
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    dialog.current?.showModal();return()=>{if(opener?.isConnected)opener.focus();else document.getElementById('zer0-stage')?.focus();};
  },[]);
  return <dialog ref={dialog} className="zer0-owner-review" aria-labelledby="zer0-owner-review-title" onCancel={e=>{e.preventDefault();controller.cancelReview();}}><h2 id="zer0-owner-review-title">{title}</h2>{children}{reason && <p role="status">{reason}</p>}<div className="zer0-owner-review-actions"><button type="button" onClick={controller.cancelReview}>Cancel</button><button type="button" className="zer0-principal" disabled={!!reason} onClick={()=>void controller.confirm()}>Confirm {title}</button></div></dialog>;
}
export function GrantReview({controller,state}:{controller:OwnerReviewController;state:OwnerReviewState}) {
  const r=state.review;if(!r || r.kind==='access')return null;
  const g=r.kind==='grant'?r.body:r.grant;
  return <ReviewDialog key={JSON.stringify(r.body)} title={r.kind==='grant'?'scoped grant':'revocation'} controller={controller}>
    <p>{r.kind==='grant'?'This explicitly authorizes the listed operations in only the listed Project-relative scopes. It does not change the frozen authority of existing tasks.':'Revoke this caller grant. Future permission checks must retain the revocation; this does not delete Project files.'}</p>
    {r.retry && <p role="status">Outcome previously unconfirmed. This is the original same-action body, freshly reviewed in the current context; no new grant identity is generated.</p>}
    <dl className="zer0-record-facts"><dt>Project ID</dt><dd>{r.origin.workspaceId}</dd><dt>Root binding</dt><dd>{r.origin.rootBinding}</dd><dt>Grant ID</dt><dd>{r.body.grantId}</dd><dt>Expected PE revision</dt><dd>{r.body.expectedRevision}</dd><dt>Operations</dt><dd>{g.operations.join(', ')}</dd></dl>
    <h3>Actual scopes</h3><ul>{g.scopes.map((s,i)=><li key={s.id??i}>{s.kind} · {s.path || '(Project root)'}</li>)}</ul>
    <h3>Fixed CHECK profiles</h3>{g.checkProfiles.length?<ul>{g.checkProfiles.map(p=><li key={p.id}>{p.id} · revision {p.revision}<br/>SHA {p.sha256}<br/>Input scope IDs: {p.inputScopeIds.join(', ')}</li>)}</ul>:<p>None selected</p>}
  </ReviewDialog>;
}
