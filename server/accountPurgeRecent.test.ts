/** Pending-account retention across startup and sweeps. Safe: disposable roots, synthetic people, fixed fixture clock;
 *  no sockets, providers, tailnet or live data. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {validatePersonalWorkspace} from './conversations.js';
import {enrollBegin,listener04b,newBrowserKey} from './ios04b.fixture.js';
import {purgeReason,type PurgeLiveness} from './accountPurge.js';
import type {RegisteredAccount} from './identity.js';
import type {ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';

type F=Awaited<ReturnType<typeof listener04b>>;
const row=(f:F,id:string)=>f.identity.snapshot()!.accounts.find(a=>a.id===id) as RegisteredAccount|undefined;
const day=24*60*60_000;
const partitionFile=(f:F,id:string)=>path.join(f.root,'personal',row(f,id)!.partitionId,'partition.json');
async function alignPartitionTime(f:F,id:string){
 const file=partitionFile(f,id),at=new Date(f.now());
 await fs.utimes(file,at,at);
 return file;
}
/** Invite, enroll, approve, then a fresh sign-in through the real routes; the person ends up active. */
async function joinsAndSignsIn(f:F,id:ContentPrincipal){
 const e=await f.enrolled(id);
 const r=await f.login(e.auth,{credentialId:e.pending.id});assert.equal(r.finish.status,200,r.finish.text);
 assert.equal(row(f,id)!.lifecycle,'active');return e;
}
const quietLog=async<T>(work:()=>Promise<T>)=>{const lines:string[]=[],error=console.error;console.error=(...a:unknown[])=>{lines.push(a.join(' '));};try{return {value:await work(),lines};}finally{console.error=error;}};

test('recent 1: a person added seconds before a restart (never invited) survives the startup purge and can still join and sign in',async t=>{
 const f=await listener04b(t),id=f.person;
 const {lines}=await quietLog(()=>f.reopen());
 assert.ok(row(f,id),'still there after restart');assert.ok(!lines.some(l=>/hidden-account-purge .*result=done/.test(l)),lines.join('\n'));
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),false,'the 2 s sweep would not take it either');
 await joinsAndSignsIn(f,id);
});
test('recent 2 (04b H2 shape): invite used, passkey not finished, challenge expired, restart: the person stays and a new invite works',async t=>{
 const f=await listener04b(t),id=f.person;
 assert.equal((await f.beginEnroll(id)).status,200);f.advance(120_001);
 assert.equal((await f.beginEnroll(id)).status,200);f.advance(120_001);
 await f.reopen();assert.ok(row(f,id),'kept across restart');
 await joinsAndSignsIn(f,id);
});
test('recent 3: an invite that expired unused, then a restart: the person stays and can be invited again',async t=>{
 const f=await listener04b(t),id=f.person;
 await f.identity.prepareRemoteInvitation(f.admin,undefined,id);f.advance(16*60_000);
 await f.reopen();assert.ok(row(f,id),'kept across restart');
 await joinsAndSignsIn(f,id);
});
test('a pending account and its partition survive a forward clock jump in a sweep',async t=>{
 const f=await listener04b(t),id=f.person,file=await alignPartitionTime(f,id);
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),false);
 f.advance(2*day);
 assert.equal(await f.identity.sweepHiddenAccounts(),0);
 assert.ok(row(f,id));await fs.access(file);
});
test('a pending account and its partition survive startup after a forward clock jump',async t=>{
 const f=await listener04b(t),id=f.person,file=await alignPartitionTime(f,id);
 assert.equal(f.identity.hiddenAccountPurgeCandidates(),false);
 f.advance(2*day);
 await f.reopen();
 assert.ok(row(f,id));await fs.access(file);
});
test('a pending account added after a backward clock correction survives a sweep and restart',async t=>{
 const f=await listener04b(t);
 f.advance(2*day);f.identity.hiddenAccountPurgeCandidates();
 f.advance(-2*day);
 const id=await f.provision('Synthetic clock correction'),file=await alignPartitionTime(f,id);
 assert.equal(await f.identity.sweepHiddenAccounts(),0);
 assert.ok(row(f,id));await fs.access(file);
 await f.reopen();
 assert.ok(row(f,id));await fs.access(file);
});
test('an old pending account survives a sweep and restart while its expired invite stays unusable',async t=>{
 const f=await listener04b(t),id=f.person,file=await alignPartitionTime(f,id);
 const content=path.join(path.dirname(file),'conversations','user.json');
 const now=f.now(),conversationId='synthetic-pending-conversation';
 const workspace=validatePersonalWorkspace({schemaVersion:9,access:'user',revision:1,currentId:conversationId,savedAt:now,conversations:[
  {id:conversationId,title:'Synthetic saved chat',experience:'zeroos',createdAt:now,updatedAt:now,messages:[{id:'synthetic-message',role:'user',content:'Saved before invitation expiry',createdAt:now}]}
 ]});
 const before=JSON.stringify(workspace);
 await fs.writeFile(content,before);
 const invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,id);
 f.advance(30*day);
 const attempt=await f.request('POST','/enroll/begin',{invitation:invite.secret,browserKey:newBrowserKey()});
 assert.equal(attempt.status,enrollBegin.refusal.status,attempt.text);
 assert.deepEqual(attempt.value,enrollBegin.refusal.body);
 assert.equal(await f.identity.sweepHiddenAccounts(),0);
 assert.ok(row(f,id));await fs.access(file);
 assert.equal(await fs.readFile(content,'utf8'),before);
 await f.reopen();
 assert.ok(row(f,id));await fs.access(file);
 assert.equal(await fs.readFile(content,'utf8'),before);
 await joinsAndSignsIn(f,id);
});
test('a pending account with no onboarding timestamps is ineligible for purge',async t=>{
 const f=await listener04b(t),s=f.identity.snapshot()!,r=s.accounts.find(a=>a.id===f.person) as RegisteredAccount;
 const live:PurgeLiveness={now:f.now()+30*day,busy:()=>false,revokedInMemory:()=>false,owned:()=>false};
 assert.equal(purgeReason({...s,activity:[]},r,live),null);
});
test('a person with an active credential and long-expired invitations survives restarts and still signs in',async t=>{
 const f=await listener04b(t),id=f.person,e=await joinsAndSignsIn(f,id);
 const later=f.now()+30*24*60*60_000,s=structuredClone(f.identity.snapshot()!),r=s.accounts.find(a=>a.id===id) as RegisteredAccount;
 assert.ok(r.remote.credentials.some(c=>c.state==='active'));assert.ok(r.remote.invitations.every(i=>i.state!=='prepared'||i.expiresAt<=later),'no live invite');
 const live:PurgeLiveness={now:later,busy:()=>false,revokedInMemory:()=>false,owned:()=>false};
 assert.equal(purgeReason({...s,activity:[]},r,live),null,'active person without evidence of recency');
 const stuck=structuredClone(r);(stuck as {lifecycle:string}).lifecycle='pending-confirmation';
 assert.equal(purgeReason({...s,activity:[]},stuck,live),null,'even a pending-confirmation row with an active credential');
 f.advance(30*24*60*60_000);
 const {lines}=await quietLog(async()=>{await f.reopen();await f.reopen();});
 assert.ok(!lines.some(l=>/hidden-account-purge .*result=done/.test(l)),lines.join('\n'));
 assert.equal(row(f,id)!.lifecycle,'active');
 const again=await f.login(e.auth,{credentialId:e.pending.id,counter:9});assert.equal(again.finish.status,200,again.finish.text);
});
