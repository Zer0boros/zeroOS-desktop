import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ProductClient} from '../src/zer0/api/productClient';
import {NavigationController} from '../src/zer0/state/presentation';
import type {BuildTaskPage,BuildTaskView,BuildCatalog} from '../shared/buildObservation';
const project={id:'cp_fixture',name:'Example',path:'/synthetic/Documents/Example',allowedRoots:['app'],approvalScope:'scope',createdByBuild:true};
function view(id='task_a',patch:Partial<BuildTaskView>={}):BuildTaskView{return {id,projectId:project.id,prompt:'Build a synthetic page',status:'generating',updatedAt:1,budget:{steps:1,maxSteps:200,chargedTokens:4096,maxTokens:2000000,elapsedMs:25,maxWallMs:3600000},bindingDigest:null,evidence:[],interruption:false,dispositionAvailable:false,interruptionReason:null,active:true,continuedFrom:null,successors:[],latestStep:null,latestRun:null,stepCount:0,runCount:0,previewAvailable:false,...patch};}
const page=(task:BuildTaskView,revision='r1'):BuildTaskPage=>({version:1,id:task.id,revision,unchanged:false,reset:true,task,steps:[],runs:[],nextCursor:null});
const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));

test('failed Changes renders labelled source text without executing HTML or enabling candidate controls',async()=>{
 const f=await fixture(call=>{if(call.url.pathname==='/coding/build/candidate')return envelope({id:'task_a',revision:'failed-source',text:'FAILED / UNVALIDATED / NOT APPLICABLE\n+<script>globalThis.failedDraftExecuted=true</script>',nextCursor:null,totalChars:96,reset:false});});
 f.values.set('task_a',page(view('task_a',{status:'failed',active:false})));await f.build.selectTask('task_a');await f.build.loadDiff();
 const {BuildContextRail}=await import('../src/zer0/build/BuildWorkspace');
 const html=renderToStaticMarkup(React.createElement(BuildContextRail,{controller:f.build,state:f.build.getSnapshot(),tab:'Changes',onSelectTab:()=>{},overlay:false,onClose:()=>{}}));
 assert.match(html,/Retained failed changes/);assert.match(html,/FAILED \/ UNVALIDATED \/ NOT APPLICABLE/);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);
 for(const action of ['review','apply','preview'] as const){f.build.prepareAction(action);assert.equal(f.build.getSnapshot().review,null);}
 assert.ok(f.calls.every(call=>call.method==='GET'));assert.equal(f.build.getSnapshot().task?.bindingDigest,null);assert.equal(f.build.getSnapshot().task?.previewAvailable,false);f.build.dispose();
});

test('refused failed-draft reread clears previously displayed bytes without retry or mutation',async()=>{
 let reads=0;const f=await fixture(call=>{if(call.url.pathname==='/coding/build/candidate')return ++reads===1?envelope({id:'task_a',revision:'verified',text:'FAILED / UNVALIDATED / NOT APPLICABLE\nold source',nextCursor:'more',totalChars:100,reset:false}):new Response(JSON.stringify({ok:false,error:{message:'Retained failed draft changed.'}}),{status:503});});
 f.values.set('task_a',page(view('task_a',{status:'failed',active:false})));await f.build.selectTask('task_a');await f.build.loadDiff();assert.match(f.build.getSnapshot().diff,/old source/);
 await f.build.loadDiff(true);assert.equal(f.build.getSnapshot().diff,'');assert.equal(f.build.getSnapshot().diffCursor,null);assert.equal(f.build.getSnapshot().diffRevision,null);
 assert.equal(f.build.getSnapshot().error,null);assert.equal(f.build.getSnapshot().diffError,'Retained failed draft changed.');
 assert.equal(reads,2);assert.ok(f.calls.every(call=>call.method==='GET'));f.build.dispose();
});

test('failed task revision drift or unavailable authority clears cached failed Changes',async()=>{
 let denied=false;const f=await fixture(call=>{if(denied&&call.url.pathname==='/coding/build/task')return new Response(JSON.stringify({ok:false,error:{message:'Build observation authority unavailable.'}}),{status:403});});
 f.values.set('task_a',page(view('task_a',{status:'failed',active:false})));await f.build.selectTask('task_a');await f.build.loadDiff();assert.ok(f.build.getSnapshot().diff);
 f.values.set('task_a',page(view('task_a',{status:'failed',active:false,updatedAt:2}),'changed'));await f.build.refresh();assert.equal(f.build.getSnapshot().diff,'');
 await f.build.loadDiff();assert.ok(f.build.getSnapshot().diff);denied=true;await f.build.refresh();assert.equal(f.build.getSnapshot().diff,'');assert.equal(f.build.getSnapshot().diffCursor,null);f.build.dispose();
});

test('a repeated failed Changes read replaces its first page instead of duplicating source',async()=>{
 const f=await fixture(call=>{if(call.url.pathname==='/coding/build/candidate')return envelope({id:'task_a',revision:'failed-source',text:'FAILED / UNVALIDATED / NOT APPLICABLE\nsource',nextCursor:null,totalChars:43,reset:false});});f.values.set('task_a',page(view('task_a',{status:'failed',active:false})));await f.build.selectTask('task_a');
 await f.build.loadDiff();const before=f.build.getSnapshot().diff;await f.build.loadDiff();assert.equal(f.build.getSnapshot().diff,before);f.build.dispose();
});

