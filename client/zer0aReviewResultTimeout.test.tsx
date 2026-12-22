import assert from 'node:assert/strict';
import test,{mock} from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {BuildController} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {EndingCard,RESULT_VERIFY_TIMEOUT_MS} from '../src/zer0/review/EndingCard';
import {REVIEW_COPY} from '../src/zer0/review/reviewCopy';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {settle} from './phase2dUiHarness';
import type {BuildResultView,BuildTaskView} from '../shared/buildObservation';

/** zer0a-review follow-up: the result read in loadResult is bounded by RESULT_VERIFY_TIMEOUT_MS; nothing else is. */
const TIMED_OUT=REVIEW_COPY.ending.verify.resultReadTimedOut;
const json=(data:unknown,status=200)=>new Response(JSON.stringify(status<400?{ok:true,data}:{ok:false,error:{message:'unavailable'}}),{status});
const resultFor=(t:BuildTaskView):BuildResultView=>({version:1,taskId:t.id,revision:'rv',candidateDigest:t.bindingDigest??'d'.repeat(64),state:t.status==='merged'?'applied':'draft',directory:'/synthetic/app',files:[{path:'app/index.html',change:'created'}]});
type Held={action:string;signal:AbortSignal|null|undefined;resolve:(r:Response)=>void};

async function setup(first:BuildTaskView,others:BuildTaskView[]=[]){
 const f=await conversationFixture();const tasks=new Map([first,...others].map(t=>[t.id,t]));const held:Held[]=[];const calls:string[]=[];
 const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));
  if(u.pathname==='/coding/build/task'){const t=tasks.get(u.searchParams.get('id')!)!;return json({version:1,id:t.id,revision:`r-${t.id}-${t.status}`,unchanged:false,reset:false,task:t,steps:[],runs:[],nextCursor:null});}
  if(u.pathname==='/coding/build/result'||u.pathname.startsWith('/coding/tasks/')){const action=u.pathname.split('/').at(-1)!;calls.push(action);
   // The fake server ignores the abort signal, so a late reply can still arrive.
   return new Promise<Response>(resolve=>held.push({action,signal:init?.signal,resolve}));}
  return f.fetcher(input,init);};
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});await build.selectTask(first.id);
 const take=(action:string)=>{const i=held.findIndex(h=>h.action===action);assert.ok(i>=0,`pending ${action}`);return held.splice(i,1)[0];};
 return {f,build,held,calls,take,tasks,dispose:()=>{build.dispose();f.dispose();}};
}
const approved=()=>conversationView('t1',{status:'approved',bindingDigest:'d'.repeat(64)});

test('loadResult times out at RESULT_VERIFY_TIMEOUT_MS: unconfirmed, late reply ignored, no retry', async () => {
 mock.timers.enable({apis:['setTimeout']});const s=await setup(conversationView('t1',{status:'merged',bindingDigest:'d'.repeat(64)}));
 try{void s.build.loadResult();await settle();assert.equal(s.build.getSnapshot().resultLoading,true);
  mock.timers.tick(RESULT_VERIFY_TIMEOUT_MS-1);await settle();assert.equal(s.build.getSnapshot().resultLoading,true);assert.equal(s.build.getSnapshot().resultTimedOut??null,null);
  mock.timers.tick(1);await settle();
  let snap=s.build.getSnapshot();assert.equal(snap.resultLoading,false);assert.equal(snap.resultTimedOut,TIMED_OUT);assert.equal(snap.result??null,null);assert.equal(snap.resultError??null,null);
  const late=s.take('result');assert.equal(late.signal?.aborted,true,'the result read itself is aborted');
  late.resolve(json(resultFor(s.tasks.get('t1')!)));await settle();
  snap=s.build.getSnapshot();assert.equal(snap.result??null,null,'late reply never lands');assert.equal(snap.resultTimedOut,TIMED_OUT);
  // No automatic retry: the path-less read (ResultCard's effect) sends nothing.
  void s.build.loadResult();void s.build.loadResult();await settle();
  assert.deepEqual(s.calls,['result']);assert.equal(s.build.getSnapshot().resultLoading,false);
  // An explicit file read is the user's own action and may read again.
  void s.build.loadResult('app/index.html');await settle();assert.deepEqual(s.calls,['result','result']);
 }finally{s.dispose();mock.timers.reset();}
});

test('a late reply after a new turn (another task selected) or after Discard is dropped', async () => {
 mock.timers.enable({apis:['setTimeout']});
 const s=await setup(conversationView('t1',{status:'merged',bindingDigest:'d'.repeat(64)}),[conversationView('t2',{status:'review_ready',bindingDigest:'e'.repeat(64)})]);
 try{void s.build.loadResult();await settle();const pending=s.take('result');
  await s.build.selectTask('t2');await settle();
  pending.resolve(json(resultFor(s.tasks.get('t1')!)));await settle();
  mock.timers.tick(RESULT_VERIFY_TIMEOUT_MS);await settle();
  const snap=s.build.getSnapshot();assert.equal(snap.taskId,'t2');assert.equal(snap.result??null,null);assert.equal(snap.resultTimedOut??null,null,'the old timer cannot mark the new task');assert.equal(snap.resultLoading,false);
 }finally{s.dispose();mock.timers.reset();}
 mock.timers.enable({apis:['setTimeout']});
 const d=await setup(conversationView('t1',{status:'review_ready',bindingDigest:'d'.repeat(64)}));
 try{void d.build.loadResult();await settle();const pending=d.take('result');
  d.build.prepareAction('discard');assert.equal(d.build.getSnapshot().review?.action,'discard');
  void d.build.confirmAction();await settle();
  assert.equal(d.build.getSnapshot().resultLoading,false,'Discard fences the read at once');assert.equal(pending.signal?.aborted,true);
  pending.resolve(json(resultFor(d.tasks.get('t1')!)));await settle();assert.equal(d.build.getSnapshot().result??null,null);
  const discard=d.take('discard');assert.equal(discard.signal?.aborted,false);d.tasks.set('t1',{...d.tasks.get('t1')!,status:'discarded'});discard.resolve(json({}));await settle();
  assert.equal(d.build.getSnapshot().result??null,null);assert.equal(d.build.getSnapshot().task?.status,'discarded');
 }finally{d.dispose();mock.timers.reset();}
});

