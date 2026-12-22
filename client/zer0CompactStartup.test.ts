import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ConnectionDiagnostics} from '../src/zer0/context/ConnectionDiagnostics';
import {connectionProjection,parseNativeStartup} from '../src/zer0/state/connectionDiagnostics';
import {NavigationController} from '../src/zer0/state/presentation';
import {ProductClient} from '../src/zer0/api/productClient';
const render=(value:ReturnType<typeof connectionProjection>,native:ReturnType<typeof parseNativeStartup>)=>renderToStaticMarkup(createElement(ConnectionDiagnostics,{value,native}));
test('authenticated OFF waits while Project refusal remains advanced',async()=>{
 const nav=new NavigationController(new ProductClient(async input=>{const p=new URL(String(input)).pathname;return p==='/health'?Response.json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}):p==='/session'?new Response(null,{status:204}):p==='/runtime/availability'?Response.json(connectedAvailabilityFixture('off', false)):Response.json({ok:false,code:'NOT_ACTIVATED'},{status:409});}));
 await nav.connect();const html=render(connectionProjection(nav.getSnapshot(),null),null),primary=html.split('<details')[0];
 assert.ok(primary.includes('Waiting for zeroOS to start'));assert.ok(primary.includes('Supervisor OFF'));assert.ok(!/NOT_ACTIVATED|409|Backend endpoint|Error code/.test(primary));assert.ok(html.includes('NOT_ACTIVATED'));assert.ok(html.includes('Copy Sanitized Diagnostics'));assert.ok(!html.includes('<details open'));
});
test('thirteen-second native read is meaningful without service Start progress',()=>{
 const p=connectionProjection(new NavigationController().getSnapshot(),null),n=parseNativeStartup({version:2,operation:'reconnect',phase:'checking',pending:true,elapsedSeconds:13,code:'NONE',frontend:'unavailable'});
 assert.ok(n);const primary=render(p,n).split('<details')[0];assert.ok(primary.includes('Checking local services'));assert.ok(primary.includes('13s elapsed'));assert.ok(!primary.includes('Connected to zeroOS'));assert.ok(!primary.includes('100%'));
});
test('retired launcher/start schemas are refused instead of appearing as callable or observed service authority',()=>{
 for(const code of ['NONE','MISSING_RELEASE','LAUNCH_FAILED','LAUNCHER_EXIT'])assert.equal(parseNativeStartup({version:1,operation:'start',phase:'failed',pending:false,elapsedSeconds:1,code,frontend:'ready'}),null);
});
test('observed connection stages remain under explicit disclosure',()=>{
 const p={...connectionProjection(new NavigationController().getSnapshot(),null),status:'online' as const,backend:'available' as const,session:'verified' as const,lifecycle:'ready' as const};
 const n=parseNativeStartup({version:2,operation:'reconnect',phase:'connected',pending:false,elapsedSeconds:13,code:'NONE',frontend:'ready',stages:[{phase:'checking',elapsedSeconds:0},{phase:'api_available',elapsedSeconds:13},{phase:'connected',elapsedSeconds:15}]});
 assert.ok(n);const [primary,advanced]=render(p,n).split('<details');assert.ok(primary.includes('Connected to zeroOS'));assert.ok(!primary.includes('15s'));assert.ok(advanced.includes('Authenticated connection verified'));assert.ok(advanced.includes('15s'));
});
test('incompatible retained frontend is explicit and never claims Connected',()=>{
 const p={...connectionProjection(new NavigationController().getSnapshot(),null),status:'online' as const,backend:'available' as const,session:'verified' as const,lifecycle:'ready' as const};
 const n=parseNativeStartup({version:2,operation:'reconnect',phase:'uncertain',pending:false,elapsedSeconds:2,code:'NONE',frontend:'incompatible'});
 assert.ok(n);const primary=render(p,n).split('<details')[0];assert.ok(primary.includes('Incompatible zeroOS interface version'));assert.ok(primary.includes('draft is retained'));assert.ok(!primary.includes('Connected to zeroOS'));
});
test('malformed or private native stages cannot reach diagnostics',()=>{
 const v={version:2,operation:'reconnect',phase:'connected',pending:false,elapsedSeconds:13,code:'NONE',frontend:'ready'};
 for(const stages of [[{phase:'connected',elapsedSeconds:3,token:'private'}],[{phase:'Bearer private',elapsedSeconds:0}],[{phase:'checking',elapsedSeconds:-1}],Array(9).fill({phase:'checking',elapsedSeconds:0}),[{phase:'connected',elapsedSeconds:13},{phase:'checking',elapsedSeconds:0}]])assert.equal(parseNativeStartup({...v,stages}),null);
});
test('actual shell topbar exposes a thirteen-second held API read before connection can be claimed',async()=>{
 const {ZER0Shell}=await import('../src/zer0/ZER0Shell');let release!:()=>void,seen=false;
 const held=new Promise<void>(r=>{release=r;});const started=performance.now()-13000;
 const nav=new NavigationController(new ProductClient(async input=>{const path=new URL(String(input)).pathname;
  if(path==='/health'){seen=true;await held;return Response.json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});}
  if(path==='/session')return new Response(null,{status:204});if(path==='/runtime/availability')return Response.json(connectedAvailabilityFixture('off', false));return Response.json({ok:true,data:{items:[],nextCursor:null}});
 }),undefined,()=>started);
 const flight=nav.connect();while(!seen)await new Promise(resolve=>setImmediate(resolve));
 try {const html=renderToStaticMarkup(createElement(ZER0Shell,{controller:nav}));const topbar=html.slice(html.indexOf('aria-label="Backend and model status"'),html.indexOf('aria-label="Reconnect and refresh reads"'));assert.ok(topbar.includes('Checking backend API'));assert.ok(topbar.includes('13s elapsed'));assert.ok(!topbar.includes('Connected ·'));}finally{release();await flight;}
});
