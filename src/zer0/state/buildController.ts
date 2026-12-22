import {exactPanelSource,targetStillCurrent,type FileTarget} from '../filePanel/filePanelState';
import {SECURITY_REFUSAL,securityFailureMessage,type CodingSecurityView} from '../../../shared/codingSecurity';
import type {CodingReviewView} from '../../../shared/codingReviewView';
import {BUILD_HTML_PREVIEW_DISABLED} from '../../../shared/buildObservation';
export const BUILD_RESULT_LINK_STALE='This file link no longer matches the saved source. Read the current result files.';
export const BUILD_RESULT_SUPERSEDED='A later revision replaced this version. Open current files from the latest result.';
import {BuildClient,BuildRefusal} from '../api/buildClient';
import type {BuildProjectView,BuildTaskRow,BuildTaskView,BuildStepView,BuildRunView,BuildTaskPage,BuildResultView} from '../../../shared/buildObservation';
import type {NavigationController} from './presentation';
import type {PollClock} from './activityController';
import {RESULT_VERIFY_TIMEOUT_MS} from '../review/verifyTimeout';
import {REVIEW_COPY} from '../review/reviewCopy';
import {UNDO_COPY} from '../gates/undoCopy';
import {undoObservation} from '../gates/undoState';
import {CODEX_COPY} from '../chat/codexCopy';
import {BUILD_NOTICE_COPY} from './buildNoticeCopy';
import {FOREIGN_FOLDER_OK_COPY,cancelForeignFolderOk as clearForeignFolderOkSession,confirmForeignFolderOk as stampForeignFolderOk,projectForForeignFolderOk,shouldShowForeignFolderOk} from '../build/foreignFolderOk';
import {markElapsedOnly} from './observedTask';
import {GATES_COPY} from '../gates/gatesCopy';
/** B16: the client's own pre-send refusal (the flow shows it as the stale line) and the fixed line for every other Undo error. */
export const UNDO_STALE=UNDO_COPY.stale,UNDO_ERROR=UNDO_COPY.refused;
const folderBasename=(path:string)=>path.split('/').filter(Boolean).at(-1)??path;
/** The project folder name shown in review and Undo copy (name, else path basename; never a full path). */
export function projectFolderName(state:BuildState){
 const project=state.projects.find(row=>row.id===(state.task?.projectId??state.projectId));
 return project?.name||(project?.path?folderBasename(project.path):'')||(state.result?.directory?folderBasename(state.result.directory):'')||GATES_COPY.folderFallback;
}
export type BuildAction='create'|'stop'|'dispose'|'continue'|'continue-more-steps'|'retire'|'review'|'apply'|'discard'|'preview'|'undo'|'undo-resume'|'undo-abandon';
/** B16: Undo and the two ways out of a half-finished Undo. Same pre-checks, fixed copy, one send, never resent. */
export const UNDO_ACTIONS=['undo','undo-resume','undo-abandon'] as const;
export type UndoAction=typeof UNDO_ACTIONS[number];
export const isUndoAction=(action:string):action is UndoAction=>(UNDO_ACTIONS as readonly string[]).includes(action);
/** The server Undo state each action needs on the task view: a first Undo only with none; Resume/Abandon only half-finished. */
const UNDO_NEEDS={'undo':'none','undo-resume':'undo-incomplete','undo-abandon':'undo-incomplete'} as const;
/** The task and server Undo state allow this Undo action (applied, settled, exact digest, this project). */
function undoAllowed(action:UndoAction,task:BuildTaskView|null,projectId:string|null){return !!task&&task.status==='merged'&&!task.active&&!!task.bindingDigest&&task.projectId===projectId&&undoObservation(task)===UNDO_NEEDS[action];}
export interface BuildState {
 security?:CodingSecurityView|null;securityPending?:boolean;securityStopping?:boolean;securityError?:string|null;
 advisory?:CodingReviewView|null;advisoryPending?:boolean;advisoryError?:string|null;
 history?:Record<string,BuildState>;otherTaskActive?:boolean;activeConversationIds?:readonly string[];
 projects:BuildProjectView[];tasks:BuildTaskRow[];catalogCursor:string|null;projectId:string|null;taskId:string|null;
 task:BuildTaskView|null;steps:BuildStepView[];runs:BuildRunView[];revision:string|null;cursor:string|null;
 loading:boolean;catalogLoading:boolean;catalogLoaded:boolean;catalogError:string|null;stale:boolean;error:string|null;busy:boolean;
 review:{action:BuildAction;id:string|null;discardRefusal?:string;runId?:string;digest?:string;projectId?:string;destination?:string;name?:string;moreSteps?:number;selectedPaths?:readonly string[]}|null;
 uncertain:{action:string;id:string|null}|null;notice:string|null;draft:string;destination:string;name:string;
 result?:BuildResultView|null;resultLoading?:boolean;resultError?:string|null;
 /** Set when the result read timed out (RESULT_VERIFY_TIMEOUT_MS): unconfirmed, never success; no automatic retry. */
 resultTimedOut?:string|null;selectedFile?:string|null;
 /** B7: session stamps / dismissals for the foreign-folder instructions OK sheet. Never a grant. */
 instructionsOwnerOkIds?:string[];foreignFolderOkDismissedIds?:string[];foreignFolderOkError?:string|null;foreignFolderOkPending?:boolean;
 diff:string;diffCursor:string|null;diffLoading:boolean;diffRevision:string|null;
 /** Codex pass: the last candidate (diff) read's own failure, so a dropped read is never mistaken for one. */
 diffError?:string|null;
}
export function buildRunLabel(run:BuildRunView):string {
 if(run.state==='unknown')return 'UNKNOWN · unresolved';
 if(run.state==='released')return `Released · historical result ${run.result?.status??'unknown'}`;
 if(run.state!=='settled')return `${run.state} · settlement pending`;
 if(run.result?.status==='passed'&&run.result.settlement==='confirmed_foreground'&&run.result.exitCode===0)return 'Command exited 0 · settled';
 if(run.result?.status==='failed')return 'Command failed · settled';
 return `${run.result?.status??'UNKNOWN'} · settled`;
}
const timers:PollClock={set:(callback,ms)=>setTimeout(callback,ms),clear:timer=>clearTimeout(timer)};
/** B2 (BE 67cad67, B2-NOTES client items): the task view follows a bounded long-poll of GET /coding/build/task.
 *  - wait: the server clamps to 10 s; the transport bound is wait + 5 s (BuildClient.task).
 *  - the next poll goes out right after a reply; after a changed page at least ~100 ms later (UI updates about 10/s);
 *    after an unchanged reply that came back in under 1 s, 1 s later (no hot loop); errors back off 2 s, 4 s … 10 s. */
export const BUILD_LONG_POLL_WAIT_MS=10000,BUILD_POLL_MIN_GAP_MS=100,BUILD_POLL_FAST_REPLY_MS=1000;
/** B2 r2 (Design): the fixed 'Build updates aren't working' line needs this many failed task reads in a row (the
 * existing consecutive-failure counter, reset by any successful read). One dropped poll never shows it. */
export const BUILD_POLL_FAILURES_FOR_LINE=3;
const message=(error:unknown)=>error instanceof Error?error.message:'Build source unavailable.';
type BuildVisit={conversationId:string;draftId:string;access:string};
type RetainedBuild=Pick<BuildState,'steps'|'runs'|'revision'|'cursor'|'diff'|'diffCursor'|'diffRevision'|'result'>
 & {task:BuildTaskView;visit:BuildVisit};
