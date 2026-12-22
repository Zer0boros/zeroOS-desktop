import assert from 'node:assert/strict';
import {test,mock} from 'node:test';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
/** Run64 / ZER0-AUTOSAVE-03: Finder writes .DS_Store into the saved project; ZER0 must stay usable. */
export function finderBytes(size=6148){const b=Buffer.alloc(size);b.writeUInt32BE(1,0);b.write('Bud1',4,'latin1');b.writeUInt32BE(0x1000,8);b.writeUInt32BE(0x800,12);b.writeUInt32BE(0x1000,16);return b;}
const revealed:string[]=[];
// Simulated Finder: reveal records the folder and leaves Finder metadata behind, as observed in Run62.
mock.module(new URL('./codingDirectoryReveal.ts',import.meta.url).href,{namedExports:{dispatchCodingDirectoryReveal:async(repository:{path:string},guard:()=>void)=>{guard();revealed.push(repository.path);
 writeFileSync(join(repository.path,'.DS_Store'),finderBytes());writeFileSync(join(repository.path,'app/.DS_Store'),finderBytes());return {revealed:true};}}});
const {coding,fixture,fs,path,responses,git}=await import('./codingBuild.fixture.js');
const {area,enable,chat,turn,script}=await import('./managedAutoSave.fixture.js');
const tree=async(root:string,rev:string)=>(await git(root,'ls-tree','-r','--name-only',rev)).split('\n').filter(Boolean);

/** zer0a-gates: automatic saving was removed; the draft waits for Review, then the human approve+merge gates apply it. */
async function reviewThenApply(t:{id:string;status:string;binding?:{digest:string}|null;error?:unknown}){
 assert.equal(t.status,'review_ready',JSON.stringify(t.error));const approved=await coding.reviewTask(t.id,'approve','',t.binding!.digest);return coding.mergeTask(t.id,approved.binding!.digest);
}
test('Show in Finder metadata keeps the applied result verified, revealable and revisable',async()=>{
 await fixture();await enable('finder');const id=await chat('finder-chat');
 const {project,issued}=await turn(id,'finder');script('<p>one</p>\n');
 const task=await reviewThenApply(await coding.submitConversationCodingTask(issued.reservation,false));
 assert.equal(task.status,'merged',JSON.stringify(task.error));
 let result=await coding.getCodingBuildResult(task.id);assert.equal(result.state,'applied');
 await coding.revealCodingBuildResult({version:1,id:task.id,revision:result.revision,confirm:true});
 assert.deepEqual(revealed,[project.realPath]);
 const head=await git(project.realPath,'rev-parse','HEAD'),saved=await fs.readFile(path.join(project.realPath,'app/index.html'));
 // 1 + 4: result re-read (as after navigation) stays verified and Show in Finder stays eligible.
 result=await coding.getCodingBuildResult(task.id);assert.equal(result.state,'applied');
 assert.deepEqual(result.files.map(f=>f.path),['app/index.html']);
 await coding.revealCodingBuildResult({version:1,id:task.id,revision:result.revision,confirm:true});assert.equal(revealed.length,2);
 // 3: saved files and HEAD unchanged; Finder metadata untouched.
 assert.equal(await git(project.realPath,'rev-parse','HEAD'),head);assert.deepEqual(await fs.readFile(path.join(project.realPath,'app/index.html')),saved);
 assert.deepEqual(await fs.readFile(path.join(project.realPath,'app/.DS_Store')),finderBytes());
 // 2: follow-up Build with root and nested Finder metadata is admitted and saved.
 const second=await turn(id,'finder-second',project);responses.push({action:'READ',path:'app/index.html'},{action:'EDIT',path:'app/index.html',search:'one',replace:'two'},{action:'FINAL',summary:'done'});
 const revised=await reviewThenApply(await coding.submitConversationCodingTask(second.issued.reservation,false));
 assert.equal(revised.status,'merged',JSON.stringify(revised.error));assert.equal(await git(project.realPath,'rev-parse','HEAD~1'),head);
 assert.equal(await fs.readFile(path.join(project.realPath,'app/index.html'),'utf8'),'<p>two</p>\n');
 // 5: the omitted file enters no candidate, diff or commit, and stays byte-identical.
 assert.deepEqual(revised.changedFiles,['app/index.html']);assert.doesNotMatch(revised.diff??'',/DS_Store/);
 assert.deepEqual(await tree(project.realPath,'HEAD'),['app/README.md','app/index.html']);
 for(const name of ['.DS_Store','app/.DS_Store'])assert.deepEqual(await fs.readFile(path.join(project.realPath,name)),finderBytes());
 assert.equal(await git(project.realPath,'status','--porcelain','--untracked-files=all'),'?? .DS_Store\n?? app/.DS_Store');
 assert.equal((await coding.getCodingBuildResult(revised.id)).state,'applied');
});

test('unapplied draft revision seed and manual Apply ignore primary Finder metadata only',async()=>{
 await fixture();await area('finder-manual');const id=await chat('finder-manual-chat');const {project,issued}=await turn(id,'finder-manual');script('<p>x</p>\n');
 const draft=await coding.submitConversationCodingTask(issued.reservation,false);assert.equal(draft.status,'review_ready');
 await fs.writeFile(path.join(project.realPath,'app/.DS_Store'),finderBytes());
 const second=await turn(id,'finder-manual-second',project);responses.push({action:'READ',path:'app/index.html'},{action:'EDIT',path:'app/index.html',search:'x',replace:'y'},{action:'FINAL',summary:'done'});
 const revised=await coding.submitConversationCodingTask(second.issued.reservation,false);
 assert.equal(revised.status,'review_ready',JSON.stringify(revised.error));assert.equal(revised.build?.version===2&&revised.build.draft.revisionFrom?.taskId,draft.id);
 assert.deepEqual(revised.changedFiles,['app/index.html']);assert.doesNotMatch(revised.diff??'',/DS_Store/);
 await assert.rejects(fs.lstat(path.join(revised.worktreePath!,'app/.DS_Store')),/ENOENT/);
 const approved=await coding.reviewTask(revised.id,'approve','',revised.binding!.digest),merged=await coding.mergeTask(revised.id,approved.binding!.digest);
 assert.equal(merged.status,'merged',JSON.stringify(merged.error));assert.ok(!(await tree(project.realPath,'HEAD')).some(n=>n.endsWith('.DS_Store')));
 assert.deepEqual(await fs.readFile(path.join(project.realPath,'app/.DS_Store')),finderBytes());
 assert.equal((await coding.getCodingBuildResult(merged.id)).state,'applied');
});
