/**
 * B16 Undo Apply flow. Memory only; Coding owns every durable fact (server: POST /coding/tasks/undo-apply, and for a
 * half-finished Undo POST /coding/tasks/undo-resume and /coding/tasks/undo-abandon, each {id,candidateDigest,confirm:true}).
 *  - Explicit control only: shown for this project's applied (merged), settled task; never started by itself.
 *  - B16 reload: the server's Undo state on the task view decides what is offered (undoState.ts; missing = none):
 *      none            -> Undo Apply (r1-r4 rules)
 *      undone          -> 'Apply undone', never Undo again (also after a reload)
 *      undo-incomplete -> only Resume undo / Abandon undo
 *      abandoned       -> nothing offered; 'Undo abandoned…'
 *      unknown         -> fail safe: nothing offered and no line (Design r2); the fixed line shows only after a press fails
 *  - One in-place confirm (no native dialog) per action, then exactly one request with the applied digest and confirm:true.
 *  - Success comes from the confirmed receipt only; the row then renders the re-read task view (GET /coding/build/task),
 *    never the response body (a raw stored task record without undo.state). A failed re-read keeps the action locked.
 *  - r3 CR MED-1: the receipt wins only over the stale pre-success view and over an older server's 'none'. Once a later
 *    read succeeds (not stale, a new view), the live observation wins and, unless it is 'none', the receipt is cleared,
 *    so a later stale flip can't bring back a false success.
 *  - Unknown is never success: an unconfirmed Undo, Resume or Abandon locks for good (no button, nothing resent).
 *  - A definite refusal changes nothing; the user may press again explicitly. It shows one fixed line, never server text.
 *  - Confirm keys (undoConfirmKey): Esc = Cancel. Return and Space use each button's native activation, so Return on
 *    Cancel cancels and Return on the action button runs it (CR MED-3: Return never acts from Cancel). Default focus is Cancel.
 */
import type {BuildGates} from './reviewFlow';
import type {BuildState} from '../state/buildController';
import {flowKey} from './reviewFlow';
import {UNDO_COPY} from './undoCopy';
import {undoObservation} from './undoState';
import {observedTask} from '../state/observedTask';
/** The way out of a half-finished Undo. */
export type UndoRecovery='resume'|'abandon';
/** Which on-screen Undo control opened the confirm: the Review toolbar or the result card. */
export type UndoSurface='panel'|'card';
export type UndoPhase='idle'|'confirming'|'undoing'|'undone'|'abandoned'|'refused'|'unconfirmed'|'blocked';
export type UndoPressBlock='offline'|'busy';
/** `view`: for a confirmed receipt, the task view object on screen before the request (the pre-success view). */
type Entry={phase:UndoPhase;op?:UndoRecovery;stale?:true;view?:object;blocked?:UndoPressBlock};
export type UndoControl=
 |{kind:'none'}
 |{kind:'undo';enabled:boolean;refused?:true;stale?:true;blocked?:UndoPressBlock}
 |{kind:'incomplete';enabled:boolean;refused?:true;stale?:true;blocked?:UndoPressBlock}
 |{kind:'confirm';op?:UndoRecovery}
 |{kind:'busy';op?:UndoRecovery}
 |{kind:'undone'}
 |{kind:'abandoned'}
 |{kind:'unavailable'}
 |{kind:'unconfirmed'};
const ACTION={undo:'undo',resume:'undo-resume',abandon:'undo-abandon'} as const;
const isFamily=(action:string)=>action==='undo'||action==='undo-resume'||action==='undo-abandon';
/** Why a not-enabled press cannot open the confirm. Offline wins over busy. */
export function undoPressBlock(state:Pick<BuildState,'busy'|'uncertain'|'loading'|'advisoryPending'|'securityPending'>,online:boolean):UndoPressBlock|null{
 if(!online)return 'offline';
 if(state.busy||state.uncertain||state.loading||state.advisoryPending||state.securityPending)return 'busy';
 return null;}
