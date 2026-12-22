import { editedCheckInputs, changedCheckInputsNote, describeCheckScope } from './codingBuildCheckScope.js';
import { needsYouView, pendingDeliveryView } from './codingNeedsYou.js';
import { continueWithMoreStepsView } from './codingBuildLimits.js';
import { stepRewindView } from './codingBuildCheckpoints.js';
import {isConversationBuild, requiresWholeCandidateReview} from './codingBuild.js';
import {buildSaveView} from '../shared/contracts/managedAutoSave.js';
import {hasLiveBuildClock} from '../shared/buildObservation.js';
/** Bounded, derived read views; no store, writer or execution authority. */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {CodingProject,CodingStore,CodingTask} from './codingAgent.js';
// Runtime import of a hoisted function declaration; codingAgent imports this module (ESM cycle is safe for calls after load).
import {hasUnresolvedApplication} from './codingAgent.js';
import type {BuildRun} from './codingBuild.js';
import type {CodingCandidate} from './codingCandidate.js';
import type {BuildCatalog,BuildProjectView,BuildTaskPage,BuildTaskRow,BuildRunView,BuildCandidatePage,BuildUndoView,BuildPlanView,BuildPlanItemView,BuildApplyGateView,BuildProjectInstructionsView,BuildTaskView,BuildTestRunView} from '../shared/buildObservation.js';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Read-only projection of sidecar + task Undo custody. `issue` is a sidecar read/match failure for this task (or the whole undo directory). */
export function buildUndoView(task:{undo?:{phase?:string}},issue?:boolean):BuildUndoView{
 if(issue)return {state:'unknown'};
 const phase=task.undo?.phase;
 if(phase==='undone')return {state:'undone'};
 if(phase==='abandoned')return {state:'abandoned'};
 if(phase==='undoing'||phase==='failed')return {state:'undo-incomplete'};
 return {state:'none'};
}

/** Durable ARE B6 plan shape on BuildProgress (`progress.plan`). Soft adapter — see B6-PLAN-OBS-NOTES.md / B6-NOTES.md.
 *  Matches ARE `BuildPlan` / `BUILD_PLAN_LIMITS` (codingBuild.ts on ARE tip b7391d54…); this tip does not edit that file. */
export type BuildPlanSourceItem = {text:string;check?:string};
export type BuildPlanSource = {revisions:number;items:BuildPlanSourceItem[]};
/** Mirror of ARE BUILD_PLAN_LIMITS (observation-side copy; do not import from codingBuild). */
export const BUILD_PLAN_LIMITS = Object.freeze({itemsMin:3,itemsMax:7,itemChars:80,maxRevisions:2,itemNumberMax:7});
/** Confirmed mutating actions that clear "No actions recorded" / skipped for a plan item. */
const PLAN_ENGINE_EDIT_ACTIONS = new Set(['WRITE','CREATE','EDIT']);
const PLAN_ENGINE_RUN_ACTIONS = new Set(['RUN']);

function isPlanSourceItem(v:unknown):v is BuildPlanSourceItem{
 if(!v||typeof v!=='object'||Array.isArray(v))return false;
 const o=v as Record<string,unknown>;
 if(typeof o.text!=='string'||o.text.length===0||[...o.text].length>BUILD_PLAN_LIMITS.itemChars)return false;
 if(o.check!==undefined&&(typeof o.check!=='string'||o.check.length===0||[...o.check].length>BUILD_PLAN_LIMITS.itemChars))return false;
 return true;
}
/** Soft adapter: returns null when the durable plan shape is absent or invalid.
 *  Accepts durable `revisions`; also maps legacy provisional `revision` during transition. */
