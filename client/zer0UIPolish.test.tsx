import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createPresentation,presentationReducer,rightColumnWidth,visiblePanels} from '../src/zer0/presentation';
import {RightColumn} from '../src/zer0/context/RightColumn';
import {BuildClient} from '../src/zer0/api/buildClient';
import {BuildController} from '../src/zer0/state/buildController';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {deferred,settle} from './phase2dUiHarness';
import {CodingWebsiteCard} from '../src/zer0/filePanel/CodingFilePanel';
import type {BuildResultView,BuildStepView,BuildRunView} from '../shared/buildObservation';
import {DraftActivity,CodingResultFooter,CodingStarting} from '../src/zer0/chat/ConversationWorkspace';
import {recordedNodeCommand} from '../src/zer0/chat/commandText';

test('one right width survives panel switches and narrow Review keeps its drawer',()=>{
 let state=presentationReducer(createPresentation(1440),{type:'resize-right',width:740});
 assert.equal(visiblePanels(state).context,false);
 state=presentationReducer(state,{type:'toggle-context'});
 assert.equal(state.rightWidth,740);
 assert.equal(visiblePanels(state).context,true);
 const narrow=presentationReducer(state,{type:'resize',width:1080});
 const overlay=presentationReducer(narrow,{type:'toggle-context'});
 assert.equal(overlay.overlay,'context');
 assert.equal(overlay.rightWidth,740);
 const closed=presentationReducer(overlay,{type:'close-context'});
 assert.equal(visiblePanels(closed).context,false);
 assert.equal(visiblePanels(presentationReducer(closed,{type:'resize',width:1440})).context,false);
 assert.equal(closed.rightWidth,740);
 assert.equal(rightColumnWidth(740,440),440);
 assert.equal(rightColumnWidth(10,440),260);
 assert.equal(rightColumnWidth(1600,1600),1100);
 for(const kind of ['review','files'] as const){
  const markup=renderToStaticMarkup(<RightColumn kind={kind} width={740} onWidth={()=>{}}><aside>{kind}</aside></RightColumn>);
  assert.equal((markup.match(/role="separator"/g)??[]).length,1);
  assert.match(markup,/aria-label="Resize right panel"/);
  assert.match(markup,new RegExp('<aside>'+kind+'</aside>'));
 }
});


const chatA={conversationId:'chat-a',draftId:'draft-a',access:'user'};
const chatB={conversationId:'chat-b',draftId:'draft-b',access:'user'};
const taskA=conversationView('task-a',{draft:{conversationId:'chat-a',id:'draft-a',access:'user',revision:1,headId:'task-a'}});
const taskA2=conversationView('task-a2',{draft:{conversationId:'chat-a',id:'draft-a2',access:'user',revision:1,headId:'task-a2'}});
const earlier=conversationView('earlier',{draft:{conversationId:'chat-a',id:'earlier-draft',access:'user',revision:1,headId:'earlier'}});
const taskB=conversationView('task-b',{draft:{conversationId:'chat-b',id:'draft-b',access:'user',revision:1,headId:'task-b'}});
const step:BuildStepView={n:1,action:'WRITE',path:'app/index.html',outcome:'confirmed',summary:'Wrote page'};
const result:BuildResultView={version:1,taskId:taskA.id,revision:'result-a',candidateDigest:'binding',state:'draft',
 directory:'/synthetic/a',files:[{path:'app/index.html',change:'created'}]};

