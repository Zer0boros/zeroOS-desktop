import type {BuildStepView,BuildTaskView} from '../../../shared/buildObservation';
import type {BuildController,BuildState} from '../state/buildController';
import {buildRunLabel} from '../state/buildController';
import {BuildDetails,BuildTimeline,UnconfirmedBanner,timelineStepLabel,type EditStats,type FileOpen} from './BuildTimeline';
import {PlanList} from './PlanList';

export function folderRefusalReason(task:BuildTaskView):string|null {
 return task.error?.why?.startsWith('BUILD_OUT_OF_FOLDER:')
  ? 'ZER0 stopped after trying twice to use a file outside the allowed folder.' : null;
}

/** Observation pages omit latestStep when it is already included in steps.
 * Only the matching final row can explain a refusal. Never modify the receipt. */
export function taskForFailureCopy(task:BuildTaskView,state:BuildState):BuildTaskView {
 if(task.status!=='failed'||task.stopReason!=='cancelled'||state.stale||state.task!==task||task.latestStep)return task;
 const last=state.steps?.at(-1);
 return last&&last.n===task.stepCount?{...task,latestStep:last}:task;
}

/** The loop also records cancelled when it exhausts its invalid-action allowance. */
export function invalidActionReason(task:BuildTaskView):string|null {
 if(task.status!=='failed'||task.interruption||task.stopReason!=='cancelled')return null;
 const repeated=task.error?.why==='BUILD_NEEDS_YOU: Same refused action repeated.';
 const streak=task.error?.why==='BUILD_NEEDS_YOU: Three invalid actions in a row.';
 if(!repeated&&!streak)return null;
 const step=task.latestStep;
 // Describe the recorded refusal. Path syntax and a premature plan do
 // not establish that the model requested an out-of-folder operation.
 if(step && step.n===task.stepCount && step.outcome==='refused'){
  if(repeated&&step.action==='PLAN'&&(
   step.summary==='BUILD_PLAN_READ_REQUIRED: READ at least one file before PLAN.'||
   step.summary==='BUILD_PLAN_READ_REQUIRED: READ at least one file, or LIST "." to confirm the new project has no approved entries before PLAN.'
  ))
   return 'ZER0 stopped because the model kept planning before checking the project files.';
  if(step.action==='INVALID'){
   const kind=/^Invalid model action \(BUILD_PATH_INVALID: (absolute|backslash|whitespace-or-quote|control|empty-segment|dot-segment|dotdot-segment|depth|dot-target), [1-9]\d* bytes\); no effect dispatched\.$/.exec(step.summary)?.[1];
   if(kind==='absolute')return 'ZER0 refused an absolute path. Use a path relative to the approved folder.';
   if(kind==='dot-target')return 'ZER0 refused “.” as a target. Use a path relative to the approved folder.';
   if(kind==='dotdot-segment')return 'ZER0 refused a path with a parent folder reference. Use a path relative to the approved folder.';
   if(kind&&repeated)return 'The model repeated an invalid file path. ZER0 refused both attempts.';
  }
 }
 return streak
  ? 'The model sent three invalid actions in a row.'
  : 'The model repeated an action that ZER0 had already refused.';
}

/** Presentation only. Original failure and evidence stay in Details. */
export function buildFailureSummary(task:BuildTaskView){
 if(task.save?.state==='unknown')return 'Saving could not be confirmed. Check the save outcome before making more changes.';
 if(task.save?.state==='failed')return 'Saving failed. Check the recorded outcome before making more changes.';
 const invalid=invalidActionReason(task);
 if(invalid)return invalid;
 if(task.error?.why==='BUILD_FINAL_CHECKS_FAILED')return 'Some final checks did not pass. This draft cannot be applied.';
 if(task.error?.why==='RAM Police blocked Coding Agent work because memory pressure is high.')return 'Memory pressure is high. Wait for it to drop, then try again.';
 if(task.error?.why==='RAM Police blocked Coding Agent work because memory pressure is critical.')return 'Not enough memory is available to start this task. Wait for memory to become available before trying again.';
 return 'This task could not finish.';
}

/** A8 fixed verbs; kept under its old name for existing callers. */
export const recordedStepLabel=timelineStepLabel;
export function observedElapsed(ms:number){
 if(!Number.isFinite(ms)||ms<0)return 'Elapsed unavailable';
 const seconds=Math.floor(ms/1000),minutes=Math.floor(seconds/60),hours=Math.floor(minutes/60);
 return hours?`${hours}h ${minutes%60}m`:minutes?`${minutes}m ${seconds%60}s`:`${seconds}s`;
}
/** A1 + A3: one Unconfirmed banner, the flat timeline, then the one Details drawer. While working,
 * the pinned status line (composer) carries the step number and elapsed time; no static placeholder.
 * Pure presentation of existing polling projections; no timer, stream or mutation owner. */
