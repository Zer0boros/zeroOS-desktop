import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {studioAccess,type StudioAccess} from '../src/lib/zeroos/studioAccess';
import {ConversationWorkspace,WorkingFolderIndicator} from '../src/zer0/chat/ConversationWorkspace';
import {ConversationClient,ConversationRefusal} from '../src/zer0/api/conversationClient';
import {conversationFixture} from './fixtures/zer0ConversationFixture';

const prompt='Make a Hello World page';
function folderGate(t:import('node:test').TestContext,onPrepared?:(id:string)=>void){
 let entered!:()=>void,release!:()=>void;
 const started=new Promise<void>(resolve=>{entered=resolve;});
 const wait=new Promise<void>(resolve=>{release=resolve;});
 const prepare=t.mock.method(ConversationClient.prototype,'prepareDefaultWorkingFolder',async(id:string,revision:number)=>{
  entered();await wait;onPrepared?.(id);return {available:!!onPrepared,revision};
 },{times:1});
 return {started,release,calls:()=>prepare.mock.callCount()};
}

test('New Coding chat keeps the latest early edit on its own chat and sends it only on request',async t=>{
 const f=await conversationFixture();
 try{
  await f.chat.newChat();const previous=f.chat.getSnapshot().selectedId!;
  f.navigation.setDraft('Keep this on the previous chat');
  const gate=folderGate(t,id=>{
   f.workspace().conversations.find(c=>c.id===id)!.codingProjectRef={version:1,codingProjectId:'project-1'};
  }),opening=f.chat.newChat();
  f.navigation.setDraft('First paste');await gate.started;
  const latest='What is a counter?';f.navigation.setDraft(latest);
  const editorVisit=f.navigation.getSnapshot().localChatRevision;await f.chat.newChat();
  await f.chat.send();assert.equal(routes(f).length,0);
  gate.release();await opening;
  const created=f.chat.getSnapshot().selectedId!;
  assert.ok(created&&created!==previous);assert.equal(f.navigation.getSnapshot().draft,latest);
  assert.equal(f.navigation.getSnapshot().localChatRevision,editorVisit);assert.equal(f.workspace().conversations.length,2);
  assert.equal(f.workspace().conversations.find(c=>c.id===created)?.messages.length,0);
  await f.chat.select(previous);assert.equal(f.navigation.getSnapshot().draft,'Keep this on the previous chat');
  await f.chat.select(created);assert.equal(f.navigation.getSnapshot().draft,latest);
  await Promise.all([f.chat.send(),f.chat.send()]);
  const sent=f.workspace().conversations.find(c=>c.id===created)!.messages.filter(m=>m.role==='user');
  assert.deepEqual(sent.map(m=>m.content),[latest]);assert.equal(routes(f).length,1);
  const next=f.chat.newChat();assert.equal(f.navigation.getSnapshot().draft,'');await next;
  assert.equal(f.navigation.getSnapshot().draft,'');
 }finally{f.dispose();}
});

test('clearing the early Coding draft is respected and opening History during setup stays in History',async t=>{
 const f=await conversationFixture();
 try{
  const gate=folderGate(t),opening=f.chat.newChat();await gate.started;
  f.navigation.setDraft('Remove this');f.navigation.setDraft('');f.navigation.setScreen('history');
  gate.release();await opening;
  assert.equal(f.navigation.getSnapshot().screen,'history');assert.equal(f.chat.getSnapshot().selectedId,'');
  assert.equal(f.navigation.getSnapshot().draft,'');assert.equal(routes(f).length,0);
 }finally{f.dispose();}
});

test('New after a verified creation refusal continues with the unsent draft',async()=>{
 const f=await conversationFixture();
 try{
  f.holdRead();const opening=f.chat.newChat();
  const old=structuredClone(f.workspace());f.setWorkspace({...old,revision:old.revision+1});
  f.navigation.setDraft('Early paste before refusal');
  f.releaseRead(old);await opening;
  assert.equal(f.chat.getSnapshot().selectedId,'');assert.equal(f.chat.getSnapshot().phase,'idle');
  assert.equal(f.navigation.getSnapshot().draft,'Early paste before refusal');assert.equal(f.workspace().conversations.length,0);
  assert.equal(f.calls.filter(c=>c.path==='/coding/working-folder/default').length,0);
  const next=f.chat.newChat();assert.equal(f.navigation.getSnapshot().draft,'Early paste before refusal');await next;
  assert.equal(f.navigation.getSnapshot().draft,'Early paste before refusal');assert.equal(routes(f).length,0);
 }finally{f.dispose();}
});

