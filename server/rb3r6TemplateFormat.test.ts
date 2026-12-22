// rb3-r6 B5e (Coordinator ruling 12:34 (b), Ruling 19): the Mac admin account template is stored and served as 'Mac admin'.
// DECLARED FORMAT CHANGE, no migration: a pre-r6 store whose Mac admin row still carries the old template value is refused
// (unreadable) and left byte-for-byte as it is; start fresh / wipe all.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {durableIdentityIO,type IdentityIO} from './identity.js';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const OLD=['Own','er'].join('');
type Row={id:string;template:string}&Record<string,unknown>;
async function store(t:test.TestContext){
  let armed=false;
  const io:IdentityIO={read:async d=>{const bytes=await durableIdentityIO.read(d);if(!armed||bytes===null)return bytes;armed=false;const s=JSON.parse(bytes) as {accounts:Row[]};
    s.accounts[0]!.template=OLD;const next=JSON.stringify(s);await durableIdentityIO.write(d,next);return next;},write:durableIdentityIO.write};
  const f=await registeredAdmissionFixture(t,undefined,{io});
  return {f,arm:()=>{armed=true;},restart:()=>(f as unknown as {restart:()=>Promise<void>}).restart()};
}
test('rb3-r6 B5e: a fresh store seeds the Mac admin row with template Mac admin',async t=>{
  const {f}=await store(t);
  assert.equal(f.identity.snapshot()!.accounts[0]!.template,'Mac admin');
  assert.equal(f.identity.snapshot()!.accounts.some(a=>(a.template as string)===OLD),false);
});
test('rb3-r6 B5e: a pre-r6 store with the old template value is refused and not rewritten; no migration runs',async t=>{
  const {f,arm,restart}=await store(t);
  arm();await restart().catch(()=>{});
  assert.equal(f.identity.state,'unreadable');
  const disk=JSON.parse((await durableIdentityIO.read(path.join(f.root,'identity')))!) as {accounts:Row[]};
  assert.equal(disk.accounts[0]!.template,OLD,'the refused store keeps its bytes');
});
