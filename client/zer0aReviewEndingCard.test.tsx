import assert from 'node:assert/strict';
import test,{mock} from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {FileChangeView} from '../src/zer0/review/FileDiffCard';
import {EndingCard,RESULT_VERIFY_TIMEOUT_MS,endingPhase,endingReason,recordedFailureLine,endingVerification,endingFiles,endingPrimaryLabel,endingRows,endingDiffs,type EndingCardProps} from '../src/zer0/review/EndingCard';
import {diffCandidateReview} from '../src/zer0/review/lineDiff';
import {REVIEW_COPY} from '../src/zer0/review/reviewCopy';
import {CopyPathButton} from '../src/zer0/review/CopyPathButton';
import {elements,harness,settle,words} from './phase2dUiHarness';
import type {BuildState} from '../src/zer0/state/buildController';
import type {BuildResultView,BuildRunView,BuildTaskView} from '../shared/buildObservation';

/** zer0a-review A5 EndingCard: existing data only (finalSummary, task.evidence, receipts, result files). */
const lines=(n:number,f=(i:number)=>`line ${i+1}`)=>Array.from({length:n},(_,i)=>f(i)).join('\n')+'\n';
const strip=(html:string)=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;|&#39;/g,"'").replace(/\s+/g,' ');
const digest='d'.repeat(64);
const task=(patch:Partial<BuildTaskView>={}):BuildTaskView=>({id:'t1',projectId:'p1',prompt:'Build a counter',status:'review_ready',updatedAt:1,
 budget:{steps:3,maxSteps:40,chargedTokens:10,maxTokens:100,elapsedMs:1000,maxWallMs:60000},bindingDigest:digest,evidence:[{label:'Static checks',ok:true,detail:'ok'}],
 interruption:false,dispositionAvailable:false,interruptionReason:null,active:false,continuedFrom:null,successors:[],latestStep:null,latestRun:null,stepCount:3,runCount:0,previewAvailable:false,
 finalSummary:'Built a counter with a reset button.',...patch});
const result=(patch:Partial<BuildResultView>={}):BuildResultView=>({version:1,taskId:'t1',revision:'r1',candidateDigest:digest,state:'draft',directory:'/synthetic/counter',
 files:[{path:'app/index.html',change:'created'},{path:'app/app.js',change:'updated'},{path:'app/old.js',change:'removed'}],...patch});
const review=()=>{
 const e=(path:string,before:string|null,after:string|null)=>{const c=(v:string)=>v?v.split('\n').length-(v.endsWith('\n')?1:0):0;const rows=(v:string,p:string)=>v?v.replace(/\n$/,'').split('\n').map(r=>p+r+'\n').join(''):'';
  return `diff --git a/${path} b/${path}\n${before===null?'new file mode 100644\n':after===null?'deleted file mode 100644\n':''}--- ${before===null?'/dev/null':'a/'+path}\n+++ ${after===null?'/dev/null':'b/'+path}\n@@ -${c(before??'')?1:0},${c(before??'')} +${c(after??'')?1:0},${c(after??'')} @@\n${rows(before??'','-')}${rows(after??'','+')}`;};
 return e('app/index.html',null,'<h1>Counter</h1>\n<p>0</p>\n')+e('app/app.js',lines(10),lines(10).replace('line 3\n','three\n'))+e('app/old.js','gone\n',null);
};
const failedRun:BuildRunView={id:'r-f',argv:['--test','x.test.js'],state:'settled',result:{status:'failed',settlement:'confirmed_foreground',exitCode:1,exitSignal:null,durationMs:5,stdout:'',stderr:'not ok'}};
const passedRun:BuildRunView={id:'r-p',argv:['--test','x.test.js'],state:'settled',result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:5,stdout:'ok',stderr:''}};
const state=(patch:Partial<BuildState>={},t:Partial<BuildTaskView>={}):BuildState=>({task:task(t),result:result(),stale:false,diff:review(),diffCursor:null,diffLoading:false,diffRevision:'c1',runs:[],steps:[],...patch} as unknown as BuildState);
const card=(props:Partial<EndingCardProps>&{state:BuildState})=>renderToStaticMarkup(<EndingCard onOpenReview={()=>{}} onAskForChange={()=>{}} {...props}/>);

