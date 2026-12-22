import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {coding,permissions,fixture,fs,path,home,controls,responses,git} from './codingBuild.fixture.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
async function allow(name:string,makeDefault:boolean){const parent=await fs.mkdtemp(path.join(home,name));return (await coding.managedAreaControl({version:2,operationId:name,op:'allow',expectedPeRevision:(await permissions.readManagedArea()).peRevision??0,parent:{path:parent},makeDefault})).area;}
async function choose(area:{id:string;revision:number}){return coding.managedAreaControl({version:2,operationId:'choose',op:'set-default',areaId:area.id,expectedRevision:area.revision,expectedPeRevision:(await permissions.readManagedArea()).peRevision});}

test('two explicit areas, default changes only new allocations; old grants survive',async()=>{
 const f=await fixture(),a=await allow('a-',true);
 const old=await coding.allocateManagedLocation({area:a,access:'user',conversationId:'old'},async p=>p);
 const b=await allow('b-',false);assert.equal((await permissions.readManagedArea()).area?.id,a.id);
 const before=JSON.parse(await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8'));
 await choose(b);assert.equal((await permissions.readManagedArea()).area?.id,b.id);
 const after=JSON.parse(await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8'));
 assert.deepEqual(after.managedAreas,before.managedAreas);assert.deepEqual(after.autoSaveConsents,before.autoSaveConsents);assert.deepEqual(after.grants,before.grants);
 await coding.checkManagedBuildAdmission(old.id);
 const fresh=await coding.allocateManagedLocation({area:b,access:'user',conversationId:'new'},async p=>p);assert.equal(fresh.buildCreated?.managed?.areaId,b.id);
 // Failed conversation binding cannot allocate a duplicate on a different area.
 await assert.rejects(coding.allocateManagedLocation({area:b,access:'user',conversationId:'old'},async p=>p),/allocation.*area|original area/i);
 await coding.managedAreaControl({version:2,operationId:'revoke-b',op:'revoke',areaId:b.id,expectedRevision:b.revision,expectedPeRevision:(await permissions.readManagedArea()).peRevision});
 assert.equal((await permissions.readManagedArea()).area,null);await coding.checkManagedBuildAdmission(old.id);assert.equal((await permissions.authorize('coding.task.create',fresh.id)).allowed,false);
 await assert.rejects(choose(b),/unavailable/);await choose(a);assert.equal((await permissions.readManagedArea()).area?.id,a.id);
});


test('held Build keeps exact task and original area through default switch and stops for Review; later chats use new default',async()=>{
 await fixture();const a=await allow('held-a-',true),b=await allow('held-b-',false);
 const {chat,turn,script}=await import('./managedAutoSave.fixture.js'),id=await chat('held-chat'),first=await turn(id,'held-first');script('<p>first</p>\n');
 let release!:()=>void;controls.hold=()=>new Promise<void>(resolve=>{release=resolve;});
 const pending=coding.submitConversationCodingTask(first.issued.reservation,false);
 for(let i=0;!release&&i<1000;i++)await new Promise(r=>setTimeout(r,5));assert.ok(release);
 const active=await coding.listStatus();assert.ok(active.activeTaskId);await choose(b);assert.equal((await coding.listStatus()).activeTaskId,active.activeTaskId);
 controls.hold=undefined;release();const held=await pending;assert.equal(held.id,active.activeTaskId);assert.equal(held.status,'review_ready',JSON.stringify(held.error));assert.equal(held.projectId,first.project.id);assert.equal(held.savedVersion??null,null,'no automatic save (zer0a-gates)');
 const fresh=await turn(await chat('new-default'),'new-default');assert.equal(fresh.project.buildCreated?.managed?.areaId,b.id);script('<p>new</p>\n');const manual=await coding.submitConversationCodingTask(fresh.issued.reservation,false);assert.equal(manual.status,'review_ready');
});

test('area capacity and revoke are independent; null default, overlap, stale selection and restart observation refuse fallback',async()=>{
 const f=await fixture(),a=await allow('capacity-a-',false);assert.equal((await permissions.readManagedArea()).area,null);await choose(a);const b=await allow('capacity-b-',false);
 const p=await coding.allocateManagedLocation({area:a,access:'user',conversationId:'capacity-existing'},async p=>p),file=path.join(f.root,'permissions/store.json');
 const raw=JSON.parse(await fs.readFile(file,'utf8'));raw.managedAreas.find((x:{id:string})=>x.id===a.id).limits.maxLocations=1;await fs.writeFile(file,JSON.stringify(raw));
 const limited=permissions.resolveManagedArea(permissions.parsePermissionStore(raw),a.id)!;
 await assert.rejects(coding.allocateManagedLocation({area:limited,access:'user',conversationId:'capacity-full'},async p=>p),/space is full/);
 await coding.allocateManagedLocation({area:b,access:'user',conversationId:'other-capacity'},async p=>p);
 const revision=(await permissions.readManagedArea()).peRevision;await assert.rejects(coding.managedAreaControl({version:2,op:'set-default',operationId:'stale',areaId:b.id,expectedRevision:b.revision,expectedPeRevision:revision-1}),/revision changed/);
 await assert.rejects(coding.managedAreaControl({version:2,op:'allow',operationId:'overlap',parent:{path:a.path},makeDefault:false,expectedPeRevision:revision}),/overlap/);
 await coding.managedAreaControl({version:2,op:'revoke',operationId:'revoke-a',areaId:a.id,expectedRevision:a.revision,expectedPeRevision:revision});
 assert.equal((await permissions.readManagedArea()).area,null);assert.equal((await permissions.authorize('coding.task.create',p.id)).allowed,false);assert.ok((await permissions.readManagedArea(undefined,b.id)).area);
 const before=await fs.readFile(file);permissions.parsePermissionStore(JSON.parse(before.toString()));await permissions.readManagedArea();assert.deepEqual(await fs.readFile(file),before);
});
