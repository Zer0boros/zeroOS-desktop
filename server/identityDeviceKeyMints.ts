/** 205 S8-c: one row per Add iPhone attempt that mints its own phone key through the saved invite client.
 * Gate: docs/architecture-gates/2026-12-07-205-add-iphone-mint.md (§3-§6, "Design choice (lead 26)").
 * Public receipts only: the key secret is never stored. Identity is the only writer; reading this module never resumes effects.
 * Separate from `mobileInvitations` (its parser and readers stay unchanged); both share one receipt namespace. */
import {deviceService,deviceBytes} from './deviceKeyCrypto.js';
import {isRegisteredPrincipal,type RegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import type {InvitationProviderBinding} from './p3InvitationProvider.js';
import type {MobileInvitationRecord} from './identityMobileInvitations.js';

export type DeviceKeyMintStage='reserved'|'issuing'|'key-issued'|'prepared'|'not-created'|'unknown';
export type DeviceKeyMintReason='none'|'provider-unavailable'|'provider-uncertain'|'publication-uncertain'|'permission-changed'|'expired';
export type DeviceKeyMintRecord={version:1;operationId:string;targetId:RegisteredPrincipal;binding:InvitationProviderBinding;epoch:number;generation:number;admittedAt:number;
 stage:DeviceKeyMintStage;reason:DeviceKeyMintReason;keyId:string|null;keyUntil:number|null;invitationId:string|null;expiresAt:number|null;cleanup:'none'|'revoked'|'unknown'};
/** The custody readers' view of any key receipt (invite or mint): exactly these four fields. */
export type KeyReceipt=Pick<MobileInvitationRecord,'operationId'|'keyId'|'binding'|'cleanup'>;
/** perTarget matches the per-person invitation cap (identity.ts, 32). `unsettled` is checked at parse time as open
 *  (non-terminal) rows: settlement depends on process memory, which a parser cannot see (implementer reading, gate note). */
export const DEVICE_KEY_MINT_LIMITS=Object.freeze({perTarget:32,unsettled:32,rows:256,bytes:256*1024});
/** The one fixed line printed when admission prunes a keyless `issuing` row left by a crash (gate §6). No ids or keys. */
export const DEVICE_MINT_PRUNED_ISSUING_LINE='[identity] device-mint-pruned stage=issuing key=unknown-expires-24h';

const exact=(x:unknown,keys:readonly string[]):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const count=(x:unknown,min=0):x is number=>Number.isSafeInteger(x)&&(x as number)>=min&&!Object.is(x,-0);
const sha=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const must=(v:unknown)=>{if(!v)throw Error('device-key-mint-record');};
const KEYS=['version','operationId','targetId','binding','epoch','generation','admittedAt','stage','reason','keyId','keyUntil','invitationId','expiresAt','cleanup'] as const;
const STAGES:readonly string[]=['reserved','issuing','key-issued','prepared','not-created','unknown'];
const REASONS:readonly string[]=['none','provider-unavailable','provider-uncertain','publication-uncertain','permission-changed','expired'];

/** Terminal = no further step of the original operation can change it (same meaning as invitationTerminal). */
export const deviceMintTerminal=(r:DeviceKeyMintRecord)=>r.stage==='prepared'||r.stage==='not-created';
/** Gate §3: not owned by a live operation AND (no key, or revoked durably, or revoked in this process's memory).
 *  Unlike invitationKeySettled, cleanup:'unknown' is cleared by a later in-memory success (cleanup results stay memory-only). */
export function deviceMintSettled(r:DeviceKeyMintRecord,owned:boolean,revokedInMemory:(r:DeviceKeyMintRecord)=>boolean):boolean{
 return !owned&&(r.keyId===null||r.cleanup==='revoked'||revokedInMemory(r));
}
export const deviceMintReceipt=(r:DeviceKeyMintRecord):KeyReceipt=>({operationId:r.operationId,keyId:r.keyId,binding:r.binding,cleanup:r.cleanup});

/** Closed parser. `invitationOperations` are the mobileInvitations operationIds of the same store (one receipt namespace). */
export function parseDeviceKeyMints(value:unknown,storeId:string,accounts:readonly string[],invitationOperations:ReadonlySet<string>,allowVerifiedCleanup=false):DeviceKeyMintRecord[]{
 must(Array.isArray(value));const rows=value as unknown[];
 must(rows.length>=1&&rows.length<=DEVICE_KEY_MINT_LIMITS.rows&&Buffer.byteLength(JSON.stringify(rows))<=DEVICE_KEY_MINT_LIMITS.bytes);
 const operations=new Set<string>(),perTarget=new Map<string,number>();let open=0;
 const result=rows.map(v=>{
  must(exact(v,KEYS));const r=v as DeviceKeyMintRecord;
  must(r.version===1&&uuid(r.operationId)&&!operations.has(r.operationId)&&!invitationOperations.has(r.operationId));operations.add(r.operationId);
  must(isRegisteredPrincipal(r.targetId)&&accounts.includes(r.targetId));perTarget.set(r.targetId,(perTarget.get(r.targetId)??0)+1);
  const b=r.binding;must(exact(b,['storeId','serverId','origin','tailnetId','caPin','configurationSha256','custodySha256','providerSha256']));deviceService({serverId:b.serverId,origin:b.origin});
  must(b.storeId===storeId&&typeof b.tailnetId==='string'&&b.tailnetId.length>0&&b.tailnetId.length<=128&&!/[\x00-\x20\x7f]/.test(b.tailnetId)&&typeof b.caPin==='string'&&/^sha256:[a-f0-9]{64}$/.test(b.caPin)&&sha(b.configurationSha256)&&sha(b.custodySha256)&&sha(b.providerSha256));
  must(count(r.epoch)&&count(r.generation)&&count(r.admittedAt)&&STAGES.includes(r.stage)&&REASONS.includes(r.reason)&&['none','revoked','unknown'].includes(r.cleanup));
  must(r.keyId===null||typeof r.keyId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(r.keyId));must(r.keyUntil===null||count(r.keyUntil,1));
  must(r.keyId!==null||r.keyUntil===null&&r.cleanup==='none');
  if(r.stage==='reserved'||r.stage==='issuing')must(r.keyId===null&&r.reason==='none');
  if(r.stage==='key-issued')must(r.keyId!==null&&r.keyUntil!==null&&r.reason==='none'&&r.cleanup==='none');
  if(r.stage==='prepared')must(r.keyId!==null&&r.keyUntil!==null);
  if(r.stage==='not-created')must((r.keyId===null||r.cleanup==='revoked')&&r.reason!=='none');
  if(r.stage==='unknown')must(r.reason!=='none');
  if(r.stage==='prepared'){deviceBytes(r.invitationId,16);must(count(r.expiresAt,1)&&r.expiresAt>r.admittedAt&&r.expiresAt<=r.keyUntil!&&(r.cleanup==='none'||allowVerifiedCleanup&&r.cleanup==='revoked')&&r.reason==='none');}
  else must(r.invitationId===null&&r.expiresAt===null);
  if(!deviceMintTerminal(r))open++;
  return structuredClone(r);
 });
 must(open<=DEVICE_KEY_MINT_LIMITS.unsettled&&[...perTarget.values()].every(n=>n<=DEVICE_KEY_MINT_LIMITS.perTarget));
 return result;
}

type MintStore={deviceKeyMints?:DeviceKeyMintRecord[]};
/** Beside assertDeletionObligations (accountDeletion.ts): an unsettled mint key for this person refuses deletion, same words. */
export function assertDeviceMintObligations(store:MintStore,id:string,owned:(r:DeviceKeyMintRecord)=>boolean,revokedInMemory:(r:DeviceKeyMintRecord)=>boolean){
 for(const r of store.deviceKeyMints??[])if(r.targetId===id&&!deviceMintSettled(r,owned(r),revokedInMemory))
  throw Error('An invitation still has network-key cleanup pending. Wait for cleanup before deleting this user.');
}
/** Beside forgetAccountFeedback, inside the same atomic deletion/purge transform: every row of a person who goes, and the
 *  section itself when empty. Mutates and returns `store`. */
export function forgetDeviceMints<T extends MintStore>(store:T,ids:ReadonlySet<string>):T{
 if(store.deviceKeyMints){store.deviceKeyMints=store.deviceKeyMints.filter(r=>!ids.has(r.targetId));if(!store.deviceKeyMints.length)delete store.deviceKeyMints;}
 return store;
}
