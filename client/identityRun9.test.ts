import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
import {studioAccess,studioContentAllowed,studioContentLease,observeStudioFetch,revalidateStudioAccess} from '../src/lib/zeroos/studioAccess';
import {availabilityFixture} from './runtimeAvailability.fixture';
import {parseRuntimeAvailability} from '../shared/contracts/runtimeAvailability';
const health=()=>Response.json({ok:true,service:'zeroos-supervisor-api'});
const ready=()=>Response.json({data:{status:'ready',context:{account:'studio',sessionId:'synthetic',writer:'ok',subcontexts:{content:true,admin:true}}}});
test('H1/L3 unprimed first render retains non-content connection chrome',()=>{
 const html=renderToStaticMarkup(createElement(ZER0Shell));
 assert.match(html,/Skip to conversation/);assert.match(html,/Waiting for zeroOS/);assert.doesNotMatch(html,/content paused|trusted local controller|sign-in has ended/i);
});
test('H1 unresolved state fences content requests and hydration leases',async()=>{
 assert.equal(studioContentAllowed(),false);assert.equal(studioContentLease()(),false);
 let calls=0;const target={fetch:(async()=>{calls++;return Response.json({private:'content'});}) as typeof fetch};const restore=observeStudioFetch(target);
 try{await assert.rejects(target.fetch('http://127.0.0.1:8787/conversations'));assert.equal(calls,0);}finally{restore();}
});
test('M1 business refusal preserves caller body and unrelated response, with no generation change',async()=>{
 const saved=globalThis.fetch;let release!:()=>void;const wait=new Promise<void>(r=>{release=r;});
 globalThis.fetch=(async input=>{const p=new URL(String(input)).pathname;if(p==='/session')return new Response(null,{status:204});if(p==='/health')return health();if(p==='/identity/context')return ready();throw new Error(p);}) as typeof fetch;
 const target={fetch:(async input=>{if(String(input).endsWith('/permissions/check'))return Response.json({ok:false,code:'PE_REFUSED',error:{message:'Root not allowed by PE.'}},{status:403});await wait;return Response.json({saved:'synthetic'});}) as typeof fetch};
 try{await revalidateStudioAccess();const restore=observeStudioFetch(target);try{
 const generation=studioAccess.get().generation;const inflight=target.fetch('http://127.0.0.1:8787/conversations').then(r=>r.json());
 const refusal=await target.fetch('http://127.0.0.1:8787/permissions/check',{method:'POST'});assert.equal(refusal.status,403);assert.deepEqual(await refusal.json(),{ok:false,code:'PE_REFUSED',error:{message:'Root not allowed by PE.'}});
 release();assert.deepEqual(await inflight,{saved:'synthetic'});assert.equal(studioAccess.get().generation,generation);assert.equal(studioAccess.get().phase,'allowed');
 }finally{release();restore();}}finally{globalThis.fetch=saved;}
});
test('M2 optional unknown is accepted while required core unknown refuses',()=>{
 const body={...availabilityFixture,lifecycle:'ready',acceptingAIRequests:true,runtime:{...availabilityFixture.runtime,visionLoaded:null,imageLoaded:null}};
 assert.equal(parseRuntimeAvailability(body).runtime.visionLoaded,null);
 for(const key of ['state','loaded'])assert.throws(()=>parseRuntimeAvailability({...body,runtime:{...body.runtime,[key]:undefined}}));
});
test('M1 launcher and malformed refusals stay unchanged; only Identity code invalidates access',async()=>{
 const saved=globalThis.fetch;
 globalThis.fetch=(async input=>String(input).endsWith('/session')?new Response(null,{status:204}):String(input).endsWith('/health')?health():ready()) as typeof fetch;
 try{
  await revalidateStudioAccess();
  for(const response of [Response.json({code:'ZEROOS-SESSION-001',error:{message:'Launcher session ended'}},{status:401}),new Response('not JSON',{status:403}),new Response('x'.repeat(5000),{status:403})]){
   const target:{fetch:typeof fetch}={fetch:async()=>response};const restore=observeStudioFetch(target);const generation=studioAccess.get().generation;
   try{assert.equal(await target.fetch('http://127.0.0.1:8787/conversations'),response);assert.equal(studioAccess.get().generation,generation);assert.equal(studioAccess.get().phase,'allowed');}finally{restore();}
  }
  const target:{fetch:typeof fetch}={fetch:async()=>Response.json({code:'ZEROOS-IDENTITY-CONTENT'},{status:403})};const restore=observeStudioFetch(target);const generation=studioAccess.get().generation;
  try{await assert.rejects(target.fetch('http://127.0.0.1:8787/conversations'),/access changed/);assert.ok(studioAccess.get().generation>generation);await revalidateStudioAccess();}finally{restore();}
 }finally{globalThis.fetch=saved;}
});
test('H1 unavailable or launcher context refusal never establishes disabled or Identity-held',async()=>{
 const {interpretStudioContext}=await import('../src/lib/zeroos/studioAccess');
 for(const status of [401,403,503]){const view=interpretStudioContext(status,{reason:'ZEROOS-SESSION-001'});assert.equal(view.enabled,false);assert.equal(view.phase,'unavailable');assert.doesNotMatch(view.message,/Studio|sign-in|trusted local controller/);}
});
test('a missing launcher session can show closed recovery metadata and cannot retain a stale allowed view',async()=>{
 const saved=globalThis.fetch;
 let mode:'allowed'|'closed'|'transport'='allowed';
 globalThis.fetch=async input=>{
  const pathname=new URL(String(input)).pathname;
  if(pathname==='/session')return new Response(null,{status:mode==='allowed'?204:401});
  if(pathname==='/health')return health();
  if(pathname==='/identity/context'){
   if(mode==='allowed')return ready();
   if(mode==='closed')return Response.json({data:{status:'unavailable',state:'uninitialized'}});
   throw new Error('Synthetic transport loss');
  }
  throw new Error('Unexpected recovery request');
 };
 try{
  await revalidateStudioAccess();
  assert.equal(studioAccess.get().phase,'allowed');
  mode='transport';
  await revalidateStudioAccess('all',{retainPresentationOnTransportLoss:true});
  assert.equal(studioAccess.get().phase,'unavailable');
  assert.equal(studioContentAllowed(),false);
  mode='closed';
  await revalidateStudioAccess();
  assert.equal(studioAccess.get().enabled,true);
  assert.equal(studioAccess.get().phase,'unavailable');
  assert.equal(studioAccess.get().reachable,true);
  assert.equal(studioContentAllowed(),false);
 }finally{globalThis.fetch=saved;}
});
test('N3 a paused session renders the "Content paused" heading and never the old paused wording',async()=>{
 const oldPaused=new RegExp(['Stu','dio',' content paused'].join(''),'i');
 const saved=globalThis.fetch;
 globalThis.fetch=(async input=>{const p=new URL(String(input)).pathname;if(p==='/session')return new Response(null,{status:204});if(p==='/health')return health();if(p==='/identity/context')return Response.json({code:'ZEROOS-IDENTITY-001'},{status:401});throw new Error(p);}) as typeof fetch;
 try{
  await revalidateStudioAccess();assert.equal(studioAccess.get().phase,'no-session');assert.equal(studioAccess.get().enabled,true);
  const html=renderToStaticMarkup(createElement(ZER0Shell));
  assert.match(html,/<h1>Content paused<\/h1>/);assert.doesNotMatch(html,oldPaused);
 }finally{globalThis.fetch=saved;}
});