test('a late Coding-folder result cannot replace the draft or selection of a reattached pane',async t=>{
 const f=await conversationFixture(),gate=folderGate(t);
 try{
  const old=f.chat.newChat();await gate.started;f.navigation.setDraft('Old provisional text');
  f.chat.detach();f.chat.attach();
  assert.equal(f.chat.canNavigate(),true);
  await f.chat.setExperience('zeroos');f.navigation.setDraft('New ordinary chat draft');
  const selected=f.chat.getSnapshot().selectedId;
  gate.release();await old;
  assert.equal(f.chat.getSnapshot().experienceForNew,'zeroos');assert.equal(f.chat.getSnapshot().selectedId,selected);
  assert.equal(f.navigation.getSnapshot().draft,'New ordinary chat draft');assert.equal(routes(f).length,0);
  assert.equal(f.calls.filter(c=>c.path==='/conversations/create').length,1);
 }finally{gate.release();f.dispose();}
});

test('a create response naming an existing chat cannot take the provisional Coding draft or prepare its folder',async t=>{
 const f=await conversationFixture();
 try{
  await f.chat.newChat();const previous=f.chat.getSnapshot().selectedId!;
  f.navigation.setDraft('Original draft');
  const folders=f.calls.filter(c=>c.path==='/coding/working-folder/default').length;
  t.mock.method(ConversationClient.prototype,'create',async()=>({conversationId:previous,revision:f.workspace().revision}));
  const opening=f.chat.newChat();f.navigation.setDraft('New provisional draft');await opening;
  assert.equal(f.chat.getSnapshot().selectedId,'');
  assert.equal(f.navigation.getSnapshot().draft,'New provisional draft');
  assert.equal(f.calls.filter(c=>c.path==='/coding/working-folder/default').length,folders);
  await f.chat.select(previous);assert.equal(f.navigation.getSnapshot().draft,'Original draft');
 }finally{f.dispose();}
});

for(const change of ['another mode','moved to a Project','deleted'] as const){
 test('new Coding draft stays provisional when the created chat is '+change,async t=>{
  const f=await conversationFixture();
  try{
   const gate=folderGate(t,id=>{
    const row=f.workspace().conversations.find(c=>c.id===id)!;
    if(change==='another mode')row.experience='zeroos';
    if(change==='moved to a Project')row.projectId='other-project';
    if(change==='deleted')row.state='deleted';
   });
   const opening=f.chat.newChat();await gate.started;
   f.navigation.setDraft('Still my draft');gate.release();await opening;
   assert.equal(f.chat.getSnapshot().selectedId,'');assert.equal(f.chat.getSnapshot().phase,'idle');
   assert.equal(f.navigation.getSnapshot().draft,'Still my draft');assert.equal(routes(f).length,0);
  }finally{f.dispose();}
 });
}

test('an abandoned opening cannot create a chat after the original pane closes',async()=>{
 const f=await conversationFixture();
 try{
  f.holdRead();const opening=f.chat.newChat();
  f.navigation.setDraft('Before close');f.chat.detach();
  f.releaseRead(f.workspace());await opening;
  assert.equal(f.calls.filter(call=>call.path==='/conversations/create').length,0);
  assert.equal(f.workspace().conversations.length,0);assert.equal(routes(f).length,0);
 }finally{f.dispose();}
});

test('an earlier folder response cannot unlock or select a newer pending Coding chat',async t=>{
 const f=await conversationFixture(),first=folderGate(t);
 try{
  const old=f.chat.newChat();await first.started;
  f.chat.detach();f.chat.attach();await f.chat.refresh();
  assert.equal(f.chat.canNavigate(),true);
  const next=folderGate(t),opening=f.chat.newChat();await next.started;
  f.navigation.setDraft('Second opening');
  first.release();await old;
  assert.equal(f.chat.getSnapshot().phase,'saving');assert.equal(f.chat.getSnapshot().selectedId,'');
  assert.equal(routes(f).length,0);
  next.release();await opening;
  assert.equal(f.chat.getSnapshot().selectedId,f.workspace().conversations[1].id);
  assert.equal(f.navigation.getSnapshot().draft,'Second opening');
 }finally{first.release();f.dispose();}
});

