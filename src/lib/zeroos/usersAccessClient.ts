import type {BadResponseView,PromptFilterView} from '../../../shared/contracts/promptFilterFeedback';
import {p3HostApi,type P3HostApi} from './p3HostApi';
import type {P3SetupView} from '../../../shared/contracts/p3Setup';
import type {P3PhoneInvitationResult} from '../../../shared/contracts/p3PhoneInvitation';
import {isRegisteredPrincipal} from '../../../shared/contracts/registeredPrincipals';
import {isPersonalTool,type PersonalTool} from '../../../shared/contracts/personalManagement';
/** Mac Users & Access client. Older host responses may omit optional device and invitation details. */
import {invitationShareLink} from '../../../shared/contracts/personalEnrollment';
import {isPersonalStorageLimitMb,type PersonalStorageLimitMb} from '../../../shared/contracts/personalStorage';
import type {HostUsersAccessView} from '../../../shared/contracts/hostUsersAccess';
import type {ManagedPerson} from '../../../shared/contracts/personalManagement';
import {HostUsersAccessError,hostUsersAccessApi} from './hostUsersAccessApi';
import {productionUsersAccessAdapter,type UsersAccessAdapter} from './usersAccessApi';

export type FeatureKey='chat'|'projects'|'library'|'memory'|'imagine'|'biovault';
export const FEATURE_KEYS:readonly FeatureKey[]=['chat','projects','library','memory','imagine','biovault'];
/** 69169 C2: matrix default on invite matches the server baseline (shared personalManagement DEFAULT_FEATURES): Chat,
 *  Projects, Library, Memory and Imagine on, BioVault off. Display only: an explicit `false` from the host (for example
 *  `imagine:false`) is always kept, and the server alone grants access. */
export const DEFAULT_FEATURES:Readonly<Record<FeatureKey,boolean>>=Object.freeze({chat:true,projects:true,library:true,memory:true,imagine:true,biovault:false});
export type DeviceKind='phone'|'tablet'|'laptop'|'desktop'|'unknown';
/** Helper2 `PersonDevice` (api-contract.md, A 22:17 / patch 0020): no network address on any device view, this Mac included. */
export type PersonDevice={id:string;name:string;kind:DeviceKind;client:string;online:boolean;lastSeenAt:number|null;signedInAt:number|null};
export type BoardPerson={id:string;name:string;accountRevision:number;remoteRevision:number;status:string;signedIn:boolean;
 /** True when the host supplied the account details displayed alongside an invite. */
 inviteDetailsKnown?:boolean; needsReview?:PersonalTool[]; storageLimitMb?:PersonalStorageLimitMb; promptFilter?:PromptFilterView;
 super:boolean;superChangedAt:number|null;canPower:boolean;features:Record<FeatureKey,boolean>;approvedCredentials:number;devices:PersonDevice[];lastSeenAt:number|null;
 /** Owner ruling 6 (CONTRACT-canInvite-v2 (c)): the row's boolean `canInvite`; missing or not exactly true = false; never true without Super. */
 canInvite:boolean;
 /** The row's `rolesRevision` (compare-and-swap for set-invite), sent back unchanged; missing = -1 (the server then refuses with its 409). */
 rolesRevision:number};
export type BoardRequest={id:string;personId:string;name:string;readBack:string;expiresAt:number;device:{name:string;kind:DeviceKind;client:string}|null};
export type OpenInvite={id:string;name:string|null;targetId:string|null;createdAt:number;openBy:number;state:'prepared'|'spent'};
export type BoardData={serverNow:number;fetchedAt:number;reviewMs:number;origin:string;people:BoardPerson[];requests:BoardRequest[];invites:OpenInvite[];inviteLimit:number;
 /** MOCK(rb3): Restart / Safety Shutdown from a phone sit behind REMOTE_POWER_ROUTES (Helper1, off by default). */
 remotePower:'enabled'|'disabled';
 ownerPromptFilter?:PromptFilterView;badResponseVersion?:1;
 /** Set when an L4 list (invites/devices) answered with a real refusal (not the "not live yet" 404). */
 extrasNote?:string};
