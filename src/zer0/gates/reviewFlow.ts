/**
 * A7 Review/Apply flow. Memory only; Coding owns every durable fact.
 *
 * Rules (plan v3 §2 A7, §3c FLAG 1, §5b row 5):
 *  - Both existing server gates are reused UNCHANGED through BuildController:
 *    prepareAction('review') + confirmAction()  -> approve with the digest,
 *    prepareAction('apply')  + confirmAction()  -> merge with the digest.
 *  - Approve/Apply are enabled only once this exact digest's diff was shown.
 *  - Unknown is never success: an unconfirmed outcome locks that approval for good
 *    (no button, nothing resent). Nothing retries by itself.
 *  - applyMode 'review' (shipped): Approve, then Apply, as two explicit clicks.
 *    applyMode 'oneStep' (not exposed): one confirm sends approve, then merge.
 */
import type {BuildState} from '../state/buildController';
import type {ApplyMode} from './applyMode';
export const shortDigest=(digest:string|null|undefined)=>digest?digest.slice(0,7):'';
/** diffSeenDigest owner: true for a digest once every changed file was rendered. */
export class DiffSeenTracker{
 private digest:string|null=null;private expected=new Set<string>();private shown=new Set<string>();private complete=false;
 private listeners=new Set<()=>void>();private seen:string|null=null;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 getSnapshot=()=>this.seen;
 private emit(){const next=this.complete&&this.digest&&[...this.expected].every(path=>this.shown.has(path))?this.digest:null;if(next!==this.seen){this.seen=next;this.listeners.forEach(l=>l());}}
 /** Bind the file list of one fully read candidate to its digest. A new digest resets. */
 begin(digest:string|null,paths:readonly string[]){
  if(digest!==this.digest||!sameSet(this.expected,paths)){this.digest=digest;this.expected=new Set(paths);this.shown=new Set();}
  this.complete=!!digest&&paths.length>0;this.emit();
 }
 /** A file card (diff, deletion, truncated or binary notice) was rendered for this digest. */
 markShown(digest:string,path:string){if(digest!==this.digest||!this.expected.has(path))return;this.shown.add(path);this.emit();}
 /** Changed-file paths of the fully read candidate for this digest, or null if not read yet. */
 filesFor(digest:string|null|undefined){return digest&&this.complete&&digest===this.digest?[...this.expected]:null;}
 reset(){this.digest=null;this.expected=new Set();this.shown=new Set();this.complete=false;this.emit();}
 seenFor(digest:string|null|undefined){return !!digest&&this.seen===digest;}
}
const sameSet=(a:Set<string>,b:readonly string[])=>a.size===b.length&&b.every(v=>a.has(v));

export type FlowPhase='idle'|'confirming'|'approving'|'applying'|'applied'|'unconfirmed'|'refused';
export interface FlowEntry{phase:FlowPhase;reason?:string;unconfirmedGate?:'approve'|'merge'}
/** The subset of BuildController the flow uses; the real controller satisfies it unchanged. */
export interface BuildGates{
 getSnapshot():BuildState;canAct():boolean;online?():boolean;captureApprovalVisit():()=>boolean;
 prepareAction(action:'review'|'apply'|'undo'|'undo-resume'|'undo-abandon',runId?:string,selectedPaths?:readonly string[]):void;
 confirmAction():Promise<boolean|void>;dismissReview():void;
 loadResult():Promise<void>;revealResult():Promise<void>;
}
export const flowKey=(taskId:string,digest:string)=>`${taskId}\u0000${digest}`;
export type PrimaryControl=
 |{kind:'none'}
 |{kind:'review-first'}
 |{kind:'approve';enabled:boolean}
 |{kind:'apply';enabled:boolean;files:number}
 |{kind:'confirm';files:number;deletions:number}
 |{kind:'busy';label:'approving'|'applying'}
 |{kind:'applied';filesUnconfirmed:boolean}
 |{kind:'unconfirmed';gate:'approve'|'merge'}
 |{kind:'auto-waiting'}
 |{kind:'read-only'};