test('the first enabled Send targets the created Coding chat in the same state change',async t=>{
 const f=await conversationFixture(),gate=folderGate(t);
 try{
  const opening=f.chat.newChat();await gate.started;
  f.navigation.setDraft('What is a counter?');
  const created=f.workspace().conversations[0].id;
  let sent:Promise<void>|undefined,ready=false,recipient:string|null= null;
  const off=f.chat.subscribe(()=>{
   if(ready||!f.chat.canSend())return;
   ready=true;recipient=f.chat.getSnapshot().selectedId;sent=f.chat.send();
  });
  try{gate.release();await opening;await sent;}finally{off();}
  assert.equal(ready,true);assert.equal(recipient,created);
  assert.equal(f.workspace().conversations.length,1);
  assert.equal(f.workspace().conversations[0].messages.filter(m=>m.role==='user').length,1);
  assert.equal(routes(f).length,1);
 }finally{gate.release();f.dispose();}
});

test('a lost reply after folder binding reconciles the acknowledged chat before an explicit Send',async t=>{
 const f=await conversationFixture();
 try{
  const prepare=t.mock.method(ConversationClient.prototype,'prepareDefaultWorkingFolder',async(id:string)=>{
   f.workspace().conversations.find(c=>c.id===id)!.codingProjectRef={version:1,codingProjectId:'project-1'};
   f.workspace().revision++;throw new TypeError('Lost folder reply');
  });
  const opening=f.chat.newChat();f.navigation.setDraft('What is a counter?');await opening;
  const created=f.workspace().conversations[0].id;
  assert.equal(f.chat.getSnapshot().selectedId,created);
  assert.doesNotMatch(f.chat.getSnapshot().notice??'',/choose a working folder/i);
  assert.equal(routes(f).length,0);await f.chat.send();
  assert.equal(f.workspace().conversations.length,1);assert.equal(prepare.mock.callCount(),1);
  assert.equal(routes(f).length,1);assert.equal(routes(f)[0].body.conversationId,created);
 }finally{f.dispose();}
});

test('a lost create acknowledgement cannot enable creation of a duplicate by Send, polling or refresh',async t=>{
 const f=await conversationFixture();
 try{
  const create=ConversationClient.prototype.create;
  t.mock.method(ConversationClient.prototype,'create',async function(this:ConversationClient,...args:Parameters<typeof create>){
   await create.apply(this,args);throw new TypeError('Lost create reply');
  });
  const opening=f.chat.newChat();f.navigation.setDraft('Keep unsent');await opening;await f.chat.refresh();
  assert.equal(f.workspace().conversations.length,1);assert.equal(f.chat.getSnapshot().selectedId,'');
  assert.equal(f.navigation.getSnapshot().draft,'Keep unsent');assert.equal(f.chat.canSend(),false);
  await f.chat.send();
  assert.equal(f.calls.filter(c=>c.path==='/conversations/create').length,1);assert.equal(routes(f).length,0);
  assert.equal(f.chat.canNavigate(),true);
  t.mock.restoreAll();f.navigation.setDraft('Edited before explicit New');
  const approved=f.chat.newChat();await f.chat.newChat();await approved;
  const rows=f.workspace().conversations;
  assert.equal(rows.length,2);assert.equal(rows[0].messages.length,0);assert.equal(rows[1].messages.length,0);
  assert.equal(f.chat.getSnapshot().selectedId,rows[1].id);assert.equal(f.navigation.getSnapshot().draft,'Edited before explicit New');
  await f.chat.send();assert.equal(routes(f).length,1);assert.equal(routes(f)[0].body.conversationId,rows[1].id);
 }finally{f.dispose();}
});

test('a failed verification read keeps Send blocked until a fresh read confirms the acknowledged row',async t=>{
 const f=await conversationFixture();
 try{
  const load=ConversationClient.prototype.load;let reads=0,unavailable=true;
  t.mock.method(ConversationClient.prototype,'load',async function(this:ConversationClient){
   if(++reads>1&&unavailable)throw Error('Verification read unavailable');
   return load.call(this);
  });
  const opening=f.chat.newChat();f.navigation.setDraft('Keep the latest edit');await opening;
  assert.equal(f.chat.getSnapshot().selectedId,'');
  assert.equal(f.chat.canSend(),false);await f.chat.send();assert.equal(routes(f).length,0);
  assert.equal(f.workspace().conversations.length,1);
  unavailable=false;await f.chat.refresh();
  assert.equal(f.chat.getSnapshot().selectedId,f.workspace().conversations[0].id);
  assert.equal(f.navigation.getSnapshot().draft,'Keep the latest edit');assert.equal(f.chat.canSend(),true);
  assert.equal(f.calls.filter(c=>c.path==='/conversations/create').length,1);assert.equal(routes(f).length,0);
 }finally{f.dispose();}
});

