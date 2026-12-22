import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DraftActivity,ManagedConsent,ConversationContext} from '../src/zer0/chat/ConversationWorkspace';
import {BuildReviewDialog} from '../src/zer0/build/BuildWorkspace';
import {BuildController} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import type {BuildStepView,BuildTaskView} from '../shared/buildObservation';
import {failureView,failureReasonKey,STOP_REASONS} from '../src/zer0/gates/failureModel';
import {endingReason} from '../src/zer0/review/EndingCard';
import {TaskResultCard} from '../src/zer0/review/TaskResultCard';
import {runFailureAction} from '../src/zer0/gates/FailureCard';
import {createReviewGates,ReviewGatesContext} from '../src/zer0/gates/reviewGates';
import {autoStartable,formatGiB} from '../src/zer0/gates/LightFolderConsent';

async function view(task:BuildTaskView,steps:BuildStepView[]=[]){
 const f=await conversationFixture();
 const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));if(u.pathname!=='/coding/build/task')return f.fetcher(input,init);
  return new Response(JSON.stringify({ok:true,data:{version:1,id:task.id,revision:'r1',unchanged:false,reset:true,task,steps,runs:[],nextCursor:null}}));};
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});await build.selectTask(task.id);
 const gates=createReviewGates(build);
 return {f,build,gates,html:()=>renderToStaticMarkup(<ReviewGatesContext.Provider value={gates}><DraftActivity build={build} state={build.getSnapshot()}/></ReviewGatesContext.Provider>)};
}
const failed=(patch:Partial<BuildTaskView>)=>conversationView('t1',{status:'failed',active:false,bindingDigest:null,...patch});

test('failed repeated refusals explain the model error on both cards without changing real Stop',async()=>{
 const task=failed({stopReason:'cancelled',candidateRecorded:false,dispositionAvailable:true,
  error:{what:'Coding Agent task failed.',why:'BUILD_NEEDS_YOU: Same refused action repeated.',change:'',verify:''},
  latestStep:{n:2,action:'INVALID',outcome:'refused',summary:'Invalid model action (BUILD_PATH_INVALID: dot-segment, 11 bytes); no effect dispatched.'}});
 const message='The model repeated an invalid file path. ZER0 refused both attempts.';
 // The observation header omits latestStep when its row is already in the page.
 const {f,build,html}=await view({...task,latestStep:null,stepCount:2},[{...task.latestStep!,n:1},task.latestStep!]);
 try{
  assert.equal(failureReasonKey(task),'invalid_action');
  assert.equal(failureView(task,{canContinue:false})?.reason,message);
  assert.equal(endingReason(task),message);
  for(const content of [html(),renderToStaticMarkup(<TaskResultCard state={build.getSnapshot()} onOpenReview={()=>false} />)]){
   assert.ok(content.includes(message),content);
   assert.doesNotMatch(content,/The task was stopped/);
  }
  const other={...task,latestStep:null};
  assert.equal(endingReason(other),'The model repeated an action that ZER0 had already refused.');
  const streak={...other,error:{...other.error!,why:'BUILD_NEEDS_YOU: Three invalid actions in a row.'}};
  assert.equal(endingReason(streak),'The model sent three invalid actions in a row.');
  for(const control of [{...task,status:'cancelled' as const,error:undefined},
    {...task,error:{...task.error!,why:task.error!.why+' unrelated text'}}]){
    assert.equal(failureReasonKey(control),'cancelled');
    assert.equal(endingReason(control),'The task was stopped.');
  }
  assert.equal(f.calls.filter(c=>c.path==='/coding/tasks/merge'||c.path==='/coding/tasks/review').length,0);
 }finally{f.dispose();build.dispose();}
});

test('the failure status exposes its full execution reason once as a single accessible phrase',async()=>{
 const reason='A step failed, so the task stopped.';
 const {f,build,html}=await view(failed({stopReason:'execution_failed'}));
 try{
  const status=/<p class="zer0-failure-reason" role="status">(.*?)<\/p>/.exec(html())?.[1];
  assert.ok(status,'the failed task has a live status');
  const visible=/<span aria-hidden="true">([^<]*)<\/span>/.exec(status)?.[1];
  const spoken=/<span class="zer0-sr-only">([^<]*)<\/span>/.exec(status)?.[1];
  assert.equal(visible,'✕ '+reason);
  assert.equal(spoken,'Why it stopped: '+reason);
  assert.equal(status.replace(/<span aria-hidden="true">[^<]*<\/span>/,'').replace(/<[^>]+>/g,''),spoken);
 }finally{f.dispose();build.dispose();}
});

