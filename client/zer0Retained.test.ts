import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductClient } from '../src/zer0/api/productClient';
import { retainedLineCounts } from '../src/zer0/surfaces/RetainedComparisonViewer';
import { EvidenceViewer } from '../src/zer0/surfaces/EvidenceViewer';
import { CheckReceiptViewer } from '../src/zer0/surfaces/CheckReceiptViewer';
import type { EvidenceDetail, CheckDetail } from '../src/zer0/api/productTypes';
const ce = 'ce_33333333-3333-4333-8333-333333333333', ev = 'ev_44444444-4444-4444-8444-444444444444';
const page = (items: unknown[], nextCursor: string | null = null) => new Response(JSON.stringify({ ok: true, data: { items, nextCursor } }));

test('P7/P8/P9 use only exact scoped GET list/detail keys and opaque cursors', async () => {
  const calls: {url: URL; init?: RequestInit}[] = [];
  const client = new ProductClient(async (input, init) => { calls.push({ url: new URL(String(input)), init }); return page([]); });
  await client.evidence(ce, 'opaque.+/cursor'); await client.evidenceDetail(ce, ev);
  await client.writes(ce); await client.writeDetail(ce, 'ww_id'); await client.checks(ce); await client.checkDetail(ce, 'cj_id');
  assert.deepEqual(calls.map(c => c.url.pathname), ['evidence','evidence','writes','writes','checks','checks'].map(p => '/coding/product/'+p));
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { executionId: ce, limit: '25', cursor: 'opaque.+/cursor' });
  assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), { executionId: ce, evidenceId: ev });
  assert.deepEqual(Object.fromEntries(calls[3].url.searchParams), { executionId: ce, writeId: 'ww_id', content: 'pair' });
  assert.deepEqual(Object.fromEntries(calls[5].url.searchParams), { executionId: ce, jobId: 'cj_id' });
  assert.ok(calls.every(c => c.init?.method === 'GET' && c.init?.body === undefined && c.init.credentials === 'include'));
});

test('retained line counts preserve insert/delete/reorder/newline semantics and refuse incomplete or invalid pairs', () => {
  const pair = { kind: 'before-after' as const, beforeText: 'one\ntwo\nthree\n', afterText: 'one\nchanged\nthree\nextra\n', beforeAbsent: false, complete: true, unavailableReason: null };
  assert.deepEqual(retainedLineCounts(pair), { added: 2, removed: 1 });
  assert.deepEqual(retainedLineCounts({...pair, beforeText:'a\nb\n', afterText:'b\na\n'}), {added:1, removed:1});
  assert.deepEqual(retainedLineCounts({...pair, beforeText:'', afterText:'new\n', beforeAbsent:true}), {added:1, removed:0});
  assert.deepEqual(retainedLineCounts({...pair, beforeText:'same\n', afterText:'same'}), {added:1, removed:1});
  for (const override of [{complete:false}, {beforeText:null}, {afterText:null}, {afterText:'\ud800'}, {afterText:'é'.repeat(16385)}, {unavailableReason:'missing' as const}]) assert.equal(retainedLineCounts({...pair,...override}), null);
});

