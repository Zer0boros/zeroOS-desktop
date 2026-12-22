/** B16 undo-obs: Undo state is part of the read-only Build observation contract so a reload does not offer Undo again. */
import assert from 'node:assert/strict';
import {test, after} from 'node:test';
import {coding, fixture, fs, path, responses, home, git} from './codingBuild.fixture.js';
after(async()=>{coding.setUndoFaultForTests(null);await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

async function applied() {
 const f=await fixture(), p=f.project, rel='src/output.txt';
 responses.push({action:'WRITE',path:rel,text:'applied\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:p.id,prompt:'Build Undo observation fixture'});
 assert.equal(task.status,'review_ready');
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 const merged=await coding.mergeTask(task.id,task.binding!.digest);
 return {...f,p,rel,task:merged,file:path.join(f.root,'coding/store.json'),side:path.join(f.root,'coding/undo',merged.id+'.json')};
}
const page=async(id:string,options?:{revision?:string})=>coding.getCodingBuildTaskPage(id,options);
const undoOf=async(id:string)=>(await page(id)).task?.undo;

test('after Undo the task observation reports undone and a new revision (so a reload does not offer Undo again)',async()=>{
 const f=await applied();
 const before=await page(f.task.id);
 assert.equal(before.task!.status,'merged');
 assert.equal(before.task!.undo?.state,'none','before Undo the observation is explicitly none');
 const storeBefore=await fs.readFile(f.file);
 const sideBefore=await fs.readFile(f.side);
 await coding.undoApplyTask(f.task.id,f.task.binding!.digest,true);
 const after=await page(f.task.id);
 assert.equal(after.task!.undo?.state,'undone','undone Apply must be visible on the observation, not inferred from status alone');
 assert.notEqual(after.revision,before.revision,'pollers must see a new revision when Undo state changes');
 assert.equal((await page(f.task.id,{revision:after.revision})).unchanged,true);
 const catalog=(await coding.getCodingBuildCatalog()).tasks.find(t=>t.id===f.task.id);
 assert.equal(catalog?.undo?.state,'undone');
 // Observation stays read-only after the Undo itself (no extra store or sidecar write).
 const storeAfterUndo=await fs.readFile(f.file);
 const sideAfterUndo=await fs.readFile(f.side);
 await page(f.task.id);
 assert.deepEqual(await fs.readFile(f.file),storeAfterUndo);
 assert.deepEqual(await fs.readFile(f.side),sideAfterUndo);
 assert.notEqual(Buffer.compare(storeBefore,storeAfterUndo),0,'Undo itself still published');
 void sideBefore;
});

test('resume and abandon states are observable, and an unfinished Undo is undo-incomplete (resumable)',async()=>{
 const f=await applied();
 let fired=false;
 coding.setUndoFaultForTests(s=>{if(s==='checked'&&!fired){fired=true;throw new Error('injected');}});
 await assert.rejects(coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),/could not be copied|injected|UNDO|failed/i);
 coding.setUndoFaultForTests(null);
 assert.ok(fired);
 const incomplete=await page(f.task.id);
 assert.equal(incomplete.task!.undo?.state,'undo-incomplete','undoing or failed is resumable; do not offer a new Undo');
 const midRevision=incomplete.revision;
 const resumed=await coding.resumeUndoTask(f.task.id,f.task.binding!.digest,true);
 assert.equal(resumed.undo?.phase,'undone');
 const afterResume=await page(f.task.id);
 assert.equal(afterResume.task!.undo?.state,'undone');
 assert.notEqual(afterResume.revision,midRevision);

 const g=await applied();
 fired=false;
 coding.setUndoFaultForTests(s=>{if(s==='checked'&&!fired){fired=true;throw new Error('injected');}});
 await assert.rejects(coding.undoApplyTask(g.task.id,g.task.binding!.digest,true),/could not be copied|injected|UNDO|failed/i);
 coding.setUndoFaultForTests(null);
 const beforeAbandon=await page(g.task.id);
 assert.equal(beforeAbandon.task!.undo?.state,'undo-incomplete');
 await coding.abandonUndoTask(g.task.id,g.task.binding!.digest,true);
 const afterAbandon=await page(g.task.id);
 assert.equal(afterAbandon.task!.undo?.state,'abandoned');
 assert.notEqual(afterAbandon.revision,beforeAbandon.revision);
 const catalog=(await coding.getCodingBuildCatalog()).tasks.find(t=>t.id===g.task.id);
 assert.equal(catalog?.undo?.state,'abandoned');
});

test('a missing match or corrupt sidecar is unknown (fail safe: no Undo offered); a missing file with no record is none',async()=>{
 const f=await applied();
 const none=await undoOf(f.task.id);
 assert.equal(none?.state,'none');
 await fs.writeFile(f.side,'{not-json');
 const corrupt=await page(f.task.id);
 assert.equal(corrupt.task!.undo?.state,'unknown','unreadable sidecar must not look like none, or a reload would offer Undo');
 assert.equal((await page(f.task.id,{revision:corrupt.revision})).unchanged,true);
 // restore a valid sidecar then delete it: imported Apply without a sidecar is still none
 // (created projects also have no sidecar until Undo starts; missing cannot be told from never-written).
 await fs.rm(f.side);
 const missing=await page(f.task.id);
 assert.equal(missing.task!.undo?.state,'none');
});
