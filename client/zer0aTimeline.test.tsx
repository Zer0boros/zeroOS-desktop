import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {VerificationState,DraftActivity,draftPhase,AmbiguityChips,EmptyCodingChat,modelIsWaitReason,ConversationWorkspace} from '../src/zer0/chat/ConversationWorkspace';
import {RecordedBuildActivity} from '../src/zer0/chat/BuildActivity';
import {runConfirmed,FileLabel,repeatLabel,BuildTimeline,timelineEntries,taskStateKey,budgetChip,isStopShortcut,BuildStatusLine,outputTail,oneLineReason,stoppedBeforeActing} from '../src/zer0/chat/BuildTimeline';
import {EvidenceMark,stepEvidence,runEvidence} from '../src/zer0/chat/evidence';
import {gb,WORKSPACE_COPY,STEP_VERBS,blockedAttempt,TIMELINE_COPY,DETAILS_COPY,EVIDENCE_COPY,LEGEND_ORDER,ROUTE_ASK_NOTICE,AMBIGUITY_COPY} from '../src/zer0/chat/timelineCopy';
import type {BuildState} from '../src/zer0/state/buildController';
import type {BuildRunView,BuildStepView,BuildTaskView} from '../shared/buildObservation';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';

/* ZER0 Coding Phase A · zer0a-timeline: A1 timeline, A3 evidence, A8 words/controls, A10 chips. */
const state=(task:BuildTaskView,steps:BuildStepView[]=[],runs:BuildRunView[]=[],extra:Partial<BuildState>={}):BuildState=>({task,steps,runs,cursor:null,stale:false,loading:false,busy:false,error:null,notice:null,uncertain:null,result:null,resultLoading:false,resultError:null,selectedFile:null,history:{},projects:[],tasks:[],...extra} as unknown as BuildState);
const failedRun=(lines:number):BuildRunView=>({id:'run-bad',argv:['--test','app/a.test.js'],state:'settled',result:{status:'failed',settlement:'confirmed_foreground',exitCode:1,exitSignal:null,durationMs:3,stdout:'',stderr:Array.from({length:lines},(_,i)=>`line ${i+1}`).join('\n')}});

