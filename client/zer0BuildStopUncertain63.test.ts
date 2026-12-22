/** ARE 217 #63: build.uncertain from a Stop clears only for that Stop and that task, only once observed cancelled. Synthetic data only. */
import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import {ProductClient} from '../src/zer0/api/productClient';
import {NavigationController} from '../src/zer0/state/presentation';
import type {BuildTaskPage,BuildTaskView,BuildCatalog} from '../shared/buildObservation';
const project={id:'cp_fixture',name:'Example',path:'/synthetic/Documents/Example',allowedRoots:['app'],approvalScope:'scope',createdByBuild:true};
function view(id='task_a',patch:Partial<BuildTaskView>={}):BuildTaskView{return {id,projectId:project.id,prompt:'Build a synthetic page',status:'generating',updatedAt:1,budget:{steps:1,maxSteps:200,chargedTokens:4096,maxTokens:2000000,elapsedMs:25,maxWallMs:3600000},bindingDigest:null,evidence:[],interruption:false,dispositionAvailable:false,interruptionReason:null,active:true,continuedFrom:null,successors:[],latestStep:null,latestRun:null,stepCount:0,runCount:0,previewAvailable:false,...patch};}
const page=(task:BuildTaskView,revision='r1'):BuildTaskPage=>({version:1,id:task.id,revision,unchanged:false,reset:true,task,steps:[],runs:[],nextCursor:null});
const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));
type Call={url:URL;method:string;body:Record<string,unknown>|null};
async function fixture(handler?:(call:Call)=>Response|void|Promise<Response>){
 const calls:Call[]=[];let catalog:BuildCatalog={version:1,projects:[project],tasks:[],nextCursor:null};const values=new Map([['task_a',page(view())],['task_b',page(view('task_b'))]]);
 const requestFetch:typeof fetch=async(input,init)=>{const call={url:new URL(String(input)),method:init?.method??'GET',body:init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:null};calls.push(call);const response=handler?.(call);if(response)return response;
  const path=call.url.pathname;if(path==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));if(path==='/session')return new Response(null,{status:204});if(path==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));if(path==='/coding/product/workspaces')return envelope({items:[],nextCursor:null});
  if(path==='/coding/build/catalog')return envelope(catalog);if(path==='/coding/projects/build-destination')return envelope({path:'/synthetic/Documents',scope:'app'});if(path==='/coding/build/task')return envelope(values.get(call.url.searchParams.get('id')!));
  if(path.startsWith('/coding/tasks/'))return envelope({id:String(call.body?.id)});throw new Error('Unexpected '+path);};
 const {BuildClient}=await import('../src/zer0/api/buildClient');const {BuildController}=await import('../src/zer0/state/buildController');const nav=new NavigationController(new ProductClient(requestFetch));await nav.connect();nav.setScreen('build');const build=new BuildController(nav,new BuildClient(requestFetch));
 return {build,nav,calls,values,setCatalog:(value:BuildCatalog)=>{catalog=value;}};
}
/** Stop whose outcome is unconfirmed: cancel throws a transport error, so build.uncertain={action:'stop',id}. */
async function unconfirmedStop(f:Awaited<ReturnType<typeof fixture>>,id='task_a'){
 f.values.set(id,page(view(id)));await f.build.selectTask(id);
 await f.build.stopCurrent();
 assert.deepEqual(f.build.getSnapshot().uncertain,{action:'stop',id},'fixture: unconfirmed Stop set uncertain');
}
const lostCancel=(call:Call)=>{if(call.url.pathname==='/coding/tasks/cancel')throw new TypeError('Synthetic lost response');};

test('#63 positive: an unconfirmed Stop clears once the same task is observed cancelled',async()=>{
 const f=await fixture(lostCancel);
 try{await unconfirmedStop(f);
  f.values.set('task_a',page(view('task_a',{status:'cancelled',active:false,updatedAt:2}),'r2'));await f.build.refresh();
  assert.equal(f.build.getSnapshot().task?.status,'cancelled');assert.equal(f.build.getSnapshot().uncertain,null);
  assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/cancel').length,1,'Stop is never resent');
 }finally{f.build.dispose();}
});

test('#63 negative: the stopped task observed still active, or settled other than cancelled, keeps uncertain',async()=>{
 for(const patch of [{status:'generating',active:true},{status:'failed',active:false},{status:'merged',active:false},{status:'cancelled',active:true}] as Partial<BuildTaskView>[]){
  const f=await fixture(lostCancel);
  try{await unconfirmedStop(f);
   f.values.set('task_a',page(view('task_a',{...patch,updatedAt:2}),'r2'));await f.build.refresh();
   assert.deepEqual(f.build.getSnapshot().uncertain,{action:'stop',id:'task_a'},'kept for '+JSON.stringify(patch));
  }finally{f.build.dispose();}
 }
});

test('#63 negative: a cancelled observation of a different task does not clear a Stop uncertainty',async()=>{
 const f=await fixture(lostCancel);
 try{await unconfirmedStop(f,'task_a');
  f.values.set('task_b',page(view('task_b',{status:'cancelled',active:false}),'r2'));await f.build.selectTask('task_b');
  assert.equal(f.build.getSnapshot().task?.id,'task_b');assert.equal(f.build.getSnapshot().task?.status,'cancelled');
  assert.deepEqual(f.build.getSnapshot().uncertain,{action:'stop',id:'task_a'},'another task settling cancelled never clears it');
 }finally{f.build.dispose();}
});