export type ActivityEntry={id:string;at:string;title:string;detail:string;result?:'confirmed'|'failed'|'unknown'|'refused'};
/** X review M-2: keep the server outcome. Anything outside the four known results is shown as 'unknown', never as done. */
export const activityResult=(r:unknown):NonNullable<ActivityEntry['result']>=>r==='confirmed'||r==='failed'||r==='refused'?r:'unknown';
export type NewInvite={id:string;personId:string|null;name:string;code:string|null;link:string;expiresAt:number};
/** Power commands can be switched off on the server (Helper1): 'disabled' is shown plainly, never as success. */
export type PowerResult='confirmed'|'disabled';
export const INVITE_OPEN_MS=5*60*1000;
export const INVITE_LIMIT=32;
export const NOT_DONE='Not done. Nothing changed. Refresh and try again.';
export const DELETE_USER_UNKNOWN='Deletion could not be confirmed. Refresh Users & Access before trying again.';
export const canDeletePerson=(p:BoardPerson)=>isRegisteredPrincipal(p.id)&&['approved','blocked','declined'].includes(p.status)
 &&Number.isSafeInteger(p.accountRevision)&&p.accountRevision>=0&&Number.isSafeInteger(p.remoteRevision)&&p.remoteRevision>=0;
/** A client without the Mac device inventory cannot verify a removal. */
export const REMOVE_DEVICE_NOT_YET='Not done. Removing one device is not switched on on this Mac yet, so nothing changed. To sign it out now, block them or use Sign out everywhere.';
/** 69169 C4 (FIX-LIST E): old test records can carry a saved name such as "Native phone test" on a desktop sign-in.
 *  Presentation only: when the saved name points at another kind than the entry reports, the entry leads with its own
 *  kind and app and keeps the saved name as a second line. Ownership, names and records are never rewritten. */
export const KIND_WORDS:Readonly<Record<DeviceKind,string>>=Object.freeze({phone:'Phone',tablet:'Tablet',laptop:'Laptop',desktop:'Desktop',unknown:'Other'});
const NAME_HINTS:readonly [Exclude<DeviceKind,'unknown'>,RegExp][]=[['phone',/\b(phone|iphone|android|mobile)\b/i],['tablet',/\b(tablet|ipad)\b/i],['laptop',/\b(laptop|macbook|notebook)\b/i],['desktop',/\b(desktop|pc|windows|imac)\b/i]];
export function devicePresentation(device:Pick<PersonDevice,'name'|'kind'|'client'>):{label:string;savedName:string|null}{
 const hinted=NAME_HINTS.filter(([,re])=>re.test(device.name)).map(([kind])=>kind);
 if(device.kind==='unknown'||!hinted.length||hinted.includes(device.kind as Exclude<DeviceKind,'unknown'>))return {label:device.name,savedName:null};
 return {label:KIND_WORDS[device.kind]+(device.client?` · ${device.client}`:''),savedName:device.name};
}
/** Distinguish equally presented sign-ins in the row and its confirmation without showing raw credential IDs. */
export function deviceLabel(devices:PersonDevice[],device:PersonDevice){
 const label=devicePresentation(device).label,matches=devices.filter(d=>devicePresentation(d).label===label);
 return matches.length>1?`${label} (${matches.findIndex(d=>d.id===device.id)+1} of ${matches.length})`:label;
}
/** The person already has an approved passkey, so a new request from them is another device, not a new person. */
export const hasDevice=(p:Pick<BoardPerson,'status'|'approvedCredentials'|'devices'>)=>p.status==='approved'&&(p.approvedCredentials>=1||p.devices.length>0);

