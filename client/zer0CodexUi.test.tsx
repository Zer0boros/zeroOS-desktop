/** Codex pass (Owner, Nov 20): pins for the Codex-like chat turn, result card, Permissions menu and live line. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {TaskResultCard,resultFacts,resultFactLine,resultTone,resultTotals,resultFiles,RESULT_FILE_PREVIEW} from '../src/zer0/review/TaskResultCard';
import {PermissionsMenu,reconcilePermissionTiers,permissionsFolder} from '../src/zer0/gates/PermissionsMenu';
import {LiveWorkingLine,liveWorkLabel,liveTokensLabel} from '../src/zer0/chat/LiveSteps';
import {CODEX_COPY,compactCount,shortElapsed} from '../src/zer0/chat/codexCopy';
import {UNDO_COPY} from '../src/zer0/gates/undoCopy';
import {ApproveForMeSetting} from '../src/zer0/gates/applyMode';
import {endingDiffs} from '../src/zer0/review/EndingCard';
import {RESULT_VERIFY_TIMEOUT_MS} from '../src/zer0/review/verifyTimeout';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {DraftActivity,saveCopyEligible} from '../src/zer0/chat/ConversationWorkspace';
import {review,ENTRIES} from './zer0aGates.fixture';
import {harness,words,elements} from './phase2dUiHarness';
import {BuildController,type BuildState} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import type {BuildStepView,BuildTaskView} from '../shared/buildObservation';

const src=(p:string)=>fs.readFileSync(new URL(`../src/zer0/${p}`,import.meta.url),'utf8');
async function base(){const f=await conversationFixture();const s=f.build.getSnapshot();f.dispose();return s;}
const st=async(task:BuildTaskView,patch:Partial<BuildState>={}):Promise<BuildState>=>({...(await base()),task,taskId:task.id,steps:[],runs:[],...patch});
const diffState=(text:string)=>({diff:text,diffCursor:null,diffLoading:false,diffRevision:'c1'});

test('one result card: Edited N files with +/- counts, View changes in the head, Checks / Tests / Tried it rows',async()=>{
 const task=conversationView('done',{status:'merged',bindingDigest:'d'.repeat(64)});
 const state=await st(task,{...diffState(review(ENTRIES)),result:{version:1,taskId:'done',revision:'r',candidateDigest:'d'.repeat(64),state:'applied',directory:'/synthetic/Projects/todo-app',files:ENTRIES.map(e=>({path:e.path,change:e.before===null?'created':e.after===null?'removed':'updated'}))}});
 const html=renderToStaticMarkup(<TaskResultCard state={state} onOpenReview={()=>true} onShowInFinder={()=>{}}/>);
 assert.equal((html.match(/class="zer0-codex-card"/g)??[]).length,1);
 assert.match(html,/<span class="zer0-codex-state" data-tone="success" aria-label="Applied"><span class="zer0-codex-state-mark" aria-hidden="true">✓<\/span><\/span>/);
 assert.match(html,/<span class="zer0-codex-count">Edited 3 files<\/span>/);
 assert.match(html,/role="img" aria-label="2 lines added, 2 lines removed"><span data-kind="added">\+2<\/span> <span data-kind="removed">−2<\/span>/,'totals carry words for VoiceOver; colour is never the only signal');
 assert.match(html,/<button type="button" class="zer0-codex-primary"[^>]*>View changes/);
 assert.match(html,/<details class="zer0-codex-menu"><summary aria-label="More actions"[\s\S]*>Show in Finder<\/button>[\s\S]*Copy/,'Show in Finder and Copy path live in the overflow menu');
 assert.match(html,/<ul class="zer0-codex-rows" aria-label="Checks and tests">/);
 assert.match(html,/<strong>Checks<\/strong> · <span>none recorded<\/span>/);
 assert.match(html,/<strong>Tests<\/strong> · <span>none run<\/span>/);
 assert.match(html,/<li data-tone="none" data-muted="true"><span class="zer0-codex-row-mark" aria-hidden="true">○<\/span><span class="zer0-sr-only">Not run: <\/span><strong>Tried it<\/strong> · <span>not run<\/span>/);
 assert.doesNotMatch(html,/No automated tests ran|What was checked|Save elsewhere…|Checking files…|No checks ran/);
 assert.equal(resultTone('merged'),'success');assert.equal(resultTone('failed'),'failure');assert.equal(resultTone('review_ready'),'neutral');
 assert.deepEqual(resultTotals(resultFiles(state,endingDiffs(state))),{added:2,removed:2});assert.equal(resultTotals(resultFiles(state,null)),null,'no counts without an exact diff');
});

test('review-ready card offers Review changes (opens the panel); a missing panel shows the diff inline instead',async()=>{
 const task=conversationView('ready',{status:'review_ready',bindingDigest:'d'.repeat(64)});
 const state=await st(task,diffState(review(ENTRIES)));
 let opened=0;const h=harness(()=>TaskResultCard({state,onOpenReview:()=>{opened++;return false;}}));
 const primary=()=>elements(h.render()).find(e=>e.props.className==='zer0-codex-primary')!;
 assert.equal(words(primary()).trim(),'Review changes');primary().props.onClick!();assert.equal(opened,1);
 assert.match(renderToStaticMarkup(h.render() as React.ReactElement),/zer0-codex-file"[^>]*aria-expanded="true"/,'no panel: the first file opens inline');
});

test('a finished result never shows Checking files while verification happens in the background',async()=>{
 mock.timers.enable({apis:['setTimeout']});
 try{
  const task=conversationView('slow',{status:'review_ready',bindingDigest:'d'.repeat(64)});
  let state=await st(task,{revision:'r1'});
  const h=harness(()=>TaskResultCard({state,onOpenReview:()=>true}));
  const facts=()=>words(elements(h.render()).find(e=>e.props.className==='zer0-codex-facts'));
  assert.doesNotMatch(facts(),/Checking files|Files not checked/);h.flush();
  mock.timers.tick(RESULT_VERIFY_TIMEOUT_MS-1);state={...state,revision:'r2'};assert.doesNotMatch(facts(),/Checking files|Files not checked/);h.flush();
  mock.timers.tick(1);assert.doesNotMatch(facts(),/Checking files|Files not checked/);
 }finally{mock.timers.reset();}
});

test('the card reads the diff once after the result read settles (never two heavy reads at once)',async()=>{
 const task=conversationView('once',{status:'merged',bindingDigest:'d'.repeat(64)});
 let state=await st(task,{resultError:'unavailable'});const reads:boolean[]=[];
 const h=harness(()=>TaskResultCard({state,onOpenReview:()=>true,onLoadDiff:more=>reads.push(more)}));
 h.render();h.flush();h.render();h.flush();assert.deepEqual(reads,[false]);
 state={...state,diff:review(ENTRIES).slice(0,40),diffCursor:'p2'};h.render();h.flush();h.render();h.flush();assert.deepEqual(reads,[false,true],'each later page once');
});

test('failed card: reason not repeated under the failure card; one quiet next step',async()=>{
 const task=conversationView('bad',{status:'failed',error:{what:'x',why:'BUILD_FINAL_CHECKS_FAILED',change:'',verify:''}});
 const state=await st(task);
 const shown=renderToStaticMarkup(<TaskResultCard state={state} onOpenReview={()=>true} hideReason next="Tell ZER0 what to fix in the message box below."/>);
 assert.match(shown,/data-tone="failure" aria-label="Didn’t finish"><span class="zer0-codex-state-mark" aria-hidden="true">✕<\/span>/);assert.match(shown,/<span class="zer0-codex-count">Didn’t finish<\/span>/);assert.doesNotMatch(shown,/zer0-codex-reason/);
 assert.match(shown,/<p class="zer0-codex-next">Tell ZER0 what to fix in the message box below.<\/p>/);
 assert.match(renderToStaticMarkup(<TaskResultCard state={state} onOpenReview={()=>true}/>),/zer0-codex-reason/);
 assert.deepEqual(resultFacts(state),['Checks · failed']);assert.equal(resultFactLine(state),'Checks · failed');/* int-b69190: Codex 8c1ace4 final-checks failure without a count */
});

