import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as native from '../src/zer0/nativeHost';

test('native menu route exposes only validated Owner menu actions', () => {
  // Removing the real closed route must fail this test before any handler can run.
  assert.equal(typeof Reflect.get(native, 'parseMenuCommand'), 'function', 'closed menu command parser is available');
});

import {APPEARANCES} from '../src/lib/zeroos/appearance';
import {ThemeController,THEME_STORAGE_KEY} from '../src/zer0/theme';
import {ProductClient} from '../src/zer0/api/productClient';
import {NavigationController} from '../src/zer0/state/presentation';
import {TaskController} from '../src/zer0/state/taskController';
import type {MenuContext,MenuCommand} from '../src/zer0/nativeHost';
import {parseMenuCommand,enabledMenuCommands,executeMenuCommand,nativeOwnsShortcut} from '../src/zer0/nativeHost';

function context() {
 const calls:string[]=[];
 const product=new ProductClient(async(input)=>{calls.push(String(input));throw new Error('Unexpected request');});
 const navigation=new NavigationController(product),task=new TaskController(navigation,product);
 const ui:string[]=[];
 const menu:MenuContext={navigation,task,theme:new ThemeController(),blocked:false,settingsOpen:false,
  openSettings:section=>ui.push(`settings:${section??'general'}`),closeOverlay:()=>ui.push('close'),toggleSidebar:()=>ui.push('sidebar'),toggleContext:()=>ui.push('context')};
 return {menu,calls,ui,navigation,task};
}

test('closed menu parser rejects arbitrary, expanded and unknown values',()=>{
 for(const command of ['settings','newChat','openProject','stopTask','continueTask','toggleSidebar','toggleContext','history','shortcuts','diagnostics'])assert.deepEqual(parseMenuCommand({command}),{command});
 for(const appearance of APPEARANCES)assert.deepEqual(parseMenuCommand({command:'appearance',value:appearance.id}),{command:'appearance',value:appearance.id});
 for(const value of ['dark','light'])assert.deepEqual(parseMenuCommand({command:'mode',value}),{command:'mode',value});
 for(const value of [null,'settings',[],{command:'run',value:'shell'},{command:'settings',value:'file'},{command:'settings',script:'alert()'},{command:'appearance',value:'unknown'},{command:'mode',value:'system'},{command:'mode',value:'light',version:1}])assert.equal(parseMenuCommand(value),null);
});

test('offline local New Chat remains draft only and unverified task/project actions stay disabled',async()=>{
 const {menu,calls,navigation}=context();navigation.setDraft('Unsent draft');
 assert.ok(enabledMenuCommands(menu).includes('newChat'));
 for(const command of ['openProject','stopTask','continueTask'])assert.ok(!enabledMenuCommands(menu).includes(command as MenuCommand['command']));
 await executeMenuCommand({command:'newChat'},menu);
 assert.equal(navigation.getSnapshot().localChatRevision,1);assert.equal(navigation.getSnapshot().draft,'');
 for(const command of ['openProject','stopTask','continueTask'])await executeMenuCommand({command},menu);
 assert.deepEqual(calls,[]);assert.equal(navigation.getSnapshot().selection.workspaceId,null);
 menu.blocked=true;await executeMenuCommand({command:'newChat'},menu);assert.equal(navigation.getSnapshot().localChatRevision,1);
});

test('panel, History and Help intents reach the same presentation state and modal boundary',async()=>{
 const {menu,ui,navigation}=context();
 for(const command of ['toggleSidebar','toggleContext','history','settings','shortcuts','diagnostics'])await executeMenuCommand({command},menu);
 assert.deepEqual(ui,['sidebar','context','close','settings:general','settings:shortcuts','settings:connection']);assert.equal(navigation.getSnapshot().screen,'history');
 menu.settingsOpen=true;assert.ok(!enabledMenuCommands(menu).includes('newChat'));await executeMenuCommand({command:'toggleSidebar'},menu);
 assert.equal(ui.at(-1),'sidebar');menu.blocked=true;assert.deepEqual(enabledMenuCommands(menu),[]);
});

