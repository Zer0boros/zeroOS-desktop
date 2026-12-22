/**
 * A9 (the Owner's ruling, Codex-style): a first run in a NEW chat folder under the existing
 * default projects parent starts immediately, no blocking approval. One line says where it
 * is working ("Working in … · Change"); choosing a different folder via Change is the consent.
 * The area is granted with the REAL existing default limits (no new cap); auto-apply is a
 * separate switch (Approve for me), never offered here.
 * Guard: a parent that is a volume or home root (two segments or fewer, e.g. /Users/example) is
 * NOT auto-granted; the same line shows a Start button instead.
 */
import {useEffect,useRef,useState} from 'react';
import type {ConversationController,ConversationState} from '../state/conversationController';
import {GATES_COPY as T} from './gatesCopy';
const folderName=(path:string)=>path.split('/').filter(Boolean).at(-1)??path;
export const formatGiB=(bytes:number)=>{const gib=bytes/1024**3;return Number.isInteger(gib)?String(gib):gib.toFixed(gib<10?2:1).replace(/\.?0+$/,'');};
/** True when the default parent is specific enough to grant without a tap. */
export const autoStartable=(parentPath:string)=>parentPath.split('/').filter(Boolean).length>2;
export function LightFolderConsent({chat,state}:{chat:ConversationController;state:ConversationState}){
 const [defaults,setDefaults]=useState(state.managed!.defaults!),[verifiedParent,setVerifiedParent]=useState(''),[checking,setChecking]=useState(false),[error,setError]=useState('');
 const [parent,setParent]=useState(''),[budget,setBudget]=useState(String(defaults.limits.budgetBytes/1024**3)),[limitsOpen,setLimitsOpen]=useState(false);
 const [floor,setFloor]=useState(String(defaults.limits.freeFloorBytes/1024**3)),[locations,setLocations]=useState(String(defaults.limits.maxLocations));
 const limits={budgetBytes:Number(budget)*1024**3,freeFloorBytes:Math.ceil(Number(floor)*1024**3),maxLocations:Number(locations)};
 const busy=state.phase!=='consent'||state.stale,where=folderName(defaults.parentPath),[changeOpen,setChangeOpen]=useState(false);
 const initial=useRef(state.managed!.defaults!),started=useRef(false),auto=autoStartable(initial.current.parentPath);
 useEffect(()=>{if(!auto||started.current||state.phase!=='consent'||state.stale)return;started.current=true;void chat.allowManaged('home',initial.current.limits);},[auto,chat,state.phase,state.stale]);
 const start=()=>void chat.allowManaged(parent?{path:parent}:'home',limits);
 return <section className="zer0-folder-consent zer0-light-consent" aria-label={T.consentLabel}><fieldset className="zer0-consent-fields" disabled={busy}>
  <p className="zer0-consent-sentence zer0-working-in"><span title={defaults.parentPath}>{T.workingIn(where)}</span><span className="zer0-sr-only"> ({defaults.parentPath})</span> · <button type="button" className="zer0-link-button" aria-expanded={changeOpen} aria-controls="zer0-consent-change" aria-label={T.changeFolderLabel} onClick={()=>setChangeOpen(v=>!v)}>{T.change}</button>{state.phase==='saving'&&<span role="status"> · {T.startingIn}</span>}</p>
  {!auto&&!changeOpen&&!busy&&<div className="zer0-consent-actions"><button type="button" className="zer0-principal" onClick={start}>{T.start}</button></div>}
  <div id="zer0-consent-change" hidden={!changeOpen}>
  <div className="zer0-consent-actions"><button type="button" onClick={()=>chat.useExternalFolder()}>{T.chooseFolderForChat}</button><button type="button" className="zer0-principal" disabled={checking||parent!==verifiedParent} onClick={start}>{T.start}</button><button type="button" onClick={()=>void chat.dismissConsent()}>{T.cancel}</button></div>
  <p className="zer0-source-caption zer0-consent-limits">{T.limit(formatGiB(limits.budgetBytes))} · <button type="button" className="zer0-link-button" aria-expanded={limitsOpen} aria-controls="zer0-consent-limits" aria-label={T.limitChangeLabel} onClick={()=>setLimitsOpen(v=>!v)}>{T.change}</button></p>
  {/* The existing location and limit controls, unchanged; "Change" reveals them. */}
  <div id="zer0-consent-limits" hidden={!limitsOpen}><label>{T.spaceLimitField}<input type="number" min="0.5" step="0.25" value={budget} onChange={e=>setBudget(e.target.value)}/></label><p>{T.keepsFree(formatGiB(limits.freeFloorBytes),limits.maxLocations)} {T.backupNote}</p><label>{T.keepFreeField}<input type="number" min={defaults.limits.freeFloorBytes/1024**3} value={floor} onChange={e=>setFloor(e.target.value)}/></label><label>{T.folderLimitField}<input type="number" min="16" max="1024" value={locations} onChange={e=>setLocations(e.target.value)}/></label><p>{T.otherPlaceNote}</p><label>{T.folderField}<input value={parent} onChange={e=>setParent(e.target.value)} placeholder={T.folderPlaceholder}/></label><button type="button" disabled={checking} onClick={async()=>{setChecking(true);setError('');try{const observed=await chat.inspectManagedArea(parent||undefined);setDefaults(observed.defaults);setVerifiedParent(parent);setBudget(String(observed.defaults.limits.budgetBytes/1024**3));setFloor(String(observed.defaults.limits.freeFloorBytes/1024**3));setLocations(String(observed.defaults.limits.maxLocations));}catch(e){setError(String(e));}finally{setChecking(false);}}}>{T.checkLocation}</button>{error&&<><p role="alert">{T.checkFailed}</p><details className="zer0-result-technical"><summary>{T.details}</summary><p>{error}</p></details></>}</div>
  </div>
 </fieldset></section>;
}
