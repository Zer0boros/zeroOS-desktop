"use client";
import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {privateConnectionApi} from '@/lib/zeroos/privateConnectionApi';
import type {PrivateConnectionView} from '../../../shared/contracts/privateConnection';

/** Pending host-file input only. This component neither accepts identifiers nor starts/stops services. */
export function PendingPhoneSetup(){
 const [view,setView]=useState<PrivateConnectionView|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const owner=useRef<AbortController|null>(null);
 useEffect(()=>{const c=new AbortController();owner.current=c;void privateConnectionApi.load(c.signal).then(next=>{if(owner.current===c&&!c.signal.aborted)setView(next);}).catch(()=>{});return()=>{owner.current?.abort();owner.current=null;};},[]);
 const apply=async()=>{
  if(!view?.associationProposal||busy||view.status!=='ready')return;
  owner.current?.abort();const c=new AbortController();owner.current=c;setBusy(true);setMessage('Confirm the prepared iPhone app in zeroOS on this Mac.');
  try{const next=await privateConnectionApi.applyAssociation(view,c.signal);if(owner.current!==c||c.signal.aborted)return;setView(next);setMessage('iPhone setup saved. Close this setup session, then reopen zeroOS.');}
  catch{if(owner.current===c&&!c.signal.aborted){setView(null);setMessage('iPhone setup was not confirmed. Reopen this page to check before trying again.');}}
  finally{if(owner.current===c){owner.current=null;setBusy(false);}}
 };
 if(!view?.associationProposal&&!message)return null;
 return <div className="mt-4 text-center"><Button variant="outline" disabled={busy||!view?.associationProposal||view.status!=='ready'} onClick={()=>void apply()}>Finish iPhone setup</Button>{message&&<p className="mt-2 text-sm text-muted" role="status">{message}</p>}</div>;
}
