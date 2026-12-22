import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {review,ENTRIES,fixture,envelope} from './zer0aGates.fixture';
import {DiffSeenTracker,shortDigest} from '../src/zer0/gates/reviewFlow';
import {createReviewGates,ReviewGatesContext} from '../src/zer0/gates/reviewGates';
import {parseCandidateReview,computeLineDiff,diffCandidateReview} from '../src/zer0/gates/reviewAdapter';
import {APPLY_MODE,AUTO_APPLY_OFFERED} from '../src/zer0/gates/applyMode';
import {ReviewPresence,reviewDraftKey,reviewSurface} from '../src/zer0/gates/reviewPresence';
import {ReviewFileCard,ReviewPanel,ReviewPrimary,reviewFolderName} from '../src/zer0/gates/ReviewPanel';
import {GATES_COPY} from '../src/zer0/gates/gatesCopy';


test('candidate review (HSE contract via the adapter) parses added, changed and deleted files with exact before/after text',()=>{
 const parsed=parseCandidateReview(review(ENTRIES));
 assert.ok(parsed.complete);assert.equal(parsed.malformed,false);
 assert.deepEqual(parsed.files.map(f=>f.path),['app/index.html','app/new.js','app/old.css']);
 assert.equal(parsed.files[0].before,ENTRIES[0].before);assert.equal(parsed.files[0].after,ENTRIES[0].after);
 assert.equal(parsed.files[1].before,null);assert.equal(parsed.files[1].after,'export const a=1;','no-newline marker is honoured');
 assert.equal(parsed.files[2].after,null);
 assert.deepEqual(diffCandidateReview(review(ENTRIES)).files.map(f=>f.diff.status),['M','A','D']);
 assert.equal(parseCandidateReview('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,1 @@\n-only one\n').complete,false,'short hunks are never complete');
 assert.equal(parseCandidateReview('free text').malformed,true);
});

test('diffSeenDigest needs every changed file rendered, deletions included, and resets on a new digest',()=>{
 const seen=new DiffSeenTracker();let events=0;seen.subscribe(()=>events++);
 seen.begin('d1',['a','b','gone']);seen.markShown('d1','a');seen.markShown('d1','b');
 assert.equal(seen.getSnapshot(),null,'a deleted file not yet shown blocks seen');
 seen.markShown('other','gone');assert.equal(seen.getSnapshot(),null,'a card shown for another digest never counts');
 seen.markShown('d1','gone');assert.equal(seen.getSnapshot(),'d1');assert.ok(seen.seenFor('d1'));
 seen.begin('d2',['a','b','gone']);assert.equal(seen.getSnapshot(),null,'digest change goes back to Review');
 seen.begin('d3',[]);assert.equal(seen.getSnapshot(),null,'an incomplete or empty read is never seen');
 assert.ok(events>=2);
});

test('apply mode ships as visible Review; the consent form offers no auto-apply',()=>{
 assert.equal(APPLY_MODE,'review');assert.equal(AUTO_APPLY_OFFERED,false);
 assert.equal(shortDigest('abcdef0123456789'),'abcdef0');
});

test('Review panel opens by itself once per draft on the desktop rail only, and is a sheet under 1,100 px',()=>{
 const p=new ReviewPresence();
 assert.equal(p.takeAutoOpen('task_a','compact'),false);assert.equal(p.takeAutoOpen('task_a','drawer'),false);
 assert.equal(p.takeAutoOpen('task_a','desktop'),true);assert.equal(p.takeAutoOpen('task_a','desktop'),false,'closed stays closed for that draft');
 assert.equal(p.takeAutoOpen('task_b','desktop'),true);assert.equal(p.takeAutoOpen(null,'desktop'),false);
 assert.equal(reviewSurface('compact'),'sheet');assert.equal(reviewSurface('desktop'),'rail');
 assert.equal(reviewDraftKey({id:'t',status:'review_ready',bindingDigest:'d',active:false}),'t');
 assert.equal(reviewDraftKey({id:'t',status:'failed',bindingDigest:null,active:false}),null);
 p.open({path:'app/x'});assert.deepEqual(p.getSnapshot(),{path:'app/x',seq:1});p.consume(1);assert.equal(p.getSnapshot(),null);
});

