/** RB3 (Auditor M1/M2, roles matrix): granting Super or restart/shut-down needs a fresh Mac authentication
 *  ('approve-fresh'); a session-unlock approval ('approve') fails closed. Confirmations carry the requesting
 *  admin session tag so the controller can bind its unlock to one session. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {randomBytes,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {HostEntry,isSuperGrantEffect,isPowerGrantEffect,requiresFreshAuthentication,effectConfirmationDigest} from './hostEntry.js';
import {COVERED_REMOTE_PATTERN,FEATURE_KEYS,sessionCoveredEffect} from '../shared/contracts/freshAuth.js';
const P='person_'+'0'.repeat(32);
const STORE='11111111-1111-4111-8111-111111111111';
function setup(){const host=new HostEntry({storeId:()=>STORE,now:()=>1800000000000,epoch:()=>1,onLoss:()=>{}});const pipe=new PassThrough();host.attach(pipe);const key=randomBytes(32).toString('base64url');pipe.write(JSON.stringify({v:1,key})+'\n');return {host,headers:{'x-zeroos-host-key':key}};}
const binding=(target:string,sessionKey?:string)=>({operationId:'op_rb3',sessionId:'s_rb3',actor:'host-admin',context:'admin' as const,accountRevision:1,storeId:STORE,epoch:1,effect:{kind:'identity.remote' as const,target,details:'synthetic',fingerprint:'a'.repeat(64),ttlMs:60000},...(sessionKey?{sessionKey}:{})});
type Row={id:string;digest:string;session:string;expiresAt:number};
async function ask(f:ReturnType<typeof setup>,target:string,sessionKey?:string){const p=f.host.confirmEffect(binding(target,sessionKey));await new Promise(r=>setImmediate(r));const row=f.host.poll(f.headers) as unknown as Row;assert.ok(row,target+' must ask the Mac');return {p,row};}
test('RB3 classifiers: grant super / grant power are anchored to one account id',()=>{
 assert.equal(isSuperGrantEffect({kind:'identity.remote',target:'person_0123: grant super'}),true);
 assert.equal(isPowerGrantEffect({kind:'identity.remote',target:'person_0123: grant power'}),true);
 assert.equal(isSuperGrantEffect({kind:'identity.remote',target:'person_0123: revoke super'}),false,'revoking is not a grant');
 assert.equal(isSuperGrantEffect({kind:'identity.remote',target:'a: b: grant super'}),false);
 assert.equal(isPowerGrantEffect({kind:'identity.remote',target:'x grant power'}),false);
 assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:P+': approve'}),true);
 // X L-1: kill M5 (unanchored power regex) and M13 (kind check dropped).
 assert.equal(isPowerGrantEffect({kind:'identity.remote',target:'a: b: grant power'}),false,'power grant anchored to one id');
 assert.equal(isPowerGrantEffect({kind:'backup.restore',target:'person_1: grant power'}),false,'power grant is an identity.remote effect only');
 assert.equal(isSuperGrantEffect({kind:'backup.restore',target:'person_1: grant super'}),false,'super grant is an identity.remote effect only');
});
test('RB3 M1: a session-unlock approve cannot grant Super or power; approve-fresh can',async()=>{
 for(const target of ['person_1: grant super','person_1: grant power']){
  {const f=setup();try{const {p,row}=await ask(f,target);assert.equal(f.host.respond(f.headers,{id:row.id,digest:row.digest,decision:'approve'}),false,target+': plain approve refused');assert.equal(await p,null,target+': fails closed');}finally{f.host.close();}}
  {const f=setup();try{const {p,row}=await ask(f,target);assert.equal(f.host.respond(f.headers,{id:row.id,digest:row.digest,decision:'approve-fresh'}),true);assert.ok((await p)?.valid(),target+': fresh approval works');}finally{f.host.close();}}
 }
});
test('RB3 M1: ordinary covered effects accept both approve and approve-fresh; unknown decisions are refused',async()=>{
 for(const decision of ['approve','approve-fresh']){const f=setup();try{const {p,row}=await ask(f,P+': decline');assert.equal(f.host.respond(f.headers,{id:row.id,digest:row.digest,decision}),true);assert.ok((await p)?.valid());}finally{f.host.close();}}
 const f=setup();try{const {p,row}=await ask(f,P+': decline');assert.equal(f.host.respond(f.headers,{id:row.id,digest:row.digest,decision:'approve-stale'}),false);assert.equal(f.host.respond(f.headers,{id:row.id,digest:row.digest,decision:'deny'}),true);assert.equal(await p,null);}finally{f.host.close();}
});
test('RB3 M2: the confirmation carries the requesting session tag and binds it into the digest',async()=>{
 const key=randomBytes(32).toString('base64url');
 const a=setup();try{const {row}=await ask(a,P+': approve',key);assert.equal(row.session,createHash('sha256').update(key).digest('hex'));assert.match(row.digest,/^[0-9a-f]{64}$/);}finally{a.host.close();}
 const b=setup();try{const {row}=await ask(b,P+': approve');assert.equal(row.session,'','no session key: no binding, the controller asks every time');}finally{b.host.close();}
});

test('X M-1: server freshness is default-deny; only the shared covered list accepts a session-unlock approve',async()=>{
 const covered=[['lifecycle.recover','/x'],['identity.revoke-session','/x'],['identity.remote','new person: invite'],['identity.remote','all phones and browsers: disconnect'],['identity.remote',P+': decline'],['identity.remote',P+': unblock'],['identity.remote',P+': revoke super'],['identity.remote',P+': revoke power'],['identity.remote',P+': revoke-device']];
 const fresh=[['backup.restore','/x'],['data-root.select','/x'],['data-root.move','/x'],['purge-clock.confirm','/x'],['storage.eject','/x'],['coding.expiry','/x'],['coding.expiry-retry','/x'],['identity.remote','Protected Owner management'],['identity.remote','studio: disable prompt filter'],['identity.remote',P+': disable prompt filter'],['identity.remote','Private connection profile'],['identity.remote','Start disposable Personal services'],['identity.remote',P+': approve credential'],['identity.remote',P+': grant super'],['identity.remote',P+': grant power'],['identity.remote','person_1: approve'],['identity.remote','x: '+P+': approve'],['identity.remote',P+': approve '],['identity.review-hold','studio']];
 for(const [kind,target] of covered)assert.equal(requiresFreshAuthentication({kind,target}),false,kind+' '+target+' is covered');
 for(const [kind,target] of fresh)assert.equal(requiresFreshAuthentication({kind,target}),true,kind+' '+target+' needs fresh');
 for(const target of [P+': approve credential','Protected Owner management']){
  {const f=setup();try{const {p,row}=await ask(f,target);assert.equal(f.host.respond(f.headers,{id:row.id,digest:row.digest,decision:'approve'}),false,target+': plain approve refused');assert.equal(await p,null);}finally{f.host.close();}}
  {const f=setup();try{const {p,row}=await ask(f,target);assert.equal(f.host.respond(f.headers,{id:row.id,digest:row.digest,decision:'approve-fresh'}),true);assert.ok((await p)?.valid());}finally{f.host.close();}}
 }
});
test('X M-2 / RB3 r5 A4: feature OFF and ON are session-covered for the known keys; unknown keys always need fresh',()=>{
 assert.deepEqual([...FEATURE_KEYS],['chat','projects','library','memory','imagine','biovault']);
 for(const key of FEATURE_KEYS){
  assert.equal(sessionCoveredEffect({kind:'identity.remote',target:`${P}: feature ${key} off`}),true,key+' off');
  assert.equal(sessionCoveredEffect({kind:'identity.remote',target:`${P}: feature ${key} on`}),true,key+' on (A4)');
 }
 for(const target of [P+': feature voice off',P+': feature voice on',P+': feature  off','person_x: feature chat off'])assert.equal(requiresFreshAuthentication({kind:'identity.remote',target}),true,target);
});
test('X M-1: the Swift controller uses the byte-identical covered-remote pattern',()=>{
 const swift=readFileSync(new URL('../native/zeroos/HostEntryClient.swift',import.meta.url),'utf8');
 const m=swift.match(/static let coveredRemote="([^"]+)"/);assert.ok(m,'Swift coveredRemote present');
 assert.equal(m![1],COVERED_REMOTE_PATTERN,'Swift and server lists are identical');
 assert.ok(swift.includes('static let coveredKinds=["lifecycle.recover","identity.revoke-session"]'),'Swift covered kinds match SESSION_COVERED_KINDS');
});
test('X L-1 (M8): the confirmation digest changes with the requesting session tag',()=>{
 const b=binding(P+': approve') as any,e=b.effect;
 const one=effectConfirmationDigest('id_1',b,1,1800000060000,e,'a'.repeat(64)),two=effectConfirmationDigest('id_1',b,1,1800000060000,e,'b'.repeat(64)),none=effectConfirmationDigest('id_1',b,1,1800000060000,e,'');
 assert.notEqual(one,two);assert.notEqual(one,none);assert.equal(one,effectConfirmationDigest('id_1',b,1,1800000060000,e,'a'.repeat(64)));
});
test('X delta1 N-1: confirmEffect binds the session tag into the polled digest at the call site',async()=>{
 const key=randomBytes(32).toString('base64url');const f=setup();try{const {row}=await ask(f,P+': approve',key);
  const b=binding(P+': approve',key) as any;
  assert.equal(row.digest,effectConfirmationDigest(row.id,b,0,row.expiresAt,b.effect,row.session),'digest recomputed from the row includes the session tag');
  assert.notEqual(row.digest,effectConfirmationDigest(row.id,b,0,row.expiresAt,b.effect,''),'not the empty-tag digest');
 }finally{f.host.close();}
});
test('X delta1 N-2: the covered-remote pattern applies only to identity.remote (kind check)',()=>{
 for(const kind of ['backup.restore','storage.eject','identity.review-hold','data-root.move'])for(const target of ['new person: invite',P+': approve','all phones and browsers: disconnect']){
  assert.equal(sessionCoveredEffect({kind,target}),false,kind+' '+target);assert.equal(requiresFreshAuthentication({kind,target}),true,kind+' '+target);}
});
test('W-PAIR-FRESH-SERVER: approve-known never approves an effect confirmation',async()=>{
 const f=setup();try{const {p,row}=await ask(f,P+': decline');assert.equal(f.host.respond(f.headers,{id:row.id,digest:row.digest,decision:'approve-known'}),false);
  assert.equal(f.host.respond(f.headers,{id:row.id,digest:row.digest,decision:'approve'}),true,'still pending: the covered approve resolves it');assert.equal((await p)?.valid(),true);}finally{f.host.close();}
});

test('Owner next6: every local user/device approval requires a fresh native authentication',async()=>{
 for(const target of [P+': approve',P+': approve credential']){
  for(const decision of ['approve','approve-known','approve-fresh']){
   const f=setup();try{const {p,row}=await ask(f,target);const accepted=f.host.respond(f.headers,{id:row.id,digest:row.digest,decision});
    assert.equal(accepted,decision==='approve-fresh',target+' '+decision);
    if(decision==='approve-known')f.host.respond(f.headers,{id:row.id,digest:row.digest,decision:'deny'});
    assert.equal(Boolean(await p),decision==='approve-fresh');
   }finally{f.host.close();}
  }
 }
});