export class UndoApplyFlow{
 private entries=new Map<string,Entry>();
 /** The confirm last opened (task and exact applied digest): a different digest for that task is shown as stale. */
 private opened:{taskId:string;key:string}|null=null;private openedFrom:UndoSurface|null=null;private listeners=new Set<()=>void>();private version=0;private running=false;
 constructor(private readonly build:BuildGates){}
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 getSnapshot=()=>this.version;
 /** The surface that opened the current confirm or last refusal; null when the confirm was opened from tests or the shared API. */
 openedSource=()=>this.openedFrom;
 private set(key:string,entry:Entry){if(this.entries.get(key)?.phase==='unconfirmed')return;this.entries.set(key,entry);this.version++;this.listeners.forEach(l=>l());}
 /** The applied task this control may act on, or null. */
 private current(){const s=this.build.getSnapshot(),task=s.task;if(!task||task.status!=='merged'||task.active||!task.bindingDigest)return null;return {s,task,digest:task.bindingDigest,key:flowKey(task.id,task.bindingDigest),observed:undoObservation(task)};}
 phase():Entry|null{const c=this.current();if(!c)return null;const stored=this.entries.get(c.key);if(stored)return stored;
  const u=c.s.uncertain;if(u&&u.id===c.task.id&&isFamily(u.action))return {phase:'unconfirmed'};return {phase:'idle'};}
 control():UndoControl{
  const c=this.current();let e=this.phase();if(!c||!e)return {kind:'none'};
  if(e.phase==='undoing')return e.op?{kind:'busy',op:e.op}:{kind:'busy'};
  // The server's observed state wins over memory: a reload, or another window, shows what really happened.
  if(c.observed==='undone')return {kind:'undone'};
  if(c.observed==='abandoned')return {kind:'abandoned'};
  if(e.phase==='unconfirmed')return {kind:'unconfirmed'};
  // A confirmed receipt (the response body is a raw task record and is never read) beats a view that predates it,
  // e.g. when the re-read after success failed: the action stays locked, nothing is offered or resent.
  if(e.phase==='undone'||e.phase==='abandoned'){
   // r3 CR MED-1: a later successful read is live. 'none' (an older server without the field) keeps the receipt;
   // anything else wins and clears it (silently: this render already shows the live view).
   // B2 + CR LOW: an elapsed-only copy from an unchanged reply is the same observation, never a new live read.
   const live=!c.s.stale&&observedTask(c.task)!==observedTask(e.view);
   if(!live||c.observed==='none')return {kind:e.phase};
   this.entries.delete(c.key);e=this.phase()!;
   if(e.phase==='unconfirmed')return {kind:'unconfirmed'};
  }
  if(c.observed==='unknown')return {kind:'unavailable'};
  const enabled=this.build.canAct()&&!c.s.uncertain&&!c.s.busy;
  // The confirm was open for this task's earlier digest: the Apply changed, nothing was sent.
  const moved=!!this.opened&&this.opened.taskId===c.task.id&&this.opened.key!==c.key;
  if(c.observed==='undo-incomplete'){
   if(e.phase==='confirming'&&e.op)return {kind:'confirm',op:e.op};
   if(e.phase==='blocked'){const blocked=undoPressBlock(c.s,this.build.online?.()??true);if(blocked)return {kind:'incomplete',enabled,blocked};}
   if(e.phase==='refused')return e.stale?{kind:'incomplete',enabled,stale:true}:{kind:'incomplete',enabled,refused:true};
   return moved?{kind:'incomplete',enabled,stale:true}:{kind:'incomplete',enabled};
  }
  // observed none (or an older server without the field)
  if(e.phase==='confirming'&&!e.op)return {kind:'confirm'};
  if(e.phase==='blocked'){const blocked=undoPressBlock(c.s,this.build.online?.()??true);if(blocked)return {kind:'undo',enabled,blocked};}
  if(e.phase==='refused')return e.stale?{kind:'undo',enabled,stale:true}:{kind:'undo',enabled,refused:true};
  return moved?{kind:'undo',enabled,stale:true}:{kind:'undo',enabled};
 }
 /** Opens the in-place confirm for Undo (no op) or for Resume/Abandon (only while the Undo is half-finished). Never sends.
  * `source` is the button that was pressed (panel toolbar or result card). A not-enabled press shows the offline or
  * busy line next to that button; a source-less API call stays a silent no-op. UNDO_COPY.refused is only set after a confirmed click is refused. */
 request(op?:UndoRecovery,source?:UndoSurface){const c=this.current(),now=this.control();if(!c)return;
  if(now.kind==='confirm'||now.kind==='busy'||now.kind==='unconfirmed'||now.kind==='undone'||now.kind==='abandoned'||now.kind==='unavailable')return;
  const offered=(op?now.kind==='incomplete':now.kind==='undo')&&'enabled' in now&&now.enabled;
  if(!offered||!this.build.canAct()||c.s.uncertain||c.s.busy){
   if(source){const blocked=undoPressBlock(c.s,this.build.online?.()??true);this.openedFrom=source;if(blocked)this.set(c.key,{phase:'blocked',blocked,...(op?{op}:{})});}
   return;}
  this.openedFrom=source??null;this.opened={taskId:c.task.id,key:c.key};this.set(c.key,op?{phase:'confirming',op}:{phase:'confirming'});}
 cancel(){const c=this.current();if(c&&this.phase()?.phase==='confirming'){this.opened=null;this.openedFrom=null;this.set(c.key,{phase:'idle'});}}
 /** The confirmed click: exactly one request (Undo, Resume or Abandon) for this task and digest. */
 async confirm(){
  const c=this.current(),e=this.phase(),now=this.control();if(!c||!e||this.running||e.phase!=='confirming'||now.kind!=='confirm')return;
  const op=e.op,action=op?ACTION[op]:ACTION.undo,{task,digest,key}=c,view=observedTask(c.s.task) as object;
  this.running=true;this.opened=null;this.set(key,op?{phase:'undoing',op}:{phase:'undoing'});
  const refused=(stale:boolean):Entry=>({phase:'refused',...(op?{op}:{}),...(stale?{stale:true as const}:{})});
  try{
   this.build.prepareAction(action);const review=this.build.getSnapshot().review;
   if(review?.action!==action||review.id!==task.id||review.digest!==digest){if(review)this.build.dismissReview();this.set(key,refused(true));return;}
   const ok=await this.build.confirmAction();
   const s=this.build.getSnapshot();
   if(s.review&&!s.busy)this.build.dismissReview();
   if(s.uncertain&&s.uncertain.id===task.id&&s.uncertain.action===action){this.set(key,{phase:'unconfirmed'});return;}
   // CR L-2: success only from the confirmed receipt the controller returns. A definite refusal shows a fixed line
   // (never server text); only the client's own pre-send check is shown as stale.
   if(ok!==true){this.set(key,refused(s.error===UNDO_COPY.stale));return;}
   this.set(key,{phase:op==='abandon'?'abandoned':'undone',view});
  }finally{this.running=false;}
 }
}
/** Keyboard for an open confirm: Escape cancels (true = handled, default prevented). Every other key, Return included,
 * is left to the focused button's native activation (CR MED-3), so Cancel's own click is never blocked. */
export function undoConfirmKey(key:string,flow:Pick<UndoApplyFlow,'cancel'>){
 if(key==='Escape'){flow.cancel();return true;}
 return false;
}
/** CR L-4: where focus goes when the control changes: Cancel when a confirm opens; back to the control that opened it after Cancel. */
export function undoFocusTarget(previous:UndoControl['kind']|null,next:UndoControl['kind'],cancelled:boolean):'cancel'|'trigger'|null{
 if(next==='confirm'&&previous!=='confirm')return 'cancel';
 if(previous==='confirm'&&(next==='undo'||next==='incomplete')&&cancelled)return 'trigger';
 return null;
}
