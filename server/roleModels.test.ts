import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { ApprovedLocalModel } from './modelLibrary.js';
import type { ModelProvider } from './modelProvider.js';
import type { RamPoliceStatus } from './ramPolice.js';
import { createRoleModelRuntime, studioModelScope } from './roleModels.js';
import { classifyRamPressure, evaluateRamAdmission } from './ramPolice.js';
import { defaultRamLimits } from '../shared/contracts/runtimePreferences.js';

const gib = 1024 ** 3;
const signal = () => new AbortController().signal;

function approved(id:string, bytes = gib, revalidate = async () => {}): ApprovedLocalModel {
  return {
    id, name:id, architecture:'synthetic', parameters:null, quantizationBits:4,
    contextTokens:4096, sizeBytes:bytes, memoryBytes:bytes, modelPath:'/fixture/'+id,
    modelSnapshot:'a'.repeat(40), modelFingerprint:id.padEnd(64, 'a'),
    locatorKind:'approved-directory', revalidate,
  };
}

function provider(model: ApprovedLocalModel, log: string[], initiallyReady = false) {
  let loaded = initiallyReady;
  const status: ModelProvider['status'] = () => ({
    model:model.name, modelPath:model.modelPath, modelSnapshot:model.modelSnapshot, loaded,
    state:loaded?'ready':'stopped', runtime:'mlx-lm',
    reasoningAvailable:false, visionAvailable:false, imageAvailable:false,
  });
  return {
    id:'local-mlx', status,
    getCodingModelIdentity: () => ({...status(), modelFingerprint:model.modelFingerprint}),
    async load() { log.push('load '+model.id); loaded = true; return status(); },
    async stop() { log.push('stop '+model.id); loaded = false; return status(); },
    async chat() {
      log.push('chat '+model.id);
      return {ok:true,text:'answer',model:model.name,runtime:'mlx-lm',mode:'chat',thinkingHidden:false} as const;
    },
  } as unknown as ModelProvider;
}

function environment({ headroomGb = 10, heavyWorkAllowed = true } = {}) {
  const log:string[] = [];
  const primary = approved('primary');
  const runtime = createRoleModelRuntime({
    primary:provider(primary,log,true),
    makeProvider: model => provider(model,log),
    sample: async () => ({headroomGb,policy:{heavyWorkAllowed,optionalLoadHeadroomGb:2,emergencyReserveGb:2}} as RamPoliceStatus),
    async retireCoding() { log.push('stop sidecar'); },
    idleMs:20,
  });
  return {log,primary,runtime};
}

test('holds the exact loaded model for a request and retires it before switching', async () => {
  const {log,runtime}=environment();
  const first=await runtime.open(approved('a'),signal(),true);
  await assert.rejects(runtime.open(approved('b'),signal(),true),/still using another model/);
  assert.equal((await first.provider.chat([{role:'user',content:'test'}])).model,'a');
  await first.release();
  const next=await runtime.open(approved('b'),signal(),true);
  assert.deepEqual(log,['load a','chat a','stop sidecar','stop a','load b']);
  await next.release();
  await runtime.stop();
});

test('reuses only the exact primary and rejects unsafe memory before loading another worker', async () => {
  const {log,primary,runtime}=environment({headroomGb:3});
  const selection=await runtime.open(primary,signal());
  assert.equal(selection.provider.status().model,primary.name);
  const changed={...primary,modelFingerprint:'1'.repeat(64),memoryBytes:2*gib};
  await assert.rejects(runtime.open(changed,signal()),/enough available memory/);
  await selection.release();
  assert.deepEqual(log,[]);
});

