import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createIdentityRuntime, initializeIdentityStore } from './identity.js';
import { startIdentityServer, syntheticHostEntryAuthority } from './identity.fixture.js';
import { handleStatus } from './routes/lifecycle.js';
import { ProductClient } from '../src/zer0/api/productClient.js';
import { ConnectionClient } from '../src/zer0/api/connection.js';
const lifetimes = { admin: { idleMs: 60000, absoluteMs: 600000 }, personal: { idleMs: 60000, absoluteMs: 600000 } };
test('B1/W1 real content-only ZER0 clients use guarded availability; detailed Admin stays refused', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'availability-'));
  await initializeIdentityStore(directory);
  const runtime = createIdentityRuntime({ directory, lifetimes, listenerAudience: 'host-local', hostEntryAuthority: syntheticHostEntryAuthority });
  await runtime.open();
  const host = await runtime.issueHostSession({ description: 'synthetic ZER0 [content-only]' });
  const server = await startIdentityServer({runtime, launcherSecret:'synthetic', ordinary:async context=>{
    if(context.url.pathname==='/health') return context.sendJson(context.res,200,{ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
    if(context.url.pathname==='/session'){context.res.writeHead(204);context.res.end();return;}
    if(!await handleStatus({...context,sessionSecret:'synthetic',streamUpload:async()=>0})) context.sendJson(context.res,404,{ok:false});
  }});
 const requestFetch:typeof fetch=(input,init)=>{
   const target=new URL(String(input));
   return fetch(server.base+target.pathname+target.search,{...init,headers:{...init?.headers,Origin:'http://127.0.0.1:8080','X-ZeroOS-Session':server.launcherSecret,Cookie:`zeroos_identity=${host.token}`}});
 };
  try {
    for(const route of ['/lifecycle/status','/ai-runtime/status','/ai-runtime/capabilities']) assert.equal((await requestFetch('http://127.0.0.1:8787'+route)).status,403);
    const response=await requestFetch('http://127.0.0.1:8787/runtime/availability');assert.equal(response.status,200);
    const body=await response.json(); assert.deepEqual(Object.keys(body).sort(),['acceptingAIRequests','lifecycle','runtime','schemaVersion']);
    assert.deepEqual(Object.keys(body.runtime).sort(),['codingLoaded','codingMatchesModel','codingModel','imageAvailable','imageLoaded','loaded','model','provider','runtime','state','visionLoaded']);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const explicit = await requestFetch('http://127.0.0.1:8787/runtime/availability?schema=2');
    assert.equal(explicit.status, 200);
    assert.equal(explicit.headers.get('cache-control'), 'no-store');
    const {parseRuntimeAvailabilityV2} = await import('../shared/contracts/runtimeAvailability.js');
    const observation = parseRuntimeAvailabilityV2(await explicit.json());
    assert.deepEqual(observation.service, {lifecycle: 'off', admission: 'closed'});
    assert.equal(observation.chat.readiness, 'unknown');
    assert.equal(observation.codingSharesChat, null);
    for (const search of ['?schema=3', '?schema=2&schema=1']) {
      assert.equal((await requestFetch('http://127.0.0.1:8787/runtime/availability'+search)).status, 503);
    }

    assert.equal((await new ProductClient(requestFetch).connect()).lifecycle,'off');
    assert.equal((await new ProductClient(requestFetch).lifecycle()).lifecycle,'off');
    assert.equal((await new ConnectionClient(requestFetch).read()).eligible,false);
    await runtime.applyRestoreHold('Synthetic restore');
    for (const query of ['', '?schema=2']) {
      const refused=await requestFetch('http://127.0.0.1:8787/runtime/availability'+query);
      assert.equal(refused.status,403);
      const refusedBody=await refused.json();
      assert.equal(Object.hasOwn(refusedBody,'runtime'),false);
      assert.equal(Object.hasOwn(refusedBody,'service'),false);
    }
  } finally {await server.close();await runtime.close({timeoutMs:100});}
});
test('ZER0 requests schema 2 and observes distinct Coding residency without granting eligibility', async () => {
  const {unobservedModelReadiness: unknown} = await import('../shared/contracts/runtimeAvailability.js');
  const view = {schemaVersion: 2, service: {lifecycle: 'ready', admission: 'open'}, chat: {...unknown, selection: 'unset'},
    reasoning: 'unknown', coding: {model: 'coding fixture', selection: 'assigned', compatibility: 'supported',
      fit: 'fits', admission: 'admitted', residency: 'loaded', readiness: 'ready'},
    research: unknown, vision: unknown, image: unknown, tester: 'idle', codingSharesChat: null};
  const calls: URL[] = [];
  const client = new ConnectionClient(async url => { calls.push(new URL(String(url))); return Response.json(view); });
  const result = await client.read();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].search, '?schema=2');
  assert.equal(result.eligible, false);
  assert.equal(result.selection, null);
  assert.equal(result.observation?.loaded, false);
  assert.equal(result.observation?.codingLoaded, true);
  assert.equal(result.observation?.codingModel, 'coding fixture');
  assert.match(result.reason, /qualification pending/);
  assert.doesNotMatch(result.reason, /Coding model unavailable/);
});

test('availability is closed and refuses non-string canonical enums',async()=>{
 const {runtimeAvailability}=await import('./supervisor.js');
 const {parseRuntimeAvailability}=await import('../shared/contracts/runtimeAvailability.js');
 const valid=runtimeAvailability();
 assert.throws(()=>parseRuntimeAvailability({...valid,lifecycle:['ready']}));
 assert.throws(()=>parseRuntimeAvailability({...valid,runtime:{...valid.runtime,state:['ready']}}));
});

