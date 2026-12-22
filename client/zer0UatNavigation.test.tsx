import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {conversationFixture as fixture,conversationView as view} from './fixtures/zer0ConversationFixture';
import {ConversationWorkspace} from '../src/zer0/chat/ConversationWorkspace';
import {elements,harness,settle,words} from './phase2dUiHarness';
import {ConversationOrganizer} from '../src/zer0/navigation/ConversationOrganizer';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
import {enabledMenuCommands,executeMenuCommand,type MenuContext} from '../src/zer0/nativeHost';
import {TaskController} from '../src/zer0/state/taskController';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {themeController} from '../src/zer0/theme';
import type {ChatRequestSnapshot} from '../shared/contracts/chatRequest';

async function activeFixture(){const f=await fixture();f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});const id=f.chat.getSnapshot().selectedId!;f.setHead(view('task-1',{active:true,status:'generating',draft:{id:'draft-1',revision:1,conversationId:id,access:'user',headId:'task-1'}}));await f.build.refresh();return {...f,id};}
function posts(f: Awaited<ReturnType<typeof activeFixture>>) {
 return f.calls.filter(call=>call.method==='POST').map(call=>call.path);
}
test('History → active conversation → New Chat → return preserves drafts and exact Stop without replay',async()=>{
 const f=await activeFixture();try{
 const before=posts(f);
 assert.ok(f.id);assert.equal(f.build.canStop(),true);
 f.navigation.setDraft('Original unsent');
 const sidebar=()=>NavigationSidebar({compact:false,overlay:false,onToggle:()=>{},controller:f.navigation,state:f.navigation.getSnapshot(),chat:f.chat,conversations:f.chat.getSnapshot(),admissionPending:f.build.getSnapshot().busy});
 const clickNav=(label:string)=>{const button=elements(sidebar()).find(e=>e.type==='button'&&e.props['aria-label']===label)!;assert.ok(button);assert.ok(!button.props.disabled);button.props.onClick!();};
 clickNav('History');
 const history=renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()} build={f.build} buildState={f.build.getSnapshot()} screen="history"/>);
 assert.doesNotMatch(history,/<button[^>]*disabled[^>]*>Counter app/);
 const rows=ConversationWorkspace({chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot(),screen:'history'});
 const row=elements(rows).find(e=>e.type==='button'&&words(e)==='Counter app')!;
 assert.ok(row);assert.ok(!row.props.disabled);
 assert.equal(f.workspace().conversations.find(c=>c.id===f.id)?.messages[0].content,'Build a counter app');
 row.props.onClick!();await settle();assert.equal(f.navigation.getSnapshot().screen,'task');assert.equal(f.chat.getSnapshot().selectedId,f.id);
 assert.deepEqual(posts(f),before);
 clickNav('New Chat');assert.equal(f.chat.getSnapshot().selectedId,'');assert.equal(f.build.canStop(),false);
 f.navigation.setDraft('New unsent');f.chat.setAttachments([{id:'doc',name:'note.txt',kind:'file',dataUrl:'data:text/plain;base64,YQ=='}]);
 assert.equal(f.chat.canSend(),false);assert.equal(f.chat.canNavigate(),false);
 await settle();const child=f.chat.getSnapshot().selectedId!;assert.ok(child);assert.notEqual(child,f.id);
 assert.equal(f.navigation.getSnapshot().draft,'New unsent');assert.equal(f.chat.getSnapshot().attachments[0].id,'doc');
 assert.equal(f.build.getSnapshot().otherTaskActive,true);assert.equal(f.build.canStop(),false);
 const created=[...before,'/conversations/create','/coding/working-folder/default'];assert.deepEqual(posts(f),created);
 await f.chat.select(f.id);assert.equal(f.navigation.getSnapshot().draft,'Original unsent');assert.equal(f.build.canStop(),true);
 assert.equal(f.chat.getSnapshot().attachments.length,0);
 await f.chat.refresh();await f.chat.select(child);assert.equal(f.navigation.getSnapshot().draft,'New unsent');assert.equal(f.chat.getSnapshot().attachments[0].id,'doc');
 assert.equal(f.build.canStop(),false);
 await f.chat.select(f.id);assert.equal(f.build.canStop(),true);assert.deepEqual(posts(f),created);
 await f.build.stopCurrent();assert.deepEqual(f.calls.find(c=>c.path==='/coding/tasks/cancel')?.body,{id:'task-1'});
 assert.deepEqual(posts(f),[...created,'/coding/tasks/cancel']);assert.ok(!f.calls.some(c=>c.path==='/ai-runtime/cancel'));
 }finally{f.dispose();}
});
test('late task observation cannot restore a conversation after New Chat',async()=>{
 const f=await activeFixture();try{const gate=f.holdTaskRead(),pending=f.chat.refresh();await gate.started;const opening=f.chat.newChat();gate.release();await pending;
 assert.equal(f.chat.getSnapshot().selectedId,'');assert.equal(f.build.getSnapshot().task,null);assert.equal(f.chat.getSnapshot().loading,false);
 await opening;
 assert.ok(f.chat.getSnapshot().selectedId);assert.notEqual(f.chat.getSnapshot().selectedId,f.id);
 assert.equal(f.build.getSnapshot().task,null);
 await f.chat.select(f.id);assert.equal(f.build.getSnapshot().task?.id,'task-1');assert.equal(f.build.canStop(),true);
 }finally{f.dispose();}
});
test('sidebar New Chat and Recents are usable during Build but pending mutation stays guarded',async()=>{
 const f=await activeFixture();try{const render=()=>renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} controller={f.navigation} state={f.navigation.getSnapshot()} chat={f.chat} conversations={f.chat.getSnapshot()} admissionPending={f.build.getSnapshot().busy}/>);
 assert.doesNotMatch(render(),/<button[^>]*disabled[^>]*aria-label="New Chat"/);
 await f.chat.newChat();const h=harness(()=>ConversationOrganizer({chat:f.chat,state:f.chat.getSnapshot(),admissionPending:f.build.getSnapshot().busy}));
 try{const row=elements(h.render()).find(e=>e.type==='button'&&e.props.className==='zer0-chat-row-title')!;assert.ok(row);assert.ok(!row.props.disabled);row.props.onClick!();await settle();assert.equal(f.chat.getSnapshot().selectedId,f.id);assert.equal(f.build.getSnapshot().task?.id,'task-1');}finally{h.restore();}
 (f.build.getSnapshot() as {busy:boolean}).busy=true;f.chat.newChat();assert.equal(f.chat.getSnapshot().selectedId,f.id);
 }finally{f.dispose();}
});
test('each canonical Build turn keeps its own result before the next user turn',async()=>{
 const f=await fixture();try{f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});const id=f.chat.getSnapshot().selectedId!;
 f.setHead(view('task-1',{status:'merged',summary:'FIRST SAVED RESULT',savedVersion:{commit:'a'.repeat(40),parent:'b'.repeat(40),tree:'c'.repeat(40)},draft:{id:'draft-1',revision:1,conversationId:id,access:'user',headId:'task-1'}}));await f.build.refresh();
 f.navigation.setDraft('Add a second counter');await f.chat.send();f.setHead(view('task-2',{status:'generating',active:true,summary:'SECOND LIVE RESULT',draft:{id:'draft-1',revision:2,conversationId:id,access:'user',headId:'task-2'}}));await f.chat.refresh();
 const html=renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()} build={f.build} buildState={f.build.getSnapshot()}/>);
 assert.doesNotMatch(html,/FIRST SAVED RESULT/,'legacy model summary is absent from the default result');
 assert.ok(html.indexOf('Saved version')<html.indexOf('Add a second counter'));assert.ok(html.indexOf('Add a second counter')<html.indexOf('Writing changes'));
 assert.ok(html.includes('a'.repeat(40)));assert.equal(f.build.getSnapshot().task?.id,'task-2');
 }finally{f.dispose();}
});