test('read-only residency observes only the exact current worker and loses it after retirement', async () => {
  const {log, primary, runtime} = environment();
  assert.deepEqual(runtime.observeResidency(primary), {state: 'loaded', owner: 'primary', reasoning: false});
  assert.deepEqual(runtime.observeResidency({...primary, modelSnapshot: 'b'.repeat(40)}), {state: 'cold'});
  const model = approved('selected');
  assert.deepEqual(runtime.observeResidency(model), {state: 'cold'});
  assert.deepEqual(log, [], 'observing residency does not load or retire any worker');
  const lease = await runtime.open(model, signal(), true);
  assert.deepEqual(runtime.observeResidency(model), {state: 'loaded', owner: 'role-resident', reasoning: false});
  assert.deepEqual(runtime.observeResidency({...model, modelPath: '/fixture/other'}), {state: 'cold'});
  assert.deepEqual(runtime.observeResidency({...model, modelFingerprint: '2'.repeat(64)}), {state: 'cold'});
  await lease.release();
  await runtime.stop();
  assert.deepEqual(runtime.observeResidency(model), {state: 'cold'});
  assert.deepEqual(log, ['load selected', 'stop selected', 'stop sidecar']);
});

test('an approval change waits for a held Coding lease and retires the obsolete sidecar', async () => {
  const {log,runtime}=environment();
  const first=await runtime.open(approved('a'),signal(),true);
  await runtime.reconcileCoding(new Set(['a']),'a');
  assert.deepEqual(log,['load a']);
  await runtime.reconcileCoding(new Set(['b']));
  assert.deepEqual(log,['load a']);
  await first.release();
  assert.deepEqual(log,['load a','stop sidecar']);
  await wait(55);
  assert.deepEqual(log,['load a','stop sidecar','stop a']);
});

test('revalidates an approved drive before using the model and before exposing the answer', async () => {
  const {log,runtime}=environment();
  let checks=0;
  const model=approved('a',gib,async()=>{ if (++checks===4) throw new Error('drive disconnected'); });
  const lease=await runtime.open(model,signal());
  await assert.rejects(lease.provider.chat([{role:'user',content:'test'}]),/drive disconnected/);
  assert.deepEqual(log,['load a','chat a']);
  await lease.release();
  await runtime.stop();
});

test('binds a Studio chat preference to a durable folder identity without exposing a path', () => {
  const root={path:'/private/fixture',dev:1,ino:2};
  const scope=studioModelScope(root); assert.ok(scope); assert.match(scope,/^[a-f0-9]{64}$/);
  assert.equal(studioModelScope({...root}),studioModelScope(root));
  assert.notEqual(studioModelScope({...root,ino:3}),studioModelScope(root));
});

// The idle Recall helper's measured RSS in the real offline run (414,416 KiB).
const RECALL_HELPER_GB = 414_416 / 1024 / 1024;

/** A Mac judged by the real RAM Police rules. An idle Recall helper holds its memory until a release confirms its exit. */
function macWithIdleHelper(totalGb: number, headroomWithHelperGb: number, {busy = false, staleAfterRelease = false, release = true} = {}) {
  const limits = defaultRamLimits(totalGb);
  const log: string[] = [];
  let helper = true, releases = 0, samples = 0, releasedAt = 0;
  let exitGate: Promise<void> | undefined;
  let confirmExit: (() => void) | undefined;
  const runtime = createRoleModelRuntime({
    primary: provider(approved('primary'), log, true),
    makeProvider: model => provider(model, log),
    async sample() {
      samples++;
      const headroomGb = headroomWithHelperGb + (helper ? 0 : RECALL_HELPER_GB);
      const pressureLevel = classifyRamPressure(headroomGb, totalGb, 0, false, limits);
      const {heavyWorkAllowed} = evaluateRamAdmission(headroomGb, 0, false, pressureLevel, limits);
      // A stale reading was taken before the helper's exit was confirmed.
      const sampledAt = new Date(staleAfterRelease && !helper ? releasedAt - 1 : Date.now()).toISOString();
      return {sampledAt, totalGb, headroomGb, pressureLevel, swapRisingFast: false, swap: {usedGb: 0}, policy: {...limits, heavyWorkAllowed}} as unknown as RamPoliceStatus;
    },
    async retireCoding() { log.push('stop sidecar'); },
    releaseIdle: release ? async () => {
      releases++;
      if (busy || !helper) return false;
      await exitGate;
      helper = false;
      releasedAt = Date.now();
      return true;
    } : undefined,
    idleMs: 20,
  });
  return {
    runtime, log, releases: () => releases, samples: () => samples, helper: () => helper,
    holdExit() { exitGate = new Promise<void>(resolve => { confirmExit = resolve; }); return () => confirmExit?.(); },
  };
}
// The reviewer's band: a cold load refused with the helper resident and admitted without it.
// 206 fix 4: the band follows the model-load reserve (4 GB on 24 GB, 10 GB on 256 GB).
const roleBand = [
  {mac: 'MacBook 24 GB', totalGb: 24, headroomGb: 10.2, needGb: 6.3},
  {mac: 'Studio 256 GB', totalGb: 256, headroomGb: 136.1, needGb: 126.2},
];

