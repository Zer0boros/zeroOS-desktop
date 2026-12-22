// HISTORICAL / RETIRED as current qualification (2026-10-24).
// See docs/reports/engineering/2026-10-24-p2-boundary-script-disposition.md.
// Real telemetry, default listVolumes and confirmed commands; all children are fakes.
import { assert, boot, supervisor, root, fs, path, turn, children, commandControl } from './r09-4-fixture.js';
const { storageTelemetry, createStorageTelemetry } = await import('../server/storageTelemetry.js');
const ram = await import('../server/ramPolice.js');
const { ordinaryOperations } = await import('../server/ordinaryOperations.js');
const { inspectPreviousSession } = await import('../server/stateIntegrity.js');
const dataRoot = await import('../server/dataRoot.js');
const releases: Array<()=>void> = [];
let groups=0;const pass=(name:string)=>console.log(`PASS ${++groups}: ${name}`);
async function idle() { await boot(); await storageTelemetry.stop(); ram.stopMonitor(); }
try {
 await idle();
 const commands: string[]=[];let failedIoreg=false;
 commandControl.reply=(child, command, args, callback)=>{
  commands.push(command+' '+args.join(' '));
  if(command.endsWith('/ioreg')) { failedIoreg=true; callback(new Error('synthetic ioreg failure'),'', ''); child.close(); return true; }
  if(command.endsWith('/diskutil')) { releases.push(()=>{callback(null,'','');child.close();}); return true; }
  return false;
 };
 const service=createStorageTelemetry({platform:'darwin',stateFile:path.join(root,'concurrent.json')});
 let finished=false;const first=service.refresh().then(result=>{finished=true;return result;});
 for(let n=0;n<100 && !failedIoreg;n++) await turn();
 assert.equal(failedIoreg,true);assert.equal(releases.length,1);
 await turn();await turn();
 console.log(`After ioreg error+close: refreshFinished=${finished}, pendingInventoryChildren=${children.filter(c=>c.exitCode===null).length}`);
 assert.equal(finished,false,'refresh must retain a default listVolumes sibling after ioreg failure');
 const queued=service.refresh();await turn();assert.equal(commands.length,2,'queued sample must not start its commands yet');
 const conflict=await dataRoot.move(root,path.join(root,'move'),{lifecycle:'off',configuredRoot:root});
 assert.equal(conflict.ok,false);if(!conflict.ok)assert.equal(conflict.error.code,'MOVE_CONFLICT');
 const timeout=globalThis.setTimeout;let expire!:()=>void;
 globalThis.setTimeout=((callback:()=>void,ms:number,...args:unknown[])=>{if(ms===5000){expire=callback;return timeout(()=>{},60000);}return timeout(callback,ms,...args);}) as typeof setTimeout;
 supervisor.stop();expire();globalThis.setTimeout=timeout;await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle,'recovery');assert.equal((await inspectPreviousSession()).kind,'dirty');assert.equal(ordinaryOperations.hasWork(),true);
 assert.equal(finished,false);assert.equal(commands.length,2);
 commandControl.reply=undefined;releases.splice(0).forEach(release=>release());
 assert.equal((await first).available,false);assert.equal((await queued).available,true);
 // The genuine inventory sequence continues with df, after the failed sibling.
 assert.ok(children.some(c=>c.command==='/bin/df'));
 supervisor.recover();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');
 assert.equal(ordinaryOperations.hasWork(),false);assert.equal(children.filter(c=>c.exitCode===null).length,0);
 pass('default inventory retains child/root ownership, bounded Stop fails truthfully, queued sample waits and late completion permits recovery');

 await idle();let inventoryCalls=0;let ioregCalls=0;
 commandControl.reply=(child,command,_args,callback)=>{
  if(command.endsWith('/ioreg')){ioregCalls++;releases.push(()=>{callback(null,'','');child.close();});return true;}return false;
 };
 const reverse=createStorageTelemetry({platform:'darwin',stateFile:path.join(root,'reverse.json'),volumeInventory:async()=>{inventoryCalls++;if(inventoryCalls===1)throw new Error('synthetic inventory rejection');return {available:true,source:'diskutil',volumes:[],message:null};}});
 let reverseDone=false;const pending=reverse.refresh().then(result=>{reverseDone=true;return result;});
 for(let n=0;n<100 && !ioregCalls;n++)await turn();await turn();
 assert.equal(reverseDone,false);const next=reverse.refresh();await turn();assert.equal(inventoryCalls,1);assert.equal(ioregCalls,1);
 supervisor.stop();assert.equal(supervisor.status().lifecycle,'stopping');assert.equal((await inspectPreviousSession()).kind,'dirty');
 commandControl.reply=undefined;releases.splice(0).forEach(release=>release());
 assert.equal((await pending).available,false);assert.equal((await next).available,true);
 await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');
 assert.equal(ordinaryOperations.hasWork(),false);assert.equal(children.filter(c=>c.exitCode===null).length,0);
 pass('inventory rejection retains pending ioreg, queue stays ordered and ordinary probe errors remain nonfatal');
 console.log(`${groups} concurrent-probe regression groups passed`);
} finally {
 commandControl.reply=undefined;releases.splice(0).forEach(release=>release());
 await turn();supervisor.stop();await supervisor.waitForCurrentTransition();
 await fs.rm(root,{recursive:true,force:true});
}