test('file cards are HSE\'s FileDiffCard inside the panel wrapper: words for every symbol, deletion, too-large and binary notices',()=>{
 const del=renderToStaticMarkup(<ReviewFileCard path="app/old.css" diff={computeLineDiff('a\nb\n',null)} onShown={()=>{}}/>);
 assert.match(del,/data-path="app\/old.css"/);assert.match(del,/class="zer0-diff-file" data-status="D"/);assert.match(del,/Show deleted lines/);
 const mod=renderToStaticMarkup(<ReviewFileCard path="a.txt" diff={computeLineDiff('x\ny\n','x\nz\n')} onShown={()=>{}}/>);
 assert.match(mod,/data-kind="removed"/);assert.match(mod,/data-kind="added"/);assert.match(mod,/<span class="zer0-diff-text">z<\/span>/);
 const big=renderToStaticMarkup(<ReviewFileCard path="big.txt" diff={computeLineDiff(null,'l\n'.repeat(20000))} onShown={()=>{}}/>);assert.match(big,/Too large to show/);
 const bin=renderToStaticMarkup(<ReviewFileCard path="b.bin" diff={computeLineDiff(null,'\u0000')} onShown={()=>{}}/>);assert.match(bin,/Binary file · not shown/);
 assert.equal(computeLineDiff('a\n','a\n').hunks.length,0);
});

test('in-place confirm names the folder and deletions; one Applying… for both gates; unconfirmed has no button',()=>{
 const gates=createReviewGates({} as never);const build={canAct:()=>true,getSnapshot:()=>({task:{status:'approved'}})} as never;
 const html=(control:Parameters<typeof ReviewPrimary>[0]['control'])=>renderToStaticMarkup(<ReviewPrimary control={control} gates={gates} build={build} folder="todo-app" seen fileCount={3}/>);
 const confirm=html({kind:'confirm',files:3,deletions:1});assert.match(confirm,/Apply 3 files to todo-app\?/);assert.match(confirm,/1 file will be deleted\./);assert.match(confirm,/Cancel/);
 assert.doesNotMatch(html({kind:'confirm',files:1,deletions:0}),/deleted/);
 assert.match(html({kind:'busy',label:'approving'}),/Applying…/);assert.doesNotMatch(html({kind:'busy',label:'approving'}),/Approving/);assert.match(html({kind:'busy',label:'applying'}),/Applying…/);
 const unknown=html({kind:'unconfirmed',gate:'merge'});assert.match(unknown,/Apply not confirmed/);assert.match(unknown,/ZER0 couldn\u2019t confirm the files were written, and it won\u2019t try again by itself\. Check todo-app to see what changed\./);assert.doesNotMatch(unknown,/<button/);assert.doesNotMatch(unknown,/Applied/);
 const approvalUnknown=html({kind:'unconfirmed',gate:'approve'});
 assert.match(approvalUnknown,/Approval not confirmed/);
 assert.doesNotMatch(approvalUnknown,/files were written|Check todo-app|Apply not confirmed/);
 assert.match(html({kind:'applied',filesUnconfirmed:false}),/Applied/);assert.match(html({kind:'applied',filesUnconfirmed:false}),/Show in Finder/);
 assert.match(html({kind:'review-first'}),/Review each file below/);assert.doesNotMatch(html({kind:'review-first'}),/<button/);
 assert.match(html({kind:'approve',enabled:true}),/Approve changes/);assert.match(html({kind:'apply',enabled:true,files:3}),/Apply 3 files/);
});


test('review mode: nothing is sent until the diff was shown, then approve and merge go out exactly as today',async()=>{
 const f=await fixture();try{
  assert.equal(f.gates.flow.primary(3,1).kind,'review-first');
  await f.gates.flow.approve();f.gates.flow.requestApply();await f.gates.flow.confirm();assert.equal(f.posts().length,0,'no gate before the diff is shown');
  await f.showAll();
  const first=f.gates.flow.primary(3,1);assert.deepEqual(first,{kind:'approve',enabled:true},'visible Review step first');
  f.gates.flow.requestApply();assert.equal(f.gates.flow.primary(3,1).kind,'approve','review mode never opens Apply before approval');
  await f.gates.flow.approve();
  assert.deepEqual(f.posts().map(c=>[c.path,c.body]),[['/coding/tasks/review',{id:'task_a',decision:'approve',candidateDigest:'d1d1d1d1d1d1d1d1'}]]);
  assert.equal(f.build.getSnapshot().task?.status,'approved');
  assert.deepEqual(f.gates.flow.primary(3,1),{kind:'apply',enabled:true,files:3});
  f.gates.flow.requestApply();assert.deepEqual(f.gates.flow.primary(3,1),{kind:'confirm',files:3,deletions:1});
  f.gates.flow.cancel();assert.equal(f.gates.flow.primary(3,1).kind,'apply');assert.equal(f.posts().length,1,'Cancel sends nothing');
  f.gates.flow.requestApply();await f.gates.flow.confirm();
  assert.deepEqual(f.posts().map(c=>[c.path,c.body]).at(-1),['/coding/tasks/merge',{id:'task_a',candidateDigest:'d1d1d1d1d1d1d1d1',confirm:true}]);
  assert.equal(f.posts().length,2);assert.equal(f.gates.flow.primary(3,1).kind,'applied');
  assert.equal(f.build.getSnapshot().review,null,'no modal latch is left behind');
 }finally{f.build.dispose();}
});

