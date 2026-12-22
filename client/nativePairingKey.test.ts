import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import type {BrowserProof} from '../shared/contracts/identityProof.js';
import {signBrowserRequest,clearBrowserCredential,installBrowserProofFetch,initializeContentEntry,showEntryRefusal,PairingRefusal} from '../src/lib/zeroos/browserProof.js';

// The ZER0 native bridge replaces WebCrypto/IndexedDB storage; IndexedDB must not be touched when it is present.
type Call={action:string;[k:string]:unknown};
async function withHost(origin:string,bridge:((body:Call)=>Promise<unknown>)|null,run:(calls:Call[],idb:{opened:number})=>Promise<void>){
 const g=globalThis as Record<string,unknown>;const saved={location:Object.getOwnPropertyDescriptor(g,'location'),webkit:Object.getOwnPropertyDescriptor(g,'webkit'),indexedDB:Object.getOwnPropertyDescriptor(g,'indexedDB')};
 const calls:Call[]=[],idb={opened:0};
 Object.defineProperty(g,'location',{configurable:true,value:{origin}});
 if(bridge)Object.defineProperty(g,'webkit',{configurable:true,value:{messageHandlers:{zer0PairingKey:{postMessage:(body:Call)=>{calls.push(body);return bridge(body);}}}}});
 Object.defineProperty(g,'indexedDB',{configurable:true,value:{databases:async()=>{idb.opened++;return [];},open:()=>{idb.opened++;throw Error('IndexedDB must not be used');}}});
 try{await run(calls,idb);}finally{for(const [k,d] of Object.entries(saved)){if(d)Object.defineProperty(g,k,d);else Reflect.deleteProperty(g,k);}}
}
const CONTENT='http://127.0.0.1:8090',request=()=>new Request('http://127.0.0.1:8787/identity/context?scope=content');

