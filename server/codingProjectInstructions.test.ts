/** B7 BE: project instructions read + foreign Owner OK + notes via Apply. */
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createHash } from 'node:crypto';
import { coding, fixture, fs, path, responses, home, git, permissions } from './codingBuild.fixture.js';
import {
  PROJECT_INSTRUCTIONS_LIMITS, PROJECT_NOTES_NAME,
  loadProjectInstructions, projectInstructionsPinText, projectNotesRelativePath,
} from './codingProjectInstructions.js';

after(async () => {
  await coding.prepareForShutdown();
  await fs.rm(home, { recursive: true, force: true });
});

const page = (id: string, options?: { revision?: string }) => coding.getCodingBuildTaskPage(id, options);

async function reviewReadyWithAgents(body = 'Conventions: use TypeScript; run npm test; do not touch server/codingBuild.ts.\n') {
  const f = await fixture();
  await fs.writeFile(path.join(f.repo, 'src', 'AGENTS.md'), body);
  await git(f.repo, 'add', 'src/AGENTS.md');
  await git(f.repo, 'commit', '-m', 'agents');
  responses.push({ action: 'WRITE', path: 'src/output.txt', text: 'ready\n' }, { action: 'FINAL', summary: 'done' });
  const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'B7 instructions fixture' });
  assert.equal(task.status, 'review_ready');
  return { ...f, task, body };
}

test('reads AGENTS.md on observation for created-by-register foreign project; needsOwnerOk omits body', async () => {
  const f = await reviewReadyWithAgents();
  // fixture registerProject has no buildCreated → foreign
  assert.equal(f.project.buildCreated, undefined);
  const view = await page(f.task.id);
  const pi = view.task!.projectInstructions;
  assert.ok(pi, 'projectInstructions present');
  assert.equal(pi!.path, 'src/AGENTS.md');
  assert.equal(pi!.foreign, true);
  assert.equal(pi!.needsOwnerOk, true);
  assert.equal(pi!.text, undefined, 'body omitted until Owner OK');
  assert.equal(pi!.notes.path, `src/${PROJECT_NOTES_NAME}`);
  assert.equal(pi!.notes.present, false);
  assert.ok(pi!.bytes > 0);
});

test('Owner OK sets instructionsOwnerOkAt, surfaces text, never widens permissions', async () => {
  const f = await reviewReadyWithAgents();
  const beforeGrants = (await permissions.status()).grants;
  const beforeGrant = beforeGrants.find(g => g.projectId === f.project.id && !g.revokedAt);
  assert.ok(beforeGrant);
  const beforeRoots = [...f.project.allowedRoots];
  const beforePage = await page(f.task.id);
  assert.equal(beforePage.task!.projectInstructions!.needsOwnerOk, true);

  const ack = await coding.acknowledgeProjectInstructionsOwnerOk({ projectId: f.project.id, confirm: true });
  assert.equal(ack.foreign, true);
  assert.equal(ack.ownerOk, true);
  assert.equal(ack.grantsUnchanged, true);
  assert.deepEqual(ack.allowedRoots, beforeRoots);
  assert.ok(typeof ack.instructionsOwnerOkAt === 'number');

  const afterGrants = (await permissions.status()).grants;
  const afterGrant = afterGrants.find(g => g.projectId === f.project.id && !g.revokedAt);
  assert.deepEqual(afterGrant, beforeGrant, 'grant record unchanged');
  assert.deepEqual(afterGrant!.allowedRoots, beforeGrant!.allowedRoots);

  const after = await page(f.task.id);
  const pi = after.task!.projectInstructions!;
  assert.equal(pi.needsOwnerOk, false);
  assert.equal(pi.foreign, true);
  assert.equal(pi.text, f.body);
  assert.equal(pi.sha256, createHash('sha256').update(f.body, 'utf8').digest('hex'));
  assert.notEqual(after.revision, beforePage.revision);

  // Pin helper returns text after OK
  const allowed = (rel: string) => rel === 'src' || rel.startsWith('src/');
  const pin = await projectInstructionsPinText({
    project: { ...f.project, instructionsOwnerOkAt: ack.instructionsOwnerOkAt as number },
    treeRoot: f.repo,
    allowed,
  });
  assert.deepEqual(pin, { text: f.body.trim() });
});

test('without Owner OK the pin hook returns null (ARE will omit pin)', async () => {
  const f = await fixture();
  await fs.writeFile(path.join(f.repo, 'src', 'AGENTS.md'), 'secret conventions\n');
  const allowed = (rel: string) => rel === 'src' || rel.startsWith('src/');
  const pin = await projectInstructionsPinText({ project: f.project, treeRoot: f.repo, allowed });
  assert.equal(pin, null);
  const loaded = await loadProjectInstructions({ project: f.project, treeRoot: f.repo, allowed });
  assert.equal(loaded!.needsOwnerOk, true);
  assert.equal(loaded!.text, undefined);
});

