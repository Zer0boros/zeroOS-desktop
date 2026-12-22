import assert from 'node:assert/strict';
import test from 'node:test';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';

for(const outcome of ['confirmed','different message','different access','unconfirmed','handed off'] as const)
 test('reopening a stopped Coding request without a task uses only matching evidence: '+outcome,async t=>{
  const React=await import('react'),{renderToStaticMarkup}=await import('react-dom/server');
  const {ConversationWorkspace}=await import('../src/zer0/chat/ConversationWorkspace');
  const f=await conversationFixture();
  let pending:Promise<void>|undefined;
  try{
    f.setMode('deferred');
    f.navigation.setDraft('Edit the heading on the page.');
    pending=f.chat.send();
    for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));
    await f.chat.refresh();
    const {origin}=f.chat.getSnapshot().active!;
    await f.chat.stop();
    if(outcome!=='unconfirmed')f.setRequests([{origin:{...origin,
     access:outcome==='different access'?'advanced':origin.access,
     userMessageId:outcome==='different message'?'other':origin.userMessageId},status:'cancelled',
     ...(outcome==='handed off'?{codingHandoff:{taskId:'task-handoff',submission:'a'.repeat(64)}}:{})}]);
    f.release();await pending;
    // Check this view before selecting the conversation again. Reselection clears notices.
    assert.equal(f.chat.getSnapshot().active,null);
    assert.doesNotMatch(f.chat.getSnapshot().notice??'',/Stop requested|Waiting for canonical settlement/);
    f.setRequests([]);
    const posts=f.calls.filter(c=>c.method==='POST').length;
    await f.chat.select(origin.conversationId);
    await f.chat.refresh();
    const render=()=>renderToStaticMarkup(React.createElement(ConversationWorkspace,{chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot()}));
    assert.doesNotMatch(render(),/No answer yet|Send it again to get an answer/);
    if(outcome==='confirmed'){
      assert.match(render(),/Response stopped\./);
      assert.doesNotMatch(render(),/No reply was saved/);
      const {ConversationClient}=await import('../src/zer0/api/conversationClient');
      const requests=ConversationClient.prototype.requests;
      t.mock.method(ConversationClient.prototype,'requests',async function(this:InstanceType<typeof ConversationClient>,id?:string){
        return {...await requests.call(this,id),sessionId:'session-2'};
      });
      await f.chat.refresh();
      assert.equal(f.chat.getSnapshot().sessionId,'session-2');
      assert.doesNotMatch(render(),/Response stopped\./);
      assert.match(render(),/No reply was saved/);
    }else{
      assert.doesNotMatch(render(),/Response stopped\./);
      assert.match(render(),/No reply was saved/);
    }
    f.workspace().conversations[0].messages.push({id:'another',role:'user',content:'A later turn',createdAt:100});
    await f.chat.refresh();
    assert.doesNotMatch(render(),/Response stopped\./);
    assert.equal(f.calls.filter(c=>c.method==='POST').length,posts);
    assert.equal(f.calls.filter(c=>c.path==='/ai-runtime/cancel').length,1);
  }finally{f.release();await pending;f.dispose();}
 });

test('a late Stop acknowledgement cannot put a finished reply back into waiting',async t=>{
 const {ConversationClient}=await import('../src/zer0/api/conversationClient');
 const f=await conversationFixture();
 let pending:Promise<void>|undefined;
 try{
  f.setMode('deferred');
  f.navigation.setDraft('Edit the heading on the page.');
  pending=f.chat.send();
  for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));
  await f.chat.refresh();
  const {origin}=f.chat.getSnapshot().active!;
  const stop=t.mock.method(ConversationClient.prototype,'stop',async()=>{
   f.setRequests([{origin,status:'cancelled'}]);
   f.release('Generation cancelled.');
   await pending;
   return {cancelled:true};
  });
  await f.chat.stop();
  await f.chat.refresh();
  assert.equal(f.chat.getSnapshot().phase,'idle');
  assert.equal(f.chat.getSnapshot().active,null);
  assert.ok(f.chat.wasReplyStopped(f.workspace().conversations[0]));
  const React=await import('react'),{renderToStaticMarkup}=await import('react-dom/server');
  const {ConversationWorkspace}=await import('../src/zer0/chat/ConversationWorkspace');
  const view=renderToStaticMarkup(React.createElement(ConversationWorkspace,{chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot()}));
  assert.match(view,/Generation cancelled\./);
  assert.doesNotMatch(f.chat.getSnapshot().notice??'',/Stop requested|Waiting for canonical settlement/);
  f.setMode('normal');
  const question='Explain the difference between map and reduce in JavaScript.';
  f.navigation.setDraft(question);
  await f.chat.send();
  await f.chat.refresh();
  const final=renderToStaticMarkup(React.createElement(ConversationWorkspace,{chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot()}));
  assert.match(final,/Canonical final reply/);
  assert.doesNotMatch(final,/Stop requested|Waiting for canonical settlement/);
  assert.equal(f.chat.getSnapshot().active,null);
  const messages=f.workspace().conversations.find(c=>c.id===origin.conversationId)!.messages;
  assert.equal(messages.at(-2)?.content,question);
  assert.equal(messages.at(-2)?.workRef,undefined);
  assert.equal(messages.at(-1)?.content,'Canonical final reply');
  assert.equal(stop.mock.callCount(),1);
 }finally{f.release();await pending;f.dispose();}
});