test('native bridge with a bound session signs the exact proof message; private key never reaches JS',async()=>{
 const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const publicKey=Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('base64url');
 let signed='';
 await withHost(CONTENT,async body=>{
  if(body.action==='state')return {publicKey,sessionId:'s_abcdefghijkl'};
  if(body.action==='sign'){signed=body.message as string;return {signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,Buffer.from(signed))).toString('base64url')};}
  throw Error('unexpected');
 },async(calls,idb)=>{
  const out=await signBrowserRequest(request());
  const proof=JSON.parse(Buffer.from(out.headers.get('x-zeroos-proof')!,'base64url').toString()) as BrowserProof;
  assert.equal(proof.sessionId,'s_abcdefghijkl');
  assert.equal(signed,JSON.stringify(['zeroos-request-v1','s_abcdefghijkl','GET',request().url,proof.at,proof.nonce,'','',proof.body]));
  assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pair.publicKey,Buffer.from(proof.signature,'base64url'),Buffer.from(signed)),true);
  assert.deepEqual(calls.map(c=>c.action),['state','sign']);
  assert.equal(idb.opened,0,'WebKit WebCrypto/IndexedDB path is not used under the native host');
 });
});
for(const [name,reply] of [['no key',null],['key without session',{publicKey:'A'.repeat(87)}]] as const){
 test(`native bridge with ${name} leaves the request unsigned (Identity OFF behaviour)`,async()=>{
  await withHost(CONTENT,async body=>{assert.equal(body.action,'state');return reply;},async(calls,idb)=>{
   const out=await signBrowserRequest(request());assert.equal(out.headers.get('x-zeroos-proof'),null);assert.deepEqual(calls.map(c=>c.action),['state']);assert.equal(idb.opened,0);
  });
 });
}
test('native bridge failure (state or sign) refuses locally, never uses IndexedDB',async()=>{
 await withHost(CONTENT,async()=>{throw Error('keychain unavailable');},async(_c,idb)=>{await assert.rejects(signBrowserRequest(request()),/keychain unavailable/);assert.equal(idb.opened,0);});
 await withHost(CONTENT,async body=>body.action==='state'?{publicKey:'A'.repeat(87),sessionId:'s_abcdefghijkl'}:{signature:'short'},async(_c,idb)=>{await assert.rejects(signBrowserRequest(request()),/signature is invalid/);assert.equal(idb.opened,0);});
});
test('bridge is ignored outside the ZER0 content origin; no stored key stays unsigned',async()=>{
 await withHost('http://127.0.0.1:8080',async()=>{throw Error('must not be called');},async(calls,idb)=>{assert.equal((await signBrowserRequest(request())).headers.get('x-zeroos-proof'),null);assert.equal(calls.length,0);assert.ok(idb.opened>0,'Chrome path still reads IndexedDB');});
});
test('no bridge (Chrome / Identity OFF): unchanged unsigned behaviour without a stored key',async()=>{
 await withHost(CONTENT,null,async(calls)=>{assert.equal((await signBrowserRequest(request())).headers.get('x-zeroos-proof'),null);assert.equal(calls.length,0);});
});
test('server-forgotten binding does not auto-pair on generic 401 and explicit entry remains refused (R6)',async()=>{
 const g=globalThis as Record<string,unknown>;const saved={fetch:Object.getOwnPropertyDescriptor(g,'fetch'),document:Object.getOwnPropertyDescriptor(g,'document')};
 const paths:string[]=[],panels:string[]=[];
 const node=()=>{const n:Record<string,unknown>={style:{},textContent:'',setAttribute(){},append(...c:unknown[]){for(const x of c)if(x&&typeof x==='object'&&'textContent' in x)panels.push(String((x as {textContent:unknown}).textContent));},focus(){},remove(){},querySelector:()=>node()};return n;};
 Object.defineProperty(g,'document',{configurable:true,value:{createElement:node,body:{append(){panels.push('panel');}}}});
 Object.defineProperty(g,'fetch',{configurable:true,writable:true,value:async(input:RequestInfo|URL)=>{const path=new URL(input instanceof Request?input.url:String(input)).pathname;paths.push(path);
  if(path==='/identity/context')return new Response('{}',{status:401});
  if(path==='/session')return new Response('{}',{status:200});
  if(path==='/identity/content/entry')return new Response(JSON.stringify({reservation:'r'.repeat(43),pairable:true,intent:'i'.repeat(43),intentExpiresAt:Date.now()+60000,expiresAt:Date.now()+60000}),{status:200});
  if(path==='/identity/content/resume')return new Response('{"ok":false}',{status:403}); // Forget: controller no longer knows the key
  throw Error('unexpected '+path);}});
 const settle=()=>new Promise(resolve=>setTimeout(resolve,50));
 try{
  await withHost(CONTENT,async body=>{
   if(body.action==='state')return {publicKey:'A'.repeat(87),sessionId:'s_abcdefghijkl'};
   if(body.action==='sign')return {signature:'B'.repeat(86)};
   if(body.action==='prepare')throw Error('This ZER0 is already paired.'); // native "paired": WindowHost shows pairedText natively
   throw Error('unexpected '+body.action);
  },async calls=>{
   installBrowserProofFetch(g as unknown as {fetch:typeof fetch});
   for(let i=0;i<3;i++)assert.equal((await (g.fetch as typeof fetch)('http://127.0.0.1:8787/identity/context?scope=content')).status,401);
   await settle();
   assert.ok(!paths.includes('/identity/content/entry'),'generic 401s do not attempt native entry');
   assert.equal(panels.filter(p=>p==='panel').length,0);
   await assert.rejects(initializeContentEntry());
   assert.equal(calls.filter(c=>c.action==='prepare').length,0,'a refused remembered resume never starts key preparation');
   assert.ok(!calls.some(c=>c.action==='bind'),'the dead binding is never silently replaced');
   for(let i=0;i<3;i++)await (g.fetch as typeof fetch)('http://127.0.0.1:8787/identity/context?scope=content');
   await settle();
   assert.equal(calls.filter(c=>c.action==='prepare').length,0);
   assert.equal(paths.filter(p=>p==='/identity/content/entry').length,1);
   assert.equal(paths.filter(p=>p==='/identity/content/resume').length,1,'one refused remembered resume, with no second ceremony');
  });
 }finally{for(const [k,d] of Object.entries(saved)){if(d)Object.defineProperty(g,k,d);else Reflect.deleteProperty(g,k);}}
});
test('page clear never asks the native bridge to delete the ZER0 key (native Local services only)',async()=>{
 await withHost(CONTENT,async()=>{throw Error('must not be called');},async(calls)=>{await clearBrowserCredential();assert.equal(calls.length,0);});
});
// t129: remembered ZER0 after a zeroOS restart resumes the helper-bound session; no prepare, no bind.
async function withContentFetch(handler:(path:string,request:Request)=>Promise<Response>|Response,run:(paths:string[])=>Promise<void>){
 const g=globalThis as Record<string,unknown>;const saved={fetch:Object.getOwnPropertyDescriptor(g,'fetch'),document:Object.getOwnPropertyDescriptor(g,'document')};const paths:string[]=[];
 const node=()=>{const n:Record<string,unknown>={style:{},textContent:'',setAttribute(){},append(){},focus(){},remove(){},querySelector:()=>node()};return n;};
 Object.defineProperty(g,'document',{configurable:true,value:{createElement:node,body:{append(){}}}});
 Object.defineProperty(g,'fetch',{configurable:true,writable:true,value:async(input:RequestInfo|URL,init?:RequestInit)=>{const request=new Request(input,init);const path=new URL(request.url).pathname;paths.push(path);return handler(path,request);}});
 try{await run(paths);}finally{for(const [k,d] of Object.entries(saved)){if(d)Object.defineProperty(g,k,d);else Reflect.deleteProperty(g,k);}}
}
async function nativeSigner(){const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);const publicKey=Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('base64url');
 return {publicKey,pair,sign:async(message:string)=>({signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,Buffer.from(message))).toString('base64url')})};}