const isObj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const num=(v:unknown):number|null=>typeof v==='number'&&Number.isFinite(v)?v:null;
const KINDS:readonly DeviceKind[]=['phone','tablet','laptop','desktop','unknown'];
function parseDevice(v:unknown):PersonDevice|null{
 if(!isObj(v)||typeof v.id!=='string'||typeof v.name!=='string')return null;
 return {id:v.id,name:v.name,kind:KINDS.includes(v.kind as DeviceKind)?v.kind as DeviceKind:'unknown',client:typeof v.client==='string'?v.client:'',
  online:v.online===true,lastSeenAt:num(v.lastSeenAt),signedInAt:num(v.signedInAt)};
}
function promptFilterField(value:unknown):PromptFilterView|undefined{
 if(!isObj(value)||typeof value.on!=='boolean'||!Number.isSafeInteger(value.revision)||
   !Number.isSafeInteger(value.accountRevision)||(value.revision as number)<0||(value.accountRevision as number)<0)return undefined;
 return {on:value.on,revision:value.revision as number,accountRevision:value.accountRevision as number};
}
/** Fill omitted optional fields on older host responses. */
export function toBoardPerson(row:ManagedPerson):BoardPerson{
 const x=row as ManagedPerson&Record<string,unknown>,f:Record<string,unknown>=isObj(x.features)?x.features:{};
 const features=Object.fromEntries(FEATURE_KEYS.map(k=>[k,typeof f[k]==='boolean'?f[k] as boolean:DEFAULT_FEATURES[k]])) as Record<FeatureKey,boolean>;
 const isSuper=x.super===true,promptFilter=promptFilterField(x.promptFilter);
 return {id:row.id,name:row.name,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,status:row.status,signedIn:row.signedIn,
  super:isSuper,superChangedAt:num(x.superChangedAt),canPower:isSuper&&x.canPower===true,canInvite:isSuper&&x.canInvite===true,rolesRevision:num(x.rolesRevision)??-1,features,
  ...(Array.isArray(x.needsReview)?{needsReview:x.needsReview.filter(isPersonalTool)}:{}),
  ...(promptFilter?{promptFilter}:{}),
  inviteDetailsKnown:typeof x.super==='boolean'&&typeof x.canInvite==='boolean'&&typeof x.canPower==='boolean'&&
   typeof x.approvedCredentials==='number'&&Number.isSafeInteger(x.approvedCredentials)&&x.approvedCredentials>=0&&FEATURE_KEYS.every(k=>typeof f[k]==='boolean'),
  ...(isPersonalStorageLimitMb(x.storageLimitMb)?{storageLimitMb:x.storageLimitMb}:{}),
  approvedCredentials:num(x.approvedCredentials)??(row.status==='approved'?1:0),
  devices:Array.isArray(x.devices)?x.devices.map(parseDevice).filter((d):d is PersonDevice=>!!d):[],lastSeenAt:num(x.lastSeenAt)};
}
/** C1: the Super switch is live only for an approved, unblocked person with at least one approved credential. */
export const superEligible=(p:BoardPerson)=>p.status==='approved'&&p.approvedCredentials>=1;
export const isBlocked=(p:BoardPerson)=>p.status==='blocked';
/** People tab lists everyone who joined or was refused access; pure invite/request rows live in Invites/Requests. */
export const LISTED_STATUSES=['approved','blocked','held','declined','retired'] as const;

export function normalizeView(v:HostUsersAccessView,fetchedAt:number):BoardData{
 const now=v.serverNow;
 const people=v.people.map(toBoardPerson),ownerPromptFilter=promptFilterField(v.owner.promptFilter);
 const requests:BoardRequest[]=v.people.flatMap(row=>row.pending.filter(p=>p.status==='pending'&&p.expiresAt>now).map(p=>{
  const d=(p as typeof p&{device?:unknown}).device;
  return {id:p.id,personId:row.id,name:row.name,readBack:p.readBack,expiresAt:p.expiresAt,
   device:isObj(d)&&typeof d.name==='string'?{name:d.name,kind:KINDS.includes(d.kind as DeviceKind)?d.kind as DeviceKind:'unknown',client:typeof d.client==='string'?d.client:''}:null};
 }));
 const invites:OpenInvite[]=v.people.flatMap(row=>row.invitations.filter(i=>i.status==='prepared'&&i.expiresAt>now).map(i=>({id:i.id,name:row.name,targetId:row.id,createdAt:i.expiresAt-INVITE_OPEN_MS,openBy:i.expiresAt,state:'prepared' as const})));
 const x=v as HostUsersAccessView&{limit?:unknown;remotePowerRoutes?:unknown};
 return {serverNow:now,fetchedAt,reviewMs:v.reviewMs,origin:v.origin,people,...(v.badResponseVersion===1?{badResponseVersion:1 as const}:{}),...(ownerPromptFilter?{ownerPromptFilter}:{}),requests,invites,inviteLimit:num(x.limit)??INVITE_LIMIT /* Helper2 difference 2: the field is `limit` */,remotePower:x.remotePowerRoutes===true?'enabled':'disabled'};
}
/** Server-corrected time left: never trusts the browser clock alone. */
export const timeLeft=(until:number,data:Pick<BoardData,'serverNow'|'fetchedAt'>,clock=Date.now())=>until-(data.serverNow+(clock-data.fetchedAt));
export function mmss(ms:number){if(ms<=0)return '0:00';const s=Math.ceil(ms/1000);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}

