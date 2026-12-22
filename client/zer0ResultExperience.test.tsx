import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ConversationWorkspace,DraftActivity,HistoricalResult,ResultCard,TurnBuildActivity} from '../src/zer0/chat/ConversationWorkspace';
import {recordedFileChanges,remainingChecks} from '../src/zer0/chat/BuildActivity';
import {BUILD_RESULT_LINK_STALE,BUILD_RESULT_SUPERSEDED,BuildController,type BuildState} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {commandOutput} from '../src/zer0/chat/runPresentation';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {elements,harness,settle,words,type TestElement} from './phase2dUiHarness';
import type {BuildResultView,BuildRunView,BuildStepView,BuildTaskView} from '../shared/buildObservation';

/** Result Experience v1: Codex-style final result over existing Coding projections only. */
const saved={commit:'a'.repeat(40),parent:'b'.repeat(40),tree:'c'.repeat(40)};
const applied=(taskId:string,digest='d'.repeat(64),patch:Partial<BuildResultView>={}):BuildResultView=>({version:1,taskId,revision:'rev-'+taskId+'-'+digest.slice(0,4),candidateDigest:digest,state:'applied',directory:'/synthetic/zeroOS Workspaces/counter',files:[{path:'app/index.html',change:'created'},{path:'app/style.css',change:'updated'},{path:'app/old.js',change:'removed'}],...patch});
const passed:BuildRunView={id:'run-pass',argv:['--test','app/check.test.js'],state:'settled',result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:40,stdout:'ok 1\n',stderr:'',tests:{status:'passed',current:true,counts:{tests:3,passed:3,failed:0,skipped:0,todo:0,cancelled:0}}}};
const failedRun:BuildRunView={id:'run-fail',argv:['--test','app/check.test.js'],state:'settled',result:{status:'failed',settlement:'confirmed_foreground',exitCode:1,exitSignal:null,durationMs:40,stdout:'',stderr:'not ok 1',tests:{status:'failed',current:true,counts:{tests:1,passed:0,failed:1,skipped:0,todo:0,cancelled:0}}}};
const steps:BuildStepView[]=[{n:1,action:'CREATE',path:'app/index.html',outcome:'confirmed',summary:'Created complete file.'},{n:2,action:'WRITE',path:'app/style.css',outcome:'confirmed',summary:'Wrote complete file.'},{n:3,action:'WRITE',path:'app/secret.txt',outcome:'refused',summary:'Refused.'},{n:4,action:'EDIT',path:'app/maybe.js',outcome:'unknown',summary:'Not confirmed.'}];

async function single(task:BuildTaskView,result:BuildResultView|string|null,{runs=[] as BuildRunView[],rows=[] as BuildStepView[]}={}){
 const f=await conversationFixture();let current=result;
 const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));
  if(u.pathname==='/coding/build/task')return new Response(JSON.stringify({ok:true,data:{version:1,id:task.id,revision:'r1',unchanged:false,reset:true,task,steps:rows,runs,nextCursor:null}}));
  if(u.pathname==='/coding/build/result'){if(typeof current==='string'||!current)return new Response(JSON.stringify({ok:false,error:{message:current??'unavailable'}}),{status:409});const path=u.searchParams.get('path');return new Response(JSON.stringify({ok:true,data:path?{...current,file:{path,text:`bytes of ${path}`,sha256:'0'.repeat(64)}}:current}));}
  return f.fetcher(input,init);};
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});await build.selectTask(task.id);
 return {f,build,set:(v:BuildResultView|string|null)=>{current=v;},html:()=>renderToStaticMarkup(<DraftActivity build={build} state={build.getSnapshot()}/>),dispose:()=>{build.dispose();f.dispose();}};
}

