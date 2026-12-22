/** int-b69190: the fix-b69188 (8) result-check cache with Codex's ?sourceDiff=1 (eace004). Only a plain whole-result read
 * seeds the cache, the cache never serves a result view, and a source-diff read always runs its own full check. */
import assert from 'node:assert/strict';
import {test, after} from 'node:test';
import {coding, fixture, fs, responses, home} from './codingBuild.fixture.js';
after(async()=>{coding.resultCheckStatsForTests({enabled:true});await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

const stats=()=>coding.resultCheckStatsForTests();
test('a sourceDiff read is never served from, and never seeds, the whole-result check cache',async()=>{
 const f=await fixture();
 responses.push({version:2,action:'CREATE',path:'src/a.txt',text:'a\n',note:'n'},{version:2,action:'FINAL',summary:'done',note:'n'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build a file'});
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 // Empty cache: a sourceDiff read runs the full check, carries file.before and leaves nothing to reuse.
 coding.resultCheckStatsForTests({enabled:true,reset:true});
 const withDiff=await coding.getCodingBuildResult(task.id,'src/a.txt',true);
 assert.equal(stats().runs,1);assert.equal(stats().cached,0,'a sourceDiff read never seeds the cache');
 assert.ok(withDiff.file&&Object.hasOwn(withDiff.file,'before'),'sourceDiff carries file.before');assert.equal(withDiff.file!.before,null,'created file: before is null');
 await coding.getCodingBuildCandidatePage(task.id);assert.equal(stats().runs,2,'the pager runs its own check after a sourceDiff read');
 // A plain whole read seeds; a later sourceDiff read still runs in full and still returns file.before.
 coding.resultCheckStatsForTests({enabled:true,reset:true});
 const whole=await coding.getCodingBuildResult(task.id);assert.equal(stats().runs,1);assert.equal(stats().cached,1);assert.equal(whole.file,undefined);
 const again=await coding.getCodingBuildResult(task.id,'src/a.txt',true);assert.equal(stats().runs,2,'never served from the cache');
 assert.deepEqual(again,withDiff,'identical to the uncached sourceDiff read');
 const plain=await coding.getCodingBuildResult(task.id,'src/a.txt');assert.equal(stats().runs,3);
 assert.ok(plain.file&&!Object.hasOwn(plain.file,'before'),'a plain file read never carries before');
 // sourceDiff without a file is not a whole read either: full check, no seeding beyond the existing whole entry.
 coding.resultCheckStatsForTests({enabled:true,reset:true});
 await coding.getCodingBuildResult(task.id,undefined,true);assert.equal(stats().runs,1);assert.equal(stats().cached,0);
 await coding.getCodingBuildCandidatePage(task.id);assert.equal(stats().runs,2);
 await coding.getCodingBuildCandidatePage(task.id);assert.equal(stats().runs,2,'the whole check the pager ran is reused');
});
