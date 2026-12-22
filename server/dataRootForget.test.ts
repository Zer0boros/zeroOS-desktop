// RB3 L4 N-3b (integrator): data-root move awaits deviceRegistry.forget() before the source inventory and after each
// configuration switch (normal publication, and publication whose acknowledgement failed), before reporting done.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Never touch the real HOME: config.ts resolves its directory from os.homedir() at import time.
const realHome = os.homedir();
const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-n3b-home-')));
process.env.HOME = home;
assert.notEqual(os.homedir(), realHome);
const dataRoot = await import('./dataRoot.js');
const { writeConfig } = await import('./config.js');
const { deviceRegistry } = await import('./deviceDetails.js');
test.after(() => fs.rm(home, { recursive: true, force: true }));

async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(home, 'move-')));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  assert.equal((await dataRoot.create(source)).ok, true);
  await fs.writeFile(path.join(source, 'conversations', 'turn.json'), '{"ok":true}\n', 'utf8');
  return { root, source, destination };
}
// Each forget() is held open until the test has checked that move() made no progress past it, then released.
function spyForget(t: { mock: typeof test.mock }, events: string[]) {
  t.mock.method(deviceRegistry, 'forget', async () => {
    events.push('forget:start');
    const seen = events.length;
    await new Promise<void>(resolve => setTimeout(resolve, 150));
    assert.equal(events.length, seen, `move() progressed while forget() was pending: ${events.slice(seen).join(',')}`);
    events.push('forget:end');
  });
}
async function settle<T>(move: Promise<T>, events: string[]) {
  let failure: unknown;
  const result = await move.catch((error: unknown) => { failure = error; return undefined; });
  events.push('done');
  await new Promise<void>(resolve => setTimeout(resolve, 300)); // let any un-awaited forget() finish and record its check
  if (failure) throw failure;
  return result!;
}

test('move awaits forget() before copying and again after the configuration switch', async t => {
  const events: string[] = [];
  spyForget(t, events);
  const paths = await fixture();
  const result = await settle(dataRoot.move(paths.source, paths.destination, {
    lifecycle: 'off', configuredRoot: paths.source,
    copySource: async (from, to) => { events.push('copy'); await fs.cp(from, to, { recursive: true }); },
    configWriter: async () => { events.push('switch'); },
  }), events);
  assert.equal(result.ok, true);
  assert.deepEqual(events, ['forget:start', 'forget:end', 'copy', 'switch', 'forget:start', 'forget:end', 'done']);
});

test('move whose publication acknowledgement fails still awaits forget() before reporting the new root', async t => {
  const events: string[] = [];
  spyForget(t, events);
  const paths = await fixture();
  const result = await settle(dataRoot.move(paths.source, paths.destination, {
    lifecycle: 'off', configuredRoot: paths.source,
    configWriter: async (next) => { await writeConfig({ dataRoot: next }); events.push('switch'); throw new Error('synthetic acknowledgement failure'); },
  }), events);
  assert.equal(result.ok, true);
  if (result.ok) assert.match(result.data.relocation?.warning ?? '', /acknowledgement failure/);
  assert.deepEqual(events, ['forget:start', 'forget:end', 'switch', 'forget:start', 'forget:end', 'done']);
});

test('a move refused before copying never calls forget()', async t => {
  const events: string[] = [];
  spyForget(t, events);
  const paths = await fixture();
  const result = await dataRoot.move(paths.source, paths.destination, { lifecycle: 'ready', configuredRoot: paths.source });
  assert.equal(result.ok, false);
  assert.deepEqual(events, []);
});
