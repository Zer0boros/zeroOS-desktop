"use client";
import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {PageHeader,Panel} from '../primitives';
import {privateConnectionApi} from '@/lib/zeroos/privateConnectionApi';
import {adminPrivateConnectionApi,sectionFailureText} from '@/lib/zeroos/adminSectionFailure';
import {useZeroOS} from '@/lib/zeroos/store';
import type {PrivateConnectionView,PrivateServiceMode} from '../../../../shared/contracts/privateConnection';

type Api=Pick<typeof privateConnectionApi,'load'|'changeServiceMode'>;
export type PersonalToolsProps={view:PrivateConnectionView|null;locked:boolean;busy:boolean;message:string;onToggle():void};

/** t2059u: an emergency switch on the zeroOS-off Network setup screen only. It changes only while zeroOS is off. */
export function PersonalToolsPresentation({view,locked,busy,message,onToggle}:PersonalToolsProps){
 const profile=view?.profile;
 // UI check 69170 M2: its own page heading (same as "Network") above the card, so the OFF screen reads as two sections.
 if(!profile)return message?<><PageHeader title="Personal tools"/><Panel className="mb-4"><section aria-label="Personal tools"><p className="text-sm" role="status">{message}</p></section></Panel></>:null;
 const on=profile.serviceMode==='personal-granted-tools-v1',disabled=locked||busy||view.status==='restart-required';
 return <><PageHeader title="Personal tools"/><Panel className="mb-4"><section aria-label="Personal tools" data-personal-tools>
  <p className="text-sm">Emergency switch. You can change it only while zeroOS is off.</p>
  <p className="mt-1 text-sm text-muted">{on?'Personal tools are on. Each person uses only the tools they were given.':'Personal tools are off. Chat and Projects follow their existing access rules.'} The change is used the next time zeroOS starts.</p>
  <Button className="mt-3" variant="outline" disabled={disabled} onClick={onToggle}>{on?'Turn off personal tools':'Enable personal tools'}</Button>
  {locked&&<p className="mt-2 text-sm">🔒 Turn zeroOS off to change this.</p>}
  {view.status==='restart-required'&&<p className="mt-2 text-sm">Saved. Used at next start.</p>}
  {message&&<p className="mt-2 text-sm" role="status">{message}</p>}
 </section></Panel></>;
}

export function PersonalToolsSection({api=adminPrivateConnectionApi}:{api?:Api}={}){
 const off=useZeroOS(s=>s.lifecycle==='off'&&s.lifecycleRequest===null);
 const [view,setView]=useState<PrivateConnectionView|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const owner=useRef<AbortController|null>(null);
 const run=async(mode?:PrivateServiceMode)=>{
  const captured=view;if(mode&&!captured)return;
  owner.current?.abort();const c=new AbortController();owner.current=c;setBusy(true);setMessage(mode?'Confirm the change in zeroOS.':'');
  try{const next=mode?await api.changeServiceMode(mode,captured!,c.signal):await api.load(c.signal);if(owner.current!==c||c.signal.aborted)return;setView(next);setMessage('');}
  catch(error){if(owner.current===c&&!c.signal.aborted){setView(null);setMessage(sectionFailureText('PT',mode?'change Personal tools':'read the Personal tools setting',error));}} // r3-4: plain line + code, never the raw text
  finally{if(owner.current===c){owner.current=null;setBusy(false);}}
 };
 const latest=useRef(run);latest.current=run;
 useEffect(()=>{void latest.current();return()=>{owner.current?.abort();owner.current=null;};},[api]);
 const onToggle=()=>{const s=useZeroOS.getState();if(!view?.profile||s.lifecycle!=='off'||s.lifecycleRequest!==null)return;void run(view.profile.serviceMode==='personal-granted-tools-v1'?'personal-text-projects':'personal-granted-tools-v1');};
 return <PersonalToolsPresentation view={view} locked={!off} busy={busy} message={message} onToggle={onToggle}/>;
}
