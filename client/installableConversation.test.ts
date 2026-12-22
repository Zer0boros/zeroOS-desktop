import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {ConversationController} from '../src/zer0/state/conversationController';
import {ConversationWorkspace} from '../src/zer0/chat/ConversationWorkspace';
import {settle} from './phase2dUiHarness';
const limits={budgetBytes:1024**3,freeFloorBytes:10*1024**3,maxLocations:256};
const consent={version:2 as const,proposal:{version:2 as const,route:'build' as const,reason:'Explicit build'},status:'needs-area-consent' as const,peRevision:0,defaults:{parentPath:'/synthetic/zeroOS Workspaces',limits}};
const render=(f:Awaited<ReturnType<typeof conversationFixture>>,chat=f.chat)=>renderToStaticMarkup(React.createElement(ConversationWorkspace,{chat,state:chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot()}));

for(const action of ['build','cancel'] as const)test('bound-chat artifact choice accepts one explicit '+action+' action',async t=>{
 const f=await conversationFixture();t.after(f.dispose);
 f.setRouteV2({version:2,proposal:{version:2,route:'build',reason:'Artifact'},status:'needs-build-confirmation'});
 f.navigation.setDraft('hello world html page');await f.chat.send();
 assert.equal(f.chat.getSnapshot().phase,'consent');
 assert.match(render(f),/Build this in the working folder\?/);
 assert.match(render(f),/>Build this<\/button>/);
 assert.match(render(f),/>Cancel<\/button>/);
 const routes=()=>f.calls.filter(call=>call.path==='/conversations/route');
 assert.equal(routes().length,1);
 assert.equal(routes()[0].body.confirmBuild,undefined);
 if(action==='build'){
  f.setRouteV2({version:2,proposal:{version:2,route:'build',reason:'Artifact'},status:'admitted'});
  await Promise.all([f.chat.confirmBuild(),f.chat.confirmBuild()]);
  assert.deepEqual(routes()[1].body,{...routes()[0].body,confirmBuild:true});
  assert.equal(routes().length,2);
 }else{
  await Promise.all([f.chat.dismissConsent(),f.chat.confirmBuild()]);
  assert.equal(routes().length,1);
  assert.equal(f.calls.filter(call=>call.path==='/ai-runtime/cancel').length,1);
  assert.equal(f.navigation.getSnapshot().draft,'hello world html page');
 }
 assert.equal(f.chat.getSnapshot().phase,'idle');
 assert.doesNotMatch(render(f),/>Build this<\/button>/);
});

const firstFilePrompt='Build a Hello World HTML page';
async function firstFileChoice(t:import('node:test').TestContext,reply:(body:Record<string,unknown>)=>Promise<Response>|Response){
 const f=await conversationFixture();t.after(f.dispose);f.setRouteV2(consent);
 const choices:Record<string,unknown>[]=[];
 const fetcher:typeof fetch=async(input,init)=>{
  if(new URL(String(input)).pathname!=='/coding/working-folder/location'||init?.method!=='POST')return f.fetcher(input,init);
  const body:unknown=JSON.parse(String(init.body));
  assert.ok(body!==null&&typeof body==='object'&&!Array.isArray(body)&&'source' in body&&'remember' in body);
  assert.ok((body.source==='suggested'||body.source==='pick')&&typeof body.remember==='boolean');
  const choice={...body};choices.push(choice);return reply(choice);
 };
 const chat=new ConversationController(f.navigation,f.build,new ConversationClient(fetcher));t.after(()=>chat.dispose());
 await chat.refresh();f.navigation.setDraft(firstFilePrompt);await chat.send();
 const turn=chat.getSnapshot().turn!;assert.equal(chat.getSnapshot().firstWorkingLocation?.turn,turn);
 return {f,chat,turn,choices,routes:()=>f.calls.filter(call=>call.path==='/conversations/route')};
}
const refused=(status:number,code?:string)=>new Response(JSON.stringify({ok:false,error:{message:'Synthetic refusal',code}}),{status});

test('pending first-file location stays visible with its existing choices disabled and sends only once',async t=>{
 let release!:(value:Response)=>void;
 const {f,chat,choices,routes}=await firstFileChoice(t,()=>new Promise<Response>(resolve=>{release=resolve;}));
 const attempt=chat.chooseFirstWorkingLocation('suggested',false);
 try{
  await settle();assert.equal(chat.getSnapshot().phase,'saving');
  const html=render(f,chat);assert.match(html,/<button[^>]*disabled[^>]*>Use suggested folder/);assert.match(html,/<button[^>]*disabled[^>]*>Choose folder/);
  assert.match(html,/<input[^>]*type="checkbox"[^>]*disabled/);
  await chat.chooseFirstWorkingLocation('pick',true);assert.equal(choices.length,1);assert.equal(routes().length,1);
 }finally{release(new Response(JSON.stringify({ok:true,data:{cancelled:true}})));await attempt;}
 assert.equal(chat.getSnapshot().phase,'idle');assert.equal(f.navigation.getSnapshot().draft,firstFilePrompt);
});

