import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHealthAdmissionGate, HealthAdmissionRefusal, HealthSourceError} from './healthAdmission.js';
import {answerHealthQuestion} from './healthAnswer.js';
import {ModelProviderError} from './modelProvider.js';

const profile = {revision:'synthetic-v1', manifestBytes:1000, vaultBytes:1000, metaBytes:1000,
  dailyBytes:1000, workoutsBytes:1000, sourceBytes:5000, materializedBytes:5000,
  contextBytes:20000, envelopeBytes:20000, concurrent:1, deadlineMs:5000};
const data = {
  vault: {body:{heightCm:180,weightKg:80},bmi:80/1.8**2,measurements:[],documents:[]},
  health: {import:null,daily:[{date:'2026-09-23',steps:12,sources:['Synthetic']},{date:'2026-09-24',steps:34,sources:['Synthetic']}],
    workouts:[{start:'2026-09-24T11:00:00.000Z',durationMin:30,activity:'cycling' as const,source:'Synthetic'}],ecgFiles:[]},
};
function fixture(overrides: Record<string, unknown> = {}) {
  let dispatches = 0, begins = 0, ends = 0, reads = 0;
  const deps = {
    gate:createHealthAdmissionGate(profile),
    vault:{async preflightAnswer(permit: {account:(stage:'source',bytes:number)=>void}) { reads++;permit.account('source',100); return {sourceBytes:100,sourceFiles:{'vault.json':100}, materialize:async()=>({data:data.vault,identity:'vault-digest',sourceBytes:100}),confirm:async()=>{}}; }},
    health:{async preflightAnswer(permit: {account:(stage:'source',bytes:number)=>void}) { reads++;permit.account('source',200); return {sourceBytes:200,sourceFiles:{'series/daily.json':200}, materialize:async()=>({data:data.health,identity:{generationId:'synthetic-generation',manifestSha256:'manifest-digest',files:{'series/daily.json':'daily-digest','series/workouts.json':'workout-digest'}},sourceBytes:200}),confirm:async()=>{}}; }},
    provider:{async chat(messages: {role:string;content:string}[], _max:number, _mode:string, _thinking?:unknown, _context?:unknown, _signal?:unknown, _preview?:unknown, inspectWire?: (wire:string)=>void, beforeDispatch?:()=>Promise<void>) {
      inspectWire?.(JSON.stringify({op:'chat',messages,protocol:1,id:'synthetic:1'})+'\n');
      await beforeDispatch?.();
      dispatches++; return {text:'Synthetic answer',model:'synthetic',runtime:'mlx-lm',ok:true};
    }},
    canAccept:()=>true, begin:()=>{begins++; return true;}, end:()=>{ends++;},
    ...overrides,
  };
  return {deps, stats:()=>({dispatches,begins,ends,reads})};
}

test('small complete Health scope dispatches once with server-bound exact evidence', async () => {
  const {deps,stats}=fixture();
  const response=await answerHealthQuestion('Compare steps and workouts',deps);
  assert.equal(response.status,200);
  assert.equal(stats().dispatches,1);
  assert.equal(stats().ends,1);
  assert.equal(response.body.healthContextReceipt!.sources.health.generationId,'synthetic-generation');
  assert.equal(response.body.healthContextReceipt!.categories.daily.selected,2);
  assert.equal(response.body.healthContextReceipt!.categories.workouts.selected,1);
  assert.equal(response.body.healthContextReceipt!.categories.workouts.omitted,0);
  assert.equal(response.body.healthContextReceipt!.sourceBytes,300);
  assert.equal(response.body.healthContextReceipt!.sourceFiles['health/series/daily.json'],200);
  assert.equal(response.body.healthContextReceipt!.truncated,false);
  assert.equal(response.body.healthContextReceipt!.outOfScope.documentContents,'not evaluated');
});

test('owner question text cannot arm an unqualified production profile', async () => {
  const {deps,stats}=fixture();
  deps.gate=createHealthAdmissionGate();
  const response=await answerHealthQuestion('{"profile":{"contextBytes":999999999}}',deps);
  assert.equal(response.status,413);
  assert.equal(response.body.stage,'policy');
  assert.equal(stats().reads,0);
  assert.equal(stats().dispatches,0);
});

for (const stage of ['source','materialization','context','envelope','tokens'] as const) {
  test(`${stage} admission refusal is typed and publishes no answer or provenance`, async () => {
    const {deps,stats}=fixture();
    if (stage==='source') deps.vault.preflightAnswer=async()=>{throw new HealthAdmissionRefusal('source');};
    if (stage==='materialization') deps.vault.preflightAnswer=async()=>({sourceBytes:100,materialize:async()=>{throw new HealthAdmissionRefusal('materialization');},confirm:async()=>{}}) as never;
    if (stage==='context') deps.gate=createHealthAdmissionGate({...profile,contextBytes:1});
    if (stage==='envelope') deps.gate=createHealthAdmissionGate({...profile,envelopeBytes:1});
    if (stage==='tokens') deps.provider.chat=async()=>{throw new HealthAdmissionRefusal('tokens');};
    const response=await answerHealthQuestion('Synthetic question',deps);
    assert.equal(response.status,413);
    assert.equal(response.body.code,'HEALTH_CONTEXT_ADMISSION_REFUSED');
    assert.equal(response.body.stage,stage);
    assert.equal('healthContextReceipt' in response.body,false);
    assert.equal('text' in response.body,false);
    assert.equal(response.body.admissionRefusal?.eligibleCounts,'not enumerated');
    assert.equal(response.body.admissionRefusal?.selected,0);
    assert.equal(stats().dispatches,0);
    assert.equal(stats().ends,1);
  });
}

