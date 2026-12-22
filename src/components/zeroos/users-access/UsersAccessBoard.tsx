import type {PromptFilterView} from '../../../../shared/contracts/promptFilterFeedback';
import {isPersonalStorageLimitMb,PERSONAL_STORAGE_MIN_MB,PERSONAL_STORAGE_MAX_MB} from '../../../../shared/contracts/personalStorage';
import {PhoneInvitationQr} from './PhoneInvitationQr';
import {Input} from '@/components/ui/input';
import {adminPrivateConnectionApi} from '@/lib/zeroos/adminSectionFailure';
import {useZeroOS} from '@/lib/zeroos/store';
import {studioAccess} from '@/lib/zeroos/studioAccess';
/** RB3 Users & Access on this Mac, built to mockups/users-access-mockup-A-v2.html (Owner GO 2026-10-30 19:47).
 *  Deviation (Owner 19:51): People rows have no "Manage" button; the whole row opens the person page.
 *  Render helpers are plain functions (not components) so the tree can be inspected without a DOM. */
import {Fragment,useEffect,useState,useSyncExternalStore,type ReactNode} from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {Activity,ArrowLeft,ArrowRight,BookOpen,Box,Check,ChevronRight,Clock,Cpu,Fingerprint,HardDrive,Heart,Image,Laptop,Link,Lock,LockOpen,Mail,MessageSquare,Monitor,Plus,Power,Search,Shield,SlidersHorizontal,Smartphone,Star,Tablet,Trash2,Unplug,UserCheck,Users,type LucideIcon} from 'lucide-react';
import {qrSvg} from '@/lib/zeroos/qr';
import {CopyText} from '../CopyText';
import {HoldReview} from './HoldReview';
import {sw} from '../onOffSwitch';
import {NewPhoneInvitation} from './NewPhoneInvitation';
import {activityPresentation} from '@/lib/zeroos/usersAccess';
import {deviceLabel,devicePresentation,hasDevice} from '@/lib/zeroos/usersAccessClient';
import {TABS,UsersAccessBoardController,first,freshApproveText,isBlockedPerson,listedPeople,needsFreshApprove,openInvites,phoneMints,PHONE_MINT_DRAFT,openRequests,readCode,type BoardState} from '@/lib/zeroos/usersAccessBoard';
import {INVITE_OPEN_MS,mmss,superEligible,timeLeft,usersAccessClient,type ActivityEntry,type BoardPerson,type DeviceKind,type FeatureKey,type OpenInvite,type PersonDevice,type UsersAccessClient} from '@/lib/zeroos/usersAccessClient';

type C=UsersAccessBoardController;
const icon=(I:LucideIcon,cls='ua-icon')=><I className={cls} aria-hidden="true" strokeWidth={1.7}/>;
const ini=(n:string)=>n.split(/\s+/).map(x=>x[0]??'').join('').slice(0,2).toUpperCase();
export const FEATURES:readonly [FeatureKey,string,LucideIcon,string,boolean][]=[
 ['imagine','Imagine',Image,'Allow image generation',true],['biovault','BioVault',Heart,'Their own health records · off unless you turn it on',false]];
