import assert from 'node:assert/strict';
import {test,after,afterEach} from 'node:test';
import {coding,permissions,fixture,fs,path,home} from './codingBuild.fixture.js';
import {simulateRootDataVolume} from './fsIdentity.fixture.js';
import {setVolumeSourceForTesting} from './fsIdentity.js';
const walk=(v:unknown):unknown=>Array.isArray(v)?v.map(walk):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,['dev','device','commonDevice'].includes(k)&&typeof x==='number'?x+2:walk(x)])):v;
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
afterEach(()=>setVolumeSourceForTesting(undefined));
async function setup(renumber:boolean){
 simulateRootDataVolume();const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'reallow-'));
 const area=(await coding.managedAreaControl({version:2,operationId:'area',op:'allow',parent:{path:parent},makeDefault:true,expectedPeRevision:(await permissions.readManagedArea()).peRevision})).area;
 const project=await coding.allocateManagedLocation({area,access:'user',conversationId:'reallow'},async p=>p);
 await permissions.revokeProject(project.id);
 const file=path.join(f.root,'permissions/store.json');if(renumber)await fs.writeFile(file,JSON.stringify(walk(JSON.parse(await fs.readFile(file,'utf8'))),null,2)+'\n');
 return {...f,area:(await permissions.readManagedArea()).area!,project,file,input:{projectId:project.id,access:'user',conversationId:'reallow'}};
}
for(const renumber of [false,true])test(`explicit managed reapproval ${renumber?'after renumbering':'same boot'} preserves history and separate saving consent`,async()=>{
 const f=await setup(renumber),before=await fs.readFile(f.file,'utf8'),codingBefore=await fs.readFile(path.join(f.root,'coding/store.json'));
 await permissions.verifyManagedArea(f.area);
 await assert.rejects(coding.allocateManagedLocation({area:f.area,access:'user',conversationId:'reallow'},async p=>p),/revoked/);
 await coding.withManagedFolderApproval(f.input,async view=>{assert.equal(view.authorized,false);});
 assert.equal(await fs.readFile(f.file,'utf8'),before,'inspection never grants');
 const saving=JSON.parse(before).autoSaveConsents;
 await coding.withManagedFolderApproval(f.input,async(view,grant)=>{assert.equal(view.authorized,false);await grant();});
 assert.equal((await permissions.authorize('coding.task.create',f.project.id)).allowed,true);
 const old=JSON.parse(before),now=JSON.parse(await fs.readFile(f.file,'utf8'));
 assert.deepEqual(now.managedAreas,old.managedAreas,'historical area approvals unchanged');
 assert.deepEqual(now.grants.filter((g:{projectId:string})=>g.projectId!==f.project.id),old.grants.filter((g:{projectId:string})=>g.projectId!==f.project.id));
 assert.deepEqual(now.autoSaveConsents,saving,'legacy save records untouched');
 assert.deepEqual(await fs.readFile(path.join(f.root,'coding/store.json')),codingBefore);
 await assert.rejects(coding.withManagedFolderApproval(f.input,async(_view,grant)=>grant()),/already allowed/);
});
for(const fault of ['replacement','drift','revocation'] as const)test(`renumbered reapproval refuses ${fault} during confirmation`,async()=>{
 const f=await setup(true);
 await assert.rejects(coding.withManagedFolderApproval(f.input,async(_view,grant)=>{
  if(fault==='replacement'){await fs.rename(f.area.path,f.area.path+'-held');await fs.mkdir(f.area.path);}
  if(fault==='drift'){const file=path.join(f.root,'coding/store.json'),s=JSON.parse(await fs.readFile(file,'utf8'));s.projects.find((p:{id:string})=>p.id===f.project.id).name='changed';await fs.writeFile(file,JSON.stringify(s));}
  if(fault==='revocation')await permissions.revokeProject(f.project.id);
  const before=await fs.readFile(f.file);try{await grant();}finally{assert.deepEqual(await fs.readFile(f.file),before,'refusal does not write PE');}
 }));
 assert.equal((await permissions.authorize('coding.task.create',f.project.id)).allowed,false);
});