test('Permissions menu: folder with Change…, the Approve for me switch (Review first by default) and one caption',async()=>{
 const setting=new ApproveForMeSetting(undefined);let changed=0;
 const state=await st(conversationView('p'),{projects:[{id:'project-1',name:'calc',path:'/synthetic/Projects/calc',allowedRoots:['app'],approvalScope:'s',createdByBuild:true}] as never});
 const html=renderToStaticMarkup(<PermissionsMenu buildState={state} setting={setting} onChangeFolder={()=>changed++}/>);
 assert.match(html,/<summary aria-label="Permissions · Review first" title="Permissions">/);
 assert.match(html,/<span class="zer0-perm-value">calc<\/span>/);assert.doesNotMatch(html,/\/synthetic\//);assert.match(html,/>Change…<\/button>/);
 assert.match(html,/<button type="button" id="[^"]+" role="switch" aria-checked="false" aria-describedby="[^"]+" class="zer0-switch">/);
 assert.equal((html.match(/class="zer0-perm-caption"/g)??[]).length,1);
 const h=harness(()=>PermissionsMenu({buildState:state,setting,onChangeFolder:()=>changed++}));const sw=()=>elements(h.render()).find(e=>e.props.role==='switch')!;
 try{
 elements(h.render()).find(e=>e.type==='button'&&words(e)==='Change…')!.props.onClick!();assert.equal(changed,1);
 sw().props.onClick!();assert.equal(setting.getSnapshot(),true,'the switch sets the same global setting the gates read');
 assert.equal((sw().props as Record<string,unknown>)['aria-checked'],true);assert.equal(elements(h.render()).find(e=>e.type==='summary')!.props['aria-label'],'Permissions · Approve for me');
 }finally{setting.set(false);h.restore();}
 assert.deepEqual(permissionsFolder(state,'project-1'),{path:'/synthetic/Projects/calc',name:'calc'});assert.equal(permissionsFolder(undefined),null);
});

test('Approve for me left the Review panel and lives in the composer menu; the gate logic is untouched',()=>{
 const panel=src('gates/ReviewPanel.tsx'),workspace=src('chat/ConversationWorkspace.tsx');
 assert.doesNotMatch(panel.slice(panel.indexOf('function ReviewPanelBody')),/<ApproveForMeSwitch/);
 assert.match(workspace,/<PermissionsMenu buildState=\{buildState\} projectId=\{conversation\?\.codingProjectRef\?\.codingProjectId\} onChangeFolder=\{onOpenAccess\} showFolder=\{false\} saveTask=\{saveTask\}\/>/);
 assert.doesNotMatch(workspace,/zer0-permissions-popover|Folders &amp; access…/);
});

test('Permissions shows the read tier only for the current Coding project and a current observation',async()=>{
 const setting=new ApproveForMeSetting(undefined);
 const project={id:'project-1',name:'calc',path:'/synthetic/Projects/calc',allowedRoots:['app'],
  approvalScope:'s',createdByBuild:true,readTools:{tier:'approved-reads' as const,decision:'allow' as const}};
 const state=await st(conversationView('p'),{projects:[project]});
 const render=(view:typeof state,projectId?:string)=>renderToStaticMarkup(<PermissionsMenu buildState={view} projectId={projectId} setting={setting}/>);
 const html=render(state,project.id);
 assert.match(html,/Read tools/);
 assert.match(html,/>Approved folder</);
 assert.match(html,/Approve for me/);
 assert.doesNotMatch(html,/Draft edits|Project checks/,'older catalogs retain their available row');
 const tiers={...project.readTools,draftEdits:'allow' as const,sealedChecks:'allow' as const};
 const all=render({...state,projects:[{...project,readTools:tiers}]},project.id);
 assert.match(all,/Draft edits[\s\S]*Draft only/);
 assert.match(all,/Project checks[\s\S]*When the local runner is available/);
 assert.doesNotMatch(render(state,'other-project'),/Read tools/);
 assert.doesNotMatch(render(state),/Read tools/);
 assert.doesNotMatch(render({...state,stale:true},project.id),/Read tools/);
 assert.doesNotMatch(render({...state,catalogLoading:true},project.id),/Read tools/);
 assert.doesNotMatch(render({...state,catalogError:'offline'},project.id),/Read tools/);
 assert.doesNotMatch(renderToStaticMarkup(<PermissionsMenu buildState={state} projectId={project.id} setting={setting}
  refreshReadTools={async()=>project.readTools}/>),/Read tools/,'opening the real menu requires a fresh read before showing the badge');
 assert.match(render({...state,projects:[{...project,approvalScope:null,readTools:{tier:'approved-reads',decision:'ask'}}]},project.id),/Folder approval required/);
});

test('the Permissions read finds a project on a later catalog page without replacing the visible catalog',async()=>{
 const fixture=await conversationFixture(),requested:(string|null)[]=[];
 const readTools={tier:'approved-reads' as const,decision:'ask' as const};
 const client=new BuildClient(async input=>{
  const cursor=new URL(String(input)).searchParams.get('cursor');requested.push(cursor);
  return new Response(JSON.stringify({ok:true,data:{version:1,tasks:[],
   projects:cursor?[{id:'later-project',readTools}]:[],nextCursor:cursor?null:'next-page'}}),{status:200});
 });
 const build=new BuildController(fixture.navigation,client);
 try{
  assert.deepEqual(await build.readProjectTools('later-project'),readTools);
  assert.deepEqual(requested,[null,'next-page']);
  assert.deepEqual(build.getSnapshot().projects,[]);
 }finally{build.dispose();fixture.dispose();}
});

test('an open Permissions menu observes a newer revocation without treating a missing page as revocation',()=>{
 const tiers={tier:'approved-reads' as const,decision:'allow' as const,draftEdits:'allow' as const,sealedChecks:'allow' as const};
 const project={id:'project-1',name:'calc',path:'/synthetic/Projects/calc',allowedRoots:['app'],
  approvalScope:'old',createdByBuild:true,readTools:tiers};
 const original={id:project.id,tools:tiers,catalogProject:project};
 assert.equal(reconcilePermissionTiers(project.id,undefined,original),original);
 const revoked={...project,approvalScope:null,readTools:{...tiers,decision:'ask' as const,draftEdits:'ask' as const,sealedChecks:'ask' as const}};
 const observed=reconcilePermissionTiers(project.id,revoked,original);
 assert.deepEqual(observed?.tools,revoked.readTools);
 assert.equal(reconcilePermissionTiers(project.id,undefined,observed),observed);
 assert.equal(reconcilePermissionTiers('other',revoked,original),null);
 const openedBeforeGrant={...original,catalogProject:revoked};
 assert.deepEqual(reconcilePermissionTiers(project.id,{...revoked},openedBeforeGrant)?.tools,revoked.readTools);
});

test('live line (A2): "Reading X" / "Editing Y" / "Running checks", elapsed time without a token field, tokens when reported',async()=>{
 const edit:BuildStepView={n:3,action:'EDIT',path:'app/index.html',outcome:'unknown',summary:'Pending.'};
 const run:BuildStepView={n:4,action:'RUN',outcome:'unknown',summary:'Pending.'};
 const working=conversationView('w',{status:'generating',active:true,stepCount:3,budget:{steps:3,maxSteps:200,chargedTokens:41800,maxTokens:2000000,elapsedMs:14000,maxWallMs:3600000}});
 assert.equal(liveWorkLabel(await st(working,{steps:[edit]})),'Editing index.html');
 assert.equal(liveWorkLabel(await st(working,{steps:[edit,run]})),'Running checks');
 assert.equal(liveWorkLabel(await st(working)),'Thinking');
 const html=renderToStaticMarkup(<LiveWorkingLine state={await st(working,{steps:[edit]})}/>);
 assert.match(html,/role="status" aria-live="polite">Editing index.html<\/span><span class="zer0-live-meta" aria-hidden="true"> · 14s<\/span>/,'only the words are announced; the ticking time is hidden from VoiceOver');
 assert.doesNotMatch(html,/41\.8k|tokens/,'budget.chargedTokens is a reservation, never shown as generated tokens');
 assert.equal(liveTokensLabel({...working,liveOutput:{tokens:1234}}),'Generating · 1.2k tokens');assert.equal(liveTokensLabel(working),null);
 assert.equal(compactCount(1234),'1.2k');assert.equal(shortElapsed(65000),'1m 5s');
 assert.equal(renderToStaticMarkup(<LiveWorkingLine state={await st({...working,active:false})}/>),'');
});

test('reply area without clutter, and motion respects prefers-reduced-motion',()=>{
 const workspace=src('chat/ConversationWorkspace.tsx'),css=src('codex.css');
 const draft=workspace.slice(workspace.indexOf('export function DraftActivity'),workspace.indexOf('export function CodingResultFooter'));
 for(const gone of ['BuildStatusLine','<TestOutcome','<RemainingChecks ','zer0-chat-work-heading','ReviewOpenButton','<EndingCard '])assert.ok(!draft.includes(gone),gone);
 assert.ok(!workspace.includes('>Changes</button>')&&!workspace.includes('Earlier context was not included'));
 assert.match(workspace,/className="zer0-icon-button zer0-context-back" aria-label=\{CODEX_COPY\.panel.back\}/);
 assert.match(src('ZER0Shell.tsx'),/void reviewKey;/,'the Review rail no longer opens by itself');
 // Every animation is inside the no-preference block; no gradients or glows on cards.
 const motion=css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g,'').replace(/@media \(prefers-reduced-motion: no-preference\) \{[^\n]*\}/g,'');
 assert.doesNotMatch(motion,/(?:animation|transition):\s*(?!none\b)\S/);
 const card=css.slice(css.indexOf('.zer0-codex-card {'),css.indexOf('/* ---- More menu'));assert.doesNotMatch(card,/gradient|glow|box-shadow: 0/);
 assert.equal(CODEX_COPY.card.saveCopy,'Save a copy elsewhere…');
});