test('#63 negative: uncertainty from a different action on the same task is not cleared by a cancelled observation',async()=>{
 const f=await fixture(call=>{if(call.url.pathname==='/coding/tasks/discard')throw new TypeError('Synthetic lost response');});
 try{
  f.values.set('task_a',page(view('task_a',{status:'failed',active:false})));await f.build.selectTask('task_a');
  f.build.prepareAction('discard');await f.build.confirmAction();
  assert.equal(f.build.getSnapshot().uncertain?.action,'discard');
  f.values.set('task_a',page(view('task_a',{status:'cancelled',active:false,updatedAt:2}),'r2'));await f.build.refresh();
  assert.equal(f.build.getSnapshot().uncertain?.action,'discard','a Discard uncertainty is not a Stop uncertainty');
 }finally{f.build.dispose();}
});

/** Design Reviewer: while Send is disabled because build.uncertain is set in a Coding chat, the Send button title gives the same short reason. */
const GENERIC="The last action hasn't finished yet. Check the project, then try again.";
const named=(name:string)=>"The last "+name+" hasn't finished yet. Check the project, then try again.";
const sendButton=(html:string)=>{const m=html.match(/<button[^>]*aria-label="Send"[^>]*>/);assert.ok(m,'Send button rendered');return m![0];};
const decodeEntities=(s:string)=>s.replace(/&#x27;/gi,"'").replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
const titleOf=(tag:string)=>{const raw=tag.match(/ title="([^"]*)"/)?.[1];return raw===undefined?null:decodeEntities(raw);};
async function composerHtml(t:any,experience:'zer0'|'zeroos',uncertain:{action:string;id:string}|null,draft='What is a function?'){
 const {conversationFixture}=await import('./fixtures/zer0ConversationFixture');
 const {createElement}=await import('react');const {renderToStaticMarkup}=await import('react-dom/server');
 const {ConversationComposer}=await import('../src/zer0/chat/ConversationWorkspace');
 const {DictationController}=await import('../src/zer0/dictation/controller');
 const {TaskController}=await import('../src/zer0/state/taskController');
 const f=await conversationFixture();t.after(()=>f.dispose());
 f.chat.setExperience(experience);await f.chat.refresh();
 const buildState={...f.build.getSnapshot(),uncertain};
 t.mock.method(f.build,'getSnapshot',()=>buildState);
 f.navigation.setDraft(draft);
 const dictation=new DictationController(f.navigation),task=new TaskController(f.navigation);t.after(()=>task.dispose());
 const html=renderToStaticMarkup(createElement(ConversationComposer,{chat:f.chat,state:f.chat.getSnapshot(),navigation:f.navigation,nav:f.navigation.getSnapshot(),build:f.build,input:{current:null},dictation,dictationState:dictation.getSnapshot(),taskState:task.getSnapshot(),onOpenAccess:()=>{}}));
 return {html,canSend:f.chat.canSend()};
}
for(const [action,expected] of [['stop',named('Stop')],['apply',named('Apply')],['discard',named('Discard')],['continue',GENERIC]] as const)
test('#63 button reason: a disabled Coding Send shows the '+action+' reason as its title before any Enter',async t=>{
 const {html,canSend}=await composerHtml(t,'zer0',{action,id:'task_a'});
 const tag=sendButton(html);console.log('# button '+action+': '+tag.slice(0,300));
 assert.equal(canSend,false,'Send is disabled while uncertain');assert.match(tag,/ disabled=""/,'Send button is disabled');
 assert.equal(titleOf(tag),expected,'the disabled Send button title is the ruled reason');
 assert.doesNotMatch(String(titleOf(tag)),/Mac|device|macOS/i);
});
test('#63 button reason negatives: no uncertain, or ordinary Chat, keeps the normal Send title',async t=>{
 const plain=sendButton((await composerHtml(t,'zer0',null)).html);assert.equal(titleOf(plain),'Send · Enter (Shift+Enter for a new line)');
 const chat=sendButton((await composerHtml(t,'zeroos',{action:'stop',id:'other-coding-task'})).html);assert.equal(titleOf(chat),'Send · Enter (Shift+Enter for a new line)','ordinary Chat is not given the Coding reason');
});

test('#63 late Stop error after cancellation followed by unchanged polling cannot freeze Send',async()=>{
 let rejectCancel!:(e:Error)=>void;
 let started!:()=>void;
 const pending=new Promise<void>(resolve=>{started=resolve;});
 const f=await fixture(call=>{
  if(call.url.pathname==='/coding/tasks/cancel')return new Promise<Response>((_,reject)=>{rejectCancel=reject;started();});
 });
 try{
  await f.build.selectTask('task_a');
  const stop=f.build.stopCurrent();
  await pending;
  f.values.set('task_a',page(view('task_a',{status:'cancelled',active:false,updatedAt:2}),'r2'));
  await f.build.refresh();
  assert.equal(f.build.getSnapshot().task?.status,'cancelled');
  f.values.set('task_a',{version:1,id:'task_a',revision:'r2',unchanged:true,reset:false,steps:[],runs:[],nextCursor:null});
  rejectCancel(new TypeError('Synthetic late transport failure'));
  await stop;
  await f.build.refresh();
  assert.equal(f.build.getSnapshot().uncertain,null);
  assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/tasks/cancel').length,1);
 }finally{f.build.dispose();}
});

test('#63 empty ordinary Chat never displays a Coding Stop error on disabled Send',async t=>{
 const {html,canSend}=await composerHtml(t,'zeroos',{action:'stop',id:'other-coding-task'},'');
 assert.equal(canSend,false);
 const tag=sendButton(html);
 assert.match(tag,/ disabled=""/);
 assert.equal(titleOf(tag),'Send · Enter (Shift+Enter for a new line)');
});
