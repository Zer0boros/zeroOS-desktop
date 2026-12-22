// RB3 phone, installed production: the one-time phone sign-in section on a U28-made (schema-2) Identity store, per
// REMOTE-SECTION-INIT-CONTRACT §3.4, §3.5, §4, §5 and §8. Temp directories only; real product reader/writer.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {MANAGEMENT_MARKER} from '../shared/contracts/personalManagement.js';
import {initializeIdentityStore,parseIdentityStore,serializeIdentityStore,durableIdentityIO,createIdentityRuntime} from './identity.js';
import {planRemoteSection,initializeRemoteSection,RemoteSectionRefusal,ACTIVITY_CAP} from './identityRemoteSection.js';
async function dir(t:test.TestContext,remotePreview=false){
 const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'remote-section-'));t.after(()=>fs.rm(top,{recursive:true,force:true}));
 const d=path.join(top,'identity');await initializeIdentityStore(d,remotePreview?{remotePreview:true}:{});return d;
}
const file=(d:string)=>path.join(d,'store.json');
const read=(d:string)=>fs.readFile(file(d),'utf8');
const temps=async(d:string)=>(await fs.readdir(d)).filter(n=>n.includes('.tmp-'));
// Rewrite the store with the product encoding (keeps mode 0600 and the single link).
async function edit(d:string,change:(s:Record<string,any>)=>void,{raw=false}={}){
 const s=JSON.parse(await read(d));change(s);const bytes=raw?JSON.stringify(s,null,2)+'\n':serializeIdentityStore(parseIdentityStore(JSON.stringify(s)));await fs.writeFile(file(d),bytes);return bytes;
}
const refusedUnchanged=async(d:string,pattern:RegExp)=>{
 const before=await read(d);
 await assert.rejects(planRemoteSection(d),(e:unknown)=>e instanceof RemoteSectionRefusal&&pattern.test((e as Error).message));
 await assert.rejects(initializeRemoteSection(d,before),(e:unknown)=>e instanceof RemoteSectionRefusal&&pattern.test((e as Error).message));
 assert.equal(await read(d),before,'refusal changed the store');assert.deepEqual(await temps(d),[]);
};

test('2→3 once: schemaVersion exactly 3, empty envelope, revision + 1, one activity entry; then a byte-identical no-op; the runtime opens ready',async t=>{
 const d=await dir(t),before=await read(d),old=parseIdentityStore(before),plan=await planRemoteSection(d);
 assert.equal(plan.state,'absent');assert.equal(plan.bytes,before);assert.equal(plan.revision,old.revision);
 const at=new Date('2026-10-31T20:00:00.000Z');
 const r=await initializeRemoteSection(d,before,{now:()=>at});assert.deepEqual(r,{changed:true,storeId:old.storeId,from:old.revision,to:old.revision+1});
 const bytes=await read(d),after=parseIdentityStore(bytes);
 assert.equal(JSON.parse(bytes).schemaVersion,3);assert.equal(after.revision,old.revision+1);assert.equal(after.epoch,old.epoch);assert.equal(after.storeId,old.storeId);assert.deepEqual(after.accounts,old.accounts);
 assert.deepEqual({...after.remote,userHandle:''},{version:1,revision:1,blocked:false,userHandle:'',credentials:[],invitations:[]});
 assert.equal(Buffer.from(after.remote!.userHandle,'base64url').length,32);
 assert.deepEqual(after.activity.slice(0,-1),old.activity);
 const entry=after.activity.at(-1)!;assert.deepEqual({...entry,id:''},{id:'',at:at.toISOString(),actor:'system',kind:'remote-access-changed',target:old.accounts[0].id,result:'confirmed'});
 assert.match(entry.id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
 assert.equal(bytes,serializeIdentityStore(after),'product encoding, parser key order');
 assert.deepEqual(Object.keys(JSON.parse(bytes)),Object.keys(JSON.parse(await read(await dir(t,true)))),'same top-level shape as a fresh remote store');
 assert.equal((await fs.stat(file(d))).mode&0o777,0o600);assert.deepEqual(await temps(d),[]);
 // Once: present is a no-op, bytes identical (also for 4 and 5 in the table: the same branch).
 assert.equal((await planRemoteSection(d)).state,'present');
 assert.deepEqual(await initializeRemoteSection(d,bytes),{changed:false,storeId:old.storeId,from:after.revision,to:after.revision});assert.equal(await read(d),bytes);
 // parseIdentityStore + the product runtime with Personal sign-in reach ready.
 const identity=createIdentityRuntime({directory:d,listenerAudience:'host-local',remotePreview:true,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}}});
 await identity.open();t.after(()=>identity.close({timeoutMs:100}));assert.equal(identity.state,'ready');
});

test('activity cap: a store with 200 entries stays at 200, the oldest drops, the newest is the section entry',async t=>{
 const d=await dir(t);
 const bytes=await edit(d,s=>{const first=s.activity[0];s.activity=Array.from({length:ACTIVITY_CAP},(_,i)=>({...first,id:randomUUID(),at:new Date(Date.UTC(2026,9,1,0,0,i)).toISOString()}));});
 const old=parseIdentityStore(bytes);assert.equal(old.activity.length,200);
 await initializeRemoteSection(d,bytes);const after=parseIdentityStore(await read(d));
 assert.equal(after.activity.length,200);assert.deepEqual(after.activity.slice(0,199),old.activity.slice(1));assert.equal(after.activity[199].kind,'remote-access-changed');
});