test('a delayed active row cannot supersede the newer Project membership already read in this pane',async t=>{
 const f=await conversationFixture();
 try{
  const gate=folderGate(t),opening=f.chat.newChat();await gate.started;
  const older=structuredClone(f.workspace());f.holdRead();gate.release();
  await new Promise<void>(resolve=>setImmediate(resolve));
  const newer=structuredClone(older);newer.revision++;newer.conversations[0].projectId='new-project';
  f.setWorkspace(newer);await f.chat.refresh();
  assert.equal(f.chat.getSnapshot().workspace?.revision,newer.revision);
  f.navigation.setDraft('Still provisional');f.releaseRead(older);await opening;
  assert.equal(f.chat.getSnapshot().workspace?.revision,newer.revision);assert.equal(f.chat.getSnapshot().selectedId,'');
  assert.equal(f.navigation.getSnapshot().draft,'Still provisional');assert.equal(f.chat.canSend(),false);
 }finally{f.dispose();}
});

for(const failure of ['timeout','server','admission','deferred','wrong access','older revision','missing row'] as const){
 test('a '+failure+' verification response cannot release a provisional Send',async t=>{
  const f=await conversationFixture(),load=ConversationClient.prototype.load;
  let reads=0;
  try{
   t.mock.method(ConversationClient.prototype,'load',async function(this:ConversationClient){
    if(++reads!==2)return load.call(this);
    if(failure==='timeout')throw new DOMException('Timed out','TimeoutError');
    if(failure==='server')throw new ConversationRefusal('Server error',false);
    if(failure==='admission')throw new ConversationRefusal('Admission closed',true);
    if(failure==='deferred')return undefined;
    const w=await load.call(this);
    if(failure==='wrong access')return {...w,access:'admin'};
    if(failure==='older revision')return {...w,revision:0};
    return {...w,conversations:[]};
   });
   const opening=f.chat.newChat();f.navigation.setDraft('Unsaved text');await opening;
   assert.equal(f.chat.canSend(),false);assert.equal(f.chat.getSnapshot().selectedId,'');
   assert.match(f.chat.getSnapshot().notice??'',/unconfirmed/i);
   await f.chat.send();assert.equal(routes(f).length,0);
   await f.chat.refresh();
   assert.equal(f.chat.getSnapshot().selectedId,f.workspace().conversations[0].id);
   assert.equal(f.navigation.getSnapshot().draft,'Unsaved text');assert.equal(f.chat.canSend(),true);
   assert.equal(f.calls.filter(c=>c.path==='/conversations/create').length,1);
   assert.equal(f.calls.filter(c=>c.path==='/coding/working-folder/default').length,1);
  }finally{f.dispose();}
 });
}

test('Search abandons the opening and restores the previous generic draft even if the pane returns before the response',async t=>{
 const f=await conversationFixture(),gate=folderGate(t);
 try{
  f.navigation.setDraft('Existing generic draft');
  const opening=f.chat.newChat();await gate.started;
  f.navigation.setDraft('Belongs only to this opening');
  f.navigation.setScreen('search');f.navigation.setScreen('task');gate.release();await opening;
  assert.equal(f.chat.getSnapshot().selectedId,'');assert.equal(f.navigation.getSnapshot().draft,'Existing generic draft');
  const row=f.workspace().conversations[0];await f.chat.refresh();await f.chat.select(row.id);
  assert.equal(f.navigation.getSnapshot().draft,'');assert.equal(routes(f).length,0);
 }finally{gate.release();f.dispose();}
});

test('working-folder reply loss without a binding shows the missing location on the exact saved chat',async t=>{
 const f=await conversationFixture();
 try{
  const prepare=t.mock.method(ConversationClient.prototype,'prepareDefaultWorkingFolder',async()=>{throw Error('Lost reply');},{times:1});
  const opening=f.chat.newChat();f.navigation.setDraft('Make a Hello World page');await opening;
  const id=f.workspace().conversations[0].id;
  assert.equal(f.chat.getSnapshot().selectedId,id);assert.equal(f.workspace().conversations[0].codingProjectRef,undefined);
  assert.equal(prepare.mock.callCount(),1);assert.equal(routes(f).length,0);
  f.setRouteV2(needsFolder);await f.chat.send();
  assert.equal(f.workspace().conversations.length,1);assert.equal(routes(f).length,1);
  assert.equal(routes(f)[0].body.conversationId,id);assert.equal(f.chat.getSnapshot().firstWorkingLocation?.turn.conversationId,id);
 }finally{f.dispose();}
});

