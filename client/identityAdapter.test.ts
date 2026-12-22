import { syntheticHostEntryAuthority, syntheticNativeConfirmation } from '../server/identity.fixture.js';
// The Users & Access adapter against the real Identity route, runtime and store on a
// disposable directory (no canned responses). Cookies stand in for the browser jar.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdentityRuntime, initializeIdentityStore } from '../server/identity';
import { startIdentityServer } from '../server/identity.fixture';
import { SESSION_COOKIE_NAME } from '../server/requestGuard';
import { IDENTITY_COOKIE_NAME, IDENTITY_ENDPOINTS } from '../shared/contracts/identity';
import { createHttpUsersAccessAdapter, productionUsersAccessAdapter, UNAVAILABLE } from '../src/lib/zeroos/usersAccessApi';

const LIFE = { admin: { idleMs: 60_000, absoluteMs: 600_000 }, personal: { idleMs: 60_000, absoluteMs: 600_000 } };
const LAUNCHER = 'launcher-secret-for-adapter-tests-000000001';
const ENDPOINTS = new Set<string>(Object.values(IDENTITY_ENDPOINTS));
const nativeFetch = globalThis.fetch;

function jar(identity?: string): typeof fetch {
  return (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('cookie', [`${SESSION_COOKIE_NAME}=${LAUNCHER}`, identity ? `${IDENTITY_COOKIE_NAME}=${identity}` : ''].filter(Boolean).join('; '));
    return nativeFetch(input, { ...init, headers });
  };
}

test('production adapter: only the closed identity endpoints, credentials included, established wording when disabled', async (t) => {
  const server = await startIdentityServer({ runtime: createIdentityRuntime({ hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation, directory: null, listenerAudience: 'host-local' }), launcherSecret: LAUNCHER });
  t.after(() => server.close());
  const seen: { path: string; credentials?: RequestCredentials }[] = [];
  t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'http://127.0.0.1:8787', 'production talks only to the local API origin');
    seen.push({ path: url.pathname, credentials: init?.credentials });
    return jar()(`${server.base}${url.pathname}${url.search}`, init);
  });
  assert.equal(productionUsersAccessAdapter.kind, 'production');
  assert.ok(Object.isFrozen(productionUsersAccessAdapter));
  assert.deepEqual(await productionUsersAccessAdapter.loadContext(), { status: 'unavailable', reason: UNAVAILABLE.context });
  assert.deepEqual(await productionUsersAccessAdapter.loadDirectory(), { status: 'unavailable', reason: UNAVAILABLE.directory });
  assert.deepEqual(await productionUsersAccessAdapter.loadSessions({ own: true }), { status: 'unavailable', reason: UNAVAILABLE.sessions });
  assert.deepEqual(await productionUsersAccessAdapter.loadActivity(), { status: 'unavailable', reason: UNAVAILABLE.activity });
  for (const kind of ['invite', 'approve', 'block', 'unblock', 'retire', 'sign-out-everywhere'] as const) {
    assert.deepEqual(await productionUsersAccessAdapter.review({ kind, targetId: 'x' }), { status: 'unavailable', reason: UNAVAILABLE.operation });
    assert.deepEqual(await productionUsersAccessAdapter.commit({ kind, targetId: 'x' }, 'forged-op'), { status: 'unavailable', reason: UNAVAILABLE.operation });
  }
  const before = seen.length;
  assert.deepEqual(await productionUsersAccessAdapter.loadDelegations(), { status: 'unavailable', reason: UNAVAILABLE.delegation });
  assert.equal(seen.length, before, 'delegation makes no request');
  assert.ok(seen.every((call) => ENDPOINTS.has(call.path) && call.credentials === 'include'), JSON.stringify(seen));
  assert.ok(!('signInState' in productionUsersAccessAdapter) && !('startPasskeySignIn' in productionUsersAccessAdapter), 'no mobile sign-in boundary');
});

test('the same adapter reads real Owner, session and activity state and commits only through review', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'zeroos-identity-adapter-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await initializeIdentityStore(dir);
  const runtime = createIdentityRuntime({ hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation, directory: dir, listenerAudience: 'host-local', lifetimes: LIFE, reviewTtlMs: 60_000 });
  await runtime.open();
  const server = await startIdentityServer({ runtime, launcherSecret: LAUNCHER });
  t.after(() => server.close());
  const host = await runtime.issueHostSession({ description: 'Studio (test)' });
  const owner = await runtime.issueHostSession({ description: 'Studio browser (test) [content-only]' });
  const admin = createHttpUsersAccessAdapter(server.base, jar(host.token));
  const personal = createHttpUsersAccessAdapter(server.base, jar(owner.token));
  const signedOut = createHttpUsersAccessAdapter(server.base, jar());

  const context = await admin.loadContext();
  assert.equal(context.status === 'ready' && context.context.displayName, 'Local Admin');
  const directory = await admin.loadDirectory();
  assert.ok(directory.status === 'ready');
  assert.deepEqual(directory.people.map((p) => [p.displayName, p.template, p.lifecycle]), [['Local Admin', 'Mac admin', 'active']], 'rb3-r5 (Ruling 16): no second-Owner row');
  /** rb3-r5 (Ruling 16): a clearly unknown person id; there is no second-Owner row to address. */
  const UNKNOWN_ID = 'person_unknown';
  const ownerSessions = await admin.loadSessions({ personId: UNKNOWN_ID });
  assert.equal(ownerSessions.status, 'unavailable', 'rb3-r5 (Ruling 16): an unknown id is refused, not an empty session list');

  assert.equal((await personal.loadDirectory()).status, 'unavailable', 'a content-only session does not get the Admin directory');
  assert.match(JSON.stringify(await signedOut.loadContext()), /not an identity/);

  const reviewed = await personal.review({ kind: 'sign-out' });
  assert.equal(reviewed.status, 'ready');
  const outcome = await personal.commit({ kind: 'sign-out' }, reviewed.status === 'ready' ? reviewed.effect.operationId : '');
  assert.equal(outcome.status, 'confirmed');
  assert.equal((await personal.loadContext()).status, 'unavailable', 'the server ended the session');
  const activity = await admin.loadActivity();
  assert.ok(activity.status === 'ready' && activity.events.some((event) => /Signed out of one session/.test(event.summary)));
  const blocked = await admin.review({ kind: 'block', targetId: UNKNOWN_ID });
  // rb3-r5 (Server Engineer decision): blocking an unknown person is refused with the product's copy.
  assert.equal(blocked.status, 'unavailable');
  assert.match(JSON.stringify(blocked), /That person does not exist\./);
});
