/** Row 47. Disposable imported projects with changes made between Apply and Go back. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parseUndoSidecar} from './codingUndoSidecar.js';
import {after, test} from 'node:test';
import {coding, fixture, fs, path, responses, home, git} from './codingBuild.fixture.js';

after(async () => {
  await coding.prepareForShutdown();
  await fs.rm(home, {recursive:true, force:true});
});

async function applied(relative='src/output.txt') {
  const {project,root:store} = await fixture();
  const root = project.realPath;
  responses.push({action:'WRITE', path:relative, text:'applied\n'}, {action:'FINAL', summary:'done'});
  const task = await coding.createCodingBuildTask({projectId:project.id, prompt:'Build synthetic Go back fixture'});
  assert.equal(task.status, 'review_ready');
  const digest = task.binding!.digest;
  await coding.reviewTask(task.id, 'approve', '', digest);
  await coding.mergeTask(task.id, digest);
  const head = await git(root, 'rev-parse', 'HEAD');
  return {root, head, side:path.join(store,'coding','undo',task.id+'.json'), resume:()=>coding.resumeUndoTask(task.id,digest,true), undo: () => coding.undoApplyTask(task.id, digest, true)};
}

test('#47 keep unrelated tracked and untracked changes outside the applied path', async () => {
  const {root, head, undo} = await applied();
  const note = path.join(root, 'NOTES-unrelated.txt'), base = path.join(root, 'src/base.txt');
  await fs.writeFile(note, 'unrelated\r\n');
  await fs.writeFile(base, 'independent change\n');
  const task = await undo();
  assert.equal(task.undo?.phase, 'undone');
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head);
  await assert.rejects(fs.stat(path.join(root,'src/output.txt')), {code:'ENOENT'});
  assert.equal(await fs.readFile(note, 'utf8'), 'unrelated\r\n');
  assert.equal(await fs.readFile(base, 'utf8'), 'independent change\n');
});

test('#47 refuse a replaced parent even if all filenames and file contents match', async () => {
  const {root, head, undo} = await applied();
  const original = path.join(root, 'src'), held = await fs.mkdtemp(path.join(home,'held-'));
  await fs.rename(original, path.join(held,'src'));
  await fs.cp(path.join(held,'src'), original, {recursive:true});
  const before = await fs.lstat(path.join(original,'output.txt'));
  await assert.rejects(undo);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head);
  assert.equal((await fs.lstat(path.join(original,'output.txt'))).ino, before.ino);
  assert.equal(await fs.readFile(path.join(original,'output.txt'),'utf8'), 'applied\n');
});

test('#47 saved project records only the inverse and keeps the independent note untracked', async () => {
  await fixture();
  const project=await coding.createCodingBuildProject({destination:home,name:'restore-'+Date.now()});
  const root=project.realPath;
  const original=await git(root,'rev-parse','HEAD^{tree}');
  responses.push({action:'WRITE',path:'app/index.html',text:'hello\n'},{action:'FINAL',summary:'done'});
  const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Build synthetic saved project'});
  assert.equal(task.status,'review_ready');
  const digest=task.binding!.digest;
  await coding.reviewTask(task.id,'approve','',digest);
  await coding.mergeTask(task.id,digest);
  const saved=await git(root,'rev-parse','HEAD');
  const note=path.join(root,'NOTES-unrelated.txt');
  await fs.writeFile(note,'keep me\n');
  assert.equal((await coding.undoApplyTask(task.id,digest,true)).undo?.phase,'undone');
  assert.equal(await git(root,'rev-parse','HEAD^'),saved);
  assert.equal(await git(root,'rev-parse','HEAD^{tree}'),original);
  assert.equal(await git(root,'status','--porcelain'),'?? NOTES-unrelated.txt');
  assert.equal(await fs.readFile(note,'utf8'),'keep me\n');
});

test('#47 created folder holding a new owner file must survive untouched', async () => {
  const {root,undo}=await applied('src/new/output.txt');
  const note=path.join(root,'src/new/owner.txt');
  await fs.writeFile(note,'mine\n');
  await assert.rejects(undo,/refused|changed/);
  assert.equal(await fs.readFile(note,'utf8'),'mine\n');
  assert.equal(await fs.readFile(path.join(root,'src/new/output.txt'),'utf8'),'applied\n');
});

test('#47 missing, legacy and malformed identity proofs refuse writes without replacing the saved version', async () => {
  const {root,side,undo}=await applied();
  const record=JSON.parse(await fs.readFile(side,'utf8'));
  assert.equal(record.appliedPaths.version,2);
  const depth=parseInt(record.appliedPaths.pins[0].slice(0,3),36);
  const chain=[];
  for(const name of ['','src','src/output.txt']){
    const stat=await fs.lstat(path.join(root,name),{bigint:true});
    chain.push([stat.dev,stat.ino,stat.isDirectory()?'d':'f'].join('/'));
  }
  const digest=createHash('sha256').update(JSON.stringify(['src/output.txt',depth,chain])).digest('base64url');
  const legacy={version:1,pins:[depth+':'+digest]};
  assert.deepEqual(parseUndoSidecar(JSON.stringify({...record,appliedPaths:legacy}),record.taskId).appliedPaths,legacy);
  for(const appliedPaths of [legacy,undefined,{version:1,pins:['invalid']},{version:2,pins:['invalid']}]) {
    const raw=JSON.stringify({...record,appliedPaths});
    await fs.writeFile(side,raw);
    await assert.rejects(undo);
    assert.equal(await fs.readFile(side,'utf8'),raw);
    assert.equal(await fs.readFile(path.join(root,'src/output.txt'),'utf8'),'applied\n');
  }
});

for(const step of ['checked','inverse-applied']) test('#47 explicit resume after interruption at '+step+' preserves independent edits',async()=>{
  const {root,head,undo,resume}=await applied();
  const note=path.join(root,'notes.txt');
  await fs.writeFile(note,'mine\n');
  let fired=false;
  coding.setUndoFaultForTests(point=>{if(point===step){fired=true;throw new Error('simulated interruption');}});
  try { await assert.rejects(undo); } finally { coding.setUndoFaultForTests(null); }
  assert.ok(fired);
  await assert.rejects(undo,/resume or abandon/);
  assert.equal((await resume()).undo?.phase,'undone');
  assert.equal(await fs.readFile(note,'utf8'),'mine\n');
  assert.equal(await git(root,'rev-parse','HEAD'),head);
  await assert.rejects(fs.stat(path.join(root,'src/output.txt')), {code:'ENOENT'});
});

test('#47 keep a pre-existing folder even if the last original file is removed independently', async () => {
  const {root,undo}=await applied();
  const dir=path.join(root,'src');
  const before=await fs.lstat(dir);
  await fs.unlink(path.join(dir,'base.txt'));
  assert.equal((await undo()).undo?.phase,'undone');
  assert.equal((await fs.lstat(dir)).ino,before.ino);
  assert.deepEqual(await fs.readdir(dir),[]);
});

test('#47 identical replacement after the final Undo check still refuses before mutation', async () => {
  const {renameSync,copyFileSync}=await import('node:fs');
  const {root,undo}=await applied();
  const file=path.join(root,'src/output.txt');
  const held=path.join(await fs.mkdtemp(path.join(home,'save-')),'original');
  let swapped=false;
  coding.setUndoFaultForTests(point=>{
    if(point!=='checked') return;
    renameSync(file,held);
    copyFileSync(held,file);
    swapped=true;
  });
  try { await assert.rejects(undo); } finally { coding.setUndoFaultForTests(null); }
  assert.ok(swapped);
  assert.equal(await fs.readFile(file,'utf8'),'applied\n');
  assert.equal(await fs.readFile(held,'utf8'),'applied\n');
});