test('a still-live Stop notice expires when that exact request leaves the live list',async t=>{
 const {ConversationClient}=await import('../src/zer0/api/conversationClient');
 const f=await conversationFixture();
 let pending:Promise<void>|undefined;
 try{
  f.setMode('deferred');
  f.navigation.setDraft('Edit the heading on the page.');
  pending=f.chat.send();
  for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));
  await f.chat.refresh();
  const {origin}=f.chat.getSnapshot().active!;
  const stop=t.mock.method(ConversationClient.prototype,'stop',async()=>({ok:true,cancelled:true}));
  await f.chat.stop();
  assert.match(f.chat.getSnapshot().notice??'',/Stop requested/);
  await f.chat.refresh();
  assert.match(f.chat.getSnapshot().notice??'',/Stop requested/);
  f.setRequests([{origin:{...origin,id:'other-request'},status:'running'}]);
  await f.chat.refresh();
  assert.equal(f.chat.getSnapshot().active?.origin.id,'other-request');
  assert.equal(f.chat.getSnapshot().notice,null);
  assert.equal(stop.mock.callCount(),1);
 }finally{f.release();await pending;f.dispose();}
});

test('Stop lost at Chat to Coding handoff reports exact identity and never sends both cancels',async()=>{
 const f=await conversationFixture();let pending:Promise<void>|undefined;try{
  f.setMode('deferred');f.navigation.setDraft('Build furniture');pending=f.chat.send();
  for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));await f.chat.refresh();
  const turn=f.chat.getSnapshot().turn!;
  const chat=f.workspace().conversations.find(c=>c.id===turn.conversationId)!;
  chat.messages[0].workRef={version:1,taskId:'task-handoff',requestId:turn.requestId,draftId:'draft-handoff',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)};
  f.setHead(conversationView('task-handoff',{active:true,status:'generating',draft:{id:'draft-handoff',revision:1,conversationId:chat.id,access:'user',headId:'task-handoff'}}));
  f.setCancelResult({ok:true,cancelled:false,codingHandoff:{taskId:'task-handoff',submission:'a'.repeat(64)}});
  await f.chat.stop();
  assert.doesNotMatch(f.chat.getSnapshot().notice??'',/Stop requested/);
  assert.match(f.chat.getSnapshot().notice??'',/already started this work\. Chat was not cancelled\. Use this task's Stop control/);
  assert.doesNotMatch(f.chat.getSnapshot().notice??'',/task-handoff/);
  assert.equal(f.build.getSnapshot().task?.id,chat.messages[0].workRef!.taskId);
  assert.equal(f.build.getSnapshot().taskId,'task-handoff');assert.equal(f.build.canStop(),true);
  assert.equal(f.calls.filter(c=>c.path==='/ai-runtime/cancel').length,1);assert.equal(f.calls.filter(c=>c.path==='/coding/tasks/cancel').length,0);
  f.release();await pending;
 }finally{f.release();await pending;f.dispose();}
});

