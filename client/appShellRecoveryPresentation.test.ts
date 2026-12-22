import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as library from '../src/lib/zeroos/modelLibraryApi';
import * as jsx from 'react/jsx-runtime';
import React from 'react';
import {createStartupHydrationCoordinator} from '../src/lib/zeroos/startupHydration';
import {shouldOpenNewChat} from '../src/lib/zeroos/chatNavigation';
const source=readFileSync(new URL('../src/components/zeroos/AppShell.tsx',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
type Element=React.ReactElement<{children?:React.ReactNode}>;
const nodes=(x:React.ReactNode):Element[]=>Array.isArray(x)?x.flatMap(nodes):React.isValidElement<{children?:React.ReactNode}>(x)?[x,...nodes(x.props.children)]:[];
function fixture(){
 const studio={enabled:true,reachable:true,phase:'allowed',admin:true,account:'studio',sessionId:'s_synthetic',generation:1,message:''};
 const state={settings:{appearance:{}},hydrated:true,imageAvailable:null as boolean|null,lifecycle:'off',lifecycleRequest:null as string|null,nav:'chat',access:'user',localSeat:true,theme:'dark',stopIndex:-1,currentId:'saved-fixture',newConversation:():void=>{state.currentId='blank-fixture';state.nav='chat';},hydrateConversations:async()=>{contentReads.push('conversations');return true;},hydrateProjects:async()=>{contentReads.push('projects');}};
 let ready=false,si=0,ri=0;const effects:Array<()=>unknown>=[],contentReads:string[]=[];let cleanup:(()=>void)|undefined;const refs:Array<{current:unknown}>=[];
 const stateValues=new Map<number,unknown>();
 let selected=false,available:boolean|null=null,nextRead:Promise<void>|undefined,reads=0;
 let failRead=false;
 const runtimeView=async()=>{
  reads++;
  if(failRead){failRead=false;throw new Error('Synthetic status failure');}
  const wait=nextRead;nextRead=undefined;
  const view={lifecycle:'ready',chatSelection:selected?'assigned':'unset',runtime:{state:'ready',loaded:selected,imageAvailable:available}};
  await wait;return view;
 };
 const components:Record<string,(...args:unknown[])=>null>={};const component=(name:string)=>components[name]??=()=>null;
 const identity=(value=studio)=>value.phase==='disabled'?'disabled':value.enabled&&['allowed','checking'].includes(value.phase)&&value.sessionId?JSON.stringify([value.account,value.sessionId]):null;
 const tab=new Map<string,string>([['zeroos-startup-chat-session',identity()!]]);
 const retries:Array<()=>void>=[];
 const window={setTimeout:(fn:()=>void)=>retries.push(fn),performance:{getEntriesByType:()=>[{type:'reload'}]},sessionStorage:{getItem:(key:string)=>tab.get(key)??null,setItem:(key:string,value:string)=>{tab.set(key,value);},removeItem:(key:string)=>{tab.delete(key);}}};
 const listeners=new Set<(next:typeof state,previous:typeof state)=>void>();
 const store=Object.assign((pick:(s:typeof state)=>unknown)=>pick(state),{getState:()=>state,
  subscribe:(listener:(next:typeof state,previous:typeof state)=>void)=>{listeners.add(listener);return ()=>{listeners.delete(listener);};},
  setState:(value:Partial<typeof state>)=>{const previous={...state};Object.assign(state,value);for(const listener of listeners)listener(state,previous);}});
 const hooks={useEffect:(effect:()=>unknown)=>{effects.push(effect);},useState:(initial:unknown)=>{const i=si++;return [i===0?ready:i===3?true:stateValues.has(i)?stateValues.get(i):initial,(value:unknown)=>{if(i===0)ready=Boolean(value);else stateValues.set(i,value);}];},useRef:(initial:unknown)=>{const i=ri++;return refs[i]??=( {current:initial});},useSyncExternalStore:(_sub:unknown,get:()=>unknown)=>get()};
 const modules:Record<string,unknown>={react:hooks,'react/jsx-runtime':jsx,'@/lib/zeroos/store':{useZeroOS:store,STOP_STAGES_LIST:['one']},'@/lib/zeroos/nav':{DEFAULT_NAV:{user:'chat'},presentationAccess:()=>state.localSeat?'admin':state.access},'@/lib/zeroos/studioAccess':{studioAccess:{get:()=>studio,subscribe:()=>()=>{}},revalidateStudioAccess:async()=>{},studioContentIdentity:identity,studioContentAllowed:()=>['allowed','disabled'].includes(studio.phase)},'@/lib/zeroos/startupHydration':{createStartupHydrationCoordinator},'@/lib/zeroos/conversationApi':{conversationDurability:{subscribe:()=>()=>{},get:()=>({revision:1,status:'ready'})}},'../ui/protected-presentation':{ProtectedPresentation:{Provider:'protected-provider'}}};
 modules['@/lib/zeroos/modelLibraryApi']=library;
 modules['@/lib/zeroos/lifecycleApi']={getRuntimeAvailability:runtimeView,
  getSupervisorStatus:async()=>({lifecycle:'ready',runtime:{state:'ready',loaded:false,imageAvailable:false}})};
 const exported:{AppShell?:()=>React.ReactNode}={};
 modules['@/lib/zeroos/chatNavigation']={shouldOpenNewChat,hasNewChatSelectionForAccess:()=>false,clearNewChatSelection:()=>{}};
 vm.runInNewContext(code,{exports:exported,window,require:(name:string)=>modules[name]??new Proxy({},{get:(_t,key)=>key==='createSupervisorDeadline'?()=>({reached:()=>{},fail:(error:unknown)=>{throw error;}}):key==='useLocalMacSeat'?()=>{}:component(String(key))})});
 const render=()=>{si=0;ri=0;effects.length=0;return nodes(exported.AppShell!());};
 return {studio,state,render,contentReads,retries,
  failNextRead(){failRead=true;},reads:()=>reads,publish:store.setState,holdNextRead(){let release!:()=>void;nextRead=new Promise<void>(r=>{release=r;});return release;},
  setModelFacts(chat:boolean,image:boolean|null){selected=chat;available=image;},
  mountSupervisor(){const effect=effects.find(fn=>fn.toString().includes('connectionRetries'));assert.ok(effect);return effect() as ()=>void;},
  chatSetup(){const pane=render().find(node=>node.type===components.ChatPane);assert.ok(pane);return (pane.props as {chatModelSetup?:string}).chatModelSetup;},
  async runHydration(){cleanup?.();const effect=effects.find(fn=>fn.toString().includes('conversationsReady'));assert.ok(effect);cleanup=effect() as (()=>void)|undefined;await new Promise(resolve=>setImmediate(resolve));},has:(tree:Element[],name:string)=>tree.some(n=>n.type===components[name]),hydrate(){if(!refs.length)render();ready=true;refs[0].current=identity();}};
}
function noContent(f:ReturnType<typeof fixture>,tree:Element[]){for(const name of ['Sidebar','ChatPane','ProjectsView','ConversationSaveNotice'])assert.equal(f.has(tree,name),false,name+' must stay hidden');}
test('actual held → fresh allowed OFF → STARTING → RECOVERY → STARTING → READY orders hydration last',async()=>{
 const f=fixture();f.studio.phase='held';let tree=f.render();assert.equal(f.has(tree,'UsersAccessView'),true);assert.equal(f.has(tree,'BootScreen'),false);await f.runHydration();assert.deepEqual(f.contentReads,[]);
 f.studio.phase='allowed';f.studio.sessionId='s_fresh';
 for(const life of ['off','starting','recovery','starting'] as const){
  f.state.lifecycle=life;tree=f.render();assert.equal(f.has(tree,life==='recovery'?'RecoveryView':'BootScreen'),true,life);noContent(f,tree);
  await f.runHydration();assert.deepEqual(f.contentReads,[]);
 }
 f.state.lifecycle='ready';tree=f.render();assert.equal(f.has(tree,'ChatPane'),false);assert.equal(f.has(tree,'Sidebar'),false);
 await f.runHydration();assert.deepEqual(f.contentReads,['conversations','projects']);tree=f.render();assert.equal(f.has(tree,'ChatPane'),true);
});
test('actual startup failure uses existing failed BootScreen with no protected shell',()=>{const f=fixture();f.state.lifecycle='startup_failed';const tree=f.render();assert.equal(f.has(tree,'BootScreen'),true);noContent(f,tree);});
test('recovery ignores stale arbitrary nav and never renders old-identity content',()=>{for(const nav of ['chat','projects','history','users']){const f=fixture();f.hydrate();f.studio.sessionId='s_fresh';f.state.lifecycle='recovery';f.state.nav=nav;const tree=f.render();assert.equal(f.has(tree,'RecoveryView'),true);noContent(f,tree);}});
test('held/checking/expired/unavailable/content-only/wrong account cannot enter recovery branch',()=>{
 for(const patch of [{phase:'held'},{phase:'checking'},{phase:'no-session'},{phase:'unavailable'},{admin:false},{account:'other'},{reachable:false}]){const f=fixture();Object.assign(f.studio,patch);f.state.lifecycle='recovery';const tree=f.render();assert.equal(f.has(tree,'RecoveryView'),false,JSON.stringify(patch));for(const name of ['Sidebar','ChatPane','ProjectsView'])assert.equal(f.has(tree,name),false);}
});
test('READY still gates new identity until hydration; current healthy content and Legacy stay unchanged',()=>{
 const f=fixture();f.state.lifecycle='ready';let tree=f.render();assert.equal(f.has(tree,'ChatPane'),false);assert.equal(f.has(tree,'RecoveryView'),false);
 f.hydrate();tree=f.render();assert.equal(f.has(tree,'ChatPane'),true);f.studio.sessionId='s_other';tree=f.render();assert.equal(f.has(tree,'ChatPane'),false);
 const legacy=fixture();legacy.studio.enabled=false;legacy.studio.phase='disabled';legacy.state.lifecycle='off';assert.equal(legacy.has(legacy.render(),'BootScreen'),true);
});

test('ordinary Owner reload and controller entry never mount account management while verified content loads',async()=>{
 for(const nav of ['history','knowledge','chat','users','power']){
  const f=fixture();f.state.lifecycle='ready';f.state.nav=nav;
  const pending=f.render();
  for(const name of ['UsersAccessView','PowerView','Sidebar','TopBar','ChatPane','RecoveryView'])assert.equal(f.has(pending,name),false,nav+' pending '+name);
  await f.runHydration();const hydrated=f.render();
  assert.equal(f.has(hydrated,'Sidebar'),true,nav+' opens only after hydration');
  assert.equal(f.has(hydrated,'UsersAccessView'),nav==='users');
 }
});

// Missing trusted browser entry is not an authenticated empty directory.
test('stale browser entry after restart never mounts People or invitation controls',()=>{
 for(const phase of ['no-session','unavailable','checking'])for(const nav of ['users','network','chat']){
  const f=fixture();f.state.lifecycle='ready';f.state.nav=nav;f.studio.phase=phase;f.studio.sessionId='';
  const tree=f.render();assert.equal(f.has(tree,'UsersAccessView'),false,phase+' '+nav);noContent(f,tree);
  const text=tree.map(n=>n.props.children).filter(x=>typeof x==='string').join(' ');
  assert.equal(text.includes('Users & Access'),false);
  if(phase==='no-session')assert.match(text,/Open zeroOS/);
 }
});
test('missing browser session retains safety Power without People or protected content',()=>{
 const f=fixture();f.studio.phase='no-session';f.studio.sessionId='';f.state.nav='power';
 const tree=f.render();assert.equal(f.has(tree,'PowerView'),true);assert.equal(f.has(tree,'UsersAccessView'),false);noContent(f,tree);
});

test('the open shell refreshes its header and Chat setup gate after confirmed model changes', async t => {
 const f=fixture();f.state.lifecycle='ready';f.hydrate();f.render();
 const stop=f.mountSupervisor();
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,data:{}}));
 try {
  await flush();
  assert.ok(f.chatSetup(), 'Chat needs a model on first entry');
  // Boot's detailed runtime snapshot records false before the image model is chosen.
  f.state.imageAvailable=false;
  f.setModelFacts(false,true);
  await library.modelLibraryApi.update({action:'assign',role:'image',modelId:'synthetic-image'});
  await flush();
  assert.equal(f.state.imageAvailable,true);
  assert.ok(f.chatSetup(), 'an image choice cannot unlock Chat');
  f.setModelFacts(true,true);
  await library.modelLibraryApi.update({action:'assign',role:'chat',modelId:'synthetic-chat'});
  await flush();
  assert.equal(f.chatSetup(),undefined);
  f.setModelFacts(false,null);
  await library.modelLibraryApi.update({action:'remove',modelId:'synthetic-chat'});
  await flush();
  assert.ok(f.chatSetup());
  assert.equal(f.state.imageAvailable,null,'unknown compatibility remains unknown');
 } finally {stop();}
});


