/** One-shot local command owner; no environment activation, SDK networking or retry. */
import {spawn} from 'node:child_process';
import {captureP3ChildConfig,encodeP3ChildConfig,type P3ChildConfig} from './p3ChildConfig.js';
import {p3Executable,verifyP3Executable,retireP3Child,P3RetirementUnavailable,type P3Executable} from './p3NativePeer.js';
import path from 'node:path';
export type P3SetupRequest=Readonly<{operation:'prepare';directory:string}|{operation:'renew-leaf';directory:string}|{operation:'check-state';config:P3ChildConfig}|{operation:'capture-state';config:P3ChildConfig;destination:number}>;
const unavailable=()=>Error('P3 setup unavailable.');
export async function runP3Setup(selected:P3Executable,request:P3SetupRequest):Promise<'prepared'|'state-checked'|'state-captured'|'leaf-renewed'>{
 const pin=p3Executable(selected);let body:string,expected:'prepared'|'state-checked'|'state-captured'|'leaf-renewed',destination:number|undefined;
 if((request?.operation==='prepare'||request?.operation==='renew-leaf')&&Object.keys(request).sort().join(',')==='directory,operation'&&typeof request.directory==='string'&&path.isAbsolute(request.directory)&&path.normalize(request.directory)===request.directory&&Buffer.byteLength(request.directory)<=4096&&!/[\x00-\x1f\x7f-\x9f]/.test(request.directory)){
  body=JSON.stringify({operation:request.operation,directory:request.directory});expected=request.operation==='prepare'?'prepared':'leaf-renewed';
 }else if(request?.operation==='check-state'&&Object.keys(request).sort().join(',')==='config,operation'){
  body=JSON.stringify({operation:'check-state',config:encodeP3ChildConfig(captureP3ChildConfig(request.config,request.config.serviceId)).toString('base64url')});expected='state-checked';
 }else if(request?.operation==='capture-state'&&Object.keys(request).sort().join(',')==='config,destination,operation'&&Number.isSafeInteger(request.destination)&&request.destination>=3){
  body=JSON.stringify({operation:'capture-state',config:encodeP3ChildConfig(captureP3ChildConfig(request.config,request.config.serviceId)).toString('base64url')});expected='state-captured';destination=request.destination;
 }else throw unavailable();
 if(Buffer.byteLength(body)>8192)throw unavailable();await verifyP3Executable(pin);
 const child=spawn(pin.path,[],{stdio:destination===undefined?['pipe','pipe','pipe']:['pipe','pipe','pipe',destination],env:{PATH:'/usr/bin:/bin'}});
 const {stdin,stdout,stderr}=child;
 if(!stdin||!stdout||!stderr){await retireP3Child(child);throw unavailable();}
 let failure:unknown,result:'prepared'|'state-checked'|'state-captured'|'leaf-renewed'|undefined;
 try{result=await new Promise((resolve,reject)=>{
  let output=Buffer.alloc(0),errorBytes=0,failed=false;
  const fail=()=>{failed=true;reject(unavailable());};
  const timer=setTimeout(fail,10_000);
  child.once('error',fail);stdin.on('error',fail);
  stdout.on('data',(bytes:Buffer)=>{if(output.length+bytes.length>1024){fail();return;}output=Buffer.concat([output,bytes]);});
  stderr.on('data',(bytes:Buffer)=>{errorBytes+=bytes.length;if(errorBytes>1024)fail();});
  child.once('close',code=>{clearTimeout(timer);if(failed||code!==0||errorBytes!==0||output.toString()!==expected+'\n')fail();else resolve(expected);});
  stdin.end(body);
 });}catch(e){failure=e;}finally{
  try{await retireP3Child(child);}catch{failure=new P3RetirementUnavailable();}
  stdin.destroy();stdout.destroy();stderr.destroy();
 }
 if(failure!==undefined)throw failure;if(!result)throw unavailable();return result;
}
