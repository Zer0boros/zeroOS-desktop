import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';

// Only synthetic HOME files; real marker writer, with deterministic rename faults.
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'marker-ownership-'));
process.env.HOME = home;
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: { readConfig: async () => ({ dataRoot: home }) } });
// 69170 v4a: the purge module (accountPurge.ts, reached through stateIntegrity's import graph) also imports
// durableWriteChecked and isCheckedTempOf. They are never called here; the stubs only let the module link.
mock.module(new URL('./lifecycleStoreIO.ts', import.meta.url).href, { namedExports: {
  read: async () => null,
  durableWriteChecked: async () => { throw new Error('durableWriteChecked is not used by this test'); },
  isCheckedTempOf: () => false,
} });
const marker = await import('./stateIntegrity.js');
const file = marker.sessionMarkerPath();
await fs.mkdir(path.dirname(file), { recursive: true });
const dirty = JSON.stringify({ schemaVersion: 1, state: 'running', sessionId: 'prior-process', updatedAt: '2026-01-01T00:00:00Z' });
const clean = JSON.stringify({ schemaVersion: 1, state: 'clean', sessionId: 'prior-clean', updatedAt: '2026-01-01T00:00:00Z' });
async function reset(bytes = clean) {
  // Explicit synthetic recovery resets only this disposable test fixture.
  await marker.markRecoveryValidated('synthetic fixture reset');
  await fs.writeFile(file, bytes);
}

test('F1 ordinary preparation refuses foreign dirty and invalid bytes without ownership', async () => {
  for (const bytes of [dirty, '{broken']) {
    await reset(bytes);
    await assert.rejects(marker.markSessionRunning(), /recovery|ownership/i);
    assert.equal(await fs.readFile(file, 'utf8'), bytes);
    assert.equal(marker.hasUnsealedCurrentSession(), false);
  }
});
test('F2 failed running promotion grants no ownership and cannot seal', async () => {
  await reset();
  const fault = mock.method(fs, 'rename', async () => { throw Error('synthetic rename failure'); });
  try { await assert.rejects(marker.markSessionRunning(), /synthetic rename failure/); }
  finally { fault.mock.restore(); }
  assert.equal(marker.hasUnsealedCurrentSession(), false, 'failed write must not acquire ownership');
  assert.equal(await fs.readFile(file, 'utf8'), clean);
  await fs.writeFile(file, dirty);
  await assert.rejects(marker.markCleanShutdown(), /ownership/i);
  assert.equal(await fs.readFile(file, 'utf8'), dirty);
});
test('F3 clean seal requires current ownership and matching on-disk running identity', async () => {
  await reset(dirty);
  await assert.rejects(marker.markCleanShutdown(), /ownership/i);
  assert.equal(await fs.readFile(file, 'utf8'), dirty);
  await reset();
  const owned = await marker.markSessionRunning();
  for (const bytes of [dirty, clean, '{broken']) {
    await fs.writeFile(file, bytes);
    await assert.rejects(marker.markCleanShutdown(), /ownership/i);
    await assert.rejects(marker.markSessionRunning(), /ownership/i);
    assert.equal(await fs.readFile(file, 'utf8'), bytes);
    assert.equal(marker.activeSessionIdentity(), owned.sessionId);
  }
  await fs.unlink(file);
  await assert.rejects(marker.markCleanShutdown(), /ownership/i);
  await assert.rejects(marker.markSessionRunning(), /ownership/i);
  await fs.writeFile(file, JSON.stringify(owned));
  await marker.markCleanShutdown();
  assert.equal(marker.hasUnsealedCurrentSession(), false);
});
test('failed repeated running publication retains the prior matching owner', async () => {
  await reset();
  const owned = await marker.markSessionRunning();
  const before = await fs.readFile(file, 'utf8');
  const fault = mock.method(fs, 'rename', async () => { throw Error('synthetic repeat failure'); });
  try { await assert.rejects(marker.markSessionRunning(), /synthetic repeat failure/); }
  finally { fault.mock.restore(); }
  assert.equal(marker.activeSessionIdentity(), owned.sessionId);
  assert.equal(await fs.readFile(file, 'utf8'), before);
  await marker.markCleanShutdown();
});
test('serialized OFF preparations leave a matching owner that can seal once', async () => {
  await reset();
  await Promise.all([marker.markSessionRunning(), marker.markSessionRunning()]);
  const current = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(marker.activeSessionIdentity(), current.sessionId);
  const sealed = await marker.markCleanShutdown();
  assert.equal(sealed.sessionId, current.sessionId);
  await assert.rejects(marker.markCleanShutdown(), /ownership/i);
});
test('I1 failed seal preserves ownership for an exact retry', async () => {
  await reset();
  const owned = await marker.markSessionRunning();
  const before = await fs.readFile(file, 'utf8');
  const fault = mock.method(fs, 'rename', async () => { throw Error('synthetic seal failure'); });
  try { await assert.rejects(marker.markCleanShutdown(), /synthetic seal failure/); }
  finally { fault.mock.restore(); }
  assert.equal(marker.activeSessionIdentity(), owned.sessionId, 'failed seal retains owner');
  assert.equal(await fs.readFile(file, 'utf8'), before);
  const sealed = await marker.markCleanShutdown();
  assert.equal(sealed.sessionId, owned.sessionId);
  assert.equal(sealed.state, 'clean');
  assert.equal(marker.hasUnsealedCurrentSession(), false);
});
test('recovery publication preserves foreign dirty evidence without ordinary seal authority', async () => {
  await reset(dirty);
  await marker.markRecoveryPublicationRunning();
  assert.equal(await fs.readFile(file, 'utf8'), dirty);
  assert.equal(marker.hasUnsealedCurrentSession(), false);
  await assert.rejects(marker.markCleanShutdown(), /ownership/i);
  await marker.markRecoveryValidated('synthetic explicit full recovery');
  await marker.markSessionRunning();
  await marker.markRecoveryPublicationRunning();
  await marker.markCleanShutdown();
  await reset('{broken');
  await assert.rejects(marker.markRecoveryPublicationRunning(), /recovery|ownership/i);
  assert.equal(await fs.readFile(file, 'utf8'), '{broken');
});
test.after(async () => { mock.restoreAll(); await fs.rm(home, { recursive: true, force: true }); });
test('a process that never took ownership cannot seal over an absent or clean marker', async () => {
  // The access workers' fresh child process: no markSessionRunning, then a seal. Refused, nothing written.
  await reset();
  assert.equal(marker.hasUnsealedCurrentSession(), false);
  await assert.rejects(marker.markCleanShutdown('unowned seal'), /ownership/i);
  assert.equal(await fs.readFile(file, 'utf8'), clean);
  await fs.unlink(file);
  assert.equal((await marker.inspectPreviousSession()).kind, 'first_run');
  await assert.rejects(marker.markCleanShutdown('unowned seal'), /ownership/i);
  await assert.rejects(fs.access(file), { code: 'ENOENT' });
  assert.equal(marker.hasUnsealedCurrentSession(), false);
});
