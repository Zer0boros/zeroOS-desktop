/** Real browser entry consumer, disposable globals; no key storage, browser or services. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import { initializeBrowserEntry } from '../src/lib/zeroos/browserProof.js';
for (const state of ['uninitialized','unreadable','closed']) test(`Run32 ${state} entry reaches existing recovery shell without Start or issuance`,async()=>{
 const previousFetch=globalThis.fetch,previousWindow=globalThis.window;
 const calls:string[]=[];
 try {
  globalThis.window={takeZeroOSEntry:()=>({entry:'e'.repeat(43),start:true})} as unknown as Window & typeof globalThis;
  globalThis.fetch=async input=>{const url=String(input);calls.push(url);return Response.json(url.endsWith('/session')?{}:{status:'unavailable',state});};
  await initializeBrowserEntry();
  assert.deepEqual(calls,['http://127.0.0.1:8787/identity/entry']);
 }finally{globalThis.fetch=previousFetch;globalThis.window=previousWindow;}
});
for (const data of [{status:'unavailable',state:'unknown'}, {state:'unreadable'}, {status:'unavailable',state:'unreadable',reservation:'forged'}]) test(`Run32 malformed entry remains refused ${JSON.stringify(data)}`,async()=>{
 const previousFetch=globalThis.fetch,previousWindow=globalThis.window;
 try {
  globalThis.window={takeZeroOSEntry:()=>({entry:'e'.repeat(43),start:true})} as unknown as Window & typeof globalThis;
  globalThis.fetch=async input=>Response.json(String(input).endsWith('/session')?{}:data);
  await assert.rejects(initializeBrowserEntry());
 }finally{globalThis.fetch=previousFetch;globalThis.window=previousWindow;}
});

test('legacy fragment is scrubbed before the browser exchanges it and is forwarded only once',async()=>{
 const previousFetch=globalThis.fetch,previousWindow=globalThis.window;
 const entry='e'.repeat(43);
 const script=readFileSync(new URL('../index.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '';
 const window={} as Window & typeof globalThis;
 const location={hash:'#entry='+entry+'&mode=legacy',pathname:'/',search:''};
 const replacements:string[]=[];
 vm.runInNewContext(script,{window,location,URLSearchParams,addEventListener:()=>{},
  history:{replaceState:(_value:unknown,_title:string,url:string)=>{replacements.push(url);location.hash='';}}});
 assert.deepEqual(replacements,['/']);
 assert.equal(location.hash,'');
 let requests=0;
 try {
  globalThis.window=window;
  globalThis.fetch=async(input,init)=>{
   requests++;
   assert.equal(String(input),'http://127.0.0.1:8787/session');
   assert.equal(init?.credentials,'include');
   assert.equal(new Headers(init?.headers).get('x-zeroos-launcher-entry')===entry,true);
   return new Response(null,{status:204});
  };
  await initializeBrowserEntry();
  await initializeBrowserEntry();
  assert.equal(requests,1);
 }finally{globalThis.fetch=previousFetch;globalThis.window=previousWindow;}
});

test('invalid legacy exchange stops entry without attempting Identity pairing',async()=>{
 const previousFetch=globalThis.fetch,previousWindow=globalThis.window;
 try {
  globalThis.window={takeZeroOSEntry:()=>({entry:'e'.repeat(43),mode:'legacy',start:false})} as unknown as Window & typeof globalThis;
  let calls=0;
  globalThis.fetch=async input=>{
   calls++;
   assert.equal(String(input),'http://127.0.0.1:8787/session');
   return new Response(null,{status:401});
  };
  await assert.rejects(initializeBrowserEntry(),/Trusted local entry is unavailable/);
  assert.equal(calls,1);
 }finally{globalThis.fetch=previousFetch;globalThis.window=previousWindow;}
});