export class ReviewApplyFlow{
 private entries=new Map<string,FlowEntry>();private listeners=new Set<()=>void>();private version=0;private running=false;
 /** 'Approve for me': each draft digest is attempted at most once, ever (never resent). */
 private autoAttempted=new Set<string>();private autoExcluded=new Set<string>();private autoAborted=new Set<string>();private waking=false;private resultFailed=new Set<string>();
 /** CR R1: task ids this flow saw RUNNING while 'Approve for me' was on. Only these may be auto-applied when they finish. */
 private watched=new Set<string>();
 constructor(private readonly build:BuildGates,private readonly seen:DiffSeenTracker,private readonly mode:()=>ApplyMode,private readonly stillOn:()=>boolean=()=>true){}
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 getSnapshot=()=>this.version;
 private set(key:string,entry:FlowEntry){const old=this.entries.get(key);if(old?.phase==='unconfirmed')return;this.entries.set(key,entry);this.version++;this.listeners.forEach(l=>l());}
 private current(){const s=this.build.getSnapshot(),task=s.task;if(!task?.bindingDigest)return null;return {s,task,digest:task.bindingDigest,key:flowKey(task.id,task.bindingDigest)};}
 entry(taskId:string,digest:string):FlowEntry{
  const stored=this.entries.get(flowKey(taskId,digest));if(stored)return stored;
  const u=this.build.getSnapshot().uncertain;
  // An outcome left unknown by any surface also locks this approval.
  if(u&&u.id===taskId&&(u.action==='review'||u.action==='apply'))return {phase:'unconfirmed',unconfirmedGate:u.action==='review'?'approve':'merge'};
  return {phase:'idle'};
 }
 /** True while 'Approve for me' still owns this draft (not yet attempted, not excluded, not aborted). */
 private autoOwns(taskId:string,key:string){return this.mode()==='auto'&&this.watched.has(taskId)&&!this.autoExcluded.has(key)&&!this.autoAborted.has(taskId)&&!this.autoAttempted.has(key);}
 /** Manual mode for this draft: 'auto' falls back to a visible Review once it no longer owns the draft. */
 private manualMode(){const m=this.mode();return m==='auto'?'review':m;}
 wasAutoAborted(taskId:string){return this.autoAborted.has(taskId);}
 /** Switch turned on: a draft already waiting is left for the user (only the NEXT ready draft is auto-applied). */
 excludeCurrent(){const c=this.current();if(c&&['review_ready','approved'].includes(c.task.status))this.autoExcluded.add(c.key);this.version++;this.listeners.forEach(l=>l());}
 /** Called on every Coding observation. Sends nothing unless 'Approve for me' is on and the draft is ready, exact and not yet attempted. */
 /** Records a running draft while the switch is on (called on every observation). */
 observe(){const t=this.build.getSnapshot().task;if(t&&t.active&&!t.save&&this.mode()==='auto')this.watched.add(t.id);}
 /** Switch turned off: forget what was watched, so turning it on later never adopts a draft that was waiting. */
 forgetWatched(){this.watched.clear();}
 wake(){this.observe();if(this.waking)return;this.waking=true;queueMicrotask(()=>{this.waking=false;void this.autoTick();});}
 async autoTick(){
  this.observe();
  if(this.mode()!=='auto'||this.running)return;
  const c=this.current();if(!c)return;const s=this.build.getSnapshot();
  if(c.task.save||c.task.status!=='review_ready'||c.task.active||s.stale||s.uncertain||s.busy||!this.build.canAct()||!this.autoOwns(c.task.id,c.key)||this.entry(c.task.id,c.digest).phase!=='idle')return;
  // CR R2: re-read the stored switch right before the first gate; if another window turned it off, send nothing.
  if(!this.stillOn())return;
  const {task,digest,key}=c,stillHere=this.build.captureApprovalVisit();this.autoAttempted.add(key);
  const ok=await this.gate('review',task.id,digest);if(!ok)return;
  const after=this.build.getSnapshot().task;if(after?.id!==task.id)return;
  // A digest change mid-flight aborts: no merge; the new draft goes back to a visible Review.
  if(after.bindingDigest!==digest){this.autoAborted.add(task.id);this.version++;this.listeners.forEach(l=>l());return;}
  if(after.status!=='approved'||after.active||after.save||!stillHere()||!this.build.canAct())return;
  if(!this.watched.has(task.id)||this.autoExcluded.has(key)||!this.stillOn())return;
  await this.gate('apply',task.id,digest);
 }
 /** What the panel shows as its single primary control. */
 primary(files:number,deletions:number):PrimaryControl{
  const c=this.current(),s=this.build.getSnapshot();
  if(!s.task||s.task.active)return {kind:'none'};
  // The result-file check (loadResult) is separate from the apply outcome: its error or timeout never changes 'applied'.
  const filesUnconfirmed=!s.resultLoading&&s.result?.state!=='applied'&&(!!s.resultError||this.resultFailed.has(s.task.id));
  if(s.task.status==='merged')return {kind:'applied',filesUnconfirmed};
  if(!c)return ['review_ready','approved'].includes(s.task.status)?{kind:'none'}:{kind:'read-only'};
  const e=this.entry(c.task.id,c.digest);
  if(e.phase==='unconfirmed')return {kind:'unconfirmed',gate:e.unconfirmedGate??'merge'};
  if(e.phase==='approving'||e.phase==='applying')return {kind:'busy',label:e.phase};
  if(e.phase==='applied')return {kind:'applied',filesUnconfirmed};
  if(!['review_ready','approved'].includes(c.task.status)||c.task.active)return {kind:'read-only'};
  if(c.task.status==='review_ready'&&this.autoOwns(c.task.id,c.key))return {kind:'auto-waiting'};
  const seen=this.seen.seenFor(c.digest),usable=seen&&this.build.canAct()&&!s.uncertain;
  if(!seen)return {kind:'review-first'};
  if(e.phase==='confirming')return {kind:'confirm',files,deletions};
  if(c.task.status==='review_ready'&&this.manualMode()==='review')return {kind:'approve',enabled:usable};
  return {kind:'apply',enabled:usable,files};
 }
 /** review mode, review_ready: the visible Review gate (approve with digest). */
 async approve(selectedPaths?:readonly string[]){
  const c=this.current();
  if(!c||this.manualMode()!=='review'||this.autoOwns(c.task.id,c.key)||c.task.status!=='review_ready'||!this.seen.seenFor(c.digest))return;
  if(selectedPaths){
   const shown=this.seen.filesFor(c.digest);
   if(!shown||!selectedPaths.length||selectedPaths.length>=shown.length
    ||new Set(selectedPaths).size!==selectedPaths.length||!selectedPaths.every(path=>shown.includes(path)))return;
  }
  await this.gate('review',c.task.id,c.digest,selectedPaths);
 }
 /** Opens the in-place confirm. Never sends anything by itself. */
 requestApply(){const c=this.current();if(!c||!this.seen.seenFor(c.digest)||this.entry(c.task.id,c.digest).phase!=='idle'&&this.entry(c.task.id,c.digest).phase!=='refused')return;
  if(c.task.status==='approved'||c.task.status==='review_ready'&&this.manualMode()==='oneStep')this.set(c.key,{phase:'confirming'});}
 cancel(){const c=this.current();if(c&&this.entry(c.task.id,c.digest).phase==='confirming')this.set(c.key,{phase:'idle'});}
 /** The confirmed click: (oneStep) approve then merge, or (review) merge. Each gate is sent at most once. */
 async confirm(){
  const c=this.current();if(!c||this.entry(c.task.id,c.digest).phase!=='confirming'||!this.seen.seenFor(c.digest))return;
  const {task,digest}=c;
  if(task.status==='review_ready'){if(this.manualMode()!=='oneStep')return;const ok=await this.gate('review',task.id,digest);if(!ok)return;
   const after=this.build.getSnapshot().task;
   // Merge only on a fresh, exact approved observation of the same digest; otherwise stop at "Approved".
   if(after?.id!==task.id||after.status!=='approved'||after.bindingDigest!==digest||!this.seen.seenFor(digest))return;}
  else if(task.status!=='approved')return;
  await this.gate('apply',task.id,digest);
 }
 private async gate(action:'review'|'apply',taskId:string,digest:string,selectedPaths?:readonly string[]):Promise<boolean>{
  const key=flowKey(taskId,digest);if(this.running||this.entry(taskId,digest).phase==='unconfirmed')return false;
  this.running=true;this.set(key,{phase:action==='review'?'approving':'applying'});
  try{
   if(selectedPaths)this.build.prepareAction(action,undefined,selectedPaths);else this.build.prepareAction(action);
   const review=this.build.getSnapshot().review;
   if(review?.action!==action||review.id!==taskId||review.digest!==digest){if(review)this.build.dismissReview();this.set(key,{phase:'refused',reason:'not available'});return false;}
   await this.build.confirmAction();
   const s=this.build.getSnapshot();
   // confirmAction can decline before sending (e.g. a read went stale); clear its latch so no dialog lingers.
   if(s.review&&!s.busy)this.build.dismissReview();
   if(s.uncertain&&s.uncertain.id===taskId&&s.uncertain.action===action){this.set(key,{phase:'unconfirmed',unconfirmedGate:action==='review'?'approve':'merge'});return false;}
   // BuildController sets a notice only on a confirmed receipt; a definite refusal leaves it empty.
   if(!s.notice){this.set(key,{phase:'refused',reason:s.error??'not confirmed'});return false;}
   this.set(key,{phase:action==='review'?'idle':'applied'});
   // Read the written files separately; a rejection or timeout is shown as its own line, never as the apply outcome.
   if(action==='apply')void this.build.loadResult().catch(()=>{this.resultFailed.add(taskId);this.version++;this.listeners.forEach(l=>l());});
   return true;
  }finally{this.running=false;}
 }
 async showInFinder(){const s=this.build.getSnapshot();if(s.task?.status!=='merged')return;if(s.result?.state!=='applied'){try{await this.build.loadResult();}catch{this.resultFailed.add(s.task.id);}if(this.build.getSnapshot().result?.state!=='applied'){this.version++;this.listeners.forEach(l=>l());return;}}await this.build.revealResult();}
}
export function confirmCopyParts(files:number,deletions:number,folder:string){return {files,deletions,folder,focusCancel:deletions>0};}
