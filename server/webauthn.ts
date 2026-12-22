/** Crypto only: Identity owns one-use challenges, approval, accounts and sessions. */
import {verifyRegistrationResponse,verifyAuthenticationResponse,type RegistrationResponseJSON,type AuthenticationResponseJSON} from '@simplewebauthn/server';
import {decodeAttestationObject} from '@simplewebauthn/server/helpers';
import {LEGACY_PRIVATE_ORIGIN,LEGACY_PRIVATE_RP,canonicalHttpsOrigin,type PrivateAuthority} from '../shared/contracts/privateConnection.js';
/** Legacy explicit-preview tuple only. Verification always receives the process-selected authority. */
export const PERSONAL_RP=LEGACY_PRIVATE_RP;
export const PERSONAL_ORIGIN=LEGACY_PRIVATE_ORIGIN;
export type PersonalExpectation=Pick<PrivateAuthority,'origin'|'rpId'>;
function expectation(e:PersonalExpectation){if(!e||canonicalHttpsOrigin(e.origin)?.hostname!==e.rpId)return refuse();return e;}
/** PC1 (D04b-1..3): clientDataJSON origin set = the configured web origin plus exactly one portless https://<rpId>, compared as
 *  exact strings with no normalisation; a profile already on 443 collapses to one entry. HTTP Origin/Host checks live elsewhere. */
function acceptedClientOrigins(e:PersonalExpectation):readonly string[]{const native=`https://${e.rpId}`;return e.origin===native?[e.origin]:[e.origin,native];}
export type PersonalPublicCredential={id:string;publicKey:string;userHandle:string;counter:number;transports:string[];backedUp:boolean;deviceType:'singleDevice'|'multiDevice'};
const refuse=():never=>{throw Error('Passkey refused.');};
function bytes(v:unknown,max:number):Buffer {
 if(typeof v!=='string'||!v.length||v.length>max*2||!/^[A-Za-z0-9_-]+$/.test(v))return refuse();
 const b=Buffer.from(v,'base64url');if(b.length>max||b.toString('base64url')!==v)return refuse();return b;
}
function client(raw:string,type:string,challenge:string,origins:readonly string[]){
 if(bytes(challenge,32).length!==32)return refuse();
 const c=JSON.parse(bytes(raw,4096).toString('utf8')) as Record<string,unknown>;
 if(!c||Array.isArray(c)||c.type!==type||c.challenge!==challenge||typeof c.origin!=='string'||!origins.includes(c.origin)
  ||Object.hasOwn(c,'topOrigin')||(c.crossOrigin!==undefined&&c.crossOrigin!==false))refuse();
}
export async function verifyPersonalRegistration(response:RegistrationResponseJSON,challenge:string,userHandle:string,expected:PersonalExpectation):Promise<PersonalPublicCredential>{
 try{
  const e=expectation(expected),origins=acceptedClientOrigins(e);
  bytes(userHandle,64);bytes(response.id,1024);if(response.rawId!==response.id||response.type!=='public-key')return refuse();
  client(response.response.clientDataJSON,'webauthn.create',challenge,origins);
  // Reject every attestation format before the library can perform certificate/MDS work.
  const object=decodeAttestationObject(new Uint8Array(bytes(response.response.attestationObject,16384)));
  if(object.get('fmt')!=='none'||object.get('attStmt').size!==0)return refuse();
  const result=await verifyRegistrationResponse({response,expectedChallenge:challenge,expectedOrigin:[...origins],expectedRPID:e.rpId,requireUserPresence:true,requireUserVerification:true,supportedAlgorithmIDs:[-7]});
  if(!result.verified||!result.registrationInfo.userVerified)return refuse();
  const v=result.registrationInfo;
  if(v.credential.id!==response.id)return refuse();
  return {id:v.credential.id,publicKey:Buffer.from(v.credential.publicKey).toString('base64url'),userHandle,counter:v.credential.counter,transports:(v.credential.transports??[]).filter(t=>['internal','usb','nfc','ble','hybrid'].includes(t)),backedUp:v.credentialBackedUp,deviceType:v.credentialDeviceType};
 }catch{return refuse();}
}
export async function verifyPersonalAuthentication(response:AuthenticationResponseJSON,challenge:string,key:PersonalPublicCredential,expected:PersonalExpectation):Promise<{counter:number;backedUp:boolean}>{
 try{
  const e=expectation(expected),origins=acceptedClientOrigins(e);
  if(response.type!=='public-key'||response.id!==key.id||response.rawId!==key.id||response.response.userHandle!==key.userHandle)return refuse();
  client(response.response.clientDataJSON,'webauthn.get',challenge,origins);
  bytes(response.response.authenticatorData,4096);bytes(response.response.signature,1024);
  const result=await verifyAuthenticationResponse({response,expectedChallenge:challenge,expectedOrigin:[...origins],expectedRPID:e.rpId,requireUserVerification:true,credential:{id:key.id,publicKey:new Uint8Array(bytes(key.publicKey,2048)),counter:key.counter}});
  if(!result.verified||!result.authenticationInfo.userVerified||result.authenticationInfo.credentialID!==key.id)return refuse();
  return {counter:result.authenticationInfo.newCounter,backedUp:result.authenticationInfo.credentialBackedUp};
 }catch{return refuse();}
}
