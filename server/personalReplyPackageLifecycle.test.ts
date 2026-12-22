/** Real Supervisor/marker and fake model/resource only; no process or service. */
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import test,{mock} from 'node:test';
const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'reply-lifecycle-'));process.env.HOME=home;
const noop=async()=>{};let loads=0;
const runtime=()=>({state:'ready',loaded:true,reasoningAvailable:true,model:'synthetic',runtime:'synthetic'});
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});
stub('modelProvider',{localMlxProvider:{status:runtime,start:async()=>runtime(),load:async()=>{loads++;return runtime();},stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});
stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const supervisor=await import('./supervisor.js'),marker=await import('./stateIntegrity.js'),{writeConfig}=await import('./config.js'),{create}=await import('./dataRoot.js');
test('reply-selected model-first Start preserves recovery and owns one transport through clean Stop',async()=>{
 const root=path.join(home,'ZeroOS');await writeConfig({dataRoot:root});assert.equal((await create(root)).ok,true);
 let running=false,starts=0,checks=0;
 supervisor.bindPrivateAccess({selected:true,start:async()=>{running=true;starts++;},stop:async()=>{running=false;},running:()=>running});
 const preview={personalReplies:true,assertCurrent:()=>{checks++;}};
 await supervisor.preparePreviewManagementSession(preview);
 assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8').catch(()=>null),null,'reply-selected management must not dirty OFF before model Start');
 await assert.rejects(supervisor.startPrivateAccess(()=>{},true),/ready/i,'reply transport cannot start while models are OFF');assert.equal(starts,0);
 supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'ready','same process must reach real Supervisor READY after preview entry');assert.ok(loads>0,'real model boot path consumed the inert provider');
 await assert.rejects(supervisor.startPrivateAccess(),/OFF/i,'old preview transport does not acquire READY authority');
 await assert.rejects(supervisor.startPrivateAccess(()=>{throw Error('session ended');},true),/session ended/);assert.equal(starts,0,'ended admission refuses transport');
 await supervisor.startPrivateAccess(()=>{checks++;},true);assert.equal(starts,1);assert.equal(running,true);assert.equal(marker.hasUnsealedCurrentSession(),true);
 supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');assert.equal(running,false);assert.equal(JSON.parse(await fs.readFile(marker.sessionMarkerPath(),'utf8')).state,'clean');
 // Prior-session dirt remains the ordinary explicit Recovery path, never adopted.
 const dirty=JSON.stringify({schemaVersion:1,state:'running',sessionId:'previous-process',updatedAt:'2026-01-01T00:00:00.000Z'});await fs.writeFile(marker.sessionMarkerPath(),dirty);
 await supervisor.preparePreviewManagementSession(preview);supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');
 await assert.rejects(supervisor.startPrivateAccess(()=>{},true),/ready/i);assert.equal(starts,1);assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8'),dirty,'old dirty marker remains byte-identical');assert.ok(checks>=3);
});
test.after(async()=>fs.rm(home,{recursive:true,force:true}));
