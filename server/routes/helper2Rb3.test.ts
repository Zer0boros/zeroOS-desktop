import assert from 'node:assert/strict';
import test from 'node:test';
import type {IdentityRuntime, IdentityStore, IdentityTicket} from '../identity.js';
import type {RequiredRootBinding} from '../identitySelection.js';
import {DeviceRegistry} from '../deviceDetails.js';
import {macRb3, personalRb3, resolvePhoneDeviceHandle, type Rb3Deps} from './helper2Rb3.js';
import {SettingsRefusal} from '../ordinarySettings.js';
import {PERSONAL_RB3_TARGETS} from '../../shared/contracts/helper2Rb3.js';

const NOW = 1_800_000_000_000, CONTENT = 'http://content.zeroos.home.arpa';
const inv = (id: string) => ({id, secretHash: 'SECRET-HASH-' + id, codeHash: 'CODE-HASH-' + id, state: 'prepared', expiresAt: NOW + 60_000, epoch: 1, accountRevision: 3, generation: 2, policy: 'candidate-v1', claimedAt: null, browserDigest: null});
const cred = (id: string) => ({id, publicKey: 'pk', userHandle: 'uh', counter: 0, transports: [], backedUp: false, deviceType: 'singleDevice', state: 'active', revision: 1, browserDigest: 'bd', readBack: 'RB', invitationId: 'x', expiresAt: null, epoch: 1, generation: 2});
const STORE = {schemaVersion: 5, kind: 'zeroos-identity', storeId: 's', epoch: 1, revision: 1, authRun: {generation: 2, state: 'open', openedAt: null, closedAt: null}, recovery: null,
  activity: [{id: 'a1', at: new Date(NOW - 5000).toISOString(), actor: 'mac-admin', kind: 'remote', target: 'user-a: invite', result: 'ok'}, {id: 'a2', at: new Date(NOW - 4000).toISOString(), actor: 'mac-admin', kind: 'remote', target: 'approve credential', result: 'ok'}],
  remote: {version: 2, revision: 1, blocked: false, userHandle: 'o', credentials: [cred('owner-cred')], invitations: [{...inv('owner-inv'), accountRevision: 1}]},
  accounts: [{id: 'mac-admin', template: 'Mac admin', displayName: 'Admin', lifecycle: 'active', reason: null, hold: null, revision: 1},
    {id: 'user-a', template: 'User', displayName: 'Ann', lifecycle: 'active', reason: null, hold: null, revision: 3, partitionId: 'p-a', remote: {version: 2, revision: 1, blocked: false, userHandle: 'u', credentials: [cred('ann-phone')], invitations: [inv('ann-inv')]}},
    {id: 'user-b', template: 'User', displayName: 'Bob', lifecycle: 'active', reason: null, hold: null, revision: 3, partitionId: 'p-b', remote: {version: 2, revision: 1, blocked: false, userHandle: 'u2', credentials: [cred('bob-phone')], invitations: []}}],
} as unknown as IdentityStore;

let hostViewAllowed = true, hostViewCalls = 0;
const runtime = {snapshot: () => structuredClone(STORE), hostUsersView: () => { hostViewCalls++; if (!hostViewAllowed) throw Error('denied'); return {}; }} as unknown as IdentityRuntime;
const ticket = (context: 'admin' | 'personal', account = context === 'admin' ? 'mac-admin' : 'user-a', audience = context === 'admin' ? 'host-local' : 'private-personal') =>
  ({id: 1, session: {id: 'sess-' + account, account, context, audience}, valid: () => true, release() {}} as unknown as IdentityTicket);
