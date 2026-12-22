// 04b-t2 (closes X 04b review L-2): the per-credential handle issued by /enroll/begin (D04b-4, PC7(a)) is random:
// 32 bytes, distinct across enrolments and accounts, and not stable for the same inputs (same account, same clock,
// fresh store, expired challenge, restart). Public behaviour only: /enroll/begin output and the store snapshot.
// Kills reviewer mutant R-H7 (a deterministic 32-byte generator keyed on the account and the attempt number).
import test from 'node:test';
import assert from 'node:assert/strict';
import {listener04b} from './ios04b.fixture.js';

type Fixture=Awaited<ReturnType<typeof listener04b>>;
const handleOf=async(f:Fixture,account?:Parameters<Fixture['beginEnroll']>[0])=>{const b=await f.beginEnroll(account);assert.equal(b.status,200,b.text);return b.value.data.userHandle as string;};
const canonical32=(h:string)=>{assert.equal(typeof h,'string');assert.match(h,/^[A-Za-z0-9_-]{43}$/);const raw=Buffer.from(h,'base64url');assert.equal(raw.length,32,'32-byte handle');assert.equal(raw.toString('base64url'),h,'canonical base64url');};

test('04b-t2 H1 L-2: ten sequential enrolments on one account all get distinct 32-byte handles and none is refused as busy',async t=>{
 const f=await listener04b(t),envelope=f.envelope().userHandle,seen:string[]=[];
 for(let n=0;n<10;n++){const e=await f.enroll();canonical32(e.begin.userHandle);seen.push(e.begin.userHandle);}
 assert.equal(new Set(seen).size,seen.length,'every enrolment gets a fresh handle');
 assert.ok(!seen.includes(envelope),'never the envelope handle');
 const stored=f.envelope().credentials.map(c=>c.userHandle);assert.deepEqual(stored,seen,'each credential stores the handle its begin issued');
});

test('04b-t2 H2 L-2: the same account gets a different handle after its earlier challenge expires and after a restart',async t=>{
 const f=await listener04b(t),first=await handleOf(f);canonical32(first);
 f.advance(120_001);
 const afterExpiry=await handleOf(f);canonical32(afterExpiry);
 assert.notEqual(afterExpiry,first,'an expired, unused challenge must not make the next handle repeat');
 f.advance(120_001);await f.reopen();
 const afterRestart=await handleOf(f);canonical32(afterRestart);
 assert.ok(![first,afterExpiry].includes(afterRestart),'a restart must not make the handle repeat');
});

test('04b-t2 H3 L-2: identical inputs on two independent stores (same account id, same clock) give different handles',async t=>{
 const a=await listener04b(t),b=await listener04b(t);assert.equal(a.now(),b.now(),'same fixed clock');
 const ha=await handleOf(a),hb=await handleOf(b);canonical32(ha);canonical32(hb);
 assert.notEqual(ha,hb,'the handle must not be derivable from the account and the clock');
});

test('04b-t2 H4 L-2: handles are distinct across accounts and across concurrent begins for one account',async t=>{
 const f=await listener04b(t),x=await f.provision('Synthetic X'),y=await f.provision('Synthetic Y');
 const hs=[await handleOf(f),await handleOf(f),await handleOf(f,x),await handleOf(f,x),await handleOf(f,y)];
 for(const h of hs)canonical32(h);
 assert.equal(new Set(hs).size,hs.length,'distinct across outstanding begins and accounts');
 const envelopes=[f.envelope().userHandle,f.envelope(x).userHandle,f.envelope(y).userHandle];
 for(const h of hs)assert.ok(!envelopes.includes(h),'never an envelope handle');
});
