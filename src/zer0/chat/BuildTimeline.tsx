import {useState,type ReactNode} from 'react';
import type {BuildRunView,BuildStepView,BuildTaskView} from '../../../shared/buildObservation';
import type {BuildController,BuildState} from '../state/buildController';
import {buildRunLabel} from '../state/buildController';
import {CODEX_COPY} from './codexCopy';
import {recordedNodeCommand} from './commandText';
import {CopyText} from '../../components/zeroos/CopyText';
import {EvidenceLegend,EvidenceMark,runEvidence,stepEvidence,type EvidenceKind} from './evidence';
import {blockedAttempt,DETAILS_COPY,EVIDENCE_COPY,STEP_FALLBACK_VERB,STEP_VERBS,TASK_STATE_COPY,TIMELINE_COPY,type TaskStateKey} from './timelineCopy';

/* ZER0 Coding Phase A · A1 flat live timeline, pinned status line and the one Details drawer.
 * Pure presentation of the existing task observation: no timer, stream, retry or mutation owner. */

const explores=(step:BuildStepView)=>step.action==='LIST'||step.action==='READ';
const fileName=(path?:string)=>path?.split('/').filter(Boolean).at(-1);
/** Hook for A4: a compact +/− count beside an edit line. Absent until A4 supplies it. */
export type EditStats=(step:BuildStepView)=>ReactNode;
/** A1 → A7 file rows. A file name is a button ONLY when canOpenFile(path) is true (ASE's
 * canOpenReview: side-effect free); onOpenFile(path) then opens the Review panel at that file
 * (ASE's openReview({path})). Otherwise it is plain text: no fake link, no hover affordance. */
export type FileOpen={canOpenFile?:(path:string)=>boolean;onOpenFile?:(path:string)=>void};
const FILE_ACTIONS=['READ','CREATE','WRITE','EDIT'];
/** The label with its file name as a button when (and only when) the file can be opened. */
export function FileLabel({label,step,files}:{label:string;step:BuildStepView;files?:FileOpen}){
 const path=step.path,name=fileName(path),at=name?label.indexOf(name):-1;
 if(!path||!name||at<0||step.outcome==='refused'||!FILE_ACTIONS.includes(step.action)||!files?.onOpenFile||!files.canOpenFile?.(path))return <>{label}</>;
 const open=files.onOpenFile;
 return <>{label.slice(0,at)}<button type="button" className="zer0-timeline-file" title={path} onClick={()=>open(path)}>{name}</button>{label.slice(at+name.length)}</>;
}

export type TimelineEntry=
 |{kind:'reads';steps:BuildStepView[];note:string|null}
 |{kind:'blocked';steps:BuildStepView[];note:string|null}
 |{kind:'step';steps:[BuildStepView];note:string|null}
 |{kind:'repeat';steps:BuildStepView[];note:string|null}
 |{kind:'gap';steps:[];note:null;before:number};

const EDITS=['CREATE','WRITE','EDIT'];
/** A check failed at this step: a refused FINAL, a recorded final-check failure, or a failed receipt paired with it. */
const checkFailedAt=(step:BuildStepView,failedRunSteps:ReadonlySet<number>)=>step.action==='FINAL'&&step.outcome==='refused'||step.summary.includes('BUILD_FINAL_CHECKS_FAILED')||failedRunSteps.has(step.n);
/** One line per recorded step, in order. Consecutive confirmed reads merge; consecutive
 * blocked attempts of one action merge with a count. A note or a pagination gap starts a new line.
 * Loop surfacing: after a check failed, consecutive confirmed edits of the SAME file merge into one
 * visible "… ×N after checks failed" line (notes do not split it; they stay in Details). Display only:
 * nothing stops or retries because of it. */
