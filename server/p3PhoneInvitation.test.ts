import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {phoneIssuerFixture,callPhoneIssuer,phoneKey} from './p3PhoneInvitation.fixture.js';
import {openP3Invitation} from './p3InvitationCrypto.js';
import {isMacAdminIdentityRoute} from './routes/identity.js';
import {classifyIdentityRoute} from './identityAdmission.js';
import {durableIdentityIO,IdentityRefusal,type RegisteredAccount} from './identity.js';
import crypto from 'node:crypto';
import sync from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {serializeP3InvitationContent} from '../shared/contracts/p3Invitation.js';
test('actual host issuer prepares one sealed claim for the same existing registered account',async t=>{
 const f=await phoneIssuerFixture(t),before=f.identity.snapshot()!,body=await f.body(),confirmations=f.confirms();
 const result=await callPhoneIssuer(f,JSON.stringify(body));assert.equal(result.status,200,JSON.stringify(result.value));assert.equal(result.value.data.status,'prepared');assert.equal(result.value.data.targetId,f.account);
 const invitation=result.value.data.invitation,content=openP3Invitation(invitation.text,invitation.passphrase),after=f.identity.snapshot()!,row=after.accounts.find(a=>a.id===f.account) as RegisteredAccount,stored=row.remote.invitations.find(i=>i.id===invitation.id)!;
 assert.equal(after.accounts.length,before.accounts.length);assert.equal(after.schemaVersion,6);assert.equal(row.remote.invitations.length,(before.accounts[1] as RegisteredAccount).remote.invitations.length+1);assert.equal(f.confirms(),confirmations+1);assert.equal(content.claimUntil,stored.expiresAt);assert.equal(content.claimUntil,f.now()+300000);assert.equal(content.keyUntil,body.keyUntil);assert.ok(content.keyUntil<content.claimUntil);assert.equal(content.authKey,phoneKey);assert.equal(content.inviteId,stored.id);assert.equal(content.serverId,f.intent.serverId);assert.equal(content.origin,'https://zeroos.home.arpa');const view=await f.identity.p3SetupView(f.admin,f.binding);assert.ok('caPin' in view.custody);assert.equal(content.caPin,view.custody.caPin);assert.ok(serializeP3InvitationContent(content).byteLength<=768);
 const durable=await fs.readFile(path.join(f.root,'identity/store.json'),'utf8');for(const secret of [phoneKey,content.claim,invitation.passphrase,invitation.text]){assert.equal(durable.includes(secret),false);assert.equal(JSON.stringify(f.effects).includes(secret),false);}
 assert.equal(isMacAdminIdentityRoute('/identity/p3-invitation'),true);assert.equal(classifyIdentityRoute('POST','/identity/p3-invitation'),'admin');assert.notEqual(classifyIdentityRoute('GET','/identity/p3-invitation'),'admin');
 const repeated=await callPhoneIssuer(f,JSON.stringify(body));assert.equal(repeated.value.data.status,'not-created');assert.equal(f.confirms(),confirmations+1);
});

