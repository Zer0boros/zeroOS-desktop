/** Closed public-key records for the new enrollment. No IO, current authority or key activation. */
import type {MobileEnrollmentIntent} from '../shared/contracts/p3Mobile.js';
import {deviceCount,deviceBytes,deviceHash,deviceRawKey,type DeviceBinding} from './deviceKeyCrypto.js';
import {validateMobileEnrollmentIntent,mobileEnrollmentReadBack,mobileEnrollmentTranscript,mobilePossessionTranscript,mobileKeyId} from './p3MobileProtocol.js';
export type MobileDeviceCredential=DeviceBinding&{
 kind:'device-key-v2';id:string;publicKeySPKI:string;proofKey:string;state:'pending'|'active'|'revoked';revision:number;
 browserDigest:string;readBack:string;invitationId:string;expiresAt:number;epoch:number;generation:number;
 ceremonyId:string;challenge:string;ceremonyUntil:number;enrollmentTranscriptHash:string;
 enrollmentIntent:MobileEnrollmentIntent;possessionTranscriptHash:string;approvalKeyId:string;approvalKeyRevision:number;
 publicKey?:never;userHandle?:never;counter?:never;transports?:never;backedUp?:never;deviceType?:never;
};
export type MobileDeviceClaim={
 kind:'device-key-v2';at:number;browserDigest:string;proofKey:string;stableId:string;nodeKey:string;tag:string;
 ceremonyId:string;credentialId:string;challenge:string;ceremonyUntil:number;enrollmentIntent:MobileEnrollmentIntent;
};
const fail=():never=>{throw Error('remote-mobile-record');};
function closed(v:unknown,names:readonly string[]):asserts v is Record<string,unknown>{
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==names.length||!names.every(k=>Object.hasOwn(v,k)))fail();
}
function count(v:unknown,positive=false){if(!deviceCount(v)||Object.is(v,-0)||positive&&v<1)fail();}
function equal(v:Record<string,unknown>,pairs:Record<string,unknown>){if(Object.entries(pairs).some(([k,x])=>v[k]!==x))fail();}
function intent(v:unknown){const i=validateMobileEnrollmentIntent(v);if(i.expiresAt-i.issuedAt!==120000)fail();return i;}
const credentialNames=['kind','id','publicKeySPKI','proofKey','state','revision','browserDigest','readBack','invitationId','expiresAt','epoch','generation','serverId','origin','stableId','nodeKey','tag','ceremonyId','challenge','ceremonyUntil','enrollmentTranscriptHash','enrollmentIntent','possessionTranscriptHash','approvalKeyId','approvalKeyRevision'] as const;
export function parseMobileDeviceCredential(v:unknown):MobileDeviceCredential{
 closed(v,credentialNames);const i=intent(v.enrollmentIntent),proofKey=deviceRawKey(i.browserKey);
 if(!['pending','active','revoked'].includes(v.state as string))fail();count(v.revision,true);count(v.approvalKeyRevision,true);count(v.expiresAt);
 if((v.expiresAt as number)<i.issuedAt+900000||(v.expiresAt as number)>=i.expiresAt+900000)fail();
 equal(v,{kind:'device-key-v2',id:i.credentialId,publicKeySPKI:i.publicKey,proofKey,browserDigest:deviceHash(proofKey),readBack:mobileEnrollmentReadBack(i),invitationId:i.invitationId,epoch:i.epoch,generation:i.generation,serverId:i.serverId,origin:i.origin,...i.peer,ceremonyId:i.ceremonyId,challenge:i.challenge,ceremonyUntil:i.expiresAt,enrollmentTranscriptHash:deviceHash(mobileEnrollmentTranscript(i)),possessionTranscriptHash:deviceHash(mobilePossessionTranscript(i)),approvalKeyId:mobileKeyId(i.approvalKey.publicKey)});
 // Return detached data, never caller-owned references. Historical key binding grants no role by itself.
 return {...v,enrollmentIntent:i} as MobileDeviceCredential;
}
export function parseMobileDeviceClaim(v:unknown):MobileDeviceClaim{
 closed(v,['kind','at','browserDigest','proofKey','stableId','nodeKey','tag','ceremonyId','credentialId','challenge','ceremonyUntil','enrollmentIntent']);
 const i=intent(v.enrollmentIntent),proofKey=deviceRawKey(i.browserKey);
 equal(v,{kind:'device-key-v2',at:i.issuedAt,browserDigest:deviceHash(proofKey),proofKey,...i.peer,ceremonyId:i.ceremonyId,credentialId:i.credentialId,challenge:i.challenge,ceremonyUntil:i.expiresAt});
 return {...v,enrollmentIntent:i} as MobileDeviceClaim;
}
export function assertMobileIntentOwner(i:MobileEnrollmentIntent,storeId:string,accountId:string){if(i.storeId!==storeId||i.targetId!==accountId)fail();}
export function assertMobileClaimInvitation(c:MobileDeviceClaim,i:{id:string;serverId:string;origin:string;epoch:number;generation:number;accountRevision:number;expiresAt:number}){
 const e=c.enrollmentIntent;
 if(e.invitationId!==i.id||e.serverId!==i.serverId||e.origin!==i.origin||e.epoch!==i.epoch||e.generation!==i.generation||e.accountRevision!==i.accountRevision||c.at>=i.expiresAt)fail();
}
/** Immutable candidate key; its active/revoked state is always the containing credential's state. */
export function mobileCredentialFromIntent(input:MobileEnrollmentIntent,publishedAt:number):MobileDeviceCredential{
 const i=intent(input);count(publishedAt);if(publishedAt<i.issuedAt||publishedAt>=i.expiresAt)fail();deviceBytes(i.credentialId,16);
 const proofKey=deviceRawKey(i.browserKey);
 return parseMobileDeviceCredential({kind:'device-key-v2',id:i.credentialId,publicKeySPKI:i.publicKey,proofKey,state:'pending',revision:1,browserDigest:deviceHash(proofKey),readBack:mobileEnrollmentReadBack(i),invitationId:i.invitationId,expiresAt:publishedAt+900000,epoch:i.epoch,generation:i.generation,serverId:i.serverId,origin:i.origin,...i.peer,ceremonyId:i.ceremonyId,challenge:i.challenge,ceremonyUntil:i.expiresAt,enrollmentTranscriptHash:deviceHash(mobileEnrollmentTranscript(i)),enrollmentIntent:i,possessionTranscriptHash:deviceHash(mobilePossessionTranscript(i)),approvalKeyId:mobileKeyId(i.approvalKey.publicKey),approvalKeyRevision:1});
}
export function mobileClaimFromIntent(input:MobileEnrollmentIntent):MobileDeviceClaim{
 const i=intent(input),proofKey=deviceRawKey(i.browserKey);
 return parseMobileDeviceClaim({kind:'device-key-v2',at:i.issuedAt,browserDigest:deviceHash(proofKey),proofKey,...i.peer,ceremonyId:i.ceremonyId,credentialId:i.credentialId,challenge:i.challenge,ceremonyUntil:i.expiresAt,enrollmentIntent:i});
}
