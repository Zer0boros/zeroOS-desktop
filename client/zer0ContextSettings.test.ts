import {availabilityFixture, availabilityV2Fixture} from './runtimeAvailability.fixture';
import {parseRuntimeAvailability} from '../shared/contracts/runtimeAvailability';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConnectionClient } from '../src/zer0/api/connection';
import { NavigationController } from '../src/zer0/state/presentation';
import type { ExecutionDetail } from '../src/zer0/api/productTypes';

const status = {state:'ready' as const,runtime:'mlx-lm',model:'observed-local-model',loaded:true};
const observation = {...availabilityFixture.runtime,...status,provider:null,codingModel:status.model,codingLoaded:true};
const availability = {...availabilityFixture,lifecycle:'ready',acceptingAIRequests:true,runtime:observation};
const html = (component: React.ElementType, props: object) => renderToStaticMarkup(React.createElement(component, props));
test('P13 parses bounded availability with read-only original credentials', async () => {
  const calls: {url:string;init?:RequestInit}[]=[];
  const view={...availabilityV2Fixture,chat:{...availabilityV2Fixture.chat,model:status.model},coding:{...availabilityV2Fixture.coding,model:status.model}};
  const client=new ConnectionClient(async (input,init)=>{calls.push({url:String(input),init});return new Response(JSON.stringify(view));});
  const result=await client.read();
  assert.equal(result.eligible,false); assert.equal(result.selection,null);
  assert.deepEqual(result.observation,observation);
  assert.match(result.reason,/qualification pending — this computer/);
  assert.deepEqual(calls.map(c=>new URL(c.url).search),['?schema=2']);
  assert.ok(calls.every(c=>c.init?.method==='GET' && c.init.credentials==='include' && c.init.body===undefined));
});
test('runtime loaded, Coding residency and qualification are separate; malformed DTOs refuse observation', async()=>{
  const observed=parseRuntimeAvailability({...availability,runtime:{...observation,codingModel:'different-model',codingMatchesModel:false}}).runtime;
  assert.equal(observed.loaded,true);assert.equal(observed.codingMatchesModel,false);
  for(const value of [{...availability,runtime:{...observation,loaded:'yes'}},{...availability,runtime:{...observation,state:'invented'}},{...availability,extra:true},null])assert.throws(()=>parseRuntimeAvailability(value));

});
test('titlebar and composer share current binding; offline/loading status never asserts current residency',async()=>{
  const {ModelStatusMenu,modelStatusLabel}=await import('../src/zer0/context/ModelStatusMenu');
  const connection=new NavigationController().getSnapshot().connection;
  const readiness={eligible:false,selection:null,model:status.model,reason:'ZER0 Coding qualification pending — this computer',observation};
  const online={...connection,status:'online' as const,observation:{lifecycle:'ready' as const,acceptingAIRequests:true,serviceAdmissionOpen:true,codingReadiness:'ready' as const,sessionChanged:false}};
  const props={connection:online,readiness,loading:false};
  for(const placement of ['titlebar','composer'] as const){const markup=html(ModelStatusMenu,{...props,placement});assert.match(markup,new RegExp(modelStatusLabel(props)));assert.match(markup,/Model loaded/);assert.match(markup,/qualification pending/);assert.doesNotMatch(markup,/Switch model|Download|Approved|Coding qualified/);}
  assert.match(modelStatusLabel({...props,connection:{...online,status:'offline'}}),/connection unverified.*stale/i);
  assert.match(modelStatusLabel({...props,loading:true}),/Refreshing/);
  assert.match(modelStatusLabel({...props,readiness:{...readiness,observation:undefined,model:null}}),/unavailable/);
});
test('Settings has real presentation controls, shortcuts/About and unavailable dictation without model actions',async()=>{
  const {SettingsDrawer}=await import('../src/zer0/context/SettingsDrawer');
  const {createPresentation,presentationReducer}=await import('../src/zer0/presentation');
  const initial=createPresentation(1440);
  const render=(presentation:typeof initial)=>html(SettingsDrawer,{
    connection:new NavigationController().getSnapshot().connection,readiness:null,loading:false,presentation,
    onClose(){},onToggleNavigation(){},onToggleContext(){},onReconnect(){}
  });
  const markup=render(initial);
  assert.match(render(presentationReducer(initial,{type:'toggle-context'})),/Hide context rail/);
  for(const word of ['Settings','About ZER0','Shortcuts','Local dictation','Not available','Appearance','Metallic','Color mode','Dark','Light','Close Settings','Collapse navigation','Show context rail'])assert.ok(markup.includes(word),word);
  for(const mode of ['dark','light']) assert.match(markup,new RegExp('name="zer0-mode"[^>]*value="'+mode+'"'));
  assert.match(markup,/<dialog/);assert.doesNotMatch(markup,/type="checkbox"|Switch model|Download model|qualified profile/i);
});
test('Settings dialog lifecycle opens modally and restores connected opener or stage fallback',async()=>{
  const {openSettingsDialog}=await import('../src/zer0/context/SettingsDrawer');
  const events:string[]=[];
  const dialog={showModal(){events.push('modal');}};
  const opener={isConnected:true,focus(){events.push('opener');}};
  const fallback=()=>events.push('stage');
  const close=openSettingsDialog(dialog,opener,fallback);assert.deepEqual(events,['modal']);close();assert.deepEqual(events,['modal','opener']);
  opener.isConnected=false;openSettingsDialog(dialog,opener,fallback)();assert.equal(events.at(-1),'stage');
});
test('session/caller facts use selected counters and scoped recorded times; empty/historical remains honest',async()=>{
  const {SessionCard}=await import('../src/zer0/context/SessionCard');const {SingleCallerCard}=await import('../src/zer0/context/SingleCallerCard');
  const value:ExecutionDetail={executionId:'ce_fixture',threadId:'wt_fixture',turnId:'wu_fixture',threadRevision:1,requestText:'Recorded request',phase:'terminal',outcome:'completed',publicationAcknowledged:true,previousExecutionId:null,selection:{provider:'fixture-provider',model:'past-model',runtime:'fixture-runtime',mode:'coding',maxTokens:100,temperature:0},budget:{generations:2,tools:3,checks:1,pendingAccess:0,dispatchDeadline:9},answer:'FINAL',pause:null,live:false,stopTarget:null,historyInert:true,workspaceIsolated:false,scopeBlocked:false,recovery:{callerSettled:true,workspaceAction:null,checkBlocked:false,requiresOwnerReview:false},pendingAccess:null};
  const detail={value,loading:false,stale:false,error:null};const activity={executionId:value.executionId,items:[{id:'e1',order:1,at:1700000000000,kind:'session',event:'RUNNING',callId:null}],cursor:null,loading:false,stale:false,error:null,hasMore:false};
  const markup=html(SessionCard,{detail,activity,connection:new NavigationController().getSnapshot().connection});
  assert.match(markup,/completed/);assert.match(markup,/Generations/);assert.match(markup,/2023-11-14T22:13:20.000Z/);assert.match(markup,/Known execution start/);assert.doesNotMatch(markup,/tokens|elapsed|\d+%|Git branch/i);
  assert.doesNotMatch(html(SessionCard,{detail,activity:{...activity,executionId:'another'},connection:new NavigationController().getSnapshot().connection}),/2023-11-14/);
  const caller=html(SingleCallerCard,{detail});assert.match(caller,/Single caller/);assert.match(caller,/fixture-provider/);assert.match(caller,/past-model/);assert.match(caller,/Recorded execution binding/);assert.doesNotMatch(caller,/Sub-agent|GPT-|active team/);
  assert.doesNotMatch(html(SingleCallerCard,{detail:{...detail,value:null}}),/fixture-provider|past-model/);
});
test('overlapping refreshes cannot publish an older binding after the latest source or error',async()=>{
  const {TaskController}=await import('../src/zer0/state/taskController');
  type Readiness=Awaited<ReturnType<ConnectionClient['read']>>;
  const pending:((value:Readiness)=>void)[]=[];
  const task=new TaskController(new NavigationController(),undefined,undefined,{read:()=>new Promise(resolve=>pending.push(resolve))});
  const first=task.refreshReadiness(),second=task.refreshReadiness();
  const result={eligible:false,selection:null,model:'new-binding',reason:'qualification pending'};
  pending[1](result);await second;pending[0]({...result,model:'old-binding'});await first;
  assert.equal(task.getSnapshot().readiness?.model,'new-binding');
  const third=task.refreshReadiness();task.dispose();pending[2]({...result,model:'late-after-disposal'});await third;
  assert.notEqual(task.getSnapshot().readiness?.model,'late-after-disposal');
});
test('failed P13 read is unavailable, not empty success, and runtime/capability mismatch cannot imply coding availability',async()=>{
  const view={...availabilityV2Fixture,coding:{...availabilityV2Fixture.coding,model:'other',residency:'cold',readiness:'waiting',admission:'unknown'},codingSharesChat:null};
  const mismatched=new ConnectionClient(async()=>new Response(JSON.stringify(view)));
  const result=await mismatched.read();assert.match(result.reason,/Coding model unavailable/);assert.equal(result.eligible,false);
  await assert.rejects(new ConnectionClient(async()=>new Response('{}',{status:503})).read());
  const {TaskController}=await import('../src/zer0/state/taskController');
  const task=new TaskController(new NavigationController(),undefined,undefined,{read:async()=>{throw new Error('offline');}});
  await task.refreshReadiness();assert.equal(task.getSnapshot().readiness?.model,null);assert.match(task.getSnapshot().readiness!.reason,/unavailable/);
});
