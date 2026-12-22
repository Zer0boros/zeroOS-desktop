/** RB3 L4 (Helper2): tests that depend on helper1-hunks/*.diff (files locked by Helper1).
 *  Each test skips with its reason until the matching hunk is applied; none is faked green. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import {EventEmitter} from 'node:events';

const has = async (file: string) => (await fs.readFile(new URL(file, import.meta.url), 'utf8')).includes('RB3 L4');
const guardHunk = await has('./privateRequestGuard.ts'), routeHunk = await has('./routes/identity.ts');

test('phone guard admits the Super data and ordinary settings targets, and nothing near them',
  {skip: guardHunk ? false : 'needs helper1-hunks/privateRequestGuard.diff (privateRequestGuard.ts is locked by Helper1)'}, async () => {
  const {privateRequestGuard, PRIVATE_COOKIE, PRIVATE_HOST, PRIVATE_ORIGIN} = await import('./privateRequestGuard.js');
  const h = (m: string) => ['Host', PRIVATE_HOST, 'Origin', PRIVATE_ORIGIN, 'Cookie', `${PRIVATE_COOKIE}=${'a'.repeat(43)}`, ...(m === 'GET' ? [] : ['Content-Type', 'application/json', 'x-zeroos-personal', '1', 'Content-Length', '2'])];
  for (const t of ['/users/invites', '/users/devices', '/users/activity', '/users/activity?cursor=50', '/status/telemetry', '/settings/ordinary'])
    assert.equal(privateRequestGuard({method: 'GET', url: t, rawHeaders: h('GET')}).kind, 'protected', t);
  assert.equal(privateRequestGuard({method: 'POST', url: '/settings/ordinary', rawHeaders: h('POST')}).kind, 'protected');
  for (const [m, t] of [['GET', '/users/activity?cursor=-1'], ['GET', '/users/invites?all=1'], ['POST', '/users/invites'], ['POST', '/status/telemetry'], ['GET', '/settings/data-root'], ['GET', '/knowledge/status']])
    assert.throws(() => privateRequestGuard({method: m, url: t, rawHeaders: h(m)}), Error, `${m} ${t}`);
});

test('this Mac: /identity/users-access/* data routes are served through macRb3 behind the Local Admin ticket',
  {skip: routeHunk ? false : 'needs helper1-hunks/routes-identity.diff (auto-review treated routes/identity.ts as part of the identity lock)'}, async () => {
  const {createIdentityRouteHandler} = await import('./routes/identity.js');
  let views = 0;
  const ticket = (context: string) => ({id: 1, session: {account: 'studio', context, audience: 'host-local'}, valid: () => true, release() {}});
  const runtime = {unavailableReason: () => null, admit: (_t: unknown, kind: string) => kind === 'admin' ? ticket('admin') : null, hostUsersView: () => { views++; return {}; },
    snapshot: () => ({epoch: 1, authRun: {generation: 1}, accounts: [], remote: null, activity: []})} as never;
  const call = async (pathname: string, origin?: string) => {
    const req = Object.assign(new EventEmitter(), {method: 'GET', headers: {cookie: '', ...(origin ? {origin} : {})}, aborted: false});
    const res = Object.assign(new EventEmitter(), {writableFinished: false, destroyed: false});
    let status = 0, body: unknown;
    await createIdentityRouteHandler(runtime, {} as never)({req: req as never, res: res as never, url: new URL(pathname, 'http://127.0.0.1:3000'), readJson: async () => ({}), sendJson: (_r, s, b) => { status = s; body = b; }});
    return {status, body};
  };
  const ok = await call('/identity/users-access/invites'); assert.equal(ok.status, 200); assert.equal(views, 1);
  const {CONTENT_UI_ORIGIN} = await import('./requestGuard.js');
  const refused = await call('/identity/users-access/devices', CONTENT_UI_ORIGIN); assert.equal(refused.status, 403); assert.equal(views, 1, 'content origin refused before the authority proof');
  assert.equal((await call('/identity/users-access/nope')).status, 404);
});

const identityHunk = await has('./identity.ts'), listenerHunk = await has('./privateListener.ts');
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

test('identity: the 33rd open-or-in-review invite across the host is refused',
  {skip: identityHunk ? false : 'needs helper1-hunks/identity.diff (server/identity.ts is locked by Helper1)'}, async t => {
  const {registeredAdmissionFixture} = await import('./registeredAdmission.fixture.js');
  const {listOpenInvites} = await import('./openInvites.js');
  // rb3-r5 (Ruling 16, Owner Rule 6): the second inviter is a registered person made an active Super with canInvite, granted
  // through the Mac admin with the actual HostEntry native confirmation (approve-fresh), the same way rb3CanInvite.test.ts does it.
  const {HostEntry} = await import('./hostEntry.js');
  const {PassThrough} = await import('node:stream');
  const {randomBytes} = await import('node:crypto');
  const tick = () => new Promise(r => setImmediate(r));
  const bound = {storeId: '', epoch: 0}, host = new HostEntry({storeId: () => bound.storeId, now: () => Date.now(), epoch: () => bound.epoch, onLoss: () => {}}), pipe = new PassThrough(); host.attach(pipe);
  const key = randomBytes(32).toString('base64url'); pipe.write(JSON.stringify({v: 1, key}) + '\n'); const headers = {'x-zeroos-host-key': key}; t.after(() => host.close());
  const confirmEffect = async (q: Parameters<NonNullable<InstanceType<typeof HostEntry>['confirmEffect']>>[0]) => {
    bound.storeId = q.storeId; bound.epoch = q.epoch; const p = host.confirmEffect(q); await tick();
    const prompt = host.poll(headers) as {id: string; digest: string} | undefined;
    if (prompt) host.respond(headers, {id: prompt.id, digest: prompt.digest, decision: 'approve-fresh'});
    return p;
  };
  const f = await registeredAdmissionFixture(t, undefined, {nativeConfirmation: {confirm: async () => ({valid: () => true}), confirmEffect}} as never, ['Synthetic A', 'Synthetic B', 'Synthetic Super']);
  const [a, b, s] = f.accounts;
  const row = (id: string) => f.identity.hostUsersView(f.admin, f.binding).people.find(p => p.id === id)!;
  const mac = (action: string, id: string, extra: Record<string, unknown>) => { const r = row(id); return f.identity.hostManage(f.admin, {action, targetId: id, accountRevision: r.accountRevision, remoteRevision: r.remoteRevision, rolesRevision: r.rolesRevision, ...extra}, f.binding); };
  const superClient = f.client(s.id); await superClient.enroll(); await superClient.login();
  await mac('set-super', s.id, {super: true}); await mac('set-invite', s.id, {canInvite: true}); await superClient.login();
  assert.deepEqual((await superClient.request('GET', '/context')).value.data.capabilities, {super: true, invite: true}, 'the inviter is an active Super with canInvite');
  const superInvite = async (displayName: string) => { const bd = (await superClient.request('GET', '/users')).value.data; return superClient.request('POST', '/users/actions', {version: 1, action: 'invite', grantRevision: bd.grantRevision, displayName, expectedRevision: bd.revision}); };
  assert.equal((await superInvite('Synthetic C')).status, 200, 'below the cap the Super canInvite invite is served');
  for (let n = 0; n < 16; n++) { await f.identity.prepareRemoteInvitation(f.admin, undefined, a.id); if (n < 15) await f.identity.prepareRemoteInvitation(f.admin, undefined, b.id); }
  assert.equal(listOpenInvites(f.identity.snapshot()!, Date.now()).count, 32, 'each person is far below the per-person 32, the host holds 32');
  await assert.rejects(f.identity.prepareRemoteInvitation(f.admin, undefined, a.id), /Invitation limit reached\./, '33rd person invite');
  const capped = await superInvite('Synthetic D');
  // The phone surface answers a refusal opaquely; the same invite was served below the cap above.
  assert.equal(capped.status, 403, capped.text); assert.deepEqual(capped.value, {ok: false, error: {message: 'Personal request unavailable.'}}, 'the Super canInvite invite counts against the same host-wide cap');
  await assert.rejects(f.identity.prepareRemoteInvitation(f.admin, undefined, s.id), /Invitation limit reached\./, 'an invite for the Super counts against the same host-wide cap');
  assert.equal(listOpenInvites(f.identity.snapshot()!, Date.now()).count, 32, 'nothing was added by a refused invite');
});

test('phone listener: sign-in, admitted requests and sign-out update device details; enrollment records the asking device; no address is passed or kept',
  {skip: listenerHunk ? false : 'needs helper1-hunks/privateListener-r2.diff (server/privateListener.ts is locked by Helper1)'}, async t => {
  const src = await fs.readFile(new URL('./privateListener.ts', import.meta.url), 'utf8');
  assert.equal(src.match(/claimSource\(/g)?.length, 1, 'the device hunk adds no claimSource call (clientSourceListener: claim source is never authority)');
  assert.doesNotMatch(src, /clientAddress|tailnetAddress/);
  const {deviceRegistry} = await import('./deviceDetails.js');
  const keys = ['account', 'client', 'credentialId', 'kind', 'lastSeenAt', 'name', 'signedInAt'];
  // enrollment: a registered person's device is recorded while pending (name/kind only, never seen, not signed in)
  const r = await (await import('./registeredAdmission.fixture.js')).registeredAdmissionFixture(t);
  const a = r.accounts[0], client = r.client(a.id);
  const begun = await client.request('POST', '/enroll/begin', {invitation: (await r.identity.prepareRemoteInvitation(r.admin, undefined, a.id)).secret, browserKey: client.browserKey}, false, {'user-agent': IPHONE});
  assert.equal(begun.status, 200, begun.text); client.auth.userHandle = begun.value.data.userHandle;
  const done = await client.request('POST', '/enroll/finish', {id: begun.value.data.id, response: client.auth.registration(begun.value.data.challenge)}, false, {'user-agent': IPHONE});
  assert.equal(done.status, 200, done.text);
  const pending = deviceRegistry.get(a.id, done.value.data.id);
  assert.ok(pending, 'the asking device is recorded for the pending review card');
  assert.deepEqual([pending!.name, pending!.kind, pending!.lastSeenAt, pending!.signedInAt], ['iPhone', 'phone', null, null]);
  assert.deepEqual(Object.keys(pending!).sort(), keys);
  // fixture phone (a registered person): sign-in, admitted request, sign-out
  const f = await (await import('./privateListener.fixture.js')).privateListenerFixture(t);
  const before = Date.now(), cred = await f.enroll();
  const signed = deviceRegistry.get(f.principal, cred.id)!;
  assert.ok(signed && signed.signedInAt! >= before && signed.lastSeenAt! >= before, 'sign-in marks signed in and seen');
  const ctx = await f.request('GET', '/context', {}, {'user-agent': IPHONE, 'x-forwarded-for': '100.101.7.7'}, true);
  assert.equal(ctx.status, 200, ctx.text);
  const seen = deviceRegistry.get(f.principal, cred.id)!;
  assert.deepEqual([seen.name, seen.client, seen.signedInAt], ['iPhone', 'Safari', signed.signedInAt], 'an admitted request updates the device details');
  assert.deepEqual(Object.keys(seen).sort(), keys, 'no address field');
  assert.doesNotMatch(JSON.stringify(seen), /100\.101|address/i);
  const out = await f.request('POST', '/logout', {}, {}, true);
  assert.equal(out.status, 200, out.text);
  assert.equal(deviceRegistry.get(f.principal, cred.id)!.signedInAt, null, 'sign-out clears signed in');
});

test('phone listener: /users/*, /status/telemetry and /settings/ordinary dispatch to personalRb3',
  {skip: listenerHunk && guardHunk ? false : 'needs helper1-hunks/privateListener-r2.diff and privateRequestGuard.diff'}, async t => {
  const {registeredAdmissionFixture} = await import('./registeredAdmission.fixture.js');
  const f = await registeredAdmissionFixture(t);
  const a = f.accounts[0], client = f.client(a.id);
  await client.enroll(); await client.login();
  // every RB3 target reaches personalRb3 (RB3 envelope and codes), not the generic personal 404/refusal
  for (const [m, target] of [['GET', '/users/invites'], ['GET', '/users/activity'], ['GET', '/status/telemetry'], ['GET', '/settings/ordinary'], ['POST', '/settings/ordinary']] as const) {
    const res = await client.request(m, target, {}, true);
    assert.equal(res.status, 403, `${m} ${target} ${res.text}`);
    assert.deepEqual(res.value, {ok: false, code: 'ZEROOS-RB3-403', error: {message: 'Only a Super can see this.'}}, `${m} ${target}`);
  }
  const own = await client.request('GET', '/users/devices', {}, true);
  assert.equal(own.status, 200, own.text);
  assert.equal(own.value.ok, true); assert.equal(own.value.data.version, 1); assert.equal(own.value.data.onlineWindowSeconds, 120);
  assert.equal(own.value.data.devices.length, 1, 'a person sees their own device');
  assert.doesNotMatch(own.text, /address|owner-|credentialId/i);
  const unsigned = await client.request('GET', '/users/devices', {}, false);
  assert.notEqual(unsigned.status, 200, 'the RB3 targets stay behind the signed protected path');
});