test('availability delayed delivery is fenced and disabled composition retains launcher guard',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'availability-delivery-'));await initializeIdentityStore(directory);
 const runtime=createIdentityRuntime({directory,lifetimes,listenerAudience:'host-local',hostEntryAuthority:syntheticHostEntryAuthority});await runtime.open();
 const host=await runtime.issueHostSession({description:'synthetic'});runtime.revokeAdmin(host.sessionId);
 let entered!:()=>void,release!:()=>void;const arrived=new Promise<void>(r=>{entered=r;});const wait=new Promise<void>(r=>{release=r;});let delay=true;
 const server=await startIdentityServer({runtime,launcherSecret:'synthetic',ordinary:async context=>{if(delay){entered();await wait;}await handleStatus({...context,sessionSecret:'synthetic',streamUpload:async()=>0});}});
 const headers={Origin:'http://127.0.0.1:8080','X-ZeroOS-Session':server.launcherSecret,Cookie:`zeroos_identity=${host.token}`};
 try{
  const response=fetch(server.base+'/runtime/availability',{headers});await arrived;runtime.suspendHost();release();await assert.rejects(response);
  delay=false;const disabled=createIdentityRuntime({directory:null,listenerAudience:'host-local'});server.swap(disabled);
  assert.equal((await fetch(server.base+'/runtime/availability',{headers})).status,200);
  assert.equal((await fetch(server.base+'/runtime/availability',{headers:{Origin:headers.Origin}})).status,401);
  assert.equal((await fetch(server.base+'/runtime/availability',{headers:{...headers,Origin:'https://wrong.invalid'}})).status,403);
 }finally{release();await server.close();await runtime.close({timeoutMs:100});}
});
test('availability preserves content after Admin expiry',async()=>{
 let now=1000;const directory=await fs.mkdtemp(path.join(os.tmpdir(),'availability-audience-'));await initializeIdentityStore(directory);
 const runtime=createIdentityRuntime({directory,now:()=>now,lifetimes:{admin:{idleMs:10,absoluteMs:20},personal:{idleMs:10000,absoluteMs:20000}},listenerAudience:'host-local',hostEntryAuthority:syntheticHostEntryAuthority});await runtime.open();
 const host=await runtime.issueHostSession({description:'synthetic'});now+=21;
 const {admitIdentityRoute}=await import('./identityAdmission.js');
 const overview = new URL('/lifecycle/status?codingEngine=1', 'http://127.0.0.1');
 assert.equal(admitIdentityRoute(runtime,'GET',overview.pathname,host.token).status,403);
 const content=admitIdentityRoute(runtime,'GET','/runtime/availability',host.token);assert.equal(content.status,200);content.ticket?.release();await runtime.close({timeoutMs:100});
});
test('availability closed metadata excludes paths, URLs, extra diagnostics and invalid facts',async()=>{
 const {runtimeAvailability}=await import('./supervisor.js');const {parseRuntimeAvailability,availabilityLabel}=await import('../shared/contracts/runtimeAvailability.js');const valid=runtimeAvailability();
 for(const value of ['/private/model','~/model','https://model.invalid/x','token=secret','x\ny','x'.repeat(1025)])assert.equal(availabilityLabel(value),null);
 for(const patch of [{diagnostics:{}},{schemaVersion:true},{acceptingAIRequests:1},{runtime:{...valid.runtime,loaded:undefined}},{runtime:{...valid.runtime,model:'/private/model'}},{runtime:{...valid.runtime,secret:'x'}}])assert.throws(()=>parseRuntimeAvailability({...valid,...patch}));
 assert.equal(availabilityLabel('namespace/model-1'),'namespace/model-1');
});

// Optional failures in mlxRuntime deliberately leave these residency facts undefined.
test('M2 actual Supervisor projection keeps unknown optional residency and refuses missing core',async t=>{
 const {localMlxProvider}=await import('./modelProvider.js');
 const {runtimeAvailability}=await import('./supervisor.js');
 const original=localMlxProvider.status();
 t.mock.method(localMlxProvider,'status',()=>({...original,visionLoaded:undefined,imageLoaded:undefined}));
 const value=runtimeAvailability();assert.equal(value.runtime.visionLoaded,null);assert.equal(value.runtime.imageLoaded,null);
 await assert.rejects(new ConnectionClient(async()=>Response.json(value)).read(), /availability unavailable/);
 t.mock.method(localMlxProvider,'status',()=>({...original,loaded:undefined}));
 assert.throws(()=>runtimeAvailability(),/availability unavailable/);
});

test('dashboard engine is explicitly requested on the Admin read and absent from content availability', async () => {
  const run = async (path: string) => {
    let result: Record<string, unknown> = {};
    const handled = await handleStatus({req:{method:'GET'}, url: new URL(path,'http://127.0.0.1'), res:{},
      sendJson: (_res: unknown, status: number, value: Record<string, unknown>) => {
        assert.equal(status, 200); result = value;
      }} as never);
    assert.equal(handled, true);
    return result;
  };
  const ordinary = await run('/lifecycle/status');
  assert.ok(!Object.hasOwn(ordinary.codingInference as object, 'engine'));
  const overview = (await run('/lifecycle/status?codingEngine=1')).codingInference;
  assert.deepEqual(overview, {...ordinary.codingInference as object, engine: null});
  const content = await run('/runtime/availability?codingEngine=1');
  assert.ok(!Object.hasOwn(content, 'codingInference'));
});
