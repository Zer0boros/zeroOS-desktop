import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import { coding, fixture, fs, path, responses, sessions, home, git } from './codingBuild.fixture.js';

let injectedRequiredWriteFault = false;
after(async () => {
  if (injectedRequiredWriteFault) await assert.rejects(coding.prepareForShutdown(), /finalization failed/);
  else await coding.prepareForShutdown();
  await fs.rm(home, { recursive: true, force: true });
});

for (const version of [1, 2]) {
  test(`action v${version} FINAL archives model text without publishing unsupported test claims`, async () => {
    const f = await fixture();
    const base = await git(f.repo, 'rev-parse', 'HEAD');
    responses.push(
      { version, action: 'CREATE', path: 'src/candidate.txt', text: 'candidate\n', ...(version === 2 ? { note: 'Creating the candidate.' } : {}) },
      { version, action: 'FINAL', summary: 'Node tests pass.', ...(version === 2 ? { note: 'Inspect the candidate.' } : {}) },
    );
    const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: `Build final-summary v${version} fixture` });
    assert.equal(task.status, 'review_ready');
    assert.equal(task.build!.finalSummary, 'Node tests pass.');
    assert.equal(task.build!.steps.at(-1)!.summary, 'FINAL confirmed.');
    assert.equal(task.build!.steps.at(-1)!.modelNote, version === 2 ? 'Inspect the candidate.' : undefined);
    assert.notEqual(task.summary, task.build!.finalSummary);
    assert.ok(task.binding);
    assert.ok(task.evidence.every(e => e.ok));
    const persisted = coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'))).tasks.find(t => t.id === task.id)!;
    assert.deepEqual(persisted.build, task.build);
    assert.equal((await coding.getCodingBuildTaskPage(task.id)).task!.finalSummary, 'Prepared changes in 1 file.');
    assert.equal(await git(f.repo, 'status', '--porcelain'), '');
    assert.equal(await git(f.repo, 'rev-parse', 'HEAD'), base);
    const runtime = await sessions.validateAgentSessions(f.root);
    assert.equal(runtime!.sessions[0].lifecycle, 'completed');
  });
}

for (const version of [1, 2]) {
  test(`action v${version} scalar-boundary text survives the controlled writer and existing store reader`, async () => {
    const f = await fixture(), summary = '🚀'.repeat(500), note = '🚀'.repeat(200);
    responses.push(
      { version, action: 'CREATE', path: 'src/unicode.txt', text: 'candidate\n' },
      { version, action: 'FINAL', summary, ...(version === 2 ? { note } : {}) },
    );
    const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: `Build scalar-boundary fixture v${version}` });
    assert.equal(task.status, 'review_ready');
    assert.equal(task.build!.finalSummary, summary);
    assert.equal(task.build!.steps.at(-1)!.modelNote, version === 2 ? note : undefined);
    assert.equal(task.build!.steps.at(-1)!.summary, 'FINAL confirmed.');
    const persisted = coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'))).tasks.find(t => t.id === task.id)!;
    assert.deepEqual(persisted.build, task.build);
    const page = await coding.getCodingBuildTaskPage(task.id);
    assert.equal(page.task!.finalSummary, 'Prepared changes in 1 file.');
    assert.equal(page.steps.at(-1)!.modelNote, version === 2 ? note : undefined);
    assert.equal(await git(f.repo, 'status', '--porcelain'), '');
    const runtime = await sessions.validateAgentSessions(f.root);
    assert.equal(runtime!.sessions[0].lifecycle, 'completed');
  });
}

test('Runtime cancellation before FINAL progress publication retains latched model text through terminal writer without upgrading unknown evidence', async () => {
  const f = await fixture();
  responses.push(
    { action: 'CREATE', path: 'src/retained.txt', text: 'retained\n' },
    { version: 2, action: 'FINAL', summary: 'Public model text retained despite interruption.', note: 'Model commentary only.' },
  );
  const owner = await sessions.openCodingAgentSessions(f.root);
  const rename = fs.rename;
  let injected = false;
  const intercept = mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    if (!injected && String(args[1]) === path.join(f.root, 'coding/store.json')) {
      const staged = JSON.parse(await fs.readFile(args[0], 'utf8'));
      const task = staged.tasks[0];
      if (task?.build?.finalSummary && task.build.steps.at(-1)?.action === 'FINAL') {
        injected = true; injectedRequiredWriteFault = true;
        assert.equal(task.build.steps.at(-1).outcome, 'confirmed');
        const state = await owner.snapshot();
        assert.ok(state);
        await owner.cancel(state.sessions[0].id);
        throw new Error('Synthetic cancelled FINAL progress publication');
      }
    }
    return rename(...args);
  });
  try {
    const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build terminal final-summary fixture' });
    assert.ok(injected);
    assert.equal(task.status, 'cancelled');
    assert.equal(task.binding, undefined);
    assert.equal(task.build!.finalSummary, 'Public model text retained despite interruption.');
    assert.equal(task.build!.stopReason, 'cancelled');
    assert.equal(task.build!.steps.at(-1)!.outcome, 'unknown');
    assert.equal(task.build!.steps.at(-1)!.summary, 'Completion not confirmed.');
    assert.equal(task.build!.steps.at(-1)!.modelNote, 'Model commentary only.');
    assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/retained.txt'), 'utf8'), 'retained\n');
    const persisted = coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'))).tasks.find(t => t.id === task.id)!;
    assert.deepEqual(persisted.build, task.build);
    const runtime = await sessions.validateAgentSessions(f.root);
    assert.equal(runtime!.sessions[0].lifecycle, 'cancelled');
    assert.equal(runtime!.sessions[0].calls[0].outcome, 'unknown');
    assert.equal(await git(f.repo, 'status', '--porcelain'), '');
  } finally { intercept.mock.restore(); }
});