export const evidence = (): EvidenceDetail => ({ id:ev, turnId:'wu_55555555-5555-4555-8555-555555555555', relativePath:'src/<literal>.ts', sourceSha256:'a'.repeat(64), sourceBytes:100, extractionKind:'html', extractionSha256:'b'.repeat(64), coverage:{kind:'text-lines',start:0,end:8,total:100,complete:false}, limitations:['Only retained first page'], createdAt:1, contentSha256:'c'.repeat(64), content:{kind:'text',text:'<script>alert(1)</script>',entries:null} });
test('Evidence preserves source, partial coverage and extraction; all retained markup is escaped', () => {
  const html = renderToStaticMarkup(React.createElement(EvidenceViewer, { value:evidence() }));
  assert.match(html, /Partial coverage/); assert.match(html, /text-lines/); assert.match(html, /Only retained first page/); assert.match(html, /html/); assert.match(html, new RegExp('a'.repeat(64))); assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<script|<iframe|contenteditable/);
});
export const check = (): CheckDetail => ({ jobId:'cj_66666666-6666-4666-8666-666666666666',executionId:ce,turnId:evidence().turnId,callId:null,profileId:'fixed-profile',checkKind:'tests',historicalState:'unknown',originalResult:'PASS',effectiveResult:'UNKNOWN',progress:'unknown',recovery:{phase:'pending',outcome:'UNKNOWN',cleanup:'unknown'},checkBlocked:true,freshness:'unverified',runnable:false,output:null });
test('CHECK original PASS never conceals effective UNKNOWN, block, recovery or historical freshness', () => {
  const html=renderToStaticMarkup(React.createElement(CheckReceiptViewer,{value:check()}));
  assert.match(html,/Original result[^<]*|Original result/); assert.match(html,/PASS/); assert.match(html,/UNKNOWN/); assert.match(html,/CHECK blocked/); assert.match(html,/pending/); assert.match(html,/unverified/); assert.match(html,/current files have not been checked/); assert.match(html,/Output unavailable/); assert.doesNotMatch(html,/passed test cases|Run again|Apply|iframe/);
});

