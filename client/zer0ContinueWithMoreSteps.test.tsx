/**
 * B11 Continue with N more steps (Screens web): offer on step-budget when
 * task.continueWithMoreSteps.offered; POST moreSteps; Design ACCEPT copy with {n};
 * no tries-left meter.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DraftActivity} from '../src/zer0/chat/ConversationWorkspace';
import {BuildReviewDialog} from '../src/zer0/build/BuildWorkspace';
import {BuildController} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import type {BuildTaskView} from '../shared/buildObservation';
import {failureView,failureActionLabel,type FailureAction} from '../src/zer0/gates/failureModel';
import {runFailureAction} from '../src/zer0/gates/FailureCard';
import {createReviewGates,ReviewGatesContext} from '../src/zer0/gates/reviewGates';
import {GATES_COPY as T} from '../src/zer0/gates/gatesCopy';

const offer=(n=20,max=200)=>({offered:true as const,defaultSteps:n,maxSteps:max});
const failed=(patch:Partial<BuildTaskView>={})=>conversationView('t1',{status:'failed',active:false,bindingDigest:null,stopReason:'step_budget',...patch});

async function harness(task:BuildTaskView){
 const posts:{path:string;body:unknown}[]=[];
 const f=await conversationFixture();
 const fetcher:typeof fetch=async(input,init)=>{
  const u=new URL(String(input));
  if(u.pathname==='/coding/build/task'){
   return new Response(JSON.stringify({ok:true,data:{version:1,id:task.id,revision:'r1',unchanged:false,reset:true,task,steps:[],runs:[],nextCursor:null}}));
  }
  if(init?.method==='POST'){
   const body=init.body?JSON.parse(String(init.body)):undefined;
   posts.push({path:u.pathname,body});
   if(u.pathname==='/coding/tasks/continue'){
    if((body as {fail?:boolean})?.fail)return new Response(JSON.stringify({ok:false,error:{message:'raw server boom'}}),{status:500});
    return new Response(JSON.stringify({ok:true,data:{id:task.id}}));
   }
  }
  return f.fetcher(input,init);
 };
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
 await build.selectTask(task.id);
 const gates=createReviewGates(build);
 const html=()=>renderToStaticMarkup(<ReviewGatesContext.Provider value={gates}><DraftActivity build={build} state={build.getSnapshot()}/></ReviewGatesContext.Provider>);
 return {f,build,gates,html,posts};
}

test('B11: offer Continue with N when continueWithMoreSteps.offered; hide when absent',()=>{
 const offered=failureView(failed({continueWithMoreSteps:offer(20)}),{canContinue:false,canContinueWithMoreSteps:true})!;
 assert.equal(offered.reasonKey,'step_budget');
 assert.equal(offered.reason,'The task reached its step limit.');
 assert.equal(offered.primary,'continue-more-steps');
 assert.equal(offered.continueMoreSteps,20);
 assert.equal(failureActionLabel('continue-more-steps',20),'Continue with 20 more steps');
 assert.equal(failureActionLabel('continue-more-steps',7),'Continue with 7 more steps');
 assert.ok(!offered.secondary.includes('continue'),'interruption Continue stays separate');
 assert.ok(offered.secondary.includes('review-anyway'));
 assert.ok(offered.secondary.includes('try-again'));
 assert.ok(offered.secondary.includes('discard'));

 const absent=failureView(failed(),{canContinue:false,canContinueWithMoreSteps:false})!;
 assert.equal(absent.primary,'review-anyway');
 assert.ok(![absent.primary,...absent.secondary].includes('continue-more-steps' as FailureAction));
 assert.equal(absent.continueMoreSteps,undefined);

 const gated=failureView(failed({continueWithMoreSteps:offer(20)}),{canContinue:false,canContinueWithMoreSteps:false})!;
 assert.ok(![gated.primary,...gated.secondary].includes('continue-more-steps' as FailureAction),'controller gate required');
 const noField=failureView(failed(),{canContinue:false,canContinueWithMoreSteps:true})!;
 assert.ok(![noField.primary,...noField.secondary].includes('continue-more-steps' as FailureAction),'no offer without continueWithMoreSteps field');
});

test('B11: Design copy, confirm uses defaultSteps, no tries meter',async()=>{
 const task=failed({continueWithMoreSteps:offer(20)});
 const {f,build,html}=await harness(task);
 try{
  const out=html();
  assert.match(out,/data-reason="step_budget"/);
  assert.match(out,/The task reached its step limit\./);
  assert.match(out,/>Continue with 20 more steps</);
  assert.doesNotMatch(out,/tries left|remaining.?tries|tries-left|remainingTries/i);
  assert.equal(T.continueWithMoreSteps(20),'Continue with 20 more steps');
  assert.equal(T.continueWithMoreStepsConfirm(20),'Continue with 20 more steps?');
  assert.equal(T.continueWithMoreStepsError,"Continue isn't working. Contact your Admin.");

  const v=failureView(build.getSnapshot().task,{canContinue:build.canContinue(),canContinueWithMoreSteps:build.canContinueWithMoreSteps()})!;
  runFailureAction('continue-more-steps',v.repairPrompt,build,null);
  assert.equal(build.getSnapshot().review?.action,'continue-more-steps');
  assert.equal(build.getSnapshot().review?.moreSteps,20);
  const dialog=renderToStaticMarkup(<BuildReviewDialog controller={build} state={build.getSnapshot()}/>);
  assert.match(dialog,/Continue with 20 more steps\?/);
  assert.doesNotMatch(dialog,/tries left|remaining.?tries/i);
 }finally{f.dispose();build.dispose();}
});

test('B11: confirm POSTs moreSteps; errors become Admin one-liner',async()=>{
 const task=failed({continueWithMoreSteps:offer(12)});
 const {f,build,posts}=await harness(task);
 try{
  assert.equal(build.canContinue(),false,'step_budget Continue-with-N does not require interruption');
  assert.equal(build.canContinueWithMoreSteps(),true);
  build.prepareAction('continue-more-steps');
  assert.equal(build.getSnapshot().review?.moreSteps,12);
  await build.confirmAction();
  const cont=posts.find(p=>p.path==='/coding/tasks/continue');
  assert.ok(cont,'POST /coding/tasks/continue');
  assert.deepEqual(cont!.body,{id:'t1',confirm:true,moreSteps:12});
  assert.equal(build.getSnapshot().error,null);
 }finally{f.dispose();build.dispose();}
});

test('B11: refused Continue-with-N shows Admin one-liner, never raw server text',async()=>{
 const task=failed({continueWithMoreSteps:offer(20)});
 const posts:{path:string;body:unknown}[]=[];
 const f=await conversationFixture();
 const fetcher:typeof fetch=async(input,init)=>{
  const u=new URL(String(input));
  if(u.pathname==='/coding/build/task'){
   return new Response(JSON.stringify({ok:true,data:{version:1,id:task.id,revision:'r1',unchanged:false,reset:true,task,steps:[],runs:[],nextCursor:null}}));
  }
  if(init?.method==='POST'&&u.pathname==='/coding/tasks/continue'){
   posts.push({path:u.pathname,body:init.body?JSON.parse(String(init.body)):undefined});
   return new Response(JSON.stringify({ok:false,error:{message:'raw server boom'}}),{status:400});
  }
  return f.fetcher(input,init);
 };
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
 await build.selectTask(task.id);
 try{
  build.prepareAction('continue-more-steps');
  await build.confirmAction();
  assert.equal(build.getSnapshot().error,"Continue isn't working. Contact your Admin.");
  assert.doesNotMatch(build.getSnapshot().error??'',/raw server/);
  assert.equal(posts.length,1);
 }finally{f.dispose();build.dispose();}
});

test('B11: interruption Continue unchanged; no offer without continueWithMoreSteps',async()=>{
 const interrupted=conversationView('t2',{status:'failed',active:false,interruption:true,bindingDigest:null});
 const v=failureView(interrupted,{canContinue:true,canContinueWithMoreSteps:false})!;
 assert.equal(v.primary,'continue');
 assert.equal(failureActionLabel('continue'),'Continue');
 assert.ok(![v.primary,...v.secondary].includes('continue-more-steps' as FailureAction));

 const {f,build,html}=await harness(failed({stopReason:'protocol_invalid'}));
 try{
  assert.doesNotMatch(html(),/Continue with \d+ more steps/);
  assert.equal(build.canContinueWithMoreSteps(),false);
  build.prepareAction('continue-more-steps');
  assert.equal(build.getSnapshot().review,null,'prepare refused when not offered');
 }finally{f.dispose();build.dispose();}
});