export function timelineEntries(steps:BuildStepView[],failedRunSteps:ReadonlySet<number>=new Set()):TimelineEntry[]{
 const entries:TimelineEntry[]=[];let previous:BuildStepView|undefined,afterFailure=false;
 for(const step of steps){
  const gap=!!previous&&previous.n+1!==step.n;previous=step;
  if(gap)entries.push({kind:'gap',steps:[],note:null,before:step.n});
  const last=entries.at(-1),joins=!gap&&!step.modelNote&&!!last;
  if(afterFailure&&EDITS.includes(step.action)&&step.outcome==='confirmed'){
   if(!gap&&last?.kind==='repeat'&&last.steps[0].path===step.path&&last.steps[0].action===step.action){last.steps.push(step);continue;}
   entries.push({kind:'repeat',steps:[step],note:step.modelNote??null});continue;
  }
  if(checkFailedAt(step,failedRunSteps))afterFailure=true;else if(step.action==='FINAL'&&step.outcome==='confirmed')afterFailure=false;
  if(explores(step)&&step.outcome==='confirmed'){if(joins&&last.kind==='reads'){last.steps.push(step);continue;}entries.push({kind:'reads',steps:[step],note:step.modelNote??null});continue;}
  if(step.outcome==='refused'){if(joins&&last.kind==='blocked'&&last.steps[0].action===step.action){last.steps.push(step);continue;}entries.push({kind:'blocked',steps:[step],note:step.modelNote??null});continue;}
  entries.push({kind:'step',steps:[step],note:step.modelNote??null});
 }
 return entries;
}
/** Fixed verbs (A8). In progress or unconfirmed uses the present form; a refusal is an attempt. */
export function timelineStepLabel(step:BuildStepView){
 const name=fileName(step.path);
 if(step.outcome==='refused')return `${blockedAttempt(step.action)}${name?` ${name}`:''}`;
 const verb=STEP_VERBS[step.action]?.[step.outcome==='unknown'?1:0]??STEP_FALLBACK_VERB;
 return `${verb}${name?` ${name}`:''}`;
}
/** Loop line, e.g. "Edited index.html 12 times after checks failed" (n ≥ 2 only). */
export function repeatLabel(steps:BuildStepView[]){return steps.length>1?TIMELINE_COPY.repeatedEdits(timelineStepLabel(steps[0]),steps.length):timelineStepLabel(steps[0]);}
export function readsLabel(steps:BuildStepView[]){
 if(steps.length===1)return timelineStepLabel(steps[0]);
 const unique=(action:string)=>new Set(steps.filter(s=>s.action===action).map(s=>s.path??`#${s.n}`)).size;
 return TIMELINE_COPY.readFiles(unique('READ'),unique('LIST'));
}
/** A failed or refused line expands in place with ONE line of reason. */
export function oneLineReason(text:string){const line=text.split('\n').map(l=>l.trim()).find(Boolean)??'';return line.length>160?`${line.slice(0,159)}…`:line;}
/** Output cap: a failure shows its last lines only (F47). */
export function outputTail(text:string,lines=10){const rows=text.replace(/\n+$/,'').split('\n');return {text:rows.slice(-lines).join('\n'),shown:Math.min(lines,rows.length),total:rows.length};}
/** The single step still in progress, only while the task is live and fresh. */
export function liveStep(state:BuildState){
 const task=state.task;if(!task?.active||state.stale)return undefined;
 const last=state.steps.at(-1);return last?.outcome==='unknown'?last:undefined;
}
/** Unconfirmed = an unknown effect that is not the step still running. Never counted as done. */
export function hasUnconfirmed(state:BuildState){
 const live=liveStep(state);
 return state.steps.some(s=>s.outcome==='unknown'&&s!==live)||state.runs.some(r=>r.state==='unknown');
}

