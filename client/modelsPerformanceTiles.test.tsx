// t2079 (69170): Models page tiles 'GPU activity' (%) and 'System power' (W) from the existing RAM Police poll.
// The poll (/ram-police/status) already carries system.performance samples in history[].performance; no new route.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const NOW=Date.parse('2026-11-12T20:00:00.000Z');
const sample=(at:number,values:Record<string,unknown>)=>({at:new Date(at).toISOString(),totalGb:32,headroomGb:10,usedGb:22,policyPressurePct:60,swapUsedGb:0,swapDeltaGb:0,swapRisingFast:false,level:'normal',performance:{at,values}});
const visible=(h:string)=>h.replace(/<[^>]*>/g,' ').replaceAll('&#x27;',"'").replace(/\s+/g,' ').trim();
const BANNED=/\bMac\b|macOS|\bdevices?\b|\bOwner\b|Studio|iPhone|zeroos(phone)?\.app/i;

test('t2079: reads the newest valid GPU activity and system power from the poll history',async()=>{
 const {readModelsPerformance}=await import('../src/lib/zeroos/modelsPerformance');
 const r=readModelsPerformance({history:[sample(NOW-12_000,{gpuActivityPct:30,systemPowerWatts:18.44}),sample(NOW-3_000,{gpuActivityPct:42.5})]} as never,NOW);
 assert.deepEqual(r.gpu,{value:42.5,at:NOW-3_000,stale:false});assert.deepEqual(r.power,{value:18.44,at:NOW-12_000,stale:false});
 const bad=readModelsPerformance({history:[sample(NOW-1_000,{gpuActivityPct:101,systemPowerWatts:-1}),sample(NOW-500,{gpuActivityPct:Number.NaN,systemPowerWatts:'9'}),sample(NOW-200,{systemPowerWatts:20_000})]} as never,NOW);
 assert.equal(bad.gpu,null);assert.equal(bad.power,null,'invalid values never show');
 assert.deepEqual(readModelsPerformance(null,NOW),{gpu:null,power:null});
 assert.deepEqual(readModelsPerformance({history:[{at:'x'}]} as never,NOW),{gpu:null,power:null},'older servers without performance');
 const old=readModelsPerformance({history:[sample(NOW-15_001,{gpuActivityPct:5})]} as never,NOW);assert.equal(old.gpu?.stale,true,'15 s stale rule');
 assert.equal(readModelsPerformance({history:[sample(NOW-15_000,{gpuActivityPct:5})]} as never,NOW).gpu?.stale,false);
 assert.equal(readModelsPerformance({history:[sample(NOW+5_000,{gpuActivityPct:5})]} as never,NOW).gpu,null,'a future sample is not used');
});