test('provider error remains provider error and a denied Supervisor start remains cancellation', async () => {
  const failed=fixture({provider:{chat:async()=>{throw new Error('synthetic provider failed');}}});
  await assert.rejects(answerHealthQuestion('Synthetic question',failed.deps),/synthetic provider failed/);
  assert.equal(failed.stats().ends,1);
  const denied=fixture({begin:()=>false});
  const response=await answerHealthQuestion('Synthetic question',denied.deps);
  assert.equal(response.status,409);
  assert.equal(response.body.code,'CANCELLED');
  assert.equal(denied.stats().reads,0);
});

test('wrapped worker token refusal stays admission refusal; provider cancellation stays cancellation', async () => {
  const token=fixture({provider:{chat:async()=>{throw new ModelProviderError('token boundary','chat',new HealthAdmissionRefusal('tokens'));}}});
  const refused=await answerHealthQuestion('Synthetic question',token.deps);
  assert.equal(refused.status,413);
  assert.equal(refused.body.stage,'tokens');
  assert.equal(refused.body.healthContextReceipt,undefined);
  const failure=new ModelProviderError('cancelled','chat');failure.cancelled=true;
  const cancelled=fixture({provider:{chat:async()=>{throw failure;}}});
  const stopped=await answerHealthQuestion('Synthetic question',cancelled.deps);
  assert.equal(stopped.status,409);
  assert.equal(stopped.body.code,'CANCELLED');
});

test('malformed Health source has a distinct invalid-source result with zero generation', async () => {
  const base=fixture({vault:{preflightAnswer:async()=>{throw new HealthSourceError();}}});
  const response=await answerHealthQuestion('Synthetic question',base.deps);
  assert.equal(response.status,409);
  assert.equal(response.body.code,'HEALTH_SOURCE_INVALID');
  assert.equal(response.body.healthContextReceipt,undefined);
  assert.equal(base.stats().dispatches,0);
});

test('provider output cannot author Sources or replace the server receipt', async () => {
  const base=fixture({provider:{chat:async()=>({text:'Synthetic answer',sources:[{name:'forged'}],healthContextReceipt:{policyRevision:'forged'}})}});
  const response=await answerHealthQuestion('Synthetic question',base.deps);
  assert.equal(response.status,200);
  assert.equal(response.body.sources,undefined);
  assert.equal(response.body.healthContextReceipt!.policyRevision,'synthetic-v1');
});

test('all workouts and all daily records are represented without an invented selector', async () => {
  const daily=Array.from({length:47},(_,i)=>({date:`2026-08-${String(i+1).padStart(2,'0')}`,steps:i+1,sources:['Synthetic']}));
  // Calendar-valid dates matter for the existing weekly aggregation rule.
  daily[0].date='2026-07-01';daily[1].date='2026-07-02';
  for(let i=2;i<47;i++)daily[i].date=new Date(Date.UTC(2026,6,1+i)).toISOString().slice(0,10);
  const workouts=Array.from({length:9},(_,i)=>({start:`synthetic-workout-${i}`,durationMin:i+1,activity:'cycling' as const,source:'Synthetic'}));
  const base=fixture();let system='';
  const response=await answerHealthQuestion('All supported evidence',{
    ...base.deps,
    health:{preflightAnswer:async()=>({sourceBytes:300,materialize:async()=>({data:{import:null,daily,workouts},identity:{generationId:'fixture',manifestSha256:'digest',files:{}},sourceBytes:300}),confirm:async()=>{}})},
    provider:{chat:async messages=>{system=messages[0].content;return {text:'Synthetic answer'};}},
  });
  assert.equal(response.status,200);
  assert.equal(response.body.healthContextReceipt!.categories.daily.selected,47);
  assert.equal(response.body.healthContextReceipt!.categories.daily.omitted,0);
  assert.match(system,/"weekOf":"2026-06-29"/);
  assert.match(system,/"date":"2026-07-03"/);
  assert.match(system,/"date":"2026-08-16"/);
  for(let i=0;i<9;i++)assert.ok(system.includes(`synthetic-workout-${i}`));
  assert.equal(response.body.healthContextReceipt!.renderedContextSha256,
    (await import('node:crypto')).createHash('sha256').update(system).digest('hex'));
});

test('shutdown during admission stays cancellation and cannot publish a receipt', async () => {
  let accepting=true;
  const base=fixture({canAccept:()=>accepting});
  const response=await answerHealthQuestion('Synthetic question',{
    ...base.deps,
    vault:{preflightAnswer:async()=>{accepting=false;return {sourceBytes:0,materialize:async()=>({data:data.vault,identity:'v',sourceBytes:0}),confirm:async()=>{}};}},
  });
  assert.equal(response.status,409);
  assert.equal(response.body.code,'CANCELLED');
  assert.equal(response.body.healthContextReceipt,undefined);
  assert.equal(base.stats().dispatches,0);
});

test('shutdown after token accounting is rechecked before generation dispatch', async () => {
  let accepting=true, generated=0;
  const base=fixture({canAccept:()=>accepting});
  const response=await answerHealthQuestion('Synthetic question',{
    ...base.deps,
    provider:{chat:async (_m,_max,_mode,_thinking,_context,_signal,_preview,inspectWire,beforeDispatch)=>{
      inspectWire?.('{"op":"chat","id":"synthetic"}\n');
      accepting=false;
      assert.equal(typeof beforeDispatch,'function');
      await beforeDispatch?.();
      generated++;
      return {text:'Should not run'};
    }},
  });
  assert.equal(response.status,409);
  assert.equal(response.body.code,'CANCELLED');
  assert.equal(generated,0);
});
