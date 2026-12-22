// RB3 r5 Owner rulings 16/19: the legacy second-Owner account is gone and there is no data migration (every build starts
// fresh). A store that still carries the legacy row at index 1 is refused (unreadable) and left as it is; a fresh store loads.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {durableIdentityIO,type IdentityIO} from './identity.js';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const LEGACY=['owner','personal'].join('-');
type Row={id:string}&Record<string,unknown>;
/** A registered store; arm() makes the next load see a legacy row at index 1 (a pre-ruling-16 store). */
async function legacyStore(t:test.TestContext){
  let armed=false;
  const io:IdentityIO={read:async d=>{const bytes=await durableIdentityIO.read(d);if(!armed||bytes===null)return bytes;armed=false;const s=JSON.parse(bytes) as {accounts:Row[]};
    s.accounts.splice(1,0,{id:LEGACY,template:'Mac admin',displayName:'Legacy personal',lifecycle:'active',reason:null,hold:null,revision:1});
    const next=JSON.stringify(s);await durableIdentityIO.write(d,next);return next;},write:durableIdentityIO.write};
  const f=await registeredAdmissionFixture(t,undefined,{io}),person=f.client(f.accounts[0].id);await person.enroll();await person.login();
  return {f,person,arm:()=>{armed=true;},restart:()=>(f as unknown as {restart:()=>Promise<void>}).restart()};
}
test('ruling 19: a store carrying the legacy row is refused (unreadable) and not rewritten; no migration runs',async t=>{
  const {f,arm,restart}=await legacyStore(t);
  arm();await restart().catch(()=>{});
  assert.equal(f.identity.state,'unreadable');
  const disk=JSON.parse((await durableIdentityIO.read(path.join(f.root,'identity')))!) as {accounts:Row[]};
  assert.equal(disk.accounts[1]?.id,LEGACY,'the refused store keeps its bytes');
  assert.equal((disk as unknown as {activity:{target:string}[]}).activity.some(a=>a.target===LEGACY),false,'no removal record is written');
});
test('ruling 19: a fresh store loads unchanged and its registered phone still signs in',async t=>{
  const {f,person,restart}=await legacyStore(t);
  const plain=structuredClone(f.identity.snapshot()!.accounts);await restart();
  assert.deepEqual(f.identity.snapshot()!.accounts,plain,'a fresh store loads with the same accounts');
  assert.equal(f.identity.snapshot()!.activity.some(a=>(a.target as string)===LEGACY),false);
  await person.login();const r=await person.request('GET','/context');assert.equal(r.status,200,r.text);
});
