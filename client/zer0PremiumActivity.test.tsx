import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DraftActivity,ResultCard} from '../src/zer0/chat/ConversationWorkspace';
import {RecordedBuildActivity} from '../src/zer0/chat/BuildActivity';
import {BuildController} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import type {BuildStepView,BuildRunView,BuildTaskView,BuildResultView} from '../shared/buildObservation';

const steps:BuildStepView[]=[
 {n:1,action:'LIST',path:'app',outcome:'confirmed',summary:'Listed approved entries.'},
 {n:2,action:'READ',path:'app/index.html',outcome:'confirmed',summary:'Read complete file.'},
 {n:3,action:'READ',path:'app/style.css',outcome:'confirmed',summary:'Read complete file.'},
 {n:4,action:'EDIT',path:'app/index.html',outcome:'confirmed',summary:'Applied exact unique replacement.',modelNote:'Adding the supplied contact section.'},
 {n:5,action:'CREATE',path:'app/contact.js',outcome:'confirmed',summary:'Created complete file.'},
 {n:6,action:'WRITE',path:'app/style.css',outcome:'confirmed',summary:'Wrote complete file.'},
 {n:7,action:'RUN',outcome:'refused',summary:'BUILD_RUN_ARGV: command was refused.'},
];
async function fixture(initial:BuildTaskView=conversationView('premium-task',{stepCount:steps.length,latestStep:steps.at(-1)!}),rows=steps,runs:BuildRunView[]=[]){
 const f=await conversationFixture();let task=initial,current=rows,receipts=runs,revision=1,readError=false,hold:((r:Response)=>void)|null=null,holdNext=false,result:BuildResultView|null=null;
 const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));if(u.pathname==='/coding/build/result')return new Response(JSON.stringify({ok:true,data:result}));if(u.pathname!=='/coding/build/task')return f.fetcher(input,init);
  if(readError)throw new TypeError('Activity connection unavailable');
  const page={version:1,id:u.searchParams.get('id'),revision:`premium-${revision}`,unchanged:false,reset:true,task,steps:current,runs:receipts,nextCursor:null};
  if(holdNext){holdNext=false;return new Promise<Response>(resolve=>{hold=resolve;});}
  return new Response(JSON.stringify({ok:true,data:page}));};
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});await build.selectTask(initial.id);
 return {...f,build,setResult:(value:BuildResultView)=>{result=value;},change:(next:BuildTaskView,nextRows=rows,nextRuns=runs)=>{task=next;current=nextRows;receipts=nextRuns;revision++;},fail:()=>{readError=true;},hold:()=>{holdNext=true;},release:()=>hold?.(new Response(JSON.stringify({ok:true,data:{version:1,id:initial.id,revision:'late',unchanged:false,reset:true,task:initial,steps:rows,runs,nextCursor:null}}))),dispose:()=>{build.dispose();f.dispose();}};
}
function render(build:BuildController){return renderToStaticMarkup(<DraftActivity build={build} state={build.getSnapshot()}/>);}

function detailed(build:BuildController){return renderToStaticMarkup(<RecordedBuildActivity build={build} state={build.getSnapshot()}/>);}

