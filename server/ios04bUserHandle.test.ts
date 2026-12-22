// W62-r02 tests for 04b PC7(a), decision D04b-4 (PROJECT-LEDGER.md "Step 04b decisions"):
// a new random 32-byte user handle per credential, globally unique; old single-handle stores still load (the legacy handle
// stays mapped to the existing credentials); /login/begin returns no handle (discoverable, empty allowCredentials); the account
// is resolved from the assertion's userHandle plus the credential id. All bodies are final; todo: pending 04b (W62) until the build flips them.
// Plan: compat/z-04b-r02/TEST-PLAN-04b.md section B. Fixtures: server/fixtures/ios04b/{enroll-begin,login-begin,credentials-derived-status}.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import {authenticatorFixture} from './webauthn.fixture.js';
import {PRIVATE_COOKIE} from './privateRequestGuard.js';
import {credentials,enrollBegin,loginBegin,GENERIC,keysOf,listener04b,openStore,seedPerson,defaultRow,rebase,newBrowserKey,type Envelope,type StoreJson} from './ios04b.fixture.js';

const legacy=credentials.envelopes.legacy,pc7a=credentials.envelopes.pc7a;
const b64=(n:number,fill:number)=>Buffer.alloc(n,fill).toString('base64url');
const assertHandle=(h:unknown)=>{assert.equal(typeof h,'string');const raw=Buffer.from(h as string,'base64url');assert.equal(raw.length,32,'32 random bytes');assert.equal(raw.toString('base64url'),h,'canonical base64url');};
const refused=(r:{status:number;value:unknown;headers:Record<string,string>})=>{assert.equal(r.status,403);assert.deepEqual(r.value,GENERIC);assert.equal(r.headers['Set-Cookie'],undefined,'no cookie on refusal');};
const accepted=(r:{status:number;text:string;value:{data:Record<string,unknown>};headers:Record<string,string>})=>{assert.equal(r.status,200,r.text);assert.deepEqual(keysOf(r.value.data),['expiresAt','sessionId']);assert.ok(r.headers['Set-Cookie'].startsWith(PRIVATE_COOKIE+'='));};
/** Legacy envelope whose "active" row carries a real synthetic key under the shared legacy handle, so it can sign in. */
const signableLegacy=()=>{const auth=authenticatorFixture(legacy.userHandle),env=structuredClone(legacy),row=env.credentials.find(c=>c.id===credentials.expectedExcludeCredentialIds04b[0])!;row.id=auth.id;row.publicKey=Buffer.from(auth.publicCOSE).toString('base64url');return {auth,env};};

