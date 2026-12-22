import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, fixture, supervisor, sessions, barrier, runtimeState, marker, fs, path } from './codingRuntimeLifecycle.fixture.js';

for (const phase of ['source', 'materialization', 'validation', 'publication'] as const) {
  test(`F17/F18 actual Supervisor shutdown at admitted ${phase} frontier retains truthful owners`, async t => {
    const f = await fixture(), entered = barrier(), resume = barrier(); let held = false;
    const hold = async () => { held = true; entered.release(); await resume.promise; };
    if (phase === 'source') {
      const read = fs.readFile.bind(fs);
      t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
        const value = await read(...args);
        if (!held && String(args[0]).endsWith('/src/base.txt') && !String(args[0]).startsWith(f.repo)) await hold();
        return value;
      });
    } else if (phase === 'materialization') {
      const write = fs.writeFile.bind(fs);
      t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
        const value = await write(...args);
        if (!held && String(args[0]).endsWith('/src/new.txt')) await hold();
        return value;
      });
    } else if (phase === 'validation') {
      const stat = fs.lstat.bind(fs);
      t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => {
        if (!held && String(args[0]).endsWith('/tsconfig.json')) await hold();
        return stat(...args);
      });
    } else {
      const open = fs.open.bind(fs);
      t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
        if (!held && String(args[0]).startsWith(path.join(f.root, 'coding/store.json.tmp-'))) {
          const current = JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8')).tasks[0];
          if (current?.status === 'testing') await hold();
        }
        return open(...args);
      });
    }
    const submitted = await coding.submitCodingRuntimeTask({ projectId: f.project.id, prompt: `Synthetic ${phase} shutdown`, targetPaths: ['src/base.txt'] });
    await entered.promise;
    const owner = await sessions.openCodingAgentSessions(f.root), live = await runtimeState(f.root), beforeMarker = await marker();
    const signal = owner.executionSignal(live.id), fenced = new Promise<void>(r => signal.addEventListener('abort', () => r(), { once: true }));
    supervisor.stop(); await fenced;
    assert.equal(supervisor.status().lifecycle, 'stopping'); assert.equal(supervisor.status().shutdownCompletedAt, null);
    assert.equal(await marker(), beforeMarker);
    const before = (await coding.listStatus()).tasks.find(task => task.id === submitted.id)!;
    assert.equal(before.status, phase === 'source' ? 'preparing' : phase === 'materialization' ? 'applying' : 'testing');
    assert.equal(before.binding, undefined);
    resume.release(); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'off', supervisor.status().message);
    const settled = (await coding.listStatus()).tasks.find(task => task.id === submitted.id)!;
    assert.equal(settled.status, phase === 'publication' ? 'review_ready' : 'cancelled');
    if (phase === 'publication') assert.ok(settled.binding, 'claimed confirmed publication survives shutdown fence');
    else assert.equal(settled.binding, undefined);
    const finalRuntime = await runtimeState(f.root);
    assert.equal(finalRuntime.lifecycle, 'interrupted'); assert.equal(finalRuntime.calls[0].outcome, 'unknown');
    assert.equal(finalRuntime.terminalResult, null); assert.equal(finalRuntime.events.some(event => event.kind === 'COMPLETED' || event.kind === 'SESSION_COMPLETED'), false);
    assert.equal((await sessions.recoverAgentSessions(f.root))[0].runnable, false);
    await assert.rejects(fs.stat(path.join(f.repo, 'src/new.txt')), { code: 'ENOENT' });
    assert.equal(await fs.readFile(path.join(f.repo, 'src/base.txt'), 'utf8'), 'base\n');
    assert.notEqual(await marker(), beforeMarker);
  });
}
