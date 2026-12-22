import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {Rule} from 'postcss';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
import {NavigationController} from '../src/zer0/state/presentation';
import type {ConversationController,ConversationState} from '../src/zer0/state/conversationController';
import * as motionModule from '../src/zer0/identity/motion';
import {loadCss} from './themeTokenTestUtils';

const css=loadCss(new URL('../src/zer0/styles.css',import.meta.url).pathname);
const motion=motionModule as unknown as Record<string,(...args:never[])=>unknown>;
const need=(name:string)=>{assert.equal(typeof motion[name],'function',`motion.${name} exists`);return motion[name] as (...args:unknown[])=>unknown;};
/** Declarations of rules naming `selector`, outside reduced-motion unless asked. */
function decls(selector:string,reduced=false){
 const values:Record<string,string>={};
 css.walkRules((rule:Rule)=>{
  if(!rule.selectors.includes(selector))return;
  const inReduced=rule.parent?.type==='atrule'&&(rule.parent as {params?:string}).params==='(prefers-reduced-motion: reduce)';
  if(rule.parent?.type==='atrule'&&!inReduced)return;
  if(inReduced!==reduced)return;
  rule.each(node=>{if(node.type==='decl')values[node.prop]=node.value;});
 });
 return values;
}
const conversations={experienceForNew:'zer0',phase:'idle',selectedId:'chat-1',stale:false,workspace:{schemaVersion:5,access:'user',revision:1,currentId:'chat-1',savedAt:1,conversations:[{id:'chat-1',title:'Calculator',experience:'zer0',createdAt:1,updatedAt:1,messages:[]}]}} as unknown as ConversationState;
const base=new NavigationController().getSnapshot();
const online={...base,connection:{...base.connection,status:'online',observation:{lifecycle:'ready',acceptingAIRequests:true},error:null}} as never;

test('1 sliding task selection stays still under reduced motion; the scrolling chat row is highlighted directly',()=>{
 const html=renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} state={online}/>);
 assert.equal((html.match(/zero-selection-lens/g)??[]).length,1,'exactly one lens in the task-only sidebar');
 assert.match(html,/<aside[^>]*class="zer0-navigation[^"]*"[^>]*><span class="zero-selection-lens"/,'lens is a direct child of the scroll host');
 const withChats=renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} conversations={conversations} chat={({canNavigate:()=>true,canOpenNewChat:()=>true} satisfies Pick<ConversationController,'canNavigate'|'canOpenNewChat'>) as ConversationController} state={online}/>);
 assert.doesNotMatch(withChats,/zero-selection-lens/);
 assert.match(withChats,/class="zer0-chat-row-title"[^>]*aria-current="page"/);
 const lensSource=fs.readFileSync(new URL('../src/components/zeroos/primitives.tsx',import.meta.url),'utf8');
 assert.match(lensSource,/attributeFilter: \[[^\]]*'aria-current'[^\]]*\]/,'lens re-measures when aria-current moves');
 const sidebarSource=fs.readFileSync(new URL('../src/zer0/navigation/NavigationSidebar.tsx',import.meta.url),'utf8');
 const priority=sidebarSource.match(/const LENS_PRIORITY = '([^']+)'/)?.[1]??'';
 assert.ok(priority.startsWith('.zer0-nav-action:not(.is-primary)[aria-current="page"]'),'an open screen wins over a remembered chat');
 for(const row of ['.zer0-chat-row-title','.zer0-chat-organize-row','.zer0-recent-rows button'])assert.ok(priority.includes(row+'[aria-current="page"]'),`selected ${row} outranks New Chat`);
 assert.match(decls('.zer0-shell .zero-selection-lens').transition??'',/transform/);
 assert.match(decls('.zer0-shell .zero-selection-lens',true).transition??'',/none/);
});

test('2 composer light runs only for observed work on a verified connection',()=>{
 const composerActivity=need('composerActivity');
 assert.equal(composerActivity({connected:true,working:true}),true);
 for(const state of [{connected:true,working:false},{connected:false,working:true},{connected:false,working:false}])assert.equal(composerActivity(state),false);
 assert.match(decls('.zer0-shell .zer0-chat-field > .zer0-row-light[data-moving="true"] > rect')['animation-duration']??'',/4\.8s/,'composer light is half the orb work tempo');
 const source=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 assert.match(source,/<RowLight moving=\{activity\}/,'composer renders the shared row light from its activity prop');
});