test('recorded exploration and edits have readable ordered rows, optional public commentary and deeper diagnostics',async()=>{
 const f=await fixture();try{const html=render(f.build);
  assert.match(html,/<details class="zer0-completed-activity"><summary>Activity<\/summary>[\s\S]*<summary>Read 2 files<\/summary>/);
  for(const text of ['Listed app','Read index.html','Read style.css','Edited index.html','Created contact.js','Rewrote style.css'])assert.ok(html.includes(text),text);
  assert.ok(html.indexOf('Read index.html')<html.indexOf('Edited index.html'));
  assert.match(html,/<p class="zer0-codex-activity-note">Adding the supplied contact section/);
  assert.doesNotMatch(html,/not checked|unverified|BUILD_RUN_ARGV|Ran command/);
  assert.match(html,/<strong>Tests<\/strong> · <span>none run<\/span>/);
  const record=detailed(f.build);
  assert.match(record,/<ol class="zer0-timeline-list" aria-label="Steps">/);assert.match(record,/<summary>Details<\/summary>/);
  assert.match(record,/aria-label="Tried to run a command, Blocked"/);
 }finally{f.dispose();}
});
test('a model still generating with no action shows observed elapsed time without invented tools or narration',async()=>{
 const task=conversationView('pending',{status:'generating',active:true,stepCount:0,budget:{steps:0,maxSteps:200,chargedTokens:4999,maxTokens:2000000,elapsedMs:12500,maxWallMs:3600000}});
 const f=await fixture(task,[]);try{const html=render(f.build);assert.match(html,/Writing changes/);assert.doesNotMatch(html,/No action recorded yet/);assert.match(html,/<span class="zer0-live-meta" aria-hidden="true"> · 12s<\/span>/,'Codex pass (A2): the live line shows observed elapsed time; no token count is invented (budget.chargedTokens is a reservation)');assert.doesNotMatch(html.slice(html.indexOf('zer0-live-work'),html.indexOf('</div>',html.indexOf('zer0-live-work'))),/\d[\d.,k]* tokens/,'no live token count without a live field');assert.doesNotMatch(html,/Explored|Read index|Updated file|\d+%|private reasoning/);}finally{f.dispose();}
});
test('the transcript counts only confirmed work while the detailed timeline distinguishes refusals and unknown writes',async()=>{
 const rows:BuildStepView[]=[{n:1,action:'READ',path:'app/secret.txt',outcome:'refused',summary:'Source access refused.'},{n:2,action:'READ',path:'app/index.html',outcome:'confirmed',summary:'Read complete file.'},{n:3,action:'WRITE',path:'app/style.css',outcome:'unknown',summary:'Completion not confirmed.'}];
 const f=await fixture(conversationView('unsafe',{stepCount:3,latestStep:rows[2]}),rows);try{
  const transcript=render(f.build);
  assert.equal((transcript.match(/class="zer0-unconfirmed-banner"/g)??[]).length,1);
  assert.match(transcript,/1 attempt blocked/);
  assert.doesNotMatch(transcript.split('zer0-unconfirmed-banner')[0],/<details class="zer0-completed-activity"/);
  assert.match(transcript,/<summary>Read 1 file<\/summary>[\s\S]*Read index\.html/);
  assert.doesNotMatch(transcript,/Edited \d+ files?|Rewrote style|secret\.txt|style\.css|Read 2 files/);
  const html=detailed(f.build);assert.match(html,/aria-label="Tried to read secret.txt, Blocked"/);assert.match(html,/aria-label="Rewriting style.css, Unconfirmed"/);assert.equal((html.match(/class="zer0-unconfirmed-banner"/g)??[]).length,1);assert.doesNotMatch(html,/Read 2 files/);assert.match(html,/Source access refused/);}finally{f.dispose();}
});
test('a completed draft with no confirmed steps still shows its warning outside the activity drawer',async()=>{
 const rows:BuildStepView[]=[{n:1,action:'WRITE',path:'app/private.txt',outcome:'unknown',summary:'Completion not confirmed.'}];
 const f=await fixture(conversationView('unconfirmed',{status:'failed',active:false,stepCount:1,latestStep:rows[0]}),rows);
 try{
  const transcript=render(f.build);
  assert.equal((transcript.match(/class="zer0-unconfirmed-banner"/g)??[]).length,1);
  assert.doesNotMatch(transcript,/private\.txt|zer0-completed-activity|attempts? blocked/);
 }finally{f.dispose();}
});
test('fictional FINAL PASS with zero receipts never labels the result tested; a real receipt remains distinct from a RUN step',async()=>{
 const f=await fixture(conversationView('fiction',{stepCount:1,finalSummary:'All tests PASS',latestStep:steps[6]}),[steps[6]]);try{
  const initial=render(f.build);
  assert.match(initial,/<strong>Tests<\/strong> · <span>none run<\/span>/);
  assert.doesNotMatch(initial,/All tests PASS|Ran command|Command output/);
  const run:BuildRunView={id:'br-fixture',argv:['--test','app/check.test.js'],state:'settled',result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:33,stdout:'ok 1 - recorded fixture\n',stderr:''}};
  const step:BuildStepView={n:1,action:'RUN',outcome:'confirmed',summary:'Ran.'};
  f.change(conversationView('fiction',{runCount:1,stepCount:1,latestStep:step,latestRun:run}),[step],[run]);await f.build.refresh();
  const transcript=render(f.build);
  assert.match(transcript,/<summary>Tests · results unavailable<\/summary>/);
  assert.match(transcript,/Ran command · <code>node --test app\/check\.test\.js<\/code>[\s\S]*aria-label="Command output">ok 1 - recorded fixture/);
  assert.doesNotMatch(transcript,/All tests PASS|Tests · passed/i);
  const html=detailed(f.build);assert.match(html,/Command exited 0 · settled/);assert.match(html,/<h4>Commands<\/h4>/);assert.doesNotMatch(html,/data-evidence="done"[^>]*><span[^>]*aria-label="Command/);assert.match(html,/ok 1 - recorded fixture/);
 }finally{f.dispose();}
});
test('progressive polling replaces an in-flight action, preserves current order and rejects late selected-task callbacks',async()=>{
 const first=conversationView('progress',{status:'generating',active:true,stepCount:1,latestStep:{...steps[0],outcome:'unknown'}});
 const f=await fixture(first,[first.latestStep!]);try{
  assert.equal(f.build.canStop(),true);assert.match(render(f.build),/class="zer0-live-label zer0-live-text" role="status" aria-live="polite">Listing app</,'Codex pass (A2): the in-flight action is the live line');
  f.change({...first,stepCount:3,latestStep:steps[2]},steps.slice(0,3));await f.build.refresh();assert.deepEqual(f.build.getSnapshot().steps.map(s=>s.n),[1,2,3]);const updated=render(f.build);
  assert.match(updated,/<summary>Read 2 files<\/summary>[\s\S]*Listed app[\s\S]*Read index\.html[\s\S]*Read style\.css/);
  assert.doesNotMatch(updated,/Listing app/);
  f.hold();const old=f.build.refresh();assert.equal(f.build.canStop(),true);f.build.clearSelection();f.release();await old;assert.equal(f.build.getSnapshot().task,null);assert.deepEqual(f.build.getSnapshot().steps,[]);
 }finally{f.dispose();}
});
test('unavailable activity retains its recorded rows, labels stale phase and refuses stale Stop without replay',async()=>{
 const f=await fixture(conversationView('error',{status:'generating',active:true,stepCount:steps.length,latestStep:steps.at(-1)!}));try{f.fail();await f.build.refresh();assert.equal(f.build.getSnapshot().stale,true);assert.equal(f.build.canStop(),false);assert.match(render(f.build),/Draft status not available/);assert.match(render(f.build),/Read index.html/);assert.equal(f.calls.filter(c=>c.method==='POST').length,0);}finally{f.dispose();}
});

