import {parseManagedDirectory,parseManagedOutcome,type ManagedOutcome,type PersonalUsersAccessApi} from '../../../shared/contracts/personalManagement';
import {PersonalRequestError} from '../../../client/personalClient';
/** X review item 6 (A 21:40): a phone device row carries Helper2's opaque `handle` (M-1, `dh_…`), never a credential id.
 *  Handles are per session and void after a restart: they are re-read with every list and never stored or shown. */
/** Helper2 `PhoneDevice` exactly: `{handle, name, kind, client, online, lastSeenAt}`; no address (A 22:17), no credential id. */
export type PhoneDeviceKind='phone'|'tablet'|'laptop'|'desktop'|'unknown';
export type PhoneDevice={handle:string;name:string;kind:PhoneDeviceKind;client:string;online:boolean;lastSeenAt:number|null};
/** Devices per registered person (Helper2 `SuperDevicesView.people[]`, which never includes the Mac's own devices). */
export type PhonePeopleDevices=Record<string,PhoneDevice[]>;
/** `null`: the list could not be read (nothing is shown). `{}` or empty lists: read fine, nothing there (a plain empty state). */
export type PhoneUsersAccessApi=PersonalUsersAccessApi&{devices?():Promise<PhonePeopleDevices|null>;removeDevice?(body:Record<string,unknown>):Promise<ManagedOutcome>;
 /** Present only on an adapter that supports signed device removal by handle. */
 removeDeviceWired?:boolean};
const isObj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const str=(v:unknown)=>typeof v==='string'?v:'';
const KINDS:readonly PhoneDeviceKind[]=['phone','tablet','laptop','desktop','unknown'];
/** The phone's empty state when a person has no devices. */
export const PHONE_NO_DEVICES='No devices yet';
/** Helper2 SuperDevicesView `{version:1,serverNow,onlineWindowSeconds,people:[{id,lastSeenAt,devices:PhoneDevice[]}],pending}`.
 *  Rows without a well-formed handle are dropped; anything else malformed refuses the whole view. RB3 A3 (Rulings 4, 16):
 *  there is no Owner-phone path, so any other shape (an `OwnDevicesView` included) is not a people list and is refused. */
export function parseSuperDevices(v:unknown):PhonePeopleDevices{
 if(!isObj(v)||v.version!==1||!Array.isArray(v.people))throw Error('devices');
 const out:PhonePeopleDevices={};
 for(const p of v.people){if(!isObj(p)||typeof p.id!=='string'||!Array.isArray(p.devices))throw Error('devices');
  out[p.id]=p.devices.filter(isObj).filter(d=>typeof d.handle==='string'&&/^dh_[A-Za-z0-9_-]{32}$/.test(d.handle)&&typeof d.name==='string')
   .map(d=>({handle:d.handle as string,name:(d.name as string).slice(0,80),kind:KINDS.includes(d.kind as PhoneDeviceKind)?d.kind as PhoneDeviceKind:'unknown',client:str(d.client),online:d.online===true,lastSeenAt:typeof d.lastSeenAt==='number'&&Number.isFinite(d.lastSeenAt)?d.lastSeenAt:null}));}
 return out;
}
/** The signed action names the caller-scoped device handle displayed in this session. */
export function phoneRevokeDeviceBody(grantRevision:number,row:{id:string;accountRevision:number;remoteRevision:number},handle:string){
 return {version:1,action:'revoke-device',grantRevision,targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,handle};
}
/** Same signed Personal transport; no host Admin proxy or browser role authority. */
export function createPersonalUsersAccessApi(client:{read(path:string):Promise<unknown>;write(path:string,body:unknown):Promise<unknown>}):PhoneUsersAccessApi{
 const act:PersonalUsersAccessApi['act']=async(body)=>{const value=await client.write('/users/actions',body);try{return parseManagedOutcome(value);}catch{throw new PersonalRequestError('malformed','Change was not confirmed. Refresh before trying again.');}};
 return {
 async load(cursor){const value=await client.read(cursor?'/users?cursor='+encodeURIComponent(cursor):'/users');try{return parseManagedDirectory(value);}catch{throw new PersonalRequestError('malformed','Users status could not be confirmed. Retry connection.');}},
 act,
 /** Helper2 GET /users/devices (api-contract.md). Not reachable or malformed: `null`, no device list is shown, nothing else changes. */
 async devices(){try{return parseSuperDevices(await client.read('/users/devices'));}catch{return null;}},
 removeDevice:act,
 removeDeviceWired:true,
};}
