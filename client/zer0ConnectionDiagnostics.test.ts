import {availabilityFixture, connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import {ProductClient} from '../src/zer0/api/productClient';
import {NavigationController} from '../src/zer0/state/presentation';
import {connectionProjection,connectionSummary,copySanitizedDiagnostics,diagnosticClockPending,parseNativeStartup,sanitizedDiagnostics,operationalTitle} from '../src/zer0/state/connectionDiagnostics';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement} from 'react';
import {ConnectionDiagnostics} from '../src/zer0/context/ConnectionDiagnostics';

test('pending bootstrap exposes the actual session stage before it completes',async()=>{
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  let session=false;
  const client=new ProductClient(async input=>{
    const path=new URL(String(input)).pathname;
    if(path==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
    if(path==='/session'){session=true;await held;return new Response(null,{status:204});}
    if(path==='/runtime/availability')return Response.json(connectedAvailabilityFixture('off', false));
    return Response.json({ok:true,data:{items:[],nextCursor:null}});
  });
  const nav=new NavigationController(client),flight=nav.connect();
  while(!session)await new Promise(resolve=>setImmediate(resolve));
  try {
    const diagnostic=(nav.getSnapshot().connection as unknown as {diagnostics?:{stage:string;verified:string}}).diagnostics;
    assert.equal(diagnostic?.stage,'session');
    assert.equal(diagnostic?.verified,'api');
  } finally {release();await flight;}
  assert.equal(nav.getSnapshot().connection.status,'online');
});

for(const lifecycle of ['off','starting','ready','active','startup_failed','recovery'])test(`protected ${lifecycle} is connected independently of model or product activation`,async()=>{
  let now=1000;const calls:string[]=[];
  const nav=new NavigationController(new ProductClient(async(input,init)=>{
    assert.equal(init?.method,'GET');const path=new URL(String(input)).pathname;calls.push(path);now+=600;
    if(path==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
    if(path==='/session')return new Response(null,{status:204});
    if(path==='/runtime/availability')return Response.json(connectedAvailabilityFixture(lifecycle, lifecycle==='ready'||lifecycle==='active'));
    return Response.json({ok:false,code:'NOT_ACTIVATED'},{status:409});
  }),undefined,()=>now);
  await Promise.all([nav.connect(),nav.connect()]);
  const p=connectionProjection(nav.getSnapshot(),{eligible:false,selection:null,model:'private model name',reason:'private reason',observation:{...availabilityFixture.runtime,model:'private model name',runtime:'private runtime',provider:null,state:'stopped',loaded:false,codingModel:'private model name',codingLoaded:false}},now);
  assert.equal(p.status,'online');assert.equal(p.session,'verified');assert.equal(p.lifecycle,lifecycle);assert.equal(p.model,'unavailable');assert.equal(p.product,'not_activated');assert.equal(p.stage,'workspaces');assert.equal(p.elapsedSeconds,2);
  assert.equal(connectionProjection(nav.getSnapshot(),null,now+100000).elapsedSeconds,2,'terminal duration freezes');
  assert.deepEqual(calls,['/health','/session','/runtime/availability','/coding/product/workspaces']);
  const text=sanitizedDiagnostics(p,null);assert.ok(!text.includes('private'));assert.ok(text.includes('Coding qualification pending'));
  const html=renderToStaticMarkup(createElement(ConnectionDiagnostics,{value:p,native:null}));
  assert.ok(html.includes(operationalTitle(lifecycle)));assert.ok(html.includes('Copy Sanitized Diagnostics'));
  if(lifecycle==='off')assert.ok(html.includes('existing browser lifecycle interface'));
});

for(const status of [401,403])test(`session refusal ${status} preserves the failed stage and safe HTTP facts`,async()=>{
  const nav=new NavigationController(new ProductClient(async input=>new URL(String(input)).pathname==='/health'?Response.json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}):new Response(null,{status})));
  await nav.connect();const p=connectionProjection(nav.getSnapshot(),null);
  assert.equal(p.stage,'session');assert.equal(p.code,'AUTHORITY_DENIED');assert.equal(p.httpStatus,status);assert.equal(p.session,'failed');assert.equal(p.lifecycle,'unknown');
  assert.ok(connectionSummary(p,null).includes('Connection unverified'));assert.ok(!connectionSummary(p,null).includes('Backend offline'));
});

test('unknown service never becomes an authenticated observation; missing diagnostics remain Unknown',async()=>{
  const nav=new NavigationController(new ProductClient(async()=>Response.json({ok:true,service:'foreign',launcherSessionValid:true})));
  assert.equal(connectionProjection(nav.getSnapshot(),null).session,'unknown');await nav.connect();
  const p=connectionProjection(nav.getSnapshot(),null);assert.equal(p.backend,'unknown');assert.equal(p.lifecycle,'unknown');assert.equal(p.stage,'health');assert.equal(p.code,'UNKNOWN_SERVICE');
});

