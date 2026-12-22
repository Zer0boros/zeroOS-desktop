import assert from 'node:assert/strict';
import {coding,permissions,config,fs,path,home} from './codingBuild.fixture.js';
assert.equal(config.configFilePath(),path.join(home,'.zeroos/config.json'));
const root=(await config.readConfig()).dataRoot,phase=process.argv[2];
const area=(await permissions.readManagedArea()).area!;
const file=path.join(root,'coding/store.json'),before=await fs.readFile(file);
await fs.writeFile(path.join(home,'before-restart-coding.json'),before,{flag:'wx'});
if(phase==='provenance'){
 await assert.rejects(coding.allocateManagedLocation({area,access:'user',conversationId:'fault'},async p=>p),/provenance/);
 assert.deepEqual(await fs.readFile(file),before);
}else{
 const project=await coding.allocateManagedLocation({area,access:'user',conversationId:'fault'},async p=>p);
 assert.equal((await permissions.authorize('coding.task.create',project.id)).allowed,true);
 assert.equal((await coding.listStatus()).tasks.length,0);
 assert.equal((await coding.listStatus()).projects.filter(p=>p.realPath.startsWith(area.path+'/')).length,1);
}
console.log(JSON.stringify({phase,restart:true,retained:true,tasks:0}));
