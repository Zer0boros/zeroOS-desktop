"use client";
import {useEffect,useState} from 'react';
import {Panel} from '../primitives';
import {privateConnectionApi} from '@/lib/zeroos/privateConnectionApi';
import {adminPrivateConnectionApi,sectionFailureText} from '@/lib/zeroos/adminSectionFailure';
import type {PrivateConnectionView} from '../../../../shared/contracts/privateConnection';

type Api=Pick<typeof privateConnectionApi,'load'>;
/** Moved from Network (CURRENT-vs-NEW-v2 #12): storage facts, read-only. */
/** failure: why the read failed (r3-4); absent reads as a transport failure. */
export function RecoveryDetailsPresentation({view,failed,failure}:{view:PrivateConnectionView|null;failed:boolean;failure?:unknown}){
 return <Panel className="mt-3"><section aria-label="Details" data-recovery-details>
  <p className="font-medium">Details</p>
  {view?<p className="mt-1 break-all text-sm text-muted">Data folder: {view.root}<br/>Store: {view.storeId}<br/>Epoch: {view.epoch} · Identity revision: {view.revision}</p>
   :<p className="mt-1 text-sm" role="status">{failed?sectionFailureText('RD','read the storage details',failure):'Working on it…'}</p>}
 </section></Panel>;
}
export function RecoveryDetails({api=adminPrivateConnectionApi}:{api?:Api}={}){
 const [view,setView]=useState<PrivateConnectionView|null>(null),[failed,setFailed]=useState(false),[failure,setFailure]=useState<unknown>(undefined);
 useEffect(()=>{const c=new AbortController();api.load(c.signal).then(v=>{if(!c.signal.aborted){setView(v);setFailed(false);setFailure(undefined);}},error=>{if(!c.signal.aborted){setView(null);setFailed(true);setFailure(error);}});return()=>c.abort();},[api]);
 return <RecoveryDetailsPresentation view={view} failed={failed} failure={failure}/>;
}
