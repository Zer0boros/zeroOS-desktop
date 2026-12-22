import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DraftActivity,ResultCard} from '../src/zer0/chat/ConversationWorkspace';
import {BuildController} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {harness,elements,words,settle} from './phase2dUiHarness';
const result={version:1 as const,taskId:'review-task',revision:'exact-result',candidateDigest:'digest',state:'draft' as const,directory:'/synthetic',files:[{path:'index.html',change:'updated' as const}]};
const view={version:1,access:'user',conversationId:'chat',resultRevision:'exact-result',report:{version:1,kind:'coding-review-advisory',identity:{taskId:'review-task',projectId:'project-1',submission:{version:1,sha256:'s'},candidate:{bindingDigest:'digest',contentDigest:'c',fingerprint:'f'},evidenceDigest:'e',ownerSnapshotDigest:'o'},risk:{level:'MEDIUM'},evidenceSufficiency:{meaningfulTests:'unverified',finalCandidateApplicability:'unverified'},outcome:'findings',findings:[{severity:'medium',explanation:'Greeting missing',location:{path:'index.html',side:'after',line:1},evidence:[{source:'checks',index:0}],validation:'references_valid_only'}],limitation:'Advisory only. No findings is not PASS.'},references:[{text:'<p>Changed</p>',evidence:[{source:'checks',index:0,label:'Whitespace',outcome:'recorded_ok',detail:'Recorded check only'}]}]};
async function fixture(){
 const f=await conversationFixture(),posts:object[]=[];let response=view,currentResult=result,refusal=false,hold=false,release!:(r:Response)=>void;
 f.setHead(conversationView('review-task',{status:'review_ready',bindingDigest:'digest',draft:{id:'draft',revision:1,access:'user',conversationId:'chat',headId:'review-task'}}));
 const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));if(u.pathname==='/coding/build/result')return new Response(JSON.stringify({ok:true,data:currentResult}));if(u.pathname==='/coding/build/advisory-review'){posts.push(JSON.parse(String(init?.body)));if(refusal)return new Response(JSON.stringify({ok:false,error:{message:'REVIEW_MODEL_UNAVAILABLE'}}),{status:409});if(hold)return new Promise<Response>(r=>{release=r;});return new Response(JSON.stringify({ok:true,data:response}));}return f.fetcher(input,init);};
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});build.setConversationMode(true);await build.selectTask('review-task');await build.loadResult();
 return {...f,build,posts,refuse:()=>{refusal=true;},changeResult:()=>{currentResult={...result,revision:'changed'};},set:(r:typeof view)=>{response=r;},hold:()=>{hold=true;},release:()=>release(new Response(JSON.stringify({ok:true,data:response}))),dispose:()=>{build.dispose();f.dispose();}};
}
test('Review is explicit; result renders advisory text, exact source and evidence references; empty is not PASS',async()=>{
 const f=await fixture(),h=harness(()=>ResultCard({build:f.build,state:f.build.getSnapshot()}));try{
  const tree=h.render();h.flush();assert.equal(f.posts.length,0);const button=elements(tree).find(e=>e.type==='button'&&words(e)==='Review');assert.ok(button,'explicit advisory Review action');button.props.onClick!();await settle();
  const html=renderToStaticMarkup(React.createElement(ResultCard,{build:f.build,state:f.build.getSnapshot()}));assert.match(html,/Greeting missing/);assert.match(html,/index.html/);assert.match(html,/after.*1/);assert.match(html,/Whitespace/);assert.equal(f.posts.length,1);assert.deepEqual(f.posts[0],{version:1,id:'review-task',access:'user',conversationId:'chat',revision:'exact-result',candidateDigest:'digest'});
  f.set({...view,report:{...view.report,outcome:'no_findings',findings:[]},references:[]});await f.build.requestAdvisoryReview();assert.match(renderToStaticMarkup(React.createElement(ResultCard,{build:f.build,state:f.build.getSnapshot()})),/No notes.*not PASS/);
 }finally{h.restore();f.dispose();}
});
test('navigation, Stop and mode removal discard pending or completed advisory results without approval posts',async()=>{
 const f=await fixture();try{f.hold();const pending=f.build.requestAdvisoryReview();await settle();assert.equal(f.build.canStop(),true);await f.build.stopCurrent();f.release();await pending;assert.equal(f.build.getSnapshot().advisory,null);
  const next=f.build.requestAdvisoryReview();await settle();f.build.clearSelection();f.release();await next;assert.equal(f.build.getSnapshot().advisory,null);assert.equal(f.build.getSnapshot().taskId,null);
  await f.build.selectTask('review-task');await f.build.loadResult();f.build.setConversationMode(false);assert.equal(f.build.canReviewAdvisory(),false);await f.build.requestAdvisoryReview();assert.equal(f.posts.length,2);
 }finally{f.dispose();}
});
test('unavailable model, mismatched identity and changed result cannot display an advisory',async()=>{
 for(const defect of ['unavailable','identity','source'] as const){const f=await fixture();try{
  if(defect==='unavailable')f.refuse();
  if(defect==='identity')f.set({...view,conversationId:'another-chat'});
  if(defect==='source')f.changeResult();
  await f.build.requestAdvisoryReview();assert.equal(f.build.getSnapshot().advisory,null);assert.match(f.build.getSnapshot().advisoryError!,defect==='unavailable'?/MODEL_UNAVAILABLE/:/stale|another/);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(ResultCard,{build:f.build,state:f.build.getSnapshot()})),/Greeting missing/);
 }finally{f.dispose();}}
});

