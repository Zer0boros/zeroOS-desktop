import {DictationController} from '../src/zer0/dictation/controller';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DraftActivity,composerKey,ConversationComposer} from '../src/zer0/chat/ConversationWorkspace';
import {nextSteps,testTallyText,remainingChecks,RecordedBuildActivity} from '../src/zer0/chat/BuildActivity';
import {timelineEntries,readsLabel} from '../src/zer0/chat/BuildTimeline';
import {AccessSettings} from '../src/zer0/context/AccessSettings';
import {SettingsDrawer} from '../src/zer0/context/SettingsDrawer';
import {BuildController,type BuildState} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {NavigationController} from '../src/zer0/state/presentation';
import {TaskController} from '../src/zer0/state/taskController';
import {createPresentation} from '../src/zer0/presentation';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {elements,harness,settle,words} from './phase2dUiHarness';
import type {BuildResultView,BuildRunView,BuildStepView,BuildTaskView} from '../shared/buildObservation';

/** Slice 5: Codex-like conversation progress, readable outcomes and Settings › Folders & access. */
const rows:BuildStepView[]=[
 {n:1,action:'LIST',path:'app',outcome:'confirmed',summary:'Listed.',modelNote:'I’ll read the existing calculator first.'},
 {n:2,action:'READ',path:'app/index.html',outcome:'confirmed',summary:'Read.'},
 {n:3,action:'READ',path:'app/test.js',outcome:'confirmed',summary:'Read.'},
 {n:4,action:'EDIT',path:'app/index.html',outcome:'confirmed',summary:'Edited.',modelNote:'Adding the history panel.'},
 {n:5,action:'WRITE',path:'app/secret.txt',outcome:'refused',summary:'Refused.'},
 {n:6,action:'RUN',outcome:'confirmed',summary:'Ran.'},
];
const exited:BuildRunView={id:'run-ok',argv:['--test','app/test.js'],state:'settled',result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:30,stdout:'ok 1\n',stderr:''}};
const failed:BuildRunView={id:'run-bad',argv:['--test','app/history.test.js'],state:'settled',result:{status:'failed',settlement:'confirmed_foreground',exitCode:1,exitSignal:null,durationMs:30,stdout:'',stderr:'not ok 1'}};
const state=(task:BuildTaskView,steps=rows,runs:BuildRunView[]=[]):BuildState=>({
 ...new BuildController(new NavigationController()).getSnapshot(),task,taskId:task.id,projectId:task.projectId,steps,runs,
});

test('A1 timeline: one line per step, confirmed reads merge, a note or a gap starts a new line',()=>{
 const entries=timelineEntries([...rows,{n:9,action:'READ',path:'app/late.js',outcome:'confirmed',summary:'Read.'}]);
 assert.deepEqual(entries.map(e=>[e.kind,e.note,e.steps.map(x=>x.n)]),[['reads','I’ll read the existing calculator first.',[1,2,3]],['step','Adding the history panel.',[4]],['blocked',null,[5]],['step',null,[6]],['gap',null,[]],['reads',null,[9]]]);
 assert.equal(readsLabel(rows.slice(0,3)),'Read 2 files, listed 1 folder');
 assert.equal(readsLabel(rows.slice(1,2)),'Read index.html');
});

