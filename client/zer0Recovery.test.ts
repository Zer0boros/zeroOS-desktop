import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ProductClient} from '../src/zer0/api/productClient';
import {NavigationController} from '../src/zer0/state/presentation';
import {OwnerReviewController} from '../src/zer0/state/ownerReviewController';
import type {ExecutionDetail,CheckDetail,RecoveryCheck} from '../src/zer0/api/productTypes';
const ws='ws_11111111-1111-4111-8111-111111111111',wt='wt_22222222-2222-4222-8222-222222222222',ce='ce_33333333-3333-4333-8333-333333333333',wu='wu_44444444-4444-4444-8444-444444444444',cj='cj_55555555-5555-4555-8555-555555555555',pr='pr_66666666-6666-4666-8666-666666666666';
const sha='a'.repeat(64),env=(data:unknown)=>new Response(JSON.stringify({ok:true,data})),tick=()=>new Promise(r=>setImmediate(r));
const detail=():ExecutionDetail=>({executionId:ce,threadId:wt,turnId:wu,threadRevision:1,requestText:'Historical source',phase:'settling',outcome:'interrupted_uncertain',publicationAcknowledged:false,previousExecutionId:null,selection:{provider:'fixture',model:'unqualified',runtime:'fixture',mode:'coding',maxTokens:10,temperature:0},budget:{generations:1,tools:0,checks:0,pendingAccess:0,dispatchDeadline:1},answer:null,pause:null,live:false,stopTarget:null,historyInert:false,workspaceIsolated:false,scopeBlocked:true,recovery:{callerSettled:false,workspaceAction:null,checkBlocked:false,requiresOwnerReview:true},pendingAccess:null});
const check=():CheckDetail=>({jobId:cj,executionId:ce,turnId:wu,callId:null,profileId:'fixed',checkKind:'tests',historicalState:'running',originalResult:null,effectiveResult:'UNKNOWN',progress:'unknown',recovery:null,checkBlocked:true,freshness:'unverified',runnable:false,output:null});
async function setup(handler?:(url:URL,init?:RequestInit)=>Promise<Response|null>){
 const d=detail(),c=check(),calls:{path:string;body:Record<string,unknown>|null}[]=[];let now=1000,actions=['settle_inert'],accepting=false;
 const product=new ProductClient(async(input,init)=>{const u=new URL(String(input)),body=init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:null;calls.push({path:u.pathname,body});const custom=await handler?.(u,init);if(custom)return custom;
 if(u.pathname==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));if(u.pathname==='/session')return new Response(null,{status:204});if(u.pathname==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture(accepting ? 'ready' : 'recovery', accepting)));
 if(u.pathname==='/coding/product/workspaces')return env({items:[{kind:'workspace',id:ws,label:'Fixture Project',registeredAt:1,rootBinding:sha,matchingCodingProjectIds:[],grantIds:[],grantCount:0,grantIdsTruncated:false,authorityState:'none',workState:'blocked'}],nextCursor:null});
 if(u.pathname==='/coding/product/threads')return env({items:[{id:wt,workspaceId:ws,revision:1,turnCount:1,lastTurnId:wu,lastExecutionId:ce}],nextCursor:null});
 if(u.pathname==='/coding/product/executions')return env({items:[{turnId:wu,executionId:ce,threadId:wt,turnState:'running',phase:d.phase,outcome:d.outcome,publicationAcknowledged:d.publicationAcknowledged,previousExecutionId:null,requestPreview:'Historical',requestPreviewTruncated:false}],nextCursor:null});
 if(u.pathname==='/coding/product/execution')return env(d);if(u.pathname==='/coding/product/checks')return env(u.searchParams.has('jobId')?c:{items:[c],nextCursor:null});
 if(u.pathname==='/permissions/coding')return env({workspaceId:ws,rootBinding:sha,peRevision:1,profiles:[],profileAvailability:'unavailable',grants:{items:[],nextCursor:null}});
 if(u.pathname==='/coding/product/recovery/check')return env({reviewId:pr,kind:body!.kind,targetId:body!.targetId,expiresAt:now+60000,actions,summary:{originalState:'interrupted_uncertain',effectiveState:'recovery_required',live:false,workspaceIsolated:false,checkBlocked:true},consequences:actions.map(a=>'Server consequence for '+a)});
 if(u.pathname==='/coding/product/recovery/confirm')return env({kind:'caller',targetId:ce,action:body!.action,duplicate:false,state:'applied',effectiveState:'settled_inert'});
 throw new Error('Unexpected '+u.pathname);
 });const nav=new NavigationController(product);await nav.connect();await nav.selectWorkspace(ws);await nav.selectThread(wt);await nav.selectExecution(ce);const owner=new OwnerReviewController(nav,product,undefined,()=>now,()=> 'stable-attempt');owner.attach();return {owner,nav,product,d,c,calls,posts:()=>calls.filter(c=>c.body),setActions:(a:string[])=>{actions=a;},advance:()=>{now+=60001;},ready:()=>{accepting=true;}};
}
const caller:RecoveryCheck={kind:'caller',targetId:ce,consent:true};
test('P12 check requires explicit consent even when coding lifecycle/model is unavailable; cancel has no confirm',async()=>{
 const f=await setup();assert.equal(f.posts().length,0);await f.nav.selectExecution(ce);await f.nav.connect();assert.equal(f.posts().length,0);await f.owner.reviewRecovery(caller);assert.deepEqual(f.posts().map(p=>p.body),[caller]);assert.equal(f.owner.getSnapshot().recovery.review?.ticket.reviewId,pr);f.owner.cancelRecovery();assert.equal(f.owner.getSnapshot().recovery.review,null);assert.equal(f.posts().length,1);f.owner.dispose();
});
test('only offered actions confirm, with exact body, stable identity and duplicate suppression',async()=>{
 const f=await setup();await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('decline_access');assert.equal(f.posts().length,1);await Promise.all([f.owner.confirmRecovery('settle_inert'),f.owner.confirmRecovery('settle_inert')]);assert.deepEqual(f.posts()[1].body,{reviewId:pr,action:'settle_inert',idempotencyId:'stable-attempt',consent:true});assert.equal(f.posts().length,2);assert.equal(f.owner.getSnapshot().recovery.phase,'confirmed');assert.equal(f.d.requestText,'Historical source');f.owner.dispose();
});
test('expired review and changed Project/session/source cannot confirm',async()=>{
 for(const change of ['expiry','project','session','source'] as const){const f=await setup();await f.owner.reviewRecovery(caller);if(change==='expiry')f.advance();if(change==='project')await f.nav.selectWorkspace(ws);if(change==='session')await f.nav.connect();if(change==='source'){f.d.threadRevision++;await f.nav.selectExecution(ce);}await f.owner.confirmRecovery('settle_inert');assert.equal(f.posts().length,1,change);f.owner.dispose();}
});
test('workspace uses turn ID and CHECK uses job ID; foreign targets never check',async()=>{
 for(const kind of ['workspace','check-job'] as const){const f=await setup();f.setActions(kind==='workspace'?['keep_workspace_isolated']:['isolate']);await f.owner.reviewRecovery({kind,targetId:ws,consent:true});assert.equal(f.posts().length,0);await f.owner.reviewRecovery({kind,targetId:kind==='workspace'?wu:cj,consent:true},kind==='check-job'?f.c:undefined);assert.equal(f.posts().length,1);assert.equal(f.owner.getSnapshot().recovery.review?.ticket.kind,kind);f.owner.dispose();}
});
test('late check completion after cancel or navigation cannot reopen a review',async()=>{
 for(const mode of ['cancel','navigate']){let release!:(r:Response)=>void;const f=await setup(async u=>u.pathname.endsWith('/recovery/check')?new Promise(r=>{release=r;}):null);const p=f.owner.reviewRecovery(caller);await tick();if(mode==='cancel')f.owner.cancelRecovery();else await f.nav.selectWorkspace(ws);release(env({reviewId:pr,...caller,expiresAt:61000,actions:['settle_inert'],summary:{originalState:'running',effectiveState:'recovery_required',live:false,workspaceIsolated:false,checkBlocked:false},consequences:['Settle only']}));await p;assert.equal(f.owner.getSnapshot().recovery.review,null);assert.equal(f.posts().length,1);f.owner.dispose();}
});
test('lost confirm reply stays uncertain; GETs do not retry; explicit same action keeps original body',async()=>{
 let lost=true;const f=await setup(async u=>{if(u.pathname.endsWith('/recovery/confirm')&&lost){lost=false;throw new TypeError('lost');}return null;});await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('settle_inert');assert.equal(f.owner.getSnapshot().recovery.phase,'uncertain');await f.owner.refreshRecovery();assert.equal(f.posts().length,2);await f.owner.reviewRecoverySameAction();assert.equal(f.posts().length,2);await f.owner.confirmRecovery('settle_inert');assert.deepEqual(f.posts()[1].body,f.posts()[2].body);f.owner.dispose();
});
test('unverifiable retired ACCESS review displays conditional restart guidance and no confirmation',async()=>{
 const f=await setup(async u=>u.pathname.endsWith('/recovery/check')?new Response(JSON.stringify({ok:false,code:'SOURCE_UNAVAILABLE'}),{status:409}):null);await f.owner.reviewRecovery(caller);assert.equal(f.owner.getSnapshot().recovery.review,null);assert.match(f.owner.getSnapshot().recovery.message!,/could not be verified/);assert.equal(f.posts().length,1);f.owner.dispose();
});