test('a cold load refused only because of an idle Recall helper loads from a fresh reading after its exit', async () => {
  for (const c of roleBand) {
    const unchanged = macWithIdleHelper(c.totalGb, c.headroomGb, {release: false});
    await assert.rejects(unchanged.runtime.open(approved('coder', c.needGb * gib), signal(), true), /enough available memory/, c.mac);
    const mac = macWithIdleHelper(c.totalGb, c.headroomGb);
    const lease = await mac.runtime.open(approved('coder', c.needGb * gib), signal(), true);
    assert.deepEqual({releases: mac.releases(), samples: mac.samples(), helper: mac.helper(), log: mac.log},
      {releases: 1, samples: 2, helper: false, log: ['load coder']}, c.mac);
    await lease.release();
    await mac.runtime.stop();
    await unchanged.runtime.stop();
  }
});

test('an admitted cold load or a model that can never fit does not release the helper', async () => {
  const roomy = macWithIdleHelper(24, 16);
  await (await roomy.runtime.open(approved('coder', 6.3 * gib), signal(), true)).release();
  assert.deepEqual({releases: roomy.releases(), samples: roomy.samples(), helper: roomy.helper()}, {releases: 0, samples: 1, helper: true});
  await roomy.runtime.stop();
  const huge = macWithIdleHelper(24, 14.2);
  await assert.rejects(huge.runtime.open(approved('coder', 25 * gib), signal(), true), {
    message: 'This model does not fit on this computer. Choose a smaller model in Settings → Models.',
    reasonCode: 'too-large',
  });
  const uncertain = {message: 'This computer could not confirm that the selected model can load safely. Wait a moment, then try again.', reasonCode: 'admission'};
  const missingEstimate = macWithIdleHelper(24, 14.2);
  await assert.rejects(missingEstimate.runtime.open({...approved('unknown'), memoryBytes: null}, signal()), {
    message: 'zeroOS could not tell how much memory the selected model needs. Choose another model in Settings → Models.',
    reasonCode: 'admission'});
  const missingTotal = macWithIdleHelper(0, 0);
  await assert.rejects(missingTotal.runtime.open(approved('coder'), signal(), true), uncertain);
  for (const mac of [huge, missingEstimate, missingTotal]) {
    assert.deepEqual({releases: mac.releases(), helper: mac.helper(), log: mac.log}, {releases: 0, helper: true, log: []});
  }
});

test('a busy helper, still-insufficient memory or a stale reading after release refuses as before', async () => {
  for (const c of roleBand) {
    const busy = macWithIdleHelper(c.totalGb, c.headroomGb, {busy: true});
    await assert.rejects(busy.runtime.open(approved('coder', c.needGb * gib), signal(), true), /enough available memory/);
    assert.deepEqual({releases: busy.releases(), samples: busy.samples(), helper: busy.helper(), log: busy.log},
      {releases: 1, samples: 1, helper: true, log: []}, c.mac + ': busy');
    const short = macWithIdleHelper(c.totalGb, c.headroomGb - 1);
    await assert.rejects(short.runtime.open(approved('coder', c.needGb * gib), signal(), true), /enough available memory/);
    assert.deepEqual({releases: short.releases(), samples: short.samples(), log: short.log},
      {releases: 1, samples: 2, log: []}, c.mac + ': one fresh reading still does not fit');
    const stale = macWithIdleHelper(c.totalGb, c.headroomGb, {staleAfterRelease: true});
    await assert.rejects(stale.runtime.open(approved('coder', c.needGb * gib), signal(), true), /current memory budget could not be confirmed\. Try again in a moment\./);
    assert.deepEqual({samples: stale.samples(), log: stale.log}, {samples: 2, log: []}, c.mac + ': stale');
  }
});

