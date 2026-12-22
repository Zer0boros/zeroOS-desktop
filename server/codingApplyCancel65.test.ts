/** 217 #65 (ARE): Cancel during Apply stops before the next write and restores the folder exactly (Coordinator ruling). */
import {applyHelperHooks} from './codingApplyHelper.js';
import assert from 'node:assert/strict';
import {test, after} from 'node:test';
import {createHash} from 'node:crypto';
import {coding, fixture, fs, path, responses, home, git} from './codingBuild.fixture.js';
import {setup, script} from './scopedSave.fixture.js';
import {assertCodingPrimaryClean} from './codingCandidate.js';
after(async () => { await coding.prepareForShutdown().catch(() => undefined); await fs.rm(home, {recursive: true, force: true}); });

async function snap(root: string) {
  const out: Record<string, string> = {};
  const walk = async (dir: string, rel: string) => {
    for (const name of (await fs.readdir(dir)).sort()) {
      if (!rel && name === '.git') continue;
      const full = path.join(dir, name), r = rel ? rel + '/' + name : name, s = await fs.lstat(full);
      if (s.isDirectory()) { out[r + '/'] = 'dir'; await walk(full, r); }
      else out[r] = (s.mode & 0o7777).toString(8) + ' ' + createHash('sha256').update(await fs.readFile(full)).digest('hex');
    }
  };
  await walk(root, ''); return out;
}
async function importedDraft(paths: string[]) {
  const f = await fixture();
  for (const p of paths) responses.push({action: 'WRITE', path: p, text: 'applied ' + p + '\n'});
  responses.push({action: 'FINAL', summary: 'done'});
  const task = await coding.createCodingBuildTask({projectId: f.project.id, prompt: 'Build synthetic #65 cancel fixture'});
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  await coding.reviewTask(task.id, 'approve', '', task.binding!.digest);
  return {root: f.project.realPath, task};
}
/** Cancel arrives right after the first file of this Apply lands (an in-flight Apply). */
function cancelAfterFirstWrite(root: string, id: string, extra?: (to: string) => Promise<void>) {
  const landed: string[] = [];
  const previous = applyHelperHooks.at;
  applyHelperHooks.at = async event => {
    if (event.op !== 'place' || event.when !== 'after' || landed.length) return;
    const to = path.join(root, ...event.dir, event.name);
    landed.push(to);
    await coding.cancelTask(id);
    await extra?.(to);
  };
  return {restore: () => { applyHelperHooks.at = previous; }, landed};
}
const status = async (id: string) => (await coding.listStatus()).tasks.find(t => t.id === id)!;

test('#65 Cancel mid-Apply (imported, project v1): later writes stop and the folder ends byte-identical', async () => {
  const x = await importedDraft(['src/c65-a.txt', 'src/c65-b.txt', 'src/c65-c.txt']);
  const before = await snap(x.root), head = await git(x.root, 'rev-parse', 'HEAD');
  const c = cancelAfterFirstWrite(x.root, x.task.id);
  try { await assert.rejects(coding.mergeTask(x.task.id, x.task.binding!.digest), /Cancel kept no changes/); } finally { c.restore(); }
  assert.equal(c.landed.length, 1, 'cancel fired after one file landed');
  assert.equal((await status(x.task.id)).status, 'cancelled');
  assert.deepEqual(await snap(x.root), before, 'folder byte-identical to before Apply');
  assert.equal(await git(x.root, 'rev-parse', 'HEAD'), head);
  await assertCodingPrimaryClean(x.root, head);
});

test('#65 Cancel during Apply (scoped, project v2): no version is saved and the folder ends byte-identical', async () => {
  const f = await setup(); const root = f.project.realPath, head = await git(root, 'rev-parse', 'HEAD');
  script('<p>c65 scoped</p>\n');
  const task = await coding.createCodingBuildTask({projectId: f.project.id, prompt: 'Update'});
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  await coding.reviewTask(task.id, 'approve', '', task.binding!.digest, true);
  const before = await snap(root);
  const c = cancelAfterFirstWrite(root, task.id);
  try { await assert.rejects(coding.mergeTask(task.id, task.binding!.digest), /Cancel kept no changes/); } finally { c.restore(); }
  assert.equal(c.landed.length, 1);
  assert.equal((await status(task.id)).status, 'cancelled');
  assert.deepEqual(await snap(root), before, 'folder byte-identical to before Apply');
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head, 'no version saved');
  await assertCodingPrimaryClean(root, head);
});

test('#65 Cancel whose restore cannot be exact: Apply stops in a visible failed state and keeps the concurrent edit', async () => {
  const x = await importedDraft(['src/c65-f1.txt', 'src/c65-f2.txt']);
  const c = cancelAfterFirstWrite(x.root, x.task.id, async to => { await fs.writeFile(to, 'owner edit during Apply\n'); });
  try { await assert.rejects(coding.mergeTask(x.task.id, x.task.binding!.digest), /Cancel could not restore/); } finally { c.restore(); }
  const t = await status(x.task.id);
  assert.equal(t.status, 'failed'); assert.match(t.error?.what ?? '', /Cancel could not restore/);
  assert.equal(await fs.readFile(c.landed[0], 'utf8'), 'owner edit during Apply\n', 'never overwrites the concurrent edit');
  const second = ['src/c65-f1.txt', 'src/c65-f2.txt'].map(p => path.join(x.root, p)).filter(p => p !== c.landed[0]);
  for (const p of second) await assert.rejects(fs.lstat(p), /ENOENT/, 'no write after Cancel');
});

test('#65 Cancel refuses a same-content owner replacement', async () => {
 const x=await importedDraft(['src/c65-safe-a.txt','src/c65-safe-b.txt']);
 const c=cancelAfterFirstWrite(x.root,x.task.id,async to=>{
  await fs.copyFile(to,to+'.new');
  await fs.rename(to+'.new',to);
 });
 try {await assert.rejects(coding.mergeTask(x.task.id,x.task.binding!.digest));} finally {c.restore();}
 assert.equal(c.landed.length,1);
 assert.equal(await fs.readFile(c.landed[0],'utf8'),'applied '+path.relative(x.root,c.landed[0])+'\n');
 assert.equal((await status(x.task.id)).status,'failed');
});

test('#65 Cancel retains a pre-existing empty subfolder', async () => {
 const x=await importedDraft(['src/empty/c65-a.txt','src/empty/c65-b.txt']);
 const empty=path.join(x.root,'src','empty');
 await fs.mkdir(empty,{mode:0o700});
 const id=await fs.stat(empty);
 const c=cancelAfterFirstWrite(x.root,x.task.id);
 try {await assert.rejects(coding.mergeTask(x.task.id,x.task.binding!.digest),/Cancel kept no changes/);} finally {c.restore();}
 assert.equal(c.landed.length,1);
 assert.equal((await fs.stat(empty)).ino,id.ino);
 assert.deepEqual(await fs.readdir(empty),[]);
});

test('#65 Cancel before first placement leaves no empty folder', async () => {
 const x=await importedDraft(['src/cancel-created/a.txt']);
 const previous=applyHelperHooks.at;
 let reached=false;
 applyHelperHooks.at=async e=>{
  if(!reached&&e.op==='mkdir'&&e.when==='after'){
   reached=true;
   await coding.cancelTask(x.task.id);
  }
 };
 try{await assert.rejects(coding.mergeTask(x.task.id,x.task.binding!.digest),/Cancel kept no changes/);}finally{applyHelperHooks.at=previous;}
 assert.ok(reached);
 await assert.rejects(fs.stat(path.join(x.root,'src/cancel-created')),{code:'ENOENT'});
});
