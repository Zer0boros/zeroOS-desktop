/** B16 follow-up (CR L3): Undo on the scoped v5 path (manual scoped approval with an explicit local version), including
 * failure injection after intent and an explicit resume. Same saved-version inverse as created projects. */
import assert from 'node:assert/strict';
import {test, after} from 'node:test';
import {coding, fs, path, git, home} from './codingBuild.fixture.js';
import {setup, script} from './scopedSave.fixture.js';
import {assertCodingPrimaryClean} from './codingCandidate.js';
after(async()=>{coding.setUndoFaultForTests(null);await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

async function scopedApplied(text:string){
 const f=await setup(),head=await git(f.repo,'rev-parse','HEAD');script(text);
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Update'});
 assert.equal(task.build?.version,5);assert.equal(task.status,'review_ready');
 await coding.reviewTask(task.id,'approve','',task.binding!.digest,true);
 const saved=await coding.mergeTask(task.id,task.binding!.digest);
 assert.equal(saved.status,'merged',JSON.stringify(saved.error));assert.equal(saved.savedVersion?.parent,head);assert.equal(saved.preApplySnapshot,undefined);
 return {f,head,task:saved};
}
async function undoneExactly(x:Awaited<ReturnType<typeof scopedApplied>>){
 const t=(await coding.listStatus()).tasks.find(t=>t.id===x.task.id)!,saved=x.task.savedVersion!;
 assert.equal(t.undo?.phase,'undone');assert.match(t.undo!.commit!,/^[a-f0-9]{40}$/);
 assert.equal(await git(x.f.repo,'rev-parse','HEAD'),t.undo!.commit);assert.equal(await git(x.f.repo,'rev-parse','HEAD^'),saved.commit);
 assert.equal(await git(x.f.repo,'rev-parse','HEAD^{tree}'),await git(x.f.repo,'rev-parse',saved.parent+'^{tree}'));
 assert.equal(await fs.readFile(path.join(x.f.repo,'index.html'),'utf8'),'<p>before</p>\n');
 await assertCodingPrimaryClean(x.f.repo,t.undo!.commit!);assert.equal(coding.hasUnresolvedApplication(t),false);
}

test('scoped v5: Undo records a new local version on top through the scoped fence; a fault after intent is resumed exactly once',async()=>{
 const x=await scopedApplied('<p>scoped</p>\n');
 await coding.undoApplyTask(x.task.id,x.task.binding!.digest,true);await undoneExactly(x);
 await assert.rejects(coding.undoApplyTask(x.task.id,x.task.binding!.digest,true),/already undone/);
 for(const step of ['inverse-applied','version-saved','audit-verified']){
  const y=await scopedApplied('<p>scoped '+step+'</p>\n');let fired=false;
  coding.setUndoFaultForTests(s=>{if(s===step&&!fired){fired=true;throw new Error('injected '+step);}});
  try{await assert.rejects(coding.undoApplyTask(y.task.id,y.task.binding!.digest,true),(e:Error)=>e.message===coding.UNDO_FAILED_COPY);}finally{coding.setUndoFaultForTests(null);}
  assert.ok(fired);assert.equal((await coding.listStatus()).tasks.find(t=>t.id===y.task.id)!.undo?.phase,'failed');
  const count=Number(await git(y.f.repo,'rev-list','--count','HEAD'));
  await coding.resumeUndoTask(y.task.id,y.task.binding!.digest,true);await undoneExactly(y);
  assert.ok(Number(await git(y.f.repo,'rev-list','--count','HEAD'))-count<=1,step+': never a second Undo version');
 }
});
