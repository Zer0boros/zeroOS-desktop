// W62-r02 tests for 04b excludeCredentials on /enroll/begin, decisions D04b-5 and D04b-6 (PROJECT-LEDGER.md "Step 04b decisions"):
// live = active, or pending and still approvable (not expired or cancelled); revoked is never live; one shared helper decides it,
// pinned here only through public behaviour (begin output, approve outcome, remoteMetadata status). Entries are {type:"public-key",id};
// the key is omitted when empty, lists only the enrolling account's own live credentials, and is omitted for new-account invitations.
// All bodies are final; todo: pending 04b (W62). Plan: compat/z-04b-r02/TEST-PLAN-04b.md section C.
import test from 'node:test';
import assert from 'node:assert/strict';
import {credentials,enrollBegin,loginBegin,GENERIC,keysOf,label,listener04b,seedPerson,newBrowserKey,type CredentialExpectation} from './ios04b.fixture.js';

const legacy=credentials.envelopes.legacy,rows=credentials.expectations,expected=credentials.expectedExcludeCredentialIds04b;
const byLabel=(l:string)=>rows.find(r=>r.label===l)!,record=(e:CredentialExpectation)=>legacy.credentials.find(c=>c.id===e.id)!;
const divergent=rows.filter(r=>!r.statusLabel04bPinned);
const entries=(data:Record<string,unknown>)=>data.excludeCredentials as {type:string;id:string}[];
const ids=(data:Record<string,unknown>)=>{assert.ok(Array.isArray(data.excludeCredentials),'excludeCredentials present (live rows exist)');return entries(data).map(e=>e.id).sort();};
const exact=(data:Record<string,unknown>,want:string[])=>{assert.ok(Array.isArray(data.excludeCredentials),'excludeCredentials present');assert.deepEqual(entries(data),[...entries(data)].map(e=>({type:enrollBegin.excludeCredentialsEntry.type,id:e.id})),'entries are exactly {type:"public-key",id}');for(const e of entries(data))assert.deepEqual(keysOf(e),enrollBegin.excludeCredentialsEntry.keys);assert.deepEqual(ids(data),[...want].sort());assert.equal(new Set(ids(data)).size,want.length,'no duplicates');};
const begin=async(f:Awaited<ReturnType<typeof listener04b>>,account?:Parameters<typeof f.beginEnroll>[0])=>{const b=await f.beginEnroll(account);assert.equal(b.status,200,b.text);return b.value.data as Record<string,unknown>;};
assert.deepEqual(divergent.map(r=>r.label),['pending-cancelled-cred-epoch','pending-cancelled-cred-generation','pending-cancelled-inv-epoch','pending-cancelled-inv-acctrev','pending-legacy-inv-expired'],'fixture divergent rows');
assert.deepEqual(rows.filter(r=>r.live04b).map(r=>r.label),['active','active-old-expiry','pending-live']);

