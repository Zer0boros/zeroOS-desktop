import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {fixture,envelope,page} from './zer0aGates.fixture';
import {createReviewGates,attachAutoApply,ReviewGatesContext,type ReviewEntry} from '../src/zer0/gates/reviewGates';
import {ReviewPanel,ReviewPrimary,useReviewEntry,ApproveForMeSwitch} from '../src/zer0/gates/ReviewPanel';
import {ApproveForMeSetting,APPROVE_FOR_ME_KEY} from '../src/zer0/gates/applyMode';
import {TaskResultCard} from '../src/zer0/review/TaskResultCard';
import {GATES_COPY as T,PLACEHOLDER_KEYS} from '../src/zer0/gates/gatesCopy';

const tick=()=>new Promise(r=>setTimeout(r,0));
type Snap={task:unknown;result?:unknown;steps:unknown[]};
const stub=(snap:Snap)=>createReviewGates({getSnapshot:()=>snap,canAct:()=>true,subscribe:()=>()=>{}} as never);

// ---- openReview / canOpenReview (UIPolishBot timeline rows, HSE ending card) ----
test('openReview with no path opens at the top and returns true; with no draft it is a silent no-op',()=>{
 const g=stub({task:{id:'t',status:'review_ready',bindingDigest:'d',candidateRecorded:true},steps:[]});g.panelAvailable=()=>true;
 assert.equal(g.openReview(),true);assert.deepEqual(g.presence.getSnapshot(),{seq:1});
 const none=stub({task:null,steps:[]});none.panelAvailable=()=>true;
 assert.equal(none.openReview(),false);assert.equal(none.openReview({path:'a.js'}),false);assert.equal(none.canOpenReview('a.js'),false);assert.equal(none.presence.getSnapshot(),null,'no request, no error UI');
});
test('openReview returns true ONLY when the panel can actually open',()=>{
 const g=stub({task:{id:'t',status:'review_ready',bindingDigest:'d',candidateRecorded:true},steps:[{path:'a.js',outcome:'confirmed',action:'WRITE'}]});
 assert.equal(g.openReview(),false,'panelAvailable unset (no Coding conversation): false, so the card shows the file inline');
 g.panelAvailable=()=>false;assert.equal(g.openReview({path:'a.js'}),false);assert.equal(g.canOpenReview('a.js'),false);assert.equal(g.presence.getSnapshot(),null);
 g.panelAvailable=()=>true;assert.equal(g.canOpenReview('a.js'),true);
});
test('a path with a diff opens at that file; read-only, unchanged or unknown paths are a no-op returning false',()=>{
 const g=stub({task:{id:'t',status:'review_ready',bindingDigest:'d',candidateRecorded:true},steps:[{path:'a.js',outcome:'confirmed',action:'WRITE'},{path:'n.js',outcome:'confirmed',action:'CREATE'},{path:'r.md',outcome:'confirmed',action:'READ'},{path:'x.js',outcome:'refused',action:'WRITE'}]});g.panelAvailable=()=>true;
 assert.equal(g.canOpenReview('a.js'),true);assert.equal(g.canOpenReview('n.js'),true);
 assert.equal(g.canOpenReview('r.md'),false,'read-only file');assert.equal(g.canOpenReview('x.js'),false,'refused write: unchanged');assert.equal(g.canOpenReview('other.js'),false);assert.equal(g.canOpenReview(''),false);
 assert.equal(g.presence.getSnapshot(),null,'canOpenReview has no side effects');
 assert.equal(g.openReview({path:'r.md'}),false);assert.equal(g.presence.getSnapshot(),null);
 assert.equal(g.openReview({path:'a.js'}),true);assert.deepEqual(g.presence.getSnapshot(),{path:'a.js',seq:1});
 const empty=stub({task:{id:'t',status:'failed',bindingDigest:null,candidateRecorded:false},steps:[{path:'a.js',outcome:'confirmed',action:'WRITE'}]});empty.panelAvailable=()=>true;
 assert.equal(empty.canOpenReview('a.js'),false,'no recorded draft: no diff to open');
});
test('once the panel has read the draft, its exact file list wins (verified result files are the next source)',async()=>{
 const f=await fixture();try{
  assert.equal(f.gates.canOpenReview('app/index.html'),false,'nothing read, no file steps, no result files');
  await f.showAll();
  for(const p of ['app/index.html','app/new.js','app/old.css'])assert.equal(f.gates.canOpenReview(p),true,p);
  assert.equal(f.gates.canOpenReview('app/other.js'),false);
  assert.equal(f.gates.openReview({path:'app/old.css'}),true);assert.equal(f.gates.presence.getSnapshot()?.path,'app/old.css');
  f.state.task={...f.state.task,bindingDigest:'d2d2d2d2d2d2d2d2'};await f.build.refresh();
  assert.equal(f.gates.canOpenReview('app/old.css'),false,'a new digest needs its own read');
 }finally{f.build.dispose();}
});
test('useReviewEntry: inert outside the shell, the shell gates inside it',()=>{
 let got:ReviewEntry|null=null;const Probe=()=>{got=useReviewEntry();return null;};
 renderToStaticMarkup(<Probe/>);assert.equal(got!.openReview(),false);assert.equal(got!.canOpenReview('a'),false);
 const g=stub({task:null,steps:[]});renderToStaticMarkup(<ReviewGatesContext.Provider value={g}><Probe/></ReviewGatesContext.Provider>);assert.equal(got,g);
});

