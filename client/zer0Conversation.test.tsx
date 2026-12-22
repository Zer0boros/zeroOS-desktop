import assert from 'node:assert/strict';
import test,{before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
test('one conversation shell has no Build/Caller navigation and New Chat needs no project',()=>{
 const html=renderToStaticMarkup(<ZER0Shell/>);
 assert.doesNotMatch(html,/aria-label="Build"|aria-label="Tasks"|Recent Tasks|Choose a Project to send/);
 assert.match(html,/aria-label="Recents"/);
 assert.match(html,/aria-label="Message"/);
 assert.match(html,/Start a new chat/);
 assert.doesNotMatch(html,/Next Build request/);
});
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {ConversationController} from '../src/zer0/state/conversationController';
import {composerKey,DraftActivity,ConversationContext,ConversationComposer} from '../src/zer0/chat/ConversationWorkspace';
import {DictationController} from '../src/zer0/dictation/controller';
import {CHAT_DOCUMENT_EXTENSIONS} from '../shared/contracts/chatAttachments';
import {elements,harness,settle,words} from './phase2dUiHarness';
import {conversationFixture as fixture,conversationView as view} from './fixtures/zer0ConversationFixture';
test('organization command preserves the selected draft and does not replay on refresh',async()=>{
 const f=await fixture();
 f.navigation.setDraft('Unsent words');
 const before=f.chat.getSnapshot().selectedId;
 await (f.chat as any).organize({op:'create-section',name:'Work'});
 assert.equal(f.chat.getSnapshot().selectedId,before);
 assert.equal(f.navigation.getSnapshot().draft,'Unsent words');
 const sent=f.calls.filter(c=>c.path==='/conversations/organize');assert.equal(sent.length,1);
 await f.chat.refresh();assert.equal(f.calls.filter(c=>c.path==='/conversations/organize').length,1);
 f.dispose();
});
test('normal Chat saves one canonical question and server reply, Recents and restart are read-only',async()=>{const f=await fixture();f.navigation.setDraft('What is a counter?');await f.chat.send();assert.equal(f.workspace().conversations[0].messages.length,2);assert.equal(f.chat.getSnapshot().phase,'idle');assert.equal(f.calls.filter(c=>c.method==='POST').length,4);assert.ok(f.calls.every(c=>!c.path.includes('/caller/')));await f.chat.refresh();const count=f.calls.filter(c=>c.method==='POST').length;const restarted=new ConversationController(f.navigation,f.build,f.client);await restarted.refresh();assert.equal(restarted.getSnapshot().stale,false);assert.equal(f.calls.filter(c=>c.method==='POST').length,count);assert.equal(f.workspace().conversations[0].messages[1].content,'Canonical final reply');f.dispose();restarted.dispose();});
test('ambiguous text and injected attachment requests have zero Coding mutations',async()=>{for(const text of ['Edit my app or explain it','Edit this attached code file']){const f=await fixture();f.navigation.setDraft(text);if(text.includes('attached'))f.chat.setAttachments([{id:'file-1',name:'code.txt',kind:'file',dataUrl:'data:text/plain;base64,QnVpbGQgYW4gYXBw'}]);await f.chat.send();assert.equal(f.chat.getSnapshot().phase,'idle');assert.match(f.chat.getSnapshot().notice??'',/Do you want an explanation/);assert.ok(!f.calls.some(c=>c.path.startsWith('/coding/tasks')));f.dispose();}});
test('attachment selection stays with its exact composer and respects chip removal',async()=>{
 const f=await fixture();const first={id:'first',name:'first.md',kind:'file' as const,dataUrl:'data:text/plain;base64,RklSU1Q='},second={id:'second',name:'second.md',kind:'file' as const,dataUrl:'data:text/plain;base64,U0VDT05E'};
 const pending=f.chat.attachmentDraftIdentity();await f.chat.newChat();assert.throws(()=>f.chat.appendSelectedAttachments(pending,[first]),/changed/);assert.equal(f.chat.getSnapshot().attachments.length,0);
 const current=f.chat.attachmentDraftIdentity();f.chat.appendSelectedAttachments(current,[first,second]);assert.deepEqual(f.chat.getSnapshot().attachments,[first,second]);
 f.chat.setAttachments([second]);f.chat.appendSelectedAttachments(current,[first]);assert.deepEqual(f.chat.getSnapshot().attachments,[second,first]);
 const beforeSend=f.chat.attachmentDraftIdentity();f.navigation.setDraft('Read attached files');await f.chat.send();assert.throws(()=>f.chat.appendSelectedAttachments(beforeSend,[first]),/changed/);
 f.dispose();
});
test('ZER0 file input keeps real selected bytes, inline refusal and inert Cancel',async()=>{
 const f=await fixture(),dictation=new DictationController(f.navigation);
 const view=harness(()=>ConversationComposer({chat:f.chat,state:f.chat.getSnapshot(),navigation:f.navigation,nav:f.navigation.getSnapshot(),build:f.build,input:{current:null},dictation,dictationState:dictation.getSnapshot(),taskState:{readinessLoading:false} as never}));
 const original=Object.getOwnPropertyDescriptor(globalThis,'FileReader');
 Object.defineProperty(globalThis,'FileReader',{configurable:true,value:class{result='';onload?:()=>void;onerror?:()=>void;readAsDataURL(file:File){void file.arrayBuffer().then(bytes=>{this.result=`data:${file.type};base64,${Buffer.from(bytes).toString('base64')}`;this.onload?.();},()=>this.onerror?.());}}});
 const input=()=>elements(view.render()).find(e=>e.type==='input'&&(e.props as {type?:string}).type==='file')!;
 const select=async(files:File[])=>{(input().props as unknown as {onChange:(event:{target:{files:File[]}})=>void}).onChange({target:{files}});await settle();};
 try{
  assert.equal((input().props as {accept?:string}).accept,CHAT_DOCUMENT_EXTENSIONS.join(','));
  await select([]);assert.equal(f.chat.getSnapshot().attachments.length,0);
  await select([new File(['native-selected-UNIQUE-P5-7429'],'picked.md',{type:'text/plain'})]);
  assert.equal(Buffer.from(f.chat.getSnapshot().attachments[0].dataUrl!.split(',')[1],'base64').toString(),'native-selected-UNIQUE-P5-7429');
  await select([new File(['no'],'unsafe.png',{type:'image/png'})]);
  assert.match(words(view.render()),/Unsupported document format/);assert.equal(f.chat.getSnapshot().attachments.length,1);
  const remove=elements(view.render()).find(e=>e.props['aria-label']==='Remove picked.md')!;remove.props.onClick!();
  assert.equal(f.chat.getSnapshot().attachments.length,0);
 }finally{view.restore();dictation.dispose();f.dispose();if(original)Object.defineProperty(globalThis,'FileReader',original);else Reflect.deleteProperty(globalThis,'FileReader');}
});
test('Build asks inline consent, approved explicit follow-up retains one draft and sends once',async()=>{const f=await fixture();f.navigation.setDraft('Build a counter app');await f.chat.send();assert.equal(f.chat.getSnapshot().phase,'consent');assert.ok(!f.calls.some(c=>c.path==='/conversations/coding-project'));await f.chat.approve({name:'Counter'});assert.equal(f.build.getSnapshot().task?.draft?.revision,1);const source=structuredClone(f.workspace().conversations[0].messages[0]);f.navigation.setDraft('Edit the counter app to add a button');await f.chat.send();assert.equal(f.build.getSnapshot().task?.draft?.revision,2);assert.deepEqual(f.workspace().conversations[0].messages[0],source);assert.equal(f.calls.filter(c=>c.path==='/conversations/coding-project').length,1);assert.equal(f.calls.filter(c=>c.path==='/conversations/route').length,3);f.dispose();});
test('uncertain POST and busy refusal are honest, refresh never redispatches',async()=>{for(const mode of ['lost','busy'] as const){const f=await fixture();f.setMode(mode);f.navigation.setDraft('Build a counter app');await f.chat.send();assert.equal(f.chat.getSnapshot().phase,mode==='lost'?'uncertain':'idle');const posts=f.calls.filter(c=>c.method==='POST').length;await f.chat.refresh();await f.chat.refresh();assert.equal(f.calls.filter(c=>c.method==='POST').length,posts);assert.match(f.chat.getSnapshot().error??'',mode==='lost'?/Response lost/:/busy/);f.dispose();}});
test('pending send is one-shot, Stop uses actual Chat session/request rather than Coding or model-global cancel',async()=>{const f=await fixture();f.setMode('deferred');f.navigation.setDraft('What is a counter?');const pending=f.chat.send();for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));await f.chat.refresh();await f.chat.send();await f.chat.stop();const cancel=f.calls.find(c=>c.path==='/ai-runtime/cancel')!;assert.equal(cancel.body.sessionId,'session-1');assert.equal(cancel.body.requestId,f.chat.getSnapshot().turn?.requestId);assert.equal(f.calls.filter(c=>c.path==='/conversations/route').length,1);f.release();await pending;f.dispose();});
test('superseded candidate controls refuse, unsupported summary cannot create test PASS',async()=>{const f=await fixture();f.setHead(view('old',{draft:{id:'d',revision:1,conversationId:'c',access:'user',headId:'new'},finalSummary:'All tests PASS'}));await f.build.selectTask('old');for(const action of ['review','apply','discard'] as const){f.build.prepareAction(action);assert.equal(f.build.getSnapshot().review,null);}const html=renderToStaticMarkup(<DraftActivity build={f.build} state={f.build.getSnapshot()}/>);assert.match(html,/<strong>Tests<\/strong> · <span>none run<\/span>/);assert.doesNotMatch(html,/All tests PASS|PASS · settled/);f.dispose();});
test('composer Enter sends, Shift+Enter and composing input do not; no invented effort selector',()=>{assert.ok(composerKey({key:'Enter',metaKey:false,shiftKey:false,altKey:false,isComposing:false}));assert.ok(!composerKey({key:'Enter',metaKey:true,shiftKey:true,altKey:false,isComposing:false}));assert.ok(!composerKey({key:'Enter',metaKey:false,shiftKey:false,altKey:false,isComposing:true}));const html=renderToStaticMarkup(<ZER0Shell/>);assert.match(html,/rows="1"/);assert.match(html,/Attach documents/);assert.doesNotMatch(html,/Next Build request|Auto-approve|High effort/);});
test('capacity, revoked grant and CAS conflict remain refusals with no automatic replay',async()=>{for(const mode of ['capacity','revoked','conflict'] as const){const f=await fixture();f.setMode(mode);f.navigation.setDraft('Build a counter app');await f.chat.send();assert.equal(f.chat.getSnapshot().phase,'idle');const count=f.calls.filter(c=>c.method==='POST').length;await f.chat.refresh();assert.equal(f.calls.filter(c=>c.method==='POST').length,count);assert.ok(!f.calls.some(c=>c.path.startsWith('/coding/tasks')));if(mode==='conflict')assert.equal(f.navigation.getSnapshot().draft,'Build a counter app');f.dispose();}});
test('Coding Stop retains task identity and unknown conversation selection is refused',async()=>{const f=await fixture();f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});const c=f.chat.getSnapshot().selectedId!;f.setHead(view('task-1',{status:'generating',active:true,draft:{id:'draft-1',revision:1,conversationId:c,access:'user',headId:'task-1'}}));await f.build.refresh();await f.chat.select('different');assert.equal(f.chat.getSnapshot().selectedId,c);await f.build.stopCurrent();const stop=f.calls.find(c=>c.path==='/coding/tasks/cancel')!;assert.deepEqual(stop.body,{id:'task-1'});assert.ok(!f.calls.some(c=>c.path==='/ai-runtime/cancel'));f.dispose();});
test('lost response reconciles a server-filtered terminal request and preserves save_failed reply',async()=>{const f=await fixture();f.setMode('lost');f.navigation.setDraft('What is a counter?');await f.chat.send();assert.equal(f.chat.getSnapshot().phase,'uncertain');const turn=f.chat.getSnapshot().turn!;f.setRequests([{origin:{id:turn.requestId,access:'user',conversationId:turn.conversationId,userMessageId:turn.userMessageId,capability:'chat',mode:'chat'},status:'save_failed',assistant:{id:'unsaved-answer',role:'assistant',content:'Retained final reply',createdAt:1}}]);await f.chat.refresh();assert.equal(f.chat.getSnapshot().phase,'idle');assert.equal(f.chat.getSnapshot().unsavedReply,'Retained final reply');f.chat.newChat();assert.equal(f.chat.getSnapshot().selectedId,turn.conversationId);f.chat.dismissUnsavedReply();f.chat.newChat();assert.equal(f.chat.getSnapshot().selectedId,'');f.dispose();});
test('unobserved refused/uncertain turn permits only an explicit fresh identity after successful reads',async()=>{const f=await fixture();f.setMode('lost');f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.refresh();const before=f.calls.filter(c=>c.method==='POST').length,old=f.chat.getSnapshot().turn!.requestId;assert.equal(typeof (f.chat as unknown as {beginFreshTurn?:()=>void}).beginFreshTurn,'function');(f.chat as unknown as {beginFreshTurn:()=>void}).beginFreshTurn();assert.equal(f.calls.filter(c=>c.method==='POST').length,before);assert.equal(f.chat.getSnapshot().phase,'idle');f.setMode('normal');f.navigation.setDraft('Build a different counter app');await f.chat.send();assert.notEqual(f.chat.getSnapshot().turn!.requestId,old);assert.equal(f.workspace().conversations[0].messages.length,2);f.dispose();});
test('an older GET cannot erase a newly published draft reference or displace exact Coding Stop',async()=>{const f=await fixture();const old=structuredClone(f.workspace());f.holdRead();const reading=f.chat.refresh();for(let i=0;i<4;i++)await new Promise(r=>setImmediate(r));f.navigation.setDraft('Build a counter app'); // send checks loading, so first finish saving then hold the consent-era GET.
 f.releaseRead(old);await reading;await f.chat.send();const before=structuredClone(f.workspace());f.holdRead();const prior=f.chat.refresh();for(let i=0;i<4;i++)await new Promise(r=>setImmediate(r));const admission=f.chat.approve({projectId:'project-1'});for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));f.releaseRead(before);await prior;await admission;assert.equal(f.chat.getSnapshot().workspace?.revision,f.workspace().revision);assert.ok(f.build.getSnapshot().task);assert.ok(f.chat.getSnapshot().workspace?.conversations[0].messages[0].workRef);f.dispose();});

