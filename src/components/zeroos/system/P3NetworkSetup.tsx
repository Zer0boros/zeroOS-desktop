import {P3_NETWORK_COPY} from '../../../../shared/contracts/p3NetworkStatus';
import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {CopyText} from '../CopyText';
import {p3HostApi,validServerJoinKey,validProviderCredentials,P3ConnectError,type P3HostApi} from '@/lib/zeroos/p3HostApi';
import {P3_CONNECT_COPY,P3_CONNECT_RETRYABLE,type P3SetupView,type P3Cleanup} from '../../../../shared/contracts/p3Setup';
import {P3EasySetupPresentation} from './P3EasySetup';
import {P3_RESTART_LINE,P3_UNCERTAIN_LINE,PROVIDER_UNREADABLE,LOAD_FAILED,UNREADABLE,NO_PACKAGE,OLD_DATA,BY_HAND_NEEDS_PROFILE,E9_FINISH,START_AGAIN_READY} from './easySetupCopy';
export type P3NetworkContext={allowed:boolean;session:string|null};
/** 205 S8-b: the "Your iPhone" Connect form. The setup key lives only in this state until it is sent, then is cleared.
 *  outcome: 'done' after a confirmed Connect / Start again / Finish; 'unfinished' after an E8/E9 refusal (restart first). */
export type P3ConnectForm={setupKey:string;networkId:string;accountDone:boolean;working:boolean;moving?:boolean;outcome:null|'done'|'unfinished';onSetupKey(value:string):void;onNetworkId(value:string):void;onAccountDone():void;onConnect():void;onStartOver():void;onFinish():void};
export type P3NetworkPresentationProps={view:P3SetupView|null;busy:boolean;message:string;locked:boolean;restart:boolean;uncertain:boolean;unconfirmedProvider?:boolean;networkId:string;serverKey:string;onNetworkId(value:string):void;onServerKey(value:string):void;onRefresh():void;onPrepare():void;onEnroll():void;onCancel():void;
 /** Network r2-6/r3-3: the server and phone tags and Service details show in Advanced only. Absent = Simple. */
 advanced?:boolean;invitationsBlocked?:boolean;cleanup?:P3Cleanup;connect?:P3ConnectForm;providerForm?:{id:string;secret:string;confirmed:boolean;onId(v:string):void;onSecret(v:string):void;onConfirmed(v:boolean):void;onSave():void}};
