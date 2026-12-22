// Actual proof transport + access projection composition. All HTTP/native storage is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import {once} from 'node:events';
import type {BrowserProof} from '../shared/contracts/identityProof.js';
import {revalidateStudioAccess,studioAccess} from '../src/lib/zeroos/studioAccess.js';
const SESSION='s_abcdefghijkl',RESERVATION='r'.repeat(43);
type ProofModule=typeof import('../src/lib/zeroos/browserProof.js');
type Fixture={proof:ProofModule;calls:string[];paths:string[];events:EventTarget;flush:()=>Promise<void>;setFault:(path:string)=>void;setMode:(mode:string)=>void;ready:()=>number;refusals:()=>number;removedRefusals:()=>number};
async function fixture(name:string,run:(f:Fixture)=>Promise<void>){
 const proof=await import(new URL('../src/lib/zeroos/browserProof.ts?reconnect='+name,import.meta.url).href) as ProofModule;
 const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const publicKey=Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('base64url');
 const keys=['window','document','location','webkit','fetch','indexedDB'] as const,saved=Object.fromEntries(keys.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 const events=new EventTarget(),calls:string[]=[],paths:string[]=[];let resumed=false,ready=0,refusals=0,removedRefusals=0,mode='ready',fault:string|null=null;
 events.addEventListener('zer0:content-entry-ready',()=>ready++);
 const node=(tag?:string)=>({style:{},textContent:'',setAttribute(){},append(){},focus(){},remove(){if(tag==='section')removedRefusals++;},querySelector:()=>node()});
 const fetcher:typeof fetch=async(input,init)=>{
  const r=new Request(input,init),p=new URL(r.url).pathname;paths.push(p);
  if(fault===p){fault=null;if(name==='resume-network')throw new TypeError('Synthetic network interruption');return Response.json({},{status:name==='verify-401-once'?401:503});}
  if(p==='/session')return Response.json({});
  if(p==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api',lifecycle:'ready'});
  if(p==='/identity/context'){
   if(mode==='malformed')return new Response('{',{status:200});
   if(mode==='held')return Response.json({data:{status:'ready',context:{account:'studio',sessionId:SESSION,writer:'ok',subcontexts:{content:false}}}});
   if(mode==='forbidden')return Response.json({},{status:403});
   if(!resumed||name==='verify-401-stays')return Response.json({code:'ZEROOS-IDENTITY-001'},{status:401});
   return Response.json({data:{status:'ready',context:{account:'studio',sessionId:SESSION,writer:'ok',subcontexts:{content:true}}}});
  }
  if(p==='/identity/content/entry'&&(mode==='pairing-ended'||mode==='no-key'||mode==='locked'))return Response.json({reservation:RESERVATION,pairable:true,intent:'i'.repeat(43),intentExpiresAt:Date.now()+60000,expiresAt:Date.now()+60000});
  if(p==='/identity/content/entry')return Response.json({reservation:RESERVATION,pairable:false,intent:null,intentExpiresAt:null,expiresAt:Date.now()+60000});
  if(p==='/identity/content/resume'){
   const body=await r.text(),v=JSON.parse(Buffer.from(r.headers.get('x-zeroos-proof')!,'base64url').toString()) as BrowserProof;
   assert.deepEqual(JSON.parse(body),{reservation:RESERVATION,publicKey,sessionId:SESSION});
   assert.equal(v.body,createHash('sha256').update(body).digest('hex'));
   assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pair.publicKey,Buffer.from(v.signature,'base64url'),Buffer.from(JSON.stringify(['zeroos-request-v1',SESSION,'POST',r.url,v.at,v.nonce,'application/json','',v.body]))),true);
   if(mode==='pairing-ended')return Response.json({code:'ZEROOS-REMEMBERED-PAIRING-ENDED'},{status:403});
   if(mode==='pending'){
    mode='ready';
    return Response.json({status:'pending',expiresAt:Date.now()+60000},{status:202});
   }
   if(mode==='revoked')return Response.json({},{status:403});
   resumed=true;if((name==='verify-503'||name==='verify-401-once')&&fault===null&&ready===0)fault='/identity/context';
   return Response.json({sessionId:SESSION});
  }
  throw Error('Unexpected route '+p);
 };
 Object.defineProperties(globalThis,{
  window:{configurable:true,value:events},document:{configurable:true,value:{hidden:false,createElement:node,body:{append(){refusals++;}}}},
  location:{configurable:true,value:{origin:'http://127.0.0.1:8090',reload(){throw Error('Reload forbidden');}}},
  indexedDB:{configurable:true,value:{databases(){throw Error('IndexedDB forbidden');},open(){throw Error('IndexedDB forbidden');}}},
  webkit:{configurable:true,value:{messageHandlers:{zer0PairingKey:{postMessage:async(b:{action:string;message?:string})=>{calls.push(b.action);if(mode==='locked'||mode==='helper-mismatch')throw Error('Synthetic native unavailable');if(b.action==='state')return mode==='no-key'?null:{publicKey,sessionId:SESSION};if(b.action==='sign')return {signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,Buffer.from(b.message!))).toString('base64url')};throw Error('Unexpected native mutation '+b.action);}}}}},
  fetch:{configurable:true,writable:true,value:fetcher},
 });
 const flush=async()=>{for(let i=0;i<40;i++)await new Promise<void>(r=>setImmediate(r));};
 try{await run({proof,calls,paths,events,flush,setFault:(p:string)=>{fault=p;},setMode:(s:string)=>{mode=s;if(s==='connected')resumed=true;if(['no-session','revoked'].includes(s))resumed=false;},ready:()=>ready,refusals:()=>refusals,removedRefusals:()=>removedRefusals});}
 finally{for(const k of keys){const d=saved[k];if(d)Object.defineProperty(globalThis,k,d);else Reflect.deleteProperty(globalThis,k);}}
}
async function reconnect(f:Fixture) {
 const ready = once(f.events,'zer0:content-entry-ready',{signal:AbortSignal.timeout(5000)});
 f.events.dispatchEvent(new Event('zer0:revalidate'));
 await ready;
 await revalidateStudioAccess('content');
}
for(const [name,path] of [['session-503','/session'],['context-503','/identity/context'],['entry-503','/identity/content/entry'],['resume-network','/identity/content/resume'],['resume-503','/identity/content/resume'],['verify-503','']] as const){
 test('transient '+name+' leaves access polling able to recover and permits verified native Reconnect',async()=>fixture(name,async f=>{
  if(path)f.setFault(path);
  const error=await f.proof.initializeContentEntry().then(()=>null,(e:unknown)=>e);
  assert.ok(error instanceof Error,'the initial interrupted entry must not claim success');
  assert.equal(error instanceof f.proof.PairingRefusal,false,'transport failure must reach the existing offline shell, not latch deliberate Retry');
  f.proof.installBrowserProofFetch(globalThis);f.proof.listenForContentEntry();
  const entryCount=f.paths.filter(path=>path==='/identity/content/entry').length;
  await revalidateStudioAccess('content');
  await f.flush();
  assert.equal(f.paths.filter(path=>path==='/identity/content/entry').length,entryCount,'polling never requests new entry');
  if(studioAccess.get().phase==='no-session')await reconnect(f);
  assert.equal(studioAccess.get().phase,'allowed');assert.equal(studioAccess.get().sessionId,SESSION);
  assert.ok(f.calls.every((c:string)=>c==='state'||c==='sign'),'no key mutation or reenrollment');
  assert.equal(f.refusals(),0);assert.ok(f.paths.every((p:string)=>['/session','/health','/identity/context','/identity/content/entry','/identity/content/resume'].includes(p)),'no lifecycle or content mutation');
 }));
}
for(const mode of ['revoked','held','forbidden','locked','helper-mismatch'] as const){
 test(mode+' never becomes authorized reconnect or key replacement',async()=>fixture(mode,async f=>{
  f.setMode(mode);await f.proof.initializeContentEntry().catch(()=>undefined);
  const before=f.paths.filter((p:string)=>p==='/identity/content/resume').length;
  f.proof.installBrowserProofFetch(globalThis);
  for(let n=0;n<3;n++){await revalidateStudioAccess('content');await f.flush();}
  assert.notEqual(studioAccess.get().phase,'allowed');assert.notEqual(studioAccess.get().phase,'disabled');
  assert.equal(f.paths.filter((p:string)=>p==='/identity/content/resume').length,before,'refusal must not trigger another remembered resume');
  assert.ok(f.calls.every((c:string)=>c==='state'||c==='sign'));assert.equal(f.ready(),0);
 }));
}
test('ordinary context poll leaves re-entry to the explicit native Reconnect',async()=>fixture('native-reconnect',async f=>{
 f.proof.installBrowserProofFetch(globalThis);f.proof.listenForContentEntry();
 await revalidateStudioAccess('content');
 assert.equal(studioAccess.get().phase,'no-session');
 assert.ok(!f.paths.includes('/identity/content/entry'));
 await reconnect(f);
 assert.equal(studioAccess.get().phase,'allowed');assert.equal(f.paths.filter((p:string)=>p==='/identity/content/resume').length,1);
 assert.ok(f.calls.every((c:string)=>c==='state'||c==='sign'));assert.equal(f.refusals(),0);
}));