test('canonical conversation omits deferred Preview and shows honest empty Tests',async()=>{
 const f=await fixture();f.setHead(view('task-1',{previewAvailable:true,previewSource:'candidate'}));await f.build.selectTask('task-1');
 const html=renderToStaticMarkup(<ConversationContext state={f.chat.getSnapshot()} buildState={f.build.getSnapshot()} build={f.build} tab="Tests" onSelectTab={()=>{}} overlay={false} onClose={()=>{}}/>);
 assert.doesNotMatch(html,/Preview/);assert.match(html,/Changes/);assert.match(html,/Tests · didn’t run/);assert.doesNotMatch(html,/iframe|Preview HTML|Preview current project|default viewer/);assert.ok(f.calls.every(c=>c.method==='GET'));f.dispose();
});

// A held transport response exposes the real background-refresh window without sleeps.
import {ConversationComposer} from '../src/zer0/chat/ConversationWorkspace';
import {DictationController} from '../src/zer0/dictation/controller';
import {TaskController} from '../src/zer0/state/taskController';
async function activeCodingFixture(){
 const f=await fixture();f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});
 f.setHead(view('task-1',{status:'generating',active:true,draft:{id:'draft-1',revision:1,conversationId:f.chat.getSnapshot().selectedId!,access:'user',headId:'task-1'}}));await f.build.refresh();return f;
}
function composerMarkup(f:Awaited<ReturnType<typeof fixture>>){
 const dictation=new DictationController(f.navigation),task=new TaskController(f.navigation);
 return renderToStaticMarkup(<ConversationComposer chat={f.chat} state={f.chat.getSnapshot()} navigation={f.navigation} nav={f.navigation.getSnapshot()} build={f.build} input={React.createRef<HTMLTextAreaElement>()} dictation={dictation} dictationState={dictation.getSnapshot()} taskState={task.getSnapshot()}/>);
}
for(const owner of ['BuildController','ConversationController'] as const){
 test(`${owner} background read retains an enabled Coding Stop in the real composer`,async t=>{
  const f=await activeCodingFixture();const gate=f.holdTaskRead();const reading=owner==='BuildController'?f.build.refresh():f.chat.refresh();
  try{await gate.started;
   // A held read over the same current task keeps the controls stable. Initial and stale reads are gated separately.
   const pending=f.build.getSnapshot();
   assert.equal(pending.task?.id,'task-1');assert.equal(pending.task?.active,true);
   assert.equal(pending.loading,false);assert.equal(pending.stale,false);
   if(owner==='ConversationController')assert.equal(f.chat.getSnapshot().loading,false,'background conversation refresh keeps valid content stable');
   const html=composerMarkup(f),button=html.match(/<button[^>]*class="zer0-chat-send"[^>]*>/)?.[0];t.diagnostic(JSON.stringify({owner,loading:pending.loading,canStop:f.build.canStop(),button}));
   assert.match(button??'',/aria-label="Stop"/);assert.doesNotMatch(button??'',/disabled/);assert.equal(f.build.canStop(),true);assert.equal(f.build.canSubmit(),false,'No second task while the observed task is active');
  }finally{gate.release();await reading;f.dispose();}
 });
 test(`${owner} background read permits one exact Coding cancel POST`,async()=>{
  const f=await activeCodingFixture();const gate=f.holdTaskRead();const reading=owner==='BuildController'?f.build.refresh():f.chat.refresh();
  try{await gate.started;await f.build.stopCurrent();await f.build.stopCurrent();
   assert.deepEqual(f.calls.filter(c=>c.path==='/coding/tasks/cancel').map(c=>c.body),[{id:'task-1'}]);assert.ok(!f.calls.some(c=>c.path==='/ai-runtime/cancel'));
  }finally{gate.release();await reading;assert.equal(f.build.getSnapshot().task?.active,false,'Late pre-Stop observation cannot resurrect the cancelled task');assert.equal(f.build.canStop(),false);f.dispose();}
 });
}
for(const timing of ['prepare','confirm'] as const){
 test(`legacy ${timing} Stop remains usable during a background read`,async()=>{
  const f=await activeCodingFixture();if(timing==='confirm')f.build.prepareAction('stop');const gate=f.holdTaskRead();const reading=f.build.refresh();
  try{await gate.started;if(timing==='prepare')f.build.prepareAction('stop');assert.equal(f.build.getSnapshot().review?.action,'stop');await f.build.confirmAction();
   assert.deepEqual(f.calls.filter(c=>c.path==='/coding/tasks/cancel').map(c=>c.body),[{id:'task-1'}]);
  }finally{gate.release();await reading;f.dispose();}
 });
}
for(const guard of ['offline','not-ready','busy','stale','superseded','inactive','missing-task','identity-mismatch'] as const){
 test(`background read never bypasses the ${guard} Coding Stop guard`,async()=>{
  const f=await activeCodingFixture(),gate=f.holdTaskRead(),reading=f.build.refresh();
  try{await gate.started;const state=f.build.getSnapshot();
   if(guard==='offline')f.navigation.getSnapshot().connection.status='offline';
   if(guard==='not-ready')f.navigation.getSnapshot().connection.observation={...f.navigation.getSnapshot().connection.observation!,serviceAdmissionOpen:false};
   if(guard==='busy')state.busy=true;if(guard==='stale')state.stale=true;
   if(guard==='superseded')state.task!.draft!.headId='task-2';if(guard==='inactive')state.task!.active=false;
   if(guard==='missing-task')state.task=null;if(guard==='identity-mismatch')state.taskId='task-2';
   assert.equal(f.build.canStop(),false);await f.build.stopCurrent();f.build.prepareAction('stop');assert.equal(state.review,null);
   assert.equal(f.calls.filter(c=>c.path==='/coding/tasks/cancel').length,0);
  }finally{gate.release();await reading;f.dispose();}
 });
}
test('a refused background read marks the target stale and refuses subsequent Stop',async()=>{
 const f=await activeCodingFixture(),gate=f.holdTaskRead(),reading=f.build.refresh();await gate.started;
 gate.release(new Response(JSON.stringify({ok:false,error:{message:'Current grant unavailable'}}),{status:403}));await reading;
 assert.equal(f.build.getSnapshot().stale,true);assert.equal(f.build.canStop(),false);await f.build.stopCurrent();assert.equal(f.calls.filter(c=>c.path==='/coding/tasks/cancel').length,0);f.dispose();
});
test('loading an unobserved task never invents a Stop target',async()=>{
 const f=await fixture(),gate=f.holdTaskRead(),reading=f.build.selectTask('task-unknown');
 try{await gate.started;assert.equal(f.build.getSnapshot().task,null);assert.equal(f.build.canStop(),false);await f.build.stopCurrent();assert.equal(f.calls.filter(c=>c.path==='/coding/tasks/cancel').length,0);}
 finally{gate.release(new Response(JSON.stringify({ok:false,error:{message:'Task unavailable'}}),{status:404}));await reading;f.dispose();}
});
test('a stale legacy Stop confirmation cannot cancel the newly selected task during polling',async()=>{
 const f=await activeCodingFixture();f.build.prepareAction('stop');const old=f.build.getSnapshot().review!;
 f.setHead(view('task-2',{status:'generating',active:true,draft:{id:'draft-1',revision:2,conversationId:f.chat.getSnapshot().selectedId!,access:'user',headId:'task-2'}}));await f.build.selectTask('task-2');
 f.build.getSnapshot().review=old;const gate=f.holdTaskRead(),reading=f.build.refresh();
 try{await gate.started;assert.equal(f.build.canStop(),true);await f.build.confirmAction();assert.equal(f.calls.filter(c=>c.path==='/coding/tasks/cancel').length,0);assert.match(f.build.getSnapshot().error??'',/Task selection changed/);}
 finally{gate.release();await reading;f.dispose();}
});

