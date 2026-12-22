"use client";
import {useCallback,useEffect,useRef,useState,useSyncExternalStore,type ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {PageHeader,Panel,STANDARD_PAGE_INNER,STANDARD_PAGE_OUTER} from '../primitives';
import {useZeroOS} from '@/lib/zeroos/store';
import {networkControlSource,networkControlFailureText,CONTROL_NOT_WORKING,type NetworkControlAction,type NetworkControlSource} from '@/lib/zeroos/networkControlSource';
import {adminPrivateConnectionApi,SectionRequestError} from '@/lib/zeroos/adminSectionFailure';
import {sw} from '../onOffSwitch';
import {networkStatusSource,networkStatusFailureText,NetworkStatusError,type ConnectedPhone,type NetworkStatus,type NetworkStatusSource,type PhoneConnectionState} from '@/lib/zeroos/networkStatusSource';
import {parsePrivateConnection,type PrivateConnectionInput,type PrivateConnectionView} from '../../../../shared/contracts/privateConnection';
import {P3NetworkSetup,type P3NetworkContext} from './P3NetworkSetup';
import {OtherComputersSection,type CertificateStep,type NameServiceStep} from './P3EasySetup';
import {CERT_SAVED,CERT_SAVE_FAILED} from './easySetupCopy';
import {PRIVATE_CA_FILE_NAME,PRIVATE_CA_UNAVAILABLE} from '../../../../shared/contracts/privateCa';
import {studioAccess,studioContentIdentity} from '@/lib/zeroos/studioAccess';

/** Network page, design A5.1-1 (single column, Simple + Advanced). No people, invite or account controls live here. */
export const LOCK_LINE='🔒 Turn zeroOS off to change this.';
// Ruling r2-0: this page's reader is the Admin, so no line here hands off to "Contact your Admin". Each says what failed and what to try.
/** UI check 69170 M1: the OFF-screen Home network row keeps its Set up control. A saved browser address without a listen
 *  port can't take a home-network route (the server refuses it), so Set up shows disabled with this line. */
export const HOME_NETWORK_UNAVAILABLE="Set up isn't available yet.";
export const NETWORK_FAILED="zeroOS couldn't read the saved network settings. Run checks again; if it stays, restart zeroOS.";
const BROWSER_ADDRESS_INVALID='Check all five fields. Use an HTTPS address without a path. Its host must match the sign-in name. Enter a private IPv4 address or 127.0.0.1 and two different .pem file names without folders.';
export const NOT_WORKING='The phone link stopped.';
/** 205 S8-b item 3 (gate §10 rules 2 and 6): what to do next for each way the phone link stops. The link is zeroOS's own
 *  built-in network connection, so the old advice to check the Tailscale app was wrong and is gone. */
export function notWorkingNext(stage:NetworkStatus['phoneConnection']['stopStage']):string{
 if(stage==='needs-login')return "zeroOS was signed out of its private phone network, for example because it was removed on Tailscale's Machines page. Try again won't fix this. Keep this screen and ask for help.";
 if(stage==='needs-machine-auth')return "Tailscale is waiting for approval of zeroOS's server. On Tailscale's Machines page, approve it, then press Try again.";
 if(stage==='wait-deadline')return "zeroOS couldn't reach Tailscale in time. Check this computer's internet connection, then press Try again.";
 if(stage==='clean-stop'||stage==='stopped')return 'The phone link was stopped. Press Try again.';
 return 'Press Try again. If it stops again, turn zeroOS off and on.';
}
export const REMOVE_FAILED="zeroOS couldn't sign this phone out. Nothing changed. Try again in a minute.";
export const INVITE_CLIENT_UNREADABLE="can't be read · try restarting zeroOS";
const ADMIN_ONLY=<span className="ml-2 rounded-full border border-border px-2 py-0.5 text-[10px] text-muted">Admin only</span>;
const phoneContext=():P3NetworkContext=>{const state=useZeroOS.getState(),access=studioAccess.get();return {allowed:state.lifecycle==='off'&&state.lifecycleRequest===null&&access.phase==='allowed'&&access.admin===true,session:access.enabled&&access.admin===true?studioContentIdentity(access):null};};
const empty:PrivateConnectionInput={version:1,origin:'',rpId:'',bindAddress:'',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'',privateKey:''}};

