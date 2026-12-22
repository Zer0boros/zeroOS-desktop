import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductClient } from '../src/zer0/api/productClient';
import { CallerClient } from '../src/zer0/api/connection';
import { NavigationController } from '../src/zer0/state/presentation';
import { TaskController } from '../src/zer0/state/taskController';
import type { ExecutionDetail } from '../src/zer0/api/productTypes';
const ws='ws_11111111-1111-4111-8111-111111111111', wt='wt_22222222-2222-4222-8222-222222222222', a='ce_33333333-3333-4333-8333-333333333333', b='ce_44444444-4444-4444-8444-444444444444';
const target={executionId:a,sessionId:'as_55555555-5555-4555-8555-555555555555',incarnation:'ai_66666666-6666-4666-8666-666666666666'};
const grant='wg_77777777-7777-4777-8777-777777777777', selection={provider:'fixture',model:'scripted',runtime:'fixture',mode:'coding' as const,maxTokens:1024,temperature:0};
function detail(id=a):ExecutionDetail { return {executionId:id,threadId:wt,turnId:'wu_88888888-8888-4888-8888-888888888888',threadRevision:2,requestText:'Original request',phase:'running',outcome:null,publicationAcknowledged:false,previousExecutionId:null,selection,budget:{generations:1,tools:1,checks:0,pendingAccess:0,dispatchDeadline:1},answer:null,pause:null,live:true,stopTarget:{...target,executionId:id},historyInert:false,workspaceIsolated:false,scopeBlocked:false,recovery:{callerSettled:false,workspaceAction:null,checkBlocked:false,requiresOwnerReview:false},pendingAccess:null}; }
const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));
type Call={path:string;method:string;body:Record<string,unknown>|null;signal:AbortSignal|null;url:URL};
const event=(id:string,order:number,status='REQUESTED')=>({id:`${id}:${order}`,order,at:1700000000000+order,kind:'read',event:status,callId:'ac_fixture'});
async function fixture(options:{lostStop?:boolean;lostContinue?:boolean;before?: (call:Call)=>Promise<void>;ready?:boolean}={}) {
 const calls:Call[]=[];const values=new Map([[a,detail()],[b,detail(b)]]);let changedSession=false,last=a,serial=0;
 const requestFetch:typeof fetch=async(input,init)=>{
  const url=new URL(String(input)),call:Call={path:url.pathname,method:init?.method??'GET',body:init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:null,signal:init?.signal??null,url};calls.push(call);await options.before?.(call);
  if(call.path==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:!changedSession}));
  if(call.path==='/session')return new Response(null,{status:204});
  if(call.path==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));
  if(call.path==='/coding/product/workspaces')return envelope({items:[{kind:'workspace',id:ws,label:'Fixture Project',registeredAt:1,rootBinding:'a'.repeat(64),matchingCodingProjectIds:[],grantIds:[grant],grantCount:1,grantIdsTruncated:false,authorityState:'active',workState:'available'}],nextCursor:null});
  if(call.path==='/coding/product/threads')return envelope({items:[{id:wt,workspaceId:ws,revision:values.size,turnCount:values.size,lastTurnId:values.get(last)!.turnId,lastExecutionId:last}],nextCursor:null});
  if(call.path==='/coding/product/executions')return envelope({items:[...values.values()].map(v=>({turnId:v.turnId,executionId:v.executionId,threadId:wt,turnState:'completed',phase:v.phase,outcome:v.outcome,publicationAcknowledged:v.publicationAcknowledged,previousExecutionId:v.previousExecutionId,requestPreview:v.requestText,requestPreviewTruncated:false})),nextCursor:null});
  if(call.path==='/coding/product/execution')return envelope(values.get(url.searchParams.get('executionId')!));
  if(call.path==='/coding/product/activity')return envelope({executionId:url.searchParams.get('executionId'),activities:[],cursor:'source:0'});
  if(call.path==='/coding/product/stop') { if(options.lostStop)throw new TypeError('lost'); const v=values.get(String(call.body!.executionId))!; values.set(v.executionId,{...v,live:false,stopTarget:null,phase:'terminal',outcome:'stopped',publicationAcknowledged:true});return envelope(values.get(v.executionId)); }
  if(call.path==='/coding/caller/continue') { last=b;values.set(b,{...detail(b),requestText:String(call.body!.requestText),previousExecutionId:a});if(options.lostContinue){options.lostContinue=false;throw new TypeError('lost');}return envelope({duplicate:true,stored:{executionId:b,state:'active'}}); }
  throw new Error('Unexpected '+call.path);
 };
 const product=new ProductClient(requestFetch),nav=new NavigationController(product),task=new TaskController(nav,product,new CallerClient(requestFetch),{read:async()=>({eligible:options.ready!==false,reason:'Scripted fixture',selection:options.ready===false?null:selection,model:'scripted'})},()=>wt,()=>`action-${++serial}`);
 task.attach();await nav.connect();await nav.selectWorkspace(ws);await nav.selectThread(wt);await nav.selectExecution(a);await task.refreshReadiness();
 return {product,nav,task,calls,values,setLast:(id:string)=>{last=id;},changeSession:()=>{changedSession=true;}};
}