function sameVisit(task:BuildTaskView,visit:BuildVisit){
 const draft=task.draft;
 return !!draft&&draft.conversationId===visit.conversationId&&draft.id===visit.draftId&&draft.access===visit.access;
}
function sameObservation(task:BuildTaskView,previous:BuildTaskView,visit:BuildVisit){
 return task.id===previous.id&&task.projectId===previous.projectId&&sameVisit(task,visit)
  &&task.active===previous.active&&task.status===previous.status&&task.bindingDigest===previous.bindingDigest
  &&task.draft?.headId===previous.draft?.headId;
}

/** A saved website is bound to its commit. Reversing a later save creates another commit,
 * even if the original page bytes return. Also fence a historical read that arrives late. */
function websiteAfterSave(entry:BuildState,before:BuildTaskView|null,task:BuildTaskView|null){
 const prior=entry.task;
 if(!entry.result?.website||entry.result.state!=='applied'||prior?.status!=='merged'||!prior.savedVersion
  ||task?.status!=='merged'||!task.savedVersion||!task.draft||prior.id===task.id||prior.projectId!==task.projectId
  ||prior.draft?.conversationId!==task.draft.conversationId||prior.draft.access!==task.draft.access
  ||prior.savedVersion.commit===task.savedVersion.commit)return entry;
 // A later, fresh verification is authoritative. Only invalidate reads that precede this save or reversal.
 if(before?.savedVersion?.commit===task.savedVersion.commit&&before.undo?.state===task.undo?.state)return entry;
 return {...entry,result:null,selectedFile:null,resultError:CODEX_COPY.activity.earlierWebsite};
}

