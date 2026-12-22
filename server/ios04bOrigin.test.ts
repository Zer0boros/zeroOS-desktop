// W62-r02 tests for 04b PC1, decisions D04b-1..3 (PROJECT-LEDGER.md "Step 04b decisions"): the clientDataJSON origin must equal,
// exactly and without normalisation, either the configured web origin or https://<rpId>; :443, trailing slash and case variants are
// refused (D04b-1); the extra origin applies to clientDataJSON only, HTTP Origin/Host guard checks are unchanged (D04b-2, PC4); a
// profile already on 443 collapses to one origin (D04b-3). All bodies are final; todo: pending 04b (W62).
// Plan: compat/z-04b-r02/TEST-PLAN-04b.md section A. Fixtures: server/fixtures/ios04b/{origins,clientdata}.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import {authenticatorFixture} from './webauthn.fixture.js';
import * as webauthn from './webauthn.js';
import {PRIVATE_COOKIE} from './privateRequestGuard.js';
import {origins,clientData,enrollBegin,GENERIC,LEGACY,keysOf,pick,listener04b,newBrowserKey,type ClientDataVariant,type Profile} from './ios04b.fixture.js';

const NATIVE=origins.legacyAuthority.nativeOrigin,WEB=origins.legacyAuthority.webOrigin;
const variants=clientData.variants,ofType=(type:string)=>variants.filter(v=>v.type===type||v.id.startsWith(type==='webauthn.create'?'REG-':'AUTH-'));
const reg=(ids:string[])=>ids.map(id=>pick(variants,'REG-'+id)),auth=(ids:string[])=>ids.map(id=>pick(variants,'AUTH-'+id));
const NONSTRING=['O-MISSING','O-JSON-NULL','O-NUMBER','O-ARRAY'],CROSS=['NATIVE-CROSSORIGIN-TRUE','NATIVE-TOPORIGIN','NATIVE-TOPORIGIN-WEB'],CHECKS=['NATIVE-WRONG-CHALLENGE','NATIVE-WRONG-TYPE'];
const stringRefusals=(prefix:string)=>variants.filter(v=>v.id.startsWith(prefix+'O-')&&v.expect04b==='refuse'&&!NONSTRING.includes(v.id.slice(prefix.length)));
{const groups=[['REG-O-WEB','REG-O-NATIVE','REG-NATIVE-NO-CROSSORIGIN','AUTH-O-WEB','AUTH-O-NATIVE','AUTH-NATIVE-NO-CROSSORIGIN'],stringRefusals('REG-').map(v=>v.id),stringRefusals('AUTH-').map(v=>v.id),...['REG-','AUTH-'].map(p=>[...NONSTRING,...CROSS,...CHECKS].map(s=>p+s))].flat();
 assert.deepEqual([...groups].sort(),variants.map(v=>v.id).sort(),'every clientdata variant is exercised exactly once');}
assert.deepEqual(stringRefusals('REG-').map(v=>v.id.slice(4)),origins.cases.filter(c=>c.expect04b==='refuse').map(c=>c.id),'string refusals match origins.json');
void ofType;

/** Reproduces a fixture variant against a live challenge: same decoded clientData except the challenge, which is the live one
 *  unless the fixture used otherChallenge. Asserts the produced clientDataJSON decodes to that object. */