const bytes=(f:Awaited<ReturnType<typeof phoneIssuerFixture>>)=>fs.readFile(path.join(f.root,'identity/store.json'),'utf8');
const claimed=(f:Awaited<ReturnType<typeof phoneIssuerFixture>>)=>(f.identity.snapshot()!.accounts.find(a=>a.id===f.account) as RegisteredAccount).remote.invitations.filter(i=>'policy' in i&&i.policy==='p3-add-device-v1');
test('closed host request refuses foreign authority, duplicated fields, bounds, and caller-chosen service without writes',async t=>{
 const f=await phoneIssuerFixture(t),body=await f.body(),before=await bytes(f),n=f.confirms();
 for(const options of [{token:'forged'},{origin:'https://other.invalid'},{origin:'http://localhost:8080'},{query:'?extra=1'},{method:'GET'}])assert.notEqual((await callPhoneIssuer(f,JSON.stringify(body),options)).status,200);
 for(const patch of [{targetId:'studio'},{targetId:'person_missing'},{accountRevision:body.accountRevision+1},{remoteRevision:body.remoteRevision+1},{configurationSha256:'0'.repeat(64)},{recordSha256:'0'.repeat(64)},{origin:'https://caller.invalid'},{expectedRevision:f.identity.snapshot()!.revision},{authKey:''},{authKey:'tskey-auth-'+'a'.repeat(119)},{authKey:'tskey-auth-\n'},{authKey:'tskey-auth-é'},{keyUntil:f.now()},{keyUntil:1.5},{keyUntil:Number.MAX_SAFE_INTEGER+1}])assert.equal((await callPhoneIssuer(f,JSON.stringify({...body,...patch}))).value.data.status,'not-created');
 for(const raw of [JSON.stringify(body).replace('{','{"authKey":"duplicate",'),JSON.stringify(body).replace('{','{"\\u0061uthKey":"duplicate",'),' '.repeat(2049),JSON.stringify(body).replace(String(body.keyUntil),'1e20')])assert.equal((await callPhoneIssuer(f,raw)).value.data.status,'not-created');
 assert.equal(f.confirms(),n);assert.equal(await bytes(f),before);
 const disconnected=await callPhoneIssuer(f,JSON.stringify(body),{disconnect:true});assert.equal(disconnected.sends,0);assert.equal(await bytes(f),before);
});
test('configured captured custody and matching injected service are required; browser invitations stay available',async t=>{
 for(const state of ['absent','prepared'] as const){const f=await phoneIssuerFixture(t,{},state),before=await bytes(f),n=f.confirms();assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.body()))).value.data.status,'not-created');assert.equal(f.confirms(),n);assert.equal(await bytes(f),before);await f.identity.prepareRemoteInvitation(f.admin,undefined,f.account);}
 const f=await phoneIssuerFixture(t,{deviceKeyAuthority:undefined}),before=await bytes(f);assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.body()))).value.data.status,'not-created');assert.equal(await bytes(f),before);
});
test('native denial and held changes refuse before claim IO; deadline starts after approval and private input is captured',async t=>{
 const f=await phoneIssuerFixture(t),body=await f.body(),before=await bytes(f);f.control.denied=true;assert.equal((await callPhoneIssuer(f,JSON.stringify(body))).value.data.status,'not-created');assert.equal(await bytes(f),before);f.control.denied=false;
 f.control.confirm=async()=>{f.advance(10000);body.authKey='tskey-auth-MUTATED_CALLER';body.keyUntil=0;};const deliver=await f.identity.prepareSealedDeviceInvitation(f.admin,f.binding,body),result=deliver();assert.equal(result.status,'prepared');if(result.status!=='prepared')throw Error('Expected preparation');const content=openP3Invitation(result.invitation.text,result.invitation.passphrase);assert.equal(content.authKey,phoneKey);assert.equal(content.claimUntil,f.now()+300000);assert.equal(content.keyUntil,f.now()+50000);assert.equal(deliver().status,'prepared-but-undelivered');
 for(const change of ['expiry','custody','hold'] as const){const g=await phoneIssuerFixture(t),input=await g.body(),old=await bytes(g);g.control.confirm=async()=>{if(change==='expiry')g.advance(60000);else if(change==='custody')await fs.rename(path.join(g.paths.slot,'bundle.json'),path.join(g.paths.slot,'bundle-retained.json'));else await g.identity.applyRestoreHold('synthetic issuer hold');};const refused=await callPhoneIssuer(g,JSON.stringify(input));if(change==='hold')assert.equal(refused.status,401);else assert.equal(refused.value.data.status,'not-created');assert.equal(claimed(g).length,0);if(change!=='hold')assert.equal(await bytes(g),old);}
});
test('two simultaneously approved requests publish only one claim under the existing revision writer',async t=>{
 const f=await phoneIssuerFixture(t),body=JSON.stringify(await f.body());let release!:()=>void,arrived!:()=>void,n=0;const barrier=new Promise<void>(r=>{release=r;}),both=new Promise<void>(r=>{arrived=r;});f.control.confirm=async()=>{if(++n===2)arrived();await barrier;};const first=callPhoneIssuer(f,body),second=callPhoneIssuer(f,body);await both;release();const results=await Promise.all([first,second]);assert.deepEqual(results.map(r=>r.value.data.status).sort(),['not-created','prepared']);assert.equal(claimed(f).length,1);
});
for(const fault of ['random','cipher','post-seal-custody'] as const)test('prewrite '+fault+' failure creates no claim and never latches',async t=>{
 const f=await phoneIssuerFixture(t),body=JSON.stringify(await f.body()),before=await bytes(f);let calls=0;
 const random=crypto.randomBytes,cipher=crypto.createCipheriv;
 const mocked=fault==='random'?t.mock.method(crypto,'randomBytes',((...args:Parameters<typeof crypto.randomBytes>)=>{calls++;if(calls===1)throw Error('synthetic random refusal');return Reflect.apply(random,crypto,args);}) as typeof crypto.randomBytes):t.mock.method(crypto,'createCipheriv',((...args:Parameters<typeof crypto.createCipheriv>)=>{calls++;if(fault==='cipher')throw Error('synthetic seal refusal');const result=Reflect.apply(cipher,crypto,args);const final=result.final.bind(result);result.final=((...a:Parameters<typeof result.final>)=>{const value=Reflect.apply(final,result,a);sync.renameSync(path.join(f.paths.slot,'bundle.json'),path.join(f.paths.slot,'bundle-retained.json'));return value;}) as typeof result.final;return result;}) as typeof crypto.createCipheriv);syncBuiltinESMExports();
 try{assert.equal((await callPhoneIssuer(f,body)).value.data.status,'not-created');assert.equal(await bytes(f),before);assert.equal(claimed(f).length,0);assert.equal(f.identity.latched,null);assert.equal(calls,1);}finally{mocked.mock.restore();syncBuiltinESMExports();}
});
for(const frontier of ['before-replacement','after-replacement','io-refusal'] as const)test('attempted IO '+frontier+' is unknown and latched without retry or compensation',async t=>{
 let armed=false,attempts=0;const f=await phoneIssuerFixture(t,{io:{read:durableIdentityIO.read,write:async(d,b,e)=>{if(!armed)return durableIdentityIO.write(d,b,e);attempts++;if(frontier==='after-replacement')await durableIdentityIO.write(d,b,e);throw frontier==='io-refusal'?new IdentityRefusal('synthetic IO refusal'):Error('synthetic IO uncertainty');}}}),body=JSON.stringify(await f.body()),before=await bytes(f);armed=true;
 const result=await callPhoneIssuer(f,body);assert.equal(result.value.data.status,'unknown');assert.equal(attempts,1);assert.equal(claimed(f).length,0);assert.ok(f.identity.latched);assert.equal((await bytes(f))===before,frontier!=='after-replacement');assert.deepEqual(Object.keys(result.value.data),['status']);await callPhoneIssuer(f,body);assert.equal(attempts,1);armed=false;
});
for(const loss of ['custody','expiry','session'] as const)test('confirmed write then '+loss+' loss suppresses secrets without claiming nothing changed',async t=>{
 let armed=false,attempts=0;const f=await phoneIssuerFixture(t,{io:{read:durableIdentityIO.read,write:async(d,b,e)=>{await durableIdentityIO.write(d,b,e);if(armed){attempts++;afterWrite!();}}}}),body=JSON.stringify(await f.body());
 const afterWrite=()=>{if(loss==='custody')sync.renameSync(path.join(f.paths.slot,'bundle.json'),path.join(f.paths.slot,'bundle-retained.json'));else if(loss==='expiry')f.advance(60000);else f.identity.suspendHost();};armed=true;
 const result=await callPhoneIssuer(f,body);armed=false;assert.equal(attempts,1);assert.equal(claimed(f).length,1);assert.equal(f.identity.latched,null);if(loss==='session'){assert.equal(result.status,401);assert.match(JSON.stringify(result.value),/Nothing was delivered/);}else assert.deepEqual(result.value.data,{status:'prepared-but-undelivered'});assert.doesNotMatch(JSON.stringify(result.value),/Nothing changed|passphrase|ZOI1|tskey-auth-/);
});

