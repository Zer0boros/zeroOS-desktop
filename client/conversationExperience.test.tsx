import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
import {ConversationWorkspace} from '../src/zer0/chat/ConversationWorkspace';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';

test('experience selection preserves per-view drafts and never routes or cancels on navigation',async()=>{
 const f=await conversationFixture();try{
  f.navigation.setDraft('Unsent ZER0');await f.chat.setExperience('zeroos');assert.equal(f.navigation.getSnapshot().draft,'');
  f.navigation.setDraft('Unsent zeroOS');await f.chat.setExperience('zer0');assert.equal(f.navigation.getSnapshot().draft,'Unsent ZER0');
  await f.chat.setExperience('zeroos');assert.equal(f.navigation.getSnapshot().draft,'Unsent zeroOS');
  assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
  f.navigation.setDraft('Build a counter app');await f.chat.send();assert.equal(f.chat.getSnapshot().phase,'idle');
  assert.equal(f.workspace().conversations[0].experience,'zeroos');assert.equal(f.workspace().conversations[0].messages.at(-1)?.role,'assistant');
  const id=f.chat.getSnapshot().selectedId!,posts=f.calls.filter(c=>c.method==='POST').length;
  f.navigation.setDraft('Keep my follow-up');f.chat.newChat();await f.chat.setExperience('zer0');await f.chat.select(id);await f.chat.refresh();
  assert.equal(f.chat.getSnapshot().selectedId,'');assert.equal(f.navigation.getSnapshot().draft,'Unsent ZER0');
  await f.chat.setExperience('zeroos');await f.chat.select(id);assert.equal(f.navigation.getSnapshot().draft,'Keep my follow-up');assert.equal(f.workspace().conversations[0].experience,'zeroos');
  assert.equal(f.calls.filter(c=>c.method==='POST').length,posts);
 }finally{f.dispose();}
});
test('real transcript renders assistant Markdown, literal user text and inert HTML; selector exposes both descriptions',async()=>{
 const f=await conversationFixture();try{f.navigation.setDraft('## literal user');await f.chat.send();const c=f.chat.getSnapshot().workspace!.conversations[0];c.messages[1].content='## Heading\n- Item\n```js\nconst x = 1;\n```\n<script>alert(1)</script>';
 const html=renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()} build={f.build} buildState={f.build.getSnapshot()}/>);
 assert.match(html,/<h2[^>]*>Heading<\/h2>/);assert.match(html,/<p>## literal user<\/p>/);assert.match(html,/Copy answer/);assert.doesNotMatch(html,/<script>/);assert.match(html,/&lt;script&gt;/);
 const nav=renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} chat={f.chat} conversations={f.chat.getSnapshot()} controller={f.navigation} state={f.navigation.getSnapshot()}/>);
 assert.match(nav,/Create, learn and explore/);assert.match(nav,/Build, debug and ship/);
 }finally{f.dispose();}
});

import {TranscriptScrollPolicy} from '../src/zer0/chat/useTranscriptScroll';
import {harness,elements,words} from './phase2dUiHarness';
import {CopyText} from '../src/components/zeroos/CopyText';
import {MarkdownMessage} from '../src/components/zeroos/MarkdownMessage';
import type {ReactElement} from 'react';
test('scroll policy ignores polling/resize, pauses for manual reading/selection, Send targets latest',()=>{
 const p=new TranscriptScrollPolicy();assert.equal(p.update('c','m1',0,false),'jump');
 p.observe(0,1000,300);assert.equal(p.update('c','m1',0,false),'stay');assert.equal(p.update('c','m2',0,false),'unread');
 p.observe(695,1000,300);assert.equal(p.update('c','m3',0,true),'unread');assert.equal(p.update('c','m4',0,false),'jump');
 p.observe(0,1000,300);assert.equal(p.update('c','m5',1,true),'jump');assert.equal(p.update('c','m5',1,false),'stay');
});
test('answer and code Copy use exact source and report clipboard failure inline',async()=>{
 const answer='## Heading\r\n```js\r\n  const x = "<&>";\r\n\r\n```\r\n',copied:string[]=[];
 const prior=Object.getOwnPropertyDescriptor(globalThis,'navigator');Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText:async(text:string)=>{copied.push(text);}}}});
 const h=harness(()=>CopyText({text:answer}));
 try{const tree=h.render();const button=(elements(tree) as ReactElement<{onClick:()=>void}>[]).find(n=>n.type==='button')!;button.props.onClick();await new Promise(r=>setImmediate(r));assert.deepEqual(copied,[answer]);assert.match(words(h.render()),/Copied/);
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText:async()=>{throw new Error('denied');}}}});button.props.onClick();await new Promise(r=>setImmediate(r));assert.match(words(h.render()),/Copy unavailable/);
 }finally{h.restore();if(prior)Object.defineProperty(globalThis,'navigator',prior);else Reflect.deleteProperty(globalThis,'navigator');}
 const tree=MarkdownMessage({content:answer});const code=(elements(tree) as ReactElement<{code?:string}>[]).find(n=>typeof n.props.code==='string');assert.equal(code?.props.code,'  const x = "<&>";\r\n\r\n');
});
test('pending Send freezes selected experience and access-scoped Stop never selects another workspace request',async()=>{
 const f=await conversationFixture();try{f.holdRead();f.navigation.setDraft('Build my counter app');const pending=f.chat.send();for(let i=0;i<3;i++)await new Promise(r=>setImmediate(r));await f.chat.setExperience('zeroos');f.releaseRead(structuredClone(f.workspace()));await pending;assert.equal(f.workspace().conversations[0].experience,'zer0');assert.equal(f.chat.getSnapshot().phase,'consent');await f.chat.dismissConsent();const cancels=f.calls.filter(c=>c.path==='/ai-runtime/cancel').length;
 f.setRequests([{origin:{id:'foreign',access:'admin',conversationId:f.chat.getSnapshot().selectedId!,userMessageId:'m',capability:'chat',mode:'chat'},status:'running'}]);await f.chat.refresh();assert.equal(f.chat.stopTarget(),null);await f.chat.stop();assert.equal(f.calls.filter(c=>c.path==='/ai-runtime/cancel').length,cancels);
 }finally{f.dispose();}
});
