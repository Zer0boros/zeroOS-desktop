import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {ConversationController} from '../src/zer0/state/conversationController';
import {ConversationWorkspace} from '../src/zer0/chat/ConversationWorkspace';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
import {HistoryView} from '../src/components/zeroos/workspace';
import {mergeNewChatDraft} from '../src/lib/zeroos/store/conversationSlice';
import {harness,elements,words,settle} from './phase2dUiHarness';
import {Sidebar} from '../src/components/zeroos/Sidebar';
import {useZeroOS} from '../src/lib/zeroos/store';
import {recalledConversationSelection} from '../src/lib/zeroos/conversationApi';
import {conversationInExperience} from '../shared/contracts/conversationExperience';
import type {Conversation} from '../src/lib/zeroos/types';
import type {WorkspacePayload} from '../src/lib/zeroos/conversationDurability';

/** Owner amendment 2026-10-16: the mode owns visible history and selection. Synthetic rows only. */
const row=(id:string,experience:'zeroos'|'zer0'|undefined,extra:Partial<Conversation>={}):Conversation=>({id,title:'Title '+id,createdAt:1,updatedAt:id.length,messages:[{id:id+'-u',role:'user',content:'Question '+id,createdAt:1},{id:id+'-a',role:'assistant',content:'Answer '+id,createdAt:2}],...(experience?{experience}:{}),...extra});
const rows=[row('legacy',undefined,{pinned:true}),row('plain','zeroos'),row('code','zer0',{pinned:true}),row('code-two','zer0')];
const synthetic=(currentId:string):WorkspacePayload=>({schemaVersion:5,access:'user',revision:3,currentId,conversations:structuredClone(rows),savedAt:1});
const chatIds=(html:string)=>[...html.matchAll(/data-chat-id="([^"]+)"/g)].map(m=>m[1]).sort();
const posts=(f:Awaited<ReturnType<typeof conversationFixture>>)=>f.calls.filter(c=>c.method==='POST').map(c=>c.path);

test('predicate: zeroOS owns zeroos and untagged Legacy; ZER0 owns only zer0',()=>{
 assert.deepEqual(rows.filter(r=>conversationInExperience(r,'zeroos')).map(r=>r.id),['legacy','plain']);
 assert.deepEqual(rows.filter(r=>conversationInExperience(r,'zer0')).map(r=>r.id),['code','code-two']);
});

test('shared currentId from the other experience is never adopted by either application',()=>{
 assert.equal(recalledConversationSelection('user',synthetic('code'),'zeroos'),'');
 assert.equal(recalledConversationSelection('user',synthetic('legacy'),'zer0'),'');
 assert.equal(recalledConversationSelection('user',synthetic('legacy'),'zeroos'),'legacy');
 assert.equal(recalledConversationSelection('user',synthetic('code'),'zer0'),'code');
});

test('ZER0 cold launch never opens the foreign shared currentId and posts nothing',async()=>{
 const f=await conversationFixture();try{
  f.setWorkspace(synthetic('legacy'));const chat=new ConversationController(f.navigation,f.build,new ConversationClient(f.fetcher));await chat.refresh();
  assert.equal(chat.getSnapshot().experienceForNew,'zer0');assert.equal(chat.getSnapshot().selectedId,'');
  chat.dispose();assert.deepEqual(posts(f),[]);
 }finally{f.dispose();}
});

test('ZER0 sidebar, Pinned/Recents and History/Search show only the selected mode',async()=>{
 const f=await conversationFixture();try{
  f.setWorkspace(synthetic(''));await f.chat.refresh();
  const sidebar=()=>renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} controller={f.navigation} state={f.navigation.getSnapshot()} chat={f.chat} conversations={f.chat.getSnapshot()}/>);
  const history=(screen:string,query='')=>renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()} build={f.build} buildState={f.build.getSnapshot()} screen={screen} query={query}/>);
  assert.deepEqual([...new Set(chatIds(sidebar()))],['code','code-two']);
  for(const html of [history('history'),history('search','title')]){assert.match(html,/Title code/);assert.doesNotMatch(html,/Title legacy|Title plain/);}
  await f.chat.setExperience('zeroos');
  assert.deepEqual([...new Set(chatIds(sidebar()))],['legacy','plain']);
  for(const html of [history('history'),history('search','title')]){assert.match(html,/Title legacy/);assert.match(html,/Title plain/);assert.doesNotMatch(html,/Title code/);}
  assert.match(sidebar(),/zer0-experience-selector"><summary>zeroOS/);
  assert.deepEqual(posts(f),[]);
 }finally{f.dispose();}
});

test('foreign direct-open, openView and select cannot show, mark read or send to the other mode',async()=>{
 const f=await conversationFixture();try{
  f.setWorkspace(synthetic(''));const chat=new ConversationController(f.navigation,f.build,new ConversationClient(f.fetcher),undefined,undefined,'plain');await chat.refresh();
  assert.equal(chat.getSnapshot().selectedId,'');assert.match(chat.getSnapshot().notice??'',/unavailable/);
  await chat.viewedReply('plain','plain-a');
  await chat.openView('legacy');assert.equal(chat.getSnapshot().selectedId,'');assert.match(chat.getSnapshot().notice??'',/unavailable/);
  await chat.select('legacy');assert.equal(chat.getSnapshot().selectedId,'');
  chat.dispose();assert.deepEqual(posts(f),[]);
 }finally{f.dispose();}
});