test('ending card order: state → quoted summary → files (deletion flagged) → Checks / Tests / muted Tried it → actions', () => {
 const html=card({state:state()}),text=strip(html);
 assert.match(html,/<section class="zer0-ending-card" aria-label="Result" data-status="review_ready">/);
 const order=['Ready to review · 3 files','Built a counter with a reset button.','Changed files','deletes 1 file','app/index.html','Checks','Tests','Tried it','Review and apply','Ask for a change'].map(s=>text.indexOf(s));
 order.forEach((at,i)=>assert.ok(at>=0&&(i===0||at>order[i-1]),`order at ${i}: ${text}`));
 assert.match(html,/<blockquote>Built a counter with a reset button.<\/blockquote>/);
 assert.match(html,/class="zer0-ending-deletes"><span class="zer0-diff-badge" data-status="D" aria-hidden="true">D<\/span> deletes 1 file/);
 assert.match(html,/aria-label="Deleted app\/old.js. Show changes in app\/old.js"/);
 assert.match(html,/aria-label="2 lines added, 0 lines removed"/); assert.match(html,/aria-label="1 line added, 1 line removed"/);
 assert.match(text,/Checks · 1 passed/); assert.match(text,/Tests · none run/);
 assert.match(html,/<li data-tone="none" data-muted="true"><span class="zer0-ending-mark" aria-hidden="true">○<\/span><span class="zer0-sr-only">Not run: <\/span><strong>Tried it<\/strong> · <span>not run<\/span>/);
});

test('ending rows: failed checks and tests show ✕ with words; unknown is never success', () => {
 const rows=endingRows(state({runs:[failedRun]},{runCount:1,evidence:[{label:'a',ok:true,detail:''},{label:'b',ok:false,detail:''}]}));
 assert.deepEqual(rows.map(r=>[r.key,r.tone,r.muted]),[['checks','failed',false],['tests','failed',false],['triedIt','none',true]]);
 assert.equal(rows[0].detail,'1 of 2 failed'); assert.equal(rows[1].detail,'1 failed');
 const finished=endingRows(state({runs:[passedRun]},{runCount:1}));
 assert.equal(finished[1].tone,'finished'); assert.equal(finished[1].detail,'finished, no results');
 const notLoaded=endingRows(state({runs:[]},{runCount:2}));
 assert.equal(notLoaded[1].tone,'finished'); assert.equal(notLoaded[1].detail,'finished, no results · some results not shown');
 assert.equal(endingRows(state({},{evidence:[]}))[0].tone,'none');
 const html=card({state:state({runs:[failedRun]},{runCount:1})});
 assert.match(html,/data-tone="failed"><span class="zer0-ending-mark" aria-hidden="true">✕<\/span><span class="zer0-sr-only">Failed: <\/span><strong>Tests<\/strong>/);
});

test('primary label: review mode never says Apply; only oneStep with this digest seen does', () => {
 const n=3;
 for(const seen of [null,digest,'e'.repeat(64)])assert.equal(endingPrimaryLabel({applyMode:'review',diffSeenDigest:seen,candidateDigest:digest,fileCount:n}),'Review and apply');
 assert.equal(endingPrimaryLabel({candidateDigest:digest,diffSeenDigest:digest,fileCount:n}),'Review and apply','default is review');
 assert.equal(endingPrimaryLabel({applyMode:'oneStep',diffSeenDigest:null,candidateDigest:digest,fileCount:n}),'Review and apply');
 assert.equal(endingPrimaryLabel({applyMode:'oneStep',diffSeenDigest:'e'.repeat(64),candidateDigest:digest,fileCount:n}),'Review and apply');
 assert.equal(endingPrimaryLabel({applyMode:'oneStep',diffSeenDigest:null,candidateDigest:null,fileCount:n}),'Review and apply');
 assert.equal(endingPrimaryLabel({applyMode:'oneStep',diffSeenDigest:digest,candidateDigest:digest,fileCount:n}),'Apply 3 files');
 assert.equal(endingPrimaryLabel({applyMode:'oneStep',diffSeenDigest:digest,candidateDigest:digest,fileCount:1}),'Apply 1 file');
 assert.doesNotMatch(card({state:state(),diffSeenDigest:digest}),/Apply 3 files/);
 assert.match(card({state:state(),diffSeenDigest:digest,applyMode:'oneStep'}),/>Apply 3 files</);
});

