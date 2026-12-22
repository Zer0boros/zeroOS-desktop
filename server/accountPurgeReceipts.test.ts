/** 69169 purge 11: settled phone-invite receipts with no person are swept, and replaying their requestId never remints.
 *  Safe: disposable roots, synthetic keys and provider, in-memory HTTP (fixture copied from identityMobileInvitation.test.ts). */
/** Safe: disposable roots, synthetic keys and provider, in-memory HTTP. No sockets or models. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {randomBytes,createHash,generateKeyPairSync,sign} from 'node:crypto';
import {p3PrivateFixture,p3Service,p3Client} from './p3Private.fixture.js';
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
import {readJson} from './identity.fixture.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {HOST_USERS_ACCESS_ENDPOINT} from '../shared/contracts/hostUsersAccess.js';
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
 return {...f,get identity(){return f.identity;},role,issued,controls,context,input,create,status,counts:()=>({issues,revokes}),credentialId:enrolled.done.credentialId,disableProvider:()=>{provider=null;}};
}
function hostRequest(f:Awaited<ReturnType<typeof fixture>>,body:unknown,origin='http://127.0.0.1:8080'){
 const req=Object.assign(Readable.from([typeof body==='string'?body:JSON.stringify(body)]),{method:'POST',headers:{origin,cookie:'zeroos_identity='+f.host.token}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:any;
 const done=createIdentityRouteHandler(f.identity,f.binding)({req,res,url:new URL('http://127.0.0.1:8080'+HOST_USERS_ACCESS_ENDPOINT),readJson,sendJson:(_r,s,b)=>{status=s;value=b;}}).then(()=>({status,value}));
 return {done,abort:()=>{Object.assign(res,{destroyed:true});res.emit('close');}};
}
let offset=0;
test('purge 11: a settled orphan receipt is swept after the replay window; its requestId then refuses and never remints',async t=>{
 offset=0;const f=await fixture(t,{now:()=>Date.now()+offset});
 f.controls.issue=async()=>({state:'unknown',keyId:'synthetic-key',keyUntil:Date.now()+86400000});
 const people=f.identity.snapshot()!.accounts.length,input=await f.input(),r=await hostRequest(f,{action:'phone-invite',request:input}).done;
 assert.equal(r.status,200,JSON.stringify(r.value));assert.equal(r.value.data.state,'not-created');assert.equal(f.identity.snapshot()!.accounts.length,people);
 assert.equal(f.identity.snapshot()!.mobileInvitations!.length,1);
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),false,'inside the replay window the receipt stays');
 const inside=await hostRequest(f,{action:'phone-invite-status',request:{version:1,requestId:input.requestId}}).done;assert.equal(inside.value.data.state,'not-created');
 offset=181_000;
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),true);assert.equal(await f.identity.sweepHiddenAccounts(),0,'no person removed');
 assert.equal((f.identity.snapshot()!.mobileInvitations??[]).length,0,'receipt swept');assert.equal(f.identity.snapshot()!.accounts.length,people);
 const counts=f.counts();
 const replay=await hostRequest(f,{action:'phone-invite',request:input}).done;
 const status=await hostRequest(f,{action:'phone-invite-status',request:{version:1,requestId:input.requestId}}).done;
 console.log('purge 11 replay:',JSON.stringify({replay:[replay.status,replay.value?.code??replay.value?.data?.state],status:[status.status,status.value?.code??status.value?.data?.state,status.value?.data?.reason]}));
 assert.deepEqual([replay.status,replay.value?.code],[410,'MOBILE_EXPIRED'],'an old requestId is refused, not reminted');
 assert.deepEqual([status.status,status.value?.data?.state,status.value?.data?.reason],[200,'unknown','lookup-unavailable'],'a swept requestId reads as unknown');
 assert.deepEqual(f.counts(),counts,'no key is issued or revoked by the replay');
 assert.equal((f.identity.snapshot()!.mobileInvitations??[]).length,0);assert.equal(f.identity.snapshot()!.accounts.length,people);
});
