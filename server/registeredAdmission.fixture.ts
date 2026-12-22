// Synthetic keys/transport only; actual guarded handler, verifier, Identity and canonical owners.
import test from 'node:test';
import type {PersonalImageEngine} from './personalImagine.js';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {generateKeyPairSync,randomBytes,createHash,sign} from 'node:crypto';
import {privateListenerFixture} from './privateListener.fixture.js';
import {createPrivateHandler,type PersonalReplyProvider} from './privateListener.js';
import {PRIVATE_HOST,PRIVATE_ORIGIN} from './privateRequestGuard.js';
import {browserProofMessage} from '../shared/contracts/identityProof.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import type {IdentityRuntimeOptions,RegisteredAccount} from './identity.js';
import type {ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';
export async function registeredAdmissionFixture(t:test.TestContext,provider?:PersonalReplyProvider,extra:Partial<IdentityRuntimeOptions>={},initialNames:readonly string[]=['Synthetic A','Synthetic B'],imageEngine?:PersonalImageEngine){
 const f=await privateListenerFixture(t,extra,provider),accounts:RegisteredAccount[]=[];
 for(const name of initialNames){const a=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:name,expectedRevision:f.identity.snapshot()!.revision});accounts.push(f.identity.snapshot()!.accounts.find(row=>row.id===a.id) as RegisteredAccount);}
 let handlerIdentity=f.identity,handler=createPrivateHandler(handlerIdentity,f.binding,{'/':'synthetic','/personal.js':'','/personal.css':''},provider,{imageEngine});
 const client=(principal:ContentPrincipal)=>{
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=keys.publicKey.export({format:'jwk'}),browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');
  let cookie='',sessionId='',counter=0;const envelope=()=>(f.identity.snapshot()!.accounts.find(a=>a.id===principal) as RegisteredAccount).remote; // ruling 16: registered rows only
  const auth=authenticatorFixture(envelope().userHandle);
  const proof=(method:string,target:string,raw:string)=>{const p={sessionId,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:createHash('sha256').update(raw).digest('hex')};return Buffer.from(JSON.stringify({...p,signature:sign('sha256',Buffer.from(browserProofMessage(p,{method,url:PRIVATE_ORIGIN+target,contentType:method==='GET'?'':'application/json',filename:''})),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')})).toString('base64url');};
  async function request(method:string,target:string,body:unknown={},signed=true,extraHeaders:Record<string,string>={}){
   const raw=method==='GET'?'':JSON.stringify(body),headers={host:PRIVATE_HOST,origin:PRIVATE_ORIGIN,...(method==='GET'?{}:{'content-type':'application/json','content-length':String(Buffer.byteLength(raw)),'x-zeroos-personal':'1'}),...(cookie?{cookie}:{}),...(signed?{'x-zeroos-proof':proof(method,target,raw)}:{}),...extraHeaders};
   const req=Object.assign(Readable.from(raw?[Buffer.from(raw)]:[]),{method,url:target,headers,rawHeaders:Object.entries(headers).flat()}) as IncomingMessage;
   let status=0,text='';const responseHeaders:Record<string,string>={};const res=Object.assign(new EventEmitter(),{writableEnded:false,destroy:()=>{res.emit('close');return res;},setHeader:(k:string,v:string)=>{responseHeaders[k]=v;},writeHead:(s:number,h:Record<string,string>)=>{status=s;Object.assign(responseHeaders,h);},end:(s:string)=>{text=s;}}) as unknown as ServerResponse;
   if(handlerIdentity!==f.identity){handlerIdentity=f.identity;handler=createPrivateHandler(handlerIdentity,f.binding,{'/':'synthetic','/personal.js':'','/personal.css':''},provider,{imageEngine});}
   await handler(req,res);return {status,text,value:text?JSON.parse(text):null,headers:responseHeaders};
  }
  const toolRequest=async(method:string,path:string,body:unknown={},expectedRevision?:number)=>{
   const revision=expectedRevision??(await request('GET','/context')).value?.data?.toolGrantRevision;
   return request(method,path+'?grant='+revision,body);
  };
  const enroll=async()=>{
   const invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,principal);
   const begun=await request('POST','/enroll/begin',{invitation:invite.secret,browserKey},false);assert.equal(begun.status,200,begun.text);assert.notEqual(begun.value.data.userHandle,envelope().userHandle,'PC7(a): enrollment issues a per-credential handle, not the account envelope');assert.equal(Buffer.from(begun.value.data.userHandle,'base64url').length,32);auth.userHandle=begun.value.data.userHandle;
   const result=await request('POST','/enroll/finish',{id:begun.value.data.id,response:auth.registration(begun.value.data.challenge)},false);assert.equal(result.status,200,result.text);
   assert.equal((await request('POST','/login/begin',{credentialId:auth.id,browserKey},false)).status,403);
   await f.identity.approveRemoteCredential(f.admin,result.value.data.id,result.value.data.readBack,undefined,principal);return result.value.data;
  };
  const login=async(discoverable=false)=>{const start=await request('POST','/login/begin',{browserKey,...(discoverable?{}:{credentialId:auth.id})},false);assert.equal(start.status,200,start.text);const result=await request('POST','/login/finish',{id:start.value.data.id,response:auth.authentication(start.value.data.challenge,{},5,++counter)},false);assert.equal(result.status,200,result.text);cookie=result.headers['Set-Cookie'].split(';')[0];sessionId=result.value.data.sessionId;return result;};
  return {setCookie:(value:string)=>{cookie=value;},principal,request,toolRequest,enroll,login,auth,browserKey,proof,envelope,token:()=>cookie.split('=')[1],sessionId:()=>sessionId};
 };
 return {...f,get identity(){return f.identity;},accounts,client,handle:(req:IncomingMessage,res:ServerResponse)=>handler(req,res)};
}
