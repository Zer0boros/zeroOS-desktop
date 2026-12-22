import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import {createIdentityRuntime, initializeIdentityStore, durableIdentityIO} from './identity.js';
import {syntheticHostEntryAuthority} from './identity.fixture.js';
import {createBackupService, type BackupServiceOptions} from './backup.js';
import {captureDataRoot} from './backupCapture.js';
import {OrdinaryOperations} from './ordinaryOperations.js';
const lifetimes={admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}};
const barrier=()=>{let release!:()=>void;const promise=new Promise<void>(r=>{release=r;});return {promise,release};};
const turn=()=>new Promise(r=>setTimeout(r,30));

test('Backup must drain the actual Identity writer before staging', async t=>{
 const top=await fs.mkdtemp(path.join(os.tmpdir(),'identity-fence-'));t.after(()=>fs.rm(top,{recursive:true,force:true}));
 const data=path.join(top,'data'),home=path.join(top,'home'),repo=path.join(top,'repo');
 await fs.mkdir(path.join(home,'Desktop'),{recursive:true});await fs.mkdir(path.join(repo,'scripts'),{recursive:true});
 for(const f of ['backup-zeroos-data.sh','verify-zeroos-data-backup.sh','restore-zeroos-data.sh'])await fs.writeFile(path.join(repo,'scripts',f),'synthetic');
 const directory=path.join(data,'identity');await initializeIdentityStore(directory);
 const entered=barrier(),pending=barrier();
 const runtime=createIdentityRuntime({directory,listenerAudience:'host-local',lifetimes,hostEntryAuthority:syntheticHostEntryAuthority,
  io:{read:durableIdentityIO.read,write:async(d,b)=>{entered.release();await pending.promise;await durableIdentityIO.write(d,b);}}});
 await runtime.open();const issuance=runtime.issueHostSession({description:'synthetic'});void issuance.catch(()=>undefined);await entered.promise;
 const operations=new OrdinaryOperations();operations.open('running');let staged=false;let stagedIdentity: string | undefined;
 const options={homeDir:home,repoRoot:repo,stateFile:path.join(home,'status.json'),resolveConfig:async()=>({dataRoot:data,layoutVersion:1}),
  operationCoordinator:operations,acquireRootLease:()=>()=>undefined,flushPersistentWrites:async()=>undefined,identity:runtime,
  capture:async(root:string, captureOptions)=>{staged=true;const result=await captureDataRoot(root,{...captureOptions,temporaryRoot:top});stagedIdentity=await fs.readFile(path.join(result.dataRoot,'identity/store.json'),'utf8');return result;},runner:async()=>({exitCode:1,stdout:'',stderr:'stop after staging'})} as BackupServiceOptions;
 const backup=createBackupService(options);
 try {assert.equal((await backup.start()).accepted,true);await turn();assert.equal(staged,false,'staging began while an Identity durable write was suspended');}
 finally {pending.release();await issuance.catch(()=>undefined);await backup.waitForCurrentRun();}
 assert.equal(staged,true);assert.deepEqual(JSON.parse(stagedIdentity!),runtime.snapshot());
});

async function ready(t: TestContext, extra: Partial<Parameters<typeof createIdentityRuntime>[0]> = {}) {
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'identity-ready-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const directory=path.join(root,'identity');await initializeIdentityStore(directory);
 const runtime=createIdentityRuntime({directory,listenerAudience:'host-local',reviewTtlMs:60000,lifetimes,hostEntryAuthority:syntheticHostEntryAuthority,...extra});
 await runtime.open();return {root,directory,runtime};
}

test('capture refuses conflicting writes and issuance; release permits a fresh attempt',async t=>{
 const {root,directory,runtime}=await ready(t);const initial=await fs.readFile(path.join(directory,'store.json'),'utf8');
 const fence=await runtime.beginBackupCapture(root);
 await assert.rejects(runtime.applyRestoreHold('must not slip'),/capture/);
 await assert.rejects(runtime.issueHostSession({description:'during capture'}),/capture|sign-in/i);
 assert.equal(await fs.readFile(path.join(directory,'store.json'),'utf8'),initial);assert.equal(runtime.latched,null);
 fence.release();await runtime.applyRestoreHold('after capture');assert.equal(runtime.snapshot()?.epoch,2);
});