import {FolderConsent} from '../src/zer0/chat/ConversationWorkspace';
test('Run30 consent proposes an editable name without writing and disables unavailable chooser with a reason',async()=>{
 const f=await fixture();try{
  f.navigation.setDraft('Build me a web page that sells furniture, make it look cool');await f.chat.send();await f.build.open();
  assert.equal(f.chat.getSnapshot().phase,'consent');assert.equal(f.build.getSnapshot().name,'web-page-furniture');
  assert.ok(!f.calls.some(c=>c.path==='/conversations/coding-project'));
  f.build.setName('Owner name');assert.equal(f.build.getSnapshot().name,'Owner name');
  let html=renderToStaticMarkup(<FolderConsent chat={f.chat} build={f.build} state={{...f.build.getSnapshot(),projects:[]}}/>);
  assert.match(html,/Choose folder and start/);assert.doesNotMatch(html,/<select|\/synthetic\/projects/);
  const gate=f.holdTaskRead();f.setHead(view('polling',{active:true,status:'generating'}));const reading=f.build.selectTask('polling');await gate.started;
  html=renderToStaticMarkup(<FolderConsent chat={f.chat} build={f.build} state={f.build.getSnapshot()}/>);
  assert.match(html,/disabled=""[^>]*>Choose folder and start/);assert.match(html,/Refreshing/);
  const count=f.calls.length;await f.build.browseDestination();assert.equal(f.calls.length,count);
  gate.release();await reading;
 }finally{f.dispose();}
});