test('A3: every symbol carries its word, a spoken label and a tooltip; Unconfirmed is an outlined ? in the warning tint',()=>{
 for(const kind of LEGEND_ORDER){const html=renderToStaticMarkup(<EvidenceMark kind={kind}/>);const copy=EVIDENCE_COPY[kind];
  assert.match(html,new RegExp(`data-evidence="${kind}" title="${copy.tooltip}"`));assert.match(html,new RegExp(`role="img" aria-label="${copy.word}"`));assert.match(html,new RegExp(`aria-hidden="true">${copy.word}<`));}
 assert.deepEqual(LEGEND_ORDER.map(k=>EVIDENCE_COPY[k].glyph),['✓','✕','⊘','?','','○','–']);
 const css=fs.readFileSync(new URL('../src/zer0/styles.css',import.meta.url),'utf8');
 assert.match(css,/\.zer0-evidence\[data-evidence="unconfirmed"\] \{ color:var\(--zer0-warning\); \}/);
 assert.match(css,/\.zer0-evidence\[data-evidence="unconfirmed"\] \.zer0-evidence-glyph \{ border:1\.25px solid currentColor; border-radius:50%;/);
 assert.doesNotMatch(css,/data-evidence="unconfirmed"[^}]*dashed/,'never a dashed ?');
 assert.match(css,/\.zer0-evidence\[data-evidence="done"\] \.zer0-evidence-glyph \{ color:var\(--zer0-success\); \}/);
 assert.match(css,/\.zer0-evidence\[data-evidence="failed"\] \.zer0-evidence-glyph \{ color:var\(--zer0-failure\); \}/);
 const pulse=css.match(/@media \(prefers-reduced-motion: no-preference\) \{ \.zer0-evidence\[data-evidence="working"\][^\n]*/)?.[0]??'';assert.match(pulse,/animation:zer0-progress-pulse/,'the dot pulses only when motion is allowed');
 assert.equal((css.match(/data-evidence="working"[^{\n]*\{[^}]*animation/g)??[]).length,1,'no unconditional pulse');
});

test('A3: unknown is never shown as done; exit 0 with nothing parsed is the neutral dash',()=>{
 assert.equal(stepEvidence({n:1,action:'WRITE',path:'a',outcome:'unknown',summary:''}),'unconfirmed');
 assert.equal(stepEvidence({n:1,action:'WRITE',path:'a',outcome:'unknown',summary:''},true),'working');
 assert.equal(stepEvidence({n:1,action:'READ',path:'a',outcome:'refused',summary:''}),'blocked');
 assert.equal(stepEvidence({n:1,action:'RUN',outcome:'confirmed',summary:''}),'noResults');
 assert.equal(stepEvidence({n:1,action:'INVALID',outcome:'confirmed',summary:''}),'failed');
 assert.equal(runEvidence({id:'r',argv:[],state:'settled',result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:1,stdout:'',stderr:''}}),'noResults');
 assert.equal(runEvidence({id:'r',argv:[],state:'unknown'}),'unconfirmed');
 assert.equal(runEvidence({id:'r',argv:[],state:'settled',result:{status:'weird',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:1,stdout:'',stderr:''}}),'unconfirmed');
});

test('A1: flat timeline · merged reads collapse, blocked attempts merge with a count, failures expose one-line reasons and the recorded command output',async()=>{
 const f=await conversationFixture();try{
  const steps:BuildStepView[]=[
   {n:1,action:'READ',path:'app/a.js',outcome:'confirmed',summary:'Read.'},{n:2,action:'READ',path:'app/b.js',outcome:'confirmed',summary:'Read.'},{n:3,action:'READ',path:'app/c.js',outcome:'confirmed',summary:'Read.'},
   {n:4,action:'EDIT',path:'app/a.js',outcome:'confirmed',summary:'Edited.',modelNote:'Short note.'},
   {n:5,action:'RUN',outcome:'refused',summary:'BUILD_RUN_ARGV: refused.\nsecond line never shown'},{n:6,action:'RUN',outcome:'refused',summary:'BUILD_RUN_ARGV: refused.'},
   {n:7,action:'INVALID',outcome:'confirmed',summary:'Model action was not valid JSON.'},
  ];
  assert.deepEqual(timelineEntries(steps).map(e=>[e.kind,e.steps.length]),[['reads',3],['step',1],['blocked',2],['step',1]]);
  const activity=state(conversationView('t',{stepCount:7,runCount:1}),steps,[failedRun(14)]);
  // Check the full activity component and the compact Coding transcript separately.
  const html=renderToStaticMarkup(<RecordedBuildActivity build={f.build} state={activity} commandRows/>);
  const transcript=renderToStaticMarkup(<DraftActivity build={f.build} state={activity}/>);
  assert.match(html,/<details class="zer0-timeline-group"><summary>[\s\S]*Read 3 files<\/span><\/summary>/,'successful reads are collapsed, one level');
  assert.match(html,/aria-label="Edited a.js, Done"/);assert.doesNotMatch(html,/aria-label="Edited a.js, Done"[^<]*<details/,'edits are a compact line');
  assert.match(html,/aria-label="2 attempts blocked · Tried to run a command, Blocked"/);assert.match(html,/<p class="zer0-timeline-reason">BUILD_RUN_ARGV: refused.<\/p>/);assert.doesNotMatch(html.slice(0,html.indexOf('zer0-build-details')),/second line never shown/,'one line of reason in the chat; the full record is in Details');
  assert.match(html,/aria-label="Unusable step, Failed"[\s\S]*Model action was not valid JSON/);
  const output=html.match(/aria-label="Command output">([^<]*)<\/pre>/)![1];assert.equal(output.trimEnd().split('\n').length,14);assert.match(output,/^line 1\nline 2[\s\S]*line 14/);
  assert.match(transcript,/<details class="zer0-completed-activity"><summary>Activity<\/summary>/);
  assert.match(transcript,/<p class="zer0-worked-for">Worked for/);
  assert.match(transcript,/<details class="zer0-timeline-group"><summary>Read 3 files<\/summary>[\s\S]*Read a\.js[\s\S]*Read b\.js[\s\S]*Read c\.js/);
  assert.match(transcript,/Edited 1 file[\s\S]*Edited a\.js/);
  assert.match(transcript,/Ran tests · failed[\s\S]*Command failed/);
  assert.match(transcript,/aria-label="Copy output"/);
  assert.equal(transcript.match(/aria-label="Command output">([^<]*)<\/pre>/)?.[1],output);
  assert.doesNotMatch(transcript,/BUILD_RUN_ARGV|second line never shown/);
  assert.match(html,/aria-label="Copy output"/);
  assert.equal((html.match(/zer0-evidence-legend/g)??[]).length,1,'one legend');assert.ok(html.indexOf('zer0-evidence-legend')>html.indexOf('<details class="zer0-build-details">'),'the legend lives in Details');
  assert.doesNotMatch(html,/zer0-command-warning|zer0-chat-activity|zer0-activity-diagnostics|zer0-progress-group|Diagnostics|Activity ·/,'no Activity, segment or Diagnostics nesting');
  assert.doesNotMatch(html,/not checked|No successful effect is claimed|No test PASS is inferred|Command exit success is not tested|did not open or try/,'caveat sentences removed');
  assert.match(html,/<dt>Model<\/dt><dd>Coder<\/dd>/);
 }finally{f.dispose();}
});

test('A1/A3: exactly one banner, for Unconfirmed; a live step is Working, not Unconfirmed; notes clamp with "more"',async()=>{
 const f=await conversationFixture();try{
  const long='A long agent note. '.repeat(20);
  const steps:BuildStepView[]=[{n:1,action:'WRITE',path:'app/x.js',outcome:'unknown',summary:'Not confirmed.',modelNote:long},{n:2,action:'EDIT',path:'app/y.js',outcome:'unknown',summary:'Pending.'}];
  const live=renderToStaticMarkup(<RecordedBuildActivity build={f.build} state={state(conversationView('t',{status:'generating',active:true,stepCount:2}),steps)}/>);
  assert.equal((live.match(/zer0-unconfirmed-banner/g)??[]).length,1);assert.match(live,/aria-label="Rewriting x.js, Unconfirmed"/);assert.match(live,/aria-label="Editing y.js, Working"[\s\S]*zer0-live-text/);
  assert.match(live,/<li class="zer0-timeline-note"><p>A long agent note/);assert.match(live,/<button type="button" class="zer0-timeline-more" aria-expanded="false">more<\/button>/);
  const clean=renderToStaticMarkup(<RecordedBuildActivity build={f.build} state={state(conversationView('t',{status:'generating',active:true,stepCount:1}),[steps[1]])}/>);
  assert.doesNotMatch(clean,/zer0-unconfirmed-banner/,'the step still in progress is not a banner');
  const stale=renderToStaticMarkup(<RecordedBuildActivity build={f.build} state={state(conversationView('t',{status:'generating',active:true,stepCount:1}),[steps[1]],[],{stale:true})}/>);
  assert.match(stale,/aria-label="Editing y.js, Unconfirmed"/);assert.doesNotMatch(stale,/zer0-live-text/,'stale never shimmers');
 }finally{f.dispose();}
});

test('A1: Details holds IDs, the 7-character digest, budgets, argv and capped output; the A4 +/− hook renders beside edits',async()=>{
 const f=await conversationFixture();try{
  const run=failedRun(250);const task=conversationView('task-id-1',{stepCount:1,runCount:1,bindingDigest:'abcdef0123456789'});
  const html=renderToStaticMarkup(<RecordedBuildActivity build={f.build} editStats={()=><b>+3 −1</b>} state={state(task,[{n:1,action:'CREATE',path:'app/n.js',outcome:'confirmed',summary:'Created.'}],[run])}/>);
  const details=html.slice(html.indexOf('<details class="zer0-build-details">'));
  assert.match(details,/<code>task-id-1<\/code>/);assert.match(details,/<code title="abcdef0123456789">abcdef0<\/code>/);assert.match(details,/--test app\/a.test.js/);assert.match(details,/Showing the last 200 of 250 lines/);
  assert.doesNotMatch(html.slice(0,html.indexOf('<details class="zer0-build-details">')),/task-id-1|abcdef0|--test app/,'nothing technical outside Details');
  assert.match(html,/aria-label="Created n.js, Done"><div class="zer0-timeline-line">[\s\S]*?<span class="zer0-timeline-edit-stats"><b>\+3 −1<\/b><\/span>/);
 }finally{f.dispose();}
});

test('A8: seven task states, Stopped before acting, and the 80% budget chip',()=>{
 const v=(o:Partial<BuildTaskView>)=>conversationView('t',o);
 assert.equal(taskStateKey(v({status:'queued',active:true})),'queued');assert.equal(taskStateKey(v({status:'generating',active:true})),'working');
 assert.equal(taskStateKey(v({status:'review_ready'})),'ready');assert.equal(taskStateKey(v({status:'merged'})),'applied');
 assert.equal(taskStateKey(v({status:'cancelled'})),'stopped');assert.equal(taskStateKey(v({status:'failed'})),'failed');
 assert.equal(taskStateKey(v({status:'merged',save:{authorization:'standing-consent',state:'unknown',reason:'interrupted',detail:null}})),'needsYou','unknown never reads as Applied');
 assert.equal(taskStateKey(v({status:'review_ready',interruption:true})),'needsYou');
 assert.equal(stoppedBeforeActing(v({status:'cancelled',stepCount:0,runCount:0})),true);assert.equal(stoppedBeforeActing(v({status:'cancelled',stepCount:1})),false);
 assert.equal(draftPhase(state(v({status:'cancelled',stepCount:0,runCount:0}))),'Stopped before acting');assert.equal(draftPhase(state(v({status:'cancelled',stepCount:2}))),'Stopped');
 const budget={steps:10,maxSteps:200,chargedTokens:0,maxTokens:1000,elapsedMs:0,maxWallMs:1000};
 assert.equal(budgetChip({...budget,chargedTokens:799}),null);assert.equal(budgetChip({...budget,chargedTokens:800}),'80% of token budget used');assert.equal(budgetChip({...budget,steps:190}),'95% of step budget used');
});

test('A8: status line is pinned while working (state · current step · elapsed); Cmd-. stops, Esc only from the timeline',()=>{
 const task=conversationView('t',{status:'generating',active:true,stepCount:1,budget:{steps:8,maxSteps:10,chargedTokens:0,maxTokens:100,elapsedMs:65000,maxWallMs:1000000}});
 const html=renderToStaticMarkup(<BuildStatusLine state={state(task,[{n:1,action:'READ',path:'app/a.js',outcome:'unknown',summary:''}])}/>);
 assert.match(html,/<div class="zer0-status-line" role="status" aria-live="polite">/);assert.match(html,/aria-label="Working"/);assert.match(html,/title="Reading a.js"/);assert.match(html,/1 min 5 s/);assert.match(html,/80% of step budget used/);assert.match(html,/Stop · ⌘\./);
 assert.equal(renderToStaticMarkup(<BuildStatusLine state={state({...task,active:false,status:'review_ready'})}/>),'');
 const key=(o:Partial<KeyboardEvent>)=>({key:'.',metaKey:false,ctrlKey:false,altKey:false,shiftKey:false,...o});
 assert.equal(isStopShortcut(key({metaKey:true}),false),true);assert.equal(isStopShortcut(key({}),false),false);assert.equal(isStopShortcut(key({metaKey:true,shiftKey:true}),false),false);
 assert.equal(isStopShortcut(key({key:'Escape'}),false),false,'Esc closes sheets elsewhere');assert.equal(isStopShortcut(key({key:'Escape'}),true),true);
 const source=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 assert.match(source,/window\.addEventListener\('keydown',onKey\)/);assert.match(source,/aria-keyshortcuts="Meta\+\."/);
});

test('A8: model shown only when it is the reason for waiting; empty coding chat shows the project, two grey lines and recent tasks',()=>{
 const online={status:'online'} as never,ready={readiness:{eligible:false,reason:'',selection:null,model:'m',observation:{loaded:true,state:'ready',codingLoaded:true,codingMatchesModel:true} as never},readinessLoading:false};
 assert.equal(modelIsWaitReason(online,ready),false);assert.equal(modelIsWaitReason({status:'offline'} as never,ready),true);
 assert.equal(modelIsWaitReason(online,{...ready,readiness:{...ready.readiness,observation:{loaded:false,state:'loading',codingLoaded:false,codingMatchesModel:true} as never}}),true);
 const s=state(conversationView('t',{}),[],[],{projects:[{id:'p1',name:'todo-app',path:'/synthetic/todo-app',allowedRoots:['app'],approvalScope:'project',createdByBuild:true}],tasks:[{id:'a',projectId:'p1',title:'Add dark mode',status:'merged',updatedAt:2,continuedFrom:null,successors:[]},{id:'b',projectId:'other',title:'Elsewhere',status:'merged',updatedAt:3,continuedFrom:null,successors:[]}]});
 const html=renderToStaticMarkup(<EmptyCodingChat projectId="p1" state={s}/>);
 assert.match(html,/<h2>todo-app<\/h2>/);assert.doesNotMatch(html,/\/synthetic\/todo-app/);assert.equal((html.match(/class="zer0-source-caption"/g)??[]).length,2);assert.match(html,/Add dark mode/);assert.doesNotMatch(html,/Elsewhere/);
});

test('A10: the ambiguity sentence becomes Explain / Build this chips that prefill a new turn and never send',async()=>{
 const f=await conversationFixture();try{
  f.navigation.setDraft('');const posts=f.calls.filter(c=>c.method==='POST').length;
  const chatState={...f.chat.getSnapshot(),notice:ROUTE_ASK_NOTICE};
  const html=renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={chatState} build={f.build} buildState={f.build.getSnapshot()}/>);
  assert.doesNotMatch(html,/Would you like an explanation/);assert.match(html,/role="group" aria-label="Explain or build\?"[\s\S]*>Explain<\/button>[\s\S]*>Build this<\/button>/);
  const tree=AmbiguityChips({chat:f.chat,state:chatState}) as React.ReactElement<{children:React.ReactElement<{onClick:()=>void;children:string}>[]}>;
  const build=tree.props.children.find(b=>b.props.children===AMBIGUITY_COPY.build)!;build.props.onClick();
  assert.match(f.navigation.getSnapshot().draft,/^Build this: /);assert.equal(f.calls.filter(c=>c.method==='POST').length,posts,'nothing is sent');
 }finally{f.dispose();}
});

