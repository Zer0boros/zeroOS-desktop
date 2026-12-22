import assert from 'node:assert/strict';
import {test,after,afterEach} from 'node:test';
import {coding,permissions,fixture,fs,path,git,home,responses,sessions} from './codingBuild.fixture.js';
import {setVolumeSourceForTesting} from './fsIdentity.js';
import {simulateRootDataVolume} from './fsIdentity.fixture.js';
import {parseManagedCapture,validateManagedCapture} from './managedCapture.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
afterEach(()=>setVolumeSourceForTesting(undefined));

/** Simulates records written in an earlier boot: every recorded device number differs. */
async function renumberStore(root:string,delta=2){
 const file=path.join(root,'permissions/store.json'),walk=(v:unknown):unknown=>Array.isArray(v)?v.map(walk):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,['dev','device','commonDevice'].includes(k)&&typeof x==='number'?x+delta:walk(x)])):v;
 const next=JSON.stringify(walk(JSON.parse(await fs.readFile(file,'utf8'))),null,2)+'\n';await fs.writeFile(file,next);return next;
}
const store=async(root:string)=>JSON.parse(await fs.readFile(path.join(root,'permissions/store.json'),'utf8'));
const pe=async()=>(await coding.scopedAccessStatus()).peRevision;
async function scoped(){
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'approved-')),repo=path.join(parent,'app');await fs.mkdir(repo);await fs.writeFile(path.join(repo,'index.html'),'<p>x</p>\n');
 await git(repo,'init','-b','main');await git(repo,'add','index.html');await git(repo,'commit','-m','initial');
 const location=await coding.scopedAccessControl({version:1,op:'allow',operationId:'allow',expectedPeRevision:await pe(),path:parent,kind:'recursive-parent',confirm:true});
 const project=await coding.enrollScopedProject({version:1,path:repo,locationId:location.id,expectedPeRevision:await pe()});
 await coding.scopedSaveControl({version:1,op:'enable',operationId:'save',locationId:location.id,expectedPeRevision:await pe(),confirmLocalVersions:true});
 return {...f,parent,repo,location,project};
}
const allowed=async(id:string)=>(await permissions.authorize('coding.task.create',id)).allowed;

test('new scoped access, project binding and saving consent survive simulated device renumbering (PE7)',async()=>{
 const sim=simulateRootDataVolume(),f=await scoped(),s=await store(f.root);
 assert.equal(s.schemaVersion,7);
 for(const v of [s.scopedLocations[0].directory,s.scopedLocations[0].dataRoot,s.scopedBindings[0].repository,s.scopedSave.consents[0].dataRoot])assert.equal(v.volume.kind,'root-data');
 await renumberStore(f.root);
 assert.equal(await allowed(f.project.id),true);
 await permissions.authorizeScopedSave(f.project.id);
 assert.deepEqual((await coding.scopedAccessStatus()).needsReapproval,[]);
 sim.setUuid('BBBBBBBB-2222-4333-8444-555555555555');
 assert.equal(await allowed(f.project.id),false,'another Data volume');
 assert.deepEqual((await coding.scopedAccessStatus()).needsReapproval,[f.location.id]);
 setVolumeSourceForTesting(null);
 assert.equal(await allowed(f.project.id),false,'no verified volume source: v2 refuses');
 await assert.rejects(permissions.authorizeScopedSave(f.project.id),/scoped|identity|changed/i);
});

