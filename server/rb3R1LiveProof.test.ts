// RB3 r3 ruling R-1 (A 02:12; X REVIEW-builder-rb3-delta4.md option a): on a phone route, a request whose session cookie
// names a LIVE session but whose browser proof is missing, malformed or wrong answers 401 ZEROOS-IDENTITY-001. Without a
// live session an unsigned request keeps the opaque 403 (Next6 step02), and so do Host/Origin failures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {PRIVATE_COOKIE} from './privateRequestGuard.js';
import {privateListenerFixture as setup} from './privateListener.fixture.js';
const OPAQUE={ok:false,error:{message:'Personal request unavailable.'}},SIGN_IN={ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'Sign in again.'}};
test('R-1: live cookie + missing, malformed or wrong proof is 401 ZEROOS-IDENTITY-001; no live session or a Host failure stays the opaque 403',async t=>{
 const f=await setup(t);
 const none=await f.request('GET','/context');assert.equal(none.status,403,'no cookie, no proof');assert.deepEqual(none.value,OPAQUE);
 await f.enroll();
 for(const [label,extra] of [['missing',{}],['malformed',{'x-zeroos-proof':'invalid'}],['empty',{'x-zeroos-proof':''}]] as const){
  const r=await f.request('GET','/context',{},extra);assert.equal(r.status,401,label);assert.deepEqual(r.value,SIGN_IN,label);
  const p=await f.request('POST','/projects/create',{name:'r1',expectedRevision:0},extra);assert.equal(p.status,401,`${label} POST`);assert.deepEqual(p.value,SIGN_IN);
 }
 assert.equal((await f.request('GET','/context',{},{},true)).status,200,'the session is still live after the 401s (nothing ended)');
 const unknown=await f.request('GET','/context',{},{cookie:`${PRIVATE_COOKIE}=${'A'.repeat(43)}`});assert.equal(unknown.status,403,'unknown cookie, no proof');assert.deepEqual(unknown.value,OPAQUE);
 const odd=await f.request('GET','/context',{},{cookie:`${PRIVATE_COOKIE}=short`});assert.equal(odd.status,403,'malformed cookie, no proof');assert.deepEqual(odd.value,OPAQUE);
 const host=await f.request('GET','/context',{},{host:'other.invalid'});assert.equal(host.status,403,'Host failure with a live cookie');assert.deepEqual(host.value,OPAQUE);
 const origin=await f.request('GET','/context',{},{origin:'https://other.invalid'});assert.equal(origin.status,403,'Origin failure with a live cookie');
 assert.equal((await f.request('POST','/logout',{},{},true)).status,200);
 const after=await f.request('GET','/context');assert.equal(after.status,403,'signed-out cookie, no proof: no live session');assert.deepEqual(after.value,OPAQUE);
});