test('transport send failure leaves the one prepared claim without retry or second response',async t=>{
 const f=await phoneIssuerFixture(t),body=JSON.stringify(await f.body()),before=f.confirms();let sends=0;await assert.rejects(callPhoneIssuer(f,body,{beforeSend:()=>{sends++;throw Error('synthetic disconnected send');}}),/disconnected send/);assert.equal(claimed(f).length,1);assert.equal(f.confirms(),before+1);assert.equal(sends,1);assert.equal(f.identity.latched,null);
});
test('an unused sealed claim remains parseable after clean restart but cannot redeem in a new auth generation',async t=>{
 const f=await phoneIssuerFixture(t),result=await callPhoneIssuer(f,JSON.stringify(await f.body())),invitation=result.value.data.invitation,content=openP3Invitation(invitation.text,invitation.passphrase);const {parseIdentityStore,createIdentityRuntime}=await import('./identity.js'),saved=parseIdentityStore(await bytes(f)),claim=(saved.accounts.find(a=>a.id===f.account) as RegisteredAccount).remote.invitations.find(i=>i.id===content.inviteId)!;assert.equal(claim.expiresAt,content.claimUntil);
 f.admin.release();assert.equal(await f.identity.close({timeoutMs:1000}),'clean');const {syntheticHostEntryAuthority,syntheticNativeConfirmation}=await import('./identity.fixture.js');const reopened=createIdentityRuntime({directory:path.join(f.root,'identity'),remotePreview:true,listenerAudience:'host-local',lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}},hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:syntheticNativeConfirmation,deviceKeyAuthority:f.a.authority});t.after(()=>reopened.close({timeoutMs:1000}));assert.equal(await reopened.open(),'ready');await reopened.issueHostSession({description:'synthetic new generation'});assert.ok(reopened.snapshot()!.authRun.generation>claim.generation);
 const {p3Client,p3Service}=await import('./p3Private.fixture.js'),connection=f.a.issue();const client=p3Client(async request=>{const input=JSON.parse(request.raw),proof=JSON.parse(Buffer.from(request.headers['x-zeroos-bootstrap'],'base64url').toString());await assert.rejects(reopened.beginDeviceEnrollment(connection.handle,input.invitation,input.browserKey,proof));return {status:403,text:'',value:null,headers:{}};},p3Service);assert.equal((await client.begin(content.claim)).status,403);assert.equal((reopened.snapshot()!.accounts.find(a=>a.id===f.account) as RegisteredAccount).remote.invitations.find(i=>i.id===content.inviteId)!.state,'prepared');
});

