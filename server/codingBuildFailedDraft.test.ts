import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import { coding, fixture, fs, path, git, home, responses, calls, controls, sessions, config, permissions } from './codingBuild.fixture.js';

after(async () => {
  await coding.prepareForShutdown();
});
const draft = 'const answer = ;\n';
async function failed(text = draft, name = 'src/draft.js') {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: name, text },
    ...Array.from({ length: 3 }, () => ({ action: 'FINAL', summary: 'Unverified success.' })));
  const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build synthetic retained failed draft' });
  assert.equal(task.status, 'failed'); assert.equal(task.binding, undefined); assert.ok(task.diff);
  return { ...f, task, target: path.join(task.worktreePath!, name), file: path.join(f.root, 'coding/store.json') };
}

test('authenticated observation returns only verified failed changes, labelled unvalidated and not applicable, with no writes or candidate controls', async t => {
  const f = await failed();
  const files = [f.file, path.join(f.root, sessions.agentSessionFile), path.join(f.root, 'permissions/store.json'), path.join(f.root, 'coding/audit.log')];
  const before = await Promise.all(files.map(file => fs.readFile(file)));
  const guards = ['mkdir', 'writeFile', 'rename'].map(name => t.mock.method(fs, name as 'mkdir', async () => { throw new Error('Read-only draft inspection wrote files'); }));
  const open = fs.open;
  const guard = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    if (typeof args[1] === 'string' && /[wa+]/.test(args[1]) || typeof args[1] === 'number' && (args[1] & 3) !== 0) throw new Error('Inspection opened a writer');
    return open(...args);
  });
  try {
    let code = 0, data!: Awaited<ReturnType<typeof coding.getCodingBuildCandidatePage>>;
    const { handle } = await import('./routes/coding.js');
    await handle({ req: { method: 'GET' }, res: {}, url: new URL('http://localhost/coding/build/candidate?id=' + f.task.id),
      sendJson: (_res: unknown, status: number, result: { data: typeof data }) => { code = status; data = result.data; }, readJson: async () => ({}) } as unknown as import('./routes/types.js').RouteContext);
    assert.equal(code, 200);
    assert.match(data.text, /^FAILED \/ UNVALIDATED \/ NOT APPLICABLE/);
    const result=await coding.getCodingBuildResult(f.task.id,'src/draft.js');assert.equal(result.state,'failed');assert.equal(result.file!.text,draft);assert.equal(result.directory,f.repo);
    await assert.rejects(coding.revealCodingBuildResult({version:1,id:f.task.id,revision:result.revision,confirm:true}),/Apply|current draft|authority changed/); assert.match(data.text, /const answer = ;/);
    assert.ok(data.text.endsWith(f.task.diff!));
    const task = (await coding.listStatus()).tasks.find(task => task.id === f.task.id)!;
    assert.equal(task.status, 'failed'); assert.equal(task.binding, undefined); assert.equal(task.review, undefined);
    const page = await coding.getCodingBuildTaskPage(task.id);
    assert.equal(page.task!.previewAvailable, false); assert.equal(page.task!.bindingDigest, null); assert.equal(page.task!.runCount, 0);
    for (let i = 0; i < files.length; i++) assert.deepEqual(await fs.readFile(files[i]), before[i]);
    assert.equal(await git(f.repo, 'status', '--porcelain'), '');
  } finally { guards.forEach(g => g.mock.restore()); guard.mock.restore(); }
  await assert.rejects(coding.reviewTask(f.task.id, 'approve', '', undefined));
  await assert.rejects(coding.mergeTask(f.task.id, undefined));
  await assert.rejects(coding.previewCodingBuildTask(f.task.id, true), /Preview.*disabled/i);
});

test('missing snapshot or worktree refuses inspection without falling back to unchecked retained bytes', async () => {
  const f = await failed(); const store = JSON.parse(await fs.readFile(f.file, 'utf8'));
  delete store.tasks[0].diff; await fs.writeFile(f.file, JSON.stringify(store));
  await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id));
  store.tasks[0].diff = f.task.diff; await fs.writeFile(f.file, JSON.stringify(store));
  await fs.unlink(f.target);
  await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id));
  await fs.rm(f.task.worktreePath!, { recursive: true, force: true });
  await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id));
});

test('drifted, symlinked, linked, binary and unapproved draft content is refused', async () => {
  const f = await failed(); const outside = path.join(home, 'outside-inspection.txt'); await fs.writeFile(outside, draft);
  const first = await coding.getCodingBuildCandidatePage(f.task.id); assert.match(first.text, /UNVALIDATED/);
  for (const kind of ['drift', 'symlink', 'hardlink', 'binary', 'outside-root']) {
    if (kind === 'outside-root') await fs.writeFile(path.join(f.task.worktreePath!, 'outside.txt'), 'unapproved\n');
    else {
      await fs.unlink(f.target);
      if (kind === 'symlink') await fs.symlink(outside, f.target);
      else if (kind === 'hardlink') await fs.link(outside, f.target);
      else await fs.writeFile(f.target, kind === 'binary' ? Buffer.from([0, 1, 2]) : 'const answer = 42;\n');
    }
    await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id), (error: unknown) => error instanceof Error, kind);
    if (kind === 'outside-root') await fs.unlink(path.join(f.task.worktreePath!, 'outside.txt'));
    else { await fs.unlink(f.target); await fs.writeFile(f.target, draft); }
  }
  const original = f.task.worktreePath!, moved = original + '-held'; await fs.rename(original, moved); await fs.symlink(moved, original);
  try { await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id), /canonical|symlink|identity/i); }
  finally { await fs.unlink(original); await fs.rename(moved, original); }
  assert.equal(await fs.readFile(outside, 'utf8'), draft);
});

