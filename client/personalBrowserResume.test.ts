import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {browserIdentity} from './personalClient';
import {PERSONAL_SESSION_POLICY} from '../shared/contracts/personalSession';
/** In-memory IDB operations only. CryptoKeys use the actual structured-clone/nonexportable contract. */
function database(t:test.TestContext){
 const rows=new Map<string,unknown>();const original=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
 t.after(()=>{if(original)Object.defineProperty(globalThis,'indexedDB',original);else Reflect.deleteProperty(globalThis,'indexedDB');});
 const db={createObjectStore:()=>{},transaction:()=>{
  let pending=0;const tx={oncomplete:undefined as undefined|(()=>void),onerror:undefined as undefined|(()=>void),onabort:undefined as undefined|(()=>void),error:null,objectStore:()=>store};
  const schedule=(work:()=>void)=>{pending++;queueMicrotask(()=>{work();pending--;queueMicrotask(()=>{if(!pending)tx.oncomplete?.();});});};
  const store={get:(key:string)=>{const req={result:undefined as unknown,onsuccess:undefined as undefined|(()=>void),onerror:undefined as undefined|(()=>void),error:null};schedule(()=>{req.result=structuredClone(rows.get(key));req.onsuccess?.();});return req;},put:(value:unknown,key:string)=>{schedule(()=>rows.set(key,structuredClone(value)));},add:(value:unknown,key:string)=>{const req={onsuccess:undefined as undefined|(()=>void),onerror:undefined as undefined|((event?:Event)=>void),error:null as null|{name:string}};schedule(()=>{if(rows.has(key)){req.error={name:'ConstraintError'};req.onerror?.();}else{rows.set(key,structuredClone(value));req.onsuccess?.();}});return req;},delete:(key:string)=>{schedule(()=>rows.delete(key));}};
  return tx;
 }};
 Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open:(name:string,version:number)=>{assert.equal(name,'zeroos-personal-browser-v1');assert.equal(version,1);const req={result:db,onsuccess:undefined as undefined|(()=>void),onerror:undefined as undefined|(()=>void),onupgradeneeded:undefined as undefined|(()=>void),error:null};queueMicrotask(()=>req.onsuccess?.());return req;}}});
 return rows;
}
const first='s_aaaaaaaaaaaa',second='s_bbbbbbbbbbbb';
test('actual browserIdentity persists only bounded public resume metadata beside nonexportable key',async t=>{
 const rows=database(t),identity=await browserIdentity(LEGACY_PRIVATE_ORIGIN);assert.equal(identity.key.privateKey.extractable,false);assert.equal(await identity.readResume(),null);
 const expiresAt=Date.now()+PERSONAL_SESSION_POLICY.absoluteMs-1000;await identity.rememberSession(first,expiresAt,null);const next=await browserIdentity(LEGACY_PRIVATE_ORIGIN),resume=await next.readResume();assert.equal(next.key.privateKey.extractable,false);assert.equal(resume?.sessionId,first);assert.equal(resume?.expiresAt,expiresAt);
 assert.deepEqual(Object.keys(rows.get('resume') as object).sort(),['browserKey','expiresAt','origin','sessionId','version']);assert.deepEqual([...rows.keys()].sort(),['resume','signing']);
 await assert.rejects(crypto.subtle.exportKey('pkcs8',next.key.privateKey));
});
test('actual descriptor rejects unknown fields, other origins, wrong key and expired/indefinite deadlines',async t=>{
 const rows=database(t),identity=await browserIdentity(LEGACY_PRIVATE_ORIGIN);await identity.rememberSession(first,Date.now()+100000,null);const saved=structuredClone(rows.get('resume')) as Record<string,unknown>;
 for(const patch of [{origin:'https://other.invalid'},{expiresAt:Date.now()-1},{expiresAt:Infinity},{expiresAt:Date.now()+2*PERSONAL_SESSION_POLICY.absoluteMs},{sessionId:'token-like-invalid'},{browserKey:'x'.repeat(87)},{privateContent:'forbidden'}]){rows.set('resume',{...saved,...patch});assert.equal(await identity.readResume(),null,JSON.stringify(patch));}
 rows.set('resume',saved);rows.delete('signing');assert.equal(await (await browserIdentity(LEGACY_PRIVATE_ORIGIN)).readResume(),null,'lost key cannot resume using cookie/handle');
});
test('stale compare-and-clear cannot erase a newer tab descriptor; explicit matching sign-out removes it',async t=>{
 const rows=database(t),old=await browserIdentity(LEGACY_PRIVATE_ORIGIN),newer=await browserIdentity(LEGACY_PRIVATE_ORIGIN);await old.rememberSession(first,Date.now()+100000,null);await newer.rememberSession(second,Date.now()+100000,first);await old.forgetSession(first);assert.equal((await newer.readResume())?.sessionId,second);await newer.forgetSession(second);assert.equal(rows.has('resume'),false);assert.equal(rows.has('signing'),true,'sign-out does not erase enrolled proof key');
});