/** Memory-only selection, projections and action latches. Coding owns all durable facts. */
export class BuildController {
 private securityRequest:AbortController|null=null;
 private advisoryRequest:AbortController|null=null;
 private activeTasks=new Set<string>();
 private workingVisits=new Map<string,{visit:BuildVisit;observed:boolean}>();
 private observationEpoch=0;
 private activityReads=new Map<string,object>();
 private sourceRecovery:Promise<void>|null=null;
 private historyRead=0;
 private visit:BuildVisit|null=null;
 private retained=new Map<string,RetainedBuild>();
 private state:BuildState={projects:[],tasks:[],catalogCursor:null,projectId:null,taskId:null,task:null,steps:[],runs:[],revision:null,cursor:null,loading:false,catalogLoading:false,catalogLoaded:false,catalogError:null,stale:false,error:null,busy:false,review:null,uncertain:null,notice:null,draft:'',destination:'',name:'',diff:'',diffCursor:null,diffLoading:false,diffRevision:null,result:null,resultLoading:false,resultError:null,selectedFile:null};
 private listeners=new Set<()=>void>();private unsubscribe:(()=>void)|null=null;private generation=0;private resultToken=0;private resultRequest:AbortController|null=null;private resultTimer:ReturnType<typeof setTimeout>|null=null;private request:AbortController|null=null;private timer:ReturnType<typeof setTimeout>|null=null;private visible=true;private wasOnline=false;private failures=0;
 /** B2: the request in flight is a background poll (abortable by any explicit read, a task change, hide or unmount). */
 private polling=false;private lastRead:{started:number;changed:boolean}|null=null;
 /** B2: listener notifications held while one reply is folded, so each reply is one UI update. */
 private batching=false;private dirty=false;
 /** r3 CR LOW-2: set after a confirmed Undo-family receipt until the next successful read; read errors stay quiet. */
 private quietReread=false;private continued=new Set<string>();private opened=false;private conversationMode=false;
 constructor(private readonly navigation:NavigationController,private readonly client=new BuildClient(),private readonly clock=timers,private readonly now:()=>number=()=>Date.now()){}
 setConversationMode(value:boolean){if(!value)this.clearAdvisory();this.conversationMode=value;this.schedule();}
 clearSelection(){if(!this.state.busy)this.select(null);}
 async stopCurrent(){if(this.state.securityPending){
  const id=this.state.taskId!;this.update({security:null,securityStopping:true,securityError:'Stop requested; waiting for Coding settlement.'});this.securityRequest?.abort();
  try{await this.client.control('cancel',{id});await this.refresh();}catch{this.update({securityError:'Stop outcome unconfirmed. Refresh Coding status.'});}return;
 }if(this.state.advisoryPending){this.clearAdvisory('Stop requested. No advisory report will be shown.');return;}if(!this.canStop())return;const id=this.state.taskId!;await this.mutation('stop',id,()=>this.client.control('cancel',{id}));}
 getSnapshot=()=>this.state;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 // B2: a patch that changes nothing keeps the snapshot (an unchanged long-poll reply re-renders nothing).
 private update(patch:Partial<BuildState>){const state=this.state as unknown as Record<string,unknown>;if(Object.entries(patch).every(([k,v])=>Object.hasOwn(state,k)&&Object.is(state[k],v)))return;this.state={...this.state,...patch};if(this.batching){this.dirty=true;return;}this.listeners.forEach(listener=>listener());}
 private flush(){this.batching=false;if(this.dirty){this.dirty=false;this.listeners.forEach(listener=>listener());}}
 /** B2: ends a background poll in flight (not an explicit read). Nothing is reported: a dropped poll is not an outcome. */
 private abortPoll(){if(!this.request||!this.polling)return;this.request.abort();this.request=null;this.polling=false;this.update({loading:false});}
 online(){return this.navigation.getSnapshot().connection.status==='online';}
 private canActFromObservation(){const nav=this.navigation.getSnapshot();return this.online()&&nav.connection.observation?.serviceAdmissionOpen===true&&!this.state.busy&&!this.state.advisoryPending&&!this.state.securityPending&&!this.state.stale&&(!this.state.task?.draft||this.state.task.draft.headId===this.state.task.id);}
 canAct(){return this.canActFromObservation()&&!this.state.loading;}
 /** Fence the second half of one automatic Review/Apply against a different visit,
  * including reconnect or disposal followed by another view of the same task. */
 captureApprovalVisit(){
  const generation=this.generation,original=this.state.task;
  return ()=>{
   const task=this.state.task;
   if(generation!==this.generation||!original||!task||task.id!==original.id||task.projectId!==original.projectId)return false;
   const draft=original.draft;
   return (!this.visit||sameVisit(task,this.visit))&&(!draft?!task.draft:
    task.draft?.id===draft.id&&task.draft.revision===draft.revision&&task.draft.conversationId===draft.conversationId
    &&task.draft.access===draft.access&&task.draft.headId===task.id);
  };
 }
 // A read in flight does not invalidate an otherwise current, exact Stop target.
 canStop(){if(this.state.securityPending)return this.online();if(this.state.advisoryPending)return this.online();return this.canActFromObservation()&&this.state.task?.active===true&&this.state.task.id===this.state.taskId;}
 canSubmit(){return this.canAct()&&!!this.state.projectId&&!!this.state.draft.trim()&&!this.state.task?.active&&!this.state.uncertain;}
 canContinue(){const task=this.state.task;return this.canAct()&&!!task?.interruption&&!task.active&&!task.successors.length&&!this.continued.has(task.id)&&!this.state.uncertain;}
 /** B11: step-budget Continue-with-N when the observation offers it (no interruption required). */
 canContinueWithMoreSteps(){const task=this.state.task,more=task?.continueWithMoreSteps;return this.canAct()&&!!more?.offered&&Number.isSafeInteger(more.defaultSteps)&&more.defaultSteps>0&&!task!.active&&!task!.successors.length&&!this.continued.has(task!.id)&&!this.state.uncertain;}
 attach=()=>{if(this.unsubscribe)return;this.unsubscribe=this.navigation.subscribe(this.observe);this.observe();};
 // Retired result reads cannot clear their own loading flag after generation changes.
 private retiredResultReads(){return {resultLoading:false,history:Object.fromEntries(Object.entries(this.state.history??{}).map(([id,entry])=>[id,{...entry,resultLoading:false,stale:!!entry.task}]))};}
 private publishWorkingVisits(){
  const ids=[...new Set([...this.workingVisits.values()].filter(value=>value.observed).map(value=>value.visit.conversationId))].sort();
  if(this.state.activeConversationIds?.length===ids.length&&ids.every((id,index)=>id===this.state.activeConversationIds?.[index]))return;
  this.update({activeConversationIds:ids});
 }
 private clearRetained(){
  this.observationEpoch++;this.retained.clear();this.workingVisits.clear();this.activityReads.clear();this.publishWorkingVisits();
 }
 private rememberBuild(){
  const visit=this.visit;
  if(!visit||this.state.stale||this.state.uncertain||!this.online())return;
  for(const source of [...Object.values(this.state.history??{}),this.state]){
   const task=source.task,draft=task?.draft;
   if(!task||!draft||draft.conversationId!==visit.conversationId||draft.access!==visit.access)continue;
   this.retained.delete(task.id);
   if(source.stale||source.uncertain||!source.revision)continue;
   const {revision,steps,runs,cursor,diff,diffCursor,diffRevision,result}=source;
   this.retained.set(task.id,{task,visit:{...visit,draftId:draft.id},revision,steps,runs,cursor,diff,diffCursor,diffRevision,result});
  }
  while(this.retained.size>24)this.retained.delete(this.retained.keys().next().value!);
 }
 private observe=()=>{const nav=this.navigation.getSnapshot(),online=this.online();if(!online){this.clearRetained();this.clearAdvisory();this.generation++;this.request?.abort();this.request=null;this.polling=false;this.clearTimer();if(this.state.task||this.state.loading||this.state.diffLoading||Object.keys(this.state.history??{}).length)this.update({loading:false,...this.retiredResultReads(),diffLoading:false,stale:!!this.state.task});}else if(!this.wasOnline&&nav.screen==='build'){void this.open();}else if(nav.screen==='build'&&!this.opened){void this.open();}this.wasOnline=online;this.schedule();};
 setVisible(visible:boolean){this.visible=visible;if(!visible){this.clearTimer();this.abortPoll();}else this.schedule();}
 private clearTimer(){if(this.timer)this.clock.clear(this.timer);this.timer=null;}
 /** B2: a mounted, visible, online Build view (or the conversation) with a selected task keeps one long-poll going. */
 private pollable(){return !!this.unsubscribe&&this.visible&&this.online()&&(this.conversationMode||this.navigation.getSnapshot().screen==='build')&&!!this.state.taskId;}
 private schedule(){this.clearTimer();if(!this.pollable()){this.abortPoll();return;}if(this.request||this.state.loading)return;
  const last=this.lastRead,delay=this.failures?Math.min(10000,2000*this.failures):this.state.cursor?50:!last||last.changed?BUILD_POLL_MIN_GAP_MS:this.now()-last.started<BUILD_POLL_FAST_REPLY_MS?BUILD_POLL_FAST_REPLY_MS:0;
  this.timer=this.clock.set(()=>{this.timer=null;void this.read({background:true});},delay);}
 async open(){if(!this.online())return;this.opened=true;await this.loadCatalog();if(!this.state.destination){try{const value=await this.client.destination();if(typeof value.path==='string'&&value.scope==='app')this.update({destination:value.path});}catch(error){this.update({error:message(error)});}}if(this.state.taskId)await this.refresh();}
 async loadCatalog(more=false){if(!this.online()||this.state.catalogLoading)return;this.update({catalogLoading:true});try{const result=await this.client.catalog(more?this.state.catalogCursor:null);if(result.version!==1||!Array.isArray(result.projects)||!Array.isArray(result.tasks)||result.projects.length>80||result.tasks.length>80)throw new Error('Invalid Build catalog.');const merge=<T extends{id:string}>(old:T[],rows:T[])=>[...new Map([...old,...rows].map(v=>[v.id,v])).values()];this.update({projects:more&&!result.reset?merge(this.state.projects,result.projects):result.projects,tasks:more&&!result.reset?merge(this.state.tasks,result.tasks):result.tasks,catalogCursor:result.nextCursor,catalogLoaded:true,catalogError:null,error:null});}catch(error){this.update({catalogError:message(error),error:message(error)});}finally{this.update({catalogLoading:false});}}
 /** Permissions reads its exact project without replacing the main catalog or its pagination. */
 async readProjectTools(projectId:string):Promise<BuildProjectView['readTools']>{
  const generation=this.generation,signal=AbortSignal.timeout(5000),seen=new Set<string>();
  let cursor:string|null=null;
  do{
   if(!this.online()||generation!==this.generation)return undefined;
   const page=await this.client.catalog(cursor,signal);
   if(!this.online()||generation!==this.generation||page.version!==1||!Array.isArray(page.projects)||page.projects.length>80)return undefined;
   const project=page.projects.find(row=>row.id===projectId);
   if(project)return project.readTools;
   cursor=page.nextCursor;
   if(!cursor||seen.has(cursor))return undefined;
   seen.add(cursor);
  }while(!signal.aborted);
 }
 selectProject(id:string){if(this.state.busy)return;this.select(null);this.update({projectId:id,review:null});}
 private select(id:string|null){if(this.state.task?.active)this.activeTasks.add(this.state.task.id);if(this.state.taskId===id)return;this.rememberBuild();this.visit=null;this.quietReread=false;this.polling=false;this.lastRead=null;
  // CR LOW (f0bf4a8f): failures on one task never count toward another task's Admin line or backoff.
  this.failures=0;this.clearAdvisory();this.generation++;this.fenceResult();this.update({resultTimedOut:null});this.request?.abort();this.request=null;this.clearTimer();this.update({notice:null,taskId:id,task:null,history:{},otherTaskActive:[...this.activeTasks].some(taskId=>taskId!==id),steps:[],runs:[],revision:null,cursor:null,loading:false,stale:false,error:null,review:null,diff:'',diffCursor:null,diffRevision:null,diffLoading:false,diffError:null,result:null,resultLoading:false,resultError:null,selectedFile:null});}
 async selectTask(id:string,visit?:BuildVisit){
  if(this.state.busy&&(!visit||id!==this.state.taskId))return;
  this.select(id);
  if(visit)this.visit=visit;
  await this.refresh();
 }
 private recordActivity(task:BuildTaskView){
  if(task.status==='merged'&&task.savedVersion){
   for(const [id,entry] of Object.entries(this.state.history??{})){
    const next=websiteAfterSave(entry,this.state.task,task);
    if(next!==entry)this.patchHistory(id,next);
   }
  }
  this.activityReads.delete(task.id);
  if(task.active){
   this.activeTasks.add(task.id);
   if(this.visit&&sameVisit(task,this.visit))this.workingVisits.set(task.id,{visit:this.visit,observed:true});
  }else{
   this.activeTasks.delete(task.id);
   this.workingVisits.delete(task.id);
  }
  this.publishWorkingVisits();
 }
 private fold(page:BuildTaskPage){if(page.id!==this.state.taskId||page.version!==1||typeof page.revision!=='string'||page.steps.length>20||page.runs.length>5)throw new Error('Invalid Build observation.');if(page.unchanged){
  // B2 + CR LOW (694dd684): an unchanged reply (a long-poll timeout included) is not a new observation. The task object
  // is kept; only a new elapsed time makes a copy, marked as the same observation (observedTask).
  const task=this.state.task;if(task?.active)this.recordActivity(task);if(task&&Number.isSafeInteger(page.elapsedMs)&&page.elapsedMs!>=0&&page.elapsedMs!==task.budget.elapsedMs){const next={...task,budget:{...task.budget,elapsedMs:page.elapsedMs!}};markElapsedOnly(next,task);this.update({task:next});}return;}const task=page.task??this.state.task;if(!task||task.id!==page.id)throw new Error('Missing Build task source.');this.recordActivity(task);const reset=page.reset||page.revision!==this.state.revision;if(page.revision!==this.state.revision&&(this.resultRequest||this.state.resultTimedOut)){this.fenceResult();this.update({resultLoading:false,resultTimedOut:null});}if(this.state.securityStopping&&!task.active)this.update({securityPending:false,securityStopping:false,securityError:'Security check stopped; no current report.'});if(reset)this.update({security:null,advisory:null,result:null,resultError:null,selectedFile:null});if(reset&&(this.state.task?.bindingDigest!==task.bindingDigest||this.state.task?.status==='failed'||task.status==='failed'))this.update({diff:'',diffCursor:null,diffRevision:null,diffError:null});const steps=new Map((reset?[]:this.state.steps).map(row=>[row.n,row]));const runs=new Map((reset?[]:this.state.runs).map(row=>[row.id,row]));for(const row of [...page.steps,...(task.latestStep?[task.latestStep]:[])])steps.set(row.n,row);for(const row of [...page.runs,...(task.latestRun?[task.latestRun]:[])]){runs.delete(row.id);runs.set(row.id,row);}if(task.successors.length)this.continued.add(task.id);
 // #63: a Stop whose outcome was unconfirmed is settled once the same task is observed cancelled (not active).
 const u=this.state.uncertain;const reconciledStop=u?.action==='stop'&&u.id===task.id&&task.status==='cancelled'&&!task.active;
 const reconciledContinue=task.successors.length>0&&(this.state.uncertain?.action==='continue'||this.state.uncertain?.action==='continue-more-steps')&&this.state.uncertain.id===task.id;this.update({...(reconciledContinue||reconciledStop?{uncertain:null}:{}),tasks:this.state.tasks.map(row=>row.id===task.id?{...row,status:task.status,updatedAt:task.updatedAt,continuedFrom:task.continuedFrom,successors:task.successors.map(s=>s.id)}:row),task,otherTaskActive:[...this.activeTasks].some(id=>id!==task.id),projectId:task.projectId,steps:[...steps.values()].sort((a,b)=>a.n-b.n),runs:[...runs.values()],revision:page.revision,cursor:page.nextCursor,stale:false,error:null});}
 // An owned read is independent of blocking presentation: retain a healthy task while polling it.
 // B2: an explicit read (actions, selection, Load more) is a plain read; it ends a background long-poll in flight first.
 async refresh(){await this.read({background:false});}
 /** B20: the read-only folder check; FolderCheckFlow (a press) is the only caller. */
 checkFolder(id:string,candidateDigest:string){return this.client.folderCheck(id,candidateDigest);}
 /** B8: mid-task steer / flip / cancel / Needs-you resume. Errors become fixed Admin one-liners (never raw server text). */
 async steer(id:string,text:string){try{await this.client.control('steer',{id,text});await this.refresh();}catch{throw new Error("Steer isn't working. Contact your Admin.");}}
 async askBetweenSteps(id:string,access:string,conversationId:string,text:string){
  const {task,stale}=this.state,draft=task?.draft;
  if(stale||task?.id!==id||!task.active||!task.questionInput||task.questionInput.pending
   ||draft?.conversationId!==conversationId||draft.access!==access||draft.headId!==id)throw new Error('Coding question unavailable.');
  const requestId=crypto.randomUUID();
  const receipt=await this.client.control('question',{id,access,conversationId,requestId,text});
  if(receipt?.id!==requestId)throw new Error('Coding question receipt unavailable.');
  if(this.state.taskId===id)await this.refresh();
 }
 async flipSteer(id:string,deliveryId?:string){try{await this.client.control('steer-flip',{id,...(deliveryId?{deliveryId}:{})});await this.refresh();}catch{throw new Error("Steer isn't working. Contact your Admin.");}}
 async cancelSteer(id:string,deliveryId?:string){try{await this.client.control('steer-cancel',{id,...(deliveryId?{deliveryId}:{})});await this.refresh();}catch{throw new Error("Steer isn't working. Contact your Admin.");}}
 async resumeNeedsYou(id:string,prompt?:string){try{await this.client.control('needs-you-resume',{id,confirm:true,...(prompt?{prompt}:{})});await this.refresh();}catch{throw new Error("Needs you isn't working. Contact your Admin.");}}

