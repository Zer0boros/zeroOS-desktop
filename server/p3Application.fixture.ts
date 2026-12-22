/** Test-only actual application composition. No Caddy/model/network starts; native caller owns P3 start. */
import type test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {composeApplicationIdentity} from './applicationIdentity.js';
import type {P3ApplicationInput} from './p3Application.js';
import {publishedPreview} from './rb3np.fixture.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import type {HostEntry} from './hostEntry.js';
import type {RegisteredAccount} from './identity.js';
import type {ContentPrincipal,RegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import {browserProofMessage} from '../shared/contracts/identityProof.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {deviceRegistry} from './deviceDetails.js';
import {p3Client} from './p3Private.fixture.js';
import {personalPng,parsePersonalImagineStore,personalImageContextDigest,validatePersonalImageReferences} from './personalImagine.js';
import {validatePersonalWorkspace} from './conversations.js';

export async function composedP3Fixture(t:test.TestContext,p3:P3ApplicationInput){
 const rootCleanup:(()=>unknown)[]=[];const fixtureContext=Object.create(t) as test.TestContext;fixtureContext.after=(fn)=>{rootCleanup.push(fn as ()=>unknown);};
 const selected=await publishedPreview(fixtureContext,{serviceMode:'personal-granted-tools-v1'}),f={...selected.f,binding:selected.binding};
 let legacy:http.Server|undefined;const create=http.createServer;
 const capture=t.mock.method(http,'createServer',(...args:Parameters<typeof http.createServer>)=>{const server=Reflect.apply(create,http,args) as http.Server;assert.equal(legacy,undefined,'one legacy server');legacy=server;return server;});
 let confirmations=0;const host={...syntheticHostEntryAuthority,...syntheticNativeConfirmation,confirmEffect:async()=>{confirmations++;return {valid:()=>true};}} as unknown as HostEntry;
 const c=await composeApplicationIdentity(f.binding,null,host,f.release,{p3});capture.mock.restore();assert(c.p3Access);assert(legacy);
 const identity=c.identity,resource=c.p3Access,session=await identity.issueHostSession({description:'synthetic composed P3'}),admin=identity.admit(session.token,'admin')!,accounts:RegisteredAccount[]=[];
 let closing:Promise<void>|undefined;const close=()=>closing??=(async()=>{try{await resource.stop();await c.privateAccess.stop();admin.release();assert.equal(await identity.close({timeoutMs:1000}),'clean');}finally{deviceRegistry.cancelPending();ordinaryOperations.open('off');for(const cleanup of rootCleanup)await cleanup();}})();
 ordinaryOperations.open('running');t.after(close);
 for(const name of ['Composed A','Composed B']){const p=await identity.provisionRegisteredAccount(admin,f.binding,{displayName:name,expectedRevision:identity.snapshot()!.revision});accounts.push(identity.snapshot()!.accounts.find(a=>a.id===p.id) as RegisteredAccount);}
 const browsers:{request:(method:string,target:string)=>Promise<{status:number;text:string;value:ReturnType<typeof JSON.parse>}>;credentialId:string}[]=[];
 for(const account of accounts){
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=keys.publicKey.export({format:'jwk'}),browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url'),authority=identity.privateAuthority;
  const auth=authenticatorFixture(account.remote.userHandle,authority),invite=await identity.prepareRemoteInvitation(admin,undefined,account.id),begin=await identity.beginRemoteEnrollment(invite.secret,browserKey),pending=await identity.finishRemoteEnrollment(begin.id,auth.bind(begin).registration(begin.challenge));
  await identity.approveRemoteCredential(admin,pending.id,pending.readBack,undefined,account.id);const login=identity.beginRemoteAuthentication(auth.id,browserKey),signed=await identity.finishRemoteAuthentication(login.id,auth.authentication(login.challenge));
  const request=async(method:string,target:string)=>{
   const proof={sessionId:signed.sessionId,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:createHash('sha256').update('').digest('hex')},signature=sign('sha256',Buffer.from(browserProofMessage(proof,{method,url:authority.origin+target,contentType:'',filename:''})),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
   const headers={host:authority.host,origin:authority.origin,cookie:'__Host-zeroos_personal='+signed.token,'x-zeroos-proof':Buffer.from(JSON.stringify({...proof,signature})).toString('base64url')};
   const req=Object.assign(Readable.from([]),{method,url:target,headers,rawHeaders:Object.entries(headers).flat(),socket:{}}) as unknown as http.IncomingMessage;
   return new Promise<{status:number;text:string;value:ReturnType<typeof JSON.parse>}>((resolve,reject)=>{let status=0;const timer=setTimeout(()=>reject(Error('legacy composed response timeout')),5000);const finish=(text='')=>{clearTimeout(timer);resolve({status,text,value:text?JSON.parse(text):null});};
    const res=Object.assign(new EventEmitter(),{writableEnded:false,destroy:()=>{res.emit('close');finish();return res;},setHeader:()=>{},writeHead:(s:number)=>{status=s;},end:(text:string)=>{Object.assign(res,{writableEnded:true});finish(text);}}) as unknown as http.ServerResponse;legacy!.emit('request',req,res);
   });
  };
  browsers.push({request,credentialId:pending.id});
 }
 const feature=async(account:ContentPrincipal,name:'imagine'|'projects'|'chat',on:boolean)=>{const row=identity.hostUsersView(admin,f.binding).people.find(r=>r.id===account)!;await identity.hostManage(admin,{action:'set-feature',feature:name,targetId:row.id,on,rolesRevision:row.rolesRevision,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding);};
 for(const a of accounts)await feature(a.id,'imagine',true);
 const imageId=randomUUID(),conversationId=randomUUID(),userMessageId=randomUUID();
 for(const [n,row]of accounts.entries()){
  const root=path.join(f.root,'personal',row.partitionId),now=Date.now(),messages=[{id:userMessageId,role:'user' as const,content:'Saved amber vessel '+n,createdAt:now}];
  const text=['active','archived','deleted'].map((state,index)=>({id:'text-'+state,title:'Text '+state,createdAt:now,updatedAt:now,experience:'zeroos',state,...(state==='archived'?{archivedAt:now,archiveCause:{kind:'individual'}}:state==='deleted'?{deletedAt:now,purgeAfter:now+30*86400000,beforeDeleteState:'active'}:{}),messages:[{id:'u'+index,role:'user',content:'Saved needle account '+n+' '+state,createdAt:now}]}));
  const workspace=validatePersonalWorkspace({schemaVersion:9,access:'user',revision:1,currentId:'text-active',savedAt:now,conversations:[...text,{id:conversationId,title:'Saved Imagine',createdAt:now,updatedAt:now,experience:'zeroos',personalKind:'imagine',messages:[...messages,{id:'imagine_'+imageId,role:'assistant',content:'Image saved.',createdAt:now,personalImageId:imageId}]}]});
  const images=parsePersonalImagineStore({schemaVersion:2,revision:1,images:[{id:imageId,requestId:userMessageId,prompt:messages[0].content,createdAt:now,contentBase64:personalPng(Buffer.alloc(512*512*3,n+30)).toString('base64'),binding:{conversationId,userMessageId,contextSha256:personalImageContextDigest(conversationId,userMessageId,messages)}}]});validatePersonalImageReferences(workspace,images);
  await fs.mkdir(path.join(root,'conversations'),{recursive:true});await fs.writeFile(path.join(root,'conversations/user.json'),JSON.stringify(workspace));await fs.writeFile(path.join(root,'imagine.json'),JSON.stringify(images));
 }
 const enroll=async(client:ReturnType<typeof p3Client>,account:RegisteredPrincipal=accounts[0].id)=>{const invitation=await identity.prepareDeviceInvitation(admin,account,f.binding),begun=await client.begin(invitation.secret);assert.equal(begun.status,200,begun.text);const finish=client.finish(begun.value.data,invitation.id),done=await finish.run();assert.equal(done.status,200,done.text);return {invitation,challenge:begun.value.data,finish,done:done.value.data};};
 const approve=(d:{credentialId:string;readBack:string},account:RegisteredPrincipal=accounts[0].id)=>identity.approveRemoteCredential(admin,d.credentialId,d.readBack,undefined,account);
 return {...f,...c,resource,close,admin,accounts,browsers,feature,enroll,approve,imageId,conversationId,confirmations:()=>confirmations};
}
