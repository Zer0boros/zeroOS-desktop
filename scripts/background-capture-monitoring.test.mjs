import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
const require=createRequire(import.meta.url);
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = require(source + '/node_modules/typescript');
const hashes = {};
async function fixture(outcome, hardware='measured') {
  const intervals = new Map(), deadlines = new Map(); let sequence = 0;
  const counts = {ram:0,hardware:0,storage:0,virtualWrites:0};
  let backupState = 'idle';
  const shared = {
    process:{platform:'darwin',env:{},pid:99999}, AbortController, performance, Date,
    console:{error(){throw Error('unexpected diagnostics');}},
    setInterval(fn,ms){const token={id:++sequence,ms,unref(){}};intervals.set(token,fn);return token;},
    clearInterval(token){intervals.delete(token);},
    setTimeout(fn,ms){const token={id:++sequence,ms};deadlines.set(token,fn);return token;},
    clearTimeout(token){deadlines.delete(token);},
  };
  function load(name, mocks) {
    const file=source+'/server/'+name+'.ts', text=fs.readFileSync(file,'utf8');
    hashes[name]=crypto.createHash('sha256').update(text).digest('hex');
    const code=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
    const module={exports:{}};
    const context=vm.createContext({...shared,module,exports:module.exports,require(id){if(!(id in mocks))throw Error('unmocked import: '+id);return mocks[id];}});
    vm.runInContext(code,context,{filename:file,timeout:1000});return module.exports;
  }
  const ops=load('ordinaryOperations',{
    './identitySelection.js':{requiredIdentityBinding:()=>null},
    './stateIntegrity.js':{markSessionRunning:()=>{throw Error('unexpected OFF marker access');}},
  });
  const ordinary=ops.ordinaryOperations;ordinary.open('running');ordinary.openBackground();
  const osMock={totalmem:()=>24*1024**3,freemem:()=>16*1024**3,arch:()=> 'arm64',homedir:()=>'/synthetic'};
  const performanceTelemetry=load('performanceTelemetry',{});
  // Fresh-install preferences on the synthetic 24 GiB Mac: Adaptive limits from the real shared defaults table.
  const runtimeContract=load('../shared/contracts/runtimePreferences',{});
  const ramView={ram:{totalGb:24,adaptive:true,limits:runtimeContract.defaultRamLimits(24),defaults:runtimeContract.defaultRamLimits(24)},imageIdleUnloadEnabled:true};
  const ram=load('ramPolice',{
    './performanceTelemetry.js':performanceTelemetry,
    './parallelReplies.js':{observeParallelReplyMemory:()=>{}},
    './runtimePreferences.js':{getRuntimePreferences:async()=>ramView,getCachedRuntimePreferences:()=>ramView},
    '../shared/contracts/runtimePreferences.js':runtimeContract,
    'node:os':osMock,'node:fs':{existsSync:()=>hardware!=='absent'},'./ordinaryOperations.js':ops,
    './modelProvider.js':{localMlxProvider:{status:()=>({loaded:false,model:'synthetic'})}},
    './confirmedCommand.js':{confirmedCommand:async command=>{
      if(command==='/opt/homebrew/bin/macmon'){counts.hardware++;if(hardware==='failed')throw Error('synthetic sensor failure');return {stdout:JSON.stringify({cpu_active_ratio:.25,gpu_active_ratio:.5,temp:{cpu_temp_avg:38,gpu_temp_avg:37},memory:{ram_total:24*1024**3,ram_usage:12*1024**3}})};}
      if(command==='/usr/bin/memory_pressure'){counts.ram++;return {stdout:'System-wide memory free percentage: 66%'};}
      if(command==='/usr/sbin/sysctl')return {stdout:'total = 0M used = 0M free = 0M'};
      throw Error('unexpected mock command');}},
  });
  const io={readFile:async()=>{throw Error('synthetic absent state');},mkdir:async()=>{},writeFile:async()=>{counts.virtualWrites++;},rename:async()=>{}};
  const config=async()=>({dataRoot:'/synthetic/data'});
  const inventory=async()=>({available:true,source:'diskutil',message:null,volumes:[]});
  const backup=()=>({state:backupState,backupName:null,startedAt:null,finishedAt:null});
  const storageModule=load('storageTelemetry',{
    'node:crypto':crypto,'node:fs/promises':io,'node:path':path,'node:os':osMock,'./ordinaryOperations.js':ops,
    './confirmedCommand.js':{confirmedCommand:async()=>{throw Error('unexpected default command');}},
    './dataRoot.js':{acquireDataRootMutation:()=>()=>{}},'./config.js':{readConfig:config},
    './volumes.js':{listVolumes:inventory,isAttachedUserVolume:()=>false},
    './backup.js':{backup:{peek:backup}},'./smartctl.js':{readSmartctl:async()=>{throw Error('unexpected smart probe');}},
  });
  const storage=storageModule.createStorageTelemetry({platform:'darwin',resolveConfig:config,volumeInventory:inventory,backupStatus:backup,run:async()=>{counts.storage++;return '';}});
  async function flush(){for(let n=0;n<50;n++)await Promise.resolve();}
  async function tick(){for(const fn of [...intervals.values()])fn();await flush();}
  await ram.ensureMonitor();await storage.start();assert.equal(intervals.size,2);
  const sampled=ram.status();
  if(hardware==='measured'){assert.equal(sampled.history.at(-1).performance.values.cpuActivityPct,25);assert.equal(sampled.history.at(-1).performance.values.ramUsedGiB,12);}
  else {assert.equal(sampled.history.at(-1).performance,undefined);assert.equal(sampled.temperature.source,'unavailable');}
  assert.equal(sampled.headroomPct,66,'hardware memory does not replace RAM admission headroom');
  if(hardware==='measured'){assert.equal(sampled.temperature.cpuC,38);assert.equal(sampled.temperature.gpuC,37);}
  const reads=counts.hardware;ram.status();ram.status();assert.equal(counts.hardware,reads,'cached HTTP reads never resample');
  await tick();const before={...counts};assert.equal(before.ram,2);assert.equal(before.storage,2);
  const beforeEpoch=ordinary.backgroundGeneration();
  const owner=ordinary.acquire(), held=outcome==='timeout'?ordinary.acquire():null;
  const gate=ordinary.beginCapture(owner);assert.ok(gate);
  if(outcome==='timeout') {
    const wait=gate.drain(5).then(()=>{throw Error('unexpected drain');},e=>e.message);
    for(const fn of [...deadlines.values()])fn();
    assert.equal(await wait,'Ordinary operations did not drain before the backup capture deadline.');
  } else await gate.drain();
  gate.release();owner.release();held?.release();
  const afterEpoch=ordinary.backgroundGeneration();assert.equal(afterEpoch,beforeEpoch);
  assert.ok(ordinary.isBackgroundCurrent(afterEpoch));assert.ok(ordinary.isBackgroundCurrent(beforeEpoch));
  await tick();await tick();const afterCapture={...counts};assert.equal(afterCapture.ram,before.ram+2,'RAM periodic samples resume');assert.equal(afterCapture.storage,before.storage+2,'storage periodic samples resume');
  await ram.ensureMonitor();await storage.start();const afterEnsure={...counts};
  assert.equal(afterEnsure.ram,afterCapture.ram+1);assert.equal(afterEnsure.storage,afterCapture.storage+1);
  await tick();assert.equal(counts.ram,afterEnsure.ram+1);assert.equal(counts.storage,afterEnsure.storage+1);
  backupState='running';await storage.refresh();const afterStateChange={...counts};
  await tick();assert.equal(counts.storage,afterStateChange.storage+1);assert.equal(counts.ram,afterStateChange.ram+1);
  const incidentalRearm={...counts};
  ram.stopMonitor();storage.close();await ram.ensureMonitor();await storage.start();
  const beforeRestartTick={...counts};await tick();
  assert.equal(counts.ram,beforeRestartTick.ram+1);assert.equal(counts.storage,beforeRestartTick.storage+1);
  ram.stopMonitor();storage.close();assert.equal(intervals.size,0);assert.equal(ordinary.hasWork(),false);
  assert.equal(counts.hardware,hardware==='absent'?0:counts.ram,'at most one hardware read per existing sample');
  return {capture:outcome,beforeEpoch,afterEpoch,before,afterCapture,afterEnsure,incidentalRearm,afterExplicitMonitorRestart:{...counts}};
}
for(const outcome of ['success','timeout'])for(const hardware of ['measured','absent','failed'])test(`actual RAM and storage timers resume after capture ${outcome}, sensor ${hardware}`,async()=>{await fixture(outcome,hardware);});