test('the More trigger is hidden when the menu would be empty (a discarded draft)',async()=>{
 const task=conversationView('gone',{status:'discarded'});
 const state=await st(task);
 assert.doesNotMatch(renderToStaticMarkup(<TaskResultCard state={state} onOpenReview={()=>true} menuItems={<></>}/>),/More actions|zer0-codex-menu/,'an empty fragment is not a menu');
 assert.doesNotMatch(renderToStaticMarkup(<TaskResultCard state={state} onOpenReview={()=>true}/>),/More actions|zer0-codex-menu/);
 assert.match(renderToStaticMarkup(<TaskResultCard state={state} onOpenReview={()=>true} menuItems={<button type="button">Keep</button>}/>),/<details class="zer0-codex-menu"><summary aria-label="More actions"[\s\S]*>Keep<\/button>/);
 assert.equal(saveCopyEligible(task),false);
 const f=await conversationFixture();
 try{
  const html=renderToStaticMarkup(<DraftActivity build={f.build} state={state}/>);
  assert.match(html,/data-status="discarded"/);
  assert.doesNotMatch(html,/More actions|zer0-codex-menu/,'the discarded-draft card has no empty More trigger');
 }finally{f.dispose();}
});

test('R20: Undo is only ever labelled Undo; Undo Apply is not an on-screen label',()=>{
 assert.equal(UNDO_COPY.undo,'Undo');
 assert.equal(CODEX_COPY.card.undo,'Undo');
 const strip=(s:string)=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'');
 for(const file of ['gates/undoCopy.ts','gates/ReviewPanel.tsx','review/TaskResultCard.tsx','chat/codexCopy.ts','build/BuildWorkspace.tsx']){
  const body=strip(src(file));
  assert.doesNotMatch(body,/'Undo Apply'|"Undo Apply"|>Undo Apply</,file);
 }
});

