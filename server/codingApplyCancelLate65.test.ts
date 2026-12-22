/** 217 #65 CR item 3 (ARE): Cancel after the last Apply write, before the merged record (imported v1). */
import {applyHelperHooks} from './codingApplyHelper.js';
import assert from 'node:assert/strict';
import {test, after} from 'node:test';
import {createHash} from 'node:crypto';
import {coding, fixture, fs, path, responses, home, git} from './codingBuild.fixture.js';
import {assertCodingPrimaryClean} from './codingCandidate.js';
after(async () => { await coding.prepareForShutdown().catch(() => undefined); await fs.rm(home, {recursive: true, force: true}); });
async function snap(root: string) {
  const out: Record<string, string> = {};
  const walk = async (dir: string, rel: string) => { for (const name of (await fs.readdir(dir)).sort()) { if (!rel && name === '.git') continue;
    const full = path.join(dir, name), r = rel ? rel + '/' + name : name, s = await fs.lstat(full);
    if (s.isDirectory()) { out[r + '/'] = (s.mode & 0o7777).toString(8); await walk(full, r); } else out[r] = (s.mode & 0o7777).toString(8) + ' ' + createHash('sha256').update(await fs.readFile(full)).digest('hex'); } };
  await walk(root, ''); return out;
}
test('#65 Cancel after the last write of an imported v1 Apply still restores the folder and never records merged', async () => {
  const f = await fixture(); const paths = ['src/c65-l1.txt', 'src/c65-l2.txt'];
  for (const p of paths) responses.push({action: 'WRITE', path: p, text: 'late ' + p + '\n'});
  responses.push({action: 'FINAL', summary: 'done'});
  const task = await coding.createCodingBuildTask({projectId: f.project.id, prompt: 'Build synthetic #65 late cancel fixture'});
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  await coding.reviewTask(task.id, 'approve', '', task.binding!.digest);
  const root = f.project.realPath, before = await snap(root), head = await git(root, 'rev-parse', 'HEAD');
  let landed = 0;
  const previous = applyHelperHooks.at;
  applyHelperHooks.at = async event => {
    if (event.op === 'place' && event.when === 'after' && ++landed === paths.length) await coding.cancelTask(task.id);
  };
  try { await assert.rejects(coding.mergeTask(task.id, task.binding!.digest), /Cancel kept no changes/); } finally { applyHelperHooks.at = previous; }
  assert.equal(landed, paths.length, 'cancel arrived after the last write');
  const t = (await coding.listStatus()).tasks.find(x => x.id === task.id)!;
  assert.equal(t.status, 'cancelled');
  assert.deepEqual(await snap(root), before, 'folder byte-identical');
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head);
  await assertCodingPrimaryClean(root, head);
});
