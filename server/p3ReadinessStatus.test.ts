/** M5 status (box, synthetic): Supervisor reports the phone link as ready only when the child READY frame says so. No services/models. */
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-readiness-status-'));process.env.HOME=home;
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});const noop=async()=>{};
stub('modelProvider',{localMlxProvider:{status:()=>({state:'stopped',loaded:false}),start:noop,load:noop,stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const supervisor=await import('./supervisor.js');const {combinePrivateAccess}=await import('./privateAccessGroup.js');
test('Supervisor phone link status: configured/starting/failed are never ready; only the frame makes it ready; failure copy is plain',async t=>{
 t.after(()=>fs.rm(home,{recursive:true,force:true}));
 let value:'configured'|'starting'|'ready'|'failed'='configured',failure:((reason?:'p3-unavailable')=>void)|undefined;
 const legacy={start:noop,stop:noop,running:()=>false};
 const p3={start:noop,stop:noop,running:()=>true,readiness:()=>value,onFailure(fn:(reason?:'p3-unavailable')=>void){failure=fn;}};
 supervisor.bindPrivateAccess(combinePrivateAccess(legacy,p3 as never));
 for(const state of ['configured','starting','failed'] as const){value=state;assert.equal(supervisor.status().phoneLink,state);assert.notEqual(supervisor.phoneLinkReadiness(),'ready');}
 value='ready';assert.equal(supervisor.status().phoneLink,'ready');
 value='failed';failure?.();assert.equal(supervisor.status().phoneLink,'failed');
 const message=supervisor.status().message;assert.equal(message,"Phone connection isn't working. Contact your Admin.");
 for(const word of ['Mac','device','iPhone','macOS','passkey'])assert.equal(message.includes(word),false,word);
});