test('Stop during a helper release loads nothing, and later loads are judged afresh', async () => {
  const mac = macWithIdleHelper(24, 10.2);
  const confirm = mac.holdExit();
  const controller = new AbortController();
  const opening = mac.runtime.open(approved('coder', 6.3 * gib), controller.signal, true);
  for (let i = 0; i < 200 && !mac.releases(); i++) await wait(1);
  assert.equal(mac.releases(), 1, 'the release is under way');
  controller.abort();
  confirm();
  await assert.rejects(opening, {name: 'AbortError'});
  assert.deepEqual({samples: mac.samples(), log: mac.log}, {samples: 1, log: []});
  await mac.runtime.stop();
  // The helper is gone, so a new request fits on its first reading without another release.
  await (await mac.runtime.open(approved('coder', 6.3 * gib), signal(), true)).release();
  assert.deepEqual({releases: mac.releases(), log: mac.log}, {releases: 1, log: ['stop sidecar', 'load coder']});
  await mac.runtime.stop();
});

test('first-run setup preserves a healthy resident for another role when Chat is saved cold',async()=>{
  const {runtime,log}=environment(),other=approved('other');
  const held=await runtime.open(other,signal(),true);
  await held.release();
  try {
    await assert.rejects(runtime.open(approved('first-chat'),signal(),false,true),/already loaded/);
    assert.deepEqual(runtime.observeResidency(other),{state:'loaded',owner:'role-resident',reasoning:false});
    assert.deepEqual(log,['load other']);
  } finally {await runtime.stop();}
});

/** 206 fix 4: a 24 GB Mac whose free memory falls by what is loaded. Readings use the real RAM Police rules. */
function mac24(freeGb: number, {swapUsedGb = 0, swapRising = false, disableRise = false} = {}) {
  const totalGb = 24, limits = defaultRamLimits(totalGb), log: string[] = [];
  if (disableRise) limits.swapRiseThresholdGb = 0;
  let loadedGb = 0, samples = 0;
  const reading = () => {
    const headroomGb = freeGb - loadedGb;
    const pressureLevel = classifyRamPressure(headroomGb, totalGb, swapUsedGb, swapRising, limits);
    const admission = evaluateRamAdmission(headroomGb, swapUsedGb, swapRising, pressureLevel, limits);
    return {sampledAt: new Date().toISOString(), totalGb, headroomGb, pressureLevel, swapRisingFast: swapRising,
      swap: {usedGb: swapUsedGb}, policy: {...limits, ...admission}} as unknown as RamPoliceStatus;
  };
  const sized = (model: ApprovedLocalModel) => {
    const inner = provider(model, log);
    return {...inner,
      async load() { const result = await inner.load(); loadedGb += model.memoryBytes! / gib; return result; },
      async stop() { const result = await inner.stop(); loadedGb -= model.memoryBytes! / gib; return result; },
    } as ModelProvider;
  };
  const runtime = createRoleModelRuntime({
    primary: provider(approved('primary'), log, true), makeProvider: sized,
    async sample() { samples++; return reading(); },
    async retireCoding() {}, idleMs: 20,
  });
  return {runtime, log, reading, samples: () => samples};
}

test('206 fix 4: on a 24 GB Mac with 7.5 GB free a 3 GB model loads (3 + 4 GB reserve)', async () => {
  const mac = mac24(7.5);
  // Before 206 the guard refused every load under 8 GB free, whatever the model's size.
  assert.equal(mac.reading().policy.heavyWorkAllowed, false, 'the optional-load guard alone still says wait at 7.5 GB');
  const lease = await mac.runtime.open(approved('chat3', 3 * gib), signal());
  assert.deepEqual(mac.log, ['load chat3']);
  await lease.release();
  await mac.runtime.stop();
  // 3.6 GB would leave less than the 4 GB reserve: refused, as a memory shortfall.
  const tight = mac24(7.5);
  await assert.rejects(tight.runtime.open(approved('chat36', 3.6 * gib), signal()), {reasonCode: 'memory'});
  assert.deepEqual(tight.log, []);
});

