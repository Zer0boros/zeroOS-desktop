import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {ConversationProjects} from '../src/zer0/navigation/ConversationProjects';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
import {harness,elements,settle,words} from './phase2dUiHarness';

async function panel(experienceForNew:'zer0'|'zeroos'='zer0',loseAttachResponse=false) {
 const f=await conversationFixture(),old=globalThis.fetch;
 const calls:{path:string;body?:Record<string,unknown>}[]=[];
 let revoked=false,attached=false;
 globalThis.fetch=async(url,init)=>{
  const path=new URL(String(url)).pathname;
  const body=init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({path,body});
  if(path==='/coding/scoped-access'&&body?.op==='revoke')revoked=true;
  if(path==='/projects/sources'&&body?.op==='attach'){
   attached=true;
   if(loseAttachResponse)throw new Error('Reply interrupted');
  }
  const data=path==='/projects'?{revision:5,projects:[{id:'p1',state:'active',name:'Cedar',sourceLinks:attached?[{id:'s1',codingProjectId:'f1',label:'North'}]:[]}]}:
   path==='/coding/status'?{projects:[{id:'f1',name:'North',realPath:'/approved/north',allowedRoots:[],approvalScope:revoked?null:'active'}]}:
   path==='/coding/scoped-access'?{peRevision:7,revokedProjectIds:[],bindings:[],locations:[{id:'loc',kind:'recursive-parent',directory:{path:'/approved'},revokedAt:revoked?1:null}]}:
   path==='/coding/scoped-save'?{peRevision:7,consents:[{locationId:'loc',revokedAt:null}]}:{};
  return Response.json({ok:true,data});
 };
 const props={chat:f.chat,state:{...f.chat.getSnapshot(),experienceForNew},build:f.build,buildState:f.build.getSnapshot(),online:true,initialProjectId:'p1'};
 const h=harness(()=>ConversationProjects(props));
 const button=(label:string)=>elements(h.render()).find(e=>e.type==='button'&&words(e).trim().replace(/\s+/g,' ')===label);
 const click=async(label:string)=>{
  const el=button(label);
  assert.ok(el?.props.onClick&&!el.props.disabled,label);
  el.props.onClick();
  await settle();
 };
 const dispose=()=>{h.restore();globalThis.fetch=old;f.dispose();};
 try{h.render();h.flush();await settle();}catch(err){dispose();throw err;}
 return {calls,button,click,dispose,view:()=>words(h.render())};
}
test('Projects never offers rejected folder grants, enrollment or automatic save changes',async()=>{
 const f=await conversationFixture();
 try{
  const html=renderToStaticMarkup(<ConversationProjects chat={f.chat} state={f.chat.getSnapshot()} build={f.build} buildState={f.build.getSnapshot()} online/>);
  assert.doesNotMatch(html,/Approve parent access|Parent folder path|Enter a project path|Add a folder on this computer|Use project in approved location/);
  assert.match(html,/Coding chat/);
  assert.match(html,/Settings/);
 }finally{f.dispose();}
 const p=await panel();
 try{
  assert.doesNotMatch(p.view(),/Approve parent access|Add a folder on this computer|Disable automatic saving|Automatic local-version saving/);
  assert.equal(p.calls.some(c=>c.body),false);
 }finally{p.dispose();}
});
test('Projects attaches already approved folders, preserves source actions and does not repeat writes on refresh',async()=>{
 const p=await panel();
 try{
  await p.click('Attach approved folder to Cedar');
  assert.ok(p.button('Detach')&&p.button('Set primary'));
  assert.equal(p.button('Attach approved folder to Cedar'),undefined);
  await p.click('Refresh Coding access');
  const writes=p.calls.filter(c=>c.body);
  assert.equal(writes.length,1);
  assert.equal(writes[0].path,'/projects/sources');
  assert.deepEqual(writes[0].body,{version:1,operationId:writes[0].body?.operationId,op:'attach',codingProjectId:'f1',projectId:'p1',expectedRevision:5});
  assert.ok(p.calls.filter(c=>c.path==='/coding/status').length>=3);
 }finally{p.dispose();}
});
test('Projects revokes an existing scope and no longer offers it for attachment after refresh',async()=>{
 const p=await panel();
 try{
  assert.ok(p.button('Attach approved folder to Cedar'));
  await p.click('Revoke scope');
  await p.click('Refresh Coding access');
  assert.match(p.view(),/Revoked/);
  assert.equal(p.button('Revoke scope'),undefined);
  assert.equal(p.button('Attach approved folder to Cedar'),undefined);
  assert.deepEqual(p.calls.filter(c=>c.body),[{path:'/coding/scoped-access',body:{version:1,op:'revoke',locationId:'loc',expectedPeRevision:7}}]);
 }finally{p.dispose();}
});
test('Ordinary Chat keeps organizational Projects with no Coding access reads or controls',async()=>{
 const p=await panel('zeroos');
 try{
  await p.click('Refresh Projects and access');
  assert.match(p.view(),/Cedar/);
  assert.ok(p.button('Create Project'));
  assert.doesNotMatch(p.view(),/Folders & access|Revoke scope|Attach approved folder/);
  assert.ok(p.calls.every(c=>c.path==='/projects'&&!c.body));
 }finally{p.dispose();}
});

test('A lost attachment response blocks further changes until a read and does not replay the attachment',async()=>{
 const p=await panel('zer0',true);
 try{
  await p.click('Attach approved folder to Cedar');
  assert.ok(p.button('Attach approved folder to Cedar')?.props.disabled);
  assert.ok(p.button('Revoke scope')?.props.disabled);
  await p.click('Refresh Coding access');
  assert.ok(p.button('Detach')&&!p.button('Detach')?.props.disabled);
  assert.equal(p.button('Attach approved folder to Cedar'),undefined);
  assert.deepEqual(p.calls.filter(c=>c.body).map(c=>c.path),['/projects/sources']);
 }finally{p.dispose();}
});
