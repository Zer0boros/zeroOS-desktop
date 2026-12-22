/** Inactive P3 HTTP decoding only; Identity and the native ingress retain all authority. */
import {deviceBytes,deviceCount,deviceDigest,deviceExact,deviceRawKey,deviceService,type DeviceKeyAuthority,type DeviceService} from './deviceKeyCrypto.js';
import {browserPublicKey} from './identityBrowserProof.js';
import {P3_HTTP,type P3ContextServer} from '../shared/contracts/p3Http.js';
export const P3_AUTH_BODY_LIMIT=P3_HTTP.authBodyBytes;
const must=(v:unknown):void=>{if(!v)throw Error('Personal request unavailable.');};
/** Grammar scan preserves duplicate-key evidence before JSON.parse. Content numbers keep existing JSON semantics. */
export function parseP3Json(bytes:Uint8Array,limit=1048576,unsignedIntegers=false):unknown {
 must(bytes.byteLength<=limit);const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);must(!raw.startsWith('\ufeff'));let i=0,depth=0;
 const ws=()=>{while(/[\t\r\n ]/.test(raw[i]??'!'))i++;};
 const string=()=>{const start=i++;while(i<raw.length){const ch=raw[i++];if(ch==='\\'){i++;continue;}if(ch==='"')return JSON.parse(raw.slice(start,i)) as string;}throw Error('Personal request unavailable.');};
 const value=():void=>{ws();must(++depth<=32);const ch=raw[i];
  if(ch==='{'){i++;ws();const keys=new Set<string>();if(raw[i]!=='}')for(;;){must(raw[i]==='"');const key=string();must(!keys.has(key));keys.add(key);ws();must(raw[i++]===':');value();ws();if(raw[i]!==',')break;i++;ws();}must(raw[i++]==='}');}
  else if(ch==='['){i++;ws();if(raw[i]!==']')for(;;){value();ws();if(raw[i]!==',')break;i++;}must(raw[i++ ]===']');}
  else if(ch==='"')string();else{const m=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(raw.slice(i));must(m);i+=m![0].length;if(!['true','false','null'].includes(m![0]))must(unsignedIntegers?/^(?:0|[1-9][0-9]*)$/.test(m![0])&&deviceCount(Number(m![0])):Number.isFinite(Number(m![0])));}depth--;};
 value();ws();must(i===raw.length);return JSON.parse(raw);
}
function headerJSON(value:unknown,max:number):Record<string,unknown>{
 must(typeof value==='string'&&value.length>0&&value.length<=max&&/^[A-Za-z0-9_-]+$/.test(value));const bytes=Buffer.from(value as string,'base64url');must(bytes.toString('base64url')===value);const result=parseP3Json(bytes,max,true);must(result&&typeof result==='object'&&!Array.isArray(result));return result as Record<string,unknown>;
}
export function parseP3ProofHeader(kind:'bootstrap'|'request'|'enrollment',value:unknown):Record<string,unknown>{
 const p=headerJSON(value,kind==='bootstrap'?P3_HTTP.bootstrapHeaderChars:kind==='request'?P3_HTTP.requestProofHeaderChars:P3_HTTP.enrollmentHeaderChars);
 const names=kind==='bootstrap'?['v','serverId','browserKey','at','nonce','body','signature']:kind==='request'?['sessionId','at','nonce','body','signature']:['credentialId','browserKey','at','nonce','signature'];must(deviceExact(p,names)&&deviceCount(p.at));deviceBytes(p.nonce,16);deviceBytes(p.signature,64);
 if(kind==='bootstrap'){must(p.v===1&&typeof p.serverId==='string'&&/^srv[a-z2-7]{16}$/.test(p.serverId)&&deviceDigest(p.body));deviceRawKey(p.browserKey);}
 else if(kind==='request')must(typeof p.sessionId==='string'&&/^s_[A-Za-z0-9_-]{12}$/.test(p.sessionId)&&deviceDigest(p.body));
 else{must(typeof p.browserKey==='string');browserPublicKey(p.browserKey as string);deviceBytes(p.credentialId,16);}
 return p;
}
export function parseP3AuthBody(target:string,value:unknown):Record<string,string>{
 const names=target==='/enroll/begin'?['kind','invitation','browserKey']:target==='/enroll/finish'?['kind','id','publicKey','signature']:target==='/login/begin'?['kind','credentialId']:target==='/login/finish'?['kind','id','signature']:[];
 must(names.length&&deviceExact(value,names));const body=value as Record<string,unknown>;must(body.kind==='device-key'&&Object.values(body).every(v=>typeof v==='string'));
 if(target==='/enroll/begin'){deviceBytes(body.invitation,32);deviceRawKey(body.browserKey);}
 else if(target==='/login/begin')deviceBytes(body.credentialId,16);
 else{deviceBytes(body.id,16);deviceBytes(body.signature,64);if(target==='/enroll/finish')deviceRawKey(body.publicKey);}
 return body as Record<string,string>;
}
export type P3HttpProfile=Readonly<{authority:DeviceKeyAuthority;server:P3ContextServer}>;
export function p3HttpProfile(value:P3HttpProfile,expected:DeviceService|null):P3HttpProfile {
 must(deviceExact(value,['authority','server'])&&value.authority&&typeof value.authority.authorize==='function');const service=deviceService(value.authority.service),server=value.server;
 must(expected&&expected.serverId===service.serverId&&expected.origin===service.origin&&deviceExact(server,['serverId','origin','caPins'])&&server.serverId===service.serverId&&server.origin===service.origin&&deviceExact(server.caPins,['current'])&&typeof server.caPins.current==='string'&&/^sha256:[a-f0-9]{64}$/.test(server.caPins.current));
 return Object.freeze({authority:Object.freeze({service,authorize:value.authority.authorize.bind(value.authority)}),server:Object.freeze({...service,caPins:Object.freeze({current:server.caPins.current})})});
}