test('running Build reads as one chronological conversation: notes, grouped tools and the live action',async()=>{
 const f=await conversationFixture();try{
  const live:BuildStepView={n:7,action:'EDIT',path:'app/style.css',outcome:'unknown',summary:'Pending.'};
  const running=state(conversationView('running',{status:'generating',active:true,stepCount:7,latestStep:live}),[...rows,live]);
  const pending=renderToStaticMarkup(<DraftActivity build={f.build} state={running}/>);
  assert.match(pending,/1 attempt blocked/);
  const partial=renderToStaticMarkup(<DraftActivity build={f.build} state={{...running,steps:running.steps.filter(step=>step.n!==2)}}/>);
  assert.equal((partial.match(/Showing 6 of 7 steps\./g)??[]).length,1);
  assert.match(partial,/1 attempt blocked/);
  assert.doesNotMatch(pending,/zer0-unconfirmed-banner/,'an action still running is not a failed confirmation');
  assert.doesNotMatch(pending,/secret\.txt|Ran command|Ran tests|Command output/,'a refused write and a RUN without a receipt are not completed work');
  const observed={...running,task:{...running.task!,runCount:1,latestRun:exited},runs:[exited]};
  const html=renderToStaticMarkup(<DraftActivity build={f.build} state={observed}/>);
  const order=['I’ll read the existing calculator first.','<summary>Read 2 files</summary>','Listed app','Read index.html','Read test.js',
   'Adding the history panel.','<summary>Edited 1 file</summary>','Edited index.html','Ran command · <code>node --test app/test.js</code>',
   'aria-label="Command output">ok 1','Editing style.css'].map(t=>html.indexOf(t));
  assert.ok(order.every(i=>i>=0),'all stream parts render');assert.deepEqual([...order].sort((a,b)=>a-b),order,'chronological order');
  assert.match(html,/<summary>Tests · results unavailable<\/summary>/,'exit zero alone is not a passing test receipt');
  assert.doesNotMatch(html,/not checked|secret\.txt|aria-label="Build outcome"|Next steps/);
  assert.match(html,/<div class="zer0-live-work" data-live="">[\s\S]*?<span class="zer0-live-label zer0-live-text" role="status" aria-live="polite">Editing style\.css<\/span>/);
  assert.equal(html.match(/Editing style\.css/g)?.length,1);
  // The detailed timeline owns blocked attempts and unverified RUN markers.
  const detail=renderToStaticMarkup(<RecordedBuildActivity build={f.build} state={running} omitLive/>);
  assert.match(detail,/Tried to rewrite secret\.txt[\s\S]*aria-label="Ran a command, Finished, no results"/);
  assert.match(detail,/<summary>Details<\/summary>/);
 }finally{f.dispose();}
});

test('completed outcome states status, files, receipts honestly and the next step; failed receipts stay visible',async()=>{
 const f=await conversationFixture();try{
  const complete:BuildStepView[]=[...rows,{n:7,action:'RUN',outcome:'confirmed',summary:'Ran.'}];
  const done=state(conversationView('done',{status:'merged',save:{authorization:'standing-consent',state:'saved',reason:null,detail:null},stepCount:complete.length,runCount:2,latestRun:failed,finalSummary:'Added a history panel.'}),complete,[exited,failed]);
  const html=renderToStaticMarkup(<DraftActivity build={f.build} state={done}/>);
  assert.match(html,/<span class="zer0-sr-only" role="status">Saved to your folder<\/span>/);
  assert.match(html,/class="zer0-codex-state" data-tone="success" aria-label="Applied"><span class="zer0-codex-state-mark" aria-hidden="true">✓<\/span>/);
  assert.match(html,/<span class="zer0-codex-count">Edited 1 file<\/span>/);
  assert.match(html,/aria-label="Modified app\/index\.html\./);
  assert.match(html,/<details class="zer0-completed-activity"><summary>Activity<\/summary>[\s\S]*<summary>Ran tests · failed<\/summary>/);
  assert.match(html,/Ran command · <code>node --test app\/test\.js<\/code>[\s\S]*Command failed · <code>node --test app\/history\.test\.js<\/code>[\s\S]*aria-label="Command output">not ok 1/);
  assert.match(html,/zer0-codex-summary[\s\S]*Added a history panel\.[\s\S]*aria-label="Build outcome"[\s\S]*<strong>Tests<\/strong> · <span>failed<\/span>/);
  assert.ok(remainingChecks(done).includes('1 test command failed.'));
  assert.doesNotMatch(html,/Work log|zer0-outcome-headline|All tests pass|tests? PASS|secret\.txt/);
  assert.match(html,/Ask ZER0 in a follow-up to fix the failing test command/);assert.doesNotMatch(html,/keep improving the same app/);
 }finally{f.dispose();}
});

test('failed, stopped, uncertain and review-ready outcomes each give truthful next steps',()=>{
 const base=(patch:Partial<BuildTaskView>)=>state(conversationView('x',patch));
 assert.deepEqual(nextSteps(base({status:'failed'})),['Tell ZER0 what to fix in the message box below. Earlier work stays in this chat.']);
 assert.deepEqual(nextSteps(base({status:'cancelled',dispositionAvailable:true})),['Choose Review interruption, then confirm closing this task. If Continue becomes available, use it to start a new task.']);
 assert.deepEqual(nextSteps(base({status:'cancelled',dispositionAvailable:false})),['Start a new Coding chat to try this request separately.']);
 assert.doesNotMatch(nextSteps(base({status:'cancelled',interruption:true})).join(' '),/Send a new message|Review interruption, then Continue/);
 assert.match(nextSteps(base({status:'review_ready',save:{authorization:'standing-consent',state:'unknown',reason:'interrupted',detail:null}}))[0],/save outcome is unknown/);
 assert.deepEqual(nextSteps(base({status:'review_ready'})),['Review changes, then Apply to save them to your folder.']);
 assert.match(nextSteps(base({status:'review_ready',interruption:true}))[0],/^Continue starts a new task/);
 assert.equal(testTallyText(base({runCount:0})),'No tests ran');
 assert.equal(testTallyText(state(conversationView('y',{runCount:3}),rows,[exited])),'1 command completed · more receipts not loaded');
});

test('verified saved files keep in-app open, Finder and add copy-path actions; removed files offer none',async()=>{
 const f=await conversationFixture();try{
  const result:BuildResultView={version:1,taskId:'saved',revision:'r',candidateDigest:'d'.repeat(64),state:'applied',directory:'/synthetic/zeroOS Workspaces/calc',files:[{path:'app/index.html',change:'updated'},{path:'app/old.js',change:'removed'}]};
  const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));if(u.pathname==='/coding/build/result')return new Response(JSON.stringify({ok:true,data:result}));if(u.pathname==='/coding/build/task')return new Response(JSON.stringify({ok:true,data:{version:1,id:'saved',revision:'r1',unchanged:false,reset:true,task:conversationView('saved',{status:'merged'}),steps:rows,runs:[],nextCursor:null}}));return f.fetcher(input,init);};
  const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
  try{await build.selectTask('saved');await build.loadResult();const html=renderToStaticMarkup(<DraftActivity build={build} state={build.getSnapshot()}/>);
   // Codex pass: one result card; files listed once; Show in Finder / Copy path in its More menu.
   assert.match(html,/class="zer0-codex-file"[^>]*>[\s\S]*?<code>app\/index.html<\/code>/);assert.doesNotMatch(html,/zer0-file-link/,'files are listed once, in the result card');assert.match(html,/zer0-codex-card[\s\S]*class="zer0-codex-menu"[\s\S]*>Show in Finder<\/button>/,'Show in Finder is in the card menu');assert.doesNotMatch(html,/Folder and paths|Copy folder path/);
  }finally{build.dispose();}
 }finally{f.dispose();}
});

