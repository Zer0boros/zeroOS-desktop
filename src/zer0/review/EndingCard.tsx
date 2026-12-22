import {useEffect,useMemo,useRef,useState} from 'react';
import type {BuildResultView,BuildTaskView} from '../../../shared/buildObservation';
import type {BuildState} from '../state/buildController';
import {buildFailureSummary,folderRefusalReason,invalidActionReason,taskForFailureCopy,testTally} from '../chat/BuildActivity';
import {diffCandidateReview,type CandidateFileDiff,type DiffStatus} from './lineDiff';
import {DiffCounts,DiffStatusBadge,FileChangeView} from './FileDiffCard';
import {REVIEW_COPY as COPY} from './reviewCopy';
import {CopyPathButton} from './CopyPathButton';
import {buildReturnContextView,noteTaskFocused,observationFromTask,type ReturnContextView} from './returnContext';

import {RESULT_VERIFY_TIMEOUT_MS} from './verifyTimeout';
export {RESULT_VERIFY_TIMEOUT_MS};

/**
 * 'review' keeps the visible Review step (the default). 'oneStep' is the single 'Approve for me'
 * switch: one switch for all saving, no per-area automatic saving (the Owner's ruling as relayed by the zeroOS
 * Coordinator, Nov 17). Lane code never sets 'oneStep';
 * AuthSecurityEngineer wires the switch in zer0a-gates (approval relayed by the Coordinator, t830u). It still goes through Review.
 */
export type ApplyMode='review'|'oneStep';
export type OpenReviewTarget={path?:string};
export type EndingCardProps={
 state:BuildState;
 /**
  * Opens the Review panel (A7): at the top, or at one file. Return true when the panel
  * opened; otherwise the card shows that file inline so a click is never blank.
  * The card never approves or applies anything.
  */
 onOpenReview:(target:OpenReviewTarget)=>boolean|void;
 /** Read-only: load the review text (more=true for the next page). Each page is requested once. */
 onLoadDiff?:(more:boolean)=>void;
 /** Secondary action, e.g. focus the composer. Omitted: no button. */
 onAskForChange?:()=>void;
 applyMode?:ApplyMode;
 /** Owned by the Review panel (A7): the candidate digest whose every changed file was shown. */
 diffSeenDigest?:string|null;
 /** Precomputed diffs (e.g. from the Review panel). Omitted: derived from a fully loaded `state.diff`. */
 diffs?:readonly CandidateFileDiff[]|null;
 /** Disable the actions (e.g. when `build.canAct()` is false or an outcome is uncertain). */
 disabled?:boolean;
 /** Earlier turns: same card, no actions (Show in Finder and Copy path stay: they change nothing). */
 readOnly?:boolean;
 /**
  * Shows the applied output folder in Finder (e.g. `()=>void build.revealResult(historyId)`).
  * Offered only for a verified applied result. Omitted: no button. The server reveals the folder only.
  */
 onShowInFinder?:()=>void;
};
export type EndingFile={path:string;status:DiffStatus;diff:CandidateFileDiff['diff']|null};
export type EndingRowTone='passed'|'failed'|'finished'|'none';
export type EndingRow={key:'checks'|'tests'|'triedIt';label:string;tone:EndingRowTone;detail:string;muted:boolean};
/** Result-file verification as the card shows it. Only 'confirmed' is ever shown as known. */
export type EndingVerification='confirmed'|'pending'|'unconfirmed'|'timedOut';
export type EndingPhase='review_ready'|'approved'|'merged'|'saved'|'saveUnknown'|'saveFailed'|'failed'|'cancelled'|'discarded'|'rejected';

const CHANGE:Record<BuildResultView['files'][number]['change'],DiffStatus>={created:'A',updated:'M',removed:'D'};

/**
 * Primary button label. In 'review' mode it is always "Review and apply" and never
 * "Apply N files". Only 'oneStep' with this exact candidate's diff seen reads "Apply N files".
 * Either way the button only opens the Review panel.
 */
