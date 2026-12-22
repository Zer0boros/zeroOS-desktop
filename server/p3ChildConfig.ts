import path from 'node:path';

export type P3ChildConfig=Readonly<{serviceId:string;tailnetId:string;selfStableId:string;selfKey:string;directory:string;hostname:string;controlUrl:string}>;
const names=['serviceId','tailnetId','selfStableId','selfKey','directory','hostname','controlUrl'] as const;
const unavailable=()=>Error('P3 child configuration unavailable.');
function text(value:unknown,max:number):value is string{
 return typeof value==='string'&&value.length>0&&Buffer.byteLength(value)<=max&&!/[\x00-\x1f\x7f-\x9f]/.test(value)&&Buffer.from(value).toString()===value;
}
function directory(value:unknown):value is string{return text(value,4096)&&path.isAbsolute(value)&&path.normalize(value)===value;}
export function captureP3ChildConfig(input:P3ChildConfig,serviceId:string):P3ChildConfig{
 try{
  if(!input||Reflect.ownKeys(input).length!==names.length||!names.every(n=>Object.hasOwn(input,n)))throw unavailable();
  const {serviceId: id,tailnetId,selfStableId,selfKey,directory:dir,hostname,controlUrl}=input;
  if(id!==serviceId||!/^srv[a-z2-7]{16}$/.test(id)||!text(tailnetId,128)||!text(selfStableId,64)||
   !text(selfKey,72)||!/^nodekey:[a-f0-9]{64}$/.test(selfKey)||/^nodekey:0{64}$/.test(selfKey)||!directory(dir)||
   !text(hostname,63)||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname)||controlUrl!=='https://controlplane.tailscale.com')throw unavailable();
  return Object.freeze({serviceId:id,tailnetId,selfStableId,selfKey,directory:dir,hostname,controlUrl});
 }catch{throw unavailable();}
}
export function p3SeparateDirectory(selected:string,other:string):void{
 if(!directory(selected)||!directory(other)||selected===other||selected.startsWith(other+path.sep)||other.startsWith(selected+path.sep)||selected===path.sep||other===path.sep)throw unavailable();
}
/** The caller supplies the captured validated value; no extensible/secret fields. */
export function encodeP3ChildConfig(value:P3ChildConfig):Buffer{
 const config=captureP3ChildConfig(value,value.serviceId),parts=names.flatMap(name=>{const bytes=Buffer.from(config[name]),length=Buffer.alloc(2);length.writeUInt16BE(bytes.length);return[length,bytes];});
 const body=Buffer.concat(parts);if(body.length<1||body.length>8192)throw unavailable();
 const length=Buffer.alloc(4);length.writeUInt32BE(body.length);return Buffer.concat([Buffer.from('ZP3CFG1\n'),length,body]);
}
