/** Narrow source-candidate management contract; labels never establish authority. */
export const MANAGEMENT_ACTIONS=['users.list','users.invite','users.cancel','users.approve','users.decline','users.block','users.revoke-sessions','users.unblock','users.features'] as const;
export type ManagementAction=typeof MANAGEMENT_ACTIONS[number];
/** RB3 L3 (ROLES-ACCESS-MATRIX.md): what a Super person may do from the phone. Never grant Super, never power,
 *  never act on the Mac admin or another Super (enforced on the target in identity.ts). A phone invite only ever creates a
 *  NEW person (displayName form); re-inviting an existing person, and approving another device for someone who already
 *  has an approved one, are Mac admin only (X review H1). `revoke-device` (one device) is authorized as users.revoke-sessions. */
/** RB3 L3 (22:06, X N-2): the phone names one device by Helper2's opaque per-session `handle` (never a credential id); the Mac
 *  body (hostUsersAccess.ts) keeps `credentialId`. The handle must resolve, for the caller's own session, to a device of `targetId`. */
export type PhoneRevokeDevice={version:1;action:'revoke-device';grantRevision:number;targetId:string;accountRevision:number;remoteRevision:number;handle:string};
/** GET /context and GET /context?activity=user `capabilities` (always present on a person's context). rb3-r3: `super` is true
 *  only for an active holder of a stored Super grant. rb3-r4 (Owner ruling 6): `invite` is true only when super && canInvite
 *  (the person's own roles record), the same on all of that person's devices; the Mac admin's phone reads false. */
export type PersonCapabilities={super:boolean;invite:boolean};
export const SUPER_ACTIONS:readonly ManagementAction[]=Object.freeze(['users.list','users.invite','users.approve','users.decline','users.block','users.revoke-sessions','users.unblock','users.features']);
/** Owner 7 November: ordinary content is baseline; Imagine defaults on, BioVault needs an explicit grant. */
export const FEATURE_KEYS=['chat','projects','library','memory','imagine','biovault'] as const;
export type FeatureKey=typeof FEATURE_KEYS[number];
// Only include a tool after its private backend and its matched recovery reader exist.
export const PERSONAL_TOOLS = ['library','memory','biovault','imagine'] as const;
export type PersonalTool = typeof PERSONAL_TOOLS[number];
export function isPersonalTool(value:unknown):value is PersonalTool{
 return typeof value==='string'&&(PERSONAL_TOOLS as readonly string[]).includes(value);
}
export type PersonFeatures=Record<FeatureKey,boolean>;
export const DEFAULT_FEATURES:Readonly<PersonFeatures>=Object.freeze({chat:true,projects:true,library:true,memory:true,imagine:true,biovault:false});
export const BASELINE_FEATURES:readonly FeatureKey[]=['chat','projects','library','memory'];
export const isBaselineFeature=(v:unknown):v is FeatureKey=>BASELINE_FEATURES.includes(v as FeatureKey);
/** Stored legacy baseline switches are retained, but cannot revoke ordinary personal access. */
export function effectivePersonFeatures(stored:PersonFeatures,standing:boolean):PersonFeatures{
 return {...stored,chat:standing,projects:standing,library:standing,memory:standing};
}
export const isFeatureKey=(v:unknown):v is FeatureKey=>typeof v==='string'&&(FEATURE_KEYS as readonly string[]).includes(v);
/** The one route -> feature map shared by the private listener and the host dispatcher. null = no personal feature. */
export function featureForPersonalRoute(target:string):FeatureKey|null{
 const path=target.split('?')[0];
 if(path==='/chat'||path.startsWith('/chat/')||path==='/conversations'||path.startsWith('/conversations/'))return 'chat';
 if(path==='/projects'||path.startsWith('/projects/'))return 'projects';
 return null;
}
/** Ruling 16/19/20 (rb3-r6 B1): the persisted registered-store shape marker. It is version 1, inactive and names no account.
 *  Any other marker, including the earlier one that named the removed account, is refused (ruling 19: fresh start, no migration). */
export type ManagementMarker={version:1;state:'inactive'};
export const MANAGEMENT_MARKER:Readonly<ManagementMarker>=Object.freeze({version:1,state:'inactive'});
export type ManagementContext={version:1;grantRevision:number;actions:ManagementAction[]};
export const MANAGEMENT_POLICY=Object.freeze({status:'CANDIDATE_POLICY',claimMs:5*60_000,challengeMs:120000,reviewMs:15*60_000,codeDigits:8,sourceGuesses:8,browserGuesses:8,totalGuesses:64,guessWindowMs:5*60_000,pageSize:64});
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const count=(v:unknown):v is number=>Number.isSafeInteger(v)&&(v as number)>0;
function actions(v:unknown):v is ManagementAction[]{return Array.isArray(v)&&v.length<=MANAGEMENT_ACTIONS.length&&new Set(v).size===v.length&&v.every(a=>MANAGEMENT_ACTIONS.includes(a));}
export function parseManagementMarker(v:unknown):ManagementMarker{
 if(exact(v,['version','state'])&&v.version===1&&v.state==='inactive')return {version:1,state:'inactive'};
 throw Error('management');
}
export function parseManagementContext(v:unknown):ManagementContext|null{
 return exact(v,['version','grantRevision','actions'])&&v.version===1&&count(v.grantRevision)&&actions(v.actions)?{version:1,grantRevision:v.grantRevision,actions:[...v.actions]}:null;
}
/** Deliberately ASCII-only; no Unicode digit/confusable or implicit punctuation folding. */
export function normalizedInvitation(value:unknown):{kind:'code'|'secret';value:string}|null{
 if(typeof value!=='string')return null;
 if(/^[A-Za-z0-9_-]{43}$/.test(value))return {kind:'secret',value};
 if(/^[0-9]{8}$/.test(value))return {kind:'code',value};
 if(/^[0-9]{4}-[0-9]{4}$/.test(value))return {kind:'code',value:value.replace('-','')};
 return null;
}
/** RB3 L3: role fields. The server always sends all six; they are optional in the type only so older fixtures still type-check. */
/** rolesRevision (X review L2): send it back unchanged on set-feature / set-super / set-power; a stale value is refused (409). */
export type ManagedPersonRoles={super:boolean;superChangedAt:number|null;canPower:boolean;features:PersonFeatures;rolesRevision:number;approvedCredentials:number;
 /** rb3-r4 (Owner ruling 6): "Can invite"; never true without super. Absent (older servers/fixtures) = false. */
 canInvite?:boolean};
