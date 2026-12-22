import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createBackupService, type BackupServiceOptions} from './backup.js';
import {inspectBackupArtifact} from './backupArtifactIdentity.js';
import {OrdinaryOperations} from './ordinaryOperations.js';
import {createBackupRoute} from './routes/backup.js';
import type {RouteContext} from './routes/types.js';

const name = 'zeroOS-data-backup-20261105-120000';
function barrier() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return {promise,release}; }
async function until(check: () => boolean) { for(let n=0;n<200&&!check();n++) await new Promise(resolve=>setTimeout(resolve,5)); assert.ok(check()); }
async function fixture(overrides: Partial<BackupServiceOptions> = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'s14-observation-'));
  const home = path.join(root,'home'), repo = path.join(root,'repo'), stateFile = path.join(root,'status.json');
  const artifact = path.join(home,'Desktop',name);
  await fs.mkdir(path.join(artifact,'ZeroOS'),{recursive:true}); await fs.mkdir(path.join(repo,'scripts'),{recursive:true});
  for(const script of ['backup-zeroos-data.sh','verify-zeroos-data-backup.sh','restore-zeroos-data.sh']) await fs.writeFile(path.join(repo,'scripts',script),'synthetic');
  await fs.writeFile(path.join(artifact,'ZeroOS','payload.txt'),'synthetic');
  await fs.writeFile(path.join(artifact,'MANIFEST.sha256'),`${'a'.repeat(64)}  ZeroOS/payload.txt\n`);
  await fs.writeFile(path.join(artifact,'BACKUP-INFO.txt'),'createdAt=2026-11-05T12:00:00.000Z\n');
  await fs.mkdir(path.join(root,'data'));
  const identity = await inspectBackupArtifact(artifact);
  await fs.writeFile(stateFile,JSON.stringify({state:'succeeded',backupName:name,verification:'passed',
    verificationReceipts:{[name]:{schemaVersion:1,name,result:'passed',artifactFingerprint:identity.fingerprint,
      attemptedAt:'2026-11-05T12:00:00.000Z',verifiedAt:'2026-11-05T12:00:01.000Z',capturedAt:identity.capturedAt,message:'Synthetic verified receipt.'}}}));
  const operations = new OrdinaryOperations(); operations.open('running');
  const metrics = {rootLeases:0,inspections:0,active:0,maxActive:0,commands:0};
  let inspect: () => Promise<void> = async () => undefined;
  const service = createBackupService({homeDir:home,repoRoot:repo,stateFile,operationCoordinator:operations,
    acquireRootLease:()=>{metrics.rootLeases++;return ()=>{metrics.rootLeases--;};},
    resolveConfig:async()=>({dataRoot:path.join(root,'data'),layoutVersion:1}),
    runner:async()=>{metrics.commands++;throw Error('No command execution permitted in observation fixture');},
    audit:{append:async()=>undefined}, flushPersistentWrites:async()=>undefined,
    inspectArtifact:async input=>{assert.ok(input.startsWith(root+path.sep)); metrics.inspections++;metrics.active++;metrics.maxActive=Math.max(metrics.maxActive,metrics.active);
      try{await inspect();return await inspectBackupArtifact(input);}finally{metrics.active--; }},...overrides});
  return {root,home,artifact,stateFile,operations,metrics,service,setInspector:(next:()=>Promise<void>)=>{inspect=next;},cleanup:()=>fs.rm(root,{recursive:true,force:true})};
}