test('a Mac five seconds ahead can persist an authenticated descriptor without extending its deadline',async t=>{
 const now=Date.now();t.mock.method(Date,'now',()=>now);database(t);
 const origin='https://zeroos.home.arpa',identity=await browserIdentity(origin);
 const reported=now+5000+PERSONAL_SESSION_POLICY.absoluteMs;
 await identity.rememberSession(first,reported,null);
 const resumed=await (await browserIdentity(origin)).readResume();
 assert.equal(resumed?.expiresAt,now+PERSONAL_SESSION_POLICY.absoluteMs);
 assert.throws(()=>identity.rememberSession(second,now+60000+PERSONAL_SESSION_POLICY.absoluteMs,first));
 assert.equal((await identity.readResume())?.sessionId,first);
});

test('atomic locator publication cannot replace a competing session that was absent before signed verification',async t=>{
 database(t);const a=await browserIdentity(LEGACY_PRIVATE_ORIGIN),b=await browserIdentity(LEGACY_PRIVATE_ORIGIN);
 const until=Date.now()+60000;
 assert.equal(await b.rememberSession(second,until,null),true);
 assert.equal(await a.rememberSession(first,until,null),false);
 await a.forgetSession(first);assert.equal((await b.readResume())?.sessionId,second);
 assert.equal(await a.rememberSession(first,until,second),true,'a newly verified writer can replace exactly the locator it checked');
});

test('missing or denied website storage gives actionable help without a platform error or key fallback',async t=>{
 const prior=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
 t.after(()=>{if(prior)Object.defineProperty(globalThis,'indexedDB',prior);else Reflect.deleteProperty(globalThis,'indexedDB');});
 for(const value of [undefined,{open(){throw new DOMException('native detail','SecurityError');}}]){
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value});
  await assert.rejects(browserIdentity(LEGACY_PRIVATE_ORIGIN),e=>e instanceof Error&&/website storage/i.test(e.message)&&/regular browser tab/i.test(e.message)&&!/indexedDB|native detail/.test(e.message));
 }
});

test('secure cryptography and key storage failures are distinct and neither signs the browser in',async t=>{
 const rows=database(t);
 const prior=Object.getOwnPropertyDescriptor(globalThis,'crypto');
 try{
  Object.defineProperty(globalThis,'crypto',{configurable:true,value:{}});
  await assert.rejects(browserIdentity(LEGACY_PRIVATE_ORIGIN),e=>e instanceof Error&&/secure cryptography/.test(e.message)&&!/website storage/.test(e.message));
 }finally{if(prior)Object.defineProperty(globalThis,'crypto',prior);else Reflect.deleteProperty(globalThis,'crypto');}
 rows.set('signing',{privateKey:{extractable:true}});
 await assert.rejects(browserIdentity(LEGACY_PRIVATE_ORIGIN),/website storage/);
 assert.deepEqual([...rows.keys()],['signing']);
});