test('empty search reports no matches without inventing a conversation',async t=>{
 const f=await conversationFixture();t.after(f.dispose);
 const html=renderToStaticMarkup(React.createElement(ConversationWorkspace,{chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot(),screen:'search',query:'absent'}));
 assert.match(html,/No matching chats/);
});

test('History ignores a retained Search query while keeping experience and archive boundaries',async t=>{
 const f=await unanswered();t.after(f.dispose);
 const workspace=structuredClone(f.workspace());
 workspace.conversations.push({...workspace.conversations[0],id:'other-mode',experience:'zeroos',title:'Other mode'});
 workspace.conversations.push({...workspace.conversations[0],id:'archived',state:'archived',title:'Archived chat'});
 f.setWorkspace(workspace);await f.chat.refresh();
 const view=(screen:string)=>renderToStaticMarkup(React.createElement(ConversationWorkspace,{chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot(),screen,query:'absent'}));
 assert.match(view('search'),/No matching chats/);
 const history=view('history');
 assert.match(history,/>A<\/button>/);assert.match(history,/>B<\/button>/);
 assert.doesNotMatch(history,/No saved chats|Other mode|Archived chat/);
 assert.match(view('search'),/No matching chats/);
});

test('an occupied first-file location keeps the saved request and offers another existing choice only on click',async t=>{
 const {f,chat,turn,choices,routes}=await firstFileChoice(t,body=>body.source==='suggested'
  ?refused(409,'ZEROOS-MANAGED-AREA-COLLISION'):new Response(JSON.stringify({ok:true,data:{cancelled:false,name:'New location'}})));
 await chat.chooseFirstWorkingLocation('suggested',false);
 assert.match(render(f,chat),/already contains files/);assert.match(render(f,chat),/>Choose folder…<\/button>/);
 assert.equal(chat.getSnapshot().firstWorkingLocation?.turn,turn);
 await chat.refresh();await chat.refresh();assert.equal(choices.length,1);assert.equal(routes().length,1);
 f.setRouteV2({...consent,status:'admitted'});
 await chat.chooseFirstWorkingLocation('pick',false);
 assert.deepEqual(choices.map(v=>v.source),['suggested','pick']);assert.deepEqual(routes().map(r=>r.body),[turn,turn]);
 assert.equal(f.workspace().conversations[0].messages.length,1);
});

test('untyped 409, server errors and lost first-file replies preserve the request and never automatically replay it',async t=>{
 for(const status of [409,500,0]){
  const {f,chat,choices,routes}=await firstFileChoice(t,()=>{if(!status)throw Error('Response lost');return refused(status);});
  await chat.chooseFirstWorkingLocation('suggested',false);assert.equal(chat.getSnapshot().phase,'idle');
  assert.equal(chat.getSnapshot().firstWorkingLocation,undefined);assert.match(render(f,chat),/confirm the working folder/);
  assert.equal(f.navigation.getSnapshot().draft,firstFilePrompt);
  await chat.refresh();await chat.refresh();await chat.chooseFirstWorkingLocation('suggested',false);
  assert.equal(choices.length,1);assert.equal(routes().length,1);assert.equal(f.workspace().conversations[0].messages.length,1);
 }
});

async function unanswered(){const f=await conversationFixture();f.setWorkspace({schemaVersion:5,access:'user',revision:1,currentId:'a',savedAt:1,conversations:[{id:'a',experience:'zer0',title:'A',createdAt:1,updatedAt:1,messages:[{id:'m',role:'user',content:'Build hello',createdAt:1}]},{id:'b',experience:'zer0',title:'B',createdAt:1,updatedAt:1,messages:[]}]});await f.chat.refresh();await f.chat.select('a');f.navigation.setDraft('New question');return f;}