/** Helper2 L4 (api-contract.md "Helper2", shared/contracts/helper2Rb3.ts on helper2-rb3; mirrored here, not imported,
 *  because that file is not on 4cba950). Separate GETs, shared envelope {ok:true,data} / {ok:false,code,error:{message}}. */
export const HELPER2_INVITES_PATH='/identity/users-access/invites';
export const HELPER2_DEVICES_PATH='/identity/users-access/devices';
export type Helper2OpenInvite={id:string;kind:'person'|'super';targetId:string;name:string;phase:'open'|'review';state:'prepared'|'spent';createdAt:number;openBy:number;reviewBy:number|null;expiresAt:number};
export type Helper2OpenInviteList={version:1;serverNow:number;limit:number;count:number;truncated:boolean;invites:Helper2OpenInvite[]};
export type Helper2DevicesView={version:1;serverNow:number;onlineWindowSeconds:number;owner?:{lastSeenAt:number|null;devices:unknown[]};people:{id:string;lastSeenAt:number|null;devices:unknown[]}[];pending:{targetId:string;credentialId:string;device:{name:string;kind:DeviceKind;client:string}}[]};
/** Thrown for the shared refusal envelope. A 404 means "route not live yet" (MOCK fallback), anything else is a real error. */
export class Helper2Error extends Error{constructor(message:string,readonly status:number,readonly code:string|null){super(message);}}
export function createHelper2Reads(base:string,request:typeof fetch=(...a)=>fetch(...a)){
 async function get<T>(path:string,signal?:AbortSignal):Promise<T>{
  const r=await request(base+path,{credentials:'include',cache:'no-store',signal});
  let e:{ok?:boolean;data?:unknown;code?:unknown;error?:{message?:unknown}}|null=null;try{e=await r.json();}catch{/* below */}
  if(!r.ok||e?.ok!==true||!isObj(e.data))throw new Helper2Error(typeof e?.error?.message==='string'?e.error.message:NOT_DONE,r.status,typeof e?.code==='string'?e.code:null);
  return e.data as T;
 }
 return {invites:(s?:AbortSignal)=>get<Helper2OpenInviteList>(HELPER2_INVITES_PATH,s),devices:(s?:AbortSignal)=>get<Helper2DevicesView>(HELPER2_DEVICES_PATH,s)};
}
export type Helper2Reads=ReturnType<typeof createHelper2Reads>;
/** An older host may omit an optional endpoint. Report other refusals beside the base view. */
async function optional<T>(read:(()=>Promise<T>)|undefined):Promise<{data:T|null;failed:string|null}>{
 if(!read)return {data:null,failed:null};
 try{return {data:await read(),failed:null};}catch(e){return {data:null,failed:e instanceof Helper2Error&&e.status===404?null:(e instanceof Error?e.message:NOT_DONE)};}
}
/** Join the L4 lists into the board: invites replace the derived list (`limit`, person invites only: t612u drops the
 *  Mac admin's own-device invite from this page); devices join people by id and requests by credentialId. */