import { NavigationController } from '../src/zer0/state/presentation';
import { RetainedController } from '../src/zer0/state/retainedController';
import { CallerClient } from '../src/zer0/api/connection';
import { TaskController } from '../src/zer0/state/taskController';
import type { ExecutionDetail } from '../src/zer0/api/productTypes';
const ws='ws_11111111-1111-4111-8111-111111111111', wt='wt_22222222-2222-4222-8222-222222222222', other='ce_77777777-7777-4777-8777-777777777777';
const selection={provider:'fixture',model:'scripted',runtime:'fixture',mode:'coding' as const,maxTokens:1024,temperature:0};
const canonical=(id=ce): ExecutionDetail=>({executionId:id,threadId:wt,turnId:evidence().turnId,threadRevision:1,requestText:'Fixture request',phase:'terminal',outcome:'completed',publicationAcknowledged:true,previousExecutionId:null,selection,budget:{generations:1,tools:0,checks:0,pendingAccess:0,dispatchDeadline:1},answer:'Public FINAL',pause:null,live:false,stopTarget:null,historyInert:true,workspaceIsolated:false,scopeBlocked:false,recovery:{callerSettled:true,workspaceAction:null,checkBlocked:false,requiresOwnerReview:false},pendingAccess:null});
async function fixture(handler?: (url: URL, init?: RequestInit)=>Promise<Response | null>) {
  const calls:{url:URL;init?:RequestInit}[]=[], posts:Record<string,unknown>[]=[]; let loss=false, offline=false;
  const requestFetch:typeof fetch=async(input,init)=>{
    const u=new URL(String(input));calls.push({url:u,init});
    const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));
    const response=await handler?.(u,init);if(response)return response;
    if(u.pathname==='/health'){if(offline)throw new TypeError('offline');return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));}
    if(u.pathname==='/session')return new Response(null,{status:204});
    if(u.pathname==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));
    if(u.pathname==='/coding/product/workspaces')return page([{kind:'workspace',id:ws,label:'Fixture',registeredAt:1,rootBinding:'a'.repeat(64),matchingCodingProjectIds:[],grantIds:['wg_fixture'],grantCount:1,grantIdsTruncated:false,authorityState:'active',workState:'available'}]);
    if(u.pathname==='/coding/product/threads')return page([{id:wt,workspaceId:ws,revision:1,turnCount:1,lastTurnId:evidence().turnId,lastExecutionId:ce}]);
    if(u.pathname==='/coding/product/executions')return page([ce,other].map(id=>({turnId:evidence().turnId,executionId:id,threadId:wt,turnState:'completed',phase:'terminal',outcome:'completed',publicationAcknowledged:true,previousExecutionId:null,requestPreview:'Fixture',requestPreviewTruncated:false})));
    if(u.pathname==='/coding/product/execution')return envelope(canonical(u.searchParams.get('executionId')!));
    if(u.pathname==='/coding/product/evidence')return u.searchParams.has('evidenceId')?envelope(evidence()):page([evidence()]);
    if(u.pathname==='/coding/product/writes')return page([]);
    if(u.pathname==='/coding/product/checks')return u.searchParams.has('jobId')?envelope(check()):page([check()]);
    if(u.pathname==='/coding/caller/submit'){posts.push(JSON.parse(String(init?.body)) as Record<string,unknown>);if(loss){loss=false;throw new TypeError('lost reply');}return envelope({executionId:ce});}
    throw new Error('Unsupported fixture route '+u.pathname);
  };
  const product=new ProductClient(requestFetch), nav=new NavigationController(product), records=new RetainedController(nav,product);
  await nav.connect();await nav.selectWorkspace(ws);await nav.selectThread(wt);await nav.selectExecution(ce);records.attach();await new Promise(resolve=>setImmediate(resolve));
  const task=new TaskController(nav,product,new CallerClient(requestFetch),{read:async()=>({eligible:true,reason:'fixture',selection,model:'scripted'})},()=>wt,()=> 'stable-evidence-send');
  task.setEvidenceSource(records.evidenceSelection);await task.refreshReadiness();
  return {nav,records,task,calls,posts,loseReply:()=>{loss=true;},goOffline:()=>{offline=true;}};
}
test('only returned scoped evidence is selectable; chips remove and closed P5 retries freeze original IDs',async()=>{
  const f=await fixture();assert.equal(f.records.selectEvidence('ev_foreign'),false);assert.equal(f.records.selectEvidence(ev),true);assert.deepEqual(f.records.evidenceSelection().ids,[ev]);
  f.records.removeEvidence(ev);assert.deepEqual(f.records.evidenceSelection().ids,[]);f.records.selectEvidence(ev);
  f.nav.setDraft('Explicit follow-up');f.loseReply();await f.task.send();assert.equal(f.task.getSnapshot().phase,'uncertain');
  f.records.removeEvidence(ev);await f.task.retrySameAction();assert.equal(f.posts.length,2);assert.deepEqual(f.posts[0],f.posts[1]);assert.deepEqual(f.posts[0].priorEvidenceIds,[ev]);assert.deepEqual(Object.keys(f.posts[0]).sort(),['threadId','expectedRevision','idempotencyId','requestText','selection','grantIds','priorEvidenceIds','previousExecutionId'].sort());f.records.dispose();f.task.dispose();
});
test('late detail responses cannot enter another selected task; switching discards details/chips and preserves draft',async()=>{
  let reply:(v:Response)=>void=()=>{};let signal:AbortSignal | null | undefined;
  const f=await fixture(async(u,init)=>u.pathname==='/coding/product/evidence'&&u.searchParams.has('evidenceId')?(signal=init?.signal,new Promise<Response>(resolve=>{reply=resolve;})):null);
  f.records.selectEvidence(ev);f.nav.setDraft('Keep draft');const reading=f.records.open('evidence',ev);await new Promise(resolve=>setImmediate(resolve));await f.nav.selectExecution(other);
  reply(new Response(JSON.stringify({ok:true,data:evidence()})));await reading;
  assert.equal(signal?.aborted,true);assert.equal(f.records.getSnapshot().detail,null);assert.deepEqual(f.records.getSnapshot().selectedEvidence,[]);assert.equal(f.nav.getSnapshot().draft,'Keep draft');assert.equal(f.posts.length,0);f.records.dispose();
});
test('GET failure retains stale verified evidence and denies new selection until explicit refresh',async()=>{
  let fail=false;
  const f=await fixture(async u=>fail&&u.pathname==='/coding/product/evidence'?new Response(JSON.stringify({ok:false,code:'SOURCE_UNAVAILABLE'}),{status:503}):null);
  f.records.selectEvidence(ev);fail=true;await f.records.load('evidence');assert.equal(f.records.getSnapshot().evidence.stale,true);assert.equal(f.records.getSnapshot().evidence.items.length,1);assert.ok(f.records.evidenceSelection().reason);assert.equal(f.records.selectEvidence(ev),false);
  f.nav.setDraft('Follow-up');await f.task.send();assert.equal(f.posts.length,0);fail=false;await f.records.load('evidence');assert.equal(f.records.evidenceSelection().reason,null);assert.deepEqual(f.records.evidenceSelection().ids,[ev]);f.records.dispose();
});
test('ambiguous omitted rows, incomplete provenance and repeated IDs never become selectable evidence',async()=>{
  const f=await fixture(async u=>u.pathname==='/coding/product/evidence'?page([]):null);assert.equal(f.records.selectEvidence(ev),false);assert.equal(f.records.getSnapshot().evidence.loaded,true);assert.equal(f.posts.length,0);f.records.dispose();
  const bad=await fixture(async u=>u.pathname==='/coding/product/evidence'?page([{...evidence(),sourceSha256:null}]):null);assert.equal(bad.records.selectEvidence(ev),false);assert.equal(bad.records.getSnapshot().evidence.error?.code,'SOURCE_UNAVAILABLE');bad.records.dispose();
  const duplicate=await fixture(async u=>u.pathname==='/coding/product/evidence'?page([evidence(),evidence()]):null);assert.equal(duplicate.records.selectEvidence(ev),false);duplicate.records.dispose();
});