import {RecoveryNotice,RecoveryStatus} from '../src/zer0/recovery/RecoveryNotice';
import {RecoveryReview} from '../src/zer0/recovery/RecoveryReview';
test('recovery presentation shows server states and only offered confirmation choices, with no POST on render',async()=>{
 const f=await setup();f.setActions(['decline_access']);const before=renderToStaticMarkup(React.createElement(RecoveryNotice,{controller:f.owner,navigation:f.nav.getSnapshot()}));assert.match(before,/historical|Historical/);assert.match(before,/Review caller recovery/);assert.equal(f.posts().length,0);await f.owner.reviewRecovery(caller);const html=renderToStaticMarkup(React.createElement(RecoveryReview,{controller:f.owner,state:f.owner.getSnapshot().recovery}));assert.match(html,/Server consequence for decline_access/);assert.match(html,/Original historical state/);assert.match(html,/Effective recovery state/);assert.match(html,/decline_access/);assert.doesNotMatch(html,/settle_inert|complete_access|Accept/);assert.match(html,/disabled=""/);assert.equal(f.posts().length,1);f.owner.dispose();
});
test('S2 guidance is conditional; live:false or terminal shape offers no confirmation without server ticket',async()=>{
 const f=await setup();f.d.pendingAccess={requestId:'ca_stored',executionId:ce,relativePath:'src/x',operation:'edit',extent:'file',profileId:null,reason:'<stored>',sourcePeRevision:1,state:'pending',acknowledged:false,peRevision:1,decision:null,acknowledgementPending:false,completionPending:false,decisionPreview:null};await f.nav.selectExecution(ce);const html=renderToStaticMarkup(React.createElement(RecoveryNotice,{controller:f.owner,navigation:f.nav.getSnapshot()}));assert.match(html,/may still belong/);assert.match(html,/Restart zeroOS\/ZER0/);assert.doesNotMatch(html,/producer is alive|Confirm|Decline now/);assert.equal(f.posts().length,0);f.owner.dispose();
});
test('CHECK notice keeps original outcome, effective state, blocking and limitations separate',async()=>{
 const f=await setup();f.c.recovery={phase:'pending',outcome:'UNKNOWN',cleanup:'pending'};const html=renderToStaticMarkup(React.createElement(RecoveryNotice,{controller:f.owner,navigation:f.nav.getSnapshot(),check:f.c}));assert.match(html,/running/);assert.match(html,/UNKNOWN/);assert.match(html,/pending/);assert.match(html,/Review CHECK recovery/);assert.doesNotMatch(html,/passed tests|Confirmed|Repaired/);f.owner.dispose();
});