test('t129 bound ZER0 after restart resumes with its request proof (pending then approved); never prepares or binds',async()=>{
 const s=await nativeSigner(),reservation='r'.repeat(43),sessionId='s_abcdefghijkl';let resumed=0,approved=false;const signed:string[]=[];
 await withContentFetch(async(path,request)=>{
  if(path==='/session')return new Response('{}',{status:200});
  if(path==='/identity/context')return approved?new Response(JSON.stringify({data:{status:'ready'}}),{status:200}):new Response('{}',{status:401});
  if(path==='/identity/content/entry')return new Response(JSON.stringify({reservation,pairable:false,intent:null,intentExpiresAt:null,expiresAt:Date.now()+60000}),{status:200});
  if(path==='/identity/content/resume'){
   const text=await request.text();assert.deepEqual(JSON.parse(text),{reservation,publicKey:s.publicKey,sessionId});
   const proof=JSON.parse(Buffer.from(request.headers.get('x-zeroos-proof')!,'base64url').toString()) as BrowserProof;
   assert.equal(proof.sessionId,sessionId);assert.equal(proof.body,createHash('sha256').update(text).digest('hex'),'proof body hash binds reservation, key and session');
   const message=JSON.stringify(['zeroos-request-v1',sessionId,'POST','http://127.0.0.1:8787/identity/content/resume',proof.at,proof.nonce,'application/json','',proof.body]);
   assert.ok(signed.includes(message),'helper signed exactly the request-v1 message the frozen helper permits while bound');
   assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},s.pair.publicKey,Buffer.from(proof.signature,'base64url'),Buffer.from(message)),true);
   if(++resumed===1)return new Response(JSON.stringify({status:'pending',id:'x',expiresAt:Date.now()+60000}),{status:202});
   approved=true;return new Response(JSON.stringify({sessionId}),{status:200});
  }
  throw Error('unexpected '+path);
 },async paths=>{
  await withHost(CONTENT,async body=>{
   if(body.action==='state')return {publicKey:s.publicKey,sessionId};
   if(body.action==='sign'){signed.push(body.message as string);return s.sign(body.message as string);}
   throw Error('unexpected bridge '+body.action);
  },async calls=>{
   await initializeContentEntry();
   assert.equal(resumed,2);assert.ok(!calls.some(c=>c.action==='prepare'||c.action==='bind'),'no prepare, no bind: helper binding stays');
   assert.deepEqual(paths.filter(p=>p.startsWith('/identity/')),['/identity/context','/identity/content/entry','/identity/content/resume','/identity/content/resume','/identity/context']);
  });
 });
});
test('t129 resume answered with a different session id is refused without preparing a new key',async()=>{
 const s=await nativeSigner();
 await withContentFetch(path=>{
  if(path==='/session')return new Response('{}',{status:200});
  if(path==='/identity/context')return new Response('{}',{status:401});
  if(path==='/identity/content/entry')return new Response(JSON.stringify({reservation:'r'.repeat(43),pairable:true,intent:'i'.repeat(43),intentExpiresAt:Date.now()+60000,expiresAt:Date.now()+60000}),{status:200});
  if(path==='/identity/content/resume')return new Response(JSON.stringify({sessionId:'s_zzzzzzzzzzzz'}),{status:200});
  throw Error('unexpected '+path);
 },async()=>{
  await withHost(CONTENT,async body=>{
   if(body.action==='state')return {publicKey:s.publicKey,sessionId:'s_abcdefghijkl'};
   if(body.action==='sign')return s.sign(body.message as string);
   if(body.action==='prepare')throw Error('This ZER0 is already paired.');
   throw Error('unexpected bridge '+body.action);
  },async calls=>{
   await assert.rejects(initializeContentEntry());
   assert.equal(calls.filter(c=>c.action==='prepare').length,0);assert.ok(!calls.some(c=>c.action==='bind'));
  });
 });
});

