import assert from 'node:assert/strict';import test from 'node:test';import type {ReactElement} from 'react';
import {ProtectedPresentation} from '../src/components/ui/protected-presentation';
import {harness,words} from './phase2dUiHarness';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
const storage={getItem:()=>null,setItem:()=>{},removeItem:()=>{}};
Object.defineProperty(globalThis,'window',{configurable:true,value:{location:{hash:""},innerWidth:1440,localStorage:storage,sessionStorage:storage,addEventListener(){},removeEventListener(){}}});
const {ZER0Shell}=await import('../src/zer0/ZER0Shell');const sa=await import('../src/lib/zeroos/studioAccess');
let sessionId='s1',allowed=true;globalThis.fetch=async input=>{const url=String(input);if(url.endsWith('/session'))return Response.json({});if(url.endsWith('/health'))return Response.json({ok:true,service:'zeroos-supervisor-api'});if(url.includes('/identity/context'))return Response.json({data:{status:'ready',context:{account:'studio',sessionId,writer:'ok',subcontexts:{content:allowed,admin:false}}}});throw Error('unexpected synthetic request');};
type ShellProps=Parameters<typeof ZER0Shell>[0];
type Page=ReactElement<{inert?:boolean}>;
function body(props:ShellProps):Page{
 const outer=ZER0Shell(props);
 assert.equal(typeof outer.type,'function','shell provides the session-keyed component');
 const render=outer.type as (p:ShellProps)=>ReactElement<{children:Page;inert?:boolean}>;
 const content=render(outer.props);
 return content.type===ProtectedPresentation.Provider?content.props.children:content;
}
test('native same-session recheck retains the real ZER0 page inert and denial removes it',async()=>{
 const f=await conversationFixture();await sa.revalidateStudioAccess();const view=harness(()=>body({controller:f.navigation,conversationController:f.chat,buildController:f.build}));
 try{const first=view.render();assert.doesNotMatch(words(first),/Content paused/);f.navigation.setDraft('unsent native draft');sa.pauseStudioContent();const checking=view.render();assert.doesNotMatch(words(checking),/Content paused/);assert.equal(checking.props.inert,true);assert.equal(f.navigation.getSnapshot().draft,'unsent native draft');
 allowed=false;await sa.revalidateStudioAccess();assert.match(words(view.render()),/Content paused/);
 }finally{view.restore();f.dispose();allowed=true;await sa.revalidateStudioAccess();}
});
test('ZER0 controller lifetime key changes with session or denial, never for same-session checking',async()=>{
 sessionId='s1';allowed=true;await sa.revalidateStudioAccess();const view=harness(()=>ZER0Shell({}));try{const first=view.render().key;assert.ok(first);sa.pauseStudioContent();assert.equal(view.render().key,first);sessionId='s2';await sa.revalidateStudioAccess();assert.notEqual(view.render().key,first);allowed=false;await sa.revalidateStudioAccess();assert.match(String(view.render().key),/^closed-/);}finally{view.restore();allowed=true;await sa.revalidateStudioAccess();}
});
