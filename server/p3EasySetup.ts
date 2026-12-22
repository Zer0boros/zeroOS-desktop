/** 205 S8-b (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.1-§5.5): the person's one-day Tailscale API access
 * token, held only in this closure for one Connect request. It is never written, logged, returned, put in an
 * error or in effect text. Fixed API paths only; no listeners, retries or redirects. Every write is a separate method so the
 * Identity owner decides when it may run (read-only inspection before the native confirmation, writes after it). */
import {P3_CONNECT_COPY,validNetworkId,validSetupKey,validP3CleanupDeviceName,type P3Cleanup,type P3CleanupItem,type P3ConnectCode} from '../shared/contracts/p3Setup.js';
import {parseP3Json} from './p3HttpProtocol.js';
import {INVITATION_PROVIDER_LIMITS,decodeInvitationKey,exchange as httpsExchange,type ProviderExchange} from './p3InvitationProvider.js';

/** Fixed message. Optional cleanup names are positively classified, bounded display metadata. */
export class P3ConnectRefusal extends Error{constructor(readonly code:P3ConnectCode,readonly cleanup?:P3Cleanup){super(P3_CONNECT_COPY[code]);}}
const refuse=(code:P3ConnectCode)=>new P3ConnectRefusal(code);
export const serverTag=(serverId:string)=>'tag:zeroos-server-'+serverId;
export const phoneTag=(serverId:string)=>'tag:zeroos-phone-'+serverId;
export const serverKeyDescription=(serverId:string)=>'zeroOS server '+serverId;
export const phoneClientDescription=(serverId:string)=>'zeroOS phones '+serverId;
const SERVER_ID=/^srv[a-z2-7]{16}$/;
/** §5.2: the one whole policy zeroOS writes. Explicit acls (no default allow-all), empty tag owners, phone tag to server tag on tcp 443. */
export function zeroosPolicy(serverId:string){
 if(!SERVER_ID.test(serverId))throw refuse('EV');
 return {tagOwners:{[serverTag(serverId)]:[],[phoneTag(serverId)]:[]},acls:[{action:'accept',src:[phoneTag(serverId)],dst:[serverTag(serverId)+':443']}]};
}
const canonical=(v:unknown):string=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?`[${v.map(canonical).join(',')}]`:`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical((v as Record<string,unknown>)[k])}`).join(',')}}`;
/** The serverId of a policy that is exactly zeroOS's template (P0 item 2: Tailscale's JSON read-back equals it), else null. */
export function zeroosPolicyServerId(value:unknown):string|null{
 const tags=value&&typeof value==='object'&&!Array.isArray(value)?(value as {tagOwners?:unknown}).tagOwners:undefined;
 const first=tags&&typeof tags==='object'&&!Array.isArray(tags)?Object.keys(tags).find(k=>k.startsWith('tag:zeroos-server-')):undefined;
 const id=first?.slice('tag:zeroos-server-'.length);
 return id&&SERVER_ID.test(id)&&canonical(value)===canonical(zeroosPolicy(id))?id:null;
}
const deviceId=(device:Record<string,unknown>)=>typeof device.nodeId==='string'?device.nodeId:device.id;
const exactDeviceTag=(device:Record<string,unknown>)=>Array.isArray(device.tags)&&device.tags.length===1&&typeof device.tags[0]==='string'?device.tags[0]:undefined;
const oldDeviceTag=/^tag:zeroos-(?:server|phone)-srv[a-z2-7]{16}$/;
const oldServerKey=/^zeroOS server srv[a-z2-7]{16}$/;
const oldPhoneClient=/^zeroOS phones srv[a-z2-7]{16}$/;
// A missing or zero timestamp carries no evidence that the credential stopped working.
function keyDateReached(value:unknown,now:number):boolean{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(value))return false;
 const timestamp=Date.parse(value);
 return timestamp>0&&timestamp<=now;
}
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
type Reply={status:number;body:Buffer;etag?:string};
export type TailnetInspection=Readonly<{
 etag:string;policyServerId:string|null;
}>;
export type InviteClient=Readonly<{clientId:string;clientSecret:string}>;
/** `send` is a dependency seam for disposable in-process tests; production uses the fixed HTTPS exchange. */
export function tailnetAdmin(setupKey:unknown,networkId:unknown,send:ProviderExchange=httpsExchange,outer?:AbortSignal){
 if(!validSetupKey(setupKey))throw refuse('E1');
 if(!validNetworkId(networkId))throw refuse('E4');
 const authorization='Bearer '+setupKey,network=encodeURIComponent(networkId);
 /** One bounded request. The reply body is zero-filled by the caller's `use` before return. */
 const call=async<T>(method:'GET'|'POST',path:string,body:unknown,use:(reply:Reply)=>T,headers:Record<string,string>={},form?:string):Promise<T>=>{
  const controller=new AbortController(),abort=()=>controller.abort();outer?.addEventListener('abort',abort,{once:true});if(outer?.aborted)abort();
  const timer=setTimeout(abort,INVITATION_PROVIDER_LIMITS.deadlineMs);
  const bytes=form!==undefined?Buffer.from(form):body===undefined?Buffer.alloc(0):Buffer.from(JSON.stringify(body));let reply:Reply|undefined;
  try{reply=await send({method,path:'/api/v2'+path,headers:{...(form!==undefined?{'content-type':'application/x-www-form-urlencoded'}:{authorization,...(body!==undefined?{'content-type':'application/json'}:{})}),accept:'application/json',...headers},body:bytes,signal:controller.signal});return use(reply);}
  finally{clearTimeout(timer);outer?.removeEventListener('abort',abort);bytes.fill(0);reply?.body.fill(0);}
 };
 const json=(reply:Reply)=>{const v=parseP3Json(reply.body,INVITATION_PROVIDER_LIMITS.responseBytes,true);if(!object(v))throw Error('shape');return v;};
 /** Read-only: a network failure is E7; 401/403 on the key's own network is E2. */
 const read=async(path:string,code:P3ConnectCode='E7')=>{
  let result:{status:number;value?:Record<string,unknown>;etag?:string};
  try{result=await call('GET',path,undefined,r=>({status:r.status,etag:r.etag,...(r.status===200?{value:json(r)}:{})}));}catch{throw refuse('E7');}
  if(result.status===401||result.status===403)throw refuse(code==='E7'?'E2':code);
  if(result.status!==200||!result.value)throw refuse(code);
  return result as {status:200;value:Record<string,unknown>;etag?:string};
 };
 const list=(v:Record<string,unknown>,field:string)=>{const items=v[field];if(!Array.isArray(items)||items.length>256||!items.every(object))throw refuse('E3');return items as Record<string,unknown>[];};
 const keyIds=/^[A-Za-z0-9_-]{1,128}$/;
 const keyDetails=async(item:Record<string,unknown>)=>{
  if(item.keyType!==undefined||typeof item.id!=='string'||!keyIds.test(item.id))return item;
  const detail=(await read('/tailnet/-/keys/'+encodeURIComponent(item.id),'E3')).value;
  if(detail.id!==item.id)throw refuse('E3');
  return detail;
 };
 return Object.freeze({
  /** §5.3: read-only roster checks. A fresh setup never adopts old devices or credentials. */
  async inspect():Promise<TailnetInspection>{
   const own=await read('/tailnet/-/acl');if(typeof own.etag!=='string'||!own.etag)throw refuse('E7');
   const named=await read('/tailnet/'+network+'/acl','E4');if(named.etag!==own.etag)throw refuse('E4');
   const settings=await read('/tailnet/-/settings');if(settings.value.aclsExternallyManagedOn===true)throw refuse('E5');
   const users=list((await read('/tailnet/-/users?type=all')).value,'users');
   if(users.length!==1||!['owner','admin'].includes(String(users[0]!.role))||users[0]!.status!=='active')throw refuse('E3');
   const policyServerId=zeroosPolicyServerId(own.value);
   const leftovers:P3CleanupItem[]=[];
   let foreign=false;
   for(const device of list((await read('/tailnet/-/devices')).value,'devices')){
    const tag=exactDeviceTag(device),id=deviceId(device);
    if(!tag||!oldDeviceTag.test(tag)||typeof id!=='string'||!keyIds.test(id)){foreign=true;continue;}
    const name=[device.name,device.hostname].find(validP3CleanupDeviceName);
    // Without a safe display name, keep the network blocked without echoing any provider data.
    if(!name){foreign=true;continue;}
    leftovers.push({kind:'device',name});
   }
   for(const item of list((await read('/tailnet/-/keys?all=true')).value,'keys')){
    const key=await keyDetails(item);
    const {id,keyType,description:name}=key;
    if(keyType==='api')continue;
    if(typeof id!=='string'||!keyIds.test(id)){foreign=true;continue;}
    if(keyType==='auth'||keyType==='client'){
     const now=Date.now();
     if(key.invalid===true||keyDateReached(key.revoked,now)||keyDateReached(key.expires,now))continue;
    }
    if(typeof name==='string'){
     if(keyType==='auth'&&oldServerKey.test(name)){leftovers.push({kind:'key',name});continue;}
     if(keyType==='client'&&oldPhoneClient.test(name)){leftovers.push({kind:'client',name});continue;}
    }
    foreign=true;
   }
   if(leftovers.length)throw new P3ConnectRefusal(foreign?'E3':'EL',{dedicated:!foreign,items:leftovers});
   if(foreign)throw refuse('E3');
   return Object.freeze({etag:own.etag,policyServerId});
  },
  /** §5.2 step 1, read-only: Tailscale validates the whole proposed file without saving it. */
  async validate(serverId:string){
   let result:{status:number;ok:boolean};
   try{result=await call('POST','/tailnet/-/acl/validate',zeroosPolicy(serverId),r=>({status:r.status,ok:r.status===200&&(r.body.length===0||!('message' in json(r)))}));}catch(e){if(e instanceof P3ConnectRefusal)throw e;throw refuse('E7');}
   if(result.status===401||result.status===403)throw refuse('E2');if(!result.ok)throw refuse('EV');
  },
  /** §5.2 steps 2-4: whole-file write, only with If-Match "ts-default" (untouched) or the ETag of zeroOS's own template. */
  async writePolicy(serverId:string,inspection:TailnetInspection){
   const ifMatch=inspection.policyServerId?inspection.etag:'"ts-default"';let status:number;
   try{status=await call('POST','/tailnet/-/acl',zeroosPolicy(serverId),r=>r.status,{'if-match':ifMatch});}catch{throw refuse('E7');}
   // A conflict preserves the remote policy and leaves the already prepared local slot incomplete.
   if(status===412)throw refuse('E6');
   if(status===401||status===403)throw refuse('E2');if(status!==200)throw refuse('E7');
  },
  /** §5.4: one-off, preauthorized, non-ephemeral, only the server tag, 3600 s, decoded as strictly as a phone key. */
  async mintServerKey(serverId:string):Promise<{keyId:string;key:string}>{
   const tag=serverTag(serverId);let result:ReturnType<typeof decodeInvitationKey>;
   try{result=await call('POST','/tailnet/-/keys',{keyType:'auth',capabilities:{devices:{create:{reusable:false,ephemeral:false,preauthorized:true,tags:[tag]}}},expirySeconds:3600,description:serverKeyDescription(serverId)},r=>decodeInvitationKey(r,tag,Date.now()));}catch{throw refuse('E9');}
   if(result.state!=='issued')throw refuse('E9');
   return {keyId:result.keyId,key:result.key};
  },
  /** §5.5: the invite client (auth_keys + devices:core, exactly the phone tag), proven by one token exchange; no key is minted. */
  async createInviteClient(serverId:string):Promise<InviteClient>{
   const tag=phoneTag(serverId),scopes=['auth_keys','devices:core'];
   let client:InviteClient|undefined;
   try{client=await call('POST','/tailnet/-/keys',{keyType:'client',scopes,tags:[tag],description:phoneClientDescription(serverId)},r=>{
    if(r.status!==200)return undefined;const v=json(r);
    if(typeof v.id!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(v.id)||typeof v.key!=='string'||!/^tskey-client-[!-~]{1,500}$/.test(v.key))return undefined;
    if(v.scopes!==undefined&&canonical(v.scopes)!==canonical(scopes)||v.tags!==undefined&&canonical(v.tags)!==canonical([tag]))return undefined;
    return Object.freeze({clientId:v.id,clientSecret:v.key});
   });}catch{throw refuse('E9');}
   if(!client)throw refuse('E9');
   let proven=false;
   try{proven=await call('POST','/oauth/token',undefined,r=>{if(r.status!==200)return false;const v=json(r);return typeof v.access_token==='string'&&/^[!-~]{1,4096}$/.test(v.access_token)&&v.token_type==='Bearer'&&typeof v.expires_in==='number'&&v.expires_in>0;},{},new URLSearchParams({grant_type:'client_credentials',client_id:client.clientId,client_secret:client.clientSecret,scope:'auth_keys',tags:tag}).toString());}catch{proven=false;}
   if(!proven)throw refuse('E9');
   return client;
  },
 });
}
export type TailnetAdmin=ReturnType<typeof tailnetAdmin>;
