import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failedShutdown, config, sessions, supervisor, marker, controls, fs, path } from './codingRuntimeLifecycle.fixture.js';
test('failed migrated unconfirmed Runtime close cannot gain a fresh owner or Start/Recovery bypass', async t => {
  await failedShutdown(t, 'provider'); const root = (await config.readConfig()).dataRoot;
  const owner = await sessions.openCodingAgentSessions(root), before = await fs.readFile(path.join(root, 'agent-sessions/store.json'), 'utf8'), seal = await marker();
  const effects = [controls.providerCalls, controls.worktreeAdds, controls.patchEffects];
  assert.ok((await Promise.all(Array.from({ length: 4 }, () => sessions.openCodingAgentSessions(root)))).every(o => o === owner));
  await assert.rejects(owner.flush(), /unavailable/);
  supervisor.start(); assert.equal(supervisor.status().lifecycle, 'recovery');
  supervisor.recover(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().recovery.state, 'failed');
  assert.equal(await sessions.openCodingAgentSessions(root), owner); await assert.rejects(owner.flush(), /unavailable/);
  assert.equal(await fs.readFile(path.join(root, 'agent-sessions/store.json'), 'utf8'), before); assert.equal(await marker(), seal);
  assert.deepEqual([controls.providerCalls, controls.worktreeAdds, controls.patchEffects], effects);
});
