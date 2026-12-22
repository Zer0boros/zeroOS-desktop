/** L1: in-lease readiness revalidation alone (supervisor.ts startPrivateAccess). Actual Supervisor, fake transport/provider. No services/models. */
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'preview-lease-revalidate-'));process.env.HOME=home;
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});const noop=async()=>{};
let modelStarts=0;
stub('modelProvider',{localMlxProvider:{status:()=>({state:'stopped',loaded:false}),start:async()=>{modelStarts++;throw Error('services-only must not start models');},load:async()=>{modelStarts++;throw Error('services-only must not load models');},stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const supervisor=await import('./supervisor.js'),marker=await import('./stateIntegrity.js');
test('L1 readiness lost while the lease is preparing refuses before transport start; controls guard keeps passing',async t=>{
 t.after(()=>fs.rm(home,{recursive:true,force:true}));const root=path.join(home,'ZeroOS');await (await import('./config.js')).writeConfig({dataRoot:root});assert.equal((await (await import('./dataRoot.js')).create(root)).ok,true);
 let transportStarts=0,running=false,checks=0;supervisor.bindPrivateAccess({selected:false,start:async()=>{transportStarts++;running=true;},stop:async()=>{running=false;},running:()=>running});
 assert.equal(supervisor.status().lifecycle,'off');
 // The controls guard (ready()/binding latch) stays green on every call, so only Supervisor's in-lease validate() can refuse.
 const pending=supervisor.startPrivateAccess(()=>{checks++;});
 assert.equal(checks,1,'pre-lease validation ran; lease preparation is now pending');
 supervisor.stop(); // Readiness flips: settled OFF is no longer true while prepare() is in flight.
 await assert.rejects(pending,{message:'Private access requires a settled OFF preview.'},'in-lease revalidation must refuse');
 assert.equal(transportStarts,0,'zero transport starts after readiness was lost during lease preparation');assert.equal(running,false);
 assert.equal(checks,1,'refusal came from Supervisor readiness, not the controls guard');
 await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off','Stop settles, proving the lease was released');assert.equal(marker.hasUnsealedCurrentSession(),false);assert.equal(modelStarts,0);
 await supervisor.startPrivateAccess(()=>{checks++;});assert.equal(transportStarts,1,'fresh admission after Stop still works (lease not leaked)');
 supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(running,false);
});