 /** Saved projections stay private until a fresh exact observation permits them again. */
 private recoverBuild(page:BuildTaskPage,cached:RetainedBuild,visit:BuildVisit){
  if(page.id!==cached.task.id||page.version!==1||page.revision!==cached.revision
   ||page.steps.length>20||page.runs.length>5||!sameVisit(cached.task,visit)
   ||!page.unchanged&&(!page.task||!sameObservation(page.task,cached.task,visit)))return null;
  return {task:page.unchanged?cached.task:page.task!,steps:cached.steps,runs:cached.runs,revision:page.revision,cursor:cached.cursor};
 }
 private async recoverBuildSource(cached:RetainedBuild,task:BuildTaskView){
  if(!cached.diff&&!cached.result)return;
  this.fenceResult();
  const request=new AbortController(),token=this.resultToken,generation=this.generation;
  this.resultRequest=request;
  const current=()=>token===this.resultToken&&generation===this.generation&&!this.state.stale
   &&this.state.taskId===task.id&&this.state.revision===cached.revision;
  this.update({resultLoading:true});
  try{
   const file=cached.result?.file?.path;
   const result=this.checkedResult(await this.client.result(task.id,file,request.signal),task.id,task,file,
    cached.result?.candidateDigest??task.bindingDigest??undefined);
   if(!current())return;
   if(cached.result&&result.revision!==cached.result.revision)throw Error(BUILD_RESULT_LINK_STALE);
   const diff=this.state.diff||this.state.diffLoading?{}:{diff:cached.diff,diffCursor:cached.diffCursor,diffRevision:cached.diffRevision};
   this.update({result,selectedFile:file??null,...diff});
  }catch(error){if(current())this.update({resultError:message(error)});}
  finally{
   if(this.resultRequest===request){this.resultRequest=null;this.update({resultLoading:false});}
  }
 }