test('command output keeps genuine test names, assertions and stderr regardless of their wording',()=>{
 const stdout='not ok 1 - Blocked requests use run_fixture_123\n  error: Pipe EOF while closing a test stream';
 const stderr='run_fixture_123\nBlocked';
 const result={...failedRun.result!,stdout,stderr};
 assert.equal(commandOutput({...failedRun,result}),stdout+'\n'+stderr);
 assert.equal(commandOutput({...failedRun,result:{...result,status:'not_started',settlement:'not_started'}}),'');
 assert.equal(commandOutput({...failedRun,state:'unknown',result:{...result,status:'unknown',settlement:'unknown'}}),'');
});

test('Coding reports the observed engine in More checks and only announces an actual fallback', async () => {
 const f = await conversationFixture();
 try {
  const base = f.build.getSnapshot();
  const task = conversationView('engine', {status:'review_ready', inference:{engine:'omlx',fellBack:false}});
  const state = {...base, task};
  const more = renderToStaticMarkup(<ResultCard build={f.build} state={state}/>);
  assert.match(more, /More checks[\s\S]*Engine · oMLX/);
  assert.doesNotMatch(more, /tokens\/s/);
  const measured = {...state, task:{...task, inference:{engine:'mlx' as const, fellBack:false,
    generationTps:21.25, promptTps:104.5}}};
  const measuredHtml = renderToStaticMarkup(<ResultCard build={f.build} state={measured}/>);
  assert.match(measuredHtml, /More checks[\s\S]*Last model reply[\s\S]*Output speed · 21\.3 tokens\/s/);
  assert.match(measuredHtml, /Prompt processing · 104\.5 tokens\/s/);
  assert.doesNotMatch(renderToStaticMarkup(<ResultCard build={f.build} state={{...measured,stale:true}}/>), /tokens\/s/);
  assert.doesNotMatch(renderToStaticMarkup(<DraftActivity build={f.build} state={state}/>), /Used direct MLX/);
  const fallback = {...state, task:{...task,inference:{engine:'mlx-fallback' as const,fellBack:true}}};
  assert.match(renderToStaticMarkup(<ResultCard build={f.build} state={fallback}/>), /Engine · MLX \(fallback\)/);
  assert.match(renderToStaticMarkup(<DraftActivity build={f.build} state={fallback}/>), /Used direct MLX/);
  const fallbackNote = (fallbackReason?: import('../shared/buildObservation').CodingFallbackReason) =>
    renderToStaticMarkup(<DraftActivity build={f.build} state={{...state, task:{...task,
      inference:{engine:'omlx', fellBack:true, fallbackReason}}}}/>);
  assert.match(fallbackNote('reservation-wait'), /waited for an available slot or reservation/);
  assert.match(fallbackNote('memory-unverified'), /couldn’t confirm the available memory/);
  assert.match(fallbackNote('memory-limit'), /memory check did not allow this step/);
  const restart = fallbackNote('memory-recheck');
  assert.match(restart, /Used direct MLX for a step/);
  assert.match(restart, /A memory check put oMLX restarts on hold/);
  assert.doesNotMatch(restart, /was waiting|restart zeroOS/i);
  const admission = fallbackNote('memory-pressure');
  assert.match(admission, /busy/i);
  assert.match(admission, /memory pressure/i);
  assert.doesNotMatch(admission, /detected memory pressure/i);
  assert.match(fallbackNote('app-missing'), /oMLX app.*missing/i);
  assert.doesNotMatch(fallbackNote(), /unavailable|memory pressure/i);
  assert.doesNotMatch(renderToStaticMarkup(<ResultCard build={f.build} state={{...fallback,stale:true}}/>), /Engine ·/);
 } finally { f.dispose(); }
});