import {IncludedBuildContext} from '../src/zer0/chat/ConversationWorkspace';
import {composeFirstBuildContext} from '../shared/contracts/conversationBuildContext';
test('Run30 context disclosure is truthful for full, absent and abbreviated observations',()=>{
 const current='Build a website';const prompt=composeFirstBuildContext(current,[{id:'prior-id',role:'assistant',content:'source'.repeat(1600)}]).prompt;
 const full=renderToStaticMarkup(<IncludedBuildContext prompt={prompt} current={current}/>);assert.match(full,/Included earlier context · 1 messages/);assert.doesNotMatch(full,/prior-id/);
 const absent=renderToStaticMarkup(<IncludedBuildContext prompt={current} current={current}/>);assert.equal(absent,'','Codex pass: no "Earlier context was not included" line; nothing is said when nothing was included');
 const abbreviated=renderToStaticMarkup(<IncludedBuildContext prompt={prompt.slice(0,1024)} current={current}/>);assert.equal(abbreviated,'','an abbreviated observation infers nothing and says nothing');
});

test('ordinary Chat sends during an uncertain Coding stop without exposing a Coding action', async t => {
  const f = await fixture();
  t.after(() => f.dispose());
  f.chat.setExperience('zeroos');
  await f.chat.refresh();
  const buildState = {...f.build.getSnapshot(), uncertain:{action:'stop',id:'other-coding-task'}};
  t.mock.method(f.build,'getSnapshot',() => buildState);
  t.mock.method(f.build,'canStop',() => true);
  f.navigation.setDraft('What is a counter?');
  const {ConversationWorkspace} = await import('../src/zer0/chat/ConversationWorkspace');
  const html = renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()} build={f.build} buildState={buildState}/>);
  assert.doesNotMatch(html,/ZER0 couldn’t confirm what happened/);
  const dictation = new DictationController(f.navigation);
  const {TaskController} = await import('../src/zer0/state/taskController');
  const task = new TaskController(f.navigation);
  t.after(() => task.dispose());
  const composer = renderToStaticMarkup(<ConversationComposer chat={f.chat} state={f.chat.getSnapshot()}
    navigation={f.navigation} nav={f.navigation.getSnapshot()} build={f.build} input={{current:null}}
    dictation={dictation} dictationState={dictation.getSnapshot()} taskState={task.getSnapshot()} onOpenAccess={()=>{}}/>);
  assert.doesNotMatch(composer,/aria-label="Stop"/);
  assert.match(composer,/aria-label="Send"/);
  assert.equal(f.chat.canSend(),true);
  const start = f.calls.length;
  await f.chat.send();
  assert.ok(f.workspace().conversations.some(c=>c.experience==='zeroos' && c.messages.at(-1)?.role==='assistant'));
  assert.ok(!f.calls.slice(start).some(c=>c.method==='POST' && c.path.startsWith('/coding/')));
  assert.equal(f.build.getSnapshot().uncertain?.id,'other-coding-task');
});

