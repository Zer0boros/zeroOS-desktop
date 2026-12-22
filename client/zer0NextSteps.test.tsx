import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {NextSteps,RemainingChecks,TestOutcome,nextSteps} from '../src/zer0/chat/BuildActivity';
import {BuildController,type BuildState} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import type {BuildRunView} from '../shared/buildObservation';

const run=(id:string,status='failed',argv=['--test','verify-heading.js']):BuildRunView=>({id,argv,state:'settled',result:{status,settlement:'confirmed_foreground',exitCode:status==='passed'?0:1,exitSignal:null,durationMs:10,stdout:'',stderr:''}});
const state=(runs:BuildRunView[],patch:Partial<BuildState>={}):BuildState=>({task:conversationView('saved',{status:'merged',active:false,runCount:runs.length}),runs,steps:[],cursor:null,stale:false,...patch} as BuildState);
const advice=(s:BuildState)=>nextSteps(s).some(text=>text.includes('fix the failing test'));

test('Run3 successful retry removes stale fix advice but retains both command receipts and historical failure',()=>{
 const s=state([run('failed'),run('retry','passed')]);
 assert.equal(advice(s),false);
 const html=renderToStaticMarkup(<><NextSteps state={s}/><TestOutcome state={s}/><RemainingChecks state={s}/></>);
 assert.match(html,/Command failed · settled/);assert.match(html,/Command exited 0 · settled/);assert.match(html,/1 test command failed/);
 assert.doesNotMatch(html,/All tests passed|functional PASS/);
});

test('only a fresh complete settled successful retry of the exact command supersedes a failure',()=>{
 const failed=run('failed'),ok=run('retry','passed');
 const cases:BuildState[]=[
  state([ok,failed]),state([failed,run('other','passed',['--test','other.js'])]),
  state([failed,run('args','passed',['verify-heading.js','--test'])]),
  state([failed,{...ok,state:'unknown'}]),state([failed,{...ok,state:'released'}]),
  state([failed,{...ok,result:{...ok.result!,settlement:'unknown'}}]),
  state([failed,{...ok,result:{...ok.result!,exitCode:1}}]),
  state([failed,ok,run('later')]),state([failed,ok],{stale:true}),
  state([failed,ok],{cursor:'more'}),
  state([failed,ok],{task:conversationView('saved',{status:'merged',runCount:3,finalSummary:'All tests passed'})}),
 ];
 for(const [i,s] of cases.entries())assert.equal(advice(s),true,`case ${i} must retain failure guidance`);
 assert.equal(advice(state([failed,ok,run('another','passed',['--test','other.js'])])),false);
});

test('paginated receipts keep canonical order when the latest RUN arrived early',async()=>{
 const f=await conversationFixture();
 const runs=[run('one','passed',['one.js']),run('two','passed',['two.js']),run('three','passed',['three.js']),run('four','passed',['four.js']),run('five','passed'),run('six')];
 let reads=0;
 const fetcher:typeof fetch=async(input)=>{
  assert.equal(new URL(String(input)).pathname,'/coding/build/task');const first=reads++===0;
  return new Response(JSON.stringify({ok:true,data:{version:1,id:'saved',revision:'r',unchanged:false,reset:first,task:conversationView('saved',{status:'merged',active:false,runCount:6,latestRun:first?runs[5]:null}),steps:[],runs:first?runs.slice(0,2):runs.slice(2),nextCursor:first?'more':null}}));
 };
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
 try{await build.selectTask('saved');assert.deepEqual(build.getSnapshot().runs.map(r=>r.id),['one','two','three','four','five','six']);assert.equal(advice(build.getSnapshot()),true);}
 finally{build.dispose();f.dispose();}
});