// ---- A7 "Approve for me" ----
const memory=()=>{const m=new Map<string,string>();return {getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>{m.set(k,v);},m};};
test('Approve for me is off by default, never preselected, and remembered across launches on this device',()=>{
 const s=memory();assert.equal(new ApproveForMeSetting(s).getSnapshot(),false);
 const a=new ApproveForMeSetting(s);a.set(true);assert.equal(s.m.get(APPROVE_FOR_ME_KEY),'on');assert.equal(new ApproveForMeSetting(s).getSnapshot(),true,'next launch');
 assert.equal(new ApproveForMeSetting({getItem:()=>{throw new Error('denied');},setItem:()=>{}}).getSnapshot(),false,'unreadable storage stays off');
 const off=renderToStaticMarkup(<ApproveForMeSwitch setting={new ApproveForMeSetting(memory())}/>);
 assert.match(off,/role="switch"/);assert.match(off,/aria-checked="false"/);assert.doesNotMatch(off,/checked=""/);assert.match(off,/Approve for me/);assert.match(off,/ZER0 applies finished changes to your folder without asking\. You can still review them\./);
});
/** This session watched the draft run with the switch on, before it became ready (CR R1). */
async function watchedFinish(f:Awaited<ReturnType<typeof fixture>>){
 f.state.task={...f.state.task,status:'generating',active:true,bindingDigest:null};await f.build.refresh();f.gates.flow.observe();
 f.state.task={...f.state.task,status:'review_ready',active:false,bindingDigest:'d1d1d1d1d1d1d1d1'};await f.build.refresh();
}
test('Approve for me ON: a repeated refused action never triggers review or Apply',async()=>{
 const setting=new ApproveForMeSetting(memory());setting.set(true);
 const f=await fixture(undefined,undefined,setting);
 try{
  f.state.task={...f.state.task,status:'generating',active:true,bindingDigest:null};await f.build.refresh();f.gates.flow.observe();
  f.state.task={...f.state.task,status:'failed',active:false,stopReason:'cancelled',candidateRecorded:false,
   error:{what:'Coding Agent task failed.',why:'BUILD_NEEDS_YOU: Same refused action repeated.',change:'',verify:''}};
  await f.build.refresh();await f.gates.flow.autoTick();
  await f.build.refresh();await f.gates.flow.autoTick();
  assert.equal(f.posts().length,0);
 }finally{f.build.dispose();}
});
test('Approve for me ON: the next ready draft goes through the same approve then merge gates, once, with no auto-save call',async()=>{
 const setting=new ApproveForMeSetting(memory());setting.set(true);
 const f=await fixture(undefined,undefined,setting);try{
  await watchedFinish(f);
  assert.equal(f.gates.flow.primary(3,1).kind,'auto-waiting');
  await f.gates.flow.autoTick();
  assert.deepEqual(f.posts().map(c=>[c.path,c.body]),[['/coding/tasks/review',{id:'task_a',decision:'approve',candidateDigest:'d1d1d1d1d1d1d1d1'}],['/coding/tasks/merge',{id:'task_a',candidateDigest:'d1d1d1d1d1d1d1d1',confirm:true}]]);
  assert.equal(f.gates.flow.primary(3,1).kind,'applied');
  await f.gates.flow.autoTick();await f.build.refresh();await f.gates.flow.autoTick();
  assert.equal(f.posts().length,2,'never resent');assert.ok(f.calls.every(c=>!/auto-?save/i.test(c.path)),'never the server auto-save path');
 }finally{f.build.dispose();}
});
// The conversation can reselect the same task while a gate is being sent. Hold that
// pre-receipt read until after the automatic flow has made its decision, then deliver
// the old projection even if its signal was aborted.
for(const scenario of ['review','apply','revoked','lost approval','stale read','superseded','changed visit','changed project','disposed'] as const){
 test('Approve for me with overlapping task read: '+scenario,async()=>{
  const setting=new ApproveForMeSetting(memory());setting.set(true);
  const visit={conversationId:'c_test',draftId:'d_test',access:'user'};
  const draft={conversationId:visit.conversationId,id:visit.draftId,access:visit.access,revision:1,headId:'task_a'};
  const delayed=scenario==='apply'?'/coding/tasks/merge':'/coding/tasks/review';
  let pending:Promise<void>|undefined,hold=false,held=false;
  let release!:()=>void;const wait=new Promise<void>(r=>{release=r;});
  const f:Awaited<ReturnType<typeof fixture>>=await fixture(undefined,async(call,state)=>{
   if(call.path===delayed){
    hold=true;
    const next=scenario==='changed visit'?{...visit,draftId:'d_other'}:visit;
    pending=f.build.selectTask('task_a',next);
    await tick();
    if(scenario==='revoked')setting.set(false);
    if(scenario==='lost approval')return envelope('gateway lost',503);
    if(scenario==='superseded')state.task={...state.task,draft:{...draft,headId:'task_next'}};
    if(scenario==='changed visit')state.task={...state.task,draft:{...draft,id:next.draftId}};
    if(scenario==='changed project')state.task={...state.task,projectId:'cp_other'};
    if(scenario==='disposed')f.build.dispose();
   }else if(call.path==='/coding/build/task'&&hold){
    hold=false;held=true;
    const late=page(state.task,'late');await wait;return envelope(late);
   }else if(call.path==='/coding/build/task'&&held&&scenario==='stale read')return envelope('unavailable',503);
  },setting);
  try{
   f.state.task={...f.state.task,draft};
   await f.build.selectTask('task_a',visit);await watchedFinish(f);
   await f.gates.flow.autoTick();
   assert.ok(held);
   const merged=scenario==='review'||scenario==='apply';
   if(merged)assert.equal(f.build.getSnapshot().task?.status,'merged');
   release();await pending;
   if(merged)assert.equal(f.build.getSnapshot().task?.status,'merged','late read must not replace the receipt observation');
   if(scenario==='lost approval')assert.deepEqual(f.gates.flow.primary(3,1),{kind:'unconfirmed',gate:'approve'});
   if(scenario==='stale read')assert.equal(f.build.getSnapshot().stale,true);
   if(scenario!=='disposed'){await f.build.refresh();await f.gates.flow.autoTick();}
   assert.deepEqual(f.posts().map(c=>c.path),merged?['/coding/tasks/review','/coding/tasks/merge']:['/coding/tasks/review']);
  }finally{release();await pending;f.build.dispose();}
 });
}
test('Approve for me leaves a refused server-managed save for explicit review',async()=>{
 const setting=new ApproveForMeSetting(memory());setting.set(true);
 const f=await fixture(undefined,undefined,setting);try{
  f.state.task={...f.state.task,save:{authorization:'standing-consent',state:'not-attempted',reason:null,detail:null}};
  await watchedFinish(f);
  f.state.task={...f.state.task,save:{authorization:'standing-consent',state:'refused',reason:'authority',detail:'Permission changed.'}};
  await f.build.refresh();await f.gates.flow.autoTick();
  assert.deepEqual(f.posts(),[]);assert.equal(f.gates.flow.primary(3,1).kind,'review-first');
 }finally{f.build.dispose();}
});
test('turning the switch on leaves a draft that is already waiting for the user',async()=>{
 const setting=new ApproveForMeSetting(memory());
 const f=await fixture(undefined,undefined,setting);const off=attachAutoApply(f.gates,f.build);try{
  setting.set(true);await tick();await f.gates.flow.autoTick();await tick();
  assert.equal(f.posts().length,0);assert.equal(f.gates.flow.primary(3,1).kind,'review-first','visible Review for this draft');
 }finally{off();f.build.dispose();}
});
test('Approve for me: an unknown merge is Apply not confirmed and is never resent',async()=>{
 const setting=new ApproveForMeSetting(memory());setting.set(true);
 const f=await fixture(undefined,call=>{if(call.path==='/coding/tasks/merge')return envelope('gateway lost',503);},setting);try{
  await watchedFinish(f);
  await f.gates.flow.autoTick();assert.deepEqual(f.gates.flow.primary(3,1),{kind:'unconfirmed',gate:'merge'});
  await f.gates.flow.autoTick();await f.build.refresh();await f.gates.flow.autoTick();
  assert.equal(f.posts().filter(c=>c.path==='/coding/tasks/merge').length,1);
 }finally{f.build.dispose();}
});
test('Approve for me: a digest change mid-flight aborts the merge and the new draft goes back to a visible Review',async()=>{
 const setting=new ApproveForMeSetting(memory());setting.set(true);
 const f=await fixture(undefined,(call,state)=>{if(call.path==='/coding/tasks/review'){state.task={...state.task,status:'review_ready',bindingDigest:'d2d2d2d2d2d2d2d2'};return envelope({id:'task_a'});}},setting);try{
  await watchedFinish(f);
  await f.gates.flow.autoTick();
  assert.deepEqual(f.posts().map(c=>c.path),['/coding/tasks/review'],'no merge after the digest changed');
  assert.equal(f.gates.flow.wasAutoAborted('task_a'),true);
  await f.gates.flow.autoTick();assert.equal(f.posts().length,1);assert.equal(f.gates.flow.primary(3,1).kind,'review-first');
  const html=renderToStaticMarkup(<ReviewPanel build={f.build} state={f.build.getSnapshot()} gates={f.gates}/>);assert.match(html,/The draft changed while it was being applied, so ZER0 stopped\. Review the new changes\./);
 }finally{f.build.dispose();}
});

