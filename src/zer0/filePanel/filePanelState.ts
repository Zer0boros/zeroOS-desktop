import type {BuildResultView,BuildTaskView} from '../../../shared/buildObservation';
import type {BuildState} from '../state/buildController';

export type FileTarget = {
 conversationId:string;
 taskId:string;
 status:BuildTaskView['status'];
 observation:string|null;
 digest:string|undefined;
 resultRevision:string|undefined;
 path:string;
};

export function fileTarget(state:BuildState,path:string):FileTarget|undefined{
 const {task,result}=state;
 const draft=task?.draft;
 if(!task||!draft||draft.headId!==task.id||state.stale||state.uncertain||task.active
  ||task.candidateRecorded===false||!['review_ready','approved','merged','failed'].includes(task.status))return;
 const verified=result?.taskId===task.id?result:undefined;
 if(verified&&!verified.files.some(file=>file.path===path&&file.change!=='removed'))return;
 return {conversationId:draft.conversationId,taskId:task.id,status:task.status,path,
  observation:state.revision,digest:verified?.candidateDigest??task.bindingDigest??undefined,resultRevision:verified?.revision};
}

export function panelObservation(state:BuildState,target:FileTarget){
 return state.task?.id===target.taskId?state:state.history?.[target.taskId];
}

export function targetStillCurrent(state:BuildState,target:FileTarget){
 if(state.stale||state.uncertain)return false;
 const observed=panelObservation(state,target);
 const current=observed&&fileTarget(observed,target.path);
 return !!current&&current.conversationId===target.conversationId&&current.taskId===target.taskId&&current.status===target.status
  &&(target.digest?current.digest===target.digest:current.observation===target.observation)
  &&(!target.resultRevision||current.resultRevision===target.resultRevision);
}

/** Keep an open tab on the same candidate when its server-owned save state advances. */
export function fileTabReadTarget(state:BuildState,target:FileTarget):FileTarget|undefined{
 if(targetStillCurrent(state,target))return target;
 if(state.stale||state.uncertain||!target.digest||!['review_ready','approved'].includes(target.status))return;
 const observed=panelObservation(state,target);
 const current=observed&&fileTarget(observed,target.path);
 if(!current||current.conversationId!==target.conversationId||current.taskId!==target.taskId||current.digest!==target.digest)return;
 if(current.status!=='merged'&&!(target.status==='review_ready'&&current.status==='approved'))return;
 // Target the new observation and re-read it through the exact source fence.
 // A digest-matched target does not use the observation revision as its identity.
 return {...target,status:current.status,resultRevision:current.resultRevision};
}

export function fileTabAwaitingSave(state:BuildState,target:FileTarget):boolean{
 if(state.stale||state.uncertain||!target.digest)return false;
 const observed=panelObservation(state,target),task=observed?.task;
 return !!task&&!observed?.stale&&!observed?.uncertain&&task.id===target.taskId
  &&task.draft?.conversationId===target.conversationId&&task.draft.headId===task.id
  &&task.bindingDigest===target.digest&&task.status==='applying';
}

export function exactPanelSource(result:BuildResultView,target:FileTarget){
 return result.version===1&&result.taskId===target.taskId&&result.file?.path===target.path
  &&result.state===(target.status==='merged'?'applied':target.status==='failed'?'failed':'draft')
  &&Array.isArray(result.files)&&result.files.some(file=>file.path===target.path&&file.change!=='removed')
  &&(!target.digest||result.candidateDigest===target.digest)
  &&(!target.resultRevision||result.revision===target.resultRevision);
}

export type PanelTab =
 | {id:string;kind:'new'}
 | {id:string;kind:'code';target:FileTarget;title:string};

export type PanelState = {tabs:PanelTab[];selected:string|null};
export const emptyFilePanel:PanelState={tabs:[],selected:null};
export const maximumTabs=16;

export function fileTab(target:FileTarget):PanelTab{
 return {id:JSON.stringify([target.taskId,target.path]),kind:'code',target,title:target.path.split('/').at(-1)??target.path};
}

export function openPanelTab(panel:PanelState,tab:PanelTab,fromPicker=false):PanelState{
 const selected=panel.tabs.find(item=>item.id===panel.selected);
 const remaining=fromPicker&&selected?.kind==='new'?panel.tabs.filter(item=>item!==selected):panel.tabs;
 const already=remaining.find(item=>item.id===tab.id);
 const tabs=already?remaining.map(item=>item===already?tab:item):[...remaining,tab];
 if(tabs.length>maximumTabs)return panel;
 return {tabs,selected:tab.id};
}

export function closePanelTab(panel:PanelState,id:string):PanelState{
 const position=panel.tabs.findIndex(tab=>tab.id===id);
 if(position<0)return panel;
 const tabs=panel.tabs.filter(tab=>tab.id!==id);
 const selected=panel.selected===id?(tabs[position]??tabs[position-1])?.id??null:panel.selected;
 return {tabs,selected};
}

export function panelShortcut(event:Pick<KeyboardEvent,'key'|'metaKey'|'altKey'|'ctrlKey'|'shiftKey'|'isComposing'>){
 if(!event.metaKey||event.altKey||event.ctrlKey||event.shiftKey||event.isComposing||!/^[1-9]$/.test(event.key))return;
 return Number(event.key)-1;
}