test('an older pending failed Changes response cannot repopulate a newly changed task revision',async()=>{
 let release!:()=>void;const waiting=new Promise<void>(resolve=>{release=resolve;});
 const f=await fixture(async call=>{if(call.url.pathname==='/coding/build/candidate'){await waiting;return envelope({id:'task_a',revision:'old',text:'FAILED / UNVALIDATED / NOT APPLICABLE\nold source',nextCursor:null,totalChars:58,reset:false});}});
 f.values.set('task_a',page(view('task_a',{status:'failed',active:false})));await f.build.selectTask('task_a');const pending=f.build.loadDiff();
 f.values.set('task_a',page(view('task_a',{status:'failed',active:false,updatedAt:2}),'new'));await f.build.refresh();release();await pending;
 assert.equal(f.build.getSnapshot().diff,'');assert.equal(f.build.getSnapshot().diffRevision,null);f.build.dispose();
});
type Call={url:URL;method:string;body:Record<string,unknown>|null;signal:AbortSignal|null};
async function fixture(handler?:(call:Call)=>Promise<Response|void>|Response|void){
 const calls:Call[]=[];let catalog:BuildCatalog={version:1,projects:[project],tasks:[],nextCursor:null};const values=new Map([['task_a',page(view())],['task_b',page(view('task_b'))]]);
 const requestFetch:typeof fetch=async(input,init)=>{const call={url:new URL(String(input)),method:init?.method??'GET',body:init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:null,signal:init?.signal??null};calls.push(call);const response=await handler?.(call);if(response)return response;
  const path=call.url.pathname;if(path==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));if(path==='/session')return new Response(null,{status:204});if(path==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));if(path==='/coding/product/workspaces')return envelope({items:[],nextCursor:null});
  if(path==='/coding/build/catalog')return envelope(catalog);if(path==='/coding/projects/build-destination')return envelope({path:'/synthetic/Documents',scope:'app'});if(path==='/coding/build/task')return envelope(values.get(call.url.searchParams.get('id')!));if(path==='/coding/build/candidate')return envelope({id:call.url.searchParams.get('id'),revision:'r1',text:'synthetic diff',nextCursor:null,totalChars:14,reset:true});
  if(path==='/coding/projects/build')return envelope(project);if(path==='/coding/tasks/build')return envelope({id:'task_b'});if(path==='/coding/tasks/preview')return envelope({taskId:'task_a',entry:'app/index.html',dispatched:true,inspectionOnly:true});if(path.startsWith('/coding/tasks/'))return envelope({id:String(call.body?.id)});throw new Error('Unexpected '+path);};
 const {BuildClient}=await import('../src/zer0/api/buildClient');const {BuildController}=await import('../src/zer0/state/buildController');const nav=new NavigationController(new ProductClient(requestFetch));await nav.connect();nav.setScreen('build');const build=new BuildController(nav,new BuildClient(requestFetch));
 return {build,nav,calls,values,setCatalog:(value:BuildCatalog)=>{catalog=value;}};
}
test('a confirmed Discard refusal stays in the dialog after reread without offering another submission', async () => {
 const refusal = 'Discard was not performed. The Build remains unresolved because Runtime work is live or unconfirmed.';
 const f = await fixture(call => {
  if (call.url.pathname === '/coding/tasks/discard') return Response.json({ ok: false, error: { message: refusal } }, { status: 409 });
 });
 try {
  f.values.set('task_a', page(view('task_a', { status: 'failed', active: false })));
  await f.build.selectTask('task_a');
  f.build.prepareAction('discard');
  assert.equal(await f.build.confirmAction(), false);
  assert.equal(f.build.getSnapshot().error, refusal, 'the typed refusal reached the controller');
  await f.build.refresh();
  const { BuildReviewDialog } = await import('../src/zer0/build/BuildWorkspace');
  const render = () => renderToStaticMarkup(React.createElement(BuildReviewDialog, { controller: f.build, state: f.build.getSnapshot() }));
  assert.match(render(), /role="alert">Discard was not performed/);
  assert.match(render(), />Close<\/button>/);
  assert.doesNotMatch(render(), /Confirm Discard/);
  await f.build.confirmAction();
  assert.equal(f.calls.filter(call => call.url.pathname === '/coding/tasks/discard').length, 1);
  f.build.dismissReview();
  assert.equal(render(), '');
  assert.equal(f.build.getSnapshot().task?.status, 'failed');
 } finally { f.build.dispose(); }
});

test('an unconfirmed Discard keeps its unknown outcome and does not claim a refusal', async () => {
 const f = await fixture(call => {
  if (call.url.pathname === '/coding/tasks/discard') throw new TypeError('Synthetic lost response');
 });
 try {
  f.values.set('task_a', page(view('task_a', { status: 'failed', active: false })));
  await f.build.selectTask('task_a');
  f.build.prepareAction('discard');
  assert.equal(await f.build.confirmAction(), false);
  assert.equal(f.build.getSnapshot().review, null);
  assert.equal(f.build.getSnapshot().uncertain?.action, 'discard');
  assert.equal(f.calls.filter(call => call.url.pathname === '/coding/tasks/discard').length, 1);
 } finally { f.build.dispose(); }
});