test('selected files need a confirmed new binding and its own diff before Apply',async()=>{
 const selected=ENTRIES[1],digest='f'.repeat(64);
 const f=await fixture(undefined,(call,state)=>{
  if(call.path==='/coding/tasks/review'){
   const sourceCandidateDigest=state.task.bindingDigest;
   state.task={...state.task,status:'approved',bindingDigest:digest,selectedApply:true};
   return envelope({id:state.task.id,status:'approved',binding:{digest},changedFiles:[selected.path],
    review:{candidateDigest:digest,sourceCandidateDigest}});
  }
  if(call.path==='/coding/build/candidate'&&state.task.selectedApply)return envelope({
   id:state.task.id,revision:'selected',text:review([selected]),nextCursor:null,totalChars:review([selected]).length,reset:true,
  });
 });
 try{
  await f.showAll();
  await f.gates.flow.approve([]);
  await f.gates.flow.approve(['app/not-shown.txt']);
  assert.equal(f.posts().length,0);
  await f.gates.flow.approve([selected.path]);
  assert.deepEqual(f.posts()[0].body,{id:'task_a',decision:'approve',candidateDigest:'d1d1d1d1d1d1d1d1',selectedPaths:[selected.path]});
  assert.equal(f.build.getSnapshot().task?.bindingDigest,digest);
  assert.equal(f.build.getSnapshot().diff,'');
  assert.equal(f.gates.flow.primary(1,0).kind,'review-first');
  f.gates.flow.requestApply();
  await f.gates.flow.confirm();
  assert.equal(f.posts().length,1);
  await f.showAll();
  f.gates.flow.requestApply();
  assert.deepEqual(f.gates.flow.primary(1,0),{kind:'confirm',files:1,deletions:0});
  await f.gates.flow.confirm();
  assert.deepEqual(f.posts()[1].body,{id:'task_a',candidateDigest:digest,confirm:true});
 }finally{f.build.dispose();}
});

test('missing selection receipt leaves Apply unavailable',async()=>{
 const f=await fixture();
 try{
  await f.showAll();
  await f.gates.flow.approve([ENTRIES[0].path]);
  assert.deepEqual(f.build.getSnapshot().uncertain,{action:'review',id:'task_a'});
  assert.deepEqual(f.gates.flow.primary(1,0),{kind:'unconfirmed',gate:'approve'});
  f.gates.flow.requestApply();
  await f.gates.flow.confirm();
  assert.equal(f.posts().length,1);
 }finally{f.build.dispose();}
});

test('one busy state (Applying…) covers the approve gate and then the merge gate',async()=>{
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});let hold=false;
 const f=await fixture(()=>'oneStep',async call=>{if(hold&&call.method==='POST')await gate;});try{
  await f.showAll();f.gates.flow.requestApply();assert.equal(f.gates.flow.primary(2,0).kind,'confirm');
  hold=true;const done=f.gates.flow.confirm();await new Promise(r=>setTimeout(r,5));
  assert.deepEqual(f.gates.flow.primary(2,0),{kind:'busy',label:'approving'});
  release();await done;
  assert.deepEqual(f.posts().map(c=>c.path),['/coding/tasks/review','/coding/tasks/merge'],'oneStep reuses the same two gates in order');
  assert.equal(f.gates.flow.primary(2,0).kind,'applied');
 }finally{f.build.dispose();}
});

test('review mode shows Applying… while the merge gate is in flight',async()=>{
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 const f=await fixture(()=>'review',async call=>{if(call.path==='/coding/tasks/merge')await gate;});try{
  await f.showAll();await f.gates.flow.approve();f.gates.flow.requestApply();const done=f.gates.flow.confirm();await new Promise(r=>setTimeout(r,5));
  assert.deepEqual(f.gates.flow.primary(3,1),{kind:'busy',label:'applying'});f.gates.flow.requestApply();await f.gates.flow.confirm();
  release();await done;assert.equal(f.posts().filter(c=>c.path==='/coding/tasks/merge').length,1,'a second click while applying sends nothing');
 }finally{f.build.dispose();}
});