// Regression: Settings' four reads overlap a lifecycle poll. The real native
// bridge admits four queued/executing messages; a fifth must not become an
// unsigned HTTP request or a false credential-loss/reload event.
test('native Settings and polling burst all reach HTTP with distinct valid proofs',async()=>{
 const s=await nativeSigner();let pending=0,busy=0;const delivered:Request[]=[];
 await withHost(CONTENT,async body=>{
  if(pending>=4){busy++;throw Error('Pairing key is busy.');}
  pending++;
  try{await new Promise(resolve=>setTimeout(resolve,10));
   if(body.action==='state')return {publicKey:s.publicKey,sessionId:'s_abcdefghijkl'};
   if(body.action==='sign')return s.sign(body.message as string);
   throw Error('Unexpected native operation');
  }finally{pending--;}
 },async()=>{
  const target={fetch:(async(input:RequestInfo|URL)=>{delivered.push(input as Request);return new Response('{}');}) as typeof fetch};
  installBrowserProofFetch(target);
  const paths=['/permissions/managed-area','/permissions/grants','/coding/projects','/permissions/scopes','/lifecycle'];
  await Promise.all(paths.map(p=>target.fetch('http://127.0.0.1:8787'+p)));
  assert.equal(delivered.length,5);
  assert.ok(delivered.every(r=>r.headers.has('x-zeroos-proof')),'every concurrent protected request must remain signed');
  assert.equal(busy,0,'ordinary reads must stay inside native capacity');
  const nonces=new Set<string>();
  for(const r of delivered){const p=JSON.parse(Buffer.from(r.headers.get('x-zeroos-proof')!,'base64url').toString()) as BrowserProof;nonces.add(p.nonce);
   const message=JSON.stringify(['zeroos-request-v1',p.sessionId,'GET',r.url,p.at,p.nonce,'','',p.body]);
   assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},s.pair.publicKey,Buffer.from(p.signature,'base64url'),Buffer.from(message)),true);
  }
  assert.equal(nonces.size,5);
 });
});
test('native state or signature transport failure prevents HTTP dispatch',async()=>{
 for(const fail of ['state','sign'])await withHost(CONTENT,async body=>{
  if(body.action===fail)throw Error('Synthetic native transport failure');
  return {publicKey:'A'.repeat(87),sessionId:'s_abcdefghijkl'};
 },async(_calls,idb)=>{
  let sent=0;const target={fetch:(async()=>{sent++;return new Response('{}');}) as typeof fetch};installBrowserProofFetch(target);
  await assert.rejects(target.fetch(request()),/Synthetic native transport failure/);
  assert.equal(sent,0);assert.equal(idb.opened,0);
 });
});