test('legacy v1 approvals keep exact bytes and semantics, are never upgraded, and need individual reapproval after renumbering',async()=>{
 setVolumeSourceForTesting(null);const f=await scoped();
 assert.equal((await store(f.root)).schemaVersion,6);
 simulateRootDataVolume();
 const bytes=await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8');
 assert.equal(await allowed(f.project.id),true,'same boot: legacy unchanged');await permissions.authorizeScopedSave(f.project.id);await coding.scopedAccessStatus();
 assert.equal(await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8'),bytes,'reads never rewrite legacy records');
 const renumbered=await renumberStore(f.root);
 assert.equal(await allowed(f.project.id),false);
 assert.deepEqual((await coding.scopedAccessStatus()).needsReapproval,[f.location.id]);
 assert.equal(await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8'),renumbered,'refusal does not upgrade');
 // Individual explicit reapproval: revoke, approve again, re-enroll with reallow, enable saving separately.
 await coding.scopedAccessControl({version:1,op:'revoke',locationId:f.location.id,expectedPeRevision:await pe()});
 const again=await coding.scopedAccessControl({version:1,op:'allow',operationId:'again',expectedPeRevision:await pe(),path:f.parent,kind:'recursive-parent',confirm:true});
 assert.equal(again.directory.volume?.kind,'root-data');
 await assert.rejects(coding.enrollScopedProject({version:1,path:f.repo,locationId:again.id,expectedPeRevision:await pe()}),/reallow/i);
 await coding.enrollScopedProject({version:1,path:f.repo,locationId:again.id,expectedPeRevision:await pe(),reallow:true});
 assert.equal(await allowed(f.project.id),true);
 await assert.rejects(permissions.authorizeScopedSave(f.project.id),/saving disabled|changed/i,'saving needs new separate consent');
 const old=(await coding.scopedSaveStatus()).consents.find(c=>c.locationId===again.id)!;assert.notEqual(old.revokedAt,null);
 await coding.scopedSaveControl({version:1,op:'enable',operationId:'save-again',locationId:again.id,expectedPeRevision:await pe(),confirmLocalVersions:true});
 const fresh=(await coding.scopedSaveStatus()).consents.find(c=>c.locationId===again.id)!;assert.notEqual(fresh.id,old.id);
 await permissions.authorizeScopedSave(f.project.id);
});

test('replaced folders and revoked approvals still refuse after renumbering',async()=>{
 simulateRootDataVolume();const f=await scoped();await renumberStore(f.root);
 await fs.rename(f.repo,f.repo+'.old');await fs.mkdir(f.repo);await git(f.repo,'init','-b','main');
 assert.equal(await allowed(f.project.id),false,'replacement (new inode) refused');
 await fs.rm(f.repo,{recursive:true});await fs.rename(f.repo+'.old',f.repo);
 assert.equal(await allowed(f.project.id),true);
 await coding.scopedAccessControl({version:1,op:'revoke',locationId:f.location.id,expectedPeRevision:await pe()});
 await renumberStore(f.root,3);
 assert.equal(await allowed(f.project.id),false,'revoked stays revoked');
 assert.deepEqual((await coding.scopedAccessStatus()).needsReapproval,[]);
});

const areaPe=async()=>(await permissions.readManagedArea()).peRevision??0;
async function managed(name:string){
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,name));
 const area=(await coding.managedAreaControl({version:2,operationId:name,op:'allow',parent:{path:parent},makeDefault:true,expectedPeRevision:await areaPe()})).area;
 await (await import('./managedAutoSave.fixture.js')).legacyConsent('enable-'+name,area);// zer0a-gates: pre-removal store shape
 const folder=await coding.allocateManagedLocation({area,access:'user',conversationId:name},async p=>p);
 return {...f,parent,area,folder};
}

test('new managed area, folder access and a legacy automatic-save record survive renumbering; the record stays inert',async()=>{
 simulateRootDataVolume();const f=await managed('m-');
 assert.equal(f.area.volume?.kind,'root-data');assert.equal(f.area.dataRoot.volume?.kind,'root-data');
 await renumberStore(f.root);
 await permissions.verifyManagedArea((await permissions.readManagedArea()).area!);
 assert.equal((await store(f.root)).autoSaveConsents.length,1,'legacy record kept as history');assert.equal((await permissions.status()).policy.merge,'human-approved-only','nothing replaces Review/Apply');
 assert.deepEqual((await permissions.readManagedArea()).needsReapproval,[]);
});

