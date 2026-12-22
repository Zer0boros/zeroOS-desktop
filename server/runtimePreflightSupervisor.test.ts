// PRODUCT-04: Supervisor integration of the runtime preflight, synthetic HOME only.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import sync, {type PathLike} from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

const home = await fs.mkdtemp(path.join(os.tmpdir(), "p04-supervisor-"));
process.env.HOME = home;
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
const noop = async () => {};
let runtimeState: "stopped" | "ready" = "stopped"; let starts = 0; let loads = 0; let stickyReady = false;
let noModel = false;
let confirmFixtureLoad = false;
const runtime = () => runtimeState === "ready"
  ? { state: "ready", loaded: !noModel, reasoningAvailable: !noModel, model: noModel ? "" : "synthetic", runtime: "synthetic" }
  : { state: "stopped", loaded: false, reasoningAvailable: false, model: "synthetic", runtime: "synthetic" };
stub("modelProvider", { localMlxProvider: { status: runtime, start: async () => { starts++; runtimeState = "ready"; return runtime(); }, load: async () => { loads++; if (noModel) throw new Error("Synthetic fixture has no model weights."); return runtime(); }, stop: async () => { if (!stickyReady) runtimeState = "stopped"; return { state: "stopped", loaded: false }; }, cancel: noop } });
stub("ramPolice", { sample: async () => ({ totalGb: 32, pressureLevel: "normal", swap: { usedGb: 0 } }), ensureMonitor: async () => ({ totalGb: 32, pressureLevel: "normal", swap: { usedGb: 0 } }), stopMonitor: noop });
stub("semanticRecall", { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop });
stub("storageTelemetry", { storageTelemetry: { start: noop, stop: noop, close: noop } });
const supervisor = await import("./supervisor.js");
const marker = await import("./stateIntegrity.js");
const { writeConfig } = await import("./config.js");
const { ordinaryOperations } = await import("./ordinaryOperations.js");
const { PREFLIGHT_MESSAGES, REQUIRED_PACKAGES } = await import("./runtimePreflight.js");
const root = path.join(home, "ZeroOS");
test.after(() => fs.rm(home, { recursive: true, force: true }));

async function provision() {
  // Keep the actual filesystem checks. Inject only the interpreter result, so the
  // isolated fixture needs neither a nested sandbox nor a host Python installation.
  const version = "3.12";
  const dir = path.join(root, "runtime/mlx"); await fs.mkdir(path.join(dir, "bin"), { recursive: true });
  const python = path.join(dir, "bin/python");
  await fs.writeFile(python, "#!/bin/sh\nexit 99\n", { mode: 0o700 });
  await fs.writeFile(path.join(dir, "pyvenv.cfg"), `version = ${version}\n`);
  supervisor.setRuntimePreflightDepsForTests({
    runProbe: async (target, _args, options) => {
      assert.equal(target, python);
      assert.equal(options.cwd, dir);
      return { kind: "ok", stdout: JSON.stringify({ v: [3, 12], venv: true, missing: [] }) };
    },
  });
  const site = path.join(dir, `lib/python${version}/site-packages`);
  for (const pkg of REQUIRED_PACKAGES) { await fs.mkdir(path.join(site, pkg), { recursive: true }); await fs.writeFile(path.join(site, pkg, "__init__.py"), ""); }
}

