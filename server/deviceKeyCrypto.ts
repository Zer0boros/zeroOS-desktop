/** Pure P3 cryptography/shape checks. Identity alone owns challenges, credentials and admission. */
import {createHash, createPublicKey, verify} from 'node:crypto';
import {browserPublicKey} from './identityBrowserProof.js';
export type DeviceService = Readonly<{serverId:string;origin:string}>;
export type DevicePeer = Readonly<{stableId:string;nodeKey:string;tag:string}>;
export type DeviceBinding = DeviceService & DevicePeer;
/** Trusted composition only; the transport owner recognizes opaque issued handles. No default implementation exists. */
export type DeviceKeyAuthority = {readonly service:DeviceService; authorize(handle:unknown): (DevicePeer & {valid():boolean; linkValid?():boolean}) | null};
export const deviceHash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
export function deviceMust(value:unknown):asserts value {if(!value)throw Error('Device request unavailable.');}
export function deviceExact(v:unknown,keys:readonly string[]):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');}
export const deviceCount=(v:unknown):v is number=>Number.isSafeInteger(v)&&(v as number)>=0;
export const deviceDigest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function deviceBytes(v:unknown,size:number):Buffer {
 deviceMust(typeof v==='string'&&v.length===Math.ceil(size*4/3)&&/^[A-Za-z0-9_-]+$/.test(v));
 const b=Buffer.from(v,'base64url');deviceMust(b.length===size&&b.toString('base64url')===v);return b;
}
export function deviceService(v:unknown):DeviceService {
 deviceMust(deviceExact(v,['serverId','origin'])&&typeof v.serverId==='string'&&/^srv[a-z2-7]{16}$/.test(v.serverId)&&typeof v.origin==='string');
 const match=/^https:\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$/.exec(v.origin);deviceMust(match&&match[1].length<=253&&match[1].includes('.')&&!/^\d+(?:\.\d+){3}$/.test(match[1])&&match[1].split('.').every(s=>s.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s)));
 return Object.freeze({serverId:v.serverId,origin:v.origin});
}
export function devicePeer(v:unknown,serverId:string):DevicePeer {
 deviceMust(deviceExact(v,['stableId','nodeKey','tag'])&&typeof v.stableId==='string'&&Buffer.byteLength(v.stableId)>=1&&Buffer.byteLength(v.stableId)<=64&&!/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(v.stableId)&&typeof v.nodeKey==='string'&&/^nodekey:[a-f0-9]{64}$/.test(v.nodeKey)&&v.tag==='tag:zeroos-phone-'+serverId);
 return Object.freeze({stableId:v.stableId,nodeKey:v.nodeKey,tag:v.tag});
}
const SPKI_PREFIX=Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200','hex');
export function deviceRawKey(spki:unknown):string {
 const bytes=deviceBytes(spki,91);deviceMust(bytes.subarray(0,26).equals(SPKI_PREFIX));const raw=bytes.subarray(26).toString('base64url');browserPublicKey(raw);return raw;
}
export function deviceSPKI(raw:string):string {browserPublicKey(raw);return Buffer.concat([SPKI_PREFIX,Buffer.from(raw,'base64url')]).toString('base64url');}
export function deviceLP(fields:readonly(string|Uint8Array)[]):Buffer {
 const out:Buffer[]=[];for(const field of fields){const bytes=typeof field==='string'?Buffer.from(field):Buffer.from(field);deviceMust(bytes.length<=65535);const size=Buffer.alloc(2);size.writeUInt16BE(bytes.length);out.push(size,bytes);}return Buffer.concat(out);
}
export function verifyDeviceSignature(spki:string,signature:string,message:Uint8Array):boolean {
 try{deviceRawKey(spki);return verify('sha256',message,{key:createPublicKey({key:deviceBytes(spki,91),format:'der',type:'spki'}),dsaEncoding:'ieee-p1363'},deviceBytes(signature,64));}catch{return false;}
}
export type DeviceBootstrap={v:1;serverId:string;browserKey:string;at:number;nonce:string;body:string;signature:string};
export function deviceBootstrapMessage(service:DeviceService,target:'/enroll/begin'|'/login/begin',proof:Omit<DeviceBootstrap,'signature'>):Buffer {
 deviceRawKey(proof.browserKey);deviceMust(deviceCount(proof.at)&&deviceDigest(proof.body));
 return deviceLP(['zeroos-bootstrap-v1',service.serverId,deviceBytes(proof.browserKey,91),'POST',service.origin+target,'application/json',Buffer.from(proof.body,'hex'),String(proof.at),deviceBytes(proof.nonce,16)]);
}
export function verifyDeviceBootstrap(service:DeviceService,target:'/enroll/begin'|'/login/begin',rawBody:string,proof:unknown,now:number):DeviceBootstrap {
 deviceMust(typeof rawBody==='string'&&Buffer.byteLength(rawBody)<=8192&&deviceExact(proof,['v','serverId','browserKey','at','nonce','body','signature'])&&proof.v===1&&proof.serverId===service.serverId&&typeof proof.browserKey==='string'&&typeof proof.signature==='string'&&deviceCount(proof.at)&&Math.abs(now-proof.at)<=30000&&proof.body===deviceHash(rawBody));
 const p=proof as DeviceBootstrap;deviceMust(verifyDeviceSignature(p.browserKey,p.signature,deviceBootstrapMessage(service,target,p)));return p;
}
export function deviceEnrollmentMessage(v:{serverId:string;ceremonyId:string;challenge:string;invitationId:string;publicKeySPKI:string;proofKey:string}):Buffer {
 deviceRawKey(v.publicKeySPKI);return deviceLP(['zeroos-enrol-v1',v.serverId,v.ceremonyId,deviceBytes(v.challenge,32),v.invitationId,deviceBytes(v.publicKeySPKI,91),deviceBytes(deviceSPKI(v.proofKey),91)]);
}
export function deviceLoginMessage(v:{serverId:string;id:string;credentialId:string;challenge:string;nonce:string}):Buffer {return deviceLP(['zeroos-login-v1',v.serverId,v.id,v.credentialId,deviceBytes(v.challenge,32),deviceBytes(v.nonce,16)]);}
export function sameDeviceBinding(a:DeviceBinding,b:DeviceBinding):boolean{return a.serverId===b.serverId&&a.origin===b.origin&&a.stableId===b.stableId&&a.nodeKey===b.nodeKey&&a.tag===b.tag;}
