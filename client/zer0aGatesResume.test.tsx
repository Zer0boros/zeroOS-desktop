import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {BuildState} from '../src/zer0/state/buildController';
import type {ConversationController,ConversationState} from '../src/zer0/state/conversationController';
import {conversationView} from './fixtures/zer0ConversationFixture';
import {failureView} from '../src/zer0/gates/failureModel';
import {FailureCard} from '../src/zer0/gates/FailureCard';
import {LightFolderConsent} from '../src/zer0/gates/LightFolderConsent';
import {WorkingInLine} from '../src/zer0/gates/DraftGates';
import {createReviewGates,ReviewGatesContext} from '../src/zer0/gates/reviewGates';
import {GATES_COPY as T} from '../src/zer0/gates/gatesCopy';
import {elements,harness,words} from './phase2dUiHarness';

// ---- A6 against SSE's contract (/workspace/zer0a/LOOPFIX-FIELDS.md, loopfix 6c8d2d2) ----
const SSE_WHAT='Stopped after 3 identical final check results: Candidate whitespace: Whitespace errors: src/index.html:3';
const sseTask=(patch={})=>conversationView('t_sse',{status:'failed',active:false,interruption:false,stopReason:'execution_failed',bindingDigest:null,
 error:{what:SSE_WHAT,why:'BUILD_FINAL_CHECKS_FAILED',change:'Inspect the retained Coding and Runtime evidence.',verify:'Create a new task after resolving the failure.'},...patch});
test('A6 x SSE loopfix: failed + inactive + why BUILD_FINAL_CHECKS_FAILED -> "The final checks failed." with what as one detail line; no continue',()=>{
 const v=failureView(sseTask(),{canContinue:true})!;
 assert.equal(v.reasonKey,'final_checks');assert.equal(v.reason,'The final checks failed.');assert.equal(v.detail,SSE_WHAT);
 assert.ok(![v.primary,...v.secondary].includes('continue'),'no continue path even if the controller would allow one');
 assert.deepEqual([v.primary,...v.secondary],['review-anyway','try-again','discard']);
 assert.match(v.repairPrompt,/^Repair the current draft\. The final checks failed\./);
 assert.equal(failureView(sseTask({error:{what:'line one\nline two',why:'BUILD_FINAL_CHECKS_FAILED',change:'',verify:''}}),{canContinue:false})!.detail,'line one','multi-line what shows its first line only');
 assert.equal(failureView(sseTask({error:{what:'Coding Agent task failed.',why:'BUILD_FINAL_CHECKS_FAILED',change:'',verify:''}}),{canContinue:false})!.detail,null,'base generic what is not shown');
 assert.equal(failureView(sseTask({error:{what:'x'.repeat(400),why:'BUILD_FINAL_CHECKS_FAILED',change:'',verify:''}}),{canContinue:false})!.detail!.length,400,'kept whole (loopfix-v2 3434199 paths)');
 assert.equal(failureView(sseTask({error:{what:'x'.repeat(3000),why:'BUILD_FINAL_CHECKS_FAILED',change:'',verify:''}}),{canContinue:false})!.detail!.length,2048,'bounded like the server error text');
 assert.equal(failureView(sseTask({active:true}),{canContinue:false}),null,'a running task never shows the card');
});
test('A6 x SSE: the rendered card shows the FINAL line, the one detail line and the three FINAL buttons, and sends nothing',()=>{
 const task=sseTask();let prepared=0;
 const build={canContinue:()=>true,canContinueWithMoreSteps:()=>false,canAct:()=>true,prepareAction:()=>{prepared++;}} as never;
 const html=renderToStaticMarkup(<FailureCard build={build} state={{task,uncertain:null} as unknown as BuildState} host={{openReview:()=>{}}}/>);
 assert.match(html,/data-reason="final_checks"/);
 assert.match(html,/<span aria-hidden="true">✕ The final checks failed\.<\/span>/);
 assert.match(html,/<span class="zer0-sr-only">Why it stopped: The final checks failed\.<\/span>/);
 assert.ok(html.includes(`<p class="zer0-failure-detail">${SSE_WHAT}</p>`));
 assert.match(html,/>Review the draft anyway</);assert.match(html,/>Ask ZER0 to fix it</);assert.match(html,/>Discard draft</);assert.doesNotMatch(html,/>Continue</);assert.equal(prepared,0);
});
test('A6 batch 2 reasons are FINAL; memory and unknown keep the pinned buildFailureSummary sentences',()=>{
 assert.deepEqual(Object.keys(T.reasons).sort(),['cancelled','context_limit','execution_failed','file_limit','final_checks','inference_timeout','instructions_too_large','interrupted','protocol_invalid','provider_unconfirmed','repeated_refusal','run_failed','step_budget','tests_no_progress','time_budget','token_budget']);
 assert.equal(T.reasons.provider_unconfirmed,'ZER0 couldn\u2019t confirm the model\u2019s answer.');assert.equal(T.reasons.repeated_refusal,'Test commands were refused several times, so the task stopped.');
 const mem=failureView(conversationView('m',{status:'failed',active:false,error:{what:'x',why:'RAM Police blocked Coding Agent work because memory pressure is critical.',change:'',verify:''}}),{canContinue:false})!;
 assert.equal(mem.reasonKey,'memory');assert.equal(mem.reason,'Not enough memory is available to start this task. Wait for memory to become available before trying again.');
 const unk=failureView(conversationView('u',{status:'failed',active:false,stopReason:undefined,error:undefined}),{canContinue:false})!;assert.equal(unk.reasonKey,'unknown');assert.ok(unk.reason.length>0);
 assert.match(T.repairPrompt('The task was stopped.'),/^Repair the current draft\. The task was stopped\./);
});

