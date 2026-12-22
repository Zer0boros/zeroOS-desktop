/**
 * Codex pass: the composer's Permissions menu. Replaces the "How ZER0 applies changes… / Folders & access…" popover.
 * Observes the current folder's tool tiers, with Change… linked to Access settings.
 * A task with its own save receipt is independent of the global draft approval switch.
 */
import {useContext,useEffect,useId,useRef,useState,useSyncExternalStore} from 'react';
import {ChevronDown,ShieldCheck} from 'lucide-react';
import type {BuildState} from '../state/buildController';
import type {BuildProjectView} from '../../../shared/buildObservation';
import {ReviewGatesContext} from './reviewGates';
import {approveForMe,type ApproveForMeSetting} from './applyMode';
import {GATES_COPY as T} from './gatesCopy';
import {CODEX_COPY} from '../chat/codexCopy';
const P=CODEX_COPY.permissions;
/** The folder shown in the menu: the conversation's coding project, else the current task's project. */
export function permissionsFolder(state:Pick<BuildState,'projects'|'task'|'projectId'|'result'>|undefined,projectId?:string|null){
 if(!state)return null;
 const id=projectId??state.task?.projectId??state.projectId,project=(state.projects??[]).find(p=>p.id===id);
 const path=project?.path??(state.result&&state.result.taskId===state.task?.id?state.result.directory:undefined);
 if(!path)return null;
 return {path,name:path.split('/').filter(Boolean).at(-1)??path};
}
const SERVER_OFF=()=>false;
type CheckedTools={id:string;tools:BuildProjectView['readTools'];catalogProject:BuildProjectView|undefined};
export function reconcilePermissionTiers(projectId:string|undefined|null,catalogProject:BuildProjectView|undefined,checked:CheckedTools|null){
 if(!checked||checked.id!==projectId)return null;
 if(catalogProject?.id===projectId&&catalogProject&&catalogProject!==checked.catalogProject){
  return {id:checked.id,tools:catalogProject.readTools,catalogProject};
 }
 return checked;
}
function sessionSave(task:BuildState['task']|undefined){
 if(!task?.save)return null;
 const state=task.save.state;
 if(state==='saved'&&task.status==='merged')return {label:P.saved,help:P.savedHelp};
 if(state==='not-attempted'&&(!task.active||!['queued','preparing','generating','testing','needs_you','review_ready'].includes(task.status)))return null;
 if(state==='not-attempted')return {label:P.autoSave,help:P.autoSaveHelp};
 if(task.active&&state==='saving'&&['review_ready','applying'].includes(task.status))return {label:P.saving,help:P.autoSaveHelp};
 if(state==='refused')return task.status==='review_ready'?{label:P.needsReview,help:P.reviewHelp}:null;
 if(state==='failed')return {label:CODEX_COPY.card.state.saveFailed,help:P.failedHelp};
 return {label:P.unconfirmed,help:P.unconfirmedHelp};
}
export function PermissionsMenu({buildState,projectId,saveTask,onChangeFolder,refreshReadTools,showFolder=true,setting:supplied}:{buildState?:BuildState;saveTask?:BuildState['task'];projectId?:string|null;onChangeFolder?:()=>void;refreshReadTools?:(id:string)=>Promise<BuildProjectView['readTools']>;showFolder?:boolean;setting?:ApproveForMeSetting}){
 const gates=useContext(ReviewGatesContext),setting=supplied??gates?.setting??approveForMe;
 const on=useSyncExternalStore(setting.subscribe,setting.getSnapshot,SERVER_OFF);
 const ref=useRef<HTMLDetailsElement>(null),id=useId(),switchId=`${id}-approve`,captionId=`${id}-caption`;
 const observation=useRef(0),[checkedProject,setCheckedProject]=useState<CheckedTools|null>(null);
 useEffect(()=>{if(typeof document==='undefined')return;const close=(e:Event)=>{const el=ref.current;if(!el?.open)return;if(e instanceof KeyboardEvent){if(e.key==='Escape'){el.open=false;el.querySelector('summary')?.focus();}return;}if(!el.contains(e.target as Node))el.open=false;};
  document.addEventListener('pointerdown',close);document.addEventListener('keydown',close);return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',close);};},[]);
 const folder=permissionsFolder(buildState,projectId),save=sessionSave(saveTask),mode=save?.label??(on?P.auto:P.review);
 const catalogProject=buildState?.projects.find(project=>project.id===projectId);
 const currentTools=reconcilePermissionTiers(projectId,catalogProject,checkedProject);
 useEffect(()=>{
  if(catalogProject&&!buildState?.stale&&!buildState?.catalogLoading&&!buildState?.catalogError){
   setCheckedProject(checked=>reconcilePermissionTiers(projectId,catalogProject,checked));
  }
 },[checkedProject,projectId,catalogProject,buildState?.stale,buildState?.catalogLoading,buildState?.catalogError]);
 const readTools=projectId&&!buildState?.stale&&!buildState?.catalogLoading&&!buildState?.catalogError
  ? refreshReadTools
    ? currentTools?.tools
    : catalogProject?.readTools
  : undefined;
 function onMenuToggle(open:boolean){
  const request=++observation.current;
  setCheckedProject(null);
  if(!open||!projectId||!refreshReadTools)return;
  void refreshReadTools(projectId).then(tools=>{
   if(tools&&request===observation.current&&ref.current?.open)setCheckedProject({id:projectId,tools,catalogProject});
  },()=>{});
 }
 return <details ref={ref} className="zer0-composer-access zer0-permissions" onToggle={event=>onMenuToggle(event.currentTarget.open)}>
  <summary aria-label={P.summaryLabel(mode)} title={P.label}><ShieldCheck size={14} aria-hidden="true"/><span>{mode}</span><ChevronDown size={12} aria-hidden="true"/></summary>
  <div className="zer0-permissions-menu" role="group" aria-label={P.label}>
   {showFolder&&<><div className="zer0-perm-row">
    <div className="zer0-perm-text"><span className="zer0-perm-label">{P.folder}</span><span className="zer0-perm-value">{folder?.name??P.noFolder}</span></div>
    {onChangeFolder&&<button type="button" className="zer0-link-button" aria-label={T.changeFolderLabel} onClick={()=>{if(ref.current)ref.current.open=false;onChangeFolder();}}>{P.change}</button>}
   </div>
   {readTools?.tier==='approved-reads'&&<div className="zer0-perm-row">
    <div className="zer0-perm-text"><span className="zer0-perm-label">Read tools</span>
     <span className="zer0-perm-value">{readTools.decision==='allow'?'Approved folder':'Folder approval required'}</span></div>
   </div>}
   {readTools?.draftEdits&&<div className="zer0-perm-row">
    <div className="zer0-perm-text"><span className="zer0-perm-label">Draft edits</span>
     <span className="zer0-perm-value">{readTools.draftEdits==='allow'?'Draft only':'Folder approval required'}</span></div>
   </div>}
   {readTools?.sealedChecks&&<div className="zer0-perm-row">
    <div className="zer0-perm-text"><span className="zer0-perm-label">Project checks</span>
     <span className="zer0-perm-value">{readTools.sealedChecks==='allow'?'When the local runner is available':'Folder approval required'}</span></div>
   </div>}
   <div className="zer0-perm-sep" role="separator"/></>}
   <div className="zer0-perm-row">
    <label className="zer0-perm-label-strong" htmlFor={switchId}>{T.approveForMe}</label>
    <button type="button" id={switchId} role="switch" aria-checked={on} aria-describedby={captionId} className="zer0-switch" data-on={on||undefined} onClick={()=>setting.set(!on)}><span className="zer0-switch-thumb" aria-hidden="true"/><span className="zer0-sr-only">{on?T.switchOn:T.switchOff}</span></button>
   </div>
   <p id={captionId} className="zer0-perm-caption">{save?save.help+' '+P.switchHelp:T.approveForMeHelp}</p>
  </div>
 </details>;
}