test('stray Codex strings live in codexCopy; Review applied buttons share the card chrome',()=>{
 assert.equal(CODEX_COPY.card.undo,'Undo');
 assert.equal(CODEX_COPY.runTruth.didNotRun,'Tests · didn’t run');
 const panel=src('gates/ReviewPanel.tsx'),css=src('codex.css');
 assert.doesNotMatch(panel,/CODEX_UNDO/);
 assert.doesNotMatch(panel,/CODEX_COPY\.card\.undo/);
 assert.match(panel,/className="zer0-review-actions zer0-applied-row"/);
 assert.match(css,/\.zer0-review-actions\.zer0-applied-row > button:not\(\.zer0-principal\):not\(\.zer0-danger\)/);
});

test('R20: the Review panel never shows Draft version, and loading copy is not visible once files render',()=>{
 const panel=src('gates/ReviewPanel.tsx');
 assert.doesNotMatch(panel,/(?<!\/\* .{0,80})T\.digestLabel|GATES_COPY\.digestLabel|digestLabel:/);
 assert.doesNotMatch(panel.replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,''),/Draft version/);
 assert.match(panel,/zer0-review-skeleton/);
 assert.match(panel,/files\.length===0&&!parsed/);
 assert.equal(CODEX_COPY.panel.loading,'Loading changes');
 assert.equal(CODEX_COPY.card.edited(1),'Edited 1 file');
 assert.equal(CODEX_COPY.card.edited(5),'Edited 5 files');
 assert.equal(CODEX_COPY.card.showMoreFiles(2),'Show 2 more files');
 assert.equal(CODEX_COPY.card.hideFiles(2),'Hide 2 files');
 assert.equal(RESULT_FILE_PREVIEW,3);
});

