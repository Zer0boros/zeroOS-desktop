import assert from 'node:assert/strict';
import test from 'node:test';
import type {IdentityStore} from './identity.js';
import {createDeviceHandles, DEVICE_HANDLE} from './deviceHandle.js';

const store = (userCreds: string[]) => ({accounts: [{id: 'studio', template: 'Mac admin'},
  {id: 'user-a', template: 'User', lifecycle: 'active', remote: {credentials: userCreds.map(id => ({id, state: 'active'}))}}]}) as unknown as IdentityStore;

test('review M-1: a device handle is opaque, per viewing session and per process key, and never contains the credential id', () => {
  const k = createDeviceHandles(Buffer.alloc(32, 1)), other = createDeviceHandles(Buffer.alloc(32, 2));
  const a = k.handle('sess-1', 'user-a', 'CRED-ann-phone-0001');
  assert.match(a, DEVICE_HANDLE); assert.equal(a.includes('CRED') || a.includes('ann'), false);
  assert.equal(k.handle('sess-1', 'user-a', 'CRED-ann-phone-0001'), a, 'stable within one session');
  assert.notEqual(k.handle('sess-2', 'user-a', 'CRED-ann-phone-0001'), a, 'differs per viewing session');
  assert.notEqual(other.handle('sess-1', 'user-a', 'CRED-ann-phone-0001'), a, 'differs per process key (restart)');
  assert.notEqual(k.handle('sess-1', 'user-b', 'CRED-ann-phone-0001'), a, 'bound to the account');
  assert.throws(() => createDeviceHandles(Buffer.alloc(16)), /too short/);
  assert.notEqual(createDeviceHandles().handle('s', 'a', 'c'), createDeviceHandles().handle('s', 'a', 'c'), 'default key is random per instance');
});

const SUPER = {caller: 'user-a', superLive: true}, SELF = {caller: 'user-a', superLive: false};
const store2 = () => ({accounts: [{id: 'studio', template: 'Mac admin'}, {id: 'owner-personal', template: 'Mac admin'},
  {id: 'user-a', template: 'User', lifecycle: 'active', remote: {credentials: [{id: 'a1', state: 'active'}]}}, {id: 'user-b', template: 'User', lifecycle: 'active', remote: {credentials: [{id: 'b1', state: 'active'}]}}],
  remote: {credentials: [{id: 'owner-c', state: 'active'}]}}) as unknown as IdentityStore;

test('review M-1: resolve maps a handle back for the same session only (revoke-device input)', () => {
  const k = createDeviceHandles(Buffer.alloc(32, 1)), s = store(['c1', 'c2']);
  assert.deepEqual(k.resolve(s, 'sess-1', k.handle('sess-1', 'user-a', 'c2'), SUPER), {account: 'user-a', credentialId: 'c2'});
  assert.equal(k.resolve(s, 'sess-2', k.handle('sess-1', 'user-a', 'c2'), SUPER), null, 'another session cannot reuse a handle');
  assert.equal(k.resolve(store(['c1']), 'sess-1', k.handle('sess-1', 'user-a', 'c2'), SUPER), null, 'a device no longer in the store does not resolve');
  for (const bad of ['c2', '', 'dh_short', 'dh_' + 'A'.repeat(33), 42, null, undefined]) assert.equal(k.resolve(s, 'sess-1', bad, SUPER), null, String(bad));
  assert.equal(createDeviceHandles(Buffer.alloc(32, 2)).resolve(s, 'sess-1', k.handle('sess-1', 'user-a', 'c2'), SUPER), null, 'old handles stop resolving after a restart');
});

test('review N-2: resolve is scoped to the caller: a Super reaches registered people, anyone else only themselves, the owner never', () => {
  const k = createDeviceHandles(Buffer.alloc(32, 1)), s = store2(), h = (acct: string, c: string) => k.handle('sess-1', acct, c);
  // Super: any User, including their own devices
  assert.deepEqual(k.resolve(s, 'sess-1', h('user-b', 'b1'), SUPER), {account: 'user-b', credentialId: 'b1'});
  assert.deepEqual(k.resolve(s, 'sess-1', h('user-a', 'a1'), SUPER), {account: 'user-a', credentialId: 'a1'});
  // not a Super: own account only
  assert.deepEqual(k.resolve(s, 'sess-1', h('user-a', 'a1'), SELF), {account: 'user-a', credentialId: 'a1'});
  assert.equal(k.resolve(s, 'sess-1', h('user-b', 'b1'), SELF), null, 'a non-Super cannot reach another person');
  // the owner's devices never resolve, for a Super, for the owner's own phone, or as a forged User row
  for (const scope of [SUPER, SELF, {caller: 'owner-personal', superLive: true}, {caller: 'owner-personal', superLive: false}])
    assert.equal(k.resolve(s, 'sess-1', h('owner-personal', 'owner-c'), scope), null, JSON.stringify(scope));
  const forged = store2() as unknown as {accounts: Record<string, unknown>[]};
  forged.accounts.push({id: 'owner-personal', template: 'User', remote: {credentials: [{id: 'owner-c', state: 'active'}]}});
  assert.equal(k.resolve(forged as unknown as IdentityStore, 'sess-1', h('owner-personal', 'owner-c'), SUPER), null, 'owner-personal is never scanned');
  // fail closed on a missing or malformed scope (e.g. a caller that forgets to pass one)
  for (const bad of [undefined, null, {}, {caller: 'user-a'}, {caller: '', superLive: true}, {caller: 'user-a', superLive: 'yes'}, {superLive: true}])
    assert.equal(k.resolve(s, 'sess-1', h('user-b', 'b1'), bad as never), null, JSON.stringify(bad));
});

