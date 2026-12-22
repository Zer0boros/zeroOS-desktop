// C10 D2 (A ruling on server/identity.ts:231): only a NEWLY created identity store is seeded
// with the neutral "Local Admin" display name. An existing store's stored display name is
// never rewritten or migrated: it is read and shown exactly as stored.
import { syntheticHostEntryAuthority, syntheticNativeConfirmation } from './identity.fixture.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdentityRuntime, initializeIdentityStore, parseIdentityStore, IDENTITY_STORE_FILE } from './identity.js';
import { startIdentityServer } from './identity.fixture.js';
import { SESSION_COOKIE_NAME } from './requestGuard.js';
import { IDENTITY_COOKIE_NAME } from '../shared/contracts/identity.js';
import { createHttpUsersAccessAdapter } from '../src/lib/zeroos/usersAccessApi.js';

const LEGACY = ['Stu', 'dio'].join('') + ' Admin';
const LIFE = { admin: { idleMs: 60_000, absoluteMs: 600_000 }, personal: { idleMs: 60_000, absoluteMs: 600_000 } };
const LAUNCHER = 'launcher-secret-for-c10k-display-tests-0001';
const nativeFetch = globalThis.fetch;
const jar = (identity?: string): typeof fetch => (input, init = {}) => {
  const headers = new Headers(init.headers);
  headers.set('cookie', [`${SESSION_COOKIE_NAME}=${LAUNCHER}`, identity ? `${IDENTITY_COOKIE_NAME}=${identity}` : ''].filter(Boolean).join('; '));
  return nativeFetch(input, { ...init, headers });
};
const storeFile = (dir: string) => join(dir, IDENTITY_STORE_FILE);

async function read(dir: string, t: { after(fn: () => unknown): void }) {
  const runtime = createIdentityRuntime({ hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation, directory: dir, listenerAudience: 'host-local', lifetimes: LIFE, reviewTtlMs: 60_000 });
  await runtime.open();
  const server = await startIdentityServer({ runtime, launcherSecret: LAUNCHER });
  t.after(() => server.close());
  const host = await runtime.issueHostSession({ description: 'c10k display test' });
  const admin = createHttpUsersAccessAdapter(server.base, jar(host.token));
  const context = await admin.loadContext();
  const directory = await admin.loadDirectory();
  return { context: context.status === 'ready' ? context.context.displayName : null, people: directory.status === 'ready' ? directory.people.map(p => p.displayName) : null };
}

test('a newly created store seeds the neutral Local Admin display name', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'zeroos-c10k-new-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await initializeIdentityStore(dir);
  const stored = parseIdentityStore(await readFile(storeFile(dir), 'utf8'));
  assert.equal(stored.accounts[0].displayName, 'Local Admin');
  assert.ok(!JSON.stringify(stored).includes(LEGACY));
  const seen = await read(dir, t);
  assert.equal(seen.context, 'Local Admin');
  assert.equal(seen.people?.[0], 'Local Admin');
});

test('an existing store keeps its stored display name: no rewrite, no migration', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'zeroos-c10k-existing-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await initializeIdentityStore(dir);
  // Simulate a store created before C10: same bytes except the earlier seeded display name.
  const fresh = await readFile(storeFile(dir), 'utf8');
  const legacy = fresh.replace('"displayName": "Local Admin"', '"displayName": ' + JSON.stringify(LEGACY));
  assert.notEqual(legacy, fresh);
  await writeFile(storeFile(dir), legacy);
  assert.equal(parseIdentityStore(legacy).accounts[0].displayName, LEGACY);

  await assert.rejects(initializeIdentityStore(dir), /already exists; it was not changed/);
  assert.equal(await readFile(storeFile(dir), 'utf8'), legacy, 're-initialisation leaves the existing store byte-identical');

  const seen = await read(dir, t);
  assert.equal(seen.context, LEGACY, 'context shows the stored name as stored');
  assert.equal(seen.people?.[0], LEGACY, 'directory shows the stored name as stored');
  const after = parseIdentityStore(await readFile(storeFile(dir), 'utf8'));
  assert.equal(after.accounts[0].displayName, LEGACY, 'opening and reading never rewrites the stored name');
  assert.deepEqual(after.accounts[0], parseIdentityStore(legacy).accounts[0], 'the stored account record is untouched');
});