test('A6: one-line reason and one primary action per stop reason, existing controls only',async()=>{
 const cases:[Partial<BuildTaskView>,string,string][]=[
  [{stopReason:'step_budget'},'step_budget','review-anyway'],
  [{stopReason:'time_budget'},'time_budget','review-anyway'],
  [{stopReason:'token_budget'},'token_budget','review-anyway'],
  [{stopReason:'protocol_invalid'},'protocol_invalid','try-again'],
  [{stopReason:'context_limit'},'context_limit','try-again'],
  [{stopReason:'provider_unconfirmed'},'provider_unconfirmed','try-again'],
  [{stopReason:'execution_failed'},'execution_failed','try-again'],
  [{status:'cancelled',stopReason:'cancelled'},'cancelled','review-anyway'],
  [{error:{what:'x',why:'BUILD_FINAL_CHECKS_FAILED',change:'',verify:''}},'final_checks','review-anyway'],
  [{candidateRecorded:false,error:{what:'x',why:'RAM Police blocked Coding Agent work because memory pressure is critical.',change:'',verify:''}},'memory','try-again'],
  [{error:{what:'x',why:'BUILD_RUN_REPEATED_REFUSAL: Repeated invalid test commands',change:'',verify:''}},'repeated_refusal','try-again'],
  [{error:{what:'Stopped after 5 runs with no improvement. Still failing: a · b.',why:'BUILD_RUN_NO_PROGRESS',change:'',verify:''}},'tests_no_progress','review-anyway'],
  [{},'unknown','try-again'],
 ];
 for(const [patch,key,primary] of cases){const v=failureView(failed(patch),{canContinue:false})!;assert.equal(v.reasonKey,key);assert.equal(v.primary,primary,key);assert.ok(!v.reason.includes('\n'));assert.ok(v.secondary.includes('discard'));assert.ok(!v.secondary.includes('continue'));}
 const stalled='Stopped after 5 runs with no improvement. Still failing: a · b.';
 const noProgress=failureView(failed({error:{what:stalled,why:'BUILD_RUN_NO_PROGRESS',change:'',verify:''}}),{canContinue:false})!;
 assert.equal(noProgress.reason,'The tests kept failing without progress, so the task stopped.');assert.equal(noProgress.detail,stalled);
 // Plain chat filters model test claims; the engine stop lines must survive it whole.
 const {userBuildProse}=await import('../src/zer0/chat/runPresentation');
 for(const line of [stalled,'Stopped after 3 runs with the same result. Still failing: no result, the run did not finish.',
  "Stopped after 5 runs with no improvement. Still failing: remove: deletes todo and returns removed item · remove: index out of bounds returns undefined. First failure: remove: deletes todo and returns removed item: Expected values to be strictly equal: 'Task 5' !== 'Task 3'"])
  assert.equal(userBuildProse(line),line);
 const interrupted=failureView(conversationView('t2',{status:'failed',active:false,interruption:true}),{canContinue:true})!;assert.equal(interrupted.reasonKey,'interrupted');assert.equal(interrupted.primary,'continue');
 assert.ok(!failureView(conversationView('t3',{status:'failed',active:false,interruption:true}),{canContinue:false})!.secondary.includes('continue'),'Continue only when the existing control allows it');
 assert.equal(failureView(failed({candidateRecorded:false,stopReason:'step_budget'}),{canContinue:false})!.primary,'try-again','no draft, no Review draft anyway');
 for(const status of ['review_ready','approved','merged','generating','discarded'] as const)assert.equal(failureView(conversationView('t',{status,active:false}),{canContinue:false}),null,status);
 assert.equal(failureView(failed({save:{authorization:'standing-consent',state:'unknown',reason:'source-drift',detail:null}}),{canContinue:false}),null,'save outcomes keep their own wording');
 assert.equal(failureReasonKey(failed({stopReason:'final'})),'unknown');assert.equal(STOP_REASONS.length,9);
});