// ---- Review D2-5 (X, delta 2): resolve checks the credential and the person, not just the id ----
const store5 = (credState: string, extra: Record<string, unknown> = {}, remoteExtra: Record<string, unknown> = {}) => ({accounts: [{id: 'studio', template: 'Mac admin'},
  {id: 'user-a', template: 'User', lifecycle: 'active', hold: null, ...extra, remote: {credentials: [{id: 'a1', state: credState}], ...remoteExtra}},
  {id: 'user-b', template: 'User', lifecycle: 'active', hold: null, remote: {credentials: [{id: 'b1', state: 'active'}]}}],
  remote: {credentials: []}}) as unknown as IdentityStore;
test('review D2-5: a revoked passkey, a deleted person or a blocked person does not resolve; active and pending do', () => {
  const k = createDeviceHandles(Buffer.alloc(32, 1)), h = k.handle('sess-1', 'user-a', 'a1');
  const SUPER = {caller: 'user-b', superLive: true}, SELF = {caller: 'user-a', superLive: false};
  assert.deepEqual(k.resolve(store5('active'), 'sess-1', h, SUPER), {account: 'user-a', credentialId: 'a1'});
  assert.deepEqual(k.resolve(store5('pending'), 'sess-1', h, SUPER), {account: 'user-a', credentialId: 'a1'}, 'pending: still shown, still resolves');
  for (const scope of [SUPER, SELF]) {
    assert.equal(k.resolve(store5('revoked'), 'sess-1', h, scope), null, 'revoked passkey');
    assert.equal(k.resolve(store5('weird'), 'sess-1', h, scope), null, 'unknown state fails closed');
    assert.equal(k.resolve(store5('active', {lifecycle: 'blocked'}), 'sess-1', h, scope), null, 'blocked person (lifecycle)');
    assert.equal(k.resolve(store5('active', {}, {blocked: true}), 'sess-1', h, scope), null, 'blocked person (remote envelope)');
  }
  const deleted = store5('active') as unknown as {accounts: {id: string}[]};
  deleted.accounts = deleted.accounts.filter(a => a.id !== 'user-a');
  assert.equal(k.resolve(deleted as unknown as IdentityStore, 'sess-1', h, SUPER), null, 'deleted person');
  const noState = store5('active') as unknown as {accounts: {id?: string; remote?: {credentials: Record<string, unknown>[]}}[]};
  delete noState.accounts.find(a => a.id === 'user-a')!.remote!.credentials[0].state;
  assert.equal(k.resolve(noState as unknown as IdentityStore, 'sess-1', h, SUPER), null, 'a credential with no state fails closed');
  assert.deepEqual(k.resolve(store5('revoked'), 'sess-1', k.handle('sess-1', 'user-b', 'b1'), SUPER), {account: 'user-b', credentialId: 'b1'}, 'others are unaffected');
});

// ---- A call 3 (22:57, delta 4): the person's lifecycle is an allow-list (only 'active', shown as "approved") ----
test('A call 3 (delta 4): only an active ("approved") person\'s devices resolve; every other or unknown lifecycle fails closed', () => {
  const k = createDeviceHandles(Buffer.alloc(32, 1)), h = k.handle('sess-1', 'user-a', 'a1');
  const SUPER = {caller: 'user-b', superLive: true}, SELF = {caller: 'user-a', superLive: false};
  for (const scope of [SUPER, SELF]) {
    assert.deepEqual(k.resolve(store5('active', {lifecycle: 'active'}), 'sess-1', h, scope), {account: 'user-a', credentialId: 'a1'}, 'active (the people list calls it "approved") resolves');
    assert.equal(k.resolve(store5('active', {lifecycle: 'rejected'}), 'sess-1', h, scope), null, 'rejected');
    assert.equal(k.resolve(store5('active', {lifecycle: 'retired'}), 'sess-1', h, scope), null, 'retired');
    assert.equal(k.resolve(store5('active', {lifecycle: 'pending-confirmation'}), 'sess-1', h, scope), null, 'pending-confirmation');
    assert.equal(k.resolve(store5('active', {lifecycle: 'blocked'}), 'sess-1', h, scope), null, 'blocked');
    for (const odd of ['zombie', 'ACTIVE', ' active', 'approved', '', null, 1, true, {}, ['active']])
      assert.equal(k.resolve(store5('active', {lifecycle: odd}), 'sess-1', h, scope), null, `unknown lifecycle ${JSON.stringify(odd)}`);
    const none = store5('active') as unknown as {accounts: Record<string, unknown>[]}; delete none.accounts.find(a => a.id === 'user-a')!.lifecycle;
    assert.equal(k.resolve(none as unknown as IdentityStore, 'sess-1', h, scope), null, 'missing lifecycle');
  }
});