test("missing runtime fails at System before session marking or any model start; api.log/recovery.log redacted", async (t) => {
  await writeConfig({ dataRoot: root });
  const data = await import('./dataRoot.js');
  assert.equal((await data.create(root)).ok, true);
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  supervisor.start(); await supervisor.waitForCurrentTransition();
  const status = supervisor.status();
  assert.equal(status.lifecycle, "startup_failed");
  assert.equal(status.bootStages[1].name, "System");
  assert.equal(status.bootStages[1].state, "failed");
  assert.equal(status.bootStages[1].message, PREFLIGHT_MESSAGES.MLX_RUNTIME_NOT_PROVISIONED);
  assert.equal(status.message, PREFLIGHT_MESSAGES.MLX_RUNTIME_NOT_PROVISIONED);
  assert.ok(status.bootStages.slice(2).every((stage) => stage.state === "pending"), "no later stage ran");
  assert.equal(starts + loads, 0, "no model start/load attempted");
  const session = await fs.readFile(marker.sessionMarkerPath(), "utf8").catch(() => null);
  assert.ok(session === null || !/"state":"running"/.test(session), "session not marked running");
  const failure = lines.filter((line) => /runtime_preflight_failed|startup_failed/.test(line));
  assert.equal(failure.length, 2, lines.join("\n"));
  assert.match(failure[0], /^\[startup\] runtime_preflight_failed \S+ interpreter=legacy-default class=MLX_RUNTIME_NOT_PROVISIONED .*warnings=MLX_RUNTIME_ROOT_LEGACY_DEFAULT$/);
  assert.match(failure[1], /^\[startup\] startup_failed \S+ stage=System class=MLX_RUNTIME_NOT_PROVISIONED$/);
  for (const line of lines) assert.ok(!line.includes(home), `no absolute path in log: ${line}`);
  // Ordinary admission stays closed after startup failure (Backup's lease path cannot open).
  assert.equal(ordinaryOperations.acquire(), null);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const recovery = await fs.readFile(marker.recoveryLogPath(), "utf8");
  assert.match(recovery, /Supervisor startup failed · System · MLX_RUNTIME_NOT_PROVISIONED/);
  assert.ok(!recovery.includes(home));
  // A repeated Start re-checks quickly and stays truthful, still without a model start.
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "startup_failed");
  assert.equal(starts + loads, 0);
  assert.equal((await marker.inspectPreviousSession()).kind, 'first_run');
  supervisor.stop();
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off', supervisor.status().message);
  assert.equal((await marker.inspectPreviousSession()).kind, 'clean');
});

test("healthy: provisioned runtime passes preflight and startup reaches READY unchanged", async (t) => {
  await provision();
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  supervisor.start(); await supervisor.waitForCurrentTransition();
  const status = supervisor.status();
  assert.equal(status.lifecycle, "ready", JSON.stringify(status.bootStages));
  assert.match(status.bootStages[1].message, / · AI runtime prerequisites verified$/);
  assert.equal(starts, 1);
  assert.ok(lines.some((line) => /^\[startup\] runtime_preflight_ok \S+ interpreter=legacy-default probed=true python=\d+\.\d+ warnings=MLX_RUNTIME_ROOT_LEGACY_DEFAULT$/.test(line)), lines.join("\n"));
  assert.ok(!lines.some((line) => line.includes("startup_failed")));
  supervisor.stop(); await supervisor.waitForCurrentTransition();
});

test("a stopped-then-removed runtime is still caught: runBoot stops the worker before System", async (t) => {
  runtimeState = "ready";
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  await fs.rm(path.join(root, "runtime"), { recursive: true, force: true });
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "startup_failed");
  assert.ok(lines.some((line) => /runtime_preflight_failed .*class=MLX_RUNTIME_NOT_PROVISIONED/.test(line)));
  supervisor.stop();
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off', supervisor.status().message);
});

test("provider that still reports ready (existing stubbed suites' shape): preflight skipped, READY unchanged", async (t) => {
  stickyReady = true; runtimeState = "ready";
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  supervisor.start(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "ready");
  assert.ok(lines.some((line) => /^\[startup\] runtime_preflight_skipped \S+ reason=worker_ready$/.test(line)));
  assert.doesNotMatch(supervisor.status().bootStages[1].message, /prerequisites/);
  supervisor.stop(); await supervisor.waitForCurrentTransition();
});