test('copy lives in one module and helpers stay bounded',()=>{
 assert.equal(oneLineReason('first\nsecond'),'first');assert.equal(oneLineReason('x'.repeat(300)).length,160);
 assert.deepEqual(outputTail('a\nb\nc\n',2),{text:'b\nc',shown:2,total:3});
});

test('A1: a failed check sits after its RUN step only when the record proves the pairing',async()=>{
 const f=await conversationFixture();try{
  const steps:BuildStepView[]=[{n:1,action:'RUN',outcome:'confirmed',summary:'Ran.'},{n:2,action:'EDIT',path:'app/a.js',outcome:'confirmed',summary:'Edited.'}];
  const html=renderToStaticMarkup(<RecordedBuildActivity build={f.build} state={state(conversationView('t',{stepCount:2,runCount:1}),steps,[failedRun(3)])}/>);
  assert.ok(html.indexOf('Check 1 failed')<html.indexOf('Edited a.js'),'paired: right after its RUN step');
  const partial=renderToStaticMarkup(<RecordedBuildActivity build={f.build} state={state(conversationView('t',{stepCount:3,runCount:1}),steps,[failedRun(3)])}/>);
  assert.ok(partial.indexOf('Check 1 failed')>partial.indexOf('Edited a.js'),'unproven pairing: after the timeline');
 }finally{f.dispose();}
});

