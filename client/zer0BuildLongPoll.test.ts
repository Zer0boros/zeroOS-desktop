import {before} from 'node:test';
import {disabledIdentityPresentation, connectedAvailabilityFixture} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {renderToStaticMarkup} from 'react-dom/server';
import {ProductClient} from '../src/zer0/api/productClient';
import {NavigationController} from '../src/zer0/state/presentation';
import * as clientModule from '../src/zer0/api/buildClient';
import {BuildController} from '../src/zer0/state/buildController';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
import {BUILD_NOTICE_COPY} from '../src/zer0/state/buildNoticeCopy';
import {fixture as gatesFixture,envelope as gEnvelope,view,page} from './zer0aGates.fixture';

/** B2 client: the Build task view follows BE's opt-in long-poll (GET /coding/build/task …&revision=<last>&wait=10000). */
const envelope=(data:unknown,status=200)=>new Response(JSON.stringify(status<300?{ok:true,data}:{ok:false,error:{message:String(data)}}),{status});
const unchanged=(revision:string,elapsedMs?:number)=>({version:1,id:'task_a',revision,unchanged:true,reset:false,steps:[],runs:[],nextCursor:null,...(elapsedMs===undefined?{}:{elapsedMs})});
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));};
type Timer={fn:()=>void;ms:number;dead:boolean};
type Call={url:URL;signal:AbortSignal|null};
type Script=(call:Call,h:{now:()=>number;advance:(ms:number)=>void})=>Promise<Response|void>|Response|void;
async function harness(script:Script=()=>{},opts:{task?:ReturnType<typeof view>}={}){
 const calls:Call[]=[];let clock=1_000_000;const timers:Timer[]=[];const tasks=new Map([['task_a',opts.task??view('task_a')],['task_b',view('task_b')]]);
 const h={now:()=>clock,advance:(ms:number)=>{clock+=ms;}};
 const requestFetch:typeof fetch=async(input,init)=>{const url=new URL(String(input)),call={url,signal:(init?.signal??null) as AbortSignal|null};calls.push(call);
  const scripted=await script(call,h);if(scripted)return scripted;const p=url.pathname;
  if(p==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));if(p==='/session')return new Response(null,{status:204});
  if(p==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));if(p==='/coding/product/workspaces')return envelope({items:[],nextCursor:null});
  if(p==='/coding/build/catalog')return envelope({version:1,projects:[],tasks:[],nextCursor:null});if(p==='/coding/projects/build-destination')return envelope({path:'/synthetic',scope:'app'});
  if(p==='/coding/build/task'){const id=url.searchParams.get('id')!;return envelope(page(tasks.get(id)!,'r1'));}
  throw new Error('Unexpected '+p);};
 const pollClock={set:(fn:()=>void,ms:number)=>{const t={fn,ms,dead:false};timers.push(t);return t as unknown as ReturnType<typeof setTimeout>;},clear:(t:unknown)=>{if(t)(t as Timer).dead=true;}};
 const nav=new NavigationController(new ProductClient(requestFetch));await nav.connect();nav.setScreen('build');
 const Ctor=BuildController as unknown as new(...a:unknown[])=>BuildController;
 const build=new Ctor(nav,new clientModule.BuildClient(requestFetch),pollClock,h.now);
 build.attach();await settle();await build.selectTask('task_a');await settle();
 const live=()=>timers.filter(t=>!t.dead);
 const next=()=>{const l=live();assert.equal(l.length,1,'exactly one scheduled read');return l[0];};
 const fire=async()=>{const t=next();t.dead=true;t.fn();await settle();};
 const taskCalls=()=>calls.filter(c=>c.url.pathname==='/coding/build/task');
 const last=()=>taskCalls().at(-1)!;
 return {build,nav,calls,timers,live,next,fire,taskCalls,last,h,tasks};
}
const isPoll=(c:Call)=>c.url.pathname==='/coding/build/task'&&c.url.searchParams.has('wait');