// ---- Result-file check is separate from the apply outcome (HSE's 20 s loadResult timeout) ----
for(const [name,loader] of [['rejects',()=>Promise.reject(new Error('Couldn\u2019t confirm the result files'))],['times out',()=>new Promise<void>((_,no)=>setTimeout(()=>no(new Error('timeout')),5))]] as const){
 test(`after a successful merge, a loadResult that ${name} stays Applied with a separate line and never re-enables Apply`,async()=>{
  const f=await fixture();try{
   let reveals=0;(f.build as unknown as {loadResult:()=>Promise<void>}).loadResult=loader;(f.build as unknown as {revealResult:()=>Promise<void>}).revealResult=async()=>{reveals++;};
   await f.showAll();await f.gates.flow.approve();f.gates.flow.requestApply();await f.gates.flow.confirm();await new Promise(r=>setTimeout(r,15));
   assert.deepEqual(f.gates.flow.primary(3,1),{kind:'applied',filesUnconfirmed:true});
   f.gates.flow.requestApply();await f.gates.flow.confirm();assert.equal(f.posts().filter(c=>c.path==='/coding/tasks/merge').length,1,'Apply never returns');
   await f.gates.flow.showInFinder();assert.equal(reveals,0,'nothing to reveal without confirmed files');assert.equal(f.gates.flow.primary(3,1).kind,'applied');
   const html=renderToStaticMarkup(<ReviewPrimary control={f.gates.flow.primary(3,1)} gates={f.gates} build={f.build} folder="todo-app" seen fileCount={3} deletions={1}/>);
   assert.match(html,/>Applied</);assert.match(html,/Applied\. ZER0 couldn\u2019t check the files afterward\./);assert.doesNotMatch(html,/Apply not confirmed/);
  }finally{f.build.dispose();}
 });
}
test('an unknown merge stays Apply not confirmed even when the result read fails too',async()=>{
 const f=await fixture(undefined,call=>{if(call.path==='/coding/tasks/merge')return envelope('gateway lost',503);});try{
  (f.build as unknown as {loadResult:()=>Promise<void>}).loadResult=()=>Promise.reject(new Error('timeout'));
  await f.showAll();await f.gates.flow.approve();f.gates.flow.requestApply();await f.gates.flow.confirm();await tick();
  assert.deepEqual(f.gates.flow.primary(3,1),{kind:'unconfirmed',gate:'merge'});
 }finally{f.build.dispose();}
});