// Form edits live only in this mounted page. A retry may reuse the text, never the old save preconditions.
type BrowserEdit={draft:PrivateConnectionInput;base:PrivateConnectionView;identity:string;selectedUser:string;refreshed:boolean};
// OffNetworkSetup keeps the same administrator mounted but inert during a tab visibility recheck.
function browserIdentity(access:ReturnType<typeof studioAccess.get>){
 return access.enabled&&access.admin&&(access.phase==='allowed'||access.phase==='checking')?studioContentIdentity(access):null;
}
function savedAddress(view:PrivateConnectionView|null):PrivateConnectionInput{
 if(!view?.profile)return empty;
 const {storeId:_store,routeBinding:_route,associatedApps:_apps,...profile}=view.profile;
 return profile.certificate.provider==='external-pem'?{...profile,version:1,certificate:profile.certificate}:{...empty,serviceMode:profile.serviceMode};
}
function refreshEdit(edit:BrowserEdit|null,next:PrivateConnectionView):BrowserEdit|null{
 if(!edit)return null;
 const access=studioAccess.get(),state=useZeroOS.getState(),base=edit.base;
 if(browserIdentity(access)!==edit.identity||
    state.selectedUser!==edit.selectedUser||state.lifecycle!=='off'||state.lifecycleRequest!==null)return null;
 if(next.root!==base.root||next.storeId!==base.storeId||next.epoch!==base.epoch||next.revision!==base.revision||
    next.configurationSha256!==base.configurationSha256||JSON.stringify(next.profile)!==JSON.stringify(base.profile))return null;
 return {...edit,base:next,refreshed:true};
}
function addressFailure(error:unknown):string{
 if(error instanceof SectionRequestError){
  if(error.kind==='not-confirmed')return 'The browser address change was not confirmed. Run checks again before retrying.';
  if(error.kind==='signed-out'||error.kind==='not-allowed')return 'Sign in as Admin on this computer, then run checks again to verify the browser address.';
 }
 return "zeroOS couldn't confirm the browser address change. Run checks again to see whether it was saved.";
}

export const STATE_LABEL:Record<PhoneConnectionState,string>={'not-set-up':'Not set up',off:'Off',starting:'Starting…',ready:'Ready','not-working':'Not working'};
const STOP_TEXT:Record<NonNullable<NetworkStatus['phoneConnection']['stopReason']>,string>={'needs-sign-in':'Stopped: needs sign-in to the network.','took-too-long':'Stopped: took too long to start.',stopped:'Stopped.',other:'Stopped.'};
const STAGE_TEXT:Partial<Record<NonNullable<NetworkStatus['phoneLink']['lastStop']>['stage'],string>>={'needs-login':'needs sign-in to the network','needs-machine-auth':'needs approval in the network admin','wait-deadline':'took too long to start','clean-stop':'stopped',stopped:'stopped'};
const pill=(state:PhoneConnectionState)=>state==='ready'?'bg-ready/20 text-ready':state==='starting'?'bg-warn/20 text-warn':state==='not-working'?'bg-danger/20 text-danger':'bg-subtle/20 text-muted';
export function clock(iso:string,now=Date.now()){const d=new Date(iso),t=d.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});const day=new Date(now);return d.toDateString()===day.toDateString()?t:`${d.toLocaleDateString('en-GB',{day:'numeric',month:'short'})} ${t}`;}
export function ago(at:number,now=Date.now()){const m=Math.max(0,Math.round((now-at)/60_000));return m<1?'just now':m<60?`${m} min ago`:m<48*60?`${Math.round(m/60)} h ago`:`${Math.round(m/1440)} days ago`;}
const pairedOnly=(s:NetworkStatus|null)=>s?.phoneConnection.state==='ready'&&!s.invitesCanBeMade;
export function stateText(s:NetworkStatus):string{
 const st=s.phoneConnection.state;
 if(pairedOnly(s))return 'Phone network connected. New invitations are unavailable.';
 if(st==='ready')return s.phoneLink.turnedAwaySinceLastJoin===0?'Phone network connected. No phone turned away since the last good join.':'Phone network connected.';
 if(st==='starting')return 'Joining the private phone network. This takes up to 30 seconds.';
 if(st==='off')return 'Phones can’t reach this server. Turn on Phone access to let them in.';
 if(st==='not-set-up')return 'Phone access is not set up yet.';
 return NOT_WORKING;
}
export function turnedAwayLine(s:NetworkStatus,now=Date.now()):{line:string;help:string}|null{
 const t=s.phoneLink.lastTurnedAway;if(!t)return null;
 const why=t.class==='not-approved'?'not recognised as approved':t.class==='wrong-group'?'it isn’t in the phone group':'the connection didn’t finish';
 return {line:`A phone tried to connect at ${clock(t.at,now)} and was turned away — ${why}.`,help:t.class==='wrong-group'?'Fix its group in the network admin, or add it again.':'Try again in a minute.'};
}
const Line=({title,sub,children}:{title:ReactNode;sub?:ReactNode;children?:ReactNode})=><div className="flex items-center justify-between gap-4 border-t border-border py-3 first:border-t-0"><div className="min-w-0"><p className="font-medium">{title}</p>{sub&&<p className="mt-1 text-sm text-muted">{sub}</p>}</div>{children}</div>;
const KV=({rows}:{rows:[string,ReactNode][]})=><dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">{rows.map(([k,v])=><div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}</dl>;
/** The card eyebrow (READINESS, PHONE LINK, …). */
const EYEBROW="text-xs font-semibold tracking-wide text-muted uppercase";
const Card=({title,children,right,label}:{title:ReactNode;children:ReactNode;right?:ReactNode;label:string})=><Panel className="min-w-0"><section aria-label={label}><div className="mb-2 flex items-center justify-between gap-2"><p className={EYEBROW}>{title}</p>{right}</div>{children}</section></Panel>;