const limits={budgetBytes:1024**3,freeFloorBytes:10*1024**3,maxLocations:256};
const consent={version:2 as const,proposal:{version:2 as const,route:'build' as const,reason:'Explicit build'},status:'needs-area-consent' as const,peRevision:0,defaults:{parentPath:'/synthetic/zeroOS Workspaces',limits}};
async function assertRecoveredFolderRequest(f:Awaited<ReturnType<typeof conversationFixture>>,text:string){
 const React=await import('react'),{renderToStaticMarkup}=await import('react-dom/server');
 const {ConversationWorkspace}=await import('../src/zer0/chat/ConversationWorkspace');
 const state=f.chat.getSnapshot();
 assert.equal(state.phase,'idle');assert.equal(state.managed,null);assert.equal(state.turn,null);
 assert.equal(state.firstWorkingLocation,undefined,'a lost response cannot reconstruct the folder approval deadline');
 assert.equal(f.navigation.getSnapshot().draft,text);
 const chat=state.workspace?.conversations.find(c=>c.id===state.selectedId);
 assert.equal(chat?.messages.at(-1)?.content,text);assert.equal(chat?.messages.at(-1)?.workRef,undefined);
 const page=renderToStaticMarkup(React.createElement(ConversationWorkspace,{chat:f.chat,state,build:f.build,buildState:f.build.getSnapshot()}));
 assert.match(page,/Choose your default folder in Settings, then send the request to continue\./);
 assert.doesNotMatch(page,/Use suggested folder|Choose folder<\/button>/);
 assert.equal(f.calls.filter(c=>c.path==='/coding/working-folder/location'||(c.path==='/coding/managed-area'&&c.method==='POST')).length,0);
}
test('lost first-location response recovers the request by GET without replaying it or offering expired consent',async()=>{
 const f=await conversationFixture();try{
  f.setRouteV2(consent);f.setMode('lost');f.navigation.setDraft('Build furniture');await f.chat.send();
  const posts=f.calls.filter(c=>c.method==='POST').length;
  const routed=f.calls.findIndex(c=>c.path==='/conversations/route');assert.ok(routed>=0);
  assert.ok(f.calls.slice(routed+1).some(c=>c.path==='/ai-runtime/requests'&&c.method==='GET'));
  await f.chat.refresh();await assertRecoveredFolderRequest(f,'Build furniture');
  assert.equal(f.calls.filter(c=>c.path==='/conversations/route').length,1);
  assert.equal(f.calls.filter(c=>c.method==='POST').length,posts);
 }finally{f.dispose();}
});
test('capacity recovery offers only working choices and never replays the refused turn',async()=>{
 const f=await conversationFixture();try{
  const capacity={version:2 as const,proposal:consent.proposal,status:'capacity' as const,areaId:'a',areaRevision:1,limits,canRaise:true,reason:'full',usage:{bytes:1024**3,locations:256,incomplete:['/synthetic/incomplete'],byLocation:[{path:'/synthetic/a',bytes:1024**3}],worktrees:[]}};
  f.setRouteV2(capacity);f.navigation.setDraft('Build furniture');await f.chat.send();assert.equal(f.navigation.getSnapshot().draft,'Build furniture');const count=f.calls.filter(c=>c.path==='/conversations/route').length;
  await f.chat.raiseManagedLimit(2*1024**3);assert.equal(f.calls.filter(c=>c.path==='/conversations/route').length,count);assert.equal(f.calls.at(-1)?.body.op,'set-limits');
  f.navigation.setDraft('Build furniture');await f.chat.send();f.chat.useExternalFolder();await f.chat.approve({projectId:'project-1'});assert.equal(f.chat.getSnapshot().phase,'idle');assert.match(f.chat.getSnapshot().notice??'',/Send a new turn/);assert.equal(f.calls.filter(c=>c.path==='/conversations/route').length,count+1);
 }finally{f.dispose();}
});

test('wrong Coding handoff is refused without either task cancellation',async()=>{
 const f=await conversationFixture();let pending:Promise<void>|undefined;try{f.setMode('deferred');f.navigation.setDraft('Build clock');pending=f.chat.send();for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));await f.chat.refresh();f.setCancelResult({ok:true,cancelled:false,codingHandoff:{taskId:'wrong',submission:'a'.repeat(64)}});await f.chat.stop();assert.match(f.chat.getSnapshot().error??'',/does not match/);assert.doesNotMatch(f.chat.getSnapshot().notice??'',/Stop requested/);assert.equal(f.calls.filter(c=>c.path==='/coding/tasks/cancel').length,0);}finally{f.release();await pending;f.dispose();}
});

test('area controls read without effects, revoke exact revisions once and never replay routing',async()=>{
 const f=await conversationFixture();try{const area={id:'area-fixture',path:'/synthetic/zeroOS Workspaces',dev:1,ino:1,dataRoot:{path:'/synthetic/data',dev:1,ino:2},limits,revision:2,grantedAt:1,revokedAt:null};f.setManagedArea({area,peRevision:3,volume:{freeBytes:100*1024**3,totalBytes:200*1024**3},defaults:{parentPath:area.path,limits}});const before=f.calls.filter(c=>c.method==='POST').length;const state=await f.chat.inspectManagedArea('/synthetic');assert.equal(f.calls.filter(c=>c.method==='POST').length,before);await f.chat.revokeManagedArea(state);const changes=f.calls.filter(c=>c.path==='/coding/managed-area'&&c.method==='POST');assert.equal(changes.length,1);assert.equal(changes[0].body.expectedPeRevision,3);assert.equal(changes[0].body.expectedRevision,2);assert.match(f.chat.getSnapshot().notice??'',/folders stay on disk/);assert.equal(f.calls.filter(c=>c.path==='/conversations/route').length,0);}finally{f.dispose();}
});