export const MAC_ONLY:readonly [LucideIcon,string][]=[[Box,'Knowledge documents'],[BookOpen,'Data location, purge, backups and restore'],[Lock,'Recovery'],[Link,'Network'],[Shield,'Security'],[Unplug,'Sign out everywhere'],[Power,'Start and Stop zeroOS'],[Cpu,'Loading models'],[Star,'Making someone a Super']];
// RB3 delta3 (c), A 00:01: no "not built" badges ship.
const SUPER_ADDS:readonly [LucideIcon,string,string][]=[[Activity,'See activity, status, logs and usage','View only. Other people’s private content is hidden.'],[SlidersHorizontal,'Change ordinary settings','Not data location, backups, recovery, network or security.']];
const devIcon=(k:DeviceKind)=>k==='phone'?Smartphone:k==='laptop'?Laptop:k==='desktop'?Monitor:Tablet;
export function StorageLimitEditor({person,busy,controller}:{person:BoardPerson;busy:boolean;controller:C}){
 const applied=person.storageLimitMb;
 const [draft,setDraft]=useState(''),[unlimited,setUnlimited]=useState(false);
 useEffect(()=>{setDraft(typeof applied==='number'?String(applied):'');setUnlimited(applied===null);},[applied]);
 const candidate=unlimited?null:/^\d+$/.test(draft)?Number(draft):undefined;
 const canApply=!busy&&isPersonalStorageLimitMb(candidate)&&candidate!==applied;
 const picker='ua-personal-storage-'+person.id;
 return <div className="ua-setting ua-storage">
  <div className="ua-tile">{icon(HardDrive)}</div>
  <div className="ua-storage-main">
   <div className="ua-storage-copy">
    <h4><label htmlFor={picker}>Personal storage limit</label></h4>
    <p id={picker+'-help'}>Shared by Library files and Imagine pictures. Lowering the limit keeps existing files.</p>
   </div>
   <div className="ua-storage-controls">
    <div className="ua-storage-amount">
     <Input id={picker} aria-label="Personal storage limit (MB)" aria-describedby={picker+'-help'} type="number" inputMode="numeric"
      min={PERSONAL_STORAGE_MIN_MB} max={PERSONAL_STORAGE_MAX_MB} step={1} value={draft} disabled={busy||unlimited}
      onChange={event=>setDraft(event.currentTarget.value)}/>
     <span aria-hidden="true">MB</span>
    </div>
    <div className="ua-storage-unlimited">
     <span aria-hidden="true">Unlimited</span>
     {sw(unlimited,'Unlimited storage',()=>setUnlimited(!unlimited),busy)}
    </div>
    <button type="button" className={`ua-btn sm${canApply?' primary':''}`} disabled={!canApply}
     onClick={()=>{if(canApply)void controller.applyStorageLimit(person.id,candidate);}}>Apply</button>
   </div>
  </div>
 </div>;
}
function promptFilterRow(value:PromptFilterView,user:string,target:string,busy:boolean,c:C){
 return <div className="ua-setting"><div className="ua-tile">{icon(Shield)}</div><div className="grow">
  <h4>Prompt filter</h4><p>Checks supported prompts before generation.</p></div>
  {sw(value.on,'Prompt filter for '+user,()=>void c.togglePromptFilter(target),busy)}</div>;
}
const STATUS:Record<string,[string,string]>={approved:['ready','Active'],blocked:['fail','Blocked'],held:['warn','On hold'],declined:['','Declined'],retired:['','Removed']};
const statusBadge=(p:BoardPerson)=>{const [tone,label]=STATUS[p.status]??['',p.status];return <span className={`ua-badge ${tone}`}><span className="ua-dot"/>{label}</span>;};
const roleBadge=(p:BoardPerson)=>p.super?<span className="ua-badge super">{icon(Star)}Super</span>:<span className="ua-badge">User</span>;
const when=(ms:number|null)=>{if(ms===null)return '';const d=new Date(ms);return d.toLocaleString([], {weekday:'short',hour:'2-digit',minute:'2-digit'});};
// RB3 delta3 (a) + X N-1: no sign-in wording on the Mac board; a time always reads "Last seen <time>".
const seen=(p:BoardPerson)=>p.signedIn?'Online now':p.lastSeenAt!==null?'Last seen '+when(p.lastSeenAt):'Not seen yet';
const devSummary=(p:BoardPerson)=>p.devices.length?p.devices.map(d=><span className="ua-device-summary" key={d.id}>{icon(devIcon(d.kind))}{deviceLabel(p.devices,d)}</span>):'No devices yet';
// RB3 delta3 (a), A 00:01: one time per device, "Last seen <time>"; the sign-in time is never shown.
const devMeta=(d:PersonDevice)=>[d.client,d.lastSeenAt!==null?'Last seen '+when(d.lastSeenAt):''].filter(Boolean).join(' · ');
function note(s:BoardState,area:NonNullable<BoardState['note']>['area']){const n=s.note;if(!n||n.area!==area)return null;
 return <p className={`ua-inline ${n.tone}`} role={n.tone==='fail'?'alert':'status'} data-ua-note={n.tone}>{icon(n.tone==='ok'?Check:n.tone==='wait'?Fingerprint:Lock)}<span>{n.text}</span></p>;}

export function head(s:BoardState,c:C,phoneAction?:ReactNode){const w=openRequests(s).length;
 return <>
  <div className="ua-pagehead"><div><p className="ua-kicker">People on this Mac</p><h1 tabIndex={-1}>Users &amp; Access</h1><p className="ua-lead">Invite people, approve them when they ask to join, and choose what each person can use. You never see their private chats or files.</p></div>
   <div className="ua-row wrap">{s.data ? phoneAction : null}<button type="button" className="ua-btn" onClick={()=>c.askInvite()} disabled={!s.data}>{icon(Plus)}<span>Invite <span className="long">someone</span></span></button></div></div>
  {w&&s.tab!=='requests'?<div className="ua-notice warn" data-ua-waiting>{icon(UserCheck)}<div><strong role="status">{w===1?'1 person is waiting to join':`${w} people are waiting to join`}</strong>Check the code on their screen, then approve or decline.</div><button type="button" className="ua-btn sm" onClick={()=>c.tab('requests')}>Review {icon(ArrowRight)}</button></div>:null}
  {s.error?<p className="ua-inline fail" role="alert">{icon(Lock)}<span>{s.error}</span><button type="button" className="ua-btn sm" onClick={()=>void c.load()}>Retry</button></p>:null}
  <div className="ua-tabs" role="tablist" aria-label="Users & Access">{TABS.map(t=>{const n=!s.data?null:t.id==='people'?listedPeople(s.data).length:t.id==='requests'?w:t.id==='invites'?openInvites(s).length:null;
   return <button type="button" key={t.id} id={`ua-tab-${t.id}`} className={`ua-tab ${s.tab===t.id?'active':''}`} role="tab" aria-selected={s.tab===t.id} aria-controls={`ua-panel-${t.id}`} onClick={()=>c.tab(t.id)}>{t.label}{n!==null?<span className={`n ${t.id==='requests'&&n?'hot':''}`}>{n}</span>:null}</button>;})}</div>
 </>;}