export function endingPrimaryLabel({applyMode='review',diffSeenDigest=null,candidateDigest,fileCount}:{applyMode?:ApplyMode;diffSeenDigest?:string|null;candidateDigest:string|null;fileCount:number}){
 return applyMode==='oneStep'&&!!candidateDigest&&diffSeenDigest===candidateDigest&&fileCount>0?COPY.ending.apply(fileCount):COPY.ending.review;
}
/** The verified result for this task, or null when stale, missing or another task's. */
export function verifiedResult(state:BuildState):BuildResultView|null{
 const task=state.task,result=state.result;
 return task&&result&&!state.stale&&result.taskId===task.id?result:null;
}
/** Candidate digest the card is about: the verified result's, else the task's binding digest. */
export function endingCandidateDigest(state:BuildState):string|null{return verifiedResult(state)?.candidateDigest??state.task?.bindingDigest??null;}
/** Final state of the card. Never 'review_ready' for a failed or stopped run; null while the task is still working. */
export function endingPhase(task:BuildTaskView):EndingPhase|null{
 if(task.status==='merged')return task.save?.state==='saved'?'saved':'merged';
 if(task.save?.state==='unknown')return 'saveUnknown';
 if(task.save?.state==='failed')return 'saveFailed';
 if(task.status==='failed')return 'failed';
 if(task.status==='cancelled'||task.interruption)return 'cancelled';
 if(task.status==='review_ready'||task.status==='approved'||task.status==='discarded'||task.status==='rejected')return task.status;
 return null;
}
/** ZER0-ENDING-CARD-FLICKER-01: the server reports `active` while any Coding operation holds the task, including approve,
 * Apply, Undo and Show in Finder on a finished draft. Only these statuses mean the draft is still being written or checked. */
export const DRAFTING_STATUSES:ReadonlySet<string>=new Set(['queued','preparing','generating','testing','needs_you']);
export const draftingTask=(task:BuildTaskView)=>!!task.active&&DRAFTING_STATUSES.has(task.status);
/** The finished outcome a running gate acts on: an active Apply ('applying') writes the approved candidate. */
export function gateEndingPhase(task:BuildTaskView):EndingPhase|null{return task.active&&task.status==='applying'?'approved':endingPhase(task);}
/** The server's generic error.what before the loopfix (6c8d2d2); not a reason worth showing. */
const GENERIC_FAILURE_WHAT='Coding Agent task failed.';
const MAX_REASON_CHARS=300;
/** task.error.what as one plain line (whitespace collapsed, capped), or null when missing or generic. */
export function recordedFailureLine(task:BuildTaskView):string|null{
 const what=task.error?.what?.replace(/\s+/g,' ').trim();
 if(!what||what===GENERIC_FAILURE_WHAT)return null;
 return what.length>MAX_REASON_CHARS?`${what.slice(0,MAX_REASON_CHARS-1).trimEnd()}…`:what;
}
/** One plain line for a failed or stopped run, from recorded data only. */
export function endingReason(task:BuildTaskView):string|null{
 const phase=endingPhase(task);
 // Repeated final-check failure (loopfix): the server's one-line reason is in error.what; the code stays in error.why.
 if(phase==='failed'&&task.error?.why==='BUILD_FINAL_CHECKS_FAILED')return recordedFailureLine(task)??buildFailureSummary(task);
 if(phase==='failed'||phase==='saveFailed'||phase==='saveUnknown'){
  const recorded=phase==='failed'&&task.stopReason?COPY.ending.stopReasons[task.stopReason]:undefined;
  return (phase==='failed'?folderRefusalReason(task)??invalidActionReason(task):null)??recorded??buildFailureSummary(task);
 }
 if(phase==='cancelled')return COPY.ending.stopReasons[task.stopReason??'']??COPY.ending.stoppedFallback;
 return null;
}
/** Does this phase have result files to verify? */
const hasCandidate=(task:BuildTaskView,phase:EndingPhase)=>task.candidateRecorded!==false&&['review_ready','approved','merged','saved','saveUnknown','saveFailed','failed'].includes(phase);
/** Verification state; pending past the timeout becomes 'timedOut', never success. */
export function endingVerification(state:BuildState,expired:boolean):EndingVerification{
 if(verifiedResult(state))return 'confirmed';
 if(state.resultTimedOut)return 'timedOut';
 if(state.stale||state.resultError||(state.result&&state.result.taskId!==state.task?.id))return 'unconfirmed';
 return expired?'timedOut':'pending';
}
/**
 * Changed files. The verified result is the authority for the list; diff counts are
 * attached only when the diffs name exactly the same files with the same kinds.
 */