test('rendered consent and capacity expose supported choices and truthful backup boundary',async()=>{
 const React=await import('react'),{renderToStaticMarkup}=await import('react-dom/server'),{ManagedConsent,ManagedCapacity}=await import('../src/zer0/chat/ConversationWorkspace');const f=await conversationFixture();try{
 const s={...f.chat.getSnapshot(),managed:consent};const html=renderToStaticMarkup(React.createElement(ManagedConsent,{chat:f.chat,state:s}));assert.match(html,/Check location/);assert.match(html,/Working in /);assert.match(html,/Choose a folder for this chat/);assert.match(html,/Cancel/);assert.match(html,/Backups include checked projects and drafts that can be saved\./);/* A9 (zer0a-gates): light consent wording replaces Allow / Use a folder I pick. */assert.doesNotMatch(html,/Save elsewhere/);
 const capacity={...consent,status:'capacity' as const,canRaise:false,usage:{bytes:1,locations:1,incomplete:[],byLocation:[],worktrees:[]}};const full=renderToStaticMarkup(React.createElement(ManagedCapacity,{chat:f.chat,state:{...s,managed:capacity},build:f.build}));assert.doesNotMatch(full,/Raise limit|Save elsewhere/);assert.match(full,/Choose a folder for this chat/);
 }finally{f.dispose();}
});

test('new turn clears prior capacity before lost-response GET reconciliation',async()=>{
 const f=await conversationFixture();try{
  f.setRouteV2({...consent,status:'capacity',canRaise:false});f.navigation.setDraft('Build clock');await f.chat.send();
  assert.equal(f.chat.getSnapshot().managed?.status,'capacity');
  f.setRouteV2(consent);f.setMode('lost');f.navigation.setDraft('Build a new clock');await f.chat.send();await f.chat.refresh();
  await assertRecoveredFolderRequest(f,'Build a new clock');
  const routes=f.calls.filter(c=>c.path==='/conversations/route');
  assert.equal(routes.length,2);assert.notEqual(routes[0].body.requestId,routes[1].body.requestId);
 }finally{f.dispose();}
});

test('restart displays unanswered canonical turn without replay, and hides label for live or linked work',async()=>{
 const React=await import('react'),{renderToStaticMarkup}=await import('react-dom/server'),{ConversationWorkspace}=await import('../src/zer0/chat/ConversationWorkspace');const f=await conversationFixture();try{f.setRouteV2(consent);f.navigation.setDraft('Build furniture');await f.chat.send();await f.chat.dismissConsent();const id=f.chat.getSnapshot().selectedId!;await f.chat.select(id);await f.chat.refresh();const posts=f.calls.filter(c=>c.method==='POST').length;const render=()=>renderToStaticMarkup(React.createElement(ConversationWorkspace,{chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot()}));assert.match(render(),/No reply was saved for this message/);assert.doesNotMatch(render(),/Response stopped|Send it again/);assert.equal(f.calls.filter(c=>c.method==='POST').length,posts);f.setRequests([{origin:{id:'live',access:'user',conversationId:id,userMessageId:f.workspace().conversations[0].messages[0].id,capability:'chat',mode:'chat'},status:'running'}]);await f.chat.refresh();assert.doesNotMatch(render(),/No reply was saved|Response stopped|No answer yet/);f.setRequests([]);f.workspace().conversations[0].messages[0].workRef={version:1,taskId:'task',draftId:'draft',requestId:'r',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)};await f.chat.refresh();assert.doesNotMatch(render(),/No reply was saved|Response stopped|No answer yet/);}finally{f.dispose();}
});

test('changing all area limits preserves exact observed revision and never routes a request',async()=>{
 const f=await conversationFixture();try{const area={id:'area-fixture',path:'/synthetic/zeroOS Workspaces',dev:1,ino:1,dataRoot:{path:'/synthetic/data',dev:1,ino:2},limits,revision:2,grantedAt:1,revokedAt:null};const observed={area,peRevision:3,volume:{totalBytes:200*1024**3,freeBytes:100*1024**3},defaults:{parentPath:area.path,limits}};await f.chat.setManagedLimits(observed,{...limits,budgetBytes:2*1024**3,maxLocations:512});const call=f.calls.find(c=>c.method==='POST');assert.equal(call?.body.op,'set-limits');assert.equal(call?.body.expectedPeRevision,3);assert.equal(call?.body.expectedRevision,2);assert.deepEqual(call?.body.limits,{...limits,budgetBytes:2*1024**3,maxLocations:512});assert.equal(f.calls.filter(c=>c.path==='/conversations/route').length,0);}finally{f.dispose();}
});