/* Scope addition (FINDINGS.md) · item 2: loops are visible by default, never auto-stopped. */
async function renderLoopTimeline(activity:BuildState){
 const f=await conversationFixture();
 try{return renderToStaticMarkup(<BuildTimeline build={f.build} state={activity}/>);}
 finally{f.dispose();}
}
test('loop surfacing: repeated edits of one file after a refused FINAL merge into one visible "N times" line',async()=>{
 const edit=(n:number,path='index.html',note?:string):BuildStepView=>({n,action:'EDIT',path,outcome:'confirmed',summary:'',...(note?{modelNote:note}:{})});
 const steps:BuildStepView[]=[edit(1),{n:2,action:'FINAL',outcome:'refused',summary:'BUILD_FINAL_CHECKS_FAILED: 2 tests failed'},...Array.from({length:12},(_,i)=>edit(3+i,'index.html',i===4?'try again':undefined)),edit(15,'app.js')];
 const entries=timelineEntries(steps);
 assert.deepEqual(entries.map(e=>[e.kind,e.steps.length]),[['step',1],['blocked',1],['repeat',12],['repeat',1]],'the first edit is ordinary; notes do not split the loop');
 assert.equal(repeatLabel(entries[2].steps),'Edited index.html 12 times after checks failed');
 const task=conversationView('t',{status:'generating',active:true,stepCount:15});
 const html=await renderLoopTimeline(state(task,steps));
 assert.match(html,/data-kind="repeat"[^>]*>.*Edited index\.html 12 times after checks failed/s,'one line, visible by default, not only a header count');
 assert.match(html,/data-evidence="blocked"/,'the refused FINAL keeps its own row');
 assert.match(html,/2 tests failed/,'with its one-line reason, expanded');
 assert.doesNotMatch(html,/<details[^>]*>[^]*12 times/,'the loop line is not hidden in a disclosure');
 // a confirmed FINAL ends the failure context; without a failure, edits never merge as a loop
 assert.ok(timelineEntries([edit(1),edit(2),edit(3)]).every(e=>e.kind!=='repeat'));
 assert.ok(timelineEntries([{n:1,action:'FINAL',outcome:'refused',summary:'x'},{n:2,action:'FINAL',outcome:'confirmed',summary:''},edit(3),edit(4)]).every(e=>e.kind!=='repeat'));
});