test('opening Build reads safe destination and metadata without any mutation; creation requires review',async()=>{const f=await fixture();await f.build.open();assert.equal(f.build.getSnapshot().destination,'/synthetic/Documents');assert.ok(f.calls.every(c=>c.method==='GET'));f.build.setName('MyPage');f.build.prepareCreate();assert.equal(f.calls.filter(c=>c.method==='POST').length,0);await f.build.confirmAction();assert.deepEqual(f.calls.find(c=>c.url.pathname==='/coding/projects/build')?.body,{destination:'/synthetic/Documents',name:'MyPage',confirm:true});assert.equal(f.build.getSnapshot().projectId,project.id);f.build.dispose();});
test('Create/Build/live/review/Apply/saved version/follow-up uses existing owner controls',async()=>{const f=await fixture();await f.build.open();f.build.selectProject(project.id);f.build.setDraft('Build page');await f.build.submit();assert.equal(f.build.getSnapshot().taskId,'task_b');f.values.set('task_b',page(view('task_b',{status:'review_ready',active:false,bindingDigest:'digest',evidence:[{label:'Tests',ok:true,detail:'passed'}]}),'r2'));await f.build.refresh();f.build.prepareAction('review');await f.build.confirmAction();assert.deepEqual(f.calls.find(c=>c.url.pathname==='/coding/tasks/review')?.body,{id:'task_b',decision:'approve',candidateDigest:'digest'});f.values.set('task_b',page(view('task_b',{status:'approved',active:false,bindingDigest:'digest'}),'r3'));await f.build.refresh();f.build.prepareAction('apply');await f.build.confirmAction();assert.deepEqual(f.calls.find(c=>c.url.pathname==='/coding/tasks/merge')?.body,{id:'task_b',candidateDigest:'digest',confirm:true});f.values.set('task_b',page(view('task_b',{status:'merged',active:false,savedVersion:{commit:'saved',parent:'old',tree:'tree'}}),'r4'));await f.build.refresh();assert.equal(f.build.getSnapshot().task?.savedVersion?.commit,'saved');f.build.followUp();f.build.setDraft('Follow-up page');await f.build.submit();assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/build').length,2);f.build.dispose();});
test('changed revision replaces old step and RUN states and drains bounded pages',async()=>{let sequence=0;const f=await fixture(call=>{if(call.url.pathname!=='/coding/build/task')return;sequence++;if(sequence===1)return envelope({...page(view()),steps:[{n:1,action:'RUN',outcome:'unknown',summary:'Claimed'}],nextCursor:'next'});if(sequence===2)return envelope({...page(view()),reset:false,steps:[{n:2,action:'FINAL',outcome:'confirmed',summary:'FINAL confirmed'}]});return envelope({...page(view('task_a',{status:'review_ready',active:false}),'r2'),steps:[{n:1,action:'RUN',outcome:'confirmed',summary:'RUN settled'}],runs:[{id:'run1',argv:['--test'],state:'settled',result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:1,stdout:'passed',stderr:''}}]});});await f.build.selectTask('task_a');assert.equal(f.build.getSnapshot().steps.length,2);assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/build/task')[1].url.searchParams.get('cursor'),'next');await f.build.refresh();assert.equal(f.build.getSnapshot().steps[0].outcome,'confirmed');assert.equal(f.build.getSnapshot().runs[0].state,'settled');assert.equal(f.build.getSnapshot().steps.length,1);f.build.dispose();});
test('task switching cancels stale reads and does not mix delayed activity',async()=>{let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let slow=false;const f=await fixture(async call=>{if(slow&&call.url.pathname==='/coding/build/task'&&call.url.searchParams.get('id')==='task_a')await gate;});await f.build.selectTask('task_a');slow=true;const old=f.build.refresh();await f.build.selectTask('task_b');release();await old;assert.equal(f.build.getSnapshot().task?.id,'task_b');assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/build/task'&&c.url.searchParams.get('id')==='task_a').at(-1)?.signal?.aborted,true);f.build.dispose();});
test('selected-task reads never overlap on double refresh',async()=>{let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let slow=false;const f=await fixture(async call=>{if(slow&&call.url.pathname==='/coding/build/task')await gate;});await f.build.selectTask('task_a');slow=true;const pending=f.build.refresh();await f.build.refresh();assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/build/task').length,2);release();await pending;f.build.dispose();});
test('pending Continue suppresses double click and uncertain outcome is reconciled without resend',async()=>{let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});const f=await fixture(async call=>{if(call.url.pathname==='/coding/tasks/continue'){await gate;throw new TypeError('lost response');}});f.values.set('task_a',page(view('task_a',{status:'failed',active:false,interruption:true})));await f.build.selectTask('task_a');f.build.prepareAction('continue');const pending=f.build.confirmAction();await f.build.confirmAction();release();await pending;assert.equal(f.build.getSnapshot().uncertain?.action,'continue');f.build.prepareAction('continue');await f.build.confirmAction();await f.build.refresh();assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/continue').length,1);assert.equal(f.build.canContinue(),false);f.values.set('task_a',page(view('task_a',{status:'failed',active:false,interruption:true,successors:[{id:'task_b',projectId:project.id,title:'Successor',status:'review_ready',updatedAt:2,continuedFrom:'task_a',successors:[]}]}),'r2'));await f.build.refresh();assert.equal(f.build.getSnapshot().task?.successors[0].id,'task_b');f.build.dispose();});
test('known successor prevents sequential Continue even after task reselection',async()=>{const f=await fixture();f.values.set('task_a',page(view('task_a',{status:'failed',active:false,interruption:true,successors:[{id:'task_b',projectId:project.id,title:'Next',status:'failed',updatedAt:2,continuedFrom:'task_a',successors:[]}]})));await f.build.selectTask('task_a');f.build.prepareAction('continue');await f.build.confirmAction();assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/continue').length,0);f.build.dispose();});
test('legacy Preview intent refuses locally regardless of selected availability without retry',async()=>{const f=await fixture();f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'digest',previewAvailable:true})));await f.build.selectTask('task_a');f.build.prepareAction('preview');await f.build.confirmAction();assert.match(f.build.getSnapshot().error??'',/Preview.*disabled/i);await f.build.refresh();assert.ok(!f.calls.some(c=>c.url.pathname==='/coding/tasks/preview'));f.build.dispose();});
test('RUN passed only when settled; released and UNKNOWN remain honest',async()=>{const {buildRunLabel}=await import('../src/zer0/state/buildController');const run={id:'run',argv:['--test'],state:'settled' as const,result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:1,stdout:'',stderr:''}};assert.equal(buildRunLabel(run),'Command exited 0 · settled');assert.equal(buildRunLabel({...run,state:'released'}),'Released · historical result passed');assert.equal(buildRunLabel({...run,state:'unknown'}),'UNKNOWN · unresolved');});
test('Build rendering keeps model notes/final summary separate from verified outcomes and escapes text',async()=>{const f=await fixture();f.values.set('task_a',{...page(view('task_a',{status:'failed',active:false,interruption:true,finalSummary:'<b>Model claims done</b>',evidence:[{label:'Tests',ok:false,detail:'Actual failure'}]})),steps:[{n:1,action:'RUN',outcome:'refused',summary:'Trusted refusal',modelNote:'<script>claim</script>'}]});await f.build.selectTask('task_a');const {BuildWorkspace,BuildContextRail}=await import('../src/zer0/build/BuildWorkspace');const html=renderToStaticMarkup(React.createElement(BuildWorkspace,{controller:f.build,state:f.build.getSnapshot()}));assert.match(html,/Model-authored note/);assert.match(html,/&lt;script&gt;claim&lt;\/script&gt;/);assert.match(html,/Trusted refusal/);assert.match(html,/Model-authored final summary/);assert.match(html,/&lt;b&gt;Model claims done&lt;\/b&gt;/);assert.doesNotMatch(html,/<script>/);const rail=renderToStaticMarkup(React.createElement(BuildContextRail,{controller:f.build,state:f.build.getSnapshot(),tab:'Tests',onSelectTab(){},overlay:false,onClose(){}}));assert.match(rail,/Actual failure/);assert.match(rail,/FAIL/);f.build.dispose();});
test('authoritative successor reconciles uncertain Continue so Review and Apply work without resending predecessor',async()=>{const f=await fixture(call=>{if(call.url.pathname==='/coding/tasks/continue')throw new TypeError('lost response');});f.values.set('task_a',page(view('task_a',{status:'failed',active:false,interruption:true})));await f.build.selectTask('task_a');f.build.prepareAction('continue');await f.build.confirmAction();assert.equal(f.build.getSnapshot().uncertain?.action,'continue');f.values.set('task_a',page(view('task_a',{status:'failed',active:false,interruption:true,successors:[{id:'task_b',projectId:project.id,title:'Successor',status:'review_ready',updatedAt:2,continuedFrom:'task_a',successors:[]}]}),'r2'));await f.build.refresh();assert.equal(f.build.getSnapshot().uncertain,null);assert.equal(f.build.canContinue(),false);f.values.set('task_b',page(view('task_b',{status:'review_ready',active:false,bindingDigest:'newdigest',continuedFrom:'task_a'}),'b1'));await f.build.selectTask('task_b');f.build.prepareAction('review');await f.build.confirmAction();assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/continue').length,1);assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/review').length,1);f.build.dispose();});
test('definite Build refusal preserves the exact Owner draft for correction',async()=>{const f=await fixture(call=>{if(call.url.pathname==='/coding/tasks/build')return new Response(JSON.stringify({ok:false,error:{message:'Authority refused'}}),{status:403});});await f.build.open();f.build.selectProject(project.id);f.build.setDraft('Keep exact request\n<literal>');await f.build.submit();assert.equal(f.build.getSnapshot().draft,'Keep exact request\n<literal>');assert.equal(f.build.getSnapshot().uncertain,null);assert.match(f.build.getSnapshot().error??'',/Authority refused/);f.build.dispose();});
test('unchanged canonical revision still refreshes source-observed elapsed budget',async()=>{let reads=0;const f=await fixture(call=>{if(call.url.pathname==='/coding/build/task'&&++reads===2)return envelope({version:1,id:'task_a',revision:'r1',unchanged:true,reset:false,steps:[],runs:[],nextCursor:null,elapsedMs:12345});});await f.build.selectTask('task_a');await f.build.refresh();assert.equal(f.build.getSnapshot().task?.budget.elapsedMs,12345);assert.equal(f.build.getSnapshot().revision,'r1');f.build.dispose();});
test('pending Build submission suppresses duplicate clicks and preserves uncertain draft without retries',async()=>{let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});const f=await fixture(async call=>{if(call.url.pathname==='/coding/tasks/build'){await gate;throw new TypeError('response lost');}});await f.build.open();f.build.selectProject(project.id);f.build.setDraft('Owner request');const pending=f.build.submit();await f.build.submit();release();await pending;await f.build.submit();assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/build').length,1);assert.equal(f.build.getSnapshot().draft,'Owner request');assert.equal(f.build.getSnapshot().uncertain?.action,'build');f.build.dispose();});
test('read-only reconnect refreshes selected terminal task without restarting Build',async()=>{const f=await fixture();f.values.set('task_a',page(view('task_a',{status:'failed',active:false})));await f.build.selectTask('task_a');f.build.attach();await f.nav.connect();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(f.build.getSnapshot().taskId,'task_a');assert.equal(f.build.getSnapshot().task?.status,'failed');assert.ok(f.calls.every(c=>c.method==='GET'));f.build.dispose();});
test('selected active polling uses one timer and keeps one long-poll once backend reports terminal (B2: no Refresh button, so a settled view stays current)',async()=>{const f=await fixture();const {BuildController}=await import('../src/zer0/state/buildController');const {BuildClient}=await import('../src/zer0/api/buildClient');const callbacks=new Map<number,()=>void>();let serial=0;const source:typeof fetch=async(input)=>{const url=new URL(String(input));if(url.pathname==='/coding/build/task')return envelope(f.values.get(url.searchParams.get('id')!));if(url.pathname==='/coding/build/catalog')return envelope({version:1,projects:[project],tasks:[],nextCursor:null});return envelope({path:'/synthetic/Documents',scope:'app'});};const poll=new BuildController(f.nav,new BuildClient(source),{set:(callback)=>{const n=++serial;callbacks.set(n,callback);return n as unknown as ReturnType<typeof setTimeout>;},clear:timer=>{callbacks.delete(timer as unknown as number);}});poll.attach();await poll.selectTask('task_a');assert.equal(callbacks.size,1);f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false}),'r2'));const [key,callback]=[...callbacks.entries()][0];callbacks.delete(key);callback();await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(poll.getSnapshot().task?.status,'review_ready');assert.equal(callbacks.size,1,'one timer: the next long-poll, never a second one');poll.dispose();assert.equal(callbacks.size,0,'unmount stops it');f.build.dispose();});
test('retired Build screen alias displays only canonical conversation and never an old Caller answer',async()=>{const detail={executionId:'ce_old',threadId:'wt_old',turnId:'wu_old',threadRevision:1,requestText:'Old chat content must stay in Chat',phase:'terminal',outcome:'completed',publicationAcknowledged:true,previousExecutionId:null,selection:{provider:'fixture',model:'scripted',runtime:'fixture',mode:'chat',maxTokens:1024,temperature:0},budget:{generations:1,tools:0,checks:0,pendingAccess:0,dispatchDeadline:1},answer:'Old chat answer',pause:null,live:false,stopTarget:null,historyInert:true,workspaceIsolated:false,scopeBlocked:false,recovery:{callerSettled:true,workspaceAction:null,checkBlocked:false,requiresOwnerReview:false},pendingAccess:null};const f=await fixture(call=>{if(call.url.pathname==='/coding/product/workspaces')return envelope({items:[{kind:'workspace',id:'ws_old',label:'Old Chat Project',registeredAt:1,rootBinding:'a'.repeat(64),matchingCodingProjectIds:[],grantIds:[],grantCount:0,grantIdsTruncated:false,authorityState:'none',workState:'available'}],nextCursor:null});if(call.url.pathname==='/coding/product/threads')return envelope({items:[{id:'wt_old',workspaceId:'ws_old',revision:1,turnCount:1,lastTurnId:'wu_old',lastExecutionId:'ce_old'}],nextCursor:null});if(call.url.pathname==='/coding/product/executions')return envelope({items:[],nextCursor:null});if(call.url.pathname==='/coding/product/execution')return envelope(detail);});await f.nav.selectWorkspace('ws_old');await f.nav.selectThread('wt_old');await f.nav.selectExecution('ce_old');f.nav.setScreen('build');const {ZER0Shell}=await import('../src/zer0/ZER0Shell');const html=renderToStaticMarkup(React.createElement(ZER0Shell,{controller:f.nav}));assert.match(html,/aria-label="Conversation"/);assert.doesNotMatch(html,/No Coding draft observed|Conversation context/);assert.doesNotMatch(html,/Old chat content must stay in Chat|Old chat answer/);f.build.dispose();});
test('changed catalog cursor resets metadata and removes stale task rows instead of merging',async()=>{let catalogs=0;const row={id:'old',projectId:project.id,title:'Old',status:'failed' as const,updatedAt:1,continuedFrom:null,successors:[]};const f=await fixture(call=>{if(call.url.pathname==='/coding/build/catalog')return envelope(++catalogs===1?{version:1,projects:[project],tasks:[row],nextCursor:'old-cursor'}:{version:1,projects:[project],tasks:[{...row,id:'new',title:'New'}],nextCursor:null,reset:true});});await f.build.loadCatalog();await f.build.loadCatalog(true);assert.deepEqual(f.build.getSnapshot().tasks.map(row=>row.id),['new']);f.build.dispose();});