test('successful saved Build explains files, saved locations, the receipt that ran and what stays unverified',async()=>{
 const s=await single(conversationView('ok',{status:'merged',save:{authorization:'standing-consent',state:'saved',reason:null,detail:null},savedVersion:saved,runCount:1,latestRun:passed,finalSummary:'Built a counter with a reset button.'}),applied('ok'),{runs:[passed],rows:steps.slice(0,2)});
 try{await s.build.loadResult();const out=s.html();
  assert.match(out,/aria-label="Build outcome"/);assert.match(out,/zer0-codex-summary[\s\S]*Built a counter with a reset button/);
  // Codex pass: one TaskResultCard replaces the A5 ending card in the transcript (same facts, quieter).
  assert.match(out,/class="zer0-codex-file"[^>]*>[\s\S]*?<code>app\/index.html<\/code>/,'the result card lists the files');assert.doesNotMatch(out,/class="zer0-result-files"/,'no duplicate ResultCard list');assert.doesNotMatch(out,/created · \/synthetic/);
  assert.doesNotMatch(out,/zer0-result-location|zer0-result-actions|Folder and paths/,'A5: ResultCard retired');assert.match(out,/class="zer0-codex-menu"[\s\S]*?>Show in Finder<\/button>/,'Show in Finder lives in the result card\'s More menu');
  assert.match(out,/<li data-status="D">[\s\S]*?<code>app\/old.js<\/code>/,'removed files are flagged as deletions');
  assert.match(out,/<summary>Ran tests · 3 passed<\/summary>/);
  // int-b69190: UIP rows (fix b69188) carrying Codex receipt counts.
  assert.match(out,/<strong>Tests<\/strong> · <span>3 passed<\/span>/);
  assert.match(out,/<strong>Tried it<\/strong> · <span>not run<\/span>/);
  assert.doesNotMatch(out,/Finished, no results|Command exited 0 · settled|Step journal|Checking files…/);
  assert.match(out,/zer0-codex-card[\s\S]*aria-label="Applied"[\s\S]*<span class="zer0-codex-count">Edited 3 files</);
  assert.ok(out.indexOf('zer0-completed-activity')<out.indexOf('zer0-worked-for'));
  assert.ok(out.indexOf('zer0-worked-for')<out.indexOf('Build outcome'),'final result follows the recorded activity');
 }finally{s.dispose();}
});

test('a verified file read stays bound to the digest it was shown with (A5: ResultCard shows no file UI)',async()=>{
 const s=await single(conversationView('bind',{status:'merged',savedVersion:saved}),applied('bind'));
 const h=harness(()=>ResultCard({build:s.build,state:s.build.getSnapshot()}));
 try{h.render();h.flush();await settle();assert.equal(s.build.getSnapshot().result?.taskId,'bind');
  const digest=s.build.getSnapshot().result!.candidateDigest;await s.build.loadResult('app/index.html',digest);await settle();
  const read=s.f.calls.length;assert.equal(s.build.getSnapshot().selectedFile,'app/index.html');assert.match(s.build.getSnapshot().result?.file?.text??'',/bytes of app\/index.html/);
  assert.equal(renderToStaticMarkup(<ResultCard build={s.build} state={s.build.getSnapshot()}/>),'','no result, file or verification UI left in ResultCard');
  assert.equal(read,s.f.calls.length,'no other route is used to open a file');
  // The saved source changes after the link was shown: refuse instead of showing different bytes.
  s.set(applied('bind','e'.repeat(64)));await s.build.loadResult('app/style.css',digest);await settle();
  assert.equal(s.build.getSnapshot().result,null);assert.equal(s.build.getSnapshot().resultError,BUILD_RESULT_LINK_STALE);
  assert.doesNotMatch(s.build.getSnapshot().result?.file?.text??'',/bytes of app\/style.css/);
  // Revoked or unavailable source is refused by Coding and never shown.
  s.set('Current result grant unavailable.');await s.build.loadResult('app/index.html');assert.match(s.build.getSnapshot().resultError??'',/Current result grant unavailable/);assert.equal(s.build.getSnapshot().result,null);
 }finally{h.restore();s.dispose();}
});

