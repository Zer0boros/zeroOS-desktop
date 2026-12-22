import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, controls, fixture, config, sessions, barrier, fs, path, home } from './codingRuntime.fixture.js';
const { deliverCodingCandidate } = await import('./codingRuntime.js');

for (const frontier of ['queued', 'requested', 'attempted', 'review_ready', 'terminal'] as const) {
  test(`fresh recovery of ${frontier} evidence cannot dispatch, backfill success, or fall back`, async t => {
    const f = await fixture(), entered = barrier(), resume = barrier();
    const restored = await fs.mkdtemp(path.join(home, `recovery-${frontier}-`));
    let captured = false;
    async function capture() {
      for (const directory of ['coding', 'agent-sessions']) {
        const source = path.join(f.root, directory, 'store.json');
        if (await fs.stat(source).then(() => true, () => false)) {
          await fs.mkdir(path.join(restored, directory));
          await fs.copyFile(source, path.join(restored, directory, 'store.json'));
        }
      }
      captured = true;
    }
    const rename = fs.rename.bind(fs);
    t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
      const result = await rename(...args), target = String(args[1]);
      if (!captured && frontier !== 'terminal') {
        let matches = false;
        if (target === path.join(f.root, 'coding/store.json')) {
          const task = JSON.parse(await fs.readFile(target, 'utf8')).tasks[0];
          matches = frontier === 'queued' && task?.status === 'queued'
            || frontier === 'review_ready' && task?.status === 'review_ready';
        } else if (target === path.join(f.root, 'agent-sessions/store.json')) {
          const event = JSON.parse(await fs.readFile(target, 'utf8')).sessions[0]?.events.at(-1)?.kind;
          matches = frontier === 'requested' && event === 'REQUESTED' || frontier === 'attempted' && event === 'ATTEMPTED';
        }
        if (matches) { await capture(); entered.release(); await resume.promise; }
      }
      return result;
    });
    const pending = coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: `Synthetic ${frontier} recovery frontier` });
    if (frontier !== 'terminal') { await entered.promise; resume.release(); }
    const task = await pending; assert.equal(task.status, 'review_ready');
    if (frontier === 'terminal') await capture();
    assert.equal(captured, true);
    const codingFile = path.join(restored, 'coding/store.json'), runtimeFile = path.join(restored, 'agent-sessions/store.json');
    const beforeCoding = await fs.readFile(codingFile, 'utf8');
    const beforeRuntime = await fs.readFile(runtimeFile, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    const expectedStatus = JSON.parse(beforeCoding).tasks[0].status;
    const expectedEffects = { provider: controls.providerCalls, worktrees: controls.worktreeAdds, patches: controls.patchEffects };
    await config.writeConfig({ dataRoot: restored });
    const fresh = await import(new URL(`./codingAgent.js?fresh-product-${frontier}`, import.meta.url).href) as typeof coding;
    assert.equal((await fresh.listStatus()).tasks[0].status, expectedStatus);
    assert.equal((await fresh.listStatus()).activeTaskId, null);
    const recovered = await sessions.recoverAgentSessions(restored);
    if (beforeRuntime === null) assert.deepEqual(recovered, []);
    else {
      assert.equal(recovered.length, 1); assert.equal(recovered[0].runnable, false); assert.deepEqual(recovered[0].effectiveCapabilities, []);
      const owner = await sessions.openCodingAgentSessions(restored), session = (await owner.snapshot())!.sessions[0];
      assert.ok('kind' in session.origin && session.origin.kind === 'coding-task');
      await assert.rejects(owner.requireCodingRunnable(session.id), /historical/);
      const call = session.calls[0];
      if (call) await assert.rejects(deliverCodingCandidate(owner, { callId: call.id, capability: 'coding.task.candidate', version: 1,
        operation: 'generate', taskId: session.origin.taskId, projectId: session.origin.projectId, submission: session.origin.submission }), /unavailable/);
      if (frontier === 'attempted' || frontier === 'review_ready') assert.equal(recovered[0].calls[0].outcome, 'unknown');
      assert.equal(await fs.readFile(runtimeFile, 'utf8'), beforeRuntime);
    }
    assert.equal(await fs.readFile(codingFile, 'utf8'), beforeCoding);
    assert.deepEqual({ provider: controls.providerCalls, worktrees: controls.worktreeAdds, patches: controls.patchEffects }, expectedEffects);
    assert.deepEqual((await fs.readdir(path.join(restored, 'coding'))).sort(), ['store.json']);
  });
}