function NoteText({text}:{text:string}){
 const [open,setOpen]=useState(false),long=text.length>160||text.split('\n').length>2;
 return <li className="zer0-timeline-note" data-open={open||!long||undefined}>
  <p>{text}</p>{long&&<button type="button" className="zer0-timeline-more" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?TIMELINE_COPY.noteLess:TIMELINE_COPY.noteMore}</button>}
 </li>;
}
function Row({kind,label,children,data,content}:{kind:EvidenceKind;label:string;children?:ReactNode;data:string;content?:ReactNode}){
 // Only the one live, non-stale step shimmers (static under Reduce Motion).
 return <li className="zer0-timeline-row" data-kind={data} data-evidence={kind} aria-label={`${label}, ${EVIDENCE_COPY[kind].word}`}>
  <div className="zer0-timeline-line"><EvidenceMark kind={kind}/><span className={kind==='working'?'zer0-timeline-label zer0-live-text':'zer0-timeline-label'}>{content??label}</span></div>{children}
 </li>;
}
function EntryRow({entry,live,editStats,files}:{entry:Exclude<TimelineEntry,{kind:'gap'}>;live?:BuildStepView;editStats?:EditStats;files?:FileOpen}){
 if(entry.kind==='reads'){const label=readsLabel(entry.steps);
  if(entry.steps.length===1)return <Row kind="done" label={label} data="reads" content={<FileLabel label={label} step={entry.steps[0]} files={files}/>}/>;
  return <li className="zer0-timeline-row" data-kind="reads" data-evidence="done" aria-label={`${label}, ${EVIDENCE_COPY.done.word}`}>
   <details className="zer0-timeline-group"><summary><EvidenceMark kind="done"/><span className="zer0-timeline-label">{label}</span></summary>
    <ul className="zer0-timeline-sub">{entry.steps.map(s=><li key={s.n}><FileLabel label={timelineStepLabel(s)} step={s} files={files}/></li>)}</ul></details>
  </li>;}
 if(entry.kind==='repeat'){const label=repeatLabel(entry.steps);
  return <li className="zer0-timeline-row" data-kind={entry.steps.length>1?'repeat':'edit'} data-evidence="done" aria-label={`${label}, ${EVIDENCE_COPY.done.word}`}>
   <div className="zer0-timeline-line"><EvidenceMark kind="done"/><span className="zer0-timeline-label"><FileLabel label={label} step={entry.steps[0]} files={files}/></span></div>
   {editStats&&<span className="zer0-timeline-edit-stats">{editStats(entry.steps.at(-1)!)}</span>}
  </li>;}
 if(entry.kind==='blocked'){const first=entry.steps[0],label=entry.steps.length===1?timelineStepLabel(first):`${TIMELINE_COPY.blockedMerged(entry.steps.length)} · ${blockedAttempt(first.action)}`;
  const reasons=[...new Set(entry.steps.map(s=>oneLineReason(s.summary)).filter(Boolean))];
  return <Row kind="blocked" label={label} data="blocked">{reasons.slice(0,3).map(r=><p key={r} className="zer0-timeline-reason">{r}</p>)}</Row>;}
 const step=entry.steps[0],kind=stepEvidence(step,step===live),label=timelineStepLabel(step);
 const edit=['CREATE','WRITE','EDIT'].includes(step.action);
 return <Row kind={kind} label={label} data={edit?'edit':step.action.toLowerCase()} content={<FileLabel label={label} step={step} files={files}/>}>
  {edit&&editStats&&<span className="zer0-timeline-edit-stats">{editStats(step)}</span>}
  {kind==='failed'&&step.summary&&<p className="zer0-timeline-reason">{oneLineReason(step.summary)}</p>}
 </Row>;
}
function FailedRun({run,index,first}:{run:BuildRunView;index:number;first:boolean}){
 const label=TIMELINE_COPY.checkFailed(index+1),tail=outputTail((run.result?.stderr||run.result?.stdout||'').trimEnd());
 const output=tail.text&&<pre className="zer0-build-output zer0-timeline-output" tabIndex={0} aria-label={TIMELINE_COPY.outputTail(tail.shown)}>{tail.text}</pre>;
 if(first)return <Row kind="failed" label={label} data="check">{output}</Row>;
 return <li className="zer0-timeline-row" data-kind="check" data-evidence="failed" aria-label={`${label}, ${EVIDENCE_COPY.failed.word}`}><details className="zer0-timeline-group"><summary><EvidenceMark kind="failed"/><span className="zer0-timeline-label">{label}</span></summary>{output}</details></li>;
}

function CommandProgress({run}:{run:BuildRunView}){
 const copy=CODEX_COPY.live.commands;
 const command=recordedNodeCommand(run.argv);
 const {stdout='',stderr=''}=run.result??{};
 const output=stdout+(stdout&&stderr&&!stdout.endsWith('\n')?'\n':'')+stderr;
 return <li className="zer0-timeline-row zer0-command-step" data-kind="command" data-evidence={runEvidence(run)}>
  <details className="zer0-timeline-group">
   <summary><EvidenceMark kind={runEvidence(run)}/><code className="zer0-timeline-label">{command}</code></summary>
   <div className="zer0-command-step-actions">
    <CopyText text={command} label={copy.copyCommand}/>
    {output&&<CopyText text={output} label={copy.copyOutput}/>}
   </div>
   <p className="zer0-source-caption">{buildRunLabel(run)}</p>
   {output?<pre tabIndex={0} className="zer0-build-output" aria-label={copy.output}>{output}</pre>:<p>{copy.noOutput}</p>}
  </details>
 </li>;
}

/** A failed check sits right after its RUN step only when the record proves the pairing:
 * every step is loaded and confirmed RUN steps and receipts match one to one, in order.
 * Otherwise failed checks follow the timeline. Nothing is inferred across a gap. */