test('switching modes keeps separate selections and drafts and never posts',async()=>{
 const f=await conversationFixture();try{
  f.setWorkspace(synthetic(''));await f.chat.refresh();
  await f.chat.select('code');f.navigation.setDraft('ZER0 draft');
  await f.chat.setExperience('zeroos');assert.equal(f.chat.getSnapshot().selectedId,'');assert.equal(f.navigation.getSnapshot().draft,'');
  await f.chat.select('plain');f.navigation.setDraft('zeroOS draft');
  await f.chat.setExperience('zer0');assert.equal(f.chat.getSnapshot().selectedId,'code');assert.equal(f.navigation.getSnapshot().draft,'ZER0 draft');
  await f.chat.setExperience('zeroos');assert.equal(f.chat.getSnapshot().selectedId,'plain');assert.equal(f.navigation.getSnapshot().draft,'zeroOS draft');
  assert.deepEqual(posts(f),[]);assert.deepEqual(f.workspace().conversations.map(c=>[c.id,c.experience]),rows.map(r=>[r.id,r.experience]));
 }finally{f.dispose();}
});

test('a new chat is stamped with the selected mode; zeroOS mode routes through the ordinary v1 request',async()=>{
 const f=await conversationFixture();try{
  await f.chat.setExperience('zeroos');f.navigation.setDraft('Build a counter app');await f.chat.send();
  const created=f.calls.find(c=>c.path==='/conversations/create')!;assert.equal(created.body.experience,'zeroos');
  assert.equal(f.calls.find(c=>c.path==='/conversations/route')?.body.version,1);
 }finally{f.dispose();}
});

test('zeroOS.app Pinned and Recents show ordinary and Legacy chats, never ZER0 chats',()=>{
 // Server rendering reads the store's initial snapshot object; set synthetic fields on it for this render only.
 const initial=useZeroOS.getInitialState() as unknown as Record<string,unknown>,saved={conversations:initial.conversations,projects:initial.projects,currentId:initial.currentId};
 Object.assign(initial,{conversations:structuredClone(rows),projects:[],currentId:''});
 try{const html=renderToStaticMarkup(React.createElement(Sidebar));assert.match(html,/Title legacy/);assert.match(html,/Title plain/);assert.doesNotMatch(html,/Title code/);}
 finally{Object.assign(initial,saved);}
});


test('zeroOS Search excludes archived and deleted Coding rows while retaining ordinary and Legacy results',async()=>{
 const previous=useZeroOS.getState(),fetch=globalThis.fetch;
 useZeroOS.setState({conversations:structuredClone(rows),projects:[],currentId:'plain'});
 globalThis.fetch=async()=>new Response(JSON.stringify({ok:true,data:{workspace:{...synthetic(''),conversations:[row('archived-code','zer0'),row('archived-plain','zeroos'),row('deleted-legacy',undefined)]}}}));
 const h=harness(()=>HistoryView());
 try{
  const input=elements(h.render()).find(e=>(e.props as {placeholder?:string}).placeholder==='Search chats')!;
  (input.props as {onChange:(e:{target:{value:string}})=>void}).onChange({target:{value:'Title'}});
  h.render();h.flush();await settle();const text=words(h.render());
  assert.match(text,/Title archived-plain/);assert.match(text,/Title deleted-legacy/);assert.doesNotMatch(text,/Title archived-code/);
 }finally{h.restore();globalThis.fetch=fetch;useZeroOS.setState(previous);}
});

test('a restored empty Coding draft never becomes zeroOS selection',()=>{
 const previous=useZeroOS.getState(),code=row('empty-code','zer0',{messages:[]});
 try{
  assert.equal(mergeNewChatDraft('user',synthetic('code'),{conversations:[code],currentId:code.id}).currentId,'');

 }finally{useZeroOS.setState(previous);}
});

test('zeroOS direct selection cannot cross into a Coding conversation',()=>{
 const previous=useZeroOS.getState();
 try{useZeroOS.setState({conversations:structuredClone(rows),currentId:'plain'});useZeroOS.getState().selectConversation('code');assert.equal(useZeroOS.getState().currentId,'plain');}
 finally{useZeroOS.setState(previous);}
});

test('ZER0 Recently Deleted stays in its selected mode without rewriting either history',async()=>{
 const f=await conversationFixture();try{
  f.setWorkspace({...synthetic(''),conversations:rows.map(c=>({...c,state:'deleted' as const}))});await f.chat.refresh();
  const sidebar=()=>renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} controller={f.navigation} state={f.navigation.getSnapshot()} chat={f.chat} conversations={f.chat.getSnapshot()}/>);
  assert.match(sidebar(),/Title code/);assert.doesNotMatch(sidebar(),/Title legacy|Title plain/);
  await f.chat.setExperience('zeroos');assert.match(sidebar(),/Title legacy/);assert.doesNotMatch(sidebar(),/Title code/);assert.deepEqual(posts(f),[]);
 }finally{f.dispose();}
});