test('legacy and observation readers share one scan, retained leases and byte-identical canonical state',async()=>{
  const f=await fixture(); const slow=barrier(); f.setInspector(()=>slow.promise);
  const bytes=await fs.readFile(f.stateFile); let fullSettled=false;
  try {
    const first=await f.service.observe(); assert.equal(first.operation.state,'succeeded'); assert.equal(first.catalog.state,'pending');
    assert.deepEqual(first.catalog.backups,[]); assert.equal(first.catalog.verification,'not-run');
    await until(()=>f.metrics.inspections===1); assert.equal(f.metrics.rootLeases,1); assert.equal(f.operations.hasWork(),true);
    const full=f.service.status().then(value=>{fullSettled=true;return value;});
    for(let n=0;n<6;n++) { const next=await f.service.observe(n%2?first.catalog.scanId!:undefined); assert.equal(next.catalog.scanId,first.catalog.scanId); }
    assert.equal(fullSettled,false); assert.equal(f.metrics.inspections,1);
    slow.release(); const legacy=await full; assert.equal(legacy.backups[0].verificationState,'verified');
    assert.equal(legacy.capturedAt,legacy.backups[0].capturedAt);assert.equal(legacy.capturedAt,'2026-11-05T12:00:00.000Z');
    const checked=await f.service.observe(first.catalog.scanId!); assert.equal(checked.catalog.state,'checked'); assert.equal(checked.catalog.backups[0].verificationState,'verified');
    assert.equal(f.metrics.inspections,1); assert.equal(f.metrics.maxActive,1); assert.equal(f.metrics.rootLeases,0); assert.equal(f.operations.hasWork(),false);
    checked.catalog.backups.length=0; assert.equal((await f.service.observe(first.catalog.scanId!)).catalog.backups.length,1);
    assert.deepEqual(await fs.readFile(f.stateFile),bytes); assert.equal(f.metrics.commands,0);
    const fresh=await f.service.observe(); assert.notEqual(fresh.catalog.scanId,first.catalog.scanId);
    await f.service.status();
    const replaced=await f.service.observe(first.catalog.scanId!); assert.equal(replaced.catalog.state,'failed'); assert.deepEqual(replaced.catalog.backups,[]);
  }finally{slow.release();await until(()=>!f.operations.hasWork());await f.cleanup();}
});

test('a disconnected observer cannot release scan ownership or bypass capture/root transition drain',async()=>{
  const f=await fixture(); f.operations.open('off'); const slow=barrier(); f.setInspector(()=>slow.promise);
  // This fixture exercises actual OFF admission/drain ownership. Marker
  // preparation is inert so independent test workers never share a dirty marker.
  const acquire=f.operations.acquire.bind(f.operations);
  f.operations.acquire=()=>{const lease=acquire();if(lease)lease.prepare=async()=>undefined;return lease;};
  try {
    await f.service.observe(); await until(()=>f.metrics.active===1);
    assert.equal(f.operations.closeForRootTransition(),null);
    const capture=f.operations.acquire(); assert.ok(capture); const gate=f.operations.beginCapture(capture);assert.ok(gate);
    await assert.rejects(gate.drain(5),/did not drain/);assert.equal(f.metrics.rootLeases,1);
    await assert.rejects(f.service.observe(),/admission is closed/);
    slow.release(); await gate.drain(1000); gate.release();capture.release();
    assert.equal(f.metrics.rootLeases,0);assert.equal(f.operations.hasWork(),false);
    const transition=f.operations.closeForRootTransition();assert.ok(transition,"OFF root transition is admitted only after actual scan settlement");transition();
  }finally{slow.release();await f.cleanup();}
});

test('backup waits for physical catalogue settlement before admission and preserves the last result',async()=>{
  const operation=barrier();const f=await fixture({resolveConfig:async()=>{await operation.promise;throw Error('Synthetic capture refusal');}});
  const slow=barrier();f.setInspector(()=>slow.promise);
  try {
    // Start the legacy waiter before its shared scan enters the held inspector.
    // One event-loop tick after observe() does not prove status() joined that scan.
    const legacy=f.service.status(); void legacy.catch(()=>undefined); await until(()=>f.metrics.active===1);
    const first=await f.service.observe();
    const before=await fs.readFile(f.stateFile);
    const refused=await f.service.start();assert.equal(refused.accepted,false);
    assert.match(refused.status.error!,/backups are still being checked/i);
    assert.equal(f.service.peek().state,'succeeded');assert.deepEqual(await fs.readFile(f.stateFile),before);
    assert.equal(f.metrics.rootLeases,1,'legacy waiter retains ownership of its shared scan');
    assert.equal((await f.service.observe(first.catalog.scanId!)).catalog.state,'pending');
    slow.release();await legacy;await until(()=>!f.operations.hasWork());
    assert.equal((await f.service.start()).accepted,true);
    const during=await f.service.observe();assert.equal(during.operation.state,'running');assert.equal(during.catalog.state,'pending');assert.equal(during.catalog.scanId,null);
    const stale=await f.service.observe(first.catalog.scanId!);assert.equal(stale.catalog.state,'failed');assert.deepEqual(stale.catalog.backups,[]);
    assert.equal(f.metrics.inspections,1);
    assert.equal(f.service.peek().state,'running'); operation.release();await f.service.waitForCurrentRun();
    const after=await f.service.observe();assert.equal(after.operation.state,'failed');assert.match(after.operation.error!,/Synthetic capture refusal/);
    await f.service.status();assert.equal(f.metrics.maxActive,1);assert.equal(f.metrics.commands,0);
  }finally{slow.release();operation.release();await f.service.waitForCurrentRun();await until(()=>!f.operations.hasWork());await f.cleanup();}
});

