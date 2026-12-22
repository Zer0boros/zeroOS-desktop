/** Fixed Tailscale API adapter. No listeners, retries, redirects, SDK startup or credential logging. */
import https from 'node:https';
import {parseP3Json} from './p3HttpProtocol.js';
export type InvitationProviderBinding=Readonly<{storeId:string;serverId:string;origin:string;tailnetId:string;caPin:string;configurationSha256:string;custodySha256:string;providerSha256:string}>;
export type InvitationKeyResult={state:'not-issued'}|{state:'unknown';keyId:string|null;keyUntil:number|null}|{state:'issued';keyId:string;keyUntil:number;key:string};
/** 69169 N2: the outcome of one tailnet node deletion. Closed; never carries the node, the reply or an error text. */
export type NodeRemovalResult='removed'|'not-found'|'refused'|'failed';
export type InvitationProvider=Readonly<{binding:InvitationProviderBinding;check():void;issue(check:()=>void,signal?:AbortSignal):Promise<InvitationKeyResult>;revoke(keyId:string,onConfirmed?:()=>void):Promise<boolean>;
  /** Confirm only known receipt IDs during an explicit settings change. No revocations or retries. */
  verifyRevoked?(ids:readonly string[],authority:()=>void,signal?:AbortSignal):Promise<boolean>;
  revocationAuthorized?(receipt:Readonly<{operationId:string;keyId:string;binding:InvitationProviderBinding}>):boolean;
  /** 69169 N2 (behind ZEROOS_P3_REMOVE_TAILNET_NODE, off by default): one DELETE of a removed phone's node by its stored stable ID. No retry. */
  removeDevice?(stableId:string,checkAuthority?:()=>void):Promise<NodeRemovalResult>}>;