for (const trigger of ['image assignment', 'supervisor retry'] as const) {
 test(`a failed status check after ${trigger} keeps first Chat waiting for a confirmed model`, async t => {
  const f=fixture();
  f.state.lifecycle='ready';
  f.hydrate();
  f.render();
  let stop=f.mountSupervisor();
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,data:{}}));
  try {
   await flush();
   const initial=f.chatSetup();
   assert.ok(initial);
   f.failNextRead();
   if(trigger==='image assignment') {
    await library.modelLibraryApi.update({action:'assign',role:'image',modelId:'synthetic-image'});
   } else {
    stop();
    stop=f.mountSupervisor();
   }
   await flush();
   assert.equal(f.reads(),2);
   assert.equal(f.chatSetup(),initial);
   f.setModelFacts(true,true);
   await library.modelLibraryApi.update({action:'assign',role:'chat',modelId:'synthetic-chat'});
   await flush();
   assert.equal(f.chatSetup(),undefined);
  } finally {stop();}
 });
}


for(const outcome of ['confirmed','still unavailable','new session','superseded'] as const) {
 test(`a failed model refresh retries once for the same selection and session · ${outcome}`, async t=>{
  const f=fixture();
  f.state.lifecycle='ready';
  f.hydrate();
  f.render();
  const stop=f.mountSupervisor();
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  const assign=()=>library.modelLibraryApi.update({action:'assign',role:'chat',modelId:'synthetic-chat'});
  t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,data:{}}));
  try {
   await flush();
   assert.ok(f.chatSetup());
   f.failNextRead();
   f.setModelFacts(true,false);
   await assign();
   await flush();
   assert.ok(f.chatSetup());
   assert.equal(f.retries.length,1);
   if(outcome==='still unavailable') f.failNextRead();
   if(outcome==='new session') f.studio.sessionId='s_second';
   if(outcome==='superseded') {
    await assign();
    await flush();
    assert.equal(f.chatSetup(),undefined);
   }
   f.retries.shift()!();
   await flush();
   assert.equal(f.reads(),outcome==='new session'?2:3);
   assert.equal(f.retries.length,0);
   if(outcome!=='new session') assert.equal(Boolean(f.chatSetup()),outcome==='still unavailable');
  } finally {stop();}
 });
}