import { Composer } from '../src/zer0/composer/Composer';
import { RetainedPreview } from '../src/zer0/surfaces/RetainedPreview';
import { RetainedComparisonViewer } from '../src/zer0/surfaces/RetainedComparisonViewer';
import { RecordCards, RecordList } from '../src/zer0/surfaces/RecordCards';
import { ContextRail } from '../src/zer0/context/ContextRail';
import type { WriteDetail } from '../src/zer0/api/productTypes';
const write=():WriteDetail=>({id:'ww_88888888-8888-4888-8888-888888888888',turnId:evidence().turnId,callId:'call-fixture',operation:'edit',relativePath:'src/file.ts',historicalState:'unknown',result:'UNKNOWN',helperSettled:false,notStarted:false,beforeSha256:'a'.repeat(64),proposedAfterSha256:'b'.repeat(64),observedAfterSha256:null,recoveryDisposition:'keep_workspace_isolated',comparisonAvailable:true,comparison:{kind:'before-after',beforeText:'old\n',afterText:'new\n',beforeAbsent:false,complete:true,unavailableReason:null}});
const drain=()=>new Promise(resolve=>setImmediate(resolve));
const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));

test('opaque evidence pagination enforces 64 distinct selected IDs; a 65th is excluded from P5',async()=>{
  const rows=Array.from({length:65},(_,i)=>({...evidence(),id:`ev_${(i+1).toString(16).padStart(8,'0')}-4444-4444-8444-444444444444`}));
  const f=await fixture(async u=>{if(u.pathname!=='/coding/product/evidence')return null;const cursor=u.searchParams.get('cursor');const start=cursor==='opaque-second'?25:cursor==='opaque-third'?50:0;return page(rows.slice(start,start+25),start===0?'opaque-second':start===25?'opaque-third':null);});
  await f.records.load('evidence',true);await f.records.load('evidence',true);assert.equal(f.records.getSnapshot().evidence.items.length,65);
  for(const row of rows.slice(0,64))assert.equal(f.records.selectEvidence(row.id),true);
  assert.equal(f.records.selectEvidence(rows[64].id),false);assert.equal(f.records.canSelectEvidence(rows[64].id),false);
  f.nav.setDraft('Follow-up with selected evidence');await f.task.send();assert.deepEqual(f.posts[0].priorEvidenceIds,rows.slice(0,64).map(r=>r.id));assert.equal(f.calls.filter(c=>c.url.searchParams.get('cursor')==='opaque-second').length,1);f.records.dispose();f.task.dispose();
});
test('stale opaque cursor restarts only the GET chain and revokes removed chips',async()=>{
  let changed=false;
  const f=await fixture(async u=>{if(u.pathname!=='/coding/product/evidence')return null;if(u.searchParams.has('cursor')){changed=true;return new Response(JSON.stringify({ok:false,code:'STALE_VIEW'}),{status:409});}return page(changed?[]:[evidence()],changed?null:'opaque-old');});
  f.records.selectEvidence(ev);await f.records.load('evidence',true);assert.deepEqual(f.records.getSnapshot().evidence.items,[]);assert.deepEqual(f.records.getSnapshot().selectedEvidence,[]);assert.equal(f.posts.length,0);assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/product/evidence'&&!c.url.searchParams.has('cursor')).length,2);f.records.dispose();
});
test('first GET failure parks until explicit retry; draft edits and tab changes never retry or POST',async()=>{
  let failed=true;
  const f=await fixture(async u=>u.pathname==='/coding/product/evidence'&&failed?new Response(JSON.stringify({ok:false,code:'SOURCE_UNAVAILABLE'}),{status:503}):null);
  const before=f.calls.filter(c=>c.url.pathname==='/coding/product/evidence').length;for(let i=0;i<6;i++){f.nav.setDraft('Edit '+i);f.records.show('evidence');}await drain();assert.equal(f.calls.filter(c=>c.url.pathname==='/coding/product/evidence').length,before);assert.equal(f.posts.length,0);
  failed=false;await f.records.load('evidence');assert.equal(f.records.getSnapshot().evidence.stale,false);f.records.dispose();
});
test('offline cached history cannot select or Send chips and reconnect issues no POST',async()=>{
  const f=await fixture();f.records.selectEvidence(ev);f.nav.setDraft('Keep me');f.goOffline();await f.nav.connect();assert.equal(f.records.getSnapshot().evidence.stale,true);assert.ok(f.records.evidenceSelection().reason);assert.equal(f.records.selectEvidence(ev),false);await f.task.send();assert.equal(f.posts.length,0);assert.equal(f.nav.getSnapshot().draft,'Keep me');f.records.dispose();
});
test('CHECK draft preparation preserves existing text and requires a separate explicit Send',async()=>{
  const f=await fixture();f.nav.setDraft('Existing draft');const revision=f.task.getSnapshot().focusRevision;f.task.prepareCheckRequest();assert.match(f.nav.getSnapshot().draft,/^Existing draft\n\nRequest a new CHECK/);assert.ok(f.task.getSnapshot().focusRevision>revision);assert.equal(f.posts.length,0);f.records.dispose();
});
test('directory evidence and retained Preview remain text-only, bounded and escaped',()=>{
  const value={...evidence(),coverage:{kind:'directory-page' as const,start:0,end:1,total:9,complete:false},content:{kind:'directory' as const,text:null,entries:[{name:'<img onerror=evil>',kind:'file'}]}};
  const html=renderToStaticMarkup(React.createElement(RetainedPreview,{detail:{kind:'evidence',id:ev,value,loading:false,stale:false,error:null},onClose(){},onRetry(){}}));
  assert.match(html,/Close Preview/);assert.match(html,/Read-only retained source/);assert.match(html,/directory-page/);assert.match(html,/&lt;img onerror=evil&gt;/);assert.doesNotMatch(html,/<img|<iframe|<script|contenteditable|href=|localhost|Terminal/);
});
for(const outcome of ['PASS','FAIL','CANCELLED','UNKNOWN','NOT_STARTED','UNAVAILABLE'] as const)test(`historical CHECK ${outcome} is distinct from current verification and preserves bounded output`,()=>{
  const stream={text:'<script>fake PASS</script>',bytes:10000,retainedBytes:100,omittedBytes:9900,sha256:'a'.repeat(64),redacted:true};
  const value={...check(),effectiveResult:outcome,originalResult:'UNKNOWN' as const,output:{exitCode:null,exitSignal:null,startedAt:1,finishedAt:2,durationMs:1,reasonCode:'retained_result',stdout:stream,stderr:{...stream,text:''},limitations:['Historical only']}};
  const html=renderToStaticMarkup(React.createElement(CheckReceiptViewer,{value}));assert.match(html,new RegExp(outcome));assert.match(html,/unverified/);assert.match(html,/current files have not been checked/);assert.match(html,/truncated/);assert.match(html,/redacted/);assert.match(html,/1 ms/);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script|Run again|passed test cases/);
});
for(const reason of ['missing','too_large','invalid_text'] as const)test(`unavailable WRITE pair ${reason} displays historical outcome without fake counts`,()=>{
  const value={...write(),comparisonAvailable:false,comparison:{...write().comparison,complete:false,unavailableReason:reason,beforeText:null,afterText:null}};
  const html=renderToStaticMarkup(React.createElement(RetainedComparisonViewer,{value}));assert.match(html,/Original state/);assert.match(html,/UNKNOWN/);assert.match(html,/Helper settled/);assert.match(html,/keep_workspace_isolated/);assert.match(html,new RegExp(reason));assert.doesNotMatch(html,/Retained line comparison|<pre|Apply|Merge|Git Sync/);
});
test('P8 pair and P9 detail read actual scoped receipt IDs; mismatched detail cannot be presented',async()=>{
  const f=await fixture(async u=>u.pathname==='/coding/product/writes'?(u.searchParams.has('writeId')?envelope(write()):page([write()])):null);
  await f.records.open('writes',write().id);assert.equal((f.records.getSnapshot().detail?.value as WriteDetail).comparison.afterText,'new\n');
  await f.records.open('checks',check().jobId);assert.equal((f.records.getSnapshot().detail?.value as CheckDetail).effectiveResult,'UNKNOWN');assert.equal(f.posts.length,0);f.records.dispose();
  const bad=await fixture(async u=>u.pathname==='/coding/product/evidence'&&u.searchParams.has('evidenceId')?envelope({...evidence(),id:'ev_99999999-9999-4999-8999-999999999999'}):null);
  await bad.records.open('evidence',ev);assert.equal(bad.records.getSnapshot().detail?.value,null);assert.equal(bad.records.getSnapshot().detail?.error?.code,'SOURCE_UNAVAILABLE');bad.records.dispose();
});
test('real centre cards, rail Tests and composer chips use records rather than fictional summaries',async()=>{
  const f=await fixture();f.records.selectEvidence(ev);await f.records.load('checks');
  const cards=renderToStaticMarkup(React.createElement(RecordCards,{state:f.records.getSnapshot(),onShow(){}}));assert.match(cards,/Evidence/);assert.match(cards,/1 loaded/);assert.match(cards,/Historical jobs/);
  const rail=renderToStaticMarkup(React.createElement(ContextRail,{tab:'Tests',onSelectTab(){},overlay:false,onClose(){},records:f.records.getSnapshot(),recordController:f.records,onOpenRecord(){}}));assert.match(rail,/Jobs are not test-case counts/);assert.match(rail,/UNKNOWN/);assert.match(rail,/Original: PASS/);assert.match(rail,/CHECK blocked/);
  const composer=renderToStaticMarkup(React.createElement(Composer,{navigation:f.nav,state:f.nav.getSnapshot(),task:f.task,taskState:f.task.getSnapshot(),input:{current:null},evidence:f.records.getSnapshot().selectedEvidence,onRemoveEvidence:f.records.removeEvidence}));assert.match(composer,/Remove evidence src\/&lt;literal&gt;\.ts/);assert.match(composer,/1\/64 verified retained IDs/);assert.equal(f.posts.length,0);f.records.dispose();
});
test('loaded empty and source failure states are explicit, while retired task evidence cannot become future chips',async()=>{
  const f=await fixture();await f.records.load('writes');const html=renderToStaticMarkup(React.createElement(RecordList,{kind:'writes',state:f.records.getSnapshot(),controller:f.records,onOpen(){}}));assert.match(html,/No WRITE receipts recorded/);await f.nav.selectExecution(other);await drain();assert.equal(f.records.selectEvidence(ev),false);assert.match(f.records.evidenceReason()!,/latest task/);f.records.dispose();
});

