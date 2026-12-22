import assert from 'node:assert/strict';import {test,after} from 'node:test';
import {coding,permissions,fixture,fs,path,home} from './codingBuild.fixture.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
async function allow(parent:string,operationId:string){return (await coding.managedAreaControl({version:2,operationId,op:'allow',parent:{path:parent},makeDefault:true,expectedPeRevision:(await permissions.readManagedArea()).peRevision})).area;}
test('repeated approval ID cannot replace another area or create its directory',async()=>{
 const f=await fixture(),a=await allow(await fs.mkdtemp(path.join(home,'a-')),'same'),p=await coding.allocateManagedLocation({area:a,access:'user',conversationId:'original'},async p=>p),parent=await fs.mkdtemp(path.join(home,'b-')),file=path.join(f.root,'permissions/store.json'),before=await fs.readFile(file);
 await assert.rejects(allow(parent,'same'),/identity|operation/);assert.deepEqual(await fs.readFile(file),before);await assert.rejects(fs.stat(path.join(parent,'zeroOS Workspaces')));await coding.checkManagedBuildAdmission(p.id);await (await coding.describeManagedDependencies()).verify();
});
test('empty explicit multi-area state has capture3 metadata and exact default',async()=>{
 const f=await fixture(),a=await allow(await fs.mkdtemp(path.join(home,'empty-')),'empty');
 const staged=await (await import('./backupCapture.js')).captureDataRoot(f.root,{temporaryRoot:home}),capture=await (await import('./managedCapture.js')).validateManagedCapture(staged.dataRoot);assert.ok(capture?.version===3);assert.equal(capture.defaultAreaId,a.id);assert.deepEqual(capture.areas,[{id:a.id,dev:a.dev,ino:a.ino}]);assert.equal(capture.locations.length,0);
});
test('largest accepted encoded multi-area record can revoke its area, child grants and save consent',async()=>{
 const f=await fixture(),a=await allow(await fs.mkdtemp(path.join(home,'bound-')),'bound');
 await (await import('./managedAutoSave.fixture.js')).legacyConsent('save',a);// zer0a-gates: pre-removal store shape
 const file=path.join(f.root,'permissions/store.json'),raw=JSON.parse(await fs.readFile(file,'utf8'));
 raw.grants=Array.from({length:16000},(_,i)=>({projectId:'project-'+i,path:path.join(a.path,'folder-'+i),allowedRoots:['app'],grantedAt:1}));
 let low=0,high=8*1024*1024;while(low<high){const mid=Math.ceil((low+high)/2);raw.grants[0].allowedRoots[0]='app'+'x'.repeat(mid);try{permissions.parsePermissionStore(raw);low=mid;}catch{high=mid-1;}}
 raw.grants[0].allowedRoots[0]='app'+'x'.repeat(low);permissions.parsePermissionStore(raw);await fs.writeFile(file,JSON.stringify(raw));
 await coding.managedAreaControl({version:2,operationId:'revoke',op:'revoke',areaId:a.id,expectedRevision:a.revision,expectedPeRevision:raw.revision});
 const after=permissions.parsePermissionStore(JSON.parse(await fs.readFile(file,'utf8')));assert.ok(after.managedAreas![0].revokedAt);assert.ok(after.grants.every(g=>g.revokedAt));assert.ok(after.autoSaveConsents![0].revokedAt);assert.equal(permissions.resolveManagedArea(after),null);
});