test('failed Build is plain about failure, keeps failed receipts visible and claims no saved location',async()=>{
 const task=conversationView('bad',{status:'failed',runCount:1,latestRun:failedRun,error:{what:'The draft did not pass its final checks.',why:'X',change:'Inspect retained bytes.',verify:'Y'}});
 const s=await single(task,{...applied('bad'),state:'failed'},{runs:[failedRun]});
 try{await s.build.loadResult();const out=s.html();
  assert.match(out,/zer0-codex-card" aria-label="[^"]*" data-status="failed" data-tone="failure"/);assert.match(out,/Didn’t finish/);assert.match(out,/This task could not finish/);assert.match(out,/<strong>Tests<\/strong> · <span>1 failed<\/span>/);
  assert.match(out,/Ran tests · 1 failed/);assert.doesNotMatch(out,/Failed draft · read only|Saved in |Show in Finder|does not prove/);
 }finally{s.dispose();}
});

test('final-check failure has a plain result and one command tally with technical evidence collapsed',async()=>{
 const task=conversationView('plain',{status:'failed',runCount:2,error:{what:'Coding Agent task failed.',why:'BUILD_FINAL_CHECKS_FAILED',change:'Inspect retained bytes.',verify:'Retained check evidence.'}});
 const s=await single(task,{...applied('plain'),state:'failed'},{runs:[failedRun,passed]});
 try{await s.build.loadResult();const out=s.html();
  assert.match(out,/Didn’t finish/);assert.doesNotMatch(out,/Failed draft · read only/);
  assert.match(out,/Some final checks did not pass. This draft cannot be applied./);
  assert.match(out,/<strong>Checks<\/strong> · <span>failed<\/span>/);
  assert.match(out,/Ran tests · 3 passed/,'a settled retry supersedes an earlier identical run');
  assert.match(out,/<strong>Tests<\/strong> · <span>3 passed<\/span>/);
  assert.match(out,/Tell ZER0 what to fix in the message box below/);
  assert.doesNotMatch(out,/BUILD_FINAL_CHECKS_FAILED|Step journal|<h3>FAILED|<button[^>]*>Apply|All tests passed/);
 }finally{s.dispose();}
});

test('a recorded failed check displays its real count and keeps internal diagnostics hidden',async()=>{
 const task=conversationView('failed-check-count',{status:'failed',
  evidence:[{label:'HTML syntax',ok:false,detail:'BUILD_FINAL_CHECKS_FAILED'}],
  error:{what:'Coding Agent task failed.',why:'BUILD_FINAL_CHECKS_FAILED',change:'Correct the source.',verify:'Re-run checks.'}});
 const s=await single(task,{...applied(task.id),state:'failed'});
 try{
  await s.build.loadResult();
  const out=s.html();
  assert.match(out,/<strong>Checks<\/strong> · <span>1 of 1 failed<\/span>/);
  assert.match(out,/Some final checks did not pass. This draft cannot be applied./);
  assert.doesNotMatch(out,/BUILD_FINAL_CHECKS_FAILED|Checks · not run/);
 }finally{s.dispose();}
});

test('unknown saving keeps reconciliation ahead of a new correction request',async()=>{
 const task=conversationView('unknown',{status:'failed',save:{authorization:'standing-consent',state:'unknown',reason:'interrupted',detail:null},error:{what:'Save failed.',why:'Unknown write.',change:'Inspect retained bytes.',verify:'Retained evidence.'}});
 const s=await single(task,null);
 try{const out=s.html();
  assert.match(out,/save outcome is unknown/);assert.match(out,/Save unconfirmed/);
  assert.doesNotMatch(out,/Tell ZER0 what to fix|Your files are unchanged|Nothing was saved/);
 }finally{s.dispose();}
});

test('no RUN receipts show that tests did not run and hide refused or unknown steps',async()=>{
 const task=conversationView('norun',{status:'review_ready',runCount:0,finalSummary:'All tests PASS'});
 const state:BuildState={...(await conversationFixture()).build.getSnapshot(),task,steps};
 const items=remainingChecks(state);
 assert.ok(!items.some(item=>/not verified|does not prove|did not open/.test(item)),'A3 removed the caveat sentences');assert.ok(items.includes('Not saved to your folder yet.'));
 assert.ok(items.includes('Some actions are UNKNOWN — their effect is not confirmed.'));assert.ok(items.includes('1 attempted action was refused and had no effect.'));
 const f=await conversationFixture();try{const out=renderToStaticMarkup(<DraftActivity build={f.build} state={{...f.build.getSnapshot(),task,steps}}/>);
  assert.equal((out.match(/<strong>Tests<\/strong> · <span>none run<\/span>/g)??[]).length,1);/* int-b69190: UIP row for no receipts */assert.doesNotMatch(out,/All tests PASS|secret.txt|maybe.js|Step journal/);}finally{f.dispose();}
 assert.deepEqual(recordedFileChanges(steps),[{path:'app/index.html',change:'created'},{path:'app/style.css',change:'updated'}]);
});

test('earlier saved revision lists its recorded files but refuses stale links; the latest revision opens after revisiting the chat',async()=>{
 const f=await conversationFixture();try{
  f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});const id=f.chat.getSnapshot().selectedId!;
  f.setHead(conversationView('task-1',{status:'merged',savedVersion:saved,draft:{id:'draft-1',revision:1,conversationId:id,access:'user',headId:'task-1'}}));f.setResult('task-1',applied('task-1'));await f.build.refresh();
  f.navigation.setDraft('Add a second counter');await f.chat.send();
  f.setHead(conversationView('task-2',{status:'merged',savedVersion:{...saved,commit:'f'.repeat(40)},draft:{id:'draft-1',revision:2,conversationId:id,access:'user',headId:'task-2'}}));f.setResult('task-2',applied('task-2','2'.repeat(64)));await f.chat.refresh();
  const old=f.build.getSnapshot().history?.['task-1'];assert.ok(old?.task);assert.equal(old.task.draft?.headId,'task-2');
  const earlier=renderToStaticMarkup(<HistoricalResult build={f.build} state={old}/>);assert.match(earlier,new RegExp(BUILD_RESULT_SUPERSEDED));assert.doesNotMatch(earlier,/zer0-file-link/);assert.ok(earlier.includes('a'.repeat(40)));
  const recorded=renderToStaticMarkup(<HistoricalResult build={f.build} state={{...old,steps}}/>);assert.match(recorded,/<span>index.html<\/span><small>created · recorded/);assert.doesNotMatch(recorded,/zer0-file-link|secret.txt|maybe.js/);
  const another:BuildStepView={n:100,path:'other/index.html',action:'CREATE',outcome:'confirmed',summary:'Recorded fixture'};
  const ambiguous=renderToStaticMarkup(<HistoricalResult build={f.build} state={{...old,steps:[...steps,another]}}/>);
  assert.match(ambiguous,/<span>app\/index.html<\/span>/);assert.match(ambiguous,/<span>other\/index.html<\/span>/);
  const reads=f.calls.filter(c=>c.path==='/coding/build/result').length;await f.build.loadHistoricalResult('task-1','app/index.html');assert.equal(f.calls.filter(c=>c.path==='/coding/build/result').length,reads,'a superseded link is refused before any read');
  assert.equal(f.build.getSnapshot().history?.['task-1']?.resultError,BUILD_RESULT_SUPERSEDED);assert.equal(f.build.getSnapshot().history?.['task-1']?.result,null);
  // Leave and revisit: the latest turn re-reads its verified result and its file link still opens.
  const opening=f.chat.newChat();assert.equal(f.chat.canNavigate(),false);
  await opening;assert.equal(f.chat.canNavigate(),true);
  const other=f.chat.getSnapshot().selectedId;
  assert.ok(other&&other!==id);assert.equal(f.build.getSnapshot().result,null);
  await f.chat.select(id);assert.equal(f.chat.getSnapshot().selectedId,id);assert.equal(f.build.getSnapshot().taskId,'task-2');
  await f.build.loadResult();assert.equal(f.build.getSnapshot().result?.candidateDigest,'2'.repeat(64));
  await f.build.loadResult('app/index.html',f.build.getSnapshot().result!.candidateDigest);await settle();
  assert.match(f.build.getSnapshot().result?.file?.text??'',/verified bytes of app\/index.html @ 222222/);
  const page=renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()} build={f.build} buildState={f.build.getSnapshot()}/>);
  assert.ok(page.indexOf('Add a second counter')<page.lastIndexOf('zer0-codex-card'),'the latest turn keeps its own result card');assert.equal((page.match(/aria-label="Build outcome"/g)??[]).length,2,'each turn keeps its own result');
 }finally{f.dispose();}
});