 private async read({background}:{background:boolean}){const id=this.state.taskId;if(!id||!this.online())return;
  if(this.request){if(background||!this.polling)return;this.abortPoll();}
  if(this.state.loading)return;
  this.activityReads.delete(id);
  const generation=this.generation,request=new AbortController(),started=this.now();this.request=request;this.polling=background;this.clearTimer();this.update({loading:!this.state.task||this.state.stale});const active=()=>generation===this.generation&&this.state.taskId===id&&!request.signal.aborted;let changed=false;
  const visit=this.visit,cached=!this.state.task&&visit?this.retained.get(id):undefined;
  const eligible=cached&&visit&&sameVisit(cached.task,visit)?cached:undefined;
  try{let cursor=this.state.cursor,revision=cursor?null:eligible?.revision??this.state.revision;for(let count=0;count<4;count++){
   // B2: only a background poll waits, only on its first page, and never with a cursor (BuildClient drops it there).
   const page=await this.client.task(id,cursor,revision,request.signal,background&&count===0?BUILD_LONG_POLL_WAIT_MS:0);if(!active())return;
   if(visit&&!page.unchanged&&(page.task?!sameVisit(page.task,visit):!this.state.task||!sameVisit(this.state.task,visit)))throw new Error('Draft association could not be verified.');
   if(count===0&&eligible&&visit){
    const recovered=this.recoverBuild(page,eligible,visit);
    this.retained.delete(id);
    if(recovered){
     this.batching=true;
     this.update({...recovered,projectId:recovered.task.projectId,stale:false,error:null});
     this.recordActivity(recovered.task);
     if(page.unchanged)this.fold(page);
     const source=this.recoverBuildSource(eligible,recovered.task);
     this.sourceRecovery=source;
     void source.finally(()=>{if(this.sourceRecovery===source)this.sourceRecovery=null;});
     changed=true;break;
    }
    if(page.unchanged)throw new Error(CODEX_COPY.live.observationUnavailable);
   }
   this.batching=true;this.fold(page);if(!page.unchanged)changed=true;cursor=page.nextCursor;revision=null;if(!cursor)break;this.flush();}
   this.failures=0;this.quietReread=false;this.update({stale:false,error:null});}
  catch(error){if(active()){this.failures++;
   const previous=this.workingVisits.get(id);
   if(previous){this.workingVisits.set(id,{...previous,observed:false});this.publishWorkingVisits();}
   // B2 (F41): a failed background poll is not an action outcome (never 'uncertain'); it shows one fixed line, never server text.
   this.update({security:null,stale:!!this.state.task,error:this.quietReread?null:background?(this.failures>=BUILD_POLL_FAILURES_FOR_LINE?BUILD_NOTICE_COPY.updates:null):message(error),...(this.state.task?.status==='failed'?{diff:'',diffCursor:null,diffRevision:null}:{})});}}
  finally{if(this.request===request){this.request=null;this.polling=false;}if(active()){this.lastRead={started,changed};this.update({loading:false});this.schedule();}this.flush();}}
 /** Observation only: leaving a selected task never releases execution occupancy. */
 async refreshActivity(){
  const epoch=this.observationEpoch;
  for(const id of [...this.activeTasks]){
   if(id===this.state.taskId)continue;
   const read={};this.activityReads.set(id,read);
   const latest=()=>this.activityReads.get(id)===read;
   try{
    const page=await this.client.task(id);
    if(epoch!==this.observationEpoch)return;
    if(!latest()||id===this.state.taskId||!this.activeTasks.has(id))continue;
    if(page.id!==id||page.task?.id!==id)throw new Error('Invalid off-screen task observation.');
    const previous=this.workingVisits.get(id);
    if(!page.task.active)this.activeTasks.delete(id);
    if(!page.task.active||previous&&!sameVisit(page.task,previous.visit))this.workingVisits.delete(id);
    else if(previous&&!previous.observed)this.workingVisits.set(id,{...previous,observed:true});
   }catch{
    if(epoch!==this.observationEpoch)return;
    // Unavailable work still occupies the existing execution lane. The badge is observed activity only.
    const previous=this.workingVisits.get(id);
    if(latest()&&id!==this.state.taskId&&previous)this.workingVisits.set(id,{...previous,observed:false});
   }finally{if(latest())this.activityReads.delete(id);}
  }
  this.publishWorkingVisits();
  this.update({otherTaskActive:[...this.activeTasks].some(id=>id!==this.state.taskId)});
 }
 /** Bounded, read-only snapshots for canonical earlier turns. Never follow their draft heads. */
 async loadHistory(ids:string[],references?:ReadonlyMap<string,BuildVisit>){
  const generation=this.generation,read=++this.historyRead;
  const current=()=>generation===this.generation&&read===this.historyRead;
  const requested=[...new Set(ids)].slice(-80),requestedIds=new Set(requested);
  if(Object.keys(this.state.history??{}).some(id=>!requestedIds.has(id))){
   this.update({history:Object.fromEntries(Object.entries(this.state.history??{}).filter(([id])=>requestedIds.has(id)))});
  }
  for(const id of requested){
   const previous=this.state.history?.[id];
   const reference=references?.get(id);
   if(previous?.task&&!previous.task.active&&!previous.stale&&(!reference||sameVisit(previous.task,reference)))continue;
   const reader=new BuildController(this.navigation,this.client),before=this.state.task;
   const cached=this.retained.get(id),visit=this.visit;
   const eligible=cached&&visit&&cached.visit.conversationId===visit.conversationId&&cached.visit.access===visit.access&&(!reference||sameVisit(cached.task,reference));
   if(eligible)reader.retained.set(id,cached);
   await reader.selectTask(id,reference??(eligible?cached.visit:undefined));
   for(let pages=0;reader.state.cursor&&!reader.state.stale&&pages<20&&current();pages++)await reader.refresh();
   if(!current()){reader.dispose();return;}
   if(eligible&&this.retained.get(id)===cached)this.retained.delete(id);
   if(this.state.history?.[id]!==previous){reader.dispose();continue;}
   const entry=websiteAfterSave(reader.getSnapshot(),before,this.state.task),source=reader.sourceRecovery;
   this.update({history:{...this.state.history,[id]:entry}});
   if(!source){
    reader.dispose();
    const task=entry.task;
    if(reference&&task&&sameVisit(task,reference)&&!task.active&&!entry.stale&&task.draft?.headId===id
     &&task.candidateRecorded!==false&&['review_ready','approved','failed','merged'].includes(task.status)){
     // Steps appear as soon as their observation lands; metadata is an independent verified read.
     void this.loadHistoricalResult(id,undefined,task.bindingDigest??undefined);
    }
    continue;
   }
   void source.then(()=>{
    if(generation===this.generation&&this.state.history?.[id]===entry)this.patchHistory(id,websiteAfterSave(reader.getSnapshot(),before,this.state.task));
   }).finally(()=>reader.dispose());
  }
 }