test('capture drains writes, not the initiating Admin ticket; close stays terminal',async t=>{
 const {root,runtime}=await ready(t);const session=await runtime.issueHostSession({description:'caller'});
 const ticket=runtime.admit(session.token,'admin')!;assert.ok(ticket);
 const fence=await runtime.beginBackupCapture(root,1000);
 const closing=runtime.close({timeoutMs:20});assert.throws(()=>fence.assertCurrent());
 assert.equal(await closing,'left-open');fence.release();ticket.release();assert.equal(runtime.state,'closed');
 await assert.rejects(runtime.beginBackupCapture(root));await assert.rejects(runtime.issueHostSession({description:'never reopen'}));
});

test('in-memory revocation cancels capture and its audit can finish without waiting',async t=>{
 const {root,runtime}=await ready(t);const session=await runtime.issueHostSession({description:'revoke me'});
 const ticket=runtime.admit(session.token,'admin')!;const op={kind:'sign-out' as const};
 const review=runtime.review(ticket,op);assert.equal(review.status,'ready');if(review.status!=='ready')throw Error('review');
 const fence=await runtime.beginBackupCapture(root);
 const result=await runtime.commit(ticket,op,review.effect.operationId);assert.equal(result.status,'confirmed');
 assert.equal(runtime.admit(session.token,'admin'),null);assert.throws(()=>fence.assertCurrent());fence.release();ticket.release();
 assert.equal(runtime.snapshot()?.activity.at(-1)?.kind,'signed-out');
});

for(const loss of ['endHostAdmin','forgetHostSessions','suspendHost'] as const)test(`${loss} aborts capture without reopening authority`,async t=>{
 const {root,runtime}=await ready(t);const session=await runtime.issueHostSession({description:'host'});
 const fence=await runtime.beginBackupCapture(root);await runtime[loss]();assert.throws(()=>fence.assertCurrent());
 assert.equal(runtime.admit(session.token,'admin'),null);fence.release();
});

test('deadline while a write is suspended refuses; late write is not undone or called captured',async t=>{
 const entered=barrier(),pending=barrier();const {root,runtime}=await ready(t,{io:{read:durableIdentityIO.read,write:async(d,b)=>{entered.release();await pending.promise;await durableIdentityIO.write(d,b);}}});
 const mutation=runtime.issueHostSession({description:'admitted'});await entered.promise;
 try {await assert.rejects(runtime.beginBackupCapture(root,20),/deadline/);}finally{pending.release();await mutation;}
 assert.equal(runtime.snapshot()?.authRun.state,'open');assert.equal(runtime.latched,null);
 const fresh=await runtime.beginBackupCapture(root);fresh.release();
});

for(const state of ['unreadable','latched','mismatched','unbound-directory'] as const)test(`${state} cannot earn a coherent Identity capture`,async t=>{
 const {root,directory,runtime}=await ready(t,state==='latched'?{io:{read:durableIdentityIO.read,write:async()=>{throw Error('durability failure');}}}:{});
 let target=runtime;
 if(state==='unreadable'){await fs.writeFile(path.join(directory,'store.json'),'{}');target=createIdentityRuntime({directory,listenerAudience:'host-local',lifetimes});await target.open();}
 if(state==='latched')await assert.rejects(runtime.applyRestoreHold('failed'));
 if(state==='mismatched'){const value=runtime.snapshot()!;value.revision++;await durableIdentityIO.write(directory,JSON.stringify(value));}
 if(state==='unbound-directory'){target=createIdentityRuntime({directory:null,listenerAudience:'host-local'});}
 await assert.rejects(target.beginBackupCapture(root));
 if(state==='latched')assert.ok(runtime.latched);
});