test('a saved first-run offer supersedes an older model read; a proposal alone never changes the gate', async t => {
 const f=fixture();f.state.lifecycle='ready';f.hydrate();f.render();
 const stop=f.mountSupervisor();
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 const release=f.holdNextRead();
 let saved=false;
 t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,data:saved?{state:'saved',chat:'ready'}:{state:'offer'}}));
 try {
  await flush();
  const reads=f.reads();
  await library.modelLibraryApi.offer();await flush();
  assert.equal(f.reads(),reads,'just displaying an offer requires no extra status read');
  f.setModelFacts(true,true);saved=true;
  await library.modelLibraryApi.confirm('synthetic','digest');await flush();
  assert.equal(f.state.imageAvailable,true);assert.equal(f.chatSetup(),undefined);
  release();await flush();
  assert.equal(f.state.imageAvailable,true);assert.equal(f.chatSetup(),undefined,'the older unset reading cannot overwrite the confirmed assignment');
 } finally {release();stop();}
});

test('entering READY refreshes a stale boot image flag even without a library mutation', async () => {
 const f=fixture();f.state.lifecycle='ready';f.hydrate();f.render();
 const stop=f.mountSupervisor();
 try {
  await new Promise(resolve=>setImmediate(resolve));
  f.publish({lifecycle:'starting'});f.setModelFacts(true,true);
  f.publish({lifecycle:'ready',imageAvailable:false});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.state.imageAvailable,true);
  assert.equal(f.chatSetup(),undefined);
 } finally {stop();}
});