test('populated managed folder: explicit re-adoption only for the same path and inode on the verified Data volume; nothing revoked revives',async()=>{
 setVolumeSourceForTesting(null);const f=await managed('p-');
 assert.equal(f.area.volume,undefined);
 await coding.managedAreaControl({version:2,operationId:'revoke',op:'revoke',areaId:f.area.id,expectedRevision:f.area.revision,expectedPeRevision:await areaPe()});
 await renumberStore(f.root);
 const fresh=async(extra:Record<string,unknown>,op:string)=>coding.managedAreaControl({version:2,operationId:op,op:'allow',parent:{path:f.parent},makeDefault:false,expectedPeRevision:await areaPe(),...extra});
 await assert.rejects(fresh({},'plain'),/Existing unregistered managed area was kept/,'the earlier dead end still refuses without explicit consent');
 await assert.rejects(fresh({adoptExistingContents:true},'no-volume'),/Existing unregistered managed area was kept/,'no verified Data volume');
 await assert.rejects(fresh({adoptExistingContents:false},'bad-flag'),/Invalid managed-area operation/);
 simulateRootDataVolume();
 const directory=f.area.path;await fs.rename(directory,directory+'.moved');await fs.mkdir(directory);await fs.writeFile(path.join(directory,'other'),'x');
 await assert.rejects(fresh({adoptExistingContents:true},'replaced'),/Existing unregistered managed area was kept/,'replaced folder (new inode)');
 await fs.rm(directory,{recursive:true});await fs.rename(directory+'.moved',directory);
 const adopted=(await fresh({adoptExistingContents:true},'adopt')).area;
 assert.notEqual(adopted.id,f.area.id,'fresh authorization');assert.equal(adopted.revokedAt,null);assert.equal(adopted.volume?.kind,'root-data');
 const s=await store(f.root);assert.equal(s.schemaVersion,7);assert.notEqual(s.managedAreas.find((a:{id:string})=>a.id===f.area.id).revokedAt,null,'old area stays revoked');
 assert.equal(await allowed(f.folder.id),false,'child folder grant not restored');
});

test('capture4 records the restart-stable source; legacy multi-area capture after renumbering still refuses; old capture forms unchanged',async()=>{
 simulateRootDataVolume();const f=await managed('c-');await renumberStore(f.root);
 const staged=await (await import('./backupCapture.js')).captureDataRoot(f.root,{temporaryRoot:home});
 const manifest=(await validateManagedCapture(staged.dataRoot))!;assert.equal(manifest.version,4);
 assert.ok(manifest.version===4&&manifest.sourceRoot.volume.kind==='root-data');assert.deepEqual(parseManagedCapture(manifest),manifest);
 const tampered={...manifest,sourceRoot:{...manifest.sourceRoot,volume:{kind:'root-data',uuid:'CCCCCCCC-2222-4333-8444-555555555555'}}};
 assert.throws(()=>parseManagedCapture(tampered),/integrity/);
 setVolumeSourceForTesting(null);const legacy=await managed('l-');await renumberStore(legacy.root);
 await assert.rejects((await import('./backupCapture.js')).captureDataRoot(legacy.root,{temporaryRoot:home}),/provenance|identity|changed/i);
});

test('PE7 forms are refused when labelled as older schemas',async()=>{
 simulateRootDataVolume();const f=await scoped(),s=await store(f.root);
 assert.throws(()=>permissions.parsePermissionStore({...s,schemaVersion:6}),/requires PE7/);
 assert.equal(permissions.parsePermissionStore(s).schemaVersion,7);
});

