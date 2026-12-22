/** Actual Supervisor/configuration owner; disposable root and synthetic resources/models only. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {combinePrivateAccess} from './privateAccessGroup.js';
import type {PrivateTransportFailure,PrivateTransportResource} from './privateTransport.js';
const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-lifecycle-'));process.env.HOME=home;
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});const noop=async()=>{};
let modelStarts=0;
stub('modelProvider',{localMlxProvider:{status:()=>({state:'stopped',loaded:false}),start:async()=>{modelStarts++;throw Error('No model authorized');},load:async()=>{modelStarts++;throw Error('No model authorized');},stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const supervisor=await import('./supervisor.js'),marker=await import('./stateIntegrity.js');
let current:PrivateTransportResource,observe:((reason?:PrivateTransportFailure)=>void)|undefined;
// Replace only fixture resource doubles between cases; Supervisor itself is imported once.
supervisor.bindPrivateAccess({selected:true,start:()=>current.start(),stop:()=>current.stop(),running:()=>current?.running()??false,onFailure(fn){observe=fn;}});
function held(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
function select(){
 const calls:string[]=[];
 const child=(name:string)=>{let live=false,failed:((reason?:PrivateTransportFailure)=>void)|undefined;const value:PrivateTransportResource={selected:true,start:async()=>{calls.push(name+' start');live=true;},stop:async()=>{calls.push(name+' stop');live=false;},running:()=>live,onFailure(fn){failed=fn;}};return {value,lose(){live=false;failed?.();},live:()=>live};};
 const legacy=child('legacy'),p3=child('p3');current=combinePrivateAccess(legacy.value,p3.value);current.onFailure?.(reason=>observe?.(reason));return {calls,legacy,p3,group:current};
}
test('paired access follows actual OFF lease, config, Stop and signal ownership',{timeout:30000},async t=>{
 t.after(()=>fs.rm(home,{recursive:true,force:true}));const root=path.join(home,'ZeroOS');await (await import('./config.js')).writeConfig({dataRoot:root});assert.equal((await (await import('./dataRoot.js')).create(root)).ok,true);
 await t.test('P3 loss leaves legacy live and full Stop seals both',async()=>{
  const f=select();await supervisor.startPrivateAccess();assert.deepEqual(f.calls,['legacy start','p3 start']);assert(marker.hasUnsealedCurrentSession());f.p3.lose();assert(f.legacy.live());assert.equal(supervisor.status().message,"Phone connection isn't working. Contact your Admin.");assert.equal(supervisor.status().lifecycle,'off');
  await assert.rejects(supervisor.withStoppedHostConfiguration(async()=>{}),/stopped private transport/);
  supervisor.stop();await supervisor.waitForCurrentTransition();assert.deepEqual(f.calls.slice(2),['legacy stop','p3 stop']);assert.equal(supervisor.status().lifecycle,'off');assert.equal(marker.hasUnsealedCurrentSession(),false);await assert.rejects(f.group.start());
 });
 await t.test('Stop cancels held legacy startup before lease drain and never starts P3',async()=>{
  const f=select(),entered=held(),release=held();f.legacy.value.start=async()=>{f.calls.push('legacy start');entered.resolve();await release.promise;};f.legacy.value.stop=async()=>{f.calls.push('legacy stop');release.resolve();};
  const start=supervisor.startPrivateAccess(),rejected=assert.rejects(start);await entered.promise;supervisor.stop();assert.deepEqual(f.calls,['legacy start','legacy stop','p3 stop']);await rejected;await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');assert.equal(marker.hasUnsealedCurrentSession(),false);
 });
 await t.test('approved connection publication follows both retirements',async()=>{
  const f=select();await supervisor.startPrivateAccess();let published=0,authorized=false;const stop=f.p3.value.stop;f.p3.value.stop=async()=>{assert(authorized);await stop();};
  await supervisor.withStoppedHostConfiguration({kind:'private-connection',authorize:async()=>{authorized=true;return {check:async()=>{},consumeBeforeRetirement(){},published(){},publish:async()=>{assert.deepEqual(f.calls.slice(2),['legacy stop','p3 stop']);assert.equal(f.group.running(),false);published++;}};}});
  assert.equal(published,1);supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(marker.hasUnsealedCurrentSession(),false);
 });
 await t.test('pending cleanup stays busy even when neither child is running',async()=>{
  const f=select(),release=held();f.p3.value.stop=async()=>{f.calls.push('p3 stop');await release.promise;};const stop=f.group.stop();assert(f.group.running());let published=false;
  await assert.rejects(supervisor.withStoppedHostConfiguration(async()=>{published=true;}),/stopped private transport/);assert.equal(published,false);release.resolve();await stop;assert.equal(f.group.running(),false);
 });
 await t.test('rejected startup cannot admit function-form configuration before positive retirement',async()=>{
  const f=select();f.legacy.value.start=async()=>{throw Error('synthetic start left custody');};await assert.rejects(supervisor.startPrivateAccess());assert.equal(f.legacy.live(),false);assert.equal(f.p3.live(),false);
  await assert.rejects(supervisor.withStoppedHostConfiguration(async()=>{throw Error('must not reach publication');}),/stopped private transport/);await f.group.stop();supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(marker.hasUnsealedCurrentSession(),false);
 });
 for(const name of ['legacy','p3'] as const)await t.test(name+' retirement failure blocks configuration without skipping the other stop',async()=>{
  const f=select();f[name].value.stop=()=>{f.calls.push(name+' stop');throw Error('synthetic retirement uncertainty');};let published=false;
  await assert.rejects(supervisor.withStoppedHostConfiguration({kind:'private-connection',authorize:async()=>({check:async()=>{},consumeBeforeRetirement(){},published(){},publish:async()=>{published=true;}})}),/retirement/);
  assert.deepEqual(f.calls,['legacy stop','p3 stop']);assert.equal(published,false);assert(f.group.running());await assert.rejects(supervisor.withStoppedHostConfiguration(async()=>{}),/stopped private transport/);
 });
 await t.test('failed final Stop retains dirty session and prevents signal Identity close',async()=>{
  const f=select();await supervisor.startPrivateAccess();f.p3.value.stop=async()=>{f.p3.lose();f.calls.push('p3 stop');throw Error('synthetic P3 cleanup uncertainty');};
  supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');assert(marker.hasUnsealedCurrentSession());assert.equal(f.legacy.live(),false);assert.deepEqual(f.calls.slice(2),['legacy stop','p3 stop']);assert(f.group.running());
  const source=await fs.readFile(new URL('./index.ts',import.meta.url),'utf8'),body=source.slice(source.indexOf('async function shutdownControlPlane('),source.indexOf('process.once("SIGINT"')).replace('signal: string','signal');let identityClosed=false,serverClosed=false;const processDouble={exitCode:0};
  const shutdown=vm.runInNewContext(body+';shutdownControlPlane',{invitationKeyCleanup:{stop:async()=>{}},hostEntry:{close(){}},console:{log(){},error(){}},shutdownForSignal:async()=>{},privateAccess:f.group,identity:{close:async()=>{identityClosed=true;}},server:{close(){serverClosed=true;}},process:processDouble});
  await shutdown('SIGTERM');assert.equal(processDouble.exitCode,1);assert.equal(identityClosed,false);assert.equal(serverClosed,false);assert.equal(modelStarts,0);
 });
});
