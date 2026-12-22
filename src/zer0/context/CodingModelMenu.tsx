import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Check,ChevronDown} from 'lucide-react';
import type {CodingModelChoices} from '../../../shared/contracts/modelLibrary';
import {CODEX_COPY} from '../chat/codexCopy';

const copy=CODEX_COPY.model;
type ModelMenuProps={
 scope:string;
 enabled:boolean;
 waiting?:string;
 busy:boolean;
 stagedModel?:{id:string;selectionRevision:string};
 draftModelSaved?:{conversationId:string;choices:CodingModelChoices};
 read:()=>Promise<CodingModelChoices>;
 choose:(modelId:string|null,selectionRevision:string)=>Promise<CodingModelChoices|null>;
};
type MenuState={scope:string;choices?:CodingModelChoices;error?:string};

export function codingModelStatus(model:CodingModelChoices['models'][number]){
 if(model.availability==='disconnected')return 'Drive disconnected';
 if(model.availability!=='available')return 'Unavailable';
 if(model.fit==='too-large')return 'Too big for this computer';
 if(model.fit==='unknown')return 'Memory fit unknown';
 return null;
}

export function CodingModelMenu({scope,enabled,waiting,busy,stagedModel,draftModelSaved,read,choose}:ModelMenuProps){
 const [state,setState]=useState<MenuState>({scope});
 const [populated,setPopulated]=useState(0);
 const [saving,setSaving]=useState(false);
 const menu=useRef<HTMLDetailsElement>(null);
 const readVersion=useRef(0);
 const current=useRef({scope,read,choose});
 current.current={scope,read,choose};
 const stateForScope=state.scope===scope?state:null;
 const choices=enabled?stateForScope?.choices:undefined;
 const setting=choices?.preferenceStatus?null:stagedModel?.id??choices?.override??null;
 const model=choices?.models.find(option=>option.id===(setting??choices.assignment));
 const limited=choices?.preferenceStatus;
 const pending=limited&&!!stagedModel;
 const defaultIssue=limited==='default-only'&&choices?.assignment
  ?model?codingModelStatus(model):'Unavailable'
  :null;
 const summary=pending?'Pending choice':limited==='unverified'||defaultIssue?'Check model':model?.name??waiting??copy.label;
 // Auto-pick can answer with another tested model, so say so unless this chat chose its own model.
 const autoPick=choices?.autoPick===true&&setting===null;
 const assignedName=choices?.models.find(option=>option.id===choices.assignment)?.name;
 const pill=autoPick?(model?'Auto · '+model.name:'Auto-pick'):summary;

 // A staged choice is saved by Send or folder selection outside this menu.
 // Consume that response once, before paint. Reopening a chat still reads it afresh.
 const seenSave=useRef(draftModelSaved);
 useLayoutEffect(()=>{
  if(seenSave.current===draftModelSaved)return;
  seenSave.current=draftModelSaved;
  if(!enabled||draftModelSaved?.conversationId!==scope)return;
  readVersion.current+=1;
  setState({scope,choices:draftModelSaved.choices});
 },[scope,enabled,draftModelSaved]);

 useEffect(()=>{
  if(!enabled)return;
  let active=true;
  const version=++readVersion.current;
  void current.current.read().then(result=>{
   if(active&&readVersion.current===version&&current.current.scope===scope)setState({scope,choices:result});
  }).catch(()=>{
   if(active&&readVersion.current===version&&current.current.scope===scope)setState({scope,error:copy.unavailable});
  });
  return()=>{active=false;};
 },[scope,enabled,populated]);

 useEffect(()=>{
  const closeOutside=(event:PointerEvent)=>{
   const details=menu.current;
   if(details?.open&&!details.contains(event.target as Node))details.open=false;
  };
  document.addEventListener('pointerdown',closeOutside);
  return()=>document.removeEventListener('pointerdown',closeOutside);
 },[]);

 async function setModel(id:string|null){
  if(!choices||choices.preferenceStatus)return;
  const saveScope=scope;
  readVersion.current+=1;
  // The chosen button is disabled while saving. Keep Escape and Tab on the menu.
  menu.current?.querySelector('summary')?.focus();
  setSaving(true);
  try{
   const result=await current.current.choose(id,choices.selectionRevision);
   if(current.current.scope===saveScope)setState({scope:saveScope,choices:result??choices});
  }catch{
   if(current.current.scope===saveScope)setState({scope:saveScope,choices,error:copy.saveFailed});
  }finally{setSaving(false);}
 }

 return <details key={scope} ref={menu} className="zer0-model-menu is-composer zer0-coding-model" onToggle={event=>{
  if(event.currentTarget.open&&enabled&&!saving&&!busy)setPopulated(value=>value+1);
 }} onKeyDown={event=>{
  if(event.key!=='Escape'||!event.currentTarget.open)return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.open=false;
  event.currentTarget.querySelector('summary')?.focus();
 }}>
  <summary aria-label={limited?copy.label+' · '+summary:autoPick?'Model · Auto-pick on'+(model?' · '+model.name:''):model?copy.label+' · '+model.name:copy.label} title={autoPick?'Auto-pick on'+(model?' · Default: '+model.name:''):summary}>
   <span>{pill}</span><ChevronDown size={12} aria-hidden="true"/>
  </summary>
  <div className="zer0-model-popover">
   <p className="zer0-coding-model-heading">{copy.label}</p>
   {!enabled?<p role="status">{copy.unavailable}</p>:null}
   {enabled&&stateForScope?.error?<p role="alert">{stateForScope.error}</p>:null}
   {enabled&&!stateForScope?.error&&!choices?<p role="status">{copy.loading}</p>:null}
   {limited?<p role="status">{pending
    ?'zeroOS can’t verify your pending choice. Keep this draft open, reopen zeroOS and select the model again before sending.'
    :limited==='unverified'?'zeroOS can’t verify the saved choice for this chat. Reopen zeroOS and try again.'
    :defaultIssue?'Default model · '+defaultIssue+'. Check Models in zeroOS. This workspace could not be verified.'
    :choices?.assignment?'Using the default model. zeroOS can’t verify this workspace for a chat-specific choice.'
    :'zeroOS can’t verify this workspace for a chat-specific choice. Choose a default Coding model in Settings.'}</p>
    :choices?<div className="zer0-coding-model-choices" role="group" aria-label="Approved coding models">
    <button type="button" aria-pressed={!setting} disabled={busy||saving||!setting} onClick={()=>void setModel(null)}>
     <span>{copy.useDefault}<small>{autoPick?(assignedName?'Auto-pick on · '+assignedName:'Auto-pick on'):assignedName??copy.noAssignment}</small></span>
     {!setting&&<Check size={15} aria-hidden="true"/>}
    </button>
    {choices.models.map(option=>{
     const status=codingModelStatus(option);
     const selected=setting===option.id&&(!stagedModel||stagedModel.selectionRevision===choices.selectionRevision);
     return <button key={option.id} type="button" aria-pressed={selected} disabled={busy||saving||!!status||selected} onClick={()=>void setModel(option.id)}>
      <span>{option.name}{status&&<small>{status}</small>}</span>
      {selected&&<Check size={15} aria-hidden="true"/>}
     </button>;
    })}
    {!choices.models.length&&<p>{copy.empty}</p>}
   </div>:null}
  </div>
 </details>;
}
