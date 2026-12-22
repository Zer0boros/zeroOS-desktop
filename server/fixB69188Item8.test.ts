/** fix-b69188 (8): Changes pages reuse one result check per candidate; any new candidate, Apply, Undo or repo change re-checks. */
import assert from 'node:assert/strict';
import {test, after} from 'node:test';
import {coding, fixture, fs, path, responses, home, git} from './codingBuild.fixture.js';
after(async()=>{coding.resultCheckStatsForTests({enabled:true});await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

const big=(tag:string)=>[0,1,2].map(i=>({version:2,action:'CREATE',path:`src/${tag}${i}.txt`,text:`${tag}${i}`.repeat(15000),note:'n'}));
async function draft(projectId:string,tag:string){
 responses.push(...big(tag),{version:2,action:'FINAL',summary:'done',note:'n'});
 const task=await coding.createCodingBuildTask({projectId,prompt:'Build bounded diff observation'});
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));return task;
}
async function allPages(id:string){const pages=[];let cursor:string|undefined;do{const p=await coding.getCodingBuildCandidatePage(id,cursor);pages.push(p);cursor=p.nextCursor??undefined;}while(cursor);return pages;}
const runs=()=>coding.resultCheckStatsForTests().runs;
const reset=(enabled=true)=>coding.resultCheckStatsForTests({enabled,reset:true});

test('page 2+ reuses the one check and every page is identical to the uncached read',async()=>{
 const f=await fixture(),task=await draft(f.project.id,'a');
 reset(false);const uncached=await allPages(task.id);assert.ok(uncached.length>=3);assert.equal(runs(),uncached.length,'uncached: one full check per page');
 reset(true);const cached=await allPages(task.id);assert.equal(runs(),1,'cached: page 2+ never re-run the check');
 assert.deepEqual(cached,uncached);
 assert.equal(cached.map(p=>p.text).join(''),task.diff);
});

test('a new candidate, a store edit or a git change re-checks; another task never reuses this entry',async()=>{
 const f=await fixture(),a=await draft(f.project.id,'b');
 reset();const first=await coding.getCodingBuildCandidatePage(a.id);assert.equal(runs(),1);
 await coding.getCodingBuildCandidatePage(a.id,first.nextCursor!);assert.equal(runs(),1);
 const b=await draft(f.project.id,'c');
 await coding.getCodingBuildCandidatePage(a.id,first.nextCursor!);assert.equal(runs(),2,'a new candidate (store write) invalidates');
 const pb=await coding.getCodingBuildCandidatePage(b.id);assert.equal(runs(),3,'the other candidate runs its own check');
 assert.equal(pb.text,b.diff!.slice(0,32768));assert.notEqual(pb.revision,first.revision);
 await assert.rejects(coding.getCodingBuildCandidatePage(b.id,first.nextCursor!));
 // An edit to the task record outside the store writer (no generation bump) still changes the stamp.
 const file=path.join(f.root,'coding/store.json'),raw=await fs.readFile(file,'utf8'),store=JSON.parse(raw);
 store.tasks.find((t:{id:string})=>t.id===a.id).updatedAt++;await fs.writeFile(file,JSON.stringify(store));
 reset();await coding.getCodingBuildCandidatePage(a.id);await coding.getCodingBuildCandidatePage(a.id,first.nextCursor!);
 await fs.writeFile(file,raw);await coding.getCodingBuildCandidatePage(a.id,first.nextCursor!);assert.equal(runs(),2,'task record change re-checks');
 // Git metadata of the candidate worktree changed (index rewritten).
 const gitDir=(await git(a.worktreePath!,'rev-parse','--absolute-git-dir'));const idx=path.join(gitDir,'index');
 const later=new Date(Date.now()+5000);await fs.utimes(idx,later,later);
 await coding.getCodingBuildCandidatePage(a.id,first.nextCursor!);assert.equal(runs(),3,'worktree index change re-checks');
 const head=path.join(f.project.realPath,'.git','HEAD');await fs.utimes(head,later,later);
 await coding.getCodingBuildCandidatePage(a.id,first.nextCursor!);assert.equal(runs(),4,'project HEAD change re-checks');
 await coding.getCodingBuildCandidatePage(a.id,first.nextCursor!);assert.equal(runs(),4);
});

test('Apply and Undo re-check; after Undo the page is refused exactly like the uncached read',async()=>{
 const f=await fixture(),task=await draft(f.project.id,'d');
 reset();const first=await coding.getCodingBuildCandidatePage(task.id);assert.equal(runs(),1);
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 const merged=await coding.mergeTask(task.id,task.binding!.digest);assert.equal(merged.status,'merged');
 const afterApply=await coding.getCodingBuildCandidatePage(task.id,first.nextCursor!);assert.equal(runs(),2,'Apply invalidates');
 const cachedPages=await allPages(task.id);assert.equal(runs(),2,'applied pages reuse their own check');
 reset(false);assert.deepEqual(await allPages(task.id),cachedPages,'applied output identical to uncached');assert.equal(afterApply.text,cachedPages[1].text);
 reset(true);await allPages(task.id);assert.equal(runs(),1);
 const undone=await coding.undoApplyTask(task.id,task.binding!.digest,true);assert.equal(undone.undo?.phase,'undone');
 await assert.rejects(coding.getCodingBuildCandidatePage(task.id,first.nextCursor!),/undone/);assert.equal(runs(),2,'Undo invalidates');
 reset(false);await assert.rejects(coding.getCodingBuildCandidatePage(task.id,first.nextCursor!),/undone/);
});