test('loop surfacing: a failed check paired with its RUN step starts the loop context',async()=>{
 const run=failedRun(3);const steps:BuildStepView[]=[{n:1,action:'RUN',outcome:'confirmed',summary:''},{n:2,action:'EDIT',path:'a.js',outcome:'confirmed',summary:''},{n:3,action:'EDIT',path:'a.js',outcome:'confirmed',summary:''}];
 const task=conversationView('t',{status:'generating',active:true,stepCount:3,runCount:1});
 const html=await renderLoopTimeline(state(task,steps,[run]));
 assert.match(html,/Edited a\.js 2 times after checks failed/);
});

/* item 3: verification never spins forever. */
test('verification state: no running check renders Unconfirmed with its word; working only while loading',()=>{
 const task=conversationView('t',{status:'merged'});
 const idle=renderToStaticMarkup(<VerificationState state={state(task)}/>);
 assert.match(idle,/data-evidence="unconfirmed"/);assert.match(idle,/Files not checked/);
 assert.doesNotMatch(idle,/data-evidence="working"|Verifying|…/);
 const loading=renderToStaticMarkup(<VerificationState state={state(task,[],[],{resultLoading:true})}/>);
 assert.match(loading,/data-evidence="working"/);assert.doesNotMatch(loading,/data-evidence="unconfirmed"/);
 const src=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(src,/Verifying result files…|verification is pending or unavailable/,'no endless spinner text left');
});

/* items 1 and 6: working state from existing data; composer visibly disabled while a task runs. */
test('working state: status line shows the step number, elapsed only after 10 s; composer stays enabled for steer while a task runs',async()=>{
 const at=(ms:number)=>conversationView('t',{status:'generating',active:true,stepCount:2,budget:{steps:2,maxSteps:10,chargedTokens:0,maxTokens:100,elapsedMs:ms,maxWallMs:1000000}});
 const early=renderToStaticMarkup(<BuildStatusLine state={state(at(4000))}/>);
 assert.match(early,/Step 3/);assert.match(early,/title="Working on the next step…"/);assert.match(early,/>Working<[\s\S]*> · <[\s\S]*>Step 3</);assert.doesNotMatch(early,/zer0-status-elapsed/);
 assert.match(renderToStaticMarkup(<BuildStatusLine state={state(at(12000))}/>),/class="zer0-status-elapsed">12 s<\/span>/);
 const f=await conversationFixture();try{const html=renderToStaticMarkup(<RecordedBuildActivity build={f.build} state={state(at(1000))}/>);
 assert.doesNotMatch(html,/No action recorded yet/,'no static placeholder');}finally{f.dispose();}
 const src=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 assert.match(src,/steerMode\?NEEDS_YOU_COPY\.placeholderWhileRunning|placeholderWhileRunning/);assert.doesNotMatch(src,/disabled=\{taskRunning\}/,'B8 CC:110: composer stays enabled while Build runs');
});

/* WDE FINAL copy (WDE-ZER0A-COPY-FINAL.md, sha256 a4de0c71…). */
test('WDE final copy: status time, loop line, verification, exit line, retire and the route-ask sentence',()=>{
 assert.equal(TIMELINE_COPY.stepNumber(3),'Step 3');
 assert.equal(TIMELINE_COPY.waitingForStep,'Working on the next step…');
 assert.deepEqual([12000,80000,600000,23*60000+40000,60000].map(TIMELINE_COPY.elapsedTime),['12 s','1 min 20 s','10 min','23 min','1 min']);
 assert.equal(TIMELINE_COPY.repeatedEdits('Edited index.html',12),'Edited index.html 12 times after checks failed');
 assert.equal(repeatLabel([{n:1,action:'EDIT',path:'index.html',outcome:'confirmed',summary:''}]),'Edited index.html','a single edit is never a loop line');
 /* 'Checking files…' / 'Files not checked' now come from HSE's REVIEW_COPY.ending.verify (pinned by HSE's tests). */
 assert.equal(TIMELINE_COPY.dismissDictationError,'Dismiss');assert.equal(TIMELINE_COPY.composerWhileRunning,'Add a steer…');
 assert.equal(DETAILS_COPY.exit(0,true,1234),'Exit code 0 · 1.2 s');
 assert.equal(DETAILS_COPY.exit(0,false,1234),'Exit code unknown · not confirmed');
 assert.equal(DETAILS_COPY.exit(null,true,1234),'Exit code unknown · not confirmed');
 assert.equal(DETAILS_COPY.retire,'Review and close this command');
 assert.equal(ROUTE_ASK_NOTICE,'Do you want an explanation, or changes to a code project?');
 const settled:BuildRunView={id:'r',argv:[],state:'settled',result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:1,stdout:'',stderr:''}};
 assert.equal(runConfirmed(settled),true);assert.equal(runConfirmed({...settled,state:'unknown'}),false);assert.equal(runConfirmed({...settled,result:{...settled.result!,settlement:'released'}}),false);
 const task=conversationView('t',{status:'generating',active:true,stepCount:2,budget:{steps:2,maxSteps:10,chargedTokens:0,maxTokens:100,elapsedMs:80000,maxWallMs:1000000}});
 const line=renderToStaticMarkup(<BuildStatusLine state={state(task)}/>);
 assert.match(line,/>Working<[\s\S]*>Step 3<\/span><span class="zer0-status-sep" aria-hidden="true"> · <\/span><span class="zer0-status-elapsed">1 min 20 s</);
 for(const file of ['src/zer0/chat/ConversationWorkspace.tsx','src/zer0/build/BuildWorkspace.tsx','src/zer0/chat/BuildTimeline.tsx']){
  const src=fs.readFileSync(new URL(`../${file}`,import.meta.url),'utf8');
  assert.doesNotMatch(src,/Review RUN retirement|settlement: |\{run\.result\.settlement\}|result\.settlement,/,`${file}: no raw settlement or old retire label`);
 }
});