export function endingFiles(state:BuildState,diffs:readonly CandidateFileDiff[]|null):EndingFile[]{
 const result=verifiedResult(state);
 const usable=!!diffs&&!!result&&diffs.length===result.files.length&&result.files.every(f=>diffs.some(d=>d.path===f.path&&d.diff.status===CHANGE[f.change]));
 if(result)return result.files.map(f=>({path:f.path,status:CHANGE[f.change],diff:usable?diffs!.find(d=>d.path===f.path)!.diff:null}));
 return [];
}
/** Diffs from the loaded review text, only when every page is loaded and parses cleanly. */
export function endingDiffs(state:Pick<BuildState,'diff'|'diffCursor'|'diffLoading'|'stale'>):readonly CandidateFileDiff[]|null{
 if(!state.diff||state.diffCursor||state.diffLoading||state.stale)return null;
 const parsed=diffCandidateReview(state.diff);
 return parsed.complete?parsed.files:null;
}
/** Fixed rows. Recorded facts win over the summary; unknown is never shown as success. */
export function endingRows(state:BuildState):EndingRow[]{
 const task=state.task!,R=COPY.ending.rows,evidence=task.evidence,bad=evidence.filter(e=>!e.ok).length;
 const checks:EndingRow=!evidence.length?{key:'checks',label:R.checks,tone:'none',detail:R.checksNone,muted:false}
  :bad?{key:'checks',label:R.checks,tone:'failed',detail:R.checksFailed(bad,evidence.length),muted:false}
  :{key:'checks',label:R.checks,tone:'passed',detail:R.checksPassed(evidence.length),muted:false};
 const t=task.runCount>0?testTally(state):null;
 const tests:EndingRow=!t?{key:'tests',label:R.tests,tone:'none',detail:R.testsNone,muted:false}
  :t.failed?{key:'tests',label:R.tests,tone:'failed',detail:R.testsFailed(t.failed)+(t.complete?'':` · ${R.testsPartial}`),muted:false}
  :{key:'tests',label:R.tests,tone:'finished',detail:R.testsFinished+(t.complete?'':` · ${R.testsPartial}`),muted:false};
 return [checks,tests,{key:'triedIt',label:R.triedIt,tone:'none',detail:R.triedItNotRun,muted:true}];
}
/** True once `active` has held for `ms` under the same `key`; resets when the key changes. Never retries anything. */
function useExpired(key:string,active:boolean,ms:number){
 const [expiredKey,setExpiredKey]=useState<string|null>(null);
 useEffect(()=>{if(!active)return;const timer=setTimeout(()=>setExpiredKey(key),ms);return ()=>clearTimeout(timer);},[key,active,ms]);
 return active&&expiredKey===key;
}
/** Outlined "?" in the warning tint, always with its word (plan §3a row 2). */
function Unconfirmed({text,detail}:{text:string;detail?:string}){
 return <p className="zer0-ending-verify" data-tone="unconfirmed"><span className="zer0-ending-unconfirmed" aria-hidden="true">{COPY.ending.symbols.unconfirmed.mark}</span><span className="zer0-sr-only">{COPY.ending.symbols.unconfirmed.word}: </span>{text}{detail&&<small> · {detail}</small>}</p>;
}