export function readBuildPlanSource(build:unknown):BuildPlanSource|null{
 if(!build||typeof build!=='object'||Array.isArray(build))return null;
 const raw=(build as Record<string,unknown>).plan;
 if(raw===undefined)return null;
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
 const p=raw as Record<string,unknown>;
 const revisionsRaw=Object.hasOwn(p,'revisions')?p.revisions:p.revision;
 if(!Number.isSafeInteger(revisionsRaw)||(revisionsRaw as number)<0||(revisionsRaw as number)>BUILD_PLAN_LIMITS.maxRevisions)return null;
 if(!Array.isArray(p.items)||p.items.length<BUILD_PLAN_LIMITS.itemsMin||p.items.length>BUILD_PLAN_LIMITS.itemsMax||!p.items.every(isPlanSourceItem))return null;
 return {revisions:revisionsRaw as number,items:p.items.map(i=>{
  const item=i as BuildPlanSourceItem;return item.check!==undefined?{text:item.text,check:item.check}:{text:item.text};
 })};
}
/** Prefer durable `itemNumber` (1..7); fall back to legacy provisional `item` for fixtures. */
function stepItemPointer(step:unknown):number|undefined{
 if(!step||typeof step!=='object'||Array.isArray(step))return undefined;
 const o=step as Record<string,unknown>;
 const raw=Object.hasOwn(o,'itemNumber')?o.itemNumber:o.item;
 if(!Number.isSafeInteger(raw)||(raw as number)<1||(raw as number)>BUILD_PLAN_LIMITS.itemNumberMax)return undefined;
 return raw as number;
}
function formatPlanEngineSummary(edits:number,runs:number):string{
 const parts:string[]=[];
 if(edits>0)parts.push(edits===1?'1 edit':`${edits} edits`);
 if(runs>0)parts.push(runs===1?'1 run':`${runs} runs`);
 return parts.length?parts.join(' · '):'No actions recorded';
}
/** Named check passes only from trusted task evidence (never an agent-set tick).
 *  Matches evidence.label === check, or labels of the form `${check} · …` (e.g. "Node syntax · file"). */
