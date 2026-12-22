import type {PersonalImageEngine} from './personalImagine.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {generateKeyPairSync,randomBytes,randomUUID,createHash,sign} from 'node:crypto';
import {createPrivateHandler,type PersonalReplyProvider} from './privateListener.js';
import {PRIVATE_COOKIE} from './privateRequestGuard.js';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
import {browserProofMessage} from '../shared/contracts/identityProof.js';
import {initializeIdentityStore,createIdentityRuntime,type IdentityRuntimeOptions,type RegisteredAccount} from './identity.js';
import type {ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import {RequiredRootBinding} from './identitySelection.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {deviceRegistry} from './deviceDetails.js';

// Handler fixtures retain device observations in memory. Dedicated DeviceRegistry tests
// supply disposable persistence paths. The shared default provider reads global config.
const isolatedDeviceContexts = new WeakSet<test.TestContext>();
function isolateDevicePersistence(t: test.TestContext) {
 if (isolatedDeviceContexts.has(t)) return;
 isolatedDeviceContexts.add(t);
 t.mock.method(deviceRegistry, 'ready', async () => {});
 t.mock.method(deviceRegistry, 'flush', async () => { deviceRegistry.cancelPending(); });
 // Register before setup, so a setup failure also cancels work before mocks restore.
 t.after(() => deviceRegistry.cancelPending());
}
export async function privateListenerFixture(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={},replyProvider?:PersonalReplyProvider,imageEngine?:PersonalImageEngine){
 isolateDevicePersistence(t);
 const authority=extra.privateAuthority??LEGACY_PRIVATE_AUTHORITY; // Connection04: the same fixture runs under any selected tuple.
 const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'zero-private-')),root=path.join(top,'root'),config=path.join(top,'config'),personal=path.join(root,'personal'); // Owner ruling 21: no foundation slot; registered partitions only
 await fs.mkdir(personal,{recursive:true});await fs.mkdir(config);
 await fs.writeFile(path.join(config,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:2}));
 await fs.writeFile(path.join(root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:2,createdAt:new Date().toISOString()}));await fs.writeFile(path.join(root,'.zeroos-root'),'');
 const directory=path.join(root,'identity'),store=await initializeIdentityStore(directory,{remotePreview:true}),partitionId=randomUUID();
 await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
 const runtimeOptions:IdentityRuntimeOptions={deletionAuditDirectory:config,directory,listenerAudience:'host-local',remotePreview:true,reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},...extra};let identity=createIdentityRuntime(runtimeOptions);await identity.open();
 const host=await identity.issueHostSession({description:'native fixture'}),admin=identity.admit(host.token,'admin')!;
 const binding=new RequiredRootBinding({mode:'production-required',scope:'preview',root,home:top,configurationDirectory:config,workspaceParent:top});
 let handler=createPrivateHandler(identity,binding,{'/':'Personal only','/personal.js':'// isolated','/personal.css':''},replyProvider,{imageEngine});
 const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=keys.publicKey.export({format:'jwk'}),browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');
 let cookie='',sessionId='';let lastResponse:ServerResponse|undefined;
 const proof=(method:string,target:string,raw:string)=>{
  const p={sessionId,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:createHash('sha256').update(raw).digest('hex')};
  const signature=sign('sha256',Buffer.from(browserProofMessage(p,{method,url:authority.origin+target,contentType:method==='GET'?'':'application/json',filename:''})),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
  return Buffer.from(JSON.stringify({...p,signature})).toString('base64url');
 };
 async function request(method:string,target:string,body:unknown={},extra:Record<string,string|null>={},signed=false,signal?:AbortSignal){
  // Connection07: an extra value of null omits that header (e.g. a same-origin browser GET sends no Origin).
  const raw=method==='GET'?'':JSON.stringify(body),merged:Record<string,string|null>={host:authority.host,origin:authority.origin,...(method==='GET'?{}:{'content-type':'application/json','content-length':String(Buffer.byteLength(raw)),'x-zeroos-personal':'1'}),...(cookie?{cookie}:{}),...(signed?{'x-zeroos-proof':proof(method,target,raw)}:{}),...extra},headers:Record<string,string>=Object.fromEntries(Object.entries(merged).filter((e):e is [string,string]=>e[1]!==null));
  const req=Readable.from(raw?[Buffer.from(raw)]:[]) as IncomingMessage;Object.assign(req,{method,url:target,headers,rawHeaders:Object.entries(headers).flat()});
  let status=0,text='';const responseHeaders:Record<string,string>={};const res=Object.assign(new EventEmitter(),{writableEnded:false,destroyed:false,destroy:()=>{Object.assign(res,{destroyed:true});res.emit('close');return res;},setHeader:(k:string,v:string)=>{responseHeaders[k]=v;},writeHead:(s:number,h:Record<string,string>)=>{status=s;Object.assign(responseHeaders,h);},end:(s:string)=>{text=s;}}) as unknown as ServerResponse;
  const lost=()=>res.destroy();signal?.addEventListener('abort',lost,{once:true});if(signal?.aborted)lost();lastResponse=res;try{await handler(req,res);}finally{signal?.removeEventListener('abort',lost);}return {status,text,value:target==='/'||!text?null:JSON.parse(text),headers:responseHeaders};
 }
 /** rb3-r5 (OPEN-1 test fix): the phone is a registered person (person_<32hex>) with its own v2 partition and layout
  *  entry, provisioned by the product provisioner exactly like registeredAdmission.fixture.
  *  Provisioned once, lazily, so fixtures that never enroll keep their account counts. */
 let person:{id:string;partitionId:string}|undefined;
 const ensurePerson=async()=>person??=await identity.provisionRegisteredAccount(admin,binding,{displayName:'Synthetic Phone',expectedRevision:identity.snapshot()!.revision});
 const envelope=()=>(identity.snapshot()!.accounts.find(a=>a.id===person!.id) as RegisteredAccount).remote;
 const enroll=async()=>{
  const p=await ensurePerson();
  const fixture=authenticatorFixture(envelope().userHandle,authority),invite=await identity.prepareRemoteInvitation(admin,undefined,p.id as ContentPrincipal);
  let r=await request('POST','/enroll/begin',{invitation:invite.secret,browserKey});assert.equal(r.status,200,r.text);const c=r.value.data;
  assert.notEqual(c.userHandle,envelope().userHandle,'PC7(a): enrollment issues a per-credential handle');assert.equal(Buffer.from(c.userHandle,'base64url').length,32);fixture.userHandle=c.userHandle;
  r=await request('POST','/enroll/finish',{id:c.id,response:fixture.registration(c.challenge)});assert.equal(r.status,200,r.text);const pending=r.value.data;
  assert.equal((await request('POST','/login/begin',{credentialId:fixture.id,browserKey})).status,403,'pending credential cannot log in');
  await identity.approveRemoteCredential(admin,pending.id,pending.readBack,undefined,p.id as ContentPrincipal);
  r=await request('POST','/login/begin',{credentialId:fixture.id,browserKey});assert.equal(r.status,200,r.text);const a=r.value.data;
  r=await request('POST','/login/finish',{id:a.id,response:fixture.authentication(a.challenge)});assert.equal(r.status,200,r.text);cookie=r.headers['Set-Cookie'].split(';')[0];sessionId=r.value.data.sessionId;return fixture;
 };
 ordinaryOperations.open('running');t.after(async()=>{ordinaryOperations.open('off');try{admin.release();await identity.close({timeoutMs:1000});}finally{deviceRegistry.cancelPending();await fs.rm(top,{recursive:true,force:true});}});
 return {authority,getResponse:()=>lastResponse,request,enroll,get identity(){return identity;},restart:async(editStoppedStore?:(file:string)=>Promise<void>)=>{admin.release();assert.equal(await identity.close({timeoutMs:1000}),'clean');if(editStoppedStore)await editStoppedStore(path.join(directory,'store.json'));identity=createIdentityRuntime(runtimeOptions);assert.equal(await identity.open(),'ready');handler=createPrivateHandler(identity,binding,{'/':'Personal only','/personal.js':'// isolated','/personal.css':''},replyProvider,{imageEngine});},/** 69169 CR MED-2: like restart, but through any close result (a latched writer) and without asserting the open state. */
reopen:async(editStoppedStore?:(file:string)=>Promise<void>)=>{admin.release();const closed=await identity.close({timeoutMs:1000}).catch(()=>'failed' as const);if(editStoppedStore)await editStoppedStore(path.join(directory,'store.json'));identity=createIdentityRuntime(runtimeOptions);const state=await identity.open();handler=createPrivateHandler(identity,binding,{'/':'Personal only','/personal.js':'// isolated','/personal.css':''},replyProvider,{imageEngine});return {closed,state};},admin,get personal(){return person?path.join(root,'personal',person.partitionId):personal;},/** the fixture phone's registered principal; set by enroll() (spread-safe: undefined before). */get principal():ContentPrincipal{return person?.id as ContentPrincipal;},remote:()=>envelope(),ensurePerson,root,binding,keys,browserKey,getSessionId:()=>sessionId,proof,setCookie:(value:string)=>{cookie=value;},host};
}

/** Move a synthetic never-approved person into the terminal state through Mac Admin management. */
export async function cancelFixturePerson(f:Awaited<ReturnType<typeof privateListenerFixture>>,id:string,admin=f.admin){
 const view=()=>f.identity.hostUsersView(admin,f.binding).people.find(row=>row.id===id)!;
 const before=view();
 const invited=await f.identity.hostManage(admin,{action:'invite',targetId:id,accountRevision:before.accountRevision,remoteRevision:before.remoteRevision},f.binding);
 const after=view();
 await f.identity.hostManage(admin,{action:'cancel',targetId:id,accountRevision:after.accountRevision,remoteRevision:after.remoteRevision,invitationId:invited.invitation!.id},f.binding);
}
