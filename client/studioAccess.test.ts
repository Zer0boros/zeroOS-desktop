import assert from 'node:assert/strict';
import test from 'node:test';
import { observeStudioFetch, pauseStudioContent, revalidateStudioAccess, studioAccess, interpretStudioContext, studioContentLease } from '../src/lib/zeroos/studioAccess.js';

for (const timing of ['headers', 'body'] as const) for (const status of [401, 403]) for (const replacement of [false, true]) {
 test(`old ${status} ${timing} cannot demote newer verified access (replacement=${replacement})`, async () => {
  const saved=globalThis.fetch;
  let sessionId=`race-${timing}-${status}-${replacement}`, checks=0;
  globalThis.fetch=async input=>{
   const pathname=new URL(String(input)).pathname;
   if(pathname==='/session')return new Response(null,{status:204});
   if(pathname==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api'});
   checks++;return Response.json({data:{status:'ready',context:{account:'studio',sessionId,writer:'ok',subcontexts:{content:true,admin:false}}}});
  };
  let deliver!:(response:Response)=>void, body!:ReadableStreamDefaultController<Uint8Array>;
  const target={fetch:async()=>new Promise<Response>(resolve=>{deliver=resolve;})} as {fetch:typeof fetch};
  const restore=observeStudioFetch(target);
  try {
   await revalidateStudioAccess();
   const pending=target.fetch('http://127.0.0.1:8787/conversations').then(()=>null,(error:unknown)=>error instanceof Error?error:new Error(String(error)));
   if(timing==='body'){
    deliver(new Response(new ReadableStream<Uint8Array>({start(controller){body=controller;}}),{status}));
    await new Promise(resolve=>setImmediate(resolve));
   }
   pauseStudioContent();if(replacement)sessionId+='-new';await revalidateStudioAccess();
   const generation=studioAccess.get().generation, priorChecks=checks;
   if(timing==='headers')deliver(Response.json({code:'ZEROOS-IDENTITY-CONTENT'},{status}));
   else{body.enqueue(new TextEncoder().encode(JSON.stringify({code:'ZEROOS-IDENTITY-CONTENT'})));body.close();}
   assert.match((await pending)?.message??'',/access changed/);
   assert.equal(studioAccess.get().phase,'allowed');assert.equal(studioAccess.get().generation,generation);
   assert.equal(studioAccess.get().sessionId,sessionId);assert.equal(checks,priorChecks);
  }finally{await revalidateStudioAccess();restore();globalThis.fetch=saved;}
 });
}
test('B1 response already at headers cannot deliver a body after access generation changes', async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async input=>String(input).endsWith('/health')?Response.json({ok:true,service:'zeroos-supervisor-api'}):Response.json({data:{status:'ready',context:{account:'studio',sessionId:'synthetic',writer:'ok',subcontexts:{content:true,admin:true}}}});
 try {
  await revalidateStudioAccess();assert.equal(studioAccess.get().phase,'allowed');
  let complete!:(v:unknown)=>void;
  const response=Response.json({});response.json=()=>new Promise(resolve=>{complete=resolve;});
  const target={fetch:async()=>response} as {fetch:typeof fetch};const restore=observeStudioFetch(target);
  try{const received=await target.fetch('http://127.0.0.1:8787/conversations');const body=received.json();pauseStudioContent();complete({secret:'stale synthetic body'});await assert.rejects(body,/access changed/);}finally{restore();}
 }finally{globalThis.fetch=original;}
});
test('B1 stream and cloned body cannot cross a paused generation; multiple views share the transport fence',async()=>{
 const original=globalThis.fetch;globalThis.fetch=async input=>String(input).endsWith('/health')?Response.json({ok:true,service:'zeroos-supervisor-api'}):Response.json({data:{status:'ready',context:{account:'studio',sessionId:'next',writer:'ok',subcontexts:{content:true,admin:false}}}});
 try{
  await revalidateStudioAccess();let writer!:ReadableStreamDefaultController<Uint8Array>;
  const target={fetch:async()=>new Response(new ReadableStream<Uint8Array>({start(c){writer=c;}}))} as {fetch:typeof fetch};
  const off1=observeStudioFetch(target),off2=observeStudioFetch(target);
  try{const response=await target.fetch('http://127.0.0.1:8787/conversations');const clone=response.clone();const body=clone.text();const read=response.body!.getReader().read();pauseStudioContent();writer.enqueue(new TextEncoder().encode('stale'));writer.close();await assert.rejects(body,/access changed/);await assert.rejects(read,/access changed/);}finally{off2();off1();}
 }finally{globalThis.fetch=original;}
});

test('B1 only explicit successful disabled context disables Identity presentation',()=>{
 for(const status of [401,403,404,503])assert.equal(interpretStudioContext(status,{status:'unavailable',state:'disabled'}).phase,'unavailable');
 assert.equal(interpretStudioContext(200,{status:'unavailable',state:'disabled'}).enabled,false);
 assert.equal(interpretStudioContext(200,{}).phase,'unavailable');
});
test('B1 wrong service/offline stay unavailable; session replacement invalidates an earlier commit lease',async()=>{
 const original=globalThis.fetch;let sessionId='first';let health:unknown={ok:true,service:'zeroos-supervisor-api'};
 globalThis.fetch=async input=>String(input).endsWith('/health')?Response.json(health):Response.json({data:{status:'ready',context:{account:'studio',sessionId,writer:'ok',subcontexts:{content:true,admin:false}}}});
 try{
  await revalidateStudioAccess();const valid=studioContentLease();assert.equal(valid(),true);sessionId='replacement';await revalidateStudioAccess();assert.equal(valid(),false);assert.equal(studioAccess.get().phase,'allowed');
  health={ok:true,service:'wrong'};await revalidateStudioAccess();assert.equal(studioAccess.get().phase,'unavailable');assert.equal(studioAccess.get().reachable,false);
  globalThis.fetch=async()=>{throw Error('Synthetic offline');};await revalidateStudioAccess();assert.equal(studioAccess.get().enabled,false);assert.equal(studioAccess.get().phase,'unavailable');assert.equal(studioAccess.get().reachable,false);
 }finally{globalThis.fetch=original;}
});