test('DraftActivity retains Review status and Stop after an active refresh without Build progress',async()=>{
 const f=await fixture();let pending:Promise<void>|undefined;
 try{
  f.hold();pending=f.build.requestAdvisoryReview();await settle();
  f.setHead({...f.build.getSnapshot().task!,active:true});await f.build.refresh();
  const state=f.build.getSnapshot();assert.equal(state.task!.active,true);assert.equal(state.advisoryPending,true);
  const html=renderToStaticMarkup(React.createElement(DraftActivity,{build:f.build,state}));
  assert.match(html,/Stop review/);assert.match(html,/Reviewing this draft…/);
  assert.doesNotMatch(html,/Waiting for the first recorded action|Waiting for the next recorded action|Working out the next step/);
  const recorded=renderToStaticMarkup(React.createElement(DraftActivity,{build:f.build,state:{...state,steps:[{n:1,action:'READ',path:'index.html',outcome:'confirmed',summary:'Read complete file.'}]}}));
  assert.doesNotMatch(recorded,/Waiting for the next recorded action/);assert.match(recorded,/index.html/);
  const card=elements(DraftActivity({build:f.build,state})).find(e=>e.type===ResultCard);
  assert.ok(card,'composed draft retains the result card');
  const h=harness(()=>ResultCard((card as React.ReactElement<React.ComponentProps<typeof ResultCard>>).props));
  try{const stop=elements(h.render()).find(e=>e.type==='button'&&words(e)==='Stop review');assert.ok(stop);stop.props.onClick!();await settle();}finally{h.restore();}
  assert.equal(f.build.getSnapshot().advisoryPending,false);f.release();await pending;
  assert.equal(f.build.getSnapshot().advisory,null);assert.equal(f.posts.length,1);
 }finally{f.dispose();if(pending){f.release();await pending;}}
});
test('DraftActivity retains normal active Build progress when no Review is pending',async()=>{
 const f=await fixture();try{
  f.setHead({...f.build.getSnapshot().task!,active:true,status:'generating'});await f.build.refresh();
  const state=f.build.getSnapshot();assert.ok(!state.advisoryPending);
  const html=renderToStaticMarkup(React.createElement(DraftActivity,{build:f.build,state}));
  const recorded=renderToStaticMarkup(React.createElement(DraftActivity,{build:f.build,state:{...state,steps:[{n:1,action:'READ',path:'index.html',outcome:'confirmed',summary:'Read complete file.'}]}}));
  assert.match(recorded,/<summary>Read 1 file<\/summary>/);
  assert.match(recorded,/Read index.html/);
  assert.doesNotMatch(html,/No action recorded yet/,'working state lives in the pinned status line');assert.doesNotMatch(html,/Stop review|Reviewing this draft/);
 }finally{f.dispose();}
});