test('W62 C1 excludeCredentials: on a seeded store begin lists exactly the live ids as {type:"public-key",id}',async t=>{
 const f=await listener04b(t,seedPerson(legacy)),d=await begin(f);exact(d,expected);assert.deepEqual(keysOf(d),[...enrollBegin.responseKeys04bWithLive].sort());
});
test('W62 C2 excludeCredentials: expired pending credentials (boundary included) are not listed',async t=>{
 const f=await listener04b(t,seedPerson(legacy)),d=await begin(f);for(const l of ['pending-expired-boundary','pending-expired-past'])assert.equal(ids(d).includes(byLabel(l).id),false,l);
});
test('W62 C3 excludeCredentials: cancelled pending credentials (invitation revoked, unspent or missing) are not listed',async t=>{
 const f=await listener04b(t,seedPerson(legacy)),d=await begin(f);for(const l of ['pending-cancelled-inv-revoked','pending-cancelled-inv-prepared','pending-cancelled-inv-missing'])assert.equal(ids(d).includes(byLabel(l).id),false,l);
});
test('W62 C4 excludeCredentials: revoked credentials are never listed',async t=>{
 const f=await listener04b(t,seedPerson(legacy)),d=await begin(f);for(const l of ['revoked','revoked-past'])assert.equal(ids(d).includes(byLabel(l).id),false,l);
});
// rb3-r5 ruling 16: W62 C5/C7/C13 read per-credential status from the store-level owner remoteMetadata, which no longer carries credentials; deleted (port to the per-person users view listed in REPORT).
test('W62 C6 D04b-5: approve succeeds exactly for pending-and-live rows and refuses every other row',async t=>{
 const f=await listener04b(t,seedPerson(legacy));
 for(const r of rows.filter(r=>!r.approvable04b))await assert.rejects(f.approve({id:r.id,readBack:record(r).readBack}),Error,`${r.label} refused`);
 for(const r of rows.filter(r=>r.approvable04b)){await f.approve({id:r.id,readBack:record(r).readBack});assert.equal(f.envelope().credentials.find(c=>c.id===r.id)!.state,'active',r.label);}
 const d=await begin(f);exact(d,expected);
});
test('W62 C8 D04b-6: the key is omitted when nothing is live (fresh owner; store with only non-live rows)',async t=>{
 const fresh=await listener04b(t),d=await begin(fresh);assert.equal('excludeCredentials' in d,false);assert.deepEqual(keysOf(d),[...enrollBegin.responseKeys04bEmpty].sort());
 const dead={...legacy,credentials:legacy.credentials.filter(c=>!expected.includes(c.id))},f=await listener04b(t,seedPerson(dead)),e=await begin(f);
 assert.equal('excludeCredentials' in e,false);assert.deepEqual(keysOf(e),[...enrollBegin.responseKeys04bEmpty].sort());
});
test('W62 C9 D04b-6: another account\'s credentials are never listed, in either direction',async t=>{
 const f=await listener04b(t),other=await f.provision('Synthetic A'),o=await f.enrolled(),a=await f.enrolled(other);   // first approval makes the account active
 const own=await begin(f,other);exact(own,[a.auth.id]);
 const owner=await begin(f);exact(owner,[o.auth.id]);
});
test('W62 C10 D04b-6: invitations for a new account (pending confirmation) never carry the key',async t=>{
 const f=await listener04b(t),other=await f.provision('Synthetic A'),first=await begin(f,other);assert.equal('excludeCredentials' in first,false);
 const e=await f.enroll(other);assert.equal(f.envelope(other).credentials.find(c=>c.id===e.auth.id)!.state,'pending');
 const second=await begin(f,other);assert.equal('excludeCredentials' in second,false,'still a new-account invitation although a live pending credential exists');
 assert.deepEqual(keysOf(second),[...enrollBegin.responseKeys04bEmpty].sort());
});
test('W62 C11 excludeCredentials: refused begins return exactly the generic 403 and no credential id',async t=>{
 const f=await listener04b(t,seedPerson(legacy)),spent=await f.beginEnroll();assert.equal(spent.status,200,spent.text);
 const bodies=[{invitation:'x'.repeat(43),browserKey:newBrowserKey()},{invitation:spent.invite.secret,browserKey:newBrowserKey()},{browserKey:newBrowserKey()}];
 for(const body of bodies){const r=await f.request('POST','/enroll/begin',body);assert.equal(r.status,enrollBegin.refusal.status);assert.deepEqual(r.value,GENERIC);for(const c of legacy.credentials)assert.equal(r.text.includes(c.id),false);}
});
test('W62 C12 D04b-6: /login/begin never carries excludeCredentials',async t=>{
 const f=await listener04b(t,seedPerson(legacy));
 for(const body of [{browserKey:newBrowserKey()},{browserKey:newBrowserKey(),credentialId:expected[0]}]){const r=await f.request('POST','/login/begin',body);assert.equal(r.status,200,r.text);assert.equal('excludeCredentials' in r.value.data,false);
  assert.ok([loginBegin.responseKeys04b,loginBegin.responseKeys04bAlsoAllowed].some(k=>JSON.stringify([...k].sort())===JSON.stringify(keysOf(r.value.data))),JSON.stringify(keysOf(r.value.data)));}
});