test('Legacy ordinary mode retains historical task observation, review and exact Stop without creating work',async()=>{
 const f=await conversationFixture();try{
  const c=row('legacy-work',undefined);c.messages[0].workRef={version:1,requestId:'past-request',taskId:'past-task',draftId:'past-draft',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)};
  f.setWorkspace({...synthetic(''),conversations:[c]});const draft={id:'past-draft',revision:1,conversationId:c.id,access:'user' as const,headId:'past-task'};
  f.setHead(conversationView('past-task',{draft}));await f.chat.setExperience('zeroos');await f.chat.refresh();await f.chat.select(c.id);
  assert.equal(f.build.getSnapshot().task?.id,'past-task');f.build.prepareAction('review');assert.equal(f.build.getSnapshot().review?.id,'past-task');f.build.dismissReview();
  f.setHead(conversationView('past-task',{draft,status:'generating',active:true}));await f.build.refresh();await f.build.stopCurrent();
  assert.deepEqual(f.calls.find(c=>c.path==='/coding/tasks/cancel')?.body,{id:'past-task'});assert.equal(f.workspace().conversations[0].experience,undefined);
  assert.ok(!posts(f).some(p=>p==='/conversations/create'||p==='/conversations/route'||p==='/coding/tasks/build'));
 }finally{f.dispose();}
});

test('the Open in ZER0 direct-open target accepts a Coding conversation in Coding mode',async()=>{
 const f=await conversationFixture();try{
  f.setWorkspace(synthetic('plain'));const chat=new ConversationController(f.navigation,f.build,new ConversationClient(f.fetcher),undefined,undefined,'code');
  await chat.refresh();assert.equal(chat.getSnapshot().selectedId,'code');assert.equal(chat.getSnapshot().experienceForNew,'zer0');assert.deepEqual(posts(f),[]);chat.dispose();
 }finally{f.dispose();}
});

test('ZER0 ordinary and Legacy chat show only the selected reply’s saved sources across refresh',async()=>{
 const f=await conversationFixture();try{
  const workspace=synthetic('');
  const [legacy,plain,code]=workspace.conversations;
  const recalled={
   resultId:'r1',conversationId:'survey',conversationTitle:'East survey',sourceMessageIds:['u1'],
   matchedMessageId:'u1',timestamp:1,role:'user' as const,excerpt:'Audiobooks received 59 votes.',
   score:1,rank:1,matchType:'text' as const,access:'user' as const,
  };
  plain.messages[1].provenanceOrigin='server-recorded';
  plain.messages[1].recallSources=[recalled];
  workspace.conversations.push(row('uncited','zeroos'));
  legacy.messages[1].sources=[{ref:'K1',sourceId:'book',name:'Yearbook',chunkId:'part',ordinal:1,
   score:1,excerpt:'Earlier yearbook',sha256:'a'.repeat(64)}];
  code.messages[1].recallSources=[recalled];
  plain.messages[0].recallSources=[{...recalled,excerpt:'Not a reply'}];
  f.setWorkspace(workspace);
  await f.chat.refresh();
  const view=(state=f.chat.getSnapshot())=>renderToStaticMarkup(
   <ConversationWorkspace chat={f.chat} state={state} build={f.build} buildState={f.build.getSnapshot()}/>);
  await f.chat.select('code');
  assert.match(view(),/Answer code/);
  assert.doesNotMatch(view(),/Sources \(|Audiobooks/);
  await f.chat.setExperience('zeroos');
  await f.chat.select('plain');
  for(const refresh of [false,true]){
   if(refresh)await f.chat.refresh();
   const html=view();
   assert.match(html,/Sources \(1\)/);
   assert.equal(html.match(/Audiobooks received 59 votes\./g)?.length,1);
   assert.match(html,/your user workspace view/);
   assert.match(html,/zeroOS gave these sources to this reply/);
   assert.doesNotMatch(html,/Not a reply|Yearbook/);
  }
  const current=f.chat.getSnapshot();
  assert.doesNotMatch(view({...current,workspace:{...current.workspace!,access:'admin'}}),/Sources \(|Audiobooks/);
  assert.doesNotMatch(view({...current,stale:true}),/Sources \(|Audiobooks/);
  for(const state of ['archived','deleted'] as const){
   const inactive={...current.workspace!,conversations:[{...plain,state}]};
   assert.doesNotMatch(view({...current,workspace:inactive}),/Sources \(|Audiobooks/);
  }
  assert.doesNotMatch(view({...current,experienceForNew:'zer0'}),/Sources \(|Audiobooks/);
  await f.chat.select('uncited');
  assert.match(view(),/Answer uncited/);
  assert.doesNotMatch(view(),/Sources \(|Audiobooks/);
  await f.chat.select('legacy');
  assert.match(view(),/Earlier yearbook/);
  assert.match(view(),/cannot confirm where they came from/);
  assert.doesNotMatch(view(),/Audiobooks/);
  assert.deepEqual(posts(f),[]);
 }finally{f.dispose();}
});
