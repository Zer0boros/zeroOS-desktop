import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import {coding,permissions,config,fixture,fs,path,home,responses} from './codingBuild.fixture.js';
import {defaultManagedLimits,parseManagedLimits,validateManagedLimits} from '../shared/contracts/managedCoding.js';
const GiB=1024**3;
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
test('production defaults clamp/round budget, reserve floor, and keep fixture limits separate',()=>{
 assert.deepEqual(defaultManagedLimits({totalBytes:100*GiB,freeBytes:50*GiB}),{budgetBytes:5*GiB,freeFloorBytes:10*GiB,maxLocations:256});
 assert.equal(defaultManagedLimits({totalBytes:1000*GiB,freeBytes:500*GiB}).budgetBytes,16*GiB);
 assert.equal(defaultManagedLimits({totalBytes:100*GiB,freeBytes:GiB}).budgetBytes,GiB);
 assert.equal(defaultManagedLimits({totalBytes:100*GiB,freeBytes:55*GiB}).budgetBytes,5.5*GiB);
 assert.equal(defaultManagedLimits({totalBytes:1000*GiB,freeBytes:50*GiB}).freeFloorBytes,50*GiB);
 assert.throws(()=>defaultManagedLimits({totalBytes:1,freeBytes:2}));
 assert.equal(parseManagedLimits({budgetBytes:1024,freeFloorBytes:0,maxLocations:1}).budgetBytes,1024);
 assert.throws(()=>validateManagedLimits({budgetBytes:1024,freeFloorBytes:0,maxLocations:1},{totalBytes:100*GiB,freeBytes:50*GiB}));
});
test('real PE consent, deterministic allocation, single-file revoke cascade and no organizational Project',async()=>{
 const f=await fixture();const parent=await fs.mkdtemp(path.join(home,'area-parent-'));
 const initial=await permissions.readManagedArea(parent);assert.equal(initial.area,null);await assert.rejects(fs.stat(initial.defaults.parentPath));
 const allowed=await coding.managedAreaControl({version:1,operationId:'allow',expectedPeRevision:0,op:'allow',parent:{path:parent}});
 assert.equal((await fs.stat(allowed.area.path)).mode&0o777,0o700);
 const input={area:allowed.area,access:'user',conversationId:'chat'};
 const project=await coding.allocateManagedLocation(input,async p=>p);
 assert.equal(project.buildCreated?.version,2);assert.equal(project.buildCreated.managed?.rootEntry,'index.html');
 assert.deepEqual(project.allowedRoots,['app','index.html']);
 assert.equal((await coding.allocateManagedLocation(input,async p=>p)).id,project.id);
 assert.notEqual((await coding.allocateManagedLocation({...input,conversationId:'other'},async p=>p)).id,project.id);
 await assert.rejects(fs.stat(path.join(f.root,'projects/store.json')));
 const store=JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8'));assert.equal(store.schemaVersion,1);
 const pe=JSON.parse(await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8'));assert.equal(pe.schemaVersion,4);assert.equal(pe.variant,1);
 const before=await fs.readdir(allowed.area.path);
 await coding.managedAreaControl({version:1,operationId:'revoke',op:'revoke',expectedPeRevision:pe.revision,areaId:allowed.area.id,expectedRevision:allowed.area.revision});
 const revoked=JSON.parse(await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8'));
 assert.equal(revoked.revision,pe.revision+1);assert.ok(revoked.managedAreas[0].revokedAt);assert.ok(revoked.grants.filter((g:any)=>g.path.startsWith(allowed.area.path+'/')).every((g:any)=>g.revokedAt));
 assert.deepEqual(await fs.readdir(allowed.area.path),before);assert.equal((await permissions.authorize('coding.task.create',project.id)).allowed,false);
 await assert.rejects(coding.allocateManagedLocation(input,async p=>p),/revoked|changed/);
 const again=await coding.managedAreaControl({version:1,operationId:'allow-again',op:'allow',expectedPeRevision:revoked.revision,parent:{path:parent}});
 assert.equal(again.area.id,allowed.area.id);
 // Run44 explicitly supersedes the original automatic-regrant acceptance.
 await assert.rejects(coding.allocateManagedLocation({...input,area:again.area},async p=>p),/revoked/);
 await coding.withManagedFolderApproval({projectId:project.id,access:input.access,conversationId:input.conversationId},async(_view,grant)=>grant());
 assert.equal((await coding.allocateManagedLocation({...input,area:again.area},async p=>p)).id,project.id);
});
test('registered bind failure retains folder; unknown EEXIST untouched; concurrent control one winner',async()=>{
 await fixture();const parent=await fs.mkdtemp(path.join(home,'fault-area-'));
 const area=(await coding.managedAreaControl({version:1,operationId:'fault',op:'allow',expectedPeRevision:0,parent:{path:parent}})).area;
 const input={area,access:'user',conversationId:'bind-fault'};
 await assert.rejects(coding.allocateManagedLocation(input,async()=>{throw new Error('injected bind failure');}),/conversation-binding/);
 const project=await coding.allocateManagedLocation(input,async p=>p);assert.ok(project.id);
 const outcomes=await Promise.allSettled([coding.allocateManagedLocation({...input,conversationId:'race'},async p=>p),coding.allocateManagedLocation({...input,conversationId:'race'},async p=>p)]);
 assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1);
 const {createHash}=await import('node:crypto');const key=createHash('sha256').update('zer0-managed-v1\0user\0unknown').digest('hex');const dir=path.join(area.path,'zer0-'+key.slice(0,12));await fs.mkdir(dir);await fs.writeFile(path.join(dir,'evidence'),'keep');
 await assert.rejects(coding.allocateManagedLocation({...input,conversationId:'unknown'},async p=>p));assert.equal(await fs.readFile(path.join(dir,'evidence'),'utf8'),'keep');
});

test('capacity refuses budget, floor, location count and unsafe measurement without changing any store',async()=>{
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'capacity-'));
 let area=(await coding.managedAreaControl({version:1,operationId:'capacity',op:'allow',expectedPeRevision:0,parent:{path:parent}})).area;
 const project=await coding.allocateManagedLocation({area,access:'user',conversationId:'first'},async p=>p);
 const file=path.join(f.root,'permissions/store.json'),codeFile=path.join(f.root,'coding/store.json');
 const original=JSON.parse(await fs.readFile(file,'utf8'));
 for(const limits of [{...area.limits,budgetBytes:1},{...area.limits,freeFloorBytes:Number.MAX_SAFE_INTEGER},{...area.limits,maxLocations:1}]){
  // Closed fixture form, never production defaults or UI policy.
  const next=structuredClone(original);next.managedAreas[0].limits=limits;await fs.writeFile(file,JSON.stringify(next));area=next.managedAreas[0];const before=await fs.readFile(file),code=await fs.readFile(codeFile),names=await fs.readdir(area.path);
  await assert.rejects(coding.allocateManagedLocation({area,access:'user',conversationId:'second'},async p=>p),error=>{assert.match(String(error),/space is full/);assert.equal((error as {canRaise:boolean}).canRaise,limits.budgetBytes===1);return true;});
  assert.deepEqual(await fs.readFile(file),before);assert.deepEqual(await fs.readFile(codeFile),code);assert.deepEqual(await fs.readdir(area.path),names);
 }
 await fs.writeFile(file,JSON.stringify(original));area=original.managedAreas[0];
 const link=path.join(area.path,'unsafe');await fs.symlink(parent,link);
 await assert.rejects(coding.allocateManagedLocation({area,access:'user',conversationId:'second'},async p=>p),/couldn't be measured/);await fs.unlink(link);
 responses.push({action:'CREATE',path:'app/retained.txt',text:'retained bytes\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Build retained work'});assert.equal(task.status,'review_ready');
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);await coding.mergeTask(task.id,task.binding!.digest);
 const measured=await coding.getManagedArea();assert.ok(measured.usage!.worktrees.some(w=>w.path===task.worktreePath&&w.bytes>0));
 const store=JSON.parse(await fs.readFile(codeFile,'utf8'));store.tasks=[];await fs.writeFile(codeFile,JSON.stringify(store));
 assert.deepEqual((await coding.getManagedArea()).usage?.worktrees,measured.usage?.worktrees);
});

test('PE v2/v3 dormant fields are carried unchanged, without Coding variant activation',async()=>{
 const f=await fixture(),file=path.join(f.root,'permissions/store.json');
 for(const variant of [2,3] as const){
  const parent=await fs.mkdtemp(path.join(home,'variant-')),legacy={schemaVersion:variant,principal:'local-owner',revision:9,grants:[],workspaceGrants:[],savedAt:1,...(variant===3?{callerGrants:[],callerDecisions:[]}:{})};await fs.writeFile(file,JSON.stringify(legacy));
  await coding.managedAreaControl({version:1,operationId:'v'+variant,op:'allow',expectedPeRevision:9,parent:{path:parent}});
  const next=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(next.variant,variant);assert.deepEqual(next.workspaceGrants,legacy.workspaceGrants);if(variant===3){assert.deepEqual(next.callerGrants,legacy.callerGrants);assert.deepEqual(next.callerDecisions,legacy.callerDecisions);}assert.equal(await permissions.workspacePermissionVersion(f.root),variant);assert.equal(JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8')).schemaVersion,1);
 }
});
