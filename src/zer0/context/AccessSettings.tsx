import {useContext,useEffect,useId,useRef,useState,useSyncExternalStore} from 'react';
import {ConversationClient} from '../api/conversationClient';
import {CODEX_COPY} from '../chat/codexCopy';
import {approveForMe} from '../gates/applyMode';
import {ReviewGatesContext} from '../gates/reviewGates';

export type AccessClients={conversation?:ConversationClient};
const copy=CODEX_COPY.workingFolder;
const defaultConversation=new ConversationClient();
const serverApproval=()=>false;

export function AccessSettings({online=true,conversation=defaultConversation}:{online?:boolean}&AccessClients){
 const [catalog,setCatalog]=useState<Awaited<ReturnType<ConversationClient['sessionSaveCatalog']>>|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const location=catalog?.name, sessionSave=catalog?.defaultSetting;
 const pending=useRef(false),selection=useRef(0);
 const approval=useContext(ReviewGatesContext)?.setting??approveForMe;
 const automatic=useSyncExternalStore(approval.subscribe,approval.getSnapshot,serverApproval);
 const choiceId=useId();
 useEffect(()=>{
  if(!online)return;
  const observed=selection.current;
  let current=true;
  void conversation.sessionSaveCatalog().then(value=>{if(current&&selection.current===observed)setCatalog(value);},()=>{});
  return ()=>{current=false;};
 },[conversation,online]);
 async function chooseDefault(){
  if(pending.current||!online)return;
  selection.current++;
  pending.current=true;
  setBusy(true);
  setError('');
  try{
   const chosen=await conversation.chooseWorkingLocation();
   if(!chosen.cancelled)setCatalog(await conversation.sessionSaveCatalog().catch(()=>({name:chosen.name,defaultSetting:null,other:[]})));
   else if(chosen.reason==='timeout')setError(copy.pickerTimedOut);
  }catch{
   setError(copy.defaultUnavailable);
   const observed=await conversation.sessionSaveCatalog().catch(()=>null);
   if(observed)setCatalog(observed);
  }finally{
   pending.current=false;
   setBusy(false);
  }
 }
 async function changeSaving(target:NonNullable<typeof sessionSave>,enabled:boolean){
  if(pending.current||!online)return;
  selection.current++;pending.current=true;setBusy(true);setError('');
  try{setCatalog(await conversation.setSessionSaving(target,enabled));}
  catch{setError(copy.sessionSettingUnavailable);setCatalog(await conversation.sessionSaveCatalog().catch(()=>null));}
  finally{pending.current=false;setBusy(false);}
 }
 return <div className="zer0-access-settings" aria-label={copy.settings}>
  <section className="zer0-settings-control-row">
   <div><h3>{copy.defaultLabel}</h3><p className="zer0-source-caption">{location?.split(/[\\/]/).filter(Boolean).at(-1)??copy.noDefault}</p></div>
   <button type="button" disabled={!online||busy} onClick={()=>void chooseDefault()}>{copy.choose}</button>
  </section>
  {sessionSave&&<section className="zer0-settings-control-row">
   <div><label><input type="checkbox" checked={sessionSave.enabled} disabled={!online||busy} onChange={e=>void changeSaving(sessionSave,e.target.checked)}/>{copy.newSessionSaving}</label>
   <p className="zer0-source-caption">{copy.newSessionSavingHelp}</p></div>
  </section>}
  {catalog?.other?.map(area=><section className="zer0-settings-control-row" key={area.areaId}>
   <div><h3>{area.name}</h3><p className="zer0-source-caption">Automatic saving is on for session folders in this location.</p></div>
   <button type="button" disabled={!online||busy} onClick={()=>void changeSaving(area,false)}>Turn off automatic saving</button>
  </section>)}
  <fieldset className="zer0-access-approvals">
   <legend>{copy.approvals}</legend>
   <label><input type="radio" name={choiceId} checked={!automatic} onChange={()=>approval.set(false)}/>{copy.ask}</label>
   <label><input type="radio" name={choiceId} checked={automatic} onChange={()=>approval.set(true)}/>{copy.approve}</label>
  </fieldset>
  {error&&<p className="zer0-read-error" role="alert">{error}</p>}
 </div>;
}
