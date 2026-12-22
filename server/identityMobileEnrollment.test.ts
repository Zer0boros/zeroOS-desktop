import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {IDENTITY_FORMAT_VERSION} from './identityFormat.js';
import {assertIdentityFormatSupported as historicalV6Gate} from './fixtures/identityFormatV6.fixture.js';
import {readContentLayout} from './contentLayout.js';
import {enrolledAuthority,enrollmentEvidence,assertEnrolledAuthority,LEGACY_ENROLLED} from './enrolledAuthority.js';
import {parseRemoteIdentity} from './identityRemoteStore.js';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {p3PrivateFixture,p3Service} from './p3Private.fixture.js';
import {deviceHash,deviceBootstrapMessage} from './deviceKeyCrypto.js';
import {mobileEnrollmentTranscript,mobilePossessionTranscript,mobileEnrollmentReadBack,mobileKeyId} from './p3MobileProtocol.js';
import {parseIdentityStore,readIdentityCheckpoint,durableIdentityIO,type IdentityRuntimeOptions,type RegisteredAccount} from './identity.js';
import type {MobileEnrollmentIntent} from '../shared/contracts/p3Mobile.js';
function canonical(value:unknown):string {if(value===null||typeof value!=='object')return JSON.stringify(value);return '{'+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';}
async function setup(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 const f=await p3PrivateFixture(t,undefined,extra),pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),approvalKey=pair.publicKey.export({type:'spki',format:'der'}).toString('base64url');
 const invitation=await f.identity.prepareDeviceInvitation(f.admin,f.accounts[0].id,f.binding);
 const body={kind:'device-key-v2',invitation:invitation.secret,browserKey:f.client.proofKey.spki,publicKey:f.client.deviceKey.spki,approvalKey:{profile:'p256-biometry-current-set-v1',publicKey:approvalKey}};
 const begin=(input=body,raw=canonical(input))=>{const p={v:1 as const,serverId:p3Service.serverId,browserKey:f.client.proofKey.spki,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:deviceHash(raw)};return f.client.request('POST','/enroll/begin',input,{'x-zeroos-bootstrap':Buffer.from(JSON.stringify({...p,signature:f.client.proofKey.sign(deviceBootstrapMessage(p3Service,'/enroll/begin',p))})).toString('base64url')},raw);};
 const finish=(intent:MobileEnrollmentIntent)=>{const body={kind:'device-key-v2',id:intent.ceremonyId,signature:f.client.deviceKey.sign(mobileEnrollmentTranscript(intent)),approvalSignature:sign('sha256',mobilePossessionTranscript(intent),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};return {body,run:()=>f.client.request('POST','/enroll/finish',body)};};
 return {...f,get identity(){return f.identity;},body,begin,finish,invitation,approvalKey};
}
test('v2 actual handler binds three keys, needs approval, and retains v1 login/legacy content',async t=>{
 const f=await setup(t),old=f.identity.snapshot()!,b=await f.begin();assert.equal(b.status,200,b.text);assert.deepEqual(Object.keys(b.value.data).sort(),['intent','kind']);assert.equal(b.value.data.kind,'device-key-v2');const intent=b.value.data.intent as MobileEnrollmentIntent;assert.equal(intent.version,2);assert.equal(intent.targetId,f.accounts[0].id);assert.equal(intent.displayName,f.accounts[0].displayName);assert.deepEqual(intent.approvalKey,f.body.approvalKey);
 const fin=f.finish(intent),r=await fin.run();assert.equal(r.status,200,r.text);const d=r.value.data;assert.deepEqual(Object.keys(d).sort(),['approvalKeyId','compareCode','credentialId','expiresAt','kind','readBack']);assert.equal(d.kind,'device-key-v2');assert.equal(d.credentialId,intent.credentialId);assert.equal(d.readBack,mobileEnrollmentReadBack(intent));assert.equal(d.approvalKeyId,mobileKeyId(f.approvalKey));assert.match(d.compareCode,/^[A-F0-9]{4}–[A-F0-9]{4}–[A-F0-9]{4}$/);
 assert.equal((await f.client.status(d.credentialId)).value.data.status,'pending');assert.equal((await f.client.request('POST','/login/begin',{kind:'device-key',credentialId:d.credentialId})).status,403);
 const before=await fs.readFile(path.join(f.root,'identity/store.json'),'utf8');assert.deepEqual((await fin.run()).value.data,d);assert.equal(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'),before);
 await f.approve(d);await f.client.login(d.credentialId);assert.equal((await f.client.request('GET','/context')).value.data.principal,f.accounts[0].id);assert.equal((await f.browsers[0].request('GET','/context')).status,200);
 const content=await f.client.request('GET','/conversations?access=user');assert.equal(content.status,200,content.text);assert.match(content.text,/needle account 0/);assert.doesNotMatch(content.text,/needle account 1/);assert.deepEqual(content.value.data,(await f.browsers[0].request('GET','/conversations?access=user')).value.data);
 const store=f.identity.snapshot()!;assert.equal(store.schemaVersion,7);assert.deepEqual(store.roles,old.roles);assert.deepEqual((store.accounts[1] as RegisteredAccount).remote.credentials[0],(old.accounts[1] as RegisteredAccount).remote.credentials[0]);assert.deepEqual(parseIdentityStore(JSON.stringify(store)),store);
});
test('v2 begin is exact canonical and retries cannot replace keys or downgrade protocol',async t=>{
 const f=await setup(t),before=f.identity.snapshot();assert.equal((await f.begin(f.body,JSON.stringify(f.body,null,2))).status,403);assert.deepEqual(f.identity.snapshot(),before);
 const b=await f.begin();assert.equal(b.status,200,b.text);const saved=f.identity.snapshot();assert.deepEqual((await f.begin()).value.data,b.value.data);assert.deepEqual(f.identity.snapshot(),saved);
 assert.equal((await f.begin({...f.body,publicKey:f.body.approvalKey.publicKey,approvalKey:{...f.body.approvalKey,publicKey:f.body.publicKey}})).status,401);assert.equal((await f.client.begin(f.invitation.secret)).status,401);assert.deepEqual(f.identity.snapshot(),saved);
});
test('wrong possession signature consumes ceremony and publishes no credential',async t=>{
 const f=await setup(t),b=await f.begin();assert.equal(b.status,200,b.text);const fin=f.finish(b.value.data.intent),before=f.identity.snapshot();assert.equal((await f.client.request('POST','/enroll/finish',{...fin.body,approvalSignature:fin.body.signature})).status,403);assert.equal((await fin.run()).status,403);assert.deepEqual(f.identity.snapshot(),before);
});
test('v2 stored transcript/key/account tampering and envelope downgrade refuse',async t=>{
 const f=await setup(t),b=await f.begin();assert.equal(b.status,200,b.text);const r=await f.finish(b.value.data.intent).run();assert.equal(r.status,200,r.text);const store=f.identity.snapshot()!;
 for(const change of [{approvalKeyId:'sha256:'+'0'.repeat(64)},{possessionTranscriptHash:'0'.repeat(64)},{publicKeySPKI:f.client.proofKey.spki},{readBack:'0'.repeat(64)},{approvalKeyRevision:0},{expiresAt:b.value.data.intent.expiresAt+900000}]){const bad=structuredClone(store);Object.assign((bad.accounts[1] as RegisteredAccount).remote.credentials.at(-1)!,change);assert.throws(()=>parseIdentityStore(JSON.stringify(bad)));}
 const downgrade=structuredClone(store);(downgrade.accounts[1] as RegisteredAccount).remote.version=4;assert.throws(()=>parseIdentityStore(JSON.stringify(downgrade)));const old=structuredClone(store);Object.assign(old,{schemaVersion:6});assert.throws(()=>parseIdentityStore(JSON.stringify(old)));
 const transplant=structuredClone(store),a=transplant.accounts[1] as RegisteredAccount,c=transplant.accounts[2] as RegisteredAccount;c.remote.credentials.push(a.remote.credentials.pop()!);c.remote.version=5;assert.throws(()=>parseIdentityStore(JSON.stringify(transplant)));
});
test('a lost peer and capture fence cannot publish a v2 claim or finish',async t=>{
 const f=await setup(t),before=f.identity.snapshot(),fence=await f.identity.beginBackupCapture(f.root);assert.equal((await f.begin()).status,403);assert.deepEqual(f.identity.snapshot(),before);fence.release();const b=await f.begin();assert.equal(b.status,200,b.text);const saved=f.identity.snapshot();f.connection.end();const lost=await f.finish(b.value.data.intent).run();assert.equal(lost.status,0);assert.equal(lost.text,'','lost trusted ingress destroys the response before HTTP');assert.deepEqual(f.identity.snapshot(),saved);
});

// Seed a future-policy record only in a stopped disposable root; this is not a producer or a live migration.
async function pendingFixture(t:test.TestContext,policy:'p3-new-person-v1'|'p3-add-device-v1',pending=true){
 const f=await setup(t);
 await f.restart(async file=>{const s=JSON.parse(await fs.readFile(file,'utf8')),a=s.accounts[1];s.schemaVersion=7;a.remote.version=5;
  if(pending){a.lifecycle='pending-confirmation';a.remote.credentials=[];const roles=(s.roles??[]).filter((r:{id:string})=>r.id!==a.id);if(roles.length)s.roles=roles;else delete s.roles;}
  const i=a.remote.invitations.find((i:{id:string})=>i.id===f.invitation.id);i.policy=policy;i.generation=s.authRun.generation+1;parseIdentityStore(JSON.stringify(s));await fs.writeFile(file,JSON.stringify(s));
 });
 const host=await f.identity.issueHostSession({description:'new-person synthetic host'}),admin=f.identity.admit(host.token,'admin')!;t.after(()=>admin.release());
 return {...f,get identity(){return f.identity;},newAdmin:admin};
}
test('pending new-person supports v2 and unchanged v1, but neither admits before Mac approval',async t=>{
 for(const version of [1,2])await t.test('wire '+version,async t=>{
  const f=await pendingFixture(t,'p3-new-person-v1'),b=version===2?await f.begin():await f.client.begin(f.invitation.secret);assert.equal(b.status,200,b.text);
  const r=version===2?await f.finish(b.value.data.intent).run():await f.client.finish(b.value.data,f.invitation.id).run();assert.equal(r.status,200,r.text);const d=r.value.data;
  assert.equal((await f.client.status(d.credentialId)).value.data.status,'pending');assert.equal((await f.client.request('POST','/login/begin',{kind:'device-key',credentialId:d.credentialId})).status,403);
  await f.identity.approveRemoteCredential(f.newAdmin,d.credentialId,d.readBack,undefined,f.accounts[0].id);await f.client.login(d.credentialId);
  const context=await f.client.request('GET','/context');assert.equal(context.status,200,context.text);assert.equal(context.value.data.capabilities.super,false);
 });
});
test('pending Add-device and established New-person policies both refuse',async t=>{
 for(const [policy,pending]of [['p3-add-device-v1',true],['p3-new-person-v1',false]] as const)await t.test(policy,async t=>{
  const f=await pendingFixture(t,policy,pending),before=f.identity.snapshot();assert.equal((await f.begin()).status,401);assert.equal((await f.client.begin(f.invitation.secret)).status,401);assert.deepEqual(f.identity.snapshot(),before);
 });
});
test('restart retains the key binding but never revives an unpublished ceremony',async t=>{
 const f=await setup(t),b=await f.begin();assert.equal(b.status,200,b.text);const fin=f.finish(b.value.data.intent);await f.restart();
 const before=f.identity.snapshot();assert.equal((await fin.run()).status,403);assert.equal((await f.begin()).status,401);assert.equal((f.identity.snapshot()!.accounts[1] as RegisteredAccount).remote.credentials.length,1);assert.equal((before!.accounts[1] as RegisteredAccount).remote.credentials.length,1);
});
test('required write failure stays latched and never reconciles as a successful finish',async t=>{
 let fail=false;const f=await setup(t,{io:{read:durableIdentityIO.read,write:async(...args)=>{if(fail)throw Error('synthetic required write failure');await durableIdentityIO.write(...args);}}});
 const b=await f.begin();assert.equal(b.status,200,b.text);const fin=f.finish(b.value.data.intent);fail=true;
 assert.equal((await fin.run()).status,403);assert.match(f.identity.latched??'',/write failed/);assert.equal((await fin.run()).status,403);assert.equal((f.identity.snapshot()!.accounts[1] as RegisteredAccount).remote.credentials.length,1);fail=false;
});
test('v7 checkpoint/Python readers preserve bytes and the frozen v6 reader refuses',async t=>{
 const f=await setup(t),b=await f.begin();assert.equal(b.status,200,b.text);assert.equal((await f.finish(b.value.data.intent).run()).status,200);
 const file=path.join(f.root,'identity/store.json'),bytes=await fs.readFile(file,'utf8');assert.throws(()=>historicalV6Gate(JSON.parse(bytes)),/identity-format-newer/);
 assert.equal((await readIdentityCheckpoint(f.root))!.store.schemaVersion,7);assert.equal(readContentLayout(f.root,2).partitions!.length,2);
 const program="import sys,json,pathlib;sys.path.insert(0,'scripts');import content_layout as c,private_connection as p,restore_promotion as r;root=pathlib.Path(sys.argv[1]);s=json.loads((root/'identity/store.json').read_text());assert c.read_layout(root)['layoutVersion']==2;assert r.identity_evidence(root)[0]['schemaVersion']==7;assert p.enrolled(s) is not None;assert len(c.reader_capability(c.BASE)['readerFingerprint'])==64;print('v7 readers PASS')";
 assert.match(execFileSync('/usr/bin/python3',['-B','-c',program,f.root],{encoding:'utf8'}),/v7 readers PASS/);assert.equal(await fs.readFile(file,'utf8'),bytes);
});
test('remote5 preserves mixed v1/v2 and retained passkey recovery capacity; new v1 invitation never downgrades',async t=>{
 const f=await setup(t),legacy=await f.enroll();await f.approve(legacy.done);const b=await f.begin();assert.equal(b.status,200,b.text);assert.equal((await f.finish(b.value.data.intent).run()).status,200);
 const remote=(f.identity.snapshot()!.accounts[1] as RegisteredAccount).remote;assert.deepEqual(parseRemoteIdentity(remote),remote);
 const retained=structuredClone(remote),passkey=retained.credentials[0];if(passkey.kind)throw Error('expected legacy fixture');passkey.state='revoked';
 while(retained.credentials.length<17)retained.credentials.push({...passkey,id:randomBytes(16).toString('base64url'),userHandle:retained.userHandle});
 assert.deepEqual(parseRemoteIdentity(retained),retained);const noPasskey=structuredClone(retained);noPasskey.credentials=noPasskey.credentials.filter(c=>c.kind);
 while(noPasskey.credentials.length<17){const c=structuredClone(noPasskey.credentials.find(c=>c.kind==='device-key-v1')!);c.id=randomBytes(16).toString('base64url');c.state='revoked';noPasskey.credentials.push(c);}
 assert.throws(()=>parseRemoteIdentity(noPasskey),/remote-recovery-capacity/);
 await f.identity.prepareDeviceInvitation(f.admin,f.accounts[0].id,f.binding);assert.equal((f.identity.snapshot()!.accounts[1] as RegisteredAccount).remote.version,5);assert.equal(f.identity.snapshot()!.schemaVersion,7);
});

// Metadata readers must preserve recorded browser bindings without deriving one from P3-only records.
test('supported Identity versions retain recorded browser authority in both readers',()=>{
 const authority={origin:'https://alpha.example.test:8443',rpId:'alpha.example.test'};
 for(let schemaVersion=3;schemaVersion<=IDENTITY_FORMAT_VERSION;schemaVersion++){
  const value={schemaVersion,enrolledAuthority:authority};assert.deepEqual(enrolledAuthority(value),authority);assert.throws(()=>assertEnrolledAuthority(value,{origin:'https://beta.example.test',rpId:'beta.example.test'}),/differs/);
  assert.equal(pythonEnrolled(value),JSON.stringify([authority.origin,authority.rpId]));
 }
 const future={schemaVersion:IDENTITY_FORMAT_VERSION+1,enrolledAuthority:authority};
 assert.throws(()=>enrolledAuthority(future),/Invalid enrolled authority/);
 assert.equal(pythonEnrolled(future),'refused');
});
function pythonEnrolled(value:unknown){
 const code="import sys,json;sys.path.insert(0,'scripts');import private_connection as p\ntry:\n print(json.dumps(p.enrolled(json.loads(sys.argv[1])),separators=(',',':')))\nexcept ValueError:\n print('refused')";
 return execFileSync('/usr/bin/python3',['-B','-c',code,JSON.stringify(value)],{encoding:'utf8'}).trim();
}
test('only legacy or unknown evidence infers a browser authority; P3 records never do',()=>{
 for(const kind of ['device-key-v1','device-key-v2'])for(const policy of ['p3-add-device-v1','p3-new-person-v1']){
  const value={schemaVersion:7,accounts:[{remote:{credentials:[{kind}],invitations:[{policy}]}}]};
  assert.equal(enrollmentEvidence(value),false);assert.equal(enrolledAuthority(value),null);assert.equal(pythonEnrolled(value),'null');
  for(const legacy of [{}, {kind:'future-device'},null]){
   const mixed={...value,remote:{credentials:[legacy],invitations:[]}};
   assert.equal(enrollmentEvidence(mixed),true);assert.deepEqual(enrolledAuthority(mixed),LEGACY_ENROLLED);assert.equal(pythonEnrolled(mixed),JSON.stringify([LEGACY_ENROLLED.origin,LEGACY_ENROLLED.rpId]));
  }
  const invitation={...value,remote:{credentials:[],invitations:[{policy:'future-invitation'}]}};
  assert.equal(enrollmentEvidence(invitation),true);assert.deepEqual(enrolledAuthority(invitation),LEGACY_ENROLLED);assert.equal(pythonEnrolled(invitation),JSON.stringify([LEGACY_ENROLLED.origin,LEGACY_ENROLLED.rpId]));
 }
});

test('actual P3-only claim and finish preserve the absence of a browser authority',async t=>{
 const f=await setup(t);
 await f.restart(async file=>{
  const s=JSON.parse(await fs.readFile(file,'utf8'));delete s.enrolledAuthority;
  for(const a of s.accounts){if(!a.remote)continue;a.remote.credentials=[];a.remote.invitations=a.remote.invitations.filter((i:{policy:string})=>i.policy==='p3-add-device-v1');for(const i of a.remote.invitations)i.generation=s.authRun.generation+1;}
  await fs.writeFile(file,JSON.stringify(s));
 });
 const host=await f.identity.issueHostSession({description:'P3-only fixture'}),admin=f.identity.admit(host.token,'admin')!;t.after(()=>admin.release());
 const b=await f.begin();assert.equal(b.status,200,b.text);assert.equal(Object.hasOwn(f.identity.snapshot()!,'enrolledAuthority'),false);
 const finished=await f.finish(b.value.data.intent).run();assert.equal(finished.status,200,finished.text);assert.equal(Object.hasOwn(f.identity.snapshot()!,'enrolledAuthority'),false);
});

test('v2 finish and result replay stop exactly at the original ceremony deadline',async t=>{
 for(const completed of [false,true])await t.test(completed?'completed replay':'unpublished finish',async t=>{
  let at=Date.now();const f=await setup(t,{now:()=>at}),b=await f.begin();assert.equal(b.status,200,b.text);const fin=f.finish(b.value.data.intent);
  if(completed)assert.equal((await fin.run()).status,200);
  const before=f.identity.snapshot();at=b.value.data.intent.expiresAt;
  assert.equal((await fin.run()).status,403);assert.deepEqual(f.identity.snapshot(),before);
  if(completed)assert.equal(f.identity.remoteRequestStatus(b.value.data.intent.credentialId),'pending','review lifetime does not extend the enrollment ceremony');
 });
});
test('concurrent v2 finishes publish one credential and exact later retry only reads it',async t=>{
 const f=await setup(t),b=await f.begin();assert.equal(b.status,200,b.text);const fin=f.finish(b.value.data.intent);
 const replies=await Promise.all([fin.run(),fin.run()]);assert.deepEqual(replies.map(r=>r.status).sort(),[200,403]);
 const before=f.identity.snapshot();assert.equal((before!.accounts[1] as RegisteredAccount).remote.credentials.filter(c=>c.kind==='device-key-v2').length,1);
 assert.deepEqual((await fin.run()).value.data,replies.find(r=>r.status===200)!.value.data);assert.deepEqual(f.identity.snapshot(),before);
});
test('v2 active key survives clean restart but revocation stops sign-in and finish replay',async t=>{
 const f=await setup(t),b=await f.begin();assert.equal(b.status,200,b.text);const fin=f.finish(b.value.data.intent),r=await fin.run();assert.equal(r.status,200,r.text);await f.approve(r.value.data);await f.client.login(r.value.data.credentialId);
 await f.restart();assert.equal((await f.client.request('GET','/context')).status,401);await f.client.login(r.value.data.credentialId);
 const host=await f.identity.issueHostSession({description:'revocation fixture'}),admin=f.identity.admit(host.token,'admin')!;t.after(()=>admin.release());
 await f.identity.revokeRemoteCredential(admin,r.value.data.credentialId,undefined,f.accounts[0].id);
 assert.equal((await f.client.request('GET','/context')).status,401);assert.equal((await f.client.request('POST','/login/begin',{kind:'device-key',credentialId:r.value.data.credentialId})).status,403);assert.equal((await fin.run()).status,403);
 assert.equal(((f.identity.snapshot()!.accounts[1] as RegisteredAccount).remote.credentials.find(c=>c.id===r.value.data.credentialId)!).state,'revoked');
});
