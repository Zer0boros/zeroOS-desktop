/** Synthetic fixture only. No exported production admission bypass and no sockets/models. */
import type test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {registeredAdmissionFixture} from './registeredAdmission.fixture.js';
import {createPrivateHandler,type PersonalReplyProvider} from './privateListener.js';
import {deviceRawKey,deviceHash,deviceBootstrapMessage,deviceEnrollmentMessage,deviceLoginMessage,type DeviceKeyAuthority,type DevicePeer} from './deviceKeyCrypto.js';
import {browserProofMessage} from '../shared/contracts/identityProof.js';
import {enrollmentStatusMessage} from '../shared/contracts/enrollmentStatus.js';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
import type {IdentityRuntimeOptions} from './identity.js';
import {personalPng,parsePersonalImagineStore,personalImageContextDigest,validatePersonalImageReferences} from './personalImagine.js';
import {validatePersonalWorkspace} from './conversations.js';
export const p3Service={serverId:'srvabcdefghijklmnop',origin:'https://zeroos.home.arpa'};
export const p3Peer:DevicePeer={stableId:'fixture-node',nodeKey:'nodekey:'+'a'.repeat(64),tag:'tag:zeroos-phone-'+p3Service.serverId};
export function p3TestAuthority(){const live=new WeakMap<object,{peer:DevicePeer;active:boolean}>();const issue=(peer=p3Peer)=>{const handle={},row={peer,active:true};live.set(handle,row);return {handle,end:()=>{row.active=false;}};};const authority:DeviceKeyAuthority={service:p3Service,authorize(handle){const row=handle&&typeof handle==='object'?live.get(handle):undefined;return row?{...row.peer,valid:()=>row.active}:null;}};return {authority,issue};}
export type P3Request={method:string;target:string;raw:string;headers:Record<string,string>};
export type P3Response={status:number;text:string;value:ReturnType<typeof JSON.parse>;headers:Record<string,string>};
export function p3Client(transport:(request:P3Request)=>Promise<P3Response>,service=p3Service){
 const key=()=>{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),spki=pair.publicKey.export({format:'der',type:'spki'}).toString('base64url');return {spki,raw:deviceRawKey(spki),sign:(m:Uint8Array)=>sign('sha256',m,{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};};
 const proofKey=key(),deviceKey=key();let cookie='',sessionId='';
 const proof=(method:string,target:string,raw:string,at=Date.now())=>{const p={sessionId,at,nonce:randomBytes(16).toString('base64url'),body:deviceHash(raw)};return Buffer.from(JSON.stringify({...p,signature:proofKey.sign(Buffer.from(browserProofMessage(p,{method,url:service.origin+target,contentType:method==='GET'?'':'application/json',filename:''})))})).toString('base64url');};
 const bootstrap=(target:'/enroll/begin'|'/login/begin',body:Record<string,string>)=>{const canonical=target==='/enroll/begin'?{browserKey:body.browserKey,invitation:body.invitation,kind:'device-key'}:{credentialId:body.credentialId,kind:'device-key'};const p={v:1 as const,serverId:service.serverId,browserKey:proofKey.spki,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:deviceHash(JSON.stringify(canonical))};return Buffer.from(JSON.stringify({...p,signature:proofKey.sign(deviceBootstrapMessage(service,target,p))})).toString('base64url');};
 const request=(method:string,target:string,body:Record<string,unknown>={},extra:Record<string,string>={},rawOverride?:string)=>{
  const raw=rawOverride??(method==='GET'?'':JSON.stringify(body)),auth=['/enroll/begin','/enroll/finish','/login/begin','/login/finish'].includes(target);
  const headers={host:'zeroos.home.arpa',origin:service.origin,...(method==='GET'?{}:{'content-type':'application/json','content-length':String(Buffer.byteLength(raw)),'x-zeroos-personal':'1'}),...(cookie?{cookie}:{}),...(!auth&&target!=='/enrollment/status'?{'x-zeroos-proof':proof(method,target,raw)}:{}),...(target==='/enroll/begin'||target==='/login/begin'?{'x-zeroos-bootstrap':bootstrap(target,body as Record<string,string>)}:{}),...extra};return transport({method,target,raw,headers});
 };
 const begin=(invitation:string)=>request('POST','/enroll/begin',{kind:'device-key',invitation,browserKey:proofKey.spki});
 const finish=(c:{id:string;challenge:string},invitationId:string)=>{const body={kind:'device-key',id:c.id,publicKey:deviceKey.spki,signature:deviceKey.sign(deviceEnrollmentMessage({serverId:service.serverId,ceremonyId:c.id,challenge:c.challenge,invitationId,publicKeySPKI:deviceKey.spki,proofKey:proofKey.raw}))};return {body,run:()=>request('POST','/enroll/finish',body)};};
 const login=async(credentialId:string)=>{const b=await request('POST','/login/begin',{kind:'device-key',credentialId});assert.equal(b.status,200,b.text);const c=b.value.data;const result=await request('POST','/login/finish',{kind:'device-key',id:c.id,signature:deviceKey.sign(deviceLoginMessage({...c,credentialId}))});assert.equal(result.status,200,result.text);cookie=result.headers['set-cookie'].split(';')[0];sessionId=result.value.data.sessionId;return result;};
 const status=(credentialId:string,at=Date.now())=>{const p={credentialId,browserKey:proofKey.raw,at,nonce:randomBytes(16).toString('base64url')};const header=Buffer.from(JSON.stringify({...p,signature:proofKey.sign(Buffer.from(enrollmentStatusMessage(service.origin,p)))})).toString('base64url');return request('GET','/enrollment/status',{}, {'x-zeroos-enrollment':header});};
 return {request,proof,bootstrap,begin,finish,login,status,proofKey,deviceKey,cookie:()=>cookie,sessionId:()=>sessionId,setCookie:(s:string)=>{cookie=s;}};
}
export async function p3PrivateFixture(t:test.TestContext,external?:{authority:DeviceKeyAuthority;caPin:string},runtimeExtra:Partial<IdentityRuntimeOptions>={},provider?:PersonalReplyProvider){
 const a=p3TestAuthority(),authority=external?.authority??a.authority;
 const f=await registeredAdmissionFixture(t,provider,{...runtimeExtra,deviceKeyAuthority:authority,privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}},['P3 Synthetic A','P3 Synthetic B']);
 const browsers=f.accounts.map(account=>f.client(account.id));for(const client of browsers){await client.enroll();await client.login();}
 const feature=async(account:string,name:'imagine'|'projects'|'chat',on:boolean)=>{const row=f.identity.hostUsersView(f.admin,f.binding).people.find(r=>r.id===account)!;await f.identity.hostManage(f.admin,{action:'set-feature',feature:name,targetId:row.id,on,rolesRevision:row.rolesRevision,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding);};
 for(const row of f.accounts)await feature(row.id,'imagine',true);
 const imageId=randomUUID(),conversationId=randomUUID(),userMessageId=randomUUID();
 for(const [n,row]of f.accounts.entries()){
  const root=path.join(f.root,'personal',row.partitionId),now=Date.now(),messages=[{id:userMessageId,role:'user' as const,content:'Saved amber vessel '+n,createdAt:now}];
  const text=['active','archived','deleted'].map((state,index)=>({id:'text-'+state,title:'Text '+state,createdAt:now,updatedAt:now,experience:'zeroos',state,...(state==='archived'?{archivedAt:now,archiveCause:{kind:'individual'}}:state==='deleted'?{deletedAt:now,purgeAfter:now+30*86400000,beforeDeleteState:'active'}:{}),messages:[{id:'u'+index,role:'user',content:'Saved needle account '+n+' '+state,createdAt:now}]}));
  const workspace=validatePersonalWorkspace({schemaVersion:9,access:'user',revision:1,currentId:'text-active',savedAt:now,conversations:[...text,{id:conversationId,title:'Saved Imagine',createdAt:now,updatedAt:now,experience:'zeroos',personalKind:'imagine',messages:[...messages,{id:'imagine_'+imageId,role:'assistant',content:'Image saved.',createdAt:now,personalImageId:imageId}]}]});
  const images=parsePersonalImagineStore({schemaVersion:2,revision:1,images:[{id:imageId,requestId:userMessageId,prompt:messages[0].content,createdAt:now,contentBase64:personalPng(Buffer.alloc(512*512*3,n+30)).toString('base64'),binding:{conversationId,userMessageId,contextSha256:personalImageContextDigest(conversationId,userMessageId,messages)}}]});validatePersonalImageReferences(workspace,images);
  await fs.mkdir(path.join(root,'conversations'),{recursive:true});await fs.writeFile(path.join(root,'conversations/user.json'),JSON.stringify(workspace));await fs.writeFile(path.join(root,'imagine.json'),JSON.stringify(images));
 }
 const makeHandler=()=>createPrivateHandler(f.identity,f.binding,{'/':'never P3','/personal.js':'','/personal.css':''},provider,{p3:{authority,server:{...authority.service,caPins:{current:external?.caPin??'sha256:'+'a'.repeat(64)}}}});
 let handlerIdentity=f.identity,handler=makeHandler();
 const invoke=async(input:P3Request,handle:unknown,extraRaw:string[]=[])=>{
  const req=Object.assign(Readable.from(input.raw?[Buffer.from(input.raw)]:[]),{method:input.method,url:input.target,headers:input.headers,rawHeaders:[...Object.entries(input.headers).flat(),...extraRaw],socket:handle}) as IncomingMessage;
  let status=0,text='';const headers:Record<string,string>={};const res=Object.assign(new EventEmitter(),{writableEnded:false,destroyed:false,destroy:()=>{Object.assign(res,{destroyed:true});res.emit('close');return res;},setHeader:(k:string,v:string)=>{headers[k.toLowerCase()]=v;},writeHead:(s:number,h:Record<string,string>)=>{status=s;for(const[k,v]of Object.entries(h))headers[k.toLowerCase()]=v;},end:(s:string)=>{text=s;Object.assign(res,{writableEnded:true});}}) as unknown as ServerResponse;
  if(handlerIdentity!==f.identity){handlerIdentity=f.identity;handler=makeHandler();}
  await handler(req,res);return {status,text,value:text?JSON.parse(text):null,headers};
 };
 const connection=a.issue(),client=p3Client(input=>invoke(input,connection.handle));
 const enroll=async(c=client,account=f.accounts[0].id)=>{const invitation=await f.identity.prepareDeviceInvitation(f.admin,account,f.binding),begun=await c.begin(invitation.secret);assert.equal(begun.status,200,begun.text);const finish=c.finish(begun.value.data,invitation.id),done=await finish.run();assert.equal(done.status,200,done.text);return {invitation,challenge:begun.value.data,finish,done:done.value.data};};
 const approve=(d:{credentialId:string;readBack:string},account=f.accounts[0].id)=>f.identity.approveRemoteCredential(f.admin,d.credentialId,d.readBack,undefined,account);
 return {...f,get identity(){return f.identity;},a,connection,client,invoke,handler,browsers,feature,enroll,approve,imageId,conversationId};
}