export function runPlacement(state:BuildState){
 const placed=new Map<string,number>(),task=state.task;
 const runSteps=state.steps.filter(s=>s.action==='RUN'&&s.outcome==='confirmed');
 const complete=!!task&&state.steps.length===task.stepCount&&state.runs.length===task.runCount&&!state.cursor;
 if(complete&&runSteps.length===state.runs.length)state.runs.forEach((run,i)=>placed.set(run.id,runSteps[i].n));
 return placed;
}
/** A1: the flat, ordered, always-visible timeline. One level of expansion only. */
/** Codex pass: `omitLive` leaves the step in progress and the waiting row to the live line (LiveSteps.tsx);
 * `hideNote` drops a model note that repeats the final summary shown as the reply text. */
export function BuildTimeline({build,state,readOnly=false,editStats,canOpenFile,onOpenFile,omitLive=false,hideNote,commandRows=false}:{build:BuildController;state:BuildState;readOnly?:boolean;editStats?:EditStats;omitLive?:boolean;hideNote?:string|null;commandRows?:boolean}&FileOpen){
 const files:FileOpen={canOpenFile,onOpenFile};
 const task=state.task!,live=liveStep(state);
 const failedRuns=state.runs.filter(r=>r.result?.status==='failed'),receipts=commandRows?state.runs:failedRuns,placed=runPlacement(state);
 const shownSteps=omitLive&&live?state.steps.filter(step=>step!==live):state.steps,same=(note:string|null)=>!!note&&!!hideNote&&note.trim()===hideNote.trim();
 const entries=timelineEntries(shownSteps,new Set(receipts.flatMap(run=>placed.has(run.id)?[placed.get(run.id)!]:[]))).map(entry=>same(entry.note)?{...entry,note:null}:entry) as TimelineEntry[];
 const trailing=receipts.filter(run=>!placed.has(run.id));
 const checkRow=(run:BuildRunView)=>commandRows?<CommandProgress key={run.id} run={run}/>:<FailedRun key={run.id} run={run} index={state.runs.indexOf(run)} first={run===failedRuns[0]}/>;
 // While working with no step in progress, the timeline ends in one Working row (no invented text).
 const waiting=!omitLive&&!!task.active&&!state.stale&&!live&&!readOnly;
 if(!entries.length&&!receipts.length&&!waiting)return null;
 return <div className="zer0-timeline">
  {state.steps.length<task.stepCount&&<p className="zer0-source-caption">{TIMELINE_COPY.showingSome(state.steps.length,task.stepCount)}</p>}
  <ol className="zer0-timeline-list" aria-label={TIMELINE_COPY.timelineLabel}>
   {entries.map(entry=>entry.kind==='gap'?<li key={`gap-${entry.before}`} className="zer0-timeline-gap"><p className="zer0-source-caption">{TIMELINE_COPY.notLoaded}</p></li>
    :[entry.note?<NoteText key={`note-${entry.steps[0].n}`} text={entry.note}/>:null,<EntryRow key={entry.steps[0].n} entry={entry} live={live} editStats={editStats} files={files}/>,
      ...entry.steps.flatMap(step=>receipts.filter(run=>placed.get(run.id)===step.n).map(checkRow))])}
   {trailing.map(checkRow)}
   {waiting&&<Row kind="working" label={TIMELINE_COPY.waitingForStep} data="waiting"/>}
  </ol>
  {state.cursor&&!readOnly&&<button type="button" className="zer0-timeline-load" disabled={state.loading} onClick={()=>void build.refresh()}>{TIMELINE_COPY.loadMore}</button>}
 </div>;
}

/** A3: exactly one banner, and only for Unconfirmed. */
export function UnconfirmedBanner({state}:{state:BuildState}){
 if(!hasUnconfirmed(state))return null;
 return <p className="zer0-unconfirmed-banner" role="status"><EvidenceMark kind="unconfirmed"/><span>{TIMELINE_COPY.unconfirmedBanner}</span></p>;
}

