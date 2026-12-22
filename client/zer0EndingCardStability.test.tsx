import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ConversationWorkspace,DraftActivity,TurnBuildActivity} from '../src/zer0/chat/ConversationWorkspace';
import {ConversationController} from '../src/zer0/state/conversationController';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {BuildController} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {endingReason} from '../src/zer0/review/EndingCard';
import {failureView} from '../src/zer0/gates/failureModel';
import type {BuildTaskView} from '../shared/buildObservation';

test('both failure surfaces explain the recorded folder refusal even without a draft', () => {
 const task = conversationView('scope-failed', {status:'failed', active:false, candidateRecorded:false,
  stopReason:'protocol_invalid', error:{what:'Coding Runtime candidate failed.', why:'BUILD_OUT_OF_FOLDER: Two out-of-folder attempts; task stopped.', change:'', verify:''}});
 assert.match(endingReason(task) ?? '', /outside the allowed folder/i);
 assert.match(failureView(task,{canContinue:false})?.reason ?? '', /outside the allowed folder/i);
});

/** ZER0-ENDING-CARD-FLICKER-01: synthetic task pages through the real Build polling fold; no app, model or data. */
async function scripted(first:BuildTaskView){
 const f=await conversationFixture();let current=first,revision=0;
 const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));
  if(u.pathname==='/coding/build/task')return new Response(JSON.stringify({ok:true,data:{version:1,id:current.id,revision:'r'+(++revision),
   unchanged:false,reset:true,task:current,steps:[],runs:[],nextCursor:null}}));
  if(u.pathname==='/coding/build/result')return new Response(JSON.stringify({ok:false,error:{message:'unavailable'}}),{status:409});
  return f.fetcher(input,init);};
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
 await build.selectTask(first.id);
 const observe=()=>{const html=renderToStaticMarkup(<DraftActivity build={build} state={build.getSnapshot()}/>);
  return {card:html.includes('aria-label="Build outcome"'),live:html.includes('data-live=""'),thinking:/zer0-live-text[^>]*>Thinking</.test(html)};};
 return {html:()=>renderToStaticMarkup(<DraftActivity build={build} state={build.getSnapshot()}/>),observe,next:async(task:BuildTaskView)=>{current=task;await build.refresh();return observe();},dispose:()=>{build.dispose();f.dispose();}};
}

test('a finished draft keeps its ending card while its own approve, Apply and Undo gates hold the task', async () => {
 const id='task-stable';
 const s=await scripted(conversationView(id,{status:'generating',active:true,bindingDigest:null}));
 try {
  assert.deepEqual(s.observe(),{card:false,live:true,thinking:true},'still writing the draft');
  const seen=[
   await s.next(conversationView(id,{status:'review_ready',active:false})),
   await s.next(conversationView(id,{status:'review_ready',active:true})),  // approve gate (Approve for me or a click)
   await s.next(conversationView(id,{status:'approved',active:false})),
   await s.next(conversationView(id,{status:'applying',active:true})),      // Apply gate writing the folder
   await s.next(conversationView(id,{status:'merged',active:false})),
   await s.next(conversationView(id,{status:'merged',active:true})),        // Undo or Show in Finder on the same result
   await s.next(conversationView(id,{status:'merged',active:false})),
  ];
  assert.deepEqual(seen.map(v=>v.card),[true,true,true,true,true,true,true],'the ending card never disappears for the same finished run');
  assert.deepEqual(seen.map(v=>v.thinking),[false,false,false,false,false,false,false],'no stale return to Thinking');
  assert.deepEqual(seen.map(v=>v.live),[false,false,false,false,false,false,false],'no working line for a gate on a finished draft');
 } finally { s.dispose(); }
});

