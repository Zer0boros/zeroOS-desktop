import {createHash} from 'node:crypto';
import type {PersonalPublicCredential} from './webauthn.js';
import {deviceExact,deviceCount,deviceDigest,deviceBytes,deviceService,devicePeer,deviceRawKey,deviceHash,deviceEnrollmentMessage,type DeviceBinding} from './deviceKeyCrypto.js';
import {browserPublicKey} from './identityBrowserProof.js';
import {parseMobileDeviceCredential,parseMobileDeviceClaim,assertMobileClaimInvitation,assertMobileIntentOwner,type MobileDeviceCredential,type MobileDeviceClaim} from './identityMobileRecords.js';
import {mobileEnrollmentReadBack} from './p3MobileProtocol.js';
export const MAX_STORED_PASSKEYS = 16;
export const MAX_RETAINED_PASSKEYS = 64;
export type PasskeyCredential=PersonalPublicCredential&{kind?:never}&{state:'pending'|'active'|'revoked';revision:number;browserDigest:string;readBack:string;invitationId:string;expiresAt:number;epoch:number;generation:number};
export type LegacyRemoteInvitation={id:string;secretHash:string;state:'prepared'|'spent'|'revoked';expiresAt:number;epoch:number;accountRevision:number;generation:number;policy?:'legacy'|'candidate-v1'|'host-recovery-v1';retiredCredentialDigest?:string;codeHash?:string|null;claimedAt?:number|null;browserDigest?:string|null};
export type RemoteIdentityStore={version:1|2|3|4|5;revision:number;blocked:boolean;userHandle:string;credentials:RemoteCredential[];invitations:RemoteInvitation[]};
export type DeviceCredentialV1=DeviceBinding&{kind:'device-key-v1';id:string;publicKeySPKI:string;proofKey:string;state:'pending'|'active'|'revoked';revision:number;browserDigest:string;readBack:string;invitationId:string;expiresAt:number;epoch:number;generation:number;ceremonyId:string;challenge:string;ceremonyUntil:number;enrollmentTranscriptHash:string;publicKey?:never;userHandle?:never;counter?:never;transports?:never;backedUp?:never;deviceType?:never};
export type DeviceCredential=DeviceCredentialV1|MobileDeviceCredential;
export type DeviceClaimV1={at:number;browserDigest:string;proofKey:string;stableId:string;nodeKey:string;tag:string;ceremonyId:string;credentialId:string;challenge:string;ceremonyUntil:number};
export type DeviceClaim=DeviceClaimV1|MobileDeviceClaim;
export const isMobileClaim=(v:DeviceClaim):v is MobileDeviceClaim=>'kind' in v&&v.kind==='device-key-v2';
export type DeviceInvitation={policy:'p3-add-device-v1'|'p3-new-person-v1';id:string;secretHash:string;state:'prepared'|'spent'|'revoked';expiresAt:number;epoch:number;accountRevision:number;generation:number;serverId:string;origin:string;claim:DeviceClaim|null;codeHash?:never;claimedAt?:never;browserDigest?:never;retiredCredentialDigest?:never};
export type RemoteCredential=PasskeyCredential|DeviceCredential;
export type RemoteInvitation=LegacyRemoteInvitation|DeviceInvitation;
export const isDeviceCredential=(v:RemoteCredential):v is DeviceCredential=>v.kind==='device-key-v1'||v.kind==='device-key-v2';
export const isPasskeyCredential=(v:RemoteCredential):v is PasskeyCredential=>!isDeviceCredential(v);
export const isDeviceInvitation=(v:RemoteInvitation):v is DeviceInvitation=>v.policy==='p3-add-device-v1'||v.policy==='p3-new-person-v1';
export const invitationClaimMatches=(i:RemoteInvitation,digest:string)=>isDeviceInvitation(i)?i.claim!==null&&i.claim.at<i.expiresAt&&i.claim.browserDigest===digest:i.claimedAt!=null&&i.claimedAt<i.expiresAt&&i.browserDigest===digest;
export const claimBound=(i: Pick<RemoteInvitation,'policy'>)=>i.policy==='candidate-v1'||i.policy==='host-recovery-v1'||i.policy==='p3-add-device-v1'||i.policy==='p3-new-person-v1';
/** Reserved permanently by this account, including after bulk revocation bumps record revisions. */
export const retiredCredentialDigest=(c: Pick<PasskeyCredential,'id'|'userHandle'>)=>createHash('sha256').update(JSON.stringify([c.id,c.userHandle])).digest('hex');
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const count=(v:unknown)=>Number.isSafeInteger(v)&&(v as number)>=0;
const b64=(v:unknown,max:number)=>typeof v==='string'&&v.length>0&&v.length<=max&&/^[A-Za-z0-9_-]+$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
/** PC7(a) (D04b-4): a credential carries either the envelope's legacy handle (old single-handle stores; any number of rows) or its
 *  own canonical 32-byte handle, unique within the envelope. Cross-account uniqueness is checked by the store reader. */