test('absent legacy Identity is accepted only by disabled composition',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'identity-absent-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const runtime=createIdentityRuntime({directory:null,listenerAudience:'host-local'});const fence=await runtime.beginBackupCapture(root);fence.release();
 assert.deepEqual(await fs.readdir(root),[]);assert.equal(runtime.state,'disabled');
 const missing=createIdentityRuntime({directory:path.join(root,'identity'),listenerAudience:'host-local',lifetimes});await missing.open();await assert.rejects(missing.beginBackupCapture(root));
});

for(const interruption of ['Stop','deadline'] as const)test(`Backup ${interruption} discards late staging, releases leases, never packages`,async t=>{
 const {root,runtime}=await ready(t);
 const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'identity-backup-host-'));t.after(()=>fs.rm(fixture,{recursive:true,force:true}));
 const home=path.join(fixture,'home'),repo=path.join(fixture,'repo');
 await fs.mkdir(path.join(home,'Desktop'),{recursive:true});await fs.mkdir(path.join(repo,'scripts'),{recursive:true});
 for(const file of ['backup-zeroos-data.sh','verify-zeroos-data-backup.sh','restore-zeroos-data.sh'])await fs.writeFile(path.join(repo,'scripts',file),'synthetic');
 const operations=new OrdinaryOperations();operations.open('running');const entered=barrier(),pending=barrier(),cleaned=barrier();let leases=0,runs=0;
 const service=createBackupService({homeDir:home,repoRoot:repo,stateFile:path.join(home,'status.json'),resolveConfig:async()=>({dataRoot:root,layoutVersion:1}),
  operationCoordinator:operations,acquireRootLease:()=>{leases++;return()=>{leases--;};},flushPersistentWrites:async()=>undefined,
  identityCaptureTimeoutMs:interruption==='deadline'?60:1000,
  capture:async(_root, captureOptions)=>{const delayed=async()=>{entered.release();await pending.promise;};if(interruption==='deadline')await captureOptions.captureIdentity!(delayed).catch(()=>undefined);else await delayed();return {stagingRoot:'/synthetic/unused',dataRoot:'/synthetic/unused/ZeroOS',sourceRoot:root,capturedAt:new Date().toISOString(),cleanup:async()=>{cleaned.release();}};},
  runner:async()=>{runs++;throw Error('must not package');},audit:{append:async()=>undefined}});
 service.bindIdentity(runtime);assert.throws(()=>service.bindIdentity(runtime));
 assert.equal((await service.start()).accepted,true);
 await Promise.race([entered.promise,service.waitForCurrentRun().then(()=>{throw Error(service.peek().error??'Backup finished before staging.');})]);
 if(interruption==='Stop')operations.close();
 await service.waitForCurrentRun();assert.equal(service.peek().state,'failed');assert.equal(runs,0);assert.equal(leases,0);
 if(interruption==='Stop')assert.equal(operations.acquire(),null);
 if(interruption==='deadline'){const retry=await service.start();assert.match(retry.status.error ?? '',/waiting for.*copy/i);pending.release();await service.waitForCurrentRun();await cleaned.promise;assert.equal(retry.accepted,false,'late copy must block overlapping backup attempts');}
 else pending.release();
 await cleaned.promise;await turn();assert.equal(runs,0);assert.equal(service.peek().state,'failed');assert.doesNotMatch(service.peek().error ?? '',/waiting for.*copy/i);
});

for(const afterReplace of [false,true])test(`failed admitted durable write refuses waiting capture (replaced=${afterReplace})`,async t=>{
 const entered=barrier(),pending=barrier();const {root,runtime}=await ready(t,{io:{read:durableIdentityIO.read,write:async(d,b)=>{entered.release();await pending.promise;if(afterReplace)await durableIdentityIO.write(d,b);throw Error('injected write failure');}}});
 const issuance=runtime.issueHostSession({description:'write fails'});void issuance.catch(()=>undefined);await entered.promise;
 const capture=runtime.beginBackupCapture(root);void capture.catch(()=>undefined);pending.release();
 await assert.rejects(issuance);await assert.rejects(capture);assert.ok(runtime.latched);
});