test('client: wait goes only with a revision and never with a cursor; the transport timeout is wait + 5 s',async()=>{
 const req=(clientModule as Record<string,unknown>).buildTaskRequest as ((...a:unknown[])=>{path:string;timeoutMs:number})|undefined;
 assert.equal(typeof req,'function','buildTaskRequest is exported');
 assert.deepEqual(req!('t',null,'r9',10000),{path:'/coding/build/task?observationVersion=3&id=t&revision=r9&wait=10000',timeoutMs:15000});
 assert.deepEqual(req!('t',null,'r9',3000),{path:'/coding/build/task?observationVersion=3&id=t&revision=r9&wait=3000',timeoutMs:8000});
 assert.deepEqual(req!('t','c1',null,10000),{path:'/coding/build/task?observationVersion=3&id=t&cursor=c1',timeoutMs:15000},'never with a cursor');
 assert.deepEqual(req!('t','c1','r9',10000),{path:'/coding/build/task?observationVersion=3&id=t&cursor=c1&revision=r9',timeoutMs:15000},'never with a cursor, even if a revision is passed');
 assert.deepEqual(req!('t',null,null,10000),{path:'/coding/build/task?observationVersion=3&id=t',timeoutMs:15000},'no revision: plain read');
 assert.deepEqual(req!('t',null,'r9',0),{path:'/coding/build/task?observationVersion=3&id=t&revision=r9',timeoutMs:15000},'wait 0: the legacy read, unchanged');
 const seen:string[]=[];const c=new clientModule.BuildClient((async(input:unknown)=>{seen.push(String(input));return envelope(unchanged('r9'));}) as typeof fetch);
 await (c.task as (...a:unknown[])=>Promise<unknown>)('t',null,'r9',undefined,10000);await c.task('t',null,'r9');
 assert.match(seen[0],/\/coding\/build\/task\?observationVersion=3&id=t&revision=r9&wait=10000$/);assert.match(seen[1],/&revision=r9$/);
});

test('poll: an attached Build view long-polls with revision=<last>&wait=10000, also for a settled task',async()=>{
 const f=await harness();try{
  assert.equal(f.build.getSnapshot().task?.active,false,'settled task');
  await f.fire();const c=f.last();assert.ok(isPoll(c));assert.equal(c.url.searchParams.get('wait'),'10000');assert.equal(c.url.searchParams.get('revision'),'r1');assert.equal(c.url.searchParams.has('cursor'),false);
 }finally{f.build.dispose();}
});

test('poll: re-issues right after a slow unchanged response, waits 1 s after a fast one, and ~100 ms after a changed page',async()=>{
 let mode:'slow'|'fast'|'changed'='slow';
 const f=await harness((call,h)=>{if(!isPoll(call))return;if(mode==='slow'){h.advance(10000);return envelope(unchanged('r1'));}if(mode==='fast'){h.advance(200);return envelope(unchanged('r1'));}h.advance(5);return envelope(page(view('task_a',{updatedAt:9}),'r2'));});try{
  await f.fire();assert.equal(f.next().ms,0,'a timed-out (slow) unchanged poll is re-issued at once');
  mode='fast';await f.fire();assert.equal(f.next().ms,1000,'an unchanged reply in under 1 s waits 1 s (no hot loop)');
  mode='changed';await f.fire();assert.equal(f.next().ms,100,'a changed page: the next poll after ~100 ms (about 10 per second)');
  assert.equal(f.build.getSnapshot().revision,'r2');
 }finally{f.build.dispose();}
});

test('poll: failures back off (no hot loop), a dropped long-poll is never an unconfirmed outcome, and no raw text is shown',async()=>{
 let fail:'net'|'503'|null='net';
 const f=await harness((call,h)=>{if(!isPoll(call))return;h.advance(3);if(fail==='net')throw new TypeError('socket hang up ENOENT /Users/x/secret');if(fail==='503')return envelope('Coding store unavailable at /Users/x/secret',503);return envelope(unchanged('r1'));});try{
  const ADMIN_LINE="Build updates aren't working. Contact your Admin.";
  await f.fire();let s=f.build.getSnapshot();
  assert.equal(s.uncertain,null,'a dropped long-poll is not an unknown action outcome');assert.equal(s.stale,true);
  assert.equal((BUILD_NOTICE_COPY as Record<string,unknown>).updates,ADMIN_LINE);
  assert.equal(s.error,null,'r2: one dropped poll never shows the Admin line');assert.doesNotMatch(JSON.stringify([s.error,s.notice]),/socket|ENOENT|secret/);
  assert.equal(f.next().ms,2000,'backs off');
  fail='503';await f.fire();s=f.build.getSnapshot();assert.equal(f.next().ms,4000,'backs off further');assert.equal(s.uncertain,null);assert.equal(s.error,null,'two in a row: still no line');
  fail='net';await f.fire();s=f.build.getSnapshot();assert.equal(f.next().ms,6000,'backs off further');assert.equal(s.error,ADMIN_LINE,'r2: the third failed poll in a row shows the one fixed line');assert.equal(s.uncertain,null);assert.doesNotMatch(String(s.error),/socket|store|secret/);
  fail=null;await f.fire();s=f.build.getSnapshot();assert.equal(s.error,null,'an unchanged good reply also clears the line');assert.equal(s.stale,false);assert.ok(f.next().ms<=1000,'back to normal pacing after a good read');
  assert.equal(f.taskCalls().filter(isPoll).length,4,'one request per scheduled poll');
 }finally{f.build.dispose();}
});

