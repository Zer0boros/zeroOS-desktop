/** 69169 lane-3 follow-up: the Supervisor's "Phone connection isn't working" line is not left behind after the phone
 *  link is READY again (a successful Restart). Synthetic resources; no services, models or network. */
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-restart-banner-'));process.env.HOME=home;
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});const noop=async()=>{};
stub('modelProvider',{localMlxProvider:{status:()=>({state:'stopped',loaded:false}),start:noop,load:noop,stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const supervisor=await import('./supervisor.js');const {combinePrivateAccess}=await import('./privateAccessGroup.js');
const P3_LINE="Phone connection isn't working. Contact your Admin.";
test('FU2 banner: a p3 failure shows the line; READY again (Restart) restores the previous message; a new failure shows it again',async t=>{
 t.after(()=>fs.rm(home,{recursive:true,force:true}));
 let value:'configured'|'starting'|'ready'|'failed'='ready',failure:((reason?:'p3-unavailable')=>void)|undefined;
 const legacy={start:noop,stop:noop,running:()=>false};
 const p3={start:noop,stop:noop,running:()=>true,readiness:()=>value,onFailure(fn:(reason?:'p3-unavailable')=>void){failure=fn;}};
 supervisor.bindPrivateAccess(combinePrivateAccess(legacy,p3 as never));
 const normal=supervisor.status().message;assert.notEqual(normal,P3_LINE);
 value='failed';failure?.();assert.equal(supervisor.status().message,P3_LINE,'the failure line is shown');
 value='starting';assert.equal(supervisor.status().message,P3_LINE,'still shown while the fresh generation starts');
 value='ready';assert.equal(supervisor.status().phoneLink,'ready');
 assert.equal(supervisor.status().message,normal,'READY again: the stale failure line is gone');
 assert.equal(supervisor.status().message,normal,'and it stays gone');
 value='failed';failure?.();assert.equal(supervisor.status().message,P3_LINE,'a new failure shows it again');
 value='ready';assert.equal(supervisor.status().message,normal);
});