for(const invalid of ['unreadable','latched','wrong-root'] as const)test(`bound Backup service refuses ${invalid} before capture or packaging`,async t=>{
 const {root,directory,runtime}=await ready(t,invalid==='latched'?{io:{read:durableIdentityIO.read,write:async()=>{throw Error('durability');}}}:{});
 let current=runtime;
 if(invalid==='unreadable'){await fs.writeFile(path.join(directory,'store.json'),'{}');current=createIdentityRuntime({directory,listenerAudience:'host-local',lifetimes});await current.open();}
 if(invalid==='latched')await assert.rejects(current.applyRestoreHold('failed'));
 const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'identity-backup-host-'));t.after(()=>fs.rm(fixture,{recursive:true,force:true}));
 const home=path.join(fixture,'home'),repo=path.join(fixture,'repo');await fs.mkdir(path.join(home,'Desktop'),{recursive:true});await fs.mkdir(path.join(repo,'scripts'),{recursive:true});
 for(const file of ['backup-zeroos-data.sh','verify-zeroos-data-backup.sh','restore-zeroos-data.sh'])await fs.writeFile(path.join(repo,'scripts',file),'synthetic');
 const wrong=path.join(root,'wrong');await fs.mkdir(wrong);const operations=new OrdinaryOperations();operations.open('running');let calls=0;
 const service=createBackupService({homeDir:home,repoRoot:repo,stateFile:path.join(home,'status.json'),identity:current,
  resolveConfig:async()=>({dataRoot:invalid==='wrong-root'?wrong:root,layoutVersion:1}),operationCoordinator:operations,acquireRootLease:()=>()=>undefined,
  flushPersistentWrites:async()=>undefined,audit:{append:async()=>undefined},capture:async()=>{calls++;throw Error('capture forbidden');},runner:async()=>{calls++;throw Error('package forbidden');}});
 await service.start();await service.waitForCurrentRun();assert.equal(service.peek().state,'failed');assert.equal(calls,0);
});

// Run47 production-disabled composition: these controls stop at packaging;
// the deliberately failing runner must never be reported as a successful archive.
async function disabledBackup(t: TestContext, options: {
 bound?: boolean;
 checkpoint?: 'valid' | 'invalid';
 timeoutMs?: number;
 copyMs?: number;
 copyFailure?: boolean;
 during?: (runtime: ReturnType<typeof createIdentityRuntime>, operations: OrdinaryOperations) => void;
} = {}) {
 const top = await fs.mkdtemp(path.join(os.tmpdir(), 'identity-disabled-backup-'));
 t.after(() => fs.rm(top, {recursive: true, force: true}));
 const root = path.join(top, 'data'), home = path.join(top, 'home'), repo = path.join(top, 'repo');
 await fs.mkdir(root);
 await fs.mkdir(path.join(home, 'Desktop'), {recursive: true});
 await fs.mkdir(path.join(repo, 'scripts'), {recursive: true});
 for (const file of ['backup-zeroos-data.sh', 'verify-zeroos-data-backup.sh', 'restore-zeroos-data.sh']) {
  await fs.writeFile(path.join(repo, 'scripts', file), 'synthetic');
 }
 if (options.checkpoint) {
  await initializeIdentityStore(path.join(root, 'identity'));
  if (options.checkpoint === 'invalid') await fs.writeFile(path.join(root, 'identity/store.json'), '{}');
 }
 const runtime = createIdentityRuntime({directory: null, listenerAudience: 'host-local'});
 const operations = new OrdinaryOperations(); operations.open('running');
 let captures = 0, packages = 0, cleanups = 0, leases = 0;
 let copySignal: AbortSignal | undefined;
 const service = createBackupService({
  homeDir: home, repoRoot: repo, stateFile: path.join(home, 'status.json'),
  resolveConfig: async () => ({dataRoot: root, layoutVersion: 1}),
  operationCoordinator: operations, acquireRootLease: () => {leases++; return () => {leases--;};},
  flushPersistentWrites: async () => undefined, audit: {append: async () => undefined},
  identityCaptureTimeoutMs: options.timeoutMs ?? 1000,
  capture: async (sourceRoot, captureOptions) => {
   captures++; copySignal = captureOptions?.signal;
   options.during?.(runtime, operations);
   await new Promise(resolve => setTimeout(resolve, options.copyMs ?? 5));
   if (options.copyFailure) throw new Error('synthetic copy failure');
   return {stagingRoot: path.join(top, 'stage'), dataRoot: path.join(top, 'stage/ZeroOS'),
    sourceRoot, capturedAt: new Date().toISOString(), cleanup: async () => {cleanups++;}};
  },
  runner: async () => {packages++; return {exitCode: 1, stdout: '', stderr: 'probe stops at packaging'};},
 });
 if (options.bound !== false) service.bindIdentity(runtime);
 assert.equal((await service.start()).accepted, true);
 await service.waitForCurrentRun();
 // Allow the intentionally abandoned synthetic copy to settle before removing its root.
 await new Promise(resolve => setTimeout(resolve, (options.copyMs ?? 5) + 10));
 assert.equal(service.peek().state, 'failed', 'synthetic copy/packaging failures cannot claim success');
 assert.equal(leases, 0);
 return {service, runtime, operations, captures, packages, cleanups, copySignal};
}

