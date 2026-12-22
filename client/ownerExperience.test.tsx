import {establishAttachmentSession} from './fixtures/attachmentStudioSession';
import assert from 'node:assert/strict';
import test from 'node:test';
test.before(establishAttachmentSession);
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
import {TaskController} from '../src/zer0/state/taskController';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {DraftActivity} from '../src/zer0/chat/ConversationWorkspace';

test('whole empty ordinary Chat removes recovery, Coding rail, duplicate navigation and extra views',async()=>{
 const f=await conversationFixture();try{f.chat.setExperience('zeroos');const html=renderToStaticMarkup(<ZER0Shell controller={f.navigation} taskController={new TaskController(f.navigation)} conversationController={f.chat} buildController={f.build} onOpenSplit={()=>{}} onOpenWindow={()=>{}}/>);
 assert.doesNotMatch(html,/Restored work|Inspect verified temporary restore|Open in split view|Open in new window|>Preview<|>Tests<|>Context<|>Open Projects<|>Default<|\+ Section/);
 assert.match(html,/Ask zeroOS anything/);assert.match(html,/aria-label="Create Project"/);assert.match(html,/aria-label="Projects"/);assert.match(html,/aria-label="Pinned"/);assert.match(html,/aria-label="Recents"/);
 }finally{f.dispose();}
});
test('generating draft announces work without inventing file edits or test results',async()=>{
 const f=await conversationFixture();try{const task=conversationView('task-secret-id',{status:'generating',active:true,stepCount:0});const state={...f.build.getSnapshot(),task};const html=renderToStaticMarkup(<DraftActivity build={f.build} state={state}/>);assert.match(html,/Writing changes/);assert.doesNotMatch(html,/Tests · not run/);assert.match(html,/role="status">Writing changes/);assert.match(html,/Stop/);
 assert.doesNotMatch(html,/Updated file|task-secret-id|Tests ·|Ran tests/);
 }finally{f.dispose();}
});
test('ready draft counts the blocked attempt, shows no tests ran and hides internal diagnostics',async()=>{
 const f=await conversationFixture();try{const task=conversationView('task',{status:'review_ready',stepCount:2});const state={...f.build.getSnapshot(),task,steps:[{n:1,action:'WRITE',path:'app/index.html',outcome:'confirmed' as const,summary:'WRITE confirmed.'},{n:2,action:'RUN',outcome:'refused' as const,summary:'BUILD_RUN_PATH synthetic refusal'}]};const html=renderToStaticMarkup(<DraftActivity build={f.build} state={state}/>);assert.match(html,/Draft ready/);assert.equal((html.match(/1 attempt blocked/g)??[]).length,1);
 assert.match(html,/Tests[\s\S]{0,80}none run/);
 assert.doesNotMatch(html,/BUILD_RUN_PATH|Ran tests|Tests · [1-9]/);
 }finally{f.dispose();}
});

import {sidebarChats} from '../src/zer0/navigation/ConversationOrganizer';
import type {Conversation} from '../src/lib/zeroos/types';
test('simplified lists retain chats in hidden sections and do not mutate organization',()=>{
 const rows:Conversation[]=[{id:'hidden',title:'Still accessible',sectionId:'custom',pinned:false,createdAt:1,updatedAt:2,messages:[]},{id:'pinned',title:'Pin',sectionId:'another',pinned:true,createdAt:1,updatedAt:1,messages:[]}];const before=JSON.stringify(rows);assert.deepEqual(sidebarChats(rows,'recent').map(c=>c.id),['hidden','pinned']);assert.equal(JSON.stringify(rows),before);
});

import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
test('mode selector changes visible history while retaining immutable chat experience',async()=>{
 const f=await conversationFixture();try{await f.chat.setExperience('zeroos');f.navigation.setDraft('Hello');await f.chat.send();assert.equal(f.chat.getSnapshot().workspace?.conversations[0].experience,'zeroos');await f.chat.setExperience('zer0');const state=f.chat.getSnapshot();const html=renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} chat={f.chat} conversations={state}/>);assert.match(html,/<summary>ZER0 /);assert.match(html,/Mode · history and new chats/);assert.equal(state.selectedId,'');assert.equal(state.workspace!.conversations.length,0);assert.equal(f.workspace().conversations[0].experience,'zeroos');}finally{f.dispose();}
});

test('attempted failed command retains a visible warning outside Activity details',async()=>{
 const f=await conversationFixture();try{const task=conversationView('task',{runCount:1});const state={...f.build.getSnapshot(),task,runs:[{id:'run-fail',argv:['--test','app/check.test.js'],state:'settled',result:{status:'failed',settlement:'confirmed_foreground',exitCode:1,exitSignal:null,durationMs:40,stdout:'',stderr:'synthetic failing test',tests:{status:'failed',current:true,counts:{tests:1,passed:0,failed:1,skipped:0,todo:0,cancelled:0}}}}]};const html=renderToStaticMarkup(<DraftActivity build={f.build} state={state as Parameters<typeof DraftActivity>[0]['state']}/>);
 const visible=html.replace(/<details\b[\s\S]*?<\/details>/gu,'').replace(/<[^>]*>/gu,'');
 assert.match(visible,/1 failed/);assert.doesNotMatch(visible,/Tests · none run|Tests · results unavailable/);
 }finally{f.dispose();}
});
import {ConversationProjects} from '../src/zer0/navigation/ConversationProjects';
import {harness,elements} from './phase2dUiHarness';
test('contextual creation request is consumed once; a later Project mount does not reopen it',async()=>{
 const f=await conversationFixture(),old=globalThis.fetch;globalThis.fetch=(async()=>new Response(JSON.stringify({ok:true,data:{version:4,revision:0,projects:[]}}))) as typeof fetch;
 let pending=1,handled=0;const props=()=>({chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot(),online:true,createRequested:pending,onCreateHandled:()=>{handled++;pending=0;}});let view=harness(()=>ConversationProjects(props()));try{view.render();view.flush();assert.equal(handled,1);assert.ok(elements(view.render()).some(e=>(e.props as {open?:boolean}).open===true));view.restore();view=harness(()=>ConversationProjects(props()));view.render();view.flush();assert.equal(handled,1);assert.ok(elements(view.render()).some(e=>(e.props as {open?:boolean}).open===false));}finally{view.restore();globalThis.fetch=old;f.dispose();}
});

test('failed drafts display a next step without exposing raw backend diagnostics',async()=>{const f=await conversationFixture();try{const task=conversationView('failure',{status:'failed',error:{what:'Draft failed.',why:'SOURCE_REASON_EVIDENCE',change:'Inspect retained bytes.',verify:'Recheck source.'}});const html=renderToStaticMarkup(<DraftActivity build={f.build} state={{...f.build.getSnapshot(),task}}/>);assert.match(html,/role="status">Draft didn’t finish/);assert.match(html,/Tell ZER0 what to fix/);assert.doesNotMatch(html,/SOURCE_REASON_EVIDENCE|Saved in /);}finally{f.dispose();}});