test('Coding keeps its own uncertain action as a Send guard', async t => {
  const f = await fixture();
  t.after(() => f.dispose());
  f.chat.setExperience('zer0');
  await f.chat.refresh();
  f.navigation.setDraft('Continue the edit');
  assert.equal(f.chat.canSend(),true);
  const pending = {...f.build.getSnapshot(), uncertain:{action:'stop',id:'coding-task'}};
  t.mock.method(f.build,'getSnapshot',() => pending);
  assert.equal(f.chat.canSend(),false);
});

test('a late Coding steer response preserves the ordinary Chat draft', async t => {
  const f = await fixture();
  t.after(() => f.dispose());
  f.chat.setExperience('zer0');
  await f.chat.refresh();
  const snapshot = {...f.build.getSnapshot(),task:view('old-coding-task',{active:true})};
  t.mock.method(f.build,'getSnapshot',() => snapshot);
  t.mock.method(f.build,'canStop',() => true);
  let finish!: () => void;
  let entered = false;
  const response = new Promise<void>(r => {finish=r;});
  t.mock.method(f.build,'steer',async () => {entered=true;await response;});
  const dictation = new DictationController(f.navigation);
  f.navigation.setDraft('Change the heading');
  const composer = harness(() => ConversationComposer({chat:f.chat,state:f.chat.getSnapshot(),
    navigation:f.navigation,nav:f.navigation.getSnapshot(),build:f.build,input:{current:null},
    dictation,dictationState:dictation.getSnapshot(),taskState:{readinessLoading:false} as never}));
  try {
    const send = elements(composer.render()).find(e=>e.props['aria-label']==='Send');
    assert.ok(send?.props.onClick);
    send.props.onClick();
    assert.equal(entered,true);
    f.chat.setExperience('zeroos');
    await f.chat.refresh();
    assert.equal(f.chat.getSnapshot().experienceForNew,'zeroos');
    f.navigation.setDraft('My ordinary Chat question');
    finish();
    await settle();
    assert.equal(f.navigation.getSnapshot().draft,'My ordinary Chat question');
  } finally { finish();composer.restore(); }
});
for(const scenario of ['completed','failed','cancelled','interrupted','save_failed','running','missing','wrong-message','another-live','unknown','other-session'] as const){
 test('refresh reconciles an older running list with a later exact reply read: '+scenario,async t=>{
  const f=await fixture();
  f.setMode('deferred');
  f.navigation.setDraft('What does 2 + 3 return?');
  const sending=f.chat.send();
  try{
   await new Promise<void>(resolve=>setImmediate(resolve));
   const turn=f.chat.getSnapshot().turn!;
   const requests=ConversationClient.prototype.requests;
   let observed=false;
   t.mock.method(ConversationClient.prototype,'requests',async function(this:ConversationClient,id?:string){
    const snapshot=await requests.call(this,id);
    if(id&&scenario==='unknown')return {...snapshot,unknown:true};
    if(id&&scenario==='other-session')return {...snapshot,sessionId:'session-2'};
    if(id||observed)return snapshot;
    observed=true;
    const first=snapshot.requests[0]!;
    assert.equal(first.origin.id,turn.requestId);
    assert.equal(first.status,'running');
    // The request settles between the two reads. The POST is still in flight.
    const origin=scenario==='wrong-message'?{...first.origin,userMessageId:'other'}:first.origin;
    const status=scenario==='wrong-message'||scenario==='another-live'||scenario==='unknown'||scenario==='other-session'?'completed':scenario;
    f.setRequests(status==='missing'?[]:[{origin,status}]);
    if(scenario==='another-live')snapshot.requests.push({...first,origin:{...first.origin,id:'other',conversationId:'elsewhere'}});
    return snapshot;
   });
   await f.chat.refresh();
   assert.ok(observed);
   const state=f.chat.getSnapshot();
   if(scenario==='other-session'){
    assert.equal(state.stale,true);
    assert.equal(f.chat.stopTarget(),null);
   }else if(scenario==='another-live'){
    assert.equal(state.active?.origin.id,'other');
    assert.equal(f.chat.stopTarget(),null);
   }else if(['missing','running','wrong-message','unknown'].includes(scenario)){
    assert.equal(f.chat.stopTarget()?.requestId,turn.requestId);
   }else{
    assert.equal(state.active,null);
    assert.equal(f.chat.stopTarget(),null);
   }
   assert.equal(f.calls.filter(c=>c.path==='/conversations/route').length,1);
   assert.ok(!f.calls.some(c=>c.path==='/ai-runtime/cancel'));
  }finally{f.release();await sending;f.dispose();}
 });
}