test('slow overlapping background reads retain unanswered status and valid Send, but not stale authority',async t=>{
 const f=await unanswered();t.after(f.dispose);const snapshot=structuredClone(f.workspace());f.holdRead();const first=f.chat.refresh();await settle();const second=f.chat.refresh();
 assert.equal(f.chat.getSnapshot().loading,false);assert.equal(f.chat.canSend(),true);assert.match(render(f),/No reply was saved for this message/);assert.doesNotMatch(render(f),/Response stopped|Send it again/);
 const count=f.calls.filter(c=>c.path==='/conversations').length;await settle();assert.equal(f.calls.filter(c=>c.path==='/conversations').length,count);
 f.navigation.pauseContent('Revoked');assert.equal(f.chat.canSend(),false);f.releaseRead(snapshot);await Promise.all([first,second]);
});

test('Send during a slow refresh is once-only and late read cannot overwrite saved conversation',async t=>{
 const f=await unanswered();t.after(f.dispose);const old=structuredClone(f.workspace());f.holdRead();const reading=f.chat.refresh();await settle();const sending=f.chat.send();const duplicate=f.chat.send();await settle();f.releaseRead(old);await Promise.all([reading,sending,duplicate]);
 assert.equal(f.calls.filter(c=>c.path==='/conversations/route').length,1);assert.equal(f.workspace().conversations[0].messages.filter(m=>m.role==='user').length,2);assert.equal(f.chat.getSnapshot().workspace?.revision,f.workspace().revision);
 assert.equal(f.chat.getSnapshot().loading,false);
});

test('conversation switch supersedes pending read without reverting selection or draft',async t=>{
 const f=await unanswered();t.after(f.dispose);const old=structuredClone(f.workspace());f.holdRead();const reading=f.chat.refresh();await settle();await f.chat.select('b');f.navigation.setDraft('B draft');f.releaseRead(old);await reading;
 assert.equal(f.chat.getSnapshot().selectedId,'b');assert.equal(f.navigation.getSnapshot().draft,'B draft');assert.equal(f.chat.getSnapshot().loading,false);
});

test('failed refresh retains displayed history but marks it stale and blocks execution',async t=>{
 const f=await unanswered();t.after(f.dispose);let fail=false;const fetcher:typeof fetch=async(input,init)=>{if(fail&&new URL(String(input)).pathname==='/conversations')throw Error('Read lost');return f.fetcher(input,init);};
 const chat=new ConversationController(f.navigation,f.build,new ConversationClient(fetcher));t.after(()=>chat.dispose());await chat.refresh();await chat.select('a');fail=true;await chat.refresh();assert.equal(chat.getSnapshot().stale,true);assert.equal(chat.canSend(),false);assert.match(render(f,chat),/Build hello/);assert.match(render(f,chat),/Read lost/);
});


test('initial load stays loading; attached revocation supersedes pending reads and OFF denies Send',async t=>{
 const f=await conversationFixture();t.after(f.dispose);
 const chat=new ConversationController(f.navigation,f.build,f.client);t.after(()=>chat.dispose());
 f.holdRead();chat.attach();await settle();assert.equal(chat.getSnapshot().loading,true);
 f.releaseRead(structuredClone(f.workspace()));await chat.refresh();assert.equal(chat.getSnapshot().loading,false);
 f.navigation.setDraft('Only when ready');assert.equal(chat.canSend(),true);
 const observation=f.navigation.getSnapshot().connection.observation!;
 observation.acceptingAIRequests=false;
 assert.equal(chat.canSend(),true,'Coding works when Chat is unloaded');
 observation.serviceAdmissionOpen=false;
 assert.equal(chat.canSend(),false,'Coding stops when zeroOS closes service admission');
 observation.serviceAdmissionOpen=true;observation.acceptingAIRequests=true;
 const before=structuredClone(chat.getSnapshot().workspace);f.holdRead();const reading=chat.refresh();await settle();
 f.navigation.pauseContent('Signed out');const stale=structuredClone(f.workspace());stale.revision+=100;
 f.releaseRead(stale);await reading;assert.deepEqual(chat.getSnapshot().workspace,before);assert.equal(chat.getSnapshot().stale,true);assert.equal(chat.canSend(),false);
});