test("FR T1: provisioned runtime and empty Model Library reaches guided READY without attempting any load", async (t) => {
  stickyReady = false;
  runtimeState = "stopped";
  noModel = true;
  t.after(async () => {
    await supervisor.waitForCurrentTransition();
    if (supervisor.status().lifecycle === "ready") {
      supervisor.stop();
      await supervisor.waitForCurrentTransition();
    }
    noModel = false;
  });
  await provision();
  const loadCount = loads;
  const { prepareStartupChat, observeTextReadiness } = await import("./roleModels.js");
  const observationBarrier: { wait?: () => Promise<void> } = {};
  supervisor.bindModelSelectionLifecycle({
    prepareStartupChat: async (signal,checkSelection) => {
      if (!confirmFixtureLoad) return prepareStartupChat(signal);
      assert.equal(supervisor.canAcceptAIRequests(),false);
      const {createRoleModelRuntime} = await import('./roleModels.js');
      const {createAIRuntime} = await import('./mlxRuntime.js');
      const {spawn} = await import('node:child_process');
      const {fileURLToPath} = await import('node:url');
      const role = createRoleModelRuntime({
        primary:(await import('./modelProvider.js')).localMlxProvider,
        sample:async()=>({headroomGb:24,policy:{heavyWorkAllowed:true,optionalLoadHeadroomGb:2}} as import('./ramPolice.js').RamPoliceStatus),
        retireCoding:noop,
        makeProvider(model){
          const fixture=fileURLToPath(new URL('./mlxTransportFixture.py',import.meta.url));
          const worker=createAIRuntime({approvedModel:{
            model:model.name,modelPath:model.modelPath,modelSnapshot:model.modelSnapshot,
            modelFingerprint:model.modelFingerprint,locatorKind:model.locatorKind},
            exists:()=>true,spawn:(()=>spawn('/usr/bin/python3',['-B',fixture,'--fixture-first-run','--private-model-channel'],{
              env:{PATH:'/usr/bin:/bin',PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'},
              stdio:['pipe','pipe','pipe','pipe'],
            })) as unknown as typeof spawn});
          return {id:'local-mlx',load:worker.loadAIRuntime,stop:worker.stopAIRuntime,
            status:worker.getAIRuntimeStatus,getCodingModelIdentity:worker.getCodingModelIdentity} as import('./modelProvider.js').ModelProvider;
        },
      });
      try { return await prepareStartupChat(signal,checkSelection,role.open); }
      finally {await role.stop();}
    },
    observeTextReadiness: async () => {
      const current = await observeTextReadiness();
      await observationBarrier.wait?.();
      return current;
    },
    stopWorkers:noop, cancelTester:noop, recoverTester:noop,
  });
  const { getModelAssignments } = await import("./modelLibrary.js");
  assert.deepEqual(getModelAssignments(), { chat: null, coding: null, research: null });
  supervisor.start();
  await supervisor.waitForCurrentTransition();
  const status = supervisor.status();
  assert.equal(loads - loadCount, 0, "Start attempted a weight load despite the empty library");
  assert.equal(status.lifecycle, "ready", JSON.stringify(status.bootStages));
  const runtimeStage = status.bootStages[7];
  assert.equal(runtimeStage.state, "waiting");
  assert.match(runtimeStage.message, /No local Chat model is selected/);
  assert.equal(status.bootStages[8].state, "waiting");
  assert.equal(status.bootStages[9].message, "Reasoning can be checked after the Chat model loads.");
  const ready = await supervisor.runtimeAvailabilityV2();
  assert.deepEqual(ready.service, {lifecycle: 'ready', admission: 'open'});
  assert.equal(ready.chat.selection, 'unset');
  assert.equal(ready.chat.readiness, 'waiting');
  assert.equal(ready.reasoning, 'unknown');
  assert.equal(ready.tester, 'idle');
  assert.equal((await supervisor.contentRuntimeAvailability()).runtime.loaded, false);
  assert.equal((await supervisor.contentRuntimeAvailability()).acceptingAIRequests, false);

  let entered!: () => void, finish!: () => void;
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { finish = resolve; });
  observationBarrier.wait = async () => { entered(); await held; };
  const inflight = supervisor.runtimeAvailabilityV2();
  await arrived;
  const release = supervisor.reserveModelTester();
  finish();
  try {
    const testing = await inflight;
    assert.deepEqual(testing.service, {lifecycle: 'active', admission: 'closed'});
    assert.equal(testing.tester, 'active');
    assert.equal(testing.chat.selection, 'unknown', 'facts captured before the reservation cannot be published');
    assert.equal((await supervisor.runtimeAvailabilityV2()).chat.readiness, 'unknown');
  } finally { release(); }

});

