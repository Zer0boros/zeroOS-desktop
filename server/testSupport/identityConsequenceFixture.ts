// Synthetic local Admin and exact hold-review composition shared by the matrix and native probe.
import assert from 'node:assert/strict';
import http from 'node:http';
import {generateKeyPairSync,sign,createHash,randomBytes} from 'node:crypto';
import {hostFixture} from './identityHost.js';
import {browserRegistrationMessage,browserProofMessage} from '../../shared/contracts/identityProof.js';
import type {Operation} from '../identity.js';
export const UI='http://127.0.0.1:8080';
export function raw<T=Record<string,unknown>>(url:string,method='GET',headers:Record<string,string>={},body?:unknown,signal?:AbortSignal):Promise<{status:number;cookie:string;json:T}>{
 return new Promise((resolve,reject)=>{
  const data=body===undefined?'':JSON.stringify(body);
  const request=http.request(url,{method,signal,headers:{...headers,...(body===undefined?{}:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(data))})}},res=>{
   let bytes='';res.on('data',d=>{bytes+=d;});res.on('end',()=>{try{resolve({status:res.statusCode!,cookie:(res.headers['set-cookie']??[]).map(s=>s.split(';')[0]).join('; '),json:(res.statusCode===204&&!bytes?null:JSON.parse(bytes)) as T});}catch(error){reject(error);}});
  });request.on('error',reject);request.end(data);
 });
}
type Outcome={data:{status:string;effect?:{operationId:string}}};
export async function fixture(options:{hostKey?:string;liveClock?:boolean}={}){
 let now=Date.now();const f=await hostFixture(0,false,()=>null,'ready',{held:true,hostKey:options.hostKey,now:()=>options.liveClock?Date.now():now});
 const headers={'x-zeroos-host-key':f.key};
 const mint=await raw<{entry:string}>(f.origin+'/identity/host/entry','POST',headers,{});
 const claim=await raw<{reservation:string}>(f.origin+'/identity/entry','POST',{Origin:UI},{entry:mint.json.entry});
 const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=key.publicKey.export({format:'jwk'});
 const publicKey=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');
 const registration={reservation:claim.json.reservation,publicKey,signature:sign('sha256',Buffer.from(browserRegistrationMessage(claim.json.reservation,publicKey)),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};
 const complete=()=>raw<{sessionId:string}>(f.origin+'/identity/entry/complete','POST',{Origin:UI},registration);
 assert.equal((await complete()).status,202);const pairing=f.host.poll(headers)!;
 assert.equal(f.host.respond(headers,{id:pairing.id,digest:pairing.digest,decision:'approve-fresh'}),true);
 const issued=await complete();assert.equal(issued.status,200);
 const cookie=issued.cookie;
 const signed=<T=Outcome>(path:string,body?:unknown,signal?:AbortSignal)=>{
  const data=body===undefined?'':JSON.stringify(body),method=body===undefined?'GET':'POST',contentType=body===undefined?'':'application/json';
  const proof={sessionId:issued.json.sessionId,at:options.liveClock?Date.now():now,nonce:randomBytes(16).toString('base64url'),body:createHash('sha256').update(data).digest('hex')};
  const signature=sign('sha256',Buffer.from(browserProofMessage(proof,{method,url:f.origin+path,contentType,filename:''})),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
  return raw<T>(f.origin+path,method,{Origin:UI,Cookie:cookie,'x-zeroos-proof':Buffer.from(JSON.stringify({...proof,signature})).toString('base64url')},body,signal);
 };
 const store=f.runtime.snapshot()!;assert.equal(store.accounts[0].hold?.kind,'recovery');
 const operation:Operation={kind:'review-hold',targetId:'studio',expectedRevision:store.accounts[0].revision};
 const review=await signed('/identity/review',{operation});assert.equal(review.json.data.status,'ready');
 return {...f,headers,signed,cookie,operation,operationId:review.json.data.effect!.operationId,now:()=>now,tick:()=>{now+=120001;}};
}