/** rb3-r5 ruling 16: put an envelope on the default registered person's row. */
const seedRow=(base:StoreJson,remote:Envelope):StoreJson=>({...base,accounts:base.accounts.map((a,i)=>i===1?{...a,remote}:a)});
test('W62 B1 PC7(a): /enroll/begin returns a fresh canonical 32-byte userHandle that is not the envelope handle',async t=>{
 const f=await listener04b(t),b=await f.beginEnroll();assert.equal(b.status,200,b.text);
 assertHandle(b.value.data.userHandle);assert.notEqual(b.value.data.userHandle,f.envelope().userHandle,'today: identity.ts 8b2e52b:735 returns the envelope handle');
 assert.deepEqual(keysOf(b.value.data),[...enrollBegin.responseKeys04bEmpty].sort(),'fresh account: no excludeCredentials key (D04b-6)');
});
test('W62 B2 PC7(a): two begins for the same account return different userHandles',async t=>{
 const f=await listener04b(t),a=await f.beginEnroll(),b=await f.beginEnroll();assert.equal(a.status,200,a.text);assert.equal(b.status,200,b.text);
 assertHandle(a.value.data.userHandle);assertHandle(b.value.data.userHandle);assert.notEqual(a.value.data.userHandle,b.value.data.userHandle);
});
test('W62 B3 PC7(a): begins for different accounts return different userHandles',async t=>{
 const f=await listener04b(t),other=await f.provision('Synthetic A'),a=await f.beginEnroll(),b=await f.beginEnroll(other);assert.equal(a.status,200,a.text);assert.equal(b.status,200,b.text);
 assert.notEqual(a.value.data.userHandle,b.value.data.userHandle);
 for(const h of [a.value.data.userHandle,b.value.data.userHandle])assert.ok(![f.envelope().userHandle,f.envelope(other).userHandle].includes(h),'never an envelope handle');
});
test('W62 B4 PC7(a): on a legacy store the new handle differs from the envelope handle and every stored credential handle',async t=>{
 const f=await listener04b(t,seedPerson(legacy)),b=await f.beginEnroll();assert.equal(b.status,200,b.text);
 const taken=new Set([f.envelope().userHandle,...f.envelope().credentials.map(c=>c.userHandle)]);assertHandle(b.value.data.userHandle);assert.equal(taken.has(b.value.data.userHandle),false);
});
test('W62 B5 PC7(a): /enroll/finish stores the credential with the handle its own begin issued, durably',async t=>{
 const f=await listener04b(t),e=await f.enroll(),row=()=>f.envelope().credentials.find(c=>c.id===e.auth.id)!;
 assert.equal(row().userHandle,e.begin.userHandle);assert.notEqual(row().userHandle,f.envelope().userHandle);assert.equal(row().state,'pending');
 await f.reopen();assert.equal(row().userHandle,e.begin.userHandle,'survives restart');
});
test('W62 B6 PC7(a): /login/finish resolves by credential id plus that credential\'s own userHandle; every other handle is refused',async t=>{
 const f=await listener04b(t),x=await f.enrolled(),y=await f.enrolled(),other=await f.provision('Synthetic A'),z=await f.enroll(other);
 assert.notEqual(x.begin.userHandle,y.begin.userHandle);
 let counter=1;
 refused((await f.login(x.auth,{userHandle:y.begin.userHandle,counter:++counter})).finish);           // OTHER-CREDENTIAL-HANDLE
 refused((await f.login(x.auth,{userHandle:f.envelope().userHandle,counter:++counter})).finish);      // ENVELOPE-HANDLE-FOR-PER-CREDENTIAL
 refused((await f.login(x.auth,{userHandle:z.begin.userHandle,counter:++counter})).finish);           // OTHER-ACCOUNT-HANDLE
 refused((await f.login(x.auth,{userHandle:b64(32,1),counter:++counter})).finish);                    // CONSTANT-0x01
 refused((await f.login(x.auth,{userHandle:null,counter:++counter})).finish);                         // MISSING
 accepted((await f.login(x.auth,{counter:++counter})).finish);                                        // OWN-HANDLE (discoverable)
 accepted((await f.login(y.auth,{credentialId:y.auth.id,counter:1})).finish);                        // OWN-HANDLE (with credentialId)
 assert.deepEqual(credentials.loginResolution04b.cases.map(c=>c.id).sort(),['CONSTANT-0x01','ENVELOPE-HANDLE-FOR-PER-CREDENTIAL','LEGACY-CREDENTIAL-LEGACY-HANDLE','MISSING','OTHER-ACCOUNT-HANDLE','OTHER-CREDENTIAL-HANDLE','OWN-HANDLE'],'every fixture case is exercised (legacy case in B9)');
});
test('W62 B7 PC7(a): re-enrolment never overwrites an existing credential; the new one is appended with its own handle',async t=>{
 const f=await listener04b(t),x=await f.enrolled(),before=structuredClone(f.envelope().credentials.find(c=>c.id===x.auth.id)),y=await f.enroll();
 assert.deepEqual(f.envelope().credentials.find(c=>c.id===x.auth.id),before,'existing record byte-identical');
 const added=f.envelope().credentials.find(c=>c.id===y.auth.id)!;assert.equal(added.state,'pending');assert.equal(added.userHandle,y.begin.userHandle);assert.notEqual(added.userHandle,before!.userHandle);
 assert.equal(f.envelope().credentials.length,2);
});
test('W62 B8 PC7(a): /enroll/finish with an already-registered credential id is refused and credentials are unchanged',async t=>{
 const f=await listener04b(t),x=await f.enrolled(),before=structuredClone(f.envelope().credentials),b=await f.beginEnroll();assert.equal(b.status,200,b.text);
 const r=await f.request('POST','/enroll/finish',{id:b.value.data.id,response:x.auth.registration(b.value.data.challenge)});
 assert.equal(r.status,403);assert.deepEqual(r.value,GENERIC);assert.deepEqual(f.envelope().credentials,before);
});
test('W62 B9 PC7(a): an old single-handle store loads unchanged, keeps loading after restart, and its credentials sign in with the legacy handle',async t=>{
 const {auth,env}=signableLegacy();let seeded!:Envelope;
 const f=await listener04b(t,s=>{const next=seedPerson(env)(s);seeded=structuredClone(defaultRow(next).remote!);return next;});
 assert.deepEqual(f.envelope(),seeded,'legacy envelope loads byte-for-byte');await f.reopen();assert.deepEqual(f.envelope().credentials,seeded.credentials,'and after restart');
 assert.ok(f.envelope().credentials.every(c=>c.userHandle===env.userHandle),'legacy handle stays mapped to the existing credentials');
 const ok=await f.login(auth,{credentialId:auth.id,counter:1});accepted(ok.finish);                                  // LEGACY-CREDENTIAL-LEGACY-HANDLE
 assert.equal('userHandle' in ok.begin.value.data,false,'login/begin returns no handle even for a legacy credential');
 refused((await f.login(auth,{userHandle:b64(32,1),counter:2})).finish);
 const n=await f.enroll();assert.notEqual(n.begin.userHandle,env.userHandle,'new credentials on a legacy store get their own handle');
});
test('W62 B10 PC7(a): a per-credential store loads and persists unchanged, and a mixed legacy/per-credential store loads',async t=>{
 for(const env of [pc7a,credentials.envelopes.mixed,credentials.envelopes.legacyHandleOnOneRow]){
  let seeded!:Envelope;const f=await listener04b(t,s=>{const next=seedPerson(env)(s);seeded=structuredClone(defaultRow(next).remote!);return next;});
  assert.deepEqual(f.envelope(),seeded);await f.reopen();assert.deepEqual(f.envelope().credentials,seeded.credentials);
 }
});
test('W62 B11 PC7(a): duplicate per-credential handles within one account refuse the store at load and nothing is rewritten',async t=>{
 const f=await listener04b(t),base=f.identity.snapshot()! as unknown as StoreJson,owner=defaultRow(base);
 assert.equal((await openStore(t,seedRow(base,rebase(legacy,base,owner.revision,false)),f.identityDir)).status,'ready','harness control: the legacy store loads today and after 04b');
 const control=await openStore(t,seedRow(base,rebase(pc7a,base,owner.revision,false)),f.identityDir);assert.equal(control.status,'ready','control: unique handles load');
 const bad=await openStore(t,seedRow(base,rebase(credentials.negativeEnvelopes.duplicateHandleWithinAccount.envelope,base,owner.revision,false)),f.identityDir);
 assert.notEqual(bad.status,'ready');assert.equal(bad.loaded,null);assert.equal(bad.unchanged,true,'refusal never resets or rewrites the store');
});
test('W62 B13 PC7(a): /login/begin returns no userHandle (discoverable and with credentialId) and at most an empty allowCredentials',async t=>{
 const f=await listener04b(t),x=await f.enrolled(),allowed=[[...loginBegin.responseKeys04b].sort(),[...loginBegin.responseKeys04bAlsoAllowed].sort()];
 for(const body of [{browserKey:newBrowserKey()},{browserKey:newBrowserKey(),credentialId:x.auth.id}]){
  const r=await f.request('POST','/login/begin',body);assert.equal(r.status,200,r.text);const d=r.value.data;
  assert.equal('userHandle' in d,false,`no handle for ${Object.keys(body).join('+')}`);assert.ok(allowed.some(k=>JSON.stringify(k)===JSON.stringify(keysOf(d))),JSON.stringify(keysOf(d)));
  if('allowCredentials' in d)assert.deepEqual(d.allowCredentials,[]);assert.equal('excludeCredentials' in d,false);
 }
});