test('detach/reattach cancels owned reads and resumes an interrupted initial read without leaking old detail',async()=>{
  const f=await fixture();let release:(v:Response)=>void=()=>{};let held=true;let oldSignal:AbortSignal|null|undefined;
  const product=new ProductClient(async(input,init)=>{
    const u=new URL(String(input));
    if(u.pathname.endsWith('/evidence')&&held){oldSignal=init?.signal;return new Promise<Response>(resolve=>{release=resolve;});}
    return page([]);
  });
  const records=new RetainedController(f.nav,product);records.attach();await drain();records.dispose();assert.equal(oldSignal?.aborted,true);held=false;records.attach();await drain();release(page([evidence()]));await drain();assert.equal(records.getSnapshot().evidence.loading,false);assert.deepEqual(records.getSnapshot().evidence.items,[]);assert.equal(records.getSnapshot().detail,null);records.dispose();f.records.dispose();
});
test('closing a pending Preview cancels its GET; a late reply cannot reopen it',async()=>{
  let release:(v:Response)=>void=()=>{};let signal:AbortSignal|null|undefined;
  const f=await fixture(async(u,init)=>u.pathname==='/coding/product/evidence'&&u.searchParams.has('evidenceId')?(signal=init?.signal,new Promise<Response>(resolve=>{release=resolve;})):null);
  const read=f.records.open('evidence',ev);await drain();f.records.closeDetail();release(envelope(evidence()));await read;assert.equal(signal?.aborted,true);assert.equal(f.records.getSnapshot().detail,null);assert.equal(f.posts.length,0);f.records.dispose();
});
test('source verification or truncated detail cannot invent content, and detail GET may be explicitly retried',async()=>{
  let unavailable=true;
  const f=await fixture(async u=>u.pathname==='/coding/product/evidence'&&u.searchParams.has('evidenceId')?(unavailable?new Response(JSON.stringify({ok:false,code:'SOURCE_UNAVAILABLE'}),{status:503}):envelope(evidence())):null);
  await f.records.open('evidence',ev);assert.equal(f.records.getSnapshot().detail?.value,null);assert.equal(f.records.getSnapshot().detail?.error?.code,'SOURCE_UNAVAILABLE');unavailable=false;await f.records.open('evidence',ev);assert.equal((f.records.getSnapshot().detail?.value as EvidenceDetail).content.text,evidence().content.text);assert.equal(f.posts.length,0);f.records.dispose();
  const over=await fixture(async u=>u.pathname==='/coding/product/evidence'&&u.searchParams.has('evidenceId')?envelope({...evidence(),content:{kind:'text',text:'é'.repeat(8193),entries:null}}):null);await over.records.open('evidence',ev);assert.equal(over.records.getSnapshot().detail?.value,null);assert.equal(over.records.getSnapshot().detail?.error?.code,'SOURCE_UNAVAILABLE');over.records.dispose();
});
test('complete retained comparison renders exact counts and escaped text without applying changes',()=>{
  const value={...write(),comparison:{...write().comparison,beforeText:'old\n',afterText:'<script>next</script>\nadded\n'}};
  const html=renderToStaticMarkup(React.createElement(RetainedComparisonViewer,{value}));assert.match(html,/\+2 \/ −1/);assert.match(html,/&lt;script&gt;next&lt;\/script&gt;/);assert.match(html,/not a live Git diff/);assert.doesNotMatch(html,/<script|Apply|Merge|Git Sync/);
});
test('large valid text keeps comparison read-only with bounded line-count work',()=>{
  const pair={...write().comparison,beforeText:'a\n'.repeat(8100),afterText:'b\n'.repeat(8100)};assert.equal(retainedLineCounts(pair),null);
  const html=renderToStaticMarkup(React.createElement(RetainedComparisonViewer,{value:{...write(),comparison:pair}}));assert.match(html,/line counts not computed/);assert.match(html,/<pre>/);
});
test('Project/thread change clears incompatible selections without submitting or changing the draft',async()=>{
  const f=await fixture();f.records.selectEvidence(ev);await f.records.open('evidence',ev);f.nav.setDraft('Preserve across Project');await f.nav.selectWorkspace(ws);assert.equal(f.records.getSnapshot().detail,null);assert.deepEqual(f.records.getSnapshot().selectedEvidence,[]);assert.equal(f.nav.getSnapshot().draft,'Preserve across Project');assert.equal(f.posts.length,0);f.records.dispose();
});