test('mounted ZER0 recovers ordinary signed reads after an outage in the same session', async () => fixture('mounted-transport', async f => {
 f.proof.installBrowserProofFetch(globalThis);
 f.setMode('connected');
 await revalidateStudioAccess('content');
 assert.equal(studioAccess.get().phase,'allowed');
 f.setFault('/health');
 await revalidateStudioAccess('content');
 assert.equal(studioAccess.get().phase,'unavailable');
 await revalidateStudioAccess('content');
 assert.equal(studioAccess.get().phase,'allowed');
 assert.ok(!f.paths.includes('/identity/content/entry'));
 assert.ok(!f.paths.includes('/identity/content/resume'));
 assert.ok(f.calls.every(action=>action==='state'||action==='sign'));
}));

test('one transient verification refusal after a remembered key resumes rechecks possession without replacing the key', async () => fixture('verify-401-once', async f => {
 await f.proof.initializeContentEntry();
 assert.equal(f.paths.filter(path=>path==='/identity/context').length,3);
 assert.equal(f.paths.filter(path=>path==='/identity/content/resume').length,1);
 assert.ok(f.calls.every(action=>action==='state'||action==='sign'));
 assert.equal(f.refusals(),0);
}));


test('a persistent 401 after remembered resume still pauses after one retry', async () => fixture('verify-401-stays', async f => {
 await assert.rejects(f.proof.initializeContentEntry(), error => error instanceof f.proof.PairingRefusal && error.reason==='unconfirmed');
 assert.equal(f.paths.filter(path=>path==='/identity/context').length,3);
 assert.equal(f.paths.filter(path=>path==='/identity/content/resume').length,1);
 assert.ok(f.calls.every(action=>action==='state'||action==='sign'));
 assert.equal(f.ready(),0);
}));