/** Owner 19:51: the whole row is a native button (Enter and Space open it), with hover/press/selected styles and a chevron. */
export function personRow(p:BoardPerson,selected:boolean,c:C){
 return <li key={p.id}><button type="button" className={`ua-person ${selected?'sel':''}`} data-ua-person={p.id} aria-current={selected?'true':undefined} aria-label={`Open ${p.name}`} onClick={()=>c.open(p.id)}>
  <span className="ua-avatar">{ini(p.name)}</span>
  <span className="grow"><span className="name">{p.name} {roleBadge(p)}</span><span className="meta">{devSummary(p)}<span>· {seen(p)}</span></span></span>
  <span className="side">{statusBadge(p)}</span>{icon(ChevronRight,'ua-icon ua-chev')}</button></li>;}

export function peopleTab(s:BoardState,c:C){const all=listedPeople(s.data),list=listedPeople(s.data,s.q),p=c.selected();
 if(!s.data)return s.error?null:<section className="ua-panel"><p className="ua-empty" role="status">Loading people…</p></section>;
 return <div className={`ua-split ${s.mobileSel?'has-sel':''}`}>
  <section className="ua-panel listpanel" aria-label="People">
   {s.data?.extrasNote?<p className="ua-subtle" role="status" data-ua-extras-note>Some device or invite details could not be loaded: {s.data.extrasNote}</p>:null}
   <div className="ua-listhead"><label className="ua-search">{icon(Search)}<input value={s.q} onChange={e=>c.query(e.target.value)} placeholder="Find a person…" aria-label="Find a person" autoComplete="off"/></label></div>
   {list.length?<ul className="ua-people" role="list">{list.map(x=>personRow(x,x.id===p?.id,c))}</ul>:<div className="ua-empty">{s.q?`No one matches “${s.q}”.`:s.data?'No people yet. Invite someone to get started.':'Loading people…'}</div>}
   {s.data.ownerPromptFilter&&c.client.setPromptFilter?<div className="ua-section"><h3>Mac admin</h3>
    {promptFilterRow(s.data.ownerPromptFilter,'Mac admin','studio',s.busy||!!s.error,c)}</div>:null}
   <div className="ua-listfoot"><span>{all.length===1?'1 person':`${all.length} people`}. Each person has their own private space.</span>
    <button type="button" className="ua-btn sm danger" onClick={()=>c.askDisconnectAll()} disabled={!s.data||s.busy}>{icon(Unplug)}Sign out everywhere</button>
    {note(s,'people')}</div>
  </section>
  <section className="ua-panel detailpanel" aria-label="Selected person">{detail(s,c,p)}</section></div>;}

type PhoneToolsState='checking'|'unknown'|'unset'|'on'|'off';
export function phoneToolHint(state:PhoneToolsState,allowed:boolean,imageAvailable:boolean|null){
 if(state==='checking')return 'Checking phone access…';
 if(state==='unknown')return 'We could not check phone access. Review Network settings.';
 if(state==='unset')return 'Set up phone access in Network first.';
 if(state==='off')return 'Personal tools are off. Library and Imagine are unavailable on phones. Review Personal tools in Network while zeroOS is off.';
 if(!allowed)return 'Library is included. Imagine needs permission.';
 if(imageAvailable===false)return 'Library is included. Check the image model in Models to enable generation.';
 if(imageAvailable===null)return 'Library is included. Image model status is unknown.';
 return 'Library is included. The image model loads on first use if needed.';
}
function PhoneToolStatus({allowed}:{allowed:boolean}){
 const [state,setState]=useState<PhoneToolsState>('checking');
 const available=useZeroOS(s=>s.imageAvailable);
 useEffect(()=>{
  const controller=new AbortController();
  void adminPrivateConnectionApi.load(controller.signal).then(view=>{
   if(!controller.signal.aborted)setState(view.status!=='ready'?'unknown':!view.profile?'unset':view.profile.serviceMode==='personal-granted-tools-v1'?'on':'off');
  }).catch(()=>{if(!controller.signal.aborted)setState('unknown');});
  return ()=>controller.abort();
 },[]);
 return <p className="ua-foot" role="status">{phoneToolHint(state,allowed,available)}{' '}
  {state==='on'&&allowed&&available===false&&<button type="button" className="ua-btn sm" onClick={()=>useZeroOS.getState().setNav('models')}>Open Models</button>}
 </p>;
}