test('offscreen completion is read without replay and releases only the client busy projection',async()=>{
 const f=await activeFixture();try{
 const prior=posts(f);const opening=f.chat.newChat();f.navigation.setDraft('Next unsent');
 assert.equal(f.chat.canSend(),false);await opening;
 assert.deepEqual(posts(f),[...prior,'/conversations/create','/coding/working-folder/default']);
 const before=posts(f);
 const child=f.chat.getSnapshot().selectedId;assert.ok(child);assert.notEqual(child,f.id);
 await f.chat.refresh();
 assert.equal(f.build.getSnapshot().otherTaskActive,true);
 assert.equal(f.build.getSnapshot().task,null);assert.equal(f.build.canStop(),false);assert.deepEqual(posts(f),before);
 const start=f.calls.length;
 f.setHead(view('task-1',{status:'merged',active:false,draft:{id:'draft-1',revision:1,conversationId:f.id,access:'user',headId:'task-1'}}));await f.chat.refresh();
 const reads=f.calls.slice(start).filter(c=>c.method==='GET'&&c.path==='/coding/build/task');
 assert.equal(reads.length,1);assert.equal(f.build.getSnapshot().otherTaskActive,false);
 assert.equal(f.chat.canSend(),true);assert.equal(f.navigation.getSnapshot().draft,'Next unsent');assert.deepEqual(posts(f),before);
 assert.equal(f.build.getSnapshot().task,null);assert.equal(f.chat.getSnapshot().selectedId,child);
 }finally{f.dispose();}
});