test('an earlier non-superseded Build reads verified files and reveals its folder only with the exact read revision',async()=>{
 const f=await conversationFixture();try{
  f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});const id=f.chat.getSnapshot().selectedId!;
  const other=conversationView('task-x',{status:'merged',savedVersion:saved,draft:{id:'draft-x',revision:1,conversationId:id,access:'user',headId:'task-x'}});f.setTask(other);f.setResult('task-x',applied('task-x'));
  f.setHead(conversationView('task-1',{status:'review_ready',draft:{id:'draft-1',revision:1,conversationId:id,access:'user',headId:'task-1'}}));await f.build.refresh();
  await f.build.loadHistory(['task-x']);const entry=()=>f.build.getSnapshot().history!['task-x']!;
  assert.match(renderToStaticMarkup(<TurnBuildActivity reference={{version:1,requestId:'r',taskId:'task-x',draftId:'draft-x',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)}} conversationId={id} access="user" latest={false} build={f.build} state={f.build.getSnapshot()}/>),/aria-label="Build outcome"/);
  await f.build.loadHistoricalResult('task-x');assert.equal(entry().result?.taskId,'task-x');
  let html=renderToStaticMarkup(<HistoricalResult build={f.build} state={entry()}/>);assert.match(html,/class="zer0-file-link"[^>]*>index.html</);assert.doesNotMatch(html,/Show in Finder|Folder and paths/);
  assert.match(renderToStaticMarkup(<DraftActivity build={f.build} state={entry()} readOnly/>),/zer0-codex-card[\s\S]*class="zer0-codex-menu"[\s\S]*>Show in Finder<\/button>/,'the earlier turn reveals from its result card menu (revealResult(task.id))');
  await f.build.loadHistoricalResult('task-x','app/index.html',entry().result!.candidateDigest);html=renderToStaticMarkup(<HistoricalResult build={f.build} state={entry()}/>);assert.match(html,/verified bytes of app\/index.html/);
  await f.build.revealResult('task-x');assert.deepEqual(f.calls.filter(c=>c.path==='/coding/build/reveal').map(c=>c.body),[{version:1,id:'task-x',revision:entry().result!.revision,confirm:true}]);assert.equal(f.build.getSnapshot().notice,'Output folder shown in Finder.');
  // A revoked earlier source is refused and its bytes are cleared.
  f.setResult('task-x','Current result grant unavailable.');await f.build.loadHistoricalResult('task-x','app/index.html',entry().result!.candidateDigest);
  assert.equal(entry().result,null);html=renderToStaticMarkup(<HistoricalResult build={f.build} state={entry()}/>);assert.match(html,/ZER0 couldn’t verify the files for this earlier change\./);
  assert.doesNotMatch(html,/Earlier activity couldn’t be loaded|Current result grant unavailable|verified bytes/);
  const history=renderToStaticMarkup(<DraftActivity build={f.build} state={entry()} readOnly/>);
  assert.match(history,/ZER0 couldn’t verify the files for this earlier change\./);
  assert.doesNotMatch(history,/Earlier activity couldn’t be loaded|Current result grant unavailable|verified bytes/);
  await f.build.loadHistoricalResult('task-x');
  assert.match(renderToStaticMarkup(<HistoricalResult build={f.build} state={entry()}/>),/ZER0 couldn’t verify the files for this earlier change\./);
 }finally{f.dispose();}
});

