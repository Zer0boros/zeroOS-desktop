import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {productFixture,productId} from './codingProductFixture.js';
import {createProductRead} from './codingProductRead.js';
import {parseProductQuery} from './codingProductForms.js';
import {readProductBytes} from './codingProductSource.js';
import {rootIdentity} from './lifecycleStoreIO.js';
import {callerHash} from './callerContracts.js';
import {callerSubmissionSha} from './codingCallerForms.js';
const read=createProductRead();
const query=(id:string,cursor?:string)=>parseProductQuery('activity',new URLSearchParams({executionId:id,...(cursor?{cursor}:{})}));
type Fixture=Awaited<ReturnType<typeof productFixture>>;
async function result(f:Fixture,outcome:string,extra:Record<string,unknown>={}){
 const id=await f.call('READ',await f.artifact('{}'),'file');
 const call=f.session.calls.at(-1)!;
 const ref=await f.artifact(JSON.stringify({callId:id,attempted:true,settlement:'confirmed',outcome,evidenceIds:[],data:{text:'PRIVATE_READ',prompt:'PRIVATE_PROMPT',code:'PRIVATE_ERROR'},...extra}));
 call.resultRef=ref;call.resultSha=ref.sha256;return call;
}
const page=async(f:Fixture)=>await read(f.root,'activity',query(f.ids.execution)) as any;
for(const outcome of ['ok','denied','cancelled','stale'])test('completed READ exposes only trusted '+outcome+' while task is running',async()=>{
 const f=await productFixture();const call=await result(f,outcome);await f.save();const before=await fs.readFile(f.root+'/coding/store.json');const p=await page(f),event=p.activities.find((e:any)=>e.callId===call.id&&e.event==='COMPLETED');
 assert.deepEqual(event.readOutcome,{version:1,outcome});assert.equal(f.execution.outcome,null);assert.equal(event.kind,'read');assert.equal(event.event,'COMPLETED');
 assert.ok(p.activities.filter((e:any)=>e.event!=='COMPLETED').every((e:any)=>!('readOutcome' in e)));
 assert.doesNotMatch(JSON.stringify(p),/PRIVATE_|resultRef|resultSha|evidenceIds|attempted|settlement/);assert.deepEqual(await fs.readFile(f.root+'/coding/store.json'),before);
});
test('multiple calls join exact callId and old missing outcomes remain unknown',async()=>{
 const f=await productFixture();const a=await result(f,'denied'),b=await result(f,'ok'),c=await result(f,'ok');f.c.artifacts=f.c.artifacts.filter((x:any)=>x.sha256!==c.resultSha);await f.save();const p=await page(f);
 assert.deepEqual(p.activities.filter((e:any)=>e.event==='COMPLETED').map((e:any)=>[e.callId,e.readOutcome]),[[a.id,{version:1,outcome:'denied'}],[b.id,{version:1,outcome:'ok'}],[c.id,{version:1,outcome:'unknown'}]]);
 assert.deepEqual((await read(f.root,'activity',query(f.ids.execution,p.cursor)) as any).activities,[]);
});
for(const outcome of ['failed','unavailable','conflict','unknown','pending_access','invented'])test('unsupported READ outcome '+outcome+' is unknown',async()=>{const f=await productFixture();await result(f,outcome);await f.save();assert.deepEqual((await page(f)).activities.at(-1).readOutcome,{version:1,outcome:'unknown'});});
test('wrong embedded callId cannot borrow another call outcome',async()=>{const f=await productFixture();await result(f,'ok',{callId:productId('ac')});await f.save();await assert.rejects(page(f),/SOURCE_UNAVAILABLE/);});
test('allocated content must be READ result kind and exact turn',async()=>{const f=await productFixture();const call=await result(f,'ok');const a=f.c.artifacts.find((a:any)=>a.sha256===call.resultSha);a.kind='caller-text';await f.save();await assert.rejects(page(f),/SOURCE_UNAVAILABLE/);});
for(const field of ['executionId','threadId','turnId','workspaceId'] as const)test('Runtime '+field+' mismatch refuses public scope',async()=>{const f=await productFixture();await result(f,'ok');await f.save();const runtime=JSON.parse(await fs.readFile(f.root+'/agent-sessions/store.json','utf8'));runtime.sessions[0].origin[field]=productId({executionId:'ce',threadId:'wt',turnId:'wu',workspaceId:'ws'}[field]);await fs.writeFile(f.root+'/agent-sessions/store.json',JSON.stringify(runtime));await assert.rejects(page(f));});
test('tampered retained bytes refuse instead of becoming success or unknown',async()=>{const f=await productFixture();const call=await result(f,'ok');await f.save();await fs.writeFile(f.root+'/coding/tasks/workspace-artifacts/'+call.resultSha,'{}');await assert.rejects(page(f),/SOURCE_UNAVAILABLE/);});
test('concurrent result observation detects stale thread and preserves STALE_VIEW',async()=>{const f=await productFixture();const call=await result(f,'ok');await f.save();let changed=false;const reader=createProductRead({io:{identity:rootIdentity,readBytes:async(root,p,max)=>{const bytes=await readProductBytes(root,p,max);if(p.endsWith(call.resultSha!)&&!changed){changed=true;f.c.threads[0].revision++;await f.save();}return bytes;}}});await assert.rejects(reader(f.root,'activity',query(f.ids.execution)),/STALE_VIEW/);});
test('provider and model identity do not determine the trusted READ outcome',async()=>{const f=await productFixture();await result(f,'denied');await f.save();const before=(await page(f)).activities;assert.deepEqual(before.at(-1).readOutcome,{version:1,outcome:'denied'});f.execution.selection.model='another-model';f.execution.selection.provider='another-provider';f.execution.selection.runtime='another-engine';f.session.provider={...f.session.provider,provider:f.execution.selection.provider,model:f.execution.selection.model,runtime:f.execution.selection.runtime,selectionSha:callerHash(f.execution.selection)};f.session.origin.submissionSha=callerSubmissionSha(f.session.origin.requestSha,f.execution.selection);for(const g of f.session.generations)g.providerSelectionSha=callerHash(f.execution.selection);await f.save();assert.deepEqual((await page(f)).activities,before);});
test('denied READ remains denied after acknowledged successful task',async()=>{
 const f=await productFixture();const call=await result(f,'denied');const answer=await f.artifact('Public answer','caller-text');await f.generation([],'FINAL',answer);
 const e=f.execution;e.phase='terminal';e.outcome='completed';e.publicAnswerRef=answer;e.publication.proposedOutcome='completed';e.reservedCapacity.released=true;
 const {callerProposalSha}=await import('./codingCallerForms.js');e.publication.proposalSha=callerProposalSha(e);
 f.session.terminalResult={executionId:e.id,outcome:'completed',codingProposalSha:e.publication.proposalSha,publicAnswerRef:answer,checkpointRef:null,unresolvedRefs:[],counters:{...e.budget}};
 f.session.lifecycle='completed';f.session.reservedBytes=0;f.event('SESSION_COMPLETED');f.session.events.at(-1)!.reason='canonical_result';e.publication.runtimeTerminalSha=callerHash(f.session.terminalResult);e.publication.acknowledged=true;f.c.threads[0].turns[0].state='completed';f.c.reservations[0].state='released';await f.save();
 const p=await page(f);assert.deepEqual(p.activities.find((v:any)=>v.callId===call.id&&v.event==='COMPLETED').readOutcome,{version:1,outcome:'denied'});assert.equal(p.activities.at(-1).kind,'final');assert.equal(p.activities.at(-1).readOutcome,undefined);
});
test('unattempted denied READ is a settled denial, never an approved ACCESS',async()=>{
 const f=await productFixture();const call=await result(f,'denied',{attempted:false,settlement:'not_started'});call.dispatch='not_attempted';f.session.events=f.session.events.filter(e=>!(e.callId===call.id&&e.kind==='ATTEMPTED'));f.session.events.forEach((e,i)=>e.order=i+1);f.session.revision=f.session.events.length;await f.save();assert.deepEqual((await page(f)).activities.at(-1).readOutcome,{version:1,outcome:'denied'});
 call.family='ACCESS';call.operation='propose';f.session.budget.pendingAccess=1;f.execution.budget.pendingAccess=1;await f.save();assert.equal((await page(f)).activities.at(-1).readOutcome,undefined);
});
test('unknown settlement never acquires result success',async()=>{const f=await productFixture();await f.call('READ',await f.artifact('{}'),'file','unknown');await f.save();const p=await page(f);assert.equal(p.activities.at(-1).event,'UNKNOWN');assert.equal(p.activities.at(-1).readOutcome,undefined);});
test('legacy partial trusted result is unknown',async()=>{const f=await productFixture();await f.call('READ',await f.artifact('{}'),'file');await f.save();assert.deepEqual((await page(f)).activities.at(-1).readOutcome,{version:1,outcome:'unknown'});});
test('present allocation without retained bytes is unavailable, not a guessed historical success',async()=>{const f=await productFixture();const call=await result(f,'ok');await f.save();await fs.rm(f.root+'/coding/tasks/workspace-artifacts/'+call.resultSha);await assert.rejects(page(f),/SOURCE_UNAVAILABLE/);});
test('source read STALE_VIEW is never downgraded to unknown',async()=>{const f=await productFixture();const call=await result(f,'ok');await f.save();const {ProductError}=await import('./codingProductForms.js');const reader=createProductRead({io:{identity:rootIdentity,readBytes:async(root,p,max)=>{if(p.endsWith(call.resultSha!))throw new ProductError('STALE_VIEW');return readProductBytes(root,p,max);}}});await assert.rejects(reader(f.root,'activity',query(f.ids.execution)),/STALE_VIEW/);});
test('result allocated to another extant turn is refused',async()=>{const f=await productFixture();const call=await result(f,'ok');const otherTurn=productId('wu');f.c.threads[0].turns.push({...f.c.threads[0].turns[0],id:otherTurn,sessionId:productId('as'),idempotencyId:'other'});f.c.recoverySlots.push({...f.c.recoverySlots[0],turnId:otherTurn});f.c.artifacts.find((a:any)=>a.sha256===call.resultSha).allocation.turnId=otherTurn;await f.save();await assert.rejects(page(f),/SOURCE_UNAVAILABLE/);});
test('permission stores remain byte-identical while historical denied outcome is read',async()=>{const f=await productFixture();await result(f,'denied');f.pe.callerGrants[0]={...f.grant,revokedAt:2,revision:2};f.pe.revision=2;await f.save();const before=await fs.readFile(f.root+'/permissions/store.json');assert.deepEqual((await page(f)).activities.at(-1).readOutcome,{version:1,outcome:'denied'});assert.deepEqual(await fs.readFile(f.root+'/permissions/store.json'),before);});
test('P4 CHECK settlement does not duplicate or reinterpret P9 outcomes',async()=>{const f=await productFixture();const call=await result(f,'denied');call.family='CHECK';call.operation='run';f.session.budget.checks=1;f.execution.budget.checks=1;await f.save();const p=await page(f);assert.equal(p.activities.at(-1).kind,'check');assert.equal(p.activities.at(-1).event,'COMPLETED');assert.equal(p.activities.at(-1).readOutcome,undefined);});