// ---- WDE FINAL copy pins (WDE-ZER0A-COPY-FINAL.md, section A9 / A7 / A6) ----
test('FINAL copy is applied exactly from the strings module',()=>{
 assert.equal(T.workingIn('Projects/todo-app'),'Working in Projects/todo-app');assert.equal(T.change,'Change');assert.equal(T.chooseFolder,'Choose a folder…');assert.equal(T.limit('2'),'Limit: 2 GB');
 assert.equal(T.approveForMe,'Approve for me');assert.equal(T.approveForMeHelp,'ZER0 applies finished changes to your folder without asking. You can still review them.');
 assert.equal(T.applying,'Applying…');assert.ok(!('approving' in T),'no separate Approving… label');
 assert.equal(T.unconfirmedTitle,'Apply not confirmed');assert.equal(T.unconfirmedBody('todo-app'),'ZER0 couldn\u2019t confirm the files were written, and it won\u2019t try again by itself. Check todo-app to see what changed.');
 assert.equal(T.confirmApply(1,'todo-app'),'Apply 1 file to todo-app?');assert.equal(T.confirmApply(3,'todo-app'),'Apply 3 files to todo-app?');
 assert.equal(T.confirmDeletions(1),'1 file will be deleted.');assert.equal(T.confirmDeletions(2),'2 files will be deleted.');assert.equal(T.confirmGo,'Apply');assert.equal(T.confirmCancel,'Cancel');
 assert.equal(T.applied,'Applied');assert.equal(T.showInFinder,'Show in Finder');
 assert.equal(T.tryAgainWithError,'Ask ZER0 to fix it');assert.equal(T.reviewDraftAnyway,'Review the draft anyway');assert.equal(T.discard,'Discard draft');assert.equal(T.continueTask,'Continue');
 assert.equal(T.reasons.final_checks,'The final checks failed.');
 for(const k of ['workingIn','change','chooseFolder','limit','approveForMe','approveForMeHelp','applying','unconfirmedTitle','unconfirmedBody','confirmApply','confirmDeletions','tryAgainWithError','reviewDraftAnyway','discard','continueTask'])assert.ok(!(PLACEHOLDER_KEYS as readonly string[]).includes(k),`${k} is FINAL`);
 assert.deepEqual([...PLACEHOLDER_KEYS],[],'batch 3: everything is FINAL');
});