test('A6: the repair action delegates exactly once, and review and discard keep their controls',async()=>{
 const {f,build,gates,html}=await view(failed({stopReason:'protocol_invalid',error:{what:'Invalid action JSON.',why:'BUILD_PROTOCOL',change:'',verify:''}}));try{
  const out=html();assert.match(out,/aria-label="Why it stopped"/);assert.match(out,/The model replied in a way ZER0 couldn\u2019t use\./);assert.match(out,/>Ask ZER0 to fix it</);assert.match(out,/>Discard draft</);
  assert.doesNotMatch(out,/Continue with more steps/);assert.doesNotMatch(out,/Review Discard/,'no duplicate Discard control');
  const before=f.calls.length;const requested:{id:string;prompt:string}[]=[];let opened=0;
  const host={canRepairDraft:(id:string)=>id==='t1',repairDraft:async(id:string,prompt:string)=>{requested.push({id,prompt});},openReview:()=>{opened++;}};
  const v=failureView(build.getSnapshot().task,{canContinue:build.canContinue()})!;
  runFailureAction('try-again',v.repairPrompt,build,host,'t1');
  runFailureAction('try-again',v.repairPrompt,build,host,'other');
  assert.deepEqual(requested,[{id:'t1',prompt:v.repairPrompt}]);
  assert.doesNotMatch(v.repairPrompt,/BUILD_PROTOCOL/);
  runFailureAction('review-anyway',v.repairPrompt,build,host);assert.equal(opened,1);
  assert.equal(f.calls.length,before,'only the explicit repair host runs');assert.equal(build.getSnapshot().review,null);
  runFailureAction('discard',v.repairPrompt,build,host);assert.equal(build.getSnapshot().review?.action,'discard','Discard uses the existing confirm');
  void gates;
 }finally{f.dispose();build.dispose();}
});

test('repair records a new Build turn and preserves the typed composer draft',async()=>{
 const f=await conversationFixture();
 try{
  const task=failed({candidateRecorded:true,draft:{id:'draft-1',revision:1,conversationId:'repair-chat',access:'user',headId:'t1'}});
  f.setHead(task);
  f.setWorkspace({...f.workspace(),currentId:'repair-chat',conversations:[{
   id:'repair-chat',title:'Repair',experience:'zer0',createdAt:1,updatedAt:1,
   codingProjectRef:{version:1,codingProjectId:'project-1'},messages:[{
    id:'request-one',role:'user',content:'Build an app',createdAt:1,
    workRef:{version:1,requestId:'request-build',taskId:'t1',draftId:'draft-1',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)},
   }],
  }]});
  await f.chat.refresh();await f.chat.select('repair-chat');
  f.navigation.setDraft('Unsent notes');
  assert.equal(f.chat.canRepairDraft('t1'),true);
  f.setRouteV2({version:2,proposal:{version:2,route:'build',reason:'Repair draft'},status:'admitted',
   task:{id:'successor',projectId:'project-1',status:'queued',submission:'d'.repeat(64)}});
  const prompt='Repair the current draft. The final checks failed.';
  await f.chat.repairDraft('other',prompt);
  await f.chat.repairDraft('t1',prompt);
  const submits=f.calls.filter(c=>c.path==='/conversations/route');
  assert.equal(submits.length,1);
  assert.equal(submits[0].body.repairTaskId,'t1');
  assert.equal(f.workspace().conversations[0].messages.at(-1)?.content,prompt);
  assert.equal(f.navigation.getSnapshot().draft,'Unsent notes');
 }finally{f.dispose();}
});

test('an interruption before any Build work has no result card',async()=>{
 const {f,build,html}=await view(failed({interruption:true,stepCount:0,runCount:0,candidateRecorded:false,
  budget:{steps:0,maxSteps:200,chargedTokens:0,maxTokens:10000,elapsedMs:0,maxWallMs:300000}}));
 try{
  assert.doesNotMatch(html(),/Worked for|Build outcome/);
  assert.match(html(),/>Continue</);
 }finally{f.dispose();build.dispose();}
});

test('an inactive queued Build keeps its interruption action without a phantom result',async()=>{
 const {f,build,html}=await view(failed({status:'queued',dispositionAvailable:true,stepCount:0,runCount:0,
  budget:{steps:0,maxSteps:200,chargedTokens:0,maxTokens:10000,elapsedMs:0,maxWallMs:300000}}));
 try{
  assert.doesNotMatch(html(),/Worked for|Build outcome/);
  assert.match(html(),/>Review interruption</);
 }finally{f.dispose();build.dispose();}
});

