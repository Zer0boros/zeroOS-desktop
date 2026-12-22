import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext } from '../server/routes/types.js';

const run = promisify(execFile);
const home = process.env.HOME!;
assert.ok(home.startsWith('/private/tmp/zeroos-r022ab/'));
const roots = await import('../server/dataRoot.js');
const config = await import('../server/config.js');
const continuity = await import('../server/continuity.js');
const relocation = await import('../server/relocationValidation.js');
const route = await import('../server/routes/dataRoot.js');
let sequence = 0;
let groups = 0;
const pass = (message: string) => console.log(`PASS ${++groups}: ${message}`);

async function fixture() {
  const base = path.join(home, `fixture-${++sequence}`);
  const source = path.join(base, 'source');
  const destination = path.join(base, 'destination');
  await fs.mkdir(base, { recursive: true });
  assert.equal((await roots.create(source)).ok, true);
  await config.writeConfig({ dataRoot: source });
  return { base, source, destination };
}

async function move(source: string, destination: string, options: Partial<NonNullable<Parameters<typeof roots.move>[2]>> = {}) {
  return roots.move(source, destination, { lifecycle: 'off', configuredRoot: source, ...options });
}

async function transition(action: 'select' | 'adopt' | 'repair', destination: string) {
  const owner = roots.beginDataRootTransition();
  assert.ok(owner);
  try { return await roots.changeAuthority({ action, path: destination }, owner); }
  finally { owner(); }
}

{
  const f = await fixture();
  await continuity.ensureContinuityService();
  const names = ['manifest.json', 'chronicle.json', 'model-ledger.json', 'evolution.json'];
  const before = Object.fromEntries(await Promise.all(names.map(async name => [name, await fs.readFile(path.join(f.source, 'continuity', name))])));
  const result = await move(f.source, f.destination);
  assert.equal(result.ok, true, JSON.stringify(result));
  for (const name of names) assert.deepEqual(await fs.readFile(path.join(f.destination, 'continuity', name)), before[name]);
  const inventory = await relocation.inventory(f.destination);
  await relocation.validateDestination(f.destination, inventory);
  assert.deepEqual(await relocation.inventory(f.destination), inventory, 'destination validation must remain read-only');
}
pass('real Continuity initialization relocates with manifest and entry collections preserved byte-for-byte');

for (const name of ['manifest.json', 'chronicle.json', 'model-ledger.json', 'evolution.json']) {
  const f = await fixture();
  await continuity.ensureContinuityService();
  const file = path.join(f.source, 'continuity', name);
  const value = JSON.parse(await fs.readFile(file, 'utf8'));
  if (name === 'manifest.json') value.components.chronicle = '../outside.json';
  else value.entries = [{ id: 'malformed' }];
  await fs.writeFile(file, `${JSON.stringify(value)}\n`);
  const result = await move(f.source, f.destination);
  assert.equal(result.ok, false, name);
  assert.ok(await fs.stat(path.join(f.destination, roots.RELOCATION_INCOMPLETE_FILE)));
}
pass('malformed known Continuity manifest and entry collections block publication');

{
  const f = await fixture();
  await fs.writeFile(path.join(f.source, 'memory/memories.json'), '{"schemaVersion":1,"memories":[],"savedAt":1}\n');
  const original = await relocation.inventory(f.source);
  const result = await move(f.source, f.destination, { copySource: async (source, destination) => {
    await fs.cp(source, destination, { recursive: true });
    await fs.unlink(path.join(destination, 'memory/memories.json'));
    await fs.writeFile(path.join(destination, 'owner-staging-note.txt'), 'preserve unrelated staging bytes\n');
  } });
  assert.equal(result.ok, false);
  const state = await roots.status(f.destination);
  assert.equal(state.ok, true);
  if (state.ok) assert.equal(state.data.relocationState, 'incomplete');
  assert.deepEqual(await relocation.inventory(f.source), original);
  assert.equal(await fs.readFile(path.join(f.destination, 'owner-staging-note.txt'), 'utf8'), 'preserve unrelated staging bytes\n');
  assert.equal(await fs.stat(path.join(f.destination, 'memory/memories.json')).then(() => true, () => false), false);
  for (const action of ['adopt', 'repair'] as const) {
    const direct = await roots[action](f.destination);
    assert.equal(direct.ok, false);
    if (!direct.ok) assert.equal(direct.error.code, 'RELOCATION_INCOMPLETE');
  }
  for (const action of ['select', 'adopt', 'repair'] as const) {
    const admitted = await transition(action, f.destination);
    assert.equal(admitted.ok, false);
    if (!admitted.ok) assert.equal(admitted.error.code, 'RELOCATION_INCOMPLETE');
  }
  let response: unknown;
  const statusUrl = new URL('http://fixture/data-root/status');
  statusUrl.searchParams.set('path', f.destination);
  await route.handle({
    req: { method: 'GET' } as IncomingMessage,
    res: {} as ServerResponse,
    url: statusUrl,
    sessionSecret: 'synthetic',
    readJson: async () => ({}),
    streamUpload: async () => 0,
    sendJson: (_res, _status, body) => { response = body; },
  } as RouteContext);
  assert.equal((response as { data: { relocationState?: string } }).data.relocationState, 'incomplete');
  assert.equal((await config.readConfig()).dataRoot, f.source);
  const child = await run(process.execPath, ['--import', 'tsx', 'scripts/r02-2-fresh-admission.ts', f.source, f.destination], { cwd: process.cwd(), env: process.env });
  assert.match(child.stdout, /PASS fresh process/);
  assert.equal(await fs.stat(path.join(f.destination, 'memory/memories.json')).then(() => true, () => false), false);
}
pass('incomplete copy remains durably blocked through status, adoption, repair, transitions, route inspection, and a fresh process');

{
  const f = await fixture();
  const result = await move(f.source, f.destination, { configWriter: async () => { throw new Error('synthetic publication failure'); } });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error.message, /validated destination retained/);
  const state = await roots.status(f.destination);
  assert.equal(state.ok, true);
  if (state.ok) assert.equal(state.data.relocationState, undefined);
  assert.equal((await roots.adopt(f.destination)).ok, true);
  assert.equal((await transition('select', f.destination)).ok, true);
  assert.equal((await config.readConfig()).dataRoot, f.destination);
}
pass('validated but unpublished copy is unblocked and remains eligible for deliberate selection');

{
  const f = await fixture();
  assert.equal((await move(f.source, f.destination)).ok, true);
  assert.equal(await fs.stat(path.join(f.destination, roots.RELOCATION_INCOMPLETE_FILE)).then(() => true, () => false), false);
  await config.writeConfig({ dataRoot: f.source });
  assert.equal((await transition('adopt', f.destination)).ok, true);
  assert.equal((await config.readConfig()).dataRoot, f.destination);
}
pass('successful relocation has no staging blocker and remains usable/selectable');

console.log(`COMPLETE ${groups} follow-up groups`);