test('disabled Preview keeps exact active-task Stop usable and never sends Preview',async()=>{
 const f=await fixture();f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'digest',previewAvailable:true})));
 await f.build.selectTask('task_a');f.build.prepareAction('preview');await f.build.confirmAction();assert.equal(f.build.getSnapshot().uncertain,null);assert.match(f.build.getSnapshot().error??'',/Preview.*disabled/i);
 f.build.getSnapshot().uncertain={action:'preview',id:'task_a'}; // legacy in-memory uncertainty must still permit exact fresh Stop
 await f.build.selectTask('task_b');f.build.prepareAction('stop');assert.equal(f.build.getSnapshot().review?.action,'stop');await f.build.confirmAction();
 assert.deepEqual(f.calls.find(c=>c.url.pathname==='/coding/tasks/cancel')?.body,{id:'task_b'});assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/preview').length,0);assert.equal(f.build.getSnapshot().uncertain?.id,'task_a');f.build.dispose();
});

test('selected catalog row is refreshed from authoritative task projection without catalog replay',async()=>{
 const f=await fixture();f.setCatalog({version:1,projects:[project],tasks:[{id:'task_a',projectId:project.id,title:'Old',status:'generating',updatedAt:1,continuedFrom:null,successors:[]}],nextCursor:null});await f.build.loadCatalog();
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,updatedAt:2}),'new'));await f.build.selectTask('task_a');assert.equal(f.build.getSnapshot().tasks[0].status,'review_ready');assert.equal(f.build.getSnapshot().tasks[0].updatedAt,2);assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/build/catalog').length,1);f.build.dispose();
});