test('menu themes share all eleven modes, immediate Settings state and existing independent persistence',async()=>{
 const {menu,calls}=context();const values=new Map<string,string>();const saves:unknown[]=[];
 const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
 const root={dataset:{} as Record<string,string>,style:{setProperty(){}}};
 menu.theme=new ThemeController({storage,root,saveNative:async preference=>{saves.push(preference);return preference;}});
 for(const {id} of APPEARANCES)for(const mode of ['dark','light']) {
  await executeMenuCommand({command:'appearance',value:id},menu);await executeMenuCommand({command:'mode',value:mode},menu);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(menu.theme.getSnapshot().preference,{version:1,mode,appearance:id});assert.equal(root.dataset.theme,mode);assert.equal(root.dataset.zer0Appearance,id);
 }
 assert.ok(saves.length>=21);assert.deepEqual(calls,[]);
 // Browser variant also uses only zer0-theme-v1; the real native branch persists in ThemePreferences instead.
 menu.theme=new ThemeController({storage});await executeMenuCommand({command:'appearance',value:'teal'},menu);
 assert.deepEqual(JSON.parse(values.get(THEME_STORAGE_KEY)!) as unknown,{version:1,mode:'dark',appearance:'teal'});assert.deepEqual([...values.keys()],[THEME_STORAGE_KEY]);
 menu.theme.select({version:1,mode:'light',appearance:'ember'});assert.equal(menu.theme.getSnapshot().preference.appearance,'ember');
 menu.settingsOpen=true;await executeMenuCommand({command:'mode',value:'dark'},menu);assert.equal(menu.theme.getSnapshot().preference.mode,'dark');
 menu.blocked=true;await executeMenuCommand({command:'mode',value:'light'},menu);assert.equal(menu.theme.getSnapshot().preference.mode,'dark');
});

test('native shortcuts reserve Command N/O/comma only while browser and edit shortcuts stay intact',()=>{
 for(const key of ['n','N','o',','])assert.equal(nativeOwnsShortcut({metaKey:true,altKey:false,shiftKey:false,key},true),true);
 for(const key of ['z','x','c','v','a','k','Enter'])assert.equal(nativeOwnsShortcut({metaKey:true,altKey:false,shiftKey:false,key},true),false);
 assert.equal(nativeOwnsShortcut({metaKey:true,altKey:false,shiftKey:false,key:'n'},false),false);
 assert.equal(nativeOwnsShortcut({metaKey:true,altKey:false,shiftKey:true,key:'n'},true),false);
});