// Wrong dedup/order or a mixed execution must corrupt these independently specified observations.
test('P4 folds sorted stable events once, preserves timestamps and replaces changed source bindings',async()=>{
 const {ActivityController}=await import('../src/zer0/state/activityController');const controller=new ActivityController(new NavigationController(),new ProductClient());
 controller.append(a,[event(a,2,'ATTEMPTED'),event(a,1)],'source:2');controller.append(a,[event(a,2,'ATTEMPTED'),event(a,3,'COMPLETED')],'source:3');
 assert.deepEqual(controller.getSnapshot().items.map(v=>[v.order,v.event,v.at]),[[1,'REQUESTED',1700000000001],[2,'ATTEMPTED',1700000000002],[3,'COMPLETED',1700000000003]]);
 controller.append(a,[event(a,1,'FAILED')],'new-source:1');assert.deepEqual(controller.getSnapshot().items.map(v=>v.event),['FAILED']);
 controller.append(b,[event(b,1,'UNKNOWN')],'other-source:1');assert.equal(controller.getSnapshot().executionId,b);assert.equal(controller.getSnapshot().items.length,1);
});

test('P4 paginates with source cursors, aborts stale GET and never mixes late task activity',async()=>{
 const {ActivityController}=await import('../src/zer0/state/activityController');let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let slow=false;
 const {nav}=await fixture();const calls:Call[]=[];
 const fetcher:typeof fetch=async(input,init)=>{const url=new URL(String(input));calls.push({path:url.pathname,method:init?.method??'GET',body:null,signal:init?.signal??null,url});const id=url.searchParams.get('executionId')!;if(slow&&id===a)await gate;
  const cursor=url.searchParams.get('cursor');return envelope({executionId:id,activities:id===a&&!cursor?Array.from({length:100},(_,i)=>event(a,i+1)):cursor?[event(a,101,'COMPLETED')]:[event(b,1)],cursor:`source:${id===a?(cursor?101:100):1}`});};
 const activity=new ActivityController(nav,new ProductClient(fetcher));await activity.refresh();assert.equal(activity.getSnapshot().items.length,101);assert.equal(calls[1].url.searchParams.get('cursor'),'source:100');
 slow=true;const old=activity.refresh();await nav.selectExecution(b);activity.select(b);assert.equal(calls.at(-1)!.signal!.aborted,true);await activity.refresh();release();await old;
 assert.equal(activity.getSnapshot().executionId,b);assert.deepEqual(activity.getSnapshot().items.map(v=>v.id),[`${b}:1`]);assert.ok(calls.every(c=>c.method==='GET'));activity.dispose();
});

test('timeline uses trusted operation stages, not CHECK success or invented progress/private content',async()=>{
 const {TrustedActivityTimeline}=await import('../src/zer0/stage/TrustedActivityTimeline');
 const rows=['REQUESTED','ATTEMPTED','COMPLETED','FAILED','UNKNOWN'].map((status,i)=>({...event(a,i+1,status),kind:'check',callId:`check-${i}`}));
 const html=renderToStaticMarkup(React.createElement(TrustedActivityTimeline,{state:{executionId:a,items:rows,cursor:'source:5',loading:false,stale:false,error:null,hasMore:false}}));
 for(const word of ['requested','attempted','completed','failed','unknown'])assert.match(html,new RegExp(word,'i'));assert.match(html,/result.*not.*activity/i);assert.doesNotMatch(html,/passed|\d+%|thinking|private reasoning|step \d+ of/i);
});