function running(conversationId:string,status:'admitting'|'running'='running'):ChatRequestSnapshot {
 return {origin:{id:'r-'+conversationId,access:'user',conversationId,userMessageId:'doc',mode:'chat',capability:'chat'},status};
}

async function otherChatReply(){
 const f=await fixture();
 await f.chat.newChat();
 const id=f.chat.getSnapshot().selectedId!;
 assert.ok(id);
 const task=new TaskController(f.navigation);
 const menu:MenuContext={navigation:f.navigation,task,theme:themeController,blocked:false,settingsOpen:false,
  openSettings(){},closeOverlay(){},toggleContext(){},toggleSidebar(){},
  conversation:{canNew:()=>f.chat.canOpenNewChat(),newChat:f.chat.newChat,
   canStop:()=>!!f.chat.stopTarget(),stop:async()=>{},canContinue:()=>false,continue(){}}};
 const sidebar=()=>NavigationSidebar({compact:false,overlay:false,onToggle(){},controller:f.navigation,
  state:f.navigation.getSnapshot(),chat:f.chat,conversations:f.chat.getSnapshot(),admissionPending:f.build.getSnapshot().busy});
 const check=(enabled:boolean)=>{
  const button=elements(sidebar()).find(e=>e.type==='button'&&e.props['aria-label']==='New Chat');
  assert.ok(button);
  assert.equal(!button.props.disabled,enabled,'sidebar New Chat');
  assert.equal(f.chat.canChooseWorkingFolder(),enabled,'folder picker');
  assert.equal(enabledMenuCommands(menu).includes('newChat'),enabled,'menu New Chat');
  assert.equal(f.chat.canSend('test'),false,'generation capacity is still shared');
 };
 f.setRequests([running('browser')]);
 await f.chat.refresh();
 f.calls.length=0;
 return {...f,id,check,menu};
}

test('Coding setup while browser Chat replies opens one folder picker and preserves the draft on cancel',async t=>{
 const f=await otherChatReply();t.after(f.dispose);
 f.navigation.setDraft('Keep this draft');
 assert.equal(f.chat.stopTarget(),null);
 assert.equal(f.chat.canChooseWorkingFolder(),true);
 await f.chat.chooseWorkingFolder();
 assert.equal(f.chat.getSnapshot().selectedId,f.id);
 assert.equal(f.navigation.getSnapshot().draft,'Keep this draft');
 assert.deepEqual(f.calls.filter(c=>c.method==='POST').map(c=>[c.path,c.body.conversationId]),[['/coding/working-folder/choose',f.id]]);
});

test('Coding setup while browser Chat replies creates exactly one new Coding chat without sending or stopping',async t=>{
 const f=await otherChatReply();t.after(f.dispose);
 f.navigation.setDraft('Unsent');
 f.check(true);
 await executeMenuCommand({command:'newChat'},f.menu);
 await settle();
 const next=f.chat.getSnapshot().selectedId;
 assert.ok(next&&next!==f.id);
 assert.equal(f.workspace().conversations.find(row=>row.id===next)?.experience,'zer0');
 assert.deepEqual(f.calls.filter(c=>c.method==='POST').map(c=>c.path),['/conversations/create','/coding/working-folder/default']);
 assert.equal(f.chat.canSend('test'),false);
 await f.chat.select(f.id);
 assert.equal(f.navigation.getSnapshot().draft,'Unsent');
});