test('successful native revalidation removes the old pairing refusal before notifying the app', async () => fixture('refusal-overlay', async f => {
 f.proof.showEntryRefusal(true,new f.proof.PairingRefusal('synthetic','unconfirmed'));
 assert.equal(f.refusals(),1);
 f.proof.listenForContentEntry();
 const ready = once(f.events,'zer0:content-entry-ready',{signal:AbortSignal.timeout(5000)});
 f.events.dispatchEvent(new Event('zer0:revalidate'));
 await ready;
 assert.equal(f.removedRefusals(),1);
 assert.equal(f.ready(),1);
 assert.ok(f.calls.every(action=>action==='state'||action==='sign'));
}));

test('a mounted transport hiccup cannot turn an explicit session loss into credential reissue', async () => fixture('outage-then-sign-out', async f => {
 f.proof.installBrowserProofFetch(globalThis);
 f.setMode('connected');
 await revalidateStudioAccess('content');
 assert.equal(studioAccess.get().phase,'allowed');
 f.setFault('/health');
 await revalidateStudioAccess('content');
 assert.equal(studioAccess.get().phase,'unavailable');
 // The same ready service returns its generic 401 after sign-out. Its remembered
 // entry route would accept the existing key again if the client invoked it.
 f.setMode('no-session');
 for(let i=0;i<3;i++){await revalidateStudioAccess('content');await f.flush();}
 assert.equal(studioAccess.get().phase,'no-session');
 assert.ok(!f.paths.includes('/identity/content/entry'));
 assert.ok(!f.paths.includes('/identity/content/resume'));
 assert.equal(f.ready(),0);
}));