const credentialHandle=(v:unknown,legacy:string,seen:ReadonlySet<string>)=>v===legacy||b64(v,43)&&Buffer.from(v as string,'base64url').length===32&&!seen.has(v as string);
/** Handles a credential owns beyond its envelope's legacy handle (PC7(a)). */
export const perCredentialHandles=(r:RemoteIdentityStore)=>r.credentials.filter(isPasskeyCredential).filter(c=>c.userHandle!==r.userHandle).map(c=>c.userHandle);
export function parseRemoteIdentity(value:unknown):RemoteIdentityStore {
 if(!exact(value,['version','revision','blocked','userHandle','credentials','invitations'])||![1,2,3,4,5].includes(value.version as number)||!count(value.revision)||typeof value.blocked!=='boolean'||!b64(value.userHandle,86)
  ||!Array.isArray(value.credentials)||value.credentials.length>(Number(value.version)>=3?MAX_RETAINED_PASSKEYS:MAX_STORED_PASSKEYS)||!Array.isArray(value.invitations)||value.invitations.length>32)throw Error('remote-store');
 const ids=new Set<string>(),handles=new Set<string>();
 for(const c of value.credentials){
  if(value.version===5&&c?.kind==='device-key-v2'){parseMobileDeviceCredential(c);if(ids.has(c.id))throw Error('remote-credential');ids.add(c.id);continue;}
  if(Number(value.version)>=4&&c?.kind==='device-key-v1'){parseDeviceCredential(c);if(ids.has(c.id))throw Error('remote-credential');ids.add(c.id);continue;}
  if(!exact(c,['id','publicKey','userHandle','counter','transports','backedUp','deviceType','state','revision','browserDigest','readBack','invitationId','expiresAt','epoch','generation'])||!b64(c.id,1366)||ids.has(c.id as string)||!b64(c.publicKey,2731)||!credentialHandle(c.userHandle,value.userHandle as string,handles)||!count(c.counter)||!count(c.revision)||!count(c.expiresAt)||!count(c.epoch)||!count(c.generation)||!Array.isArray(c.transports)||c.transports.length>5||!c.transports.every(t=>['internal','usb','nfc','ble','hybrid'].includes(t as string))||typeof c.backedUp!=='boolean'||!['singleDevice','multiDevice'].includes(c.deviceType as string)||!['pending','active','revoked'].includes(c.state as string)||!digest(c.browserDigest)||!digest(c.readBack)||!b64(c.invitationId,64))throw Error('remote-credential');
  ids.add(c.id as string);if(c.userHandle!==value.userHandle)handles.add(c.userHandle as string);
 }
 if(value.version===3&&(value.credentials.length<MAX_STORED_PASSKEYS||!value.credentials.some(c=>c.state==='revoked')||value.credentials.filter(c=>c.state==='active').length>MAX_STORED_PASSKEYS))throw Error('remote-recovery-capacity');
 if(Number(value.version)>=4&&(value.credentials.filter(c=>c.state==='active').length>MAX_STORED_PASSKEYS||value.credentials.length>MAX_STORED_PASSKEYS&&!value.credentials.some(c=>isPasskeyCredential(c)&&c.state==='revoked')))throw Error('remote-recovery-capacity');
 ids.clear();
 for(const i of value.invitations){
  if(Number(value.version)>=4&&(i?.policy==='p3-add-device-v1'||value.version===5&&i?.policy==='p3-new-person-v1')){parseDeviceInvitation(i);if(value.version!==5&&i.claim&&isMobileClaim(i.claim))throw Error('remote-format-version');if(ids.has(i.id))throw Error('remote-invitation');ids.add(i.id);continue;}
  const recovery=Number(value.version)>=3&&i?.policy==='host-recovery-v1';
  const extended=Number(value.version)>=4?Object.hasOwn(i??{},'policy'):value.version!==1;
  if(!exact(i,['id','secretHash','state','expiresAt','epoch','accountRevision','generation',...(recovery?['retiredCredentialDigest']:[]),...(extended?['policy','codeHash','claimedAt','browserDigest']:[])])||!b64(i.id,64)||ids.has(i.id as string)||!digest(i.secretHash)||!['prepared','spent','revoked'].includes(i.state as string)||!count(i.expiresAt)||!count(i.epoch)||!count(i.accountRevision)||!count(i.generation))throw Error('remote-invitation');
  if(extended&&(!recovery&&!['legacy','candidate-v1'].includes(i.policy as string)||!(i.codeHash===null||digest(i.codeHash))||!(i.claimedAt===null||count(i.claimedAt))||!(i.browserDigest===null||digest(i.browserDigest))||i.policy==='legacy'&&(i.codeHash!==null||i.claimedAt!==null||i.browserDigest!==null)||(i.policy==='candidate-v1'||recovery)&&(!digest(i.codeHash)||(i.claimedAt===null)!==(i.browserDigest===null)||i.claimedAt!==null&&(i.claimedAt as number)>= (i.expiresAt as number)||i.state==='prepared'&&i.claimedAt!==null||i.state==='spent'&&i.claimedAt===null)))throw Error('remote-invitation-policy');
  if(recovery&&(!digest(i.retiredCredentialDigest)||!value.credentials.some(c=>isPasskeyCredential(c)&&c.state==='revoked'&&retiredCredentialDigest(c)===i.retiredCredentialDigest)))throw Error('remote-recovery-target');
  ids.add(i.id as string);
 }
 return structuredClone(value) as RemoteIdentityStore;
}