// ---- A9: rendered "Working in Projects/<name> · Change" and the auto-start ----
const project={id:'cp1',name:'todo-app',path:'/Users/me/Projects/todo-app'};
test('Working in Projects/<name> · Change renders for a live draft; Change opens Settings › Access',()=>{
 const state={projects:[project],projectId:'cp1',task:{projectId:'cp1'},result:null} as unknown as BuildState;
 const gates=createReviewGates({} as never);const opened:string[]=[];gates.openSettings=s=>{opened.push(s);};
 const html=renderToStaticMarkup(<ReviewGatesContext.Provider value={gates}><WorkingInLine state={state}/></ReviewGatesContext.Provider>);
 assert.match(html,/<span title="\/Users\/me\/Projects\/todo-app">Working in Projects\/todo-app<\/span>/);assert.match(html,/aria-label="Change where ZER0 works">Change<\/button>/);
 const ctx=ReviewGatesContext as unknown as {_currentValue:unknown},prev=ctx._currentValue;ctx._currentValue=gates;
 const h=harness(()=>WorkingInLine({state}));try{const tree=h.render();const change=elements(tree).find(e=>e.type==='button'&&words(e).trim()==='Change');assert.ok(change);change!.props.onClick?.();assert.deepEqual(opened,['access']);}
 finally{h.restore();ctx._currentValue=prev;}
 assert.equal(renderToStaticMarkup(<WorkingInLine state={{projects:[],task:null,result:null} as unknown as BuildState}/>),'','no folder, no line');
});
const limits={budgetBytes:2*1024**3,freeFloorBytes:10*1024**3,maxLocations:256};
const consentState=(parentPath:string,patch:Partial<ConversationState>={})=>({phase:'consent',stale:false,managed:{version:2,status:'needs-area-consent',defaults:{parentPath,limits},peRevision:0},...patch}) as unknown as ConversationState;
function stubChat(){const calls:unknown[][]=[];return {calls,chat:{allowManaged:(...a:unknown[])=>{calls.push(a);return Promise.resolve();},useExternalFolder:()=>{},dismissConsent:async()=>{},inspectManagedArea:async()=>{throw new Error('EACCES /private/x');}} as unknown as ConversationController};}
test('auto-start: a default parent under Projects starts at once with the real default limits and no auto-save, exactly once',()=>{
 const {chat,calls}=stubChat();let state=consentState('/Users/me/Projects');
 const h=harness(()=>LightFolderConsent({chat,state}));try{
  const tree=h.render();h.flush();
  assert.deepEqual(calls,[['home',limits]],'one allowManaged, two arguments: no autoSave');
  assert.match(words(tree),/Working in Projects/);assert.ok(!elements(tree).some(e=>e.type==='input'&&(e.props as {type?:string}).type==='checkbox'));
  state=consentState('/Users/me/Projects',{phase:'saving'});h.render();h.flush();state=consentState('/Users/me/Projects');h.render();h.flush();
  assert.equal(calls.length,1,'a re-render or a refused write never starts it again');
 }finally{h.restore();}
});
test('auto-start does not fire for a home or volume root, for a stale read, or outside the consent phase',()=>{
 for(const state of [consentState('/Users/me'),consentState('/Users/me/Projects',{stale:true}),consentState('/Users/me/Projects',{phase:'saving'})]){
  const {chat,calls}=stubChat();const h=harness(()=>LightFolderConsent({chat,state}));try{h.render();h.flush();assert.equal(calls.length,0);}finally{h.restore();}
 }
 const html=renderToStaticMarkup(<LightFolderConsent chat={stubChat().chat} state={consentState('/Users/me')}/>);assert.match(html,/<button type="button" class="zer0-principal">Start<\/button>/);
});
test('A9 hidden limits use WDE batch 2 words in GB; a failed folder check shows one plain line, the raw error only under Details',async()=>{
 const html=renderToStaticMarkup(<LightFolderConsent chat={stubChat().chat} state={consentState('/Users/me/Projects')}/>);
 for(const text of ['Space limit (GB)','Keeps at least 10 GB free · up to 256 folders.','Backups include checked projects and drafts that can be saved. Some failed drafts and folders outside ZER0 aren\u2019t backed up.','Keep this much free (GB)','Folder limit','To use another place, enter a folder that already exists. Check location reads its space limits and creates nothing.','>Folder<','placeholder="Full folder path"','Check location'])assert.ok(html.includes(text.replace(/\u2019/g,'’')),text);
 assert.doesNotMatch(html,/GiB|Free-space floor|verified primary bundles|Absolute folder path/);
 const {chat}=stubChat();const h=harness(()=>LightFolderConsent({chat,state:consentState('/Users/me')}));try{
  const check=elements(h.render()).find(e=>e.type==='button'&&words(e).trim()==='Check location');assert.ok(check);check!.props.onClick?.();
  await new Promise(r=>setTimeout(r,5));const after=h.render();const text=words(after);
  assert.match(text,/Couldn’t check this folder\./);
  const alert=elements(after).find(e=>e.props.role==='alert');assert.equal(words(alert).trim(),'Couldn’t check this folder.','no raw error on screen');
  assert.ok(elements(after).some(e=>e.type==='details'&&/EACCES/.test(words(e))),'raw error kept under Details');
 }finally{h.restore();}
});

