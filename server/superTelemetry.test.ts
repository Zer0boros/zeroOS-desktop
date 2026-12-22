import assert from 'node:assert/strict';
import test from 'node:test';
import type {IdentityStore} from './identity.js';
import {activityPage, superActivityPage, redactLogMessage, buildSuperTelemetry, modelBasename, type TelemetryDeps} from './superTelemetry.js';

const NOW=1_800_000_000_000;
const rec=(i:number,kind:string,target:string,actor='local-admin',result='confirmed')=>({id:'a'+i,at:new Date(NOW-i*1000).toISOString(),actor,kind,target,result});
function store(activity:ReturnType<typeof rec>[]):IdentityStore{
  return {accounts:[{id:'studio',template:'Mac admin',displayName:'Admin'},{id:'user-a',template:'User',displayName:'Ann',remote:{credentials:[],invitations:[]}}],activity} as unknown as IdentityStore;
}

test('activity: metadata only, closed kinds and titles, newest first, cursor pages', ()=>{
  const s=store([rec(9,'remote-access-changed','user-a: invite'),rec(8,'remote-access-changed','user-a: cancel'),rec(7,'remote-access-changed','user-a: approve'),
    rec(6,'remote-access-changed','user-a: decline'),rec(5,'remote-access-changed','user-a: block'),rec(4,'remote-access-changed','user-a: unblock'),
    rec(3,'remote-access-changed','user-a: revoke-sessions'),rec(2,'remote-sign-in-refused','user-a','system','refused'),rec(1,'signed-out','local-admin'),rec(0,'remote-access-changed','user-zz: something "SECRET NOTE TEXT"')]);
  const p=activityPage(s,undefined,4);
  assert.deepEqual(p.entries.map(e=>e.kind),['other','signed-out','sign-in-refused','sessions-ended']);
  assert.equal(p.entries[0].detail,'Someone','unknown targets never echo raw target text');
  assert.equal(p.entries[2].detail,'Ann');assert.equal(p.entries[2].at,NOW-2000);assert.equal(p.nextCursor,'4');
  const p2=activityPage(s,'4',4);assert.deepEqual(p2.entries.map(e=>e.kind),['unblocked','blocked','declined','approved']);
  const p3=activityPage(s,'8',4);assert.deepEqual(p3.entries.map(e=>e.kind),['invite-cancelled','invite-created']);assert.equal(p3.nextCursor,null);
  assert.doesNotMatch(JSON.stringify([p,p2,p3]),/SECRET NOTE|user-zz|something/);
  assert.throws(()=>activityPage(s,'-1'),/cursor/);assert.throws(()=>activityPage(s,'1e3'),/cursor/);
});

test('activity: a cleared ZER0 pairing is never shown as a sign-out (Owner L310)', ()=>{
  const p=activityPage(store([rec(0,'pairing-cleared','host-session-1')]),undefined);
  assert.deepEqual(p.entries.map(e=>[e.kind,e.title]),[['other','Access changed']]);
});

test('activity for Super: registered people only (Mac admin and Mac rows withheld)', ()=>{
  const s=store([rec(2,'remote-access-changed','user-a: approve'),rec(1,'signed-out','local-admin'),rec(0,'remote-access-changed','approve credential')]);
  assert.deepEqual(superActivityPage(s,undefined).entries.map(e=>e.detail),['Ann']);
});

test('log redaction: quoted text, paths, emails, URLs and knowledge source names/paths are removed', ()=>{
  const m=redactLogMessage('Restore failed for "Ann diary.txt" at /Users/x/zeroOS/data/knowledge/sources/Q3 Payroll.pdf because ann@example.invalid https://zeroos.home.arpa/x Q3 Payroll.pdf Payroll',['Q3 Payroll.pdf','knowledge/sources/Q3 Payroll.pdf']);
  assert.doesNotMatch(m,/Ann diary|Users|Payroll\.pdf|ann@|https:/);assert.match(m,/^Restore failed for/);
  // A bare source name with no quotes, path or extension is removed by the sensitive-term pass alone.
  const bare=redactLogMessage('indexed Tax Notes 2025 and Q3 Payroll in 2 ms',['Tax Notes 2025','Q3 Payroll']);
  assert.doesNotMatch(bare,/Tax Notes|Payroll/);assert.equal(bare,'indexed [redacted] and [redacted] in 2 ms');
});