test('Stop requires fresh positive active identity even with unrelated uncertainty',async()=>{
 let unavailable=false;const f=await fixture(call=>{if(unavailable&&call.url.pathname==='/coding/build/task')throw new Error('read unavailable');});await f.build.selectTask('task_a');unavailable=true;await f.build.refresh();f.build.prepareAction('stop');assert.equal(f.build.getSnapshot().review,null);assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/cancel').length,0);f.build.dispose();
});
test('merged source keeps omissions and saved version while stale Preview controls stay unavailable',async()=>{
 const f=await fixture();f.values.set('task_a',page(view('task_a',{status:'merged',active:false,previewAvailable:true,previewSource:'current-project',savedVersion:{commit:'saved',parent:'old',tree:'tree'},omissions:['Prompt abbreviated for observation']})));await f.build.selectTask('task_a');const {BuildWorkspace}=await import('../src/zer0/build/BuildWorkspace');const html=renderToStaticMarkup(React.createElement(BuildWorkspace,{controller:f.build,state:f.build.getSnapshot()}));assert.doesNotMatch(html,/Preview current project/);assert.match(html,/Observation omissions/);assert.match(html,/Saved version/);f.build.prepareAction('preview');await f.build.confirmAction();assert.match(f.build.getSnapshot().error??'',/Preview.*disabled/i);assert.ok(f.calls.every(c=>c.method==='GET'));f.build.dispose();
});