test('an explicit reconnect verifies the same acknowledged chat without sending or preparing it again',async t=>{
 const f=await conversationFixture(),load=ConversationClient.prototype.load;
 let reads=0;
 try{
  f.chat.attach();await f.chat.refresh();
  t.mock.method(ConversationClient.prototype,'load',async function(this:ConversationClient){
   if(++reads===2)throw Error('Read unavailable');return load.call(this);
  });
  const opening=f.chat.newChat();f.navigation.setDraft('Unsent');await opening;
  assert.equal(f.chat.canSend(),false);
  await f.navigation.connect();await f.chat.refresh();
  assert.equal(f.chat.getSnapshot().selectedId,f.workspace().conversations[0].id);assert.equal(f.navigation.getSnapshot().draft,'Unsent');
  assert.equal(f.calls.filter(c=>c.path==='/coding/working-folder/default').length,1);assert.equal(routes(f).length,0);
 }finally{f.dispose();}
});

test('temporary connection loss retains the unsent draft until a same-session read',async t=>{
 const f=await conversationFixture(),gate=folderGate(t);
 try{
  const opening=f.chat.newChat();await gate.started;f.navigation.setDraft('Keep through reconnect');
  f.navigation.pauseContent('Rechecking');gate.release();await opening;
  assert.equal(f.navigation.getSnapshot().draft,'Keep through reconnect');assert.equal(f.chat.canSend(),false);
  await f.navigation.connect();await f.chat.refresh();
  assert.equal(f.chat.getSnapshot().selectedId,f.workspace().conversations[0].id);
  assert.equal(f.navigation.getSnapshot().draft,'Keep through reconnect');assert.equal(routes(f).length,0);
 }finally{gate.release();f.dispose();}
});

for(const resume of ['same identity','different account','sign-out'] as const){
 test('an identity check protects the pending draft on '+resume,async t=>{
  const f=await conversationFixture(),gate=folderGate(t),listeners=new Set<()=>void>();
  let access:StudioAccess={phase:'allowed',enabled:true,reachable:true,message:'',generation:1,account:'studio',sessionId:'fake-authority-1'};
  const change=(next:Partial<StudioAccess>)=>{access={...access,...next,generation:access.generation+1};listeners.forEach(listener=>listener());};
  t.mock.method(studioAccess,'get',()=>access);
  t.mock.method(studioAccess,'subscribe',(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};});
  try{
   const opening=f.chat.newChat();await gate.started;f.navigation.setDraft('Unsent original words');
   change({phase:'checking',sessionId:undefined});gate.release();await opening;
   assert.equal(f.chat.getSnapshot().selectedId,'');assert.equal(f.chat.canSend(),false);
   assert.equal(f.navigation.getSnapshot().draft,'Unsent original words');
   if(resume==='sign-out')change({phase:'no-session'});
   else change({phase:'allowed',sessionId:'fake-authority-1',account:resume==='same identity'?'studio':'second'});
   await f.chat.refresh();
   assert.equal(f.chat.getSnapshot().selectedId,resume==='same identity'?f.workspace().conversations[0].id:'');
   assert.equal(f.navigation.getSnapshot().draft,resume==='same identity'?'Unsent original words':'');
   assert.equal(f.calls.filter(c=>c.path==='/conversations/create').length,1);
   assert.equal(gate.calls(),1);assert.equal(f.calls.filter(c=>c.path==='/coding/working-folder/default').length,0);assert.equal(routes(f).length,0);
  }finally{gate.release();f.dispose();}
 });
}

test('session change abandons a pending folder result',async t=>{
 const f=await conversationFixture(),gate=folderGate(t);
 try{
  const opening=f.chat.newChat();await gate.started;f.navigation.setDraft('Old session draft');
  t.mock.method(ConversationClient.prototype,'requests',async()=>({requests:[],sessionId:'new-session'}));
  await f.chat.refresh();gate.release();await opening;
  assert.equal(f.chat.getSnapshot().selectedId,'');assert.equal(f.navigation.getSnapshot().draft,'');
  assert.equal(routes(f).length,0);
 }finally{gate.release();f.dispose();}
});

test('a deliberate clear remains empty on the confirmed new chat',async t=>{
 const f=await conversationFixture(),gate=folderGate(t);
 try{
  const opening=f.chat.newChat();await gate.started;
  f.navigation.setDraft('Pasted then removed');f.navigation.setDraft('');gate.release();await opening;
  assert.equal(f.chat.getSnapshot().selectedId,f.workspace().conversations[0].id);
  assert.equal(f.navigation.getSnapshot().draft,'');assert.equal(f.chat.canSend(),false);assert.equal(routes(f).length,0);
 }finally{gate.release();f.dispose();}
});