 setDraft(draft:string){this.update({draft});}setDestination(destination:string){this.update({destination});}setName(name:string){this.update({name});}
 destinationUnavailableReason(){
  const nav=this.navigation.getSnapshot();
  if(!this.online())return 'Connect to zeroOS before changing location.';
  if(nav.connection.observation?.serviceAdmissionOpen!==true)return 'zeroOS is not ready to accept actions.';
  if(this.state.busy)return 'Another Coding action is pending.';
  if(this.state.stale)return BUILD_NOTICE_COPY.staleLocation;
  if(this.state.task?.draft&&this.state.task.draft.headId!==this.state.task.id)return 'This draft is superseded. Select its current head.';
  if(this.state.loading)return 'Refreshing draft observation. Wait before changing location.';
  return null;
 }
 async browseDestination(){const reason=this.destinationUnavailableReason();if(reason){this.update({error:reason});return;}this.update({busy:true});try{const value=await this.client.browseDestination();if(!value.cancelled&&value.path)this.update({destination:value.path});}catch(error){this.update({error:message(error)});}finally{this.update({busy:false});}}
 prepareCreate(){if(!this.canAct()||this.state.uncertain||!this.state.destination||!this.state.name.trim())return;this.update({review:{action:'create',id:null,destination:this.state.destination,name:this.state.name.trim()},error:null});}
 prepareAction(action:Exclude<BuildAction,'create'>,runId?:string,selectedPaths?:readonly string[]){if(action==='preview'){this.update({review:null,error:BUILD_HTML_PREVIEW_DISABLED});return;}if(!(action==='stop'?this.canStop():this.canAct())||!this.state.task||(this.state.uncertain&&action!=='stop'))return;const task=this.state.task;if(action==='stop'&&!this.canStop())return;if(action==='continue'&&!this.canContinue())return;if(action==='continue-more-steps'&&!this.canContinueWithMoreSteps())return;if(['review','apply'].includes(action)&&!task.bindingDigest)return;if(action==='review'&&task.status!=='review_ready'||action==='apply'&&task.status!=='approved')return;
  if(selectedPaths&&(action!=='review'||!selectedPaths.length))return;
  // B16: Undo (and Resume/Abandon) only for this project's applied (merged), settled task with its exact applied digest,
  // and only in the server Undo state the action needs (task view; a missing field is none).
  if(isUndoAction(action)&&!undoAllowed(action,task,this.state.projectId))return;
  const moreSteps=action==='continue-more-steps'?task.continueWithMoreSteps!.defaultSteps:undefined;
  this.update({review:{action,id:task.id,...(isUndoAction(action)?{projectId:task.projectId}:{}),...(runId?{runId}:{}),...(task.bindingDigest?{digest:task.bindingDigest}:{}),...(moreSteps!==undefined?{moreSteps}:{}),...(selectedPaths?{selectedPaths:[...selectedPaths]}:{})},error:null});}
 dismissReview=()=>{if(!this.state.busy)this.update({review:null});};
 private retireTaskRead(){
  // Abort only the task projection. The existing signal check fences late replies.
  if(this.request){this.request.abort();this.request=null;this.polling=false;this.update({loading:false});}
 }
 private async mutation(action:string,id:string|null,work:()=>Promise<{id?:string}|void>){
  const generation=this.generation,gate=action==='review'||action==='apply';
  this.quietReread=false;this.update({busy:true,error:null,notice:null});
  // Discard: a result read started earlier can no longer land. Other actions fence through the new revision; their own requests are untouched.
  if(action==='discard'&&this.resultRequest){this.fenceResult();this.update({resultLoading:false});}
  this.retireTaskRead();
  try{const receipt=await work();
   if(gate&&generation!==this.generation)return true;
   this.update({review:null,notice:BUILD_NOTICE_COPY.done});if(receipt?.id&&receipt.id!==this.state.taskId){this.select(receipt.id);}
   // r3 CR LOW-2 (R-SIMPLECOPY): after a confirmed Undo/Resume/Abandon, a failed re-read (and its retries) never shows raw
   // read text next to 'Done.'; the row keeps the confirmed status and the view stays stale until a read succeeds.
   this.quietReread=isUndoAction(action);
   await this.loadCatalog();
   if(gate){
    if(generation!==this.generation)return true;
    // Conversation refresh may have reselected this task during the POST. Its
    // in-flight read cannot stand in for an observation after the receipt.
    this.retireTaskRead();
   }
   if(this.state.taskId)await this.refresh();return true;}catch(error){const definite=error instanceof BuildRefusal&&error.definite;
  // The poll can confirm cancellation before the Stop request loses its reply.
  // Another unchanged poll would keep this task, so don't reintroduce uncertainty.
  const current=this.state.task;
  if(!definite&&action==='stop'&&generation===this.generation&&current&&current.id===id&&this.state.taskId===id&&current.status==='cancelled'&&!current.active)return true;
  // CR MED-1 (R-SIMPLECOPY): an Undo error never repeats server or transport text; only the client's own stale line is kept.
  // CR LOW-1: an unknown outcome uses the panel's own unknown line, so both surfaces agree.
  const shown=isUndoAction(action)?(!definite?UNDO_COPY.unknown(projectFolderName(this.state)):error instanceof BuildRefusal&&error.message===UNDO_STALE?UNDO_STALE:UNDO_ERROR):action==='continue-more-steps'?GATES_COPY.continueWithMoreStepsError:message(error);
  // Keep a definite Discard outcome at the confirmation surface. Background reads clear read errors.
  const review=this.state.review;
  const refusedDiscard=definite&&action==='discard'&&review?.action==='discard'&&review.id===id
   ?{...review,discardRefusal:shown}:null;
  this.update({review:refusedDiscard,error:shown,...(definite?{}:{uncertain:{action,id},
   // CR LOW-3: the Undo family already says 'Undo may not have finished…' (panel and error); no second, generic line.
   ...(isUndoAction(action)?{}:{notice:BUILD_NOTICE_COPY.unknown(projectFolderName(this.state))})})});return false;}finally{this.update({busy:false});}}
 async submit(){if(!this.canSubmit())return;const projectId=this.state.projectId!,prompt=this.state.draft;const confirmed=await this.mutation('build',null,()=>this.client.submit(projectId,prompt));if(confirmed&&this.state.draft===prompt)this.update({draft:''});}
 async confirmAction():Promise<boolean|void>{const review=this.state.review;if(review?.discardRefusal)return false;if(review?.action==='preview'){this.update({review:null,error:BUILD_HTML_PREVIEW_DISABLED});return;}if(!review||!(review.action==='stop'?this.canStop():this.canAct()))return;if(review.action==='continue'&&!this.canContinue())return;if(review.action==='continue-more-steps'&&!this.canContinueWithMoreSteps())return;const {action,id}=review;
  // CR L-2: the mutation's own result (true only for a confirmed receipt) is returned, so callers never infer success.
  return await this.mutation(action,id,async()=>{
  if(action==='create'){const created=await this.client.create(review.destination!,review.name!);this.select(null);this.update({projectId:created.id,name:''});return;}
  if(!id||id!==this.state.taskId)throw new BuildRefusal('Task selection changed.',true);
  if(action==='continue'||action==='continue-more-steps'){await this.refresh();if(this.state.stale||this.state.error||this.state.task?.successors.length||this.continued.has(id))throw new BuildRefusal('Refresh shows an existing successor or unavailable source. Continue was not sent.',true);const moreSteps=action==='continue-more-steps'?review.moreSteps:undefined;if(action==='continue-more-steps'&&(!Number.isSafeInteger(moreSteps)||(moreSteps??0)<1))throw new BuildRefusal(GATES_COPY.continueWithMoreStepsError,true);this.continued.add(id);try{return await this.client.control('continue',{id,confirm:true,...(moreSteps!==undefined?{moreSteps}:{})});}catch(error){if(error instanceof BuildRefusal&&error.definite)this.continued.delete(id);if(action==='continue-more-steps')throw new BuildRefusal(GATES_COPY.continueWithMoreStepsError,error instanceof BuildRefusal?error.definite:false);throw error;}}
  // B16: the confirmed Undo goes only to the same task, project and applied digest it was offered for; nothing else is sent.
  if(isUndoAction(action)){const now=this.state.task;if(now?.id!==id||!review.digest||now.bindingDigest!==review.digest||now.projectId!==review.projectId||!undoAllowed(action,now,review.projectId!))throw new BuildRefusal(UNDO_STALE,true);
   return this.client.control(action==='undo'?'undo-apply':action,{id,candidateDigest:review.digest,confirm:true});}
  if(action==='review'&&review.selectedPaths){
   const current=this.state.task;
   if(!current||current.bindingDigest!==review.digest||current.status!=='review_ready')throw new BuildRefusal(GATES_COPY.selectionStale,true);
   const receipt=await this.client.control('review',{id,decision:'approve',candidateDigest:review.digest,
    selectedPaths:review.selectedPaths,...(current.localVersion?{confirmLocalVersion:true}:{})});
   const digest=receipt?.binding?.digest,paths=receipt?.changedFiles;
   if(receipt?.id!==id||receipt.status!=='approved'||!digest||!/^[a-f0-9]{64}$/.test(digest)||digest===review.digest
    ||receipt.review?.candidateDigest!==digest||receipt.review.sourceCandidateDigest!==review.digest
    ||!Array.isArray(paths)||paths.length!==review.selectedPaths.length||new Set(paths).size!==paths.length
    ||!review.selectedPaths.every(path=>paths.includes(path)))throw new BuildRefusal(GATES_COPY.selectionUnconfirmed,false);
   this.update({diff:'',diffCursor:null,diffRevision:null});
   return receipt;
  }
  const endpoint={stop:'cancel',dispose:'dispose-interrupted',retire:'retire-run',review:'review',apply:'merge',discard:'discard'}[action];
  return this.client.control(endpoint,{id,...(action==='review'?{decision:'approve',candidateDigest:review.digest,...(this.state.task?.localVersion?{confirmLocalVersion:true}:{})}:{}),...(action==='apply'?{candidateDigest:review.digest,confirm:true}:{}),...(['dispose','retire'].includes(action)?{confirm:true}:{}),...(action==='retire'?{runId:review.runId}:{})});});}
 followUp(){if(this.state.task?.status!=='merged'||this.state.busy)return;const id=this.state.projectId;this.select(null);this.update({projectId:id,draft:'',notice:'Follow-up Build starts a fresh isolated candidate.'});}
 /** Codex pass (View changes root cause): a second caller while a candidate read is in flight joins that read instead of
  * returning at once with no diff (the Review panel then showed "Changes couldn’t be loaded"). One request at a time, as before. */
 private diffRead:Promise<void>|null=null;
 loadDiff(more=false):Promise<void>{const id=this.state.taskId;if(!id||this.state.stale)return Promise.resolve();if(this.state.diffLoading)return this.diffRead??Promise.resolve();const read=this.readDiff(id,more);this.diffRead=read;void read.finally(()=>{if(this.diffRead===read)this.diffRead=null;});return read;}
 private async readDiff(id:string,more:boolean){const generation=this.generation,observedRevision=this.state.revision,observedStatus=this.state.task?.status,observedDigest=this.state.task?.bindingDigest;this.update({diffLoading:true,diffError:null});try{const page=await this.client.candidate(id,more?this.state.diffCursor:null);if(generation!==this.generation||id!==this.state.taskId||observedDigest!==this.state.task?.bindingDigest)return;if((observedStatus==='failed'||this.state.task?.status==='failed')&&(this.state.revision!==observedRevision||this.state.stale||this.state.task?.status!==observedStatus))return;if(page.id!==id||page.text.length>32768)throw new Error('Invalid candidate page.');this.update({diff:!more||page.reset||page.revision!==this.state.diffRevision?page.text:this.state.diff+page.text,diffCursor:page.nextCursor,diffRevision:page.revision});}catch(error){if(generation===this.generation&&observedDigest===this.state.task?.bindingDigest)this.update({diffError:message(error),...(this.state.task?.status==='failed'?{diff:'',diffCursor:null,diffRevision:null}:{})});}finally{if(generation===this.generation)this.update({diffLoading:false});}}
 /** One identity check for live and earlier-turn reads; a link is bound to the candidate digest it was shown with. */
 private checkedResult(result:BuildResultView,id:string,task:BuildTaskView|null,path?:string,expected?:string){
  if(result.version!==1||result.taskId!==id||!Array.isArray(result.files)||!['draft','applied','failed'].includes(result.state)||result.state==='applied'&&task?.status!=='merged'||path&&result.file?.path!==path)throw new Error('Result identity changed. Read the current draft.');
  if(expected!==undefined&&result.candidateDigest!==expected)throw new Error(BUILD_RESULT_LINK_STALE);
  return result;
 }
 /** Drops any in-flight result read: its late reply can never land, and its timer is cleared. Never touches other requests. */
 private fenceResult(){this.resultToken++;this.resultRequest?.abort();this.resultRequest=null;if(this.resultTimer){clearTimeout(this.resultTimer);this.resultTimer=null;}}
 async loadResult(path?:string,expected?:string){const id=this.state.taskId;if(!id||this.state.resultLoading||this.state.stale||this.state.task?.active)return;
  // No automatic retry after a timeout: only an explicit file read may read again; a new revision or task clears it.
  if(!path&&this.state.resultTimedOut)return;
  this.fenceResult();const token=this.resultToken,generation=this.generation,revision=this.state.revision,request=new AbortController();this.resultRequest=request;
  const current=()=>token===this.resultToken&&generation===this.generation&&id===this.state.taskId&&revision===this.state.revision&&!this.state.stale;
  // The timeout and abort apply only to this result read; approve, merge and other requests never see this signal.
  this.resultTimer=setTimeout(()=>{if(token!==this.resultToken)return;this.fenceResult();this.update({resultLoading:false,resultTimedOut:REVIEW_COPY.ending.verify.resultReadTimedOut});},RESULT_VERIFY_TIMEOUT_MS);
  this.update({resultLoading:true,resultError:null});
  try{const result=await this.client.result(id,path,request.signal);if(!current())return;this.update({...(this.state.advisory?.resultRevision!==result.revision?{advisory:null}:{}),...(this.state.security?.resultRevision!==result.revision?{security:null}:{}),result:this.checkedResult(result,id,this.state.task,path,expected),selectedFile:path??null,resultTimedOut:null});}
  catch(e){if(current())this.update({result:null,selectedFile:null,resultError:message(e)});}
  finally{if(token===this.resultToken){if(this.resultTimer){clearTimeout(this.resultTimer);this.resultTimer=null;}this.resultRequest=null;if(generation===this.generation)this.update({resultLoading:false});}}}