test('composer: Enter and ⌘Enter send, Shift+Enter and IME composition do not; Settings documents the same keys',()=>{
 const key=(patch:Partial<KeyboardEvent>)=>composerKey({key:'Enter',metaKey:false,shiftKey:false,altKey:false,isComposing:false,...patch});
 assert.equal(key({}),true);assert.equal(key({metaKey:true}),true);assert.equal(key({shiftKey:true}),false);assert.equal(key({isComposing:true}),false);assert.equal(key({key:'a'}),false);
 const markup=renderToStaticMarkup(React.createElement(SettingsDrawer,{connection:new NavigationController().getSnapshot().connection,readiness:null,loading:false,presentation:createPresentation(1440),onClose(){},onToggleNavigation(){},onToggleContext(){},onReconnect(){}}));
 assert.match(markup,/<dt>↵<\/dt><dd>Send when eligible \(⌘↵ also sends\)<\/dd><dt>⇧↵<\/dt><dd>New line in the message<\/dd>/);
 assert.match(markup,/data-section="access"/);assert.match(markup,/section-title">ZER0</);assert.doesNotMatch(markup,/Use Working area access in a ZER0 chat/);
 assert.doesNotMatch(markup,/Default folder for Coding sessions/,'access reads start only when the section is opened');
 const opened=renderToStaticMarkup(React.createElement(SettingsDrawer,{initialSection:'access',connection:new NavigationController().getSnapshot().connection,readiness:null,loading:false,presentation:createPresentation(1440),onClose(){},onToggleNavigation(){},onToggleContext(){},onReconnect(){}}));
 assert.match(opened,/<details class="zer0-settings-group" data-section="access" open="">/);assert.match(opened,/Default folder for Coding sessions/);assert.match(opened,/disabled="">Choose folder…/);
});

test('ZER0 composer exposes a truthful permissions menu without inventing automatic review',async()=>{
 for(const experience of ['zer0','zeroos'] as const){const f=await conversationFixture();try{f.chat.setExperience(experience);
  const dictation=new DictationController(f.navigation),task=new TaskController(f.navigation);
  const html=renderToStaticMarkup(<ConversationComposer chat={f.chat} state={f.chat.getSnapshot()} navigation={f.navigation} nav={f.navigation.getSnapshot()} build={f.build} input={{current:null}} dictation={dictation} dictationState={dictation.getSnapshot()} taskState={task.getSnapshot()} onOpenAccess={()=>{}}/>);
  // Codex pass: a small Permissions menu (folder + Change…, the existing Approve for me switch, one caption). Review is the default.
  if(experience==='zer0'){assert.match(html,/<summary aria-label="Permissions · Review first"[^>]*>.*Review first.*<\/summary>/);assert.doesNotMatch(html,/>Change…<\/button>|Folder approval required/);assert.match(html,/role="switch" aria-checked="false"/);}else assert.doesNotMatch(html,/zer0-composer-access/);
  assert.doesNotMatch(html,/Approve for me<\/button>|Full access<\/button>/,'no fabricated approval modes');
 }finally{f.dispose();}}
});

test('Coding permissions explain a confirmed automatic save without turning on global approval',async t=>{
 const f=await conversationFixture();
 try{
  f.navigation.setDraft('Build a counter app');await f.chat.send();
  await f.chat.approve({projectId:'project-1'});
  const dictation=new DictationController(f.navigation),task=new TaskController(f.navigation);
  const observed=f.build.getSnapshot(),current=observed.task!;
  assert.ok(current.draft);
  const saved:BuildTaskView={...current,status:'merged',active:false,save:{authorization:'standing-consent',state:'saved',reason:null,detail:null}};
  let view={...observed,task:saved};
  t.mock.method(f.build,'getSnapshot',()=>view);
  const count=f.calls.length;
  const render=()=>renderToStaticMarkup(<ConversationComposer chat={f.chat} state={f.chat.getSnapshot()} navigation={f.navigation}
   nav={f.navigation.getSnapshot()} build={f.build} input={{current:null}} dictation={dictation}
   dictationState={dictation.getSnapshot()} taskState={task.getSnapshot()} onOpenAccess={()=>{}}/>);
  const html=render();
  assert.ok(html.includes('aria-label="Permissions · Saved automatically"'));
  assert.ok(html.includes('role="switch" aria-checked="false"'));
  assert.ok(html.includes('This change was saved automatically'));
  assert.ok(html.includes('apply eligible future drafts across projects without asking'));
  assert.ok(!html.includes('Review first'));
  const check=(patch:Partial<BuildTaskView>,label:string)=>{
   view={...observed,task:{...saved,...patch}};
   assert.ok(render().includes('aria-label="Permissions · '+label+'"'),label);
  };
  check({active:true,status:'generating',save:{...saved.save!,state:'not-attempted'}},'Auto-save');
  check({active:true,status:'applying',save:{...saved.save!,state:'saving'}},'Saving…');
  check({status:'review_ready',save:{...saved.save!,state:'refused'}},'Needs review');
  check({status:'review_ready',save:{...saved.save!,state:'unknown'}},'Save unconfirmed');
  check({status:'failed'},'Save unconfirmed');
  check({status:'failed',save:{...saved.save!,state:'failed'}},'Save failed');
  check({status:'cancelled',save:{...saved.save!,state:'not-attempted'}},'Review first');
  check({status:'merged',save:{...saved.save!,state:'refused'}},'Review first');
  check({active:true,status:'merged',save:{...saved.save!,state:'not-attempted'}},'Review first');
  check({status:'review_ready',save:{...saved.save!,state:'saving'}},'Save unconfirmed');
  check({save:undefined},'Review first');
  for(const patch of [
   {task:{...saved,draft:{...current.draft,conversationId:'other'}}},
   {task:{...saved,draft:{...current.draft,access:'other'}}},
   {task:{...saved,draft:{...current.draft,headId:'other'}}},
   {task:{...saved,draft:{...current.draft,id:'other'}}},
   {task:{...saved,projectId:'other'}},{taskId:'other'},{stale:true},
  ]){
   view={...observed,task:saved,...patch};
   assert.ok(!render().includes('Saved automatically'));
  }
  assert.equal(f.calls.length,count,'showing save status must be read-only');
 }finally{f.dispose();}
});

/* ---------- Settings › Folders & access over the existing authenticated routes ---------- */
function backend({fail=false,picked='three',timeout=false,oneTime=false}:{fail?:boolean;picked?:string|null;timeout?:boolean;oneTime?:boolean}={}){
 let name:string|null='one';
 const calls:{method:string;path:string;body:Record<string,unknown>}[]=[];
 const ok=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));
 const fetcher=(async(input:RequestInfo|URL,init:RequestInit={})=>{
  const u=new URL(String(input)),method=init.method??'GET',body=init.body?JSON.parse(String(init.body)):{};
  calls.push({method,path:u.pathname,body});
  if(u.pathname!=='/coding/working-folder/location')return new Response(null,{status:404});
  const setting={areaId:'observed-area',areaRevision:2,peRevision:8,name:'Trial',enabled:false,canDisable:true};
  const catalog=()=>({name,defaultSetting:null,other:oneTime?[setting]:[]});
  if(method==='GET')return ok(catalog());
  if(body.version===3){oneTime=false;return ok(catalog());}
  if(fail)return new Response(JSON.stringify({ok:false,error:{message:'/synthetic/forbidden'}}),{status:409});
  if(timeout)return ok({cancelled:true,reason:'timeout'});
  if(!picked)return ok({cancelled:true});
  name=picked;
  return ok({cancelled:false,name});
 }) as typeof fetch;
 return {calls,posts:()=>calls.filter(c=>c.method==='POST'),clients:{conversation:new ConversationClient(fetcher)}};
}
async function mount(b:ReturnType<typeof backend>,online=true){
 const view=harness(()=>AccessSettings({online,...b.clients}));view.render();view.flush();await settle();
 const tree=()=>view.render();const find=(label:string,within?:React.ReactNode)=>elements(within??tree()).filter(e=>e.type==='button'&&words(e).trim()===label);
 const click=async(label:string,index=0)=>{const button=find(label)[index];assert.ok(button,`button ${label}`);assert.notEqual(button.props.disabled,true,`${label} enabled`);button.props.onClick?.();await settle();};
 return {view,tree,find,click,text:()=>renderToStaticMarkup(<>{tree()}</>)};
}
test('ZER0 Settings renders only its default and approval choice with no path disclosure',async()=>{
 const b=backend(),m=await mount(b);try{
  const html=m.text();
  assert.equal(b.posts().length,0);
  assert.deepEqual(b.calls.map(row=>row.path),['/coding/working-folder/location']);
  assert.match(html,/Default folder for Coding sessions/);
  assert.match(html,/>one<\/p>/);
  assert.match(html,/Ask me/);assert.match(html,/Approve for me/);
  assert.doesNotMatch(html,/\/synthetic|Individually approved|Existing projects|Revoke|Scope|Needs re-approval/);
 }finally{m.view.restore();}
});