test('authenticated first Open, busy refusal, writable-volume worker load after save and replay in the public route',async t=>{
  const {createHash} = await import('node:crypto');
  const {writeFixture,syntheticVariant} = await import('./firstRunModel.fixture.js');
  const {handleModelLibrary} = await import('./routes/modelLibrary.js');
  const {TRUSTED_UI_ORIGIN} = await import('./requestGuard.js');
  const {getModelAssignments} = await import('./modelLibrary.js');
  const {configFilePath} = await import('./config.js');
  const revision='c'.repeat(40);
  const hub=path.join(home,'hub'),directory=path.join(hub,'models--fixture--chat','snapshots',revision);
  await writeFixture(directory,'Synthetic Chat');
  const row=await syntheticVariant(directory,revision);
  const raw=Buffer.from(JSON.stringify({schema:1,variants:[row]}));
  const env = {
    HF_HUB_CACHE:hub,ZEROOS_RELEASE_MODEL_VARIANTS_BYTES:raw.toString('base64'),
    ZEROOS_RELEASE_MODEL_VARIANTS_SHA256:createHash('sha256').update(raw).digest('hex'),
  };
  for (const [k,v] of Object.entries(env)) {
    const prior=process.env[k];process.env[k]=v;
    t.after(()=>{if(prior===undefined)delete process.env[k];else process.env[k]=prior;});
  }
  await provision();
  for (const [pkg,version] of [['mlx','0.32.4'],['mlx_lm','0.32.2']]) {
    const dist=path.join(root,'runtime/mlx/lib/python3.12/site-packages',pkg+'-'+version+'.dist-info');
    await fs.mkdir(dist,{recursive:true});
    await fs.writeFile(path.join(dist,'METADATA'),'Name: '+pkg+'\nVersion: '+version+'\n');
  }
  supervisor.start();await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle,'ready');
  t.after(async()=>{confirmFixtureLoad=false;supervisor.stop();await supervisor.waitForCurrentTransition();});
  const file=path.join(path.dirname(configFilePath()),'model-library.json');
  const admin={sessionId:'fixture-admin',check(){}};
  async function post(body:Record<string,unknown>, admitted=true) {
    let code=0;
    let payload: {data?: import('../shared/contracts/modelLibrary.js').FirstRunResult} = {};
    assert.equal(await handleModelLibrary({
      url:new URL('http://127.0.0.1:8787/model-library'),req:{method:'POST',headers:{origin:TRUSTED_UI_ORIGIN}},
      res:{},checkUploadAdmission(){},modelLibraryAdminAdmission:admitted ? admin : undefined,
      readJson:async()=>body,sendJson(_:unknown,status:number,value:typeof payload){code=status;payload=value;},
    } as unknown as import('./routes/types.js').RouteContext),true);
    return {code,data:payload.data};
  }
  assert.equal((await post({action:'offer'},false)).code,403);
  const {code,data:offer}=await post({action:'offer'});
  assert.equal(code,200);assert.ok(offer?.state==='offer',JSON.stringify(offer));
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  const request={action:'confirm-offer',offerId:offer.offerId,digest:offer.digest};
  assert.ok(supervisor.beginAIRequest('synthetic work'));
  try {assert.equal((await post(request)).code,409);} finally {supervisor.endAIRequest();}
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  confirmFixtureLoad=true;
  assert.deepEqual(await post(request),{code:200,data:{state:'saved',chat:'ready'}});
  assert.deepEqual(getModelAssignments(),{chat:offer.chat.id,coding:offer.chat.id,research:null});
  const bytes=await fs.readFile(file);
  assert.equal((await post(request)).code,409);
  assert.deepEqual(await fs.readFile(file),bytes);
  assert.equal(supervisor.canAcceptAIRequests(),true);
});


test('failed preflight Stop keeps its original workspace on a retry after a seal failure', async () => {
  stickyReady = false;
  runtimeState = 'stopped';
  await fs.rm(path.join(root, 'runtime'), {recursive: true, force: true});
  supervisor.start();
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'startup_failed');
  const rename = sync.renameSync.bind(sync);
  let failSeal = true;
  const fault = mock.method(sync, 'renameSync', (from: PathLike, to: PathLike) => {
    if (failSeal && to === marker.sessionMarkerPath() && JSON.parse(sync.readFileSync(from, 'utf8')).state === 'clean') {
      failSeal = false;
      throw Error('Synthetic clean marker rename failure');
    }
    rename(from, to);
  });
  try { supervisor.stop(); await supervisor.waitForCurrentTransition(); }
  finally { fault.mock.restore(); }
  assert.equal(supervisor.status().lifecycle, 'recovery');
  const dirty = await fs.readFile(marker.sessionMarkerPath(), 'utf8');
  assert.equal(JSON.parse(dirty).state, 'running');
  const displaced = root + '-original';
  await fs.rename(root, displaced);
  try {
    const data = await import('./dataRoot.js');
    assert.equal((await data.create(root)).ok, true);
    supervisor.stop(); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'recovery');
    assert.equal(await fs.readFile(marker.sessionMarkerPath(), 'utf8'), dirty);
  } finally {
    await fs.rm(root, {recursive: true, force: true});
    await fs.rename(displaced, root);
  }
  supervisor.stop(); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off', supervisor.status().message);
});