test('native read remains visible outside the popover and cannot imply Supervisor or model readiness',()=>{
  const nav=new NavigationController(),p=connectionProjection(nav.getSnapshot(),null);
  const native=parseNativeStartup({version:2,operation:'reconnect',phase:'checking',pending:true,elapsedSeconds:29,code:'NONE',frontend:'ready'});
  assert.ok(native);assert.equal(connectionSummary(p,native),'Checking local services · 29s elapsed');
  assert.equal(p.session,'unknown');assert.equal(p.model,'unknown');
  const html=renderToStaticMarkup(createElement(ConnectionDiagnostics,{value:p,native}));assert.ok(html.includes('checking'));assert.ok(html.includes('29s'));assert.ok(!html.includes('100%'));
});

test('diagnostic copy accepts only closed projected fields and reports unavailable clipboard honestly',async()=>{
  const p=connectionProjection(new NavigationController().getSnapshot(),null);
  const malicious={...p,code:'secret cookie',stage:'/Users/Owner/private',lifecycle:'private prompt',model:'Bearer secret',httpStatus:NaN,elapsedSeconds:Infinity} as unknown as typeof p;
  let copied='';assert.equal(await copySanitizedDiagnostics(async text=>{copied=text;},malicious,null),true);
  for(const secret of ['secret','private','Bearer','Owner'])assert.ok(!copied.includes(secret));
  assert.equal(await copySanitizedDiagnostics(undefined,p,null),false);
  assert.equal(await copySanitizedDiagnostics(async()=>{throw Error('private clipboard failure');},p,null),false);
  assert.equal(parseNativeStartup({version:2,operation:'reconnect',phase:'checking',pending:true,elapsedSeconds:1,code:'NONE',frontend:'ready',command:'start'}),null);
});

test('protected-session loss is stale and the existing reconnect recovers without submitting a draft',async()=>{
  let denied=false,now=0;
  const nav=new NavigationController(new ProductClient(async input=>{
    const path=new URL(String(input)).pathname;
    if(path==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
    if(path==='/session')return new Response(null,{status:204});
    if(path==='/runtime/availability'){now+=2000;return denied?Response.json({ok:false},{status:401}):Response.json(connectedAvailabilityFixture('off', false));}
    return Response.json({ok:true,data:{items:[],nextCursor:null}});
  }),undefined,()=>now);
  nav.setDraft('retained unsent text');await nav.connect();now+=90000;denied=true;await nav.refreshLifecycle();
  let p=connectionProjection(nav.getSnapshot(),null);assert.equal(p.session,'failed');assert.equal(p.lifecycle,'unknown');assert.equal(p.stage,'lifecycle');
  assert.equal(p.elapsedSeconds,2,'failed refresh measures its own read rather than previous handshake or waiting gap');
  denied=false;await nav.refreshLifecycle();p=connectionProjection(nav.getSnapshot(),null);assert.equal(p.session,'verified');assert.equal(p.lifecycle,'off');assert.equal(nav.getSnapshot().draft,'retained unsent text');
});

test('elapsed observation remains pending during delayed product read after authentication succeeds',async()=>{
  let release!:()=>void,product=false,now=0;const held=new Promise<void>(resolve=>{release=resolve;});
  const nav=new NavigationController(new ProductClient(async input=>{
    const path=new URL(String(input)).pathname;
    if(path==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
    if(path==='/session')return new Response(null,{status:204});
    if(path==='/runtime/availability')return Response.json(connectedAvailabilityFixture('off', false));
    product=true;await held;return Response.json({ok:true,data:{items:[],nextCursor:null}});
  }),undefined,()=>now);
  const flight=nav.connect();while(!product)await new Promise(resolve=>setImmediate(resolve));
  try{now=17000;assert.equal(nav.getSnapshot().connection.status,'online');assert.equal(diagnosticClockPending(nav.getSnapshot().connection),true);assert.equal(connectionProjection(nav.getSnapshot(),null,now).elapsedSeconds,17);}finally{release();await flight;}
  assert.equal(diagnosticClockPending(nav.getSnapshot().connection),false);assert.equal(connectionProjection(nav.getSnapshot(),null,now+100000).elapsedSeconds,17);
});

test('a fresh connecting operation is visible despite an older unverified native read',()=>{
  const p={...connectionProjection(new NavigationController().getSnapshot(),null),status:'loading' as const,stage:'session' as const,elapsedSeconds:3};
  const native=parseNativeStartup({version:2,operation:'reconnect',phase:'uncertain',pending:false,elapsedSeconds:10,code:'NONE',frontend:'ready'});
  assert.equal(connectionSummary(p,native),'Authenticating local session · 3s elapsed');
});