export function P3NetworkPresentation(p:P3NetworkPresentationProps){
 const state=p.view?.custody,attempted=state?.state==='prepared'&&state.enrollment==='attempted',disabled=p.locked||p.busy||p.restart||p.uncertain;
 return <section aria-label="Phone setup" data-p3-network className="mt-3">
  <p className="text-sm text-muted">Phones use a separate zeroOS-only network. Browser connections keep their current settings.</p>
  <p className="mt-3 text-sm" role="status">{p.restart?P3_RESTART_LINE:p.uncertain?(p.unconfirmedProvider?P3_NETWORK_COPY.inviteKeyNotReplaced:P3_UNCERTAIN_LINE):attempted?'A join attempt was recorded. Its result needs checking. Do not submit another key.':!state?(p.message?'':'Working on it…'):state.state==='unavailable'?UNREADABLE:state.state==='no-package'?NO_PACKAGE:state.state==='old-data'?OLD_DATA:state.state==='not-set-up'?BY_HAND_NEEDS_PROFILE:state.state==='incomplete'?(state.finish?E9_FINISH:START_AGAIN_READY):state.state==='absent'?'Phone access is not set up yet.':state.state==='prepared'?'Preparation is saved. Before joining, make sure you’ve quit and reopened the zeroOS app since preparing phone access.':'This server joined the private phone network. A live phone connection has not been checked.'}</p>
  {p.locked&&<p className="mt-3 text-sm">🔒 Turn zeroOS off to change this.</p>}
  {/* Network r3-3: service id and address are Advanced only. */}
  {state&&'serverId' in state&&p.advanced&&<details className="mt-3 text-sm"><summary>Service details</summary><p className="break-all">Service: {state.serverId}<br/>Address: {state.origin}</p></details>}
  {state?.state==='absent'&&!p.restart&&!p.uncertain&&<Button className="mt-4" disabled={disabled} onClick={p.onPrepare}>Prepare phone access</Button>}
  {state?.state==='prepared'&&!attempted&&!p.restart&&!p.uncertain&&<form className="mt-4 space-y-3" onSubmit={e=>{e.preventDefault();if(!disabled&&p.networkId.trim()&&validServerJoinKey(p.serverKey))p.onEnroll();}}>
   <p className="text-sm">Enter the private phone network’s ID and its server join key. Your admin supplies these. A phone invite uses a different key.</p>
   {'serverId' in state&&!p.advanced&&<p className="text-sm">Use a one-off, preauthorized, non-ephemeral server key. Turn on Advanced to see the server tag this key needs.</p>}
   {'serverId' in state&&p.advanced&&<div className="text-sm"><p>Use a one-off, preauthorized, non-ephemeral server key with only this tag:</p><code className="block break-all select-all">{'tag:zeroos-server-'+state.serverId}</code><CopyText text={'tag:zeroos-server-'+state.serverId} label="Copy server tag" buttonClass="inline-flex rounded-md border border-border px-3 py-2 mt-2 text-sm"/><p className="mt-2 text-muted">The entered key’s restrictions are not verified by this form.</p></div>}
   <label className="block text-sm">Expected network ID<Input value={p.networkId} disabled={disabled} onChange={e=>p.onNetworkId(e.target.value)} autoComplete="off" spellCheck={false} maxLength={128}/></label>
   <label className="block text-sm">Server join key<Input type="password" value={p.serverKey} disabled={disabled} onChange={e=>p.onServerKey(e.target.value)} autoComplete="new-password" spellCheck={false} maxLength={512}/></label>
   <Button type="submit" disabled={disabled||!p.networkId.trim()||!validServerJoinKey(p.serverKey)}>Join the private phone network</Button>
  </form>}
  {state?.state==='configured'&&p.view?.provider&&p.providerForm&&!p.restart&&!p.uncertain&&<section className="mt-5 border-t border-border pt-4" aria-label="Invite client">
   <h3 className="font-medium">Invite client</h3><p className="mt-2 text-sm text-muted">Saved masked on this server and never shown again.</p>
   {p.view.provider.state==='unavailable'?<p className="mt-3 text-sm">{PROVIDER_UNREADABLE}</p>:<details className="mt-3 text-sm"><summary>{p.view.provider.state==='configured'?'Invite client saved':'Set up the invite client'}</summary>
    <form className="mt-3 space-y-3" onSubmit={e=>{e.preventDefault();if(!disabled&&p.providerForm!.confirmed&&validProviderCredentials(p.providerForm!.id,p.providerForm!.secret))p.providerForm!.onSave();}}>
     <p>Use an OAuth client for this zeroOS-only network with <code>{'auth_keys'}</code> and <code>{'devices:core'}</code> access. Your admin manages the network rules.</p>
     {'serverId' in state&&!p.advanced&&<p>Turn on Advanced to see the phone tag the invite client may issue.</p>}
     {'serverId' in state&&p.advanced&&<p>Allow the invite client to issue only this phone tag: <code className="break-all select-all">{'tag:zeroos-phone-'+state.serverId}</code></p>}
     <label className="block">Invite client ID<Input value={p.providerForm.id} disabled={disabled} onChange={e=>p.providerForm!.onId(e.target.value)} autoComplete="off" spellCheck={false} maxLength={256}/></label>
     <label className="block">Invite client secret<Input type="password" value={p.providerForm.secret} disabled={disabled} onChange={e=>p.providerForm!.onSecret(e.target.value)} autoComplete="new-password" spellCheck={false} maxLength={512}/></label>
     <label className="flex gap-2 items-start"><input type="checkbox" checked={p.providerForm.confirmed} disabled={disabled} onChange={e=>p.providerForm!.onConfirmed(e.target.checked)}/><span>My phone-to-server rules allow only zeroOS phones. This form does not check those rules.</span></label>
     <Button type="submit" disabled={disabled||!p.providerForm.confirmed||!validProviderCredentials(p.providerForm.id,p.providerForm.secret)}>Save</Button>
    </form></details>}
  </section>}
  <div className="mt-4 flex flex-wrap gap-2"><Button variant="outline" disabled={p.busy} onClick={p.onRefresh}>Check setup again</Button>{p.busy&&<Button variant="outline" onClick={p.onCancel}>Cancel</Button>}</div>
  {p.message&&<p className="mt-3 text-sm" role="status">{p.message}</p>}
 </section>;
}
/** Mounted workflow only; POST outcomes never become a restart/connection proof after GET refresh. */
export function P3NetworkSetup({context,currentContext,api=p3HostApi,advanced=false,invitationsBlocked=false}:{context:P3NetworkContext;currentContext():P3NetworkContext;api?:P3HostApi;advanced?:boolean;invitationsBlocked?:boolean}){
 const [view,setView]=useState<P3SetupView|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[networkId,setNetworkId]=useState(''),[serverKey,setServerKey]=useState(''),[restart,setRestart]=useState(false),[uncertainty,setUncertainty]=useState<'provider'|'setup'|null>(null);
 const [cleanup,setCleanup]=useState<P3Cleanup>(),[moving,setMoving]=useState(false);
 const [clientId,setClientId]=useState(''),[clientSecret,setClientSecret]=useState(''),[networkConfirmed,setNetworkConfirmed]=useState(false);
 const [setupKey,setSetupKey]=useState(''),[tailnetNetworkId,setTailnetNetworkId]=useState(''),[accountDone,setAccountDone]=useState(false),[connecting,setConnecting]=useState(false),[outcome,setOutcome]=useState<P3ConnectForm['outcome']>(null);
 const clearProvider=()=>{setClientId('');setClientSecret('');setNetworkConfirmed(false);};
 const activeRequest=useRef<{controller:AbortController;mutation:boolean;provider:boolean}|null>(null),selection=useRef(context.session),mounted=useRef(true),restartRequired=useRef(false),unconfirmed=useRef(false);
 selection.current=context.session;
 const cancel=()=>{const active=activeRequest.current;active?.controller.abort();activeRequest.current=null;setBusy(false);setConnecting(false);setMoving(false);setServerKey('');setNetworkId('');setSetupKey('');clearProvider();if(active?.mutation){unconfirmed.current=true;setUncertainty(active.provider?'provider':'setup');}setMessage(active?.mutation?'Cancelled. The result could not be confirmed; check again after turning zeroOS off and on.':'Cancelled.');};
 async function run(kind:'load'|'prepare'|'enroll'|'provider'|'connect'|'start-over'|'finish', manualRefresh=false){
  const current=currentContext();if(activeRequest.current||!current.session||current.session!==selection.current)return;
  if(kind!=='load'&&(!current.allowed||restartRequired.current||unconfirmed.current||!view))return;
  const captured=view,session=current.session,id=networkId.trim(),key=serverKey;if(kind==='enroll'&&(!id||!validServerJoinKey(key)))return;
  const providerId=clientId,providerSecret=clientSecret,confirmed=networkConfirmed;if(kind==='provider'&&(!confirmed||!validProviderCredentials(providerId,providerSecret)))return;
  // 205 S8-b: the setup key is captured once and cleared from the page; the network ID is not secret and stays for another try.
  const easy=kind==='connect'||kind==='start-over'||kind==='finish',setup=setupKey,network=tailnetNetworkId.trim();if(kind==='connect'&&(!setup||!network))return;
  const active={controller:new AbortController(),mutation:kind!=='load',provider:kind==='provider'};activeRequest.current=active;setBusy(true);setMessage(kind==='load'?'Working on it…':easy?'':'Confirm the change in zeroOS.');setServerKey('');setNetworkId('');setSetupKey('');if(easy){setConnecting(true);setMoving(kind==='start-over');setOutcome(null);setCleanup(undefined);}
  clearProvider();
  try{const next=kind==='load'?await api.load(active.controller.signal):kind==='prepare'?await api.prepare(captured!,active.controller.signal):kind==='provider'?await api.configureProvider(captured!,providerId,providerSecret,confirmed,active.controller.signal)
    :kind==='connect'?await api.connect(captured!,kind,setup,network,active.controller.signal):kind==='start-over'?await api.startOver(captured!,active.controller.signal):kind==='finish'?await api.finish(captured!,active.controller.signal):await api.enroll(captured!,id,key,active.controller.signal);
   if(!mounted.current||activeRequest.current!==active||active.controller.signal.aborted||currentContext().session!==session)return;
   if(active.mutation){restartRequired.current=true;setRestart(true);}if(easy)setOutcome('done');setView(next);setMessage(manualRefresh?'Setup status checked.':'');
  }catch(error){if(mounted.current&&activeRequest.current===active&&!active.controller.signal.aborted&&currentContext().session===session){
   // A named refusal is a known result: before anything is saved the same button works again; E8/E9 left an unfinished setup.
   if(easy&&error instanceof P3ConnectError){if(!P3_CONNECT_RETRYABLE.includes(error.code)){restartRequired.current=true;setRestart(true);setOutcome('unfinished');}setCleanup(error.cleanup);setMessage(P3_CONNECT_COPY[error.code]);return;}
   if(active.mutation){unconfirmed.current=true;setUncertainty(active.provider?'provider':'setup');}else setMessage(LOAD_FAILED);}}
  finally{if(mounted.current&&activeRequest.current===active){activeRequest.current=null;setBusy(false);setConnecting(false);setMoving(false);}}
 }
 const latestRun=useRef(run);latestRun.current=run;
 useEffect(()=>{mounted.current=true;setServerKey('');setNetworkId('');setSetupKey('');setTailnetNetworkId('');setAccountDone(false);setConnecting(false);setMoving(false);setCleanup(undefined);setOutcome(null);clearProvider();setView(null);setMessage('');setBusy(false);restartRequired.current=false;unconfirmed.current=false;setRestart(false);setUncertainty(null);if(context.session)void latestRun.current('load');return()=>{mounted.current=false;activeRequest.current?.controller.abort();activeRequest.current=null;};},[context.session,api]); // No mutation is triggered by mounting or refreshing.
 // 205 S8-a: the easy "Your iPhone" screen; the same props drive the manual path, shown under Advanced > Set up by hand.
 return <P3EasySetupPresentation manual={P3NetworkPresentation} advanced={advanced} invitationsBlocked={invitationsBlocked} view={view} busy={busy} cleanup={cleanup} message={message} locked={!context.allowed||!context.session} restart={restart} uncertain={uncertainty!==null} unconfirmedProvider={uncertainty==='provider'} networkId={networkId} serverKey={serverKey} onNetworkId={setNetworkId} onServerKey={setServerKey} onRefresh={()=>void run('load',true)} onPrepare={()=>void run('prepare')} onEnroll={()=>void run('enroll')} onCancel={cancel}
  connect={{setupKey,networkId:tailnetNetworkId,accountDone,working:connecting,moving,outcome,onSetupKey:setSetupKey,onNetworkId:setTailnetNetworkId,onAccountDone:()=>setAccountDone(true),onConnect:()=>void run('connect'),onStartOver:()=>void run('start-over'),onFinish:()=>void run('finish')}} providerForm={{id:clientId,secret:clientSecret,confirmed:networkConfirmed,onId:setClientId,onSecret:setClientSecret,onConfirmed:setNetworkConfirmed,onSave:()=>void run('provider')}}/>;
}