const needsFolder={version:2 as const,proposal:{version:2 as const,route:'build' as const,reason:'Create a page'},status:'needs-area-consent' as const};
const chosen={cancelled:false as const,name:'zeroOS Workspaces'};
async function awaitingFolder(){
 const f=await conversationFixture();
 f.setRouteV2(needsFolder);
 f.navigation.setDraft(prompt);
 await f.chat.send();
 return f;
}
type Fixture=Awaited<ReturnType<typeof awaitingFolder>>;
const routes=(f:Fixture)=>f.calls.filter(call=>call.path==='/conversations/route');
const render=(f:Fixture)=>renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()} build={f.build} buildState={f.build.getSnapshot()}/>);

test('header chooser explains the project requirement before selection and preserves the draft on refusal',async t=>{
 const html=renderToStaticMarkup(<WorkingFolderIndicator enabled onChoose={()=>{}}/>);
 assert.match(html,/title="[^"]*Git project/);
 const f=await conversationFixture();
 try{
  f.navigation.setDraft(prompt);
  const notice='The folder picker timed out. Click Choose folder to try again.';
  const pick=t.mock.method(ConversationClient.prototype,'chooseWorkingFolder',async()=>{throw new ConversationRefusal(notice,true);});
  await f.chat.chooseWorkingFolder();
  assert.equal(pick.mock.callCount(),1);
  assert.equal(f.chat.getSnapshot().notice,notice);
  assert.match(render(f),/role="status">The folder picker timed out.*Choose folder/);
  assert.equal(f.navigation.getSnapshot().draft,prompt);
  assert.equal(routes(f).length,0);
 }finally{f.dispose();}
});

test('first file offers the suggested location and saving the choice is optional',async t=>{
 const f=await awaitingFolder();
 try{
  const html=render(f);
  assert.match(html,/>Use suggested folder<\/button>/);
  assert.match(html,/<label><input type="checkbox"[^>]*\bchecked=""[^>]*>Use this location for future chats and save their files automatically<\/label>/);
  const pick=t.mock.method(ConversationClient.prototype,'chooseWorkingLocation',async()=>chosen);
  const turn=f.chat.getSnapshot().turn!;
  f.setRouteV2({...needsFolder,status:'admitted'});
  await f.chat.chooseFirstWorkingLocation('suggested',false);
  assert.deepEqual(pick.mock.calls[0]?.arguments,[{turn,source:'suggested',remember:false}]);
  assert.equal(routes(f).length,2);
 }finally{f.dispose();}
});

test('first use offers the default picker and resumes the original saved turn only once',async t=>{
 const f=await awaitingFolder();
 try{
  assert.match(render(f),/>Choose folder…<\/button>/);
  let finish!:(value:typeof chosen)=>void;
  const picker=t.mock.method(ConversationClient.prototype,'chooseWorkingLocation',()=>new Promise<typeof chosen>(resolve=>{finish=resolve;}));
  const first=f.chat.chooseFirstWorkingLocation();
  await f.chat.chooseFirstWorkingLocation();
  assert.equal(picker.mock.callCount(),1);
  f.setRouteV2({...needsFolder,status:'admitted'});
  finish(chosen);
  await first;
  await f.chat.chooseFirstWorkingLocation();
  assert.equal(routes(f).length,2);
  assert.deepEqual(routes(f)[0].body,routes(f)[1].body);
  assert.equal(f.workspace().conversations[0].messages.length,1);
  assert.equal(f.navigation.getSnapshot().draft,'');
  assert.equal(f.chat.getSnapshot().phase,'idle');
  assert.doesNotMatch(render(f),/>Choose folder…<\/button>/);
 }finally{f.dispose();}
});