async function visitFixture(){
 const f=await conversationFixture();
 const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));
 let earlierGate:Promise<void>|null=null,earlierRefused=false;
 let a=taskA,aRevision='a1',refuseResult=false,refuseTask=false,gate:Promise<void>|null=null,resultGate:Promise<void>|null=null;
 const revisions:(string|null)[]=[];
 const fetcher:typeof fetch=async(input,init)=>{
  const url=new URL(String(input)),id=url.searchParams.get('id'),revision=url.searchParams.get('revision');
  if(url.pathname==='/coding/build/task'&&id===a.id){
   revisions.push(revision);
   const refused=refuseTask;await gate;
   if(refused)return new Response(JSON.stringify({ok:false,error:'Project approval unavailable.'}),{status:403});
   const unchanged=revision===aRevision;
   return envelope({version:1,id,revision:aRevision,unchanged,reset:!unchanged,elapsedMs:10,task:unchanged?undefined:a,
    steps:unchanged?[]:[step],runs:[],nextCursor:null});
  }
  if(url.pathname==='/coding/build/task'&&id===earlier.id){
   const refused=earlierRefused;
   await earlierGate;
   if(refused)return new Response(JSON.stringify({ok:false,error:'Earlier source unavailable'}),{status:409});
   return envelope({version:1,id,revision:'earlier-r1',unchanged:false,reset:true,task:earlier,steps:[],runs:[],nextCursor:null});
  }
  if(url.pathname==='/coding/build/task'&&(id===taskB.id||id===taskA2.id))return envelope({version:1,id,revision:id+'-r1',unchanged:false,reset:true,task:id===taskB.id?taskB:taskA2,steps:[],runs:[],nextCursor:null});
  if(url.pathname==='/coding/build/result'){await resultGate;return refuseResult?new Response(JSON.stringify({ok:false,error:'Source unavailable.'}),{status:409}):envelope(result);}
  if(url.pathname==='/coding/build/candidate')return envelope({id:a.id,revision:'diff-a',text:'verified diff A',nextCursor:null,totalChars:15,reset:true});
  return f.fetcher(input,init);
 };
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
 return {build,revisions,f,earlier(value:boolean,pending:Promise<void>|null=null){earlierRefused=value;earlierGate=pending;},hold(value:Promise<void>|null){gate=value;},holdResult(value:Promise<void>|null){resultGate=value;},refuseResult(value:boolean){refuseResult=value;},refuseTask(value:boolean){refuseTask=value;},
  updateTask(patch:Partial<typeof a>,revision:string){a={...a,...patch};aRevision=revision;},dispose(){build.dispose();f.dispose();}};
}

test('revisiting restores only the same checked chat build and revalidates the retained source',async()=>{
 const f=await visitFixture();
 try{
  await f.build.selectTask(taskA.id,chatA);
  await f.build.loadDiff();await f.build.loadResult();
  const first=f.build.getSnapshot();
  assert.equal(first.diff,'verified diff A');
  await f.build.selectTask(taskB.id,chatB);
  assert.equal(f.build.getSnapshot().diff,'');
  const gate=deferred<void>();
  f.hold(gate.promise);
  const reopening=f.build.selectTask(taskA.id,chatA);
  assert.equal(f.build.getSnapshot().result,null,'no retained source before admission');
  const source=deferred<void>();f.holdResult(source.promise);
  gate.resolve(undefined);await reopening;f.hold(null);
  assert.equal(f.revisions.at(-1),'a1');
  assert.equal(f.build.getSnapshot().steps,first.steps,'task evidence returns while the source is rechecked');
  assert.equal(f.build.getSnapshot().diff,'');
  assert.equal(f.build.getSnapshot().resultLoading,true);
  source.resolve(undefined);f.holdResult(null);await settle();
  assert.equal(f.build.getSnapshot().diff,first.diff);
  assert.deepEqual(f.build.getSnapshot().result,result);
  await f.build.selectTask(taskB.id,chatB);
  f.refuseResult(true);await f.build.selectTask(taskA.id,chatA);await settle();
  assert.equal(f.build.getSnapshot().steps,first.steps);
  assert.equal(f.build.getSnapshot().diff,'');
  assert.equal(f.build.getSnapshot().result,null);
  assert.match(f.build.getSnapshot().resultError??'',/Source unavailable/);
  await f.build.selectTask(taskB.id,chatB);
  f.refuseTask(true);await f.build.selectTask(taskA.id,chatA);
  assert.equal(f.build.getSnapshot().task,null);
  assert.equal(f.build.getSnapshot().diff,'');
 }finally{f.dispose();}
});

test('historical cards publish before source verification and drop a receipt after leaving the chat',async()=>{
 const f=await visitFixture(),second={...chatA,draftId:'draft-a2'};
 try{
  await f.build.selectTask(taskA.id,chatA);
  await f.build.loadResult();
  await f.build.selectTask(taskA2.id,second);
  const gate=deferred<void>();f.holdResult(gate.promise);
  await f.build.loadHistory([taskA.id]);
  const historic=f.build.getSnapshot().history?.[taskA.id];
  assert.equal(historic?.task?.id,taskA.id);
  assert.equal(historic?.result,null);
  assert.equal(historic?.resultLoading,true);
  gate.resolve(undefined);f.holdResult(null);await settle();
  assert.deepEqual(f.build.getSnapshot().history?.[taskA.id]?.result,result);
  f.build.clearSelection();
  await f.build.selectTask(taskA2.id,second);
  const later=deferred<void>();f.holdResult(later.promise);
  await f.build.loadHistory([taskA.id]);
  assert.equal(f.build.getSnapshot().history?.[taskA.id]?.resultLoading,true);
  await f.build.selectTask(taskB.id,chatB);
  later.resolve(undefined);await settle();
  assert.equal(f.build.getSnapshot().history?.[taskA.id],undefined);
 }finally{f.dispose();}
});

