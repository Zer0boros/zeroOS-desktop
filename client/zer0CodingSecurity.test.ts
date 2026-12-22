import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DraftActivity,ResultCard} from '../src/zer0/chat/ConversationWorkspace';
import {BuildController} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {settle,harness,elements,words} from './phase2dUiHarness';
import {SECURITY_V2_DETAILS,SECURITY_LIMITATION,type CodingSecurityView} from '../shared/codingSecurity';
const result={version:1 as const,taskId:'security-task',revision:'exact-result',candidateDigest:'digest',state:'draft' as const,directory:'/synthetic',files:[{path:'index.html',change:'updated' as const}]};
const view:CodingSecurityView={version:2,access:'user',conversationId:'chat',resultRevision:'exact-result',report:{version:2,kind:'coding-security-advisory',sessionId:'session',reportId:'report',sha256:'hash',identity:{taskId:'security-task',projectId:'project-1',submission:{version:1,sha256:'s'},bindingDigest:'digest',contentDigest:'c',fingerprint:'f',requestId:'request'},checkSetVersion:2,coverage:{entries:1,images:1,rules:[]},outcome:'findings',findings:[{ruleId:'huggingface-token',entryIndex:0,side:'after',line:1,severity:'warning',detail:SECURITY_V2_DETAILS['huggingface-token']}],limitation:SECURITY_LIMITATION}};
async function fixture(advisoryCancel=false){
 const f=await conversationFixture(),posts:object[]=[];let response=view,currentResult=result,refusal=false,hold=false,release!:(r:Response)=>void;
 f.setHead(conversationView('security-task',{status:'review_ready',bindingDigest:'digest',draft:{id:'draft',revision:1,access:'user',conversationId:'chat',headId:'security-task'}}));
 const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));if(u.pathname==='/coding/build/result')return new Response(JSON.stringify({ok:true,data:currentResult}));if(advisoryCancel&&u.pathname==='/coding/tasks/cancel'){const head=build.getSnapshot().task!;f.setHead({...head,active:false});return new Response(JSON.stringify({ok:true,data:{id:head.id}}));}if(u.pathname==='/coding/build/security-check'){posts.push(JSON.parse(String(init?.body)));if(refusal)return new Response(JSON.stringify({ok:false,error:{message:'Internal synthetic token must not appear'}}),{status:409});if(hold)return new Promise<Response>(r=>{release=r;});return new Response(JSON.stringify({ok:true,data:response}));}return f.fetcher(input,init);};
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});build.setConversationMode(true);await build.selectTask('security-task');await build.loadResult();
 return {...f,build,posts,refuse:()=>{refusal=true;},changeResult:()=>{currentResult={...result,revision:'changed'};},set:(r:CodingSecurityView)=>{response=r;},hold:()=>{hold=true;},release:()=>release(new Response(JSON.stringify({ok:true,data:response}))),dispose:()=>{build.dispose();f.dispose();}};
}
const render=(f:Awaited<ReturnType<typeof fixture>>)=>renderToStaticMarkup(React.createElement(DraftActivity,{build:f.build,state:f.build.getSnapshot()}));
test('explicit Security button renders safe source location and no-findings is not PASS',async()=>{
 const f=await fixture(),h=harness(()=>ResultCard({build:f.build,state:f.build.getSnapshot()}));
 try{assert.equal(f.posts.length,0);const button=elements(h.render()).find(e=>e.type==='button'&&words(e)==='Security check');assert.ok(button);button.props.onClick!();await settle();assert.match(render(f),/Hugging-Face-token-shaped/);assert.match(render(f),/Entry 1.*after.*line 1/);
 f.set({...view,report:{...view.report,outcome:'no_findings',findings:[]}});await f.build.requestSecurityCheck();assert.match(render(f),/data-evidence="noResults"[^>]*><span[^>]*aria-label="No problems found">–</);assert.doesNotMatch(render(f),/data-evidence="done"[^>]*><span[^>]*aria-label="No patterns found"/);
 }finally{h.restore();f.dispose();}
});
test('three active refreshes preserve pending and Stop; settled Stop rejects late reply',async()=>{
 const f=await fixture();let pending:Promise<void>|undefined;
 try{f.hold();pending=f.build.requestSecurityCheck();await settle();f.setHead({...f.build.getSnapshot().task!,active:true});
  for(let i=0;i<3;i++){await f.build.refresh();assert.match(render(f),/Stop security check/);assert.match(render(f),/Checking security…/);assert.doesNotMatch(render(f),/Waiting for the next recorded action|The model is generating/);}
  const card=elements(DraftActivity({build:f.build,state:f.build.getSnapshot()})).find(e=>e.type===ResultCard);assert.ok(card);const h=harness(()=>ResultCard((card as React.ReactElement<React.ComponentProps<typeof ResultCard>>).props));
  try{const stop=elements(h.render()).find(e=>e.type==='button'&&words(e)==='Stop security check');assert.ok(stop);stop.props.onClick!();await settle();}finally{h.restore();}
  f.release();await pending;assert.equal(f.build.getSnapshot().security,null);assert.equal(f.build.getSnapshot().securityPending,false);
 }finally{f.dispose();if(pending){f.release();await pending;}}
});
test('navigation, mode removal, foreign identity, source drift and refusal never attach findings',async()=>{
 for(const change of ['navigate','mode','identity','source','refusal']as const){const f=await fixture();try{
  if(change==='identity')f.set({...view,conversationId:'foreign'});
  if(change==='source')f.changeResult();
  if(change==='refusal')f.refuse();
  if(change==='navigate'||change==='mode'){f.hold();const pending=f.build.requestSecurityCheck();await settle();if(change==='navigate')f.build.clearSelection();else f.build.setConversationMode(false);f.release();await pending;}
  else await f.build.requestSecurityCheck();
  assert.equal(f.build.getSnapshot().security,null);assert.ok(!JSON.stringify(f.build.getSnapshot().securityError).includes('synthetic token'));
 }finally{f.dispose();}}
});
test('shared ordinary Chat mode cannot dispatch Security and normal Build/Review progress stays independent',async()=>{
 const f=await fixture();try{
 f.build.setConversationMode(false);await f.build.requestSecurityCheck();assert.equal(f.posts.length,0);assert.equal(f.build.canCheckSecurity(),false);
 f.setHead({...f.build.getSnapshot().task!,status:'generating',active:true});await f.build.refresh();assert.match(render(f),/class="zer0-live-label zer0-live-text" role="status" aria-live="polite">Thinking</,'Codex pass (A2): the live line says what ZER0 is doing');assert.doesNotMatch(render(f),/Checking draft security|Stop security check/);
 }finally{f.dispose();}
});
test('S5-1: after Security Stop settles, the draft result reloads and Review/Security become available again',async()=>{
 // Real Coding cancel during Security only aborts the advisory reservation; the review_ready task stays current.
 const f=await fixture(true);let pending:Promise<void>|undefined;const card=()=>ResultCard({build:f.build,state:f.build.getSnapshot()}),h=harness(card);
 try{f.hold();pending=f.build.requestSecurityCheck();await settle();f.setHead({...f.build.getSnapshot().task!,active:true});await f.build.refresh();h.render();h.flush();await settle();
  assert.equal(f.build.getSnapshot().securityPending,true);
  await f.build.stopCurrent();f.release();await pending;pending=undefined;
  for(let i=0;i<4;i++){h.render();h.flush();await settle();}
  const s=f.build.getSnapshot();assert.equal(s.securityPending,false);assert.equal(s.security,null);assert.equal(s.securityError,'Security check stopped; no current report.');
  assert.ok(s.result,'verified draft result must be available again without a manual read');assert.equal(f.build.canCheckSecurity(),true);assert.equal(f.build.canReviewAdvisory(),true);
  const buttons=elements(h.render()).filter(e=>e.type==='button');assert.equal(buttons.find(e=>words(e)==='Security check')?.props.disabled,false);assert.equal(buttons.find(e=>words(e)==='Review')?.props.disabled,false);
 }finally{h.restore();if(pending){f.release();await pending;}f.dispose();}
});