test('§4 table: everything but (2, no remote, one account) and (3/4/5 with remote) refuses, bytes unchanged',async t=>{
 // schemaVersion 2 with two accounts.
 let d=await dir(t);await edit(d,s=>{s.accounts.push({...s.accounts[0],id:'second-account',displayName:'Second'});},{raw:true});
 await refusedUnchanged(d,/unsupported shape|product parser/);
 // schemaVersion 3 without a remote envelope; schemaVersion 2 carrying one.
 d=await dir(t);await edit(d,s=>{s.schemaVersion=3;},{raw:true});await refusedUnchanged(d,/unsupported shape|product parser/);
 d=await dir(t,true);await edit(d,s=>{s.schemaVersion=2;},{raw:true});await refusedUnchanged(d,/unsupported shape|product parser/);
 // A version this build does not know.
 d=await dir(t);await edit(d,s=>{s.schemaVersion=9;},{raw:true});await refusedUnchanged(d,/unsupported shape|product parser/);
 // Not parseable.
 d=await dir(t);await fs.writeFile(file(d),'{');await refusedUnchanged(d,/product parser/);
});

test('§3.5 store state: open sign-in run, recovery, inactive admin, missing or foreign restore evidence refuse, bytes unchanged',async t=>{
 let d=await dir(t);await edit(d,s=>{s.authRun={generation:1,state:'open',openedAt:'2026-10-31T10:00:00.000Z',closedAt:null};});await refusedUnchanged(d,/authRun is not clean/);
 d=await dir(t);await edit(d,s=>{s.recovery={reason:'test',since:'2026-10-31T10:00:00.000Z',previousGeneration:0};});await refusedUnchanged(d,/in recovery/);
 d=await dir(t);await edit(d,s=>{s.accounts[0].lifecycle='blocked';},{raw:true});await refusedUnchanged(d,/not active|product parser/);
 d=await dir(t);await fs.rm(path.join(d,'restore-promotion.json'));await refusedUnchanged(d,/restore evidence \(restore-promotion\.json\) is missing/);
 d=await dir(t);const ev=JSON.parse(await fs.readFile(path.join(d,'restore-promotion.json'),'utf8'));ev.storeId=randomUUID();await fs.writeFile(path.join(d,'restore-promotion.json'),JSON.stringify(ev));
 await refusedUnchanged(d,/belongs to another store/);
});

test('§3.4 file checks: link, second link, mode, folder mode, owner, size, missing store refuse, bytes unchanged',async t=>{
 const empty=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'remote-none-'));t.after(()=>fs.rm(empty,{recursive:true,force:true}));
 await fs.chmod(empty,0o700);await assert.rejects(planRemoteSection(empty),/does not exist/);
 let d=await dir(t);await fs.chmod(file(d),0o644);await refusedUnchanged(d,/not a private regular file/);
 d=await dir(t);await fs.link(file(d),path.join(path.dirname(d),'second'));await refusedUnchanged(d,/not a private regular file/);
 d=await dir(t);const real=path.join(path.dirname(d),'real.json');await fs.rename(file(d),real);await fs.symlink(real,file(d));
 await assert.rejects(planRemoteSection(d),(e:unknown)=>e instanceof RemoteSectionRefusal&&/not a private regular file/.test((e as Error).message));
 d=await dir(t);await fs.chmod(d,0o755);await refusedUnchanged(d,/not a private folder/);await fs.chmod(d,0o700);
 d=await dir(t);await assert.rejects(planRemoteSection(d,{uid:process.getuid!()+1}),/not a private folder|not a private regular file/);
 d=await dir(t);const big=await read(d);await fs.writeFile(file(d),big.replace(/\n$/,'')+' '.repeat(8*1024*1024)+'\n');
 await assert.rejects(planRemoteSection(d),/larger than the Identity budget/);
});

test('refusals write nothing: changed bytes, frontier, compare-and-swap at the write; an enrolled present store is a no-op here (the step refuses it)',async t=>{
 const d=await dir(t),before=await read(d);
 await assert.rejects(initializeRemoteSection(d,before+' '),/changed since it was checked/);assert.equal(await read(d),before);
 await assert.rejects(initializeRemoteSection(d,before,{frontier:()=>{throw Error('zeroOS started meanwhile.');}}),(e:unknown)=>e instanceof RemoteSectionRefusal&&/started meanwhile/.test((e as Error).message));
 assert.equal(await read(d),before);
 // Another writer between the check and the rename: the durable compare-and-swap refuses; target untouched, no temp left.
 const racing={read:durableIdentityIO.read,write:async(directory:string,bytes:string,expected?:string|null)=>{await fs.writeFile(file(directory),before.replace('"revision": 1','"revision": 2'));return durableIdentityIO.write(directory,bytes,expected);}};
 await assert.rejects(initializeRemoteSection(d,before,{io:racing}),(e:unknown)=>e instanceof RemoteSectionRefusal);
 assert.equal(parseIdentityStore(await read(d)).remote,undefined);assert.deepEqual(await temps(d),[]);
 const e=await dir(t,true),bytes=await edit(e,s=>{s.remote.invitations=[];});assert.equal((await initializeRemoteSection(e,bytes)).changed,false);assert.equal(await read(e),bytes);
 // A present section planned from other bytes is not a silent no-op either.
 await assert.rejects(initializeRemoteSection(e,bytes+' '),(x:unknown)=>x instanceof RemoteSectionRefusal&&/changed since it was checked/.test((x as Error).message));assert.equal(await read(e),bytes);
});

// Identity7 adds invitation accounting; an already-present remote section is still inert here.
test('schema7 present section is a byte-identical no-op',async t=>{
 const d=await dir(t,true),before=await edit(d,s=>{s.schemaVersion=7;s.management=MANAGEMENT_MARKER;s.mobileInvitations=[];});
 assert.equal((await planRemoteSection(d)).state,'present');assert.equal((await initializeRemoteSection(d,before)).changed,false);assert.equal(await read(d),before);
});