test('new Runtime origins and candidate grants are v3 and stay available after renumbering; legacy origins may show unavailable',async()=>{
 simulateRootDataVolume();const f=await scoped();
 responses.push({action:'WRITE',path:'index.html',text:'<p>after</p>\n'},{action:'FINAL',summary:'Updated'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Update the app'});assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 assert.equal(task.build?.version,5);
 assert.equal(task.build?.version===5&&task.build.saveIntent,null);
 await assert.rejects(coding.mergeTask(task.id,task.binding!.digest),/approv/i);
 const approved=await coding.reviewTask(task.id,'approve','',task.binding!.digest,true);
 assert.equal((await coding.mergeTask(task.id,approved.binding!.digest)).status,'merged');
 const raw=JSON.parse(await fs.readFile(path.join(f.root,'agent-sessions/store.json'),'utf8'));
 assert.equal(raw.schemaVersion,3);const session=raw.sessions.find((s:{origin:{kind?:string}})=>s.origin.kind==='coding-task');
 assert.equal(session.origin.dataRoot.volume.kind,'root-data');assert.equal(session.envelope.capabilities[0].repository.volume.kind,'root-data');
 const {agentOriginAvailability}=await import('./agentSessions.js'),{parseAgentSessionStore}=await import('./agentSessionContracts.js');
 const origin=session.origin,earlier={...origin,dataRoot:{...origin.dataRoot,dev:origin.dataRoot.dev+2}};
 assert.deepEqual(await agentOriginAvailability(f.root,origin),{status:'AVAILABLE'});
 assert.deepEqual(await agentOriginAvailability(f.root,earlier),{status:'AVAILABLE'},'v2 origin after renumbering');
 const {volume:_v,...legacyRoot}=earlier.dataRoot;
 assert.deepEqual(await agentOriginAvailability(f.root,{...origin,dataRoot:legacyRoot}),{status:'ORIGIN_UNAVAILABLE',reason:'UNKNOWN'},'legacy v1 origin after renumbering');
 assert.throws(()=>parseAgentSessionStore({...raw,schemaVersion:2}),/Runtime v3/);
 assert.equal((await sessions.validateAgentSessions(f.root))!.sessions.length>0,true);
});

test('the actual pre-change source (7842d32) refuses every forward form before effects',async()=>{
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util'),exec=promisify(execFile);
 simulateRootDataVolume();
 const m=await managed('o-'),staged=await (await import('./backupCapture.js')).captureDataRoot(m.root,{temporaryRoot:home});
 const s=await scoped();responses.push({action:'WRITE',path:'index.html',text:'<p>v3</p>\n'},{action:'FINAL',summary:'Updated'});await coding.createCodingBuildTask({projectId:s.project.id,prompt:'Update'});
 const files={pe:path.join(s.root,'permissions/store.json'),runtime:path.join(s.root,'agent-sessions/store.json'),capture:path.join(staged.dataRoot,'coding/managed-capture/manifest.json'),managedPe:path.join(m.root,'permissions/store.json')};
 assert.equal(JSON.parse(await fs.readFile(files.runtime,'utf8')).schemaVersion,3);assert.equal(JSON.parse(await fs.readFile(files.capture,'utf8')).version,4);
 const old=await fs.mkdtemp(path.join(home,'old-source-')),archive=path.join(old,'source.tar');
 await exec('/usr/bin/git',['archive','--format=tar','-o',archive,'7842d329f6684a8d9eaf7dcc1ac1b82261c66e59'],{cwd:process.cwd()});await exec('/usr/bin/tar',['-xf',archive,'-C',old]);await fs.symlink(await fs.realpath('node_modules'),path.join(old,'node_modules'));
 const child=path.join(old,'check.mjs');await fs.writeFile(child,`
 import assert from 'node:assert/strict';import fs from 'node:fs/promises';
 const pe=await import('./server/permissions.ts'),runtime=await import('./server/agentSessionContracts.ts'),capture=await import('./server/managedCapture.ts'),scoped=await import('./shared/contracts/scopedAccess.ts'),managed=await import('./shared/contracts/managedCoding.ts');
 const files=JSON.parse(process.env.FORWARD_FILES),before=Object.fromEntries(await Promise.all(Object.entries(files).map(async([k,p])=>[k,await fs.readFile(p)])));const json=k=>JSON.parse(before[k]);
 for(const k of ['pe','managedPe'])assert.throws(()=>pe.parsePermissionStore(json(k)),/unsupported/i,k);
 assert.throws(()=>runtime.parseAgentSessionStore(json('runtime')),/unsupported version/);
 assert.throws(()=>capture.parseManagedCapture(json('capture')));
 const v7=json('pe');assert.throws(()=>scoped.parseScopedLocation(v7.scopedLocations[0]),/unknown or missing/);assert.throws(()=>scoped.parseScopedBinding(v7.scopedBindings[0]),/unknown or missing/);
 assert.throws(()=>managed.parseManagedArea(json('managedPe').managedAreas[0]));
 await assert.rejects(pe.status(),/unsupported/i);
 for(const [k,p] of Object.entries(files))assert.deepEqual(await fs.readFile(p),before[k],k);
 console.log('forward refused unchanged');`);
 const config=(await import('./config.js'));await config.writeConfig({dataRoot:s.root,layoutVersion:1});
 const result=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',child],{cwd:old,env:{...process.env,HOME:home,FORWARD_FILES:JSON.stringify(files)}});
 assert.match(result.stdout,/forward refused unchanged/);
});
