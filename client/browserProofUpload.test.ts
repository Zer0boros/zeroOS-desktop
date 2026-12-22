import test from 'node:test';
import assert from 'node:assert/strict';
import type {BrowserProof} from '../shared/contracts/identityProof.js';
import {createHash, webcrypto} from 'node:crypto';
import {installBrowserProofFetch} from '../src/lib/zeroos/browserProof.js';

// Only IndexedDB transport is replaced; signing, Request/File and digest are real.
test('Run61 File proof reads bounded slices and sends the exact original bytes', async () => {
 const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const row={privateKey:pair.privateKey,publicKey:Buffer.from(await crypto.subtle.exportKey('raw',pair.publicKey)).toString('base64url'),sessionId:'s_abcdefghijkl'};
 const before=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
 const get=()=>{const req={result:row,onsuccess:()=>{}};queueMicrotask(()=>req.onsuccess());return req;};
 Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{databases:async()=>[{name:'zeroos-browser-proof-v1'}],open:()=>{const req={result:{transaction:()=>({objectStore:()=>({get})}),close:()=>{}},onsuccess:()=>{}};queueMicrotask(()=>req.onsuccess());return req;}}});
 const original=Request.prototype.arrayBuffer;
 let largest=0,wholeRequestReads=0;
 Request.prototype.arrayBuffer=function(){wholeRequestReads++;return original.call(this);};
 try {
  class MeasuredFile extends File { override slice(start?:number,end?:number,type?:string){const part=super.slice(start,end,type);largest=Math.max(largest,part.size);return part;} }
  const bytes=new Uint8Array(8*1024*1024+65);for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
  const file=new MeasuredFile([bytes],'synthetic.xml',{type:'application/xml'});
  let delivered=false;
  const target={fetch: (async(input:RequestInfo|URL)=>{
   const req=input as Request;const proof=JSON.parse(Buffer.from(req.headers.get('x-zeroos-proof')!,'base64url').toString()) as BrowserProof;
   const actual=Buffer.from(await original.call(req));
   assert.deepEqual(actual,Buffer.from(bytes));assert.equal(proof.body,createHash('sha256').update(actual).digest('hex'));
   const message=JSON.stringify(['zeroos-request-v1',row.sessionId,'POST',req.url,proof.at,proof.nonce,'application/xml','synthetic.xml',proof.body]);
   assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pair.publicKey,Buffer.from(proof.signature,'base64url'),Buffer.from(message)),true);
   delivered=true;return new Response('{}');
  }) as typeof fetch};
  installBrowserProofFetch(target);
  await target.fetch('http://127.0.0.1:8787/biovault/apple-health',{method:'POST',body:file,headers:{'x-filename':'synthetic.xml'}});
  assert.equal(delivered,true);assert.equal(wholeRequestReads,0,'must not buffer a cloned whole upload');
  assert.ok(largest>0&&largest<=1024*1024,'at most 1 MiB per explicit file read');
 } finally {Request.prototype.arrayBuffer=original;if(before)Object.defineProperty(globalThis,'indexedDB',before);else Reflect.deleteProperty(globalThis,'indexedDB');}
});

import {digestBlob} from '../src/lib/zeroos/blobDigest.js';
test('Run61 incremental SHA256 matches independent digest at padding and slice boundaries', async()=>{
 for(const size of [0,1,55,56,63,64,65,127,128,1024*1024-1,1024*1024,1024*1024+1,2*1024*1024+56]){
  const bytes=Buffer.alloc(size);for(let i=0;i<size;i++)bytes[i]=(i*17+3)%251;
  assert.equal(await digestBlob(new Blob([bytes])),createHash('sha256').update(bytes).digest('hex'),String(size));
 }
 assert.equal(await digestBlob(new Blob(['abc'])),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('Run61 cancelled file hashing stops before another slice', async()=>{
 const abort=new AbortController();let reads=0;
 class CancelledBlob extends Blob {override slice(start?:number,end?:number,type?:string){reads++;abort.abort();return super.slice(start,end,type);}}
 await assert.rejects(digestBlob(new CancelledBlob([new Uint8Array(3*1024*1024)]),abort.signal),{name:'AbortError'});
 assert.equal(reads,1);
});
