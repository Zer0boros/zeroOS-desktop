// Representative composition: the five production owners, queues and markers stay real.
import { assert, boot, supervisor, root, path, fs, barrier, holds, turn, request, chat, events, semanticControl, semanticChildren, children, commandControl, shutdownForSignal } from './r09-5-fixture.js';
const coding=await import('../server/codingAgent.js');
const semantic=await import('../server/semanticRecall.js');
const recall=await import('../server/conversationRecall.js');
const conversations=await import('../server/conversations.js');
const {ordinaryOperations}=await import('../server/ordinaryOperations.js');
const integrity=await import('../server/stateIntegrity.js');
const {createBackupService}=await import('../server/backup.js');
const {storageTelemetry,createStorageTelemetry}=await import('../server/storageTelemetry.js');
const ram=await import('../server/ramPolice.js');
const releases:Array<()=>void>=[];
function gate(){const b=barrier();releases.push(b.release);return b;}
async function until(check:()=>boolean,label:string){for(let i=0;i<500;i++){if(check())return;await turn();}throw new Error('Barrier not reached: '+label);}
const source=(id:string)=>({conversationId:'semantic',conversationTitle:'Synthetic',messageId:id,content:'synthetic reference',role:'user' as const,createdAt:1,fingerprint:id});
let groups=0;const pass=(name:string)=>console.log(`PASS ${++groups}: ${name}`);
const originalInterval=globalThis.setInterval;const timerCallbacks:Array<()=>void>=[];
globalThis.setInterval=((callback:()=>void,ms:number)=>{timerCallbacks.push(callback);return originalInterval(callback,ms);}) as typeof setInterval;
const backupScript=path.join(root,'backup.sh'),verifyScript=path.join(root,'verify.sh'),restoreScript=path.join(root,'restore.sh');
for(const file of [backupScript,verifyScript,restoreScript])await fs.writeFile(file,'synthetic');
const backupOptions={homeDir:root,repoRoot:root,backupScript,verifyScript,restoreScript};
const fail={exitCode:1,stdout:'',stderr:'synthetic ordinary job failure'};
const project={id:'synthetic',name:'synthetic',path:path.join(root,'repo'),realPath:path.join(root,'repo'),allowedRoots:['src'],registeredAt:1,baseBranch:'main'};
await fs.mkdir(path.join(root,'coding'),{recursive:true});await fs.writeFile(path.join(root,'coding/store.json'),JSON.stringify({schemaVersion:1,projects:[project],tasks:[],savedAt:1}));
try {
 await boot();await storageTelemetry.stop();ram.stopMonitor();
 const generation=gate(),generating=gate(),cleanup=gate(),cleaning=gate();
 holds.generation=async()=>{generating.release();await generation.promise;};
 holds.codingCommand=async args=>{if(args.includes('reset')){cleaning.release();await cleanup.promise;}};
 const task=await coding.createTask({projectId:project.id,prompt:'Synthetic change',targetPaths:['src/a.js']});await generating.promise;
 semanticControl.autoReply=false;semanticControl.autoExit=false;
 const indexed=semantic.indexWorkspace('advanced',[source('owned')]);await until(()=>Boolean(semanticChildren.at(-1)?.requests.length),'semantic request');
 const oldHelper=semanticChildren.at(-1)!;
 const canonical=gate(),committing=gate(),semanticWrite=gate(),semanticWriting=gate(),backupWrite=gate(),backupWriting=gate(),flush=gate(),flushing=gate(),seal=gate(),sealing=gate();
 holds.rename=async(from,to)=>{
  if(to.endsWith('/conversations/user.json')){committing.release();await canonical.promise;}
  if(to.includes('semantic-index-advanced')){semanticWriting.release();await semanticWrite.promise;}
  if(to.endsWith('/backup-status.json')&&JSON.parse(await fs.readFile(from,'utf8')).state==='failed'){backupWriting.release();await backupWrite.promise;}
  if(to.endsWith('/last-session.json')&&JSON.parse(await fs.readFile(from,'utf8')).state==='clean'){sealing.release();await seal.promise;}
 };
 holds.flush=async()=>{flushing.release();await flush.promise;};
 const writing=request('/conversations/save',{access:'user',expectedRevision:0,currentId:'owned',conversations:[chat('owned')]});await committing.promise;
 const job=gate(),jobStarted=gate();const backup=createBackupService({...backupOptions,runner:async()=>{jobStarted.release();await job.promise;return fail;}});
 assert.equal((await backup.start()).accepted,true);await jobStarted.promise;
 let inventoryFinish:(()=>void)|undefined;let probeFailed=false;
 commandControl.reply=(child,command,_args,callback)=>{
  if(command.endsWith('/ioreg')){probeFailed=true;callback(new Error('synthetic ioreg failure'),'','');child.close();return true;}
  if(command.endsWith('/diskutil')){inventoryFinish=()=>{callback(null,'','');child.close();};releases.push(inventoryFinish);return true;}return false;
 };
 const telemetry=createStorageTelemetry({platform:'darwin',stateFile:path.join(root,'combined-telemetry.json')});let sampled=false;
 const sample=telemetry.refresh().then(result=>{sampled=true;return result;});await until(()=>probeFailed&&Boolean(inventoryFinish),'concurrent probes');await turn();assert.equal(sampled,false);
 oldHelper.answer();await semanticWriting.promise;
 const stop=await request('/lifecycle/stop');assert.equal(stop.status,202);
 assert.equal((await request('/conversations/save',{})).status,409);await assert.rejects(coding.createTask({projectId:project.id,prompt:'late'}),/not accepting/);
 assert.equal((await semantic.indexWorkspace('admin',[source('late')])).available,false);await assert.rejects(backup.start(),/closed/);
 assert.equal((await integrity.inspectPreviousSession()).kind,'dirty');assert.equal(supervisor.status().lifecycle,'stopping');
 generation.release();await cleaning.promise;job.release();await backupWriting.promise;
 canonical.release();assert.equal((await writing).status,200);cleanup.release();await coding.prepareForShutdown();
 assert.equal((await coding.listStatus()).tasks.find(t=>t.id===task.id)?.status,'cancelled');
 backupWrite.release();await backup.waitForCurrentRun();semanticWrite.release();await indexed;
 await until(()=>oldHelper.kills.length>0,'semantic kill request');assert.equal(oldHelper.exitCode,null);assert.equal(supervisor.status().lifecycle,'stopping');
 commandControl.reply=undefined;inventoryFinish!();assert.equal((await sample).available,false);
 oldHelper.exit();semanticControl.autoReply=true;semanticControl.autoExit=true;
 await flushing.promise;assert.equal((await integrity.inspectPreviousSession()).kind,'dirty');assert.equal((await request('/conversations/save',{})).status,409);
 flush.release();await sealing.promise;assert.equal((await integrity.inspectPreviousSession()).kind,'dirty');assert.equal((await request('/knowledge',{},'GET')).status,409);
 seal.release();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');assert.equal((await integrity.inspectPreviousSession()).kind,'clean');
 assert.equal(ordinaryOperations.hasWork(),false);assert.equal(children.filter(c=>c.exitCode===null).length,0);
 holds.rename=undefined;holds.flush=undefined;holds.generation=undefined;holds.codingCommand=undefined;
 pass('ordinary R04 commit, Coding cleanup/audit, semantic index/confirmed exit, backup final status and corrected probes jointly precede flush/validation/seal');

 const oldTimers=[...timerCallbacks];await boot();await semantic.indexWorkspace('advanced',[source('replacement')]);const replacement=semanticChildren.at(-1)!;assert.notEqual(replacement,oldHelper);
 const spawned=children.length;const helpers=semanticChildren.length;oldHelper.exit();oldHelper.answer();for(const callback of oldTimers)callback();await turn();
 assert.equal(children.length,spawned);assert.equal(semanticChildren.length,helpers);assert.equal(replacement.exitCode,null);
 const restarting=gate(),restartJob=createBackupService({...backupOptions,stateFile:path.join(root,'restart-status.json'),runner:async()=>{await restarting.promise;return fail;}});
 assert.equal((await restartJob.start()).accepted,true);const restart=request('/lifecycle/restart');await turn();
 assert.equal(supervisor.status().lifecycle,'stopping');await request('/lifecycle/stop');await request('/lifecycle/recover');assert.equal((await request('/conversations/save',{})).status,409);
 restarting.release();assert.equal((await restart).status,202);assert.equal(supervisor.status().lifecycle,'ready');assert.equal(replacement.exitCode,0);
 await shutdownForSignal();assert.equal(supervisor.status().lifecycle,'off');
 pass('second lifecycle rejects stale callbacks; real restart, repeated stop, overlapping recovery and signal share the ownership boundary');

 await boot();await storageTelemetry.stop();ram.stopMonitor();await semantic.indexWorkspace('advanced',[source('timeout')]);const delayed=semanticChildren.at(-1)!;semanticControl.autoExit=false;
 const originalTimeout=globalThis.setTimeout;const deadlines:Array<()=>void>=[];
 globalThis.setTimeout=((callback:()=>void,ms:number,...args:unknown[])=>{if(ms===2500||ms===5000){deadlines.push(callback);return originalTimeout(()=>{},60000);}return originalTimeout(callback,ms,...args);}) as typeof setTimeout;
 supervisor.stop();await until(()=>deadlines.length>=2,'drain deadlines');
 // Retire helper's TERM and KILL waits; ordinary work is already settled.
 for(let i=0;i<8 && supervisor.status().lifecycle==='stopping';i++){deadlines.splice(0).forEach(fn=>fn());await turn();}
 globalThis.setTimeout=originalTimeout;await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle,'recovery');assert.equal(delayed.exitCode,null);assert.equal((await integrity.inspectPreviousSession()).kind,'dirty');assert.throws(()=>semantic.openSemanticAdmission(),/unresolved/);
 delayed.exit();semanticControl.autoExit=true;await request('/lifecycle/recover');await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');
 pass('unconfirmed semantic retirement blocks clean sealing; controlled deadline and genuine late exit permit recovery retry');

 // OFF writes are legitimate; optional reference absence is different from corrupt canonical state.
 semanticControl.available=false;
 const saved=await request('/conversations/save',{access:'user',expectedRevision:1,currentId:'off',conversations:[chat('off')]});assert.equal(saved.status,200);
 assert.equal((await integrity.inspectPreviousSession()).kind,'dirty');await conversations.flushConversationWrites();
 const loaded=await conversations.loadWorkspace('user');assert.equal((await recall.search('user',loaded.workspace.conversations,'synthetic',{scope:'all'})).results.length>0,true);
 await boot();assert.equal(supervisor.status().lifecycle,'ready');
 const file=path.join(root,'conversations/user.json');const validBytes=await fs.readFile(file);
 await fs.writeFile(file,'{"schemaVersion":');supervisor.stop();await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle,'recovery');assert.equal((await integrity.inspectPreviousSession()).kind,'dirty');assert.match(supervisor.status().message,/Conversation/);
 await request('/lifecycle/recover');await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');
 // Explicit fixture repair restores the exact known-good synthetic bytes, not a mocked validation result.
 await fs.writeFile(file,validBytes);await request('/lifecycle/recover');await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');semanticControl.available=true;
 pass('OFF marker and canonical save survive unavailable semantic reference data; actual corrupt canonical validation blocks stop/recovery until explicit fixture repair');

 await boot();await storageTelemetry.stop();ram.stopMonitor();
 const faulty=createBackupService({...backupOptions,stateFile:path.join(root,'sticky-status.json'),runner:async()=>fail});
 holds.rename=async(from,to)=>{if(to.endsWith('/sticky-status.json')&&JSON.parse(await fs.readFile(from,'utf8')).state==='failed')throw new Error('synthetic required finalization failure');};
 assert.equal((await faulty.start()).accepted,true);await assert.rejects(faulty.waitForCurrentRun());
 const signal=shutdownForSignal();await assert.rejects(signal,/incomplete/);assert.equal(supervisor.status().lifecycle,'recovery');assert.equal((await integrity.inspectPreviousSession()).kind,'dirty');
 holds.rename=undefined;await request('/lifecycle/recover');await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');assert.throws(()=>ordinaryOperations.open('off'),/persistence failed/);
 pass('required final status failure stays sticky across signal and recovery; no reset or false PASS seal');
 console.log(`${groups} combined ownership qualification groups passed`);
} finally {
 holds.rename=undefined;holds.flush=undefined;holds.generation=undefined;holds.codingCommand=undefined;commandControl.reply=undefined;
 releases.forEach(release=>release());semanticControl.autoExit=true;semanticControl.autoReply=true;
 for(const child of semanticChildren.filter(c=>c.exitCode===null))child.exit();
 await semantic.shutdownSemanticRuntime().catch(()=>undefined);storageTelemetry.close();ram.stopMonitor();globalThis.setInterval=originalInterval;
 await fs.writeFile(path.join(root,'qualification-events.json'),JSON.stringify(events,null,2));
 // Evidence is copied by the runner from this synthetic directory; no owner fixtures exist here.
 console.log('SYNTHETIC_EVIDENCE_ROOT '+root);
}
