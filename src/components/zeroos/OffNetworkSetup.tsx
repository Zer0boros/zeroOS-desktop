"use client";
import {useState,useSyncExternalStore,type ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {useZeroOS} from '@/lib/zeroos/store';
import {studioAccess,studioContentIdentity} from '@/lib/zeroos/studioAccess';
import {NetworkView} from './system/Network';
import {STANDARD_PAGE_INNER} from './primitives';
import {PersonalToolsSection} from './users-access/PersonalToolsSection';

/** OFF-only presentation of the existing host configuration owner; never starts a service. */
export function OffNetworkSetup({children}:{children:ReactNode}){
 const access=useSyncExternalStore(studioAccess.subscribe,studioAccess.get,studioAccess.get);
 const off=useZeroOS(s=>s.lifecycle==='off'&&s.lifecycleRequest===null),local=useZeroOS(s=>s.localSeat===true);
 const [openedFor,setOpenedFor]=useState<string|null>(null),identity=studioContentIdentity(access);
 const allowed=off&&local&&access.enabled&&access.phase==='allowed'&&access.admin===true&&identity!==null;
 // A same-session recheck keeps an already-open native request mounted but inert.
 const checking=off&&local&&access.enabled&&access.admin===true&&access.phase==='checking'&&openedFor!==null&&openedFor===identity;
 if(!allowed&&!checking)return children;
 if(openedFor!==null&&openedFor===identity)return <div className="flex h-dvh flex-col bg-bg text-fg" inert={checking||undefined} aria-busy={checking||undefined}>
  <div className="border-b border-border px-4 py-3"><Button variant="outline" disabled={checking} onClick={()=>setOpenedFor(null)}>Back to OFF</Button><span className="ml-3 text-sm text-muted">zeroOS is OFF</span></div>
  {/* t2059u: Personal tools lives here only, as an emergency switch; it changes only while zeroOS is off. */}
  {/* t2062u: the same side padding and content column as the Network page below, so both line up. */}
  <div className="px-3.5 pt-4 sm:px-[30px]"><div className={STANDARD_PAGE_INNER}><PersonalToolsSection/></div></div>
  <div className="min-h-0 flex-1"><NetworkView setupOnly/></div>
 </div>;
 return <>{children}<div className="fixed top-5 right-5 z-20"><Button variant="outline" onClick={()=>setOpenedFor(identity)}>Network settings</Button></div></>;
}