test('Settings can disable the observed one-time location without a folder path or another native pick',async()=>{
 const b=backend({oneTime:true}),m=await mount(b);try{
  assert.match(m.text(),/Trial/);await m.click('Turn off automatic saving');
  assert.deepEqual(b.posts().map(c=>c.body),[{version:3,enabled:false,areaId:'observed-area',areaRevision:2,peRevision:8}]);
  assert.doesNotMatch(m.text(),/Turn off automatic saving/);
 }finally{m.view.restore();}
});
test('choosing a default sends a single native picker request with no renderer path',async()=>{
 const b=backend(),m=await mount(b);try{
  await m.click('Choose folder…');
  assert.deepEqual(b.posts(),[{method:'POST',path:'/coding/working-folder/location',body:{version:1}}]);
  assert.match(m.text(),/>three<\/p>/);
 }finally{m.view.restore();}
});

test('a native timeout in Settings keeps the default and explains that the picker timed out',async()=>{
 const b=backend({timeout:true}),m=await mount(b);try{
  await m.click('Choose folder…');
  assert.match(m.text(),/folder picker timed out/i);
  assert.match(m.text(),/>one<\/p>/);
  assert.equal(b.posts().length,1);
 }finally{m.view.restore();}
});

test('cancel leaves the default intact and refusal re-reads without emitting path details',async()=>{
 const cancelled=backend({picked:null}),first=await mount(cancelled);try{
  await first.click('Choose folder…');
  assert.deepEqual(cancelled.posts().map(p=>p.path),['/coding/working-folder/location']);
  assert.match(first.text(),/>one<\/p>/);
 }finally{first.view.restore();}
 const b=backend({fail:true}),m=await mount(b);try{
  await m.click('Choose folder…');
  assert.equal(b.posts().filter(p=>p.path==='/coding/working-folder/location').length,1);
  assert.match(m.text(),/Couldn’t set that folder/);
  assert.doesNotMatch(m.text(),/\/synthetic|Managed permission revision changed/);
 }finally{m.view.restore();}
 const off=backend(),o=await mount(off,false);try{
  assert.equal(o.find('Choose folder…')[0].props.disabled,true);
  assert.deepEqual(off.calls,[]);
 }finally{o.view.restore();}
});