test('a legitimate continuation of the same task and a next task still show live work', async () => {
 const id='task-continue';
 const s=await scripted(conversationView(id,{status:'review_ready',active:false}));
 try {
  assert.equal(s.observe().card,true);
  for(const status of ['queued','preparing','generating','testing'] as const){
   const v=await s.next(conversationView(id,{status,active:true}));
   assert.equal(v.card,false,status+': a draft being written or checked has no ending card yet');
   assert.equal(v.live,true,status+': live work is shown');
  }
  assert.equal((await s.next(conversationView(id,{status:'generating',active:true}))).thinking,true,'a repair turn says Thinking');
  const done=await s.next(conversationView(id,{status:'review_ready',active:false}));
  assert.deepEqual(done,{card:true,live:false,thinking:false},'the repaired draft ends once');
 } finally { s.dispose(); }
 const n=await scripted(conversationView('task-next',{status:'generating',active:true,bindingDigest:null}));
 try { assert.deepEqual(n.observe(),{card:false,live:true,thinking:true},'a new next task shows its own work'); }
 finally { n.dispose(); }
});

// ---- ZER0-ENDING-CARD-FLICKER-01 (inner card) and ZER0-CARD-UNDO-STATE-01: the full card with its gates context. ----
import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
import {fixture,envelope,view as gatesView,type Call} from './zer0aGates.fixture';
import {ReviewGatesContext} from '../src/zer0/gates/reviewGates';
before(disabledIdentityPresentation);

type Seen={outer:boolean;inner:boolean;files:string[];rows:string[];mark:string|null;markLabel:string|null;status:string|null;
 live:boolean;thinking:boolean;text:string;buttons:{text:string;disabled:boolean}[]};
/** What a person sees and what VoiceOver reads, from the real DraftActivity with the real gates context. */
function seen(f:Awaited<ReturnType<typeof fixture>>):Seen{
 const html=renderToStaticMarkup(<ReviewGatesContext.Provider value={f.gates}><DraftActivity build={f.build} state={f.build.getSnapshot()}/></ReviewGatesContext.Provider>).replace(/&#x27;/g,"'");
 const mark=/<span class="zer0-codex-state"[^>]*aria-label="([^"]*)"[^>]*><span class="zer0-codex-state-mark"[^>]*>([^<]*)<\/span>/.exec(html);
 const visibleHtml=html.replace(/<span class="zer0-sr-only"[^>]*>[^<]*<\/span>/g,'');
 return {outer:html.includes('aria-label="Build outcome"'),inner:html.includes('aria-label="Result"'),
  files:[...html.matchAll(/<button type="button" class="zer0-codex-file"[^>]*>.*?<code>([^<]*)<\/code>/g)].map(m=>m[1]),
  rows:[...html.matchAll(/<li data-tone="[^"]*"[^>]*><span class="zer0-codex-row-mark"[^>]*>[^<]*<\/span><span class="zer0-sr-only">[^<]*<\/span><strong>([^<]*)<\/strong>/g)].map(m=>m[1]),
  mark:mark?.[2]??null,markLabel:mark?.[1]??null,status:/<span class="zer0-sr-only" role="status">([^<]*)<\/span>/.exec(html)?.[1]??null,
  live:html.includes('data-live=""'),thinking:/zer0-live-text[^>]*>Thinking</.test(html),
  text:visibleHtml.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/\s+/g,' ').trim(),
  buttons:[...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(m=>({text:m[2].replace(/<[^>]+>/g,'').trim(),disabled:/ disabled=""/.test(m[1])})).filter(b=>b.text)};
}
async function at(f:Awaited<ReturnType<typeof fixture>>,patch:Record<string,unknown>){f.state.task={...f.state.task,...patch} as typeof f.state.task;await f.build.refresh();if(!f.build.getSnapshot().diff&&!f.build.getSnapshot().task?.active)await f.build.loadDiff();return seen(f);}
const FILES=['app/index.html','app/new.js','app/old.css'];