export type NetworkProfileProps={view:PrivateConnectionView|null;draft:PrivateConnectionInput;busy:boolean;message:string;onDraft(v:PrivateConnectionInput):void;onRefresh():void;onSave():void;onCancel():void;onRoute?(action:'select-current'|'remove'):void;configurationAllowed?:boolean;children?:ReactNode};
/** "Browser address (expert)": OFF-screen only edits; read-only and collapsed while zeroOS runs (CURRENT-vs-NEW-v2 #2, #9-11, #13). */
export function NetworkProfilePresentation({view,draft,busy,message,onDraft,onSave,onCancel,configurationAllowed=true}:NetworkProfileProps){
 const locked=busy||!view||view.status==='restart-required'||!configurationAllowed;
 const fields:[keyof Pick<PrivateConnectionInput,'origin'|'rpId'|'bindAddress'>,string,string][]=[['origin','Secure address','https://host.test:8443'],['rpId','Sign-in name','host.test'],['bindAddress','Bind address','127.0.0.1']];
 return <Panel><details className="text-sm" data-browser-address><summary className="flex cursor-pointer items-center justify-between gap-2"><span className="text-xs font-semibold tracking-wide text-muted uppercase">Browser address (expert){ADMIN_ONLY}</span>{!configurationAllowed&&<span className="text-xs">{LOCK_LINE}</span>}</summary>
  <p className="mt-3 text-muted">Sign-ins stay tied to this address. A wrong value locks people out.</p>
  <p className="mt-2" role={view?undefined:'status'}>{!view?(message?'':'Working on it…'):view.status==='restart-required'?'Saved. Used at next start.':view.profile?'A browser address is on file.':view.legacyOrigin?`Earlier address: ${view.legacyOrigin}`:'No browser address saved yet.'}</p>
  <div className="mt-3 grid gap-3 md:grid-cols-2">
   {fields.map(([key,label,hint])=><label key={key}>{label}<Input disabled={locked} readOnly={!configurationAllowed} value={draft[key]} onChange={e=>onDraft({...draft,[key]:e.target.value})} placeholder={hint}/></label>)}
   {(['certificate','privateKey'] as const).map(key=><label key={key}>{key==='certificate'?'Certificate file':'Private key file'}<Input disabled={locked} readOnly={!configurationAllowed} value={draft.certificate[key]} onChange={e=>onDraft({...draft,certificate:{...draft.certificate,[key]:e.target.value}})} placeholder={key==='certificate'?'leaf.pem':'key.pem'}/></label>)}
  </div>
  <p className="mt-3 text-muted">Certificate and key files stay on this server. They are not uploaded here.</p>
  {configurationAllowed&&<div className="mt-3 flex justify-end gap-2">{busy&&<Button variant="outline" onClick={onCancel}>Cancel</Button>}<Button disabled={locked} onClick={onSave}>Save, used at next start</Button></div>}
  {message&&<p className="mt-3" role="status">{message}</p>}
 </details></Panel>;
}