for (const state of ['uninitialized', 'unreadable', 'closed']) test(`N1 known ${state} keeps recovery reachable while fencing content`, async () => {
 const saved = globalThis.fetch;
 globalThis.fetch = async input => String(input).endsWith('/session') ? new Response(null, {status:204}) : String(input).endsWith('/health') ? Response.json({ok:true,service:'zeroos-supervisor-api'}) : Response.json({data:{status:'unavailable',state,reason:'Identity is unavailable.'}});
 try {
  await revalidateStudioAccess();
  assert.equal(studioAccess.get().enabled, true, 'known enabled failure must select the real recovery shell');
  assert.equal(studioAccess.get().phase, 'unavailable'); assert.equal(studioAccess.get().reachable, true);
  assert.match(studioAccess.get().message, /Identity|identity|sign-in/);
  assert.equal(studioContentLease()(), false);
  let calls = 0; const target = {fetch:async () => {calls++; return Response.json({private:'SYNTHETIC'});}} as {fetch:typeof fetch}; const restore=observeStudioFetch(target);
  try {await assert.rejects(target.fetch('http://127.0.0.1:8787/conversations'));assert.equal(calls,0);} finally {restore();}
 } finally {globalThis.fetch=saved;}
});
test('N1 unknown or malformed availability never establishes enabled recovery or disabled content', () => {
 for(const state of ['unknown','ready','',undefined]) {
  const result=interpretStudioContext(200,{status:'unavailable',state});assert.equal(result.enabled,false);assert.equal(result.phase,'unavailable');
 }
 for(const status of [401,403,503]) for(const state of ['uninitialized','unreadable','closed']) assert.equal(interpretStudioContext(status,{status:'unavailable',state}).enabled,false);
 for(const state of ['uninitialized','unreadable','closed']) assert.equal(interpretStudioContext(200,{status:'ready',state}).enabled,false);
});

test('System access transport hiccup retains the same presentation identity without granting content', async t => {
 const original = globalThis.fetch;
 t.mock.timers.enable({apis:['setTimeout']});
 let context:'ready'|'offline'|'503'|'revoked'|'bad-service' = 'ready';
 globalThis.fetch = async input => {
  const url = new URL(String(input));
  if (url.pathname === '/session') return new Response(null,{status:204});
  if (url.pathname === '/health') {
   if (context === 'offline') throw new TypeError('Synthetic network interruption');
   return Response.json({ok:true,service:context==='bad-service'?'foreign':'zeroos-supervisor-api'});
  }
  if (context === 'revoked') return Response.json({code:'ZEROOS-IDENTITY-001'},{status:401});
  if (context === '503') return new Response(null,{status:503});
  return Response.json({data:{status:'ready',context:{context:'admin',account:'studio',sessionId:'system-reconnect',writer:'ok',subcontexts:{content:true,admin:true}}}});
 };
 const recheck = () => revalidateStudioAccess('all', { retainPresentationOnTransportLoss: true });
 const target = {fetch:async () => Response.json({data:'synthetic'})} as {fetch:typeof fetch};
 const restore = observeStudioFetch(target);
 try {
  await recheck();
  const lease = studioContentLease();
  const received = await target.fetch('http://127.0.0.1:8787/conversations');
  assert.ok(lease());
  context = 'offline';
  await recheck();
  assert.equal(studioAccess.get().phase,'reconnecting');
  assert.equal(studioAccess.get().sessionId,'system-reconnect');
  assert.equal(studioAccess.get().reachable,false);
  assert.equal(lease(),false);
  await assert.rejects(received.json(),/access changed/);
  await assert.rejects(target.fetch('http://127.0.0.1:8787/conversations'),/Content is paused/);
  context = 'ready';
  await recheck();
  assert.equal(studioAccess.get().phase,'allowed');
  assert.ok(studioContentLease()());

  context = '503';
  await recheck();
  assert.equal(studioAccess.get().phase,'reconnecting');
  t.mock.timers.tick(9000);
  await recheck();
  t.mock.timers.tick(1000);
  assert.equal(studioAccess.get().phase,'unavailable','the first failure fixes the deadline');
  assert.equal(studioAccess.get().sessionId,undefined);

  context = 'ready'; await recheck();
  context = 'offline'; await recheck();
  context = 'revoked'; await recheck();
  assert.equal(studioAccess.get().phase,'no-session');
  assert.equal(studioAccess.get().sessionId,undefined);
  context = 'ready'; await recheck();
  context = 'bad-service'; await recheck();
  assert.equal(studioAccess.get().phase,'unavailable');
  assert.equal(studioAccess.get().sessionId,undefined);
 } finally { restore(); globalThis.fetch=original; }
});