test('during execution no final result or file link is shown, and navigation away and back keeps it that way',async()=>{
 const f=await conversationFixture();try{
  f.navigation.setDraft('Build a counter app');await f.chat.send();await f.chat.approve({projectId:'project-1'});const id=f.chat.getSnapshot().selectedId!;
  f.setHead(conversationView('task-1',{active:true,status:'generating',draft:{id:'draft-1',revision:1,conversationId:id,access:'user',headId:'task-1'}}));f.setResult('task-1',applied('task-1'));await f.build.refresh();
  const render=()=>renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()} build={f.build} buildState={f.build.getSnapshot()}/>);
  assert.match(render(),/Thinking|Writing changes/);assert.doesNotMatch(render(),/Build outcome|zer0-file-link|Show in Finder/);
  await f.build.loadResult('app/index.html');assert.equal(f.build.getSnapshot().result,null,'no result read while work is active');
  const opening=f.chat.newChat();assert.equal(f.chat.canNavigate(),false);
  await opening;assert.equal(f.chat.canNavigate(),true);
  const other=f.chat.getSnapshot().selectedId;assert.ok(other&&other!==id);
  assert.equal(f.build.getSnapshot().task,null);
  await f.chat.select(id);assert.equal(f.chat.getSnapshot().selectedId,id);
  assert.equal(f.build.getSnapshot().taskId,'task-1');assert.equal(f.build.canStop(),true);
  assert.match(render(),/Thinking|Writing changes/);assert.doesNotMatch(render(),/Build outcome|zer0-file-link|Show in Finder/);
  assert.equal(f.calls.filter(c=>c.path==='/coding/build/result').length,0);
 }finally{f.dispose();}
});