const ending=(s:{build:BuildController})=>renderToStaticMarkup(<EndingCard state={s.build.getSnapshot()} onOpenReview={()=>undefined}/>);
test('EndingCard over the real controller: pending, then Couldn’t confirm after the loadResult timeout (ResultCard retires in lane/zer0a-timeline)', async () => {
 mock.timers.enable({apis:['setTimeout']});const s=await setup(conversationView('t1',{status:'merged',bindingDigest:'d'.repeat(64)}));
 try{void s.build.loadResult();await settle();
  let out=ending(s);assert.match(out,/Checking files…/);
  mock.timers.tick(RESULT_VERIFY_TIMEOUT_MS);await settle();
  out=ending(s);
  assert.match(out,/zer0-ending-unconfirmed/);assert.match(out,/Couldn’t check the result files/);assert.doesNotMatch(out,/Checking files…|Changed files/);
  assert.doesNotMatch(out,/Saved ·|Applied ·\s*\d/,'files never shown as confirmed');
 }finally{s.dispose();mock.timers.reset();}
});

test('pin (1): approve and merge requests are never aborted or timed out by the result-read timeout', async () => {
 for(const [status,action,endpoint] of [['review_ready','review','review'],['approved','apply','merge']] as const){
  mock.timers.enable({apis:['setTimeout']});const s=await setup(conversationView('t1',{status,bindingDigest:'d'.repeat(64)}));
  try{void s.build.loadResult();await settle();
   mock.timers.tick(6000);await settle();
   s.build.prepareAction(action);assert.equal(s.build.getSnapshot().review?.action,action);
   const done=s.build.confirmAction();await settle();
   const control=s.take(endpoint);
   mock.timers.tick(RESULT_VERIFY_TIMEOUT_MS-6000);await settle();
   assert.equal(s.build.getSnapshot().resultTimedOut,TIMED_OUT,'the result read timed out');
   assert.equal(control.signal?.aborted,false,`${endpoint} not aborted`);assert.equal(s.build.getSnapshot().busy,true,`${endpoint} still in flight`);
   s.tasks.set('t1',{...s.tasks.get('t1')!,status:action==='review'?'approved':'merged'});control.resolve(json({}));await done;await settle();
   assert.equal(s.build.getSnapshot().task?.status,action==='review'?'approved':'merged');assert.equal(s.build.getSnapshot().uncertain,null);
   assert.equal(s.calls.filter(c=>c===endpoint).length,1,'sent once, never resent');
  }finally{s.dispose();mock.timers.reset();}
 }
});

test('pin (2): a post-Apply result timeout never changes the Apply outcome or re-enables Apply', async () => {
 // Merge succeeded: stays applied, with the separate unconfirmed line.
 mock.timers.enable({apis:['setTimeout']});let s=await setup(approved());
 try{s.build.prepareAction('apply');const done=s.build.confirmAction();await settle();
  s.tasks.set('t1',{...s.tasks.get('t1')!,status:'merged'});s.take('merge').resolve(json({}));await done;await settle();
  const notice=s.build.getSnapshot().notice;
  void s.build.loadResult();await settle();mock.timers.tick(RESULT_VERIFY_TIMEOUT_MS);await settle();
  const snap=s.build.getSnapshot();
  assert.equal(snap.task?.status,'merged');assert.equal(snap.uncertain,null);assert.equal(snap.notice,notice);assert.equal(snap.error,null);assert.equal(snap.resultTimedOut,TIMED_OUT);
  s.build.prepareAction('apply');assert.equal(s.build.getSnapshot().review,null,'Apply is not offered again');
  const out=ending(s);assert.match(out,/>Applied</);assert.match(out,/Couldn’t check the result files/,'separate unconfirmed line');
 }finally{s.dispose();mock.timers.reset();}
 // Merge outcome unknown: stays not confirmed; the timeout is not a failure and not a success.
 mock.timers.enable({apis:['setTimeout']});s=await setup(approved());
 try{s.build.prepareAction('apply');const done=s.build.confirmAction();await settle();
  s.take('merge').resolve(json(null,503));await done;await settle();
  const before=s.build.getSnapshot();assert.deepEqual(before.uncertain,{action:'apply',id:'t1'});
  void s.build.loadResult();await settle();mock.timers.tick(RESULT_VERIFY_TIMEOUT_MS);await settle();
  const snap=s.build.getSnapshot();
  assert.deepEqual(snap.uncertain,{action:'apply',id:'t1'});assert.equal(snap.notice,before.notice);assert.equal(snap.error,before.error);assert.equal(snap.task?.status,'approved');assert.equal(snap.resultTimedOut,TIMED_OUT);
  s.build.prepareAction('apply');assert.equal(s.build.getSnapshot().review,null,'Apply stays disabled while the outcome is unknown');
  assert.equal(s.calls.filter(c=>c==='merge').length,1,'merge never resent');
  assert.match(ending(s),/Couldn’t check the result files/);assert.doesNotMatch(ending(s),/Applied|Review and apply/);
 }finally{s.dispose();mock.timers.reset();}
});