// ---- HSE EndingCard wiring (913d438: applyMode 'oneStep' = the single Approve for me switch) ----
test('Approve for me drives the ending card: off = review (default), on = oneStep; live diffs/seen/openReview come from the gates',async()=>{
 const {endingApplyMode,useEndingCardGates}=await import('../src/zer0/gates/ReviewPanel');
 const {harness}=await import('./phase2dUiHarness');
 const s=new ApproveForMeSetting(memory());assert.equal(endingApplyMode(s),'review','off by default');s.set(true);assert.equal(endingApplyMode(s),'oneStep');s.set(false);assert.equal(endingApplyMode(s),'review');
 const g=stub({task:{id:'t',status:'review_ready',bindingDigest:'d',candidateRecorded:true},steps:[]});g.setting=s;g.panelAvailable=()=>true;
 const ctx=ReviewGatesContext as unknown as {_currentValue:unknown},prev=ctx._currentValue;
 const state={diff:'',diffCursor:null,diffLoading:false,stale:false};
 const h=harness(()=>useEndingCardGates(state));try{
  ctx._currentValue=g;let p=h.render();assert.equal(p.applyMode,'review');assert.equal(p.diffSeenDigest,null);assert.equal(p.diffs,null);assert.equal(p.onOpenReview({}),true);
  s.set(true);p=h.render();assert.equal(p.applyMode,'oneStep');
  ctx._currentValue=null;p=h.render();assert.equal(p.onOpenReview({}),false,'outside a shell nothing opens');
 }finally{h.restore();ctx._currentValue=prev;}
});
test('EndingCardGates hands the live props to a hook-free parent',async()=>{
 const {EndingCardGates}=await import('../src/zer0/gates/ReviewPanel');const {renderToStaticMarkup}=await import('react-dom/server');
 const html=renderToStaticMarkup(<EndingCardGates state={{diff:'',diffCursor:null,diffLoading:false,stale:false}}>{g=><i data-mode={g.applyMode}>{String(g.onOpenReview({}))}</i>}</EndingCardGates>);
 assert.equal(html,'<i data-mode="review">false</i>','no shell: review mode, nothing opens');
});