test('poll: never overlaps; an explicit read aborts the in-flight long-poll and reads without wait',async()=>{
 let release:(()=>void)|null=null;
 const f=await harness(async call=>{if(!isPoll(call))return;await new Promise<void>(r=>{release=r;});return envelope(unchanged('r1'));});try{
  await f.fire();const held=f.last();assert.ok(isPoll(held));assert.equal(f.live().length,0,'nothing else is scheduled while a poll is in flight');
  f.build.setVisible(true);f.build.setConversationMode(false);await settle();assert.equal(f.live().length,0,'still nothing scheduled when the view re-schedules');
  const before=f.taskCalls().length;await f.build.refresh();
  assert.equal(held.signal?.aborted,true,'the long-poll was aborted, not overlapped');assert.equal(f.taskCalls().length,before+1);assert.equal(isPoll(f.last()),false,'the explicit read has no wait');
  (release as (()=>void)|null)?.();await settle();assert.equal(f.taskCalls().filter(c=>!c.signal?.aborted&&isPoll(c)).length,0,'no second long-poll in flight');
  assert.equal(f.live().length,1,'one next poll scheduled');
 }finally{f.build.dispose();}
});

for(const [name,stop] of [
 ['task change',(f:Awaited<ReturnType<typeof harness>>)=>void f.build.selectTask('task_b')],
 ['hidden view',(f:Awaited<ReturnType<typeof harness>>)=>f.build.setVisible(false)],
 ['leaving Build',(f:Awaited<ReturnType<typeof harness>>)=>f.nav.setScreen('task')],
 ['unmount (dispose)',(f:Awaited<ReturnType<typeof harness>>)=>f.build.dispose()],
] as const){
 test(`poll: stops on ${name}: the in-flight long-poll is aborted`,async()=>{
  const f=await harness(async call=>{if(!isPoll(call))return;await new Promise<void>(()=>{});});try{
   await f.fire();const held=f.last();assert.ok(isPoll(held));
   stop(f);await settle();assert.equal(held.signal?.aborted,true,'aborted');
   if(name!=='task change')assert.equal(f.live().length,0,'and nothing is scheduled');
   else assert.ok(f.taskCalls().filter(c=>c.url.searchParams.get('id')==='task_a'&&!c.signal?.aborted&&isPoll(c)).length===0,'no poll left for the old task');
  }finally{f.build.dispose();}
 });
}

test('identity (CR LOW): an unchanged/timeout reply keeps the same snapshot; a new elapsed time keeps the observed task',async()=>{
 let elapsed=25;
 const f=await harness((call,h)=>{if(!isPoll(call))return;h.advance(10000);return envelope(unchanged('r1',elapsed));});try{
  const task=f.build.getSnapshot().task!,snap=f.build.getSnapshot();
  await f.fire();assert.equal(f.build.getSnapshot().task,task,'same task object');assert.equal(f.build.getSnapshot(),snap,'nothing changed, so no new snapshot at all');
  elapsed=999;await f.fire();const after=f.build.getSnapshot().task!;assert.equal(after.budget.elapsedMs,999,'the elapsed budget is still refreshed');
  const mod=await import('../src/zer0/state/observedTask').catch(()=>null) as {observedTask?:(t:object)=>object}|null;
  assert.equal(typeof mod?.observedTask,'function');assert.equal(mod!.observedTask!(after),task,'an elapsed-only copy is the same observation (never a new live read)');
 }finally{f.build.dispose();}
});