 async readPanelSource(target:FileTarget,signal:AbortSignal){
  if(!this.online()||!targetStillCurrent(this.state,target))throw new Error(BUILD_RESULT_LINK_STALE);
  const result=await this.client.result(target.taskId,target.path,signal,true).catch((error:unknown)=>{
   if(error instanceof Error&&(error.message==='Applied output HEAD changed.'||error.message==='Applied output HEAD changed during inspection.'))
    throw new Error(CODEX_COPY.activity.projectChanged,{cause:error});
   throw error;
  });
  signal.throwIfAborted();
  if(!targetStillCurrent(this.state,target)||!exactPanelSource(result,target)||!result.file)
   throw new Error(BUILD_RESULT_LINK_STALE);
  return {file:result.file,revision:result.revision};
 }
 async openPanelSource(target:FileTarget,revision:string,destination?:'browser'){
  if(!this.online()||!targetStillCurrent(this.state,target))throw new Error(BUILD_RESULT_LINK_STALE);
  const result=await this.client.openSource(target.taskId,revision,target.path,destination);
  if(result.opened!==true||result.taskId!==target.taskId||result.path!==target.path||result.revision!==revision)
   throw new Error(destination==='browser'?'The browser did not confirm the source copy.':'TextEdit did not confirm the source copy.');
 }
 private clearAdvisory(error:string|null=null){this.clearSecurity();this.advisoryRequest?.abort();this.advisoryRequest=null;this.update({advisory:null,advisoryPending:false,advisoryError:error});}
 canReviewAdvisory(){const {task,result}=this.state;return this.conversationMode&&this.canAct()&&!this.state.uncertain&&!!task?.draft&&!task.active&&task.status==='review_ready'&&result?.state==='draft'&&result.taskId===task.id&&result.candidateDigest===task.bindingDigest;}
 async requestAdvisoryReview(){
  if(!this.canReviewAdvisory())return;
  const task=this.state.task!,result=this.state.result!,draft=task.draft!,generation=this.generation,request=new AbortController();
  this.advisoryRequest=request;this.update({advisory:null,advisoryPending:true,advisoryError:null});
  const current=()=>this.advisoryRequest===request&&!request.signal.aborted&&generation===this.generation&&this.state.taskId===task.id&&this.conversationMode;
  try{
   const view=await this.client.advisoryReview(task.id,draft.access,draft.conversationId,result.revision,result.candidateDigest,request.signal);if(!current())return;
   const page=await this.client.task(task.id,null,null,request.signal);if(!current())return;this.fold(page);
   const fresh=await this.client.result(task.id,undefined,request.signal);if(!current())return;
   if(this.state.task?.status!=='review_ready'||this.state.task.active||this.state.task.draft?.headId!==task.id||fresh.revision!==result.revision||fresh.candidateDigest!==result.candidateDigest||view.version!==1||view.resultRevision!==result.revision||view.access!==draft.access||view.conversationId!==draft.conversationId||view.report.kind!=='coding-review-advisory'||view.report.identity.taskId!==task.id||view.report.identity.projectId!==task.projectId||view.report.identity.candidate.bindingDigest!==result.candidateDigest||view.references.length!==view.report.findings.length)throw new Error('Advisory review is stale or belongs to another draft.');
   this.update({advisory:view,result:fresh,selectedFile:null});
  }catch(error){if(current())this.update({advisory:null,advisoryError:message(error)});}
  finally{if(this.advisoryRequest===request){this.advisoryRequest=null;this.update({advisoryPending:false});}}
 }
 private clearSecurity(){this.securityRequest?.abort();this.securityRequest=null;this.update({security:null,securityPending:false,securityStopping:false,securityError:null});}
 canCheckSecurity(){return this.canReviewAdvisory();}
 async requestSecurityCheck(){
  if(!this.canCheckSecurity())return;
  const task=this.state.task!,result=this.state.result!,draft=task.draft!,generation=this.generation,request=new AbortController();
  this.securityRequest=request;this.update({security:null,securityPending:true,securityStopping:false,securityError:null});
  const current=()=>this.securityRequest===request&&!request.signal.aborted&&generation===this.generation&&this.state.taskId===task.id&&this.conversationMode;
  try{
   const view=await this.client.securityCheck(task.id,task.projectId,draft.access,draft.conversationId,result.revision,result.candidateDigest,request.signal);if(!current())return;
   const page=await this.client.task(task.id,null,null,request.signal);if(!current())return;this.fold(page);
   const fresh=await this.client.result(task.id,undefined,request.signal);if(!current())return;
   if(this.state.task?.status!=='review_ready'||this.state.task.active||this.state.task.draft?.headId!==task.id||fresh.revision!==result.revision||fresh.candidateDigest!==result.candidateDigest||view.version!==2||view.resultRevision!==result.revision||view.access!==draft.access||view.conversationId!==draft.conversationId||view.report.kind!=='coding-security-advisory'||view.report.checkSetVersion!==2||view.report.identity.taskId!==task.id||view.report.identity.projectId!==task.projectId||view.report.identity.bindingDigest!==result.candidateDigest)throw Error(SECURITY_REFUSAL);
   this.update({security:view,result:fresh,selectedFile:null});
  }catch(error){if(current())this.update({security:null,securityError:securityFailureMessage(error)});}
  finally{if(this.securityRequest===request){this.securityRequest=null;if(!this.state.securityStopping)this.update({securityPending:false});}}
 }
 private patchHistory(id:string,patch:Partial<BuildState>){const entry=this.state.history?.[id];if(entry)this.update({history:{...this.state.history,[id]:{...entry,...patch}}});}
 /** Read-only verified file view for an earlier turn. Coding refuses superseded, revoked or changed sources. */
 async loadHistoricalResult(id:string,path?:string,expected?:string){
  const entry=this.state.history?.[id],task=entry?.task;if(!entry||!task||task.id!==id||task.active||entry.stale||entry.resultLoading)return;
  if(task.draft&&task.draft.headId!==id){this.patchHistory(id,{result:null,selectedFile:null,resultError:BUILD_RESULT_SUPERSEDED});return;}
  const before=this.state.task,generation=this.generation,current=()=>generation===this.generation&&this.state.history?.[id]?.task===task;this.patchHistory(id,{resultLoading:true,resultError:null});
  try{
   const result=await this.client.result(id,path);if(!current())return;
   const verified={...entry,result:this.checkedResult(result,id,task,path,expected),selectedFile:path??null,resultError:null};
   this.patchHistory(id,websiteAfterSave(verified,before,this.state.task));
  }
  catch(e){if(current())this.patchHistory(id,{result:null,selectedFile:null,resultError:message(e)});}
  finally{if(current())this.patchHistory(id,{resultLoading:false});}
 }
 async revealResult(historyId?:string){const source=historyId?this.state.history?.[historyId]:this.state,result=source?.result;if(!this.canAct()||this.state.uncertain||!source||!result||result.state!=='applied'||result.taskId!==(historyId??this.state.taskId)||source.task?.id!==result.taskId||source.task.status!=='merged')return;const id=result.taskId;this.update({busy:true,error:null});try{const receipt=await this.client.reveal(id,result.revision);if(receipt.taskId!==id||receipt.directory!==result.directory)throw new Error('Reveal identity changed.');this.update({notice:'Output folder shown in Finder.'});}catch(e){this.update({error:message(e),...(e instanceof BuildRefusal&&e.definite?{}:{uncertain:{action:'reveal',id}})});}finally{this.update({busy:false});}}

