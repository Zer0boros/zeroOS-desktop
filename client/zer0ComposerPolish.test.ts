import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Composer} from '../src/zer0/composer/Composer';
import {NavigationController} from '../src/zer0/state/presentation';
import {TaskController} from '../src/zer0/state/taskController';
import type {DictationState} from '../src/zer0/dictation/controller';
function visible(html:string){return html.replace(/<details\b(?![^>]*\bopen)[\s\S]*?<\/details>/g,'').replace(/<(span|label)[^>]*class="[^"]*zer0-sr-only[^"]*"[^>]*>[\s\S]*?<\/\1>/g,'');}
function fixture(draft='') {const nav=new NavigationController();nav.setDraft(draft);const task=new TaskController(nav);const voice:DictationState={phase:'idle',capability:null,message:'Click microphone to dictate locally.',displaced:null,insertion:null};const render=()=>renderToStaticMarkup(createElement(Composer,{navigation:nav,state:nav.getSnapshot(),task,taskState:task.getSnapshot(),input:{current:null},dictationState:voice}));return {nav,task,voice,render};}
test('empty draft shows controls without stacked idle project/model/microphone explanations',()=>{
 const f=fixture(),html=f.render(),v=visible(html);assert.ok(!v.includes('Draft only · not attached'));assert.ok(!v.includes('Coding model readiness unavailable.'));assert.ok(!v.includes('Click microphone to dictate'));assert.ok(!v.includes('Enter a request.</span>'));assert.ok(v.includes('aria-label="Send"'));assert.ok(v.includes('aria-label="Local dictation"'));assert.ok(html.includes('title="Enter a request."'));assert.equal(f.nav.getSnapshot().draft,'');
});
test('populated blocked draft has one contextual reason while preserving exact disabled Send and draft',()=>{
 const f=fixture('Keep exact\ntext'),html=f.render(),v=visible(html);assert.ok(v.includes('Backend offline or lifecycle unavailable.'));assert.ok(!v.includes('Coding model readiness unavailable.'));assert.ok(!v.includes('Click microphone to dictate'));assert.ok(!v.includes('not attached to a Project'));assert.ok(html.includes('disabled="" aria-label="Send"'));assert.equal(f.nav.getSnapshot().draft,'Keep exact\ntext');
});
test('a historical confirmed Stop cannot displace the current actionable Send blocker',()=>{
 const f=fixture('new request'),state={...f.task.getSnapshot(),stop:{...f.task.getSnapshot().stop,phase:'confirmed' as const,message:'Stop confirmed by canonical task state.',target:{executionId:'earlier',sessionId:'earlier',incarnation:'earlier'}}};
 const html=renderToStaticMarkup(createElement(Composer,{navigation:f.nav,state:f.nav.getSnapshot(),task:f.task,taskState:state,input:{current:null}})),v=visible(html);
 assert.ok(v.includes('Backend offline or lifecycle unavailable.'));assert.ok(!v.includes('Earlier task: Stop confirmed'));assert.ok(html.includes('Additional input details'));assert.equal(f.nav.getSnapshot().draft,'new request');
});
test('a real empty dictation outcome remains contextual without permanently showing idle microphone instructions',()=>{
 const f=fixture();f.voice.phase='complete';f.voice.message='No speech transcript returned. Draft unchanged.';const v=visible(f.render());assert.ok(v.includes('No speech transcript returned. Draft unchanged.'));assert.ok(!v.includes('Click microphone to dictate'));assert.equal(f.nav.getSnapshot().draft,'');
});