/** A8: the seven task states. Unknown saves need the owner; nothing unknown reads as Applied. */
export function taskStateKey(task:BuildTaskView):TaskStateKey{
 if(task.interruption||task.save?.state==='unknown'||task.save?.state==='failed')return 'needsYou';
 switch(task.status){
  case 'queued':return 'queued';
  case 'needs_you':return 'needsYou';
  case 'preparing':case 'generating':case 'applying':case 'testing':return task.active?'working':'needsYou';
  case 'review_ready':case 'approved':return 'ready';
  case 'merged':return 'applied';
  case 'failed':return 'failed';
  default:return 'stopped';
 }
}
export function taskStateEvidence(key:TaskStateKey):EvidenceKind{
 return ({queued:'notRun',working:'working',needsYou:'unconfirmed',ready:'done',applied:'done',stopped:'notRun',failed:'failed'} as const)[key];
}
/** A8: "Stopped before acting" only when the record proves no action ran. */
export function stoppedBeforeActing(task:BuildTaskView){return task.status==='cancelled'&&task.stepCount===0&&task.runCount===0;}
/** A8 / F54: the budget chip appears only at 80% or more of any recorded budget. */
export function budgetChip(budget:BuildTaskView['budget']){
 const ratios:[number,string][]=[[budget.steps/budget.maxSteps,TIMELINE_COPY.budgetSteps],[budget.chargedTokens/budget.maxTokens,TIMELINE_COPY.budgetTokens],[budget.elapsedMs/budget.maxWallMs,TIMELINE_COPY.budgetTime]];
 const [ratio,what]=ratios.filter(([r])=>Number.isFinite(r)).sort((a,b)=>b[0]-a[0])[0]??[0,''];
 return ratio>=0.8?TIMELINE_COPY.budgetChip(Math.min(100,Math.floor(ratio*100)),what):null;
}

/** F35: state · current step · elapsed, pinned above the composer while a task runs. */
/** "Working · Step 3 · 1 min 20 s": state · step · time (muted, only after 10 s). */
export function BuildStatusLine({state}:{state:BuildState}){
 const task=state.task;if(!task?.active||state.stale)return null;
 const key=taskStateKey(task),live=liveStep(state),chip=budgetChip(task.budget);
 // Existing data only: the step number and its recorded state. Live text comes with A2/B3.
 const number=live?.n??task.stepCount+1,current=live?timelineStepLabel(live):TIMELINE_COPY.waitingForStep;
 return <div className="zer0-status-line" role="status" aria-live="polite">
  <EvidenceMark kind={taskStateEvidence(key)} word={TASK_STATE_COPY[key]} tooltip={TASK_STATE_COPY[key]}/>
  <span className="zer0-status-sep" aria-hidden="true">{TIMELINE_COPY.statusSeparator}</span><span className="zer0-status-number" title={current}>{TIMELINE_COPY.stepNumber(number)}</span>
  {task.budget.elapsedMs>=10000&&<><span className="zer0-status-sep" aria-hidden="true">{TIMELINE_COPY.statusSeparator}</span><span className="zer0-status-elapsed">{TIMELINE_COPY.elapsedTime(task.budget.elapsedMs)}</span></>}
  {chip&&<span className="zer0-budget-chip">{chip}</span>}
  <span className="zer0-status-hint" aria-hidden="true">{TIMELINE_COPY.stopHint}</span>
 </div>;
}

