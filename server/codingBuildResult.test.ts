import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {coding,fixture,fs,path,responses,permissions,home,git,config} from './codingBuild.fixture.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
test('current candidate result reports verified draft files and refuses source substitution',async()=>{
 await fixture();const project=await coding.createCodingBuildProject({destination:home,name:'result-draft'});
 responses.push({action:'WRITE',path:'app/index.html',text:'<!doctype html><title>SYNTHETIC Run51</title>\n'},{action:'FINAL',summary:'synthetic'});
 const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Build synthetic result'});assert.equal(task.status,'review_ready');
 const result=await coding.getCodingBuildResult(task.id,'app/index.html');assert.equal(result.state,'draft');assert.deepEqual(result.files.map(f=>f.path),['app/index.html']);assert.equal(result.file?.text,'<!doctype html><title>SYNTHETIC Run51</title>\n');assert.equal(result.directory,project.realPath);
 await fs.writeFile(path.join(task.worktreePath!,'app/index.html'),'substituted\n');await assert.rejects(coding.getCodingBuildResult(task.id),/changed|differs/i);
});
test('applied created and imported results retain exact output scope; drift and revoked grants refuse',async()=>{
 for(const created of [true,false]){const f=await fixture(),p=created?await coding.createCodingBuildProject({destination:home,name:'applied-'+Date.now()}):f.project,rel=created?'app/index.html':'src/output.txt';
 responses.push({action:'WRITE',path:rel,text:'synthetic result\n'},{action:'FINAL',summary:'done'});const task=await coding.createCodingBuildTask({projectId:p.id,prompt:'Build synthetic'});await coding.reviewTask(task.id,'approve','',task.binding!.digest);await coding.mergeTask(task.id,task.binding!.digest);
 const result=await coding.getCodingBuildResult(task.id,rel);assert.equal(result.state,'applied');assert.equal(result.file!.text,'synthetic result\n');assert.equal(result.directory,p.realPath);assert.equal(await fs.readFile(path.join(p.realPath,rel),'utf8'),result.file!.text);
 const records=await fs.readFile(path.join(f.root,'coding/store.json'));await permissions.revokeProject(p.id);await assert.rejects(coding.getCodingBuildResult(task.id),/authority|grant|approval/i);assert.deepEqual(await fs.readFile(path.join(f.root,'coding/store.json')),records);
 }
});

import {mock} from 'node:test';
test('data-root change during candidate read refuses bytes and preserves the original task',async()=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/result.txt',text:'root-bound\n'},{action:'FINAL',summary:'done'});const t=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build root-bound result'});const file=path.join(f.root,'coding/store.json'),before=await fs.readFile(file),other=await fs.mkdtemp(path.join(home,'other-root-'));const original=fs.open;let changed=false;const hook=mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{if(!changed&&String(args[0])===path.join(t.worktreePath!,'src/result.txt')){changed=true;await config.writeConfig({dataRoot:other,layoutVersion:1});}return original(...args);});try{await assert.rejects(coding.getCodingBuildResult(t.id,'src/result.txt'),/root|unavailable|not found|changed/i);assert.ok(changed);assert.deepEqual(await fs.readFile(file),before);}finally{hook.mock.restore();await config.writeConfig({dataRoot:f.root,layoutVersion:1});}
});