export function detail(s:BoardState,c:C,p:BoardPerson|null){
 if(!p)return <div className="ua-empty">{icon(Users)}<p>No people yet. Invite someone to get started.</p></div>;
 const blocked=isBlockedPerson(p),f=first(p.name),eligible=superEligible(p)&&!blocked;
 return <>
  <button type="button" className="ua-btn sm ua-back" onClick={()=>c.back()}>{icon(ArrowLeft)}All people</button>
  <div className="ua-dhead"><span className="ua-avatar lg">{ini(p.name)}</span><div className="grow"><h2>{p.name}</h2><div className="ua-row wrap">{roleBadge(p)}{statusBadge(p)}<span className="ua-subtle">{seen(p)}</span></div></div></div>
  <div className="ua-dbody">
   {blocked?<div className="ua-blocked-note" data-ua-blocked>{icon(Lock)}<div className="grow"><strong>{f} is blocked.</strong> None of their devices can sign in. Their chats and files are kept.</div></div>:null}
   {note(s,'person')}
   {p.status==='held'?<div className="ua-section"><h3 id="ua-hold-title" tabIndex={-1}>On hold</h3><HoldReview personId={p.id} name={p.name} onDone={()=>void c.load()}/></div>:null}
   <div className="ua-section"><h3>Role</h3><div className="ua-rolecard">
    <div className="ua-setting first"><div className="ua-tile">{icon(Star)}</div><div className="grow"><h4>Super</h4><p>{p.super?'On. ':'Off. '}A Super looks after people from their own phone: approve, block and unblock, and change what people can use. Inviting is a separate switch below. They can’t make anyone Super, can’t change you, and can’t see anyone’s private content.</p>
     {!eligible&&!blocked?<p className="ua-subtle" data-ua-super-why>Only for someone who has joined with an approved device.</p>:null}
     {blocked&&p.super?<p className="ua-subtle" data-ua-super-blocked>Super is kept but does nothing while {f} is blocked. Restart and shut down is off.</p>:null}</div>
     {sw(p.super,`Super for ${p.name}`,()=>void c.toggleSuper(),!eligible||s.busy,'super')}</div>
    <div className="ua-adds">{SUPER_ADDS.map(([I,l,d])=><div className="ua-setting tight" key={l}><div className="ua-tile">{icon(I)}</div><div className="grow"><h4>{l}</h4><p>{d}</p></div>{p.super?icon(Check):null}</div>)}</div>
    <div className="ua-hint">{icon(Fingerprint)}<span>Turning Super on asks for Touch ID, your Apple Watch or your Mac password on this Mac. Turning it off takes effect right away and signs out their Super sessions.</span></div>
    {/* Owner ruling 6 (mockup A-v3 can-invite): the next switch under Super; disabled unless Super is on. */}
    <div className="ua-setting invite" data-ua-can-invite><div className="ua-tile">{icon(Link)}</div><div className="grow"><h4>Can invite people <span className="ua-badge">New</span></h4><p>{p.super?'Shows the Invite screen on all of their devices, phone or desktop. They can invite new people, who still need approval. Turn it off and the Invite screen disappears everywhere.':'Only for a Super. Turn on Super first.'}</p></div>
     {sw(p.super&&p.canInvite,`Can invite people, for ${p.name}`,()=>void c.toggleInvite(),blocked||!p.super||s.busy)}</div>
    {/* X review M-3: the whole row is hidden while remote power is off (Owner 21:14, RB3 ships OFF). */}
    {s.data?.remotePower==='enabled'?<div className="ua-setting power"><div className="ua-tile">{icon(Power)}</div><div className="grow"><h4>Can restart / shut down zeroOS</h4><p>{p.super?'Restart zeroOS or use Safety Shutdown from their phone. Nothing else. After a shutdown, someone has to start zeroOS again at this Mac.':'Only for a Super. Turn on Super first.'}</p></div>
     {sw(p.super&&p.canPower&&!blocked,`Can restart or shut down zeroOS, for ${p.name}`,()=>void c.togglePower(),blocked||!p.super||s.busy)}</div>:null}
   </div></div>
   <div className="ua-section"><h3>What {f} can use</h3>
    {FEATURES.map(([k,l,I,d])=><Fragment key={k}><div className="ua-setting"><div className="ua-tile">{icon(I)}</div><div className="grow"><h4>{l}</h4><p>{p.needsReview?.some(tool=>tool===k)?`An earlier permission was saved before ${l} was available. Confirm to give this person access.`:d}</p></div>{p.needsReview?.some(tool=>tool===k)?<><button type="button" className="ua-btn" disabled={blocked||s.busy} onClick={()=>void c.confirmStoredFeature(k,l)}>Confirm access</button><button type="button" className="ua-btn" disabled={blocked||s.busy} onClick={()=>void c.toggleFeature(k,l)}>Discard grant</button></>:sw(p.features[k],`${l} for ${p.name}`,()=>void c.toggleFeature(k,l),blocked||s.busy)}</div>{k==='imagine'&&p.storageLimitMb!==undefined?<StorageLimitEditor key={p.id} person={p} busy={s.busy} controller={c}/>:null}</Fragment>)}
    {!blocked&&p.status==='approved'&&<p className="ua-foot">Chat is included.</p>}
    {!blocked&&p.status==='approved'&&<PhoneToolStatus allowed={p.features.imagine&&!p.needsReview?.includes('imagine')}/>}
    {p.promptFilter&&c.client.setPromptFilter?promptFilterRow(p.promptFilter,p.name,p.id,s.busy||!!s.error||p.status==='held',c):null}
    {/* RB3 delta3 (c), A 00:01: the shared-knowledge row is hidden on the Mac in RB3. */}
    <p className="ua-foot">To stop all access, block the person. Optional features use only their own content; turning them off never deletes it.</p></div>
   <div className="ua-section"><h3>Stays with you on this Mac</h3><div className="ua-row wrap">{MAC_ONLY.map(([I,l])=><span className="ua-badge" key={l}>{icon(I)}{l}</span>)}</div><p className="ua-foot">No one else can use these, Supers included.</p></div>
   <div className="ua-section"><div className="ua-row"><h3 className="grow">Devices</h3><button type="button" className="ua-btn sm" data-ua-add-device onClick={()=>void c.addDevice()} disabled={blocked||s.busy||!s.data}>{icon(Plus)}Add device</button><button type="button" className="ua-btn sm" data-ua-add-iphone onClick={()=>void c.addIPhone()} disabled={blocked||p.status!=='approved'||s.busy||!c.client.addIPhone}>{icon(Smartphone)}Add iPhone</button></div>
    {p.devices.length?p.devices.map(d=><div className="ua-device" key={d.id}><div className="ua-tile">{icon(devIcon(d.kind))}</div>
     <button type="button" className="grow ua-devlink" aria-label={`Details for ${deviceLabel(p.devices,d)}`} onClick={()=>c.showDevice(d.id)}><strong>{deviceLabel(p.devices,d)}</strong><small>{devMeta(d)||'Device'}</small>{devicePresentation(d).savedName!==null?<small data-ua-saved-name>Saved name: {devicePresentation(d).savedName}</small>:null}</button>
     {c.canRemoveDevice()?<button type="button" className="ua-btn sm danger" data-ua-remove-device={d.id} aria-label={`Remove device ${deviceLabel(p.devices,d)}`} onClick={()=>c.askRemoveDevice(d.id)} disabled={s.busy}>{icon(Trash2)}Remove device</button>:null}
     </div>)
    :<p className="ua-muted">No devices yet.</p>}<p className="ua-foot">Add device makes a new invite for {f}. {c.canRemoveDevice()?'Remove device stops that device’s sign-in credential; ':'To sign a device out now, block them or use Sign out everywhere; '}Sign out everywhere signs people out on remote phones and browsers. This Mac stays signed in.</p></div>
   <div className="ua-section"><h3>Access</h3><div className="ua-actions">{blocked
    ?<button type="button" className="ua-btn ok" onClick={()=>c.askBlock()} disabled={s.busy}>{icon(LockOpen)}Unblock {f}</button>
    :<button type="button" className="ua-btn danger" onClick={()=>c.askBlock()} disabled={s.busy}>{icon(Lock)}Block {f}</button>}
    {c.canDeleteUser()?<button type="button" className="ua-btn danger" data-ua-delete-user aria-label={`Delete ${p.name}`} onClick={()=>c.askDeleteUser()} disabled={s.busy}>{icon(Trash2)}Delete user</button>:null}</div>
    <p className="ua-foot">{blocked?'Unblocking lets their approved devices sign in again.':'Blocking signs out all their devices at once. No confirmation on this Mac is needed.'}</p></div>
  </div></>;}