export const INVITATION_PROVIDER_LIMITS=Object.freeze({deadlineMs:10000,responseBytes:65536,keySeconds:86400});
/** etag (205 S8-b): the response's ETag header, read only by the Connect policy write (If-Match). */
type Reply={status:number;body:Buffer;etag?:string};
export type ProviderRequest=Readonly<{method:'GET'|'POST'|'DELETE';path:string;headers:Readonly<Record<string,string>>;body:Buffer;signal:AbortSignal}>;
export type ProviderExchange=(request:ProviderRequest)=>Promise<Reply>;
/** Settle only once the owned request closes, including on timeout/cancel. Never resolve a late socket. */
export const exchange:ProviderExchange=input=>new Promise((resolve,reject)=>{
 let result:Reply|undefined,failed=false,size=0;const chunks:Buffer[]=[];
 const req=https.request({protocol:'https:',hostname:'api.tailscale.com',port:443,path:input.path,method:input.method,agent:false,headers:{...input.headers,'content-length':String(input.body.length)},signal:input.signal},res=>{
  res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>INVITATION_PROVIDER_LIMITS.responseBytes){failed=true;req.destroy();}else chunks.push(chunk);});
  res.on('error',()=>{failed=true;req.destroy();});
  res.on('end',()=>{if(res.complete&&!failed)result={status:res.statusCode??0,body:Buffer.concat(chunks),...(typeof res.headers?.etag==='string'?{etag:res.headers.etag}:{})};else failed=true;});
 });
 req.on('error',()=>{failed=true;});
 req.on('close',()=>{chunks.forEach(b=>b.fill(0));if(result)resolve(result);else reject(Error('Provider exchange unconfirmed.'));});
 req.end(input.body);
});
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const keyId=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
function json(reply:Reply):Record<string,unknown>{if(reply.body.length>INVITATION_PROVIDER_LIMITS.responseBytes)throw Error('bounded');const value=parseP3Json(reply.body,INVITATION_PROVIDER_LIMITS.responseBytes,true);if(!object(value))throw Error('shape');return value;}
/** An established key ID survives an invalid expiry/tag/property response so its owner can compensate exactly. */
export function decodeInvitationKey(reply:Reply,tag:string,now:number):InvitationKeyResult{
 let id:string|null=null,until:number|null=null;
 try{if(reply.status!==200)return {state:'unknown',keyId:null,keyUntil:null};const v=json(reply);if(keyId(v.id))id=v.id;if(id&&typeof v.expires==='string'){const t=Date.parse(v.expires);if(Number.isSafeInteger(t)&&t>0)until=t;}
  const caps=v.capabilities,devices=object(caps)?caps.devices:null,create=object(devices)?devices.create:null;
  if(reply.status!==200||!id||!until||until<=now+300000||until>now+90*86400000||typeof v.key!=='string'||!/^tskey-auth-[!-~]{1,117}$/.test(v.key)||!object(create)||create.reusable!==false||create.ephemeral!==false||create.preauthorized!==true||!Array.isArray(create.tags)||create.tags.length!==1||create.tags[0]!==tag)return {state:'unknown',keyId:id,keyUntil:until};
  return {state:'issued',keyId:id,keyUntil:until,key:v.key};
 }catch{return {state:'unknown',keyId:id,keyUntil:until};}
}
// GET may report an expired key as invalid too. Demand an explicit, nonzero
// revocation time. A missing record (even a JSON 404) is never positive proof.
function utcTime(value:unknown):number{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))return NaN;
 const time=Date.parse(value);
 return time>0&&new Date(time).toISOString().slice(0,19)===value.slice(0,19)?time:NaN;
}
const keyFields=new Set(['id','keyType','invalid','created','expires','revoked','capabilities','description','userId','updated','tailnetId','clientId','oauthClientId']);
function revokedPhoneKey(reply:Reply,id:string,tailnetId:string,tag:string,clientId:string):boolean{
 if(reply.status!==200)return false;
 const v=json(reply);
 if(!Object.keys(v).every(k=>keyFields.has(k))||v.id!==id||v.keyType!=='auth'||v.invalid!==true)return false;
 // OAuth authenticates the selected client. userId is not the OAuth ID. The
 // caller separately binds each historical receipt to that client's custody.
 if('tailnetId' in v&&v.tailnetId!==tailnetId||'clientId' in v&&v.clientId!==clientId||'oauthClientId' in v&&v.oauthClientId!==clientId)return false;
 const created=utcTime(v.created),revoked=utcTime(v.revoked);
 if(!(created<=revoked&&revoked<=Date.now()&&created<utcTime(v.expires)))return false;
 const caps=v.capabilities,devices=object(caps)?caps.devices:null,create=object(devices)?devices.create:null;
 return object(caps)&&Object.keys(caps).length===1&&object(devices)&&Object.keys(devices).length===1&&
  object(create)&&Object.keys(create).length===4&&create.reusable===false&&create.ephemeral===false&&create.preauthorized===true&&
  Array.isArray(create.tags)&&create.tags.length===1&&create.tags[0]===tag;
}
/** `send` is a dependency seam for disposable in-process tests; production always uses the fixed HTTPS exchange above. */
export function createInvitationProvider(binding:InvitationProviderBinding,credentials:Readonly<{clientId:string;clientSecret:string;tag:string}>,check:()=>void,send:ProviderExchange=exchange):InvitationProvider{
 const publicBinding=Object.freeze({...binding}),secret=Object.freeze({...credentials});let busy=false;
 if(!/^[A-Za-z0-9_-]{1,256}$/.test(secret.clientId)||!/^tskey-client-[!-~]{1,500}$/.test(secret.clientSecret)||secret.tag!=='tag:zeroos-phone-'+publicBinding.serverId||!publicBinding.tailnetId||publicBinding.tailnetId.length>128)throw Error('Phone invitation provider unavailable.');
 const run=async<T>(work:(signal:AbortSignal)=>Promise<T>,signal?:AbortSignal):Promise<T>=>{
  const controller=new AbortController(),abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  const timer=setTimeout(abort,INVITATION_PROVIDER_LIMITS.deadlineMs);
  try{return await work(controller.signal);}finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
 };
 const token=async(signal:AbortSignal,scope:'auth_keys'|'devices:core'='auth_keys',verifyClient=false)=>{
  check();if(signal.aborted)throw Error('ended');const body=Buffer.from(new URLSearchParams({grant_type:'client_credentials',client_id:secret.clientId,client_secret:secret.clientSecret,scope,...(scope==='auth_keys'?{tags:secret.tag}:{})}).toString());let reply:Reply|undefined;
  try{reply=await send({method:'POST',path:'/api/v2/oauth/token',headers:{'content-type':'application/x-www-form-urlencoded'},body,signal});const v=json(reply);
   if(verifyClient&&('client_id' in v&&v.client_id!==secret.clientId||'clientId' in v&&v.clientId!==secret.clientId))throw Error('token');
   if(reply.status!==200||typeof v.access_token!=='string'||!/^[!-~]{1,4096}$/.test(v.access_token)||v.token_type!=='Bearer'||typeof v.expires_in!=='number'||v.expires_in<=0)throw Error('token');return v.access_token;
  }finally{body.fill(0);reply?.body.fill(0);}
 };
 return Object.freeze({binding:publicBinding,check,
  async issue(authority,signal){if(busy)return {state:'not-issued'};busy=true;let dispatched=false;
   try{return await run(async active=>{authority();check();const access=await token(active);authority();check();if(active.aborted)throw Error('ended');
    const body=Buffer.from(JSON.stringify({capabilities:{devices:{create:{reusable:false,ephemeral:false,preauthorized:true,tags:[secret.tag]}}},expirySeconds:INVITATION_PROVIDER_LIMITS.keySeconds}));let reply:Reply|undefined;
    try{dispatched=true;reply=await send({method:'POST',path:'/api/v2/tailnet/'+encodeURIComponent(publicBinding.tailnetId)+'/keys',headers:{authorization:'Bearer '+access,'content-type':'application/json'},body,signal:active});return decodeInvitationKey(reply,secret.tag,Date.now());}finally{body.fill(0);reply?.body.fill(0);}
   },signal);}catch{return dispatched?{state:'unknown',keyId:null,keyUntil:null}:{state:'not-issued'};}finally{busy=false;}
  },
  async verifyRevoked(ids,authority,signal){
   // Bound even an all-history read to the combined receipt limits and one shared deadline.
   if(busy||!Array.isArray(ids)||!ids.length||ids.length>4096+32+256||!keyId(publicBinding.tailnetId)||publicBinding.tailnetId==='-')return false;
   busy=true;
   try{
    const batch=[...ids];
    if(!batch.every(keyId)||new Set(batch).size!==batch.length)return false;
    return await run(async active=>{
     const guard=()=>{check();authority();if(active.aborted)throw Error('ended');};
     guard();
     const access=await token(active,'auth_keys',true);
     const path='/api/v2/tailnet/'+encodeURIComponent(publicBinding.tailnetId)+'/keys/';
     for(const id of batch){
      guard();
      const headers={authorization:'Bearer '+access};
      let reply:Reply|undefined;
      try{
       reply=await send({method:'GET',path:path+encodeURIComponent(id),headers,body:Buffer.alloc(0),signal:active});
       if(!revokedPhoneKey(reply,id,publicBinding.tailnetId,secret.tag,secret.clientId))return false;
      }finally{headers.authorization='';reply?.body.fill(0);}
     }
     guard();
     return true;
    },signal);
   }catch{return false;}finally{busy=false;}
  },
  async removeDevice(stableId,checkAuthority){
   if(typeof stableId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(stableId))return 'failed';
   try{return await run(async active=>{checkAuthority?.();check();const access=await token(active,'devices:core');check();if(active.aborted)throw Error('ended');
    checkAuthority?.();
    const reply=await send({method:'DELETE',path:'/api/v2/device/'+encodeURIComponent(stableId),headers:{authorization:'Bearer '+access},body:Buffer.alloc(0),signal:active});
    try{
     if(reply.status===200)return 'removed';
     if(reply.status===404)return !checkAuthority||typeof json(reply).message==='string'?'not-found':'failed';
     return reply.status===401||reply.status===403?'refused':'failed';
    }finally{reply.body.fill(0);}
   });}catch{return 'failed';}
  },
  async revoke(id,onConfirmed){
   if(!keyId(id))return false;
   try{return await run(async active=>{
    check();const access=await token(active);check();if(active.aborted)throw Error('ended');
    const reply=await send({method:'DELETE',path:'/api/v2/tailnet/'+encodeURIComponent(publicBinding.tailnetId)+'/keys/'+encodeURIComponent(id),headers:{authorization:'Bearer '+access},body:Buffer.alloc(0),signal:active});
    try{
     if(reply.body.length>INVITATION_PROVIDER_LIMITS.responseBytes)return false;
     // Single-use auth keys can be absent by the time this exact authenticated DELETE runs.
     // An exact absence can stop retries for this process. It cannot be
     // used to certify a deletion when changing the saved invitation client.
     if(reply.status===200){check();onConfirmed?.();return true;}
     if(reply.status!==404)return false;
     const missing=json(reply);
     return Object.keys(missing).length===1&&missing.message==='key not found';
    }finally{reply.body.fill(0);}
   });}catch{return false;}
  }
 });
}