async function unsavedFixture(){
 const f=await conversationFixture();f.setMode('lost');f.navigation.setDraft('Retain this synthetic reply');await f.chat.send();const turn=f.chat.getSnapshot().turn!;
 f.setRequests([{origin:{id:turn.requestId,access:'user',conversationId:turn.conversationId,userMessageId:turn.userMessageId,capability:'chat',mode:'chat'},status:'save_failed',assistant:{id:'only-reply',role:'assistant',content:'Only retained reply',createdAt:1}}]);await f.chat.refresh();return {f,turn};
}
test('selected chat deletion refuses before POST while an unsaved reply is retained',async t=>{
 const {f,turn}=await unsavedFixture();t.after(f.dispose);const before=structuredClone(f.workspace()),posts=f.calls.filter(c=>c.method==='POST').length;
 await assert.rejects(f.chat.transition(turn.conversationId,'deleted',null),/unsaved reply/i);
 assert.equal(f.calls.filter(c=>c.method==='POST').length,posts);assert.deepEqual(f.workspace(),before);assert.equal(f.chat.getSnapshot().unsavedReply,'Only retained reply');assert.equal(f.chat.getSnapshot().selectedId,turn.conversationId);
 f.chat.dismissUnsavedReply();await f.chat.transition(turn.conversationId,'deleted',null);assert.equal(f.chat.getSnapshot().selectedId,'');
});


test('a reply arriving during selected-chat Delete remains visible and copyable', async t => {
 const f=await conversationFixture();t.after(f.dispose);f.setMode('lost');
 let entered!:()=>void,release!:()=>void;const reached=new Promise<void>(r=>{entered=r;}),held=new Promise<void>(r=>{release=r;});
 const fetcher:typeof fetch=async(input,init)=>{if(new URL(String(input)).pathname==='/conversations/delete'){entered();await held;}return f.fetcher(input,init);};
 const chat=new ConversationController(f.navigation,f.build,new ConversationClient(fetcher));t.after(()=>chat.dispose());
 await chat.refresh();f.navigation.setDraft('Synthetic reply');await chat.send();const turn=chat.getSnapshot().turn!;
 const origin={id:turn.requestId,access:'user' as const,conversationId:turn.conversationId,userMessageId:turn.userMessageId,capability:'chat' as const,mode:'chat' as const};
 assert.equal(chat.getSnapshot().unsavedReply,null);
 const deletion=chat.transition(turn.conversationId,'deleted',null);await reached;
 try {
  f.setRequests([{origin,status:'save_failed',assistant:{id:'only-reply',role:'assistant',content:'Retain late synthetic reply',createdAt:1}}]);
  await chat.refresh();assert.equal(chat.getSnapshot().unsavedReply,'Retain late synthetic reply');
 } finally {release();await deletion;}
 assert.equal(chat.getSnapshot().selectedId,turn.conversationId);
 assert.equal(chat.getSnapshot().unsavedReply,'Retain late synthetic reply');
 assert.match(render(f,chat),/Retain late synthetic reply/);assert.match(render(f,chat),/Copy/);
 assert.equal(f.calls.filter(c=>c.path==='/conversations/delete').length,1);
 assert.equal(chat.canSend(),false);assert.equal(chat.canNavigate(),false);
});

test('zeroOS and Legacy image replies explain ZER0 text-only behavior without loading images',async t=>{
 const network=t.mock.method(globalThis,'fetch',async()=>{throw Error('This presentation must not request image content or metadata');});
 for(const experience of ['zeroos',undefined,'zer0'] as const){
  const f=await conversationFixture();t.after(f.dispose);
  f.setWorkspace({schemaVersion:5,access:'user',revision:1,currentId:'synthetic-images',savedAt:1,conversations:[{
   id:'synthetic-images',...(experience?{experience}:{}),title:'Synthetic saved reply',createdAt:1,updatedAt:2,messages:[
    {id:'normal',role:'assistant',content:'A normal prompt explanation.',createdAt:1},
    {id:'managed',role:'assistant',content:'The saved managed image is ready.',assetId:'asset_img_synthetic1',createdAt:2},
    {id:'inline',role:'assistant',content:'The saved inline image is ready.',imageUrl:'data:image/png;base64,c3ludGhldGlj',createdAt:3},
    {id:'user',role:'user',content:'A user prompt.',imageUrl:'https://synthetic.invalid/must-not-load.png',createdAt:4},
   ],
  }]});
  if(experience!=='zer0')await f.chat.setExperience('zeroos');else await f.chat.refresh();
  await f.chat.select('synthetic-images');
  const before=f.calls.length,html=render(f);
  assert.equal((html.match(/ZER0 does not load images\./g)??[]).length,experience==='zer0'?0:2);
  assert.match(html,/A normal prompt explanation/);assert.match(html,/The saved managed image is ready/);assert.match(html,/The saved inline image is ready/);assert.match(html,/A user prompt/);
  assert.doesNotMatch(html,/<img|Open generated image|Download image|asset_img_synthetic1|data:image|synthetic\.invalid/);
  assert.equal(f.calls.length,before,'rendering does not request metadata through the client');
 }
 assert.equal(network.mock.callCount(),0,'no image content or metadata fetch occurs');
});