export function requestsTab(s:BoardState,c:C){const list=openRequests(s);
 if(!list.length)return <>{note(s,'requests')}<section className="ua-panel"><div className="ua-empty"><div className="ua-tile">{icon(UserCheck)}</div><strong>No one is waiting</strong>When someone uses your invite to set up their device, they show up here.</div></section></>;
 return <>{note(s,'requests')}<section className="ua-panel"><div className="ua-section-title">{icon(UserCheck)}<h2>Waiting to join</h2><span className="ua-badge warn">{list.length} waiting</span></div>
  {list.map(r=>{const left=timeLeft(r.expiresAt,s.data!,s.clock);return <div className="ua-req" key={r.id}><span className="ua-avatar">{ini(r.name)}</span><div className="grow"><strong>{r.name}</strong>
   <small>{r.device?[r.device.name,r.device.client].filter(Boolean).join(' · '):'Device'} · <span className={`ua-timer ${left<180000?'low':''}`} data-ua-timer>{mmss(left)}</span> left to approve</small></div>
   <button type="button" className="ua-btn primary" onClick={()=>c.review(r.id)}>Review {icon(ArrowRight)}</button></div>;})}</section>
  <p className="ua-foot">Each request can be approved for 15 minutes. After that it closes on its own and nothing is activated.</p></>;}