test('t2079: GPU activity and System power tiles show the value, "—" when missing, and the age; stale is muted (Design r2-copy)',async()=>{
 const {PerformanceTiles}=await import('../src/components/zeroos/models/PerformanceTiles');
 const live=visible(renderToStaticMarkup(createElement(PerformanceTiles,{ram:{history:[sample(NOW-3_000,{gpuActivityPct:42.5,systemPowerWatts:18.44})]} as never,now:NOW})));
 assert.match(live,/GPU activity 43% Updated 3s ago/);assert.match(live,/System power 18\.4 W Updated 3s ago/);
 const stale=visible(renderToStaticMarkup(createElement(PerformanceTiles,{ram:{history:[sample(NOW-20_000,{gpuActivityPct:7,systemPowerWatts:9})]} as never,now:NOW})));
 assert.match(stale,/GPU activity 7% Updated 20s ago/);assert.match(stale,/System power 9\.0 W Updated 20s ago/);
 const staleHtml=renderToStaticMarkup(createElement(PerformanceTiles,{ram:{history:[sample(NOW-20_000,{gpuActivityPct:7,systemPowerWatts:9})]} as never,now:NOW}));
 const liveHtml=renderToStaticMarkup(createElement(PerformanceTiles,{ram:{history:[sample(NOW-3_000,{gpuActivityPct:7,systemPowerWatts:9})]} as never,now:NOW}));
 assert.equal(staleHtml.match(/<p class="[^"]*text-2xl[^"]*text-muted[^"]*" data-stale="true">/g)?.length,2,'a stale value is visually muted');
 assert.equal(liveHtml.match(/text-2xl[^"]*text-muted/g),null,'a fresh value is not muted');
 const none=visible(renderToStaticMarkup(createElement(PerformanceTiles,{ram:null,now:NOW})));
 assert.match(none,/GPU activity — Waiting for the sensor/);assert.match(none,/System power — Waiting for the sensor/);
 for(const t of [live,stale,none]){assert.doesNotMatch(t,BANNED);assert.doesNotMatch(t,/Stale|From the system sensor/);}
});

test('the legacy non-admin Models view retains its authorized performance tiles',()=>{
 const ws=fs.readFileSync('src/components/zeroos/workspace.tsx','utf8');
 const i=ws.indexOf('export function ModelsView('),view=ws.slice(i,ws.indexOf('\nexport function',i+10));
 assert.match(view,/<Panel><Meta>Temperature<\/Meta>[\s\S]*?<\/Panel>\s*<PerformanceTiles ram=\{ram\} now=\{now\} \/>\s*<\/div>/,'in the tile row, right after Temperature');
 assert.match(view,/access !== "admin" && <div[^>]+>[\s\S]*?<PerformanceTiles[^>]+\/>\s*<\/div>}/);
 assert.match(view,/access === "admin" \? <Button[^\n]+setNav\("overview"\)/);
 assert.match(view,/getRamPoliceStatus\(\)/);
 const helper=fs.readFileSync('src/lib/zeroos/modelsPerformance.ts','utf8')+fs.readFileSync('src/components/zeroos/models/PerformanceTiles.tsx','utf8');
 assert.doesNotMatch(helper,/fetch\(|\/status\/telemetry|127\.0\.0\.1/,'no new request; reads the poll it is given');
});

test('r2-copy2: the Models System memory sublabel is just the total (no macOS, no System unified memory)',()=>{
 const ws=fs.readFileSync('src/components/zeroos/workspace.tsx','utf8');
 const i=ws.indexOf('export function ModelsView('),view=ws.slice(i,ws.indexOf('\nexport function',i+10));
 assert.match(view,/<Meta>System memory<\/Meta>[\s\S]*?\{ram \? `\$\{ram\.totalGb\.toFixed\(1\)\} GB total` : "Waiting for RAM Police"\}/);
 assert.doesNotMatch(view,/unified memory/);
 assert.doesNotMatch(view,/macOS|\bMac\b/);
});

test('Admin hardware history uses measured extrema, actual timestamps and gaps', async () => {
 const {systemPerformance, HISTORY_MS} = await import('../src/lib/zeroos/systemPerformance');
 const history = [
   sample(NOW - HISTORY_MS - 1, {cpuActivityPct: 99}),
   sample(NOW - 40_000, {cpuActivityPct: 35, systemPowerWatts: 7}),
   sample(NOW - 35_000, {cpuActivityPct: 0}),
   sample(NOW - 5_000, {cpuActivityPct: 62, systemPowerWatts: -1}),
   sample(NOW + 1, {cpuActivityPct: 100}),
 ].reverse();
 const metrics = systemPerformance(history as never, NOW);
 const cpu = metrics.find(m => m.key === 'cpuActivityPct')!;
 assert.deepEqual([cpu.low, cpu.high, cpu.last.value, cpu.stale], [0, 62, 62, false]);
 assert.deepEqual(cpu.points.map(p => p.value), [35, 0, null, 62]);
 const watts = metrics.find(m => m.key === 'systemPowerWatts')!;
 assert.deepEqual([watts.low, watts.high, watts.last.at, watts.stale], [7, 7, NOW - 40_000, true]);
 assert.ok(metrics.some(m => m.key === 'swapUsedGb' && m.last.value === 0));
 assert.ok(!metrics.some(m => m.key === 'gpuActivityPct'));
 const invalidStamp = sample(NOW, {cpuActivityPct: 82});
 const malformed = {...invalidStamp, performance: {values: invalidStamp.performance.values}};
 assert.ok(!systemPerformance([malformed] as never, NOW).some(m => m.key === 'cpuActivityPct'));
});

test('System Overview renders measured hardware, labelled ranges and observation age', async () => {
 const {PerformanceHistory} = await import('../src/components/zeroos/system/PerformanceHistory');
 const html = (history: unknown[]) => visible(renderToStaticMarkup(createElement(PerformanceHistory, {history: history as never, now: NOW})));
 const output = html([sample(NOW - 30_000, {gpuActivityPct: 17.2, systemPowerWatts: 21}), sample(NOW - 1000, {gpuActivityPct: 36})]);
 assert.match(output, /Last 10 minutes/);
 assert.match(output, /GPU activity 36 % Updated 1s ago.*Min 17.2 % · Max 36 %/);
 assert.match(output, /System power 21 W Last observed 30s ago/);
 assert.doesNotMatch(output, /CPU temperature/);
 assert.equal(html([]), '');
 const overview = fs.readFileSync('src/components/zeroos/system/Overview.tsx', 'utf8');
 assert.match(overview, /<PerformanceHistory history=\{ram.history\}/);
});

test('Overview shows observed memory headroom for different devices and pressures, including zero', async () => {
 const {PerformanceHistory} = await import('../src/components/zeroos/system/PerformanceHistory');
 for (const totalGb of [8, 24, 48, 96, 256, 512]) {
   const history = [totalGb / 2, 0].map((headroomGb, i) => ({
     ...sample(NOW - (1 - i) * 5_000, {}), totalGb, usedGb: totalGb - headroomGb, headroomGb,
   }));
   const html = visible(renderToStaticMarkup(createElement(PerformanceHistory, {history: history as never, now: NOW})));
   assert.ok(html.includes(`Estimated memory headroom 0 GiB Updated 0s ago −10 min Now Min 0 GiB · Max ${totalGb / 2} GiB`), `${totalGb} GiB device`);
 }
 const missing = {...sample(NOW, {}), headroomGb: undefined};
 const html = visible(renderToStaticMarkup(createElement(PerformanceHistory, {history: [missing] as never, now: NOW})));
 assert.doesNotMatch(html, /Estimated memory headroom/);
});

test('Overview Last model reply shows one completed direct-MLX reply with scope and units, never a stale or invented figure', async () => {
 const {ModelReplies} = await import('../src/components/zeroos/system/ModelReplies');
 const {lastModelReply} = await import('../src/lib/zeroos/modelReplies');
 const at = NOW - 90_000, clock = new Date(at).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'});
 const html = (runtime: unknown, unavailable = 'Supervisor · Unavailable before a successful read') =>
  visible(renderToStaticMarkup(createElement(ModelReplies, {runtime: runtime as never, unavailable})));
 const base = {state: 'ready', runtime: 'mlx-lm', model: 'synthetic', loaded: true};
 const measured = html({...base, lastReplyAt: at, lastGenerationTps: 31.46, lastInferencePeakGb: 7.254});
 assert.ok(measured.includes(`Last model reply Measured once when the reply finished. Not a live reading. Direct MLX · finished ${clock}`), measured);
 assert.match(measured, /Generation speed 31\.5 tok\/s Tokens per second while this reply was written/);
 assert.match(measured, /Peak memory 7\.25 GiB MLX worker during this reply, not whole-Mac memory/);
 assert.match(measured, /oMLX \(ZER0 Coding\) does not report speed or peak memory to this overview\. Each Coding run shows its own speeds in ZER0\./);
 assert.doesNotMatch(measured, /did not report every figure/);
 const parallel = html({...base, lastReplyAt: at});
 assert.match(parallel, /Generation speed Not measured .*Peak memory Not measured .*Parallel Chat replies report neither; images report no speed\./);
 assert.doesNotMatch(parallel, /tok\/s|GiB/, 'an unmeasured reply shows no number');
 assert.match(html({...base, lastReplyAt: at, lastGenerationTps: 0, lastInferencePeakGb: Number.NaN}), /Generation speed Not measured .*Peak memory Not measured/);
 const none = html(base);
 assert.match(none, /Direct MLX · no reply has finished since zeroOS started/);
 assert.doesNotMatch(none, /Generation speed|Peak memory|tok\/s/);
 const older = html({...base, lastGenerationTps: 40, lastInferencePeakGb: 9});
 assert.doesNotMatch(older, /40\.0 tok\/s|9\.00 GiB/, 'figures without the time of their reply may be carried over, so they are not shown');
 const down = html(null);
 assert.match(down, /Supervisor · Unavailable before a successful read/);
 assert.doesNotMatch(down, /Direct MLX ·|tok\/s|GiB|Not measured/);
 assert.equal(lastModelReply({lastReplyAt: -1, lastGenerationTps: 5}), null);
 const overview = fs.readFileSync('src/components/zeroos/system/Overview.tsx', 'utf8');
 assert.match(overview, /<PerformanceHistory history=\{ram\.history\} now=\{Date\.now\(\)\} \/>\}\s*<details\b[^>]*>\s*<summary\b[^>]*>Recorded tokens\b/, 'token usage follows hardware history');
 assert.match(overview, /<\/details>\s*<ModelReplies\s+runtime=\{runtime\}/, 'last reply follows token usage and uses the current runtime');
 assert.doesNotMatch(overview, /lastGenerationTps|Throughput|ram\?\.runtime\./, 'one source (Supervisor runtime), no RAM Police fallback that could be older');
 const ws = fs.readFileSync('src/components/zeroos/workspace.tsx', 'utf8');
 assert.match(ws, /const throughput = runtime \? runtime\.lastGenerationTps : ram\?\.runtime\.lastGenerationTps;/, 'Models uses RAM Police only when the Supervisor runtime is absent');
});

test('dashboard engine has separate responsive measurements, clock and states in the approved panel', async () => {
 const {ModelReplies} = await import('../src/components/zeroos/system/ModelReplies');
 const render = (codingInference: unknown, runtime: unknown = null) => renderToStaticMarkup(createElement(ModelReplies,
   {runtime: runtime as never, unavailable: 'Direct runtime unavailable', codingInference: codingInference as never, now: NOW}));
 const reading = {state: 'observed', observedAt: NOW - 5_000, weightsBytes: 9 * 2 ** 30, ceilingBytes: 200 * 2 ** 30,
   slots: {reserved: 2, waiting: 1, limit: 3}};
 const shown = render({status: 'ready', engine: reading});
 assert.match(shown, /sm:grid-cols-2/);
 assert.match(visible(shown), /oMLX · Coding engine.*Checked 5s ago.*Model weights.*9.00 GiB.*200.00 GiB effective ceiling.*2 of 3 in use · 1 waiting/);
 assert.doesNotMatch(visible(shown), /tok\/s|Generation speed|Peak memory/);
 const mlx = {state:'ready',runtime:'mlx-lm',model:'synthetic',loaded:true,lastReplyAt:NOW,lastGenerationTps:45,lastInferencePeakGb:1};
 assert.match(visible(render({status:'ready',engine:reading},mlx)), /45.0 tok\/s.*1.00 GiB.*9.00 GiB/);
 assert.match(visible(render({status:'ready', engine:{...reading, observedAt:NOW-17_000}})), /Last observed 17s ago/);
 for (const status of ['unavailable','stopped','starting','retiring','retirement-unconfirmed','backoff']) {
   assert.doesNotMatch(visible(render({status,engine:reading})), /GiB|waiting for a slot|of 3 in use|Checked/i);
 }
 assert.match(visible(render({status:'ready',engine:{state:'loading',observedAt:NOW}})), /Loading/);
 assert.doesNotMatch(visible(render({status:'ready',engine:{...reading, observedAt:NOW+1000}})), /GiB|Checked/);
 assert.match(visible(render({status:'ready',engine:{...reading, weightsBytes:null, ceilingBytes:null}})), /Not reported.*Effective ceiling not reported/);
 assert.doesNotMatch(visible(render({status:'ready'})), /oMLX · Coding engine/);
});

test('dashboard engine is opt-in on the existing Overview status request', async () => {
  const {getSupervisorStatus} = await import('../src/lib/zeroos/lifecycleApi');
  const calls: string[] = [], original = globalThis.fetch;
  globalThis.fetch = async input => {
    const target = new URL(String(input));
    calls.push(target.pathname + target.search);
    return Response.json({});
  };
  try {
    await getSupervisorStatus();
    await getSupervisorStatus(undefined, 'overview');
    assert.deepEqual(calls, ['/lifecycle/status', '/lifecycle/status?codingEngine=1']);
  } finally { globalThis.fetch = original; }
});