test('unknown merge outcome: Apply unconfirmed, the button never returns for that approval, nothing is resent',async()=>{
 const f=await fixture(()=>'review',call=>{if(call.path==='/coding/tasks/merge')return envelope('gateway lost',503);});try{
  await f.showAll();await f.gates.flow.approve();f.gates.flow.requestApply();await f.gates.flow.confirm();
  assert.deepEqual(f.gates.flow.primary(3,1),{kind:'unconfirmed',gate:'merge'});
  f.gates.flow.requestApply();await f.gates.flow.confirm();await f.gates.flow.approve();await f.build.refresh();
  assert.equal(f.posts().filter(c=>c.path==='/coding/tasks/merge').length,1,'never resent');
  assert.equal(f.gates.flow.primary(3,1).kind,'unconfirmed','unknown is never success and never re-armed');
  const html=renderToStaticMarkup(<ReviewGatesContext.Provider value={f.gates}><ReviewPanel build={f.build} state={f.build.getSnapshot()}/></ReviewGatesContext.Provider>);
  assert.match(html,/Apply not confirmed/);assert.doesNotMatch(html,/>Apply \d files?</);assert.doesNotMatch(html,/>Applied</);
 }finally{f.build.dispose();}
});

test('oneStep: an unknown approval stops there and merge is never sent',async()=>{
 const f=await fixture(()=>'oneStep',call=>{if(call.path==='/coding/tasks/review')throw new TypeError('network lost');});try{
  await f.showAll();f.gates.flow.requestApply();await f.gates.flow.confirm();
  assert.deepEqual(f.posts().map(c=>c.path),['/coding/tasks/review']);assert.deepEqual(f.gates.flow.primary(3,1),{kind:'unconfirmed',gate:'approve'});
 }finally{f.build.dispose();}
});

test('a definite refusal is shown as not applied and is never retried by itself',async()=>{
 const f=await fixture(()=>'review',call=>{if(call.path==='/coding/tasks/review')return envelope('Candidate changed.',409);});try{
  await f.showAll();await f.gates.flow.approve();
  assert.equal(f.posts().length,1);const e=f.gates.flow.entry('task_a','d1d1d1d1d1d1d1d1');assert.equal(e.phase,'refused');assert.match(e.reason??'',/Candidate changed/);
  assert.equal(f.gates.flow.primary(3,1).kind,'approve','the user may choose again; nothing is sent automatically');assert.equal(f.posts().length,1);
 }finally{f.build.dispose();}
});

test('a changed digest goes back to Review before anything can be approved or applied',async()=>{
 const f=await fixture();try{
  await f.showAll();assert.equal(f.gates.flow.primary(3,1).kind,'approve');
  f.state.task={...f.state.task,bindingDigest:'d2d2d2d2d2d2d2d2'};await f.build.refresh();
  assert.equal(f.gates.flow.primary(3,1).kind,'review-first');await f.gates.flow.approve();assert.equal(f.posts().length,0);
  const html=renderToStaticMarkup(<ReviewPanel build={f.build} state={f.build.getSnapshot()} gates={f.gates}/>);
  // int-b69190: Codex's fixture now reloads the changed candidate; UIP's skeleton carries the sr-only Loading changes.
  assert.match(html,/Loading changes/);assert.doesNotMatch(html,/Draft version|d2d2d2d|Approve changes|Apply 3 files/,'neither internal IDs nor stale approval buttons appear');
  assert.equal(reviewFolderName(f.build.getSnapshot()),'todo-app');
 }finally{f.build.dispose();}
});

test('a running draft shows a plain not-ready line instead of a loading claim',async()=>{
 const f=await fixture();try{
  f.state.task={...f.state.task,status:'generating',active:true,bindingDigest:null};await f.build.refresh();
  const html=renderToStaticMarkup(<ReviewPanel build={f.build} state={f.build.getSnapshot()} gates={f.gates}/>);
  assert.match(html,/Changes show here when the draft is ready\./);assert.doesNotMatch(html,/Loading changes|Read-only/);assert.doesNotMatch(html,/<button/);
 }finally{f.build.dispose();}
});

test('copy for the gates lives in one place for WordingDocsEngineer',()=>{
 assert.equal(GATES_COPY.confirmApply(3,'todo-app'),'Apply 3 files to todo-app?');assert.equal(GATES_COPY.confirmDeletions(1),'1 file will be deleted.');
 assert.doesNotMatch(JSON.stringify(Object.values(GATES_COPY).filter(v=>typeof v==='string')),/Studio/);
});

test('opening Review for a file outside this draft says so plainly',()=>{
 const p=parseCandidateReview(review(ENTRIES));assert.ok(p.complete);
 // ReviewPanel renders GATES_COPY.fileNotInDraft when focusPath is not among the parsed files.
 assert.equal(GATES_COPY.fileNotInDraft('app/other.js'),'app/other.js wasn\u2019t changed in this draft.');
 assert.ok(!p.files.some(f=>f.path==='app/other.js'));
});