export function invitesTab(s:BoardState,c:C){const open=openInvites(s),limit=s.data?.inviteLimit??32,shown=c.madeInvite(s.shown),j=shown&&open.some(i=>i.id===shown.id)?shown:null;
 const left=j&&s.data?timeLeft(j.expiresAt,s.data,s.clock):0;
 return <>{note(s,'invites')}
  {phoneInvite(s,c)}
  {j?<section className="ua-panel ua-card ua-newinv" data-ua-new-invite><div className="ua-invite-new"><div><span className="ua-qr" role="img" aria-label="QR code for this invite" dangerouslySetInnerHTML={{__html:qrSvg(j.link,'#111','#fff')}}/></div>
   <div><p className="ua-kicker">New invite for {j.name}</p><h2>Let them scan the QR, or send the link</h2>
    {j.code?<><p className="ua-muted">Or read them this code:</p><span className="ua-code">{j.code}</span></>:null}
    <div className="ua-row wrap">{icon(Clock)}<span className={`ua-timer big ${left<60000?'low':''}`} data-ua-timer>{mmss(left)}</span><span className="ua-muted">left to open it</span></div>
    <div className="ua-bar"><i className={left<60000?'low':''} style={{width:`${Math.max(0,Math.min(100,left/INVITE_OPEN_MS*100))}%`}}/></div>
    <div className="ua-actions"><CopyText key={j.id} text={j.link} label="Copy link" buttonClass="ua-btn" icon={icon(Link)} fallback="Scan the QR code instead."/>
     <button type="button" className="ua-btn danger" onClick={()=>{const i=open.find(x=>x.id===j.id);if(i)void c.cancelInvite(i);}} disabled={s.busy}>Cancel invite</button></div>
    <ol className="ua-steps"><li className="on"><b>1</b>They open it (5 min)</li><li><b>2</b>They make a passkey</li><li><b>3</b>You approve (15 min)</li></ol>
    <p className="ua-subtle">The QR, code and link are shown only now. They can’t be shown again later.</p>
    <div className="ua-actions"><button type="button" className="ua-btn" onClick={()=>c.dismissInvite()}>Done</button></div></div></div></section>:null}
  <section className="ua-panel"><div className="ua-section-title">{icon(Mail)}<h2>Open invites</h2><span className="ua-badge">{open.length} of {limit} max</span></div>
   {open.length?open.map(i=>{const l=timeLeft(i.openBy,s.data!,s.clock),person=s.data?.people.find(p=>p.id===i.targetId),review=i.state==='spent';
    return <div className="ua-inv" key={i.id}><span className="ua-avatar" aria-hidden="true">{i.name?ini(i.name):icon(Mail)}</span>
     <div className="grow"><strong>{i.name||'Invite without a name'}</strong><small data-ua-invite-state={i.state}>{inviteStateLabel(i)}</small>
      <details className="ua-invite-details"><summary>Invite details</summary><p>Approval lets this device sign in to this Personal account.</p>
       <InviteAccountDetails person={person}/>
       <p>{review?'Approve by':'Start registration by'} {when(i.openBy)}</p></details></div>
     <div className="ua-invite-clock"><span className={`ua-timer ${l<60000?'low':''}`} data-ua-timer>{mmss(l)}</span><small>{review?'left to approve':'left to start registration'}</small></div>
     <div className="btns"><button type="button" className="ua-btn sm danger" onClick={()=>void c.cancelInvite(i)} disabled={s.busy}>Cancel</button></div></div>;})
   :<div className="ua-empty"><div className="ua-tile">{icon(Mail)}</div>No open invites. Invites stop working after 5 minutes if no one opens them.</div>}</section>
  <div className="ua-actions"><button type="button" className="ua-btn primary" onClick={()=>c.askInvite()} disabled={!s.data||open.length>=limit}>{icon(Plus)}Invite someone</button></div>
  <p className="ua-foot">Up to {limit} invites can be open at once. Each one works for 5 minutes. Once they finish device setup, you have 15 minutes to approve them under Requests.</p></>;}

export function phoneInvite(s:BoardState,c:C){
 const phone=s.phone;if(!phone)return null;const p=phone.person,left=phone.phase==='prepared'&&s.data?timeLeft(Math.min(phone.invitation.expiresAt,phone.invitation.keyUntil),s.data,s.clock):0;
 return <section className="ua-panel ua-card" data-ua-phone-invite><p className="ua-kicker">Add iPhone</p><h2>{p.name}’s existing account</h2><p className="ua-muted">This phone joins the same account, with its existing chats, images and permissions. It still needs your approval under Requests.</p>
  {phone.phase==='checking'||phone.phase==='waiting'?<p role="status">{phone.phase==='checking'?'Checking the saved iPhone service…':'Waiting for confirmation on this Mac…'}</p>:phone.phase==='draft'?<form className="mt-4 space-y-3" onSubmit={e=>{e.preventDefault();void c.makePhone();}}>
   {phoneMints(phone.setup)?<p className="text-sm" data-ua-phone-mint>{PHONE_MINT_DRAFT}</p>:<>
   <p className="text-sm">Use a phone join key from the dedicated zeroOS-only network. Its actual expiry comes from the key’s settings. These fields do not verify its network restrictions.</p>
   {'serverId' in phone.setup.custody&&<div className="text-sm"><p>Required phone tag:</p><code className="block break-all select-all">{'tag:zeroos-phone-'+phone.setup.custody.serverId}</code><CopyText text={'tag:zeroos-phone-'+phone.setup.custody.serverId} label="Copy phone tag" buttonClass="ua-btn sm"/></div>}
   <label className="block text-sm">Phone join key<Input className="ua-field" type="password" value={phone.key} onChange={e=>c.phoneDraft('key',e.target.value)} autoComplete="new-password" spellCheck={false} maxLength={128}/></label>
   <label className="block text-sm">Key expiry (your local time)<Input className="ua-field" type="datetime-local" value={phone.keyUntil} onChange={e=>c.phoneDraft('keyUntil',e.target.value)} autoComplete="off"/></label></>}
   <button type="submit" className="ua-btn primary" disabled={!c.canMakePhone()}>Create iPhone invitation</button>
  </form>:<div className="mt-4 space-y-3">
   <p className="ua-row wrap"><span className="ua-timer" data-ua-phone-timer>{mmss(left)}</span> left to open the invitation</p>
   {left>0&&<PhoneInvitationQr text={phone.invitation.text} passphrase={phone.invitation.passphrase}/>}
   <label className="block text-sm">Invitation package<textarea className="mt-2 min-h-32 w-full rounded-md border border-border bg-surface p-3 text-sm break-all" readOnly value={phone.invitation.text} aria-label="Invitation package" spellCheck={false}/></label>
   <div className="[&_.zero-copy-text]:flex [&_.zero-copy-text]:flex-wrap [&_.zero-copy-text]:items-center [&_.zero-copy-text]:gap-2"><CopyText key={phone.invitation.id+'-package'} text={phone.invitation.text} label="Copy invitation" buttonClass="ua-btn"/></div>
   <label className="block text-sm">Invitation passphrase<Input className="ua-field select-all" readOnly value={phone.invitation.passphrase} aria-label="Invitation passphrase" spellCheck={false}/></label>
   <div className="[&_.zero-copy-text]:flex [&_.zero-copy-text]:flex-wrap [&_.zero-copy-text]:items-center [&_.zero-copy-text]:gap-2"><CopyText key={phone.invitation.id+'-passphrase'} text={phone.invitation.passphrase} label="Copy passphrase" buttonClass="ua-btn"/></div>
   <p className="ua-subtle">Scan the QR in the iPhone app, or paste the invitation and enter its passphrase. These are shown only now and cannot be recovered after Done or leaving this page.</p>
  </div>}
  <div className="ua-actions"><button type="button" className="ua-btn" onClick={()=>c.clearPhone()}>{phone.phase==='prepared'?'Done':phone.phase==='waiting'?'Stop waiting':'Cancel'}</button></div>
 </section>;
}