// SSE zer0a-loopfix-v2 3434199: stop contract unchanged; error.what now names project-relative paths.
test('A6 shows the loopfix-v2 final-checks line intact: one line, the · separators and the long path kept, wrapping allowed',async()=>{
 const {failureView}=await import('../src/zer0/gates/failureModel');const {renderToStaticMarkup}=await import('react-dom/server');
 const longPath='src/'+'very-long-folder-name/'.repeat(12)+'index.html';
 const what=`Stopped after 3 identical final check results: HTML script syntax · ${longPath}: Unexpected token '}' at line 42 · HTML script syntax · src/app.js: Missing ) after argument list`;
 const task={id:'t',status:'failed',active:false,stopReason:'execution_failed',error:{why:'BUILD_FINAL_CHECKS_FAILED',what},candidateRecorded:true} as never;
 const v=failureView(task,{canContinue:false})!;
 assert.equal(v.reasonKey,'final_checks');assert.equal(v.reason,'The final checks failed.');
 assert.equal(v.detail,what,'whole line, nothing cut');assert.doesNotMatch(v.detail!,/\n|…$/);assert.equal(v.detail!.split(' · ').length,4);
 assert.ok(!v.secondary.includes('continue')&&v.primary!=='continue','no continue path');
 assert.match(v.repairPrompt,/^Repair the current draft\. The final checks failed\./);
 const {FailureCard}=await import('../src/zer0/gates/FailureCard');
 const css=await (await import('node:fs/promises')).readFile(new URL('../src/zer0/styles.css',import.meta.url),'utf8');
 assert.match(css,/\.zer0-failure-detail \{[^}]*overflow-wrap: anywhere/,'long paths wrap');
 void FailureCard;void renderToStaticMarkup;
});
test('ManagedConsent (ConversationWorkspace) is the light consent: no automatic-saving block, no checkbox, no GiB',async()=>{
 const {ManagedConsent}=await import('../src/zer0/chat/ConversationWorkspace');const {renderToStaticMarkup}=await import('react-dom/server');
 const html=renderToStaticMarkup(<ManagedConsent chat={stubChat().chat} state={consentState('/Users/me')}/>);
 assert.doesNotMatch(html,/[Aa]utomatic(ally)? sav|type="checkbox"|GiB|Use a folder I pick|Free-space floor/);
 assert.match(html,/Choose a folder for this chat/);
 assert.match(html,/Keeps at least 10 GB free · up to 256 folders\./);
});