test('A6: BUILD_FINAL_CHECKS_FAILED uses the FINAL WDE line and the FINAL button words',async()=>{
 const {f,build,html}=await view(failed({error:{what:'x',why:'BUILD_FINAL_CHECKS_FAILED',change:'',verify:''}}));try{
  const out=html();assert.match(out,/aria-label="Why it stopped" data-reason="final_checks"><p class="zer0-failure-reason" role="status"><span aria-hidden="true">✕ The final checks failed\.<\/span><span class="zer0-sr-only">Why it stopped: The final checks failed\.<\/span>/);assert.match(out,/>Review the draft anyway</);assert.match(out,/>Ask ZER0 to fix it</);assert.match(out,/>Discard draft</);
 }finally{f.dispose();build.dispose();}
});

test('A7: Review changes opens the panel instead of the modal; the modal never confirms approve or apply',async()=>{
 const {f,build,gates,html}=await view(conversationView('t4',{status:'review_ready',active:false,bindingDigest:'d'.repeat(64)}));try{
  // Codex pass: the only Review changes button is the result card's primary (it opens the panel, never the modal).
  assert.equal((html().match(/<button[^>]*>Review changes</g)??[]).length,1);assert.match(html(),/<button type="button" class="zer0-codex-primary"[^>]*>Review changes</,'the old controls-row Review changes button is gone; the result card is the way in');
  build.prepareAction('review');assert.equal(build.getSnapshot().review?.action,'review');
  assert.equal(renderToStaticMarkup(<BuildReviewDialog controller={build} state={build.getSnapshot()} exclude={['review','apply']}/>),'');
  assert.match(renderToStaticMarkup(<BuildReviewDialog controller={build} state={build.getSnapshot()}/>),/Approve reviewed changes/,'other surfaces keep the existing dialog');
  build.dismissReview();
  const rail=renderToStaticMarkup(<ReviewGatesContext.Provider value={gates}><ConversationContext state={f.chat.getSnapshot()} buildState={build.getSnapshot()} build={build} tab="Context" onSelectTab={()=>{}} overlay={false} onClose={()=>{}}/></ReviewGatesContext.Provider>);
  assert.match(rail,/aria-label="Review"/);assert.match(rail,/>Changes</);assert.match(rail,/>Back</);assert.match(rail,/zer0-review-skeleton|aria-busy="true"/);assert.doesNotMatch(rail,/>Loading changes…/);assert.doesNotMatch(rail,/Apply \d/);
  assert.ok(f.calls.every(c=>c.method==='GET'),'opening Review only reads');
 }finally{f.dispose();build.dispose();}
});

const limits={budgetBytes:2*1024**3,freeFloorBytes:10*1024**3,maxLocations:256};
const consent={version:2 as const,proposal:{version:2 as const,route:'build' as const,reason:'Build'},status:'needs-area-consent' as const,defaults:{parentPath:'/synthetic/me/Projects',limits},peRevision:0};
test('A9: a new chat folder under the default parent starts at once; one Working in line with Change; no auto-save request',async()=>{
 const f=await conversationFixture();try{
  const html=renderToStaticMarkup(<ManagedConsent chat={f.chat} state={{...f.chat.getSnapshot(),phase:'consent',managed:consent}}/>);
  assert.match(html,/<span title="\/synthetic\/me\/Projects">Working in Projects<\/span>/);
  assert.match(html,/\(\/synthetic\/me\/Projects\)/,'full path also available to VoiceOver');
  assert.match(html,/aria-label="Change where ZER0 works">Change</);
  assert.match(html,/Limit: 2 GB · /);assert.match(html,/aria-label="Change the space limit">Change</);
  assert.match(html,/>Choose a folder for this chat</);assert.match(html,/>Cancel</);assert.match(html,/id="zer0-consent-change" hidden=""/,'folder choices stay behind Change');
  assert.doesNotMatch(html.slice(0,html.indexOf('id="zer0-consent-change"')),/>Start</,'no blocking start tap for a specific default parent');
  assert.doesNotMatch(html,/type="checkbox"/);assert.doesNotMatch(html,/[Aa]utomatic(ally)? sav|auto-apply|Auto-apply|Approve for me/);
  assert.match(html,/Check location/,'the existing location and limit controls remain behind Change');
  assert.equal(formatGiB(2*1024**3),'2');assert.equal(formatGiB(1.5*1024**3),'1.5');
  const root=renderToStaticMarkup(<ManagedConsent chat={f.chat} state={{...f.chat.getSnapshot(),phase:'consent',managed:{...consent,defaults:{parentPath:'/synthetic',limits}}}}/>);assert.match(root,/<button type="button" class="zer0-principal">Start<\/button>/,'a volume or home root needs one tap');
  assert.equal(autoStartable('/synthetic/Projects'),false);assert.equal(autoStartable('/Users/example'),false,'a home root is never granted without a tap');assert.equal(autoStartable('/Users/example/zeroOS Workspaces'),true);
 }finally{f.dispose();}
});