test('disabled bound Identity adds no deadline to an ordinary slow Backup copy', async t => {
 const result = await disabledBackup(t, {timeoutMs: 20, copyMs: 80});
 assert.equal(result.packages, 1, result.service.peek().error ?? 'did not reach packaging');
 assert.match(result.service.peek().error!, /probe stops at packaging/);
 assert.equal(result.copySignal?.aborted, false);
 assert.equal(result.cleanups, 1);
});

for (const loss of ['endHostAdmin', 'forgetHostSessions', 'suspendHost'] as const) {
 test(`disabled bound Identity ${loss} does not cancel ordinary Backup`, async t => {
  const result = await disabledBackup(t, {during: runtime => runtime[loss]()});
  assert.equal(result.packages, 1, result.service.peek().error ?? 'did not reach packaging');
  assert.match(result.service.peek().error!, /probe stops at packaging/);
  assert.equal(result.copySignal?.aborted, false);
  assert.equal(result.cleanups, 1);
 });
}

test('disabled bound Identity preserves ordinary safety Stop cancellation', async t => {
 const result = await disabledBackup(t, {during: (_runtime, operations) => operations.close()});
 assert.equal(result.captures, 1);
 assert.equal(result.packages, 0);
 assert.equal(result.copySignal?.aborted, true);
 assert.equal(result.cleanups, 1);
 assert.equal(result.operations.acquire(), null);
});

for (const bound of [true, false]) for (const checkpoint of ['valid', 'invalid'] as const) {
 test(`${bound ? 'disabled bound' : 'unbound'} Identity refuses ${checkpoint} Identity-bearing Backup`, async t => {
  const result = await disabledBackup(t, {bound, checkpoint});
  assert.equal(result.captures, 0);
  assert.equal(result.packages, 0);
  assert.ok(result.service.peek().error);
 });
}

test('disabled bound Identity preserves actual copy failure without packaging', async t => {
 const result = await disabledBackup(t, {copyFailure: true});
 assert.equal(result.captures, 1);
 assert.equal(result.packages, 0);
 assert.match(result.service.peek().error!, /synthetic copy failure/);
});

test('unbound legacy Backup still reaches packaging without an Identity deadline', async t => {
 const result = await disabledBackup(t, {bound: false, timeoutMs: 20, copyMs: 80});
 assert.equal(result.packages, 1);
 assert.equal(result.copySignal?.aborted, false);
});