test('a stopped Coding card offers the retry path that its controls actually support', async () => {
 const f=await fixture(()=>'review');
 try {
  const stopped={status:'cancelled',active:false,stepCount:1,dispositionAvailable:true,interruption:false};
  const initial=await at(f,stopped);
  assert.match(initial.text,/Choose Review interruption, then confirm closing this task. If Continue becomes available, use it to start a new task/);
  assert.ok(initial.buttons.some(button=>button.text==='Review interruption'&&!button.disabled));
  assert.ok(!initial.buttons.some(button=>button.text==='Continue'));
  const {BuildReviewDialog}=await import('../src/zer0/build/BuildWorkspace');
  await f.build.prepareAction('dispose');
  const markup=renderToStaticMarkup(<BuildReviewDialog controller={f.build} state={f.build.getSnapshot()}/>);
  assert.match(markup,/Confirm closing this task/);
  assert.match(markup,/does not restart/);
  assert.doesNotMatch(markup,/terminalizes|RUN custody|Dispose interrupted task/);
  f.build.dismissReview();
  const unavailable=await at(f,{...stopped,dispositionAvailable:false});
  assert.match(unavailable.text,/Start a new Coding chat to try this request separately/);
  assert.ok(!unavailable.buttons.some(button=>button.text==='Review interruption'||button.text==='Continue'));
  const reviewed=await at(f,{...stopped,status:'failed',interruption:true,dispositionAvailable:false});
  assert.ok(reviewed.buttons.some(button=>button.text==='Continue'&&!button.disabled));
  assert.doesNotMatch(reviewed.text,/Send a new message to continue|choose Review interruption, then Continue/);
 } finally {f.build.dispose();}
});

test('the inner result keeps its files, checks and outcome through approve, Apply and Undo; its controls stay locked while busy', async () => {
 const f=await fixture(()=>'review');
 try {
  await f.build.loadDiff();
  const ready=seen(f);
  assert.equal(ready.inner,true);assert.deepEqual(ready.files,FILES,'the files are shown once the draft is ready');
  const checks=ready.rows;assert.ok(checks.length>0,'a checks row is shown');
  const primary=ready.buttons.find(b=>/Review changes|Apply/.test(b.text));assert.ok(primary&&!primary.disabled,'the ready draft offers its primary action');
  const steps:[string,Record<string,unknown>][]=[
   ['approve gate',{status:'review_ready',active:true}],
   ['approved',{status:'approved',active:false}],
   ['Apply gate',{status:'applying',active:true}],
   ['applied',{status:'merged',active:false}],
   ['Undo gate',{status:'merged',active:true}],
  ];
  for(const [label,patch] of steps){
   const v=await at(f,patch);
   assert.equal(v.outer,true,label+': outer card');
   assert.equal(v.inner,true,label+': the inner result stays');
   assert.deepEqual(v.files,FILES,label+': the files stay visible');
   assert.deepEqual(v.rows,checks,label+': the checks stay visible');
   assert.equal(v.live,false,label+': no working line');assert.equal(v.thinking,false,label+': no Thinking');
   if(patch.active){
    assert.ok(v.buttons.filter(b=>/Review changes|Apply|Show in Finder|Discard/.test(b.text)).every(b=>b.disabled),label+': every action button is disabled while the gate runs: '+JSON.stringify(v.buttons));
    assert.ok(!v.buttons.some(b=>b.text==='Undo'),label+': Undo is never offered while busy');
   }
  }
  const applied=await at(f,{status:'merged',active:false});
  assert.equal(applied.mark,'✓');assert.equal(applied.markLabel,'Applied');assert.equal(applied.status,'Applied to your folder');
  assert.ok(!applied.buttons.some(b=>b.text==='Undo'),'an ordinary applied result offers no Undo (3000a39)');
  assert.ok(applied.buttons.length>0&&applied.buttons.every(b=>!b.disabled),'its remaining actions unlock once the Apply settled: '+JSON.stringify(applied.buttons));
 } finally { f.build.dispose(); }
});

test('after a confirmed Undo the card says Apply undone, visibly and to VoiceOver, and never Applied', async () => {
 const f=await fixture(()=>'review',async(call:Call,state)=>{if(call.path==='/coding/tasks/undo-apply'){state.task={...state.task,undo:{state:'undone'}} as typeof state.task;return envelope({id:'task_a'});}});
 try {
  const applied=await at(f,{status:'merged',active:false});
  assert.equal(applied.markLabel,'Applied');
  f.gates.undo.request(undefined,'card');await f.gates.undo.confirm();
  const done=seen(f);
  assert.equal(done.outer&&done.inner,true,'the card stays');
  assert.deepEqual(done.files,FILES,'the files the Apply touched stay listed');
  assert.match(done.text,/Apply undone/,'visible outcome line');
  assert.equal(done.status,'Apply undone','VoiceOver status');
  assert.equal(done.markLabel,'Apply undone','the mark is labelled with the real outcome');
  assert.notEqual(done.mark,'✓','no success checkmark after Undo');
  assert.doesNotMatch(done.text+' '+done.status+' '+done.markLabel,/Applied/,'nothing still claims Applied');
  assert.ok(!done.buttons.some(b=>b.text==='Undo'),'Undo is single-use');
 } finally { f.build.dispose(); }
});