test('Coding setup keeps a matching reply blocked in any order and rechecks menu commands at dispatch',async t=>{
 const f=await otherChatReply();t.after(f.dispose);
 for(const rows of [[running('browser'),running(f.id,'admitting')],[running(f.id),running('browser')],[running('')]]){
  f.setRequests(rows);await f.chat.refresh();f.check(false);
  await executeMenuCommand({command:'newChat'},f.menu);
  await f.chat.newChat();await f.chat.chooseWorkingFolder();
  assert.equal(f.chat.getSnapshot().selectedId,f.id);
 }
 assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

test('Coding setup cannot use an old reply observation across selection, stale history or closed admission',async t=>{
 const f=await otherChatReply();t.after(f.dispose);
 const connection=f.navigation.getSnapshot().connection;
 assert.ok(connection.observation);
 connection.observation.serviceAdmissionOpen=false;
 f.check(false);
 connection.observation.serviceAdmissionOpen=true;
 f.check(true);
 f.holdRead();const pending=f.chat.refresh();await settle();
 f.releaseRead({...f.workspace(),access:'admin'});await pending;
 assert.equal(f.chat.getSnapshot().stale,true);f.check(false);
 await f.chat.refresh();f.check(true);
 f.setWorkspace({...f.workspace(),conversations:[]});await f.chat.refresh();
 f.check(false);
});

test('Coding setup cannot inherit a positive observation when a late poll loses its selection',async t=>{
 const f=await otherChatReply();t.after(f.dispose);
 const workspace=f.workspace(),next={...workspace.conversations.find(row=>row.id===f.id)!,id:'second'};
 f.setWorkspace({...workspace,revision:workspace.revision+1,conversations:[...workspace.conversations,next]});
 await f.chat.refresh();f.check(true);
 f.holdRead();const pending=f.chat.refresh();await settle();
 await f.chat.select(next.id);f.check(false);
 f.setRequests([running('browser'),running(next.id)]);
 f.releaseRead(f.workspace());await pending;
 assert.equal(f.chat.getSnapshot().selectedId,next.id);f.check(false);
 await f.chat.refresh();f.check(false);
 f.setRequests([running('browser')]);await f.chat.refresh();f.check(true);
 assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

test('Coding setup still requires a settled local turn and no outstanding Coding activity',async t=>{
 const f=await otherChatReply();t.after(f.dispose);
 f.check(true);
 const build=f.build.getSnapshot();
 build.activeConversationIds=[f.id];f.check(false);
 build.activeConversationIds=[];build.stale=true;f.check(false);
 build.stale=false;build.busy=true;f.check(false);
 build.busy=false;f.check(true);
 const state=f.chat.getSnapshot();
 state.phase='uncertain';f.check(false);
 state.phase='idle';state.modelSelectionPending=true;f.check(false);
 state.modelSelectionPending=false;f.check(true);
 const own=running(f.id);
 state.turn={version:2,access:'user',conversationId:f.id,userMessageId:own.origin.userMessageId,
  requestId:own.origin.id,expectedRevision:f.workspace().revision};
 await f.chat.refresh();f.check(false);
 f.setRequests([running('browser'),{...own,status:'completed'}]);await f.chat.refresh();f.check(true);
 assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

test('Coding setup stays available during unchanged scheduled reads only until superseded or failed',async t=>{
 const f=await otherChatReply();t.after(f.dispose);
 f.chat.attach(false);await f.chat.refresh();f.check(true);
 const requests=ConversationClient.prototype.requests;
 const held:{release?:()=>void}={};let failed=false;
 t.mock.method(ConversationClient.prototype,'requests',async function(this:ConversationClient,id?:string){
  await new Promise<void>(resolve=>{held.release=resolve;});
  if(failed)throw new Error('Chat status unavailable');
  return requests.call(this,id);
 });
 const poll=async(enabled:boolean)=>{
  f.chat.setHistoryVisible(true);await settle();
  const release=held.release;delete held.release;assert.ok(release);
  f.chat.setHistoryVisible(false);
  try{f.check(enabled);}finally{release();await settle();}
 };
 const states:boolean[]=[];
 const unsubscribe=f.chat.subscribe(()=>states.push(f.chat.canOpenNewChat()&&f.chat.canChooseWorkingFolder()));
 await poll(true);unsubscribe();
 assert.ok(states.length>0&&states.every(Boolean),'unchanged poll must not flicker');
 f.setWorkspace({...f.workspace(),revision:f.workspace().revision+1});
 await poll(false);f.check(true);
 const current=f.workspace();
 f.setWorkspace({...current,conversations:current.conversations.map(row=>row.id===f.id?{...row,updatedAt:row.updatedAt+1}:row)});
 await poll(false);f.check(true);
 f.setRequests([running('browser'),running(f.id)]);
 await poll(true);f.check(false);
 f.setRequests([running('browser')]);
 await poll(false);f.check(true);
 failed=true;
 await poll(true);f.check(false);assert.equal(f.chat.getSnapshot().stale,true);
 failed=false;
 await poll(false);f.check(true);
 assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});