test('native queued cancellation and saturation never dispatch unsigned or cancelled requests',async()=>{
 let release!:()=>void;const held=new Promise<void>(r=>release=r);let entered!:()=>void;const started=new Promise<void>(r=>entered=r);let states=0,sent=0;
 await withHost(CONTENT,async body=>{
  if(body.action==='state'){if(++states===1){entered();await held;}return {publicKey:'A'.repeat(87),sessionId:'s_abcdefghijkl'};}
  if(body.action==='sign')return {signature:'B'.repeat(86)};throw Error('unexpected');
 },async()=>{
  const target={fetch:(async()=>{sent++;return new Response('{}');}) as typeof fetch};installBrowserProofFetch(target);
  const first=target.fetch(request());await started;
  const controllers=Array.from({length:32},()=>new AbortController());
  const queued=controllers.map(c=>target.fetch(request(),{signal:c.signal}));
  const settled=Promise.allSettled(queued);
  await assert.rejects(target.fetch(request()),/busy/);
  controllers.forEach(c=>c.abort());
  assert.ok((await settled).every(x=>x.status==='rejected'));assert.equal(states,1);assert.equal(sent,0);
  release();await first;
  await target.fetch(request());assert.equal(sent,2,'cancelled requests never reach HTTP and capacity recovers');
 });
});
test('native active cancellation retains bridge ownership until settlement and creates fresh queued proofs',async()=>{
 let release!:()=>void;const held=new Promise<void>(r=>release=r);let entered!:()=>void;const started=new Promise<void>(r=>entered=r);let states=0;const proofs:BrowserProof[]=[];
 await withHost(CONTENT,async body=>{
  if(body.action==='state'){if(++states===1){entered();await held;}return {publicKey:'A'.repeat(87),sessionId:'s_abcdefghijkl'};}
  if(body.action==='sign')return {signature:'B'.repeat(86)};throw Error('unexpected');
 },async()=>{
  const target={fetch:(async(input:RequestInfo|URL)=>{const r=input as Request;proofs.push(JSON.parse(Buffer.from(r.headers.get('x-zeroos-proof')!,'base64url').toString()));return new Response('{}');}) as typeof fetch};installBrowserProofFetch(target);
  const abort=new AbortController(),first=target.fetch(request(),{signal:abort.signal});const rejected=assert.rejects(first,{name:'AbortError'});await started;
  abort.abort();const second=target.fetch(request());await new Promise(r=>setTimeout(r,10));assert.equal(states,1);
  const resumedAt=Date.now();release();await rejected;await second;
  assert.equal(proofs.length,1);assert.ok(proofs[0].at>=resumedAt,'proof time is created after queue admission');
 });
});
test('native waiting deadline rejects before dispatch without freeing a hung active bridge',async()=>{
 let release!:()=>void;const held=new Promise<void>(r=>release=r);let entered!:()=>void;const started=new Promise<void>(r=>entered=r);let states=0;
 await withHost(CONTENT,async body=>{
  if(body.action==='state'){if(++states===1){entered();await held;}return {publicKey:'A'.repeat(87),sessionId:'s_abcdefghijkl'};}
  return {signature:'B'.repeat(86)};
 },async()=>{
  const first=signBrowserRequest(request());await started;
  try{await assert.rejects(signBrowserRequest(request()),/wait expired/);assert.equal(states,1);}finally{release();await first;}
  assert.ok((await signBrowserRequest(request())).headers.has('x-zeroos-proof'));
 });
});
test('native cancellation during signing suppresses the completed proof before HTTP',async()=>{
 const abort=new AbortController();let sent=0;
 await withHost(CONTENT,async body=>{
  if(body.action==='state')return {publicKey:'A'.repeat(87),sessionId:'s_abcdefghijkl'};
  abort.abort();return {signature:'B'.repeat(86)};
 },async()=>{
  const target={fetch:(async()=>{sent++;return new Response('{}');}) as typeof fetch};installBrowserProofFetch(target);
  await assert.rejects(target.fetch(request(),{signal:abort.signal}),{name:'AbortError'});assert.equal(sent,0);
 });
});
test('native waiter expires at dequeue even before an overdue timer callback runs',async t=>{
 let now=0;t.mock.method(performance,'now',()=>now);
 let release!:()=>void;const held=new Promise<void>(r=>release=r);let entered!:()=>void;const started=new Promise<void>(r=>entered=r);let states=0;
 await withHost(CONTENT,async body=>{
  if(body.action==='state'){if(++states===1){entered();await held;}return {publicKey:'A'.repeat(87),sessionId:'s_abcdefghijkl'};}return {signature:'B'.repeat(86)};
 },async()=>{
  const first=signBrowserRequest(request());await started;
  const second=signBrowserRequest(request());const rejected=assert.rejects(second,/wait expired/);
  now=5100;release();await first;await rejected;assert.equal(states,1);
 });
});