test('telemetry for Super: closed projection, no paths, no free-text runtime errors, logs redacted', async ()=>{
  const deps:TelemetryDeps={now:()=>NOW,
    supervisor:()=>({lifecycle:'active',acceptingAIRequests:true,recovery:{state:'idle',reason:'SECRET REASON'},sessionMarkerPath:'/Users/x/marker',
      runtime:{state:'ready',runtime:'mlx-lm',model:'qwen-test',modelPath:'/Users/x/models/qwen',loaded:true,reasoningAvailable:true,visionAvailable:false,imageAvailable:false,contextWindowTokens:32768,error:'SECRET ERROR',diagnostic:'SECRET DIAG',lastGenerationTps:41.5,lastInferencePeakGb:12.25}}) as never,
    ram:()=>({totalGb:64,usedGb:30,headroomPct:50,pressureLevel:'normal',platform:'darwin'}) as never,
    storage:async()=>({devices:[{name:'Ann Private Disk',mountPoint:'/Volumes/Ann',health:'verified',summary:{peakTemperatureC:41}},{name:'B',mountPoint:'/Volumes/B',health:'reported',summary:{peakTemperatureC:null}}]}) as never,
    logs:async()=>[{id:'l1',at:'2026-10-30T18:00:00Z',source:'SUPERVISOR',level:'ERROR',message:'Import of "Q3 Payroll.pdf" failed'}],
    sensitiveTerms:async()=>['Q3 Payroll.pdf'],
    identity:()=>store([rec(0,'remote-access-changed','user-a: approve')])};
  const t=await buildSuperTelemetry(deps);
  assert.deepEqual(t.status,{lifecycle:'active',acceptingAIRequests:true,recovery:'idle',health:'ok'});
  assert.deepEqual(t.model,{state:'ready',loaded:true,model:'qwen-test',contextWindowTokens:32768,lastGenerationTps:41.5,lastInferencePeakGb:12.25});
  assert.deepEqual(t.system,{ram:{totalGb:64,usedGb:30,headroomPct:50,pressureLevel:'normal'},storage:{devices:2,health:['verified','reported'],peakTemperatureC:41}});
  assert.equal(t.activity[0].kind,'approved');
  const json=JSON.stringify(t);
  assert.doesNotMatch(json,/SECRET|\/Users|\/Volumes|Ann Private|Payroll/);
});

test('telemetry degrades honestly when sources are unavailable', async ()=>{
  const t=await buildSuperTelemetry({now:()=>NOW,supervisor:()=>null,ram:()=>null,storage:async()=>{throw Error('x');},logs:async()=>{throw Error('y');},sensitiveTerms:async()=>[],identity:()=>null});
  assert.deepEqual(t.status,{lifecycle:'unknown',acceptingAIRequests:false,recovery:'unknown',health:'degraded'});
  assert.equal(t.model,null);assert.deepEqual(t.system,{ram:null,storage:null});assert.deepEqual(t.logs,[]);assert.deepEqual(t.activity,[]);
});

test('A decision 5 (20:55): no disconnect-device activity kind ships in RB3', async ()=>{
  const src=(await import('node:fs')).readFileSync(new URL('./superTelemetry.ts',import.meta.url),'utf8')+(await import('node:fs')).readFileSync(new URL('../shared/contracts/helper2Rb3.ts',import.meta.url),'utf8');
  assert.doesNotMatch(src.replace(/\/\/[^\n]*/g,''),/'device-disconnected'/);
});

const minimal = (over: Partial<TelemetryDeps>): TelemetryDeps => ({now: () => NOW, supervisor: () => null, ram: () => null, storage: async () => null,
  logs: async () => [{id: 'l1', at: '2026-10-30T18:00:00Z', source: 'KNOWLEDGE', level: 'INFO', message: 'indexed Notes Q3.md in 2 ms'}],
  sensitiveTerms: async () => ['Notes Q3.md'], identity: () => null, ...over});
