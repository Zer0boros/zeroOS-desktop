import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {privateListenerFixture as setup} from './privateListener.fixture.js';
// W58: HTTP-level refusals for Personal /conversations/save through the actual private handler.
// 409 PERSONAL_REVISION_CHANGED only for a well-formed conflicting save on a live session; every other refusal is the uniform 403. No refusal writes.
// RB3 r3 (A 01:20 X delta3 rec. 2; R-1 A 02:12): lost authority answers the fixed 401 ZEROOS-IDENTITY-001 body instead: a signed request on a
// revoked or signed-out session, and a request without a proof on a cookie that names a live session. Still never 409, never a write, never a leak.
type Fixture=Awaited<ReturnType<typeof setup>>;type Row={id:string;messages:Record<string,unknown>[]}&Record<string,unknown>;
const GENERIC_403='{"ok":false,"error":{"message":"Personal request unavailable."}}';
const SIGN_IN_401='{"ok":false,"code":"ZEROOS-IDENTITY-001","error":{"message":"Sign in again."}}';
const file=(f:Fixture)=>path.join(f.personal,'conversations/user.json');
const snapshot=async(f:Fixture)=>({bytes:await fs.readFile(file(f)),entries:(await fs.readdir(path.dirname(file(f)))).sort()});
const unchanged=async(f:Fixture,before:Awaited<ReturnType<typeof snapshot>>,label:string)=>{const after=await snapshot(f);assert.equal(Buffer.compare(after.bytes,before.bytes),0,`${label}: workspace bytes unchanged`);assert.deepEqual(after.entries,before.entries,`${label}: no new files`);};
const load=async(f:Fixture)=>{const r=await f.request('GET','/conversations?access=user',{}, {},true);assert.equal(r.status,200,r.text);return r.value.data.workspace as {revision:number;currentId:string;conversations:Row[]};};
const save=(f:Fixture,body:Record<string,unknown>)=>f.request('POST','/conversations/save',body,{},true);
// Live Personal session with one conversation holding a user turn and a plain assistant turn (no completion metadata), saved at revision 2.
async function seeded(t:test.TestContext){
 const f=await setup(t);const credential=await f.enroll();
 const c=await f.request('POST','/conversations/create',{version:1,operationId:'w58',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(c.status,200,c.text);
 const w=await load(f);w.conversations[0].messages=[{id:'question',role:'user',content:'Synthetic question',createdAt:1},{id:'answer',role:'assistant',content:'Synthetic answer',createdAt:2}];
 const r=await save(f,{access:'user',conversations:w.conversations,currentId:w.currentId,expectedRevision:w.revision});assert.equal(r.status,200,r.text);
 const ready=await load(f);assert.equal(ready.revision,2);return {f,credential,w:ready};
}
const forged=(w:{conversations:Row[]})=>{const rows=structuredClone(w.conversations);rows[0].messages[1].completionReason='eos';return rows;};
const assert403=(r:{status:number;text:string},label:string)=>{assert.equal(r.status,403,`${label}: ${r.text}`);assert.equal(r.text,GENERIC_403,`${label}: uniform body`);};
const assert401=(r:{status:number;text:string},label:string)=>{assert.equal(r.status,401,`${label}: ${r.text}`);assert.equal(r.text,SIGN_IN_401,`${label}: fixed sign-in body`);};

test('control: a well-formed legitimate save on a live Personal session succeeds and writes once',async t=>{
 const {f,w}=await seeded(t);const before=await snapshot(f);const rows=structuredClone(w.conversations);rows[0].messages.push({id:'follow',role:'user',content:'Synthetic follow-up',createdAt:3});
 const r=await save(f,{access:'user',conversations:rows,currentId:w.currentId,expectedRevision:w.revision});assert.equal(r.status,200,r.text);assert.equal(r.value.ok,true);assert.equal(r.value.data.workspace.revision,3);
 assert.notEqual(Buffer.compare((await snapshot(f)).bytes,before.bytes),0,'legitimate save writes');
 const after=await load(f);assert.equal(after.revision,3);assert.equal(after.conversations[0].messages.length,3);assert.equal('completionReason' in after.conversations[0].messages[1],false);
});
test('forged completion on a live Personal session: 409 PERSONAL_REVISION_CHANGED and nothing written',async t=>{
 const {f,w}=await seeded(t);const before=await snapshot(f);
 const r=await save(f,{access:'user',conversations:forged(w),currentId:w.currentId,expectedRevision:w.revision});
 assert.equal(r.status,409,r.text);assert.deepEqual(r.value,{ok:false,error:{code:'PERSONAL_REVISION_CHANGED',message:'Saved history changed. Refresh saved history before sending again.'}});
 await unchanged(f,before,'forged');const after=await load(f);assert.equal(after.revision,w.revision);assert.equal('completionReason' in after.conversations[0].messages[1],false);
});
test('stale expectedRevision on a live Personal session: 409 PERSONAL_REVISION_CHANGED and nothing written',async t=>{
 const {f,w}=await seeded(t);const before=await snapshot(f);const rows=structuredClone(w.conversations);rows[0].title='Synthetic stale title';
 const r=await save(f,{access:'user',conversations:rows,currentId:w.currentId,expectedRevision:w.revision-1});
 assert.equal(r.status,409,r.text);assert.equal(r.value.error.code,'PERSONAL_REVISION_CHANGED');await unchanged(f,before,'stale');assert.equal((await load(f)).revision,w.revision);
});
test('malformed completion metadata: 403 and nothing written',async t=>{
 const {f,w}=await seeded(t);const before=await snapshot(f);
 const cases:[string,(rows:Row[])=>void][]=[['completion on user row',rows=>{rows[0].messages[0].completionReason='eos';}],['unknown completion value',rows=>{rows[0].messages[1].completionReason='truncated';}],['non-string completion value',rows=>{rows[0].messages[1].completionReason=1;}]];
 for(const [label,edit] of cases){const rows=structuredClone(w.conversations);edit(rows);assert403(await save(f,{access:'user',conversations:rows,currentId:w.currentId,expectedRevision:w.revision}),label);await unchanged(f,before,label);}
 assert.equal((await load(f)).revision,w.revision);
});
test('control: a Boolean pin on a non-project Personal chat survives reload',async t=>{
 const {f,w}=await seeded(t);const rows=structuredClone(w.conversations);rows[0].pinned=true;
 const r=await save(f,{access:'user',conversations:rows,currentId:w.currentId,expectedRevision:w.revision});assert.equal(r.status,200,r.text);
 const after=await load(f);assert.equal(after.revision,w.revision+1);assert.equal(after.conversations[0].pinned,true);
});
test('keys outside the Personal allowlist: 403 and nothing written',async t=>{
 const {f,w}=await seeded(t);const before=await snapshot(f);
 const cases:[string,(rows:Row[])=>void][]=[['extra message key',rows=>{rows[0].messages[1].model='synthetic';}],['error on assistant message',rows=>{rows[0].messages[1].error='synthetic';}],['extra conversation key',rows=>{rows[0].principal='synthetic-actor';}],['non-boolean pin',rows=>{rows[0].pinned='true';}],['other experience',rows=>{rows[0].experience='coding';}]];
 for(const [label,edit] of cases){const rows=structuredClone(w.conversations);edit(rows);assert403(await save(f,{access:'user',conversations:rows,currentId:w.currentId,expectedRevision:w.revision}),label);await unchanged(f,before,label);}
 assert.equal((await load(f)).revision,w.revision);
});
test('extra body fields: 403 and nothing written, even with a forged completion',async t=>{
 const {f,w}=await seeded(t);const before=await snapshot(f);const rows=structuredClone(w.conversations);rows[0].title='Synthetic extra-field title';
 for(const [label,extra] of [['principal',{principal:'owner-personal'}],['completion flag',{publication:true}]] as [string,Record<string,unknown>][]){
  assert403(await save(f,{access:'user',conversations:rows,currentId:w.currentId,expectedRevision:w.revision,...extra}),label);await unchanged(f,before,label);
  assert403(await save(f,{access:'user',conversations:forged(w),currentId:w.currentId,expectedRevision:w.revision,...extra}),`${label} + forged`);await unchanged(f,before,`${label} + forged`);
 }
 assert403(await save(f,{access:'admin',conversations:rows,currentId:w.currentId,expectedRevision:w.revision}),'other access');await unchanged(f,before,'other access');
});
test('lost authority: forged save refuses 401 ZEROOS-IDENTITY-001 (RB3 r3), not 409, and writes nothing',async t=>{
 // Authority lost while the save is in progress: the conflict is raised on a session that is no longer live.
 const {f,credential,w}=await seeded(t);const before=await snapshot(f);const original=fs.open.bind(fs);let revoked=false;
 const spy=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{if(!revoked&&String(args[0])===file(f)){revoked=true;await f.identity.revokeRemoteCredential(f.admin,credential.id,undefined,f.principal);}return original(...args);});
 assert401(await save(f,{access:'user',conversations:forged(w),currentId:w.currentId,expectedRevision:w.revision}),'revoked during save');assert.equal(revoked,true);spy.mock.restore();await unchanged(f,before,'revoked during save');
 assert401(await save(f,{access:'user',conversations:forged(w),currentId:w.currentId,expectedRevision:w.revision}),'revoked before save');await unchanged(f,before,'revoked before save');
});
test('lost authority by logout, and uniform bodies across every refusal class (403 opaque; RB3 r3 401 sign-in for lost authority)',async t=>{
 const {f,w}=await seeded(t);const before=await snapshot(f);const bodies:{label:string;text:string;headers:Record<string,string>}[]=[],signIn:typeof bodies=[];
 const keep=async(label:string,body:Record<string,unknown>,status=403)=>{const r=await save(f,body);assert.equal(r.status,status,`${label}: ${r.text}`);(status===403?bodies:signIn).push({label,text:r.text,headers:r.headers});await unchanged(f,before,label);};
 const user=structuredClone(w.conversations);user[0].messages[0].completionReason='eos';
 const extra=structuredClone(w.conversations);extra[0].messages[1].model='synthetic';
 await keep('malformed',{access:'user',conversations:user,currentId:w.currentId,expectedRevision:w.revision});
 await keep('allowlist',{access:'user',conversations:extra,currentId:w.currentId,expectedRevision:w.revision});
 await keep('extra field',{access:'user',conversations:w.conversations,currentId:w.currentId,expectedRevision:w.revision,principal:'owner-personal'});
 const unsigned=await f.request('POST','/conversations/save',{access:'user',conversations:forged(w),currentId:w.currentId,expectedRevision:w.revision});assert.equal(unsigned.status,401,'R-1: live cookie, no proof');signIn.push({label:'unsigned + forged',text:unsigned.text,headers:unsigned.headers});await unchanged(f,before,'unsigned + forged');
 assert.equal((await f.request('POST','/logout',{}, {},true)).status,200);
 await keep('logged out + forged',{access:'user',conversations:forged(w),currentId:w.currentId,expectedRevision:w.revision},401);
 for(const b of bodies){
  assert.equal(b.text,GENERIC_403,`${b.label}: identical body`);assert.equal(b.headers['Content-Type'],bodies[0].headers['Content-Type'],`${b.label}: same content type`);
  for(const leak of ['completion','Invalid','plain text','PERSONAL_REVISION_CHANGED','code','revision','owner-personal',f.root,f.personal])assert.equal(b.text.includes(leak),false,`${b.label}: no ${leak}`);
 }
 assert.equal(signIn.length,2);
 for(const b of signIn){
  assert.equal(b.text,SIGN_IN_401,`${b.label}: identical sign-in body`);assert.equal(b.headers['Content-Type'],bodies[0].headers['Content-Type'],`${b.label}: same content type`);
  for(const leak of ['completion','Invalid','plain text','PERSONAL_REVISION_CHANGED','revision','owner-personal',f.root,f.personal])assert.equal(b.text.includes(leak),false,`${b.label}: no ${leak}`);
 }
 assert.deepEqual(new Set(bodies.map(b=>JSON.stringify(Object.keys(b.headers).sort()))).size,1,'same header names');
 assert.deepEqual(new Set(signIn.map(b=>JSON.stringify(Object.keys(b.headers).sort()))).size,1,'same header names (401)');
});