test('buttons only open the Review panel (top or at a file) or ask for a change; nothing is applied', () => {
 const opened:unknown[]=[];let asked=0;
 const h=harness(()=>EndingCard({state:state(),onOpenReview:t=>opened.push(t),onAskForChange:()=>{asked++;},applyMode:'oneStep',diffSeenDigest:digest}));
 try{const tree=h.render() as React.ReactNode,buttons=elements(tree).filter(e=>e.type==='button');
  buttons.find(b=>words(b)==='Apply 3 files')!.props.onClick!();
  buttons.find(b=>b.props['aria-label']?.startsWith('Deleted app/old.js'))!.props.onClick!();
  buttons.find(b=>words(b)==='Ask for a change')!.props.onClick!();
  assert.deepEqual(opened,[{},{path:'app/old.js'}]); assert.equal(asked,1);
 }finally{h.restore();}
});

test('card states and gating: approved, merged, failed, active, readOnly, unknown save, disabled', () => {
 assert.match(card({state:state({},{status:'approved'})}),/Approved · 3 files ready to apply/);
 assert.doesNotMatch(card({state:state({},{status:'approved'})}),/Review and apply/);
 assert.match(card({state:state({result:result({state:'applied'})},{status:'merged'})}),/Applied · 3 files/);
 assert.match(card({state:state({result:result({state:'applied'})},{status:'merged',save:{authorization:'standing-consent',state:'saved',reason:null,detail:null}} as Partial<BuildTaskView>)}),/Saved · 3 files/);
 assert.match(card({state:state({},{status:'failed'})}),/Didn’t finish/);
 assert.equal(card({state:state({},{status:'generating',active:true})}),'');
 const ro=card({state:state(),readOnly:true});assert.doesNotMatch(ro,/Review and apply|Ask for a change/);assert.match(ro,/app\/index.html/);
 assert.doesNotMatch(card({state:state({},{save:{authorization:'standing-consent',state:'unknown',reason:null,detail:null}} as Partial<BuildTaskView>)}),/Review and apply/);
 assert.match(card({state:state(),disabled:true}),/<button type="button" class="zer0-ending-primary" disabled="">/);
 assert.doesNotMatch(card({state:state(),onAskForChange:undefined}),/Ask for a change/);
 // No summary: no quote block, rows still present.
 const quiet=card({state:state({},{finalSummary:undefined})});assert.doesNotMatch(quiet,/blockquote/);assert.match(quiet,/Tried it/);
});

test('files come from the verified result; counts only when the full review text matches it', () => {
 const s=state();
 assert.deepEqual(endingFiles(s,endingDiffs(s)).map(f=>[f.path,f.status,f.diff?.added,f.diff?.removed]),[['app/index.html','A',2,0],['app/app.js','M',1,1],['app/old.js','D',0,1]]);
 // Partial pages, loading, stale or mismatching diffs: no counts, never guessed.
 assert.equal(endingDiffs(state({diffCursor:'more'})),null); assert.equal(endingDiffs(state({diffLoading:true})),null); assert.equal(endingDiffs(state({diff:''})),null);
 const other=diffCandidateReview(review()).files.slice(0,2);
 assert.ok(endingFiles(s,other).every(f=>f.diff===null));
 assert.match(card({state:state({diffCursor:'more'})}),/counts after Review/);
 // Stale or another task's result: no file list and no file count.
 assert.deepEqual(endingFiles(state({stale:true}),null),[]);
 const html=card({state:state({result:result({taskId:'other'})})});assert.match(html,/>Ready to review</);assert.doesNotMatch(html,/Changed files/);
});