test('decline then settlement require separate checks and confirmations, without normal ACCESS or Continue',async()=>{
 let stage=0;const f=await setup(async(u,init)=>{if(!u.pathname.endsWith('/recovery/confirm'))return null;const b=JSON.parse(String(init?.body)) as {action:string};stage++;f.d.recovery.callerSettled=stage===2;f.d.historyInert=stage===2;return env({kind:'caller',targetId:ce,action:b.action,duplicate:false,state:'applied',effectiveState:stage===1?'access_declined':'settled_inert'});});f.setActions(['decline_access']);const original=JSON.stringify(f.d);await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('decline_access');assert.equal(f.posts().length,2);assert.equal(f.owner.getSnapshot().recovery.review,null);f.setActions(['settle_inert']);await f.owner.reviewRecovery(caller);assert.equal(f.posts().length,3);await f.owner.confirmRecovery('settle_inert');assert.equal(f.posts().length,4);assert.equal(f.d.requestText,(JSON.parse(original) as ExecutionDetail).requestText);assert.ok(f.posts().every(p=>p.path.includes('/recovery/')));f.owner.dispose();
});
test('durable ACCESS completion offers only complete_access and never a fresh accept or grant',async()=>{
 const f=await setup(async(u,init)=>u.pathname.endsWith('/recovery/confirm')?env({kind:'caller',targetId:ce,action:(JSON.parse(String(init?.body)) as {action:string}).action,duplicate:false,state:'applied',effectiveState:'access_accepted'}):null);f.setActions(['complete_access']);await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('accept');assert.equal(f.posts().length,1);await f.owner.confirmRecovery('complete_access');assert.equal(f.posts().length,2);assert.ok(f.posts().every(p=>p.path.includes('/recovery/')));f.owner.dispose();
});
test('workspace isolation and CHECK pending receipts are displayed without rewriting original sources',async()=>{
 for(const kind of ['workspace','check-job'] as const){const action=kind==='workspace'?'keep_workspace_isolated':'isolate',targetId=kind==='workspace'?wu:cj;const f=await setup(async u=>u.pathname.endsWith('/recovery/confirm')?env({kind,targetId,action,duplicate:false,state:kind==='workspace'?'applied':'pending',effectiveState:kind==='workspace'?'keep_workspace_isolated':'recovery_pending'}):null);f.setActions([action]);const before=JSON.stringify([f.d,f.c]);await f.owner.reviewRecovery({kind,targetId,consent:true},kind==='check-job'?f.c:undefined);await f.owner.confirmRecovery(action);assert.equal(f.owner.getSnapshot().recovery.receipt?.effectiveState,kind==='workspace'?'keep_workspace_isolated':'recovery_pending');assert.equal(f.owner.getSnapshot().recovery.phase,kind==='workspace'?'confirmed':'uncertain');assert.equal(JSON.stringify([f.d,f.c]),before);assert.equal(f.posts().length,2);f.owner.dispose();}
});
test('CHECK selection changes and changed CHECK source invalidate confirmation',async()=>{
 for(const mode of ['selection','source']){const f=await setup();f.setActions(['resolve']);await f.owner.reviewRecovery({kind:'check-job',targetId:cj,consent:true},f.c);if(mode==='selection')f.owner.setRecoveryTarget(null);else f.c.recovery={phase:'pending',outcome:'UNKNOWN',cleanup:'pending'};await f.owner.confirmRecovery('resolve');assert.equal(f.posts().length,1,mode);f.owner.dispose();}
});
test('empty or invalid action reviews have no usable confirmation',async()=>{
 for(const actions of [[],['accept'],['resolve']]){const f=await setup();f.setActions(actions);await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery(actions[0]??'settle_inert');assert.equal(f.posts().length,1);if(actions.length)assert.equal(f.owner.getSnapshot().recovery.review,null);else {const html=renderToStaticMarkup(React.createElement(RecoveryReview,{controller:f.owner,state:f.owner.getSnapshot().recovery}));assert.match(html,/No action was offered/);assert.doesNotMatch(html,/Confirm selected/);}f.owner.dispose();}
});
test('lost confirmation plus new review cancellation retains unconfirmed admission gate',async()=>{
 const f=await setup(async u=>{if(u.pathname.endsWith('/recovery/confirm'))throw new TypeError('lost');return null;});await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('settle_inert');await f.owner.reviewRecovery(caller);f.owner.cancelRecovery();assert.match(f.owner.actionReason()!,/not confirmed/);assert.equal(f.posts().length,3);f.owner.dispose();
});
test('expired uncertain action needs explicit fresh check and retains same action idempotency',async()=>{
 let fail=true;const f=await setup(async u=>{if(u.pathname.endsWith('/recovery/confirm')&&fail){fail=false;throw new TypeError('lost');}return null;});await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('settle_inert');f.advance();await f.owner.reviewRecoverySameAction();assert.equal(f.owner.getSnapshot().recovery.review,null);assert.equal(f.posts().length,2);await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('settle_inert');assert.equal(f.posts().length,4);assert.equal(f.posts()[1].body!.idempotencyId,f.posts()[3].body!.idempotencyId);f.owner.dispose();
});
test('same-action preparation read failure is contained as uncertainty, not an unhandled rejection',async()=>{
 let fail=false,lost=true;const f=await setup(async u=>{if(u.pathname.endsWith('/recovery/confirm')&&lost){lost=false;throw new TypeError('lost');}if(u.pathname.endsWith('/execution')&&fail)throw new TypeError('read failed');return null;});await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('settle_inert');fail=true;await assert.doesNotReject(f.owner.reviewRecoverySameAction());assert.equal(f.owner.getSnapshot().recovery.phase,'uncertain');assert.equal(f.posts().length,2);f.owner.dispose();
});
test('late confirm after Project change preserves selection and labels original incident',async()=>{
 let release!:(v:Response)=>void;const f=await setup(async u=>u.pathname.endsWith('/recovery/confirm')?new Promise(r=>{release=r;}):null);await f.owner.reviewRecovery(caller);const p=f.owner.confirmRecovery('settle_inert');await tick();await f.nav.selectWorkspace(ws);release(env({kind:'caller',targetId:ce,action:'settle_inert',duplicate:false,state:'applied',effectiveState:'settled_inert'}));await p;assert.equal(f.nav.getSnapshot().selection.executionId,null);assert.match(f.owner.getSnapshot().recovery.message!,/Earlier Project\/task/);assert.equal(f.posts().length,2);f.owner.dispose();
});
test('source revalidation after check prevents showing stale ticket, while no check repeats',async()=>{
 const f=await setup(async u=>{if(u.pathname.endsWith('/recovery/check'))f.d.threadRevision++;return null;});await f.owner.reviewRecovery(caller);assert.equal(f.owner.getSnapshot().recovery.review,null);assert.equal(f.posts().length,1);f.owner.dispose();
});

