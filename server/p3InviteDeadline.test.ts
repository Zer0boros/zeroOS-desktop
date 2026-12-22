/** Audit F2 (phone path): the private listener's real per-request deadline (shortened here) fires while the registered
 *  publication holds its marker. Routine-safe: disposable roots, synthetic keys and provider, in-memory P3 transport; no
 *  sockets, providers or live data. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import * as reply from '../shared/contracts/personalReply.js';
const SHORT_MS=1000;
mock.module(new URL('../shared/contracts/personalReply.ts',import.meta.url).href,{namedExports:{...reply,PERSONAL_REPLY_LIMITS:Object.freeze({...reply.PERSONAL_REPLY_LIMITS,shortMs:SHORT_MS})}});
const {p3PrivateFixture,p3Service}=await import('./p3Private.fixture.js');
const {durableIdentityIO}=await import('./identity.js');
import type {IdentityRuntimeOptions} from './identity.js';
import type {InvitationProvider,InvitationKeyResult} from './p3InvitationProvider.js';
function requestId(){const b=randomBytes(16);b.writeUIntBE(Date.now(),0,6);return b.toString('base64url');}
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

test('F2: the 12 s listener deadline during publication leaves no latch or marker; reconnect and sign-in work',async t=>{
  assert.equal((await import('../shared/contracts/personalReply.js')).PERSONAL_REPLY_LIMITS.shortMs,SHORT_MS,'listener deadline shortened');
  let hold=false,held=false;
  const f=await fixture(t,{io:{read:durableIdentityIO.read,write:async(...args)=>{
    if(hold&&!held&&existsSync(path.join(f.root,'.zeroos-layout-incomplete.json'))){held=true;
      // Outlive the listener deadline (lost(): abort + res.destroy()), then model the destroyed P3 socket.
      await new Promise(r=>setTimeout(r,SHORT_MS+500));f.connection.end();}
    await durableIdentityIO.write(...args);}}});
  const input=await f.input(),accounts=f.identity.snapshot()!.accounts.length;hold=true;
  const r=await f.create(input);hold=false;
  assert.equal(held,true);assert.notEqual(r.status,200,'the timed-out request is not answered');
  assert.equal(f.identity.latched??null,null,'writer not latched');
  assert.equal(existsSync(path.join(f.root,'.zeroos-layout-incomplete.json')),false,'no stranded marker');
  assert.deepEqual(f.counts(),{issues:1,revokes:1});
  const rec=f.identity.snapshot()!.mobileInvitations!.find(x=>x.request.requestId===input.requestId)!;assert.equal(rec.stage,'person-created');assert.equal(rec.cleanup,'revoked');
  assert.equal(f.identity.snapshot()!.accounts.length,accounts+1);
  f.connection.handle=f.a.issue().handle;await f.client.login(f.credentialId);
  const next=await f.create(await f.input());assert.equal(next.status,200,next.text);assert.ok(next.value.data.delivery);
});
