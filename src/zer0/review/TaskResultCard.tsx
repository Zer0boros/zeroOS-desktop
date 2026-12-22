/**
 * Codex pass: the ONE result card per finished task (replaces the A5 ending card in the transcript; EndingCard.tsx and
 * its pure helpers stay and are reused here). What it did is the reply text above it; the card holds the facts:
 * state word, files changed with +/− counts, View changes (diff), Checks / Tests / Tried it rows and one Details drawer.
 * Show in Finder / Copy path sit in the More menu. Never approves or applies; the Review panel does that.
 */
import {Children,Fragment,isValidElement,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {MoreHorizontal,ChevronRight,ChevronDown} from 'lucide-react';
import type {BuildState} from '../state/buildController';
import type {CandidateFileDiff,DiffStatus} from './lineDiff';
import {DiffStatusBadge,FileChangeView} from './FileDiffCard';
import {CopyPathButton} from './CopyPathButton';
import {REVIEW_COPY} from './reviewCopy';
import {RESULT_VERIFY_TIMEOUT_MS} from './verifyTimeout';
import {draftingTask,gateEndingPhase,endingDiffs,endingFiles,endingPhase,endingPrimaryLabel,endingReason,endingRows,recordedFailureLine,verifiedResult,type ApplyMode,type EndingFile,type EndingPhase,type EndingRow,type OpenReviewTarget} from './EndingCard';
import {recordedFileChanges} from '../chat/BuildActivity';
import {CODEX_COPY} from '../chat/codexCopy';
import {GATES_COPY} from '../gates/gatesCopy';
import {testSummary,userBuildProse} from '../chat/runPresentation';
import {failureReasonKey} from '../gates/failureModel';
import {taskForFailureCopy} from '../chat/BuildActivity';
const C=CODEX_COPY.card;
export type TaskResultCardProps={
 state:BuildState;readOnly?:boolean;disabled?:boolean;
 applyMode?:ApplyMode;diffSeenDigest?:string|null;diffs?:readonly CandidateFileDiff[]|null;
 /** Opens the Review panel (at a file); false when no panel can show (the card then shows the diff inline). */
 onOpenReview:(target:OpenReviewTarget)=>boolean|void;
 /** Reads the diff (more=true for the next page). The card asks for each page once, for the +/− counts. */
 onLoadDiff?:(more:boolean)=>void;
 onShowInFinder?:()=>void;
 /** Read-only turns: open one file's verified text (HistoricalResult shows it). */
 onOpenFile?:(path:string)=>void;
 /** The Coding chat opens a verified file beside the transcript. */
 onInspectFile?:(path:string)=>boolean;
 /** Feedback from an already pending operation. */
 undo?:ReactNode;
 /** Extra items for the More menu (Save a copy elsewhere, Discard draft). */
 menuItems?:ReactNode;
 /** The one Details drawer (BuildDetails), rendered last. */
 details?:ReactNode;
 /** The failure card above already states the reason: do not repeat it. */
 hideReason?:boolean;
 /** Read-only turns: the verified file list (HistoricalResult) shown in place of the card's own rows. */
 files?:ReactNode;
 /** One quiet next step ("Tell ZER0 what to fix…"); recorded status only. */
 next?:string|null;
 /** ZER0-CARD-UNDO-STATE-01: the server's confirmed Undo outcome, which replaces the applied claim. */
 undoStatus?:{text:string;tone:ResultTone}|null;
};
export type ResultTone='success'|'failure'|'neutral';
/** Tone of the state word. System green/red only for status, and always with the word. */
export function resultTone(phase:EndingPhase):ResultTone{return phase==='saved'||phase==='merged'?'success':phase==='failed'||phase==='saveFailed'?'failure':'neutral';}
const MARK:Record<ResultTone,string>={success:'✓',failure:'✕',neutral:'•'};
/** Files for the card: the verified result, else a complete diff, else the engine-confirmed file steps (no counts). */
export function resultFiles(state:BuildState,diffs:readonly CandidateFileDiff[]|null):EndingFile[]{
 if(verifiedResult(state))return endingFiles(state,diffs);
 if(diffs)return diffs.map(d=>({path:d.path,status:d.diff.status,diff:d.diff}));
 if(state.task?.selectedApply)return [];
 return recordedFileChanges(state.steps).map(f=>({path:f.path,status:(f.change==='created'?'A':'M') as DiffStatus,diff:null}));
}
/** Sum of exact +/− counts; null unless every listed file has exact counts. */
export function resultTotals(files:readonly EndingFile[]){
 if(!files.length||files.some(f=>!f.diff||!f.diff.countsExact||f.diff.binary))return null;
 return files.reduce((t,f)=>({added:t.added+f.diff!.added,removed:t.removed+f.diff!.removed}),{added:0,removed:0});
}
const afterLabel=(label:string)=>{const i=label.indexOf(' · ');return i<0?label:label.slice(i+3);};
/**
 * int-b69190: the UIP Checks / Tests / Tried it rows (fix b69188) carrying Codex's receipt truth (ecfdf64, 8c1ace4).
 * Tests come from confirmed runner receipts (testSummary) once any command was recorded; a final-checks failure
 * without a recorded count still reads failed. Otherwise the UIP rows are unchanged.
 */
export function resultRows(state:BuildState):EndingRow[]{
 const [checks,tests,tried]=endingRows(state),task=state.task!;
 const finalChecksFailed=!state.stale&&task.status==='failed'&&failureReasonKey(task)==='final_checks';
 const c:EndingRow=finalChecksFailed&&checks.tone!=='failed'?{...checks,tone:'failed',detail:afterLabel(CODEX_COPY.runTruth.checksFailedWithoutCount)}:checks;
 if(!state.runs.length&&!task.runCount)return [c,tests,tried];
 const t=testSummary(state);
 return [c,{...tests,tone:t.state==='passed'?'passed':t.state==='failed'?'failed':'none',detail:afterLabel(t.label)},tried];
}
/** Recorded check and test phrases. Unknown never reads as success; exit 0 alone is never "passed". */
export function resultFacts(state:BuildState):string[]{
 const [checks,tests]=resultRows(state),task=state.task!,bad=task.evidence.filter(e=>!e.ok).length;
 const a=checks.tone==='none'?null:checks.tone==='failed'?(bad?C.checks.failed(bad,task.evidence.length):CODEX_COPY.runTruth.checksFailedWithoutCount):C.checks.passed(task.evidence.length);
 const b=!state.runs.length&&!task.runCount?null:testSummary(state).label;
 return [a,b].filter((x):x is string=>!!x);
}
/** One quiet line under the file list, from real data only. Never invents a Tried it or a pass. */
export function resultFactLine(state:BuildState):string{
 const [checks,tests]=resultFacts(state);
 if(tests)return tests;
 if(checks)return checks;
 return C.noChecksRan;
}
/** How many files the card shows before "Show N more files" (Codex card shows 3). */
export const RESULT_FILE_PREVIEW=3;
/** True once `active` has held for `ms` under `key`. Keyed by task, not revision, so a re-read never restarts it. */
function useExpired(key:string,active:boolean,ms:number){
 const [expiredKey,setExpiredKey]=useState<string|null>(null);
 useEffect(()=>{if(!active)return;const timer=setTimeout(()=>setExpiredKey(key),ms);return ()=>clearTimeout(timer);},[key,active,ms]);
 return active&&expiredKey===key;
}
function Totals({added,removed}:{added:number;removed:number}){
 return <span className="zer0-codex-totals" role="img" aria-label={C.totals(added,removed)}><span data-kind="added">+{added}</span> <span data-kind="removed">−{removed}</span></span>;
}
function FileCounts({file}:{file:EndingFile}){
 if(!file.diff||file.diff.binary||!file.diff.countsExact)return null;
 return <Totals added={file.diff.added} removed={file.diff.removed}/>;
}
/** True when `menuItems` has something to show. An empty fragment does not count (a discarded draft used to open an empty More menu). */
export function hasMenuItems(node:ReactNode):boolean{
 return Children.toArray(node).some(child=>{
  if(child==null||child==='')return false;
  if(isValidElement(child)&&child.type===Fragment)return hasMenuItems((child.props as {children?:ReactNode}).children);
  return true;
 });
}
/** A small menu (native details/summary: keyboard and VoiceOver work without script). Closes on Escape and outside clicks. */
export function MoreMenu({label,children}:{label:string;children:ReactNode}){
 const ref=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{if(typeof document==='undefined')return;const close=(e:Event)=>{const el=ref.current;if(!el?.open)return;if(e instanceof KeyboardEvent){if(e.key==='Escape'){el.open=false;el.querySelector('summary')?.focus();}return;}if(!el.contains(e.target as Node))el.open=false;};
  document.addEventListener('pointerdown',close);document.addEventListener('keydown',close);return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',close);};},[]);
 return <details ref={ref} className="zer0-codex-menu"><summary aria-label={label} title={label}><MoreHorizontal size={16} aria-hidden="true"/><span className="zer0-sr-only">{label}</span></summary><div className="zer0-codex-menu-items" role="group" aria-label={label}>{children}</div></details>;
}
export function TaskResultCard({state,readOnly=false,disabled=false,applyMode='review',diffSeenDigest=null,diffs,onOpenReview,onLoadDiff,onShowInFinder,onOpenFile,onInspectFile,undo,menuItems,details,hideReason=false,next=null,files:filesSlot,undoStatus=null}:TaskResultCardProps){
 const {diff,diffCursor,diffLoading,stale,task}=state;
 const derived=useMemo(()=>diffs===undefined||diffs===null?endingDiffs({diff,diffCursor,diffLoading,stale}):diffs,[diffs,diff,diffCursor,diffLoading,stale]);
 const [openPath,setOpenPath]=useState<string|null>(null);
 const [filesOpen,setFilesOpen]=useState(false);
 // ZER0-ENDING-CARD-FLICKER-01: a gate (approve, Apply, Undo, Show in Finder) holding the finished draft keeps the result;
 // only a draft still being written or checked hides it. Every action stays disabled until the gate settles.
 const phase=task&&!(draftingTask(task)&&!state.advisoryPending&&!state.securityPending)?gateEndingPhase(task):null;
 const busy=disabled||!!task?.active;
 const withCandidate=!!task&&!!phase&&task.candidateRecorded!==false&&['review_ready','approved','merged','saved','saveUnknown','saveFailed','failed'].includes(phase);
 const result=verifiedResult(state);
 const pendingVerify=withCandidate&&!result&&!state.stale&&!state.resultError&&!state.resultTimedOut;
 // Kill the stuck "Checking files…": at most RESULT_VERIFY_TIMEOUT_MS per task, then a quiet "Files not checked".
 const verifyExpired=useExpired(String(task?.id),pendingVerify,RESULT_VERIFY_TIMEOUT_MS);
 const resultSettled=!!result||!!state.resultError||!!state.resultTimedOut||verifyExpired||!!state.stale;
 // Read the diff once per task after the result read settles (never two heavy reads at once), then each later page once.
 const requested=useRef<{task:string;pages:Set<string>}>({task:'',pages:new Set()});
 useEffect(()=>{
  if(readOnly||!onLoadDiff||!withCandidate||!task||state.stale||diffLoading)return;
  const candidate=`${task.id}:${task.bindingDigest??state.revision??''}`;
  if(requested.current.task!==candidate)requested.current={task:candidate,pages:new Set()};
  const pages=requested.current.pages;
  if(!diff&&resultSettled&&!pages.has('first')){pages.add('first');onLoadDiff(false);return;}
  if(diff&&diffCursor&&!pages.has(diffCursor)&&pages.size<17){pages.add(diffCursor);onLoadDiff(true);}
 });
 if(!task||!phase)return null;
 const files=resultFiles(state,derived),totals=resultTotals(files),tone=undoStatus?.tone??resultTone(phase);
 const reason=phase==='failed'&&failureReasonKey(task)==='final_checks'
  ?userBuildProse(recordedFailureLine(task))??CODEX_COPY.runTruth.finalChecksFailedReason
  :userBuildProse(endingReason(taskForFailureCopy(task,state)));
 const applied=!!result&&result.state==='applied'&&(phase==='merged'||phase==='saved');
 const gateStatus=task.active&&task.status==='applying'?'approved':task.status;
 const canReview=!readOnly&&(gateStatus==='review_ready'||gateStatus==='approved')&&task.save?.state!=='unknown';
 // A confirmed CREATE records activity even when Stop precedes the first reviewable draft.
 const activityOnly=task.candidateRecorded===false&&!result&&!derived&&(task.status==='cancelled'||task.status==='failed');
 const canView=!activityOnly&&!readOnly&&files.length>0&&(phase==='merged'||phase==='saved'||phase==='failed');
 const tests=testSummary(state);
 const open=(path?:string)=>{
  if(onOpenReview(path?{path}:{})===true)return;
  const target=path??files[0]?.path;if(!target)return;
  if(readOnly){onOpenFile?.(target);return;}
  setOpenPath(current=>current===target?null:target);
  if(!diff&&!diffLoading&&onLoadDiff&&!requested.current.pages.has('first')){requested.current.pages.add('first');onLoadDiff(false);}
 };
 const primary=canReview?endingPrimaryLabel({applyMode,diffSeenDigest,candidateDigest:result?.candidateDigest??task.bindingDigest,fileCount:files.length})===REVIEW_COPY.ending.review?C.reviewChanges:endingPrimaryLabel({applyMode,diffSeenDigest,candidateDigest:result?.candidateDigest??task.bindingDigest,fileCount:files.length}):canView?C.viewChanges:null;
 const canShowInFinder=applied&&!!onShowInFinder;
 const folder=result?.directory,folderName=folder?.split('/').filter(Boolean).at(-1)??'';
 const hasMenu=canShowInFinder||(applied&&!!folder)||hasMenuItems(menuItems);
 const canEditTitle=['review_ready','approved','merged','saved'].includes(phase);
 const title=canEditTitle&&(!task.selectedApply||files.length>0)?(files.length?C.edited(files.length):C.noFiles):C.state[phase];
 const visible=filesOpen||files.length<=RESULT_FILE_PREVIEW?files:files.slice(0,RESULT_FILE_PREVIEW);
 const hidden=Math.max(0,files.length-RESULT_FILE_PREVIEW);
 const rows=resultRows(state),S=REVIEW_COPY.ending.symbols;
 return <section className="zer0-codex-card" aria-label={C.region} data-status={phase} data-tone={tone}>
  <div className="zer0-codex-card-head">
   <div className="zer0-codex-title">
    <span className="zer0-codex-state" data-tone={tone} aria-label={undoStatus?.text??C.state[phase]}><span className="zer0-codex-state-mark" aria-hidden="true">{MARK[tone]}</span></span>
    <div className="zer0-codex-title-text">
     <span className="zer0-codex-count">{title}</span>
     {totals&&<Totals added={totals.added} removed={totals.removed}/>}
    </div>
   </div>
   {(primary||undo||hasMenu)&&<div className="zer0-codex-actions">
    {undo}
    {primary&&<button type="button" className="zer0-codex-primary" disabled={busy} onClick={()=>open()}>{primary}<ChevronRight size={14} aria-hidden="true"/></button>}
    {hasMenu&&<MoreMenu label={C.moreLabel}>
     {canShowInFinder&&<button type="button" disabled={busy} onClick={onShowInFinder}>{REVIEW_COPY.ending.showInFinder}</button>}
     {applied&&folder&&<CopyPathButton path={folder} shownPath={folderName}/>}
     {menuItems}
    </MoreMenu>}
   </div>}
  </div>
  {undoStatus&&<p className="zer0-codex-reason">{undoStatus.text}</p>}
  {reason&&!hideReason&&<p className="zer0-codex-reason">{reason}</p>}
  {filesSlot?<div className="zer0-codex-files-slot">{filesSlot}</div>:files.length>0&&<>
   {activityOnly&&<p className="zer0-review-note">No preview is available because the task ended before ZER0 could verify these changes.</p>}
   <ul className="zer0-codex-files" aria-label={REVIEW_COPY.ending.filesLabel}>{visible.map(f=><li key={f.path} data-status={f.status}>
    <button type="button" className="zer0-codex-file" disabled={activityOnly||(readOnly&&!onOpenFile)}
     aria-expanded={activityOnly?undefined:openPath===f.path}
     aria-label={activityOnly?`${REVIEW_COPY.status[f.status].word} ${f.path}`:`${REVIEW_COPY.status[f.status].word} ${f.path}. ${C.openFile(f.path)}`}
     onClick={activityOnly?undefined:()=>{if(!onInspectFile?.(f.path))open(f.path);}}>
     <DiffStatusBadge status={f.status}/><code>{f.path}</code><FileCounts file={f}/>
    </button>
    {!activityOnly&&openPath===f.path&&<FileChangeView path={f.path} file={derived?.find(d=>d.path===f.path)} loading={diffLoading}/>}
   </li>)}</ul>
   {hidden>0&&<button type="button" className="zer0-codex-more-files" aria-expanded={filesOpen} onClick={()=>setFilesOpen(o=>!o)}>{filesOpen?C.hideFiles(hidden):C.showMoreFiles(hidden)}<ChevronDown size={14} aria-hidden="true"/></button>}
  </>}
  <div className="zer0-codex-facts">
   <ul className="zer0-codex-rows" aria-label={REVIEW_COPY.ending.rowsRegion}>{rows.map(row=><li key={row.key} data-tone={row.tone} data-muted={row.muted||undefined}>
    <span className="zer0-codex-row-mark" aria-hidden="true">{S[row.tone].mark}</span><span className="zer0-sr-only">{S[row.tone].word}: </span><strong>{row.label}</strong> · <span>{row.detail}</span>
   </li>)}</ul>
  </div>
  {task.wholeCandidateReview&&<p className="zer0-review-note">{GATES_COPY.reactCheckScope(task.checkInputChanges)}</p>}
  {task.selectedApply&&<p className="zer0-review-note">{GATES_COPY.checksBeforeSelection}</p>}
  {tests.reason&&<p className="zer0-review-note">{tests.reason}</p>}
  {next&&<p className="zer0-codex-next">{next}</p>}
  {details}
 </section>;
}
