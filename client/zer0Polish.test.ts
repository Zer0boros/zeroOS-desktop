import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {ExecutionDetail} from '../src/zer0/api/productTypes';
import {NavigationController} from '../src/zer0/state/presentation';
import {createPresentation} from '../src/zer0/presentation';
import {ConversationStream} from '../src/zer0/stage/ConversationStream';
import {SettingsDrawer} from '../src/zer0/context/SettingsDrawer';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
const html=(component:React.ElementType,props:object)=>renderToStaticMarkup(React.createElement(component,props));
const execution:ExecutionDetail={executionId:'ce_fixture',threadId:'wt_fixture',turnId:'wu_fixture',threadRevision:1,requestText:'A long request\n<literal> & text '.repeat(120),phase:'terminal',outcome:'completed',publicationAcknowledged:true,previousExecutionId:null,selection:{provider:'fixture',model:'fixture',runtime:'fixture',mode:'coding',maxTokens:100,temperature:0},budget:{generations:1,tools:2,checks:0,pendingAccess:0,dispatchDeadline:1},answer:'Public answer\n<literal> & text '.repeat(120),pause:null,live:false,stopTarget:null,historyInert:false,workspaceIsolated:false,scopeBlocked:false,recovery:{callerSettled:true,workspaceAction:null,checkBlocked:false,requiresOwnerReview:false},pendingAccess:null};
// A completed-looking badge on unacknowledged/stale/recovery history would falsely convey success.
test('outcome styling cannot imply success for stale, unacknowledged or recovery records',async()=>{
 const {executionTone}=await import('../src/zer0/stage/ConversationStream');
 assert.equal(executionTone(execution,false),'success');
 assert.equal(executionTone(execution,true),'warning');
 assert.equal(executionTone({...execution,publicationAcknowledged:false},false),'warning');
 assert.equal(executionTone({...execution,recovery:{...execution.recovery,requiresOwnerReview:true}},false),'warning');
 assert.equal(executionTone({...execution,historyInert:true},false),'warning');
 assert.equal(executionTone({...execution,outcome:'failed'},false),'failure');
 assert.equal(executionTone({...execution,outcome:'interrupted_uncertain'},false),'warning');
 assert.equal(executionTone({...execution,phase:'running',outcome:null,publicationAcknowledged:false},false),'running');
});
// Collapsing diagnostics must not truncate or interpret Owner/public text or remove recovery facts.
test('long literal conversation stays complete with named articles and discoverable diagnostics',()=>{
 const markup=html(ConversationStream,{detail:execution,stale:false});
 assert.match(markup,/aria-label="Your request"/);assert.match(markup,/aria-label="ZER0 public answer"/);
 assert.equal((markup.match(/A long request/g)??[]).length,120);
 assert.equal((markup.match(/Public answer/g)??[]).length,120);
 assert.match(markup,/&lt;literal&gt; &amp; text/);assert.doesNotMatch(markup,/<literal>/);
 assert.match(markup,/<details[^>]*>[\s\S]*?<summary>Execution details<\/summary>/);
 assert.match(markup,/Publication:.*acknowledged/);assert.match(markup,/Your review required:.*false/);
});
// Disclosure of secondary detail must never hide microphone/Speech permission status or the click instruction.
test('compact Settings keeps dictation permission facts visible and technical diagnostics discoverable',()=>{
 const markup=html(SettingsDrawer,{connection:new NavigationController().getSnapshot().connection,readiness:null,loading:false,presentation:createPresentation(1080),onClose(){},onToggleNavigation(){},onToggleContext(){},onReconnect(){},dictation:{phase:'idle',message:'',displaced:null,insertion:null,capability:{available:true,offline:true,providerId:'apple-speech-on-device',locale:'en-US',microphone:'authorized',speech:'authorized'}}});
 const section=markup.match(/<section[^>]*aria-label="Local dictation"[\s\S]*?<\/section>/)?.[0];assert.ok(section);
 const visible=section.split('<details')[0];
 for(const label of ['Offline capability','Microphone permission','Speech permission','authorized','Click','finish'])assert.ok(visible.includes(label),label);
 assert.match(markup,/<summary>Connection diagnostics<\/summary>/);assert.match(markup,/http:\/\/127.0.0.1:8787/);
 assert.match(markup,/<summary>Privacy and capture limits<\/summary>/);assert.match(markup,/No cloud fallback/);
 assert.doesNotMatch(markup,/Switch model|Auto-approve|type="checkbox"/);
});
// Screen-reader current-page indication must follow navigation, not a decorative selection guess.
test('main navigation identifies only the selected page for assistive technology',()=>{
 const controller=new NavigationController();controller.setScreen('history');
 const markup=html(NavigationSidebar,{controller,state:controller.getSnapshot(),compact:false,overlay:false,onToggle(){}});
 const buttons=markup.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)??[];
 const selected=buttons.filter(b=>b.includes('aria-current="page"'));
 assert.equal(selected.length,1);assert.match(selected[0],/aria-label="History"/);
});
// Text colour edits that break WCAG AA small-text contrast should fail independently of their exact hue.
test('actual theme text tokens maintain AA contrast on every stable surface',async()=>{
 const {palettes,contrast}=await import('./zer0ThemeTestUtils');
 for(const {appearance,mode,colors} of palettes())for(const fg of ['text','secondary','accent-text','success','warning','failure'])for(const bg of ['bg','surface','raised']){
  assert.ok(contrast(colors[fg],colors[bg])>=4.5,`${appearance}/${mode}: ${fg} on ${bg}`);
 }
});
