import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DraftActivity,ConversationWorkspace,draftPhase} from '../src/zer0/chat/ConversationWorkspace';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {ConversationController} from '../src/zer0/state/conversationController';
import {BuildController} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import type {BuildTaskView,BuildResultView} from '../shared/buildObservation';
import type {BuildSaveView} from '../shared/contracts/managedAutoSave';
/** Run58 owner-visible automatic-save wording is derived from Coding observations only. */
async function view(task:BuildTaskView,result:BuildResultView|null=null){
 const f=await conversationFixture();
 const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));if(u.pathname==='/coding/build/result')return new Response(JSON.stringify(result?{ok:true,data:result}:{ok:false,error:{message:'unavailable'}}));if(u.pathname!=='/coding/build/task')return f.fetcher(input,init);
  return new Response(JSON.stringify({ok:true,data:{version:1,id:task.id,revision:'r1',unchanged:false,reset:true,task,steps:[],runs:[],nextCursor:null}}));};
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});await build.selectTask(task.id);if(result)await build.loadResult();
 return {f,build,html:()=>renderToStaticMarkup(<DraftActivity build={build} state={build.getSnapshot()}/>)};
}
const save=(state:BuildSaveView['state'],detail:string|null=null):BuildSaveView=>({authorization:'standing-consent',state,reason:state==='refused'?'authority':state==='failed'||state==='unknown'?'source-drift':null,detail});
const applied:BuildResultView={version:1,taskId:'auto-task',revision:'r',candidateDigest:'d'.repeat(64),state:'applied',directory:'/synthetic/zeroOS Workspaces/zer0-abc',files:[{path:'app/index.html',change:'created'}]};

test('verified automatic save says Saved, offers Show in Finder and keeps tests NOT RUN honest',async()=>{
 const {f,build,html}=await view(conversationView('auto-task',{status:'merged',save:save('saved'),savedVersion:{commit:'a'.repeat(40),parent:'b'.repeat(40),tree:'c'.repeat(40)},runCount:0}),applied);
 try{const out=html();assert.equal(draftPhase(build.getSnapshot()),'Saved to your folder');assert.equal((out.match(/Saved to your folder/g)??[]).length,1);assert.doesNotMatch(out,/Saved files|Saved automatically to/);assert.match(out,/data-status="saved"/);assert.match(out,/>Show in Finder<\/button>/);assert.match(out,/<strong>Tests<\/strong> · <span>none run<\/span>/);assert.doesNotMatch(out,/Tests · passed|All tests pass/i);assert.doesNotMatch(out,/Applied files|Review changes|Reviewed/);assert.doesNotMatch(out,/asc_|asa_|task_/);}finally{f.dispose();build.dispose?.();}
});
test('in-progress, refused, failed and unknown outcomes are distinct and never claim Saved',async()=>{
 const cases:[BuildTaskView,string,RegExp][]= [
  [conversationView('t1',{status:'review_ready',active:true,save:save('saving')}),'Saving to your folder',/Saving to your folder/],
  [conversationView('t2',{status:'review_ready',save:save('refused','Automatic saving is not currently allowed for this folder.')}),'Draft ready · not saved yet',/Draft ready · not saved yet/],
  [conversationView('t3',{status:'failed',save:save('failed','Applied target differs.')}),'Save failed',/Save failed/],
  [conversationView('t4',{status:'failed',save:save('unknown')}),'Save unconfirmed',/Save unconfirmed/],
 ];
 for(const [task,phase,text] of cases){const {f,build,html}=await view(task);try{assert.equal(draftPhase(build.getSnapshot()),phase);if(!task.active){const out=html();assert.match(out,text);assert.doesNotMatch(out,/Saved files|Saved automatically to/);}}finally{f.dispose();build.dispose?.();}}
});
test('manual drafts keep existing Review/Apply wording',async()=>{
 const {f,build,html}=await view(conversationView('manual',{status:'review_ready'}));try{const out=html();assert.equal(draftPhase(build.getSnapshot()),'Draft ready');assert.match(out,/Review changes/);assert.doesNotMatch(out,/automatic/i);}finally{f.dispose();build.dispose?.();}
});
test('one-time first-file setup resumes the same turn without enabling automatic saving',async()=>{
 const f=await conversationFixture(),locations:unknown[]=[];
 const chat=new ConversationController(f.navigation,f.build,new ConversationClient(async(input,init)=>{
  if(new URL(String(input)).pathname!=='/coding/working-folder/location')return f.fetcher(input,init);
  locations.push({method:init?.method,body:JSON.parse(String(init?.body))});
  return Response.json({ok:true,data:{cancelled:false,name:'Test folder'}});
 }));
 try{
  await chat.refresh();
  const consent={version:2 as const,proposal:{version:2 as const,route:'build' as const,reason:'Build'},status:'needs-area-consent' as const};
  f.setRouteV2(consent);f.navigation.setDraft('Build a timer');await chat.send();
  const html=renderToStaticMarkup(<ConversationWorkspace chat={chat} state={chat.getSnapshot()} build={f.build} buildState={f.build.getSnapshot()}/>);
  assert.match(html,/>Use suggested folder<\/button>/);
  assert.match(html,/Use this location for future chats and save their files automatically/);
  assert.equal(locations.length,0);
  f.setRouteV2({...consent,status:'admitted'});
  await chat.chooseFirstWorkingLocation('suggested',false);
  const routes=f.calls.filter(c=>c.path==='/conversations/route');
  assert.equal(routes.length,2);assert.deepEqual(routes[1].body,routes[0].body);
  assert.deepEqual(locations,[{method:'POST',body:{...routes[0].body,source:'suggested',remember:false}}]);
  assert.ok(f.calls.every(c=>c.path!=='/coding/managed-autosave'&&!(c.method==='POST'&&c.path==='/coding/managed-area')));
 }finally{chat.dispose();f.dispose();}
});

test('no client path can request server automatic saving',async()=>{
 const {ConversationClient}=await import('../src/zer0/api/conversationClient');
 assert.equal('changeManagedAutoSave' in ConversationClient.prototype,false);assert.equal('managedAutoSave' in ConversationClient.prototype,false);
 const {ConversationController}=await import('../src/zer0/state/conversationController');assert.equal(ConversationController.prototype.allowManaged.length,2,'allowManaged takes no autoSave flag');
});
test('this client negotiates Build observation version 3 on every observation GET',async()=>{
 const urls:string[]=[];const fetcher:typeof fetch=async input=>{urls.push(String(input));return new Response(JSON.stringify({ok:true,data:{}}));};
 const client=new BuildClient(fetcher);await client.catalog();await client.catalog('c1');await client.task('t1');await client.candidate('t1');await client.result('t1','app');
 assert.equal(urls.length,5);for(const url of urls)assert.equal(new URL(url).searchParams.get('observationVersion'),'3',url);
});
test('an unsettled save hides Review changes and offers the existing interruption disposition',async()=>{
 const {f,build,html}=await view(conversationView('stuck',{status:'review_ready',save:save('unknown'),dispositionAvailable:true}));
 try{const out=html();assert.doesNotMatch(out,/Review changes/);assert.match(out,/Review interruption/);assert.match(out,/Save unconfirmed/);}finally{f.dispose();build.dispose?.();}
});
