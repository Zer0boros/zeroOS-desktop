// rb3-r1 follow-up (BackendAuditor LOW notes on aeaf39d, lead 14:48 CET): the exact proof-window edges, a full nonce table,
// and the two live re-checks on the -005 path. A frozen Identity clock makes the edges exact; the server rule is
// Math.abs(proofClock - proof.at) > IDENTITY_PROOF_WINDOW_MS (identity.ts verifyBrowserRequest / remoteProofRefusal), so
// exactly 30 000 ms off is accepted and 30 001 ms off is 401 -005 with the clock copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,sign} from 'node:crypto';
import {browserProofMessage,IDENTITY_PROOF_CLOCK_COPY,IDENTITY_PROOF_WINDOW_MS} from '../shared/contracts/identityProof.js';
import {PERSONAL_SESSION_POLICY} from '../shared/contracts/personalSession.js';
import {privateListenerFixture as setup} from './privateListener.fixture.js';
type F=Awaited<ReturnType<typeof setup>>;
const SIGN_IN={ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'Sign in again.'}};
const CLOCK={ok:false,code:'ZEROOS-IDENTITY-005',error:{message:IDENTITY_PROOF_CLOCK_COPY}};
const PROOF={ok:false,code:'ZEROOS-IDENTITY-005',error:{message:'Personal request unavailable.'}};
const digest=(raw:string)=>createHash('sha256').update(raw).digest('hex');
const proofAt=(f:F,at:number,nonce=randomBytes(16).toString('base64url'))=>{
 const p={sessionId:f.getSessionId(),at,nonce,body:digest('')};
 const signature=sign('sha256',Buffer.from(browserProofMessage(p,{method:'GET',url:f.authority.origin+'/context',contentType:'',filename:''})),{key:f.keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 return Buffer.from(JSON.stringify({...p,signature})).toString('base64url');
};
const get=(f:F,proof:string)=>f.request('GET','/context',{},{'x-zeroos-proof':proof});
const frozen=async(t:test.TestContext)=>{const clock={now:Date.now()};const f=await setup(t,{now:()=>clock.now});await f.enroll();return {f,clock};};
const bump=async(f:F)=>{const mutate=(f.identity as unknown as {mutate(fn:(c:{revision:number;accounts:{id:string;revision:number}[]})=>unknown):Promise<void>}).mutate.bind(f.identity);
 await mutate(c=>{const n=structuredClone(c);n.accounts.find(a=>a.id===f.principal)!.revision++;n.revision++;return n;});};

test('R1 edge: exactly 30 000 ms off the proof clock is accepted, 30 001 ms off is 401 -005 (both directions)',async t=>{
 const {f,clock}=await frozen(t);const C=clock.now;assert.equal(IDENTITY_PROOF_WINDOW_MS,30_000);
 for(const sign of [-1,1]){
  assert.equal((await get(f,proofAt(f,C+sign*IDENTITY_PROOF_WINDOW_MS))).status,200,`exactly ${sign*30_000} ms`);
  const r=await get(f,proofAt(f,C+sign*(IDENTITY_PROOF_WINDOW_MS+1)));assert.equal(r.status,401,`${sign*30_001} ms`);assert.deepEqual(r.value,CLOCK);assert.equal(typeof r.headers['Date'],'string');
 }
 assert.equal((await get(f,proofAt(f,C))).status,200,'session survives');
});

test('R1 nonce table: 512 live nonces fill it, the 513th fresh proof is 401 -005; after 30 001 ms the table is pruned and an old proof cannot be replayed',async t=>{
 const {f,clock}=await frozen(t);const C=clock.now;const first=proofAt(f,C);
 assert.equal((await get(f,first)).status,200,'nonce 1');
 for(let i=2;i<=512;i++){const r=await get(f,proofAt(f,C));if(r.status!==200)assert.fail(`nonce ${i}: ${r.status} ${r.text}`);}
 const full=await get(f,proofAt(f,C));assert.equal(full.status,401,'513th');assert.deepEqual(full.value,PROOF,'table full is -005, not a sign-out');
 const replay=await get(f,first);assert.equal(replay.status,401);assert.deepEqual(replay.value,PROOF,'replay while full');
 clock.now=C+IDENTITY_PROOF_WINDOW_MS+1; // every stored expiry (at + 30 000) is now in the past
 assert.equal((await get(f,proofAt(f,clock.now))).status,200,'pruned: a fresh proof works again');
 const old=await get(f,first);assert.equal(old.status,401);assert.deepEqual(old.value,CLOCK,'a pruned nonce is outside the window, so it can never be replayed');
});

test('R1 live re-check (identity.ts remoteProofRefusal): a well-signed skewed proof for a session that is no longer live classifies as null (001)',async t=>{
 const {f,clock}=await frozen(t);const req={method:'GET',url:f.authority.origin+'/context',contentType:'',filename:''};
 const skewed=proofAt(f,clock.now-60_000);
 // The fixture keeps its cookie private: capture the session token the listener hands the classifier on one -005 request.
 const id=f.identity as unknown as {remoteProofRefusal:(token:string|undefined,encoded:string|undefined,request:typeof req)=>'clock'|'proof'|null};
 const original=id.remoteProofRefusal;let token:string|undefined;
 id.remoteProofRefusal=function(this:unknown,tk,enc,rq){token=tk;return original.call(this,tk,enc,rq);};
 try{const r=await get(f,skewed);assert.deepEqual(r.value,CLOCK);}finally{id.remoteProofRefusal=original;}
 assert.equal(typeof token,'string');
 assert.equal(f.identity.remoteProofRefusal(token,skewed,req),'clock','live session: clock');
 await bump(f);
 assert.equal(f.identity.remoteProofRefusal(token,skewed,req),null,'revision changed: not live, so no -005 reason');
});

test('R1 live re-check (privateListener.ts -005 branch): a session that goes idle-expired after its proof was classified gets 001, never -005',async t=>{
 // The readBody race, made deterministic: the session is live at the listener's admission gate and when the classifier runs,
 // then passes the phone session's idle limit (PERSONAL_SESSION_POLICY.idleMs) before the response is chosen. Only the re-check in the -005 branch can catch this.
 const {f,clock}=await frozen(t);
 const id=f.identity as unknown as {remoteProofRefusal:(...a:unknown[])=>'clock'|'proof'|null};
 const original=id.remoteProofRefusal;let classified:unknown='not called';
 id.remoteProofRefusal=function(this:unknown,...a:unknown[]){classified=original.apply(this,a);clock.now+=PERSONAL_SESSION_POLICY.idleMs;return classified as 'clock'|'proof'|null;};
 t.after(()=>{id.remoteProofRefusal=original;});
 const r=await get(f,proofAt(f,clock.now-60_000));
 assert.equal(classified,'clock','the classifier saw a live session');
 assert.equal(r.status,401);assert.deepEqual(r.value,SIGN_IN);assert.equal(r.headers['Date'],undefined,'no -005 Date header');
});