test('a refused or half-finished Undo never claims Apply undone', async () => {
 const refused=await fixture(()=>'review',async(call:Call)=>{if(call.path==='/coding/tasks/undo-apply')return envelope('Folder drift (code: UNDO_DRIFT)',409);});
 try {
  await at(refused,{status:'merged',active:false});
  refused.gates.undo.request(undefined,'card');await refused.gates.undo.confirm();
  const v=seen(refused);
  assert.equal(v.status,'Applied to your folder','a refused Undo changed nothing: the folder is still applied');
  assert.equal(v.mark,'✓');assert.doesNotMatch(v.text,/Apply undone/);
  assert.match(v.text,/Undo isn't working\. Contact your Admin\./,'the fixed refusal line');
 } finally { refused.build.dispose(); }
 const half=await fixture(()=>'review');
 try {
  const v=await at(half,{status:'merged',active:false,undo:{state:'undo-incomplete'}});
  assert.equal(v.status,"Undo didn't finish in todo-app.",'VoiceOver status follows the server');
  assert.equal(v.markLabel,"Undo didn't finish in todo-app.");assert.notEqual(v.mark,'✓');
  assert.match(v.text,/Undo didn't finish in todo-app\./);assert.doesNotMatch(v.text,/Apply undone/);
  assert.doesNotMatch(v.status+' '+v.markLabel,/Applied/);
 } finally { half.build.dispose(); }
});

test('genuine new drafting still replaces the card with live work', async () => {
 const f=await fixture(()=>'review');
 try {
  await at(f,{status:'merged',active:false,undo:{state:'undone'}});
  for(const status of ['queued','preparing','generating','testing'] as const){
   const v=await at(f,{status,active:true,undo:undefined});
   assert.equal(v.inner,false,status+': no result for a draft still being written');
   assert.equal(v.live,true,status+': live work');
  }
  assert.equal((await at(f,{status:'generating',active:true})).thinking,true);
  f.state.task=gatesView('task_b',{status:'generating',active:true,bindingDigest:null});await f.build.selectTask('task_b');
  const next=seen(f);assert.equal(next.inner,false);assert.equal(next.live,true,'a new task shows its own work');
 } finally { f.build.dispose(); }
});

test('while the server is still undoing, the card says Undoing…, never that Undo did not finish', async () => {
 // Seen in the ea86240 preview: the server reports undo-incomplete while its own Undo still holds the task.
 const f=await fixture(()=>'review');
 try {
  await at(f,{status:'merged',active:false});
  const running=await at(f,{status:'merged',active:true,undo:{state:'undo-incomplete'}});
  assert.equal(running.status,'Undoing…','VoiceOver status while the Undo runs');
  assert.equal(running.markLabel,'Undoing…');
  assert.doesNotMatch(running.text+' '+running.status,/didn't finish|Apply undone|Applied/);
  assert.equal(running.inner,true,'the result stays while the Undo runs');
  assert.ok(!running.buttons.some(b=>b.text==='Undo'),'no second Undo while it runs');
  const done=await at(f,{status:'merged',active:false,undo:{state:'undone'}});
  assert.equal(done.status,'Apply undone');
  const stuck=await at(f,{status:'merged',active:false,undo:{state:'undo-incomplete'}});
  assert.equal(stuck.status,"Undo didn't finish in todo-app.",'only a settled, unfinished Undo says it did not finish');
 } finally { f.build.dispose(); }
});

test('a pending same-draft revision reads its own work reference and never borrows the earlier card',async()=>{
 const f=await conversationFixture();
 try{
  f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});
  const chatId=f.chat.getSnapshot().selectedId!;
  const workspace=structuredClone(f.workspace()),chat=workspace.conversations.find(c=>c.id===chatId)!;
  const first=chat.messages[0].workRef!;
  const reference={...first,version:2 as const,requestId:'request-2',taskId:'task-2',expectedDraftRevision:1,
   previousTask:{taskId:first.taskId,submission:'a'.repeat(64)}};
  chat.messages.push({id:'new-turn',role:'user',content:'Change the heading to Bonjour.',createdAt:2,workRef:reference});
  f.setWorkspace({...workspace,revision:workspace.revision+1});
  const draft={id:first.draftId,conversationId:chatId,access:'user',revision:1,headId:first.taskId};
  f.setTask(conversationView(first.taskId,{draft:{...draft,headId:reference.taskId}}));
  f.setTask(conversationView(reference.taskId,{draft:{...draft,revision:2,headId:reference.taskId}}));
  const priorSelection=f.build.getSnapshot();
  const pending=f.holdTaskRead();
  const read=f.chat.refresh();await pending.started;
  try{
   const earlier=f.build.getSnapshot();
   const incoming=renderToStaticMarkup(<TurnBuildActivity reference={reference} latest conversationId={chatId} access="user" build={f.build} state={priorSelection}/>);
   assert.doesNotMatch(incoming,/zer0-codex-card|Review changes/,'the earlier draft cannot supply the new turn’s review controls');
   assert.equal(earlier.taskId,reference.taskId,'the in-flight read is for the newly linked task');
  }finally{pending.release();await read;}
  assert.equal(f.build.getSnapshot().task?.id,reference.taskId);
  // Continue creates a newer head without appending a chat message. It is still the live result for this turn.
  const continued='task-continued';
  f.setTask(conversationView(reference.taskId,{draft:{...draft,revision:2,headId:continued,headRequestId:reference.requestId}}));
  f.setTask(conversationView(continued,{continuedFrom:reference.taskId,draft:{...draft,revision:3,headId:continued,headRequestId:reference.requestId}}));
  await f.chat.refresh();
  const live=f.build.getSnapshot();assert.equal(live.task?.id,continued);
  const card=renderToStaticMarkup(<TurnBuildActivity reference={reference} latest conversationId={chatId} access="user" build={f.build} state={live}/>);
  assert.match(card,/Review changes/);
 }finally{f.dispose();}
});

test('a saved task and a fresh draft display their own cards after refresh and after reopening the chat',async()=>{
 const f=await conversationFixture();
 const chatId='same-coding-chat',first='task-saved',second='task-edit';
 const workRef=(taskId:string)=>({version:1 as const,requestId:'request-'+taskId,taskId,draftId:'draft-'+taskId,expectedDraftRevision:0,userTextSha256:'0'.repeat(64)});
 const draft=(id:string)=>({id:workRef(id).draftId,revision:1,conversationId:chatId,access:'user',headId:id});
 const firstMessage={id:'hello',role:'user' as const,createdAt:1,content:'Create a Hello World page.',workRef:workRef(first)};
 const secondMessage={id:'bonjour',role:'user' as const,createdAt:2,content:'Change the heading to Bonjour.',workRef:workRef(second)};
 f.setWorkspace({...f.workspace(),revision:5,schemaVersion:5,currentId:chatId,conversations:[{id:chatId,experience:'zer0',title:'Small page',
  createdAt:1,updatedAt:2,messages:[firstMessage,secondMessage]}]});
 f.setTask(conversationView(first,{draft:draft(first),status:'merged',savedVersion:{commit:'a'.repeat(40),tree:'b'.repeat(40),parent:'c'.repeat(40)}}));
 f.setTask(conversationView(second,{draft:draft(second),status:'review_ready'}));
 try{
  const check=async(chat:ConversationController,build:BuildController)=>{
   await chat.refresh();await chat.select(chatId);await chat.refresh();
   assert.equal(build.getSnapshot().task?.id,second);assert.equal(build.getSnapshot().history?.[first]?.task?.id,first);
   const html=renderToStaticMarkup(<ConversationWorkspace chat={chat} state={chat.getSnapshot()} build={build} buildState={build.getSnapshot()}/>);
   const [older,newer]=html.split('data-message-id="bonjour"');assert.ok(newer);
   assert.match(older,/data-status="merged"/);assert.doesNotMatch(older,/Review changes/);
   assert.match(newer,/data-status="review_ready"/);assert.match(newer,/Review changes/);assert.doesNotMatch(newer,/data-status="merged"/);
  };
  await check(f.chat,f.build);
  const reopenedBuild=new BuildController(f.navigation,new BuildClient(f.fetcher));
  const reopened=new ConversationController(f.navigation,reopenedBuild,new ConversationClient(f.fetcher));
  try{await check(reopened,reopenedBuild);}finally{reopened.dispose();reopenedBuild.dispose();}
 }finally{f.dispose();}
});

test('a stale window follows two Continues of its own turn, but keeps its exact card for another turn or missing origin proof',async()=>{
 const f=await conversationFixture();
 try{
  f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});
  const chatId=f.chat.getSnapshot().selectedId!,first=f.workspace().conversations.find(c=>c.id===chatId)!.messages[0].workRef!;
  const firstTask=first.taskId,middle='task-middle',latest='task-latest';
  const draft={id:first.draftId,conversationId:chatId,access:'user',headId:latest};
  const current=()=>renderToStaticMarkup(<TurnBuildActivity reference={first} latest conversationId={chatId} access="user" build={f.build} state={f.build.getSnapshot()}/>);
  for(const origin of ['later explicit turn','older server','same turn'] as const){
   const own=origin==='same turn';
   const laterRequest=origin==='older server'?undefined:own?first.requestId:'another-typed-request';
   f.setTask(conversationView(firstTask,{finalSummary:'Original task.',draft:{...draft,revision:1,headRequestId:own?first.requestId:undefined}}));
   f.setTask(conversationView(middle,{continuedFrom:own?firstTask:null,draft:{...draft,revision:2,headRequestId:laterRequest}}));
   f.setTask(conversationView(latest,{finalSummary:'Continued task.',continuedFrom:middle,draft:{...draft,revision:3,headRequestId:laterRequest}}));
   await f.chat.refresh();
   const shown=f.build.getSnapshot().task;
   assert.equal(shown?.id,own?latest:firstTask,origin);
   const html=current();assert.match(html,own?/Continued task[.]/:/Original task[.]/);
   if(own)assert.match(html,/Review changes/);
   else{assert.doesNotMatch(html,/Continued task[.]|Review changes/);assert.equal(f.build.canAct(),false);}
  }
 }finally{f.dispose();}
});

