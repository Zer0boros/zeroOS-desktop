/** Actual Supervisor lifecycle, fake transport/provider boundaries. No services/models. */
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'preview-off-stop-'));process.env.HOME=home;
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});const noop=async()=>{};
let modelStarts=0;
stub('modelProvider',{localMlxProvider:{status:()=>({state:'stopped',loaded:false}),start:async()=>{modelStarts++;throw Error('services-only must not start models');},load:async()=>{modelStarts++;throw Error('services-only must not load models');},stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const supervisor=await import('./supervisor.js'),marker=await import('./stateIntegrity.js');
test('OFF services-only start followed by real Supervisor Stop retires and seals; no model READY',async t=>{
 t.after(()=>fs.rm(home,{recursive:true,force:true}));const root=path.join(home,'ZeroOS');await (await import('./config.js')).writeConfig({dataRoot:root});assert.equal((await (await import('./dataRoot.js')).create(root)).ok,true);
 let running=false,stops=0,checks=0,failRetirement=false;supervisor.bindPrivateAccess({selected:false,start:async()=>{running=true;},stop:async()=>{stops++;if(failRetirement)throw Error('synthetic retirement failure');running=false;},running:()=>running});
 assert.equal(supervisor.status().lifecycle,'off');await supervisor.startPrivateAccess(()=>{checks++;});assert.equal(checks,2,'guard checked before and after marker preparation');assert.equal(running,true);assert.equal(supervisor.status().lifecycle,'off');assert.equal(modelStarts,0);assert.equal(marker.hasUnsealedCurrentSession(),true);
 supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(running,false,'real OFF Stop must retire private transport');assert.ok(stops>=1,'selection metadata must not gate retirement');assert.equal(supervisor.status().lifecycle,'off');assert.equal(marker.hasUnsealedCurrentSession(),false,'owned valid session must seal');assert.equal(modelStarts,0);
 await supervisor.startPrivateAccess();failRetirement=true;
 const {handleTransitions}=await import('./routes/lifecycle.js');let reply:unknown;
 await handleTransitions({req:{method:'POST'} as import('node:http').IncomingMessage,res:{} as import('node:http').ServerResponse,url:new URL('http://127.0.0.1:8787/lifecycle/stop?wait=terminal'),readJson:async()=>({}),sendJson:(_r,_s,b)=>{reply=b;},sessionSecret:'synthetic',streamUpload:async()=>0});
 assert.equal(supervisor.status().lifecycle,'recovery','failed retirement must not claim OFF');assert.equal(running,true);assert.equal(marker.hasUnsealedCurrentSession(),true,'failed retirement must retain unsealed marker');
 // rb3-r5 v2: the client half (createPersonalPreviewApi) is gone with delta-clean A8; the server half above stays.
 void reply;assert.equal(modelStarts,0);

});