test('Saved local version requires current applied-file verification; a forward or wrong-task result is unavailable',async()=>{
 const f=await fixture(conversationView('saved',{status:'merged',savedVersion:{commit:'a'.repeat(40),parent:'b'.repeat(40),tree:'c'.repeat(40)}}));try{
  const result:BuildResultView={version:1,taskId:'saved',revision:'verified-output',candidateDigest:'d'.repeat(64),state:'applied',directory:'/synthetic/output',files:[{path:'app/index.html',change:'updated'}]};
  let html=renderToStaticMarkup(<ResultCard build={f.build} state={f.build.getSnapshot()}/>);assert.doesNotMatch(html,/Saved local version/);
  f.setResult(result);await f.build.loadResult();assert.equal(f.build.getSnapshot().result?.taskId,'saved');html=renderToStaticMarkup(<ResultCard build={f.build} state={f.build.getSnapshot()}/>);assert.doesNotMatch(html,/Saved local version|Show in Finder/,'A5: ResultCard retired');
  f.setResult({...result,taskId:'old-result'});await f.build.loadResult();assert.equal(f.build.getSnapshot().result,null);assert.match(f.build.getSnapshot().resultError!,/identity changed/);
 }finally{f.dispose();}
});

test('paged activity never groups across an unobserved gap; later reads fill it once in exact order',async()=>{
 const f=await conversationFixture();const rows:BuildStepView[]=Array.from({length:200},(_,i)=>({n:i+1,action:'READ',path:`app/file-${i+1}.js`,outcome:'confirmed',summary:'Read complete approved file.'}));
 const task=conversationView('pages',{stepCount:200,latestStep:rows[199]});
 const fetcher:typeof fetch=async input=>{const u=new URL(String(input)),offset=Number(u.searchParams.get('cursor')??0);return new Response(JSON.stringify({ok:true,data:{version:1,id:'pages',revision:'paged-source',unchanged:false,reset:offset===0,task,steps:rows.slice(offset,offset+20),runs:[],nextCursor:offset+20<200?String(offset+20):null}}));};
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
 try{
  await build.selectTask('pages');
  assert.equal(build.getSnapshot().steps.length,81);
  let html=render(build);
  assert.match(html,/Showing 81 of 200 steps\./);
  assert.match(html,/<summary>Read 80 files<\/summary>[\s\S]*Read file-80\.js[\s\S]*Earlier steps aren’t shown here\.[\s\S]*<summary>Read 1 file<\/summary>[\s\S]*Read file-200\.js/);
  assert.doesNotMatch(html,/Read 81 files|Read file-81\.js/);
  await build.refresh();
  html=render(build);
  assert.match(html,/Showing 161 of 200 steps\./);
  assert.match(html,/<summary>Read 160 files<\/summary>[\s\S]*Earlier steps aren’t shown here\.[\s\S]*Read file-200\.js/);
  await build.refresh();
  assert.equal(build.getSnapshot().steps.length,200);
  assert.equal(build.getSnapshot().cursor,null);
  assert.deepEqual(build.getSnapshot().steps.slice(-3).map(s=>s.n),[198,199,200]);
  html=render(build);
  assert.match(html,/<summary>Read 200 files<\/summary>/);
  assert.doesNotMatch(html,/Showing \d+ of 200|Earlier steps aren’t shown here/);
  assert.deepEqual([...html.matchAll(/Read file-(\d+)\.js/g)].map(match=>Number(match[1])),rows.map(row=>row.n));
 }finally{build.dispose();f.dispose();}
});