export type NetworkPageProps=NetworkProfileProps&{
 status:NetworkStatus|null;statusFailed:boolean;
 /** Why the status read failed (ruling r2-0); null or absent reads as a transport failure. */
 statusFailure?:NetworkStatusError|null;phones:ConnectedPhone[]|null;advanced:boolean;onAdvanced(v:boolean):void;onRunChecks():void;
 removing:string|null;onRemoveAsk(id:string|null):void;onRemoveConfirm():void;phoneMessage:string;now?:number;setup?:ReactNode;
 /** r4 (F-C1): Phone access and Restart phone link through networkControlSource (C1 control route). Absent handlers = controls not wired. */
 control?:{busy:boolean;message:string;confirmOff:boolean};onPhoneAccess?():void;onConfirmOff?(yes:boolean):void;onRestart?():void;
 /** r4: the Home network row's own outcome line (e.g. the lock line after a 409 ZEROOS-NETWORK-LOCKED). */
 routeMessage?:string;
 /** 205 S8-e: step 7 of Other computers (browser), Save certificate. Absent = not wired (button disabled). */
 certificate?:CertificateStep;
 /** 206 route 2 (S8-d): step 4 of Other computers (browser), the name service's live status and Copy the address. */
 nameService?:NameServiceStep;
};
const CHANGE_LABEL={'turning-on':'Turning on…','turning-off':'Turning off…',restarting:'Restarting…'} as const;
/** r4: the C1 control facts the page needs, from N1 phoneAccess. */
export function phoneAccessState(p:Pick<NetworkPageProps,'status'|'control'>){
 const pa=p.status?.phoneAccess??null,on=pa?.setting==='on',idle=!pa||pa.change==='idle';
 return {pa,on,idle,ready:!!pa&&pa.controls==='available'&&pa.change==='idle'&&!p.control?.busy};
}
export function NetworkPagePresentation(p:NetworkPageProps){
 const now=p.now??Date.now(),s=p.status,running=p.configurationAllowed===false,st=s?.phoneConnection.state;
 const homeLock=running||s?.settings.homeNetwork==='locked',access=phoneAccessState(p);
 // 205 S8-a D2b: with no stored profile Set up is offered too; the Supervisor publishes the fixed profile plus the route in one write.
 const route=p.view?.profile?.routeBinding,routeEligible=!!p.view&&(p.view.profile===null||p.view.profile.bindAddress==='127.0.0.1'&&p.view.profile.listenPort!==undefined),homeLocked=p.busy||!p.view||p.view.status==='restart-required'||homeLock;
 const away=s?turnedAwayLine(s,now):null,lastSeen=Math.max(0,...(p.phones??[]).map(x=>x.lastSeenAt??0));
 const removing=p.phones?.find(x=>x.id===p.removing);
 // t2062u: the same on/off switch as the per-person Imagine/BioVault switches; .zero-on-off gives it the same look.
 const advancedSwitch=<label className="zero-on-off flex items-center gap-2 text-sm">Advanced{sw(p.advanced,'Advanced',()=>p.onAdvanced(!p.advanced),false)}</label>;
 // t2062u: the standard page frame (same as Users & Access) for Simple and Advanced alike.
 return <div className={STANDARD_PAGE_OUTER} data-network-page><div className={STANDARD_PAGE_INNER}>
  <PageHeader title="Network" actions={advancedSwitch}/>
  {/* t2062u r2: an explicit full-width track. An implicit auto track is sized to its content, so short Simple content could
      end up as a narrow left column while Advanced (long lines) reached full width. */}
  <div className="grid w-full grid-cols-[minmax(0,1fr)] gap-4">
  <Panel><section aria-label="Phone connection" className="flex items-center gap-4" data-network-hero>
   <div className={`flex size-14 flex-none items-center justify-center rounded-full text-2xl ${st?pill(st):'bg-subtle/20'}`} aria-hidden>{st==='ready'?'✓':st==='not-working'?'!':'·'}</div>
   <div className="min-w-0"><p className="text-sm text-muted">Phone connection</p>
    {s?<><p className="text-2xl font-bold" data-state={st}>{pairedOnly(s)?'Ready for paired phones':STATE_LABEL[st!]}</p><p className="text-sm text-muted">{stateText(s)+(st==='ready'&&lastSeen>0?` Last phone check-in ${ago(lastSeen,now)}.`:'')}</p>
      {st==='not-working'&&s.phoneConnection.stopReason&&<p className="text-sm">{STOP_TEXT[s.phoneConnection.stopReason]}</p>}
      {st==='not-working'&&<p className="text-sm">{notWorkingNext(s.phoneConnection.stopStage)}</p>}
      {st==='not-working'&&p.onRestart&&<Button variant="outline" className="mt-2" disabled={!access.ready||!access.on} onClick={p.onRestart}>Try again</Button>}</>
     :<p className="text-sm" role="status">{p.statusFailed?networkStatusFailureText(p.statusFailure):'Working on it…'}</p>}
   </div></section></Panel>
  {away&&<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm" data-turned-away><span>{away.line}</span><span className="text-muted">{away.help}</span></div>}
  {/* 205 S8-a (gate §10): the "Your iPhone" section (P3EasySetup.tsx), handed in by NetworkView. */}
  {p.setup}
  <Panel><section aria-label="Phone access setting">
   <Line title={<>Phone access{ADMIN_ONLY}</>} sub="Lets your phones reach this server from anywhere."><div className="zero-on-off flex flex-col items-end gap-1">{sw(access.on,'Phone access',()=>p.onPhoneAccess?.(),!access.ready||!p.onPhoneAccess)}
    {access.pa&&!access.idle&&<span className="text-xs">{CHANGE_LABEL[access.pa.change as keyof typeof CHANGE_LABEL]}</span>}
    {access.idle&&p.control?.busy&&<span className="text-xs">Working on it…</span>}
    {access.pa?.controls==='unavailable'&&<span className="text-xs">Phone access can’t be changed right now. Try restarting zeroOS.</span>}
    {!running&&access.pa&&<span className="text-xs text-muted">Used at next start.</span>}</div></Line>
   {p.control?.confirmOff&&<div className="flex flex-wrap items-center gap-2 rounded-lg border border-danger/40 p-3 text-sm" role="alertdialog" aria-label="Turn off phone access"><span className="flex-1">Turn off phone access? Phones can’t reach this server until you turn it back on.</span><Button variant="outline" onClick={()=>p.onConfirmOff?.(false)}>Cancel</Button><Button variant="outline" onClick={()=>p.onConfirmOff?.(true)}>Turn off</Button></div>}
   {p.control?.message&&<p className="text-sm" role="status" data-control-message>{p.control.message}</p>}
  </section></Panel>
  {/* 205 S8-a (gate §10 O-0/O-1): the route 2 steps; the Home network row is step 2. */}
  <OtherComputersSection running={running} route={route} routeMessage={p.routeMessage} certificate={p.certificate} nameService={p.nameService} advanced={p.advanced} control={
   <Line title={<>Home network{ADMIN_ONLY}</>} sub={route?'Set up · computers at home can open zeroOS in a browser.':'Not set up · computers at home can’t open zeroOS in a browser yet.'}>
    {homeLock?<span className="text-xs">{LOCK_LINE}</span>:p.onRoute&&p.view?.profile&&!routeEligible?<div className="flex flex-col items-end gap-1" data-home-unavailable><Button variant="outline" disabled>Set up</Button><span className="text-xs text-muted">{HOME_NETWORK_UNAVAILABLE}</span></div>:routeEligible&&p.onRoute?<div className="flex flex-col items-end gap-1"><div className="flex gap-2"><Button variant="outline" disabled={homeLocked} onClick={()=>p.onRoute!('select-current')}>{route?'Change':'Set up'}</Button>{route&&<Button variant="outline" disabled={homeLocked} onClick={()=>p.onRoute!('remove')}>Remove</Button>}</div><span className="text-xs text-muted">Change and Remove ask first; used at next start.</span></div>:null}</Line>}/>
  {p.phones&&<Card label="Connected phones" title="Connected phones">
   {p.phones.length===0?<p className="text-sm text-muted">No phones yet.</p>:p.phones.map(x=><div key={x.id} className="flex items-center gap-3 border-t border-border py-2 first:border-t-0 text-sm"><span className={`size-2 rounded-full ${x.online?'bg-ready':'bg-subtle'}`} aria-label={x.online?'Online':'Offline'}/><span className="flex-1 font-medium">{x.name}</span><span className="text-xs text-muted">{x.lastSeenAt?`Last check-in ${ago(x.lastSeenAt,now)}`:'No check-in yet'}</span><Button variant="outline" disabled={p.removing!==null} onClick={()=>p.onRemoveAsk(x.id)}>Remove</Button></div>)}
   {removing&&<div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-danger/40 p-3 text-sm" role="alertdialog" aria-label="Remove phone"><span className="flex-1">{`Remove “${removing.name}”? This signs it out of zeroOS. You can add it again later.`}</span><Button variant="outline" onClick={()=>p.onRemoveAsk(null)}>Cancel</Button><Button variant="outline" onClick={p.onRemoveConfirm}>Remove</Button></div>}
   {p.phoneMessage&&<p className="mt-2 text-sm" role="status">{p.phoneMessage}</p>}
  </Card>}
  {p.advanced&&<NetworkAdvanced {...p} now={now}/>}
  {p.children}
  </div>
 </div></div>;
}
function NetworkAdvanced(p:NetworkPageProps&{now:number}){
 const s=p.status,now=p.now,running=p.configurationAllowed===false,route=p.view?.profile?.routeBinding,port=p.view?.profile?.listenPort,access=phoneAccessState(p);
 const homeLock=running||s?.settings.homeNetwork==='locked',expertAllowed=p.configurationAllowed!==false&&s?.settings.expert!=='locked';
 const check=(ok:boolean|null,label:string,value?:ReactNode)=><li key={label} className="flex gap-2 text-sm"><span aria-hidden>{ok===null?'–':ok?'✓':'✗'}</span><span className="flex-1">{label}</span>{value!==undefined&&<span className="text-muted">{value}</span>}</li>;
 const stop=s?.phoneLink.lastStop;
 return <div className="grid w-full grid-cols-[minmax(0,1fr)] gap-4" data-network-advanced>
  {/* UI check 69170 M3: the control card is labelled, same eyebrow as Readiness. */}
  <Panel><div className="flex items-center gap-3" data-phone-link-control><p className={EYEBROW}>Phone link</p><span className="rounded-full px-2 py-0.5 text-xs">{s?STATE_LABEL[s.phoneConnection.state]:'–'}</span><span className="flex-1"/>{access.pa&&!access.on&&<span className="text-xs text-muted">Turn on phone access first.</span>}<Button variant="outline" disabled={!access.ready||!access.on||!p.onRestart} onClick={p.onRestart}>Restart phone link</Button></div></Panel>
  <div className="grid gap-4 md:grid-cols-2">
   <Card label="Readiness" title="Readiness" right={<Button variant="outline" disabled={p.busy} onClick={p.onRunChecks}>Run checks again</Button>}>
    {s?<ul className="grid gap-1">{check(s.readiness.started,'Started')}{check(s.readiness.setupDone,'Setup done')}{check(s.readiness.listening,'Listening for phones')}{check(s.readiness.phonesReached15m>0,'Phones reached the server',`${s.readiness.phonesReached15m} in 15 min`)}{check(null,'Network rules','can’t be checked from here')}</ul>:<p className="text-sm">{p.statusFailed?'Not read. See Phone connection above for what to try.':'Working on it…'}</p>}
    <p className="mt-2 text-xs text-muted">Re-reads status. It is not a live test.</p>
   </Card>
   {/* r2-copy2: "Phone link" labels the restart strip only; this card is the details. */}
   {s&&<Card label="Link details" title="Link details"><KV rows={[
    // UI check 69170 M4: wrap at words only; the time stays on one line.
    ['Last stop',stop?<>{`${stop.stage} · ${STAGE_TEXT[stop.stage]??'stopped'} · `}<span className="whitespace-nowrap">{clock(stop.at,now)}</span></>:'none'],
    ['Joined',String(s.phoneLink.joined)],
    ['Turned away',`${s.phoneLink.turnedAwaySinceLastJoin} since last good join`],
    ...(s.phoneLink.certificateExpiresAt?[['Certificate expires',new Date(s.phoneLink.certificateExpiresAt).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})] as [string,ReactNode]]:[]),
   ]}/></Card>}
  </div>
  {s&&<div className="grid gap-4 md:grid-cols-2">
   <Card label="Keys" title="Keys"><KV rows={[
    ['Server join key',s.keys.serverJoinKey==='used-at-setup'?'Used at setup':'Not set'],
    ['Invite client',<>{s.keys.inviteClient.state==='saved'?`saved · ${s.keys.inviteClient.masked??''}`:s.keys.inviteClient.state==='not-saved'?'not saved':INVITE_CLIENT_UNREADABLE} <Button variant="outline" disabled className="ml-2 h-6 px-2 text-xs">Replace</Button></>],
   ]}/></Card>
   <Card label="Identity" title="Identity"><KV rows={[['Hostname',s.identity.hostname],['Server tag',s.identity.serverTag??'none'],['Phone tag',s.identity.phoneTag??'none']]}/></Card>
  </div>}
  <div className="grid gap-4 md:grid-cols-2">
   <Card label="Network type" title={<>Network type{ADMIN_ONLY}</>}>
    <fieldset className="grid gap-1 text-sm" disabled><legend className="sr-only">Network type</legend>
     <label className="flex gap-2"><input type="radio" name="network-type" checked readOnly/>Private phone network</label>
     <label className="flex gap-2 opacity-60" data-self-hosted><input type="radio" name="network-type" disabled checked={false} readOnly/>Self-hosted (coming later)</label>
     <label className="flex gap-2 opacity-60"><input type="radio" name="network-type" disabled checked={false} readOnly/>Home only <span className="text-xs text-muted">= Phone access off</span></label>
    </fieldset>
    <div className="mt-2"><KV rows={[['Control server','Hosted']]}/></div>
    <p className="mt-2 text-xs text-muted">Changing this asks first, then restarts the phone link.</p>
   </Card>
   <Card label="Home network details" title="Home network"><KV rows={[...(route?[['Address',`${route.ipv4}${port?` · port ${port}`:''}`] as [string,ReactNode]]:[]),['Reachable now','not checked']]}/>{homeLock&&<p className="mt-2 text-xs">{LOCK_LINE}</p>}</Card>
  </div>
  {s&&<Card label="Status extras" title="Status extras"><KV rows={[['Invites can be made',s.invitesCanBeMade?'Yes':'No']]}/></Card>}
  <NetworkProfilePresentation {...p} configurationAllowed={expertAllowed}/>
  {s&&<Card label="Network log" title="Network log" right={<span className="text-xs text-muted">last {s.log.length}</span>}>
   {s.log.length===0?<p className="text-sm text-muted">Nothing yet.</p>:<ul className="font-mono text-xs">{s.log.map((e,i)=><li key={i}>{clock(e.at,now)} {e.line.replace(/^\[private\] /,'')}</li>)}</ul>}
  </Card>}
 </div>;
}