import {CallerClient} from '../src/zer0/api/connection';
import type {ExecutionDetail} from '../src/zer0/api/productTypes';
const ws='ws_11111111-1111-4111-8111-111111111111', wt='wt_22222222-2222-4222-8222-222222222222', a='ce_33333333-3333-4333-8333-333333333333', b='ce_44444444-4444-4444-8444-444444444444';
const target={executionId:a,sessionId:'as_55555555-5555-4555-8555-555555555555',incarnation:'ai_66666666-6666-4666-8666-666666666666'};
const grant='wg_77777777-7777-4777-8777-777777777777', selection={provider:'fixture',model:'scripted',runtime:'fixture',mode:'coding' as const,maxTokens:1024,temperature:0};
function detail(id=a):ExecutionDetail { return {executionId:id,threadId:wt,turnId:'wu_88888888-8888-4888-8888-888888888888',threadRevision:2,requestText:'Original request',phase:'running',outcome:null,publicationAcknowledged:false,previousExecutionId:null,selection,budget:{generations:1,tools:1,checks:0,pendingAccess:0,dispatchDeadline:1},answer:null,pause:null,live:true,stopTarget:{...target,executionId:id},historyInert:false,workspaceIsolated:false,scopeBlocked:false,recovery:{callerSettled:false,workspaceAction:null,checkBlocked:false,requiresOwnerReview:false},pendingAccess:null}; }
const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));
type Call={path:string;method:string;body:Record<string,unknown>|null;signal:AbortSignal|null;url:URL};
async function fixture(options:{lostStop?:boolean;lostContinue?:boolean;before?: (call:Call)=>Promise<void>;ready?:boolean}={}) {
 const calls:Call[]=[];const values=new Map([[a,detail()],[b,detail(b)]]);let changedSession=false,last=a,serial=0;
 const requestFetch:typeof fetch=async(input,init)=>{
  const url=new URL(String(input)),call:Call={path:url.pathname,method:init?.method??'GET',body:init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:null,signal:init?.signal??null,url};calls.push(call);await options.before?.(call);
  if(call.path==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:!changedSession}));
  if(call.path==='/session')return new Response(null,{status:204});
  if(call.path==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));
  if(call.path==='/coding/product/workspaces')return envelope({items:[{kind:'workspace',id:ws,label:'Fixture Project',registeredAt:1,rootBinding:'a'.repeat(64),matchingCodingProjectIds:[],grantIds:[grant],grantCount:1,grantIdsTruncated:false,authorityState:'active',workState:'available'}],nextCursor:null});
  if(call.path==='/coding/product/threads'&&call.method==='POST')return envelope({threadId:call.body!.threadId,workspaceId:call.body!.workspaceId,created:true});
  if(call.path==='/coding/product/workspace-selection')return envelope({cancelled:false,selectionId:'selection-fixture',canonicalPath:'/disposable/project',rootBinding:'a'.repeat(64),expiresAt:Date.now()+60000});
  if(call.path==='/coding/product/threads')return envelope({items:[{id:wt,workspaceId:ws,revision:values.size,turnCount:values.size,lastTurnId:values.get(last)!.turnId,lastExecutionId:last}],nextCursor:null});
  if(call.path==='/coding/product/executions')return envelope({items:[...values.values()].map(v=>({turnId:v.turnId,executionId:v.executionId,threadId:wt,turnState:'completed',phase:v.phase,outcome:v.outcome,publicationAcknowledged:v.publicationAcknowledged,previousExecutionId:v.previousExecutionId,requestPreview:v.requestText,requestPreviewTruncated:false})),nextCursor:null});
  if(call.path==='/coding/product/execution')return envelope(values.get(url.searchParams.get('executionId')!));
  if(call.path==='/coding/product/activity')return envelope({executionId:url.searchParams.get('executionId'),activities:[],cursor:'source:0'});
  if(call.path==='/coding/product/stop') { if(options.lostStop)throw new TypeError('lost'); const v=values.get(String(call.body!.executionId))!; values.set(v.executionId,{...v,live:false,stopTarget:null,phase:'terminal',outcome:'stopped',publicationAcknowledged:true});return envelope(values.get(v.executionId)); }
  if(call.path==='/coding/caller/continue') { last=b;values.set(b,{...detail(b),requestText:String(call.body!.requestText),previousExecutionId:a});if(options.lostContinue){options.lostContinue=false;throw new TypeError('lost');}return envelope({duplicate:true,stored:{executionId:b,state:'active'}}); }
  throw new Error('Unexpected '+call.path);
 };
 const product=new ProductClient(requestFetch),nav=new NavigationController(product),task=new TaskController(nav,product,new CallerClient(requestFetch),{read:async()=>({eligible:options.ready!==false,reason:'Scripted fixture',selection:options.ready===false?null:selection,model:'scripted'})},()=>wt,()=>`action-${++serial}`);
 task.attach();await nav.connect();await nav.selectWorkspace(ws);await nav.selectThread(wt);await nav.selectExecution(a);await task.refreshReadiness();
 return {product,nav,task,calls,values,setLast:(id:string)=>{last=id;},changeSession:()=>{changedSession=true;}};
}