test('transition from a bound candidate to failed clears its unverified cached Changes',async()=>{
 const f=await fixture();f.values.set('task_a',page(view('task_a',{status:'approved',active:false,bindingDigest:'bound',previewAvailable:true})));await f.build.selectTask('task_a');await f.build.loadDiff();assert.ok(f.build.getSnapshot().diff);
 f.values.set('task_a',page(view('task_a',{status:'failed',active:false,updatedAt:2}),'failed'));await f.build.refresh();
 assert.equal(f.build.getSnapshot().diff,'');assert.equal(f.build.getSnapshot().diffCursor,null);assert.equal(f.build.getSnapshot().diffRevision,null);assert.ok(f.calls.every(call=>call.method==='GET'));f.build.dispose();
});

test('a pending bound candidate response cannot populate Changes after transition to failed',async()=>{
 let release!:()=>void;const waiting=new Promise<void>(resolve=>{release=resolve;});
 const f=await fixture(async call=>{if(call.url.pathname==='/coding/build/candidate'){await waiting;return envelope({id:'task_a',revision:'bound',text:'old bound source',nextCursor:null,totalChars:16,reset:false});}});
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'bound',previewAvailable:true})));await f.build.selectTask('task_a');const pending=f.build.loadDiff();
 f.values.set('task_a',page(view('task_a',{status:'failed',active:false,updatedAt:2}),'failed'));await f.build.refresh();release();await pending;
 assert.equal(f.build.getSnapshot().diff,'');assert.equal(f.build.getSnapshot().diffRevision,null);assert.ok(f.calls.every(call=>call.method==='GET'));f.build.dispose();
});

test('disabled Preview cannot be enabled by stale availability or a retained confirmation; no POST',async()=>{
 const f=await fixture();f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'digest',previewAvailable:true})));
 await f.build.selectTask('task_a');f.build.prepareAction('preview');assert.equal(f.build.getSnapshot().review,null);assert.match(f.build.getSnapshot().error??'',/Preview.*disabled/i);
 f.build.getSnapshot().review={action:'preview',id:'task_a',digest:'digest'};await f.build.confirmAction();
 assert.equal(f.build.getSnapshot().review,null);assert.match(f.build.getSnapshot().error??'',/Preview.*disabled/i);assert.equal(f.calls.filter(c=>c.method==='POST').length,0);assert.equal(f.build.getSnapshot().uncertain,null);f.build.dispose();
});
test('legacy Build and conversation Preview surfaces show deferral with no HTML launch control',async()=>{
 const f=await fixture();f.values.set('task_a',page(view('task_a',{status:'merged',active:false,previewAvailable:true,previewSource:'current-project'})));await f.build.selectTask('task_a');
 const {BuildWorkspace,BuildContextRail}=await import('../src/zer0/build/BuildWorkspace');
 const work=renderToStaticMarkup(React.createElement(BuildWorkspace,{controller:f.build,state:f.build.getSnapshot()}));
 const rail=renderToStaticMarkup(React.createElement(BuildContextRail,{controller:f.build,state:f.build.getSnapshot(),tab:'Preview',onSelectTab:()=>{},overlay:false,onClose:()=>{}}));
 assert.doesNotMatch(work+rail,/Preview current project|Preview HTML|default viewer|Confirm Open/);assert.match(rail,/Preview.*disabled/i);assert.match(rail,/Changes/);assert.ok(f.calls.every(c=>c.method==='GET'));f.build.dispose();
});

test('Stop during polling still honours a definite server cancellation refusal without replay',async()=>{
 let hold=false,entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{release=r;});
 const f=await fixture(async call=>{
  if(hold&&call.url.pathname==='/coding/build/task'){hold=false;entered();await gate;}
  if(call.url.pathname==='/coding/tasks/cancel')return new Response(JSON.stringify({ok:false,error:{message:'Cancellation authority refused'}}),{status:403});
 });
 await f.build.selectTask('task_a');hold=true;const reading=f.build.refresh();
 try{await started;await f.build.stopCurrent();assert.match(f.build.getSnapshot().error??'',/Cancellation authority refused/);assert.equal(f.build.getSnapshot().uncertain,null);
  release();await reading;await f.build.refresh();assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/cancel').length,1);
 }finally{release();await reading;f.build.dispose();}
});

