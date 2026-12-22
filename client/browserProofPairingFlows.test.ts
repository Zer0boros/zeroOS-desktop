// Fixes 10/11 client side (the lead's call (AppArchitect) 09:52 CET): src/lib/zeroos/browserProof.ts pairing flows driven
// through the REAL initializeContentEntry with a fake native bridge and fake fetch. New key, Mac lock then unlock, the 20 s
// boundary the Swift renew margin is built on (HostEntryClient.swift:182-183), expiry and cancel negatives, and every
// refusal text free of keys, sessions, reservations, intents and signatures. Remembered key and restart are already
// covered by client/nativePairingKey.test.ts:99 and :128 (t129). Synthetic values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {initializeContentEntry,listenForContentEntry,PairingRefusal} from '../src/lib/zeroos/browserProof.js';

const CONTENT='http://127.0.0.1:8090',RESERVATION='r'.repeat(43),INTENT='i'.repeat(43),SESSION='s_abcdefghijkl',PENDING='p'.repeat(43);
type Call={action:string;[k:string]:unknown};
const secrets:string[]=[RESERVATION,INTENT,SESSION,PENDING];
async function host(bridge:(body:Call)=>Promise<unknown>,fetcher:(path:string,request:Request)=>Response|Promise<Response>,run:(calls:Call[],paths:string[],buttons:Array<{onclick?:()=>void}>)=>Promise<void>){
 const g=globalThis as Record<string,unknown>,keys=['location','webkit','indexedDB','fetch','document'] as const;
 const saved=Object.fromEntries(keys.map(k=>[k,Object.getOwnPropertyDescriptor(g,k)]));const calls:Call[]=[],paths:string[]=[],buttons:Array<{onclick?:()=>void}>=[];
 const node=(tag?:string)=>{const n:Record<string,unknown>={style:{},textContent:'',setAttribute(){},append(){},focus(){},remove(){},querySelector:()=>node()};if(tag==='button')buttons.push(n as {onclick?:()=>void});return n;};
 Object.defineProperty(g,'location',{configurable:true,value:{origin:CONTENT}});
 Object.defineProperty(g,'webkit',{configurable:true,value:{messageHandlers:{zer0PairingKey:{postMessage:(body:Call)=>{calls.push(body);return bridge(body);}}}}});
 Object.defineProperty(g,'indexedDB',{configurable:true,value:{databases:async()=>{throw Error('IndexedDB must not be used');},open:()=>{throw Error('IndexedDB must not be used');}}});
 Object.defineProperty(g,'document',{configurable:true,value:{createElement:node,body:{append(){}}}});
 Object.defineProperty(g,'fetch',{configurable:true,writable:true,value:async(input:RequestInfo|URL,init?:RequestInit)=>{const request=new Request(input,init),path=new URL(request.url).pathname;paths.push(path);return fetcher(path,request);}});
 try{await run(calls,paths,buttons);}finally{for(const k of keys){const d=saved[k];if(d)Object.defineProperty(g,k,d);else Reflect.deleteProperty(g,k);}}
}
async function nativeKey(){const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);const publicKey=Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('base64url');secrets.push(publicKey);
 return {publicKey,sign:async(m:string)=>{const signature=Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,Buffer.from(m))).toString('base64url');secrets.push(signature);return {signature};}};}
/** A fresh ZER0 (no key yet): prepare on demand, bind once approved. */
function freshBridge(key:Awaited<ReturnType<typeof nativeKey>>){let prepared=false,bound:string|undefined;
 return async(body:Call)=>{if(body.action==='state')return prepared?{publicKey:key.publicKey,...(bound?{sessionId:bound}:{})}:null;
  if(body.action==='prepare'){prepared=true;return {publicKey:key.publicKey};}
  if(body.action==='sign')return key.sign(body.message as string);
  if(body.action==='bind'){bound=body.sessionId as string;return {};}
  throw Error('unexpected bridge '+body.action);};}
const entry=(fields:Record<string,unknown>)=>Response.json({reservation:RESERVATION,pairable:true,intent:INTENT,intentExpiresAt:Date.now()+60000,expiresAt:Date.now()+60000,...fields});
const noSecrets=(error:unknown)=>{assert.ok(error instanceof PairingRefusal,String(error));const text=`${error.message} ${error.reason??''}`;for(const s of secrets)assert.ok(!text.includes(s),'refusal text carries no key, session, reservation, intent or signature');};

test('new key: a fresh ZER0 prepares once, signs the registration, binds the approved session and confirms access',async()=>{
 const key=await nativeKey();let approved=false;
 await host(freshBridge(key),async(path)=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return approved?Response.json({data:{status:'ready'}}):Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({});
  if(path==='/identity/entry/complete'){approved=true;return Response.json({sessionId:SESSION});}
  throw Error('unexpected '+path);
 },async calls=>{
  await initializeContentEntry();
  assert.deepEqual(calls.filter(c=>c.action!=='sign'&&c.action!=='state').map(c=>c.action),['prepare','bind']);
  assert.equal(calls.find(c=>c.action==='bind')!.sessionId,SESSION);
 });
});

