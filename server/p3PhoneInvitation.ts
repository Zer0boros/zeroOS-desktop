/** Bounded duplicate-safe host request decoding; no authority, key provider or persistence. */
import type {IncomingMessage} from 'node:http';
import {isRegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import type {P3PhoneInvitationRequest,P3PhoneInvitationMintRequest} from '../shared/contracts/p3PhoneInvitation.js';
import {parseP3Json} from './p3HttpProtocol.js';
export const P3_PHONE_INVITATION_BODY_LIMIT=2048;
const MINT_KEYS=['targetId','accountRevision','remoteRevision','configurationSha256','recordSha256','providerFingerprint'];
/** 205 S8-c: the second closed shape (Add iPhone with a saved invite client): the five binding keys plus providerFingerprint, no key. */
export function isP3PhoneInvitationMintRequest(request:P3PhoneInvitationRequest|P3PhoneInvitationMintRequest):request is P3PhoneInvitationMintRequest{return Object.hasOwn(request,'providerFingerprint');}
export function parseP3PhoneInvitationRequest(input:unknown):P3PhoneInvitationRequest|P3PhoneInvitationMintRequest{
 const bad=()=>Error('Phone invitation request unavailable.');
 if(!input||typeof input!=='object'||Array.isArray(input))throw bad();const value=structuredClone(input) as Record<string,unknown>;
 if(Object.hasOwn(value,'providerFingerprint')){
  if(Object.keys(value).sort().join(',')!==[...MINT_KEYS].sort().join(',')||!isRegisteredPrincipal(value.targetId)||!['accountRevision','remoteRevision'].every(k=>Number.isSafeInteger(value[k])&&(value[k] as number)>=0&&!Object.is(value[k],-0))||!['configurationSha256','recordSha256','providerFingerprint'].every(k=>typeof value[k]==='string'&&/^[a-f0-9]{64}$/.test(value[k] as string)))throw bad();
  return Object.freeze(value as P3PhoneInvitationMintRequest);
 }
 if(Object.keys(value).sort().join(',')!==['targetId','accountRevision','remoteRevision','configurationSha256','recordSha256','authKey','keyUntil'].sort().join(',')||!isRegisteredPrincipal(value.targetId)||!['accountRevision','remoteRevision','keyUntil'].every(k=>Number.isSafeInteger(value[k])&&(value[k] as number)>=0&&!Object.is(value[k],-0))||!['configurationSha256','recordSha256'].every(k=>typeof value[k]==='string'&&/^[a-f0-9]{64}$/.test(value[k] as string))||typeof value.authKey!=='string'||!value.authKey.startsWith('tskey-auth-')||!/^[\x20-\x7e]{1,128}$/.test(value.authKey))throw bad();
 return Object.freeze(value as P3PhoneInvitationRequest);
}
export async function readP3PhoneInvitationBody(req:IncomingMessage):Promise<unknown>{let count=0;const chunks:Buffer[]=[];for await(const value of req){const b=Buffer.isBuffer(value)?value:Buffer.from(value);count+=b.length;if(count>P3_PHONE_INVITATION_BODY_LIMIT)throw Error('Phone invitation request unavailable.');chunks.push(b);}return parseP3Json(Buffer.concat(chunks),P3_PHONE_INVITATION_BODY_LIMIT,true);}
