/** Owner t519u (2026-10-30): block needs no authentication; everything else still goes through the Mac
 *  (one session unlock in the controller); approving a Super device is recognisable so the Mac asks again. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {randomBytes} from 'node:crypto';
import {HostEntry,isBlockEffect,isSuperGrantEffect} from './hostEntry.js';
import {HOST_USERS_ACCESS_ENDPOINT} from '../shared/contracts/hostUsersAccess.js';
const STORE='11111111-1111-4111-8111-111111111111';
function setup(){let now=1800000000000;const host=new HostEntry({storeId:()=>STORE,now:()=>now,epoch:()=>1,onLoss:()=>{}});const pipe=new PassThrough();host.attach(pipe);const key=randomBytes(32).toString('base64url');pipe.write(JSON.stringify({v:1,key})+'\n');return {host,headers:{'x-zeroos-host-key':key},tick:(n:number)=>{now+=n;}};}
const binding=(target:string)=>({operationId:'op_t519u',sessionId:'s_t519u',actor:'host-admin',context:'admin' as const,accountRevision:1,storeId:STORE,epoch:1,effect:{kind:'identity.remote' as const,target,details:'synthetic',fingerprint:'a'.repeat(64),ttlMs:60000}});
test('t519u: classifiers',()=>{
 assert.equal(isBlockEffect({kind:'identity.remote',target:'person_x: block'}),true);
 assert.equal(isBlockEffect({kind:'identity.remote',target:'person_x: block remote access'}),true);
 assert.equal(isBlockEffect({kind:'identity.remote',target:'person_x: unblock'}),false,'unblock is not a block');
 assert.equal(isBlockEffect({kind:'backup.restore',target:'x: block'}),false);
 assert.equal(isSuperGrantEffect({kind:'identity.remote',target:'person_x: grant super'}),true);
 assert.equal(isSuperGrantEffect({kind:'identity.remote',target:'person_x: approve'}),false);
 assert.equal(HOST_USERS_ACCESS_ENDPOINT,'/identity/users-access');
});
test('t519u: block is confirmed without any Mac prompt; it still dies when the lane ends',async()=>{
 const f=setup();try{const proof=await f.host.confirmEffect(binding('person_x: block'));assert.ok(proof?.valid());assert.equal(f.host.poll(f.headers),null,'no prompt is published for a block');f.host.close();assert.equal(proof!.valid(),false);}finally{f.host.close();}
});
test('t519u: unblock and approve still publish a Mac confirmation',async()=>{
 for(const target of ['person_x: unblock','person_x: approve']){const f=setup();try{const c=new AbortController(),p=f.host.confirmEffect(binding(target),c.signal);await new Promise(r=>setImmediate(r));const pending=f.host.poll(f.headers);assert.ok(pending,target+' must ask the Mac');assert.equal((pending as {target?:string}).target,target);c.abort();assert.equal(await p,null);}finally{f.host.close();}}
});