function fixtureContext(nav:NavigationController,task:TaskController):MenuContext {
 return {navigation:nav,task,theme:new ThemeController(),blocked:false,settingsOpen:false,openSettings(){},closeOverlay(){},toggleSidebar(){},toggleContext(){}};
}
test('Project-bound New Chat preserves accepted empty-thread provisioning and never admits execution before Send',async()=>{
 const {nav,task,calls}=await fixture();const menu=fixtureContext(nav,task);
 await executeMenuCommand({command:'newChat'},menu);
 assert.deepEqual(calls.filter(c=>c.method==='POST').map(c=>c.path),['/coding/product/threads']);
 assert.match(nav.getSnapshot().notice??'',/No coding request submitted/);task.dispose();
});
test('Open Project menu invokes only accepted chooser/review; publication and grants stay separate',async()=>{
 const {nav,task,calls}=await fixture();const menu=fixtureContext(nav,task);
 await executeMenuCommand({command:'openProject'},menu);
 assert.deepEqual(calls.filter(c=>c.method==='POST').map(c=>c.path),['/coding/product/workspace-selection']);
 assert.equal(nav.getSnapshot().review?.canonicalPath,'/disposable/project');
 assert.deepEqual(calls.find(c=>c.method==='POST')?.body,{projectId:null});task.dispose();
});
test('Stop menu uses exact current target, disables pending/stale/offline and does not claim optimistic success',async()=>{
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 const {nav,task,calls}=await fixture({before:async call=>{if(call.path==='/coding/product/stop')await gate;}});const menu=fixtureContext(nav,task);
 assert.ok(enabledMenuCommands(menu).includes('stopTask'));
 const stopping=executeMenuCommand({command:'stopTask'},menu);await executeMenuCommand({command:'stopTask'},menu);
 assert.equal(task.getSnapshot().stop.phase,'pending');assert.equal(nav.getSnapshot().detail.value?.outcome,null);
 assert.ok(!enabledMenuCommands(menu).includes('stopTask'));assert.deepEqual(calls.filter(c=>c.method==='POST').map(c=>c.body),[target]);
 release();await stopping;assert.equal(nav.getSnapshot().detail.value?.outcome,'stopped');
 const posts=calls.filter(c=>c.method==='POST').length;
 nav.getSnapshot().detail.stale=true;await executeMenuCommand({command:'stopTask'},menu);
 nav.getSnapshot().connection.status='offline';await executeMenuCommand({command:'stopTask'},menu);
 assert.equal(calls.filter(c=>c.method==='POST').length,posts);task.dispose();
});
test('Continue menu follows existing draft/readiness/recovery/ACCESS eligibility and same explicit controller admission',async()=>{
 const {nav,task,calls,values}=await fixture();const menu=fixtureContext(nav,task);
 const stopped={...detail(),phase:'terminal',outcome:'stopped',publicationAcknowledged:true,live:false,stopTarget:null};
 values.set(a,stopped);await nav.selectExecution(a);
 assert.ok(!enabledMenuCommands(menu).includes('continueTask'));nav.setDraft('Explicit continuation from menu');
 assert.ok(enabledMenuCommands(menu).includes('continueTask'));
 for(const patch of [{outcome:'completed'},{publicationAcknowledged:false},{workspaceIsolated:true},{recovery:{...stopped.recovery,requiresOwnerReview:true}},{pendingAccess:{state:'pending',acknowledged:false}}]) {
  values.set(a,{...stopped,...patch});await nav.selectExecution(a);await executeMenuCommand({command:'continueTask'},menu);
  assert.ok(!enabledMenuCommands(menu).includes('continueTask'));assert.equal(calls.filter(c=>c.method==='POST').length,0);
 }
 values.set(a,stopped);await nav.selectExecution(a);await executeMenuCommand({command:'continueTask'},menu);
 const posts=calls.filter(c=>c.method==='POST');assert.deepEqual(posts.map(c=>c.path),['/coding/caller/continue']);
 assert.equal(posts[0].body?.requestText,'Explicit continuation from menu');assert.equal(posts[0].body?.previousExecutionId,a);task.dispose();
});

import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ThemeSettings} from '../src/zer0/context/ThemeSettings';
import {initializeZER0Theme,themeController} from '../src/zer0/theme';
test('actual Settings radio selection stays synchronized with menu theme intents through native-save pipeline',async()=>{
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window'),previousDocument=Object.getOwnPropertyDescriptor(globalThis,'document');
 const saved:unknown[]=[];
 try {
  Object.defineProperty(globalThis,'window',{configurable:true,value:{__ZER0_THEME_PREFERENCE__:{version:1,mode:'dark',appearance:'steel'},webkit:{messageHandlers:{zer0Theme:{postMessage:async(value:unknown)=>{saved.push(value);return value;}}}}}});
  Object.defineProperty(globalThis,'document',{configurable:true,value:{documentElement:{dataset:{},style:{setProperty(){}}}}});
  initializeZER0Theme();const {menu}=context();menu.theme=themeController;
  for(const appearance of APPEARANCES)for(const mode of ['dark','light']) {
   await executeMenuCommand({command:'appearance',value:appearance.id},menu);await executeMenuCommand({command:'mode',value:mode},menu);
   const html=renderToStaticMarkup(React.createElement(ThemeSettings));
   assert.match(html,new RegExp(`name="zer0-appearance"[^>]*checked=""[^>]*value="${appearance.id}"`));
   assert.match(html,new RegExp(`name="zer0-mode"[^>]*checked=""[^>]*value="${mode}"`));
  }
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(saved.at(-1),{version:1,mode:'light',appearance:'ember'});
 } finally {
  if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else Reflect.deleteProperty(globalThis,'window');
  if(previousDocument)Object.defineProperty(globalThis,'document',previousDocument);else Reflect.deleteProperty(globalThis,'document');
 }
});
