// HISTORICAL / RETIRED as current qualification (2026-10-24).
// See docs/reports/engineering/2026-10-24-p2-boundary-script-disposition.md.
import { assert, boot, supervisor, root, path, fs, barrier, holds, turn, children, commandControl } from './r09-4-fixture.js';
const { ordinaryOperations } = await import('../server/ordinaryOperations.js');
const { storageTelemetry, createStorageTelemetry } = await import('../server/storageTelemetry.js');
const ram = await import('../server/ramPolice.js');
const { createBackupService } = await import('../server/backup.js');
const { confirmedCommand } = await import('../server/confirmedCommand.js');
const realInterval=globalThis.setInterval, realClear=globalThis.clearInterval;
const timers = new Map<object, () => void>();const saved: Array<()=>void> = [];
globalThis.setInterval = ((callback:()=>void) => { const timer={unref(){}};timers.set(timer,callback);saved.push(callback);return timer; }) as unknown as typeof setInterval;
globalThis.clearInterval = ((timer:object)=>{timers.delete(timer);}) as typeof clearInterval;
let tests=0;const pass=(name:string)=>console.log(`PASS ${++tests}: ${name}`);
try {
 await boot();await storageTelemetry.stop();ram.stopMonitor();
 // Delay actual telemetry startup's child after its callback, before close.
 commandControl.autoClose=false;const starting=storageTelemetry.start();
 await turn();await turn();
 assert.ok(children.some(c=>c.exitCode===null));
 supervisor.stop();const before=children.length;for(const callback of saved)callback();await turn();assert.equal(children.length,before);
 assert.equal(supervisor.status().lifecycle,'stopping');assert.equal(timers.size,0);
 commandControl.autoClose=true;for(const child of children.filter(c=>c.exitCode===null))child.close();
 await starting;await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');assert.equal(timers.size,0);
 await storageTelemetry.start();await ram.ensureMonitor();assert.equal(timers.size,0);
 pass('delayed telemetry startup and stale timer callbacks cannot revive producers after Stop; child callback alone does not drain');

 await boot();await storageTelemetry.stop();ram.stopMonitor();
 commandControl.autoClose=false;const monitoring=ram.ensureMonitor();await turn();
 supervisor.stop();assert.equal(supervisor.status().lifecycle,'stopping');
 commandControl.autoClose=true;for(const child of children.filter(c=>c.exitCode===null))child.close();
 await monitoring;await supervisor.waitForCurrentTransition();assert.equal(timers.size,0);
 pass('delayed real RAM-monitor sample cannot install a timer after Stop');

 await boot();await storageTelemetry.stop();ram.stopMonitor();
 const entered=barrier(), release=barrier();
 const telemetry=createStorageTelemetry({platform:'darwin',stateFile:path.join(root,'telemetry-owned.json'),resolveConfig:async()=>({dataRoot:root,layoutVersion:1}),volumeInventory:async()=>({available:true,source:'diskutil',volumes:[],message:null}),run:async()=>'',backupStatus:()=>({state:'idle'} as never)});
 holds.rename=async(_from,to)=>{if(to.endsWith('telemetry-owned.json')){entered.release();await release.promise;}};
 const refreshing=telemetry.refresh();await entered.promise;supervisor.stop();assert.equal(supervisor.status().lifecycle,'stopping');
 release.release();await refreshing;await supervisor.waitForCurrentTransition();holds.rename=undefined;assert.equal(supervisor.status().lifecycle,'off');
 pass('manual refresh final persistence belongs to the shared drain');

 await boot();await storageTelemetry.stop();ram.stopMonitor();
 for(const name of ['backup.sh','verify.sh','restore.sh'])await fs.writeFile(path.join(root,name),'synthetic');
 commandControl.autoClose=false;
 const backup=createBackupService({homeDir:root,repoRoot:root,backupScript:path.join(root,'backup.sh'),verifyScript:path.join(root,'verify.sh'),restoreScript:path.join(root,'restore.sh'),resolveConfig:async()=>({dataRoot:root,layoutVersion:1}),
  flushPersistentWrites:async()=>undefined,capture:async(sourceRoot:string)=>({stagingRoot:root,dataRoot:sourceRoot,sourceRoot,capturedAt:'2026-09-13T12:00:00.000Z',cleanup:async()=>undefined})});
 const childrenBeforeBackup=children.length;assert.equal((await backup.start()).accepted,true);
 for(let attempt=0;attempt<100&&children.length===childrenBeforeBackup;attempt++)await turn();
 assert.ok(children.length>childrenBeforeBackup);assert.equal(backup.peek().state,'running',backup.peek().error??'');
 supervisor.stop();assert.equal(supervisor.status().lifecycle,'stopping');
 const timeout=globalThis.setTimeout;
 // Direct bounded drain exercises the same production registry; no long timeout.
 await assert.rejects(ordinaryOperations.drain(1),/deadline/);assert.equal(backup.peek().state,'running');
 assert.equal(globalThis.setTimeout,timeout);
 commandControl.autoClose=true;for(const child of children.filter(c=>c.exitCode===null))child.close();
 await backup.waitForCurrentRun();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');
 assert.equal(backup.peek().state,'failed');
 pass('production backup spawn error does not release ownership until confirmed child close; late close completes failure recording');

 // A generation's callbacks cannot spawn work in the next permitted lifecycle.
 const oldCallbacks=[...saved];await boot();await storageTelemetry.stop();ram.stopMonitor();const count=children.length;
 for(const cb of oldCallbacks)cb();await turn();assert.equal(children.length,count);
 supervisor.stop();await supervisor.waitForCurrentTransition();
 assert.equal(children.filter(c=>c.exitCode===null).length,0);assert.equal(ordinaryOperations.hasWork(),false);assert.equal(timers.size,0);
 pass('stale producer callbacks cannot sample in a replacement lifecycle; no fake child or ownership leaks');

 // A periodic sample admitted during a slow boot is allowed to finish while
 // the ordinary ready gate opens; it remains owned by Stop.
 const loading=barrier(), loaded=barrier();holds.load=async()=>{loading.release();await loaded.promise;};
 supervisor.start();await loading.promise;
 commandControl.autoClose=false;for(const callback of timers.values())callback();await turn();
 assert.ok(children.some(c=>c.exitCode===null));loaded.release();await supervisor.waitForCurrentTransition();holds.load=undefined;
 assert.equal(supervisor.status().lifecycle,'ready');supervisor.stop();assert.equal(supervisor.status().lifecycle,'stopping');
 commandControl.autoClose=true;for(const child of children.filter(c=>c.exitCode===null))child.close();
 await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');
 pass('boot-admitted monitor work can coexist with ready but remains in the shutdown drain');

 // Confirm callback success does not resolve independently of close.
 commandControl.autoClose=false;let settled=false;const cmd=confirmedCommand('synthetic',[],{}).then(()=>{settled=true;});await turn();assert.equal(settled,false);
 children.at(-1)!.close();await cmd;assert.equal(settled,true);commandControl.autoClose=true;
 pass('shared telemetry/RAM command adapter requires callback and close');

 await boot();await storageTelemetry.stop();ram.stopMonitor();
 const failing=createStorageTelemetry({platform:'darwin',stateFile:path.join(root,'telemetry-failure.json'),volumeInventory:async()=>({available:true,source:'diskutil',volumes:[],message:null}),run:async()=>'',backupStatus:()=>({state:'idle'} as never)});
 holds.rename=async(_from,to)=>{if(to.endsWith('telemetry-failure.json'))throw new Error('synthetic final telemetry failure');};
 await assert.rejects(failing.refresh(),/required persistence/);holds.rename=undefined;
 supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');
 pass('required telemetry persistence failure blocks seal instead of silently reporting memory-only success');
 console.log(`${tests} R09.4 periodic/child boundary groups passed`);
} finally { holds.rename=undefined;globalThis.setInterval=realInterval;globalThis.clearInterval=realClear;await fs.rm(root,{recursive:true,force:true}); }