test('personal host session, pending target, blocked target and backup capture cannot create phone claims',async t=>{
 const f=await phoneIssuerFixture(t),body=await f.body(),content=await f.identity.issueHostSession({description:'synthetic [content-only]'});assert.equal((await callPhoneIssuer(f,JSON.stringify(body),{token:content.token})).status,403);
 const p=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Pending synthetic person',expectedRevision:f.identity.snapshot()!.revision}),pending=f.identity.hostUsersView(f.admin,f.binding).people.find(a=>a.id===p.id)!;assert.equal((await callPhoneIssuer(f,JSON.stringify({...body,targetId:p.id,accountRevision:pending.accountRevision,remoteRevision:pending.remoteRevision}))).value.data.status,'not-created');
 const fence=await f.identity.beginBackupCapture(f.root);try{assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.body()))).value.data.status,'not-created');}finally{fence.release();}
 await f.identity.setRemoteBlocked(f.admin,true,undefined,f.account);assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.body()))).value.data.status,'not-created');assert.equal(claimed(f).length,0);
});
test('maximum codec-class key is accepted and exactly one sealing operation occurs',async t=>{
 const f=await phoneIssuerFixture(t),body={...await f.body(),authKey:'tskey-auth-'+'x'.repeat(117)},cipher=crypto.createCipheriv;assert.equal(body.authKey.length,128);let count=0;const mocked=t.mock.method(crypto,'createCipheriv',((...args:Parameters<typeof crypto.createCipheriv>)=>{count++;return Reflect.apply(cipher,crypto,args);}) as typeof crypto.createCipheriv);syncBuiltinESMExports();try{const result=await callPhoneIssuer(f,JSON.stringify(body));assert.equal(result.value.data.status,'prepared');assert.equal(count,1);assert.equal(openP3Invitation(result.value.data.invitation.text,result.value.data.invitation.passphrase).authKey,body.authKey);}finally{mocked.mock.restore();syncBuiltinESMExports();}
});