for(const outcome of ['cancel','loss','expired','restart','cancelled request','missing turn','folder bound elsewhere','another message','disconnected'] as const){
 test('first-use picker never resends the turn after '+outcome,async t=>{
  const f=await awaitingFolder();
  try{
   let finish!:(value:typeof chosen|{cancelled:true})=>void;
   let fail!:(error:Error)=>void;
   t.mock.method(ConversationClient.prototype,'chooseWorkingLocation',()=>new Promise((resolve,reject)=>{finish=resolve;fail=reject;}));
   const attempt=f.chat.chooseFirstWorkingLocation();
   if(outcome==='restart')t.mock.method(ConversationClient.prototype,'requests',async()=>({sessionId:'new-session',requests:[]}));
   if(outcome==='expired')t.mock.method(Date,'now',()=>Number.MAX_SAFE_INTEGER);
   if(outcome==='cancelled request'){
    const turn=f.chat.getSnapshot().turn!;
    f.setRequests([{origin:{id:turn.requestId,access:'user',conversationId:turn.conversationId,userMessageId:turn.userMessageId,capability:'chat',mode:'chat'},status:'cancelled'}]);
   }
   if(outcome==='missing turn'){
    f.workspace().conversations=[];
    await f.chat.refresh();
   }
   if(outcome==='folder bound elsewhere'||outcome==='another message'){
    const chat=f.workspace().conversations[0];
    if(outcome==='folder bound elsewhere')chat.codingProjectRef={version:1,codingProjectId:'changed'};
    else chat.messages.push({id:'later',role:'user',content:'Something else',createdAt:2});
    await f.chat.refresh();
   }
   if(outcome==='disconnected')f.chat.detach();
   if(outcome==='loss')fail(new Error('Lost picker response'));
   else finish(outcome==='cancel'?{cancelled:true}:chosen);
   await attempt;
   assert.equal(routes(f).length,1);
   if(outcome!=='missing turn'&&outcome!=='disconnected'){
    assert.equal(f.navigation.getSnapshot().draft,prompt);
    await f.chat.chooseFirstWorkingLocation();
    assert.equal(routes(f).length,1);
   }
  }finally{f.dispose();}
 });
}

test('a bound chat with revoked folder access never offers the first-use picker',async t=>{
 const f=await conversationFixture();
 try{
  f.navigation.setDraft('Hello');
  await f.chat.send();
  f.workspace().conversations[0].codingProjectRef={version:1,codingProjectId:'revoked'};
  f.setRouteV2(needsFolder);
  f.navigation.setDraft(prompt);
  await f.chat.send();
  const picker=t.mock.method(ConversationClient.prototype,'chooseWorkingLocation',async()=>chosen);
  assert.doesNotMatch(render(f),/>Choose folder…<\/button>/);
  await f.chat.chooseFirstWorkingLocation();
  assert.equal(picker.mock.callCount(),0);
  assert.equal(f.navigation.getSnapshot().draft,prompt);
 }finally{f.dispose();}
});

for(const delivery of ['normal','lost'] as const){
 const unavailable='ZER0 can’t use this chat’s folder. Choosing a different Git project opens a new chat.';
 for(const [name,bound,result,notice] of [
  ['missing working area',true,needsFolder,unavailable],
  ['revoked folder',true,{...needsFolder,status:'needs-folder-consent',reason:'Folder access is revoked. Inspect and explicitly allow this folder again, then send a new turn.'},'Access to this chat’s folder was revoked. Choosing a different Git project opens a new chat.'],
  ['changed draft access',true,{...needsFolder,status:'refused',reason:'Continue source or authority changed.'},'ZER0 couldn’t verify this draft’s files or folder access. No new task started.'],
  ['other refusal',true,{...needsFolder,status:'refused',reason:'Continue retained worktree identity changed.'},'Continue retained worktree identity changed.'],
  ['no target yet',false,{...needsFolder,status:'needs-target'},'Choose a working folder to continue.'],
 ] as const)test(`Coding folder guidance for ${name} after ${delivery} response keeps the request without replay`,async()=>{
  const f=await conversationFixture();
  try{
   await f.chat.newChat();
   if(bound)f.workspace().conversations[0].codingProjectRef={version:1,codingProjectId:'project-1'};
   await f.chat.refresh();
   const id=f.chat.getSnapshot().selectedId,before=f.calls.length;
   f.setRouteV2(result);f.setMode(delivery);
   let recovering=false;
   const unsubscribe=f.chat.subscribe(()=>{if(f.chat.getSnapshot().phase==='uncertain')recovering=true;});
   f.navigation.setDraft(prompt);await f.chat.send();
   unsubscribe();
   assert.equal(recovering,delivery==='lost');
   assert.equal(f.chat.getSnapshot().phase,'idle');
   assert.equal(f.chat.getSnapshot().selectedId,id);
   assert.deepEqual(f.chat.getSnapshot().managed,result);
   assert.equal(f.navigation.getSnapshot().draft,prompt);
   assert.equal(f.chat.getSnapshot().notice,notice);
   const html=render(f);
   assert.ok(html.includes('role="status">'+notice+'</p>'));
   assert.doesNotMatch(html,/Allow this folder again|>Choose folder…<\/button>/);
   assert.deepEqual(f.calls.slice(before).filter(c=>c.method==='POST').map(c=>c.path),
    [...(bound?[]:['/coding/working-folder/default']),'/conversations/save','/conversations/route']);
  }finally{f.dispose();}
 });
}