test('seed response loss keeps unresolved reconciliation live and never replays its POST',async()=>{
 const f=await conversationFixture();try{f.navigation.setDraft('Hello');await f.chat.send();await f.chat.saveElsewhere({operationId:'seed-id',source:{taskId:'source',submission:'a'.repeat(64)}},'copy');assert.equal(f.chat.getSnapshot().phase,'uncertain');
 const copyPosts=f.calls.filter(c=>c.path==='/coding/save-elsewhere'&&c.method==='POST'),posts=copyPosts.length;
 assert.equal(posts,1);assert.equal(copyPosts[0].body.version,2);assert.equal(Object.hasOwn(copyPosts[0].body,'destination'),false);await f.chat.reconcileSeed();assert.equal(f.chat.getSnapshot().phase,'uncertain');assert.match(f.chat.getSnapshot().notice??'',/may still be in progress/);assert.doesNotMatch(f.chat.getSnapshot().notice??'',/No task was admitted/);
 f.setSeedOutcome({state:'recorded',newConversationId:f.chat.getSnapshot().selectedId,taskId:'seeded'});await f.chat.reconcileSeed();assert.equal(f.chat.getSnapshot().phase,'idle');assert.match(f.chat.getSnapshot().notice??'',/fresh Review/);assert.equal(f.calls.filter(c=>c.path==='/coding/save-elsewhere'&&c.method==='POST').length,posts);
 }finally{f.dispose();}
});

test('late first-location reconciliation after view detach cannot erase a new canonical turn',async t=>{
 const {ConversationClient}=await import('../src/zer0/api/conversationClient');
 const f=await conversationFixture();let old:Promise<void>|undefined,next:Promise<void>|undefined;
 let release!:()=>void,held=false;const wait=new Promise<void>(resolve=>{release=resolve;});
 const settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));};
 try{
  f.setRouteV2(consent);f.navigation.setDraft('Build furniture');await f.chat.send();
  const first=f.chat.getSnapshot().turn!;
  assert.ok(first);assert.equal(f.chat.getSnapshot().firstWorkingLocation?.turn,first);
  const choice=t.mock.method(ConversationClient.prototype,'chooseWorkingLocation',async()=>({cancelled:false as const,name:'Synthetic'}));
  // Delay only the actual canonical GET after the approved continuation loses its response.
  const routes=()=>f.calls.filter(c=>c.path==='/conversations/route');
  const requests=ConversationClient.prototype.requests;
  t.mock.method(ConversationClient.prototype,'requests',async function(this:InstanceType<typeof ConversationClient>,id?:string){
   const observation=await requests.call(this,id);
   if(!held&&id===first.requestId&&routes().length===2){
    assert.equal(observation.requests.find(row=>row.origin.id===id)?.routeResult?.status,'needs-area-consent');
    held=true;await wait;
   }
   return observation;
  });
  f.setMode('lost');old=f.chat.chooseFirstWorkingLocation('suggested',false);await settle();
  assert.equal(choice.mock.callCount(),1);assert.deepEqual(choice.mock.calls[0].arguments,[{turn:first,source:'suggested',remember:false}]);
  assert.equal(held,true);assert.equal(f.chat.getSnapshot().phase,'uncertain');
  f.chat.detach();f.chat.attach();await f.chat.refresh();f.chat.beginFreshTurn();
  f.setRouteV2(null);f.setMode('deferred');f.navigation.setDraft('Hello new turn');next=f.chat.send();await settle();
  const turn=f.chat.getSnapshot().turn!;assert.ok(turn);assert.notEqual(turn.requestId,first.requestId);
  assert.equal(f.chat.getSnapshot().phase,'routing');release();await old;
  assert.equal(f.chat.getSnapshot().turn?.requestId,turn.requestId);assert.equal(f.chat.getSnapshot().phase,'routing');
  assert.deepEqual(routes().map(c=>c.body.requestId),[first.requestId,first.requestId,turn.requestId]);
  assert.equal(f.chat.getSnapshot().firstWorkingLocation,undefined);assert.equal(f.navigation.getSnapshot().draft,'');
  f.release();await next;
 }finally{release();f.release();await old;await next;f.dispose();}
});