/** Exit details count only for a settled, confirmed receipt. */
export function runConfirmed(run:BuildRunView){const settlement=run.result?.settlement;return run.state==='settled'&&typeof settlement==='string'&&settlement.startsWith('confirmed');}
function cap(text:string,lines=200){const rows=text.split('\n');return rows.length>lines?{text:rows.slice(-lines).join('\n'),capped:true,total:rows.length}:{text,capped:false,total:rows.length};}
function ReceiptDetails({run,index,build,usable,canRetire}:{run:BuildRunView;index:number;build:BuildController;usable:boolean;canRetire:boolean}){
 const out=cap(run.result?.stdout??''),err=cap(run.result?.stderr??'');
 return <section className="zer0-details-receipt" aria-label={DETAILS_COPY.receipt(index+1)}>
  <p><EvidenceMark kind={runEvidence(run)}/> <strong>{DETAILS_COPY.receipt(index+1)}</strong> · {buildRunLabel(run)}</p>
  <p><code>{run.argv.join(' ')}</code></p>
  {run.result&&<><p>{DETAILS_COPY.exit(run.result.exitCode,runConfirmed(run),run.result.durationMs)}</p>
   {(out.capped||err.capped)&&<p className="zer0-source-caption">{DETAILS_COPY.outputCapped(200,Math.max(out.total,err.total))}</p>}
   <pre className="zer0-build-output" tabIndex={0}>{out.text||DETAILS_COPY.noStdout}</pre><pre className="zer0-build-output" tabIndex={0}>{err.text||DETAILS_COPY.noStderr}</pre>
   {(run.result.stdout||run.result.stderr)&&<CopyText text={`${run.result.stdout}${run.result.stderr}`} label={DETAILS_COPY.copyOutput}/>}</>}
  {run.cleanup&&<p>Cleanup: {run.cleanup.status}</p>}
  <p className="zer0-source-caption"><code>{run.id}</code> · {run.state}</p>
  {run.state!=='settled'&&canRetire&&<button disabled={!usable} onClick={()=>build.prepareAction('retire',run.id)}>{DETAILS_COPY.retire}</button>}
 </section>;
}
/** The one Details drawer: legend, model slot, IDs, digest (7 chars), budgets, argv, raw journal. */
export function BuildDetails({build,state,readOnly=false,children}:{build:BuildController;state:BuildState;readOnly?:boolean;children?:ReactNode}){
 const task=state.task!,usable=build.canAct()&&!state.uncertain;
 return <details className="zer0-build-details" key={task.id}><summary>{DETAILS_COPY.summary}</summary>
  <div className="zer0-build-details-body" role="region" aria-label={DETAILS_COPY.summary} tabIndex={0}>
   {children}
   <EvidenceLegend/>
   <dl className="zer0-record-facts">
    <dt>{DETAILS_COPY.model}</dt><dd>{DETAILS_COPY.modelSlot}</dd>
    <dt>{DETAILS_COPY.task}</dt><dd><code>{task.id}</code></dd>
    {task.draft&&<><dt>{DETAILS_COPY.draft}</dt><dd><code>{task.draft.id}</code></dd></>}
    <dt>{DETAILS_COPY.status}</dt><dd>{task.status}</dd>
    {task.bindingDigest&&<><dt>{DETAILS_COPY.digest}</dt><dd><code title={task.bindingDigest}>{task.bindingDigest.slice(0,7)}</code></dd></>}
    <dt>{DETAILS_COPY.budget}</dt><dd><details className="zer0-details-budget"><summary>{DETAILS_COPY.steps(task.budget.steps,task.budget.maxSteps)}</summary>{DETAILS_COPY.tokens(task.budget.chargedTokens,task.budget.maxTokens)} · {task.budget.elapsedUnconfirmed?'Elapsed unavailable':DETAILS_COPY.time(task.budget.elapsedMs,task.budget.maxWallMs)}</details></dd>
    {(task.stopReason||task.error)&&<><dt>{DETAILS_COPY.stopReason}</dt><dd>{task.stopReason&&<p>{task.stopReason}</p>}{task.error&&<><p>{task.error.what}</p><p>{task.error.why}</p><p>{task.error.change}</p><p>{task.error.verify}</p></>}</dd></>}
    {task.interruptionReason&&<><dt>{TASK_STATE_COPY.needsYou}</dt><dd>{task.interruptionReason}</dd></>}
    {task.finalSummary&&<><dt>{DETAILS_COPY.summaryQuote}</dt><dd>“{task.finalSummary}”</dd></>}
   </dl>
   <section aria-label={DETAILS_COPY.journal}><h4>{DETAILS_COPY.journal}</h4>
    <ol className="zer0-details-journal">{state.steps.map(step=><li key={step.n} data-outcome={step.outcome}><EvidenceMark kind={stepEvidence(step,step===liveStep(state))}/> {step.n} · {step.action}{step.path&&<> · <code>{step.path}</code></>}<p>{step.summary}</p>{step.modelNote&&<p className="zer0-source-caption">{step.modelNote}</p>}</li>)}</ol>
   </section>
   {task.runCount>0&&<section aria-label={DETAILS_COPY.receipts}><h4>{DETAILS_COPY.receipts}</h4>
    {state.runs.map((run,index)=><ReceiptDetails key={run.id} run={run} index={index} build={build} usable={usable} canRetire={!readOnly&&task.dispositionAvailable}/>)}
    {state.runs.length<task.runCount&&<p>{DETAILS_COPY.receiptsIncomplete}</p>}
   </section>}
  </div>
 </details>;
}

/** A8 / F89: Cmd-. stops (the Mac convention). Esc stops only while focus is inside the timeline,
 * because Esc already closes sheets and menus. */
export function isStopShortcut(event:Pick<KeyboardEvent,'key'|'metaKey'|'ctrlKey'|'altKey'|'shiftKey'>,focusInTimeline:boolean){
 if(event.key==='.'&&event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.shiftKey)return true;
 return event.key==='Escape'&&focusInTimeline&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.shiftKey;
}