test('CR R1: mounting with Approve for me stored ON never applies a ready draft from the previous session',async()=>{
 const setting=new ApproveForMeSetting(memory());setting.set(true);const f=await fixture(undefined,undefined,setting);const off=attachAutoApply(f.gates,f.build);
 try{await tick();await f.gates.flow.autoTick();assert.equal(f.posts().length,0);assert.equal(f.gates.flow.primary(3,1).kind,'review-first');}finally{off();f.build.dispose();}
});
test('CR R1: switching on in B then selecting A which was already waiting never applies A',async()=>{
 const setting=new ApproveForMeSetting(memory());const f=await fixture(undefined,undefined,setting);const off=attachAutoApply(f.gates,f.build);
 try{setting.set(true);await tick();f.state.task={...f.state.task,id:'task_other'};await f.build.selectTask('task_other');await tick();await f.gates.flow.autoTick();assert.equal(f.posts().length,0);assert.equal(f.gates.flow.primary(3,1).kind,'review-first');}finally{off();f.build.dispose();}
});
test('CR R2: two windows sharing storage sync the switch; re-read prevents a gate even if the off event was missed',async()=>{
 const storage=memory(),listeners:((e:{key:string|null;newValue:string|null})=>void)[]=[];
 const events={addEventListener:(_t:'storage',l:(e:{key:string|null;newValue:string|null})=>void)=>{listeners.push(l);}};
 const a=new ApproveForMeSetting(storage,events),b=new ApproveForMeSetting(storage,events);let updates=0;b.subscribe(()=>updates++);
 a.set(true);listeners.forEach(l=>l({key:APPROVE_FOR_ME_KEY,newValue:'on'}));assert.equal(b.getSnapshot(),true);assert.equal(updates,1);
 const f=await fixture(undefined,undefined,b);try{
  await watchedFinish(f);a.set(false); // Do NOT deliver storage yet; belt-and-braces read has to catch it.
  await f.gates.flow.autoTick();assert.equal(f.posts().length,0);assert.equal(b.getSnapshot(),false);
  listeners.forEach(l=>l({key:APPROVE_FOR_ME_KEY,newValue:'off'}));assert.equal(b.getSnapshot(),false);
 }finally{f.build.dispose();}
});

test('Review discloses edited check inputs and keeps the checked draft together', async () => {
 const f = await fixture();
 try {
  await f.showAll();
  const state = f.build.getSnapshot();
  assert.ok(state.task);
  const render = (wholeCandidateReview?:true, checkInputChanges?:string[]) => renderToStaticMarkup(
   <ReviewPanel build={f.build} gates={f.gates} state={{...state, task:{...state.task!,wholeCandidateReview,checkInputChanges}}}/>
  );
  assert.match(render(), /Include in Apply/);
  const checked = render(true);
  assert.match(checked, /Approve all changed files together/);
  assert.doesNotMatch(checked, /Include in Apply|verified this complete draft/);
  assert.match(checked,/Compare the behavior with your request/);
  const edited = render(true,['test.test.mjs','tsconfig.json']);
  assert.match(edited,/changes check inputs \(test\.test\.mjs, tsconfig\.json\)/);
  assert.match(edited,/results depend on those edits/);
  const historical=renderToStaticMarkup(<TaskResultCard state={{...state, task:{...state.task,wholeCandidateReview:true,checkInputChanges:['test.test.mjs']}}}
    readOnly onOpenReview={()=>true}/>);
  assert.match(historical,/changes check inputs \(test\.test\.mjs\)/);
  assert.match(historical,/Compare the behavior with your request/);
  assert.match(checked, /app\/index\.html/);
 } finally { f.build.dispose(); }
});
