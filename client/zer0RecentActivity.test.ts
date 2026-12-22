import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductClient } from '../src/zer0/api/productClient';
import { NavigationController } from '../src/zer0/state/presentation';
import { NavigationSidebar } from '../src/zer0/navigation/NavigationSidebar';
import type { ExecutionDetail } from '../src/zer0/api/productTypes';
import type { PollClock } from '../src/zer0/state/activityController';
const ws='ws_11111111-1111-4111-8111-111111111111',wt='wt_22222222-2222-4222-8222-222222222222';
const id=(n:number)=>`ce_${String(n).padStart(8,'0')}-3333-4333-8333-333333333333`;
function detail(n:number):ExecutionDetail{return {executionId:id(n),threadId:wt,turnId:`wu_${String(n).padStart(8,'0')}-4444-4444-8444-444444444444`,threadRevision:8,requestText:`Task ${n}`,phase:'running',outcome:null,publicationAcknowledged:false,previousExecutionId:null,selection:{provider:'fixture',model:'scripted',runtime:'fixture',mode:'coding',maxTokens:1024,temperature:0},budget:{generations:1,tools:0,checks:0,pendingAccess:0,dispatchDeadline:1},answer:null,pause:null,live:true,stopTarget:null,historyInert:false,workspaceIsolated:false,scopeBlocked:false,recovery:{callerSettled:false,workspaceAction:null,checkBlocked:false,requiresOwnerReview:false},pendingAccess:null};}
const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));
const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));
async function fixture(count=8){
 const calls:{id:string|null;path:string;method:string;signal:AbortSignal|null}[]=[];let offline=false,workState='available',root='a'.repeat(64);
 const sourceRows=Array.from({length:count},(_,i)=>detail(i+1));const values=new Map(sourceRows.map(value=>[value.executionId,value]));let gate:((key:string)=>Promise<void>)|null=null;
 const fetcher:typeof fetch=async(input,init)=>{const url=new URL(String(input)),key=url.searchParams.get('executionId');calls.push({id:key,path:url.pathname,method:init?.method??'GET',signal:init?.signal??null});if(offline)throw new TypeError('offline');
  if(url.pathname==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));
  if(url.pathname==='/session')return new Response(null,{status:204});
  if(url.pathname==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', false)));
  if(url.pathname==='/coding/product/workspaces')return envelope({items:[{kind:'workspace',id:ws,label:'Fixture',registeredAt:1,rootBinding:root,matchingCodingProjectIds:[],grantIds:[],grantCount:0,grantIdsTruncated:false,authorityState:'active',workState}],nextCursor:null});
  if(url.pathname==='/coding/product/threads')return envelope({items:[{id:wt,workspaceId:ws,revision:8,turnCount:count,lastTurnId:detail(count).turnId,lastExecutionId:id(count)}],nextCursor:null});
  if(url.pathname==='/coding/product/executions')return envelope({items:[...values.values()].map(v=>({turnId:sourceRows.find(row=>row.executionId===v.executionId)!.turnId,executionId:v.executionId,threadId:wt,turnState:'active',phase:v.phase,outcome:v.outcome,publicationAcknowledged:v.publicationAcknowledged,previousExecutionId:null,requestPreview:v.requestText,requestPreviewTruncated:false})),nextCursor:null});
  if(url.pathname==='/coding/product/execution'){await gate?.(key!);return envelope(values.get(key!));}
  throw new Error('Unexpected read '+url.pathname);
 };
 const product=new ProductClient(fetcher),nav=new NavigationController(product);await nav.connect();await nav.selectWorkspace(ws);await nav.selectThread(wt);
 const jobs=new Map<number,{callback:()=>void;delay:number}>();let serial=0;
 const timers:PollClock={set:(callback,delay)=>{const key=++serial;jobs.set(key,{callback,delay});return key as unknown as ReturnType<typeof setTimeout>;},clear:key=>{jobs.delete(key as unknown as number);}};
 return {nav,product,calls,values,jobs,timers,offline:()=>{offline=true;},gate:(g:typeof gate)=>{gate=g;},block:()=>{workState='blocked';},root:()=>{root='b'.repeat(64);}};
}
async function load(){const mod=await import('../src/zer0/state/recentActivityController').catch(()=>null);assert.ok(mod,'bounded per-row P3 observer must exist');return mod;}
test('six visible rows use their own P3 observations; selected fresh detail reused, no POSTs',async()=>{
 const {RecentActivityController}=await load(),f=await fixture();await f.nav.selectExecution(id(8));const before=f.calls.length;
 const observer=new RecentActivityController(f.nav,f.product,f.timers);observer.setVisible(true);observer.attach();await settle();
 assert.deepEqual(Object.keys(observer.getSnapshot().working).filter(key=>observer.getSnapshot().working[key]).sort(),[3,4,5,6,7,8].map(id).sort());
 const reads=f.calls.slice(before).filter(c=>c.path==='/coding/product/execution');assert.equal(reads.length,5);assert.ok(reads.every(c=>c.id!==id(8)));
 assert.ok(f.calls.every(c=>c.method==='GET'));const count=f.calls.length;f.nav.setDraft('still editable');await settle();assert.equal(f.calls.length,count);
 observer.dispose();assert.equal(f.jobs.size,0);
});
test('fresh running/live detail alone enables a row; terminal, blocked, ACCESS and malformed stay static',async()=>{
 const {RecentActivityController}=await load(),f=await fixture(1),observer=new RecentActivityController(f.nav,f.product,f.timers);observer.setVisible(true);observer.attach();await settle();assert.equal(observer.getSnapshot().working[id(1)],true);
 const patches:Partial<ExecutionDetail>[]=[{phase:'terminal',outcome:'stopped'},{live:false},{pause:{reason:'OWNER_REVIEW_REQUIRED',summary:null,nextAction:'review'}},{historyInert:true},{workspaceIsolated:true},{scopeBlocked:true},{pendingAccess:{state:'pending'}},{recovery:{...detail(1).recovery,checkBlocked:true}},{recovery:{...detail(1).recovery,requiresOwnerReview:true}},{turnId:'wrong'},{threadId:'wrong'},{live:undefined}];
 for(const patch of patches){f.values.set(id(1),{...detail(1),...patch});await f.nav.loadHistory();await settle();assert.notEqual(observer.getSnapshot().working[id(1)],true,JSON.stringify(patch));}
 observer.dispose();
});
test('visibility, offline, stale histories and root changes abort pending GETs and reject late replies',async()=>{
 const {RecentActivityController}=await load(),f=await fixture(2);let release!:()=>void;const held=new Promise<void>(r=>{release=r;});f.gate(async()=>held);
 const observer=new RecentActivityController(f.nav,f.product,f.timers);observer.setVisible(true);observer.attach();await settle();const pending=f.calls.filter(c=>c.path==='/coding/product/execution');assert.equal(pending.length,2);
 observer.setVisible(false);assert.ok(pending.every(c=>c.signal?.aborted));release();await settle();assert.ok(Object.values(observer.getSnapshot().working).every(v=>!v));assert.equal(f.jobs.size,0);
 f.gate(null);observer.setVisible(true);await settle();assert.equal(observer.getSnapshot().working[id(2)],true);
 f.root();await f.nav.loadWorkspaces();await settle();assert.equal(observer.getSnapshot().working[id(2)],true); // reverified under current root
 f.block();await f.nav.loadWorkspaces();await settle();assert.ok(Object.values(observer.getSnapshot().working).every(v=>!v));
 f.offline();await f.nav.refreshLifecycle();await settle();assert.equal(f.jobs.size,0);observer.dispose();
});
test('failed reads pause rows and use bounded 2/5/10s backoff without duplicate concurrent GETs',async()=>{
 const {RecentActivityController}=await load(),f=await fixture(1),observer=new RecentActivityController(f.nav,f.product,f.timers);f.gate(async()=>{throw new TypeError('unavailable');});observer.setVisible(true);observer.attach();await settle();
 for(const delay of [2000,5000,10000]){assert.equal([...f.jobs.values()][0]?.delay,delay);const before=f.calls.length;f.nav.setDraft('draft');await settle();assert.equal(f.calls.length,before);const [key,job]=[...f.jobs][0];f.jobs.delete(key);job.callback();await settle();assert.notEqual(observer.getSnapshot().working[id(1)],true);}
 observer.dispose();assert.equal(f.jobs.size,0);
});
test('connection motion is independent of model/readiness and row phase labels',async()=>{
 const {verifiedConnection}=await load(),f=await fixture(1);assert.equal(verifiedConnection(f.nav.getSnapshot().connection),true);assert.equal(f.nav.getSnapshot().connection.observation?.acceptingAIRequests,false);
 let html=renderToStaticMarkup(React.createElement(NavigationSidebar,{compact:false,overlay:false,onToggle:()=>{},state:f.nav.getSnapshot(),controller:f.nav}));assert.match(html,/class="zer0-orb"[^>]*data-moving="true"/);assert.match(html,/class="zer0-row-light"[^>]*data-moving="false"/);
 f.offline();await f.nav.refreshLifecycle();assert.equal(verifiedConnection(f.nav.getSnapshot().connection),false);html=renderToStaticMarkup(React.createElement(NavigationSidebar,{compact:false,overlay:false,onToggle:()=>{},state:f.nav.getSnapshot(),controller:f.nav}));assert.match(html,/class="zer0-orb"[^>]*data-moving="false"/);
 assert.equal(verifiedConnection({status:'loading',observation:f.nav.getSnapshot().connection.observation,error:null}),false);
});

test('Project/thread reselection rejects earlier P3 replies even when the transport ignores cancellation',async()=>{
 const {RecentActivityController}=await load(),f=await fixture(1);let release!:()=>void,calls=0;
 const held=new Promise<void>(resolve=>{release=resolve;});f.gate(async()=>{if(++calls===1)await held;});
 const observer=new RecentActivityController(f.nav,f.product,f.timers);observer.setVisible(true);observer.attach();await settle();const old=f.calls.find(c=>c.path==='/coding/product/execution')!;
 await f.nav.selectWorkspace(ws);assert.equal(old.signal?.aborted,true);assert.deepEqual(observer.getSnapshot().working,{});
 await f.nav.selectThread(wt);await settle();assert.equal(observer.getSnapshot().working[id(1)],true);
 f.values.set(id(1),{...detail(1),phase:'terminal',outcome:'stopped',publicationAcknowledged:true});release();await settle();assert.equal(observer.getSnapshot().working[id(1)],true,'late old reply did not overwrite newer verified source');
 const [key,job]=[...f.jobs][0];f.jobs.delete(key);job.callback();await settle();assert.equal(observer.getSnapshot().working[id(1)],false);assert.equal(f.jobs.size,0,'settled history stops polling');observer.dispose();
});