test('Stop sends the latest exact P6 target once and never optimistically marks Stopped',async()=>{
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});const {nav,task,calls}=await fixture({before:async c=>{if(c.path==='/coding/product/stop')await gate;}});
 const stopping=task.stop();await task.stop();assert.equal(nav.getSnapshot().detail.value?.outcome,null);assert.equal(task.getSnapshot().stop.phase,'pending');const posts=calls.filter(c=>c.method==='POST');assert.equal(posts.length,1);assert.equal(posts[0].path,'/coding/product/stop');assert.deepEqual(posts[0].body,target);
 release();await stopping;assert.equal(nav.getSnapshot().detail.value?.outcome,'stopped');assert.ok(calls.some(c=>c.path==='/coding/product/execution'));assert.ok(calls.every(c=>!c.path.includes('/ai-runtime/cancel')));
});

test('lost Stop stays uncertain, does not replay on reads/reconnect and stale Stop target is unavailable',async()=>{
 const {nav,task,calls}=await fixture({lostStop:true});await task.stop();assert.equal(task.getSnapshot().stop.phase,'uncertain');assert.match(task.getSnapshot().stop.message!,/Outcome not confirmed/);const count=calls.filter(c=>c.method==='POST').length;await nav.connect();await task.refreshReadiness();assert.equal(calls.filter(c=>c.method==='POST').length,count);
 nav.getSnapshot().detail.stale=true;await task.stop();assert.equal(calls.filter(c=>c.method==='POST').length,count);
});

test('late Stop reply cannot replace the newly selected execution or target',async()=>{
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});const {nav,task,calls}=await fixture({before:async c=>{if(c.path==='/coding/product/stop')await gate;}});
 const old=task.stop();await nav.selectExecution(b);release();await old;assert.equal(nav.getSnapshot().selection.executionId,b);assert.equal(nav.getSnapshot().detail.value?.executionId,b);assert.equal(task.stopTarget()?.executionId,b);assert.equal(calls.filter(c=>c.method==='POST').length,1);
});

test('Continue requires current latest terminal or inert detail and all ACCESS/recovery/authority/readiness prerequisites',async()=>{
 const {nav,task,values,setLast,calls}=await fixture();setLast(a);await nav.loadThreads();nav.setDraft('Explicit continuation');
 const stopped={...detail(),phase:'terminal',outcome:'stopped',publicationAcknowledged:true,live:false,stopTarget:null};
 for(const patch of [{phase:'running'},{outcome:'completed'},{publicationAcknowledged:false},{scopeBlocked:true},{workspaceIsolated:true},{recovery:{...stopped.recovery,checkBlocked:true}},{recovery:{...stopped.recovery,requiresOwnerReview:true}},{pendingAccess:{state:'pending',acknowledged:false,acknowledgementPending:false,completionPending:false}}]){
  values.set(a,{...stopped,...patch});await nav.selectExecution(a);assert.ok(task.continueReason());await task.continue();assert.equal(calls.filter(c=>c.method==='POST').length,0);
 }
 values.set(a,{...stopped,pendingAccess:{state:'accepted',acknowledged:true,acknowledgementPending:false,completionPending:false}});await nav.selectExecution(a);assert.equal(task.continueReason(),null);
 values.set(a,{...stopped,phase:'settling',publicationAcknowledged:false,historyInert:true,recovery:{...stopped.recovery,callerSettled:true}});await nav.selectExecution(a);assert.equal(task.continueReason(),null);
});

test('explicit Continue uses closed P5 body, current thread revision and a stable lost-reply retry without permission escalation',async()=>{
 const {nav,task,calls,values,setLast}=await fixture({lostContinue:true});values.set(a,{...detail(),phase:'terminal',outcome:'stopped',publicationAcknowledged:true,stopTarget:null,live:false});setLast(a);await nav.loadThreads();await nav.selectExecution(a);nav.setDraft('Exact continuation\n<literal>');
 await Promise.all([task.continue(),task.continue()]);assert.equal(task.getSnapshot().phase,'uncertain');const count=calls.filter(c=>c.method==='POST').length;await nav.connect();await task.refreshReadiness();assert.equal(calls.filter(c=>c.method==='POST').length,count);
 await task.retrySameAction();const attempts=calls.filter(c=>c.path==='/coding/caller/continue');assert.equal(attempts.length,2);assert.deepEqual(attempts[0].body,attempts[1].body);assert.deepEqual(attempts[0].body,{threadId:wt,expectedRevision:2,idempotencyId:'action-1',requestText:'Exact continuation\n<literal>',selection,grantIds:[grant],priorEvidenceIds:[],previousExecutionId:a});assert.equal(values.get(a)?.requestText,'Original request');assert.equal(nav.getSnapshot().detail.value?.executionId,b);assert.ok(calls.every(c=>!c.path.startsWith('/permissions/')&&!c.path.includes('/recovery')));
});

