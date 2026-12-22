/** X review M-1 (RB3): the held-account "Review hold" path on this Mac. The 4-tab board dropped the Recovery tab, not the
 *  capability: a held person's page offers Review hold, which reuses AccessOperationDialog (review → exact effect →
 *  confirm on this Mac → server outcome). The server path is identity.review-hold, Mac admin only. Never on the phone. */
import {useCallback,useEffect,useRef,useState} from 'react';
import {holdLabel,personOperations,type AccessOperation,type AccessPerson} from '@/lib/zeroos/usersAccess';
import type {DirectoryResult} from '@/lib/zeroos/usersAccessApi';
import {AccessOperationDialog} from './AccessOperationDialog';
import {useUsersAccessAdapter} from './shared';

export const HOLD_REVIEW_LABEL='Review hold';
/** The review-hold operation for this person, or null when the directory shows no reviewable hold. */
export function holdReviewOperation(directory:DirectoryResult|null,personId:string):{op:AccessOperation;person:AccessPerson}|null{
 if(directory?.status!=='ready')return null;
 const person=directory.people.find(p=>p.id===personId);
 if(!person?.hold||!personOperations(person).includes('review-hold'))return null;
 return {op:{kind:'review-hold',targetId:person.id,expectedRevision:person.revision},person};
}
/** Read-only observation shared by the held-person and Mac-access entry points.
 * A reload or unmount cancels the preceding observation, never an operation. */
function useHoldDirectory(){
 const adapter=useUsersAccessAdapter(),active=useRef<AbortController|null>(null);
 const [directory,setDirectory]=useState<DirectoryResult|null>(null);
 const reload=useCallback(()=>{
  active.current?.abort();const ctl=new AbortController();active.current=ctl;setDirectory(null);
  adapter.loadDirectory(ctl.signal).then(d=>{if(!ctl.signal.aborted)setDirectory(d);},()=>{if(!ctl.signal.aborted)setDirectory({status:'unavailable',reason:'zeroOS could not be reached. Nothing was sent.'});});
 },[adapter]);
 useEffect(()=>{reload();return ()=>active.current?.abort();},[reload]);
 return {directory,reload};
}

/** Mac access is outside registered People; only the canonical studio hold offers it. */
export function macAccessHoldView(directory:DirectoryResult|null,review:(operation:AccessOperation)=>void){
 if(directory?.status==='unavailable')return <p className="ua-inline" role="status">Mac access could not be checked. {directory.reason}</p>;
 const x=holdReviewOperation(directory,'studio');if(!x)return null;
 return <section className="ua-panel" data-ua-mac-hold aria-labelledby="ua-mac-access-title">
  <h2 id="ua-mac-access-title" tabIndex={-1}>Mac access is on hold</h2>
  <p role="alert">{holdLabel(x.person.hold!)}: {x.person.hold!.reason}</p>
  <p className="ua-subtle">Review the exact effect, then confirm on this Mac. After a confirmed release, use Open zeroOS for a fresh session.</p>
  <div className="ua-actions"><button type="button" className="ua-btn" onClick={()=>review(x.op)}>Review Mac access</button></div>
 </section>;
}
export function MacAccessHoldReview(){
 const {directory,reload}=useHoldDirectory();
 const [open,setOpen]=useState<AccessOperation|null>(null),[completed,setCompleted]=useState(false);
 return <div data-users-access="">
  {completed?<section className="ua-panel" role="status"><h2 id="ua-mac-access-title" tabIndex={-1}>Mac access review confirmed</h2><p>Use Open zeroOS on this Mac for a fresh trusted session.</p></section>:macAccessHoldView(directory,setOpen)}
  <AccessOperationDialog operation={open} targetName="Mac admin" fallbackFocusId="ua-mac-access-title" onClose={()=>{setOpen(null);reload();}} onSettled={outcome=>{if(outcome.status==='confirmed'){setCompleted(true);reload();}}}/>
 </div>;
}
export function HoldReview({personId,name,onDone}:{personId:string;name:string;onDone:()=>void}){
 const {directory,reload}=useHoldDirectory();
 const [open,setOpen]=useState<AccessOperation|null>(null);
 const x=holdReviewOperation(directory,personId);
 return <div className="ua-hold" data-ua-hold={personId}>
  <p>{x?`${holdLabel(x.person.hold!)}: ${x.person.hold!.reason}`:directory===null?'Checking the hold…':directory.status==='unavailable'?directory.reason:'No hold to review right now.'}</p>
  <p className="ua-subtle">A hold is reviewed on this Mac only. Releasing it never unblocks anyone.</p>
  <div className="ua-actions"><button type="button" className="ua-btn" data-ua-review-hold onClick={()=>{if(x)setOpen(x.op);}} disabled={!x}>{HOLD_REVIEW_LABEL}</button></div>
  <AccessOperationDialog operation={open} targetName={name} fallbackFocusId="ua-hold-title" onClose={()=>{setOpen(null);reload();onDone();}} onSettled={o=>{if(o.status!=='unavailable')onDone();}}/>
 </div>;
}