export function RecordedBuildActivity({build,state,readOnly=false,editStats,canOpenFile,onOpenFile,omitLive=false,hideDetails=false,hideNote,commandRows=false}:{build:BuildController;state:BuildState;readOnly?:boolean;editStats?:EditStats;omitLive?:boolean;hideDetails?:boolean;hideNote?:string|null;commandRows?:boolean}&FileOpen){
 const task=state.task!;
 return <>
  <UnconfirmedBanner state={state}/>
  <PlanList task={task}/>
  <BuildTimeline build={build} state={state} readOnly={readOnly} editStats={editStats} canOpenFile={canOpenFile} onOpenFile={onOpenFile} omitLive={omitLive} hideNote={hideNote} commandRows={commandRows}/>
  {!hideDetails&&<BuildDetails build={build} state={state} readOnly={readOnly}/>}
 </>;
}
/** Confirmed file effects from recorded steps; a refusal or UNKNOWN never counts as a change. */
export function recordedFileChanges(steps:BuildStepView[]){
 const files=new Map<string,'created'|'updated'>();
 for(const step of steps)if(step.path&&step.outcome==='confirmed'&&['CREATE','WRITE','EDIT'].includes(step.action))files.set(step.path,files.get(step.path)??(step.action==='CREATE'?'created':'updated'));
 return [...files].map(([path,change])=>({path,change}));
}
/** Plain-language open items derived only from recorded status, steps and receipts. */
export function remainingChecks(state:BuildState):string[]{
 const task=state.task!,items:string[]=[],failed=state.runs.filter(r=>r.result?.status==='failed').length;
 const refused=state.steps.filter(s=>s.outcome==='refused').length,unknown=state.steps.some(s=>s.outcome==='unknown')||state.runs.some(r=>r.state==='unknown');
 if(task.status==='failed')items.push(buildFailureSummary(task));
 if(task.status==='cancelled')items.push('This Build was stopped before it finished.');
 if(failed)items.push(`${failed} test command${failed===1?'':'s'} failed.`);
 if(unknown)items.push('Some actions are UNKNOWN — their effect is not confirmed.');
 if(refused)items.push(`${refused} attempted action${refused===1?' was':'s were'} refused and had no effect.`);
 if(['review_ready','approved'].includes(task.status)&&task.save?.state!=='saved')items.push('Not saved to your folder yet.');
 return items;
}
/** Counts of loaded receipts only; exit 0 is reported as exit 0, never as PASS. */
export function testTally(state:BuildState){
 const runs=state.runs,exited=runs.filter(r=>buildRunLabel(r)==='Command exited 0 · settled').length,failed=runs.filter(r=>r.result?.status==='failed').length;
 return {exited,failed,other:runs.length-exited-failed,complete:runs.length>=state.task!.runCount};
}
export function testTallyText(state:BuildState){
 const task=state.task!;if(task.runCount===0)return 'No tests ran';
 const t=testTally(state),parts=[t.exited?`${t.exited} command${t.exited===1?'':'s'} completed`:null,t.failed?`${t.failed} failed`:null,t.other?`${t.other} unresolved`:null].filter(Boolean);
 return (parts.join(' · ')||'Test receipts not loaded')+(t.complete?'':' · more receipts not loaded');
}
/** Plain next actions from recorded status only; no action is taken by reading them. */
export function nextSteps(state:BuildState):string[]{
 const task=state.task!,items:string[]=[],complete=!state.stale&&!state.cursor&&state.runs.length===task.runCount;
 // Only a later, exact-command settled receipt supersedes failure guidance.
 // Partial/stale observations and model summaries cannot establish a retry.
 const failed=state.runs.some((run,index)=>run.result?.status==='failed'&&(!complete||!run.argv.length||
  buildRunLabel(state.runs.slice(index).filter(later=>JSON.stringify(later.argv)===JSON.stringify(run.argv)).at(-1)!)!=='Command exited 0 · settled'));
 if(task.interruption)items.push('Continue starts a new task from verified retained work; or review the interruption.');
 else if(task.save?.state==='unknown')items.push('Review the interruption before changing this folder again — the save outcome is unknown.');
 else if(task.status==='review_ready')items.push('Review changes, then Apply to save them to your folder.');
 else if(task.status==='approved')items.push('Apply to save the approved changes to your folder.');
 if(task.status==='cancelled'&&!task.interruption&&task.save?.state!=='unknown'&&task.save?.state!=='failed')items.push(task.dispositionAvailable
  ? 'Choose Review interruption, then confirm closing this task. If Continue becomes available, use it to start a new task.'
  : 'Start a new Coding chat to try this request separately.');
 if(task.status==='failed'&&!task.interruption&&task.save?.state!=='unknown'&&task.save?.state!=='failed')items.push('Tell ZER0 what to fix in the message box below. Earlier work stays in this chat.');
 if(task.save?.state==='failed')items.push('Review the save outcome before asking for more changes.');
 if(failed&&task.status!=='failed')items.push('Ask ZER0 in a follow-up to fix the failing test command.');
 if(task.status==='merged')items.push('Ask a follow-up in this chat to keep improving the same app.');
 return items;
}
export function NextSteps({state}:{state:BuildState}){
 const items=nextSteps(state);if(!items.length)return null;
 return <section className="zer0-outcome-next" aria-label="Next steps"><h4>Next steps</h4><ul>{items.map(item=><li key={item}>{item}</li>)}</ul></section>;
}
export function TestOutcome({state}:{state:BuildState}){
 const task=state.task!;
 return <section className="zer0-outcome-tests" aria-label="Tests that ran">
  {task.runCount>0&&<p className="zer0-outcome-tally"><strong>{testTallyText(state)}</strong></p>}
  {task.runCount===0?<p>No automated tests ran.</p>:<><details className="zer0-test-details"><summary>Command details</summary><ul>{state.runs.map(run=><li key={run.id}><code>{run.argv.join(' ')}</code> · {buildRunLabel(run)}</li>)}</ul></details>{state.runs.length<task.runCount&&<p>Some test receipts are not loaded.</p>}</>}
 </section>;
}
export function RemainingChecks({state}:{state:BuildState}){
 return <details className="zer0-outcome-open" aria-label="Not verified"><summary>What was checked</summary><ul>{remainingChecks(state).map(item=><li key={item}>{item}</li>)}</ul></details>;
}