/* A1 → A7 file rows: clickable only when the Review panel can open that file. */
test('file rows: a button only when canOpenFile(path) is true; otherwise plain text with no affordance',()=>{
 const step:BuildStepView={n:3,action:'EDIT',path:'app/index.html',outcome:'confirmed',summary:''};
 const opened:string[]=[];const files={canOpenFile:(p:string)=>p==='app/index.html',onOpenFile:(p:string)=>{opened.push(p);}};
 const yes=renderToStaticMarkup(<FileLabel label="Edited index.html" step={step} files={files}/>);
 assert.equal(yes,'Edited <button type="button" class="zer0-timeline-file" title="app/index.html">index.html</button>');
 const element=(FileLabel({label:'Edited index.html',step,files}) as React.ReactElement<{children:React.ReactElement<{onClick:()=>void}>[]}>).props.children[1];element.props.onClick();
 assert.deepEqual(opened,['app/index.html'],'onOpenFile gets the full path');
 assert.equal(renderToStaticMarkup(<FileLabel label="Edited index.html" step={step} files={{...files,canOpenFile:()=>false}}/>),'Edited index.html');
 assert.equal(renderToStaticMarkup(<FileLabel label="Edited index.html" step={step}/>),'Edited index.html','no props: plain text');
 assert.equal(renderToStaticMarkup(<FileLabel label="Tried to edit index.html" step={{...step,outcome:'refused'}} files={files}/>),'Tried to edit index.html','refused attempts are never links');
 const steps:BuildStepView[]=[{n:1,action:'READ',path:'app/a.js',outcome:'confirmed',summary:''},{n:2,action:'READ',path:'app/index.html',outcome:'confirmed',summary:''},step,{n:4,action:'CREATE',path:'app/b.js',outcome:'confirmed',summary:''}];
 const t=conversationView('t',{status:'review_ready',stepCount:4});
 const html=renderToStaticMarkup(<BuildTimeline build={{} as never} state={state(t,steps)} canOpenFile={files.canOpenFile} onOpenFile={files.onOpenFile}/>);
 assert.equal((html.match(/class="zer0-timeline-file"/g)??[]).length,2,'the read and the edit of index.html; a.js and b.js stay plain');
 const none=renderToStaticMarkup(<BuildTimeline build={{} as never} state={state(t,steps)}/>);
 assert.doesNotMatch(none,/zer0-timeline-file|<button[^>]*>index\.html/);
 const css=fs.readFileSync(new URL('../src/zer0/styles.css',import.meta.url),'utf8');
 assert.match(css,/\.zer0-timeline-file:hover/,'hover affordance only on the button class');
});

/* WDE final wording (17 Nov, passed at 3f4ad83). */
test('WDE final wording: tooltips, verbs, timeline and Details strings',()=>{
 assert.equal(EVIDENCE_COPY.failed.tooltip,'Failed · this step didn’t work');
 assert.equal(EVIDENCE_COPY.unconfirmed.tooltip,'Unconfirmed · the result couldn’t be checked');
 assert.equal(STEP_VERBS.INVALID[0],'Unusable step');
 assert.equal(blockedAttempt('SOMETHING'),'Tried to take a step');
 assert.equal(TIMELINE_COPY.noStepYet,'Starting…');assert.equal(TIMELINE_COPY.notLoaded,'Earlier steps aren’t shown here.');
 assert.equal(TIMELINE_COPY.unconfirmedBanner,'Some steps couldn’t be confirmed, so none of them count as done.');
 assert.equal(DETAILS_COPY.noStdout,'No output recorded.');assert.equal(DETAILS_COPY.noStderr,'No error output recorded.');
 assert.equal(DETAILS_COPY.receiptsIncomplete,'Some commands aren’t shown here.');assert.equal(DETAILS_COPY.summaryQuote,'ZER0’s summary');
});

/* A5 mount: Show in Finder is wired per turn; ResultCard's "Folder and paths" block is gone. */
test('A5 mount passes onShowInFinder (latest turn: revealResult(); earlier turns: revealResult(task.id))',()=>{
 const w=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 // Codex pass: the one TaskResultCard replaces the transcript EndingCard; the reveal wiring is unchanged.
 assert.match(w,/<TaskResultCard [\s\S]*?onShowInFinder=\{readOnly\?\(\)=>void build\.revealResult\(task\.id\):\(\)=>void build\.revealResult\(\)\}/);
 assert.doesNotMatch(w,/<EndingCard /,'no second result card in the transcript');
 assert.doesNotMatch(w,/Folder and paths|Copy folder path|zer0-result-location/);
});

