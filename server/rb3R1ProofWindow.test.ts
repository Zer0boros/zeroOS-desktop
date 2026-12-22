// rb3-r1 (AppArchitect's calls 14:21 CET, R1): on a phone route, a proof signed by the LIVE session's own key but refused
// (clock skew over 30 s, a reused nonce, a claimed digest of another body) answers 401 ZEROOS-IDENTITY-005 with a Date
// header and ends nothing: the next corrected request on the same session works. A signature that does not verify
// (another URL or body signed, or a wrong key) keeps 001: the two cannot be told apart. Only a session that is truly over (revoked, ended, timed out, revision changed) keeps 401 ZEROOS-IDENTITY-001.
// Unsigned requests on a live cookie keep 001 (Ruling R-1, rb3R1LiveProof.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,sign} from 'node:crypto';
import {browserProofMessage,IDENTITY_PROOF_CLOCK_COPY,IDENTITY_PROOF_REFUSED_CODE,IDENTITY_PROOF_WINDOW_MS} from '../shared/contracts/identityProof.js';
import {privateListenerFixture as setup} from './privateListener.fixture.js';
type F=Awaited<ReturnType<typeof setup>>;
const SIGN_IN={ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'Sign in again.'}};
const CLOCK={ok:false,code:'ZEROOS-IDENTITY-005',error:{message:IDENTITY_PROOF_CLOCK_COPY}};
const PROOF={ok:false,code:'ZEROOS-IDENTITY-005',error:{message:'Personal request unavailable.'}};
const digest=(raw:string)=>createHash('sha256').update(raw).digest('hex');
/** A proof signed with the fixture phone's own browser key, with any part overridden. */
const proofWith=(f:F,method:string,target:string,raw:string,o:{at?:number;nonce?:string;body?:string;signedTarget?:string;signedBody?:string}={})=>{
 const p={sessionId:f.getSessionId(),at:o.at??Date.now(),nonce:o.nonce??randomBytes(16).toString('base64url'),body:o.body??digest(raw)};
 const signedP={...p,body:o.signedBody??p.body};
 const signature=sign('sha256',Buffer.from(browserProofMessage(signedP,{method,url:f.authority.origin+(o.signedTarget??target),contentType:method==='GET'?'':'application/json',filename:''})),{key:f.keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 return Buffer.from(JSON.stringify({...p,signature})).toString('base64url');
};
/** The -005 shape: status, code, copy and an explicit Date header near the server's now. */
const refusedOnLiveSession=(r:{status:number;value:unknown;headers:Record<string,string>},expected:unknown,label:string)=>{
 assert.equal(r.status,401,label);assert.deepEqual(r.value,expected,label);
 const date=r.headers['Date'];assert.equal(typeof date,'string',`${label}: Date header`);
 const at=Date.parse(date);assert.ok(Number.isFinite(at)&&Math.abs(at-Date.now())<5_000,`${label}: Date is the server clock (${date})`);
};
const stillLive=async(f:F,label:string)=>{const r=await f.request('GET','/context',{},{},true);assert.equal(r.status,200,`${label}: corrected request on the same session works (no teardown)`);};

test('R1 contract: the -005 code and copy are the approved values',()=>{
 assert.equal(IDENTITY_PROOF_REFUSED_CODE,'ZEROOS-IDENTITY-005');
 assert.equal(IDENTITY_PROOF_CLOCK_COPY,"This iPhone's clock looks wrong. Check Date & Time settings, then try again.");
 assert.equal(IDENTITY_PROOF_WINDOW_MS,30_000);
});

test('R1 skew: a signed proof more than 30 s off the server clock is 401 -005 + Date with the clock copy; the session survives',async t=>{
 const f=await setup(t);await f.enroll();
 for(const [label,offset] of [['behind',-(IDENTITY_PROOF_WINDOW_MS+1_000)],['ahead',IDENTITY_PROOF_WINDOW_MS+1_000]] as const){
  refusedOnLiveSession(await f.request('GET','/context',{},{'x-zeroos-proof':proofWith(f,'GET','/context','',{at:Date.now()+offset})}),CLOCK,`GET ${label}`);
  const body={name:'skew',expectedRevision:0},raw=JSON.stringify(body);
  refusedOnLiveSession(await f.request('POST','/projects/create',body,{'x-zeroos-proof':proofWith(f,'POST','/projects/create',raw,{at:Date.now()+offset})}),CLOCK,`POST ${label}`);
  await stillLive(f,label);
 }
});

test('R1 nonce replay: the same signed proof sent twice is 401 -005 + Date the second time; the session survives',async t=>{
 const f=await setup(t);await f.enroll();
 const once=proofWith(f,'GET','/context','');
 assert.equal((await f.request('GET','/context',{},{'x-zeroos-proof':once})).status,200,'first use');
 refusedOnLiveSession(await f.request('GET','/context',{},{'x-zeroos-proof':once}),PROOF,'replay');
 await stillLive(f,'replay');
});

test('R1 mis-signed URL: a signature over another target cannot be told from a wrong browser key, so it keeps 001; nothing is ended server-side',async t=>{
 const f=await setup(t);await f.enroll();
 // A signature that does not verify for this request is indistinguishable from a replaced browser key or a stale tab, which
 // the browser can never recover from (personalResumePage.test.ts expects "Sign in again"); see handoff/rb3-r1/REPORT.md.
 const r=await f.request('GET','/context',{},{'x-zeroos-proof':proofWith(f,'GET','/context','',{signedTarget:'/projects'})});assert.equal(r.status,401);assert.deepEqual(r.value,SIGN_IN);
 const body={name:'url',expectedRevision:0},raw=JSON.stringify(body);
 const p=await f.request('POST','/projects/create',body,{'x-zeroos-proof':proofWith(f,'POST','/projects/create',raw,{signedTarget:'/projects/rename'})});assert.equal(p.status,401);assert.deepEqual(p.value,SIGN_IN);
 await stillLive(f,'url');
});

test('R1 mis-signed body: a claimed digest of another body (validly signed) is 401 -005 + Date and the session survives; a signature over another body keeps 001',async t=>{
 const f=await setup(t);await f.enroll();
 const body={name:'body',expectedRevision:0},raw=JSON.stringify(body),other=JSON.stringify({name:'other',expectedRevision:0});
 refusedOnLiveSession(await f.request('POST','/projects/create',body,{'x-zeroos-proof':proofWith(f,'POST','/projects/create',raw,{body:digest(other)})}),PROOF,'digest of another body');
 await stillLive(f,'body digest');
 const sig=await f.request('POST','/projects/create',body,{'x-zeroos-proof':proofWith(f,'POST','/projects/create',raw,{signedBody:digest(other)})});assert.equal(sig.status,401);assert.deepEqual(sig.value,SIGN_IN,'signature over another body');
 await stillLive(f,'body signature');
 const good=await f.request('POST','/projects/create',body,{},true);assert.notEqual(good.status,401,good.text);assert.notEqual(good.status,403,good.text);
});

test('R1 wrong browser key: a proof signed by another key keeps 001, even inside the window',async t=>{
 const f=await setup(t);await f.enroll();
 const {generateKeyPairSync}=await import('node:crypto');const other=generateKeyPairSync('ec',{namedCurve:'P-256'});
 const p={sessionId:f.getSessionId(),at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:digest('')};
 const signature=sign('sha256',Buffer.from(browserProofMessage(p,{method:'GET',url:f.authority.origin+'/context',contentType:'',filename:''})),{key:other.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 const r=await f.request('GET','/context',{},{'x-zeroos-proof':Buffer.from(JSON.stringify({...p,signature})).toString('base64url')});assert.equal(r.status,401);assert.deepEqual(r.value,SIGN_IN);
});

test('R1 keeps 001: a revoked credential is 401 ZEROOS-IDENTITY-001, even with a skewed or replayed proof',async t=>{
 const f=await setup(t);await f.enroll();
 const used=proofWith(f,'GET','/context','');assert.equal((await f.request('GET','/context',{},{'x-zeroos-proof':used})).status,200);
 await f.identity.revokeRemoteCredential(f.admin,f.remote().credentials[0].id,undefined,f.principal);
 const r=await f.request('GET','/context',{},{},true);assert.equal(r.status,401,'revoked');assert.deepEqual(r.value,SIGN_IN);
 const skew=await f.request('GET','/context',{},{'x-zeroos-proof':proofWith(f,'GET','/context','',{at:Date.now()-60_000})});assert.equal(skew.status,401);assert.deepEqual(skew.value,SIGN_IN,'skew on a revoked session');
 const replay=await f.request('GET','/context',{},{'x-zeroos-proof':used});assert.equal(replay.status,401);assert.deepEqual(replay.value,SIGN_IN,'replay on a revoked session');
});

test('R1 keeps 001: an account revision change ends the session: 401 ZEROOS-IDENTITY-001, even with a skewed proof',async t=>{
 const f=await setup(t);await f.enroll();await stillLive(f,'before');
 // The same store change every role change (set-super / set-power / set-invite) makes: the person's account revision moves
 // (identity.ts hostSetRole row.revision++), which live() compares against the session's accountRevision.
 const mutate=(f.identity as unknown as {mutate(fn:(current:{revision:number;accounts:{id:string;revision:number}[]})=>unknown):Promise<void>}).mutate.bind(f.identity);
 await mutate(current=>{const next=structuredClone(current);next.accounts.find(a=>a.id===f.principal)!.revision++;next.revision++;return next;});
 const r=await f.request('GET','/context',{},{},true);assert.equal(r.status,401,'revision changed');assert.deepEqual(r.value,SIGN_IN);
 const skew=await f.request('GET','/context',{},{'x-zeroos-proof':proofWith(f,'GET','/context','',{at:Date.now()+60_000})});assert.equal(skew.status,401);assert.deepEqual(skew.value,SIGN_IN,'skew after a revision change');
});