test('Stop remains in the centre without context rail and Projectless shell has no repeated empty Project cards/actions',async()=>{
 const {TaskControls}=await import('../src/zer0/composer/TaskControls');const {ZER0Shell}=await import('../src/zer0/ZER0Shell');const {nav,task}=await fixture();
 const html=renderToStaticMarkup(React.createElement(TaskControls,{task,state:nav.getSnapshot(),taskState:task.getSnapshot()}));assert.match(html,/aria-label="Stop task"/);assert.doesNotMatch(html,/disabled=""[^>]*aria-label="Stop task"/);
 const empty=renderToStaticMarkup(React.createElement(ZER0Shell));assert.doesNotMatch(empty,/Active Project summary|aria-label="Project"|No Project selected|aria-label="Open Project…"/);assert.match(empty,/aria-label="Recents"/);assert.match(empty,/aria-label="Projects"/);assert.match(empty,/aria-label="New Chat"/);
});


test('stale click closure cannot Stop a newly selected task, and session changes invalidate pending Stop',async()=>{
 const {nav,task,calls}=await fixture();await nav.selectExecution(b);await task.stop(target);assert.equal(calls.filter(c=>c.method==='POST').length,0);
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});const f=await fixture({before:async c=>{if(c.path==='/coding/product/stop')await gate;}});
 const old=f.task.stop();f.changeSession();await f.nav.connect();release();await old;assert.equal(f.task.getSnapshot().stop.bindingValid,false);assert.equal(f.nav.getSnapshot().selection.executionId,null);assert.notEqual(f.task.getSnapshot().stop.message,'Stop confirmed by canonical task state.');
});

test('completed publication triggers a final activity read before historical polling parks',async()=>{
 const {ActivityController}=await import('../src/zer0/state/activityController');const f=await fixture();let count=0;
 const jobs=new Map<number,{callback:()=>void;ms:number}>();let serial=0;const timers={set:(callback:()=>void,ms:number)=>{const id=++serial;jobs.set(id,{callback,ms});return id as unknown as ReturnType<typeof setTimeout>;},clear:(id:ReturnType<typeof setTimeout>)=>{jobs.delete(id as unknown as number);}};
 const product=new ProductClient(async input=>{const url=new URL(String(input));if(url.pathname==='/coding/product/activity'){count++;return envelope({executionId:a,activities:[event(a,count)],cursor:`source:${count}`});}throw new Error('Unexpected fixture read');});
 const activity=new ActivityController(f.nav,product,timers);activity.attach();await new Promise<void>(resolve=>setImmediate(resolve));
 assert.equal(count,1);f.values.set(a,{...detail(),phase:'terminal',outcome:'completed',publicationAcknowledged:true,live:false,stopTarget:null});await f.nav.selectExecution(a);
 const due=[...jobs].filter(([,j])=>j.ms===3000);assert.ok(due.length);for(const [id,job] of due){jobs.delete(id);job.callback();}await new Promise<void>(resolve=>setImmediate(resolve));
 assert.equal(count,2);assert.equal(activity.getSnapshot().items.length,2);assert.equal([...jobs.values()].filter(j=>j.ms===1000).length,0);activity.dispose();assert.equal(jobs.size,0);
});

test('failing activity reads retain verified events and back off to 2/5/10 seconds with no duplicate concurrent GET',async()=>{
 const {ActivityController}=await import('../src/zer0/state/activityController');const f=await fixture();let fail=false,count=0;
 const jobs=new Map<number,{callback:()=>void;ms:number}>();let serial=0;const timers={set:(callback:()=>void,ms:number)=>{const id=++serial;jobs.set(id,{callback,ms});return id as unknown as ReturnType<typeof setTimeout>;},clear:(id:ReturnType<typeof setTimeout>)=>{jobs.delete(id as unknown as number);}};
 const activity=new ActivityController(f.nav,new ProductClient(async()=>{count++;if(fail)throw new TypeError('offline');return envelope({executionId:a,activities:[event(a,1)],cursor:'source:1'});}),timers);
 activity.attach();await new Promise<void>(resolve=>setImmediate(resolve));fail=true;
 for(const expected of [2000,5000,10000]){const before=count;await Promise.all([activity.refresh(),activity.refresh()]);assert.equal(count,before+1);assert.equal(activity.getSnapshot().items.length,1);assert.equal(activity.getSnapshot().stale,true);assert.ok([...jobs.values()].some(j=>j.ms===expected));}
 activity.setVisible(false);assert.ok([...jobs.values()].every(j=>j.ms===10000));activity.dispose();assert.equal(jobs.size,0);
});