test('Mac locked then unlocked: refused with the pairing-window reason and no key prepared; after unlock it pairs',async()=>{
 const key=await nativeKey();let unlocked=false,approved=false;
 await host(freshBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return approved?Response.json({data:{status:'ready'}}):Response.json({},{status:401});
  if(path==='/identity/content/entry')return unlocked?entry({}):entry({pairable:false,intent:null,intentExpiresAt:null});
  if(path==='/identity/entry/complete'){approved=true;return Response.json({sessionId:SESSION});}
  throw Error('unexpected '+path);
 },async calls=>{
  const locked=await initializeContentEntry().then(()=>null,(e:unknown)=>e);noSecrets(locked);
  assert.equal((locked as PairingRefusal).reason,'pairing-window');assert.equal(calls.filter(c=>c.action==='prepare').length,0);
  unlocked=true;await initializeContentEntry();
  assert.equal(calls.filter(c=>c.action==='prepare').length,1);assert.equal(calls.filter(c=>c.action==='bind').length,1);
 });
});

test('the 20 s minimum (the Swift renew margin is this plus 5 s): 19 999 ms left refuses before any key is prepared',async t=>{
 const now=1_000_000;t.mock.method(Date,'now',()=>now);const key=await nativeKey();
 await host(freshBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({intentExpiresAt:now+19999,expiresAt:now+60000});
  throw Error('unexpected '+path);
 },async calls=>{
  const error=await initializeContentEntry().then(()=>null,(e:unknown)=>e);noSecrets(error);
  assert.equal((error as PairingRefusal).reason,'pairing-window');assert.equal(calls.filter(c=>c.action==='prepare').length,0);
 });
});

test('the 20 s boundary itself: exactly 20 000 ms left goes on to prepare the key',async t=>{
 const now=1_000_000;t.mock.method(Date,'now',()=>now);const key=await nativeKey();let approved=false;
 await host(freshBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return approved?Response.json({data:{status:'ready'}}):Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({intentExpiresAt:now+20000,expiresAt:now+20000});
  if(path==='/identity/entry/complete'){approved=true;return Response.json({sessionId:SESSION});}
  throw Error('unexpected '+path);
 },async calls=>{await initializeContentEntry();assert.equal(calls.filter(c=>c.action==='prepare').length,1);});
});

test('expiry negative: an approval request that has already expired is refused; nothing is bound',async()=>{
 const key=await nativeKey();
 await host(freshBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({});
  if(path==='/identity/entry/complete')return Response.json({status:'pending',id:PENDING,expiresAt:Date.now()-1},{status:202});
  throw Error('unexpected '+path);
 },async calls=>{
  const error=await initializeContentEntry().then(()=>null,(e:unknown)=>e);noSecrets(error);
  assert.match((error as Error).message,/unavailable or expired/);assert.equal(calls.filter(c=>c.action==='bind').length,0);
 });
});

test('cancel negative: Cancel while waiting sends one cancel, refuses with "Pairing cancelled." and binds nothing',async()=>{
 const key=await nativeKey();let cancels=0;
 await host(freshBridge(key),async(path,request)=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({});
  if(path==='/identity/entry/complete')return Response.json({status:'pending',id:PENDING,expiresAt:Date.now()+60000},{status:202});
  if(path==='/identity/entry/cancel'){cancels++;assert.deepEqual(Object.keys(await request.json()).sort(),['publicKey','reservation','signature']);return Response.json({});}
  throw Error('unexpected '+path);
 },async(calls,_paths,buttons)=>{
  const run=initializeContentEntry().then(()=>null,(e:unknown)=>e);
  const deadline=Date.now()+2000;while(!buttons.some(b=>typeof b.onclick==='function')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
  buttons.find(b=>typeof b.onclick==='function')!.onclick!();
  const error=await run;noSecrets(error);assert.equal((error as Error).message,'Pairing cancelled.');
  await new Promise(r=>setTimeout(r,20));assert.equal(cancels,1);assert.equal(calls.filter(c=>c.action==='bind').length,0);
 });
});

test('native revalidate success keeps the current document and signals fresh protected access',async()=>{
 const key=await nativeKey();let reloads=0,ready=0;const previous=Object.getOwnPropertyDescriptor(globalThis,'window'),target=new EventTarget();Object.defineProperty(globalThis,'window',{configurable:true,value:target});
 try{await host(freshBridge(key),path=>{if(path==='/session')return Response.json({});if(path==='/identity/context')return Response.json({data:{status:'ready'}});throw Error('unexpected '+path);},async()=>{
  Object.assign(location,{reload:()=>{reloads++;}});target.addEventListener('zer0:content-entry-ready',()=>{ready++;});listenForContentEntry();target.dispatchEvent(new Event('zer0:revalidate'));
  for(let i=0;i<20;i++)await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(reloads,0,'native focus/reopen must not reload a verified existing document');assert.equal(ready,1);
 });}finally{if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');}
});