test('206 fix 4: the minute after the load, memory "high" does not undo or block the loaded model', async () => {
  const mac = mac24(7.5);
  const model = approved('chat3', 3 * gib);
  const first = await mac.runtime.open(model, signal());
  // 7.5 - 3 = 4.5 GB free: RAM Police now calls it "high" and optional loads (vision, image) wait.
  const after = mac.reading();
  assert.equal(after.headroomGb, 4.5);
  assert.equal(after.pressureLevel, 'high');
  assert.equal(after.policy.heavyWorkAllowed, false);
  // Knowledge/Recall: its helper is not kept past its idle minute at "high"; nothing else changes.
  const {semanticRetentionAllowed} = await import('./semanticRecall.js');
  assert.equal(semanticRetentionAllowed(after), false);
  // Chat: the reply runs and the model stays loaded; a follow-up message reuses it without a new memory check.
  assert.equal((await first.provider.chat([{role: 'user', content: 'test'}])).model, 'chat3');
  await first.release();
  const samplesBefore = mac.samples();
  const followUp = await mac.runtime.open(model, signal());
  assert.equal(mac.samples(), samplesBefore, 'the resident model is reused, not re-judged');
  assert.equal((await followUp.provider.chat([{role: 'user', content: 'again'}])).model, 'chat3');
  await followUp.release();
  assert.deepEqual(mac.log, ['load chat3', 'chat chat3', 'chat chat3']);
  // After its idle time the model is put away as usual, and the next message loads it again under the same rule.
  await wait(40);
  assert.deepEqual(mac.log, ['load chat3', 'chat chat3', 'chat chat3', 'stop chat3']);
  assert.equal(mac.reading().headroomGb, 7.5);
  await (await mac.runtime.open(model, signal())).release();
  assert.equal(mac.log.at(-1), 'load chat3');
  await mac.runtime.stop();
});

// 206 review F1: heavy steady swap does not bring back the 8 GB rule, and every refusal says what to do next.
test('206 F1: refusals say what to do; steady swap above its limit does not refuse a load that leaves the reserve', async () => {
  const steady = mac24(7.5, {swapUsedGb: 6.5});
  await (await steady.runtime.open(approved('chat3', 3 * gib), signal())).release();
  assert.deepEqual(steady.log, ['load chat3']);
  await steady.runtime.stop();
  await assert.rejects(mac24(7.5).runtime.open(approved('chat36', 3.6 * gib), signal()), {
    message: 'This computer does not have enough available memory to load the selected model. Close some apps, then try again.',
    reasonCode: 'memory'});
  const short = mac24(7.5, {swapUsedGb: 6.5});
  await assert.rejects(short.runtime.open(approved('chat36', 3.6 * gib), signal()), {
    message: 'Swap use is high and loading this model would leave too little free memory. Close unused apps or, if Image Generation is idle, choose Unload next to it in Models. Then try again.', reasonCode:'memory'});
  assert.deepEqual(short.log, []);
});

test('cold Chat reports a recent rise even with ample memory and waits for a manual retry', async () => {
  for (const mac of [mac24(20.16,{swapUsedGb:2.618,swapRising:true}),mac24(7.5,{swapUsedGb:6.5,swapRising:true})]) {
    await assert.rejects(mac.runtime.open(approved('chat', 6.786 * gib), signal()), {
      message: 'This computer’s swap use rose quickly in the last minute. Wait a minute, then try again.', reasonCode:'memory'});
    assert.equal(mac.samples(),1);
    assert.deepEqual(mac.log,[]);
  }
});