test('retained view detach releases pending Changes loading without accepting stale bytes or blocking the next verified read',async()=>{
 let release!:(()=>void),entered!:(()=>void),count=0;const wait=new Promise<void>(r=>{release=r;}),started=new Promise<void>(r=>{entered=r;});
 const f=await fixture(async call=>{if(call.url.pathname==='/coding/build/candidate'){if(++count===1){entered();await wait;}return envelope({id:'task_a',revision:'verified',text:count===1?'old late bytes':'current verified bytes',nextCursor:null,totalChars:22,reset:false});}});
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'binding'})));await f.build.selectTask('task_a');const pending=f.build.loadDiff();await started;f.build.dispose();release();await pending;
 assert.equal(f.build.getSnapshot().diffLoading,false);assert.equal(f.build.getSnapshot().diff,'');
 assert.equal(f.build.getSnapshot().stale,true);await f.build.loadDiff();assert.equal(count,1);
 await f.build.refresh();assert.equal(f.build.getSnapshot().stale,false);
 await f.build.loadDiff();assert.equal(count,2);assert.equal(f.build.getSnapshot().diff,'current verified bytes');assert.ok(f.calls.every(c=>c.method==='GET'));f.build.dispose();
});


test('normal candidate reread replaces the first page while explicit continuation appends once',async()=>{
 const f=await fixture(call=>{if(call.url.pathname==='/coding/build/candidate'){const more=!!call.url.searchParams.get('cursor');return envelope({id:'task_a',revision:'same',text:more?'second\n':'first\n',nextCursor:more?null:'next',totalChars:13,reset:false});}});
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'digest'})));await f.build.selectTask('task_a');
 try{await f.build.loadDiff();await f.build.loadDiff();assert.equal(f.build.getSnapshot().diff,'first\n');await f.build.loadDiff(true);assert.equal(f.build.getSnapshot().diff,'first\nsecond\n');assert.ok(f.calls.every(c=>c.method==='GET'));}finally{f.build.dispose();}
});


test('healthy background task observation keeps displayed Save and review actions usable',async()=>{
 let hold=false,entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{release=r;});
 const f=await fixture(async call=>{if(hold&&call.url.pathname==='/coding/build/task'){hold=false;entered();await gate;}});
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'candidate-a'})));await f.build.selectTask('task_a');
 hold=true;const reading=f.build.refresh();
 try{await started;assert.equal(f.build.canAct(),true,'an unchanged background read must not pulse current action availability');
  const {SeedControls}=await import('../src/zer0/chat/ConversationWorkspace');
  const html=renderToStaticMarkup(React.createElement(SeedControls,{build:f.build,buildState:f.build.getSnapshot(),chat:{} as import('../src/zer0/state/conversationController').ConversationController,state:{phase:'idle',stale:false} as import('../src/zer0/state/conversationController').ConversationState}));
  // Codex pass: the transcript copy shows status only; the trigger is in the result card's More menu.
  assert.equal(html,'<section aria-label="Saved work"></section>');
  const menu=renderToStaticMarkup(React.createElement(SeedControls,{placement:'menu',build:f.build,buildState:f.build.getSnapshot(),chat:{} as import('../src/zer0/state/conversationController').ConversationController,state:{phase:'idle',stale:false} as import('../src/zer0/state/conversationController').ConversationState}));
  assert.match(menu,/<button type="button">Save a copy elsewhere…<\/button>/);f.build.prepareAction('review');assert.equal(f.build.getSnapshot().review?.digest,'candidate-a');
  const {BuildReviewDialog}=await import('../src/zer0/build/BuildWorkspace');const dialog=renderToStaticMarkup(React.createElement(BuildReviewDialog,{controller:f.build,state:f.build.getSnapshot()}));assert.doesNotMatch(dialog,/<button[^>]*disabled[^>]*>Confirm/);
 }
 finally{release();await reading;f.build.dispose();}
});


test('initial task read and failed/stale recovery keep action controls closed',async()=>{
 let hold=true,deny=false,entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{release=r;});
 const f=await fixture(async call=>{if(call.url.pathname==='/coding/build/task'){if(hold){hold=false;entered();await gate;}if(deny)return new Response(JSON.stringify({ok:false,error:{message:'Observation unavailable'}}),{status:503});}});
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'a'})));const initial=f.build.selectTask('task_a');
 try{await started;assert.equal(f.build.getSnapshot().loading,true);assert.equal(f.build.canAct(),false);release();await initial;assert.equal(f.build.canAct(),true);deny=true;await f.build.refresh();assert.equal(f.build.getSnapshot().stale,true);assert.equal(f.build.canAct(),false);f.build.prepareAction('review');assert.equal(f.build.getSnapshot().review,null);assert.ok(f.calls.every(c=>c.method==='GET'));}
 finally{release();await initial;f.build.dispose();}
});

for(const lateFailure of [false,true])test(`explicit review supersedes older background ${lateFailure?'failure':'success'} and remains busy until reconciliation`,async()=>{
 let holdRead=false,entered!:()=>void,release!:()=>void,mutating!:()=>void,finish!:()=>void;
 const started=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{release=r;}),actionStarted=new Promise<void>(r=>{mutating=r;}),actionGate=new Promise<void>(r=>{finish=r;});
 const f=await fixture(async call=>{
  if(holdRead&&call.url.pathname==='/coding/build/task'){holdRead=false;entered();await gate;if(lateFailure)throw new TypeError('late obsolete read failed');return envelope(page(view('task_a',{status:'review_ready',active:false,bindingDigest:'late-old'}),'old-late'));}
  if(call.url.pathname==='/coding/tasks/review'){mutating();await actionGate;return envelope({id:'task_a'});}
 });
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'a'})));await f.build.selectTask('task_a');f.build.prepareAction('review');holdRead=true;const reading=f.build.refresh();
 try{await started;const action=f.build.confirmAction();await actionStarted;assert.equal(f.build.getSnapshot().busy,true);assert.equal(f.build.canAct(),false);assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/build/task').at(-1)?.signal?.aborted,true);await f.build.confirmAction();
  f.values.set('task_a',page(view('task_a',{status:'approved',active:false,bindingDigest:'a'}),'approved-current'));finish();await action;release();await reading;
  assert.equal(f.build.getSnapshot().revision,'approved-current');assert.equal(f.build.getSnapshot().task?.status,'approved');assert.equal(f.build.getSnapshot().busy,false);assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/review').length,1);assert.equal(f.calls.find(c=>c.url.pathname==='/coding/tasks/review')?.body?.candidateDigest,'a');
 }finally{release();finish();await reading;f.build.dispose();}
});