test('verification receipt changes supersede a scan and settle before its post-verification catalogue',async()=>{
  const verifier=barrier(); let verifierEntered=false;
  const f=await fixture({runner:async()=>{verifierEntered=true;await verifier.promise;return {exitCode:0,stdout:'Synthetic verification',stderr:''};}});
  const slow=barrier();let first=true;f.setInspector(async()=>{if(first){first=false;await slow.promise;}});
  try {
    const scan=await f.service.observe();await until(()=>f.metrics.inspections===1);
    const verification=f.service.verify(name); await until(()=>verifierEntered);
    assert.equal((await f.service.observe(scan.catalog.scanId!)).catalog.state,'failed');
    const deferred=await f.service.observe();assert.equal(deferred.catalog.state,'pending');assert.equal(deferred.catalog.scanId,null);
    slow.release();verifier.release();const result=await verification;
    assert.equal(result.accepted,true);assert.equal(result.candidate?.verificationState,'verified');
    assert.equal(result.status.backups[0]?.verificationState,'verified');
    assert.equal((await f.service.observe(scan.catalog.scanId!)).catalog.state,'failed');
  }finally{slow.release();verifier.release();await until(()=>!f.operations.hasWork());await f.cleanup();}
});

test('restore admission and completion invalidate checked candidates without catalogue re-verification or command replay',async()=>{
  const verifier=barrier();let entered=false,commands=0;
  const f=await fixture({runner:async()=>{commands++;entered=true;await verifier.promise;return {exitCode:1,stdout:'',stderr:'Synthetic verifier refusal'};}});
  try {
    const scan=await f.service.observe();await f.service.status();
    assert.equal((await f.service.observe(scan.catalog.scanId!)).catalog.state,'checked');
    assert.equal((await f.service.startRestore(name,true)).accepted,true);await until(()=>entered);
    const active=await f.service.observe();assert.equal(active.operation.restore.state,'validating');assert.equal(active.catalog.scanId,null);
    assert.equal((await f.service.observe(scan.catalog.scanId!)).catalog.state,'failed');
    verifier.release();await f.service.waitForCurrentRestore();
    const failed=await f.service.observe();assert.equal(failed.operation.restore.state,'failed');await f.service.status();assert.equal(commands,1);
  }finally{verifier.release();await f.service.waitForCurrentRestore();await until(()=>!f.operations.hasWork());await f.cleanup();}
});

test('catalogue failures and unknown tokens expose no candidates and polling does not retry work',async()=>{
  const f=await fixture();
  try {
    await fs.rename(path.join(f.home,'Desktop'),path.join(f.home,'saved-desktop'));await fs.writeFile(path.join(f.home,'Desktop'),'not a directory');
    const pending=await f.service.observe();await until(()=>!f.operations.hasWork());
    for(let n=0;n<4;n++) {const failed=await f.service.observe(pending.catalog.scanId!);assert.equal(failed.catalog.state,'failed');assert.deepEqual(failed.catalog.backups,[]);assert.equal(failed.catalog.verification,'not-run');assert.equal(failed.operation.state,'succeeded');}
    const unknown=await f.service.observe('a'.repeat(32));assert.equal(unknown.catalog.state,'failed');assert.equal(f.metrics.inspections,0);assert.equal(f.metrics.commands,0);
  }finally{await f.cleanup();}
});