test('cold Chat never reports a recent rise if that check is disabled', async () => {
  const mac=mac24(7.5,{swapUsedGb:6.5,swapRising:true,disableRise:true});
  await assert.rejects(mac.runtime.open(approved('chat36',3.6*gib),signal()), {
    message:/Swap use is high.*too little free memory.*Unload.*Models/, reasonCode:'memory'});
  assert.deepEqual(mac.log,[]);
});

// 206 review F4: "too large" in the load uses the same rule as Models "Fits" (model + reserve > installed memory).
test('206 F4: a 21 GB model on a 24 GB Mac is "too large", as on the Models page, not "not enough memory"', async () => {
  const mac = mac24(23);
  await assert.rejects(mac.runtime.open(approved('big21', 21 * gib), signal()), {reasonCode: 'too-large'});
  assert.deepEqual(mac.log, []);
  await (await mac.runtime.open(approved('fits19', 19 * gib), signal())).release();
  assert.deepEqual(mac.log, ['load fits19']);
  await mac.runtime.stop();
});

test('cold-load Stop skips the grace period but blocks reuse until the worker exits', async () => {
  const log:string[] = [], grace:Array<number|undefined> = [];
  const controller = new AbortController();
  let entered!: () => void, exit!: () => void, rejectLoad!: (error:Error) => void;
  const loading = new Promise<void>(resolve => { entered = resolve; });
  const exited = new Promise<void>(resolve => { exit = resolve; });
  const runtime = createRoleModelRuntime({
    primary:provider(approved('primary'),log,true),
    makeProvider(model) {
      const worker = provider(model, log);
      if (model.id !== 'first') return worker;
      return {...worker,
        load: () => new Promise((_,reject) => { rejectLoad = reject; entered(); }),
        async stop(ms?:number) {
          grace.push(ms);
          rejectLoad(new Error('load interrupted'));
          await exited;
          return worker.stop();
        },
      };
    },
    sample:async()=>({headroomGb:10,policy:{heavyWorkAllowed:true,optionalLoadHeadroomGb:2,emergencyReserveGb:2}} as RamPoliceStatus),
    async retireCoding() {},
  });
  const opening = runtime.open(approved('first'),controller.signal);
  await loading;
  controller.abort(new Error('cancel first'));
  const cancelled = assert.rejects(opening, /cancel first/);
  const next = runtime.open(approved('next'),signal());
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.deepEqual(log,[]);
  exit();
  await cancelled;
  const lease = await next;
  await lease.release();
  await runtime.stop();
  assert.equal(grace[0],0);
  assert.deepEqual(log,['stop first','stop first','load next','stop next']); // abort and existing retirement check
});

test('cancellation during final model validation cannot hand out a stopped provider', async () => {
  const {runtime,log} = environment();
  const controller = new AbortController();
  let checks = 0;
  const model = approved('first',gib,async () => {
    if (++checks === 2) controller.abort(new Error('cancel validation'));
  });
  await assert.rejects(runtime.open(model,controller.signal),/cancel validation/);
  const lease = await runtime.open(approved('next'),signal());
  await lease.release();
  await runtime.stop();
  assert.ok(log.includes('stop first'));
  assert.ok(log.includes('load next'));
});

test('Stop while retiring the old Coding engine cannot lease the hot primary', async () => {
  const primary = approved('primary'), log:string[] = [];
  const controller = new AbortController();
  const runtime = createRoleModelRuntime({
    primary:provider(primary,log,true),
    makeProvider:model => provider(model,log),
    sample:async()=>({headroomGb:10,policy:{heavyWorkAllowed:true,optionalLoadHeadroomGb:2,emergencyReserveGb:2}} as RamPoliceStatus),
    async retireCoding() {
      await new Promise<void>(resolve=>setImmediate(resolve));
      controller.abort(new Error('cancel coding switch'));
    },
  });
  const original = await runtime.open(approved('previous'),signal(),true);
  await original.release();
  await assert.rejects(runtime.open(primary,controller.signal,true),/cancel coding switch/);
  const retry = await runtime.open(primary,signal(),true);
  await retry.release();
  await runtime.stop();
  assert.ok(!log.includes('stop primary'));
});