test('A6 input contract: terminal BUILD_FINAL_CHECKS_FAILED (status failed, error.why) shows its reason and the three actions',()=>{
 // Today's server shape (server/codingAgent.ts:1733 failTask; server/codingBuild.ts:349): status 'failed', error.why = the code, stopReason 'execution_failed'.
 const task=failed({stopReason:'execution_failed',error:{what:'Coding Runtime candidate failed.',why:'BUILD_FINAL_CHECKS_FAILED',change:'Inspect the retained Coding and Runtime evidence.',verify:'Create a new task after resolving the failure.'}});
 const v=failureView(task,{canContinue:false})!;
 assert.equal(v.reasonKey,'final_checks');assert.equal(v.reason,'The final checks failed.');
 assert.deepEqual([v.primary,...v.secondary],['review-anyway','try-again','discard']);
 assert.match(v.repairPrompt,/^Repair the current draft\. The final checks failed\./);
 assert.equal(failureView(failed({error:{what:'x',why:'BUILD_FINAL_CHECKS_FAILED: 2 checks',change:'',verify:''}}),{canContinue:false})!.reasonKey,'final_checks');
 const unknown=failureView(failed({stopReason:'execution_failed',error:{what:'x',why:'BUILD_SOMETHING_NEW',change:'',verify:''}}),{canContinue:false})!;
 assert.equal(unknown.reasonKey,'execution_failed');assert.equal(unknown.primary,'try-again','unknown codes get the generic fallback');
 assert.equal(failureView({...task,active:true,status:'generating'},{canContinue:false}),null,'per-step Refused rows on a running task never show the card');
});

test('file click opens Review at that file; a file outside the draft says so; Save elsewhere hides the raw task id',async()=>{
 const {ReviewFileLink}=await import('../src/zer0/gates/ReviewFileLink');
 const {f,build,gates}=await view(conversationView('t5',{status:'merged',active:false,bindingDigest:'d'.repeat(64)}));try{
  gates.panelAvailable=()=>true;gates.seen.begin('d'.repeat(64),['app/index.html']);
  const link=renderToStaticMarkup(<ReviewGatesContext.Provider value={gates}><ReviewFileLink path="app/index.html"/></ReviewGatesContext.Provider>);
  assert.match(link,/<button type="button"[^>]*aria-label="Show changes to app\/index.html"[^>]*>app\/index.html<\/button>/);
  assert.equal(renderToStaticMarkup(<ReviewFileLink path="app/index.html"/>),'app/index.html','no panel, plain text as before');
  assert.equal(renderToStaticMarkup(<ReviewGatesContext.Provider value={gates}><ReviewFileLink path="a" enabled={false}/></ReviewGatesContext.Provider>),'a');
  gates.presence.open({path:'app/index.html'});assert.deepEqual(gates.presence.getSnapshot(),{path:'app/index.html',seq:1});
  const {SeedControls}=await import('../src/zer0/chat/ConversationWorkspace');
  const html=renderToStaticMarkup(<SeedControls chat={f.chat} state={f.chat.getSnapshot()} build={build} buildState={build.getSnapshot()}/>);
  assert.doesNotMatch(html,/Save a new copy/,'the form never opens by itself');
  assert.ok(f.calls.every(c=>c.method==='GET'));
 }finally{f.dispose();build.dispose();}
});