test('a lost continuation response reconciles the admitted result without a third route',async t=>{
 const f=await awaitingFolder();
 try{
  t.mock.method(ConversationClient.prototype,'chooseWorkingLocation',async()=>chosen);
  f.setRouteV2({...needsFolder,status:'admitted'});
  f.setMode('lost');
  await f.chat.chooseFirstWorkingLocation();
  await f.chat.refresh();
  assert.equal(routes(f).length,2);
  assert.equal(f.chat.getSnapshot().managed?.status,'admitted');
  assert.equal(f.navigation.getSnapshot().draft,'');
  assert.doesNotMatch(render(f),/>Choose folder…<\/button>/);
 }finally{f.dispose();}
});

const brief={id:'brief',name:'brief.txt',kind:'file' as const,dataUrl:'data:text/plain;base64,aGk='};
test('a confirmed folder followed by an unavailable request check keeps the two outcomes distinct',async t=>{
 const f=await awaitingFolder();
 try{
  t.mock.method(ConversationClient.prototype,'chooseWorkingLocation',async()=>chosen);
  t.mock.method(ConversationClient.prototype,'requests',async()=>{throw Error('request timed out');});
  await f.chat.chooseFirstWorkingLocation();
  assert.match(f.chat.getSnapshot().notice??'',/folder selected.*check this chat/i);
  assert.equal(f.navigation.getSnapshot().draft,prompt);
  assert.equal(routes(f).length,1);
 }finally{f.dispose();}
});
for(const outcome of ['timeout','cancel','lost response'] as const){
 test('first-use picker explains '+outcome+' and restores the request without resending',async t=>{
  const f=await conversationFixture();
  try{
   f.setRouteV2(needsFolder);
   f.chat.setAttachments([brief]);
   f.navigation.setDraft(prompt);
   await f.chat.send();
   t.mock.method(ConversationClient.prototype,'chooseWorkingLocation',async()=>{
    if(outcome==='lost response')throw Error('request timed out');
    return outcome==='cancel'?{cancelled:true}:{cancelled:true,reason:'timeout'};
   });
   await f.chat.chooseFirstWorkingLocation();
   const notice=f.chat.getSnapshot().notice??'';
   assert.match(notice,outcome==='timeout'?/folder picker timed out.*send/i:outcome==='cancel'?/selection cancelled/i:/check the folder in Settings/i);
   assert.equal(f.navigation.getSnapshot().draft,prompt);
   assert.deepEqual(f.chat.getSnapshot().attachments,[brief]);
   assert.equal(routes(f).length,1);
   assert.equal(f.workspace().conversations[0].messages.length,1);
  }finally{f.dispose();}
 });
}
for(const result of ['cancel','expired','new draft','lost initial response'] as const){
 test('document-bearing first-use turn preserves its draft on '+result,async t=>{
  const f=await conversationFixture();
  try{
   f.setRouteV2(needsFolder);
   f.chat.setAttachments([brief]);
   f.navigation.setDraft(prompt);
   if(result==='lost initial response')f.setMode('lost');
   await f.chat.send();
   if(result==='lost initial response'){
    await f.chat.refresh();
    assert.match(render(f),/Settings/);
   }else{
    t.mock.method(ConversationClient.prototype,'chooseWorkingLocation',async()=>{
     if(result==='expired')t.mock.method(Date,'now',()=>Number.MAX_SAFE_INTEGER);
     return result==='expired'?chosen:{cancelled:true};
    });
    if(result==='new draft'){
     f.navigation.setDraft('My other request');
     f.chat.setAttachments([{...brief,id:'new',name:'other.txt'}]);
    }
    await f.chat.chooseFirstWorkingLocation();
   }
   if(result==='new draft'){
    assert.equal(f.navigation.getSnapshot().draft,'My other request');
    assert.equal(f.chat.getSnapshot().attachments[0]?.id,'new');
   }else{
    assert.equal(f.navigation.getSnapshot().draft,prompt);
    assert.deepEqual(f.chat.getSnapshot().attachments,[brief]);
   }
   assert.equal(routes(f).length,1);
  }finally{f.dispose();}
 });
}