/** A5: the ending card. State, quoted summary, changed files, then Checks / Tests / Tried it. Always reaches a final state. */
export function EndingCard({state,onOpenReview,onLoadDiff,onAskForChange,onShowInFinder,applyMode='review',diffSeenDigest=null,diffs,disabled=false,readOnly=false}:EndingCardProps){
 const {diff,diffCursor,diffLoading,stale,task}=state;
 const derived=useMemo(()=>diffs===undefined?endingDiffs({diff,diffCursor,diffLoading,stale}):diffs,[diffs,diff,diffCursor,diffLoading,stale]);
 const [openPath,setOpenPath]=useState<string|null>(null);
 const phase=task&&!(task.active&&!state.advisoryPending&&!state.securityPending)?endingPhase(task):null;
 const withCandidate=!!task&&!!phase&&hasCandidate(task,phase);
 const verifyKey=`${task?.id}:${state.revision}`;
 // Pages already requested for this task:revision; a new revision starts a fresh memory.
 const requested=useRef<{key:string;pages:Set<string>}>({key:'',pages:new Set()});
 const requestedPages=()=>{if(requested.current.key!==verifyKey)requested.current={key:verifyKey,pages:new Set()};return requested.current.pages;};
 const pendingVerify=withCandidate&&!verifiedResult(state)&&!state.stale&&!state.resultError;
 const verifyExpired=useExpired(verifyKey,pendingVerify,RESULT_VERIFY_TIMEOUT_MS);
 const fileLoading=!!openPath&&(diffLoading||(!!diffCursor&&!!onLoadDiff));
 const fileExpired=useExpired(`${verifyKey}:${openPath}:${diffCursor}`,fileLoading,RESULT_VERIFY_TIMEOUT_MS);
 // Load later pages for an open file, each cursor once; a failed page is never re-requested.
 useEffect(()=>{const pages=requestedPages();if(openPath&&diffCursor&&!diffLoading&&onLoadDiff&&!pages.has(diffCursor)){pages.add(diffCursor);onLoadDiff(true);}});
 // B18: record session focus after Ready surface paints (away heuristic).
 const readySurfacePre=!!task&&!!phase&&(phase==='review_ready'||phase==='approved');
 const storagePre=typeof sessionStorage!=='undefined'?sessionStorage:null;
 useEffect(()=>{if(readySurfacePre&&task)noteTaskFocused(task.id,storagePre);},[readySurfacePre,task?.id,storagePre]);
 if(!task||!phase)return null;
 const result=verifiedResult(state),files=endingFiles(state,derived),deletions=files.filter(f=>f.status==='D').length;
 const count=result?result.files.length:null,digest=endingCandidateDigest(state),reason=endingReason(taskForFailureCopy(task,state));
 const verification=withCandidate?endingVerification(state,verifyExpired):'confirmed';
 const E=COPY.ending,S=E.symbols;
 const canReview=!readOnly&&task.status==='review_ready'&&task.save?.state!=='unknown';
 // Applied files exist in the output folder: offer Show in Finder (folder) and Copy path (per file).
 const applied=!!result&&result.state==='applied'&&(phase==='merged'||phase==='saved');
 const canShowInFinder=applied&&!!onShowInFinder;
 const canAsk=!readOnly&&!!onAskForChange&&!task.active;
 const open=(path:string)=>{
  if(onOpenReview({path})===true)return;
  setOpenPath(current=>current===path?null:path);
  const pages=requestedPages();if(!diff&&!diffLoading&&onLoadDiff&&!pages.has('first')){pages.add('first');onLoadDiff(false);}
 };
 const stateLine=phase==='review_ready'||phase==='approved'||phase==='merged'||phase==='saved'?E.state[phase](count):E.state[phase]();
 const readySurface=phase==='review_ready'||phase==='approved';
 const storage=typeof sessionStorage!=='undefined'?sessionStorage:null;
 const returnCtx:ReturnContextView|null=readySurface?buildReturnContextView({task:observationFromTask(task as Parameters<typeof observationFromTask>[0]),storage}):null;
 return <section className="zer0-ending-card" aria-label={E.region} data-status={phase}>
  <p className="zer0-ending-state" role="status">{stateLine}{reason&&<span className="zer0-ending-reason"> · {reason}</span>}</p>
  {returnCtx?.error&&<p className="zer0-ending-return" role="alert" data-return-context="error">{returnCtx.error}</p>}
  {!returnCtx?.error&&returnCtx?.readySince&&<p className="zer0-ending-return" data-return-context="ready-since">{returnCtx.readySince}</p>}
  {!returnCtx?.error&&returnCtx?.away&&<p className="zer0-ending-return zer0-ending-return-away" data-return-context="away">{returnCtx.away}</p>}
  {verification==='pending'&&<Unconfirmed text={E.verify.pending}/>}
  {verification==='unconfirmed'&&<Unconfirmed text={E.verify.unconfirmed}/>}
  {verification==='timedOut'&&<Unconfirmed text={E.verify.timedOut} detail={E.verify.timedOutDetail}/>}
  {task.finalSummary&&<figure className="zer0-ending-summary"><figcaption>{E.summaryLabel}</figcaption><blockquote>{task.finalSummary}</blockquote><small>{E.summaryNote}</small></figure>}
  {files.length>0&&<div className="zer0-ending-files">
   <p className="zer0-ending-files-heading">{E.filesLabel}{deletions>0&&<> · <span className="zer0-ending-deletes"><span className="zer0-diff-badge" data-status="D" aria-hidden="true">D</span> {E.deletes(deletions)}</span></>}</p>
   <ul aria-label={E.filesLabel}>{files.map(f=><li key={f.path} data-status={f.status}>
    <button type="button" className="zer0-ending-file" aria-expanded={openPath===f.path} aria-label={`${COPY.status[f.status].word} ${f.path}. ${E.openFile(f.path)}`} onClick={()=>open(f.path)}>
     <DiffStatusBadge status={f.status}/><code>{f.path}</code>{f.diff?<DiffCounts diff={f.diff}/>:<small className="zer0-diff-counts">{E.countsPending}</small>}
    </button>
    {applied&&f.status!=='D'&&<CopyPathButton path={`${result!.directory}/${f.path}`} shownPath={f.path}/>}
    {openPath===f.path&&<FileChangeView path={f.path} file={derived?.find(d=>d.path===f.path)} loading={fileLoading&&!fileExpired}/>}
   </li>)}</ul>
  </div>}
  <ul className="zer0-ending-rows" aria-label={E.rowsRegion}>{endingRows(state).map(row=><li key={row.key} data-tone={row.tone} data-muted={row.muted||undefined}>
   <span className="zer0-ending-mark" aria-hidden="true">{S[row.tone].mark}</span><span className="zer0-sr-only">{S[row.tone].word}: </span><strong>{row.label}</strong> · <span>{row.detail}</span>
  </li>)}</ul>
  {(canReview||canAsk||canShowInFinder)&&<div className="zer0-ending-actions">
   {canReview&&<button type="button" className="zer0-ending-primary" disabled={disabled} onClick={()=>onOpenReview({})}>{endingPrimaryLabel({applyMode,diffSeenDigest,candidateDigest:digest,fileCount:count??0})}</button>}
   {canShowInFinder&&<button type="button" className="zer0-ending-secondary" disabled={disabled} onClick={onShowInFinder}>{E.showInFinder}</button>}
   {canAsk&&<button type="button" className="zer0-ending-secondary" disabled={disabled} onClick={onAskForChange}>{E.askForChange}</button>}
  </div>}
 </section>;
}