async function connectedFixture(ready=true) {
 const {ProductClient}=await import('../src/zer0/api/productClient');const {CallerClient}=await import('../src/zer0/api/connection');
 const ws='ws_11111111-1111-4111-8111-111111111111';const calls:{method:string;path:string}[]=[];
 const fetcher:typeof fetch=async(input,init)=>{const path=new URL(String(input)).pathname;calls.push({method:init?.method??'GET',path});
  if(path==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));
  if(path==='/session')return new Response(null,{status:204});
  if(path==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));
  if(path==='/coding/product/workspaces')return new Response(JSON.stringify({ok:true,data:{items:[{kind:'workspace',id:ws,label:'Fixture Project',registeredAt:1,rootBinding:'a'.repeat(64),matchingCodingProjectIds:[],grantIds:['wg_44444444-4444-4444-8444-444444444444'],grantCount:1,grantIdsTruncated:false,authorityState:'active',workState:'available'}],nextCursor:null}}));
  if(path==='/coding/product/threads')return new Response(JSON.stringify({ok:true,data:{items:[],nextCursor:null}}));throw new Error('Unexpected fixture route');};
 const product=new ProductClient(fetcher),nav=new NavigationController(product),task=new TaskController(nav,product,new CallerClient(fetcher),{read:async()=>({eligible:ready,reason:ready?'Fixture only':'Coding qualification pending',selection:ready?{provider:'fixture',model:'scripted',runtime:'fixture',mode:'coding',maxTokens:1024,temperature:0}:null,model:'scripted'})});
 await nav.connect();await task.refreshReadiness();nav.setDraft('Exact contextual draft');
 const render=()=>renderToStaticMarkup(createElement(Composer,{navigation:nav,state:nav.getSnapshot(),task,taskState:task.getSnapshot(),input:{current:null}}));return {nav,task,calls,ws,render};
}
test('Project missing preserves local gate, explicit Send and exact draft without an admission POST',async()=>{
 const f=await connectedFixture();let html=f.render();assert.match(visible(html),/Choose a Project to send/);assert.doesNotMatch(html,/<button[^>]*disabled=""[^>]*aria-label="Send"/);
 await f.task.send();html=f.render();assert.match(visible(html),/Choose or open a Project/);assert.match(html,/Select Project/);assert.match(html,/Open Project…/);assert.equal(f.nav.getSnapshot().draft,'Exact contextual draft');assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});
test('selected Project shows real qualification blocker or clean eligible controls without posting on render',async()=>{
 for(const ready of [false,true]){const f=await connectedFixture(ready);await f.nav.selectWorkspace(f.ws);const html=f.render();assert.equal(f.task.sendReason(),ready?null:'Coding qualification pending');assert.equal(/<button[^>]*disabled=""[^>]*aria-label="Send"/.test(html),!ready);assert.equal(visible(html).includes('Coding qualification pending'),!ready);assert.equal(f.calls.filter(c=>c.method==='POST').length,0);assert.equal(f.nav.getSnapshot().draft,'Exact contextual draft');}
});
test('microphone consent guidance stays accessible on the actual existing button without capture or Send',async()=>{
 const {DictationController}=await import('../src/zer0/dictation/controller');const f=fixture();let captures=0;
 const voice=new DictationController(f.nav,{capabilities:async()=>({available:true,offline:true,providerId:'apple-speech-on-device',locale:'en-US',microphone:'notDetermined',speech:'notDetermined'}),begin:()=>{captures++;throw new Error('No capture');}});await voice.refreshCapabilities();
 const html=renderToStaticMarkup(createElement(Composer,{navigation:f.nav,state:f.nav.getSnapshot(),task:f.task,taskState:f.task.getSnapshot(),input:{current:null},dictation:voice,dictationState:voice.getSnapshot()}));
 assert.match(html,/title="[^"]*macOS consent/);assert.match(html,/title="[^"]*Click microphone/);assert.doesNotMatch(visible(html),/<p[^>]*>[^<]*permission/);assert.equal(captures,0);assert.equal(f.nav.getSnapshot().draft,'');voice.dispose();
});
test('active voice and retained transcript keep their contextual outcome and secondary real Send blocker',()=>{
 const f=fixture('Keep draft');f.voice.phase='recording';f.voice.message='Listening locally…';let html=f.render();assert.match(visible(html),/Listening locally/);assert.match(html,/Additional input details/);assert.match(html,/Backend offline or lifecycle unavailable/);assert.equal(f.nav.getSnapshot().draft,'Keep draft');
 f.voice.phase='error';f.voice.message="Dictation didn't work. Try again.";html=f.render();assert.match(visible(html),/Dictation didn(?:'|&#x27;)t work\. Try again\./);assert.equal(f.nav.getSnapshot().draft,'Keep draft');
});