function InviteAccountDetails({person}:{person?:BoardPerson}){
 if(!person?.inviteDetailsKnown)return <p>Account details unavailable.</p>;
 const permissions=FEATURES.filter(([key])=>person.features[key]).map(([,label])=>label);
 if(person.canInvite)permissions.push('Can invite people');
 if(person.canPower)permissions.push('Remote power permission');
 const count=person.approvedCredentials;
 return <><p>Account role: {person.super?'Super':'User'}</p>
  <p>Active accounts include Chat and Projects. Library and Memory require Personal tools in Network.</p>
  {permissions.length>0&&<p>Assigned permissions: {permissions.join(' · ')}</p>}
  {person.features.imagine&&<p>Imagine requires Personal tools and an available image model.</p>}
  <p>{count||'No'} approved device{count!==1?'s':''}</p></>;
}
/** A review row requires a pending registered credential. Opening the link alone is unobservable. */
export const inviteStateLabel=(i:Pick<OpenInvite,'state'>)=>i.state==='spent'?'Device setup complete · awaiting approval in Requests':'Device setup available';
/** X review L-2: the device dialog shows only the OWNER-FIX-LIST:20 (t583u) fields, plus the person for context. */
/** RB3 (A 22:17, Helper2 patch 0020): no device address anywhere, this Mac included. */
export const DEVICE_ROWS=['Person','Device','Kind','App','Status','Last seen'] as const;
export function activityBadge(result:ActivityEntry['result']){if(result==='confirmed')return null;const {tone,label}=activityPresentation(result??'unknown');return <> <span className={tone==='default'?'ua-badge':`ua-badge ${tone}`} data-ua-result={result??'unknown'}>{label}</span></>;}
export function activityTab(s:BoardState){
 return <>{s.activityError?<p className="ua-inline fail" role="alert">{icon(Lock)}<span>{s.activityError}</span></p>:null}
  <section className="ua-panel">{s.activity===null?<div className="ua-empty">Loading activity…</div>:s.activity.length?s.activity.map(a=><div className="ua-act" key={a.id}><span className="t">{a.at}</span><div className="ua-tile">{icon(Shield)}</div><div><strong>{a.title}</strong>{activityBadge(a.result)}<p>{a.detail}</p></div></div>)
   :<div className="ua-empty">No access changes yet.</div>}</section>
  <p className="ua-foot">Shows who changed access and when. Never anyone’s chats, files or health data.</p>
  {s.data?.badResponseVersion&&!s.error?<section className="ua-panel" aria-label="Bad response reports">
   <h3>Bad response reports</h3>
   {s.reportsError?<p role="alert">{s.reportsError}</p>:s.reports===undefined?<p role="status">Loading reports…</p>
    :s.reports.length?<ul>{s.reports.map(r=><li key={r.reportId}>{r.kind==='image'?'Image':'Chat reply'} · {r.reporter} · {when(Date.parse(r.at))}</li>)}</ul>
    :<p>No reports yet.</p>}
  </section>:null}</>;}

