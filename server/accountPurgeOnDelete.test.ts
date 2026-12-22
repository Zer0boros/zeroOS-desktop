/** 69169 E: no hidden or ghost row remains after a manual Delete user. Safe: disposable roots and configuration
 *  directories, synthetic people, keys and provider, in-memory HTTP (fixture copied from accountPurgeReceipts.test.ts). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {p3PrivateFixture,p3Service} from './p3Private.fixture.js';
import type {IdentityRuntimeOptions,RegisteredAccount} from './identity.js';
import {InvitationKeyCleanup} from './identityMobileInvitations.js';
import type {InvitationProvider,InvitationKeyResult} from './p3InvitationProvider.js';
import {createIdentityRouteHandler} from './routes/identity.js';
import {syntheticNativeConfirmation} from './identity.fixture.js';
import {readJson} from './identity.fixture.js';
import {OrdinaryOperations} from './ordinaryOperations.js';
import {HOST_USERS_ACCESS_ENDPOINT} from '../shared/contracts/hostUsersAccess.js';
import {DELETION_AUDIT_FILE} from './deletionAudit.js';

function requestId(){const b=randomBytes(16);b.writeUIntBE(Date.now(),0,6);return b.toString('base64url');}
async function fixture(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 const lines:string[]=[];t.mock.method(console,'error',(...a:unknown[])=>{lines.push(a.map(String).join(' '));});
 let provider:InvitationProvider|null=null,revokes=0;
 const controls:{issue?:()=>Promise<InvitationKeyResult>;revoke?:()=>Promise<boolean>}={};
 const ordinaryOperations=new OrdinaryOperations();ordinaryOperations.open('running');
 const f=await p3PrivateFixture(t,undefined,{ordinaryOperations,...extra,invitationProvider:()=>provider});
 const enrolled=await f.enroll();await f.approve(enrolled.done);
 const view=(id:string)=>f.identity.hostUsersView(f.admin,f.binding).people.find(r=>r.id===id);
 const role=async(id:string,action:'set-super'|'set-invite',on:boolean)=>{const r=view(id)!;await f.identity.hostManage(f.admin,{action,targetId:r.id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision,rolesRevision:r.rolesRevision,...(action==='set-super'?{super:on}:{canInvite:on})},f.binding);};
 await role(f.accounts[0].id,'set-super',true);await role(f.accounts[0].id,'set-invite',true);await f.client.login(enrolled.done.credentialId);
 provider={binding:{storeId:f.identity.snapshot()!.storeId,...p3Service,tailnetId:'synthetic-tailnet',caPin:'sha256:'+'a'.repeat(64),configurationSha256:createHash('sha256').update(await fs.readFile(path.join(f.binding.selection.configurationDirectory,'config.json'))).digest('hex'),custodySha256:'b'.repeat(64),providerSha256:'c'.repeat(64)},check(){},async issue(){return controls.issue?controls.issue():{state:'issued',keyId:'synthetic-key',keyUntil:Date.now()+86400000,key:'tskey-auth-synthetic-never-live'};},async revoke(id){assert.equal(id,'synthetic-key');revokes++;return controls.revoke?controls.revoke():true;}};
 const input=async()=>({version:1 as const,requestId:requestId(),displayName:'Synthetic invitee',expectedRevision:f.identity.snapshot()!.revision,grantRevision:(await f.client.request('GET','/context')).value.data.management.grantRevision});
 const row=(id:string)=>f.identity.snapshot()!.accounts.find(a=>a.id===id) as RegisteredAccount|undefined;
 const audit=path.join(f.binding.selection.configurationDirectory,DELETION_AUDIT_FILE);
 const records=async()=>(await fs.readFile(audit,'utf8')).split('\n').filter(Boolean).map(l=>JSON.parse(l));
 const cleanup=()=>new InvitationKeyCleanup({candidates:()=>f.identity.invitationKeyCleanupCandidates(),acquire:async()=>()=>{},sweep:{pending:()=>f.identity.hiddenAccountPurgeCandidates(),run:()=>f.identity.sweepHiddenAccounts()}});
 const create=async()=>f.client.request('POST','/users/phone-invitations',await input());
 return {...f,get identity(){return f.identity;},create,lines,controls,input,view,role,row,audit,records,cleanup,revokes:()=>revokes};
}
type F=Awaited<ReturnType<typeof fixture>>;
function hostRequest(f:F,body:unknown){
 const req=Object.assign(Readable.from([JSON.stringify(body)]),{method:'POST',headers:{origin:'http://127.0.0.1:8080',cookie:'zeroos_identity='+f.host.token}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:any;
 return createIdentityRouteHandler(f.identity,f.binding)({req,res,url:new URL('http://127.0.0.1:8080'+HOST_USERS_ACCESS_ENDPOINT),readJson,sendJson:(_r,s,b)=>{status=s;value=b;}}).then(()=>({status,value}));
}
async function gone(f:F,target:RegisteredAccount){
 const s=f.identity.snapshot()!;
 assert.equal(f.row(target.id),undefined,'no row, not even a hidden retired shell');
 assert.equal((s.roles??[]).some(r=>r.id===target.id),false,'roles gone');
 assert.equal((s.mobileInvitations??[]).some(r=>r.targetId===target.id||r.actor.kind==='phone'&&r.actor.accountId===target.id),false,'receipts gone');
 assert.equal((s.mobileApprovals??[]).some(r=>r.intent.actor.accountId===target.id||r.intent.target.targetId===target.id),false,'approvals gone');
 const layout=JSON.parse(await fs.readFile(path.join(f.root,'content-layout.json'),'utf8'));
 assert.equal(layout.partitions.some((p:{principal:string;partitionId:string})=>p.principal===target.id||p.partitionId===target.partitionId),false,'layout entry gone');
 await assert.rejects(fs.lstat(path.join(f.root,'personal',target.partitionId)),{code:'ENOENT'},'folder gone');
}

test('E: after Delete user (POST users-access delete-user) the row, layout entry, folder, roles and receipts are gone at once, with one audit record',async t=>{
 const f=await fixture(t),target=f.accounts[1];
 await f.role(target.id,'set-super',true);assert.ok(f.identity.snapshot()!.roles!.some(r=>r.id===target.id));
 const v=f.view(target.id)!;
 const res=await hostRequest(f,{action:'delete-user',targetId:target.id,accountRevision:v.accountRevision,remoteRevision:v.remoteRevision});
 assert.equal(res.status,200,JSON.stringify(res.value));assert.deepEqual(Object.keys(res.value.data).sort(),['status','targetId'],'response shape unchanged');
 assert.equal(res.value.data.status,'confirmed');assert.equal(res.value.data.targetId,target.id);
 await gone(f,target);
 assert.equal(f.lines.filter(l=>l.includes('hidden-account-purge')&&l.includes('stage=delete')&&l.includes('result=done removed=1')).length,1);
 const rs=await f.records();assert.equal(rs.length,1);assert.equal(rs[0].kind,'manual-delete');assert.equal(rs[0].accountId,target.id);
 assert.equal(rs[0].removed.roles,1);assert.ok(rs[0].removed.credentials>=1);assert.equal(rs[0].removed.folders,1);
 await f.cleanup().runOnce();assert.equal((await f.records()).length,1,'no second record');
 assert.ok(f.view(f.accounts[0].id),'the other person stays');
});
test('a clock jump cannot discard a linked key receipt through Mac Admin Delete',async t=>{
 let clock=Date.now(),confirmations=0;
 const f=await fixture(t,{now:()=>clock,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>{confirmations++;return {valid:()=>true};}}});
 const created=await f.create();assert.equal(created.status,200,created.text);
 const target=f.row(created.value.data.targetId)!;
 const receipt=f.identity.snapshot()!.mobileInvitations!.at(-1)!;
 const body={action:'delete-user',targetId:target.id,accountRevision:target.revision,remoteRevision:target.remote.revision};
 clock=receipt.keyUntil!+1;
 f.identity.hiddenAccountPurgeCandidates(); // Make the jump visible to the authentication clock.
 const calls=confirmations,before=f.identity.snapshot();
 const refused=await hostRequest(f,body);
 assert.notEqual(refused.status,200,JSON.stringify(refused.value));
 assert.equal(confirmations,calls,'no native confirmation while linked cleanup is unsettled');
 assert.deepEqual(f.identity.snapshot(),before);
 const worker=f.cleanup();
 try{await worker.runOnce();}finally{await worker.stop();}
 assert.equal(f.revokes(),1);
 const deleted=await hostRequest(f,body);
 assert.equal(deleted.status,200,JSON.stringify(deleted.value));
 assert.equal(confirmations,calls+1,'the existing explicit approval is still required');
 await gone(f,target);
});

test('a clean restart retains a cancelled account and its receipt until the provider confirms key cleanup',async t=>{
 let clock=Date.now();const f=await fixture(t,{now:()=>clock});
 const created=await f.create();assert.equal(created.status,200,created.text);
 const {targetId,invitationId}=created.value.data;
 const view=f.view(targetId)!;
 await f.identity.hostManage(f.admin,{action:'cancel',targetId,invitationId,accountRevision:view.accountRevision,remoteRevision:view.remoteRevision},f.binding);
 const target=f.row(targetId)!,receipt=f.identity.snapshot()!.mobileInvitations!.at(-1)!;
 assert.equal(target.lifecycle,'retired');
 clock=receipt.keyUntil!+1;
 await f.restart();
 assert.equal(f.row(targetId)?.reason,'invite-cancelled-v1');
 assert.deepEqual(f.identity.snapshot()!.mobileInvitations!.at(-1),receipt);
 await fs.access(path.join(f.root,'personal',target.partitionId,'partition.json'));
 const worker=f.cleanup();
 try{
  f.controls.revoke=async()=>false;
  await worker.runOnce();
  assert.equal(f.revokes(),1);
  assert.equal(await f.identity.sweepHiddenAccounts(),0,'provider refusal retains the obligation');
  f.controls.revoke=async()=>true;
  await worker.runOnce();
  assert.equal(f.revokes(),2);
  await worker.runOnce();
  await gone(f,target);
 }finally{await worker.stop();}
});

test('E: a waiting network-key revocation defers the purge (keys first); a later tick removes the person once it clears',async t=>{
 let offset=0;const f=await fixture(t,{now:()=>Date.now()+offset}),target=f.accounts[1];
 // A phone invite by the other person whose invitation expired leaves a network key that must be revoked first.
 const created=await f.create();assert.equal(created.status,200);offset=300_001;
 assert.equal(f.identity.invitationKeyCleanupCandidates().length,1,'a key revocation is waiting');
 const v=f.view(target.id)!;
 const res=await hostRequest(f,{action:'delete-user',targetId:target.id,accountRevision:v.accountRevision,remoteRevision:v.remoteRevision});
 assert.equal(res.status,200,JSON.stringify(res.value));assert.equal(res.value.data.status,'confirmed');
 const shell=f.row(target.id);assert.ok(shell,'deferred: the retired shell is still on disk');assert.equal(shell!.lifecycle,'retired');
 assert.equal(f.view(target.id),undefined,'and never listed');
 assert.equal(f.lines.some(l=>l.includes('stage=delete')),false,'no purge attempt ahead of the key');
 const loop=f.cleanup();
 await loop.runOnce();assert.equal(f.revokes(),1,'the key goes first');assert.ok(f.row(target.id),'one operation per tick');
 await loop.runOnce();
 await gone(f,target);
 assert.equal((await f.records()).filter(r=>r.accountId===target.id).length,1,'still exactly one record for the person');
});
