import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
import {TaskController} from '../src/zer0/state/taskController';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
import {revalidateStudioAccess,studioAccess} from '../src/lib/zeroos/studioAccess';

// Exercise the signed-in shell. The disconnected shell does not mount a chat.
test.beforeEach(async t=>{
 const mock=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
  switch(new URL(String(input)).pathname){
   case '/session':return new Response(null,{status:204});
   case '/health':return Response.json({ok:true,service:'zeroos-supervisor-api'});
   case '/identity/context':return Response.json({data:{status:'ready',context:{account:'studio',sessionId:'fixture-consent',writer:'ok',subcontexts:{content:true,admin:false}}}});
   default:throw new Error('Unexpected request in shell setup');
  }
 });
 try{await revalidateStudioAccess();assert.equal(studioAccess.get().phase,'allowed');}
 finally{mock.mock.restore();}
});

// Reintroducing the chat-mounted area inspector must fail in Coding mode;
// removing Settings or contextual consent must also fail these rendered flows.
for(const mode of ['zer0','zeroos'] as const){
 for(const screen of ['task','history','search'] as const){
  test(`${mode} ${screen}: new and selected chats omit the obsolete area panel and retain Settings`,async()=>{
   const f=await conversationFixture();
   try{
    await f.chat.setExperience(mode);f.navigation.setScreen(screen);
    const task=new TaskController(f.navigation);
    const render=()=>renderToStaticMarkup(<ZER0Shell controller={f.navigation} taskController={task} conversationController={f.chat} buildController={f.build}/>);
    const check=()=>{
     const before=f.calls.length,html=render();
     assert.doesNotMatch(html,/Working area access|Read current area/);
     assert.match(html,/aria-label="Settings"/);
     assert.match(html,/>Refresh conversation<\/button>/);
     if(screen==='task'&&mode==='zer0')assert.match(html,/class="zer0-composer-access zer0-permissions"/,'Coding Permissions shortcut retained');
     assert.equal(f.calls.length,before,'rendering never reads or changes permissions');
    };
    check();
    f.navigation.setDraft('Hello');await f.chat.send();
    assert.ok(f.chat.getSnapshot().selectedId);check();
   }finally{f.dispose();}
  });
 }
}

test('Coding first-use consent remains contextual after the persistent inspector is removed',async()=>{
 const f=await conversationFixture();
 try{
  f.setRouteV2({version:2,proposal:{version:2,route:'build',reason:'Explicit build'},status:'needs-area-consent',peRevision:0,defaults:{parentPath:'/synthetic/zeroOS Workspaces',limits:{budgetBytes:1024**3,freeFloorBytes:10*1024**3,maxLocations:256}}});
  f.navigation.setDraft('Build a counter app');await f.chat.send();
  const before=f.calls.filter(c=>c.method==='POST').length;
  const html=renderToStaticMarkup(<ZER0Shell controller={f.navigation} taskController={new TaskController(f.navigation)} conversationController={f.chat} buildController={f.build}/>);
  assert.doesNotMatch(html,/Working area access|Read current area/);
  assert.match(html,/aria-label="Default folder for Coding sessions"/);
  assert.match(html,/>Use suggested folder<\/button>/);
  assert.match(html,/>Choose folder…<\/button>/);
  assert.match(html,/<label><input type="checkbox"[^>]*>Use this location for future chats and save their files automatically<\/label>/);
  assert.equal(f.chat.getSnapshot().managed?.status,'needs-area-consent');
  assert.equal(f.calls.filter(c=>c.method==='POST').length,before,'displaying consent grants nothing');
  assert.equal(f.calls.filter(c=>c.path==='/coding/managed-area'&&c.method==='POST').length,0);
 }finally{f.dispose();}
});
