import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {Rule} from 'postcss';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
import {ZER0Orb} from '../src/zer0/identity/ZER0Orb';
import {NavigationController} from '../src/zer0/state/presentation';
import type {ConversationController,ConversationState} from '../src/zer0/state/conversationController';
import * as settingsDrawer from '../src/zer0/context/SettingsDrawer';
import {loadCss} from './themeTokenTestUtils';
import {palette,contrast,composite} from './zer0ThemeTestUtils';

const css=loadCss(new URL('../src/zer0/styles.css',import.meta.url).pathname);
const conversations={experienceForNew:'zer0',phase:'idle',selectedId:'',stale:false,workspace:{schemaVersion:5,access:'user',revision:1,currentId:'',savedAt:1,conversations:[]}} as unknown as ConversationState;
const chat=({canNavigate:()=>true,canOpenNewChat:()=>true} satisfies Pick<ConversationController,'canNavigate'|'canOpenNewChat'>) as ConversationController;
const base=new NavigationController().getSnapshot();
const online={...base,connection:{...base.connection,status:'online',observation:{lifecycle:'ready',acceptingAIRequests:true},error:null}} as never;
const offline={...base,connection:{...base.connection,status:'offline',observation:null,error:null}} as never;
const sidebar=(state:never,working?:boolean)=>renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} conversations={conversations} chat={chat} state={state} working={working}/>);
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

test('the Ø orb stays visible beside the experience selector and Project navigation',()=>{
 const html=sidebar(online);
 assert.match(html,/class="zer0-orb"/);
 assert.match(html,/zer0-experience-selector/);
 const hidden:string[]=[];
 css.walkRules((rule:Rule)=>{if(rule.selectors.some(s=>/\.zer0-orb$/.test(s))&&rule.nodes.some(n=>n.type==='decl'&&n.prop==='display'&&n.value==='none'))hidden.push(rule.selector);});
 assert.deepEqual(hidden,[],'no rule may hide the sidebar orb');
 assert.notEqual(decls('.zer0-nav-brand:has(.zer0-experience-selector) > .zer0-orb').display,'none');
});

test('orb motion follows verified connection; task motion only during observed work',()=>{
 assert.match(sidebar(online),/data-moving="true" data-working="false"/);
 assert.match(sidebar(online,true),/data-moving="true" data-working="true"/);
 // Unverified connection never shows ambient or task motion, even if a stale task flag remains.
 assert.match(sidebar(offline,true),/data-moving="false" data-working="false"/);
 assert.match(renderToStaticMarkup(<ZER0Orb moving={false} working/>),/data-moving="false" data-working="false"/);
 // Ambient halo breathes only while connected; work speeds the existing rail, never invents progress.
 assert.match(decls('.zer0-shell .zer0-orb[data-moving="true"]::before').animation??'',/zer0-orb-breathe/);
 assert.equal(decls('.zer0-shell .zer0-orb::before').animation,undefined);
 assert.ok(decls('.zer0-shell .zer0-orb[data-working="true"] > .zero-mark::before')['animation-duration']);
 assert.match(decls('.zer0-shell .zer0-orb::before',true).animation??'',/none/);
});

test('themes visibly tint surfaces, sidebar and borders while keeping text readable',()=>{
 for(const mode of ['dark','light'] as const){
  const steel=palette('steel',mode),green=palette('green',mode),ember=palette('ember',mode),blue=palette('grok',mode);
  for(const key of ['--zer0-bg','--zer0-surface','--zer0-raised','--zer0-border']){
   const values=new Set([steel,green,ember,blue].map(p=>p.tokens[key]));
   assert.equal(values.size,4,`${mode} ${key} must differ between themes`);
  }
  for(const p of [steel,green,ember,blue]){
   const bg=composite(p.colors.bg,[0,0,0,1]);
   assert.ok(contrast(p.colors.text,bg)>=7,`${p.appearance}/${mode} text on bg`);
   assert.ok(contrast(p.colors.secondary,composite(p.colors.surface,bg))>=4.5,`${p.appearance}/${mode} secondary on surface`);
  }
 }
 assert.match(decls('.zer0-shell .zer0-navigation')['background-image']??'',/--zer0-tint|skin-dim/);
});

type Box={left:number;top:number;right:number;bottom:number};
function fakeDialog(confirming=false){
 const box:Box={left:100,top:100,right:500,bottom:500};
 const dialog={getBoundingClientRect:()=>box,querySelector:(s:string)=>confirming&&s.includes('.zer0-access-confirm')?{}:null};
 return dialog;
}
const event=(dialog:object,x:number,y:number,target:object=dialog)=>({target,currentTarget:dialog,clientX:x,clientY:y,prevented:false,preventDefault(){this.prevented=true;}});

test('Settings closes from its backdrop and Escape but not from inside clicks or pending confirmations',()=>{
 const settingsDismissal=(settingsDrawer as unknown as {settingsDismissal:(close:()=>void)=>{onPointerDown:(e:never)=>void;onClick:(e:never)=>void;onCancel:(e:never)=>void;onClose:()=>void}}).settingsDismissal;
 assert.equal(typeof settingsDismissal,'function','Settings exposes its dismissal policy');
 let closed=0;const onClose=()=>{closed++;};
 const dialog=fakeDialog(),d=settingsDismissal(onClose);
 // A click inside the panel padding targets the dialog element but stays inside its box.
 d.onPointerDown(event(dialog,120,120) as never);d.onClick(event(dialog,120,120) as never);assert.equal(closed,0);
 // A drag that starts inside (e.g. text selection) and ends on the backdrop does not close.
 d.onPointerDown(event(dialog,200,200,{}) as never);d.onClick(event(dialog,20,20) as never);assert.equal(closed,0);
 d.onPointerDown(event(dialog,20,20) as never);d.onClick(event(dialog,20,20) as never);assert.equal(closed,1);
 const escape=event(dialog,0,0);d.onCancel(escape as never);assert.equal(escape.prevented,true);assert.equal(closed,2);
 // A native close (e.g. a forced second Escape) keeps React state in sync.
 d.onClose();assert.equal(closed,3);
 const guarded=fakeDialog(true),g=settingsDismissal(onClose);
 g.onPointerDown(event(guarded,20,20) as never);g.onClick(event(guarded,20,20) as never);
 const guardedEscape=event(guarded,0,0);g.onCancel(guardedEscape as never);
 assert.equal(guardedEscape.prevented,true);assert.equal(closed,3,'pending confirmation keeps Settings open');
});

test('Close Settings stays reachable while Settings content scrolls',()=>{
 const header=decls('.zer0-shell .zer0-settings > header');
 assert.equal(header.position,'sticky');assert.equal(header.top,'0');
 assert.ok(header.background||header['background-color'],'sticky header is opaque enough to read over content');
 assert.equal(decls('.zer0-shell .zer0-settings').padding,'0');
});
