/** Shared Runtime event projection; observation only, no execution owner. */
import type {CallerRuntimeSession} from './codingCallerRuntimeForms.js';
export function projectCallerActivities(s:CallerRuntimeSession,phase:string,outcome:string|null,offset:number){
 return s.events.filter(ev=>ev.order>offset).slice(0,100).map(ev=>{const c=s.calls.find(c=>c.id===ev.callId);const kind=ev.kind.startsWith('MODEL_')?'generating':ev.kind.startsWith('CANCEL_')?'stopped':ev.kind==='SESSION_COMPLETED'?phase==='settling'?'generating':outcome==='completed'?'final':outcome==='awaiting_access'?'access':'stopped':c?.family==='READ'?'read':c?.family==='EDIT'?'edit':c?.family==='CHECK'?'check':c?.family==='ACCESS'?'access':'generating';return {order:ev.order,at:ev.at,kind,event:ev.kind,callId:ev.callId};});
}