test('malformed native state refuses before HTTP rather than becoming missing credentials',async()=>{await withHost(CONTENT,async()=>({publicKey:'bad',sessionId:'s_abcdefghijkl'}),async()=>{let sent=0;const target={fetch:(async()=>{sent++;return new Response('{}');}) as typeof fetch};installBrowserProofFetch(target);await assert.rejects(target.fetch(request()),/state is invalid/);assert.equal(sent,0);});});

for(const metadata of [{},{pairable:false},{pairable:true,intent:'bad',intentExpiresAt:Date.now()+60000,expiresAt:Date.now()+60000},{pairable:true,intent:'i'.repeat(43),intentExpiresAt:0,expiresAt:Date.now()+60000}]) {
 test('fresh native key is never prepared without a validated live intent '+JSON.stringify(metadata),async()=>{
  await withContentFetch(path=>{
   if(path==='/session')return new Response('{}');
   if(path==='/identity/context')return new Response('{}',{status:401});
   if(path==='/identity/content/entry')return Response.json({reservation:'r'.repeat(43),...metadata});
   throw Error('unexpected '+path);
  },async()=>await withHost(CONTENT,async body=>{if(body.action==='state')return null;throw Error('prepare must not run');},async calls=>{
   await assert.rejects(initializeContentEntry(),/Admin session is unlocked/);
   assert.equal(calls.filter(c=>c.action==='prepare').length,0);
  }));
 });
}

for(const scenario of ['false-pairable','late-intent','late-reservation','delayed-resume'] as const){
 test('pairing window guard: '+scenario,async t=>{
  let now=100000; t.mock.method(Date,'now',()=>now);
  await withContentFetch(path=>{
   if(path==='/session')return Response.json({});
   if(path==='/identity/context')return Response.json({}, {status:401});
   if(path==='/identity/content/entry')return Response.json({reservation:'r'.repeat(43),pairable:scenario!=='false-pairable',intent:'i'.repeat(43),intentExpiresAt:scenario==='late-intent'?119999:160000,expiresAt:scenario==='late-reservation'?119999:160000});
   if(path==='/identity/content/resume'){now=160001;return Response.json({}, {status:403});}
   throw Error('unexpected '+path);
  },async()=>await withHost(CONTENT,async body=>{
   if(body.action==='state')return scenario==='delayed-resume'?{publicKey:'A'.repeat(87),sessionId:'s_abcdefghijkl'}:null;
   if(body.action==='sign')return {signature:'B'.repeat(86)};
   throw Error('unexpected key preparation');
  },async calls=>{
   const reason=scenario==='delayed-resume'?'old-key':'pairing-window';
   await assert.rejects(initializeContentEntry(),(error:unknown)=>error instanceof PairingRefusal&&error.reason===reason);
   assert.ok(!calls.some(c=>c.action==='prepare'||c.action==='bind'),'no irreversible key preparation or binding');
  }));
 });
}
test('missed pairing window displays actionable instruction without exposing arbitrary errors',async()=>{
 await withContentFetch(path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return Response.json({}, {status:401});
  if(path==='/identity/content/entry')return Response.json({reservation:'r'.repeat(43),pairable:false});
  throw Error('unexpected '+path);
 },async()=>await withHost(CONTENT,async body=>{if(body.action==='state')return null;throw Error('prepare must not run');},async()=>{
  let refusal:unknown;try{await initializeContentEntry();}catch(error){refusal=error;}
  assert.ok(refusal instanceof Error);
  const text={textContent:''},button={textContent:''};
  const saved=Object.getOwnPropertyDescriptor(globalThis,'document')!;
  const node=()=>({style:{},textContent:'',setAttribute(){},append(){},focus(){},remove(){},querySelector:(selector:string)=>selector==='p'?text:button});
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:node,body:{append(){}}}});
  try{
   showEntryRefusal(true,refusal);
   assert.match(text.textContent,/Unlock it in zeroOS, then Reconnect right away/);assert.doesNotMatch(text.textContent,/Click Pair ZER0/);
   assert.doesNotMatch(text.textContent,/clock/);
   showEntryRefusal(true,new Error('private-path-or-native-error'));
   assert.doesNotMatch(text.textContent,/private-path-or-native-error/);
  }finally{Object.defineProperty(globalThis,'document',saved);}
 }));
});