 /** B7: stamp instructions consent only (POST /coding/projects/instructions-approve). Never folder-allow. */
 async confirmInstructionsOwnerOk(){
  const session={stampedIds:this.state.instructionsOwnerOkIds,dismissedIds:this.state.foreignFolderOkDismissedIds};
  const project=projectForForeignFolderOk(this.state.projects,this.state.projectId,this.state.task?.projectId)
    ??this.state.projects.find(row=>shouldShowForeignFolderOk({project:row,task:this.state.task,...session}));
  const shown=shouldShowForeignFolderOk({project,task:this.state.task,stampedIds:this.state.instructionsOwnerOkIds,dismissedIds:this.state.foreignFolderOkDismissedIds});
  if(!shown||!project)return;
  this.update({foreignFolderOkError:null,foreignFolderOkPending:true});
  const result=await stampForeignFolderOk({
   project,task:this.state.task,stampedIds:this.state.instructionsOwnerOkIds,dismissedIds:this.state.foreignFolderOkDismissedIds,
   stamp:async(projectId)=>{
    const receipt=await this.client.approveProjectInstructions(projectId);
    if(receipt.ownerOk!==true||receipt.grantsUnchanged===false)throw new Error(FOREIGN_FOLDER_OK_COPY.error);
   },
  });
  if(result.ok===true){
   this.update({instructionsOwnerOkIds:[...new Set([...(this.state.instructionsOwnerOkIds??[]),result.projectId])],foreignFolderOkError:null,foreignFolderOkPending:false,notice:result.notice});
   try{await this.loadCatalog();if(this.state.taskId)await this.refresh();}catch{/* stamp already recorded; observation refresh is best-effort */}
   return;
  }
  if('error' in result)this.update({foreignFolderOkError:result.error,foreignFolderOkPending:false});
  else this.update({foreignFolderOkPending:false});
 }
 /** B7: dismiss the foreign-folder OK sheet without stamping or changing grants. */
 cancelForeignFolderOk(){
  const session={stampedIds:this.state.instructionsOwnerOkIds,dismissedIds:this.state.foreignFolderOkDismissedIds};
  const project=projectForForeignFolderOk(this.state.projects,this.state.projectId,this.state.task?.projectId)
    ??this.state.projects.find(row=>shouldShowForeignFolderOk({project:row,task:this.state.task,...session}));
  const cleared=clearForeignFolderOkSession({project,task:this.state.task,stampedIds:this.state.instructionsOwnerOkIds,dismissedIds:this.state.foreignFolderOkDismissedIds});
  if(!cleared.cleared)return;
  this.update({foreignFolderOkDismissedIds:[...new Set([...(this.state.foreignFolderOkDismissedIds??[]),cleared.projectId])],foreignFolderOkError:null});
 }
 dispose=()=>{this.clearRetained();this.visit=null;this.clearAdvisory();this.unsubscribe?.();this.unsubscribe=null;this.generation++;this.fenceResult();this.request?.abort();this.request=null;this.polling=false;this.clearTimer();this.update({loading:false,...this.retiredResultReads(),diffLoading:false,stale:!!this.state.task,diff:'',diffCursor:null,diffRevision:null});};
}
