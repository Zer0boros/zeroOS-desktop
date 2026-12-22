/** Safe: disposable registered roots, synthetic keys/authority, in-memory HTTP; no sockets/provider/models. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {p3PrivateFixture,p3Client,p3Service} from './p3Private.fixture.js';
import {deviceHash,deviceBootstrapMessage} from './deviceKeyCrypto.js';
import {mobileEnrollmentTranscript,mobilePossessionTranscript,mobileApprovalTranscript,mobileApprovalIntentHash} from './p3MobileProtocol.js';
import {parseMobileApprovals,mobileRequestHash,MOBILE_APPROVAL_RECORD_LIMITS} from './identityMobileApprovals.js';
import {parseIdentityStore,readIdentityCheckpoint,durableIdentityIO,type IdentityRuntimeOptions,type RegisteredAccount} from './identity.js';
import {assertIdentityFormatSupported as historicalV6Gate} from './fixtures/identityFormatV6.fixture.js';
import type {MobileEnrollmentIntent,MobileApprovalIntent} from '../shared/contracts/p3Mobile.js';
const canonical=(v:unknown):string=>v===null||typeof v!=='object'?JSON.stringify(v):'{'+Object.entries(v).sort(([a],[b])=>a<b?-1:1).map(([k,x])=>JSON.stringify(k)+':'+canonical(x)).join(',')+'}';
function requestId(){const b=randomBytes(16);b.writeUIntBE(Date.now(),0,6);return b.toString('base64url');}
async function fixture(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 const f=await p3PrivateFixture(t,undefined,extra),target=f.accounts[1].id;
 const legacy=structuredClone((f.identity.snapshot()!.accounts[2] as RegisteredAccount).remote);
 const inv=await f.identity.prepareDeviceInvitation(f.admin,target,f.binding);
 await f.restart(async file=>{const s=JSON.parse(await fs.readFile(file,'utf8')),row=s.accounts[2];s.schemaVersion=7;row.lifecycle='pending-confirmation';row.remote.version=5;row.remote.credentials=[];s.roles=(s.roles??[]).filter((r:{id:string})=>r.id!==target);if(!s.roles.length)delete s.roles;const i=row.remote.invitations.find((i:{id:string})=>i.id===inv.id);i.policy='p3-new-person-v1';i.generation=s.authRun.generation+1;parseIdentityStore(JSON.stringify(s));await fs.writeFile(file,JSON.stringify(s));});
 const h=await f.identity.issueHostSession({description:'synthetic approval admin'}),admin=f.identity.admit(h.token,'admin')!;t.after(()=>admin.release());
 const row=()=>f.identity.hostUsersView(admin,f.binding).people.find(r=>r.id===f.accounts[0].id)!;
 const role=async(on:boolean)=>{const r=row();await f.identity.hostManage(admin,{action:'set-super',targetId:r.id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision,rolesRevision:r.rolesRevision,super:on},f.binding);};
 const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),spki=pair.publicKey.export({type:'spki',format:'der'}).toString('base64url');
 const ai=await f.identity.prepareDeviceInvitation(admin,f.accounts[0].id,f.binding),body={kind:'device-key-v2',invitation:ai.secret,browserKey:f.client.proofKey.spki,publicKey:f.client.deviceKey.spki,approvalKey:{profile:'p256-biometry-current-set-v1',publicKey:spki}},raw=canonical(body),p={v:1 as const,serverId:p3Service.serverId,browserKey:f.client.proofKey.spki,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:deviceHash(raw)};
 const b=await f.client.request('POST','/enroll/begin',body,{'x-zeroos-bootstrap':Buffer.from(JSON.stringify({...p,signature:f.client.proofKey.sign(deviceBootstrapMessage(p3Service,'/enroll/begin',p))})).toString('base64url')},raw);assert.equal(b.status,200,b.text);const intent=b.value.data.intent as MobileEnrollmentIntent;
 const r=await f.client.request('POST','/enroll/finish',{kind:'device-key-v2',id:intent.ceremonyId,signature:f.client.deviceKey.sign(mobileEnrollmentTranscript(intent)),approvalSignature:sign('sha256',mobilePossessionTranscript(intent),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')});assert.equal(r.status,200,r.text);
 await f.identity.approveRemoteCredential(admin,r.value.data.credentialId,r.value.data.readBack,undefined,f.accounts[0].id);await role(true);await f.client.login(r.value.data.credentialId);
 const peer=f.a.issue({...f.identity.deviceServiceDescriptor!,stableId:'second-fixture-node',nodeKey:'nodekey:'+'b'.repeat(64),tag:'tag:zeroos-phone-'+p3Service.serverId}),targetClient=p3Client(input=>f.invoke(input,peer.handle));
 const tb=await targetClient.begin(inv.secret);assert.equal(tb.status,200,tb.text);const tf=await targetClient.finish(tb.value.data,inv.id).run();assert.equal(tf.status,200,tf.text);
 const targetRow=f.identity.snapshot()!.accounts.find(a=>a.id===target) as RegisteredAccount;
 const context=(await f.client.request('GET','/context')).value.data;
 const challenge={version:1,requestId:requestId(),grantRevision:context.management.grantRevision,target:{targetId:target,accountRevision:targetRow.revision,remoteRevision:targetRow.remote.revision,credentialId:tf.value.data.credentialId,readBack:tf.value.data.readBack}};
 const start=()=>f.client.request('POST','/users/approvals/challenge',challenge);
 const completion=(i:MobileApprovalIntent)=>({version:1,challengeId:i.challengeId,signature:sign('sha256',mobileApprovalTranscript(i),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')});
 return {...f,get identity(){return f.identity;},admin,role,challenge,start,completion,targetClient,legacy,actorCredential:r.value.data.credentialId};
}
test('mobile approval actual routes activate one ordinary person without Can invite; replay is read-only',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const intent=b.value.data.intent;assert.deepEqual((await f.start()).value.data.intent,intent);
 const proof=f.completion(intent),r=await f.client.request('POST','/users/approvals/complete',proof);assert.equal(r.status,200,r.text);assert.equal(r.value.data.state,'approved');assert.equal(r.value.data.targetActive,true);
 const before=f.identity.snapshot();assert.deepEqual((await f.client.request('POST','/users/approvals/complete',proof)).value.data.receipt,r.value.data.receipt);assert.deepEqual(f.identity.snapshot(),before);
 await f.targetClient.login(f.challenge.target.credentialId);assert.equal((await f.targetClient.request('GET','/context')).value.data.capabilities.super,false);
});
test('malformed proof consumes the exact nonce; changing signature cannot retry',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const proof=f.completion(b.value.data.intent);
 const bad=await f.client.request('POST','/users/approvals/complete',{...proof,signature:'bad'});assert.equal(bad.status,200,bad.text);assert.equal(bad.value.data.state,'stale');
 assert.notEqual((await f.client.request('POST','/users/approvals/complete',proof)).value?.data?.state,'approved');assert.equal((f.identity.snapshot()!.accounts[2] as RegisteredAccount).lifecycle,'pending-confirmation');
 assert.equal((await f.start()).status,409,'no replacement ceremony');
});
test('completed receipt survives clean restart for a fresh current actor session',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const proof=f.completion(b.value.data.intent);const approved=await f.client.request('POST','/users/approvals/complete',proof);assert.equal(approved.status,200,approved.text);
 f.admin.release();await f.restart();await f.client.login(f.actorCredential);const status=await f.client.request('POST','/users/approvals/status',{version:1,challengeId:proof.challengeId});assert.equal(status.status,200,status.text);assert.equal(status.value.data.state,'approved');assert.deepEqual(status.value.data.receipt,approved.value.data.receipt);
});
test('P3 actor cannot use legacy approval even for a passkey target; browser path remains usable',async t=>{
 const f=await fixture(t);f.admin.release();
 await f.restart(async file=>{const s=JSON.parse(await fs.readFile(file,'utf8')),a=s.accounts[2];a.remote=f.legacy;a.remote.credentials=a.remote.credentials.slice(0,1);const key=a.remote.credentials[0];key.state='pending';key.epoch=s.epoch;key.generation=s.authRun.generation+1;key.expiresAt=Date.now()+900000;const i=a.remote.invitations.find((i:{id:string})=>i.id===key.invitationId);i.state='spent';i.epoch=s.epoch;i.generation=s.authRun.generation+1;i.accountRevision=a.revision;i.expiresAt=Date.now()+900000;parseIdentityStore(JSON.stringify(s));await fs.writeFile(file,JSON.stringify(s));});
 await f.client.login(f.actorCredential);const context=(await f.client.request('GET','/context')).value.data,s=f.identity.snapshot()!,a=s.accounts[2] as RegisteredAccount,k=a.remote.credentials[0];
 const action={version:1,action:'approve',grantRevision:context.management.grantRevision,targetId:a.id,accountRevision:a.revision,remoteRevision:a.remote.revision,credentialId:k.id,readBack:k.readBack};
 const denied=await f.client.request('POST','/users/actions',action);assert.equal(denied.status,403,denied.text);assert.deepEqual(f.identity.snapshot(),s);
 await f.browsers[0].login();const approved=await f.browsers[0].request('POST','/users/actions',action);assert.equal(approved.status,200,approved.text);
});
test('role removal and changed target revisions cannot approve a captured intent',async t=>{
 for(const mode of ['role','target'] as const)await t.test(mode,async t=>{
  const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const proof=f.completion(b.value.data.intent);
  if(mode==='role')await f.role(false);else{const a=f.identity.snapshot()!.accounts[2] as RegisteredAccount;await f.identity.hostManage(f.admin,{action:'decline',targetId:a.id,accountRevision:a.revision,remoteRevision:a.remote.revision,credentialId:f.challenge.target.credentialId},f.binding);}
  const before=f.identity.snapshot(),r=await f.client.request('POST','/users/approvals/complete',proof);assert.notEqual(r.value?.data?.state,'approved');assert.deepEqual(f.identity.snapshot(),before);
 });
});
test('concurrent completions publish one activation and one receipt',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const proof=f.completion(b.value.data.intent);
 const both=await Promise.all([f.client.request('POST','/users/approvals/complete',proof),f.client.request('POST','/users/approvals/complete',proof)]);assert.equal(both.filter(r=>r.value?.data?.state==='approved').length,1,JSON.stringify(both));
 const a=f.identity.snapshot()!.accounts[2] as RegisteredAccount;assert.equal(a.revision,f.challenge.target.accountRevision+1);assert.equal(a.remote.revision,f.challenge.target.remoteRevision+1);
});
test('unpublished reservation survives restart only as stale evidence and cannot remint',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);f.admin.release();await f.restart();await f.client.login(f.actorCredential);
 const status=await f.client.request('POST','/users/approvals/status',{version:1,challengeId:b.value.data.intent.challengeId});assert.equal(status.status,200,status.text);assert.equal(status.value.data.state,'stale');assert.equal((await f.start()).status,409);
});
test('capture fence and required-write uncertainty never activate',async t=>{
 let fail=false;const f=await fixture(t,{io:{read:durableIdentityIO.read,write:async(...a)=>{if(fail)throw Error('synthetic approval writer failure');await durableIdentityIO.write(...a);}}});
 const fence=await f.identity.beginBackupCapture(f.root),before=f.identity.snapshot();assert.notEqual((await f.start()).status,200);assert.deepEqual(f.identity.snapshot(),before);fence.release();
 const b=await f.start();assert.equal(b.status,200,b.text);fail=true;
 const result=await f.client.request('POST','/users/approvals/complete',f.completion(b.value.data.intent));assert.notEqual(result.value?.data?.state,'approved');assert.match(f.identity.latched??'',/write failed/);assert.equal((f.identity.snapshot()!.accounts[2] as RegisteredAccount).lifecycle,'pending-confirmation');fail=false;
});
test('receipt parser rejects altered hashes/ownership and legacy versions without changing bytes',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const r=await f.client.request('POST','/users/approvals/complete',f.completion(b.value.data.intent));assert.equal(r.value.data.state,'approved',r.text);const store=f.identity.snapshot()!;
 for(const change of [(s:typeof store)=>{s.mobileApprovals![0].requestHash='0'.repeat(64);},(s:typeof store)=>{Object.assign(s.mobileApprovals![0].receipt!,{intentSha256:'0'.repeat(64)});},(s:typeof store)=>{s.schemaVersion=6;},(s:typeof store)=>{s.mobileApprovals![0].intent={...s.mobileApprovals![0].intent,storeId:'wrong'};}]){const bad=structuredClone(store);change(bad);assert.throws(()=>parseIdentityStore(JSON.stringify(bad)));}
 assert.deepEqual(parseIdentityStore(JSON.stringify(store)),store);
});
test('in-flight consumed completion reconciles as unknown while the original write can still publish',async t=>{
 let pause=false,entered!:()=>void,release!:()=>void;
 const reached=new Promise<void>(r=>{entered=r;}),resume=new Promise<void>(r=>{release=r;});
 const f=await fixture(t,{io:{read:durableIdentityIO.read,write:async(...a)=>{if(pause&&JSON.parse(a[1]).mobileApprovals?.some((r:{state:string})=>r.state==='approved')){entered();await resume;}await durableIdentityIO.write(...a);}}});
 const b=await f.start();assert.equal(b.status,200,b.text);const proof=f.completion(b.value.data.intent);pause=true;
 const first=f.client.request('POST','/users/approvals/complete',proof);await reached;
 const duplicate=await f.client.request('POST','/users/approvals/complete',proof),status=await f.client.request('POST','/users/approvals/status',{version:1,challengeId:proof.challengeId});
 release();const done=await first;assert.equal(done.value.data.state,'approved',done.text);assert.equal(status.value.data.state,'unknown',status.text);assert.equal(duplicate.value.data.state,'unknown',duplicate.text);
});
test('approved receipt refuses unsafe post-revision integers even with consistent hashes',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);await f.client.request('POST','/users/approvals/complete',f.completion(b.value.data.intent));const store=f.identity.snapshot()!;
 for(const name of ['accountRevision','remoteRevision','credentialRevision'] as const){
  const record=structuredClone(store.mobileApprovals![0]);Object.assign(record.intent.target,{[name]:Number.MAX_SAFE_INTEGER});Object.assign(record.receipt!,{[name]:Number.MAX_SAFE_INTEGER+1,intentSha256:mobileApprovalIntentHash(record.intent)});
  const i=record.intent;record.requestHash=mobileRequestHash({version:1,requestId:i.requestId,grantRevision:i.actor.grantRevision,target:{targetId:i.target.targetId,accountRevision:i.target.accountRevision,remoteRevision:i.target.remoteRevision,credentialId:i.target.credentialId,readBack:i.target.readBack}});
  assert.throws(()=>parseMobileApprovals([record],store.storeId,store.accounts.map(a=>a.id)),name);
 }
});
test('completion requires original session while a fresh session can read approved status',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const proof=f.completion(b.value.data.intent);await f.client.request('POST','/users/approvals/complete',proof);await f.client.login(f.actorCredential);
 const status=await f.client.request('POST','/users/approvals/status',{version:1,challengeId:proof.challengeId});assert.equal(status.value.data.state,'approved',status.text);
 const repeat=await f.client.request('POST','/users/approvals/complete',proof);assert.equal(repeat.status,409,repeat.text);
});
test('Identity completion owner itself refuses ambiguous raw JSON without consuming a valid nonce',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const proof=f.completion(b.value.data.intent),ticket=f.identity.admitDeviceRemote(f.client.cookie().split('=')[1],f.connection.handle)!;assert.ok(ticket);t.after(()=>ticket.release());
 const before=f.identity.snapshot(),good=JSON.stringify(proof);
 for(const raw of [Buffer.from(good.replace('{','{"version":1,')),Buffer.concat([Buffer.from(good),Buffer.from([0xff])]),Buffer.from(good+' '.repeat(8192))]){
  await assert.rejects(f.identity.mobileApprovalComplete(ticket,f.binding,f.connection.handle,raw),{code:'MOBILE_INVALID'});assert.deepEqual(f.identity.snapshot(),before);
 }
 assert.equal((await f.client.request('POST','/users/approvals/complete',proof)).value.data.state,'approved');
});
test('wrong signing key consumes an attempt; expired and lost-peer requests cannot activate',async t=>{
 await t.test('wrong key',async t=>{const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const proof={version:1,challengeId:b.value.data.intent.challengeId,signature:f.client.deviceKey.sign(mobileApprovalTranscript(b.value.data.intent))};assert.equal((await f.client.request('POST','/users/approvals/complete',proof)).value.data.state,'stale');assert.equal((await f.client.request('POST','/users/approvals/complete',f.completion(b.value.data.intent))).value.data.state,'stale');});
 await t.test('expiry',async t=>{let offset=0;const f=await fixture(t,{now:()=>Date.now()+offset}),b=await f.start();assert.equal(b.status,200,b.text);const proof=f.completion(b.value.data.intent),ticket=f.identity.admitDeviceRemote(f.client.cookie().split('=')[1],f.connection.handle)!;t.after(()=>ticket.release());offset=60001;await assert.rejects(f.identity.mobileApprovalComplete(ticket,f.binding,f.connection.handle,Buffer.from(JSON.stringify(proof))),{code:'MOBILE_EXPIRED'});assert.equal((f.identity.snapshot()!.accounts[2] as RegisteredAccount).lifecycle,'pending-confirmation');});
 await t.test('peer',async t=>{const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const before=f.identity.snapshot();f.connection.end();const r=await f.client.request('POST','/users/approvals/complete',f.completion(b.value.data.intent));assert.equal(r.status,0);assert.deepEqual(f.identity.snapshot(),before);});
});
test('approval and later last-device revocation cannot regain first-person eligibility',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);const proof=f.completion(b.value.data.intent);assert.equal((await f.client.request('POST','/users/approvals/complete',proof)).value.data.state,'approved');
 await f.identity.revokeRemoteCredential(f.admin,f.challenge.target.credentialId,undefined,f.challenge.target.targetId);
 const status=await f.client.request('POST','/users/approvals/status',{version:1,challengeId:proof.challengeId});assert.equal(status.value.data.state,'approved');assert.equal(status.value.data.targetActive,false);
 const row=f.identity.snapshot()!.accounts[2] as RegisteredAccount;assert.equal(row.lifecycle,'active');
 const again=await f.client.request('POST','/users/approvals/challenge',{...f.challenge,requestId:requestId(),target:{...f.challenge.target,accountRevision:row.revision,remoteRevision:row.remote.revision}});assert.equal(again.status,403,again.text);
});
test('approval has bounded shared ceremony admission and bounded durable history',async t=>{
 const f=await fixture(t);let admitted=0;
 for(let n=0;n<10;n++){const r=await f.client.request('POST','/users/approvals/challenge',{...f.challenge,requestId:requestId()});if(r.status===200)admitted++;else{assert.equal(r.status,429,r.text);break;}}
 assert.ok(admitted>0&&admitted<=8);const s=f.identity.snapshot()!;assert.equal(s.mobileApprovals!.length,admitted);
 assert.throws(()=>parseMobileApprovals(Array(MOBILE_APPROVAL_RECORD_LIMITS.records+1).fill(s.mobileApprovals![0]),s.storeId,s.accounts.map(a=>a.id)),/budget/);
 const huge={...s.mobileApprovals![0],requestHash:'a'.repeat(MOBILE_APPROVAL_RECORD_LIMITS.bytes)};assert.throws(()=>parseMobileApprovals([huge],s.storeId,s.accounts.map(a=>a.id)),/budget/);
});
test('approved history is preserved by current checkpoint and Python readers; older format refuses',async t=>{
 const f=await fixture(t),b=await f.start();assert.equal(b.status,200,b.text);assert.equal((await f.client.request('POST','/users/approvals/complete',f.completion(b.value.data.intent))).value.data.state,'approved');
 const file=path.join(f.root,'identity/store.json'),bytes=await fs.readFile(file,'utf8');assert.throws(()=>historicalV6Gate(JSON.parse(bytes)),/identity-format-newer/);assert.equal((await readIdentityCheckpoint(f.root))!.store.mobileApprovals![0].state,'approved');
 const program="import sys,json,pathlib;sys.path.insert(0,'scripts');import content_layout as c,restore_promotion as r;root=pathlib.Path(sys.argv[1]);assert c.read_layout(root)['layoutVersion']==2;assert r.identity_evidence(root)[0]['schemaVersion']==7;assert len(c.reader_capability(c.BASE)['readerFingerprint'])==64;print('approval readers PASS')";
 assert.match(execFileSync('/usr/bin/python3',['-B','-c',program,f.root],{encoding:'utf8'}),/approval readers PASS/);assert.equal(await fs.readFile(file,'utf8'),bytes);
});
test('a lost delivery after durable approval leaves the receipt; a required write failure stays unknown',async t=>{
 for(const mode of ['delivery','write'] as const)await t.test(mode,async t=>{
  const hook:{onApproval?:()=>void}={};const f=await fixture(t,{io:{read:durableIdentityIO.read,write:async(...a)=>{await durableIdentityIO.write(...a);if(JSON.parse(a[1]).mobileApprovals?.some((r:{state:string})=>r.state==='approved'))hook.onApproval?.();}}});
  const b=await f.start();assert.equal(b.status,200,b.text);hook.onApproval=()=>{if(mode==='delivery')f.connection.end();else throw Error('synthetic sync uncertainty after publication');};
  const result=await f.client.request('POST','/users/approvals/complete',f.completion(b.value.data.intent));assert.notEqual(result.value?.data?.state,'approved');
  const disk=JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'));assert.equal(disk.mobileApprovals[0].state,'approved');assert.equal(disk.accounts[2].lifecycle,'active');
  if(mode==='write'){assert.match(f.identity.latched??'',/write failed/);assert.equal(result.status,0,'uncertain writer invalidates delivery authority: transport loss, never a pre-effect refusal');}
  else assert.equal(result.status,0);
 });
});
test('a role removal queued during nonce consumption wins before activation',async t=>{
 let pause=false,entered!:()=>void,release!:()=>void;const reached=new Promise<void>(r=>{entered=r;}),resume=new Promise<void>(r=>{release=r;});
 const f=await fixture(t,{io:{read:durableIdentityIO.read,write:async(...a)=>{if(pause&&JSON.parse(a[1]).mobileApprovals?.some((r:{state:string})=>r.state==='consumed')){pause=false;entered();await resume;}await durableIdentityIO.write(...a);}}});
 const b=await f.start();assert.equal(b.status,200,b.text);pause=true;const complete=f.client.request('POST','/users/approvals/complete',f.completion(b.value.data.intent));await reached;const revoke=f.role(false);release();await revoke;assert.notEqual((await complete).value?.data?.state,'approved');assert.equal((f.identity.snapshot()!.accounts[2] as RegisteredAccount).lifecycle,'pending-confirmation');
});
test('v1 actor key cannot approve and a Supervisor cannot approve themselves',async t=>{
 const f=await fixture(t),legacy=p3Client(i=>f.invoke(i,f.connection.handle)),invite=await f.identity.prepareDeviceInvitation(f.admin,f.accounts[0].id,f.binding),b=await legacy.begin(invite.secret);assert.equal(b.status,200,b.text);const done=await legacy.finish(b.value.data,invite.id).run();assert.equal(done.status,200,done.text);await f.identity.approveRemoteCredential(f.admin,done.value.data.credentialId,done.value.data.readBack,undefined,f.accounts[0].id);await legacy.login(done.value.data.credentialId);
 const context=(await legacy.request('GET','/context')).value.data,denied=await legacy.request('POST','/users/approvals/challenge',{...f.challenge,grantRevision:context.management.grantRevision});assert.equal(denied.status,409,denied.text);assert.equal(denied.value.code,'MOBILE_APPROVAL_KEY_UNAVAILABLE');
 const self=await f.client.request('POST','/users/approvals/challenge',{...f.challenge,target:{...f.challenge.target,targetId:f.accounts[0].id}});assert.equal(self.status,403,self.text);
});