test('first-page activity failure schedules backoff instead of an immediate P3-driven retry loop',async()=>{
 const {ActivityController}=await import('../src/zer0/state/activityController');const f=await fixture();let count=0;
 const jobs=new Map<number,{callback:()=>void;ms:number}>();let serial=0;const timers={set:(callback:()=>void,ms:number)=>{const id=++serial;jobs.set(id,{callback,ms});return id as unknown as ReturnType<typeof setTimeout>;},clear:(id:ReturnType<typeof setTimeout>)=>{jobs.delete(id as unknown as number);}};
 const activity=new ActivityController(f.nav,new ProductClient(async()=>{count++;if(count<=5)throw new TypeError('first page unavailable');return envelope({executionId:a,activities:[],cursor:'source:0'});}),timers);
 activity.attach();await new Promise<void>(resolve=>setImmediate(resolve));const observed=count;activity.dispose();assert.equal(observed,1);assert.equal(jobs.size,0);
});

test('Continue click captured for an earlier execution cannot admit work in a newly selected task',async()=>{
 const f=await fixture();f.values.set(a,{...detail(),phase:'terminal',outcome:'stopped',publicationAcknowledged:true,live:false,stopTarget:null});f.setLast(a);await f.nav.loadThreads();await f.nav.selectExecution(a);f.nav.setDraft('Draft intended for original task');
 f.values.set(b,{...detail(b),phase:'terminal',outcome:'stopped',publicationAcknowledged:true,live:false,stopTarget:null});f.setLast(b);await f.nav.loadThreads();await f.nav.selectExecution(b);
 await f.task.continue(a);assert.equal(f.calls.filter(c=>c.method==='POST').length,0);assert.equal(f.nav.getSnapshot().draft,'Draft intended for original task');
});

test('installed unqualified readiness prevents Continue without modifying grants or historical content',async()=>{
 const f=await fixture({ready:false});f.values.set(a,{...detail(),phase:'terminal',outcome:'stopped',publicationAcknowledged:true,live:false,stopTarget:null});f.setLast(a);await f.nav.loadThreads();await f.nav.selectExecution(a);f.nav.setDraft('Preserved draft');await f.task.continue();
 assert.ok(f.task.continueReason());assert.equal(f.calls.filter(c=>c.method==='POST').length,0);assert.equal(f.nav.getSnapshot().draft,'Preserved draft');assert.equal(f.values.get(a)?.requestText,'Original request');
});

test('actual narrow shell keeps Stop in main when the context rail is hidden',async()=>{
 const {ZER0Shell}=await import('../src/zer0/ZER0Shell');const {conversationFixture,conversationView}=await import('./fixtures/zer0ConversationFixture');const f=await conversationFixture();f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});f.setHead(conversationView('task-1',{status:'generating',active:true,draft:{id:'draft-1',revision:1,conversationId:f.chat.getSnapshot().selectedId!,access:'user',headId:'task-1'}}));await f.build.refresh();const original=Object.getOwnPropertyDescriptor(globalThis,'window');
 try {Object.defineProperty(globalThis,'window',{configurable:true,value:{innerWidth:1080}});const html=renderToStaticMarkup(React.createElement(ZER0Shell,{controller:f.navigation,conversationController:f.chat,buildController:f.build}));const main=html.match(/<main\b[\s\S]*?<\/main>/)?.[0]??'';assert.match(main,/aria-label="Stop"/);assert.doesNotMatch(html,/id="zer0-context"/);}
 finally {f.dispose();if(original)Object.defineProperty(globalThis,'window',original);else Reflect.deleteProperty(globalThis,'window');}
});

test('additive P4 READ outcome survives transport while accepted activity presentation remains compatible',async()=>{
 const {ActivityController}=await import('../src/zer0/state/activityController');
 const old=event(a,1,'COMPLETED'),extended={...old,readOutcome:{version:1 as const,outcome:'denied' as const}};
 const product=new ProductClient(async()=>envelope({executionId:a,activities:[extended],cursor:'source:1'}));
 const page=await product.activity(a);assert.deepEqual(page.activities[0].readOutcome,{version:1,outcome:'denied'});
 const controller=new ActivityController(new NavigationController(),product);controller.append(a,page.activities,page.cursor);assert.deepEqual(controller.getSnapshot().items,[extended]);
 const legacy=new ProductClient(async()=>envelope({executionId:a,activities:[old],cursor:'source:1'}));assert.equal((await legacy.activity(a)).activities[0].readOutcome,undefined);
});
