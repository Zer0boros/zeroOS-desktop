// REVIEW2 L6: two tabs opening an invitation at once end on one stored Personal browser key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {browserIdentity} from './personalClient';
import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';

/** One in-memory IDB shared by every "tab"; reads and writes interleave across microtasks like separate connections. */
function database(t:test.TestContext){
 const rows=new Map<string,unknown>();const original=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
 t.after(()=>{if(original)Object.defineProperty(globalThis,'indexedDB',original);else Reflect.deleteProperty(globalThis,'indexedDB');});
 const db={createObjectStore:()=>{},transaction:()=>{
  let pending=0;const tx={oncomplete:undefined as undefined|(()=>void),onerror:undefined as undefined|(()=>void),onabort:undefined as undefined|(()=>void),error:null,objectStore:()=>store};
  const schedule=(work:()=>void)=>{pending++;queueMicrotask(()=>{work();pending--;queueMicrotask(()=>{if(!pending)tx.oncomplete?.();});});};
  const request=()=>({result:undefined as unknown,onsuccess:undefined as undefined|(()=>void),onerror:undefined as undefined|((event?:Event)=>void),error:null as null|{name:string}});
  const store={
   get:(key:string)=>{const req=request();schedule(()=>{req.result=rows.get(key);req.onsuccess?.();});return req;},
   put:(value:unknown,key:string)=>{schedule(()=>rows.set(key,value));},
   add:(value:unknown,key:string)=>{const req=request();schedule(()=>{if(rows.has(key)){req.error={name:'ConstraintError'};req.onerror?.();}else{rows.set(key,value);req.onsuccess?.();}});return req;},
   delete:(key:string)=>{schedule(()=>rows.delete(key));},
  };
  return tx;
 }};
 Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open:()=>{const req={result:db,onsuccess:undefined as undefined|(()=>void),onerror:undefined,onupgradeneeded:undefined,error:null};queueMicrotask(()=>req.onsuccess?.());return req;}}});
 return rows;
}
async function publicKey(pair:CryptoKeyPair){return Buffer.from(await crypto.subtle.exportKey('raw',pair.publicKey)).toString('hex');}

async function twoTabs(t:test.TestContext){
 const rows=database(t);
 const [a,b]=await Promise.all([browserIdentity(LEGACY_PRIVATE_ORIGIN),browserIdentity(LEGACY_PRIVATE_ORIGIN)]);
 const stored=rows.get('signing') as CryptoKeyPair;
 assert.ok(stored,'a key is stored');
 assert.equal(await publicKey(a.key),await publicKey(stored),'first tab uses the stored key');
 assert.equal(await publicKey(b.key),await publicKey(stored),'second tab uses the stored key');
}

test('without Web Locks, a racing second tab adopts the stored key instead of overwriting it',async t=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{}});
 t.after(()=>{if(original)Object.defineProperty(globalThis,'navigator',original);});
 await twoTabs(t);
});

test('with Web Locks, both tabs share one key and only one is generated',async t=>{
 assert.equal(typeof navigator.locks?.request,'function');
 const generate=t.mock.method(crypto.subtle,'generateKey');
 await twoTabs(t);
 assert.equal(generate.mock.callCount(),1);
});
