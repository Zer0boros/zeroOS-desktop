import assert from 'node:assert/strict';import {test,after} from 'node:test';import {createHash} from 'node:crypto';
import {coding,permissions,fixture,fs,path,home,config} from './codingBuild.fixture.js';
import {parseManagedCapture,validateManagedCapture} from './managedCapture.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
test('capture3 complete areas/default/partitions, tamper refusal, and restored root never reactivates authority',async()=>{
 const f=await fixture(),areas=[];
 for(const n of ['a','b']){const parent=await fs.mkdtemp(path.join(home,n));areas.push((await coding.managedAreaControl({version:2,operationId:n,op:'allow',parent:{path:parent},makeDefault:n==='b',expectedPeRevision:(await permissions.readManagedArea()).peRevision})).area);}
 const projects=[];for(const a of areas)projects.push(await coding.allocateManagedLocation({area:a,access:'user',conversationId:a.id},async p=>p));
 await fs.writeFile(path.join(areas[0].path,'unregistered'),'excluded');
 const staged=await (await import('./backupCapture.js')).captureDataRoot(f.root,{temporaryRoot:home});
 const manifest=(await validateManagedCapture(staged.dataRoot))!;assert.equal(manifest.version,3);
 assert.equal(manifest.locations.length,2);assert.ok(manifest.version===3);
 assert.deepEqual(manifest.areas,areas.map(a=>({id:a.id,dev:a.dev,ino:a.ino})));assert.equal(manifest.defaultAreaId,areas[1].id);assert.equal(manifest.areaExclusions.length,1);
 assert.deepEqual(parseManagedCapture(manifest),manifest);
 const file=path.join(staged.dataRoot,'coding/managed-capture/manifest.json');
 for(const change of [{defaultAreaId:areas[0].id},{areas:manifest.areas.slice(0,1)},{sourceRoot:{...manifest.sourceRoot,ino:manifest.sourceRoot.ino+1}}]){
  const {sha256:_,...body}={...manifest,...change};const bad={...body,sha256:createHash('sha256').update(JSON.stringify(body)).digest('hex')};await fs.writeFile(file,JSON.stringify(bad));await assert.rejects(validateManagedCapture(staged.dataRoot),/provenance|identity|default|partition/i);
 }
 const legacyBody={version:1,captureId:manifest.captureId,sourceRoot:manifest.sourceRoot,area:manifest.areas[0],locations:manifest.locations,failed:manifest.failed,excluded:manifest.excluded,bytes:manifest.bytes};await fs.writeFile(file,JSON.stringify({...legacyBody,sha256:createHash('sha256').update(JSON.stringify(legacyBody)).digest('hex')}));await assert.rejects(validateManagedCapture(staged.dataRoot),/requires capture3/);
 await fs.writeFile(file,JSON.stringify(manifest));
 // Original paths are absent: restored validation and seeds use only captured bytes.
 for(const a of areas)await fs.rename(a.path,a.path+'-absent');
 await validateManagedCapture(staged.dataRoot);await (await coding.prepareCapturedCodingSeed(staged.dataRoot,manifest.captureId,projects[0].id,'seed')).verify();
 for(const a of areas)await fs.rename(a.path+'-absent',a.path);
 await config.writeConfig({dataRoot:staged.dataRoot,layoutVersion:1});
 await assert.rejects(permissions.verifyManagedArea(areas[0]),/data-root identity changed/);
 await assert.rejects(coding.managedAreaControl({version:2,operationId:'restored',op:'set-default',areaId:areas[0].id,expectedRevision:areas[0].revision,expectedPeRevision:(await permissions.readManagedArea(home)).peRevision}));
});

test('capture3 partitions missing revoked areas and missing primaries; source default drift refuses publication',async()=>{
 const f=await fixture(),areas=[];
 for(const n of ['missing-a','missing-b']){const parent=await fs.mkdtemp(path.join(home,n));areas.push((await coding.managedAreaControl({version:2,operationId:n,op:'allow',parent:{path:parent},makeDefault:true,expectedPeRevision:(await permissions.readManagedArea()).peRevision})).area);}
 const projects=[];for(const a of areas)projects.push(await coding.allocateManagedLocation({area:a,access:'user',conversationId:a.id},async p=>p));
 await coding.managedAreaControl({version:2,operationId:'revoke',op:'revoke',areaId:areas[0].id,expectedRevision:areas[0].revision,expectedPeRevision:(await permissions.readManagedArea()).peRevision});
 await fs.rename(areas[0].path,areas[0].path+'-missing');await fs.rename(projects[1].realPath,projects[1].realPath+'-missing');
 const staged=await (await import('./backupCapture.js')).captureDataRoot(f.root,{temporaryRoot:home}),manifest=(await validateManagedCapture(staged.dataRoot))!;assert.ok(manifest.version===3);assert.equal(manifest.locations.length,0);assert.deepEqual(manifest.unavailableLocations.map(x=>x.reason).sort(),['missing-location','missing-revoked-area']);assert.equal(manifest.areas.length,1);assert.equal(staged.managedCoverage?.unavailableLocations?.length,2);
 const description=await coding.describeManagedDependencies(),file=path.join(f.root,'permissions/store.json'),raw=JSON.parse(await fs.readFile(file,'utf8'));raw.defaultAreaId=null;await fs.writeFile(file,JSON.stringify(raw));await assert.rejects(description.verify(),/canonical inventory changed/);
});