test('one refresh returns a stale window from its superseded Continue to the exact original card',async()=>{
 const f=await conversationFixture();
 try{
  f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});
  const chatId=f.chat.getSnapshot().selectedId!,ref=f.workspace().conversations.find(c=>c.id===chatId)!.messages[0].workRef!;
  const a=ref.taskId,continued='continued-A',unseen='explicit-B';
  const origin={id:ref.draftId,conversationId:chatId,access:'user'};
  const anchor=(headId:string,headRequestId?:string)=>f.setTask(conversationView(a,{finalSummary:'Exact original.',draft:{...origin,revision:1,headId,headRequestId}}));
  const next=(headId:string,headRequestId?:string)=>f.setTask(conversationView(continued,{continuedFrom:a,draft:{...origin,revision:2,headId,headRequestId}}));
  anchor(continued,ref.requestId);next(continued,ref.requestId);await f.chat.refresh();
  assert.equal(f.build.getSnapshot().taskId,continued);
  for(const changedDuring of ['existing selection','head read'] as const){
   // The other window has written a new explicit request. In the second case A was read just before that change.
   anchor(changedDuring==='existing selection'?unseen:continued,changedDuring==='existing selection'?undefined:ref.requestId);
   next(unseen);await f.chat.refresh();
   const state=f.build.getSnapshot();assert.equal(state.task?.id,a,changedDuring);
   const html=renderToStaticMarkup(<TurnBuildActivity reference={ref} latest conversationId={chatId} access="user" build={f.build} state={state}/>);
   assert.match(html,/Exact original[.]/);assert.doesNotMatch(html,/Review changes/);
  }
 }finally{f.dispose();}
});

