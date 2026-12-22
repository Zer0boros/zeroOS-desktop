// HISTORICAL / RETIRED as current qualification (2026-10-24).
// See docs/reports/engineering/2026-10-24-p2-boundary-script-disposition.md.
// Production dispatch/Supervisor/backup boundaries with synthetic filesystem/runners.
import { assert, boot, supervisor, root, path, fs, barrier, request, holds, turn } from './r09-3-fixture.js';
const { createBackupService } = await import('../server/backup.js');
const { ordinaryOperations } = await import('../server/ordinaryOperations.js');
const integrity = await import('../server/stateIntegrity.js');
const dataRoot = await import('../server/dataRoot.js');
let tests = 0;
const pass = (label: string) => console.log(`PASS ${++tests}: ${label}`);
const backupScript = path.join(root, 'backup.sh'), verifyScript = path.join(root, 'verify.sh'), restoreScript = path.join(root, 'restore.sh');
for (const file of [backupScript, verifyScript, restoreScript]) await fs.writeFile(file, 'synthetic');
const options = { homeDir: root, repoRoot: root, backupScript, verifyScript, restoreScript,
 resolveConfig: async () => ({ dataRoot: root, layoutVersion: 1 }), flushPersistentWrites: async () => undefined,
 capture: async (sourceRoot: string) => ({ stagingRoot: root, dataRoot: sourceRoot, sourceRoot,
  capturedAt: '2026-09-13T12:00:00.000Z', cleanup: async () => undefined }) };
const failed = { exitCode: 1, stdout: '', stderr: 'synthetic operation failure' };
try {
 await boot();
 const running = barrier(), finish = barrier(), finalWrite = barrier(), commit = barrier();
 const stateFile = path.join(root, 'job-status.json');
 let seenRoot = '';
 const service = createBackupService({ ...options, stateFile, runner: async (_c, _a, o) => { seenRoot = o.env.ZEROOS_DATA_ROOT!; running.release(); await finish.promise; return failed; } });
 holds.rename = async (from, to) => { if (to === stateFile && JSON.parse(await fs.readFile(from, 'utf8')).state === 'failed') { finalWrite.release(); await commit.promise; } };
 const admitted = await request('/backup/start', {}, 'POST', [async ({ res, sendJson }) => { const result = await service.start(); sendJson(res, 202, result); return true; }]);
 assert.equal(admitted.status, 202); assert.equal(admitted.body.accepted, true); await running.promise;
 assert.equal(seenRoot, root);
 const move = await dataRoot.move(root, path.join(root,'invalid-move'), {lifecycle:'off',configuredRoot:root});
 assert.equal(move.ok, false); if (!move.ok) assert.equal(move.error.code, 'MOVE_CONFLICT');
 supervisor.stop(); assert.equal((await request('/backup/start', {}, 'POST', [])).status,409);
 assert.equal((await service.start()).accepted, false);
 assert.equal(supervisor.status().lifecycle, 'stopping'); assert.equal((await integrity.inspectPreviousSession()).kind, 'dirty');
 finish.release(); await finalWrite.promise; assert.equal(supervisor.status().lifecycle,'stopping');
 commit.release(); await service.waitForCurrentRun(); await supervisor.waitForCurrentTransition(); holds.rename = undefined;
 assert.equal(supervisor.status().lifecycle,'off');assert.equal(service.peek().state,'failed');assert.equal(ordinaryOperations.hasWork(),false);
 pass('accepted detached job retains root/ordinary ownership through confirmed runner and final failure-status write');

 await boot();
 const backupName='zeroOS-data-backup-20260912-120000';await fs.mkdir(path.join(root,'Desktop',backupName),{recursive:true});
 const restoring=barrier(), restored=barrier();
 const restore=createBackupService({...options,stateFile:path.join(root,'restore-status.json'),runner:async(_c,args)=>{
  if(args[0]===verifyScript)return {exitCode:0,stdout:'verified',stderr:''};
  restoring.release();await restored.promise;return failed;
 }});
 assert.equal((await restore.startRestore(backupName,true)).accepted,true);await restoring.promise;
 const timeout=globalThis.setTimeout;let expire!:()=>void;
 globalThis.setTimeout=((callback:()=>void,ms:number,...args:unknown[])=>{if(ms===5000){expire=callback;return timeout(()=>{},60000);}return timeout(callback,ms,...args);}) as typeof setTimeout;
 supervisor.stop();expire();globalThis.setTimeout=timeout;
 await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');assert.equal(ordinaryOperations.hasWork(),true);
 supervisor.recover();await turn();assert.equal(supervisor.status().lifecycle,'recovery');
 restored.release();await restore.waitForCurrentRestore();await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle,'off');assert.equal(ordinaryOperations.hasWork(),false);
 pass('temporary restore outlives admission; expiry retains work; late completion enables truthful recovery retry');

 // Direct OFF management has its own marker preparation before service side effects.
 const firstRead=barrier(), readDone=barrier();let runners=0;
 const off=createBackupService({...options,stateFile:path.join(root,'off-status.json'),resolveConfig:async()=>{firstRead.release();await readDone.promise;return {dataRoot:root,layoutVersion:1};},runner:async()=>{runners++;return failed;}});
 assert.equal((await off.start()).accepted,true);await firstRead.promise;
 assert.equal((await integrity.inspectPreviousSession()).kind,'dirty');supervisor.stop();readDone.release();
 await off.waitForCurrentRun();await supervisor.waitForCurrentTransition();assert.equal(runners,0);assert.equal(supervisor.status().lifecycle,'off');
 pass('OFF direct admission is registered before async config work and a concurrent Stop prevents capture from reaching the runner');

 const immediate=createBackupService({...options,stateFile:path.join(root,'immediate-stop.json'),runner:async()=>failed});
 const launch=immediate.start();supervisor.stop();
 assert.equal(supervisor.status().lifecycle,'stopping');
 assert.equal((await launch).accepted,true);await immediate.waitForCurrentRun();await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle,'off');
 pass('service registration before its first await is included by an immediate Stop');

 await boot();
 const rejected = createBackupService({...options,stateFile:path.join(root,'required-failure.json'),runner:async()=>failed});
 holds.rename=async(from,to)=>{if(to.endsWith('/required-failure.json')&&JSON.parse(await fs.readFile(from,'utf8')).state==='failed')throw new Error('synthetic final persistence fault');};
 assert.equal((await rejected.start()).accepted,true);await assert.rejects(rejected.waitForCurrentRun());
 supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');
 assert.equal((await integrity.inspectPreviousSession()).kind,'dirty');holds.rename=undefined;
 supervisor.recover();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');
 assert.equal(ordinaryOperations.hasWork(),false);
 pass('failed required final status is not swallowed or resealed; settled job differs from safely recorded failure');
 console.log(`${tests} R09.4 job boundary groups passed`);
} finally { holds.rename=undefined;await fs.rm(root,{recursive:true,force:true}); }