test('coalescing: one UI update per poll response and at least ~100 ms between polls, even when every page changes',async()=>{
 let n=1;
 const f=await harness((call,h)=>{if(!isPoll(call))return;h.advance(2);n++;return envelope(page(view('task_a',{updatedAt:n}),`r${n}`));});try{
  let notes=0;const off=f.build.subscribe(()=>{notes++;});
  for(let i=0;i<20;i++){const t=f.next();assert.ok(t.ms>=100,`gap ${t.ms}`);notes=0;await f.fire();assert.ok(notes<=1,`one update per response (got ${notes})`);}
  off();
 }finally{f.build.dispose();}
});

test('coalescing: the reply that recovers from a failed poll is still one UI update',async()=>{
 let fail=true;
 const f=await harness((call,h)=>{if(!isPoll(call))return;h.advance(2);if(fail)throw new TypeError('dropped');return envelope(page(view('task_a',{updatedAt:7}),'r7'));});try{
  await f.fire();assert.equal(f.build.getSnapshot().stale,true);
  fail=false;let notes=0;const off=f.build.subscribe(()=>{notes++;});await f.fire();off();
  assert.equal(f.build.getSnapshot().stale,false);assert.equal(f.build.getSnapshot().revision,'r7');assert.ok(notes<=2,`at most the start and the reply (got ${notes})`);
 }finally{f.build.dispose();}
});

test('B16 + CR LOW: after a confirmed Resume with a failed re-read, an unchanged reply never counts as a live read',async()=>{
 let fail=false,unchangedNext=false;
 const f=await gatesFixture(()=>'review',(call)=>{
  if(call.path==='/coding/tasks/undo-resume'){fail=true;return gEnvelope({id:'task_a',status:'merged'});}
  if(call.path==='/coding/build/task'&&fail)return gEnvelope('task read failed',500);
  if(call.path==='/coding/build/task'&&unchangedNext)return gEnvelope({version:1,id:'task_a',revision:'r-merged-d1d1d1d1d1d1d1d1',unchanged:true,reset:false,steps:[],runs:[],nextCursor:null,elapsedMs:777});
 });try{
  f.state.task={...f.state.task,status:'merged',undo:{state:'undo-incomplete'}} as typeof f.state.task;await f.build.refresh();
  assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true});
  f.gates.undo.request('resume');await f.gates.undo.confirm();assert.equal(f.build.getSnapshot().stale,true,'the re-read failed');
  assert.deepEqual(f.gates.undo.control(),{kind:'undone'});
  fail=false;unchangedNext=true;await f.build.refresh();const s=f.build.getSnapshot();
  assert.equal(s.stale,false);assert.equal(s.task?.budget.elapsedMs,777,'the elapsed budget moved');
  assert.deepEqual(f.gates.undo.control(),{kind:'undone'},'an unchanged reply is the same pre-success observation: the receipt still wins');
  assert.equal(f.posts().filter(c=>c.path.startsWith('/coding/tasks/undo')).length,1,'nothing resent');
 }finally{f.build.dispose();}
});

test('UI: the Build observation Refresh button is gone (the long-poll keeps the view current)',async()=>{
 const f=await harness();try{
  const {BuildWorkspace}=await import('../src/zer0/build/BuildWorkspace');
  const html=renderToStaticMarkup(React.createElement(BuildWorkspace,{controller:f.build,state:f.build.getSnapshot()}));
  assert.match(html,/steps · /,'the task status row still renders');assert.doesNotMatch(html,/Refresh activity/);
  const files=(d:string):string[]=>readdirSync(d).flatMap(n=>{const p=join(d,n);return statSync(p).isDirectory()?files(p):/\.(ts|tsx)$/.test(n)?[p]:[];});
  // The Build observation views (Build workspace and the conversation's Build timeline). The task-activity timeline
  // (stage/TrustedActivityTimeline, NavigationWorkspace) is not a Build observation and keeps its own button.
  for(const dir of ['../src/zer0/build','../src/zer0/chat'])for(const p of files(new URL(dir,import.meta.url).pathname)){const src=readFileSync(p,'utf8');
   assert.doesNotMatch(src,/Refresh activity/,p);
   assert.doesNotMatch(src,/onClick=\{\(\)=>void (controller|build)\.refresh\(\)\}>(?!\{TIMELINE_COPY\.loadMore\}|Load more activity|\{WORKSPACE_COPY\.reviewCurrentDraft\})/,`${p}: no Build Refresh button (only Load more and Review current draft read explicitly)`);}
 }finally{f.build.dispose();}
});