function binding(v:Record<string,unknown>){const service=deviceService({serverId:v.serverId,origin:v.origin});devicePeer({stableId:v.stableId,nodeKey:v.nodeKey,tag:v.tag},service.serverId);}
function counts(v:Record<string,unknown>,keys:string[]){if(!keys.every(k=>deviceCount(v[k])))throw Error('remote-device-count');}
function shortIds(v:Record<string,unknown>,keys:string[]){for(const k of keys)deviceBytes(v[k],16);}
function proof(v:Record<string,unknown>){if(typeof v.proofKey!=='string')throw Error('remote-device-proof');browserPublicKey(v.proofKey);if(v.browserDigest!==deviceHash(v.proofKey))throw Error('remote-device-proof');}
function parseDeviceCredential(v:unknown):asserts v is DeviceCredentialV1 {
 if(!deviceExact(v,['kind','id','publicKeySPKI','proofKey','state','revision','browserDigest','readBack','invitationId','expiresAt','epoch','generation','serverId','origin','stableId','nodeKey','tag','ceremonyId','challenge','ceremonyUntil','enrollmentTranscriptHash'])||v.kind!=='device-key-v1'||!['pending','active','revoked'].includes(v.state as string)||!deviceDigest(v.readBack)||!deviceDigest(v.enrollmentTranscriptHash))throw Error('remote-device-credential');
 binding(v);proof(v);shortIds(v,['id','invitationId','ceremonyId']);counts(v,['revision','expiresAt','epoch','generation','ceremonyUntil']);deviceBytes(v.challenge,32);deviceRawKey(v.publicKeySPKI);
 if(v.enrollmentTranscriptHash!==deviceHash(deviceEnrollmentMessage(v as DeviceCredentialV1)))throw Error('remote-device-transcript');
}
function parseDeviceInvitation(v:unknown):asserts v is DeviceInvitation {
 if(!deviceExact(v,['policy','id','secretHash','state','expiresAt','epoch','accountRevision','generation','serverId','origin','claim'])||!['p3-add-device-v1','p3-new-person-v1'].includes(v.policy as string)||!deviceDigest(v.secretHash)||!['prepared','spent','revoked'].includes(v.state as string))throw Error('remote-device-invitation');
 deviceService({serverId:v.serverId,origin:v.origin});shortIds(v,['id']);counts(v,['expiresAt','epoch','accountRevision','generation']);
 if(v.claim===null){if(v.state==='spent')throw Error('remote-device-claim');return;}
 if(v.claim&&typeof v.claim==='object'&&'kind' in v.claim&&v.claim.kind==='device-key-v2'){
  if(v.state==='prepared')throw Error('remote-device-claim');const c=parseMobileDeviceClaim(v.claim);assertMobileClaimInvitation(c,v as DeviceInvitation);return;
 }
 const c=v.claim;if(v.state==='prepared'||!deviceExact(c,['at','browserDigest','proofKey','stableId','nodeKey','tag','ceremonyId','credentialId','challenge','ceremonyUntil']))throw Error('remote-device-claim');
 counts(c,['at','ceremonyUntil']);proof(c);shortIds(c,['ceremonyId','credentialId']);deviceBytes(c.challenge,32);devicePeer({stableId:c.stableId,nodeKey:c.nodeKey,tag:c.tag},v.serverId as string);
 if((c.at as number)>=(v.expiresAt as number)||c.ceremonyUntil!==(c.at as number)+120000)throw Error('remote-device-claim');
}

/** Historical records retain their binding after restore/revoke; currentness remains Identity's decision. */
export function assertMobileEnvelopeOwner(r:RemoteIdentityStore,storeId:string,accountId:string){
 for(const c of r.credentials){if(c.kind!=='device-key-v2')continue;assertMobileIntentOwner(c.enrollmentIntent,storeId,accountId);
  const i=r.invitations.find(v=>v.id===c.invitationId);
  if(i&&(!isDeviceInvitation(i)||!i.claim||!isMobileClaim(i.claim)||mobileEnrollmentReadBack(i.claim.enrollmentIntent)!==c.readBack))throw Error('remote-device-claim');
 }
 for(const i of r.invitations)if(isDeviceInvitation(i)&&i.claim&&isMobileClaim(i.claim))assertMobileIntentOwner(i.claim.enrollmentIntent,storeId,accountId);
}