test('the card lists the first 3 files and offers Show N more files',async()=>{
 const task=conversationView('many',{status:'merged',bindingDigest:'d'.repeat(64)});
 const paths=['a.ts','b.ts','c.ts','d.ts','e.ts'];
 const files=paths.map(path=>({path,oldMode:null,newMode:null,status:'M' as const,diff:{path,status:'M' as const,binary:false,countsExact:true,added:1,removed:0,hunks:[],skippedAfter:0,identical:false,rewritten:false,truncated:false,lineEndings:{old:'lf',new:'lf'}} as never}));
 const state=await st(task,{result:{version:1,taskId:'many',revision:'r',candidateDigest:'d'.repeat(64),state:'applied',directory:'/synthetic/Projects/todo-app',files:paths.map(path=>({path,change:'updated' as const}))}});
 const html=renderToStaticMarkup(<TaskResultCard state={state} diffs={files} onOpenReview={()=>true}/>);
 for(const path of ['a.ts','b.ts','c.ts'])assert.match(html,new RegExp(`<code>${path}</code>`));
 assert.doesNotMatch(html,/<code>d\.ts<\/code>/);
 assert.match(html,/>Show 2 more files/);
});

test('interrupted file activity stays visible without offering a missing preview',async()=>{
 const steps:BuildStepView[]=[{n:1,action:'CREATE',outcome:'confirmed',path:'app/index.html',summary:'Created page.'}];
 for(const status of ['cancelled','failed'] as const){
  const state=await st(conversationView('stopped',{status,candidateRecorded:false,bindingDigest:null}),{steps});
  const unexpected=()=>assert.fail('No candidate should be requested');
  const h=harness(()=>TaskResultCard({state,onOpenReview:unexpected,onInspectFile:unexpected,onLoadDiff:unexpected}));
  const card=h.render();h.flush();
  const file=elements(card).find(e=>e.props.className==='zer0-codex-file')!;
  assert.match(words(file),/app\/index\.html/);
  assert.equal(file.props.disabled,true);
  assert.equal(file.props.onClick,undefined);
  assert.equal(Reflect.get(file.props,'aria-expanded'),undefined);
  assert.doesNotMatch(String(file.props['aria-label']),/open|view/i);
  assert.doesNotMatch(words(card),/View changes/);
  assert.match(words(card),/No preview is available/);
 }
});

test('a failed task with a recorded draft still opens the file inspector',async()=>{
 const steps:BuildStepView[]=[{n:1,action:'CREATE',outcome:'confirmed',path:'app/index.html',summary:'Created page.'}];
 const state=await st(conversationView('retained',{status:'failed',candidateRecorded:true}),{steps});
 const inspected:string[]=[];
 const h=harness(()=>TaskResultCard({state,onOpenReview:()=>false,onInspectFile:path=>{inspected.push(path);return true;}}));
 const file=elements(h.render()).find(e=>e.props.className==='zer0-codex-file')!;
 file.props.onClick!();
 assert.deepEqual(inspected,['app/index.html']);
});