const binding = {} as RequiredRootBinding;
function deps(superFor: string[] = []): Rb3Deps & {writes: unknown[]} {
  const writes: unknown[] = [];
  const registry = new DeviceRegistry();
  registry.observe({account: 'user-a', credentialId: 'ann-phone', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari', at: NOW - 1000, signedIn: true});
  registry.observe({account: 'user-b', credentialId: 'bob-phone', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel) Chrome/130 Mobile', at: NOW - 1000, signedIn: true});
  return {writes, now: () => NOW, registry, isSuper: (t) => superFor.includes(t.session.account),
    settings: {read: async () => ({revision: 0}), update: async (b) => { writes.push(b); if ((b as {changes?: Record<string, unknown>}).changes?.purge !== undefined) throw new SettingsRefusal(403, 'ZEROOS-SETTINGS-403', 'Only the Mac admin can change purge on this Mac.'); return {revision: 1}; }},
    telemetry: async () => ({version: 1, at: NOW} as never)};
}
const mac = (pathname: string, o: {method?: string; search?: string; origin?: string; t?: IdentityTicket; b?: RequiredRootBinding | undefined; body?: unknown} = {}, d = deps()) =>
  macRb3(runtime, o.t ?? ticket('admin'), 'b' in o ? o.b : binding, {method: o.method ?? 'GET', pathname, search: o.search ?? '', origin: o.origin, contentOrigin: CONTENT, readBody: async () => o.body}, d);
const phone = (target: string, account: string, superFor: string[], method = 'GET', body?: unknown, d = deps(superFor)) =>
  personalRb3(runtime, ticket('personal', account), {method, target, readBody: async () => body}, d);
const data = (r: {body: unknown}) => (r.body as {data: Record<string, unknown>}).data;
// Delta 5: a device handle is 32 random-looking characters, so a short pattern (an id such as "a2", or a name) can occur inside one by
// chance; leak checks run on the body with every handle masked (handles themselves are checked by their own tests).
const masked = (s: string) => s.replace(/dh_[A-Za-z0-9_-]{32}/g, 'dh_HANDLE');

test('Mac admin: invites, devices, activity and settings, each behind the users-access authority proof', async () => {
  hostViewAllowed = true; hostViewCalls = 0;
  const invites = await mac('/identity/users-access/invites'); assert.equal(invites.status, 200);
  assert.deepEqual((data(invites).invites as {id: string}[]).map(i => i.id).sort(), ['ann-inv'], 'rb3-r5 (Ruling 16): the removed store-level envelope invitation is not listed');
  assert.doesNotMatch(masked(JSON.stringify(invites.body)), /SECRET-HASH|CODE-HASH/);
  const devices = await mac('/identity/users-access/devices'); assert.equal(devices.status, 200); assert.equal('owner' in data(devices), false, 'rb3-r5 (Ruling 16): no second-Owner device block'); assert.ok(Array.isArray(data(devices).people));
  const activity = await mac('/identity/users-access/activity', {search: '?cursor=0'}); assert.equal(activity.status, 200); assert.equal((data(activity).entries as unknown[]).length, 2);
  assert.equal((await mac('/identity/users-access/settings')).status, 200);
  assert.equal(hostViewCalls, 4, 'every Mac read re-proves Local Admin authority');
});

test('Mac-only: content origin, personal context, remote audience, missing binding, failed proof, and stray queries are refused', async () => {
  hostViewAllowed = true;
  for (const r of [
    await mac('/identity/users-access/devices', {origin: CONTENT}),
    await mac('/identity/users-access/devices', {t: ticket('personal')}),
    await mac('/identity/users-access/devices', {t: ticket('personal', 'mac-admin', 'host-local')}),
    await mac('/identity/users-access/devices', {t: ticket('admin', 'mac-admin', 'private')}),
    await mac('/identity/users-access/devices', {b: undefined}),
    await mac('/identity/users-access/invites', {search: '?all=1'}),
  ]) { assert.equal(r.status, 403); assert.equal((r.body as {code: string}).code, 'ZEROOS-IDENTITY-003'); }
  hostViewAllowed = false;
  for (const p of ['/identity/users-access/invites', '/identity/users-access/devices', '/identity/users-access/activity', '/identity/users-access/settings'])
    assert.equal((await mac(p)).status, 403, `${p} refused without the users-access proof`);
  hostViewAllowed = true;
  assert.equal((await mac('/identity/users-access/activity', {search: '?cursor=-1'})).status, 400);
  assert.equal((await mac('/identity/users-access/invites', {method: 'POST'})).status, 404);
});

test('Mac settings: Mac-admin-only keys are refused here too (their own routes stay separate)', async () => {
  const d = deps();
  const r = await mac('/identity/users-access/settings', {method: 'POST', body: {expectedRevision: 0, changes: {purge: true}}}, d);
  assert.equal(r.status, 403); assert.equal((r.body as {code: string}).code, 'ZEROOS-SETTINGS-403');
  assert.equal((await mac('/identity/users-access/settings', {method: 'POST', body: {expectedRevision: 0, changes: {autosave: false}}}, d)).status, 200);
});

test('Phone: a Super sees registered people only (no owner devices or owner invites), telemetry and settings', async () => {
  const inv = await phone('/users/invites', 'user-a', ['user-a']); assert.equal(inv.status, 200);
  assert.deepEqual((data(inv).invites as {id: string}[]).map(i => i.id), ['ann-inv']);
  const dev = await phone('/users/devices', 'user-a', ['user-a']); assert.equal('owner' in data(dev), false); assert.equal((data(dev).people as unknown[]).length, 2);
  const act = await phone('/users/activity?cursor=0', 'user-a', ['user-a']); assert.deepEqual((data(act).entries as {id: string}[]).map(e => e.id), ['a1']);
  assert.equal((await phone('/status/telemetry', 'user-a', ['user-a'])).status, 200);
  assert.equal((await phone('/settings/ordinary', 'user-a', ['user-a'], 'POST', {expectedRevision: 0, changes: {autosave: true}})).status, 200);
});

test('Phone: a person who is not a Super sees only their own devices; everything else is refused', async () => {
  const dev = await phone('/users/devices', 'user-b', []); assert.equal(dev.status, 200);
  const v = data(dev) as {devices: {credentialId?: string; id?: string; handle?: string}[]}; assert.equal(v.devices.length, 1); assert.match(v.devices[0].handle ?? '', /^dh_/);
  assert.doesNotMatch(masked(JSON.stringify(dev.body)), /bob-phone|credentialId|signedInAt/);
  assert.doesNotMatch(masked(JSON.stringify(dev.body)), /Ann|ann-phone|100\.101\.1\.2/);
  for (const [t, m] of [['/users/invites', 'GET'], ['/users/activity', 'GET'], ['/status/telemetry', 'GET'], ['/settings/ordinary', 'GET'], ['/settings/ordinary', 'POST']] as const) {
    const r = await phone(t, 'user-b', [], m, {expectedRevision: 0, changes: {autosave: true}});
    assert.equal(r.status, 403, `${m} ${t}`); assert.equal((r.body as {code: string}).code, 'ZEROOS-RB3-403');
  }
  assert.equal((await phone('/users/unknown', 'user-b', [])).status, 404);
  assert.equal((await phone('/users/activity?cursor=1e3', 'user-a', ['user-a'])).status, 400);
});

// Helper1 review (relayed by A 21:04): every new phone handler checks the person's own access.
const HANDLERS: {name: string; target: string; method: string; route: 'devices' | 'invites' | 'activity' | 'telemetry' | 'settings'; superOnly: boolean}[] = [
  {name: 'GET devices', target: '/users/devices', method: 'GET', route: 'devices', superOnly: false},
  {name: 'GET invites', target: '/users/invites', method: 'GET', route: 'invites', superOnly: true},
  {name: 'GET activity', target: '/users/activity', method: 'GET', route: 'activity', superOnly: true},
  {name: 'GET telemetry', target: '/status/telemetry', method: 'GET', route: 'telemetry', superOnly: true},
  {name: 'GET settings', target: '/settings/ordinary', method: 'GET', route: 'settings', superOnly: true},
  {name: 'POST settings', target: '/settings/ordinary', method: 'POST', route: 'settings', superOnly: true},
];
function withAnn(patch: Record<string, unknown>, remotePatch: Record<string, unknown> = {}) {
  const s = structuredClone(STORE) as unknown as {accounts: Record<string, unknown>[]};
  const ann = s.accounts.find(a => a.id === 'user-a')!; Object.assign(ann, patch); Object.assign(ann.remote as object, remotePatch);
  return {snapshot: () => structuredClone(s), hostUsersView: () => ({})} as unknown as IdentityRuntime;
}
const call = (h: typeof HANDLERS[number], rt: IdentityRuntime, superFor: string[], d = deps(superFor)) =>
  personalRb3(rt, ticket('personal', 'user-a'), {method: h.method, target: h.target, readBody: async () => ({version: 1, baseRevision: 0, changes: {autosave: true}})}, d);
const refusedWith = (r: {status: number; body: unknown}, message: RegExp) => { assert.equal(r.status, 403); assert.equal((r.body as {ok: boolean}).ok, false); assert.match((r.body as {error: {message: string}}).error.message, message); };

for (const h of HANDLERS) {
  test(`gate ${h.name}: blocked, unapproved, feature-off and non-Super get 403; an allowed person gets 200`, async () => {
    const allowedFor = h.superOnly ? ['user-a'] : [];
    const d0 = deps(allowedFor);
    const ok200 = await call(h, withAnn({}), allowedFor, d0); assert.equal(ok200.status, 200, JSON.stringify(ok200.body));
    // blocked: lifecycle, and the remote envelope
    refusedWith(await call(h, withAnn({lifecycle: 'blocked'}), allowedFor), /Personal request unavailable/);
    refusedWith(await call(h, withAnn({}, {blocked: true}), allowedFor), /Personal request unavailable/);
    // unapproved: pending confirmation, and a held account
    refusedWith(await call(h, withAnn({lifecycle: 'pending-confirmation'}), allowedFor), /Personal request unavailable/);
    refusedWith(await call(h, withAnn({hold: {kind: 'recovery', reason: 'r', since: 's'}}), allowedFor), /Personal request unavailable/);
    // feature-off: the matrix gives these routes no S switch, so the branch is exercised with a policy override (chat)
    const dOff = {...deps(allowedFor), policy: {[h.route]: {super: h.superOnly, feature: 'chat' as const}}};
    refusedWith(await call(h, withAnn({features: {chat: false, projects: true}}), allowedFor, dOff), /Personal request unavailable/);
    assert.equal((await call(h, withAnn({features: {chat: true}}), allowedFor, {...deps(allowedFor), policy: dOff.policy})).status, 200);
    // non-Super where Super is required: no proof, or Helper1's row flag super:false despite a proof
    if (h.superOnly) {
      refusedWith(await call(h, withAnn({}), []), /Only a Super/);
      refusedWith(await call(h, withAnn({super: false}), ['user-a']), /Only a Super/);
      assert.equal((await call(h, withAnn({super: true}), ['user-a'])).status, 200);
    } else {
      assert.equal((await call(h, withAnn({}), [])).status, 200);
    }
    if (h.method === 'POST') assert.equal(d0.writes.length, 1, 'only the allowed call reached the settings store');
  });
}
test('gate: an unknown account and a session whose phone credential is no longer active get 403', async () => {
  const h = HANDLERS[0];
  refusedWith(await personalRb3(withAnn({}), ticket('personal', 'user-z'), {method: 'GET', target: h.target, readBody: async () => undefined}, deps()), /Personal request unavailable/);
  const t = {...ticket('personal', 'user-a')}; (t as {session: unknown}).session = {...t.session, remoteCredential: {id: 'ann-phone'}};
  assert.equal((await personalRb3(withAnn({}), t as IdentityTicket, {method: 'GET', target: h.target, readBody: async () => undefined}, deps())).status, 200);
  const rt = withAnn({}, {credentials: [{...cred('ann-phone'), state: 'revoked'}]});
  refusedWith(await personalRb3(rt, t as IdentityTicket, {method: 'GET', target: h.target, readBody: async () => undefined}, deps()), /Personal request unavailable/);
});

test('review L-3: an invalid personal ticket gets 401 on every phone route, before any data is read', async () => {
  let reads = 0;
  const rt = {snapshot: () => { reads++; return structuredClone(STORE); }, hostUsersView: () => ({})} as unknown as IdentityRuntime;
  const bad = {...ticket('personal', 'user-a'), valid: () => false} as unknown as IdentityTicket;
  for (const h of HANDLERS) {
    const r = await personalRb3(rt, bad, {method: h.method, target: h.target, readBody: async () => ({})}, deps(['user-a']));
    assert.equal(r.status, 401, h.name); assert.equal((r.body as {code: string}).code, 'ZEROOS-IDENTITY-001');
  }
  assert.equal(reads, 0);
});

test('review L-5: the settings route returns 503 ZEROOS-SETTINGS-UNREADABLE for a damaged file, not 400 Invalid JSON', async () => {
  const {createOrdinarySettings} = await import('../ordinarySettings.js');
  const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h2-settings-route-'));
  try {
    await fs.mkdir(path.join(dir, 'settings')); await fs.writeFile(path.join(dir, 'settings', 'ordinary.json'), '{oops');
    const d = {...deps(), settings: createOrdinarySettings(async () => dir)};
    const r = await mac('/identity/users-access/settings', {}, d);
    assert.equal(r.status, 503); assert.deepEqual(r.body, {ok: false, code: 'ZEROOS-SETTINGS-UNREADABLE', error: {message: 'Settings could not be read on this computer.'}});
  } finally { await fs.rm(dir, {recursive: true, force: true}); }
});

/** Review M-1: closed-key assertion over every phone view that shows devices or invites. */
const PHONE_KEYS: Record<string, readonly string[]> = {
  superDevices: ['version', 'serverNow', 'onlineWindowSeconds', 'people', 'pending'],
  ownDevices: ['version', 'serverNow', 'onlineWindowSeconds', 'lastSeenAt', 'devices'],
  person: ['id', 'lastSeenAt', 'devices'],
  device: ['handle', 'name', 'kind', 'client', 'online', 'lastSeenAt'],
  pending: ['targetId', 'handle', 'device'],
  summary: ['name', 'kind', 'client'],
  invites: ['version', 'serverNow', 'openWindowSeconds', 'reviewWindowSeconds', 'limit', 'count', 'truncated', 'invites'],
  invite: ['id', 'kind', 'targetId', 'name', 'phase', 'state', 'createdAt', 'openBy', 'reviewBy', 'expiresAt', 'expiresAtIso', 'secondsLeft', 'handle'],
};
const keys = (o: unknown) => Object.keys(o as object).sort();
const same = (o: unknown, k: keyof typeof PHONE_KEYS, where: string) => assert.deepEqual(keys(o), [...PHONE_KEYS[k]].sort(), where);
function m1Store() {
  const s = structuredClone(STORE) as unknown as {accounts: {id: string; remote?: {credentials: unknown[]; invitations: unknown[]}}[]};
  const a = s.accounts.find(x => x.id === 'user-a')!;
  a.remote!.credentials.push({...cred('ann-pending-cred'), state: 'pending', invitationId: 'ann-review', expiresAt: NOW + 600_000, epoch: 1, generation: 2});
  a.remote!.invitations.push({...inv('ann-review'), state: 'spent', claimedAt: NOW - 1000, expiresAt: NOW + 60_000, browserDigest: 'bd'});
  return s as unknown as IdentityStore;
}
test('review M-1: phone views carry only closed keys; no credential id, no signedInAt; handles are opaque and resolve for the same session', async () => {
  const {createDeviceHandles} = await import('../deviceHandle.js');
  const handles = createDeviceHandles(Buffer.alloc(32, 9));
  const d = {...deps(['user-a']), handles};
  d.registry.observeEnrollment({account: 'user-a', credentialId: 'ann-pending-cred', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel) Chrome/130 Mobile'});
  const s = m1Store(), rt = {snapshot: () => structuredClone(s), hostUsersView: () => ({})} as unknown as IdentityRuntime;
  const call = (target: string, who: string) => personalRb3(rt, ticket('personal', who), {method: 'GET', target, readBody: async () => ({})}, d);
  const sup = (await call('/users/devices', 'user-a')).body as {data: Record<string, unknown>};
  same(sup.data, 'superDevices', 'super devices');
  for (const p of sup.data.people as {devices: unknown[]}[]) { same(p, 'person', 'person'); for (const x of p.devices) same(x, 'device', 'device'); }
  const pend = sup.data.pending as {device: unknown; handle: string}[]; assert.equal(pend.length, 1); same(pend[0], 'pending', 'pending'); same(pend[0].device, 'summary', 'pending device');
  const own = (await call('/users/devices', 'user-b')).body as {data: Record<string, unknown>};
  same(own.data, 'ownDevices', 'own devices'); for (const x of own.data.devices as unknown[]) same(x, 'device', 'own device');
  const iv = (await call('/users/invites', 'user-a')).body as {data: {invites: Record<string, unknown>[]}};
  same(iv.data, 'invites', 'invites'); assert.equal(iv.data.invites.length, 2); for (const x of iv.data.invites) same(x, 'invite', 'invite');
  const review = iv.data.invites.find(x => x.phase === 'review')!;
  assert.equal(review.handle, pend[0].handle, 'the invite in review and the pending device share one handle');
  assert.deepEqual(handles.resolve(s, 'sess-user-a', review.handle, {caller: 'user-a', superLive: true}), {account: 'user-a', credentialId: 'ann-pending-cred'});
  assert.equal(handles.resolve(s, 'sess-user-b', review.handle, {caller: 'user-b', superLive: true}), null);
  const all = JSON.stringify([sup, own, iv]);
  assert.doesNotMatch(masked(all), /ann-phone|bob-phone|ann-pending-cred|owner-cred|credentialId|signedInAt/);
  const mac0 = JSON.stringify((await macRb3(rt, ticket('admin'), binding, {method: 'GET', pathname: '/identity/users-access/devices', search: '', contentOrigin: CONTENT, readBody: async () => ({})}, d)).body);
  assert.match(mac0, /ann-phone/); assert.match(mac0, /signedInAt/); assert.match(mac0, /ann-pending-cred/);
});


test('review N-2: resolvePhoneDeviceHandle re-checks the caller live; a former Super loses other people\'s handles; never the owner', async () => {
  const {createDeviceHandles} = await import('../deviceHandle.js');
  const handles = createDeviceHandles(Buffer.alloc(32, 7));
  const hA = handles.handle('sess-user-a', 'user-a', 'ann-phone'), hB = handles.handle('sess-user-a', 'user-b', 'bob-phone'), hO = handles.handle('sess-user-a', 'owner-personal', 'owner-cred');
  let supers = ['user-a'];
  const d = {...deps(), handles, isSuper: (t: IdentityTicket) => supers.includes(t.session.account)};
  const res = (h: unknown, rt: IdentityRuntime = withAnn({}), t: IdentityTicket = ticket('personal', 'user-a')) => resolvePhoneDeviceHandle(rt, t, h, d);
  assert.deepEqual(res(hB), {account: 'user-b', credentialId: 'bob-phone'}, 'a Super reaches a registered person');
  assert.deepEqual(res(hA), {account: 'user-a', credentialId: 'ann-phone'});
  assert.equal(res(hO), null, 'the owner\'s phone never resolves from a phone');
  // the same session, after the Super switch is turned off (proof withdrawn, or Helper1's row flag false)
  supers = [];
  assert.equal(res(hB), null, 'former Super: other people\'s handles stop working');
  assert.deepEqual(res(hA), {account: 'user-a', credentialId: 'ann-phone'}, 'own device still resolves');
  supers = ['user-a'];
  assert.equal(res(hB, withAnn({super: false})), null, 'row flag super:false wins over a proof');
  // the caller's own access is re-checked: blocked, held, not active, envelope-blocked, unknown, invalid or non-personal ticket
  for (const rt of [withAnn({lifecycle: 'blocked'}), withAnn({hold: {kind: 'recovery', reason: 'r', since: 's'}}), withAnn({lifecycle: 'pending-confirmation'}), withAnn({}, {blocked: true})])
    for (const h of [hA, hB]) assert.equal(res(h, rt), null);
  assert.equal(res(hB, withAnn({}), ticket('personal', 'user-z')), null);
  assert.equal(res(hB, withAnn({}), {...ticket('personal', 'user-a'), valid: () => false} as unknown as IdentityTicket), null);
  assert.equal(res(hB, withAnn({}), ticket('admin', 'user-a', 'private')), null);
  assert.equal(res(hB, {snapshot: () => null, hostUsersView: () => ({})} as unknown as IdentityRuntime), null);
  // handles minted in another session never resolve here
  assert.equal(res(handles.handle('sess-user-b', 'user-b', 'bob-phone')), null);
  // and the other way round: Bob (not a Super) resolves his own handle from his own session, never Ann's view of it
  const bob = ticket('personal', 'user-b');
  assert.deepEqual(res(handles.handle('sess-user-b', 'user-b', 'bob-phone'), withAnn({}), bob), {account: 'user-b', credentialId: 'bob-phone'});
  assert.equal(res(hB, withAnn({}), bob), null, 'a handle from another session is refused');
});

test('review N-1: a proof-holding person whose row says super:false gets only their own devices on /users/devices', async () => {
  const r = await personalRb3(withAnn({super: false}), ticket('personal', 'user-a'), {method: 'GET', target: '/users/devices', readBody: async () => undefined}, deps(['user-a']));
  assert.equal(r.status, 200); const v = data(r);
  assert.deepEqual(Object.keys(v).sort(), ['devices', 'lastSeenAt', 'onlineWindowSeconds', 'serverNow', 'version'], 'the own-devices view, not the Super view');
  assert.equal((v.devices as unknown[]).length, 1);
  assert.doesNotMatch(masked(JSON.stringify(r.body)), /user-b|Bob|bob-phone|"people"|"pending"/);
  const s = await personalRb3(withAnn({super: true}), ticket('personal', 'user-a'), {method: 'GET', target: '/users/devices', readBody: async () => undefined}, deps(['user-a']));
  assert.equal((data(s).people as unknown[]).length, 2, 'control: super:true with the proof gets the Super view');
});

test('review N-3a: the device routes hand the registry the live identity store, so writes are pruned against it', async () => {
  const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h2-attach-')), f = path.join(dir, 'last-seen.json');
  try {
    for (const via of ['mac', 'phone'] as const) {
      const registry = new DeviceRegistry(4096, {file: async () => f});
      registry.observe({account: 'user-a', credentialId: 'ann-phone', userAgent: 'x', at: NOW});
      registry.observe({account: 'user-a', credentialId: 'gone-phone', userAgent: 'x', at: NOW});
      await registry.flush(); await assert.rejects(fs.stat(f), 'no store yet: nothing written');
      const d = {...deps(['user-a']), registry};
      if (via === 'mac') await mac('/identity/users-access/devices', {}, d); else await phone('/users/devices', 'user-a', ['user-a'], 'GET', undefined, d);
      await registry.flush();
      assert.deepEqual((JSON.parse(await fs.readFile(f, 'utf8')) as {devices: {credentialId: string}[]}).devices.map(x => x.credentialId), ['ann-phone'], via);
      await fs.rm(f);
    }
  } finally { await fs.rm(dir, {recursive: true, force: true}); }
});

test('A decision 4 (22:06) + A 22:17: no address in any phone response, for a Super or for self, nor in the Mac view', async () => {
  const d = deps(['user-a']);
  // even if a caller still passed an address (the old hunk did), nothing is kept or shown
  for (const [account, credentialId, a] of [['user-a', 'ann-phone', '100.101.1.2'], ['user-b', 'bob-phone', '100.101.1.3']])
    d.registry.observe({account, credentialId, userAgent: 'x', at: NOW - 500, signedIn: true, ...{clientAddress: a}} as never);
  const NO_ADDR = /tailnetAddress|clientAddress|100\.101\.|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|fd7a:/i;
  for (const who of ['user-a', 'user-b']) for (const t of [...Object.values(PERSONAL_RB3_TARGETS), '/users/activity?cursor=0']) {
    for (const method of ['GET', 'POST']) {
      const r = await phone(t, who, ['user-a'], method, {expectedRevision: 0, changes: {autosave: true}}, d);
      assert.doesNotMatch(masked(JSON.stringify(r.body)), NO_ADDR, `${who} ${method} ${t} (${r.status})`);
    }
  }
  const own = data(await phone('/users/devices', 'user-b', [], 'GET', undefined, d)) as {devices: unknown[]};
  assert.equal(own.devices.length, 1, 'self view still lists the device');
  const mac0 = JSON.stringify((await mac('/identity/users-access/devices', {}, d)).body);
  assert.match(mac0, /ann-phone/); assert.doesNotMatch(mac0, NO_ADDR, 'the Mac view carries no address either');
});

test('review D3-6 (delta 5): a phone route serves only a private-personal (remote listener) ticket; any other audience gets 401 and no handle', async () => {
  const {createDeviceHandles} = await import('../deviceHandle.js');
  const handles = createDeviceHandles(Buffer.alloc(32, 9));
  let reads = 0;
  const rt = {snapshot: () => { reads++; return structuredClone(STORE); }, hostUsersView: () => ({})} as unknown as IdentityRuntime;
  // A personal-context session on this Mac's host-local listener (a desktop browser) has no remote credential, so the
  // per-person gate alone would let it through; only the audience tells it apart from a phone session.
  for (const audience of ['host-local', 'private', '', undefined, 'PRIVATE-PERSONAL']) {
    const t = ticket('personal', 'user-a'); (t.session as {audience?: unknown}).audience = audience; // set directly: undefined must not fall back to the default
    for (const h of HANDLERS) {
      const r = await personalRb3(rt, t, {method: h.method, target: h.target, readBody: async () => ({})}, {...deps(['user-a']), handles});
      assert.equal(r.status, 401, `${h.name} audience ${String(audience)}`); assert.equal((r.body as {code: string}).code, 'ZEROOS-IDENTITY-001');
    }
    const own = handles.handle('sess-user-a', 'user-a', 'ann-phone');
    assert.equal(resolvePhoneDeviceHandle(rt, t, own, {...deps(['user-a']), handles}), null, `resolve, audience ${String(audience)}`);
  }
  assert.equal(reads, 0, 'refused before any data is read');
  const good = ticket('personal', 'user-a');
  assert.equal((await personalRb3(runtime, good, {method: 'GET', target: PERSONAL_RB3_TARGETS.devices, readBody: async () => ({})}, {...deps(), handles})).status, 200, 'the phone audience is still served');
  assert.deepEqual(resolvePhoneDeviceHandle(runtime, good, handles.handle('sess-user-a', 'user-a', 'ann-phone'), {...deps(), handles}), {account: 'user-a', credentialId: 'ann-phone'});
});

test('review delta 5 L-1, L-2, I-5 (delta 6): an admin ticket with the phone audience, superstring or padded audiences, and a ticket without a session all get 401 before any read', async () => {
  const {createDeviceHandles} = await import('../deviceHandle.js');
  const handles = createDeviceHandles(Buffer.alloc(32, 9));
  let reads = 0;
  const rt = {snapshot: () => { reads++; return structuredClone(STORE); }, hostUsersView: () => ({})} as unknown as IdentityRuntime;
  const adminPhone = ticket('admin', 'user-a', 'private-personal'); // L-1: the audience alone is not enough
  const audiences = ['private-personal-x', 'xprivate-personal', ' private-personal', 'private-personal ', 'private-personal\n', 'private-personal\0']; // L-2
  const tickets: [string, IdentityTicket][] = [['admin context, phone audience', adminPhone],
    ...audiences.map(a => { const t = ticket('personal', 'user-a'); (t.session as {audience?: unknown}).audience = a; return [JSON.stringify(a), t] as [string, IdentityTicket]; }),
    ['no session (I-5)', {id: 1, valid: () => true, release() {}} as unknown as IdentityTicket], ['null session (I-5)', {id: 1, session: null, valid: () => true, release() {}} as unknown as IdentityTicket]];
  for (const [why, t] of tickets) {
    for (const h of HANDLERS) {
      const r = await personalRb3(rt, t, {method: h.method, target: h.target, readBody: async () => ({})}, {...deps(['user-a']), handles});
      assert.equal(r.status, 401, `${h.name}: ${why}`); assert.equal((r.body as {code: string}).code, 'ZEROOS-IDENTITY-001');
    }
    assert.equal(resolvePhoneDeviceHandle(rt, t, handles.handle('sess-user-a', 'user-a', 'ann-phone'), {...deps(['user-a']), handles}), null, `resolve: ${why}`);
  }
  assert.equal(reads, 0, 'refused before any data is read');
});

test('review delta 6 I-5 (delta 7): the Mac-only routes refuse a ticket without a session with 403, never a TypeError', async () => {
  for (const t of [{id: 1, valid: () => true, release() {}}, {id: 1, session: null, valid: () => true, release() {}}] as unknown as IdentityTicket[]) {
    const r = await mac('/identity/users-access/devices', {t});
    assert.equal(r.status, 403); assert.equal((r.body as {code: string}).code, 'ZEROOS-IDENTITY-003');
  }
});

test('Mac settings retain the original Admin authority through body read and queued write', async t => {
 const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
 const {createOrdinarySettings} = await import('../ordinarySettings.js');
 const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rb3-admin-settings-'));
 t.after(() => fs.rm(dir, {recursive:true,force:true}));
 const settings = createOrdinarySettings(async () => dir), d = {...deps(), settings};
 let authorized = true;
 const admin = {hostUsersView(){ if (!authorized) throw Error('Admin no longer active'); }} as unknown as IdentityRuntime;
 const change = {expectedRevision:0, changes:{autosave:false}};
 const request = () => macRb3(admin, ticket('admin'), binding, {method:'POST',pathname:'/identity/users-access/settings',search:'',contentOrigin:CONTENT,readBody:async()=>{authorized=false;return change;}}, d);
 assert.equal((await request()).status, 403);
 assert.equal((await settings.read()).revision, 0);
 authorized = true;
 const live = await mac('/identity/users-access/settings', {method:'POST',body:change}, d);
 assert.equal(live.status, 200);
 assert.equal((await settings.read()).settings.autosave, false);
});
