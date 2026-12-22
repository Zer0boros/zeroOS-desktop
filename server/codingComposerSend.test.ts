/** Real Coding composer, controllers, routes and workspace. No network or model process.
 * Synthetic bootstrap, account, supervisor, classifier and model from the Build fixture. */
import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import {EventEmitter} from 'node:events';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {RouteContext} from './routes/types.js';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {ConversationController} from '../src/zer0/state/conversationController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {BuildController} from '../src/zer0/state/buildController';
import {ProductClient} from '../src/zer0/api/productClient';
import {NavigationController} from '../src/zer0/state/presentation';
import {availabilityV2Fixture,disabledIdentityPresentation} from '../client/runtimeAvailability.fixture';
import {elements, harness as renderHarness} from '../client/phase2dUiHarness';
import {ConversationComposer,ConversationWorkspace} from '../src/zer0/chat/ConversationWorkspace';
import {DictationController} from '../src/zer0/dictation/controller';
import type {TaskState} from '../src/zer0/state/taskController';

// Only use the Build fixture's isolated home, config and mocked model.
// Its project factory would make a real Git project and grant folder access.
const {coding, fs, path, calls, config, permissions, home, roleObservations, configuredBuildLease}=await import('./codingBuild.fixture.js');
const conversations=await import('./conversations.js');
const conversationRoute=await import('./routes/conversations.js');
const codingRoute=await import('./routes/coding.js');
const projectRoute=await import('./routes/projects.js');
const runtimeRoute=await import('./routes/aiRuntime.js');
const modelRoutes=await import('./routes/models.js');
const modelRoute={handle:modelRoutes.handleControl};
const {localMlxProvider:provider}=await import('./modelProvider.js');
const {CONTENT_UI_ORIGIN}=await import('./requestGuard.js');
const chatInputs:Array<{messages:Parameters<typeof provider.chat>[0];maxTokens:number|undefined}>=[];
Object.assign(provider,{
 countTokens:async()=>({promptTokens:20,contextWindowTokens:131072}),
 chat:async(messages:Parameters<typeof provider.chat>[0],maxTokens?:number)=>{
  chatInputs.push({messages:structuredClone(messages),maxTokens});
  const text=maxTokens===256
   ?JSON.stringify({version:2,route:'chat',reason:'Scripted programming answer'})
   :answers[chatInputs.filter(c=>c.maxTokens!==256).length-1];
  return {ok:true,text,model:'fixture',runtime:'fixture'};
 },
});
after(async()=>{await coding.prepareForShutdown();});
async function harness(origin:boolean) {
 assert.equal(config.configFilePath(),path.join(home,'.zeroos','config.json'));
 const root=await fs.mkdtemp(path.join(home,'data-'));
 await config.writeConfig({dataRoot:root,layoutVersion:1});
 chatInputs.length=0;
 roleObservations.length=0;
 Object.assign(configuredBuildLease,{enabled:true,opened:0,released:0});
 const requests:Array<{method:string;path:string}>=[];
 const fetcher:typeof fetch=async(input,init={})=>{
  const url=new URL(String(input)),method=init.method??'GET',body=init.body?JSON.parse(String(init.body)) as Record<string,unknown>:{};
  requests.push({method,path:url.pathname});
  if(url.pathname==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));
  if(url.pathname==='/session')return new Response(null,{status:204});
  if(url.pathname==='/runtime/availability')return new Response(JSON.stringify(absentChat));
  let result:Response|undefined;
  const context={req:Object.assign(new EventEmitter(),{method,headers:origin?{origin:CONTENT_UI_ORIGIN}:{}}),res:new EventEmitter(),url,sessionSecret:'synthetic',readJson:async()=>body,
   sendJson:(_res:unknown,status:number,value:unknown)=>{result=new Response(JSON.stringify(value),{status});}} as unknown as RouteContext;
  let handled=false;
  for(const route of [conversationRoute,codingRoute,runtimeRoute,modelRoute,projectRoute])if(await route.handle(context)){handled=true;break;}
  assert.ok(handled&&result,'Only the existing in-process owner routes may handle requests');
  return result!;
 };
 const navigation=new NavigationController(new ProductClient(fetcher));
 const buildClient=new BuildClient(fetcher),build=new BuildController(navigation,buildClient),client=new ConversationClient(fetcher),chat=new ConversationController(navigation,build,client);
 await navigation.connect();await chat.refresh();assert.equal(chat.getSnapshot().stale,false);
 const refresh=async()=>{await chat.refresh();assert.equal(chat.getSnapshot().stale,false);};
 return {navigation,build,chat,requests,refresh,dispose:()=>{chat.dispose();build.dispose();}};
}
const idle: TaskState={
 phase:'idle',descriptor:null,message:null,readiness:null,readinessLoading:false,focusRevision:0,
 stop:{phase:'idle',target:null,context:0,bindingValid:true,message:null},
};
const absentChat={...availabilityV2Fixture,chat:{model:null,selection:'unset',compatibility:'unknown',fit:'unknown',admission:'unknown',residency:'unknown',readiness:'waiting'},reasoning:'unknown',codingSharesChat:null};
const questions=['What does Array.map return in JavaScript?', 'What does Array.forEach return instead?'];
const answers=['Array.map produces a new array.', 'Array.forEach returns undefined.'];
for(const scenario of ['direct','new','missing origin'] as const)
test('Coding Send with no folder and Chat unset via '+scenario,async t=>{
 await disabledIdentityPresentation();
 const f=await harness(scenario!=='missing origin');
 const owner=async()=> (await conversations.loadWorkspace('user')).workspace.conversations;
 const html=()=>renderToStaticMarkup(createElement(ConversationWorkspace,{chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot()}));
 const assertNoBuild=async()=>{
  const status=await coding.listStatus();
  assert.equal(status.projects.length,0);
  assert.equal(status.tasks.length,0);
  assert.equal((await permissions.status()).grants.length,0);
  assert.equal(calls.length,0);
  assert.ok(!f.build.getSnapshot().task);
 };
 const postPaths=()=>f.requests.filter(r=>r.method==='POST').map(r=>r.path);
 const compose=async(text:string,enabled:boolean,seq:number)=>{
  const dictation=new DictationController(f.navigation);
  const view=renderHarness(()=>ConversationComposer({
   chat:f.chat,state:f.chat.getSnapshot(),navigation:f.navigation,nav:f.navigation.getSnapshot(),
   build:f.build,input:{current:null},dictation,dictationState:dictation.getSnapshot(),taskState:idle,
  }));
  const button=()=>elements(view.render()).find(e=>e.type==='button'&&e.props['aria-label']==='Send');
  try {
   assert.equal(button()?.props.disabled,true);
   const input=elements(view.render()).find(e=>e.type==='textarea'&&e.props['aria-label']==='Message');
   assert.ok(input);
   (input.props as unknown as {onChange:(e:{target:{value:string}})=>void}).onChange({target:{value:text}});
   assert.equal(f.navigation.getSnapshot().draft,text);
   const send=button(); assert.ok(send?.props.onClick);assert.equal(send.props.disabled,!enabled);
   if(!enabled)return;
   send.props.onClick();
   assert.equal(f.chat.canSend(text),false,'A second click must not start a parallel request');
   for(let i=0;i<800;i++){
    await new Promise(r=>setTimeout(r,10));
    const state=f.chat.getSnapshot();
    if(scenario==='missing origin'&&state.phase==='idle'&&state.error) return;
    assert.ifError(state.error);
    const selected=state.workspace?.conversations.find(row=>row.id===state.selectedId);
    // route() sets phase idle just before readAfterMutation() fetches the reply.
    if(state.phase==='idle'&&!state.active&&!state.loading&&chatInputs.length===2*seq
       &&selected?.messages.at(-1)?.content===answers[seq-1]&&f.navigation.getSnapshot().draft==='')return;
   }
   throw new Error('Send did not settle. Phase '+f.chat.getSnapshot().phase+', '+chatInputs.length+' model calls');
  }finally{view.restore()}
 };
 try{
  const conn=f.navigation.getSnapshot().connection;
  assert.equal(conn.observation?.serviceAdmissionOpen,true);assert.equal(conn.observation?.codingReadiness,'ready');assert.equal(conn.observation?.acceptingAIRequests,false);
  assert.equal(f.chat.getSnapshot().experienceForNew,'zer0');
  assert.equal((await owner()).length,0);
  await assertNoBuild();
  if(scenario==='new')await f.chat.newChat();
  if(scenario==='missing origin'){
   await compose(questions[0],true,1);
   assert.ok(f.chat.getSnapshot().error);
   assert.equal(f.navigation.getSnapshot().draft,questions[0]);
   assert.equal(chatInputs.length,0);
   assert.ok(!(await owner()).some(row=>row.messages.length));
   assert.ok(postPaths().includes('/coding/working-folder/default'));
   assert.ok(!postPaths().includes('/conversations/route'));
   await assertNoBuild();return;
  }
  let id:string|undefined;
  const expected:string[]=[];
  for(let i=0;i<2;i++){
   await compose(questions[i],true,i+1);
   const state=f.chat.getSnapshot();assert.ok(state.selectedId);
   assert.ok(!state.unsavedReply&&!state.folderApproval&&!state.firstWorkingLocation);
   if(i===0)id=state.selectedId; else assert.equal(state.selectedId,id);
   const records=await owner();assert.equal(records.length,1);assert.equal(records[0].experience,'zer0');assert.equal(records[0].id,id);
   expected.push(questions[i],answers[i]);
   assert.deepEqual(records[0].messages.map(m=>m.content),expected);
   assert.deepEqual(records[0].messages.map(m=>m.role),i===0?['user','assistant']:['user','assistant','user','assistant']);
   assert.ok(records[0].messages.every(m=>!m.workRef));assert.ok(!records[0].codingProjectRef);
   const rendered=html();for(const text of expected)assert.ok(rendered.includes(text),'Visible text missing '+text);
   assert.deepEqual(JSON.parse(chatInputs[2*i].messages[1].content),{text:questions[i],hasWorkingFolder:false,hasDraftHead:false});
   await assertNoBuild();
   t.diagnostic('Turn '+(i+1)+': Send enabled, exact question + reply visible and saved in Coding. No project, folder, task or grant.');
  }
  assert.equal(configuredBuildLease.opened,2);assert.equal(configuredBuildLease.released,2);
  assert.deepEqual(roleObservations.map(([r])=>r),['coding','coding']);
  for(const text of expected.slice(0,3)) assert.ok(chatInputs[3].messages.some(m=>m.content.includes(text)),'Second turn context missing '+text);
  assert.ok(id);
  const posts=postPaths();
  assert.equal(posts.filter(p=>p==='/conversations/route').length,2);
  assert.equal(posts.filter(p=>p==='/conversations/create').length,1);
  assert.equal(posts.filter(p=>p==='/conversations/save').length,2);
  assert.ok(posts.every(p=>['/conversations/create','/coding/working-folder/default','/conversations/save','/conversations/route'].includes(p)));
  t.diagnostic('POST routes: '+JSON.stringify(posts));
  await f.chat.setExperience('zeroos');await f.refresh();
  assert.equal(f.chat.getSnapshot().experienceForNew,'zeroos');
  assert.ok(!f.chat.getSnapshot().workspace?.conversations.some(c=>c.id===id));
  for(const text of expected)assert.ok(!html().includes(text));
  await compose('What does JSON.parse do?',false,0);
  await f.chat.setExperience('zer0');await f.refresh();await f.chat.select(id);await f.refresh();
  for(const text of expected)assert.ok(html().includes(text));
  assert.equal(chatInputs.length,4);assert.deepEqual(postPaths(),posts);await assertNoBuild();
  t.diagnostic('Mode switch: ordinary Chat has disabled Send and no Coding transcript. Returning to Coding restores the transcript without replay.');
 }finally{
  configuredBuildLease.enabled=false;
  f.dispose();
 }
});