test('subscribers see the completed check as confirmable without a later poll',async()=>{
 const f=await setup();let reason:string|null='not observed';f.owner.subscribe(()=>{if(f.owner.getSnapshot().recovery.review)reason=f.owner.recoveryConfirmReason('settle_inert');});await f.owner.reviewRecovery(caller);assert.equal(reason,null);f.owner.dispose();
});
test('uncertain recovery cannot be replaced by an unrelated incident action',async()=>{
 const f=await setup(async u=>{if(u.pathname.endsWith('/recovery/confirm'))throw new TypeError('lost');return null;});await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('settle_inert');f.setActions(['keep_workspace_isolated']);await f.owner.reviewRecovery({kind:'workspace',targetId:wu,consent:true});assert.equal(f.posts().length,2);assert.match(f.owner.getSnapshot().recovery.message!,/original incident/);f.owner.dispose();
});
test('legacy Project turn can be reviewed without a caller execution',async()=>{
 const f=await setup(async u=>u.pathname.endsWith('/executions')?env({items:[{turnId:wu,executionId:null,threadId:wt,turnState:'interrupted',phase:null,outcome:null,publicationAcknowledged:false,previousExecutionId:null,requestPreview:'Legacy',requestPreviewTruncated:false}],nextCursor:null}):null);await f.nav.selectThread(wt);f.setActions(['keep_workspace_isolated']);const html=renderToStaticMarkup(React.createElement(RecoveryNotice,{controller:f.owner,navigation:f.nav.getSnapshot()}));assert.match(html,/Historical Project turns/);await f.owner.reviewRecovery({kind:'workspace',targetId:wu,consent:true});assert.equal(f.posts().length,1);assert.equal(f.owner.getSnapshot().recovery.review?.ticket.targetId,wu);f.owner.dispose();
});
test('cancel while same-action source reread is pending prevents reopening',async()=>{
 let hold=false,release!:(r:Response)=>void;const f=await setup(async u=>{if(u.pathname.endsWith('/recovery/confirm'))throw new TypeError('lost');if(hold&&u.pathname.endsWith('/execution'))return new Promise(r=>{release=r;});return null;});await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('settle_inert');hold=true;const p=f.owner.reviewRecoverySameAction();await tick();f.owner.cancelRecovery();hold=false;release(env(f.d));await p;assert.equal(f.owner.getSnapshot().recovery.review,null);assert.equal(f.posts().length,2);f.owner.dispose();
});
test('missing consent cannot issue the consequential inspection POST',async()=>{
 const f=await setup();await f.owner.reviewRecovery({...caller,consent:false} as unknown as RecoveryCheck);assert.equal(f.posts().length,0);f.owner.dispose();
});
test('server stale refusal makes fresh review explicit, while pending receipt remains pending',async()=>{
 const f=await setup(async u=>u.pathname.endsWith('/recovery/confirm')?new Response(JSON.stringify({ok:false,code:'STALE_VIEW'}),{status:409}):null);await f.owner.reviewRecovery(caller);await f.owner.confirmRecovery('settle_inert');assert.equal(f.owner.getSnapshot().recovery.phase,'unavailable');assert.equal(f.owner.getSnapshot().recovery.review,null);assert.equal(f.posts().length,2);f.owner.dispose();
});

