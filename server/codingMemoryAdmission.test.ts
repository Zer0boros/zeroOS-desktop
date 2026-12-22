import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {coding,fixture,ramSample,responses,calls,fs,path,home} from './codingBuild.fixture.js';
import {defaultRamLimits} from '../shared/contracts/runtimePreferences.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
test('RAM admission refusal retains the exact reason, no candidate and exact sampled audit facts',async()=>{
 const f=await fixture();ramSample.pressureLevel='critical';ramSample.headroomGb=3.25;ramSample.swap.usedGb=0;
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build a tiny calculator'});
 assert.equal(task.status,'failed');assert.match(task.error!.why,/memory pressure is critical/);
 assert.match(task.error!.change,/memory.*new request/i);assert.doesNotMatch(task.error!.change,/refine|retained/);
 assert.equal(task.build!.steps.length,0);assert.equal(calls.length,0);assert.ok(!task.binding);assert.ok(!task.diff);
 const view=await coding.getCodingBuildTaskPage(task.id);assert.equal(view.task!.candidateRecorded,false);assert.equal(view.task!.dispositionAvailable,true);
 const event=(await fs.readFile(path.join(f.root,'coding/audit.log'),'utf8')).trim().split('\n').map(x=>JSON.parse(x)).find(x=>x.action==='coding_memory_admission');
 assert.equal(event.taskId,task.id);assert.equal(event.pressureLevel,'critical');assert.equal(event.headroomGb,3.25);assert.equal(event.swapUsedGb,0);assert.equal(event.sampledAt,ramSample.sampledAt);
 await assert.rejects(coding.getCodingBuildResult(task.id));
});

test('Coding passes admission with normal pressure and the MacBook leftover swap sample',async()=>{
 const f=await fixture();ramSample.pressureLevel='normal';ramSample.headroomGb=17.28;ramSample.swap.usedGb=3.44;
 responses.push({action:'CREATE',path:'src/index.html',text:'<!doctype html><title>Hello</title><p>Hello</p>\n'}, {action:'FINAL',summary:'Created the page.'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build a tiny Hello page'});
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 assert.deepEqual(task.changedFiles,['src/index.html']);
 assert.equal(calls.length,2);
 const event=(await fs.readFile(path.join(f.root,'coding/audit.log'),'utf8')).trim().split('\n').map(x=>JSON.parse(x)).find(x=>x.action==='coding_memory_admission');
 assert.equal(event.pressureLevel,'normal');assert.equal(event.headroomGb,17.28);assert.equal(event.swapUsedGb,3.44);
});

// 206 review F2: after a model load leaves 4.5 GB free on a 24 GB Mac, RAM Police says "high"; that alone must not refuse
// the next Coding task. Swap rising fast at the same level still refuses.
test('206 F2: memory "high" left by a loaded model does not refuse the next Coding task; rising swap still does',async()=>{
 const sample=ramSample as unknown as Record<string,unknown>&{swap:{usedGb:number}};
 const before={...sample,policy:{...(sample.policy as object)}};
 try {
  const f=await fixture();Object.assign(sample,{pressureLevel:'high',headroomGb:4.5,swapRisingFast:false,policy:{...(before.policy as object),...defaultRamLimits(24)}});sample.swap.usedGb=0;
  responses.push({action:'CREATE',path:'src/index.html',text:'<!doctype html><title>Hi</title><p>Hi</p>\n'}, {action:'FINAL',summary:'Created the page.'});
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build a tiny Hi page'});
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));
  const g=await fixture();Object.assign(sample,{pressureLevel:'high',headroomGb:4.5,swapRisingFast:true,policy:{...(before.policy as object),...defaultRamLimits(24)}});
  const refused=await coding.createCodingBuildTask({projectId:g.project.id,prompt:'Build a tiny calculator'});
  assert.equal(refused.status,'failed');assert.match(refused.error!.why,/memory pressure is high/);
  assert.match(refused.error!.change,/memory.*new request/i);
 } finally { for (const key of Object.keys(sample)) if (!(key in before)) delete sample[key]; Object.assign(sample,before); }
});