function extraFor(v:ClientDataVariant,live:string){
 const challenge=v.decoded.challenge===clientData.challenge?live:clientData.otherChallenge,want={...v.decoded,challenge};
 const extra:Record<string,unknown>={...v.decoded,challenge,origin:'origin' in v.decoded?v.decoded.origin:undefined,crossOrigin:'crossOrigin' in v.decoded?v.decoded.crossOrigin:undefined};
 return {extra,check:(clientDataJSON:string)=>assert.deepEqual(JSON.parse(Buffer.from(clientDataJSON,'base64url').toString('utf8')),want,`${v.id} reproduced`)};
}
type F=Awaited<ReturnType<typeof listener04b>>;
async function finishEnroll(f:F,v:ClientDataVariant){
 const b=await f.beginEnroll();assert.equal(b.status,200,b.text);const a=authenticatorFixture(b.value.data.userHandle),{extra,check}=extraFor(v,b.value.data.challenge);
 const response=a.registration(b.value.data.challenge,extra);check(response.response.clientDataJSON);
 const before=f.envelope().credentials.length,r=await f.request('POST','/enroll/finish',{id:b.value.data.id,response});return {r,a,b,before};
}
async function expectEnroll(f:F,v:ClientDataVariant){
 const {r,a,b,before}=await finishEnroll(f,v);
 if(v.expect04b==='accept'){assert.equal(r.status,200,`${v.id}: ${r.text}`);assert.deepEqual(keysOf(r.value.data),['expiresAt','id','readBack']);assert.equal(f.envelope().credentials.find(c=>c.id===a.id)?.state,'pending');return a;}
 assert.equal(r.status,403,`${v.id} refused`);assert.deepEqual(r.value,GENERIC,v.id);assert.equal(f.envelope().credentials.length,before,`${v.id}: no credential added`);
 const retry=await f.request('POST','/enroll/finish',{id:b.value.data.id,response:a.registration(b.value.data.challenge)});assert.equal(retry.status,403,`${v.id}: challenge not reusable after a refusal`);
 return a;
}
let counter=1;
async function expectLogin(f:F,a:ReturnType<typeof authenticatorFixture>,v:ClientDataVariant){
 const b=await f.request('POST','/login/begin',{browserKey:newBrowserKey(),credentialId:a.id});assert.equal(b.status,200,b.text);
 const {extra,check}=extraFor(v,b.value.data.challenge),response=a.authentication(b.value.data.challenge,extra,5,++counter);check(response.response.clientDataJSON);
 const r=await f.request('POST','/login/finish',{id:b.value.data.id,response});
 if(v.expect04b==='accept'){assert.equal(r.status,200,`${v.id}: ${r.text}`);assert.deepEqual(keysOf(r.value.data),['expiresAt','sessionId']);assert.ok(r.headers['Set-Cookie'].startsWith(PRIVATE_COOKIE+'='),v.id);return;}
 assert.equal(r.status,403,`${v.id} refused`);assert.deepEqual(r.value,GENERIC,v.id);assert.equal(r.headers['Set-Cookie'],undefined,`${v.id}: no cookie`);
}
const approvedWeb=async(f:F)=>(await f.enrolled()).auth;

