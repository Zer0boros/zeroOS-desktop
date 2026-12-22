/** Per-shell wiring for the zer0a-gates lane: one seen tracker, one flow, one presence. */
import {createContext} from 'react';
import type {BuildController} from '../state/buildController';
import {approveForMe,applyModeFor,type ApplyMode,type ApproveForMeSetting} from './applyMode';
import {UndoApplyFlow} from './undoApply';
import {DiffSeenTracker,ReviewApplyFlow,type BuildGates} from './reviewFlow';
import {ReviewPresence} from './reviewPresence';
import {FolderCheckFlow} from './folderCheck';
import {recordedFileChanges} from '../chat/BuildActivity';
/** The file-click entry point for other lanes (A5 ending card, A1 timeline rows). */
export interface ReviewEntry{
 /** No path: opens the panel at the top (true when there is a draft). Path with a diff in this draft: opens at that file (true). Otherwise a silent no-op (false). */
 openReview(opts?:{path?:string}):boolean;
 /** Side-effect free: whether openReview({path}) would open at that file. */
 canOpenReview(path:string):boolean;
}
export interface ReviewGates extends ReviewEntry{seen:DiffSeenTracker;flow:ReviewApplyFlow;undo:UndoApplyFlow;
 /** B20: "Check my folder" after an unknown Apply (press only). */
 folder?:FolderCheckFlow;presence:ReviewPresence;applyMode:()=>ApplyMode;setting:ApproveForMeSetting;
 /** The shell binds the repair action to its active conversation controller. */
 repairDraft?:(taskId:string,prompt:string)=>Promise<void>;
 canRepairDraft?:(taskId:string)=>boolean;
 /** Set by the shell: opens Settings at a section (A9 'Change' opens Access). */
 openSettings?:(section:'access')=>void;
 /** Set by the shell: whether the Review panel can show right now (a Coding conversation is open). Unset = no. */
 panelAvailable?:()=>boolean}
export function createReviewGates(build:BuildGates|BuildController,applyMode?:()=>ApplyMode,setting:ApproveForMeSetting=approveForMe):ReviewGates{
 const seen=new DiffSeenTracker(),mode=applyMode??(()=>applyModeFor(setting.getSnapshot()));
 const flow=new ReviewApplyFlow(build as BuildGates,seen,mode,applyMode?()=>true:setting.stillOn);
 const presence=new ReviewPresence(),b=build as BuildGates;
 /** Changed files of the current draft: the fully read candidate, else the verified result list, else confirmed file steps. */
 const draftFiles=():string[]|null=>{const st=b.getSnapshot(),task=st.task;if(!task||task.candidateRecorded===false)return null;
  const read=seen.filesFor(task.bindingDigest);if(read)return read;
  if(st.result&&st.result.taskId===task.id)return st.result.files.map(f=>f.path);
  return recordedFileChanges(st.steps).map(f=>f.path);};
 const canOpenReview=(path:string)=>!!gates.panelAvailable?.()&&!!path&&!!draftFiles()?.includes(path);
 const openReview=(opts:{path?:string}={})=>{if(!gates.panelAvailable?.())return false;if(opts.path===undefined){if(!b.getSnapshot().task)return false;presence.open({});return true;}if(!canOpenReview(opts.path))return false;presence.open({path:opts.path});return true;};
 const gates:ReviewGates={seen,flow,undo:new UndoApplyFlow(b),folder:new FolderCheckFlow(b as never),presence,applyMode:mode,setting,openReview,canOpenReview};
 return gates;
}
/** Starts watching Coding observations for 'Approve for me'. Returns the unsubscribe. */
export function attachAutoApply(gates:ReviewGates,build:{subscribe:(l:()=>void)=>()=>void}){
 // CR R1: only a draft this session watched finish while the switch was on is auto-applied; never one already waiting.
 const offSetting=gates.setting.subscribe(()=>{if(gates.setting.getSnapshot())gates.flow.excludeCurrent();else gates.flow.forgetWatched();gates.flow.wake();});
 const offBuild=build.subscribe(()=>gates.flow.wake());gates.flow.wake();
 return()=>{offSetting();offBuild();};
}
/** Lets cards deep in the transcript open the panel without threading props through other lanes' components. */
export const ReviewGatesContext=createContext<ReviewGates|null>(null);