test('a slower history refresh cannot erase a source receipt that completed while it was reading',async()=>{
 const f=await visitFixture(),second={...chatA,draftId:'draft-a2'};
 try{
  await f.build.selectTask(taskA.id,chatA);
  await f.build.loadResult();
  await f.build.selectTask(taskA2.id,second);
  const source=deferred<void>();f.holdResult(source.promise);
  f.earlier(true);
  await f.build.loadHistory([taskA.id,earlier.id]);
  assert.equal(f.build.getSnapshot().history?.[taskA.id]?.resultLoading,true);
  assert.equal(f.build.getSnapshot().history?.[earlier.id]?.task,null);
  const later=deferred<void>();
  f.earlier(false,later.promise);
  const refresh=f.build.loadHistory([taskA.id,earlier.id]);
  source.resolve(undefined);f.holdResult(null);await settle();
  assert.deepEqual(f.build.getSnapshot().history?.[taskA.id]?.result,result);
  later.resolve(undefined);await refresh;
  assert.deepEqual(f.build.getSnapshot().history?.[taskA.id]?.result,result);
  assert.equal(f.build.getSnapshot().history?.[taskA.id]?.resultLoading,false);
  assert.equal(f.build.getSnapshot().history?.[earlier.id]?.task?.id,earlier.id);
 }finally{f.dispose();}
});

test('the observed off-screen Build badge stays associated and clears through settlement',async()=>{
 const f=await visitFixture();
 try{
  f.updateTask({active:true,status:'generating'},'running');
  await f.build.selectTask(taskA.id,chatA);
  assert.deepEqual(f.build.getSnapshot().activeConversationIds,['chat-a']);
  await f.build.selectTask(taskB.id,chatB);
  assert.deepEqual(f.build.getSnapshot().activeConversationIds,['chat-a']);
  const earlierActive=deferred<void>();f.hold(earlierActive.promise);
  const oldActive=f.build.refreshActivity();f.hold(null);
  f.refuseTask(true);await f.build.refreshActivity();
  earlierActive.resolve(undefined);await oldActive;
  assert.deepEqual(f.build.getSnapshot().activeConversationIds,[]);
  assert.equal(f.build.getSnapshot().otherTaskActive,true,'a failed observation cannot release occupancy');
  const earlierRefusal=deferred<void>();f.hold(earlierRefusal.promise);
  const oldRefusal=f.build.refreshActivity();f.hold(null);
  f.refuseTask(false);await f.build.refreshActivity();
  earlierRefusal.resolve(undefined);await oldRefusal;
  assert.deepEqual(f.build.getSnapshot().activeConversationIds,['chat-a']);
  const offscreen=deferred<void>();f.hold(offscreen.promise);
  const beforeSelection=f.build.refreshActivity();f.hold(null);
  f.refuseTask(true);await f.build.selectTask(taskA.id,chatA);
  await f.build.selectTask(taskB.id,chatB);
  offscreen.resolve(undefined);await beforeSelection;
  assert.deepEqual(f.build.getSnapshot().activeConversationIds,[],'selected failure supersedes an earlier off-screen success');
  f.refuseTask(false);
  f.updateTask({active:false,status:'review_ready'},'done');await f.build.refreshActivity();
  assert.deepEqual(f.build.getSnapshot().activeConversationIds,[]);
  assert.equal(f.build.getSnapshot().otherTaskActive,false);
 }finally{f.dispose();}
});


