import assert from 'node:assert/strict';
import {after,mock,test} from 'node:test';
const actual=await import('./codingBuildPreview.js');let dispatched=0;
mock.module(new URL('./codingBuildPreview.ts',import.meta.url).href,{namedExports:{...actual,openBuildPreview:async()=>{dispatched++;throw new Error('Disabled path dispatched');}}});
const {coding,fixture,fs,path,home,responses,permissions,config}=await import('./codingBuild.fixture.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
let serial=0;
async function htmlCandidate(){await fixture();const project=await coding.createCodingBuildProject({destination:home,name:`preview-deferral-${++serial}`});responses.push({action:'CREATE',path:'app/index.html',text:'<h1>Retained source</h1>'},{action:'FINAL',summary:'done'});const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Create HTML'});assert.equal(task.status,'review_ready');return {project,task};}
async function refuses(id:string,confirm=true){await assert.rejects(coding.previewCodingBuildTask(id,confirm),error=>error instanceof coding.CodingControlRefusal&&error.status===409&&/Preview.*disabled/i.test(error.message));assert.equal(dispatched,0);}
test('review-ready, approved and saved project never gain Preview while source/Review/Apply remain functional',async()=>{
 const {task}=await htmlCandidate(),file=path.join((await config.readConfig()).dataRoot,'coding/store.json');
 for(const state of ['review_ready','approved','merged']){
  const before=await fs.readFile(file);await refuses(task.id);assert.deepEqual(await fs.readFile(file),before);
  const page=await coding.getCodingBuildTaskPage(task.id);assert.equal(page.task!.status,state);assert.equal(page.task!.previewAvailable,false);assert.equal(page.task!.previewSource,undefined);
  if(state==='review_ready'){assert.match((await coding.getCodingBuildCandidatePage(task.id)).text,/Retained source/);await coding.reviewTask(task.id,'approve','',task.binding!.digest);}
  if(state==='approved')assert.equal((await coding.mergeTask(task.id,task.binding!.digest)).status,'merged');
 }
});
test('revocation, source substitution, missing identity and missing confirmation all refuse before dispatch',async()=>{
 const {project,task}=await htmlCandidate();await permissions.revokeProject(project.id);
 await fs.writeFile(path.join(task.worktreePath!,'app/index.html'),'<h1>Unverified substitution</h1>');
 await refuses(task.id);await refuses(task.id,false);await refuses('task_missing');
});
