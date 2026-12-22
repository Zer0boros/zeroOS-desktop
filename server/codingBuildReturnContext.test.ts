/** B18 return-context (BE): surface existing Apply folder/scope/repo/HEAD refusals on the Build task page. */
import assert from 'node:assert/strict';
import {test, after} from 'node:test';
import {coding, fixture, fs, path, responses, home, git} from './codingBuild.fixture.js';

after(async () => {
  await coding.prepareForShutdown();
  await fs.rm(home, {recursive: true, force: true});
});

const REPO_SCOPE = 'Approved repository identity or allowed scope changed; create a fresh candidate.';
const HEAD_CHANGED = 'Primary HEAD changed from the approved base.';

async function reviewReady() {
  const f = await fixture();
  responses.push({action: 'WRITE', path: 'src/output.txt', text: 'ready\n'}, {action: 'FINAL', summary: 'done'});
  const task = await coding.createCodingBuildTask({projectId: f.project.id, prompt: 'B18 return-context fixture'});
  assert.equal(task.status, 'review_ready');
  assert.ok(task.binding);
  return {...f, task};
}

const page = (id: string, options?: {revision?: string}) => coding.getCodingBuildTaskPage(id, options);

test('applyGate is ok on review_ready when folder/scope/HEAD match the binding', async () => {
  const f = await reviewReady();
  const view = await page(f.task.id);
  assert.equal(view.task!.status, 'review_ready');
  assert.deepEqual(view.task!.applyGate, {ok: true});
  assert.equal((await page(f.task.id, {revision: view.revision})).unchanged, true);
});

test('applyGate is ok on approved; absent after merge and when observation omits the probe', async () => {
  const f = await reviewReady();
  await coding.reviewTask(f.task.id, 'approve', '', f.task.binding!.digest);
  const approved = await page(f.task.id);
  assert.equal(approved.task!.status, 'approved');
  assert.deepEqual(approved.task!.applyGate, {ok: true});

  const merged = await coding.mergeTask(f.task.id, f.task.binding!.digest);
  assert.equal(merged.status, 'merged');
  const after = await page(merged.id);
  assert.equal(after.task!.applyGate, undefined, 'probe only for review_ready|approved');

  const {projectBuildTask} = await import('./codingBuildObservation.js');
  const store = coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8')));
  const task = store.tasks.find(t => t.id === f.task.id)!;
  const project = store.projects.find(p => p.id === task.projectId)!;
  const omitted = projectBuildTask(task, project, store.tasks, {
    active: false, dispositionAvailable: false, interruptionReason: null, approvalScope: null,
  });
  assert.equal(omitted.task!.applyGate, undefined, 'projectBuildTask stays sync; field only when options.applyGate is passed');
});

test('primary HEAD drift: observation matches Apply refusal (primary_head_changed)', async () => {
  const f = await reviewReady();
  const before = await page(f.task.id);
  assert.deepEqual(before.task!.applyGate, {ok: true});

  await git(f.repo, 'commit', '--allow-empty', '-m', 'b18-head-drift');
  assert.notEqual(await git(f.repo, 'rev-parse', 'HEAD'), f.task.baseCommit);

  const after = await page(f.task.id);
  assert.deepEqual(after.task!.applyGate, {
    ok: false,
    reason: 'primary_head_changed',
    detail: HEAD_CHANGED,
  });
  assert.notEqual(after.revision, before.revision, 'pollers must see a new revision when applyGate flips');

  // Apply path still refuses with the same message (no new gate).
  await assert.rejects(
    coding.reviewTask(f.task.id, 'approve', '', f.task.binding!.digest),
    (err: unknown) => err instanceof Error && err.message === HEAD_CHANGED,
  );
});

test('repository or allowed scope change: observation matches Apply refusal', async () => {
  const f = await reviewReady();
  const before = await page(f.task.id);
  assert.deepEqual(before.task!.applyGate, {ok: true});

  const file = path.join(f.root, 'coding/store.json');
  const store = JSON.parse(await fs.readFile(file, 'utf8'));
  const project = store.projects.find((p: {id: string}) => p.id === f.project.id);
  assert.ok(project);
  project.allowedRoots = ['elsewhere'];
  await fs.writeFile(file, JSON.stringify(store));

  const after = await page(f.task.id);
  assert.deepEqual(after.task!.applyGate, {
    ok: false,
    reason: 'repository_or_scope_changed',
    detail: REPO_SCOPE,
  });
  assert.notEqual(after.revision, before.revision);

  await assert.rejects(
    coding.reviewTask(f.task.id, 'approve', '', f.task.binding!.digest),
    (err: unknown) => err instanceof Error && err.message === REPO_SCOPE,
  );
});

test('task-page salt is task-page-17 and applyGate is hashed; projectBuildTask stays sync', async () => {
  const src = await fs.readFile(new URL('./codingBuildObservation.ts', import.meta.url), 'utf8');
  assert.match(src, /'task-page-17'/);
  assert.doesNotMatch(src, /'task-page-1[1-6]'/);
  assert.match(src, /applyGate/);

  const f = await reviewReady();
  const {projectBuildTask} = await import('./codingBuildObservation.js');
  const store = coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8')));
  const task = store.tasks.find(t => t.id === f.task.id)!;
  const project = store.projects.find(p => p.id === task.projectId)!;
  const opts = {active: false, dispositionAvailable: false, interruptionReason: null, approvalScope: null as string | null};
  const ok = projectBuildTask(task, project, store.tasks, {...opts, applyGate: {ok: true}});
  const blocked = projectBuildTask(task, project, store.tasks, {
    ...opts,
    applyGate: {ok: false, reason: 'primary_head_changed', detail: HEAD_CHANGED},
  });
  assert.deepEqual(ok.task!.applyGate, {ok: true});
  assert.deepEqual(blocked.task!.applyGate, {ok: false, reason: 'primary_head_changed', detail: HEAD_CHANGED});
  assert.notEqual(ok.revision, blocked.revision);
});
