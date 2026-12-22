/** Safe: disposable roots, synthetic keys and provider, in-memory HTTP. No sockets or models. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {randomBytes,createHash,generateKeyPairSync,sign} from 'node:crypto';
import {p3PrivateFixture,p3Service,p3Client,p3TestAuthority} from './p3Private.fixture.js';
import {deviceHash,deviceBootstrapMessage} from './deviceKeyCrypto.js';
import {mobileEnrollmentTranscript,mobilePossessionTranscript} from './p3MobileProtocol.js';
import {openP3Invitation} from './p3InvitationCrypto.js';
import {parseIdentityStore,durableIdentityIO,type IdentityRuntimeOptions,type RegisteredAccount} from './identity.js';
import {InvitationKeyCleanup,parseMobileInvitations,mobileInvitationData} from './identityMobileInvitations.js';
import type {InvitationProvider,InvitationKeyResult} from './p3InvitationProvider.js';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createIdentityRouteHandler} from './routes/identity.js';
import {P3_INVITATION_REFUSED_CODE,P3_INVITATION_REFUSED_COPY} from './privateListener.js';
import {readJson} from './identity.fixture.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {seedLocalStores} from './contentLayout.fixture.js';
import {captureDataRoot} from './backupCapture.js';
import {qualifyRestoredRoot} from './restoreQualification.js';
import {planRemoteSection} from './identityRemoteSection.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {HOST_USERS_ACCESS_ENDPOINT} from '../shared/contracts/hostUsersAccess.js';
function requestId(){const b=randomBytes(16);b.writeUIntBE(Date.now(),0,6);return b.toString('base64url');}
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
function canonical(value:unknown):string {if(value===null||typeof value!=='object')return JSON.stringify(value);return '{'+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';}
async function fixture(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 let provider:InvitationProvider|null=null,issues=0,revokes=0;
 const controls:{issue?:(check:()=>void,signal?:AbortSignal)=>Promise<InvitationKeyResult>;check?:()=>void;revoke?:()=>Promise<boolean>}={};
 const f=await p3PrivateFixture(t,undefined,{...extra,invitationProvider:()=>provider});
 const enrolled=await f.enroll();await f.approve(enrolled.done);
 const role=async(action:'set-super'|'set-invite',on:boolean)=>{const r=f.identity.hostUsersView(f.admin,f.binding).people.find(r=>r.id===f.accounts[0].id)!;await f.identity.hostManage(f.admin,{action,targetId:r.id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision,rolesRevision:r.rolesRevision,...(action==='set-super'?{super:on}:{canInvite:on})},f.binding);};
 await role('set-super',true);await role('set-invite',true);await f.client.login(enrolled.done.credentialId);
 const issued:InvitationKeyResult={state:'issued',keyId:'synthetic-key',keyUntil:Date.now()+86400000,key:'tskey-auth-synthetic-never-live'};
 provider={binding:{storeId:f.identity.snapshot()!.storeId,...p3Service,tailnetId:'synthetic-tailnet',caPin:'sha256:'+'a'.repeat(64),configurationSha256:createHash('sha256').update(await fs.readFile(path.join(f.binding.selection.configurationDirectory,'config.json'))).digest('hex'),custodySha256:'b'.repeat(64),providerSha256:'c'.repeat(64)},check(){controls.check?.();},async issue(check,signal){issues++;return controls.issue?controls.issue(check,signal):issued;},async revoke(id){assert.equal(id,'synthetic-key');revokes++;return controls.revoke?controls.revoke():true;}};
 const context=()=>f.client.request('GET','/context');
 const input=async()=>({version:1 as const,requestId:requestId(),displayName:'Synthetic invitee',expectedRevision:f.identity.snapshot()!.revision,grantRevision:(await context()).value.data.management.grantRevision});
 const create=(body:Record<string,unknown>)=>f.client.request('POST','/users/phone-invitations',body);
 const status=(id:string)=>f.client.request('POST','/users/phone-invitations/status',{version:1,requestId:id});
 return {...f,get identity(){return f.identity;},get connection(){return f.connection;},role,issued,controls,context,input,create,status,counts:()=>({issues,revokes}),credentialId:enrolled.done.credentialId,disableProvider:()=>{provider=null;}};
}
function hostRequest(f:Awaited<ReturnType<typeof fixture>>,body:unknown,origin='http://127.0.0.1:8080'){
 const req=Object.assign(Readable.from([typeof body==='string'?body:JSON.stringify(body)]),{method:'POST',headers:{origin,cookie:'zeroos_identity='+f.host.token}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:any;
 const done=createIdentityRouteHandler(f.identity,f.binding)({req,res,url:new URL('http://127.0.0.1:8080'+HOST_USERS_ACCESS_ENDPOINT),readJson,sendJson:(_r,s,b)=>{status=s;value=b;}}).then(()=>({status,value}));
 return {done,abort:()=>{Object.assign(res,{destroyed:true});res.emit('close');}};
}
async function freshPhoneHost(t: test.TestContext, outcome: InvitationKeyResult['state']) {
  let provider: InvitationProvider | null = null;
  let issued = 0;
  const f = await privateListenerFixture(t, {
    deviceKeyAuthority: p3TestAuthority().authority,
    invitationProvider: () => provider,
  });
  const before = f.identity.snapshot()!;
  assert.equal(before.management, undefined);
  const configuration = await fs.readFile(path.join(f.binding.selection.configurationDirectory, 'config.json'));
  provider = {
    binding: {
      storeId: before.storeId, ...p3Service, tailnetId: 'synthetic-tailnet',
      caPin: 'sha256:' + 'a'.repeat(64), custodySha256: 'b'.repeat(64), providerSha256: 'c'.repeat(64),
      configurationSha256: createHash('sha256').update(configuration).digest('hex'),
    },
    check() {},
    async issue(check) {
      check();
      issued++;
      const pending = parseIdentityStore(await fs.readFile(path.join(f.root, 'identity', 'store.json'), 'utf8'));
      assert.equal(pending.schemaVersion, 12);
      assert.equal(pending.management, undefined);
      assert.equal(pending.mobileInvitations?.[0].stage, 'issuing');
      assert.equal(JSON.parse(await fs.readFile(path.join(f.root, 'content-layout.json'), 'utf8')).version, 1);
      assert.throws(() => parseIdentityStore(JSON.stringify({...pending, schemaVersion:11})));
      const localOnly = {...pending};
      delete localOnly.remote;
      assert.throws(() => parseIdentityStore(JSON.stringify(localOnly)));
      if (outcome !== 'issued') return outcome === 'not-issued' ? {state:'not-issued'} : {state:'unknown',keyId:null,keyUntil:null};
      return {state:'issued', keyId:'synthetic-key', keyUntil:Date.now()+86400000, key:'tskey-auth-synthetic-never-live'};
    },
    async revoke() { return true; },
  };
  const input = {version:1, requestId:requestId(), displayName:'First phone user', expectedRevision:before.revision, grantRevision:1};
  const raw = Buffer.from(JSON.stringify(input));
  return {f, before, raw, issues: () => issued};
}

test('a fresh host can invite its first phone user without a prior browser invitation', async t => {
  const {f, before, raw, issues} = await freshPhoneHost(t, 'issued');
  const result = await f.identity.hostCreateMobileInvitation(f.admin, f.binding, raw);
  assert.equal(result.state, 'prepared');
  assert.ok(result.delivery);
  const replay = await f.identity.hostCreateMobileInvitation(f.admin, f.binding, raw);
  assert.equal(replay.targetId, result.targetId);
  assert.equal(replay.delivery, null);
  assert.equal(issues(), 1);
  const saved = parseIdentityStore(await fs.readFile(path.join(f.root, 'identity', 'store.json'), 'utf8'));
  assert.equal(saved.schemaVersion, 12);
  assert.equal(saved.accounts.length, before.accounts.length + 1);
  assert.equal(saved.mobileInvitations?.length, 1);
  assert.equal(saved.mobileInvitations?.[0].targetId, result.targetId);
});

for (const outcome of ['not-issued','unknown'] as const) {
  test(`first host invitation with provider result ${outcome} survives restart without creating a person or reissuing a key`, async t => {
    const {f, raw, issues} = await freshPhoneHost(t, outcome);
    const expected = outcome === 'not-issued' ? 'not-created' : 'unknown';
    const result = await f.identity.hostCreateMobileInvitation(f.admin, f.binding, raw);
    assert.equal(result.state, expected);
    assert.equal(result.delivery, null);
    await f.restart(async storeFile => {
      const bytes = await fs.readFile(storeFile);
      assert.equal((await planRemoteSection(path.dirname(storeFile))).state, 'present');
      assert.deepEqual(await fs.readFile(storeFile), bytes);
    });
    const snapshot = f.identity.snapshot()!;
    assert.equal(snapshot.management, undefined);
    assert.equal(snapshot.accounts.length, 1);
    assert.equal(snapshot.mobileInvitations?.[0].stage, expected);
    const host = await f.identity.issueHostSession({description:'fresh host after restart'});
    const admin = f.identity.admit(host.token, 'admin')!;
    try {
      // A new host session cannot claim or remint the old session's operation.
      await assert.rejects(f.identity.hostCreateMobileInvitation(admin, f.binding, raw), {code:'MOBILE_STALE'});
      assert.equal(f.identity.snapshot()!.mobileInvitations?.length, 1);
      assert.equal(issues(), 1);
    } finally { admin.release(); }
  });
}

test('a first-phone receipt with no registered person survives a packaged backup and qualified staged restore', async t => {
  const {f, raw} = await freshPhoneHost(t, 'not-issued');
  assert.equal((await f.identity.hostCreateMobileInvitation(f.admin, f.binding, raw)).state, 'not-created');
  const top = path.dirname(f.root);
  await seedLocalStores(f.root, f.personal, true);
  const staged = await captureDataRoot(f.root, {
    temporaryRoot: top,
    captureIdentity: async work => {
      const gate = await f.identity.beginBackupCapture(f.root);
      try { await gate.wait(work()); } finally { gate.release(); }
    },
  });
  const output = path.join(top, 'first-phone-backup');
  const restored = path.join(top, 'first-phone-restore');
  const env = {PATH:process.env.PATH, HOME:top, TMPDIR:top, ZEROOS_DATA_ROOT:staged.dataRoot,
    ZEROOS_BACKUP_ORIGINAL_ROOT:f.root, ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,
    ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt};
  const execute = promisify(execFile);
  await execute('/bin/bash', ['scripts/backup-zeroos-data.sh','--output',output], {env,timeout:30000});
  await execute('python3',['-B','scripts/backup_inventory.py','verify',output], {env,timeout:15000});
  await execute('python3',['-B','scripts/backup_inventory.py','restore',output,restored], {env,timeout:15000});
  const root = path.join(restored,'ZeroOS');
  const store = parseIdentityStore(await fs.readFile(path.join(root,'identity','store.json'),'utf8'));
  assert.equal(store.management,undefined);
  assert.deepEqual(store.mobileInvitations,f.identity.snapshot()!.mobileInvitations);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'content-layout.json'),'utf8')).partitions,[]);
  const manifest = await fs.readFile(path.join(output,'MANIFEST.sha256'),'utf8');
  const digest = createHash('sha256').update(manifest).digest('hex');
  const result = await qualifyRestoredRoot({root, temporaryPath:restored, backupName:'first-phone-backup',
    manifestBytes:manifest, recoveryPoint:{backupSchemaVersion:'3',manifestSha256:digest,
      createdAt:staged.capturedAt,includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
  assert.equal(result.offlinePromotion?.identity,'protected-v12',JSON.stringify(result.services));
  const receipt = path.join(restored,'RESTORE-QUALIFICATION.json');
  await fs.writeFile(receipt,JSON.stringify(result));
  const check = "import sys,json;sys.path.insert(0,'scripts');import restore_promotion as p;from content_layout import reader_capability;p.compatible_checkpoint(sys.argv[1],json.load(open(sys.argv[2])),reader={'content':reader_capability(p.ROOT)},manifest_sha=sys.argv[3])";
  await execute('python3',['-B','-c',check,root,receipt,digest],{env,timeout:10000});
  await staged.cleanup();
});

test('host invitation route holds lifecycle work until cancellation cleanup settles and status never remints',async t=>{
 const f=await fixture(t),arrived=deferred(),release=deferred(),revoking=deferred(),revoked=deferred();f.controls.revoke=async()=>{revoking.resolve();await revoked.promise;return true;};f.controls.issue=async()=>{arrived.resolve();await release.promise;return f.issued;};
 const input=await f.input(),request=hostRequest(f,{action:'phone-invite',request:input});await arrived.promise;
 assert.equal(ordinaryOperations.hasWork(),true);assert.equal(ordinaryOperations.closeForRootTransition(),null);
 const pending=await hostRequest(f,{action:'phone-invite-status',request:{version:1,requestId:input.requestId}}).done;assert.equal(pending.status,200);assert.equal(pending.value.data.state,'pending');assert.equal(pending.value.data.delivery,null);
 request.abort();assert.equal(ordinaryOperations.hasWork(),true);release.resolve();await revoking.promise;assert.equal(ordinaryOperations.hasWork(),true,'cancelled request still owns separately delayed revoke');revoked.resolve();const cancelled=await request.done;assert.equal(cancelled.status,0);assert.equal(ordinaryOperations.hasWork(),false);assert.deepEqual(f.counts(),{issues:1,revokes:1});
 const after=await hostRequest(f,{action:'phone-invite-status',request:{version:1,requestId:input.requestId}}).done;assert.equal(after.value.data.state,'not-created');assert.equal(after.value.data.delivery,null);assert.deepEqual(f.counts(),{issues:1,revokes:1});
});
test('host invitation route keeps the frozen result and refuses duplicate fields or wrong origin before issuance',async t=>{
 const f=await fixture(t),input=await f.input(),body={action:'phone-invite',request:input};
 const duplicate=JSON.stringify(body).replace('"version":1','"version":1,"version":1');assert.equal((await hostRequest(f,duplicate).done).status,400);
 assert.notEqual((await hostRequest(f,body,'https://wrong.invalid').done).status,200);assert.deepEqual(f.counts(),{issues:0,revokes:0});
 const result=await hostRequest(f,body).done;assert.equal(result.status,200);assert.equal(result.value.data.state,'prepared');assert(result.value.data.delivery);assert.equal(result.value.data.status,undefined);assert.equal(ordinaryOperations.hasWork(),false);
});
test('Mac phone invitation succeeds immediately after deleting a different person without restart',async t=>{
 const {OrdinaryOperations}=await import('./ordinaryOperations.js');
 const ordinaryOperations=new OrdinaryOperations();ordinaryOperations.open('running');
 const f=await fixture(t,{ordinaryOperations});
 const row=f.identity.hostUsersView(f.admin,f.binding).people.find(r=>r.id===f.accounts[1].id)!;
 await f.identity.hostManage(f.admin,{action:'delete-user',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding);
 const before=f.identity.snapshot()!.accounts.length;
 const created=await hostRequest(f,{action:'phone-invite',request:await f.input()}).done;
 assert.equal(created.status,200);assert.equal(created.value.data.state,'prepared');
 assert.equal(created.value.data.reason,'none');assert.ok(created.value.data.delivery);
 assert.equal(f.identity.snapshot()!.accounts.length,before+1);
 const person=f.identity.hostUsersView(f.admin,f.binding).people.find(r=>r.id===created.value.data.targetId)!;
 assert.equal(person.status,'invited');assert.equal(person.super,false);assert.equal(person.canInvite,false);
 assert.deepEqual(f.counts(),{issues:1,revokes:0});
});
test('mobile invitation actual routes create one ordinary pending person and a sealed five-minute package',async t=>{
 const f=await fixture(t),input=await f.input(),before=f.identity.snapshot()!,r=await f.create(input);assert.equal(r.status,200,JSON.stringify({reply:r,latch:f.identity.latched,receipt:f.identity.snapshot()!.mobileInvitations}));assert.equal(r.value.data.state,'prepared',r.text);
 const d=r.value.data,packageData=openP3Invitation(d.delivery.text,d.delivery.passphrase);assert.equal(packageData.kind,'new-person');assert.equal(packageData.inviteId,d.invitationId);assert.equal(packageData.claimUntil,d.expiresAt);assert.ok(d.expiresAt<=d.checkedAt+300000);
 const s=f.identity.snapshot()!,a=s.accounts.find(a=>a.id===d.targetId) as RegisteredAccount;assert.equal(s.accounts.length,before.accounts.length+1);assert.equal(a.lifecycle,'pending-confirmation');assert.equal(s.roles?.find(x=>x.id===a.id)?.super??false,false);assert.equal(a.remote.invitations[0].policy,'p3-new-person-v1');assert.equal(a.remote.credentials.length,0);
 assert.equal((await fs.stat(path.join(f.root,'personal',a.partitionId))).isDirectory(),true);assert.equal(s.mobileInvitations![0].targetId,a.id);assert.equal(s.mobileInvitations![0].stage,'prepared');
 const raw=await fs.readFile(path.join(f.root,'identity/store.json'),'utf8');for(const secret of [packageData.claim,packageData.authKey,d.delivery.text,d.delivery.passphrase])assert.equal(raw.includes(secret),false);
 const repeat=await f.create(input);assert.equal(repeat.status,200,repeat.text);assert.equal(repeat.value.data.state,'prepared');assert.equal(repeat.value.data.delivery,null);assert.equal(repeat.value.data.reason,'delivery-unavailable');assert.deepEqual(f.identity.snapshot(),s);assert.deepEqual(f.counts(),{issues:1,revokes:0});
 assert.equal((await f.create({...input,displayName:'Changed request'})).status,409);assert.equal((await f.status(input.requestId)).value.data.delivery,null);
});
test('concurrent retry reads pending and cannot issue another key or create a person',async t=>{
 const f=await fixture(t),arrived=deferred(),release=deferred();f.controls.issue=async()=>{arrived.resolve();await release.promise;return f.issued;};const input=await f.input(),first=f.create(input);await arrived.promise;
 const count=f.identity.snapshot()!.accounts.length,pending=await f.create(input);assert.equal(pending.status,200,pending.text);assert.equal(pending.value.data.state,'pending');assert.equal((await f.status(input.requestId)).value.data.state,'pending');assert.equal(f.identity.snapshot()!.accounts.length,count);
 assert.equal((await f.create(await f.input())).status,429);release.resolve();assert.equal((await first).value.data.state,'prepared');assert.deepEqual(f.counts(),{issues:1,revokes:0});
});
test('produced new-person package joins v2 enrollment, Mac approval and isolated standard-user content',async t=>{
 const f=await fixture(t),created=await f.create(await f.input());assert.equal(created.value?.data?.state,'prepared');
 const invitation=openP3Invitation(created.value.data.delivery.text,created.value.data.delivery.passphrase),peer=f.a.issue({stableId:'synthetic-new-phone',nodeKey:'nodekey:'+'d'.repeat(64),tag:'tag:zeroos-phone-'+p3Service.serverId}),phone=p3Client(input=>f.invoke(input,peer.handle));
 const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),approvalKey=pair.publicKey.export({type:'spki',format:'der'}).toString('base64url');
 const body={kind:'device-key-v2',invitation:invitation.claim,browserKey:phone.proofKey.spki,publicKey:phone.deviceKey.spki,approvalKey:{profile:'p256-biometry-current-set-v1',publicKey:approvalKey}},raw=canonical(body);
 const proof={v:1 as const,serverId:p3Service.serverId,browserKey:phone.proofKey.spki,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:deviceHash(raw)};
 const begin=await phone.request('POST','/enroll/begin',body,{'x-zeroos-bootstrap':Buffer.from(JSON.stringify({...proof,signature:phone.proofKey.sign(deviceBootstrapMessage(p3Service,'/enroll/begin',proof))})).toString('base64url')},raw);assert.equal(begin.status,200,begin.text);
 const intent=begin.value.data.intent;assert.equal(intent.targetId,created.value.data.targetId);
 const finish=await phone.request('POST','/enroll/finish',{kind:'device-key-v2',id:intent.ceremonyId,signature:phone.deviceKey.sign(mobileEnrollmentTranscript(intent)),approvalSignature:sign('sha256',mobilePossessionTranscript(intent),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')});assert.equal(finish.status,200,finish.text);
 const credential=finish.value.data;assert.equal((await phone.status(credential.credentialId)).value.data.status,'pending');assert.equal((await phone.request('POST','/login/begin',{kind:'device-key',credentialId:credential.credentialId})).status,403);
 await f.identity.approveRemoteCredential(f.admin,credential.credentialId,credential.readBack,undefined,intent.targetId);await phone.login(credential.credentialId);
 const context=await phone.request('GET','/context');assert.equal(context.status,200,context.text);assert.equal(context.value.data.principal,intent.targetId);assert.equal(context.value.data.capabilities.super,false);assert.equal(context.value.data.capabilities.invite,false);
 const chats=await phone.request('GET','/conversations?access=user');assert.equal(chats.status,200,chats.text);assert.doesNotMatch(chats.text,/needle account/);
 await f.browsers[0].login();assert.equal((await f.browsers[0].request('GET','/context')).status,200);assert.equal((await f.client.request('GET','/context')).value.data.principal,f.accounts[0].id);assert.deepEqual(f.counts(),{issues:1,revokes:0});
});
test('provider ambiguity retains unknown; a known ID is compensated without creating a person',async t=>{
 for(const known of [false,true])await t.test(String(known),async t=>{const f=await fixture(t),before=f.identity.snapshot()!.accounts.length;f.controls.issue=async()=>({state:'unknown',keyId:known?'synthetic-key':null,keyUntil:known?Date.now()+86400000:null});const input=await f.input(),r=await f.create(input);assert.equal(r.status,200,r.text);assert.equal(r.value.data.state,known?'not-created':'unknown');assert.equal(f.identity.snapshot()!.accounts.length,before);assert.deepEqual(f.counts(),{issues:1,revokes:known?1:0});await f.create(input);assert.equal(f.counts().issues,1);});
});
test('permission loss after key dispatch permits exact cleanup but no person or secret delivery',async t=>{
 const f=await fixture(t),arrived=deferred(),release=deferred();f.controls.issue=async()=>{arrived.resolve();await release.promise;return f.issued;};const before=f.identity.snapshot()!.accounts.length,input=await f.input(),pending=f.create(input);await arrived.promise;await f.role('set-invite',false);release.resolve();const r=await pending;
 assert.equal(r.value?.data?.delivery??null,null);assert.equal(f.identity.snapshot()!.accounts.length,before);assert.deepEqual(f.counts(),{issues:1,revokes:1});assert.equal(f.identity.snapshot()!.mobileInvitations![0].stage,'not-created');assert.notEqual((await f.status(input.requestId)).status,200);
});
test('stale revision and malformed requests refuse before any provider reservation',async t=>{
 const f=await fixture(t),input=await f.input(),before=f.identity.snapshot();
 for(const body of [{...input,expectedRevision:input.expectedRevision-1},{...input,grantRevision:input.grantRevision+1},{...input,role:'super'},{...input,targetId:f.accounts[0].id}])assert.notEqual((await f.create(body)).status,200);
 assert.deepEqual(f.identity.snapshot(),before);assert.deepEqual(f.counts(),{issues:0,revokes:0});
});
test('provider replacement after a possible issuance prevents cleanup through different custody',async t=>{
 const f=await fixture(t);let changed=false;f.controls.check=()=>{if(changed)throw Error('synthetic custody changed');};f.controls.issue=async()=>{changed=true;return f.issued;};
 const before=f.identity.snapshot()!.accounts.length,r=await f.create(await f.input());assert.equal(r.value?.data?.delivery??null,null);assert.equal(f.identity.snapshot()!.accounts.length,before);assert.deepEqual(f.counts(),{issues:1,revokes:0});assert.equal(f.identity.snapshot()!.mobileInvitations![0].stage,'issuing');
});
test('prepared history survives clean restart without recovering secrets or reminting',async t=>{
 const f=await fixture(t),input=await f.input(),r=await f.create(input);assert.equal(r.value?.data?.state,'prepared',r.text);await f.restart();await f.client.login(f.credentialId);const s=await f.status(input.requestId);assert.equal(s.status,200,s.text);assert.equal(s.value.data.targetId,r.value.data.targetId);assert.equal(s.value.data.delivery,null);assert.equal((await f.create(input)).value.data.state,'prepared');assert.deepEqual(f.counts(),{issues:1,revokes:0});
});
test('missing provider and ordinary actors refuse before reservation; approval capability remains independent',async t=>{
 const f=await fixture(t);assert.equal((await f.context()).value.data.mobileInvitations.invite,'ready');f.disableProvider();const c=(await f.context()).value.data.mobileInvitations;assert.equal(c.invite,'provider-unavailable');assert.equal(c.approve,'approval-key-unavailable');const before=f.identity.snapshot(),input=await f.input();assert.equal((await f.create(input)).status,503);assert.deepEqual(f.identity.snapshot(),before);
 await f.role('set-super',false);await f.client.login(f.credentialId);assert.equal((await f.context()).value.data.mobileInvitations.invite,'not-permitted');assert.notEqual((await f.create(input)).status,200);assert.deepEqual(f.counts(),{issues:0,revokes:0});
});
test('required-write uncertainty after dispatch latches and cannot mint a replacement',async t=>{
 let fail=false;const f=await fixture(t,{io:{read:durableIdentityIO.read,write:async(...args)=>{if(fail)throw Error('synthetic invitation write failure');await durableIdentityIO.write(...args);}}});f.controls.issue=async()=>{fail=true;return f.issued;};const input=await f.input(),r=await f.create(input);assert.equal(r.value?.data?.delivery??null,null);assert.match(f.identity.latched??'',/write failed/);assert.deepEqual(f.counts(),{issues:1,revokes:0});assert.notEqual((await f.create(input)).status,200);fail=false;
});
test('receipt owner parser closes fields, round trips and never reconstructs delivery',async t=>{
 const f=await fixture(t),r=await f.create(await f.input());assert.equal(r.value?.data?.state,'prepared',r.text);const s=f.identity.snapshot()!,row=s.mobileInvitations![0];assert.deepEqual(parseIdentityStore(JSON.stringify(s)),s);
 for(const change of [(v:typeof s)=>{v.schemaVersion=6;},(v:typeof s)=>{v.mobileInvitations![0].requestHash='0'.repeat(64);},(v:typeof s)=>{Object.assign(v.mobileInvitations![0].binding,{storeId:'wrong'});},(v:typeof s)=>{Object.assign(v.mobileInvitations![0],{authKey:'forbidden'});},(v:typeof s)=>{v.mobileInvitations![0].stage='reserved';}]){const bad=structuredClone(s);change(bad);assert.throws(()=>parseIdentityStore(JSON.stringify(bad)));}
 assert.deepEqual(parseMobileInvitations(s.mobileInvitations,s.storeId,s.accounts.map(a=>a.id)),s.mobileInvitations);assert.equal(mobileInvitationData(row.request.requestId,row.expiresAt!,row).reason,'expired');
});
test('native confirmation cannot be bypassed through the public phone creation owner',async t=>{
 const f=await fixture(t),input=await f.input();
 // A host ticket is real, but the phone owner must never accept a caller-selected host branch.
 await Reflect.apply(f.identity.createMobileInvitation,f.identity,[f.admin,f.binding,undefined,Buffer.from(JSON.stringify(input)),undefined,true]).catch(()=>{});
 assert.deepEqual(f.counts(),{issues:0,revokes:0});assert.equal(f.identity.snapshot()!.mobileInvitations,undefined);
});
test('native creation refusal happens before provider work and captures input before confirmation',async t=>{
 const f=await fixture(t),input=await f.input(),raw=Buffer.from(JSON.stringify(input)),before=f.identity.snapshot();
 const original=f.identity.confirmEffect.bind(f.identity),deny=t.mock.method(f.identity,'confirmEffect',async()=>{throw Error('synthetic native refusal');});
 await assert.rejects(f.identity.hostCreateMobileInvitation(f.admin,f.binding,raw));assert.deepEqual(f.counts(),{issues:0,revokes:0});assert.deepEqual(f.identity.snapshot(),before);deny.mock.restore();
 t.mock.method(f.identity,'confirmEffect',async(...args:Parameters<typeof original>)=>{raw.fill(32);return original(...args);});
 const result=await f.identity.hostCreateMobileInvitation(f.admin,f.binding,raw);assert.equal(result.state,'prepared');assert.equal(f.identity.snapshot()!.accounts.find(a=>a.id===result.targetId)?.displayName,input.displayName);assert.deepEqual(f.counts(),{issues:1,revokes:0});
});
test('ordinary scope remains closed while the selected publication owner can complete its own marker',async t=>{
 let selected:Awaited<ReturnType<typeof fixture>>|undefined=undefined,publicationChecks=0,ordinaryRefusals=0;
 const f=await fixture(t,{assertRemoteScope:()=>{if(selected){const file=path.join(selected.binding.selection.configurationDirectory,'config.json');selected.binding.assertConfigurationFile(file,readFileSync(file,'utf8'));}},assertRemotePublicationScope:()=>{
  if(!selected)return;publicationChecks++;const file=path.join(selected.binding.selection.configurationDirectory,'config.json');selected.binding.assertConfigurationCustody(file,readFileSync(file,'utf8'));
  if(existsSync(path.join(selected.root,'.zeroos-layout-incomplete.json'))){assert.throws(()=>selected!.binding.assertConfigurationFile(file,readFileSync(file,'utf8')),/incomplete/);ordinaryRefusals++;}
 }});selected=f;
 const r=await f.create(await f.input());assert.equal(r.status,200,r.text);assert.equal(r.value.data.state,'prepared');assert.equal(f.identity.latched,null);assert.ok(publicationChecks>0);assert.ok(ordinaryRefusals>0);assert.equal(existsSync(path.join(f.root,'.zeroos-layout-incomplete.json')),false);
});
// Audit F2 (phone path): peer loss = a phone disconnect, or the 12 s deadline's res.destroy(); both kill the P3 peer the
// handle proves. It used to be checked inside the publication hooks and latched the writer with the marker stranded
// (this test asserted that). Liveness is now checked only before and after the writer turn, so the publication finishes,
// and the loss settles as the existing committed-person outcome: no delivery, exact key revoked, no latch, no marker.
async function settledAfterPeerLoss(f:Awaited<ReturnType<typeof fixture>>,r:{value?:any},requestId:string,accounts:number,lines?:string[]){
 // Audit A5: the durable settlement is logged once as settled; the gone caller is named as such, never as a settle failure.
 if(lines){assert.ok(lines.some(l=>l.startsWith('[identity] phone-invite-settled at=')),lines.join('\n'));
  assert.ok(lines.some(l=>l.includes('phone-invite-settled-caller-gone')&&l.includes('stage=person-created')&&l.includes('cleanup=revoked')&&l.includes('reply=MOBILE_UNKNOWN')),lines.join('\n'));
  assert.equal(lines.some(l=>l.includes('phone-invite-settle-failed')),false,'no misleading settle-failed line');}
 assert.equal(Boolean(r.value?.data?.delivery),false,'nothing delivered');
 assert.equal(f.identity.latched??null,null,'writer not latched');
 assert.equal(existsSync(path.join(f.root,'.zeroos-layout-incomplete.json')),false,'no stranded marker');
 assert.deepEqual(f.counts(),{issues:1,revokes:1},'exact minted key revoked');
 const rec=f.identity.snapshot()!.mobileInvitations!.find(x=>x.request.requestId===requestId)!;assert.equal(rec.stage,'person-created');assert.equal(rec.cleanup,'revoked');
 assert.equal(f.identity.snapshot()!.accounts.length,accounts+1,'committed pending person kept');
 // The phone reconnects (a new P3 connection, same device keys) and signs in again; the writer serves a new invitation.
 f.connection.handle=f.a.issue().handle;await f.client.login(f.credentialId);
 const next=await f.create(await f.input());assert.equal(next.status,200,next.text);assert.ok(next.value.data.delivery);
}
test('F2: phone peer loss while the marker fences publication settles cleanly; reconnect and sign-in work',async t=>{
 let selected:Awaited<ReturnType<typeof fixture>>|undefined=undefined,ended=false;
 const f=await fixture(t,{assertRemotePublicationScope:()=>{if(!ended&&selected&&existsSync(path.join(selected.root,'.zeroos-layout-incomplete.json'))){ended=true;selected.connection.end();}}});selected=f;
 const input=await f.input(),accounts=f.identity.snapshot()!.accounts.length;
 const lines:string[]=[],log=t.mock.method(console,'error',(...a:unknown[])=>{lines.push(a.map(String).join(' '));});
 const r=await f.create(input);log.mock.restore();assert.equal(ended,true);await settledAfterPeerLoss(f,r,input.requestId,accounts,lines);
});
test('same-byte replacement of the owned publication marker remains fenced',async t=>{
 const f=await fixture(t),marker=path.join(f.root,'.zeroos-layout-incomplete.json'),open=fs.open.bind(fs);let replaced=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const h=await open(...args);if(String(args[0])===marker&&args[1]==='wx'){
  const close=h.close.bind(h);t.mock.method(h,'close',async()=>{await close();const bytes=await fs.readFile(marker);await fs.rename(marker,marker+'.displaced');await fs.writeFile(marker,bytes,{mode:0o600});replaced=true;});
 }return h;});
 const r=await f.create(await f.input());assert.equal(replaced,true);assert.equal(r.value?.data?.delivery??null,null);assert.match(f.identity.latched??'',/write failed/);assert.equal(existsSync(marker),true);assert.deepEqual(f.counts(),{issues:1,revokes:0});
});
test('F2: phone peer loss after the descriptor and at the identity commit settles cleanly',async t=>{
 for(const point of ['descriptor','identity'] as const){
  let lost=false,armed=false;const f=await fixture(t,{io:{read:durableIdentityIO.read,write:async(...args)=>{await durableIdentityIO.write(...args);if(armed&&point==='identity'&&!lost&&existsSync(path.join(f.root,'.zeroos-layout-incomplete.json'))){lost=true;f.connection.end();}}}});
  const rename=fs.rename.bind(fs);const stub=t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{await rename(...args);if(armed&&point==='descriptor'&&!lost&&String(args[1])===path.join(f.root,'content-layout.json')){lost=true;f.connection.end();}});
  const input=await f.input(),accounts=f.identity.snapshot()!.accounts.length;armed=true;
  const r=await f.create(input);armed=false;stub.mock.restore();assert.equal(lost,true,point);await settledAfterPeerLoss(f,r,input.requestId,accounts);
 }
});

test('missing selected publication composition refuses before external issuance',async t=>{
 const f=await fixture(t,{assertRemoteScope:()=>{}});const input=await f.input(),before=f.identity.snapshot();
 assert.equal((await f.context()).value.data.mobileInvitations.invite,'provider-unavailable');
 assert.equal((await f.create(input)).status,503);assert.deepEqual(f.counts(),{issues:0,revokes:0});assert.deepEqual(f.identity.snapshot(),before);
});
for(const mode of ['configuration','package','marker-bytes'] as const)test('publication '+mode+' drift never delivers or clears an uncertain fence',async t=>{
 let selected:Awaited<ReturnType<typeof fixture>>|undefined=undefined,changed=false;const controller=new AbortController();
 const f=await fixture(t,{assertRemotePublicationScope:()=>{if(!selected||changed||!existsSync(path.join(selected.root,'.zeroos-layout-incomplete.json')))return;changed=true;
  if(mode==='configuration')writeFileSync(path.join(selected.binding.selection.configurationDirectory,'config.json'),'{}');
  else if(mode==='package')throw Error('synthetic selected package drift');
  else writeFileSync(path.join(selected.root,'.zeroos-layout-incomplete.json'),'{}');
 }});selected=f;
 const input=await f.input();await f.identity.hostCreateMobileInvitation(f.admin,f.binding,Buffer.from(JSON.stringify(input)),controller.signal).catch(()=>{});
 assert.equal(changed,true);assert.match(f.identity.latched??'',/write failed/);assert.equal(existsSync(path.join(f.root,'.zeroos-layout-incomplete.json')),true);assert.deepEqual(f.counts(),{issues:1,revokes:0});
});

// Audit F2: a disconnect or the listener deadline (both abort the request signal) is liveness, not authority. Inside the
// publication it must neither latch the writer nor strand the marker; it settles as a committed person, delivery refused,
// exact minted key revoked. (Was the 'cancel' drift mode above, which asserted the latch.)
for(const point of ['marker','descriptor'] as const)test(`F2: request abort during publication (${point}) completes cleanly, revokes the key, no latch`,async t=>{
 let selected:Awaited<ReturnType<typeof fixture>>|undefined=undefined,aborted=false;const controller=new AbortController();
 const f=await fixture(t,{assertRemotePublicationScope:()=>{if(!selected||aborted)return;const marker=existsSync(path.join(selected.root,'.zeroos-layout-incomplete.json'));
  const layout=JSON.parse(readFileSync(path.join(selected.root,'content-layout.json'),'utf8'));
  if(point==='marker'&&marker||point==='descriptor'&&marker&&layout.partitions.length===selected.accounts.length+1){aborted=true;controller.abort();}
 }});selected=f;
 const input=await f.input(),before=f.identity.snapshot()!.accounts.length;
 const result=await f.identity.hostCreateMobileInvitation(f.admin,f.binding,Buffer.from(JSON.stringify(input)),controller.signal).catch((e:unknown)=>e);
 assert.equal(aborted,true);
 assert.equal(f.identity.latched??null,null,'writer not latched');
 assert.equal(existsSync(path.join(f.root,'.zeroos-layout-incomplete.json')),false,'no stranded marker');
 assert.equal(Boolean((result as {delivery?:unknown})?.delivery),false,'nothing delivered');
 assert.deepEqual(f.counts(),{issues:1,revokes:1},'exact minted key revoked');
 const r=f.identity.snapshot()!.mobileInvitations!.find(x=>x.request.requestId===input.requestId)!;assert.equal(r.stage,'person-created');assert.equal(r.cleanup,'revoked');
 assert.equal(f.identity.snapshot()!.accounts.length,before+1,'committed pending person');
 const next=await f.create(await f.input());assert.equal(next.status,200,next.text);assert.ok(next.value.data.delivery,'the writer still serves the next invitation');
});

test('an expired phone invitation refuses the claim and revokes its unused key while keeping the pending account',async t=>{
 let clock=Date.now();
 const f=await fixture(t,{now:()=>clock}),created=await f.create(await f.input());
 assert.equal(created.status,200,created.text);
 const {delivery,expiresAt,targetId}=created.value.data,invitation=openP3Invitation(delivery.text,delivery.passphrase);
 const before=f.identity.snapshot()!,row=before.accounts.find(a=>a.id===targetId) as RegisteredAccount;
 assert.equal(row.lifecycle,'pending-confirmation');
 assert.deepEqual(f.identity.invitationKeyCleanupCandidates(),[]);

 clock=expiresAt;
 assert.ok(invitation.keyUntil>clock,'the network key still needs revocation');
 const peer=f.a.issue({stableId:'synthetic-unused-phone',nodeKey:'nodekey:'+'d'.repeat(64),tag:'tag:zeroos-phone-'+p3Service.serverId});
 const phone=p3Client(input=>f.invoke(input,peer.handle));
 const body={browserKey:phone.proofKey.spki,invitation:invitation.claim,kind:'device-key'},raw=JSON.stringify(body);
 const proof={v:1 as const,serverId:p3Service.serverId,browserKey:phone.proofKey.spki,at:clock,nonce:randomBytes(16).toString('base64url'),body:deviceHash(raw)};
 const bootstrap={...proof,signature:phone.proofKey.sign(deviceBootstrapMessage(p3Service,'/enroll/begin',proof))};
 const claim=await phone.request('POST','/enroll/begin',body,{'x-zeroos-bootstrap':Buffer.from(JSON.stringify(bootstrap)).toString('base64url')},raw);
 assert.equal(claim.status,401,claim.text);
 assert.deepEqual(claim.value,{ok:false,code:P3_INVITATION_REFUSED_CODE,error:{message:P3_INVITATION_REFUSED_COPY}});
 assert.equal(f.identity.invitationKeyCleanupCandidates().length,1);

 const cleanup=new InvitationKeyCleanup({candidates:()=>f.identity.invitationKeyCleanupCandidates(),acquire:async()=>()=>{},
  sweep:{pending:()=>f.identity.hiddenAccountPurgeCandidates(),run:()=>f.identity.sweepHiddenAccounts()}});
 t.after(()=>cleanup.stop());
 await cleanup.runOnce();await cleanup.runOnce();
 assert.deepEqual(f.counts(),{issues:1,revokes:1});
 assert.deepEqual(f.identity.invitationKeyCleanupCandidates(),[]);
 assert.equal(await f.identity.sweepHiddenAccounts(),0);
 assert.deepEqual(f.identity.snapshot(),before);
 await fs.access(path.join(f.root,'personal',row.partitionId,'partition.json'));
});

test('a clock jump past provider expiry and correction still leaves the unused key for cleanup',async t=>{
 const start=Date.now();let clock=start;
 const f=await fixture(t,{now:()=>clock}),created=await f.create(await f.input());
 assert.equal(created.status,200,created.text);
 const before=f.identity.snapshot()!,record=before.mobileInvitations!.at(-1)!;
 const row=before.accounts.find(a=>a.id===record.targetId) as RegisteredAccount;
 assert.ok(record.keyUntil!>Date.now(),'the provider deadline is still in the future');
 clock=record.keyUntil!+1;
 const duringJump=f.identity.invitationKeyCleanupCandidates().length;
 clock=start;
 assert.equal(f.identity.invitationKeyCleanupCandidates().length,1,'the high-water clock leaves cleanup eligible');
 assert.equal(duringJump,1,'the local provider deadline does not suppress cleanup');
 const cleanup=new InvitationKeyCleanup({candidates:()=>f.identity.invitationKeyCleanupCandidates(),acquire:async()=>()=>{}});
 try{await cleanup.runOnce();}finally{await cleanup.stop();}
 assert.deepEqual(f.counts(),{issues:1,revokes:1});
 assert.equal(await f.identity.sweepHiddenAccounts(),0);
 assert.deepEqual(f.identity.snapshot(),before);
 await fs.access(path.join(f.root,'personal',row.partitionId,'partition.json'));
});

test('cleanup serializes, retries fairly, retains leases through stop and skips completed keys',async()=>{
 const arrived=deferred(),finish=deferred();let acquired=0,released=0,a=0,b=0;
 const worker=new InvitationKeyCleanup({acquire:async()=>{acquired++;return ()=>{released++;};},candidates:()=>[
  {id:'a',revoke:async()=>{a++;return false;}},
  {id:'b',revoke:async()=>{b++;arrived.resolve();await finish.promise;return true;}}
 ]});
 await worker.runOnce();assert.equal(a,1);const running=worker.runOnce();await arrived.promise;
 const concurrent=worker.runOnce();let stopped=false;const stop=worker.stop().then(()=>{stopped=true;});await Promise.resolve();assert.equal(stopped,false);assert.equal(released,1);
 finish.resolve();await Promise.all([running,concurrent,stop]);assert.equal(acquired,2);assert.equal(released,2);assert.equal(b,1);await worker.runOnce();assert.equal(acquired,2);
 let revokes=0;const good=new InvitationKeyCleanup({acquire:async()=>()=>{},candidates:()=>[{id:'same',revoke:async()=>{revokes++;return true;}}]});await good.runOnce();await good.runOnce();assert.equal(revokes,1);await good.stop();
});
test('cleanup never takes a lease for an active invite; acquisition refusal has no effects',async()=>{
 let leases=0,deletes=0;const active=new InvitationKeyCleanup({acquire:async()=>{leases++;return null;},candidates:()=>[]});await active.runOnce();assert.equal(leases,0);await active.stop();
 const blocked=new InvitationKeyCleanup({acquire:async()=>null,candidates:()=>[{id:'x',revoke:async()=>{deletes++;return true;}}]});await blocked.runOnce();assert.equal(deletes,0);await blocked.stop();
});
test('cleanup rechecks provider authority and explicit cancelled invitation without changing app status',async t=>{
 const f=await fixture(t),created=await f.create(await f.input());const d=created.value.data;
 const before=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===d.targetId)!;
 await f.identity.hostManage(f.admin,{action:'cancel',targetId:d.targetId,accountRevision:before.accountRevision,remoteRevision:before.remoteRevision,invitationId:d.invitationId},f.binding);
 const candidates=f.identity.invitationKeyCleanupCandidates();assert.equal(candidates.length,1);
 f.controls.check=()=>{throw Error('provider selection changed');};await assert.rejects(candidates[0].revoke());assert.equal(f.counts().revokes,0);
 f.controls.check=undefined;assert.equal(await candidates[0].revoke(),true);assert.equal(f.counts().revokes,1);
});

test('claimed invitation revokes only its admission key and active creation is excluded',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();f.controls.issue=async()=>{entered.resolve();await release.promise;return f.issued;};
 const pending=f.create(await f.input());await entered.promise;assert.deepEqual(f.identity.invitationKeyCleanupCandidates(),[]);release.resolve();const result=await pending;assert.equal(result.status,200);
 const opened=openP3Invitation(result.value.data.delivery.text,result.value.data.delivery.passphrase);
 assert.equal(f.identity.invitationKeyCleanupCandidates().length,0);
 const claim=await f.client.begin(opened.claim);assert.equal(claim.status,200,claim.text);
 const selected=f.identity.invitationKeyCleanupCandidates();assert.equal(selected.length,1);assert.equal(await selected[0].revoke(),true);assert.equal(f.counts().revokes,1);
});
test('abandoned unowned creation retries its known key after initial compensation fails',async t=>{
 const f=await fixture(t);f.controls.revoke=async()=>false;
 f.controls.issue=async()=>{await f.role('set-invite',false);return f.issued;};
 await f.create(await f.input());const records=f.identity.snapshot()!.mobileInvitations!;assert.equal(records.length,1);assert.equal(records[0].cleanup,'unknown');
 f.controls.revoke=async()=>true;const candidates=f.identity.invitationKeyCleanupCandidates();assert.equal(candidates.length,1);assert.equal(await candidates[0].revoke(),true);
});
test('new worker replays receipt cleanup after process-cache loss and never runs after stop',async()=>{
 let deleted=0,leases=0;const deps={acquire:async()=>{leases++;return ()=>{};},candidates:()=>[{id:'receipt:key',revoke:async()=>{deleted++;return true;}}]};
 const first=new InvitationKeyCleanup(deps);await first.runOnce();await first.stop();const next=new InvitationKeyCleanup(deps);await next.runOnce();await next.stop();await next.runOnce();assert.equal(deleted,2);assert.equal(leases,2);
 // Composition must use the Supervisor's background gate and stop before sealing.
 const source=readFileSync(new URL('./index.ts',import.meta.url),'utf8');assert.match(source,/ordinaryOperations\.acquireBackground\(\)/);
 const shutdown=source.slice(source.indexOf('async function shutdownControlPlane'));
 assert.ok(shutdown.indexOf('await invitationKeyCleanup.stop()')>=0);assert.ok(shutdown.indexOf('await invitationKeyCleanup.stop()')<shutdown.indexOf('await shutdownForSignal()'));
});
test('M5 both mobile invite paths refuse with no key minted while the phone link is not ready, and succeed when ready',async t=>{
 let ready=false;const f=await fixture(t,{phoneLinkReady:()=>ready}),before=f.identity.snapshot()!.mobileInvitations?.length??0;
 const phone=await f.create(await f.input());assert.equal(phone.status,503);assert.equal(phone.value.code,'MOBILE_P3_NOT_READY');assert.equal(phone.value.error.message,"Phone connection isn't working. Contact your Admin.");
 const host=await hostRequest(f,{action:'phone-invite',request:await f.input()}).done;assert.equal(host.status,503);assert.equal(host.value.code,'MOBILE_P3_NOT_READY');
 assert.deepEqual(f.counts(),{issues:0,revokes:0});assert.equal(f.identity.snapshot()!.mobileInvitations?.length??0,before,'no reservation either');
 ready=true;
 const okPhone=await f.create(await f.input());assert.equal(okPhone.status,200);assert.equal(okPhone.value.data.state,'prepared');assert(okPhone.value.data.delivery);
 const okHost=await hostRequest(f,{action:'phone-invite',request:await f.input()}).done;assert.equal(okHost.status,200);assert.equal(okHost.value.data.state,'prepared');assert(okHost.value.data.delivery);
 assert.deepEqual(f.counts(),{issues:2,revokes:0});
});
test('M5 phone link lost after the key is minted retires it through the existing owner and delivers nothing',async t=>{
 let ready=true;const f=await fixture(t,{phoneLinkReady:()=>ready});f.controls.issue=async()=>{ready=false;return f.issued;};
 const result=await f.create(await f.input());assert.equal(result.status,200);assert.notEqual(result.value.data.state,'prepared');assert.equal(result.value.data.delivery,null);
 assert.deepEqual(f.counts(),{issues:1,revokes:1});const row=f.identity.snapshot()!.mobileInvitations!.at(-1)!;assert.equal(row.cleanup,'revoked');assert.equal(row.keyId,'synthetic-key');
});
test('M5 phone link loss when immediate revoke fails leaves the key to the existing background cleanup owner',async t=>{
 let ready=true,revokeOk=false;const f=await fixture(t,{phoneLinkReady:()=>ready});f.controls.issue=async()=>{ready=false;return f.issued;};f.controls.revoke=async()=>revokeOk;
 const result=await f.create(await f.input());assert.notEqual(result.value.data.state,'prepared');assert.equal(result.value.data.delivery,null);
 const candidates=f.identity.invitationKeyCleanupCandidates();assert.equal(candidates.length,1);revokeOk=true;
 const cleanup=new InvitationKeyCleanup({candidates:()=>f.identity.invitationKeyCleanupCandidates(),acquire:async()=>()=>{}});await cleanup.runOnce();
 assert.equal(f.counts().revokes,2);
});

// ---- 69167 v2 (CR MED-1, L1) ----
const LEAKS=['api.tailscale.com','100.101.102.103','mac-mini.tail1a2b3.ts.net','tail1a2b3','jane.doe@example.com','example.com','fd7a:115c:a1e0::53','a1e0'];
const LEAK_TEXT='getaddrinfo ENOTFOUND api.tailscale.com; ECONNREFUSED 100.101.102.103:443; peer mac-mini.tail1a2b3.ts.net; owner jane.doe@example.com; via [fd7a:115c:a1e0::53]:443';
const noLeak=(line:string)=>{for(const leak of LEAKS)assert.ok(!line.includes(leak),`leaked ${leak}: ${line}`);assert.ok(!line.includes('tskey'));};
const captureErrors=(t:test.TestContext)=>{const lines:string[]=[];t.mock.method(console,'error',(...a:unknown[])=>{lines.push(a.map(String).join(' '));});return lines;};
test('69167 MED-1 identityFailureLine: generic errors log class+code only; refusal text is masked (hosts, IPs, IPv6, emails)',async()=>{
 const {identityFailureLine,IdentityRefusal}=await import('./identity.js');
 const generic=identityFailureLine('phone-invite-failed',Object.assign(new Error(LEAK_TEXT),{code:'ENOTFOUND'}));
 noLeak(generic);assert.match(generic,/class=Error code=ENOTFOUND reason="<withheld>"$/);
 const typeErr=identityFailureLine('writer-latched',new TypeError(LEAK_TEXT));noLeak(typeErr);assert.match(typeErr,/class=TypeError code=none reason="<withheld>"$/);
 const refusal=identityFailureLine('writer-latched',new IdentityRefusal(LEAK_TEXT+' tskey-auth-SYNTHETIC_ONLY ~/Library/x'));noLeak(refusal);
 assert.match(refusal,/class=IdentityRefusal code=none reason="getaddrinfo ENOTFOUND <host>; ECONNREFUSED <ip>; peer <host>; owner <email> via <ip> <key> <path>"$/);
 console.log('MED-1 lines:',JSON.stringify({generic,typeErr,refusal}));
});
test('69167 MED-1 phone-invite-failed line from a provider/network failure leaks no host, IP or email',async t=>{
 const f=await fixture(t);f.controls.issue=async()=>{throw Object.assign(new Error(LEAK_TEXT),{code:'ENOTFOUND'});};
 const lines=captureErrors(t);const r=await f.create(await f.input());t.mock.restoreAll();
 assert.notEqual(r.value?.data?.state,'prepared');
 const line=lines.find(l=>l.includes('[identity] phone-invite-failed'));assert.ok(line,'phone-invite-failed logged');noLeak(line!);
 assert.match(line!,/class=Error code=ENOTFOUND .*reason="<withheld>"$/);console.log('MED-1 invite line:',line);
});
test('69167 MED-1 writer-latched line from a failing identity write leaks no host, IP or email',async t=>{
 let fail=false;const f=await fixture(t,{io:{read:durableIdentityIO.read,write:async(...a:Parameters<typeof durableIdentityIO.write>)=>{if(fail)throw Object.assign(new Error(LEAK_TEXT),{code:'EHOSTUNREACH'});return durableIdentityIO.write(...a);}}});
 const lines=captureErrors(t);fail=true;await f.create(await f.input()).catch(()=>{});fail=false;t.mock.restoreAll();
 assert.ok(f.identity.latched,'write uncertainty latched');
 const line=lines.find(l=>l.includes('[identity] writer-latched'));assert.ok(line,'writer-latched logged');noLeak(line!);
 assert.match(line!,/class=Error code=EHOSTUNREACH reason="<withheld>"$/);console.log('MED-1 latch line:',line);
});
test('69167 L1 capability status read uses observation-only readiness, never the validating ready() gate',async t=>{
 let readyCalls=0,status=true;const f=await fixture(t,{phoneLinkReady:()=>{readyCalls++;return true;},phoneLinkStatus:()=>status});
 readyCalls=0;assert.equal((await f.context()).value.data.mobileInvitations.invite,'ready');assert.equal(readyCalls,0,'status read never calls ready()');
 status=false;assert.equal((await f.context()).value.data.mobileInvitations.invite,'temporarily-unavailable');assert.equal(readyCalls,0);
 // CR LOW-B (ios1112): behavioural check of the production gate helper instead of a source regex.
 const {p3PhoneLinkGates}=await import('./applicationIdentity.js');
 let ready=0,readiness=0,state='ready';const resource={ready:()=>{ready++;return true;},readiness:()=>{readiness++;return state;}};
 const gates=p3PhoneLinkGates(()=>resource);
 assert.equal(gates.phoneLinkStatus(),true);assert.equal(ready,0,'status read never calls ready()');assert.equal(readiness,1);
 state='starting';assert.equal(gates.phoneLinkStatus(),false);assert.equal(ready,0);
 assert.equal(gates.phoneLinkReady(),true);assert.equal(ready,1,'the validating gate uses ready()');assert.equal(readiness,2);
 const none=p3PhoneLinkGates(()=>undefined);assert.equal(none.phoneLinkReady(),false);assert.equal(none.phoneLinkStatus(),false);
});

// ---- ios1112 L3.2: exception logging on every invite create/publish/finish/cancel failure path; CR LOW-A IPv6 mask ----
const lines112=(lines:string[],event:string)=>lines.filter(l=>l.startsWith('[identity] '+event+' '));
test('ios1112 LOW-A: compressed, scoped, bracketed and mapped IPv6 are masked before IPv4 on the refusal path',async()=>{
 const {identityFailureLine,IdentityRefusal}=await import('./identity.js');
 for(const [probe,leaks] of [['fe80::1',['fe80','::1']],['::1',['::1']],['[fe80::1]:443',['fe80',':443']],['fe80::1%en0',['fe80','en0']],['::ffff:100.101.102.103',['ffff','100.','.101','.102','.103']]] as const){
  const line=identityFailureLine('invite-failed',new IdentityRefusal(`peer ${probe} refused`));
  for(const leak of leaks)assert.ok(!line.includes(leak),`${probe} leaked ${leak}: ${line}`);
  assert.match(line,/reason="peer <ip> refused"$/,probe);
 }
 const v4=identityFailureLine('invite-failed',new IdentityRefusal('ECONNREFUSED 100.101.102.103:443'));assert.match(v4,/reason="ECONNREFUSED <ip>"$/);
});
test('ios1112 L3.2: refusal before reservation is logged once with its machine code',async t=>{
 const f=await fixture(t);f.disableProvider();const lines=captureErrors(t);
 const r=await f.create(await f.input());t.mock.restoreAll();assert.notEqual(r.status,200);
 const refused=lines112(lines,'phone-invite-refused');assert.equal(refused.length,1,JSON.stringify(lines));
 assert.match(refused[0],/class=MobileManagementError code=MOBILE_PROVIDER_UNAVAILABLE actor=phone reason=/);noLeak(refused[0]);
});
test('ios1112 L3.2: a key the provider did not issue logs one settled line',async t=>{
 const f=await fixture(t);f.controls.issue=async()=>({state:'not-issued'});const lines=captureErrors(t);
 const r=await f.create(await f.input());t.mock.restoreAll();assert.equal(r.value.data.state,'not-created');
 assert.deepEqual(lines112(lines,'phone-invite-settled').map(l=>l.replace(/at=\S+ /,'')),['[identity] phone-invite-settled stage=not-created reason=provider-unavailable cleanup=none']);
 assert.equal(lines112(lines,'phone-invite-refused').length,0);
});
test('ios1112 L3.2: failure after mint logs the failure and the settlement, never a duplicate refusal line',async t=>{
 const f=await fixture(t);f.controls.issue=async()=>{await f.role('set-invite',false);return f.issued;};const lines=captureErrors(t);
 await f.create(await f.input());t.mock.restoreAll();
 assert.equal(lines112(lines,'phone-invite-failed').length,1,JSON.stringify(lines));
 assert.deepEqual(lines112(lines,'phone-invite-settled').map(l=>l.replace(/at=\S+ /,'')),['[identity] phone-invite-settled stage=not-created reason=permission-changed cleanup=revoked']);
 assert.equal(lines112(lines,'phone-invite-refused').length,0,'settled failure is not logged twice');
});
test('ios1112 L3.2: settlement failure (revoke throws) is logged instead of swallowed',async t=>{
 const f=await fixture(t);f.controls.issue=async()=>{await f.role('set-invite',false);return f.issued;};f.controls.revoke=async()=>{throw Object.assign(new Error(LEAK_TEXT),{code:'ECONNRESET'});};
 const lines=captureErrors(t);await f.create(await f.input());t.mock.restoreAll();
 const settle=lines112(lines,'phone-invite-settle-failed');assert.equal(settle.length,1,JSON.stringify(lines));noLeak(settle[0]);
 assert.match(settle[0],/class=Error code=ECONNRESET stage=\S+ latched=no reason="<withheld>"$/);
 assert.equal(lines112(lines,'phone-invite-refused').length,0);
});
test('ios1112 L3.2: Mac invite and cancel failures are logged with the action and masked reason',async t=>{
 const f=await fixture(t),row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===f.accounts[1].id)!;const lines=captureErrors(t);
 await assert.rejects(f.identity.hostManage(f.admin,{action:'cancel',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,invitationId:'A'.repeat(22)},f.binding));
 await assert.rejects(f.identity.hostManage(f.admin,{action:'invite',targetId:row.id,accountRevision:row.accountRevision+7,remoteRevision:row.remoteRevision},f.binding));
 t.mock.restoreAll();
 const cancel=lines112(lines,'invite-cancel-failed'),invite=lines112(lines,'invite-failed');
 assert.equal(cancel.length,1,JSON.stringify(lines));assert.match(cancel[0],/class=IdentityRefusal code=none action=cancel actor=host reason="Invitation unavailable\."$/);
 assert.equal(invite.length,1,JSON.stringify(lines));assert.match(invite[0],/class=IdentityRefusal code=none action=invite actor=host reason="Management target changed\."$/);
});
test('ios1112 L3.2: a sealed phone invitation that is not created is logged, not silently dropped',async t=>{
 const f=await fixture(t);const lines=captureErrors(t);
 const result=(await f.identity.prepareSealedDeviceInvitation(f.admin,f.binding,{bogus:true}))();t.mock.restoreAll();
 assert.equal(result.status,'not-created');
 const line=lines112(lines,'device-invite-failed');assert.equal(line.length,1,JSON.stringify(lines));assert.match(line[0],/action=sealed-device-invite/);noLeak(line[0]);
});

// ---- ios1112 4(a) PREPARE-ONLY ----
test('ios1112 4(a): cancel never retires an approved person; only the invite ends',async t=>{
 const f=await fixture(t),person=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===f.accounts[0].id)!;assert.equal(person.status,'approved');
 const invited=(await f.identity.hostManage(f.admin,{action:'invite',targetId:person.id,accountRevision:person.accountRevision,remoteRevision:person.remoteRevision},f.binding)).invitation!;
 const row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===person.id)!;
 await f.identity.hostManage(f.admin,{action:'cancel',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,invitationId:invited.id},f.binding);
 assert.equal(f.identity.snapshot()!.accounts.find(a=>a.id===person.id)!.lifecycle,'active');
 assert.equal(f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===person.id)!.status,'approved');
});
test('ios1112 4(a): cancelling a phone invite retires its new person and leaves the key for cleanup',async t=>{
 const f=await fixture(t),created=await f.create(await f.input());const d=created.value.data;
 const before=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===d.targetId)!;
 await f.identity.hostManage(f.admin,{action:'cancel',targetId:d.targetId,accountRevision:before.accountRevision,remoteRevision:before.remoteRevision,invitationId:d.invitationId},f.binding);
 assert.equal(f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===d.targetId),undefined);
 const stored=f.identity.snapshot()!.accounts.find(a=>a.id===d.targetId)!;assert.equal(stored.lifecycle,'retired');assert.equal(stored.reason,'invite-cancelled-v1');
 const state=f.identity.snapshot();
 const cancelled=await f.client.begin(openP3Invitation(d.delivery.text,d.delivery.passphrase).claim);
 const unknown=await f.client.begin(randomBytes(32).toString('base64url'));
 assert.equal(unknown.status,401);
 assert.equal(cancelled.status,unknown.status);
 assert.deepEqual(cancelled.value,{ok:false,code:P3_INVITATION_REFUSED_CODE,error:{message:P3_INVITATION_REFUSED_COPY}});
 assert.equal(cancelled.text,unknown.text);
 assert.deepEqual(f.identity.snapshot(),state);
 assert.equal(f.identity.invitationKeyCleanupCandidates().length,1,'its network key is still a cleanup candidate');
});

// ---- ios1112 4(b) PREPARE-ONLY ----
const revokeLines=(lines:string[])=>lines.filter(l=>l.startsWith('[identity] invite-key-revoke')).map(l=>l.replace(/at=\S+ /,''));
test('ios1112 4(b): a cancelled invite key is revoked automatically by the background cleanup and logged without the key id',async t=>{
 const f=await fixture(t),created=await f.create(await f.input());const d=created.value.data;
 const before=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===d.targetId)!;
 await f.identity.hostManage(f.admin,{action:'cancel',targetId:d.targetId,accountRevision:before.accountRevision,remoteRevision:before.remoteRevision,invitationId:d.invitationId},f.binding);
 const lines=captureErrors(t);const cleanup=new InvitationKeyCleanup({candidates:()=>f.identity.invitationKeyCleanupCandidates(),acquire:async()=>()=>{}});
 await cleanup.runOnce();await cleanup.runOnce();await cleanup.stop();t.mock.restoreAll();
 assert.equal(f.counts().revokes,1,'revoked exactly once by one worker');
 assert.deepEqual(revokeLines(lines),['[identity] invite-key-revoke result=revoked stage=prepared record=memory']);
 assert(!lines.some(l=>l.includes('synthetic-key')||l.includes('tskey')),'no key id or key');
 parseIdentityStore(JSON.stringify(f.identity.snapshot()));
});
test('ios1112 4(b) v3: a failed invite key whose first revoke failed is revoked later, kept in memory only, and revoked again after restart',async t=>{
 const f=await fixture(t);f.controls.revoke=async()=>false;
 f.controls.issue=async()=>{await f.role('set-invite',false);return f.issued;};
 await f.create(await f.input());assert.equal(f.identity.snapshot()!.mobileInvitations![0].cleanup,'unknown');
 f.controls.revoke=async()=>true;const lines=captureErrors(t);const before=f.identity.snapshot();
 const [candidate]=f.identity.invitationKeyCleanupCandidates();assert.equal(await candidate.revoke(),true);t.mock.restoreAll();
 assert.deepEqual(f.identity.snapshot(),before,'no store write on the automatic cleanup path');
 const row=f.identity.snapshot()!.mobileInvitations![0];
 assert.deepEqual(revokeLines(lines),[`[identity] invite-key-revoke result=revoked stage=${row.stage} record=memory`]);
 assert.deepEqual(f.identity.invitationKeyCleanupCandidates(),[],'this process does not revoke it twice');
 await f.restart();assert.equal(f.identity.invitationKeyCleanupCandidates().length,1,'after restart the idempotent exact-ID DELETE runs again');
 const cleanup=new InvitationKeyCleanup({candidates:()=>f.identity.invitationKeyCleanupCandidates(),acquire:async()=>()=>{}});await cleanup.runOnce();await cleanup.stop();
 assert.equal(f.counts().revokes,3,'first failed try, first success, one more after restart');
});
test('ios1112 CR MED-1: an identity store write failure after a successful automatic revoke never latches Identity',async t=>{
 let failWrites=false,attempts=0;
 const f=await fixture(t,{io:{read:durableIdentityIO.read,write:async(...a:Parameters<typeof durableIdentityIO.write>)=>{if(failWrites){attempts++;throw Object.assign(new Error('synthetic receipt write failure'),{code:'EIO'});}return durableIdentityIO.write(...a);}}});
 f.controls.revoke=async()=>false;f.controls.issue=async()=>{await f.role('set-invite',false);return f.issued;};
 const input=await f.input();await f.create(input);
 const receipt=f.identity.snapshot()!.mobileInvitations![0];assert.equal(receipt.stage,'unknown');assert.equal(receipt.cleanup,'unknown');
 f.controls.revoke=async()=>true;failWrites=true;const lines=captureErrors(t);
 const [candidate]=f.identity.invitationKeyCleanupCandidates();assert.equal(await candidate.revoke(),true,'provider revoke succeeded');
 t.mock.restoreAll();
 assert.equal(f.identity.latched,null,'latchReason stays null');
 assert.doesNotThrow(()=>f.identity.invitationKeyCleanupCandidates());
 assert.equal(lines.filter(l=>l.startsWith('[identity] writer-latched')).length,0);
 assert.equal(attempts,0,'the cleanup path never calls the identity writer');
 failWrites=false;
 assert.equal(f.identity.state,'ready','Identity stays ready');
 await f.restart();assert.equal(f.identity.latched,null);
 const cleanup=new InvitationKeyCleanup({candidates:()=>f.identity.invitationKeyCleanupCandidates(),acquire:async()=>()=>{}});
 const before=f.counts().revokes;await cleanup.runOnce();await cleanup.stop();
 assert.equal(f.counts().revokes,before+1,'cleanup still runs on the next start');
});
test('ios1112 4(b): provider refusal and provider failure are logged, masked, and leave the key a candidate',async t=>{
 const f=await fixture(t);f.controls.revoke=async()=>false;f.controls.issue=async()=>{await f.role('set-invite',false);return f.issued;};
 await f.create(await f.input());const lines=captureErrors(t);
 assert.equal(await f.identity.invitationKeyCleanupCandidates()[0].revoke(),false);
 f.controls.revoke=async()=>{throw Object.assign(new Error(LEAK_TEXT),{code:'ECONNRESET'});};
 await assert.rejects(f.identity.invitationKeyCleanupCandidates()[0].revoke());t.mock.restoreAll();
 assert.deepEqual(revokeLines(lines).filter(l=>l.startsWith('[identity] invite-key-revoke ')),['[identity] invite-key-revoke result=not-revoked stage=unknown record=memory']);
 const failed=lines.filter(l=>l.startsWith('[identity] invite-key-revoke-failed'));assert.equal(failed.length,1);noLeak(failed[0]);
 assert.match(failed[0],/class=Error code=ECONNRESET stage=unknown reason="<withheld>"$/);
 assert.equal(f.identity.invitationKeyCleanupCandidates().length,1);
});