test('background candidate change updates current eligibility without rebinding an existing approval',async()=>{
 const f=await fixture();f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'a'})));await f.build.selectTask('task_a');f.build.prepareAction('review');
 try{f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'b'}),'candidate-b'));await f.build.refresh();assert.equal(f.build.getSnapshot().task?.bindingDigest,'b');assert.equal(f.build.getSnapshot().review?.digest,'a','never silently substitute the newly observed candidate for the reviewed one');f.build.dismissReview();f.build.prepareAction('review');assert.equal(f.build.getSnapshot().review?.digest,'b');
  f.values.set('task_a',page(view('task_a',{status:'failed',active:false,bindingDigest:null}),'failed-current'));await f.build.refresh();f.build.dismissReview();f.build.prepareAction('review');assert.equal(f.build.getSnapshot().review,null);assert.ok(f.calls.every(c=>c.method==='GET'));
 }finally{f.build.dispose();}
});


test('stale task recovery keeps actions disabled until the replacement observation settles',async()=>{
 let reads=0,entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{release=r;});
 const f=await fixture(async call=>{if(call.url.pathname==='/coding/build/task'){reads++;if(reads===2)throw new TypeError('read unavailable');if(reads===3){entered();await gate;}}});
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'a'})));await f.build.selectTask('task_a');await f.build.refresh();const recovering=f.build.refresh();
 try{await started;assert.equal(f.build.getSnapshot().loading,true);assert.equal(f.build.getSnapshot().stale,true);assert.equal(f.build.canAct(),false);release();await recovering;assert.equal(f.build.getSnapshot().loading,false);assert.equal(f.build.getSnapshot().stale,false);assert.equal(f.build.canAct(),true);}
 finally{release();await recovering;f.build.dispose();}
});

test('action during task polling releases concurrent candidate-read loading ownership',async()=>{
 let holdTask=false,holdDiff=true,taskEntered!:()=>void,diffEntered!:()=>void,releaseTask!:()=>void,releaseDiff!:()=>void;
 const taskStarted=new Promise<void>(r=>{taskEntered=r;}),diffStarted=new Promise<void>(r=>{diffEntered=r;}),taskGate=new Promise<void>(r=>{releaseTask=r;}),diffGate=new Promise<void>(r=>{releaseDiff=r;});
 const f=await fixture(async call=>{
  if(holdTask&&call.url.pathname==='/coding/build/task'){holdTask=false;taskEntered();await taskGate;}
  if(holdDiff&&call.url.pathname==='/coding/build/candidate'){holdDiff=false;diffEntered();await diffGate;}
 });
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'a'})));await f.build.selectTask('task_a');f.build.prepareAction('review');
 const diff=f.build.loadDiff();await diffStarted;holdTask=true;const poll=f.build.refresh();await taskStarted;
 try{
  assert.equal(f.build.canAct(),true);await f.build.confirmAction();assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/review').length,1);
  releaseTask();releaseDiff();await Promise.all([poll,diff]);
  assert.equal(f.build.getSnapshot().diffLoading,false,'superseded candidate read must not leave Read changes permanently disabled');
 }finally{releaseTask();releaseDiff();await Promise.all([poll,diff]);f.build.dispose();}
});


for(const historical of [false,true])test(`task-poll action leaves ${historical?'historical':'selected'} result read able to settle`,async()=>{
 let holdTask=false,taskEntered!:()=>void,resultEntered!:()=>void,releaseTask!:()=>void,releaseResult!:()=>void;
 const taskStarted=new Promise<void>(r=>{taskEntered=r;}),resultStarted=new Promise<void>(r=>{resultEntered=r;}),taskGate=new Promise<void>(r=>{releaseTask=r;}),resultGate=new Promise<void>(r=>{releaseResult=r;});
 const f=await fixture(async call=>{
  if(holdTask&&call.url.pathname==='/coding/build/task'){holdTask=false;taskEntered();await taskGate;}
  if(call.url.pathname==='/coding/build/result'){resultEntered();await resultGate;return envelope({version:1,taskId:historical?'task_b':'task_a',revision:'result-r1',candidateDigest:'a',state:'draft',directory:'/synthetic/output',files:[{path:'app/index.html',change:'created'}]});}
 });
 f.values.set('task_a',page(view('task_a',{status:'review_ready',active:false,bindingDigest:'a'})));f.values.set('task_b',page(view('task_b',{status:'review_ready',active:false,bindingDigest:'a'})));await f.build.selectTask('task_a');if(historical)await f.build.loadHistory(['task_b']);f.build.prepareAction('review');
 const result=historical?f.build.loadHistoricalResult('task_b'):f.build.loadResult();await resultStarted;holdTask=true;const poll=f.build.refresh();await taskStarted;
 try{await f.build.confirmAction();releaseTask();releaseResult();await Promise.all([poll,result]);const observed=historical?f.build.getSnapshot().history?.task_b:f.build.getSnapshot();assert.equal(observed?.resultLoading,false);assert.equal(observed?.result?.taskId,historical?'task_b':'task_a');assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/review').length,1);}
 finally{releaseTask();releaseResult();await Promise.all([poll,result]);f.build.dispose();}
});
