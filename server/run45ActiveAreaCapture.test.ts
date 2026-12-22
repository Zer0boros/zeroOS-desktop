/** Run45 Owner amendment: initial active-area absence is descriptive exclusion. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {coding,fixture,fs,path,home,config} from './codingBuild.fixture.js';
const {captureDataRoot}=await import('./backupCapture.js');
const capture=await import('./managedCapture.js');
async function missingArea(name:string){
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,name+'-'));
 const area=(await coding.managedAreaControl({version:1,operationId:name,expectedPeRevision:0,op:'allow',parent:{path:parent}})).area;
 const project=await coding.allocateManagedLocation({area,access:'user',conversationId:name},async p=>p);
 const records=['coding/store.json','permissions/store.json'],before=await Promise.all(records.map(r=>fs.readFile(path.join(f.root,r))));
 await fs.rename(area.path,area.path+'-retained');
 return {...f,area,project,records,before};
}
test('initially absent active area permits all-excluded backup capture without changing grants or records',async t=>{
 const f=await missingArea('active-residual');t.diagnostic(JSON.stringify({root:f.root,areaId:f.area.id,areaPath:f.area.path,projectId:f.project.id,areaWasActive:true,movedBeforeCapture:true}));
 const staged=await captureDataRoot(f.root,{temporaryRoot:home}),manifest=(await capture.validateManagedCapture(staged.dataRoot))!;
 assert.equal(manifest.version,2);if(manifest.version!==2)throw Error('v2 required');assert.equal(manifest.locations.length,0);assert.equal(manifest.bytes,0);
 assert.deepEqual(manifest.areaExclusions,[{areaId:f.area.id,path:f.area.path,reason:'missing-active-area'}]);
 assert.deepEqual(manifest.unavailableLocations,[{codingProjectId:f.project.id,allocationKey:f.project.buildCreated!.managed!.allocationKey,path:f.project.realPath,reason:'missing-active-area'}]);
 for(let i=0;i<f.records.length;i++){assert.deepEqual(await fs.readFile(path.join(f.root,f.records[i])),f.before[i]);assert.deepEqual(await fs.readFile(path.join(staged.dataRoot,f.records[i])),f.before[i]);}
 assert.deepEqual(await capture.validateManagedCapture(staged.dataRoot),manifest);
 await assert.rejects(coding.prepareCapturedCodingSeed(staged.dataRoot,manifest.captureId,f.project.id,'excluded-adopt'),/identity differs|unavailable/);
 await config.writeConfig({dataRoot:staged.dataRoot,layoutVersion:1});await assert.rejects(coding.prepareCodingSeed(f.project.id,{commit:f.project.buildCreated!.initialCommit},'excluded-execute'),/read only/);
});

test('new reason is closed, active-record-bound and refused by the actual Run44 reader',async t=>{
 const {createHash}=await import('node:crypto'),f=await missingArea('reason-compatibility'),staged=await captureDataRoot(f.root,{temporaryRoot:home}),manifest=(await capture.validateManagedCapture(staged.dataRoot))!;
 if(manifest.version!==2)throw Error('v2 required');
 const original=(process.env.ZEROOS_QUALIFICATION_READERS ? path.join(process.env.ZEROOS_QUALIFICATION_READERS,'run44/server/managedCapture.ts') : '/private/tmp/zer0-run44-r2-corrections-20261013/server/managedCapture.ts');
 const old=await import(original) as typeof import('./managedCapture.js');
 const body={version:1,captureId:'legacy-proof',sourceRoot:{dev:1,ino:2},area:null,locations:[],failed:[],excluded:[],bytes:0};
 const sign=(v:object)=>({...v,sha256:createHash('sha256').update(JSON.stringify(v)).digest('hex')});
 assert.deepEqual(old.parseManagedCapture(sign(body)),capture.parseManagedCapture(sign(body)));
 const v2={...body,version:2,unavailableLocations:[],areaExclusions:[]};assert.deepEqual(old.parseManagedCapture(sign(v2)),capture.parseManagedCapture(sign(v2)));
 assert.throws(()=>old.parseManagedCapture(manifest),/Invalid .*reason/);
 const {sha256:_digest,...fields}=manifest;
 assert.throws(()=>capture.parseManagedCapture(sign({...fields,version:3})),/Unsupported|Unexpected|Invalid managed contract fields/);
 assert.throws(()=>capture.parseManagedCapture(sign({...fields,areaExclusions:[{...fields.areaExclusions[0],reason:'missing-anything'}]})),/reason/);
 const file=path.join(staged.dataRoot,capture.managedManifestPath);
 await fs.writeFile(file,JSON.stringify(sign({...fields,unavailableLocations:fields.unavailableLocations.map(l=>({...l,reason:'missing-revoked-area'})),areaExclusions:fields.areaExclusions.map(a=>({...a,reason:'missing-revoked-area'}))})));
 await assert.rejects(capture.validateManagedCapture(staged.dataRoot),/provenance/);
 await fs.writeFile(file,JSON.stringify(manifest));
 const peFile=path.join(staged.dataRoot,'permissions/store.json'),peBytes=await fs.readFile(peFile),pe=JSON.parse(peBytes.toString());pe.managedAreas[0].revokedAt=123;
 await fs.writeFile(peFile,JSON.stringify(pe));await assert.rejects(capture.validateManagedCapture(staged.dataRoot),/provenance/);await fs.writeFile(peFile,peBytes);
 assert.deepEqual(await capture.validateManagedCapture(staged.dataRoot),manifest);
 t.diagnostic(JSON.stringify({actualRun44Reader:original,sha256:createHash('sha256').update(await fs.readFile(original)).digest('hex'),oldFormsUnchanged:true,newReasonRefused:true}));
});

test('active-area reappearance and disappearance after observation remain hard failures',async()=>{
 const f=await missingArea('active-reappearance'),description=await coding.describeManagedDependencies(),staging=await fs.mkdtemp(path.join(home,'reappeared-stage-'));await fs.cp(f.root,staging,{recursive:true});
 await fs.rename(f.area.path+'-retained',f.area.path);await assert.rejects(capture.writeManagedCapture(staging,description),/changed/);
 const present=await coding.describeManagedDependencies(),second=await fs.mkdtemp(path.join(home,'disappeared-stage-'));await fs.cp(f.root,second,{recursive:true});await fs.rename(f.area.path,f.area.path+'-retained');await assert.rejects(capture.writeManagedCapture(second,present),/changed|ENOENT/);
});

test('empty initially absent active area is named even without registered locations',async()=>{
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'empty-active-')),area=(await coding.managedAreaControl({version:1,operationId:'empty-active',expectedPeRevision:0,op:'allow',parent:{path:parent}})).area;
 await fs.rename(area.path,area.path+'-retained');const staged=await captureDataRoot(f.root,{temporaryRoot:home}),manifest=(await capture.validateManagedCapture(staged.dataRoot))!;
 assert.ok(manifest.version===2&&manifest.locations.length===0&&manifest.unavailableLocations.length===0&&manifest.areaExclusions.length===1&&manifest.areaExclusions[0].reason==='missing-active-area');
});

for(const coverage of ['healthy-plus-excluded','all-excluded'] as const)test('real Backup service scripts, receipt reload and restore: '+coverage,async t=>{
 const f=await fixture(),healthyParent=await fs.mkdtemp(path.join(home,'healthy-area-'));
 const healthyArea=(await coding.managedAreaControl({version:1,operationId:'healthy-consent',expectedPeRevision:0,op:'allow',parent:{path:healthyParent}})).area;
 const healthy=await coding.allocateManagedLocation({area:healthyArea,access:'user',conversationId:'healthy-chat'},async p=>p);
 const current=await (await import('./permissions.js')).readManagedArea();
 await coding.managedAreaControl({version:1,operationId:'revoke-healthy',op:'revoke',expectedPeRevision:current.peRevision,areaId:healthyArea.id,expectedRevision:healthyArea.revision});
 const parent=await fs.mkdtemp(path.join(home,'active-script-')),next=await (await import('./permissions.js')).readManagedArea(parent);
 const area=(await coding.managedAreaControl({version:1,operationId:'active-script',expectedPeRevision:next.peRevision,op:'allow',parent:{path:parent}})).area;
 const missing=await coding.allocateManagedLocation({area,access:'user',conversationId:'missing-chat'},async p=>p);await fs.rename(area.path,area.path+'-retained');if(coverage==='all-excluded')await fs.rename(healthyArea.path,healthyArea.path+'-retained');
 for(const dir of ['assets','biovault','coding','continuity','conversations','deployment','knowledge','library','memory','permissions','projects'])await fs.mkdir(path.join(f.root,dir),{recursive:true});
 await fs.writeFile(path.join(f.root,'.zeroos-root'),'');await fs.writeFile(path.join(f.root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:1,createdAt:'2026-10-13T00:00:00Z'}));
 await fs.writeFile(path.join(f.root,'conversations/admin.json'),JSON.stringify({schemaVersion:1,revision:0,access:'admin',currentId:'',conversations:[],savedAt:1}));await fs.writeFile(path.join(f.root,'memory/memories.json'),JSON.stringify({schemaVersion:1,memories:[],savedAt:1}));
 await (await import('./continuity.js')).ensureContinuityService();await fs.mkdir(path.join(home,'Desktop'),{recursive:true});
 const records=['coding/store.json','permissions/store.json'],before=await Promise.all(records.map(r=>fs.readFile(path.join(f.root,r))));
 const {createBackupService}=await import('./backup.js'),{OrdinaryOperations}=await import('./ordinaryOperations.js'),{execFile}=await import('node:child_process'),{promisify}=await import('node:util');
 const exec=promisify(execFile),operations=new OrdinaryOperations();operations.open('off');const repo=path.resolve(import.meta.dirname,'..');
 const options={homeDir:home,repoRoot:repo,stateFile:path.join(home,'actual-backup-status.json'),operationCoordinator:operations,acquireRootLease:()=>()=>{},resolveConfig:async()=>({dataRoot:f.root,layoutVersion:1}),flushPersistentWrites:async()=>{await coding.flushCodingWrites();await (await import('./permissions.js')).flushPermissionWrites();},runner:async(command:string,args:string[],opts:{cwd:string;env?:NodeJS.ProcessEnv})=>{
  const env={...opts.env,HOME:home,TMPDIR:process.env.TMPDIR};
  const result=await exec(command,args,{cwd:opts.cwd,env,timeout:90000});t.diagnostic(path.basename(args[0])+'\n'+result.stdout+result.stderr);return {exitCode:0,...result};
 }};
 const service=createBackupService(options);assert.equal((await service.start()).accepted,true);await service.waitForCurrentRun();const status=await service.status();assert.equal(status.state,'succeeded',status.error??'');assert.equal(status.verification,'passed');
 for(const name of ['Completed with exclusions','missing-active-area',area.id,area.path,missing.id,missing.realPath,'not protected, restorable or adoptable'])assert.ok(status.verificationMessage?.includes(name),name);
 const reloaded=createBackupService(options),loaded=await reloaded.status();assert.equal(loaded.verificationMessage,status.verificationMessage);assert.ok(loaded.backups.some(b=>b.verificationMessage===status.verificationMessage));
 if(coverage==='healthy-plus-excluded')await fs.rename(healthyArea.path,healthyArea.path+'-retained');
 assert.equal((await reloaded.startRestore(status.backupName!,true)).accepted,true);await reloaded.waitForCurrentRestore();const restored=(await reloaded.status()).restore;assert.equal(restored.state,'succeeded',restored.error??'');assert.match(restored.verificationMessage??'',/Completed with exclusions/);assert.match(restored.verificationMessage??'',/missing-active-area/);
 const root=path.join(restored.temporaryPath!,'ZeroOS'),manifest=(await capture.validateManagedCapture(root))!;assert.ok(manifest.version===2&&manifest.unavailableLocations.some(l=>l.codingProjectId===missing.id&&l.reason==='missing-active-area'));
 assert.deepEqual(manifest.locations.map(l=>l.codingProjectId),coverage==='healthy-plus-excluded'?[healthy.id]:[]);if(coverage==='healthy-plus-excluded'){const seed=await coding.prepareCapturedCodingSeed(root,manifest.captureId,healthy.id,'healthy-restored');assert.ok(seed.files.length);await seed.verify();}else await assert.rejects(coding.prepareCapturedCodingSeed(root,manifest.captureId,healthy.id,'also-excluded'),/identity differs|unavailable/);
 await assert.rejects(coding.prepareCapturedCodingSeed(root,manifest.captureId,missing.id,'excluded-restored'),/identity differs|unavailable/);
 for(let i=0;i<records.length;i++){assert.deepEqual(await fs.readFile(path.join(f.root,records[i])),before[i]);assert.deepEqual(await fs.readFile(path.join(root,records[i])),before[i]);}
 await config.writeConfig({dataRoot:root,layoutVersion:1});await assert.rejects(coding.createCodingBuildTask({projectId:missing.id,prompt:'Build from absent restored source'}),/read only/);
 t.diagnostic(JSON.stringify({backupName:status.backupName,restoredRoot:root,healthyProjectId:healthy.id,excludedProjectId:missing.id,originalAreasAbsent:true,canonicalRecordsUnchanged:true}));
});

test('absent active area names a settled failed head but never masks unresolved Runtime',async()=>{
 const f=await fixture(),{sourceBuild}=await import('./seedScenario.fixture.js'),source=await sourceBuild('failed','missing-active-failed');await fs.rename(source.area!.path,source.area!.path+'-retained');
 const staged=await captureDataRoot(f.root,{temporaryRoot:home}),manifest=(await capture.validateManagedCapture(staged.dataRoot))!;
 assert.equal(manifest.failed.length,0);assert.deepEqual(manifest.excluded,[{taskId:source.task.id,reason:'missing-active-area'}]);
 const file=path.join(f.root,'agent-sessions/store.json'),before=await fs.readFile(file),runtime=JSON.parse(before.toString());runtime.sessions.find((s:{origin:{taskId?:string}})=>s.origin.taskId===source.task.id).lifecycle='unknown';await fs.writeFile(file,JSON.stringify(runtime));await assert.rejects(captureDataRoot(f.root,{temporaryRoot:home}));await fs.writeFile(file,before);
});