test('observation query is closed and legacy status retains its response shape',async()=>{
  const f=await fixture(); const route=createBackupRoute({service:f.service,lifecycle:()=> 'ready'});
  async function request(query:string){let code=0,body:unknown;await route({req:{method:'GET'},res:{},url:new URL('http://synthetic/backup/status'+query),sendJson:(_r:unknown,c:number,b:unknown)=>{code=c;body=b;}} as RouteContext);return {code,body};}
  try {
    for(const query of ['?observation=0','?observation=1&observation=1','?observation=1&unknown=1','?catalogScan='+ 'a'.repeat(32),'?observation=1&catalogScan=','?observation=1&catalogScan='+ 'a'.repeat(33),'?observation=1&catalogScan='+ 'a'.repeat(32)+'&catalogScan='+ 'b'.repeat(32)])assert.equal((await request(query)).code,400);
    assert.equal(f.metrics.inspections,0);
    const legacy=await request('');assert.equal(legacy.code,200);assert.equal('observationVersion' in (legacy.body as {data:object}).data,false);
    const observed=await request('?observation=1');assert.equal(observed.code,200);assert.equal((observed.body as {data:{observationVersion:number}}).data.observationVersion,1);
  }finally{await until(()=>!f.operations.hasWork());await f.cleanup();}
});


test('verification finishing before an invalidated scan waits for physical completion then checks once without deadlock',async()=>{
  const f=await fixture({runner:async()=>({exitCode:0,stdout:'Synthetic verification',stderr:''})});const slow=barrier();let first=true;
  f.setInspector(async()=>{if(first){first=false;await slow.promise;}});
  try{
    await f.service.observe();await until(()=>f.metrics.inspections===1);let settled=false;
    const verify=f.service.verify(name).then(result=>{settled=true;return result;});
    await until(()=>f.metrics.inspections===4 && f.metrics.active===1);assert.equal(settled,false);assert.equal(f.metrics.active,1);
    slow.release();const result=await verify;assert.equal(result.candidate?.verificationState,'verified');assert.equal(result.status.backups[0].verificationState,'verified');
    assert.equal(f.metrics.inspections,5);
  }finally{slow.release();await until(()=>!f.operations.hasWork());await f.cleanup();}
});


test('fresh service hydration retains old records but never accepts a previous process observation token',async()=>{
  const f=await fixture();
  try{
    const before=await fs.readFile(f.stateFile);const first=await f.service.observe();await f.service.status();
    const operations=new OrdinaryOperations();operations.open('running');let inspections=0;
    const restarted=createBackupService({homeDir:f.home,repoRoot:path.join(f.root,'repo'),stateFile:f.stateFile,operationCoordinator:operations,
      acquireRootLease:()=>()=>undefined,runner:async()=>{throw Error('No commands during reopened observation');},
      inspectArtifact:async input=>{inspections++;return inspectBackupArtifact(input);}});
    const old=await restarted.observe(first.catalog.scanId!);assert.equal(old.operation.state,'succeeded');assert.equal(old.catalog.state,'failed');assert.equal(inspections,0);
    const fresh=await restarted.observe();assert.notEqual(fresh.catalog.scanId,first.catalog.scanId);const legacy=await restarted.status();
    assert.equal(legacy.backups[0].verificationState,'verified');assert.equal(legacy.capturedAt,'2026-11-05T12:00:00.000Z');
    assert.deepEqual(await fs.readFile(f.stateFile),before);assert.equal(operations.hasWork(),false);
  }finally{await until(()=>!f.operations.hasWork());await f.cleanup();}
});

test('legacy status preserves the recorded temporary-restore fields consumed by conversation Coding',async()=>{
  const f=await fixture();
  try{
    const stored=JSON.parse(await fs.readFile(f.stateFile,'utf8'));
    const restore={state:'succeeded',backupName:name,startedAt:'2026-11-05T12:01:00.000Z',finishedAt:'2026-11-05T12:01:01.000Z',
      temporaryPath:path.join(f.root,'zeroos-restore.synthetic'),verification:'passed',verificationMessage:'Synthetic temporary restore qualified.',error:null};
    await fs.writeFile(f.stateFile,JSON.stringify({...stored,restore}));const before=await fs.readFile(f.stateFile);
    const status=await f.service.status();assert.deepEqual(status.restore,restore);
    // conversationCodingAdapter.restoredRoot requires these three exact fields.
    assert.equal(status.restore.state,'succeeded');assert.equal(status.restore.verification,'passed');assert.equal(status.restore.temporaryPath,restore.temporaryPath);
    const observation=await f.service.observe();assert.deepEqual(observation.operation.restore,restore);
    observation.operation.restore.state='failed';assert.equal(f.service.peek().restore.state,'succeeded');
    await until(()=>!f.operations.hasWork());assert.deepEqual(await fs.readFile(f.stateFile),before);
  }finally{await until(()=>!f.operations.hasWork());await f.cleanup();}
});