test('abort before the writer creates nothing; abort after durable write delivers nothing and retains one claim',async t=>{
 const f=await phoneIssuerFixture(t),before=await bytes(f),controller=new AbortController();f.control.confirm=async()=>{controller.abort();};const delivery=await f.identity.prepareSealedDeviceInvitation(f.admin,f.binding,await f.body(),controller.signal);assert.equal(delivery().status,'not-created');assert.equal(await bytes(f),before);
 let armed=false,disconnect=()=>{};const g=await phoneIssuerFixture(t,{io:{read:durableIdentityIO.read,write:async(d,b,e)=>{await durableIdentityIO.write(d,b,e);if(armed)disconnect();}}}),body=JSON.stringify(await g.body());armed=true;const result=await callPhoneIssuer(g,body,{observe:(_req,res)=>{disconnect=()=>res.emit('close');}});armed=false;assert.equal(result.sends,0);assert.equal(claimed(g).length,1);assert.equal(g.identity.latched,null);
});
test('selected custody cannot issue for a different injected service even with a valid host proposal',async t=>{
 const f=await phoneIssuerFixture(t,{deviceKeyAuthority:{service:{serverId:'srvponmlkjihgfedcba',origin:'https://zeroos.home.arpa'},authorize:()=>null}}),before=await bytes(f),n=f.confirms();assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.body()))).value.data.status,'not-created');assert.equal(await bytes(f),before);assert.equal(f.confirms(),n);
});

for(const expiry of ['key','claim'] as const)for(const expired of [false,true])test('final custody observation crosses '+expiry+' deadline: '+(expired?'equality refuses':'unexpired control delivers'),async t=>{
 let armed=false,writes=0;const f=await phoneIssuerFixture(t,{io:{read:durableIdentityIO.read,write:async(d,b,e)=>{if(armed)writes++;await durableIdentityIO.write(d,b,e);}}}),body={...await f.body(),...(expiry==='claim'?{keyUntil:f.now()+600000}:{})};armed=true;
 const deliver=await f.identity.prepareSealedDeviceInvitation(f.admin,f.binding,body),original=f.binding.assertConfigurationFile.bind(f.binding);let checks=0;
 t.mock.method(f.binding,'assertConfigurationFile',(file:string,raw:string)=>{original(file,raw);if(++checks===2)f.advance((expiry==='key'?60000:300000)-(expired?0:1));});const result=deliver();armed=false;
 assert.ok(checks>=2);assert.equal(result.status,expired?'prepared-but-undelivered':'prepared');if(expired)assert.deepEqual(Object.keys(result),['status']);assert.equal(writes,1);assert.equal(claimed(f).length,1);assert.equal(f.identity.latched,null);
});
for(const expired of [false,true])test('post-seal prewrite custody crosses key expiry: '+(expired?'no claim write':'unexpired control writes once'),async t=>{
 let armed=false,writes=0;const f=await phoneIssuerFixture(t,{io:{read:durableIdentityIO.read,write:async(d,b,e)=>{if(armed)writes++;await durableIdentityIO.write(d,b,e);}}}),body=await f.body(),before=await bytes(f),cipher=crypto.createCipheriv,original=f.binding.assertConfigurationFile.bind(f.binding);let sealed=false,checks=0,seals=0;
 t.mock.method(f.binding,'assertConfigurationFile',(file:string,raw:string)=>{original(file,raw);if(sealed&&++checks===2)f.advance(60000-(expired?0:1));});
 const mocked=t.mock.method(crypto,'createCipheriv',((...args:Parameters<typeof crypto.createCipheriv>)=>{seals++;const result=Reflect.apply(cipher,crypto,args),final=result.final.bind(result);result.final=((...a:Parameters<typeof result.final>)=>{const value=Reflect.apply(final,result,a);sealed=true;return value;}) as typeof result.final;return result;}) as typeof crypto.createCipheriv);syncBuiltinESMExports();armed=true;
 try{const result=await callPhoneIssuer(f,JSON.stringify(body));armed=false;assert.ok(checks>=2);assert.equal(result.value.data.status,expired?'not-created':'prepared');assert.equal(seals,1);assert.equal(writes,expired?0:1);assert.equal(claimed(f).length,expired?0:1);if(expired)assert.equal(await bytes(f),before);assert.equal(f.identity.latched,null);}finally{armed=false;mocked.mock.restore();syncBuiltinESMExports();}
});