test('unsafe secret-containing retained draft refuses even when it exactly matches the stored diff', async () => {
  const f = await failed('const secret = "syntheticblocked";\n');
  await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id), /content policy|secret/i);
  assert.equal(await fs.readFile(f.target, 'utf8'), 'const secret = "syntheticblocked";\n');
});

test('revoked and replaced project grants refuse the failed draft through the existing route', async () => {
  const f = await failed(); await coding.getCodingBuildCandidatePage(f.task.id);
  await permissions.revokeProject(f.project.id);
  const { handle } = await import('./routes/coding.js'); let code = 0;
  await handle({ req: { method: 'GET' }, res: {}, url: new URL('http://localhost/coding/build/candidate?id=' + f.task.id),
    sendJson: (_res: unknown, status: number) => { code = status; }, readJson: async () => ({}) } as unknown as import('./routes/types.js').RouteContext);
  assert.equal(code, 403);
  await permissions.grantProject({ projectId: f.project.id, path: f.repo, allowedRoots: ['src'] });
  await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id), /authority|approval|grant/i);
});

test('failed diff paging is bounded and stale record/cursor/base refuses without publishing a refreshed draft', async () => {
  // A large retained draft that still fails (syntax); trailing whitespace no longer blocks.
  const f = await failed('const answer = ;\n//' + 'x'.repeat(50000) + '\n', 'src/draft.js');
  const first = await coding.getCodingBuildCandidatePage(f.task.id); assert.ok(first.text.length <= 32768); assert.ok(first.nextCursor);
  const second = await coding.getCodingBuildCandidatePage(f.task.id, first.nextCursor!); assert.equal(second.nextCursor, null);
  assert.equal(first.text + second.text, 'FAILED / UNVALIDATED / NOT APPLICABLE\nRead-only retained changes; no approval, Apply, test PASS or HTML Preview is established.\n\n' + f.task.diff);
  const store = JSON.parse(await fs.readFile(f.file, 'utf8')); store.tasks[0].updatedAt++;
  await fs.writeFile(f.file, JSON.stringify(store));
  await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id, first.nextCursor!), /stale.*cursor|cursor.*stale/i);
  store.tasks[0].diff += 'forged display'; await fs.writeFile(f.file, JSON.stringify(store));
  await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id), /changed|drift|match/i);
  store.tasks[0].diff = f.task.diff; await fs.writeFile(f.file, JSON.stringify(store));
  await git(f.repo, 'commit', '--allow-empty', '-m', 'changed primary base');
  await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id), /HEAD|base|clean/i);
});

test('grant revocation during capture refuses the response and leaves all draft bytes intact', async () => {
  const f = await failed(); const open = fs.open; let revoked = false;
  const intercept = mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    if (!revoked && String(args[0]) === f.target) { revoked = true; await permissions.revokeProject(f.project.id); }
    return open(...args);
  });
  try { await assert.rejects(coding.getCodingBuildCandidatePage(f.task.id), /authority|approval|abort/i); assert.ok(revoked); }
  finally { intercept.mock.restore(); }
  assert.equal(await fs.readFile(f.target, 'utf8'), draft);
});

test('provider UNKNOWN remains uninspectable without disposition or rewriting Runtime history', async () => {
  const f = await fixture(); responses.push({ action: 'CREATE', path: 'src/draft.js', text: draft }, { action: 'FINAL', summary: 'not verified' });
  controls.hold = async () => { if (calls.length === 3) throw new Error('synthetic failed draft transport loss'); };
  const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build unknown draft' });
  assert.equal(task.status, 'failed'); assert.ok(task.diff); assert.equal(task.build!.stopReason, 'provider_unconfirmed');
  const file = path.join(f.root, sessions.agentSessionFile), before = await fs.readFile(file);
  await assert.rejects(coding.getCodingBuildCandidatePage(task.id), /unconfirmed|live|unavailable/i);
  await assert.rejects(coding.getCodingBuildResult(task.id), /unconfirmed|live|unavailable/i);
  await assert.rejects(coding.revealCodingBuildResult({version:1,id:task.id,revision:'not-authority',confirm:true}), /unconfirmed|live|unavailable/i);
  assert.deepEqual(await fs.readFile(file), before); assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/draft.js'), 'utf8'), draft);
});
