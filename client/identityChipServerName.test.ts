// Fix 18 (lead item 18, consistent with fix 5: only "Admin" on the Mac): the chip name is tied to
// the identity account the REAL server reports at /identity/context, not to a browser-only setting.
// The server's stored display name stays as is (C10 D2 ruling, server/c10kIdentityDisplayName.test.ts).
import { syntheticHostEntryAuthority, syntheticNativeConfirmation, startIdentityServer } from '../server/identity.fixture.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdentityRuntime, initializeIdentityStore } from '../server/identity.js';
import { SESSION_COOKIE_NAME } from '../server/requestGuard.js';
import { IDENTITY_COOKIE_NAME } from '../shared/contracts/identity.js';
import { interpretStudioContext } from '../src/lib/zeroos/studioAccess.js';
import { identityChipName, MAC_ADMIN_ACCOUNT_NAME } from '../src/components/zeroos/RoleSwitcher.js';

const LAUNCHER = 'launcher-secret-for-fix18-display-tests-01';
const LIFE = { admin: { idleMs: 60_000, absoluteMs: 600_000 }, personal: { idleMs: 60_000, absoluteMs: 600_000 } };

test('the Mac admin account served by /identity/context shows as "Admin", whatever the local setting says', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'zeroos-fix18-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await initializeIdentityStore(dir);
  const runtime = createIdentityRuntime({ hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation, directory: dir, listenerAudience: 'host-local', lifetimes: LIFE, reviewTtlMs: 60_000 });
  await runtime.open();
  const server = await startIdentityServer({ runtime, launcherSecret: LAUNCHER });
  t.after(() => server.close());
  const host = await runtime.issueHostSession({ description: 'fix18 display test' });
  const response = await fetch(`${server.base}/identity/context`, { headers: { cookie: `${SESSION_COOKIE_NAME}=${LAUNCHER}; ${IDENTITY_COOKIE_NAME}=${host.token}` } });
  const body = await response.json() as { data: Parameters<typeof interpretStudioContext>[1] };
  const access = interpretStudioContext(response.status, body.data);
  assert.equal(access.account, 'studio');
  assert.equal(MAC_ADMIN_ACCOUNT_NAME, 'Admin');
  for (const local of ['Admin', 'Testuser', 'Owner', 'Mac admin']) assert.equal(identityChipName(access, local), 'Admin', local);
});

test('without a server identity account the chip keeps the local setting', () => {
  for (const access of [{}, { account: undefined }, { account: 'person_0123' }]) assert.equal(identityChipName(access, 'Testuser'), 'Testuser');
  assert.equal(interpretStudioContext(401, { reason: 'ZEROOS-IDENTITY-001' }).account, undefined);
});