test('3 send → stop → saved follows real state; no check for failed, cancelled, unknown or chat-only finishes',()=>{
 const sendState=need('sendState'),savedCompletion=need('savedCompletion');
 assert.equal(sendState({stoppable:true,stopping:false,saved:false}),'working');
 assert.equal(sendState({stoppable:true,stopping:true,saved:true}),'stopping');
 assert.equal(sendState({stoppable:false,stopping:false,saved:true}),'saved');
 assert.equal(sendState({stoppable:false,stopping:false,saved:false}),'idle');
 const running={id:'t1',active:true,status:'testing',saved:false};
 assert.equal(savedCompletion(running,{id:'t1',active:false,status:'merged',saved:true},false),true);
 for(const next of [{id:'t1',active:false,status:'failed',saved:false},{id:'t1',active:false,status:'cancelled',saved:false},{id:'t1',active:false,status:'review_ready',saved:false},{id:'t1',active:false,status:'merged',saved:false},{id:'t2',active:false,status:'merged',saved:true}])
  assert.equal(savedCompletion(running,next,false),false,JSON.stringify(next));
 assert.equal(savedCompletion(running,{id:'t1',active:false,status:'merged',saved:true},true),false,'stale observation never celebrates');
 assert.equal(savedCompletion({id:'t1',active:false,status:'merged',saved:true},{id:'t1',active:false,status:'merged',saved:true},false),false,'reopening a finished task is not a fresh completion');
 assert.equal(savedCompletion(null,{id:'t1',active:false,status:'merged',saved:true},false),false);
 assert.match(decls('.zer0-shell .zer0-chat-send[data-send-state="working"] .zer0-stop-glyph').animation??'',/zer0-stop-pulse/);
 assert.match(decls('.zer0-shell .zer0-chat-send[data-send-state="working"] .zer0-stop-glyph',true).animation??'',/none/);
});

test('4 theme reveal uses a supported view transition and otherwise applies immediately',()=>{
 const revealTheme=need('revealTheme'),revealOrigin=need('revealOrigin');
 assert.deepEqual(revealOrigin({left:100,top:200,width:40,height:20},{width:1000,height:800}),{x:120,y:210,radius:Math.ceil(Math.hypot(880,590))});
 const calls:string[]=[];
 const doc={startViewTransition:(update:()=>void)=>{calls.push('transition');update();return {ready:Promise.resolve()};},documentElement:{animate:()=>{calls.push('animate');}}};
 assert.equal(revealTheme(()=>calls.push('apply'),{x:1,y:1,radius:2},{doc,reducedMotion:false}),'transition');
 assert.deepEqual(calls.slice(0,2),['transition','apply']);
 calls.length=0;
 assert.equal(revealTheme(()=>calls.push('apply'),{x:1,y:1,radius:2},{doc,reducedMotion:true}),'direct');
 assert.deepEqual(calls,['apply']);
 calls.length=0;
 assert.equal(revealTheme(()=>calls.push('apply'),{x:1,y:1,radius:2},{doc:{documentElement:{}},reducedMotion:false}),'direct');
 assert.deepEqual(calls,['apply']);
 // A throwing transition API never loses the selection.
 calls.length=0;
 assert.equal(revealTheme(()=>calls.push('apply'),{x:1,y:1,radius:2},{doc:{startViewTransition:()=>{throw new Error('unsupported');},documentElement:{}},reducedMotion:false}),'direct');
 assert.deepEqual(calls,['apply']);
});

test('5 pointer glow touches only one opted-in element and clears when the pointer leaves',()=>{
 const glowPosition=need('glowPosition');
 assert.deepEqual(glowPosition({left:10,top:20},40,70),{x:'30px',y:'50px'});
 const targets=String((motionModule as unknown as {GLOW_TARGETS:string}).GLOW_TARGETS??'');
 for(const selector of ['.zer0-record-card','.zer0-context-card','.zer0-settings-group','.zer0-chat-field'])assert.ok(targets.includes(selector),selector);
 assert.ok(!targets.includes('.zer0-navigation')&&!targets.includes('body'),'no full-screen or sidebar tracking');
 const glow=decls('.zer0-shell [data-zer0-glow="true"]::after');
 assert.match(glow.background??'',/radial-gradient\([^)]*var\(--zer0-glow-x\) var\(--zer0-glow-y\)/);
 assert.ok(glow.mask||glow['-webkit-mask'],'glow is masked to the border ring');
 assert.match(decls('.zer0-shell [data-zer0-glow="true"]::after',true).display??'',/none/);
});

test('6 working text shimmers only while live and is static under reduced motion',()=>{
 const shimmer=decls('.zer0-shell .zer0-live-text');
 assert.match(shimmer.animation??'',/zer0-text-shimmer/);
 assert.match(shimmer['background-clip']??shimmer['-webkit-background-clip']??'',/text/);
 assert.match(decls('.zer0-shell .zer0-live-text',true).animation??'',/none/);
 const activity=fs.readFileSync(new URL('../src/zer0/chat/BuildTimeline.tsx',import.meta.url),'utf8');
 assert.match(activity,/className=\{kind==='working'\?'zer0-timeline-label zer0-live-text':'zer0-timeline-label'\}/,'shimmer only on the live row');
 assert.match(activity,/if\(!task\?\.active\|\|state\.stale\)return undefined;/,'the live row requires an active, non-stale task');
 const chat=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 assert.match(chat,/className=\{state\.active\.origin\.conversationId===c\?\.id\?'zer0-live-text':undefined\}/,'only this conversation\'s live reply shimmers');
});

test('one motion system: shared tempo and a single bright mover during work',()=>{
 // Orb work rail 2.4s, composer light 4.8s (2×), shimmer 2.4s: harmonic, not competing tempos.
 assert.equal(decls('.zer0-shell .zer0-orb[data-working="true"] > .zero-mark::before')['animation-duration'],'2.4s');
 assert.match(decls('.zer0-shell .zer0-live-text').animation??'',/2\.4s/);
 // While the composer carries task light, the orb halo stops breathing so only one element pulses.
 assert.match(decls('.zer0-shell .zer0-orb[data-working="true"]::before').animation??'',/none/);
});