/* WDE batch 3 (WDE-ZER0A-WORKSPACE-COPY-3.md, sha256 f770331f…): ConversationWorkspace wording, byte-exact. */
test('WDE batch 3: workspace wording lives in WORKSPACE_COPY and renders from there',()=>{
 const C=WORKSPACE_COPY;
 const exact:[string,string][]=[
  [C.outcomeUnconfirmed,'ZER0 couldn’t confirm what happened. Refreshing won’t send anything again. Send a new message to try again.'],
  [C.startOver,'Start over · keep what’s here'],
  [C.notAnswered,'No answer yet. Your message wasn’t sent again. Send it again to get an answer.'],
  [C.noCodingReply,'No reply was saved for this message.'],
  [C.responseStopped,'Response stopped.'],
  [C.replyNotSaved,'This reply wasn’t saved · copy it before you leave'],[C.copyReply,'Copy reply'],[C.dismissReply,'Dismiss'],
  [C.whichSource,'Which source should ZER0 use?'],
  [C.whereWork,'Where should this chat work?'],[C.suggested,'Suggested · '],[C.useIt,'Use it'],[C.notAllowed,'Not allowed'],[C.useZer0Folder,'Use the ZER0 folder'],[C.cancel,'Cancel'],
  [C.useProject,'Use a project'],[C.chooseProject,'Choose a project…'],[C.draftStatusNA,'Draft status not available'],
  [C.phases.generating,'Writing changes'],[C.phases.approved,'Ready to apply'],[C.phases.failed,'Draft didn’t finish'],[C.phases.rejected,'Not applied'],
  [C.phases.queued,'Preparing changes'],[C.phases.preparing,'Preparing changes'],[C.phases.applying,'Applying changes'],[C.phases.testing,'Checking changes'],[C.phases.review_ready,'Draft ready'],[C.phases.merged,'Applied to your folder'],[C.phases.cancelled,'Stopped'],[C.phases.discarded,'Draft discarded'],
  [C.savedToFolder,'Saved to your folder'],[C.saveFailed,'Save failed'],[C.saveUnconfirmed,'Save unconfirmed'],[C.draftReadyNotSaved,'Draft ready · not saved yet'],
  [C.stepsUnavailable,'Steps for this message aren’t available. Refresh the chat to see what was saved.'],
  [C.interrupted,'The task was interrupted. Its work is kept. Continue checks it again first.'],
  [C.reviewNotes,'Review notes'],[C.notesOnDraft,'Notes on this draft'],[C.risk('low'),'Risk: low.'],[C.noNotes,'No notes'],
  [C.securityCheck,'Security check'],[C.noProblems,'No problems found'],[C.sideBefore,'before'],[C.sideAfter,'after'],[C.atPointer('/a/0'),'at /a/0'],
  [C.checkedFiles(3),'Checked 3 files.'],[C.whatWasChecked,'What was checked'],[C.ruleRow('R1',4,2),'R1: 4 checked, 2 skipped'],
  [C.stopReview,'Stop review'],[C.review,'Review'],[C.reviewing,'Reviewing this draft…'],[C.reviewFailed('x'),'Review didn’t work: x'],
  [C.stopSecurity,'Stop security check'],[C.checkingSecurity,'Checking security…'],[C.stopping,'Stopping…'],
  [C.result,'Result'],[C.savedVersion,'Saved version'],[C.attachFailed,'This file couldn’t be attached.'],
  [C.folderSpace,'ZER0 folder space'],[C.folderFull,'The ZER0 folder is full'],[C.noFilesDeleted,'No files were deleted. Free up space or raise the limit, then send your message again.'],
  [C.using(3*1024**3),'Using 3 GB.'],[C.locationRow('/p',1.5*1024**3),'/p · 1.5 GB'],[C.unfinishedKept,'Unfinished folders kept:'],[C.spaceLimit,'Space limit (GB)'],[C.raiseLimit,'Raise limit'],
  [C.chooseFolder,'Choose a folder for this chat'],[C.reviewCurrentDraft,'Review current draft'],[C.somethingWrong,'Something went wrong.'],[C.savedWork,'Saved work'],
 ];
 for(const [actual,expected] of exact)assert.equal(actual,expected);
 assert.equal(gb(10*1024**2),'<0.1 GB');
 const w=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 const gone=['unadmitted Build reference','Coding settlement','retained worktrees','Checkset 2','Budget (GiB)','Use a new turn','The saved turn was not replayed','Dismiss unpersisted reply','Which approved source','Grant unavailable','Use ZER0 workspace','Use an approved project','Draft status unavailable','Generating changes','Ready to Apply','Draft needs attention','Draft not approved','Save outcome unknown','not saved automatically','Build activity unavailable','Interrupted work is retained','Advisory for this reviewed snapshot','No advisory findings','Static security observations','No patterns found','before (historical)','after (proposed)','JSON pointer','Rule coverage','inspected images','Review unavailable:','Checking draft security','Recorded result','historical receipt','Attachment bytes unavailable','Attachment unavailable','Workspace space is full','Resolve capacity','Incomplete folders retained','Save and restored work'];
 for(const text of gone)assert.ok(!w.includes(text),`still hard-coded: ${text}`);
});