export function planNamedCheckPassed(check:string|undefined,evidence:ReadonlyArray<{label:string;ok:boolean}>):boolean{
 if(!check)return false;
 return evidence.some(e=>e.ok&&(e.label===check||e.label.startsWith(check+' ·')));
}
function testRunView(run: BuildRun): BuildTestRunView | undefined {
 const result = run.result;
 if (run.argv[0] !== '--test' || run.state !== 'settled' || result?.settlement !== 'confirmed_foreground' || !result.tests) return undefined;
 const tests = result.tests;
 const passed = tests.status === 'passed' && tests.reason === 'complete' && result.status === 'passed'
  && result.exitCode === 0 && tests.counts.passed > 0 && tests.counts.failed === 0 && tests.counts.cancelled === 0;
 const failed = tests.status === 'failed' && result.status === 'failed' && tests.counts.failed > 0;
 return {status:passed ? 'passed' : failed ? 'failed' : 'did-not-complete', counts:{...tests.counts}};
}
function namesTestExecution(item: BuildPlanSourceItem): boolean {
 return /\b(?:run|execute|verify|check)(?:\s+\w+){0,4}\s+tests?\b/i.test(item.text)
  || /^(?:(?:node|unit|app)\s+)?tests?$/i.test(item.check?.trim() ?? '')
  || /^node:test$/i.test(item.check?.trim() ?? '');
}
type PlanStep = {action:string;outcome:string;item?:number;itemNumber?:number};
function linkTestRuns(steps: readonly PlanStep[], runs: readonly BuildRun[]) {
 const confirmed=steps.flatMap((step,index)=>step.action==='RUN'&&step.outcome==='confirmed'?[{step,index}]:[]);
 const settled=runs.filter(run=>run.state==='settled'&&run.result&&run.result.status!=='not_started');
 // Each settled execution produces a confirmed journal step. A mismatch
 // (e.g. a crash between writes) leaves the correspondence unproven.
 if(confirmed.length!==settled.length)return [];
 // An interrupted edit can already have written bytes. Only a refused edit proves no effect.
 const lastEdit=steps.reduce((last,step,index)=>step.outcome!=='refused'&&PLAN_ENGINE_EDIT_ACTIONS.has(step.action)?index:last,-1);
 return confirmed.flatMap((entry,i)=>{
  const run=settled[i]!;
  return run.argv[0]==='--test'?[{...entry,run,current:entry.index>lastEdit}]:[];
 }).reverse();
}
/** Latest sealed test evidence for the resulting files, with the same lineage as the Build view. */
/** The confirmed `--test` run behind currentBuildTestReceipt, for callers that need its settled detail. */
export function currentBuildTestRun(steps: readonly PlanStep[], runs: readonly BuildRun[]): BuildRun | null {
 const latest=linkTestRuns(steps,runs)[0];
 if(!latest?.current || !/^[a-f0-9]{64}$/.test(latest.run.result?.receiptSha ?? ''))return null;
 // A later attempt that did not start or settle supersedes an earlier success.
 const lastAttempt=[...runs].reverse().find(run=>run.argv[0]==='--test');
 return lastAttempt?.id===latest.run.id ? latest.run : null;
}
export function currentBuildTestReceipt(steps: readonly PlanStep[], runs: readonly BuildRun[]): BuildTestRunView | null {
 const run=currentBuildTestRun(steps,runs);
 return run ? testRunView(run)??null : null;
}
/** Derive the B6 plan checklist observation from a stored plan + confirmed journal steps + evidence. */
export function projectBuildPlan(
 build:{plan?:unknown;steps?:readonly PlanStep[];
  runs?:readonly BuildRun[];stopReason?:string;finishedWithoutCheck?:boolean},
 evidence:ReadonlyArray<{label:string;ok:boolean}>=[],
):BuildPlanView|undefined{
 const source=readBuildPlanSource(build);
 if(!source)return undefined;
 const steps=build.steps??[];
 const linkedTests=linkTestRuns(steps,build.runs??[]);
 const soleTestItem=source.items.filter(namesTestExecution).length===1;
 const items:BuildPlanItemView[]=source.items.map((src,index)=>{
  const n=index+1;
  let edits=0,runs=0;
  for(const step of steps){
   if(step.outcome!=='confirmed')continue;
   const item=stepItemPointer(step);
   if(item!==n)continue;
   if(PLAN_ENGINE_EDIT_ACTIONS.has(step.action))edits++;
   else if(PLAN_ENGINE_RUN_ACTIONS.has(step.action))runs++;
  }
  const engineSummary=formatPlanEngineSummary(edits,runs);
  const skipped=engineSummary==='No actions recorded';
  const test=linkedTests.find(({step})=>stepItemPointer(step)===n
   || (soleTestItem&&namesTestExecution(src)&&stepItemPointer(step)===undefined));
  const report=test&&testRunView(test.run);
  const testItem=!!test||namesTestExecution(src);
  const laterAttempt=test&&steps.slice(test.index+1).some(step=>step.action==='RUN'&&(stepItemPointer(step)===n
   || (soleTestItem&&stepItemPointer(step)===undefined))&&step.outcome!=='confirmed');
  const testStatus=!testItem ? undefined
   : test?.current&&!laterAttempt&&report?.status==='passed' ? 'passed' as const
   : test?.current&&!laterAttempt&&report?.status==='failed' ? 'failed' as const
   : build.stopReason ? 'did-not-run' as const : undefined;
  const checkPassed=testItem ? testStatus==='passed' : planNamedCheckPassed(src.check,evidence);
  return {n,text:src.text,...(src.check!==undefined?{check:src.check}:{}),engine:{edits,runs},engineSummary,checkPassed,skipped,
   ...(testStatus ? {testStatus} : {})};
 });
 const skippedCount=items.filter(i=>i.skipped).length;
 const anyNamedCheck=source.items.some(i=>i.check!==undefined);
 // Prefer ARE's durable flag when present; else derive from FINAL + no named checks.
 const finishedWithoutCheck=typeof build.finishedWithoutCheck==='boolean'
  ?build.finishedWithoutCheck
  :(build.stopReason==='final'&&!anyNamedCheck);
 return {
  revisions:source.revisions,
  items,
  skippedCount,
  finishedWithoutCheck,
  ...(finishedWithoutCheck?{finishedSummary:'Finished without a check' as const}:{}),
 };
}
const activeStatuses=['queued','preparing','generating','applying','testing'];
export const buildTaskActive=(task:CodingTask)=>activeStatuses.includes(task.status);
function bounded(value:string,size=1024){return value.length<=size?value:value.slice(0,size-15)+'… [truncated]';}
function cursorFor(id:string,revision:string,offset:number){return Buffer.from(JSON.stringify([id,revision,offset])).toString('base64url');}
function offsetFor(cursor:string|undefined,id:string,revision:string,max:number){
 if(!cursor)return {offset:0,reset:false};
 if(cursor.length>512||!/^[A-Za-z0-9_-]+$/.test(cursor))throw new Error('Invalid Build observation cursor.');
 let raw:unknown;try{raw=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));}catch{throw new Error('Invalid Build observation cursor.');}
 if(!Array.isArray(raw)||raw.length!==3||raw[0]!==id||typeof raw[1]!=='string'||!Number.isSafeInteger(raw[2])||raw[2]<0||raw[2]>max)throw new Error('Invalid Build observation cursor.');
 return raw[1]===revision?{offset:raw[2] as number,reset:false}:{offset:0,reset:true};
}
export function buildTaskRow(task:CodingTask,tasks:CodingTask[]):BuildTaskRow{
 return {id:task.id,projectId:task.projectId,title:bounded(task.prompt,120),status:task.status,updatedAt:task.updatedAt,
  continuedFrom:task.continuedFrom?.taskId??null,successors:tasks.filter(t=>t.continuedFrom?.taskId===task.id).map(t=>t.id),
  applyUnresolved:hasUnresolvedApplication(task)};
}
export function projectBuildCatalog(store:CodingStore,projects:BuildProjectView[],cursor?:string,issues?:ReadonlyMap<string,string>):BuildCatalog{
 const tasks=store.tasks.filter(t=>t.build).map(t=>({...buildTaskRow(t,store.tasks),undo:buildUndoView(t,issues?.has(t.id)||issues?.has('*'))}));
 // Membership plus Undo state and the derived applyUnresolved flag: pollers must see an Undo change or an unresolved Apply
 // appear or clear; other mutable row progress still does not invalidate navigation.
 const revision=hash([projects,tasks.map(t=>[t.id,t.projectId,t.continuedFrom,t.successors,t.undo,t.applyUnresolved])]);const {offset,reset}=offsetFor(cursor,'catalog',revision,100000);
 const next=offset+25;
 return {version:1,reset,projects:projects.slice(offset,next),tasks:tasks.slice(offset,next),nextCursor:next<Math.max(projects.length,tasks.length)?cursorFor('catalog',revision,next):null};
}
function runView(run: BuildRun, currentTests: ReadonlySet<string>): BuildRunView {
 const tests=testRunView(run);
 return {id:run.id,argv:[...run.argv],state:run.state,
  ...(run.result?{result:{status:run.result.status,settlement:run.result.settlement,exitCode:run.result.exitCode,exitSignal:run.result.exitSignal,
   durationMs:run.result.durationMs,stdout:run.result.stdout,stderr:run.result.stderr,
   ...(tests?{tests:{...tests,current:currentTests.has(run.id)}}:{})}}:{}),
  ...(run.cleanup?{cleanup:{...run.cleanup}}:{})};
}
function verifiedFinalSummary(task: CodingTask): string | undefined {
 if(!task.build?.finalSummary)return undefined;
 const files=task.changedFiles?.length??0;
 if(files>0)return files===1?'Prepared changes in 1 file.':`Prepared changes in ${files} files.`;
 return task.build.stopReason==='final'?'Finished reviewing the draft.':'The build did not complete.';
}
export function projectBuildTask(task:CodingTask,project:CodingProject,tasks:CodingTask[],options:{cursor?:string;revision?:string;active:boolean;dispositionAvailable:boolean;interruptionReason:string|null;approvalScope:string|null;headId?:string;undoIssue?:boolean;liveOutputTokens?:number;applyGate?:BuildApplyGateView;projectInstructions?:BuildProjectInstructionsView;questionInput?:BuildTaskView['questionInput'];inference?:BuildTaskView['inference']}):BuildTaskPage{
 if(!task.build)throw new Error('Task is not a Build task.');
 const build=task.build;
 // updatedAt may be synthesized while reading legacy rows, or changed later by review or disposition.
 const recordedEnd=build.stoppedAt??(task.status==='cancelled'?task.cancelledAt:undefined);
 const unconfirmed=build.startedAt!==undefined && (recordedEnd===undefined
  ? !hasLiveBuildClock(task.status,options.active) : !Number.isSafeInteger(recordedEnd)||recordedEnd<build.startedAt);
 const elapsedMs=build.startedAt===undefined||unconfirmed?0:Math.max(0,(recordedEnd??Date.now())-build.startedAt);
 const successors=tasks.filter(t=>t.continuedFrom?.taskId===task.id).map(t=>buildTaskRow(t,tasks));
 // An explicit follow-up in the same draft has a new origin. Never return the other turn's request ID.
 const head=options.headId===task.id?task:options.headId?tasks.find(row=>row.id===options.headId):undefined;
 const sameOrigin=isConversationBuild(build)&&head?.projectId===task.projectId&&isConversationBuild(head.build)
  &&head.build.draft.id===build.draft.id&&isDeepStrictEqual(head.build.origin,build.origin);
 const headRequestId=sameOrigin?build.origin.requestId:undefined;
 const undo=buildUndoView(task,options.undoIssue),applyUnresolved=hasUnresolvedApplication(task);
 const plan=projectBuildPlan(build,task.evidence);
 const wholeCandidateReview=requiresWholeCandidateReview(build);
 // Older saved receipts have no input-change wording. Use the retained candidate as the source of truth.
 let checkInputChanges: string[] | undefined;
 if (wholeCandidateReview) {
   const entries = task.binding?.candidate?.entries;
   const paths = Array.isArray(entries) ? entries.map(entry => entry.path) : task.changedFiles;
   if (Array.isArray(paths)) checkInputChanges = editedCheckInputs(paths);
 }
 const inputNote = changedCheckInputsNote(checkInputChanges ?? []);
 const currentTests=new Set(linkTestRuns(build.steps,build.runs??[]).filter(test=>test.current).map(test=>test.run.id));
 const needsYou=needsYouView(task.needsYou),pending=pendingDeliveryView(task.pendingDelivery);
 const continueWithMoreSteps=continueWithMoreStepsView(task,{hasSuccessor:successors.length>0});
 const stepRewind=stepRewindView(task,{hasSuccessor:successors.length>0});
 const applyGate=options.applyGate;
 const projectInstructions=options.projectInstructions;
 // int-1120 (B), display only: the live generated-token count of the step in progress (task.liveOutput, client A2).
 // Only for an active task with a positive integer; absent otherwise. A number only, never text or authority.
 const liveTokens=options.active&&Number.isSafeInteger(options.liveOutputTokens)&&options.liveOutputTokens!>0?options.liveOutputTokens!:undefined;
 // Include old row contents, terminal state, current authority, successors, Undo observation, applyUnresolved, plan,
 // and B8 Needs-you / pendingDelivery — not just appended step numbers or timestamps.
 // task-page-4 Undo; task-page-5 applyUnresolved; task-page-6/7 B6 plan; task-page-8 = plan + B8 needsYou/pending; task-page-9 adds B11 continueWithMoreSteps; task-page-10 adds B15 stepRewind; task-page-11 adds B18 applyGate; task-page-12 adds B7 projectInstructions; task-page-13 adds the int-1120 live token count.
 // task-page-16 adds Coding's live engine observation. It is not written to the Coding store.
 const revision=hash(['task-page-17',task,project,successors,options.active,options.dispositionAvailable,options.interruptionReason,options.approvalScope,options.headId,...(headRequestId?[headRequestId]:[]),undo,applyUnresolved,plan,needsYou,pending,continueWithMoreSteps,stepRewind,applyGate,projectInstructions,liveTokens??null,options.questionInput??null,options.inference??null,...(unconfirmed||recordedEnd!==build.stoppedAt?['observed-duration-v2']:[])]);
 // Packed actual row offsets keep variable-size pages contiguous; old revisions reset.
 const {offset,reset}=offsetFor(options.cursor,task.id,revision,200*41+40);
 const stepOffset=Math.floor(offset/41),runOffset=offset%41;
 if(stepOffset>build.steps.length||runOffset>(build.runs?.length??0))throw new Error('Invalid Build observation cursor.');
 if(!options.cursor&&options.revision===revision)return {version:1,id:task.id,revision,unchanged:true,reset:false,elapsedMs,steps:[],runs:[],nextCursor:null};
 const page:BuildTaskPage={version:1,id:task.id,revision,unchanged:false,reset,elapsedMs,steps:[],runs:[],nextCursor:null,
  task:{...(isConversationBuild(build)&&options.headId?{draft:{id:build.draft.id,revision:build.draft.revision,conversationId:build.origin.conversationId,access:build.origin.access,headId:options.headId,...(headRequestId?{headRequestId}:{})}}:{}),id:task.id,projectId:task.projectId,prompt:task.prompt,status:task.status,updatedAt:task.updatedAt,summary:task.summary,
   budget:{steps:build.steps.length,maxSteps:build.limits.steps,chargedTokens:build.chargedTokens,maxTokens:build.limits.tokens,
    elapsedMs,...(unconfirmed?{elapsedUnconfirmed:true as const}:{}),maxWallMs:build.limits.wallMs},
   ...(build.startedAt!==undefined?{startedAt:build.startedAt}:{}),...(build.stoppedAt!==undefined?{stoppedAt:build.stoppedAt}:{}),
   stopReason:build.stopReason,finalSummary:verifiedFinalSummary(task),bindingDigest:task.binding?.digest??null,candidateRecorded:!!task.diff,
   ...(wholeCandidateReview ? {wholeCandidateReview:true as const, checkInputChanges} : {}),
   ...(task.review?.sourceCandidateDigest ? {selectedApply:true as const} : {}),
   ...(task.questions?.length ? {questions:task.questions} : {}),
   ...(options.questionInput ? {questionInput:options.questionInput} : {}),
   ...(options.inference ? {inference:options.inference} : {}),
   evidence:task.evidence.slice(0,30).map(e=>describeCheckScope(e,inputNote)).map(e=>({label:bounded(e.label,200),ok:e.ok,detail:bounded(e.detail)})),
   ...(task.error?{error:{what:bounded(task.error.what),why:bounded(task.error.why),change:bounded(task.error.change),verify:bounded(task.error.verify)}}:{}),
   // A terminal discard retains audit history, but no candidate remains for Continue.
   interruption:task.status!=='discarded'&&!!task.interruption,dispositionAvailable:task.status!=='discarded'&&options.dispositionAvailable,interruptionReason:task.status==='discarded'?null:options.interruptionReason,active:options.active,
   ...(build.version===5?{localVersion:true}:{}),savedVersion:task.savedVersion,continuedFrom:task.continuedFrom?.taskId??null,successors,
   ...saveView(task,options.active),
   undo,
   applyUnresolved,
   ...(plan?{plan}:{}),
   ...(needsYou?{needsYou}:{}),
   ...(pending?{pendingDelivery:pending}:{}),
   ...(continueWithMoreSteps?{continueWithMoreSteps}:{}),
   ...(stepRewind?{stepRewind}:{}),
   ...(applyGate?{applyGate}:{}),
   ...(projectInstructions?{projectInstructions}:{}),
   ...(liveTokens!==undefined?{liveOutput:{tokens:liveTokens}}:{}),
   latestStep:build.steps.at(-1)??null,latestRun:build.runs?.length?runView(build.runs.at(-1)!,currentTests):null,
   stepCount:build.steps.length,runCount:build.runs?.length??0,
   previewAvailable:false},
 };
 // Budget the actual route envelope, including JSON escaping and repeated header.
 const size=()=>Buffer.byteLength(JSON.stringify({ok:true,data:page}));
 const view=page.task!;
 if(size()>40000){
  const omissions:string[]=[];
  const shorten=(value:string,label:string,limit:number)=>{if(value.length<=limit)return value;omissions.push(label+' abbreviated in this view.');return bounded(value,limit);};
  view.prompt=shorten(view.prompt,'Task prompt',1024);
  if(view.summary)view.summary=shorten(view.summary,'Task summary',256);
  view.evidence=view.evidence.slice(0,5).map(e=>({...e,label:shorten(e.label,'Evidence label',100),detail:shorten(e.detail,'Evidence detail',128)}));
  if(task.evidence.length>5)omissions.push('Additional evidence entries omitted in this view.');
  if(view.error)for(const key of ['what','why','change','verify'] as const)view.error[key]=shorten(view.error[key],'Error '+key,256);
  if(view.successors.length>5){view.successors=view.successors.slice(0,5);omissions.push('Additional successor rows omitted in this view.');}
  // These full rows remain available through contiguous activity pages.
  if(view.latestRun){view.latestRun=null;omissions.push('Latest RUN available in activity pages.');}
  if(view.latestStep){view.latestStep=null;omissions.push('Latest step available in activity pages.');}
  view.omissions=[...new Set(omissions)];
 }
 if(size()>40000)throw new Error('Build observation header capacity exceeded.');
 let si=stepOffset,ri=runOffset;
 // Reserve the longest possible continuation cursor while filling each page.
 page.nextCursor=cursorFor(task.id,revision,200*41+40);
 for(const step of build.steps.slice(stepOffset,stepOffset+20)){
  const latest=view.latestStep;page.steps.push(step);if(latest?.n===step.n)view.latestStep=null;
  if(size()>131072){page.steps.pop();view.latestStep=latest;break;}si++;
 }
 for(const run of (build.runs??[]).slice(runOffset,runOffset+5)){
  const latest=view.latestRun;page.runs.push(runView(run,currentTests));if(latest?.id===run.id)view.latestRun=null;
  if(size()>131072){page.runs.pop();view.latestRun=latest;break;}ri++;
 }
 if(si===stepOffset&&ri===runOffset&&(si<build.steps.length||ri<(build.runs?.length??0)))throw new Error('Build observation row capacity exceeded.');
 page.nextCursor=si<build.steps.length||ri<(build.runs?.length??0)?cursorFor(task.id,revision,si*41+ri):null;
 return page;
}
/** An in-progress attempt without its live owner is reported as UNKNOWN, never Saving. */
function saveView(task:CodingTask,active:boolean){
 if(task.build?.version!==4&&task.build?.version!==5||!task.build.saveIntent)return {};
 const view=task.build.version===4?buildSaveView(task.build.saveIntent,task.build.saveAttempt)!:{authorization:'standing-consent' as const,state:!task.build.saveAttempt?'not-attempted' as const:['claimed','applying','versioning'].includes(task.build.saveAttempt.phase)?'saving' as const:task.build.saveAttempt.phase==='saved'?'saved' as const:task.build.saveAttempt.phase==='refused'?'refused' as const:task.build.saveAttempt.phase==='unknown'?'unknown' as const:'failed' as const,reason:task.build.saveAttempt?.reason??null,detail:task.build.saveAttempt?.detail??null};
 return {save:view.state==='saving'&&!active?{...view,state:'unknown' as const}:view};
}
export function projectBuildCandidate(task:CodingTask,cursor?:string,retained?:CodingCandidate):BuildCandidatePage{
 if(retained){
  if(!task.build||task.status!=='failed'||!task.diff||task.diff!==retained.review)throw new Error('No source-verified failed Build draft is available.');
  const text='FAILED / UNVALIDATED / NOT APPLICABLE\nRead-only retained changes; no approval, Apply, test PASS or HTML Preview is established.\n\n'+retained.review;
  const revision=hash(['failed-draft',task,retained.fingerprint]),{offset,reset}=offsetFor(cursor,task.id,revision,260256);
  if(reset)throw new Error('Retained failed draft cursor is stale; reload verified changes.');
  const next=Math.min(offset+32768,text.length);
  return {id:task.id,revision,text:text.slice(offset,next),nextCursor:next<text.length?cursorFor(task.id,revision,next):null,totalChars:text.length,reset:false};
 }
 if(!task.build||!task.binding||!task.diff)throw new Error('No bound Build candidate is available.');
 const revision=hash([task.id,task.binding.digest,task.diff]),{offset,reset}=offsetFor(cursor,task.id,revision,260000);
 const next=Math.min(offset+32768,task.diff.length);
 return {id:task.id,revision,text:task.diff.slice(offset,next),nextCursor:next<task.diff.length?cursorFor(task.id,revision,next):null,totalChars:task.diff.length,reset};
}