test('WDE batch 3: error.why prefixes map to their sentences; repair text uses the public reason; final checks unchanged',async()=>{
 const {failureView}=await import('../src/zer0/gates/failureModel');const {GATES_COPY}=await import('../src/zer0/gates/gatesCopy');
 const t=(why:string)=>failureView({id:'t',status:'failed',active:false,error:{why,what:'Coding Agent task failed.'},candidateRecorded:true} as never,{canContinue:false})!;
 for(const [why,key,text] of [['BUILD_PROTOCOL','protocol_invalid','The model replied in a way ZER0 couldn\u2019t use.'],['BUILD_PROTOCOL_JSON','protocol_invalid','The model replied in a way ZER0 couldn\u2019t use.'],['BUILD_TIME_BUDGET','time_budget','The task reached its time limit.'],['BUILD_FILE_LIMIT','file_limit','The task tried to change more files than allowed.'],['BUILD_RUN_ARGV','run_failed','A command failed, so the task stopped.'],['BUILD_RUN_UNAVAILABLE','run_failed','A command failed, so the task stopped.'],['BUILD_RUN_REPEATED_REFUSAL','repeated_refusal','Test commands were refused several times, so the task stopped.'],['BUILD_FINAL_CHECKS_FAILED','final_checks','The final checks failed.'],['BUILD_INSTRUCTIONS_TOO_LARGE','instructions_too_large','Project instructions aren\u2019t working. Contact your Admin.'],['BUILD_INSTRUCTIONS_TOO_LARGE: 9000','instructions_too_large','Project instructions aren\u2019t working. Contact your Admin.']] as const){
  const v=t(why);assert.equal(v.reasonKey,key,why);assert.equal(v.reason,text,why);assert.ok(v.repairPrompt.includes(text));assert.doesNotMatch(v.repairPrompt,/BUILD_/);
 }
 assert.equal(GATES_COPY.permissionsReviewTitle,'How ZER0 applies changes');
 assert.equal(GATES_COPY.permissionsReviewBody,'ZER0 waits for you to review and apply changes, unless Approve for me is on. New folders in your usual location are created without asking. Approve for me never gives ZER0 more access or approves unsafe commands.');
});