test('a confirmed model removal with no Chat assignment still blocks Chat when both refreshes fail', async t=>{
  const f=fixture();
  f.state.lifecycle='ready'; f.setModelFacts(true,false);f.hydrate();f.render();
  const stop=f.mountSupervisor();
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,data:{assignments:{chat:null,coding:null,research:null},models:[],folders:[]}}));
  try{
   await flush();
   assert.equal(f.chatSetup(),undefined);
   f.setModelFacts(false,false);f.failNextRead();
   const cleared=await library.modelLibraryApi.update({action:'remove',modelId:'synthetic-chat'});
   assert.equal(cleared.assignments.chat,null);
   await flush();
   const first=f.chatSetup();
   assert.equal(f.retries.length,1);
   f.failNextRead();f.retries.shift()!();await flush();
   const retry=f.chatSetup();
   assert.deepEqual([first,retry],['choose','choose']);
  } finally{stop();}
});

for(const event of ['session change','remount','newer assignment'] as const) {
 test(`a late removal receipt cannot override ${event}`, async t=>{
  const f=fixture();
  f.state.lifecycle='ready';f.setModelFacts(true,false);f.hydrate();f.render();
  let stop=f.mountSupervisor();
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  let finish!:(response:Response)=>void;
  const pending=new Promise<Response>(resolve=>{finish=resolve;});
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>++calls===1?pending:Response.json({ok:true,data:{assignments:{chat:'new'}}}));
  try {
   await flush();
   const removal=library.modelLibraryApi.update({action:'remove',modelId:'old'});
   await flush();
   if(event==='session change') {f.studio.sessionId='new-session';f.studio.generation++;f.hydrate();}
   if(event==='remount') {stop();stop=f.mountSupervisor();await flush();}
   if(event==='newer assignment') {
    await library.modelLibraryApi.update({action:'assign',role:'chat',modelId:'new'});
    await flush();
   }
   f.failNextRead();
   finish(Response.json({ok:true,data:{assignments:{chat:null}}}));
   await removal;
   await flush();
   assert.equal(f.chatSetup(),undefined);
  } finally {stop();}
 });
}

for (const mode of ['studio','legacy'] as const) {
 test(`the shell's own OFF to READY sync reads model availability once in ${mode}`, async () => {
  const f=fixture();
  if(mode==='legacy'){f.studio.enabled=false;f.studio.phase='disabled';}
  f.setModelFacts(false,true);f.render();const stop=f.mountSupervisor();
  try {
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(f.state.lifecycle,'ready');
   assert.equal(f.reads(),1);
   assert.equal(f.state.imageAvailable,true,'use the compact availability observation for the header');
  } finally {stop();}
 });
}