test('finished work collapses and settled commands expose separate, bounded clipboard controls',async()=>{
 const f=await visitFixture();
 try{
  await f.build.selectTask(taskA.id,chatA);
  const run:BuildRunView={id:'run',argv:['--test','app/with space.test.js'],state:'settled',
   result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:76,stdout:'stdout receipt',stderr:'stderr receipt'}};
  const state={...f.build.getSnapshot(),task:{...taskA,stepCount:1,runCount:1},steps:[{...step,action:'RUN'}],runs:[run]};
  const output=renderToStaticMarkup(<DraftActivity build={f.build} state={state}/>);
  assert.match(output,/<details class="zer0-completed-activity"><summary>Activity<\/summary>[\s\S]*<p class="zer0-worked-for">Worked for/);
  assert.match(output,/aria-label="Copy command record"/);
  assert.match(output,/aria-label="Copy output"/);
  assert.match(output,/aria-label="Command output">stdout receipt\nstderr receipt/);
  assert.equal(recordedNodeCommand(run.argv),"node --test 'app/with space.test.js'");
  assert.equal(recordedNodeCommand(['tsc','--noEmit']), 'tsc --noEmit');
  assert.equal(recordedNodeCommand(["a'b"]),"node 'a'\"'\"'b'");
 }finally{f.dispose();}
});


test('the Website result offers the verified source copy and keeps the absolute path private',async()=>{
 const f=await visitFixture();
 try{
  await f.build.selectTask(taskA.id,chatA);
  const website={path:'app/index.html',title:'Counter'};
  const panel={canOpen:()=>true,open:()=>true};
  const state={...f.build.getSnapshot(),result:{...result,website,directory:'/synthetic/private-owner/Counter'}};
  const markup=renderToStaticMarkup(<><CodingWebsiteCard state={state} panel={panel} build={f.build}/><CodingResultFooter state={state} summary="Counter built."/></>);
  assert.match(markup,/View the standalone HTML file/);
  assert.match(markup,/<summary>Open<\/summary>/);
  assert.match(markup,/<summary>Open<\/summary>[\s\S]*?>Open in browser<\/button>[\s\S]*?>Code<\/button>[\s\S]*?Open a copy in TextEdit[\s\S]*?<\/details>/);
  const card=markup.match(/class="zer0-website-card"[\s\S]*?<\/section>/)![0];
  assert.equal((card.match(/<summary>Open<\/summary>/g)??[]).length,1);
  assert.doesNotMatch(card.split('</details>')[1],/Open a copy in TextEdit/);
  assert.match(markup,/aria-label="Copy result"/);
  assert.match(markup,/<time /);
  assert.doesNotMatch(markup,/private-owner|Open source command|com\.apple\.TextEdit/);
 }finally{f.dispose();}
});


test('the centred starting indicator is tied to an actual Coding admission',async()=>{
 const f=await conversationFixture();
 try{
  assert.equal(f.chat.getSnapshot().startingCoding,undefined);
  f.navigation.setDraft('Build a local counter');
  f.holdRead();
  const sending=f.chat.send();
  assert.equal(f.chat.getSnapshot().startingCoding,'chat');
  assert.match(renderToStaticMarkup(<CodingStarting kind="chat" empty/>),/role="status" data-empty="true"[\s\S]*Starting chat/);
  assert.match(renderToStaticMarkup(<CodingStarting kind="turn"/>),/Starting turn/);
  f.releaseRead(f.workspace());
  await sending;
  assert.equal(f.chat.getSnapshot().startingCoding,undefined);
 }finally{f.dispose();}
});

test('cold chat history shows its verified earlier result without crossing to another chat',async()=>{
 const f=await visitFixture(),second={...chatA,draftId:'draft-a2'};
 try{
  await f.build.selectTask(taskA2.id,second);
  const source=deferred<void>();f.holdResult(source.promise);
  await f.build.loadHistory([taskA.id],new Map([[taskA.id,chatA]]));
  const snapshot=f.build.getSnapshot().history?.[taskA.id];
  assert.equal(snapshot?.task?.id,taskA.id);
  assert.deepEqual(snapshot?.steps,[step]);
  assert.equal(snapshot?.resultLoading,true,'recorded steps are visible before verified result metadata');
  source.resolve(undefined);f.holdResult(null);await settle();
  assert.deepEqual(f.build.getSnapshot().history?.[taskA.id]?.result,result);
  await f.build.loadHistory([taskA.id],new Map([[taskA.id,chatB]]));
  assert.equal(f.build.getSnapshot().history?.[taskA.id]?.task,null,'a different canonical association is refused');
  assert.equal(f.build.getSnapshot().history?.[taskA.id]?.result,null);
 }finally{f.dispose();}
});
