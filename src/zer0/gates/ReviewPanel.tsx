/** A7 Review panel (Changes). Read-only rendering plus the explicit Review/Apply gates. */
import type {ReactNode,Ref} from 'react';
import {useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {projectFolderName,type BuildController,type BuildState} from '../state/buildController';
import {GATES_COPY as T} from './gatesCopy';
import {UNDO_COPY as U} from './undoCopy';
import {undoConfirmKey,undoFocusTarget,type UndoControl,type UndoRecovery,type UndoSurface} from './undoApply';
import {undoObservation} from './undoState';
import {diffCandidateReview,reviewCardDiffs,FileDiffCard,type CandidateFileDiff,type LineDiff,type DiffCommentsControl} from './reviewAdapter';
import {REVIEW_COPY} from '../review/reviewCopy';
import {askForChangesMessage,commentKey,diffNavKey,pickTarget,putComment,relationsTo,removeComment,type DiffComment,type DiffCommentTarget} from '../review/diffReview';
import {type PrimaryControl} from './reviewFlow';
import {approveForMe,type ApproveForMeSetting} from './applyMode';
import {ReviewGatesContext,type ReviewGates,type ReviewEntry} from './reviewGates';
import {FOLDER_CHECK_COPY as F} from './folderCheckCopy';
import {CODEX_COPY} from '../chat/codexCopy';
import type {FilePanelActions} from '../filePanel/CodingFilePanel';
import {boundDigest,fileUnchecked,folderCheckAfterReload,folderFileLabel,folderSummary,outsideReasonLine,type FolderCheckFlow} from './folderCheck';
const MAX_PAGES=16;
/** The project folder name used in the confirm ("Apply 3 files to todo-app?"). */
export function reviewFolderName(state:BuildState){return projectFolderName(state);}
/** Identity of one complete candidate read: a new digest (or failed revision) needs its own read. */
export function candidateKey(state:BuildState){const task=state.task;if(!task||task.candidateRecorded===false)return null;return task.bindingDigest?`${task.id}:${task.bindingDigest}`:['failed','cancelled'].includes(task.status)&&!task.active?`${task.id}:${task.status}:${state.revision}`:null;}
/**
 * Codex pass: what one finished candidate read left behind. 'dropped' means the reply never landed for this
 * candidate (task re-selected, generation fenced, or a read joined late); that is not a failure and is read again.
 * Only a recorded candidate-read error, or more pages than the panel reads, is 'failed'.
 */
export function candidateReadOutcome(s:Pick<BuildState,'task'|'revision'|'diffCursor'|'diffRevision'|'diffError'>,target:string):'ok'|'failed'|'dropped'{
 if(candidateKey(s as BuildState)!==target)return 'dropped';
 if(s.diffError)return 'failed';
 if(s.diffRevision!==null&&!s.diffCursor)return 'ok';
 if(s.diffCursor)return 'failed';
 return 'dropped';
}
/** Read only missing pages. Reopen with existing verified pages immediately, and reread once after a dropped
 * response or invalidated observation. A read that fails here waits for the explicit retry button. */
function useCandidate(build:Pick<BuildController,'loadDiff'|'getSnapshot'>,state:BuildState){
 const key=candidateKey(state),[failedKey,setFailedKey]=useState<string|null>(null);
 const reading=useRef<string|null>(null),latest=useRef({key,stale:state.stale});
 latest.current={key,stale:state.stale};
 const read=async(target:string,retry=false):Promise<void>=>{
  if(reading.current||latest.current.stale)return;
  const first=build.getSnapshot();
  if(candidateKey(first)!==target||!retry&&!first.diffCursor&&first.diffRevision!==null&&!first.diffError)return;
  reading.current=target;
  setFailedKey(null);
  try{
   for(let attempt=0;attempt<2;attempt++){
    const current=build.getSnapshot();
    if(candidateKey(current)!==target||current.stale)return;
    await build.loadDiff(attempt===0&&!retry&&!!current.diffCursor);
    for(let n=1;n<MAX_PAGES;n++){
     const page=build.getSnapshot();
     if(candidateKey(page)!==target||page.stale||page.diffError||!page.diffCursor)break;
     await build.loadDiff(true);
    }
    const outcome=candidateReadOutcome(build.getSnapshot(),target);
    if(outcome==='ok')return;
    if(outcome==='failed'){setFailedKey(target);return;}
   }
   if(candidateKey(build.getSnapshot())===target&&!build.getSnapshot().stale)setFailedKey(target);
  }finally{
   reading.current=null;
   const next=latest.current;
   if(next.key&&next.key!==target&&!next.stale)void read(next.key);
  }
 };
 const complete=!!key&&!state.stale&&!state.diffError&&!state.diffCursor&&state.diffRevision!==null;
 const failed=!!key&&(state.stale||!!state.diffError||failedKey===key);
 useEffect(()=>{
  if(key&&!complete&&!state.stale&&!reading.current&&failedKey!==key)void read(key);
 },[key,complete,state.stale,state.diffRevision]);// eslint-disable-line react-hooks/exhaustive-deps
 return {key,complete,failed,reload:()=>{if(key)void read(key,true);}};
}
/** B13: where the collected comments go. `run` puts the message in the chat box; it never sends. */
export type AskForChanges={run:(text:string)=>void;enabled:boolean};
export function ReviewPanel({build,state,gates:supplied,focusPath,askForChanges,filePanel}:{build:BuildController;state:BuildState;gates?:ReviewGates;focusPath?:string|null;askForChanges?:AskForChanges;filePanel?:FilePanelActions|null}){
 const context=useContext(ReviewGatesContext),gates=supplied??context;
 if(!gates)return null;
 return <ReviewPanelBody build={build} state={state} gates={gates} focusPath={focusPath} askForChanges={askForChanges} filePanel={filePanel}/>;
}
/**
 * B13 inline comments for one candidate. They belong to one digest: a new digest
 * (or none) clears them, because the line numbers no longer match.
 */
export function useDiffComments(digest:string|null,order:readonly string[]):DiffCommentsControl&{clear():void}{
 const [list,setList]=useState<readonly DiffComment[]>([]),[editing,setEditing]=useState<string|null>(null);
 useEffect(()=>{setList([]);setEditing(null);},[digest]);
 return {list,editing,
  open:(t:DiffCommentTarget)=>setEditing(commentKey(t)),
  save:(t:DiffCommentTarget,text:string)=>{setList(l=>putComment(l,t,text,order));setEditing(null);},
  remove:(key:string)=>{setList(l=>removeComment(l,key));setEditing(e=>e===key?null:e);},
  cancel:()=>setEditing(null),
  clear:()=>{setList([]);setEditing(null);}};
}
/** B13 J/K (changes) and N/P (files) inside the panel. Never while typing; focus moves without smooth scrolling. */
export function moveDiffFocus(root:HTMLElement,e:{key:string;altKey?:boolean;ctrlKey?:boolean;metaKey?:boolean;target?:unknown}):boolean{
 const move=diffNavKey(e);if(!move)return false;
 const selector=move.unit==='file'?'.zer0-review-file':'[data-diff-change]';
 const targets=[...root.querySelectorAll<HTMLElement>(selector)].filter(t=>!t.closest('details:not([open])'));
 const active=root.ownerDocument.activeElement,inside=active&&root.contains(active)?active:null;
 const i=pickTarget(relationsTo(targets,inside),move.delta);
 if(i<0)return false;
 targets[i].scrollIntoView?.({block:'nearest'});targets[i].focus({preventScroll:true});
 return true;
}
/** B13: the collected comments and the one "Ask for these changes" button. */
export function AskForChangesBar({comments,ask,onDone}:{comments:readonly DiffComment[];ask:AskForChanges;onDone:()=>void}){
 const C=REVIEW_COPY.comments;
 if(!comments.length)return null;
 return <div className="zer0-diff-ask" role="group" aria-label={C.region}>
  <span className="zer0-diff-ask-count">{C.count(comments.length)}</span>
  {!ask.enabled&&<span className="zer0-review-note">{C.askWait}</span>}
  <button type="button" disabled={!ask.enabled} onClick={()=>{ask.run(askForChangesMessage(comments));onDone();}}>{C.ask}</button>
 </div>;
}
function ReviewPanelBody({build,state,gates,focusPath,askForChanges,filePanel}:{build:BuildController;state:BuildState;gates:ReviewGates;focusPath?:string|null;askForChanges?:AskForChanges;filePanel?:FilePanelActions|null}){
 const task=state.task,digest=task?.bindingDigest??null;
 const candidate=useCandidate(build,state);
 useSyncExternalStore(gates.flow.subscribe,gates.flow.getSnapshot,gates.flow.getSnapshot);
 const seenDigest=useSyncExternalStore(gates.seen.subscribe,gates.seen.getSnapshot,gates.seen.getSnapshot);
 const parsed=useMemo(()=>{
  if(!state.diff)return null;
  const next=diffCandidateReview(state.diff);
  if(next.complete&&!next.malformed)return next;
  // Show whatever already parsed while later pages are still arriving; a broken partial stays hidden.
  if(!next.malformed&&next.files.length)return next;
  return candidate.complete?next:null;
 },[candidate.complete,state.diff]);
 const ok=!!parsed&&!parsed.malformed,files:readonly CandidateFileDiff[]=ok?parsed!.files:[];
 const paths=files.map(f=>f.path).join('\u0000');
 const order=useMemo(()=>paths?paths.split('\u0000'):[],[paths]);
 const comments=useDiffComments(digest,order),panel=useRef<HTMLElement>(null);
 const [selection,setSelection]=useState<{key:string;excluded:ReadonlySet<string>}|null>(null);
 // Register the exact inventory before the file cards' passive effects report rendering.
 useLayoutEffect(()=>gates.seen.begin(digest,ok?order:[]),[gates.seen,digest,ok,order]);
 if(!task)return <p role="status">{T.noChanges}</p>;
 const deletions=files.filter(f=>f.diff.status==='D').length;
 const control=gates.flow.primary(files.length,deletions);
 const selectionKey=candidate.key;
 const canChooseFiles=control.kind==='approve'&&files.length>1&&!!selectionKey;
 const showSelection=canChooseFiles&&!task.wholeCandidateReview;
 const excluded=showSelection&&selection?.key===selectionKey?selection.excluded:null;
 const selected=excluded?files.filter(file=>!excluded.has(file.path)):files;
 const selectedPaths=selected.length<files.length?selected.map(file=>file.path):undefined;
 function includeFile(path:string,include:boolean){
  if(!selectionKey)return;
  setSelection(previous=>{
   const next=new Set(previous?.key===selectionKey?previous.excluded:[]);
   if(include)next.delete(path);else next.add(path);
   return {key:selectionKey,excluded:next};
  });
 }
 const entry=digest?gates.flow.entry(task.id,digest):null;
 const loading=!!candidate.key&&!candidate.complete&&!candidate.failed&&files.length===0&&!parsed&&task.candidateRecorded!==false;
 return <section ref={panel} className="zer0-review-panel" aria-label={T.panelLabel} onKeyDown={e=>{if(panel.current&&moveDiffFocus(panel.current,{key:e.key,altKey:e.altKey,ctrlKey:e.ctrlKey,metaKey:e.metaKey,target:e.target}))e.preventDefault();}}>
  {/* Codex pass: 'Approve for me' moved to the composer's Permissions menu (PermissionsMenu.tsx); same setting. */}
  {/* Actions live in a fixed top bar, never under the file scroll. the internal digest is not shown. */}
  <div className="zer0-review-toolbar">
   <ReviewPrimary control={control} gates={gates} build={build} folder={reviewFolderName(state)} seen={!!digest&&seenDigest===digest} fileCount={files.length} deletions={deletions} selectedPaths={selectedPaths}/>
   {askForChanges&&<AskForChangesBar comments={comments.list} ask={askForChanges} onDone={comments.clear}/>}
   {task&&gates.flow.wasAutoAborted(task.id)&&<p role="status">{T.digestChanged}</p>}
   {entry?.phase==='refused'&&entry.reason&&<p role="alert">{T.changesUnavailable}</p>}
  </div>
  <div className="zer0-review-scroll">
   {task.candidateRecorded===false?<p role="status">{T.noChanges}</p>:!candidate.key?<p role="status">{T.notReadyYet}</p>:loading?<div className="zer0-review-skeleton" role="status" aria-busy="true"><span className="zer0-sr-only">{CODEX_COPY.panel.loading}</span><span className="zer0-review-skeleton-bar" aria-hidden="true"/><span className="zer0-review-skeleton-bar" aria-hidden="true"/><span className="zer0-review-skeleton-bar" aria-hidden="true"/></div>:null}
   {/* Codex pass (L7): one quiet line; the server's words only under Details, never inline. */}
   {(candidate.failed||parsed&&!ok)&&<div className="zer0-review-unavailable" role="status"><p>{T.changesUnavailable} <button type="button" className="zer0-link-button" disabled={state.diffLoading||state.stale} onClick={candidate.reload}>{T.readChangesAgain}</button></p>{(state.diffError??state.error)&&<details className="zer0-review-details"><summary>{T.details}</summary><p>{state.diffError??state.error}</p></details>}</div>}
   {task.wholeCandidateReview&&<p className="zer0-review-note">{canChooseFiles&&T.wholeCandidateReview+' '}{T.reactCheckScope(task.checkInputChanges)}</p>}
   {ok&&files.length===0&&<p role="status">{T.noChanges}</p>}
   {focusPath&&ok&&!files.some(f=>f.path===focusPath)&&<p role="status">{T.fileNotInDraft(focusPath)}</p>}
   {files.length>0&&<ul className="zer0-review-files" aria-label={T.tabChanges}>{files.map(file=><li key={file.path}>
    {showSelection&&<label className="zer0-review-note"><input type="checkbox" aria-label={T.includeFile(file.path)}
     checked={!excluded?.has(file.path)} disabled={!control.enabled} onChange={event=>includeFile(file.path,event.currentTarget.checked)}/> Include in Apply</label>}
    <ReviewFileCard path={file.path} diff={file.diff} oldMode={file.oldMode} newMode={file.newMode} focused={focusPath===file.path} onOpenCode={file.diff.status!=='D'&&filePanel?.canOpen(state,file.path)?()=>{filePanel.open(state,file.path);}:undefined} comments={askForChanges?comments:undefined} onShown={()=>{if(digest)gates.seen.markShown(digest,file.path);}}/>
   </li>)}</ul>}
   {files.length>0&&<p className="zer0-review-note zer0-muted">{REVIEW_COPY.keysHint}</p>}
   {selectedPaths?.length ? <p className="zer0-review-note" role="status">{T.confirmDeletions(selected.filter(file=>file.diff.status==='D').length)}</p> : null}
   {task.selectedApply&&<p className="zer0-review-note">{T.checksBeforeSelection}</p>}
   {control.kind!=='unconfirmed'&&gates.folder&&folderCheckAfterReload(task as Parameters<typeof folderCheckAfterReload>[0])&&<FolderCheck flow={gates.folder} build={build}/>}
  </div>
 </section>;
}
export function ReviewPrimary({control,gates,build,folder,seen,fileCount,deletions=0,selectedPaths}:{control:PrimaryControl;gates:ReviewGates;build:BuildController;folder:string;seen:boolean;fileCount:number;deletions?:number;selectedPaths?:readonly string[]}){
 const cancel=useRef<HTMLButtonElement>(null),go=useRef<HTMLButtonElement>(null);
 const confirming=control.kind==='confirm',focusCancel=confirming&&control.deletions>0;
 useEffect(()=>{if(confirming)(focusCancel?cancel:go).current?.focus();},[confirming,focusCancel]);
 switch(control.kind){
  case 'none':return null;
  case 'auto-waiting':return <p className="zer0-review-note" role="status">{T.autoWaiting}</p>;
  case 'read-only':return <p className="zer0-review-note" role="status">{T.readOnly}</p>;
  case 'review-first':return fileCount?<p className="zer0-review-note" role="status">{T.reviewFirst}</p>:null;
  case 'approve':return <div className="zer0-review-actions"><p className="zer0-review-note">{selectedPaths?.length===0?T.selectAtLeastOne:seen?T.reviewedAll:T.reviewFirst}</p>
   <button type="button" className="zer0-principal" disabled={!control.enabled||selectedPaths?.length===0}
    onClick={()=>void gates.flow.approve(selectedPaths)}>{selectedPaths?.length?T.approveSelected(selectedPaths.length):T.approve}</button></div>;
  case 'apply':return <div className="zer0-review-actions">{build.getSnapshot().task?.status==='approved'&&<p className="zer0-review-note" role="status">{T.approvedState}</p>}<button type="button" className="zer0-principal" disabled={!control.enabled} onClick={()=>gates.flow.requestApply()}>{T.applyFiles(control.files)}</button></div>;
  case 'confirm':return <div className="zer0-review-confirm" role="group" aria-label={T.confirmApply(control.files,folder)}><p><strong>{T.confirmApply(control.files,folder)}</strong>{control.deletions>0&&<> {T.confirmDeletions(control.deletions)}</>}</p><button type="button" ref={cancel} onClick={()=>gates.flow.cancel()}>{T.confirmCancel}</button><button type="button" ref={go} className="zer0-principal" onClick={()=>void gates.flow.confirm()}>{T.confirmGo}</button></div>;
  case 'busy':return <div className="zer0-review-actions"><button type="button" className="zer0-principal" disabled aria-busy="true">{T.applying}</button></div>;
  case 'applied':return <AppliedRow gates={gates} build={build} folder={folder} fileCount={fileCount} deletions={deletions} filesUnconfirmed={control.filesUnconfirmed}/>;
  case 'unconfirmed':return <div className="zer0-review-unconfirmed" role="status">
   <p><strong><span aria-hidden="true">? </span>{control.gate==='approve'?T.reviewUnconfirmed:T.unconfirmedTitle}</strong></p>
   <p>{control.gate==='approve'?T.selectionUnconfirmed:T.unconfirmedBody(folder)}</p>
   {control.gate==='merge'&&gates.folder&&<FolderCheck flow={gates.folder} build={build}/>}
  </div>;
 }
}
/** B20: "Check my folder" after an unknown Apply. Press only (never automatic); disabled while it runs; unlocks nothing. */
function FolderCheck({flow,build}:{flow:FolderCheckFlow;build:BuildController}){
 useSyncExternalStore(flow.subscribe,flow.getSnapshot,flow.getSnapshot);
 const task=build.getSnapshot().task,digest=boundDigest(task);
 if(!task||!digest)return null;
 const entry=flow.entry(task.id,digest),checking=entry.phase==='checking';
 const view=entry.phase==='done'?entry.view:null,reason=view?outsideReasonLine(view):null;
 const listed=view&&(view.state==='partly-applied'||view.state==='changed-outside'||view.files.some(fileUnchecked));
 return <div className="zer0-folder-check">
  <p className="zer0-review-note">{F.checkHelp}</p>
  <button type="button" disabled={checking} aria-busy={checking||undefined} onClick={()=>void flow.check(task.id,digest)}>{checking?F.checking:F.check}</button>
  {entry.phase==='failed'&&<p role="alert">{F.failed}</p>}
  {view&&<div role="status"><p><strong>{folderSummary(view,T.unconfirmedTitle)}</strong></p>
   {listed&&<ul aria-label={F.filesLabel}>{view.files.map(file=><li key={file.path}><code>{file.path}</code> · {folderFileLabel(file)}</li>)}{view.filesOmitted>0&&<li>{F.more(view.filesOmitted)}</li>}</ul>}
   {view.state==='changed-outside'&&view.outside.paths.length>0&&<><p>{F.outsideChanged}</p><ul aria-label={F.outsideChanged}>{view.outside.paths.map(p=><li key={p}><code>{p}</code></li>)}{view.outside.pathsOmitted>0&&<li>{F.more(view.outside.pathsOmitted)}</li>}</ul></>}
   {reason&&<p className="zer0-review-note zer0-muted">{reason}</p>}
  </div>}
 </div>;
}
/** FALLBACK file card until zer0a-review's FileDiffCard lands; same rendered-notice contract for diffSeenDigest. */
/** HSE's FileDiffCard (via reviewAdapter.ts) plus the two things the panel owns: focus-on-open and the diffSeenDigest hook. */
export function ReviewFileCard({path,diff,oldMode=null,newMode=null,focused=false,comments,onShown,onOpenCode}:{path:string;diff:LineDiff;oldMode?:string|null;newMode?:string|null;focused?:boolean;comments?:DiffCommentsControl;onShown:()=>void;onOpenCode?:()=>void}){
 const ref=useRef<HTMLDivElement>(null);
 // The card renders its diff or a notice (binary, too large, deleted) synchronously, so mounting counts as shown.
 useEffect(()=>{onShown();},[diff]);// eslint-disable-line react-hooks/exhaustive-deps
 // Instant scroll (no smooth animation), then focus so VoiceOver lands on the file.
 useEffect(()=>{if(focused){ref.current?.scrollIntoView?.({block:'start'});ref.current?.focus?.({preventScroll:true});}},[focused]);
 return <div ref={ref} tabIndex={-1} className="zer0-review-file" data-path={path} data-focused={focused||undefined}><FileDiffCard path={path} diff={diff} oldMode={oldMode} newMode={newMode} comments={comments} layout="unified" openCode={onOpenCode}/></div>;
}
const NO_REVIEW:ReviewEntry={openReview:()=>false,canOpenReview:()=>false};
/**
 * File-click entry point for other lanes. Call inside the ZER0 shell (e.g. from a
 * component rendered under ConversationWorkspace): `const {openReview,canOpenReview}=useReviewEntry();`
 * Outside a shell both are inert (false).
 */
export function useReviewEntry():ReviewEntry{return useContext(ReviewGatesContext)??NO_REVIEW;}
export type {ReviewEntry};
export {ReviewGatesContext};
/** A7 "Approve for me": one global switch (off by default, remembered on this device). Shown in the panel header and in Settings. */
export function ApproveForMeSwitch({setting=approveForMe,id='zer0-approve-for-me'}:{setting?:ApproveForMeSetting;id?:string}){
 const on=useSyncExternalStore(setting.subscribe,setting.getSnapshot,()=>false);
 return <div className="zer0-approve-for-me"><label htmlFor={id}><input id={id} type="checkbox" role="switch" aria-checked={on} aria-describedby={`${id}-help`} checked={on} onChange={e=>setting.set(e.target.checked)}/> {T.approveForMe} <span className="zer0-sr-only">{on?T.switchOn:T.switchOff}</span></label><p id={`${id}-help`} className="zer0-source-caption">{T.approveForMeHelp}</p></div>;
}
/** HSE EndingCard `applyMode`: 'oneStep' exactly when the global 'Approve for me' switch is on (HSE 913d438). */
export function endingApplyMode(setting:Pick<ApproveForMeSetting,'getSnapshot'>):'review'|'oneStep'{return setting.getSnapshot()?'oneStep':'review';}
/**
 * Everything UIP passes to HSE's EndingCard from this lane, live:
 * `<EndingCard state={s} {...useEndingCardGates(s)} .../>`. Outside a shell: review mode, no panel (onOpenReview false).
 */
export function useEndingCardGates(state:Pick<BuildState,'diff'|'diffCursor'|'diffLoading'|'stale'>){
 const gates=useContext(ReviewGatesContext),setting=gates?.setting??approveForMe;
 const on=useSyncExternalStore(setting.subscribe,setting.getSnapshot,()=>false);
 const seen=useSyncExternalStore(gates?gates.seen.subscribe:NO_SUBSCRIBE,gates?gates.seen.getSnapshot:NO_SEEN,NO_SEEN);
 return {applyMode:(on?'oneStep':'review') as 'review'|'oneStep',diffSeenDigest:seen,diffs:reviewCardDiffs(state),onOpenReview:(target:{path?:string})=>gates?gates.openReview(target):false};
}
const NO_SUBSCRIBE=()=>()=>{},NO_SEEN=()=>null;
/** Render-prop form for hook-free parents (DraftActivity): `<EndingCardGates state={state}>{g=><EndingCard state={state} {...g} .../>}</EndingCardGates>`. */
export function EndingCardGates({state,children}:{state:Pick<BuildState,'diff'|'diffCursor'|'diffLoading'|'stale'>;children:(g:ReturnType<typeof useEndingCardGates>)=>ReactNode}){return <>{children(useEndingCardGates(state))}</>;}
/** Applied files stay available in Finder. Keep recovery controls for a previously interrupted operation. */
function AppliedRow({gates,build,folder,fileCount,deletions,filesUnconfirmed}:{gates:ReviewGates;build:BuildController;folder:string;fileCount:number;deletions:number;filesUnconfirmed:boolean}){
 const undo=useUndoControl(gates,build),observed=undoObservation(build.getSnapshot().task);
 const status=undo.kind==='undone'?U.undone:undo.kind==='abandoned'?U.abandoned:observed==='undo-incomplete'?U.incomplete(folder):null;
 const resume=useRef<HTMLButtonElement>(null),abandon=useRef<HTMLButtonElement>(null);
 const cancelled=useRef(false),opened=useRef<UndoRecovery|null>(null),previous=useRef<UndoControl['kind']|null>(null);
 useEffect(()=>{if(undoFocusTarget(previous.current,undo.kind,cancelled.current)==='trigger')(opened.current==='resume'?resume:abandon).current?.focus();cancelled.current=false;previous.current=undo.kind;},[undo.kind]);
 const open=(op:UndoRecovery)=>{opened.current=op;gates.undo.request(op,'panel');};
 return <div className="zer0-review-actions zer0-applied-row">
  <p role="status">{status??<><span aria-hidden="true">✓ </span>{T.applied}</>}</p>
  {!status&&fileCount>0&&<p className="zer0-review-note">{T.appliedSummary(fileCount,folder,deletions)}</p>}
  {!status&&filesUnconfirmed&&<p className="zer0-review-note" role="status">{T.filesUnconfirmed}</p>}
  <button type="button" disabled={!build.canAct()} onClick={()=>void gates.flow.showInFinder()}>{T.showInFinder}</button>
  {undo.kind==='incomplete'&&<><button type="button" ref={resume} className="zer0-principal" aria-disabled={!undo.enabled||undefined} onClick={()=>open('resume')}>{U.resume}</button><button type="button" ref={abandon} className="zer0-review-undo-trigger zer0-danger" aria-disabled={!undo.enabled||undefined} onClick={()=>open('abandon')}>{U.abandon}</button></>}
  <UndoApplyDetail gates={gates} control={undo} folder={folder} surface="panel" onCancel={()=>{cancelled.current=true;gates.undo.cancel();}}/>
 </div>;
}
function useUndoControl(gates:ReviewGates,build:Pick<BuildController,'getSnapshot'>):UndoControl{
 useSyncExternalStore(gates.undo.subscribe,gates.undo.getSnapshot,gates.undo.getSnapshot);
 // Only under the applied draft this panel shows; the flow re-checks the same task before anything is sent.
 return build.getSnapshot().task?.status==='merged'?gates.undo.control():{kind:'none'};
}
/** The confirm's words for Undo (no op) or for Resume/Abandon of a half-finished Undo. */
const CONFIRM_COPY={
 undo:{title:U.confirmUndo,body:U.confirmUndoBody,go:U.confirmGo,going:U.undoing},
 resume:{title:U.confirmResume,body:U.confirmResumeBody,go:U.confirmResumeGo,going:U.resuming},
 abandon:{title:U.confirmAbandon,body:U.confirmAbandonBody,go:U.confirmAbandonGo,going:U.abandoning},
} as const;
/** The in-place confirm (hook-free). Only Escape is handled on the group; Return/Space reach the focused button natively,
 * so Return on Cancel cancels and Return on the action button runs it (CR MED-3; kept for Resume/Abandon). Nothing is handled while busy. */
export function UndoConfirm({busy,folder,op,cancelRef,onCancel,onConfirm}:{busy:boolean;folder:string;op?:UndoRecovery;cancelRef?:Ref<HTMLButtonElement>;onCancel:()=>void;onConfirm:()=>void}){
 const keys={cancel:onCancel},w=CONFIRM_COPY[op??'undo'];
 return <div className="zer0-review-confirm" role="group" aria-label={w.title(folder)} onKeyDown={event=>{if(!busy&&undoConfirmKey(event.key,keys))event.preventDefault();}}>
  <p><strong>{w.title(folder)}</strong> {w.body}</p>
  {!busy&&<button type="button" ref={cancelRef} data-default-focus="true" onClick={onCancel}>{U.confirmCancel}</button>}
  <button type="button" className={op==='resume'?'zer0-principal':'zer0-principal zer0-danger'} disabled={busy} aria-busy={busy||undefined} onClick={onConfirm}>{busy?w.going:w.go}</button>
 </div>;
}
/** The lines and the in-place confirm under the status row. Cancel then the action; Cancel has default focus; Esc = Cancel.
 * Return/Space are native: Return on Cancel cancels, Return on the action button runs it (CR MED-3). */
export function UndoApplyDetail({gates,control,folder,surface,onCancel=()=>gates.undo.cancel()}:{gates:ReviewGates;control:UndoControl;folder:string;surface?:UndoSurface;onCancel?:()=>void}){
 const cancel=useRef<HTMLButtonElement>(null);
 const source=gates.undo.openedSource();
 const here=!surface||!source||source===surface;
 useEffect(()=>{if(control.kind==='confirm')cancel.current?.focus();},[control.kind]);
 if(!here)return null;
 switch(control.kind){
  case 'none':case 'undone':case 'abandoned':return null;
  case 'undo':case 'incomplete':return control.stale?<p className="zer0-review-undo-line" role="alert">{U.stale}</p>:control.blocked==='offline'?<p className="zer0-review-undo-line" role="alert">{U.offline}</p>:control.blocked==='busy'?<p className="zer0-review-undo-line" role="alert">{U.busy}</p>:control.refused?<p className="zer0-review-undo-line" role="alert">{U.refused}</p>:null;
  // Design r2: an unreadable server state shows nothing; the fixed line appears only after a press fails.
  case 'unavailable':return null;
  case 'confirm':case 'busy':return <UndoConfirm busy={control.kind==='busy'} folder={folder} op={control.op} cancelRef={cancel} onCancel={onCancel} onConfirm={()=>void gates.undo.confirm()}/>;
  case 'unconfirmed':return <p className="zer0-review-undo-line zer0-review-unconfirmed" role="status"><span aria-hidden="true">? </span>{U.unknown(folder)}</p>;
 }
}
/** Show pending operation feedback on its originating card. A saved result has no Undo button. */
export function ResultUndo({build}:{build:BuildController}){
 const gates=useContext(ReviewGatesContext);
 if(!gates)return null;
 return <ResultUndoBody gates={gates} build={build}/>;
}
function ResultUndoBody({gates,build}:{gates:ReviewGates;build:BuildController}){
 const undo=useUndoControl(gates,build),folder=reviewFolderName(build.getSnapshot());
 if(undo.kind==='none'||(undo.kind==='undo'&&!undo.blocked&&!undo.stale&&!undo.refused))return null;
 return <div className="zer0-codex-undo-detail"><UndoApplyDetail gates={gates} control={undo} folder={folder} surface="card"/></div>;
}