export function NetworkView({setupOnly=false,source=networkStatusSource,control:controlSource=networkControlSource}:{setupOnly?:boolean;source?:NetworkStatusSource;control?:NetworkControlSource}={}){
 void setupOnly; // The OFF screen and the running page show the same page; edits unlock only while zeroOS is off.
 const access=useSyncExternalStore(studioAccess.subscribe,studioAccess.get,studioAccess.get),selectedUser=useZeroOS(s=>s.selectedUser);
 const configurationAllowed=useZeroOS(s=>s.lifecycle==='off'&&s.lifecycleRequest===null);
 const [view,setView]=useState<PrivateConnectionView|null>(null),[edit,setEdit]=useState<BrowserEdit|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');const owner=useRef<AbortController|null>(null);
 const [status,setStatus]=useState<NetworkStatus|null>(null),[statusFailed,setStatusFailed]=useState(false),[statusFailure,setStatusFailure]=useState<NetworkStatusError|null>(null),[phones,setPhones]=useState<ConnectedPhone[]|null>(null),[advanced,setAdvanced]=useState(false);
 const [control,setControl]=useState({busy:false,message:'',confirmOff:false}),[routeMessage,setRouteMessage]=useState('');
 const [removing,setRemoving]=useState<string|null>(null),[phoneMessage,setPhoneMessage]=useState(''),[setupKey,setSetupKey]=useState(0);const reads=useRef<AbortController|null>(null),readRef=useRef<()=>Promise<void>>(async()=>{});
 const identity=browserIdentity(access);
 const activeEdit=edit&&configurationAllowed&&status?.settings.expert!=='locked'&&edit.identity===identity&&edit.selectedUser===selectedUser?edit:null;
 const draft=activeEdit?.draft??savedAddress(view);
 useEffect(()=>{if(edit&&!activeEdit)setEdit(null);},[edit,activeEdit]);
 const run=useCallback(async(proposal?:{draft:PrivateConnectionInput;view:PrivateConnectionView}|{routeAction:'select-current'|'remove';view:PrivateConnectionView})=>{
  // A local validation failure says nothing about the last verified settings.
  if(proposal&&'draft'in proposal){
   try{parsePrivateConnection(proposal.draft);}
   catch{setMessage(BROWSER_ADDRESS_INVALID);return;}
  }
  owner.current?.abort();const c=new AbortController();owner.current=c;setBusy(true);setMessage(proposal?'Confirm the change in zeroOS.':'');setRouteMessage('');
  const say=proposal&&'routeAction'in proposal?(m:string)=>{setMessage('');setRouteMessage(m);}:setMessage;
  try{
   let next:PrivateConnectionView;
   if(!proposal)next=await adminPrivateConnectionApi.load(c.signal);
   else if('routeAction'in proposal)next=await adminPrivateConnectionApi.changeRoute(proposal.routeAction,proposal.view,c.signal);
   else next=await adminPrivateConnectionApi.save(proposal.draft,proposal.view,c.signal);
   if(owner.current!==c||c.signal.aborted)return;
   setView(next);
   setEdit(current=>proposal?null:refreshEdit(current,next));
   setMessage('');
  }catch(error){if(owner.current===c&&!c.signal.aborted){
   // r4: a 409 ZEROOS-NETWORK-LOCKED is the one lock line, not a failure; the saved view stays and the status is re-read.
   if(error instanceof SectionRequestError&&error.kind==='locked'){say(LOCK_LINE);void readRef.current();}
   else{
    if(error instanceof SectionRequestError&&(error.kind==='signed-out'||error.kind==='not-allowed'))setEdit(null);
    setView(null);setMessage(proposal&&'draft'in proposal?addressFailure(error):NETWORK_FAILED);
   }
  }}
  finally{if(owner.current===c){setBusy(false);owner.current=null;}}
 },[]);
 const read=useCallback(async()=>{
  reads.current?.abort();const c=new AbortController();reads.current=c;
  const [next,list]=await Promise.allSettled([source.load(c.signal),source.phones(c.signal)]);
  if(reads.current!==c||c.signal.aborted)return;
  if(next.status==='fulfilled'){setStatus(next.value);setStatusFailed(false);setStatusFailure(null);}else{setStatus(null);setStatusFailed(true);setStatusFailure(next.reason instanceof NetworkStatusError?next.reason:null);}
  if(list.status==='fulfilled')setPhones(list.value);
 },[source]);
 readRef.current=read;
 const act=async(action:NetworkControlAction)=>{
  setControl({busy:true,message:'',confirmOff:false});
  try{const r=await controlSource.act(action,new AbortController().signal);
   if(r.status){setStatus(r.status);setStatusFailed(false);setStatusFailure(null);}else void read();
   setControl({busy:false,message:r.result==='not-working'?CONTROL_NOT_WORKING:'',confirmOff:false});}
  catch(error){setControl({busy:false,message:networkControlFailureText(action,error),confirmOff:false});void read();}
 };
 const onPhoneAccess=()=>{const pa=status?.phoneAccess;if(!pa||control.busy)return;if(pa.setting==='on')setControl(c=>({...c,confirmOff:true,message:''}));else void act('phone-access-on');};
 useEffect(()=>{void run();void read();return()=>{owner.current?.abort();owner.current=null;reads.current?.abort();reads.current=null;};},[run,read]);
 const canConfigure=()=>{const state=useZeroOS.getState();return state.lifecycle==='off'&&state.lifecycleRequest===null;};
 // 205 S8-e (gate §9.3): read the public root certificate (host-local admin route), save it as a file, show its fingerprint.
 const [certificate,setCertificate]=useState<Omit<CertificateStep,'onSave'>>({busy:false,sha256:null,thumbprint:null,message:''});
 const saveCertificate=async()=>{
  setCertificate(c=>({...c,busy:true,message:''}));
  try{const r=await adminPrivateConnectionApi.certificate(new AbortController().signal);
   const url=URL.createObjectURL(new Blob([r.certificate],{type:'application/x-x509-ca-cert'})),a=document.createElement('a');
   a.href=url;a.download=PRIVATE_CA_FILE_NAME;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),0);
   setCertificate({busy:false,sha256:r.sha256,thumbprint:r.thumbprint,message:CERT_SAVED});
  }catch(error){setCertificate(c=>({busy:false,sha256:c.sha256,thumbprint:c.thumbprint,message:error instanceof SectionRequestError&&error.kind==='not-confirmed'?PRIVATE_CA_UNAVAILABLE:CERT_SAVE_FAILED}));}
 };
 // 206 route 2 (S8-d): while zeroOS is on and route 2 is set up, re-read the name service's status every 10 seconds.
 const ipv4=view?.profile?.routeBinding?.ipv4,running=!configurationAllowed;
 const [nameStatus,setNameStatus]=useState<NameServiceStep['status']>('checking'),[copied,setCopied]=useState<NameServiceStep['copied']>(null);
 useEffect(()=>{
  if(!ipv4||!running){setNameStatus('checking');return;}
  let c=new AbortController();
  const check=async()=>{c.abort();c=new AbortController();const mine=c;
   try{const next=await adminPrivateConnectionApi.nameService(mine.signal);if(!mine.signal.aborted)setNameStatus(next);}
   catch{if(!mine.signal.aborted)setNameStatus('failed');}};
  void check();const timer=setInterval(()=>void check(),10_000);
  return()=>{clearInterval(timer);c.abort();};
 },[ipv4,running]);
 const copyAddress=async()=>{if(!ipv4)return;try{await navigator.clipboard.writeText(ipv4);setCopied('copied');}catch{setCopied('failed');}};
 const confirmRemove=async()=>{const id=removing;if(!id)return;setRemoving(null);setPhoneMessage('Working on it…');
  try{await source.removePhone(id,new AbortController().signal);setPhoneMessage('');void read();}catch{setPhoneMessage(REMOVE_FAILED);}};
 return <NetworkPagePresentation view={view} draft={draft} busy={busy} message={message||(!busy&&view&&activeEdit?.refreshed?'Your browser address edits are not saved. Review them before saving.':'')} configurationAllowed={configurationAllowed}
  status={status} statusFailed={statusFailed} statusFailure={statusFailure} control={control} routeMessage={routeMessage} onPhoneAccess={onPhoneAccess}
  certificate={{...certificate,onSave:()=>{if(!certificate.busy)void saveCertificate();}}}
  nameService={{status:nameStatus,copied,onCopy:()=>void copyAddress()}}
  onConfirmOff={yes=>{setControl(c=>({...c,confirmOff:false}));if(yes)void act('phone-access-off');}} onRestart={()=>{if(!control.busy)void act('restart');}}
  phones={phones} advanced={advanced} onAdvanced={setAdvanced}
  onRunChecks={()=>{void run();void read();setSetupKey(k=>k+1);}} removing={removing} onRemoveAsk={id=>{setRemoving(id);setPhoneMessage('');}} onRemoveConfirm={()=>void confirmRemove()} phoneMessage={phoneMessage}
  onDraft={next=>{if(view&&identity&&access.phase==='allowed')setEdit({draft:next,base:view,identity,selectedUser,refreshed:false});setMessage(current=>current===BROWSER_ADDRESS_INVALID?'':current);}}
  onRefresh={()=>void run()} onSave={()=>{if(view&&canConfigure()&&identity&&access.phase==='allowed'&&status?.settings.expert!=='locked'&&access===studioAccess.get()&&selectedUser===useZeroOS.getState().selectedUser)void run({draft,view});}} onRoute={routeAction=>{if(view&&canConfigure())void run({routeAction,view});}}
  onCancel={()=>{owner.current?.abort();owner.current=null;setBusy(false);setView(null);setMessage('Cancelled. Run checks again to see whether it was saved.');}}
  setup={<P3NetworkSetup key={setupKey} context={phoneContext()} currentContext={phoneContext} advanced={advanced} invitationsBlocked={pairedOnly(status)}/>}/>;
}