for (const [level, expected] of [
 ['critical', /Not enough memory is available to start this task\./],
 ['high', /Memory pressure is high\. Wait for it to drop, then try again\./],
 ['high. untrusted', /This task could not finish\./],
] as const) test(`pre-action ${level} pressure shows only the trusted reason without loading a result`,async()=>{
 const task=conversationView('ram',{status:'failed',candidateRecorded:false,dispositionAvailable:true,error:{what:'Coding Agent task failed.',why:`RAM Police blocked Coding Agent work because memory pressure is ${level}.`,change:'Free memory, then send a new request. Nothing retries automatically.',verify:'Check the next admission.'}});
 const s=await single(task,null);let reads=0;const original=s.build.loadResult.bind(s.build);s.build.loadResult=async(...args)=>{reads++;return original(...args);};
 const h=harness(()=>ResultCard({build:s.build,state:s.build.getSnapshot()}));
 try{h.render();h.flush();await settle();assert.equal(reads,0);h.restore();const out=s.html();
  assert.match(out,expected);assert.doesNotMatch(out,/untrusted|RAM Police/);
  assert.doesNotMatch(out,/No candidate changes were recorded/);assert.match(out,/Review interruption/);assert.doesNotMatch(out,/Read verified result|Review and Apply are required|View draft files|Saved files|Describe what to fix/);
 }finally{h.restore();s.dispose();}
});

