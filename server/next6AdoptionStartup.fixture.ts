// Fresh-process actual Supervisor caller with synthetic model/telemetry only.
import assert from 'node:assert/strict';
import {mock} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
const stub=(name:string,exports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{exports} as unknown as Parameters<typeof mock.module>[1]);
const noop=async()=>{},runtime=()=>({state:'ready',loaded:true,reasoningAvailable:true,model:'synthetic',runtime:'synthetic'});
stub('modelProvider',{localMlxProvider:{status:runtime,start:async()=>runtime(),load:async()=>runtime(),stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});
stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const supervisor=await import('./supervisor.js'),{readConfig}=await import('./config.js'),{validateLifecycleIntegrity}=await import('./lifecycleIntegrity.js');
const root=(await readConfig()).dataRoot;
if(process.argv[2]==='recover'){
 const marker=await import('./stateIntegrity.js');await fs.mkdir(path.dirname(marker.sessionMarkerPath()),{recursive:true});await fs.writeFile(marker.sessionMarkerPath(),JSON.stringify({schemaVersion:1,state:'running',sessionId:'prior-process',updatedAt:'2026-01-01T00:00:00.000Z'}));
 supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');
 supervisor.recover();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().recovery.state,'complete',JSON.stringify(supervisor.status()));assert.equal(supervisor.status().recovery.checks[3].state,'ready');
 supervisor.stop();await supervisor.waitForCurrentTransition();
}else{
 supervisor.start();await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().bootStages[3].state,'ready',JSON.stringify(supervisor.status()));
 supervisor.stop();await supervisor.waitForCurrentTransition();
}
assert.equal(JSON.parse(await fs.readFile(path.join(root,'projects/index.json'),'utf8')).schemaVersion,Number(process.argv[3]??5));
await validateLifecycleIntegrity(root);console.log('PASS actual Supervisor '+process.argv[2]+' resumed existing selection in a fresh process');
