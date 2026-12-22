import assert from 'node:assert/strict';
import test from 'node:test';
import type {IdentityStore} from './identity.js';
import {MANAGEMENT_POLICY} from '../shared/contracts/personalManagement.js';
import {createDeviceHandles} from './deviceHandle.js';
const H=createDeviceHandles(Buffer.alloc(32,7)).forSession('sess-test');
import {listOpenInvites, assertInviteCapacity, superInviteView, OPEN_INVITE_LIMIT, OPEN_WINDOW_MS, REVIEW_WINDOW_MS, LEGACY_OPEN_WINDOW_MS} from './openInvites.js';

const NOW=1_800_000_000_000;
type Inv=IdentityStore['accounts'][number] extends infer A?A extends {remote:infer R}?R extends {invitations:(infer I)[]}?I:never:never:never;
type Cred=Inv extends never?never:import('./identityRemoteStore.js').RemoteCredential;
const inv=(id:string,o:Partial<Inv>={}):Inv=>({id,secretHash:'SECRET-HASH-'+id,codeHash:'CODE-HASH-'+id,state:'prepared',expiresAt:NOW+60_000,epoch:1,accountRevision:3,generation:2,policy:'candidate-v1',claimedAt:null,browserDigest:null,...o} as Inv);
const cred=(id:string,invitationId:string,o:Partial<Cred>={}):Cred=>({id,publicKey:'pk',userHandle:'uh',counter:0,transports:[],backedUp:false,deviceType:'singleDevice',state:'pending',revision:1,browserDigest:'bd',readBack:'RB',invitationId,expiresAt:NOW+600_000,epoch:1,generation:2,...o} as Cred);
function store(people:{id:string;name:string;invitations:Inv[];credentials?:Cred[];revision?:number}[],owner:{invitations:Inv[]}={invitations:[]}):IdentityStore{
  return {schemaVersion:5,kind:'zeroos-identity',storeId:'s',epoch:1,revision:1,authRun:{generation:2,state:'open',openedAt:null,closedAt:null},recovery:null,activity:[],
    remote:{version:2,revision:1,blocked:false,userHandle:'o',credentials:[],invitations:owner.invitations},
    accounts:[{id:'studio',template:'Mac admin',displayName:'Admin',lifecycle:'active',reason:null,hold:null,revision:1},
      ...people.map(p=>({id:p.id,template:'User',displayName:p.name,lifecycle:'active',reason:null,hold:null,revision:p.revision??3,partitionId:'p-'+p.id,remote:{version:2,revision:1,blocked:false,userHandle:'u',credentials:p.credentials??[],invitations:p.invitations}}))],
  } as unknown as IdentityStore;
}

test('windows match the plan and the server policy: 5-min open, 15-min review, cap 32', ()=>{
  assert.equal(OPEN_WINDOW_MS,300_000);assert.equal(REVIEW_WINDOW_MS,900_000);assert.equal(OPEN_INVITE_LIMIT,32);
  assert.equal(OPEN_WINDOW_MS,MANAGEMENT_POLICY.claimMs);assert.equal(REVIEW_WINDOW_MS,MANAGEMENT_POLICY.reviewMs);
});

test('open phase: prepared, unexpired, current epoch/run/revision; seconds precision; no hashes or secrets', ()=>{
  const exp=NOW+123_456;
  const s=store([{id:'user-a',name:'Ann',invitations:[inv('i1',{expiresAt:exp}),inv('gone',{expiresAt:NOW}),inv('old-epoch',{epoch:0}),inv('old-run',{generation:1}),inv('old-rev',{accountRevision:2}),inv('revoked',{state:'revoked'})]}]);
  const v=listOpenInvites(s,NOW);
  assert.equal(v.serverNow,NOW);assert.equal(v.openWindowSeconds,300);assert.equal(v.reviewWindowSeconds,900);assert.equal(v.limit,32);
  assert.deepEqual(v.invites.map(i=>i.id),['i1']);
  const r=v.invites[0];
  assert.equal(r.phase,'open');assert.equal(r.targetId,'user-a');assert.equal(r.name,'Ann');assert.equal(r.kind,'person');
  assert.equal(r.expiresAt,exp);assert.equal(r.openBy,exp);assert.equal(r.reviewBy,null);assert.equal(r.createdAt,exp-OPEN_WINDOW_MS);
  assert.equal(r.secondsLeft,124,'ceil to whole seconds, never early');
  assert.equal(r.expiresAtIso,new Date(exp).toISOString());
  const json=JSON.stringify(v);assert.doesNotMatch(json,/HASH|secret|code"/i);
});

test('review phase: spent claimed invite with a live pending credential uses the 15-min review deadline', ()=>{
  const claimed=NOW-30_000,openBy=NOW-10_000;
  const s=store([{id:'user-b',name:'Bo',invitations:[inv('i2',{state:'spent',claimedAt:claimed,expiresAt:openBy,browserDigest:'bd'}),inv('i3',{state:'spent',claimedAt:claimed,expiresAt:openBy,browserDigest:'other'})],
    credentials:[cred('c2','i2',{expiresAt:NOW+800_000}),cred('c3','i3')]}]);
  const v=listOpenInvites(s,NOW);
  assert.deepEqual(v.invites.map(i=>[i.id,i.phase,i.credentialId]),[['i2','review','c2']],'browser digest mismatch is not reviewable');
  assert.equal(v.invites[0].reviewBy,NOW+800_000);assert.equal(v.invites[0].expiresAt,NOW+800_000);assert.equal(v.invites[0].secondsLeft,800);
});

test('expired review and approved credentials leave the list', ()=>{
  const s=store([{id:'user-c',name:'Cy',invitations:[inv('i4',{state:'spent',claimedAt:NOW-1,expiresAt:NOW+5,browserDigest:'bd'}),inv('i5',{state:'spent',claimedAt:NOW-1,expiresAt:NOW+5,browserDigest:'bd'})],
    credentials:[cred('c4','i4',{expiresAt:NOW}),cred('c5','i5',{state:'active'})]}]);
  assert.equal(listOpenInvites(s,NOW).invites.length,0);
});

test('cap: the list is bounded at 32 (soonest first) and capacity refuses a 33rd open invite host-wide', ()=>{
  const people=Array.from({length:3},(_,p)=>({id:'user-'+p,name:'P'+p,invitations:Array.from({length:12},(_,i)=>inv(`p${p}-${i}`,{expiresAt:NOW+1000*(p*12+i+1)}))}));
  const v=listOpenInvites(store(people),NOW);
  assert.equal(v.count,36);assert.equal(v.invites.length,32);assert.equal(v.truncated,true);
  assert.equal(v.invites[0].id,'p0-0');assert.equal(v.invites[31].id,'p2-7');
  assert.throws(()=>assertInviteCapacity(store(people),NOW),/32/);
  const ok=people.map(p=>({...p,invitations:p.invitations.slice(0,10)})).slice(0,3);ok[2].invitations=ok[2].invitations.slice(0,1);
  assert.doesNotThrow(()=>assertInviteCapacity(store(ok),NOW),'21 open invites leaves room');
  const full=people.map(p=>({...p,invitations:p.invitations.slice(0,11)}));full[2].invitations=full[2].invitations.slice(0,10);
  assert.equal(listOpenInvites(store(full),NOW).count,32);assert.throws(()=>assertInviteCapacity(store(full),NOW),/32/);
});

