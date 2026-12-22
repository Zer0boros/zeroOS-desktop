import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {p3PrivateFixture,p3Client,p3Peer,p3Service,type P3Request} from './p3Private.fixture.js';
import {matchesChatSearch,snippetFor} from '../src/lib/zeroos/chatListPresentation.js';
import {deviceHash} from './deviceKeyCrypto.js';
const barrier=()=>{let release!:()=>void;const promise=new Promise<void>(r=>{release=r;});return {promise,release};};
async function files(root:string,partition:string){const base=path.join(root,'personal',partition);return Promise.all(['conversations/user.json','imagine.json'].map(async name=>deviceHash(await fs.readFile(path.join(base,name)))));}
async function signed(t:test.TestContext){const f=await p3PrivateFixture(t),e=await f.enroll();await f.approve(e.done);await f.client.login(e.done.credentialId);return {...f,e};}
test('actual shared HTTP owner adds P3 to the same account and reads existing text and image search inputs',async t=>{
 const f=await p3PrivateFixture(t),before=await files(f.root,f.accounts[0].partitionId),e=await f.enroll();assert.equal(e.challenge.credentialId,e.done.credentialId);assert.equal(e.done.id,undefined);assert.deepEqual(Object.keys(e.done).sort(),['compareCode','credentialId','expiresAt','readBack']);assert.match(e.done.compareCode,/^[A-F0-9]{4}–[A-F0-9]{4}–[A-F0-9]{4}$/);
 assert.equal((await f.client.status(e.done.credentialId)).value.data.status,'pending');await f.approve(e.done);const status=await f.client.status(e.done.credentialId);assert.equal(status.value.data.status,'approved');assert.equal(status.value.data.credentialId,e.done.credentialId);assert.equal(typeof status.value.data.checkedAt,'string');assert(Number.isFinite(Date.parse(status.value.data.checkedAt)));
 const login=await f.client.login(e.done.credentialId);assert.deepEqual(Object.keys(login.value.data).sort(),['expiresAt','sessionId']);assert.match(login.headers['set-cookie'],/^__Host-zeroos_personal=[A-Za-z0-9_-]{43}; Secure; HttpOnly; SameSite=Strict; Path=\/; Expires=/);
 const context=await f.client.request('GET','/context');assert.equal(context.status,200,context.text);assert.equal(context.value.data.principal,f.accounts[0].id);assert.deepEqual(context.value.data.server,{...p3Service,caPins:{current:'sha256:'+'a'.repeat(64)}});assert.equal(context.value.data.repliesAvailable,false);
 const text=await f.client.request('GET','/conversations?access=user'),revision=context.value.data.toolGrantRevision,images=await f.client.request('GET','/imagine/conversations?grant='+revision),image=await f.client.request('GET','/imagine/'+f.imageId+'?grant='+revision);
 assert.equal(text.status,200,text.text);assert.equal(images.status,200,images.text);assert.equal(image.status,200,image.text);assert.equal(image.value.data.mediaType,'image/png');assert.equal(images.value.data.workspace.conversations[0].messages[1].personalImageId,f.imageId);
 assert.equal(text.value.data.workspace.conversations.filter((c:Parameters<typeof matchesChatSearch>[0])=>matchesChatSearch(c,'needle account 0')).length,3);assert.match(snippetFor(text.value.data.workspace.conversations[0],'needle'),/needle account 0/);assert.equal(matchesChatSearch(images.value.data.workspace.conversations[0],'amber vessel 0'),true);
 assert.deepEqual(text.value.data,(await f.browsers[0].request('GET','/conversations?access=user')).value.data);assert.deepEqual(await files(f.root,f.accounts[0].partitionId),before);
 assert.equal((await f.client.request('GET','/')).status,403);assert.equal((await f.client.request('GET','/health')).status,403);assert.equal((await f.client.request('POST','/login/begin',{browserKey:f.client.proofKey.raw})).status,403);
});
test('P3 status is signed proof plus exact peer/service binding and cannot read another device or legacy credential',async t=>{
 const f=await p3PrivateFixture(t);let handle=f.connection.handle;const client=p3Client(input=>f.invoke(input,handle)),e=await f.enroll(client);
 assert.equal((await client.status(e.done.credentialId)).value.data.status,'pending');handle=f.a.issue({...p3Peer,stableId:'another-node'}).handle;assert.equal((await client.status(e.done.credentialId)).status,404);handle=f.connection.handle;
 assert.equal((await client.request('GET','/enrollment/status',{}, {'x-zeroos-enrollment':'not-json'})).value.code,'ZEROOS-ENROLL-401');assert.equal((await client.status(f.browsers[0].auth.id)).value.code,'ZEROOS-ENROLL-401');assert.equal((await f.client.status(e.done.credentialId)).status,404);assert.equal((await client.status(e.done.credentialId,Date.now()-301000)).value.code,'ZEROOS-ENROLL-401-CLOCK');
 const result=await client.request('POST','/login/begin',{kind:'device-key',credentialId:e.done.credentialId});assert.equal(result.status,403);assert.deepEqual(result.value,{ok:false,error:{message:'Personal request unavailable.'}});
 await f.identity.revokeRemoteInvitation(f.admin,e.invitation.id,undefined,f.accounts[0].id);assert.equal((await client.status(e.done.credentialId)).value.data.status,'declined');
});
test('two registered accounts with equal logical content IDs remain isolated across actual P3 handlers',async t=>{
 const f=await signed(t),other=p3Client(input=>f.invoke(input,f.connection.handle)),e=await f.enroll(other,f.accounts[1].id);await f.approve(e.done,f.accounts[1].id);await other.login(e.done.credentialId);
 const a=await f.client.request('GET','/conversations?access=user'),b=await other.request('GET','/conversations?access=user');assert.match(a.text,/needle account 0/);assert.doesNotMatch(a.text,/needle account 1/);assert.match(b.text,/needle account 1/);assert.doesNotMatch(b.text,/needle account 0/);
 const revision=(await other.request('GET','/context')).value.data.toolGrantRevision,ownImage=await other.request('GET','/imagine/'+f.imageId+'?grant='+revision),firstImage=await f.client.request('GET','/imagine/'+f.imageId+'?grant='+(await f.client.request('GET','/context')).value.data.toolGrantRevision);assert.notEqual(ownImage.value.data.contentBase64,firstImage.value.data.contentBase64);
 assert.equal((await f.client.request('GET','/context',{}, {cookie:other.cookie()})).status,401);assert.equal((await f.client.request('GET','/context',{}, {cookie:'__Host-zeroos_personal='+f.browsers[0].token()})).status,403);
 const swapped=await f.browsers[0].request('GET','/context',{},true,{cookie:f.client.cookie()});assert.notEqual(swapped.status,200);assert.equal((await f.browsers[0].request('GET','/context')).status,200);
});
test('signed context projects current grants; revoke/regrant cannot reuse a stale image grant',async t=>{
 const f=await signed(t),before=await f.client.request('GET','/context'),revision=before.value.data.toolGrantRevision;await f.feature(f.accounts[0].id,'imagine',false);
 const off=await f.client.request('GET','/context');assert.equal(off.value.data.features.imagine,false);assert.equal((await f.client.request('GET','/imagine?grant='+revision)).status,403);assert.equal((await f.client.request('GET','/conversations?access=user')).status,200);
 await f.feature(f.accounts[0].id,'imagine',true);const current=(await f.client.request('GET','/context')).value.data.toolGrantRevision;assert.notEqual(current,revision);assert.equal((await f.client.request('GET','/imagine?grant='+revision)).status,403);assert.equal((await f.client.request('GET','/imagine?grant='+current)).status,200);
});
for(const event of ['regrant','revoke','ingress'] as const)test('P3 image delivery remains fenced across '+event,async t=>{
 const f=await signed(t),revision=(await f.client.request('GET','/context')).value.data.toolGrantRevision,entered=barrier(),release=barrier(),original=fs.open;let held=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof original>)=>{const handle=await original(...args);if(!held&&String(args[0])===path.join(f.root,'personal',f.accounts[0].partitionId,'imagine.json')){held=true;const read=handle.read.bind(handle);t.mock.method(handle,'read',async(...a:unknown[])=>{entered.release();await release.promise;return Reflect.apply(read,handle,a);});}return handle;});
 const pending=f.client.request('GET','/imagine/'+f.imageId+'?grant='+revision);await entered.promise;
 try{if(event==='regrant'){await f.feature(f.accounts[0].id,'imagine',false);await f.feature(f.accounts[0].id,'imagine',true);}else if(event==='revoke')await f.identity.revokeRemoteCredential(f.admin,f.e.done.credentialId,undefined,f.accounts[0].id);else f.connection.end();}finally{release.release();}
 const result=await pending;assert.notEqual(result.status,200);assert.doesNotMatch(result.text,/contentBase64/);assert.equal((await f.browsers[0].request('GET','/context')).status,200);
});
test('P3 duplicate headers/JSON, foreign origin and forged handles refuse before enrollment state changes',async t=>{
 const f=await p3PrivateFixture(t),i=await f.identity.prepareDeviceInvitation(f.admin,f.accounts[0].id,f.binding),before=f.identity.snapshot();let last:P3Request|undefined;const client=p3Client(async input=>{last=input;return f.invoke(input,{});});assert.equal((await client.begin(i.secret)).status,403);assert.deepEqual(f.identity.snapshot(),before);
 assert.equal((await f.invoke(last!,f.connection.handle,['Host','zeroos.home.arpa'])).status,403);assert.equal((await f.invoke({...last!,headers:{...last!.headers,origin:'https://wrong.invalid'}},f.connection.handle)).status,403);
 const duplicate=last!.raw.replace('"kind":"device-key"','"kind":"device-key","kind":"device-key"');assert.equal((await f.invoke({...last!,raw:duplicate,headers:{...last!.headers,'content-length':String(Buffer.byteLength(duplicate))}},f.connection.handle)).status,403);assert.deepEqual(f.identity.snapshot(),before);
 const spaced=JSON.stringify(JSON.parse(last!.raw),null,2);assert.equal((await f.invoke({...last!,raw:spaced,headers:{...last!.headers,'content-length':String(Buffer.byteLength(spaced))}},f.connection.handle)).status,200);
});
test('P3 exact lost-finish mapping and session proof errors never emit destructive credential instructions',async t=>{
 const f=await signed(t);assert.deepEqual((await f.e.finish.run()).value.data,f.e.done);const stale=f.client.proof('GET','/context','',Date.now()-31000),clock=await f.client.request('GET','/context',{}, {'x-zeroos-proof':stale});assert.equal(clock.value.code,'ZEROOS-IDENTITY-005');assert(clock.headers.date);
 const p=f.client.proof('GET','/context',''),first=await f.client.request('GET','/context',{}, {'x-zeroos-proof':p}),replay=await f.client.request('GET','/context',{}, {'x-zeroos-proof':p});assert.equal(first.status,200);assert.equal(replay.value.code,'ZEROOS-IDENTITY-005');
 const wrong=JSON.parse(Buffer.from(f.client.proof('GET','/context',''),'base64url').toString());wrong.signature=Buffer.alloc(64,9).toString('base64url');assert.equal((await f.client.request('GET','/context',{}, {'x-zeroos-proof':Buffer.from(JSON.stringify(wrong)).toString('base64url')})).value.code,'ZEROOS-IDENTITY-001');
 const loggedOut=await f.client.request('POST','/logout');assert.equal(loggedOut.status,200,loggedOut.text);assert.match(loggedOut.headers['set-cookie'],/Max-Age=0/);const ended=await f.client.request('GET','/context');assert.equal(ended.value.code,'ZEROOS-IDENTITY-001');assert.doesNotMatch(ended.text,/CREDENTIAL_|DEVICE_NOT_|INVITE_|ENROLL_SETUP/);
 const unknown=await f.client.request('GET','/context',{}, {cookie:'__Host-zeroos_personal='+randomBytes(32).toString('base64url')});assert.equal(unknown.value.code,'ZEROOS-IDENTITY-001');
});