test('poll: the conversation view long-polls its Build task too (the Build screen is not required)',async()=>{
 const f=await harness();try{
  f.nav.setScreen('task');await settle();assert.equal(f.live().length,0,'not on Build, not in a conversation: no poll');
  f.build.setConversationMode(true);await f.fire();assert.ok(isPoll(f.last()),'conversation mode keeps the long-poll');
 }finally{f.build.dispose();}
});

/* ---- B2 r2 (Design + Coordinator ruling) ---- */
const ADMIN="Build updates aren't working. Contact your Admin.";
const STALE_BUILD='This may be out of date. Wait for it to update before acting.';
const STALE_DRAFT='This draft may be out of date. Wait for it to update before using these controls.';
test('r2 threshold: the Admin line needs 3 failed polls in a row; a success in between resets the count; the next success hides it',async()=>{
 let fail=true;
 const f=await harness((call,h)=>{if(!isPoll(call))return;h.advance(3);if(fail)throw new TypeError('dropped');return envelope(unchanged('r1'));});try{
  const err=()=>f.build.getSnapshot().error;
  await f.fire();assert.equal(err(),null);await f.fire();assert.equal(err(),null);
  fail=false;await f.fire();assert.equal(err(),null);assert.equal(f.build.getSnapshot().stale,false);
  fail=true;await f.fire();assert.equal(err(),null,'count restarted after the success');await f.fire();assert.equal(err(),null);
  await f.fire();assert.equal(err(),ADMIN,'third in a row');await f.fire();assert.equal(err(),ADMIN,'stays while failing');
  fail=false;await f.fire();assert.equal(err(),null,'hidden on the next success');
 }finally{f.build.dispose();}
});
test('r2 copy: the two stale lines are replaced; the old wording is gone',async()=>{
 assert.equal((BUILD_NOTICE_COPY as Record<string,unknown>).staleBuild,STALE_BUILD);assert.equal((BUILD_NOTICE_COPY as Record<string,unknown>).staleDraft,STALE_DRAFT);
 const files=(d:string):string[]=>readdirSync(d).flatMap(n=>{const p=join(d,n);return statSync(p).isDirectory()?files(p):/\.(ts|tsx)$/.test(n)?[p]:[];});
 for(const p of files(new URL('../src/zer0',import.meta.url).pathname)){const src=readFileSync(p,'utf8');assert.doesNotMatch(src,/Refresh source before acting|Draft observation is stale\. Refresh before using controls/,p);}
 const {BuildWorkspace}=await import('../src/zer0/build/BuildWorkspace');
 const {ConversationWorkspace}=await import('../src/zer0/chat/ConversationWorkspace');
 const f=await conversationFixture();
 try {
  for(const error of [null,ADMIN]) {
   const state={...f.build.getSnapshot(),stale:true,error};
   const views=[
    [React.createElement(BuildWorkspace,{controller:f.build,state}),STALE_BUILD],
    [React.createElement(ConversationWorkspace,{chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:state}),STALE_DRAFT],
   ] as const;
   for(const [view,staleMessage] of views) {
    const html=renderToStaticMarkup(view).replace(/&#x27;/g,"'");
    assert.equal(html.includes(`role="status">${staleMessage}</p>`),error===null);
    assert.equal(html.includes(`role="alert">${ADMIN}</p>`),error===ADMIN);
   }
  }
 } finally { f.dispose(); }
});
test('r2 replace-not-both: the Admin line replaces the stale line; a stale view without it shows the stale line',async()=>{
 const mod=await import('../src/zer0/build/BuildReadLines').catch(()=>null) as {BuildReadLines?:React.FC<{state:{error:string|null;stale:boolean};stale:string}>}|null;
 assert.equal(typeof mod?.BuildReadLines,'function','shared BuildReadLines');const L=mod!.BuildReadLines!;
 for(const copy of [STALE_BUILD,STALE_DRAFT]){
  const r=(state:{error:string|null;stale:boolean})=>renderToStaticMarkup(React.createElement(L,{state,stale:copy}));
  const stale=r({error:null,stale:true});assert.match(stale,new RegExp(`<p role="status">${copy}</p>`));assert.doesNotMatch(stale,/Contact your Admin/);
  const admin=r({error:ADMIN,stale:true}).replace(/&#x27;/g,"'");assert.match(admin,/role="alert">Build updates aren't working\. Contact your Admin\.<\/p>/);assert.doesNotMatch(admin,new RegExp(copy),'never both');
  assert.equal(r({error:null,stale:false}),'','fresh: nothing');
  const other=r({error:'Some other read error.',stale:true});assert.match(other,/Some other read error/);assert.match(other,new RegExp(copy),'only the Admin line replaces the stale line');
 }
 // End to end through the controller: 2 failures show the stale line, the 3rd swaps it for the Admin line.
 let fail=true;const f=await harness((call,h)=>{if(!isPoll(call))return;h.advance(3);if(fail)throw new TypeError('dropped');});try{
  const {BuildWorkspace}=await import('../src/zer0/build/BuildWorkspace');const html=()=>renderToStaticMarkup(React.createElement(BuildWorkspace,{controller:f.build,state:f.build.getSnapshot()})).replace(/&#x27;/g,"'");
  await f.fire();await f.fire();assert.match(html(),new RegExp(STALE_BUILD));assert.doesNotMatch(html(),/Contact your Admin/);
  await f.fire();assert.match(html(),/Build updates aren't working\. Contact your Admin\./);assert.doesNotMatch(html(),new RegExp(STALE_BUILD),'replaced, not both');
  fail=false;await f.fire();assert.doesNotMatch(html(),/Contact your Admin|may be out of date/);
 }finally{f.build.dispose();}
});
test('r2 bound: only the task open on screen is polled, never one per listed task',async()=>{
 const f=await harness(async(call,h)=>{if(call.url.pathname==='/coding/build/catalog')return envelope({version:1,projects:[],tasks:[{id:'task_a',projectId:'cp_fixture',title:'A',status:'review_ready',updatedAt:1,successors:[]},{id:'task_b',projectId:'cp_fixture',title:'B',status:'generating',updatedAt:1,successors:[]},{id:'task_c',projectId:'cp_fixture',title:'C',status:'merged',updatedAt:1,successors:[]}],nextCursor:null});if(isPoll(call)){h.advance(10000);return envelope(unchanged('r1'));}});try{
  await f.build.loadCatalog();assert.equal(f.build.getSnapshot().tasks.length,3);
  for(let i=0;i<5;i++)await f.fire();
  const polls=f.taskCalls().filter(isPoll);assert.equal(polls.length,5);assert.deepEqual([...new Set(polls.map(c=>c.url.searchParams.get('id')))],['task_a'],'only the open task');
  assert.equal(f.live().length,1,'one timer, not one per task');
  await f.build.selectTask('task_b');await settle();for(let i=0;i<2;i++)await f.fire();
  assert.deepEqual([...new Set(f.taskCalls().filter(isPoll).slice(5).map(c=>c.url.searchParams.get('id')))],['task_b'],'switching moves the one poll');
 }finally{f.build.dispose();}
});
test('r2 bound: the poll parks while hidden and resumes on visible; the shell wires document visibilitychange to it',async()=>{
 const f=await harness(async call=>{if(!isPoll(call))return;await new Promise<void>(()=>{});});try{
  await f.fire();const held=f.last();f.build.setVisible(false);await settle();assert.equal(held.signal?.aborted,true);assert.equal(f.live().length,0,'parked');
  f.build.setVisible(true);await settle();assert.equal(f.live().length,1,'resumes on visible');await f.fire();assert.ok(isPoll(f.last())&&f.last()!==held,'a new long-poll');
 }finally{f.build.dispose();}
 const shell=readFileSync(new URL('../src/zer0/ZER0Shell.tsx',import.meta.url),'utf8');
 assert.match(shell,/const resume=\(\)=>\{\s*build\.setVisible\(!document\.hidden\);/,'visibilitychange parks/resumes the Build poll');
 assert.match(shell,/document\.addEventListener\('visibilitychange',resume\)/);assert.match(shell,/document\.removeEventListener\('visibilitychange',resume\)/);
 assert.match(shell,/build\.dispose\(\)/,'unmount stops it');
});

// r2 (CR on 75891a85): hide/show resumes exactly one poll, keeps the backoff, and reads outside the poll never wait.
const abortable=(call:Call)=>new Promise<Response>((_,reject)=>{call.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')));});
test('r2 bound: hide then show resumes exactly ONE long-poll, with wait and the last revision; the aborted poll is not a failure',async()=>{
 let hold=true;const f=await harness(call=>{if(!isPoll(call))return;if(hold)return abortable(call);return envelope(unchanged('r1'));});try{
  await f.fire();const held=f.last();assert.ok(isPoll(held));
  f.build.setVisible(false);await settle();assert.equal(held.signal?.aborted,true);assert.equal(f.live().length,0,'parked');
  f.build.setVisible(true);f.build.setVisible(true);await settle();
  assert.equal(f.live().length,1,'exactly one scheduled poll, even after two visible events');assert.ok(f.next().ms<=1000,'the aborted poll did not count as a failure (no backoff)');
  const before=f.taskCalls().length;await f.fire();const resumed=f.taskCalls().slice(before);
  assert.equal(resumed.length,1,'one request');assert.ok(isPoll(resumed[0]));assert.equal(resumed[0].url.searchParams.get('wait'),'10000');assert.equal(resumed[0].url.searchParams.get('revision'),'r1');
  assert.equal(f.live().length,0,'nothing else scheduled while it is in flight');assert.equal(f.build.getSnapshot().error,null);
  hold=false;
 }finally{f.build.dispose();}
});
test('r2 bound: hide/show after failures keeps the current backoff (no hot loop)',async()=>{
 const f=await harness((call,h)=>{if(!isPoll(call))return;h.advance(3);throw new TypeError('down');});try{
  await f.fire();await f.fire();assert.equal(f.next().ms,4000,'two failures: 4 s backoff');
  for(let i=0;i<3;i++){f.build.setVisible(false);await settle();assert.equal(f.live().length,0);f.build.setVisible(true);await settle();assert.equal(f.next().ms,4000,'show keeps the 4 s backoff');}
  assert.equal(f.taskCalls().filter(isPoll).length,2,'hide/show sent no extra request');
  await f.fire();assert.equal(f.taskCalls().filter(isPoll).length,3);assert.equal(f.next().ms,6000,'backoff keeps growing');
 }finally{f.build.dispose();}
});
test('r2: catalog, history and explicit reads never send wait',async()=>{
 const f=await harness();try{
  await f.build.loadCatalog();await f.build.loadHistory(['task_b']);await f.build.refresh();await settle();
  const catalog=f.calls.filter(c=>c.url.pathname==='/coding/build/catalog');assert.ok(catalog.length>=2);
  for(const c of f.calls)if(c.url.pathname!=='/coding/build/task')assert.equal(c.url.searchParams.has('wait'),false,c.url.pathname);
  const history=f.taskCalls().filter(c=>c.url.searchParams.get('id')==='task_b');assert.ok(history.length>=1,'history read happened');
  for(const c of history)assert.equal(c.url.searchParams.has('wait'),false,'history reads never wait');
  assert.equal(f.last().url.searchParams.get('id'),'task_a');assert.equal(f.last().url.searchParams.has('wait'),false,'an explicit refresh never waits');
 }finally{f.build.dispose();}
});
test('r2 (CR LOW): the polling flag is cleared when going offline or a mutation supersedes an in-flight poll',async()=>{
 const flag=(b:BuildController)=>(b as unknown as {polling:boolean;request:unknown});
 {const f=await harness(call=>{if(!isPoll(call))return;return abortable(call);});try{
  await f.fire();assert.equal(flag(f.build).polling,true,'a poll is in flight');
  const nav=f.nav as unknown as {getSnapshot:()=>ReturnType<NavigationController['getSnapshot']>};const real=nav.getSnapshot.bind(f.nav);
  nav.getSnapshot=()=>({...real(),connection:{...real().connection,status:'offline'}}) as ReturnType<NavigationController['getSnapshot']>;
  (f.build as unknown as {observe:()=>void}).observe();await settle();
  assert.equal(flag(f.build).request,null);assert.equal(flag(f.build).polling,false,'offline clears the polling flag with the request');
 }finally{f.build.dispose();}}
 {const f=await harness(call=>{if(!isPoll(call))return;return abortable(call);});try{
  await f.fire();assert.equal(flag(f.build).polling,true);
  void (f.build as unknown as {mutation:(a:string,id:string|null,w:()=>Promise<void>)=>Promise<boolean>}).mutation('stop','task_a',()=>new Promise<void>(()=>{}));await settle();
  assert.equal(flag(f.build).request,null);assert.equal(flag(f.build).polling,false,'a mutation clears the polling flag with the request');
 }finally{f.build.dispose();}}
});

// CR LOWs on f0bf4a8f (delivered on the B20 branch).
test('B2 LOW: select() resets the failure count; 2 failed polls on A then 1 failure on B never shows the Admin line',async()=>{
 let failB=false;
 const f=await harness((call,h)=>{if(call.url.pathname!=='/coding/build/task')return;const id=call.url.searchParams.get('id');
  if(id==='task_a'&&isPoll(call)){h.advance(3);throw new TypeError('down');}if(id==='task_b'&&failB){h.advance(3);throw new TypeError('down');}});try{
  await f.fire();await f.fire();assert.equal(f.next().ms,4000,'two failures on task A');
  failB=true;await f.build.selectTask('task_b');await settle();
  assert.notEqual(f.build.getSnapshot().error,ADMIN,'one failure on B: no Admin line');assert.equal(f.next().ms,2000,'B backs off from its own first failure');
  await f.fire();assert.equal(f.build.getSnapshot().error,null,'two failures on B: still no Admin line (A never counts)');
 }finally{f.build.dispose();}
});
test('B2 LOW: the location stale reason is the approved copy and never shows together with the Admin line',async()=>{
 const STALE_LOCATION='This draft may be out of date. Wait for it to update before changing location.';
 assert.equal((BUILD_NOTICE_COPY as Record<string,unknown>).staleLocation,STALE_LOCATION);
 const {FolderConsent}=await import('../src/zer0/chat/ConversationWorkspace');
 const {shownDestinationReason}=await import('../src/zer0/build/BuildReadLines');
 const chat=await conversationFixture();
 const f=await harness((call,h)=>{if(!isPoll(call))return;h.advance(3);throw new TypeError('down');});
 try {
  f.build.setName('Example');
  const folderView=()=>{
   const html=renderToStaticMarkup(React.createElement(FolderConsent,{chat:chat.chat,build:f.build,state:f.build.getSnapshot()})).replace(/&#x27;/g,"'");
   const button=html.match(/<button\b[^>]*>Choose folder and start<\/button>/)?.[0];
   assert.ok(button,'folder choice is visible');
   return {html,button};
  };
  const fresh=folderView();
  assert.doesNotMatch(fresh.button,/\bdisabled|aria-describedby/);
  await f.fire();
  assert.equal(f.build.destinationUnavailableReason(),STALE_LOCATION);
  const stale=folderView();
  assert.match(stale.button,/\bdisabled/);
  const description=stale.button.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(description,'the disabled folder action names its explanation');
  assert.ok(stale.html.includes(`id="${description}" role="status">${STALE_LOCATION}</p>`));
  assert.ok(!stale.html.includes(ADMIN));
  await f.fire();await f.fire();
  assert.equal(f.build.destinationUnavailableReason(),STALE_LOCATION);
  const failed=folderView();
  assert.match(failed.button,/\bdisabled/);
  assert.doesNotMatch(failed.button,/aria-describedby/);
  assert.ok(!failed.button.includes(`title="${STALE_LOCATION}"`));
  assert.ok(!failed.html.includes(STALE_LOCATION));
  assert.ok(failed.html.includes(`role="alert">${ADMIN}</p>`));
  assert.equal(shownDestinationReason('Another Coding action is pending.',ADMIN),'Another Coding action is pending.');
 } finally { f.build.dispose();chat.dispose(); }
 for(const file of ['../src/zer0/state/buildController.ts','../src/zer0/chat/ConversationWorkspace.tsx'])assert.doesNotMatch(readFileSync(new URL(file,import.meta.url),'utf8'),/Refresh before changing location/,'old wording gone');
});