export type ManagedPerson={id:string;name:string;accountRevision:number;remoteRevision:number;status:string;signedIn:boolean;invitations:{id:string;status:string;expiresAt:number}[];pending:{id:string;readBack:string;expiresAt:number;status:string}[]}&Partial<ManagedPersonRoles>;
const ROLE_KEYS=['super','superChangedAt','canPower','features','rolesRevision','approvedCredentials'];
export function parsePersonFeatures(v:unknown):PersonFeatures|null{return exact(v,[...FEATURE_KEYS])&&FEATURE_KEYS.every(k=>typeof v[k]==='boolean')?{...v} as PersonFeatures:null;}
export type ManagedDirectory={version:1;grantRevision:number;revision:number;people:ManagedPerson[];nextCursor:string|null};
export type ManagedOutcome={status:'confirmed';targetId?:string;invitation?:{id:string;secret:string;code:string;expiresAt:number};policy?:string};
export interface PersonalUsersAccessApi {load(cursor?:string):Promise<ManagedDirectory>;act(body:Record<string,unknown>):Promise<ManagedOutcome>}
export function parseManagedDirectory(value:unknown):ManagedDirectory{
 const count0=(n:unknown)=>Number.isSafeInteger(n)&&(n as number)>=0,token=(s:unknown)=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,1366}$/.test(s),status=(s:unknown,allowed:string[])=>typeof s==='string'&&allowed.includes(s);
 if(!exact(value,['version','grantRevision','revision','people','nextCursor'])||value.version!==1||!count(value.grantRevision)||!count0(value.revision)||!Array.isArray(value.people)||value.people.length>64||!(value.nextCursor===null||typeof value.nextCursor==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(value.nextCursor)))throw Error('management-directory');
 const ids=new Set<string>();for(const row of value.people){
  const base=['id','name','accountRevision','remoteRevision','status','signedIn','invitations','pending'],withInvite=exact(row,[...base,...ROLE_KEYS,'canInvite']),roles=withInvite||exact(row,[...base,...ROLE_KEYS]);
  if(withInvite&&(typeof row.canInvite!=='boolean'||row.canInvite&&!row.super))throw Error('management-person');
  if(roles&&(typeof row.super!=='boolean'||!(row.superChangedAt===null||count0(row.superChangedAt))||typeof row.canPower!=='boolean'||row.canPower&&!row.super||!parsePersonFeatures(row.features)||!count0(row.rolesRevision)||!count0(row.approvedCredentials)))throw Error('management-person');
  if(!(roles||exact(row,base))||typeof row.id!=='string'||!/^person_[a-f0-9]{32}$/.test(row.id)||ids.has(row.id)||typeof row.name!=='string'||row.name.length<1||row.name.length>80||!count0(row.accountRevision)||!count0(row.remoteRevision)||!status(row.status,['held','blocked','declined','retired','approved','pending','invited','expired','created'])||typeof row.signedIn!=='boolean'||!Array.isArray(row.invitations)||row.invitations.length>32||!Array.isArray(row.pending)||row.pending.length>16)throw Error('management-person');ids.add(row.id);
  for(const i of row.invitations)if(!exact(i,['id','status','expiresAt'])||!token(i.id)||!status(i.status,['prepared','spent','revoked','expired'])||!count0(i.expiresAt))throw Error('management-invitation');
  for(const p of row.pending)if(!exact(p,['id','status','expiresAt','readBack'])||!token(p.id)||!status(p.status,['pending','expired','cancelled'])||!count0(p.expiresAt)||typeof p.readBack!=='string'||!/^[a-f0-9]{64}$/.test(p.readBack))throw Error('management-request');
 }
 return structuredClone(value) as ManagedDirectory;
}
export function parseManagedOutcome(value:unknown):ManagedOutcome{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('management-outcome');const v=value as Record<string,unknown>;if(v.status!=='confirmed'||Object.keys(v).some(k=>!['status','targetId','invitation','policy'].includes(k))||v.targetId!==undefined&&(typeof v.targetId!=='string'||!/^person_[a-f0-9]{32}$/.test(v.targetId)))throw Error('management-outcome');
 if(v.invitation!==undefined){const i=v.invitation;if(!exact(i,['id','secret','code','expiresAt'])||typeof i.id!=='string'||!/^[A-Za-z0-9_-]{22}$/.test(i.id)||typeof i.secret!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(i.secret)||typeof i.code!=='string'||!/^\d{4}-\d{4}$/.test(i.code)||!count(i.expiresAt)||v.policy!=='CANDIDATE_POLICY')throw Error('management-outcome');}else if(v.policy!==undefined)throw Error('management-outcome');return structuredClone(v) as ManagedOutcome;
}