test('test runner never started: only one plain reason, no retries or unverified test tick',async()=>{
 const {ConversationContext}=await import('../src/zer0/chat/ConversationWorkspace');
 const notStarted:BuildRunView={id:'run_private',argv:passed.argv,state:'settled',result:{
  status:'not_started',settlement:'not_started',exitCode:null,exitSignal:null,durationMs:0,
  stdout:'',stderr:'BUILD_RUN_NOT_STARTED: Pipe EOF task_hidden',
 }};
 const task=conversationView('benchmark',{status:'review_ready',stepCount:3,runCount:2,
  finalSummary:'Made the to-do page. Node tests pass. Every assertion passed.',
  plan:{revisions:0,skippedCount:2,finishedWithoutCheck:false,items:[
   {n:1,text:'Create the to-do app',engine:{edits:1,runs:0},engineSummary:'1 edit',checkPassed:false,skipped:false},
   {n:2,text:'Run unit tests',engine:{edits:0,runs:0},engineSummary:'No actions recorded',checkPassed:false,skipped:true,testStatus:'did-not-run'},
  ]}});
 const s=await single(task,null,{runs:[notStarted,{...notStarted,id:'run_private_retry'}],rows:[
  {n:1,action:'PLAN',outcome:'confirmed',summary:'Plan recorded.'},
  {...steps[0],n:2},
  {n:3,action:'RUN',outcome:'refused',summary:'BUILD_RUN_NOT_STARTED: Pipe EOF'},
 ]});
 try{
  const out=s.html();
  assert.match(out,/Created 1 file/);
  assert.match(out,/Made the to-do page/);
  assert.match(out,/<strong>Tests<\/strong> · <span>didn’t run<\/span>/);
  assert.equal((out.match(/ZER0 couldn’t start the test runner/g)??[]).length,1);
  assert.match(out,/<li><span>Run unit tests<\/span><small>Tests · didn’t run/);
  assert.doesNotMatch(out,/Node tests pass|Every assertion passed|BUILD_|Pipe EOF|task_hidden|Step journal|No actions recorded|Skipped|Confirmed by ZER0|Checking files/);
  const tab=renderToStaticMarkup(<ConversationContext state={s.f.chat.getSnapshot()} buildState={s.build.getSnapshot()} build={s.build} tab="Tests" onSelectTab={()=>{}} overlay={false} onClose={()=>{}}/>);
  assert.match(tab,/<strong>Tests · didn’t run<\/strong>/);
  assert.match(tab,/ZER0 couldn’t start the test runner/);
  assert.doesNotMatch(tab,/Pipe EOF|BUILD_RUN|Command output/);
 }finally{s.dispose();}
});

test('the old exit-zero receipt and a verified earlier-version pass do not pass the current result',async()=>{
 const {tests:_,...bare}=passed.result!;
 const task=conversationView('run-truth',{runCount:1,finalSummary:'3 tests passed.'});
 const receipt={...passed,result:bare};
 const {testSummary}=await import('../src/zer0/chat/runPresentation');
 assert.equal(testSummary({task,runs:[receipt],cursor:null,stale:false}).state,'incomplete');
 const historical:BuildRunView={...passed,result:{...passed.result!,tests:{...passed.result!.tests!,current:false}}};
 assert.equal(testSummary({task,runs:[historical],cursor:null,stale:false}).state,'incomplete');
 const olderFailure:BuildRunView={...failedRun,argv:['--test','app/old.test.js'],result:{
  ...failedRun.result!,tests:{...failedRun.result!.tests!,current:false},
 }};
 assert.equal(testSummary({task:{...task,runCount:2},runs:[olderFailure,passed],cursor:null,stale:false}).label,'Tests · 3 passed',
  'a distinct test command from an earlier version cannot reverse the current result');
 assert.equal(testSummary({task,runs:[passed],cursor:null,stale:false}).label,'Tests · 3 passed');
 assert.equal(testSummary({task,runs:[passed],cursor:'more',stale:false}).state,'incomplete');
});

test('a successful test plan item, Tests tab and result share the measured count',async()=>{
 const {TestsProgress}=await import('../src/zer0/chat/ConversationProgress');
 const task=conversationView('agree',{runCount:1,finalSummary:'Created a to-do app.',
  plan:{revisions:0,skippedCount:0,finishedWithoutCheck:false,items:[
   {n:1,text:'Run unit tests',engine:{edits:0,runs:1},engineSummary:'1 run',checkPassed:true,skipped:false,testStatus:'passed'},
  ]}});
 const s=await single(task,null,{runs:[passed]});
 try{
  assert.match(s.html(),/<li><span[^>]+aria-label="Passed">✓<\/span><span>Run unit tests<\/span>/);
  assert.match(s.html(),/Ran tests · 3 passed/);
  assert.match(s.html(),/<strong>Tests<\/strong> · <span>3 passed<\/span>/);
  const tab=renderToStaticMarkup(<TestsProgress state={s.build.getSnapshot()} details/>);
  assert.match(tab,/<strong>Tests · 3 passed<\/strong>/);
 }finally{s.dispose();}
});