export function dialogBody(s:BoardState,c:C):ReactNode{const d=s.dialog;if(!d)return null;
 const T=DialogPrimitive.Title,D=DialogPrimitive.Description;
 if(d.kind==='touch')return <div className="ua-dlg" data-ua-dialog="touch"><p className="ua-kicker">Confirm on this Mac</p><T asChild><h2>{d.title}</h2></T><div className="ua-touch">{icon(Fingerprint)}</div>
  <D asChild><p className="center">{d.text}</p></D><p className="center ua-subtle">Use Touch ID, your Apple Watch or your Mac password.</p>
  <p className="center ua-subtle" role="status">Waiting for this Mac…</p><div className="acts"><button type="button" className="ua-btn" onClick={()=>c.close()}>Hide</button></div></div>;
 if(d.kind==='confirm'){const k=d.confirm;return <div className="ua-dlg" data-ua-dialog="confirm"><T asChild><h2>{k.title}</h2></T><D asChild><p>{k.text}</p></D>
  <div className="acts"><button type="button" className="ua-btn" onClick={()=>c.close()}>Cancel</button><button type="button" className={`ua-btn ${k.tone}`} onClick={()=>void c.confirm()} disabled={s.busy}>{k.label}</button></div></div>;}
 if(d.kind==='review'){const r=s.data?.requests.find(x=>x.id===d.requestId);if(!r)return null;const left=timeLeft(r.expiresAt,s.data!,s.clock),rp=c.person(r.personId),again=!!rp&&hasDevice(rp);
  return <div className="ua-dlg" data-ua-dialog="review"><p className="ua-kicker">{again?'New device':'Request to join'}</p><T asChild><h2>{again?`Approve a new device for ${r.name}?`:`Approve ${r.name}?`}</h2></T><D asChild><p>Ask {first(r.name)} to read the code on their screen. Approve only if it matches this:</p></D>
   <span className="ua-phrase" data-ua-code>{readCode(r)}</span>
   <p className="ua-row">{icon(Smartphone)}<span>{r.device?r.device.name:'Device'} · <span className="ua-timer" data-ua-timer>{mmss(left)}</span> left</span></p>
   <label className="ua-check"><input type="checkbox" checked={d.matched} onChange={e=>c.match(e.target.checked)}/>The code on their screen matches</label>
   <div className="acts"><button type="button" className="ua-btn danger" onClick={()=>void c.decline()} disabled={s.busy}>Decline</button><button type="button" className="ua-btn primary" onClick={()=>void c.approve()} disabled={!d.matched||s.busy||left<=0}>{again?'Approve device':'Approve'}</button></div>
   <p className="ua-subtle">Approving lets this device sign in as {first(r.name)}. Nothing else changes.</p>
   {rp&&needsFreshApprove(rp)?<p className="ua-subtle" data-ua-fresh-approve>{freshApproveText(rp)} Use Touch ID, your Apple Watch or your Mac password.</p>:null}</div>;}
 if(d.kind==='invite')return <form className="ua-dlg" data-ua-dialog="invite" onSubmit={e=>{e.preventDefault();void c.makeInvite();}}><T asChild><h2>Invite someone</h2></T><D asChild><p>They get their own private space. Nothing opens until you approve them.</p></D>
  <label className="ua-field-label">Their name<input className="ua-field" value={d.name} onChange={e=>c.inviteName(e.target.value)} maxLength={40} placeholder="e.g. Casey" autoComplete="off" autoFocus/></label>
  <div className="acts"><button type="button" className="ua-btn" onClick={()=>c.close()}>Cancel</button><button type="submit" className="ua-btn primary" disabled={!d.name.trim()||s.busy}>Create invite</button></div>
  <p className="ua-subtle">They start as an ordinary person with Chat and Projects.</p></form>;
 const p=c.person(d.personId),dev=p?.devices.find(x=>x.id===d.deviceId);if(!p||!dev)return null;
 const shown=devicePresentation(dev);const rows:[string,string][]=[['Person',p.name],['Device',deviceLabel(p.devices,dev)],...(shown.savedName!==null?[['Saved name',shown.savedName] as [string,string]]:[]),['Kind',dev.kind==='unknown'?'Not known':dev.kind[0].toUpperCase()+dev.kind.slice(1)],['App',dev.client||'Not known'],['Status',dev.online?'Online now':'Offline'],['Last seen',when(dev.lastSeenAt)||'Not known']];
 return <div className="ua-dlg" data-ua-dialog="device"><p className="ua-kicker">Device</p><T asChild><h2>{deviceLabel(p.devices,dev)}</h2></T><D asChild><p>{first(p.name)}’s device. It signs in to their account.</p></D>
  <dl className="ua-dl">{rows.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
  <p className="ua-subtle">{c.canRemoveDevice()?<>To stop this device, use Remove device on {first(p.name)}’s page.</>:<>To stop this device now, block {first(p.name)} or use Sign out everywhere.</>}</p>
  <div className="acts"><button type="button" className="ua-btn" onClick={()=>c.close()}>Close</button></div></div>;}

export function boardView(s:BoardState,c:C,phoneAction?:ReactNode){
 const body=s.tab==='people'?peopleTab(s,c):s.tab==='requests'?requestsTab(s,c):s.tab==='invites'?invitesTab(s,c):activityTab(s);
 return <div className="ua-board" data-ua-board="" data-users-access="">
  {head(s,c,phoneAction)}
  <div role="tabpanel" id={`ua-panel-${s.tab}`} aria-labelledby={`ua-tab-${s.tab}`}>{body}</div>
  <DialogPrimitive.Root open={!!s.dialog} onOpenChange={o=>{if(!o)c.close();}}><DialogPrimitive.Portal>
   <DialogPrimitive.Overlay className="ua-overlay" data-users-access=""/>
   <DialogPrimitive.Content className="ua-dialog" data-users-access="">{dialogBody(s,c)}</DialogPrimitive.Content>
  </DialogPrimitive.Portal></DialogPrimitive.Root>
 </div>;}

export function UsersAccessBoard({client=usersAccessClient,controller}:{client?:UsersAccessClient;controller?:C}){
 const [c]=useState(()=>controller??new UsersAccessBoardController(client));
 const s=useSyncExternalStore(c.subscribe,c.snapshot,c.snapshot);
 useEffect(()=>{const hide=()=>{if(document.hidden)c.clearPhone();};document.addEventListener('visibilitychange',hide);const stop=studioAccess.subscribe(()=>c.refreshPhoneAuthority());c.refreshPhoneAuthority();void c.load();const tick=setInterval(()=>c.tick(),1000);const poll=setInterval(()=>{if(!c.state.dialog&&!c.state.busy)void c.load();},5000);return()=>{document.removeEventListener('visibilitychange',hide);stop();clearInterval(tick);clearInterval(poll);c.clearPhone();c.clearReports();};},[c]);
 return boardView(s,c,<NewPhoneInvitation/>);
}