test('native folder preference persists and a same-name backup elsewhere cannot inherit its receipt',async()=>{
  const f=await fixture();
  const alternate=path.join(f.root,'backup elsewhere');
  const stored=path.join(f.root,'backup-folder.json');
  await fs.mkdir(alternate);
  try {
    await assert.rejects(fs.stat(stored),{code:'ENOENT'});
    assert.equal((await f.service.backupFolder()).saved,false);
    await assert.rejects(f.service.chooseDefaultFolder(alternate,()=>false),/selection ended/);
    await assert.rejects(fs.stat(stored),{code:'ENOENT'},'cancelled authority writes no preference');
    assert.equal((await f.service.status()).backups[0].verificationState,'verified');
    await fs.cp(f.artifact,path.join(alternate,name),{recursive:true});
    await f.service.chooseDefaultFolder(alternate,()=>true);
    assert.equal((await f.service.backupFolder()).path,alternate);
    assert.notEqual((await f.service.status()).backups[0].verificationState,'verified');
    const reopened=createBackupService({homeDir:f.home,repoRoot:path.join(f.root,'repo'),stateFile:f.stateFile});
    assert.deepEqual(await reopened.backupFolder(),{path:alternate,saved:true,error:null});
    await fs.rename(alternate,alternate+'.disconnected');
    const missing=await reopened.backupFolder();
    assert.match(missing.error!,/reconnect its disk/i);
    const missingStart=await f.service.start();assert.equal(missingStart.accepted,false);
    assert.match(missingStart.status.error!,/reconnect its disk/i);
    await fs.mkdir(alternate);
    assert.match((await reopened.backupFolder()).error!,/folder changed/i);
    assert.equal((await f.service.start()).accepted,false);
    assert.equal(f.metrics.commands,0);
  }finally{await until(()=>!f.operations.hasWork());await f.cleanup();}
});

test('a refused explicit verification collects its legacy catalogue only once',async()=>{
  const f=await fixture();
  try{
    const result=await f.service.verify('zeroOS-data-backup-20261105-120099');
    assert.equal(result.accepted,false);assert.equal(result.code,'invalid_backup');assert.equal(result.candidate,null);
    assert.equal(result.status.backups[0].verificationState,'verified');assert.equal(f.metrics.commands,0);
    assert.equal(f.metrics.inspections,1,'one refused request does not repeat the full catalogue');
  }finally{await until(()=>!f.operations.hasWork());await f.cleanup();}
});

test('unavailable scripts never turn a skipped catalogue into a checked observation',async()=>{
  const f=await fixture();
  try{
    await fs.rm(path.join(f.root,'repo','scripts','backup-zeroos-data.sh'));
    const legacy=await f.service.status();assert.equal(legacy.available,false);assert.equal(legacy.state,'succeeded');
    assert.deepEqual(legacy.backups,[]);assert.equal(legacy.latestVerifiedBackup,null);assert.equal(legacy.verification,'not-run');
    const observed=await f.service.observe();assert.equal(observed.operation.available,false);assert.equal(observed.operation.state,'succeeded');
    assert.equal(observed.catalog.state,'failed');assert.equal(observed.catalog.checkedAt,null);assert.deepEqual(observed.catalog.backups,[]);
    assert.equal(observed.catalog.latestVerifiedBackup,null);assert.equal(observed.catalog.verification,'not-run');assert.match(observed.catalog.message!,/unavailable/i);
    assert.equal(f.metrics.inspections,0);assert.equal(f.metrics.commands,0);
  }finally{await until(()=>!f.operations.hasWork());await f.cleanup();}
});
