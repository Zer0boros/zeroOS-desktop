/** Public operation receipts only. Identity owns effects; reading this module never resumes them. */
import {parseMobileRequest} from './p3MobileProtocol.js';
import {devicePeer,deviceService,deviceBytes} from './deviceKeyCrypto.js';
import {mobileRequestHash} from './identityMobileApprovals.js';
import {isRegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import type {MobileInviteCreate,MobileInviteData,MobileInviteReason,MobilePeer} from '../shared/contracts/p3Mobile.js';
import type {InvitationProviderBinding} from './p3InvitationProvider.js';
export type InvitationActor={kind:'phone';accountId:string;accountRevision:number;sessionId:string;credentialId:string;credentialRevision:number;grantRevision:number;rolesRevision:number;peer:MobilePeer}|{kind:'host';sessionId:string};
export type MobileInvitationRecord={version:1;operationId:string;request:MobileInviteCreate;requestHash:string;actor:InvitationActor;binding:InvitationProviderBinding;epoch:number;generation:number;admittedAt:number;stage:'reserved'|'issuing'|'key-issued'|'person-created'|'prepared'|'not-created'|'unknown';reason:MobileInviteReason;keyId:string|null;keyUntil:number|null;targetId:string|null;invitationId:string|null;expiresAt:number|null;cleanup:'none'|'revoked'|'unknown'};
export const MOBILE_INVITATION_LIMITS=Object.freeze({unresolved:32,terminal:4096,bytes:4*1024*1024,completionBytes:16384});
const exact=(x:unknown,keys:string[]):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const count=(x:unknown,min=0):x is number=>Number.isSafeInteger(x)&&(x as number)>=min&&!Object.is(x,-0);
const sha=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const session=(x:unknown)=>typeof x==='string'&&/^s_[A-Za-z0-9_-]{12}$/.test(x);
const must=(v:unknown)=>{if(!v)throw Error('mobile-invitation-record');};
export const invitationTerminal=(r:MobileInvitationRecord)=>r.stage==='prepared'||r.stage==='not-created'||r.stage==='person-created'&&r.cleanup==='revoked'&&r.reason!=='none';
/** A provider deadline compared against the local clock cannot settle a known key. */
export function invitationKeySettled(r:MobileInvitationRecord,revokedInMemory:(record:MobileInvitationRecord)=>boolean):boolean{
 return r.cleanup!=='unknown'&&(r.keyId===null||r.cleanup==='revoked'||revokedInMemory(r));
}
export const invitationActorKey=(a:InvitationActor)=>a.kind==='host'?'host:'+a.sessionId:'phone:'+a.accountId+':'+a.credentialId;
export function parseMobileInvitations(value:unknown,storeId:string,accounts:readonly string[],allowVerifiedCleanup=false):MobileInvitationRecord[]{
 must(Array.isArray(value));const rows=value as unknown[];must(rows.length<=MOBILE_INVITATION_LIMITS.unresolved+MOBILE_INVITATION_LIMITS.terminal&&Buffer.byteLength(JSON.stringify(rows))<=MOBILE_INVITATION_LIMITS.bytes);
 const operations=new Set<string>(),requests=new Set<string>(),targets=new Set<string>();let unresolved=0,terminal=0;
 const result=rows.map(v=>{
  must(exact(v,['version','operationId','request','requestHash','actor','binding','epoch','generation','admittedAt','stage','reason','keyId','keyUntil','targetId','invitationId','expiresAt','cleanup']));const r=v as MobileInvitationRecord;
  must(r.version===1&&uuid(r.operationId)&&!operations.has(r.operationId));operations.add(r.operationId);
  const request=parseMobileRequest('/users/phone-invitations',Buffer.from(JSON.stringify(r.request)));must(r.requestHash===mobileRequestHash(request));
  const b=r.binding;must(exact(b,['storeId','serverId','origin','tailnetId','caPin','configurationSha256','custodySha256','providerSha256']));deviceService({serverId:b.serverId,origin:b.origin});must(b.storeId===storeId&&typeof b.tailnetId==='string'&&b.tailnetId.length>0&&b.tailnetId.length<=128&&!/[\x00-\x20\x7f]/.test(b.tailnetId)&&/^sha256:[a-f0-9]{64}$/.test(b.caPin)&&sha(b.configurationSha256)&&sha(b.custodySha256)&&sha(b.providerSha256));
  const a=r.actor;must(a&&typeof a==='object');
  if(a.kind==='host')must(exact(a,['kind','sessionId'])&&session(a.sessionId));
  else{must(exact(a,['kind','accountId','accountRevision','sessionId','credentialId','credentialRevision','grantRevision','rolesRevision','peer'])&&a.kind==='phone'&&isRegisteredPrincipal(a.accountId)&&accounts.includes(a.accountId)&&session(a.sessionId)&&count(a.accountRevision)&&count(a.credentialRevision,1)&&count(a.grantRevision,1)&&count(a.rolesRevision)&&a.grantRevision===request.grantRevision);deviceBytes(a.credentialId,16);devicePeer(a.peer,b.serverId);}
  const rk=invitationActorKey(a)+':'+request.requestId;must(!requests.has(rk));requests.add(rk);
  must(count(r.epoch)&&count(r.generation)&&count(r.admittedAt)&&['reserved','issuing','key-issued','person-created','prepared','not-created','unknown'].includes(r.stage)&&['none','provider-unavailable','provider-uncertain','publication-uncertain','delivery-unavailable','permission-changed','expired','capacity','lookup-unavailable'].includes(r.reason)&&['none','revoked','unknown'].includes(r.cleanup));
  must(r.keyId===null||typeof r.keyId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(r.keyId));must(r.keyUntil===null||count(r.keyUntil,1));must(r.keyId!==null||r.keyUntil===null&&r.cleanup==='none');
  if(r.targetId!==null){must(isRegisteredPrincipal(r.targetId)&&accounts.includes(r.targetId)&&!targets.has(r.targetId)&&(a.kind!=='phone'||a.accountId!==r.targetId));targets.add(r.targetId);}
  if(r.stage==='reserved'||r.stage==='issuing')must(r.keyId===null&&r.targetId===null&&r.reason==='none');
  if(r.stage==='key-issued')must(r.keyId!==null&&r.keyUntil!==null&&r.targetId===null&&r.reason==='none'&&r.cleanup==='none');
  if(r.stage==='person-created'||r.stage==='prepared')must(r.keyId!==null&&r.keyUntil!==null&&r.targetId!==null);
  if(r.stage==='not-created')must(r.targetId===null&&(r.keyId===null||r.cleanup==='revoked')&&r.reason!=='none');
  if(r.stage==='unknown')must(r.reason!=='none');
  if(r.stage==='prepared'){deviceBytes(r.invitationId,16);must(count(r.expiresAt,1)&&r.expiresAt>r.admittedAt&&r.expiresAt<=r.keyUntil!&&(r.cleanup==='none'||allowVerifiedCleanup&&r.cleanup==='revoked')&&r.reason==='none');}
  else must(r.invitationId===null&&r.expiresAt===null);
  if(invitationTerminal(r))terminal++;else unresolved++;
  return structuredClone(r);
 });
 must(unresolved<=MOBILE_INVITATION_LIMITS.unresolved&&terminal<=MOBILE_INVITATION_LIMITS.terminal);return result;
}
/** Secrets are never reconstructed. Only the original successful call may add delivery after its final authority check. */
export function mobileInvitationData(requestId:string,checkedAt:number,record?:MobileInvitationRecord,owned=false):MobileInviteData{
 if(!record)return {version:1,requestId,state:'unknown',reason:'lookup-unavailable',checkedAt,targetId:null,invitationId:null,expiresAt:null,delivery:null};
 const base={version:1 as const,requestId,checkedAt,targetId:record.targetId,invitationId:null,expiresAt:null,delivery:null};
 if(record.stage==='prepared')return {...base,state:'prepared',reason:checkedAt>=record.expiresAt!?'expired':'delivery-unavailable',invitationId:record.invitationId,expiresAt:record.expiresAt};
 if(invitationTerminal(record))return {...base,state:record.stage==='not-created'?'not-created':'person-created',reason:record.reason};
 if(owned&&record.stage!=='unknown')return {...base,state:'pending',reason:'none'};
 return {...base,state:'unknown',reason:record.stage==='unknown'?record.reason:'publication-uncertain'};
}

/** 69169 CR LOW-4: the only line InvitationKeyCleanup prints (no ids, keys or error text). */
export const INVITATION_KEY_CHECK_FAILED_LINE='[identity] invitation-key-cleanup check-failed';
/** Control-plane timer owner; no HTTP entry and no effects on module import.
 * At most one bounded provider operation at a time. Stop retains in-flight work. */
export class InvitationKeyCleanup {
 private timer:ReturnType<typeof setTimeout>|undefined;
 private flight:Promise<void>|undefined;
 private stopped=false;
 private completed=new Set<string>();
 private last:string|undefined;
 /** `sweep` (69169 purge): the hidden-account purge takes a turn only when no key revocation is waiting, under the same
  *  leases, so keys are always revoked first and there is still at most one operation at a time. */
 constructor(private readonly input:{candidates:()=>{id:string;revoke:()=>Promise<boolean>}[];acquire:()=>Promise<(()=>void)|null>;sweep?:{pending():boolean;run():Promise<unknown>}}){}
 async runOnce():Promise<void>{
  if(this.stopped)return;
  if(this.flight)return this.flight;
  const run=async()=>{
   // CR LOW-4: a failing key check is logged (one fixed line) and skips this tick, so the purge never runs ahead of keys.
   let keys=false;try{keys=this.input.candidates().some(c=>!this.completed.has(c.id));}catch{console.error(INVITATION_KEY_CHECK_FAILED_LINE);return;}
   let sweep=false;if(!keys&&this.input.sweep)try{sweep=this.input.sweep.pending()===true;}catch{sweep=false;}
   if(!keys&&!sweep)return;
   const release=await this.input.acquire();if(!release)return;
   try{
    if(this.stopped)return;
    if(!keys){await this.input.sweep!.run();return;}
    const candidates=this.input.candidates(),ids=new Set(candidates.map(c=>c.id));
    for(const id of this.completed)if(!ids.has(id))this.completed.delete(id);
    const pending=candidates.filter(c=>!this.completed.has(c.id));
    const previous=pending.findIndex(c=>c.id===this.last);
    const candidate=pending[(previous+1)%pending.length];if(!candidate)return;
    this.last=candidate.id;
    if(await candidate.revoke())this.completed.add(candidate.id);
   }finally{release();}
  };
  this.flight=run().catch(()=>{}).finally(()=>{this.flight=undefined;});
  return this.flight;
 }
 start(){
  if(this.stopped||this.timer)return;
  const schedule=()=>{if(!this.stopped){this.timer=setTimeout(()=>{this.timer=undefined;void this.runOnce().finally(schedule);},2000);this.timer.unref();}};
  schedule();
 }
 async stop(){this.stopped=true;if(this.timer)clearTimeout(this.timer);this.timer=undefined;await this.flight;}
}