test('review M-2: when the Knowledge source list cannot be read, logs are withheld (fail closed)', async () => {
  const t = await buildSuperTelemetry(minimal({sensitiveTerms: async () => { throw Error('knowledge store unreadable'); }}));
  assert.deepEqual(t.logs, []); assert.equal(t.logsWithheld, true);
  assert.doesNotMatch(JSON.stringify(t), /Notes Q3/);
  const sync = await buildSuperTelemetry(minimal({sensitiveTerms: (() => { throw Error('sync throw'); }) as never}));
  assert.deepEqual(sync.logs, []); assert.equal(sync.logsWithheld, true);
  const ok = await buildSuperTelemetry(minimal({}));
  assert.equal(ok.logsWithheld, false); assert.equal(ok.logs.length, 1); assert.doesNotMatch(JSON.stringify(ok), /Notes Q3/);
});
test('review L-6: Super telemetry shows only the model basename, never a path', async () => {
  const sup = (model: unknown) => () => ({lifecycle: 'active', acceptingAIRequests: true, recovery: {state: 'idle'}, runtime: {state: 'ready', model, loaded: true}}) as never;
  for (const [raw, want] of [['/Users/ann/models/Qwen3-8B-4bit', 'Qwen3-8B-4bit'], ['C:\\models\\llama\\gguf-q4', 'gguf-q4'], ['mlx-community/Qwen3-8B', 'Qwen3-8B'], ['qwen-test', 'qwen-test'], ['/Users/ann/models/', 'models'], ['/', null], [42, null]] as const) {
    const t = await buildSuperTelemetry(minimal({supervisor: sup(raw)}));
    assert.equal(t.model?.model, want, String(raw));
  }
  assert.doesNotMatch(JSON.stringify(await buildSuperTelemetry(minimal({supervisor: sup('/Users/ann/models/Q')}))), /\/Users|ann/);
});
test('review N-4: model basename strips a query or fragment, trims, keeps a closed character set, refuses dot names and bare home folders', () => {
  for (const [raw, want] of [
    ['/models/Qwen3-8B-4bit?token=abc#frag', 'Qwen3-8B-4bit'], ['https://host.example/m/Qwen3-8B.gguf#sha', 'Qwen3-8B.gguf'], ['  /models/Qwen3-8B  ', 'Qwen3-8B'], ['/models/ Qwen3 ', 'Qwen3'],
    ['llama-3.1+instruct_q4', 'llama-3.1+instruct_q4'], ['?only-a-query', null], ['#', null],
    ['/models/.', null], ['/models/..', null], ['..', null], ['/models/...', null],
    ['/models/Qwen 3 8B', null], ['/models/Qwén3', null], ['/models/<b>x</b>', null], ['/models/a;rm -rf', null], ['/models/a\u0000b', null],
    ['/Users/ann', null], ['/Users/ann/', null], ['/home/ann', null], ['C:\\Users\\ann', null], ['/USERS/ann', null], ['~ann', null], ['~', null], ['file:///Users/ann', null],
    ['/Users/ann/Qwen3-8B', 'Qwen3-8B'], ['/home/ann/models/Qwen3', 'Qwen3'], ['x'.repeat(200), 'x'.repeat(128)],
  ] as const) assert.equal(modelBasename(raw), want, JSON.stringify(raw));
});

test('review D2 (N-4 leftover): Windows profile folders, including Documents and Settings, never reveal the person', () => {
  for (const [raw, want] of [
    ['C:\\Documents and Settings\\ann', null], ['C:\\Documents and Settings\\ann\\', null], ['c:/documents and settings/ann', null],
    ['C:\\Documents  and\tSettings\\ann', null], ['C:\\DOCUMENTS AND SETTINGS\\ann', null], ['\\\\srv\\Users\\ann', null],
    ['C:\\Users\\ann\\', null], ['D:\\Users\\ann', null],
    ['C:\\Documents and Settings\\ann\\models\\Qwen3-8B', 'Qwen3-8B'], ['C:\\Users\\ann\\models\\Qwen3.gguf', 'Qwen3.gguf'],
  ] as const) assert.equal(modelBasename(raw), want, JSON.stringify(raw));
});


test('monitor extension is additive, closed, sampled and available without log disclosure', async () => {
  const deps = minimal({now: () => NOW, sensitiveTerms: async () => {throw Error('withheld');},
    ram: () => ({totalGb: 24, usedGb: 14, headroomPct: 41.7, pressureLevel: 'normal',
      history: [{performance: {at: NOW - 20000, values: {cpuActivityPct: 25, gpuTemperatureC: 37, secret: 'PRIVATE'}}}]} as never),
    supervisor: () => ({lifecycle: 'ready', acceptingAIRequests: true, recovery: {state: 'idle'},
      runtime: {state: 'ready', loaded: true, model: '/Users/ann/models/Main', activeMode: 'image',
        visionLoaded: false, visionModel: '/models/Vision', imageLoaded: true, imageModel: '/models/Image', secret: 'PROMPT'}} as never)});
  const t = await buildSuperTelemetry(deps);
  assert.equal(t.version, 1);
  assert.deepEqual(t.system.ram, {totalGb: 24, usedGb: 14, headroomPct: 41.7, pressureLevel: 'normal'});
  assert.equal(t.system.performance?.metrics.cpuActivityPct?.value, 25);
  assert.equal(t.system.performance?.metrics.cpuActivityPct?.stale, true);
  assert.equal(t.system.performance?.metrics.cpuActivityPct?.observedAt, NOW - 20000);
  assert.deepEqual(t.workloads, {at: NOW, activeMode: 'image', models: [
    {capability: 'chat', loaded: true, model: 'Main'}, {capability: 'vision', loaded: false, model: 'Vision'}, {capability: 'image', loaded: true, model: 'Image'}]});
  assert.equal(t.logsWithheld, true);
  assert.doesNotMatch(JSON.stringify(t), /PRIVATE|PROMPT|Users|secret/);
});
test('old providers omit extension and unknown model/activity observations are never invented', async () => {
  const t = await buildSuperTelemetry(minimal({supervisor: () => ({lifecycle: 'ready', acceptingAIRequests: true, recovery: {state: 'idle'},
    runtime: {state: 'ready', loaded: false, model: 'Main', activeMode: '/Users/PRIVATE'}})}));
  assert.equal('performance' in t.system, false);
  assert.equal(t.workloads?.activeMode, null);
  assert.equal(t.workloads?.models.length, 1);
  assert.doesNotMatch(JSON.stringify(t), /PRIVATE/);
});
