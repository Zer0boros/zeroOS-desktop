/** One-shot supplied-key process owner; no network fallback, key persistence or retry. */
import {spawn} from 'node:child_process';
import type {Duplex} from 'node:stream';
import type {IncomingMessage} from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {p3Executable,verifyP3Executable,retireP3Child,P3RetirementUnavailable,type P3Executable} from './p3NativePeer.js';
import {captureP3ChildConfig,type P3ChildConfig} from './p3ChildConfig.js';
import {parseP3Json} from './p3HttpProtocol.js';
export const P3_ENROLLMENT_LIMIT=8192;
export type P3EnrollmentReservation=Readonly<{schema:1;storeId:string;serverId:string;generation:string;expectedTailnetId:string;hostname:string}>;
export type P3EnrollmentRequest=P3EnrollmentReservation&Readonly<{directory:string;reservationBase64url:string;authKey:string}>;
export type P3EnrollmentReceipt=Readonly<{device:string;inode:string;sha256:string}>;
const unavailable=()=>Error('P3 node enrollment not confirmed.');
const must=(ok:unknown):void=>{if(!ok)throw unavailable();};
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&Buffer.byteLength(v)>0&&Buffer.byteLength(v)<=max&&!/[\x00-\x1f\x7f-\x9f]/.test(v);
export function parseP3EnrollmentReservation(bytes:Uint8Array):P3EnrollmentReservation{
 const v=parseP3Json(bytes,1024,true);must(exact(v,['schema','storeId','serverId','generation','expectedTailnetId','hostname']));const x=v as P3EnrollmentReservation;
 must(x.schema===1&&typeof x.storeId==='string'&&x.storeId.length>0&&x.storeId.length<=80&&typeof x.serverId==='string'&&/^srv[a-z2-7]{16}$/.test(x.serverId)&&typeof x.generation==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x.generation)&&text(x.expectedTailnetId,128)&&x.hostname==='zeroos-'+x.serverId);return Object.freeze({...x});
}
export function encodeP3Enrollment(value:P3EnrollmentRequest):Buffer{
 must(exact(value,['schema','directory','storeId','serverId','generation','expectedTailnetId','hostname','reservationBase64url','authKey']));
 must(text(value.directory,4096)&&path.isAbsolute(value.directory)&&path.normalize(value.directory)===value.directory&&typeof value.authKey==='string'&&value.authKey.length<=512&&/^tskey-auth-[A-Za-z0-9_-]+$/.test(value.authKey));
 must(typeof value.reservationBase64url==='string'&&/^[A-Za-z0-9_-]+$/.test(value.reservationBase64url));const reserved=Buffer.from(value.reservationBase64url,'base64url');must(reserved.toString('base64url')===value.reservationBase64url);const reservation=parseP3EnrollmentReservation(reserved);
 for(const key of Object.keys(reservation) as (keyof P3EnrollmentReservation)[])must(value[key]===reservation[key]);
 const body=Buffer.from(JSON.stringify(value));must(body.length<=P3_ENROLLMENT_LIMIT);const header=Buffer.alloc(12);header.write('ZP3ENR1\n');header.writeUInt32BE(body.length,8);return Buffer.concat([header,body]);
}
export async function readP3EnrollmentBody(req:IncomingMessage):Promise<unknown>{let count=0;const chunks:Buffer[]=[];for await(const value of req){const b=Buffer.isBuffer(value)?value:Buffer.from(value);count+=b.length;must(count<=P3_ENROLLMENT_LIMIT);chunks.push(b);}return parseP3Json(Buffer.concat(chunks),P3_ENROLLMENT_LIMIT,true);}
function result(raw:Buffer,request:P3EnrollmentRequest){
 must(raw.length>0&&raw.length<=4096&&raw.at(-1)===10);const v=parseP3Json(raw,4096,true);must(exact(v,['schema','node','reservation']));const x=v as {schema:number;node:Omit<P3ChildConfig,'directory'|'serviceId'>;reservation:P3EnrollmentReceipt};must(x.schema===1&&exact(x.node,['tailnetId','selfStableId','selfKey','hostname','controlUrl'])&&exact(x.reservation,['device','inode','sha256']));
 const config=captureP3ChildConfig({...x.node,directory:request.directory,serviceId:request.serverId},request.serverId);must(config.tailnetId===request.expectedTailnetId&&config.hostname===request.hostname);
 for(const key of ['device','inode'] as const){const value=x.reservation[key];must(typeof value==='string'&&/^(?:0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=0xffff_ffff_ffff_ffffn&&(key!=='inode'||BigInt(value)>0n));}
 must(x.reservation.sha256===createHash('sha256').update(Buffer.from(request.reservationBase64url,'base64url')).digest('hex'));
 const {directory:_directory,serviceId:_service,...node}=config;return Object.freeze({node:Object.freeze(node),reservation:Object.freeze({...x.reservation})});
}
export async function runP3Enrollment(selected:P3Executable,input:P3EnrollmentRequest,signal:AbortSignal|undefined,check:()=>void,controlDirectory:string){
 const pin=p3Executable(selected),request=Object.freeze({...input}),frame=encodeP3Enrollment(request);if(signal?.aborted)throw unavailable();await verifyP3Executable(pin);check();if(signal?.aborted)throw unavailable();
 // The SDK evaluates LogsDir even when logtail is omitted. Never inherit the release cwd.
 must(typeof controlDirectory==='string'&&path.isAbsolute(controlDirectory)&&path.normalize(controlDirectory)===controlDirectory);
 const control=fs.lstatSync(controlDirectory);
 must(control.isDirectory()&&!control.isSymbolicLink()&&control.uid===process.getuid?.()&&(control.mode&0o7777)===0o700&&fs.realpathSync(controlDirectory)===controlDirectory);
 const child=spawn(pin.path,[],{cwd:controlDirectory,stdio:['ignore','pipe','pipe','ignore','pipe'],env:{PATH:'/usr/bin:/bin',TS_LOGS_DIR:controlDirectory}}),channel=child.stdio[4] as Duplex;
 let failure:unknown,raw:Buffer|undefined;
 try{raw=await new Promise<Buffer>((resolve,reject)=>{
  const chunks:Buffer[]=[];let bytes=0,failed=false;
  const fail=()=>{failed=true;channel.destroy();reject(unavailable());};const timer=setTimeout(fail,60_000);const abort=()=>fail();signal?.addEventListener('abort',abort,{once:true});
  const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
  child.once('error',()=>{cleanup();fail();});channel.on('error',fail);child.stdout!.on('data',fail);child.stderr!.on('data',fail);
  channel.on('data',(b:Buffer)=>{bytes+=b.length;if(bytes>4096){fail();return;}chunks.push(b);});
  child.once('close',code=>{cleanup();if(failed||code!==0||signal?.aborted)fail();else resolve(Buffer.concat(chunks));});
  channel.write(frame,error=>{if(error)fail();});if(signal?.aborted)fail();
 });}catch(error){failure=error;}finally{try{await retireP3Child(child);}catch{failure=new P3RetirementUnavailable();}channel.destroy();child.stdout!.destroy();child.stderr!.destroy();}
 if(failure!==undefined)throw failure;if(!raw||signal?.aborted)throw unavailable();check();return result(raw,request);
}