export function applyHelper2(d:BoardData,inv:Helper2OpenInviteList|null,dev:Helper2DevicesView|null):BoardData{
 let out=d;
 if(inv&&Array.isArray(inv.invites)){
  const names=new Map(d.people.map(p=>[p.id,p.name]));
  // These independent reads can straddle cancellation. Neither list may revive a prepared invite absent from the other.
  const current=inv.invites.filter(i=>i.kind==='person'&&(i.state==='spent'||i.state==='prepared'&&i.phase==='open'&&
   d.invites.some(base=>base.id===i.id&&base.targetId===i.targetId&&base.openBy===i.openBy)));
  out={...out,inviteLimit:num(inv.limit)??out.inviteLimit,invites:current.map(i=>({id:i.id,name:i.name||names.get(i.targetId)||null,targetId:i.targetId,createdAt:i.createdAt,openBy:i.phase==='open'?i.openBy:i.expiresAt,state:i.state==='spent'?'spent' as const:'prepared' as const}))};
 }
 if(dev&&Array.isArray(dev.people)){
  const byId=new Map(dev.people.map(p=>[p.id,p]));
  const pend=new Map((dev.pending??[]).map(p=>[p.credentialId,p.device]));
  out={...out,people:out.people.map(p=>{const x=byId.get(p.id);return x?{...p,lastSeenAt:num(x.lastSeenAt),devices:(Array.isArray(x.devices)?x.devices:[]).map(parseDevice).filter((v):v is PersonDevice=>!!v)}:p;}),
   requests:out.requests.map(r=>{const v=pend.get(r.id);return v&&typeof v.name==='string'?{...r,device:{name:v.name,kind:KINDS.includes(v.kind as DeviceKind)?v.kind as DeviceKind:'unknown',client:typeof v.client==='string'?v.client:''}}:r;})};
 }
 return out;
}