test('buildCreated project is not foreign; body included without Owner OK', async () => {
  const f = await fixture();
  // Stamp buildCreated like a ZER0-created project (does not change grants).
  const file = path.join(f.root, 'coding/store.json');
  const store = JSON.parse(await fs.readFile(file, 'utf8'));
  const project = store.projects.find((p: { id: string }) => p.id === f.project.id);
  const identity = {
    path: f.repo, device: 1, inode: 1, commonPath: path.join(f.repo, '.git'), commonDevice: 1, commonInode: 1,
  };
  project.buildCreated = { version: 1, initialCommit: 'a'.repeat(40), repository: identity };
  await fs.writeFile(file, JSON.stringify(store));
  await fs.writeFile(path.join(f.repo, 'src', 'AGENTS.md'), 'Created-project conventions.\n');

  const refreshed = coding.parseCodingStore(JSON.parse(await fs.readFile(file, 'utf8')));
  const proj = refreshed.projects.find(p => p.id === f.project.id)!;
  assert.ok(proj.buildCreated);
  const allowed = (rel: string) => rel === 'src' || rel.startsWith('src/');
  const loaded = await loadProjectInstructions({ project: proj, treeRoot: f.repo, allowed });
  assert.equal(loaded!.foreign, false);
  assert.equal(loaded!.needsOwnerOk, false);
  assert.equal(loaded!.text, 'Created-project conventions.\n');
  const pin = await projectInstructionsPinText({ project: proj, treeRoot: f.repo, allowed });
  assert.deepEqual(pin, { text: 'Created-project conventions.' });
});

test('oversize instructions omit body / pin null (ARE bounds)', async () => {
  const f = await fixture();
  const huge = 'x'.repeat(PROJECT_INSTRUCTIONS_LIMITS.utf8Bytes + 1);
  await fs.writeFile(path.join(f.repo, 'src', 'AGENTS.md'), huge);
  await coding.acknowledgeProjectInstructionsOwnerOk({ projectId: f.project.id, confirm: true });
  const store = coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8')));
  const proj = store.projects.find(p => p.id === f.project.id)!;
  const allowed = (rel: string) => rel === 'src' || rel.startsWith('src/');
  const loaded = await loadProjectInstructions({ project: proj, treeRoot: f.repo, allowed });
  assert.equal(loaded!.tooLarge, true);
  assert.equal(loaded!.text, undefined);
  assert.equal(await projectInstructionsPinText({ project: proj, treeRoot: f.repo, allowed }), null);
});

test('notes path only lands on primary after Apply', async () => {
  const f = await fixture();
  const notesRel = projectNotesRelativePath(f.project);
  assert.equal(notesRel, `src/${PROJECT_NOTES_NAME}`);
  const primaryNotes = path.join(f.repo, notesRel);
  assert.equal(await fs.access(primaryNotes).then(() => true, () => false), false);

  responses.push(
    { action: 'WRITE', path: notesRel, text: 'Agent note: prefer EDIT.\n' },
    { action: 'FINAL', summary: 'noted' },
  );
  const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Write notes through draft' });
  assert.equal(task.status, 'review_ready');
  assert.equal(await fs.access(primaryNotes).then(() => true, () => false), false, 'primary untouched before Apply');

  const wtNotes = path.join(task.worktreePath!, notesRel);
  assert.equal(await fs.readFile(wtNotes, 'utf8'), 'Agent note: prefer EDIT.\n');

  await coding.reviewTask(task.id, 'approve', '', task.binding!.digest);
  await coding.mergeTask(task.id, task.binding!.digest);
  assert.equal(await fs.readFile(primaryNotes, 'utf8'), 'Agent note: prefer EDIT.\n');

  const view = await page(task.id);
  // after merge, observation reads primary
  const pi = view.task!.projectInstructions;
  // no AGENTS.md in this fixture → projectInstructions may be absent, but notes convention still documented via helper
  if (pi) assert.equal(pi.notes.present, true);
});

test('task-page salt is task-page-17; shared Build engine uses reviewed blob; no needs-folder-consent reuse', async () => {
  const obs = await fs.readFile(new URL('./codingBuildObservation.ts', import.meta.url), 'utf8');
  assert.match(obs, /'task-page-17'/);
  assert.doesNotMatch(obs, /'task-page-1[1-6]'/);
  assert.match(obs, /projectInstructions/);

  const agent = await fs.readFile(new URL('./codingAgent.ts', import.meta.url), 'utf8');
  assert.match(agent, /projectInstructions:\s*async/);
  assert.match(agent, /acknowledgeProjectInstructionsOwnerOk/);
  assert.match(agent, /needs-folder-consent/); // documented distinction in comment
  assert.match(agent, /instructionsOwnerOkAt/);

  // post-ARE B17 pin; ARE one-writer fence; land expects this blob.
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const exec = promisify(execFile);
  const { stdout } = await exec('git', ['hash-object', 'server/codingBuild.ts'], {
    cwd: new URL('..', import.meta.url).pathname,
  });
  assert.equal(stdout.trim(), '81cfb19a0d0fb0c666466020cd922c0688cfc407'); // Exact managed entry and its top-level wording
});

test('Owner OK refuses without confirm; does not set needs-folder-consent', async () => {
  const f = await fixture();
  await assert.rejects(
    coding.acknowledgeProjectInstructionsOwnerOk({ projectId: f.project.id, confirm: false }),
    (err: unknown) => err instanceof coding.CodingControlRefusal && /confirm/i.test(err.message),
  );
  const store = coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8')));
  assert.equal(store.projects.find(p => p.id === f.project.id)!.instructionsOwnerOkAt, undefined);
});