test('ended Build with unconfirmed duration offers recovery without a guessed timer',async()=>{
 const task=conversationView('timing-fixture',{status:'failed',active:false,startedAt:1000,dispositionAvailable:true,candidateRecorded:false});
 const preview=await scripted({...task,budget:{...task.budget,elapsedMs:0,elapsedUnconfirmed:true}});
 try{
  assert.match(preview.html(),/Review interruption/);
  assert.match(preview.html(),/Showing 0 of 2 steps\./);
  assert.doesNotMatch(preview.html(),/Worked for|\b0 of [0-9]+ s\b/);
  await preview.next({...task,status:'needs_you',active:true,budget:{...task.budget,elapsedMs:0,elapsedUnconfirmed:true}});
  assert.doesNotMatch(preview.html(),/zer0-live-meta|Worked for|\b0 of [0-9]+ s\b/);
 }finally{preview.dispose();}
});

test('both cards explain concrete path refusals without inferring a folder escape from a planning stall', async () => {
 const pathSummary=(kind:string,bytes=1)=>'Invalid model action (BUILD_PATH_INVALID: '+kind+', '+bytes+' bytes); no effect dispatched.';
 const id='blocked-path';
 const taskFor=(action:'INVALID'|'PLAN',summary:string)=>conversationView(id,{
  status:'failed',active:false,candidateRecorded:false,stepCount:2,stopReason:'cancelled',
  error:{what:'Coding Agent task failed.',why:'BUILD_NEEDS_YOU: Same refused action repeated.',change:'',verify:''},
  latestStep:{n:2,action,outcome:'refused',summary},
 });
 for(const [task,message] of [
  [taskFor('INVALID',pathSummary('absolute',16)),/refused an absolute path.*approved folder/i],
  [taskFor('INVALID',pathSummary('dot-target')),/refused.*target.*approved folder/i],
  [taskFor('INVALID',pathSummary('dotdot-segment',11)),/parent folder reference.*approved folder/i],
  [taskFor('PLAN','BUILD_PLAN_READ_REQUIRED: READ at least one file before PLAN.'),/planning before checking the project files/i],
  [taskFor('PLAN','BUILD_PLAN_READ_REQUIRED: READ at least one file, or LIST "." to confirm the new project has no approved entries before PLAN.'),/planning before checking the project files/i],
 ] as const) {
  const s=await scripted(task);
  try {
   for(const text of [endingReason(task),failureView(task,{canContinue:false})?.reason,s.html()]) {
    assert.match(text??'',message);
    assert.doesNotMatch(text??'',/outside the allowed folder/i);
   }
  } finally { s.dispose(); }
 }
 const exact=taskFor('INVALID',pathSummary('absolute',16));
 for(const inconsistent of [
  {...exact,stepCount:3},
  taskFor('INVALID',pathSummary('dot-segment',11)+' extra text'),
  taskFor('INVALID',pathSummary('unknown')),
  taskFor('PLAN','BUILD_PLAN_READ_REQUIRED: anything'),
  taskFor('PLAN','BUILD_PLAN_READ_REQUIRED: READ at least one file before PLAN. extra'),
 ]){
  for(const text of [endingReason(inconsistent),failureView(inconsistent,{canContinue:false})?.reason])
   assert.equal(text,'The model repeated an action that ZER0 had already refused.');
 }
 for(const other of [
  {...exact,status:'cancelled' as const,error:undefined},
  {...exact,error:{...exact.error!,why:'unconfirmed stop'}},
  taskFor('INVALID',pathSummary('absolute',16)+' extra text'),
  taskFor('INVALID','BUILD_PLAN_READ_REQUIRED: model text'),
  taskFor('PLAN',pathSummary('absolute',16)),
 ])assert.doesNotMatch(endingReason(other)??'',/absolute path|approved folder|planning before/i);
});