type Host=Pick<typeof hostUsersAccessApi,'view'|'act'>&Partial<Pick<typeof hostUsersAccessApi,'badResponses'>>;
const rev=(p:{id:string;accountRevision:number;remoteRevision:number})=>({targetId:p.id,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision});
/** Role and feature switches (server/identity.ts:1531 set-feature, :1568 set-super/set-power) also compare the person's rolesRevision. */
const roleRev=(p:BoardPerson)=>({...rev(p),rolesRevision:p.rolesRevision});
export interface UsersAccessClient{
 load(signal?:AbortSignal):Promise<BoardData>;
 invite(name:string,origin:string):Promise<NewInvite>;
 /** Add device: a new invite for an existing person (host contract: invite {targetId, accountRevision, remoteRevision}). */
 addDevice(p:BoardPerson,origin:string):Promise<NewInvite>;
 /** Separate supplied-key iPhone path; existing browser invitations keep their own format. */
 phoneSetup?(signal:AbortSignal):Promise<P3SetupView>;
 addIPhone?(p:BoardPerson,view:P3SetupView,authKey:string,keyUntil:number,signal:AbortSignal):Promise<P3PhoneInvitationResult>;
 /** Revoke one reviewed passkey and verify the remaining inventory on its account. */
 removeDevice(p:BoardPerson,deviceId:string):Promise<void>;
 /** Requires the Mac-only device inventory for authoritative readback. */
 readonly removeDeviceWired:boolean;
 cancelInvite(invite:OpenInvite,people:BoardPerson[]):Promise<void>;
 approve(request:BoardRequest,person:BoardPerson):Promise<void>;
 decline(request:BoardRequest,person:BoardPerson):Promise<void>;
 block(p:BoardPerson):Promise<void>;
 unblock(p:BoardPerson):Promise<void>;
 /** Mac-only, permanently removes this person's stored data after fresh native confirmation. */
 deleteUser?(p:BoardPerson):Promise<void>;
 /** SUPER-TOGGLE-CONTRACT.md: exactly five keys; ON is confirmed on this Mac by the server (fresh native auth). */
 setSuper(p:BoardPerson,on:boolean):Promise<void>;
 setPower(p:BoardPerson,on:boolean):Promise<PowerResult>;
 setFeature(p:BoardPerson,feature:FeatureKey,on:boolean):Promise<void>;
 setPromptFilter?(account:string,current:PromptFilterView,on:boolean):Promise<void>;
 listBadResponses?(signal?:AbortSignal):Promise<BadResponseView[]>;
 setStorageLimit?(p:BoardPerson,limit:PersonalStorageLimitMb):Promise<void>;
 /** Owner ruling 6 / CONTRACT-canInvite-v2 (b): exactly six keys from the people row. ON is confirmed on this Mac by the server (fresh auth). */
 setInvite(p:BoardPerson,on:boolean):Promise<void>;
 disconnectAll():Promise<void>;
 listActivity(signal?:AbortSignal):Promise<ActivityEntry[]>;
}
export function createUsersAccessClient(host:Host=hostUsersAccessApi,activity:Pick<UsersAccessAdapter,'loadActivity'>=productionUsersAccessAdapter,clock=()=>Date.now(),extra?:Partial<Helper2Reads>,phone?:P3HostApi):UsersAccessClient{
 const done=async(p:Promise<unknown>)=>{await p;};
 // Helper1 Q1: set-super/set-power/set-feature answer 200 {status:'confirmed',targetId} (also for a same-value no-op);
 // every refusal is 409 "Not done. Nothing changed…" (thrown by host.act). An answer for another person is not success.
 // X review L-1: Helper1 always returns targetId for these three, so a missing targetId is not success either.
 const confirmedFor=async(p:Pick<BoardPerson,'id'>,r:Promise<unknown>)=>{const v=await r as {status?:unknown;targetId?:unknown}|null;
  if(!(v?.status==='confirmed'&&v.targetId===p.id))throw new HostUsersAccessError(NOT_DONE);};
 return {
  removeDeviceWired:!!extra?.devices,
  ...(phone?{phoneSetup:(signal:AbortSignal)=>phone.load(signal),addIPhone:(p:BoardPerson,view:P3SetupView,authKey:string,keyUntil:number,signal:AbortSignal)=>{
   if(!isRegisteredPrincipal(p.id)||p.status!=='approved'||view.status!=='ready'||view.custody.state!=='configured')return Promise.resolve<P3PhoneInvitationResult>({status:'not-created'});
   // 205 S8-c: with a saved invite client the Mac makes the phone key itself; authKey/keyUntil are not used.
   if(view.provider?.state==='configured')return phone.mint({targetId:p.id,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision,configurationSha256:view.configurationSha256,recordSha256:view.custody.recordSha256,providerFingerprint:view.provider.fingerprint},signal);
   return phone.invite({targetId:p.id,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision,configurationSha256:view.configurationSha256,recordSha256:view.custody.recordSha256,authKey,keyUntil},signal);
  }}:{}),
  async load(signal){
   const [v,inv,dev]=await Promise.all([host.view(signal),optional(extra?.invites&&(()=>extra.invites!(signal))),optional(extra?.devices&&(()=>extra.devices!(signal)))]);
   const d=applyHelper2(normalizeView(v,clock()),inv.data,dev.data),failed=inv.failed??dev.failed;
   return failed?{...d,extrasNote:failed}:d;
  },
  async invite(name,origin){
   const displayName=name.trim();if(!displayName)throw new HostUsersAccessError('Add their name first.');
   const r=await host.act({action:'invite',displayName});if(!r.invitation)throw new HostUsersAccessError(NOT_DONE);
   return {id:r.invitation.id,personId:r.targetId??null,name:displayName,code:r.invitation.code??null,link:invitationShareLink(r.invitation.secret,origin),expiresAt:r.invitation.expiresAt};
  },
  async addDevice(p,origin){
   const unverified=new HostUsersAccessError('Could not verify a shareable invite for this person. Check Open invites before creating another.');
   let r;
   try{r=await host.act({action:'invite',...rev(p)});}catch(e){if(e instanceof HostUsersAccessError)throw e;throw unverified;}
   const issued=r.invitation;
   if(!issued||(r.targetId!==undefined&&r.targetId!==p.id))throw unverified;
   try{
    // Targeted host invites can omit the target echo. Bind the returned ID to its current account before sharing.
    if(r.targetId===undefined){
     const view=await host.view(),owners=view.people.filter(row=>row.invitations.some(i=>i.id===issued.id));
     if(view.origin!==origin||owners.length!==1||owners[0].id!==p.id||!owners[0].invitations.some(i=>
      i.id===issued.id&&i.status==='prepared'&&i.expiresAt===issued.expiresAt&&i.expiresAt>view.serverNow))throw unverified;
    }
    return {id:issued.id,personId:p.id,name:p.name,code:issued.code??null,link:invitationShareLink(issued.secret,origin),expiresAt:issued.expiresAt};
   }catch{throw unverified;}
  },
  async removeDevice(p,deviceId){
   if(p.status!=='approved'||!p.devices.some(d=>d.id===deviceId))throw new HostUsersAccessError(NOT_DONE);
   if(!extra?.devices)throw new HostUsersAccessError(REMOVE_DEVICE_NOT_YET);
   const unverified=new HostUsersAccessError('Could not verify removal. Refresh the device list and check it before trying again.');
   try{
    const result=await host.act({action:'revoke-device',...rev(p),credentialId:deviceId});
    if(result.status!=='confirmed'||(result.targetId!==undefined&&result.targetId!==p.id))throw unverified;
    // The host can omit targetId from the confirmation. Its active credential inventory proves the exact change.
    const view=await extra.devices(),rows=view.people.filter(row=>row.id===p.id);
    if(view.version!==1||rows.length!==1||!Array.isArray(rows[0].devices))throw unverified;
    const expected=new Set(p.devices.map(d=>d.id));expected.delete(deviceId);
    for(const d of rows[0].devices){if(!isObj(d)||typeof d.id!=='string'||!expected.delete(d.id))throw unverified;}
    if(expected.size)throw unverified;
   }catch{throw unverified;}
  },
  async cancelInvite(invite,people){const p=people.find(x=>x.id===invite.targetId);if(!p)throw new HostUsersAccessError(NOT_DONE);await done(host.act({action:'cancel',...rev(p),invitationId:invite.id}));},
  // X review item 6 / Helper1 M1: for a Super or canPower person the server asks this Mac for a fresh confirmation
  // ("<id>: approve credential", approve-fresh); without it the Mac route answers 409 and the page says Not done.
  async approve(r,p){await done(host.act({action:'approve',...rev(p),credentialId:r.id,readBack:r.readBack}));},
  async decline(r,p){await done(host.act({action:'decline',...rev(p),credentialId:r.id}));},
  async block(p){await done(host.act({action:'block',...rev(p)}));},
  async unblock(p){await done(host.act({action:'unblock',targetId:p.id}));},
  async deleteUser(p){
   if(!canDeletePerson(p))throw new HostUsersAccessError('Review an existing user before deleting.');
   try{
    const r=await host.act({action:'delete-user',...rev(p)});
    if(r.status!=='confirmed'||r.targetId!==p.id)throw new HostUsersAccessError(DELETE_USER_UNKNOWN);
   }catch(e){if(e instanceof HostUsersAccessError)throw e;throw new HostUsersAccessError(DELETE_USER_UNKNOWN);}
  },
  // Helper1 + L1 (api-contract.md 94bf2f02): ON ("<id>: grant super") needs approve-fresh on this Mac — the server refuses
  // a plain session-unlock approve with the 409. OFF ("<id>: revoke super") is covered by the session unlock.
  async setSuper(p,on){await confirmedFor(p,host.act({action:'set-super',...roleRev(p),super:on}));},
  // Same rule for "<id>: grant power" (fresh) / "<id>: revoke power" (session unlock). Exactly 5 keys.
  async setPower(p,on){await confirmedFor(p,host.act({action:'set-power',...roleRev(p),canPower:on}));return 'confirmed';},
  // Helper1: exactly 6 keys; session unlock; no sign-out.
  async setPromptFilter(id,current,on){await confirmedFor({id},host.act({action:'set-prompt-filter',targetId:id,
    accountRevision:current.accountRevision,filterRevision:current.revision,on}));},
  ...(host.badResponses?{listBadResponses:(signal?:AbortSignal)=>host.badResponses!(signal)}:{}),
  async setStorageLimit(p,storageLimitMb){await confirmedFor(p,host.act({action:'set-storage-limit',...roleRev(p),storageLimitMb}));},
  async setFeature(p,feature,on){await confirmedFor(p,host.act({action:'set-feature',...roleRev(p),feature,on}));},
  // CONTRACT-canInvite-v2 (b): ON ("<id>: allow invite") needs approve-fresh on this Mac; OFF ("<id>: disallow invite") is covered
  // by the session unlock. Same host.act helper and confirmedFor check as set-super; every refusal is the server's 409 text.
  async setInvite(p,on){await confirmedFor(p,host.act({action:'set-invite',...roleRev(p),canInvite:on}));},
  async disconnectAll(){await done(host.act({action:'disconnect-all'}));},
  async listActivity(signal){const r=await activity.loadActivity(signal);if(r.status!=='ready')throw new HostUsersAccessError(r.reason);return r.events.map(e=>({id:e.id,at:e.at,title:e.summary,detail:e.actor,result:activityResult(e.result)}));},
 };
}
export const usersAccessClient=createUsersAccessClient(hostUsersAccessApi,productionUsersAccessAdapter,()=>Date.now(),createHelper2Reads('http://127.0.0.1:8787'),p3HostApi);