test('copy lives in one module for WordingDocsEngineer', () => {
 assert.equal(REVIEW_COPY.ending.review,'Review and apply'); assert.equal(REVIEW_COPY.ending.deletes(1),'deletes 1 file'); assert.equal(REVIEW_COPY.ending.state.review_ready(3),'Ready to review · 3 files');
 for(const file of ['FileDiffCard.tsx','EndingCard.tsx']){
  const src=readFileSync(new URL(`../src/zer0/review/${file}`,import.meta.url),'utf8');
  assert.doesNotMatch(src,/>\s*[A-Z][a-z]+ [a-z]+[^<{]*</,`${file}: visible sentences come from reviewCopy.ts`);
 }
});

// ---- Owner's Run 2 findings (FINDINGS.md): never blank, never endless, failures stated plainly ----
test('failed or stopped runs say so plainly with the recorded one-line reason, never Ready to review', () => {
 const finalChecks=state({},{status:'failed',error:{what:'Coding Agent task failed.',why:'BUILD_FINAL_CHECKS_FAILED',change:'',verify:''}});
 const text=strip(card({state:finalChecks}));
 assert.match(text,/Didn’t finish · Some final checks did not pass. This draft cannot be applied./); assert.doesNotMatch(text,/Ready to review|Review and apply/);
 assert.match(strip(card({state:state({},{status:'failed',stopReason:'step_budget',error:{what:'x',why:'other',change:'',verify:''}})})),/Didn’t finish · The task reached its step limit./);
 assert.match(strip(card({state:state({},{status:'failed',stopReason:'unheard_of'})})),/Didn’t finish · This task could not finish./);
 const stopped=strip(card({state:state({result:null,diff:''},{status:'cancelled',stopReason:'cancelled'})}));
 assert.match(stopped,/Stopped · The task was stopped./); assert.doesNotMatch(stopped,/Ready to review|Review and apply|Checking files…/);
 assert.match(strip(card({state:state({result:null},{status:'review_ready',interruption:true})})),/^ ?Stopped · The task was stopped before it finished./);
 assert.equal(endingPhase(task({status:'review_ready',save:{authorization:'standing-consent',state:'unknown',reason:null,detail:null}} as Partial<BuildTaskView>)),'saveUnknown');
 assert.match(endingReason(task({status:'review_ready',save:{authorization:'standing-consent',state:'failed',reason:null,detail:null}} as Partial<BuildTaskView>))??'',/Saving failed/);
 for(const status of ['review_ready','approved','merged','failed','cancelled','discarded','rejected'] as const)assert.notEqual(endingPhase(task({status})),null,status);
 for(const status of ['queued','generating','testing'] as const)assert.equal(endingPhase(task({status})),null);
});

test('verification: pending and unknown show an outlined ? with words, never success', () => {
 const pending=card({state:state({result:null})});
 assert.match(pending,/<p class="zer0-ending-verify" data-tone="unconfirmed"><span class="zer0-ending-unconfirmed" aria-hidden="true">\?<\/span><span class="zer0-sr-only">Unconfirmed: <\/span>Checking files…<\/p>/);
 assert.doesNotMatch(pending,/Verifying result files…|Changed files/);
 assert.match(card({state:state({result:null,resultError:'boom'} as Partial<BuildState>)}),/Files not checked/);
 assert.match(card({state:state({stale:true})}),/Files not checked/);
 assert.match(card({state:state({result:result({taskId:'other'})})}),/Files not checked/);
 assert.doesNotMatch(card({state:state()}),/zer0-ending-verify/);
 assert.equal(endingVerification(state({result:null}),true),'timedOut'); assert.equal(endingVerification(state(),true),'confirmed');
 // Stopped without a candidate: nothing to verify, no pending line.
 assert.doesNotMatch(card({state:state({result:null},{status:'failed',candidateRecorded:false})}),/zer0-ending-verify/);
});

test('verification pending past the exported timeout says it couldn’t confirm, with no automatic retry', () => {
 mock.timers.enable({apis:['setTimeout']});
 let calls=0;const s=state({result:null,resultLoading:true} as Partial<BuildState>);
 const h=harness(()=>EndingCard({state:s,onOpenReview:()=>{calls++;},onLoadDiff:()=>{calls++;}}));
 try{
  let out=renderToStaticMarkup(<>{h.render() as React.ReactNode}</>);h.flush();
  assert.match(out,/Checking files…/);
  mock.timers.tick(RESULT_VERIFY_TIMEOUT_MS-1);out=renderToStaticMarkup(<>{h.render() as React.ReactNode}</>);h.flush();assert.match(out,/Checking files…/);
  mock.timers.tick(1);out=renderToStaticMarkup(<>{h.render() as React.ReactNode}</>);h.flush();
  assert.match(out,/Couldn’t check the result files<small> · ZER0 won’t try again by itself.<\/small>/);assert.doesNotMatch(out,/Checking files…/);
  assert.equal(calls,0,'no retry and no other request');
  assert.ok(RESULT_VERIFY_TIMEOUT_MS>=5000&&RESULT_VERIFY_TIMEOUT_MS<=60000);
 }finally{h.restore();mock.timers.reset();}
});

function clickFile(h:ReturnType<typeof harness>,path:string){
 const tree=h.render() as React.ReactNode;h.flush();
 elements(tree).find(b=>b.type==='button'&&b.props['aria-label']?.endsWith(`Show changes in ${path}`))!.props.onClick!();
 const after=h.render() as React.ReactNode;h.flush();
 return elements(after).find(e=>e.type===FileChangeView)?.props as {path:string;file:unknown;loading:boolean}|undefined;
}
test('clicking a file is never blank: diff when loaded, loading line, or Can’t show this file', () => {
 // Review panel did not open (interim, or a merged/auto-saved draft): show inline.
 let h=harness(()=>EndingCard({state:state(),onOpenReview:()=>undefined}));
 try{const view=clickFile(h,'app/index.html')!;assert.equal(view.path,'app/index.html');assert.ok(view.file);
  const html=renderToStaticMarkup(<FileChangeView {...view as {path:string;file:null}}/>);assert.match(html.replace(/<span class="zer0-syn-[a-z]+">([^<]*)<\/span>/g,'$1'),/&lt;h1&gt;Counter&lt;\/h1&gt;/,'B13: syntax spans wrap text nodes only');assert.doesNotMatch(html,/<h1>/);}finally{h.restore();}
 // Panel opened: the panel shows it, no inline duplicate.
 h=harness(()=>EndingCard({state:state(),onOpenReview:()=>true}));
 try{assert.equal(clickFile(h,'app/index.html'),undefined);}finally{h.restore();}
 // No review text yet: requests the first page once, shows a static loading line.
 let loads:boolean[]=[];let s=state({diff:''});
 h=harness(()=>EndingCard({state:s,onOpenReview:()=>undefined,onLoadDiff:more=>{loads.push(more);}}));
 try{clickFile(h,'app/app.js');assert.deepEqual(loads,[false]);
  s=state({diff:'',diffLoading:true});const tree=h.render() as React.ReactNode;h.flush();
  const view=elements(tree).find(e=>e.type===FileChangeView)!.props as {loading:boolean;file:unknown};assert.equal(view.loading,true);assert.equal(view.file,undefined);
  // The read failed: not loading any more, nothing re-requested, explicit notice.
  s=state({diff:'',diffLoading:false,error:'Invalid candidate page.'} as Partial<BuildState>);const done=h.render() as React.ReactNode;h.flush();
  const v2=elements(done).find(e=>e.type===FileChangeView)!.props as {path:string;loading:boolean;file:null};assert.equal(v2.loading,false);assert.deepEqual(loads,[false]);
  assert.match(renderToStaticMarkup(<FileChangeView {...v2}/>),/<strong>Can’t show this file<\/strong>/);
 }finally{h.restore();}
 // More pages: each cursor requested once, even if a page fails.
 loads=[];s=state({diff:'diff --git a/x b/x\n',diffCursor:'c2'});
 h=harness(()=>EndingCard({state:s,onOpenReview:()=>undefined,onLoadDiff:more=>{loads.push(more);}}));
 try{clickFile(h,'app/app.js');h.render();h.flush();h.render();h.flush();assert.deepEqual(loads,[true]);}finally{h.restore();}
 // A hung page read turns into Can’t show this file after the timeout.
 mock.timers.enable({apis:['setTimeout']});s=state({diff:'',diffLoading:true});
 h=harness(()=>EndingCard({state:s,onOpenReview:()=>undefined,onLoadDiff:()=>{}}));
 try{clickFile(h,'app/app.js');mock.timers.tick(RESULT_VERIFY_TIMEOUT_MS);const tree=h.render() as React.ReactNode;h.flush();
  assert.equal((elements(tree).find(e=>e.type===FileChangeView)!.props as {loading:boolean}).loading,false);}finally{h.restore();mock.timers.reset();}
});

test('requested-pages memory resets when task:revision changes (CR note 1), and copy holds the rows label (CR note 2)', () => {
 const loads:boolean[]=[];let s=state({diff:'diff --git a/x b/x\n',diffCursor:'c2',revision:'r1'} as Partial<BuildState>);
 const h=harness(()=>EndingCard({state:s,onOpenReview:()=>undefined,onLoadDiff:more=>{loads.push(more);}}));
 try{clickFile(h,'app/app.js');h.render();h.flush();assert.deepEqual(loads,[true]);
  s=state({diff:'diff --git a/x b/x\n',diffCursor:'c2',revision:'r1'} as Partial<BuildState>);h.render();h.flush();assert.deepEqual(loads,[true],'same revision: not re-requested');
  s=state({diff:'diff --git a/x b/x\n',diffCursor:'c2',revision:'r2'} as Partial<BuildState>);h.render();h.flush();assert.deepEqual(loads,[true,true],'new revision: fresh memory');
  s=state({diff:'',diffCursor:null,revision:'r3'} as Partial<BuildState>);h.render();h.flush();
  const tree=h.render() as React.ReactNode;h.flush();
  const button=elements(tree).find(b=>b.type==='button'&&b.props['aria-label']?.endsWith('Show changes in app/app.js'))!;
  button.props.onClick!();button.props.onClick!();button.props.onClick!();
  assert.deepEqual(loads,[true,true,false],'first page requested once per revision');
 }finally{h.restore();}
 assert.match(card({state:state()}),new RegExp(`<ul class="zer0-ending-rows" aria-label="${REVIEW_COPY.ending.rowsRegion}">`));
 const src=readFileSync(new URL('../src/zer0/review/EndingCard.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(src,/aria-label="[A-Z]/,'no literal aria-label copy in the card');
});

test('EndingCard shows a controller result timeout (state.resultTimedOut) as Couldn’t confirm, at once', () => {
 const s=state({result:null,resultTimedOut:REVIEW_COPY.ending.verify.resultReadTimedOut} as Partial<BuildState>);
 assert.equal(endingVerification(s,false),'timedOut');assert.match(card({state:s}),/Couldn’t check the result files/);
});

// ---- Loopfix (/workspace/zer0a/LOOPFIX-FIELDS.md, SSE 6c8d2d2): repeated final-check failure ----
test('loopfix shape: failed, inactive, BUILD_FINAL_CHECKS_FAILED + execution_failed shows Didn’t finish · <task.error.what>', () => {
 const what='Stopped after 3 identical final check results: Candidate whitespace: Whitespace errors: src/index.html:3';
 const loop={status:'failed',active:false,stopReason:'execution_failed',evidence:[{label:'Candidate whitespace',ok:false,detail:'src/index.html:3'}],
  error:{what,why:'BUILD_FINAL_CHECKS_FAILED',change:'Inspect the retained Coding and Runtime evidence.',verify:'Create a new task after resolving the failure.'}} as Partial<BuildTaskView>;
 assert.equal(endingPhase(task(loop)),'failed'); assert.equal(endingReason(task(loop)),what);
 const text=strip(card({state:state({},loop)}));
 assert.match(text,new RegExp(`Didn’t finish · ${what.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}`));
 assert.doesNotMatch(text,/A step failed, so the task stopped|Ready to review|Review and apply/);
 assert.match(text,/Checks · 1 of 1 failed/);
 // One plain line: whitespace and newlines collapse; very long reasons are capped; generic or missing what falls back.
 assert.equal(recordedFailureLine(task({...loop,error:{...loop.error!,what:'  Final checks failed\n  3 times  '}})),'Final checks failed 3 times');
 const long=recordedFailureLine(task({...loop,error:{...loop.error!,what:'x'.repeat(1000)}}))!;assert.ok(long.length<=300&&long.endsWith('…'));
 assert.equal(endingReason(task({...loop,error:{...loop.error!,what:''}})),'Some final checks did not pass. This draft cannot be applied.');
});

// ---- Owner's rulings as relayed by the zeroOS Coordinator, Nov 17: Show in Finder; one 'Approve for me' switch ----
const appliedState=(save=false)=>state({result:result({state:'applied'})},{status:'merged',...(save?{save:{authorization:'standing-consent',state:'saved',reason:null,detail:null}}:{})} as Partial<BuildTaskView>);
test('Show in Finder: only for a verified applied result and only when the host passes onShowInFinder', () => {
 let shown=0;
 for(const s of [appliedState(),appliedState(true)]){
  const h=harness(()=>EndingCard({state:s,onOpenReview:()=>{},onShowInFinder:()=>{shown++;}}));
  try{const b=elements(h.render() as React.ReactNode).find(e=>e.type==='button'&&words(e)==='Show in Finder');assert.ok(b);b!.props.onClick!();}finally{h.restore();}
 }
 assert.equal(shown,2);
 assert.doesNotMatch(card({state:appliedState()}),/Show in Finder/,'no prop, no button');
 for(const s of [state(),state({},{status:'approved'}),state({},{status:'failed'}),state({result:null},{status:'merged'}),state({stale:true,result:result({state:'applied'})},{status:'merged'})])
  assert.doesNotMatch(card({state:s,onShowInFinder:()=>{}}),/Show in Finder/);
 // Older turns keep it (it changes nothing); disabled follows the card.
 assert.match(card({state:appliedState(),onShowInFinder:()=>{},readOnly:true}),/>Show in Finder</);
 assert.match(card({state:appliedState(),onShowInFinder:()=>{},disabled:true}),/<button type="button" class="zer0-ending-secondary" disabled="">Show in Finder</);
});
test('Copy path: per applied file (absolute path), never for deleted files or unapplied drafts', () => {
 const html=card({state:appliedState()});
 assert.equal((html.match(/>Copy path</g)??[]).length,2,'3 files, 1 deleted');
 assert.doesNotMatch(card({state:state()}),/Copy path/);
 const h=harness(()=>EndingCard({state:appliedState(),onOpenReview:()=>{}}));
 try{const texts=elements(h.render() as React.ReactNode).filter(e=>e.type===CopyPathButton).map(e=>(e.props as unknown as {path:string}).path);
  assert.deepEqual(texts,['/synthetic/counter/app/index.html','/synthetic/counter/app/app.js']);}finally{h.restore();}
});
test('one Approve-for-me switch: review is the default, no per-area automatic-saving wording on the card', () => {
 const all=[card({state:state()}),card({state:appliedState(true)}),card({state:state(),applyMode:'oneStep'})].join(' ');
 assert.doesNotMatch(all,/automatic(ally)? sav|auto-?save|per[- ]area|working area|standing consent/i);
 assert.match(card({state:state(),diffSeenDigest:digest}),/>Review and apply</,'default applyMode is review');
 assert.doesNotMatch(JSON.stringify(REVIEW_COPY),/automatic(ally)? sav|auto-?save|per[- ]area|working area/i);
});

// ---- CR note 4 on 913d438: each Copy path button has its own accessible name ----
test('Copy path: visible label stays "Copy path"; each accessible name names its file', () => {
 const html=card({state:appliedState()});
 assert.match(html,/aria-label="Copy path of app\/index.html">Copy path</);
 assert.match(html,/aria-label="Copy path of app\/app.js">Copy path</);
 const names=[...html.matchAll(/aria-label="(Copy path[^"]*)"/g)].map(m=>m[1]);
 assert.equal(names.length,2); assert.equal(new Set(names).size,names.length,'no two Copy path buttons share a name');
 assert.equal(REVIEW_COPY.ending.copyPathLabel('app/a.js'),'Copy path of app/a.js');
 assert.equal('copyPathFor' in REVIEW_COPY.ending,false); assert.equal('showInFinderLabel' in REVIEW_COPY.ending,false,'Show in Finder is one card-level button');
 // The accessible name uses the same path the row shows in <code>.
 for(const p of ['app/index.html','app/app.js'])assert.match(html,new RegExp(`<code>${p}</code>[\\s\\S]*?aria-label="Copy path of ${p}">Copy path<`));
});
test('Copy path button copies the absolute path; Copied only after the write resolves; failure is stated', async () => {
 const writes:string[]=[];let fail=false;
 const nav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText:(t:string)=>{writes.push(t);return fail?Promise.reject(new Error('no')):Promise.resolve();}}}});
 const h=harness(()=>CopyPathButton({path:'/synthetic/counter/app/app.js',shownPath:'app/app.js'}));
 const button=()=>elements(h.render() as React.ReactNode).find(e=>e.type==='button')!;
 try{
  assert.equal(button().props['aria-label'],'Copy path of app/app.js');assert.equal(words(button()),'Copy path');
  button().props.onClick!();assert.deepEqual(writes,['/synthetic/counter/app/app.js']);
  await settle();assert.equal(words(button()),'Copied');assert.equal(button().props['aria-label'],'Copied path of app/app.js');
  fail=true;button().props.onClick!();await settle();
  assert.equal(words(button()),'Copy path');assert.match(words(h.render() as React.ReactNode),/Couldn’t copy the path\./);
 }finally{h.restore();if(nav)Object.defineProperty(globalThis,'navigator',nav);else delete (globalThis as {navigator?:unknown}).navigator;}
});
test('applyMode: nothing in lane source sets oneStep; the default is review', () => {
 for(const f of ['EndingCard.tsx','FileDiffCard.tsx','CopyPathButton.tsx','reviewCopy.ts','lineDiff.ts']){
  const src=readFileSync(new URL(`../src/zer0/review/${f}`,import.meta.url),'utf8');
  assert.doesNotMatch(src,/applyMode\s*[:=]\s*\{?\s*['"]oneStep['"]/,f);
 }
 assert.match(readFileSync(new URL('../src/zer0/review/EndingCard.tsx',import.meta.url),'utf8'),/applyMode='review'/);
});

// ---- WDE final wording pins (Nov 17) ----
test('WDE final copy: Copy path outcomes and the not-available notice, byte-exact', () => {
 const E=REVIEW_COPY.ending;
 assert.equal(E.copied,'Copied');
 assert.equal(E.copiedPathOf('app/app.js'),'Copied path of app/app.js');
 assert.equal(E.copyPathFailed,'Couldn\u2019t copy the path.');
 assert.equal(REVIEW_COPY.notAvailable,'Can\u2019t show this file');
 assert.equal(REVIEW_COPY.notAvailableDetail,'ZER0 couldn\u2019t read the changes to this file. It won\u2019t try again by itself.');
});
