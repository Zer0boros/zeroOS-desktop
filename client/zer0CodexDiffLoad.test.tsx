/** Codex pass: "View changes" root cause. A second candidate read while one was in flight returned at once with no
 * diff, so the Review panel concluded "Changes couldn't be loaded" and never read again. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fixture,envelope,review,ENTRIES} from './zer0aGates.fixture';
import {candidateReadOutcome} from '../src/zer0/gates/ReviewPanel';
import type {NavigationController} from '../src/zer0/state/presentation';

test('a second loadDiff while the candidate read is in flight joins it: one request, and both callers see the diff',async()=>{
 let release:(()=>void)|null=null;
 const f=await fixture(undefined,call=>{if(call.path==='/coding/build/candidate')return new Promise<Response>(r=>{release=()=>r(envelope({id:'task_a',revision:'c1',text:review(ENTRIES),nextCursor:null,totalChars:1,reset:true}));});});
 const first=f.build.loadDiff(),second=f.build.loadDiff();
 let secondDone=false;void second.then(()=>{secondDone=true;});
 await new Promise(r=>setTimeout(r,5));
 assert.equal(secondDone,false,'the second caller waits for the read in flight');
 release!();await second;await first;
 const s=f.build.getSnapshot();
 assert.ok(s.diff.includes('app/index.html'));assert.equal(s.diffRevision,'c1');assert.equal(s.diffError??null,null);
 assert.equal(f.calls.filter(c=>c.path==='/coding/build/candidate').length,1);
});
test('a failed candidate read records diffError; a later read clears it',async()=>{
 let fail=true;
 const f=await fixture(undefined,call=>{if(call.path==='/coding/build/candidate'&&fail)return envelope('Result unavailable.',409);});
 await f.build.loadDiff();
 assert.equal(f.build.getSnapshot().diffError,'Result unavailable.');
 fail=false;await f.build.loadDiff();
 assert.equal(f.build.getSnapshot().diffError,null);assert.ok(f.build.getSnapshot().diff.length>0);
});
test('panel outcome: a read that never landed is dropped (read again), not "couldn\u2019t be loaded"',()=>{
 const task={id:'t',bindingDigest:'d',candidateRecorded:true,status:'merged',active:false} as never;
 assert.equal(candidateReadOutcome({task,revision:'r',diffCursor:null,diffRevision:null,diffError:null},'t:d'),'dropped');
 assert.equal(candidateReadOutcome({task,revision:'r',diffCursor:null,diffRevision:'c1',diffError:null},'t:d'),'ok');
 assert.equal(candidateReadOutcome({task,revision:'r',diffCursor:null,diffRevision:null,diffError:'x'},'t:d'),'failed');
 assert.equal(candidateReadOutcome({task,revision:'r',diffCursor:'more',diffRevision:'c1',diffError:null},'t:d'),'failed');
 assert.equal(candidateReadOutcome({task,revision:'r',diffCursor:null,diffRevision:'c1',diffError:null},'t:other'),'dropped');
});
test('the candidate read gets the result-read bound (the server verifies the result first), and the panel shows no raw error inline',()=>{
 const client=fs.readFileSync(new URL('../src/zer0/api/buildClient.ts',import.meta.url),'utf8');
 assert.match(client,/candidate\(id:string[^\n]*undefined,signal,RESULT_VERIFY_TIMEOUT_MS\+5000\)/);
 const panel=fs.readFileSync(new URL('../src/zer0/gates/ReviewPanel.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(panel,/changesUnavailable\}\{state\.error/);
});

test('going offline during a candidate read clears diffLoading so the panel does not spin',async()=>{
 let release:(()=>void)|null=null;
 const f=await fixture(undefined,call=>{if(call.path==='/coding/build/candidate')return new Promise<Response>(r=>{release=()=>r(envelope({id:'task_a',revision:'c1',text:review(ENTRIES),nextCursor:null,totalChars:1,reset:true}));});});
 try{
  const pending=f.build.loadDiff();
  await new Promise(r=>setTimeout(r,5));
  assert.equal(f.build.getSnapshot().diffLoading,true,'the read is in flight');
  const nav=(f.build as unknown as {navigation:NavigationController}).navigation;
  const real=nav.getSnapshot.bind(nav);
  nav.getSnapshot=()=>({...real(),connection:{...real().connection,status:'offline'}});
  (f.build as unknown as {observe:()=>void}).observe();
  assert.equal(f.build.getSnapshot().diffLoading,false,'offline clears diffLoading so a later read can run');
  release!();
  await pending;
  assert.equal(f.build.getSnapshot().diffLoading,false);
 }finally{f.build.dispose();}
});

test('an already-read diff renders immediately and reloads when the same candidate is invalidated',async()=>{
 const {createElement}=await import('react');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const {ReviewPanel}=await import('../src/zer0/gates/ReviewPanel');
 const {harness,settle}=await import('./phase2dUiHarness');
 const f=await fixture();
 try{
  await f.build.loadDiff();
  let opened:string|null=null;
  const props=()=>({
   state:f.build.getSnapshot(),gates:f.gates,build:f.build,
   filePanel:{canOpen:()=>true,open:(_state:unknown,path:string)=>{opened=path;return true;}},
  });
  const html=()=>renderToStaticMarkup(createElement(ReviewPanel,props()));
  const reads=()=>f.calls.filter(c=>c.path==='/coding/build/candidate').length;
  assert.match(html(),/data-path="app\/index.html"/);
  assert.match(html(),/aria-label="Open code for app\/index.html"/);
  assert.doesNotMatch(html(),/Loading changes|Open code for app\/old.css/);
  const h=harness(()=>{
   const panel=ReviewPanel(props()) as NonNullable<ReturnType<typeof ReviewPanel>>;
   const render=panel.type as (props:typeof panel.props)=>React.ReactElement;
   return render(panel.props);
  });
  try{
   const {elements}=await import('./phase2dUiHarness');
   const {ReviewFileCard}=await import('../src/zer0/gates/ReviewPanel');
   const code=elements(h.render()).find(element=>element.type===ReviewFileCard&&
    (element.props as unknown as {path:string}).path==='app/index.html');
   (code?.props as unknown as {onOpenCode:()=>void}).onOpenCode();
   assert.equal(opened,'app/index.html');
   h.flush();assert.equal(reads(),1,'no reread of a complete verified diff');
   f.state.task={...f.state.task,status:'failed'};
   await f.build.refresh();
   assert.equal(f.build.getSnapshot().diffRevision,null,'failed candidate projection invalidated the previous read');
   assert.equal(f.build.getSnapshot().task?.bindingDigest,f.state.task.bindingDigest,'candidate key stayed put');
   h.render();h.flush();await settle();
   assert.equal(reads(),2,'the open panel reads the new observation even under the same candidate key');
   assert.match(html(),/data-path="app\/index.html"/);
   assert.doesNotMatch(html(),/Loading changes/);
  }finally{h.restore();}
 }finally{f.build.dispose();}
});