test('an eligible server review replaces unavailable guidance; completed ACCESS awaits separate caller settlement',async()=>{
 const f=await setup();f.d.pendingAccess={requestId:'ca_stored',executionId:ce,relativePath:'x',operation:'read',extent:'file',profileId:null,reason:'stored',sourcePeRevision:1,state:'pending',acknowledged:false,peRevision:1,decision:null,acknowledgementPending:false,completionPending:false,decisionPreview:null};await f.nav.selectExecution(ce);f.setActions(['decline_access']);await f.owner.reviewRecovery(caller);const html=renderToStaticMarkup(React.createElement(RecoveryNotice,{controller:f.owner,navigation:f.nav.getSnapshot()}));assert.doesNotMatch(html,/Recovery unavailable in this session/);f.owner.cancelRecovery();Object.assign(f.d.pendingAccess as object,{state:'declined',decision:'decline',acknowledged:true});await f.nav.selectExecution(ce);const after=renderToStaticMarkup(React.createElement(RecoveryNotice,{controller:f.owner,navigation:f.nav.getSnapshot()}));assert.doesNotMatch(after,/Recovery unavailable in this session/);assert.match(after,/Review caller recovery/);f.owner.dispose();
});
test('outcome status labels CHECK canonical reread without converting UNKNOWN to success',async()=>{
 const f=await setup(async u=>u.pathname.endsWith('/recovery/confirm')?env({kind:'check-job',targetId:cj,action:'isolate',duplicate:false,state:'applied',effectiveState:'check_isolated'}):null);f.setActions(['isolate']);await f.owner.reviewRecovery({kind:'check-job',targetId:cj,consent:true},f.c);await f.owner.confirmRecovery('isolate');const html=renderToStaticMarkup(React.createElement(RecoveryStatus,{controller:f.owner,state:f.owner.getSnapshot().recovery}));assert.match(html,/check_isolated/);assert.match(html,/UNKNOWN/);assert.match(html,/Canonical reread/);assert.doesNotMatch(html,/missing reply/);f.owner.dispose();
});

import {AccessRequestCard} from '../src/zer0/permissions/AccessDecisionReview';
test('interrupted ACCESS directs Owner to the recovery lane without stale unavailable-controls copy',async()=>{
 const f=await setup();f.d.pendingAccess={requestId:'ca_stored',executionId:ce,relativePath:'x',operation:'read',extent:'file',profileId:null,reason:'stored',sourcePeRevision:1,state:'pending',acknowledged:false,peRevision:1,decision:null,acknowledgementPending:false,completionPending:false,decisionPreview:null};await f.nav.selectExecution(ce);const html=renderToStaticMarkup(React.createElement(AccessRequestCard,{controller:f.owner,navigation:f.nav.getSnapshot(),recoveryNotice:true}));assert.match(html,/separate recovery review/);assert.doesNotMatch(html,/Review Accept|Review Decline|Recovery controls are unavailable/);assert.equal(f.posts().length,0);f.owner.dispose();
});