/* Existing WDE strings, pinned on their own. */
test('pins: INVALID is "Unusable step", the blocked fallback is "Tried to take a step", noStepYet is "Starting…"',()=>{
 assert.deepEqual(STEP_VERBS.INVALID,['Unusable step','Unusable step']);
 assert.equal(blockedAttempt('UNKNOWN_ACTION'),'Tried to take a step');
 assert.equal(TIMELINE_COPY.noStepYet,'Starting…');
});

/* WDE batch 3b (WDE-ZER0A-WORKSPACE-COPY-3b.md, sha256 20a8b7e2…): Restored work, :206-207 at 3e259ea, byte-exact. */
test('WDE batch 3b: Restored work wording lives in WORKSPACE_COPY; ids under Details; sizes via gb()',async()=>{
 const C=WORKSPACE_COPY;
 for(const [got,want] of [
  [C.restoredWork,'Restored work'],
  [C.restoredReadOnly,'Read only. Saved versions are restored. Changes that were never saved may be missing. Opening restored work starts a new chat in a new folder.'],
  [C.showRestored,'Show restored work'],
  [C.restoredCounts(2,1),'2 unfinished drafts restored · 1 couldn’t be restored.'],[C.nothingRestored,'Nothing was restored.'],
  [C.externalNotRestored(['A','B']),'Folders outside ZER0 weren’t restored: A, B'],
  [C.someNotRestored,'Some files weren’t restored. They can’t be opened from here.'],
  [C.allowFoldersIn('P',2*1024**3,3,1.5*1024**3),'Allow ZER0 folders in P · up to 2 GB and 3 folders · keeps at least 1.5 GB free.'],[C.allow,'Allow'],
  [C.restoredRow('todo'),'todo · restored · read only'],
  [C.opensIn('P'),'Opens in a new folder in P. You’ll review it before anything is applied.'],[C.allowFoldersFirst,'Allow ZER0 folders first.'],
  [C.showFiles,'Show files'],[C.openInNewChat,'Open in a new chat'],
 ] as const)assert.equal(got,want);
 const src=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 const seed=src.slice(src.indexOf('export function SeedControls'));
 for(const old of ['Git bundles','uncommitted worktrees','Adoption creates','Inspect verified temporary restore','No managed captures','captured failed drafts','not capturable','External folders not captured','none recorded','Completed with exclusions','Allow new working locations','Free-space floor','GiB','Allow managed area for adoption','Restored work — read only','Area consent required','per-chat folder','Fresh Review/Apply','Inspect captured source','Adopt into a new chat','1024**3'])assert.ok(!seed.includes(old),old);
});

test('pin (CR note on 3e259ea): gb() shows an en dash for NaN, undefined, negative and non-finite input',()=>{
 for(const bad of [NaN,undefined,-1,Infinity,-Infinity] as unknown as number[])assert.equal(gb(bad),'–',String(bad));
 assert.equal(gb(0),'0 GB');assert.equal(gb(2*1024**3),'2 GB');assert.equal(gb(1.5*1024**3),'1.5 GB');assert.equal(gb(1),'<0.1 GB');
});

/* WDE batch 3c (WDE-ZER0-STRINGS-FINAL.md, sha256 1d87cbab…): SeedControls :209, byte-exact; digest under Details. */
test('WDE batch 3c: Restored files, not-checked line, Check what happened',()=>{
 const C=WORKSPACE_COPY;
 assert.equal(C.restoredFiles,'Restored files');
 assert.equal(C.notCheckedHere('todo-app'),'todo-app · Not checked here. Earlier test results and approvals don’t carry over.');
 assert.equal(C.checkWhatHappened,'Check what happened');
 const src=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 for(const old of ['Restored source','Unvalidated here','no test PASS or approval transferred','Read seed operation outcome'])assert.ok(!src.includes(old),old);
 assert.match(src,/<p>\{WORKSPACE_COPY\.notCheckedHere\(inspection\.label\)\}<\/p><details><summary>\{WORKSPACE_COPY\.details\}<\/summary><p>\{inspection\.filesDigest\}<\/p><\/details>/);
});

/* WDE batch 3d (WDE-ZER0-STRINGS-FINAL.md, sha256 cf57e11e…): Save elsewhere block :205-206, byte-exact; body follows GATES_COPY.saveSource(...) + ". ". */
test('WDE batch 3d: Save elsewhere, Save a new copy, copy body; no hard-coded Review/Apply left in the block',()=>{
 const C=WORKSPACE_COPY;
 assert.equal(C.saveElsewhere,'Save elsewhere…');
 assert.equal(C.saveCopyTitle,'Save a new copy');
 assert.equal(C.saveCopyBody,'Creates a new chat and folder. The original files and approvals stay as they are. Review the copy before you apply it.');
 const src=fs.readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx',import.meta.url),'utf8');
 for(const old of ['>Save elsewhere…<','<h3>Save a new copy</h3>','Source files and approvals stay unchanged','the copy needs fresh Review/Apply'])assert.ok(!src.includes(old),old);
 // Codex pass: the trigger lives in the result card's More menu ("Save a copy elsewhere…").
 assert.match(src,/placement==='menu'&&!proposal&&<button[^\n]*>\{CODEX_COPY\.card\.saveCopy\}<\/button>/);
 assert.match(src,/<h3>\{WORKSPACE_COPY\.saveCopyTitle\}<\/h3><p>\{GATES_COPY\.saveSource\(reviewFolderName\(buildState\)\)\}\. \{WORKSPACE_COPY\.saveCopyBody\}<\/p>/);
});
