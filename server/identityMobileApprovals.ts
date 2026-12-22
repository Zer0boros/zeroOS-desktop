/** Public approval history, owned exclusively by Identity's existing writer. No replay authority on read. */
import {createHash} from 'node:crypto';
import {mobileApprovalIntentHash,validateMobileApprovalIntent} from './p3MobileProtocol.js';
import type {MobileApprovalIntent,MobileApprovalReceipt} from '../shared/contracts/p3Mobile.js';
export const MOBILE_APPROVAL_RECORD_LIMITS=Object.freeze({records:4096,bytes:4*1024*1024});
export type MobileApprovalRecord={intent:MobileApprovalIntent;requestHash:string;state:'reserved'|'consumed';receipt:null;signatureHash:null}|{intent:MobileApprovalIntent;requestHash:string;state:'approved';receipt:MobileApprovalReceipt;signatureHash:string};
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const count=(v:unknown):v is number=>Number.isSafeInteger(v)&&(v as number)>=0&&!Object.is(v,-0);
export function mobileRequestHash(v:unknown):string{
 const canonical=(x:unknown):string=>x===null||typeof x!=='object'?JSON.stringify(x):'{'+Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,z])=>JSON.stringify(k)+':'+canonical(z)).join(',')+'}';
 return createHash('sha256').update(canonical(v)).digest('hex');
}
export function parseMobileApprovals(value:unknown,storeId:string,accounts:readonly string[]):MobileApprovalRecord[]{
 if(!Array.isArray(value)||value.length>MOBILE_APPROVAL_RECORD_LIMITS.records||Buffer.byteLength(JSON.stringify(value))>MOBILE_APPROVAL_RECORD_LIMITS.bytes)throw Error('mobile-approval-budget');
 const ids=new Set<string>(),requests=new Set<string>();
 return value.map(v=>{
  if(!exact(v,['intent','requestHash','state','receipt','signatureHash'])||!digest(v.requestHash))throw Error('mobile-approval-record');
  const i=validateMobileApprovalIntent(v.intent),request=i.actor.accountId+':'+i.actor.credentialId+':'+i.requestId;
  if(i.storeId!==storeId||!accounts.includes(i.actor.accountId)||!accounts.includes(i.target.targetId)||i.actor.accountId===i.target.targetId||ids.has(i.challengeId)||requests.has(request))throw Error('mobile-approval-owner');ids.add(i.challengeId);requests.add(request);
  const input={version:1,requestId:i.requestId,grantRevision:i.actor.grantRevision,target:{targetId:i.target.targetId,accountRevision:i.target.accountRevision,remoteRevision:i.target.remoteRevision,credentialId:i.target.credentialId,readBack:i.target.readBack}};
  if(v.requestHash!==mobileRequestHash(input))throw Error('mobile-approval-request');
  if(v.state==='reserved'||v.state==='consumed'){if(v.receipt!==null||v.signatureHash!==null)throw Error('mobile-approval-unpublished');return {intent:i,requestHash:v.requestHash,state:v.state,receipt:null,signatureHash:null};}
  const r=v.receipt;
  if(v.state!=='approved'||!digest(v.signatureHash)||!exact(r,['challengeId','intentSha256','targetId','credentialId','approvedAt','accountRevision','remoteRevision','credentialRevision'])||r.challengeId!==i.challengeId||r.intentSha256!==mobileApprovalIntentHash(i)||r.targetId!==i.target.targetId||r.credentialId!==i.target.credentialId||!count(r.approvedAt)||r.approvedAt<i.issuedAt||r.approvedAt>=i.expiresAt||!count(r.accountRevision)||!count(r.remoteRevision)||!count(r.credentialRevision)||r.credentialRevision<1||r.accountRevision!==i.target.accountRevision+1||r.remoteRevision!==i.target.remoteRevision+1||r.credentialRevision!==i.target.credentialRevision+1)throw Error('mobile-approval-receipt');
  return {intent:i,requestHash:v.requestHash,state:'approved',receipt:r as MobileApprovalReceipt,signatureHash:v.signatureHash};
 });
}
export const MOBILE_ERRORS={
 MOBILE_PROVIDER_UNAVAILABLE:[503,'Phone invitations are not configured on this computer.'],
 MOBILE_P3_NOT_READY:[503,"Phone connection isn't working. Contact your Admin."],
 MOBILE_INVALID:[400,'This request is not valid.'],MOBILE_NOT_PERMITTED:[403,'This action is not available for your account.'],MOBILE_STALE:[409,'The request changed. Refresh before continuing.'],MOBILE_EXPIRED:[410,'This request has expired.'],MOBILE_BUSY:[429,'The server is busy. Try again later.'],MOBILE_APPROVAL_KEY_UNAVAILABLE:[409,"This sign-in can't approve requests. Contact your Admin."],MOBILE_UNKNOWN:[503,'The result could not be confirmed. Check its status before trying again.'],
} as const;
export class MobileManagementError extends Error{
 constructor(readonly code:keyof typeof MOBILE_ERRORS){super(MOBILE_ERRORS[code][1]);}
 get status(){return MOBILE_ERRORS[this.code][0];}
 get body(){return {ok:false,code:this.code,error:{message:this.message}};}
}