test('durable sign-out refuses re-pair even while a Pair ZER0 window is open',async()=>fixture('pairing-ended',async f=>{
 let invalidated=0;
 f.events.addEventListener('zer0:forget-draft',()=>invalidated++);
 f.setMode('pairing-ended');
 await assert.rejects(f.proof.initializeContentEntry(),error=>{
  assert.ok(error instanceof f.proof.PairingRefusal);
  assert.match(f.proof.pairingRefusalText(error),/pairing has ended.*Unlock zeroOS.*Set up new pairing.*approve/);
  return true;
 });
 assert.ok(f.calls.every(action=>action==='state'||action==='sign'));
 assert.ok(!f.paths.includes('/identity/entry/complete'));
 assert.equal(invalidated,1);
 assert.equal(f.ready(),0);
}));

for (const mode of ['outage','success','pairing-ended'] as const) {
 test('Reconnect during an active remembered-key check: '+mode, async()=>fixture('overlap-'+mode,async f=>{
  f.proof.listenForContentEntry();
  if(mode==='outage')f.setFault('/identity/content/resume');
  if(mode==='pairing-ended')f.setMode('pairing-ended');
  const ready=mode==='outage'?once(f.events,'zer0:content-entry-ready',{signal:AbortSignal.timeout(5000)}):null;
  const first=f.proof.initializeContentEntry();
  for(let i=0;i<3;i++)f.events.dispatchEvent(new Event('zer0:revalidate'));
  if(mode==='success')await first;
  else await assert.rejects(first);
  if(ready)await ready;
  await f.flush();
  assert.equal(f.paths.filter(p=>p==='/identity/content/resume').length,mode==='outage'?2:1);
  assert.equal(f.ready(),mode==='outage'?1:0);
  assert.ok(f.calls.every(a=>a==='state'||a==='sign'));
  assert.ok(!f.paths.includes('/identity/entry/complete'));
 }));
}

test('an overlapping reconnect cannot prepare a new key even during an open enrollment window',async()=>fixture('overlap-no-key',async f=>{
 f.proof.listenForContentEntry();
 f.setMode('no-key');
 f.setFault('/session');
 const first=f.proof.initializeContentEntry();
 f.events.dispatchEvent(new Event('zer0:revalidate'));
 await assert.rejects(first);
 await f.flush();
 assert.equal(f.paths.filter(p=>p==='/session').length,2);
 assert.ok(f.paths.includes('/identity/content/entry'));
 assert.ok(!f.paths.includes('/identity/entry/complete'));
 assert.ok(!f.paths.includes('/identity/content/resume'));
 assert.ok(f.calls.length>0&&f.calls.every(action=>action==='state'));
 assert.equal(f.ready(),0);
}));

for(const mode of ['locked','malformed'] as const){
 test('an overlapping Reconnect stops on '+mode+' without enrollment or repeated requests',async()=>fixture('overlap-'+mode,async f=>{
  f.proof.listenForContentEntry();
  f.setMode(mode);
  const first=f.proof.initializeContentEntry();
  f.events.dispatchEvent(new Event('zer0:revalidate'));
  await assert.rejects(first);
  await f.flush();
  assert.ok(!f.calls.includes('prepare'));
  assert.equal(f.paths.filter(p=>p==='/session').length,1);
  assert.equal(f.ready(),0);
 }));
}
test('Reconnect during pending approval shares one reservation and keeps the same key',async()=>fixture('overlap-pending',async f=>{
 f.proof.listenForContentEntry();
 f.setMode('pending');
 const first=f.proof.initializeContentEntry();
 f.events.dispatchEvent(new Event('zer0:revalidate'));
 await first;
 await f.flush();
 assert.equal(f.paths.filter(p=>p==='/identity/content/entry').length,1);
 assert.equal(f.paths.filter(p=>p==='/identity/content/resume').length,2);
 assert.ok(f.calls.every(action=>action==='state'||action==='sign'));
}));

test('an explicit end discards hidden Coding text even when the native key cannot be read',async()=>fixture('draft-clear-locked',async f=>{
 let discarded=0;
 f.events.addEventListener('zer0:forget-draft',()=>discarded++);
 f.setMode('locked');
 await f.proof.endContentPairing();
 assert.equal(discarded,1);
 assert.ok(!f.paths.some(path=>path.includes('commit')));
}));