test('ordinary Chat shows an identical saved refusal once and keeps Copy and distinct text', async t => {
  const f = await fixture();
  t.after(() => f.dispose());
  const {ConversationWorkspace} = await import('../src/zer0/chat/ConversationWorkspace');
  const reason = 'The selected model cannot load safely. Wait a minute and try again.';
  const reply = {
    id:'reply-87', role:'assistant', createdAt:2, content:reason, error:reason,
    capability:'auto', provenanceOrigin:'server-recorded',
  } as const;
  const render = async (message:import('../src/lib/zeroos/types').ChatMessage, experience:'zeroos'|'zer0'='zeroos') => {
    const row = {id:'chat-87', experience, title:'First Chat', createdAt:1, updatedAt:2, messages:[message]};
    f.setWorkspace({...f.workspace(), currentId:row.id, conversations:[row], revision:f.workspace().revision+1});
    await f.chat.setExperience(experience);
    await f.chat.refresh();
    await f.chat.select(row.id);
    const html = renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()}
      build={f.build} buildState={f.build.getSnapshot()}/>);
    const articles = html.match(/<article data-message-id="reply-87"[\s\S]*?<\/article>/g) ?? [];
    assert.equal(articles.length,1);
    return articles[0];
  };
  for(const capability of ['auto','chat'] as const){
    const html = await render({...reply,capability});
    assert.equal(html.split(reason).length-1,1);
    assert.ok(html.includes('<p role="status">'+reason+'</p>'));
    assert.equal(html.match(/aria-label="Copy answer"/g)?.length,1);
  }
  const partial = await render({...reply,content:'Partial text before refusal.'});
  assert.ok(partial.includes('Partial text before refusal.'));
  assert.ok(partial.includes('<p role="status">'+reason+'</p>'));
  const near = await render({...reply,content:reason+' '});
  assert.equal(near.split(reason).length-1,2,'keep distinct source content even if it differs only in whitespace');
  const interrupted = await render({...reply,endedEarly:'stopped'});
  assert.equal(interrupted.split(reason).length-1,2,'keep partial output and the separate error');
  const normal = await render({...reply,error:undefined});
  assert.ok(normal.includes(reason));
  assert.doesNotMatch(normal,/role="status"/);
  const user = await render({...reply,role:'user'});
  assert.ok(user.includes('<p>'+reason+'</p>'));
  const coding = await render({...reply,capability:'coding'},'zer0');
  assert.ok(coding.includes(reason));
});