test('W62 A1 PC1: /enroll/finish still accepts the configured web origin (regression guard)',async t=>{
 const f=await listener04b(t);await expectEnroll(f,pick(variants,'REG-O-WEB'));
});
test('W62 A2 PC1: /enroll/finish accepts the portless native origin https://<rpId>, with or without crossOrigin:false',async t=>{
 const f=await listener04b(t);for(const v of reg(['O-NATIVE','NATIVE-NO-CROSSORIGIN']))await expectEnroll(f,v);
});
test('W62 A3 PC1: /login/finish accepts the portless native origin for an approved credential',async t=>{
 const f=await listener04b(t),a=await approvedWeb(f);for(const v of auth(['O-NATIVE','NATIVE-NO-CROSSORIGIN']))await expectLogin(f,a,v);
});
test('W62 A4 PC1: /login/finish still accepts the configured web origin (regression guard)',async t=>{
 const f=await listener04b(t),a=await approvedWeb(f);await expectLogin(f,a,pick(variants,'AUTH-O-WEB'));
});
test('W62 A5 D04b-1: every other origin string (:443, slash, case, port, scheme, host variants) is refused at /enroll/finish',async t=>{
 const f=await listener04b(t);for(const v of stringRefusals('REG-'))await expectEnroll(f,v);
});
test('W62 A6 D04b-1: every other origin string is refused at /login/finish with the generic 403 and no cookie',async t=>{
 const f=await listener04b(t),a=await approvedWeb(f);for(const v of stringRefusals('AUTH-'))await expectLogin(f,a,v);
});
test('W62 A7 PC1: a missing, null, numeric or array clientData origin is refused (create and get)',async t=>{
 const f=await listener04b(t),a=await approvedWeb(f);for(const v of reg(NONSTRING))await expectEnroll(f,v);for(const v of auth(NONSTRING))await expectLogin(f,a,v);
});
test('W62 A8 PC1: the native origin with crossOrigin:true or any topOrigin is refused (create and get)',async t=>{
 const f=await listener04b(t),a=await approvedWeb(f);for(const v of reg(CROSS))await expectEnroll(f,v);for(const v of auth(CROSS))await expectLogin(f,a,v);
});
test('W62 A9 PC1: the native origin does not relax the challenge or type checks',async t=>{
 const f=await listener04b(t),a=await approvedWeb(f);for(const v of reg(CHECKS))await expectEnroll(f,v);for(const v of auth(CHECKS))await expectLogin(f,a,v);
});
test('W62 A10 PC1: a credential enrolled via one accepted origin signs in via the other',async t=>{
 const f=await listener04b(t),viaNative=(await f.enrolled(undefined,NATIVE)).auth,viaWeb=(await f.enrolled(undefined,WEB)).auth;
 await expectLogin(f,viaNative,pick(variants,'AUTH-O-WEB'));await expectLogin(f,viaWeb,pick(variants,'AUTH-O-NATIVE'));
});
// Verifier-level, because stored-profile authorities are wired only from dc29146 on (webauthn.ts takes expected {origin,rpId} as 4th
// argument there; 8b2e52b ignores it). The 04b build must keep this call shape or update these two tests.
type Verify=(...a:unknown[])=>Promise<unknown>;
const verifyReg=webauthn.verifyPersonalRegistration as unknown as Verify,verifyAuth=webauthn.verifyPersonalAuthentication as unknown as Verify;
async function profileSweep(p:Profile){
 const expected={origin:p.webOrigin,rpId:p.rpId},a=authenticatorFixture(),key={id:a.id,publicKey:Buffer.from(a.publicCOSE).toString('base64url'),userHandle:a.userHandle,counter:0,transports:[],backedUp:false,deviceType:'singleDevice'};
 for(const origin of p.acceptedSet04b){
  await verifyReg(a.registration(clientData.challenge,{origin},0x45,p.rpId),clientData.challenge,a.userHandle,expected);
  await verifyAuth(a.authentication(clientData.challenge,{origin},5,1,p.rpId),clientData.challenge,key,expected);
 }
 for(const origin of p.refuseExamples){
  await assert.rejects(verifyReg(a.registration(clientData.challenge,{origin},0x45,p.rpId),clientData.challenge,a.userHandle,expected),Error,`${p.id} create ${origin}`);
  await assert.rejects(verifyAuth(a.authentication(clientData.challenge,{origin},5,1,p.rpId),clientData.challenge,key,expected),Error,`${p.id} get ${origin}`);
 }
}
test('W62 A11 D04b-1: a stored profile with a port accepts exactly its web origin and https://<its rpId>',async()=>{
 const p=pick(origins.storedProfileAuthorities,'P-PORTED');assert.deepEqual(p.acceptedSet04b,[p.webOrigin,`https://${p.rpId}`]);await profileSweep(p);
});
test('W62 A12 D04b-3: a stored profile already on 443 accepts its single origin only (no :443, no :8443)',async()=>{
 const p=pick(origins.storedProfileAuthorities,'P-PORTLESS');assert.deepEqual(p.acceptedSet04b,[p.webOrigin]);assert.equal(p.webOrigin,`https://${p.rpId}`);await profileSweep(p);
});
test('W62 A13 D04b-2: an HTTP Origin header of https://<rpId> is still refused by the request guard on every auth POST',async t=>{
 const f=await listener04b(t),header={origin:origins.httpOriginHeader.postWithNativeOriginHeader.origin},invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,f.person);
 for(const [target,body] of [['/enroll/begin',{invitation:invite.secret,browserKey:newBrowserKey()}],['/login/begin',{browserKey:newBrowserKey()}]] as const){
  const r=await f.request('POST',target,body,header);assert.equal(r.status,enrollBegin.refusal.status,target);assert.deepEqual(r.value,GENERIC,target);
 }
 const ok=await f.request('POST','/enroll/begin',{invitation:invite.secret,browserKey:newBrowserKey()});assert.equal(ok.status,200,'control: the same invitation still works with the normal Origin header');
});
test('W62 A14 PC1: /enroll/begin and /login/begin keep advertising rpId and the configured web origin (regression guard)',async t=>{
 const f=await listener04b(t),b=await f.beginEnroll(),l=await f.request('POST','/login/begin',{browserKey:newBrowserKey()});
 for(const r of [b,l]){assert.equal(r.status,200,r.text);assert.equal(r.value.data.rpId,LEGACY.rpId);assert.equal(r.value.data.origin,LEGACY.origin);}
});
test('W62 A15 PC1: forwarding headers cannot add an accepted origin',async t=>{
 const f=await listener04b(t),foreign=pick(variants,'REG-O-FOREIGN'),decoded=foreign.decoded.origin as string;
 for(const headers of [{'x-forwarded-host':'evil.example'},{'x-forwarded-proto':'https','x-forwarded-host':'evil.example'},{forwarded:'host=evil.example;proto=https'}] as Record<string,string>[]){
  const b=await f.beginEnroll();assert.equal(b.status,200,b.text);const a=authenticatorFixture(b.value.data.userHandle),before=f.envelope().credentials.length;
  const r=await f.request('POST','/enroll/finish',{id:b.value.data.id,response:a.registration(b.value.data.challenge,{origin:decoded})},headers);
  assert.equal(r.status,403,JSON.stringify(headers));assert.deepEqual(r.value,GENERIC);assert.equal(f.envelope().credentials.length,before);
 }
});
