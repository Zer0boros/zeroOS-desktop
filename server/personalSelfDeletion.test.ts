/** Routine-safe: disposable roots, synthetic keys/provider, in-memory guarded HTTP; no sockets, models or owner state. */
import assert from 'node:assert/strict';
import {generateKeyPairSync, randomBytes, randomUUID, sign} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {deviceBootstrapMessage, deviceHash, deviceLP} from './deviceKeyCrypto.js';
import {mobileEnrollmentTranscript, mobilePossessionTranscript} from './p3MobileProtocol.js';
import {p3Client, p3PrivateFixture, p3Service, p3Peer} from './p3Private.fixture.js';
import {durableIdentityIO, parseIdentityStore, readIdentityCheckpoint, type IdentityRuntimeOptions} from './identity.js';
import {OrdinaryOperations} from './ordinaryOperations.js';
import {assertIdentityFormatSupported as assertHistoricalIdentityV8} from './fixtures/identityFormatV8.fixture.js';
import {PURGE_MARKER} from './accountPurge.js';
import type {InvitationProvider} from './p3InvitationProvider.js';
import type {MobileEnrollmentIntent} from '../shared/contracts/p3Mobile.js';

const canonical = (value: unknown): string => value === null || typeof value !== 'object'
  ? JSON.stringify(value)
  : '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, child]) => JSON.stringify(key) + ':' + canonical(child)).join(',') + '}';

async function fixture(t: test.TestContext, overrides: Partial<IdentityRuntimeOptions> = {}) {
  let provider: InvitationProvider | null = null, offset = 0, removed = false;
  const calls: string[] = [];
  const f = await p3PrivateFixture(t, undefined, {
    ...overrides,
    now: () => Date.now() + offset,
    invitationProvider: () => provider,
    selfDeleteNodeRemoval: true,
    removedPhoneNode: () => { assert.fail('Self-deletion must use the durable provider obligation.'); },
  });
  const configBytes = await fs.readFile(path.join(f.binding.selection.configurationDirectory, 'config.json'));
  provider = {
    binding: {
      ...p3Service, storeId: f.identity.snapshot()!.storeId, tailnetId: 'fixture-tailnet',
      configurationSha256: deviceHash(configBytes), caPin: 'sha256:' + 'a'.repeat(64),
      custodySha256: 'b'.repeat(64), providerSha256: 'c'.repeat(64),
    },
    check: () => {},
    issue: async () => { throw Error('Provider must not issue a key.'); },
    revoke: async () => { throw Error('Provider must not revoke an unowned key.'); },
    removeDevice: async (stableId, check) => { check?.(); calls.push(stableId); return removed ? 'removed' : 'failed'; },
  };
  const pair = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
  const approvalKey = pair.publicKey.export({type: 'spki', format: 'der'}).toString('base64url');
  const biometric = (message: Uint8Array) => sign('sha256', message, {key: pair.privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url');
  const id = f.accounts[0].id, invite = await f.identity.prepareDeviceInvitation(f.admin, id, f.binding);
  const enrollment = {
    kind: 'device-key-v2', invitation: invite.secret, browserKey: f.client.proofKey.spki,
    publicKey: f.client.deviceKey.spki, approvalKey: {profile: 'p256-biometry-current-set-v1', publicKey: approvalKey},
  };
  const raw = canonical(enrollment);
  const p = {v: 1 as const, serverId: p3Service.serverId, browserKey: f.client.proofKey.spki,
    at: Date.now(), nonce: randomBytes(16).toString('base64url'), body: deviceHash(raw)};
  const bootstrap = Buffer.from(JSON.stringify({...p, signature: f.client.proofKey.sign(deviceBootstrapMessage(p3Service, '/enroll/begin', p))})).toString('base64url');
  const beginEnrollment = await f.client.request('POST', '/enroll/begin', enrollment, {'x-zeroos-bootstrap': bootstrap}, raw);
  assert.equal(beginEnrollment.status, 200, beginEnrollment.text);
  const intent = beginEnrollment.value.data.intent as MobileEnrollmentIntent;
  const enrolled = await f.client.request('POST', '/enroll/finish', {
    kind: 'device-key-v2', id: intent.ceremonyId,
    signature: f.client.deviceKey.sign(mobileEnrollmentTranscript(intent)),
    approvalSignature: biometric(mobilePossessionTranscript(intent)),
  });
  assert.equal(enrolled.status, 200, enrolled.text);
  await f.approve(enrolled.value.data);
  await f.client.login(enrolled.value.data.credentialId);
  const operationId = randomUUID();
  const begin = (body: Record<string, unknown> = {operationId}) => f.client.request('POST', '/account/delete/begin', body);
  const finish = (prepared: {challengeId: string; confirmation: string}, signature?: string) =>
    f.client.request('POST', '/account/delete/finish', {
      operationId, challengeId: prepared.challengeId,
      signature: signature ?? biometric(Buffer.from(prepared.confirmation, 'base64url')),
    });
  const buildStatus = (receipt: string, nonce = randomBytes(16).toString('base64url')) => {
    const at = Date.now() + offset;
    const message = deviceLP(['zeroos-personal-delete-status-v1', p3Service.serverId, p3Service.origin,
      operationId, deviceHash(receipt), String(at), Buffer.from(nonce, 'base64url')]);
    const statusRaw = JSON.stringify({operationId, receipt, at, nonce, signature: f.client.deviceKey.sign(message)});
    return {method: 'POST', target: '/account/delete/status', raw: statusRaw, headers: {
      host: 'zeroos.home.arpa', origin: p3Service.origin, 'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(statusRaw)), 'x-zeroos-personal': '1',
    }};
  };
  return {...f, get identity() { return f.identity; }, id, operationId, begin, finish, buildStatus, calls, credentialId: enrolled.value.data.credentialId as string,
    removed: () => { removed = true; }, advance: (ms: number) => { offset += ms; },
    disableProvider: () => { provider = null; }};
}

test('verified self deletion removes only the caller, survives loss of its session and restart', async t => {
  const f = await fixture(t);
  const other = path.join(f.root, 'personal', f.accounts[1].partitionId, 'conversations', 'user.json');
  const before = await fs.readFile(other);
  assert.equal((await f.client.request('GET', '/context')).value.data.accountDeletionVersion, 1);
  assert.equal((await f.browsers[0].request('POST', '/account/delete/begin', {operationId: f.operationId})).status, 403);
  const denied = await f.begin({operationId: f.operationId, targetId: f.accounts[1].id});
  assert.equal(denied.status, 400, denied.text);
  const begun = await f.begin();
  assert.equal(begun.status, 200, begun.text);
  const p = begun.value.data;
  assert.deepEqual((await f.begin()).value.data, p);
  assert.equal((await f.invoke(f.buildStatus(p.receipt), f.connection.handle)).value.data.status, 'notAccepted');
  const foreign = f.a.issue({...p3Peer, stableId: 'foreign-fixture'});
  assert.equal((await f.invoke(f.buildStatus(p.receipt), foreign.handle)).status, 403);
  const wrong = f.client.deviceKey.sign(Buffer.from(p.confirmation, 'base64url'));
  assert.equal((await f.finish(p, wrong)).status, 409);
  assert.equal(f.identity.snapshot()!.accounts.find(a => a.id === f.id)?.lifecycle, 'active');
  assert.equal((await f.finish(p)).status, 202);
  assert.equal((await f.client.request('GET', '/context')).status, 401);
  await assert.rejects(fs.access(path.join(f.root, 'personal', f.accounts[0].partitionId)), {code: 'ENOENT'});
  assert.deepEqual(await fs.readFile(other), before);
  assert.deepEqual(f.identity.snapshot()!.accounts.map(a => a.id), ['studio', f.accounts[1].id]);
  const replay = f.buildStatus(p.receipt);
  assert.equal((await f.invoke(replay, f.connection.handle)).value.data.status, 'localDeleted');
  assert.equal((await f.invoke(replay, f.connection.handle)).status, 403);
  await f.restart();
  assert.equal((await f.invoke(f.buildStatus(p.receipt), f.connection.handle)).value.data.status, 'localDeleted');
});

test('target request still inflight and absent provider both refuse before erase intent', async t => {
  const f = await fixture(t);
  const begun = await f.begin();
  assert.equal(begun.status, 200, begun.text);
  const p = begun.value.data;
  const other = f.identity.admitDeviceRemote(f.client.cookie().split('=')[1], f.connection.handle, false)!;
  assert.ok(other);
  try { assert.equal((await f.finish(p)).status, 409); } finally { other.release(); }
  assert.equal(f.identity.snapshot()!.accounts.find(a => a.id === f.id)?.lifecycle, 'active');
  f.disableProvider();
  assert.equal((await f.finish(p)).status, 503);
  assert.equal(f.identity.snapshot()!.accounts.find(a => a.id === f.id)?.lifecycle, 'active');
});

test('deletion receipt is durable through failed network removal; polling and backup reflect outstanding work', async t => {
  const f = await fixture(t);
  const b = (await f.begin()).value.data;
  const finished = await f.finish(b);
  assert.equal(finished.status, 202, finished.text);
  assert.equal(finished.value.data.retryAfterSeconds, 5);
  await assert.rejects(f.identity.beginBackupCapture(f.root), /outstanding cleanup/);
  for (let n = 0; n < 24; n++) {
    const r = await f.invoke(f.buildStatus(b.receipt), f.connection.handle);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.value.data.status, 'localDeleted');
    assert.equal(r.value.data.retryAfterSeconds, 5);
    f.advance(5_000);
  }
  assert.equal(f.identity.selfDeleteNetworkCandidates().length, 1);
  assert.equal(await f.identity.selfDeleteNetworkCandidates()[0].revoke(), false);
  assert.equal(f.identity.selfDeleteNetworkCandidates().length, 0, 'do not immediately retry a failed node');
  assert.equal(f.calls.length, 1);
  await f.restart();
  f.removed();
  const network = f.identity.selfDeleteNetworkCandidates();
  assert.equal(network.length, 1, 'restart keeps the exact pending provider obligation');
  assert.equal(await network[0].revoke(), true);
  assert.deepEqual(f.calls, [p3Peer.stableId, p3Peer.stableId]);
  assert.equal((await f.invoke(f.buildStatus(b.receipt), f.connection.handle)).value.data.status, 'deleted');
  const fence = await f.identity.beginBackupCapture(f.root);
  fence.release();
  const record = f.identity.snapshot()!.selfDeletions![0];
  assert.equal(record.network, null);
  assert.equal(record.account, null);
  assert.ok(!JSON.stringify(record).includes(b.receipt));
  f.advance(7 * 86_400_000);
  assert.equal((await f.invoke(f.buildStatus(b.receipt), f.connection.handle)).status, 403);
  await f.identity.selfDeleteNetworkCandidates()[0].revoke();
  assert.equal(f.identity.snapshot()!.selfDeletions, undefined);
  assert.deepEqual(f.identity.snapshot()!.accounts.map(a => a.id), ['studio', f.accounts[1].id]);
});

test('a retained claim on a shared phone node does not authorize provider removal', async t => {
  const f = await fixture(t);
  const peer = f.a.issue(p3Peer);
  const other = p3Client(input => f.invoke(input, peer.handle));
  const enrolled = await f.enroll(other, f.accounts[1].id);
  await f.approve(enrolled.done, f.accounts[1].id);
  await other.login(enrolled.done.credentialId);
  const b = (await f.begin()).value.data;
  assert.equal((await f.finish(b)).status, 202);
  assert.equal((await f.invoke(f.buildStatus(b.receipt), f.connection.handle)).value.data.status, 'deleted');
  assert.equal((await other.request('GET', '/context')).status, 200);
  f.advance(120_000);
  assert.equal(f.identity.selfDeleteNetworkCandidates().length, 0);
  assert.equal(f.calls.length, 0);
});

test('expired preparations leave the account active and cannot authorize finish', async t => {
  const f = await fixture(t);
  const initial = await f.begin();
  assert.equal(initial.status, 200);
  f.advance(120_001);
  assert.equal((await f.invoke(f.buildStatus(initial.value.data.receipt), f.connection.handle)).status, 403);
  f.advance(-120_001);
  // Status advanced the Identity-wide remote clock, so the original confirmation remains expired.
  assert.equal((await f.finish(initial.value.data)).status, 409);
  assert.equal(f.identity.snapshot()!.accounts.find(a => a.id === f.id)?.lifecycle, 'active');
  assert.equal(f.identity.snapshot()!.selfDeletions, undefined);
});

test('receipt resolves after the finish response is physically lost', async t => {
  let lose: (() => void) | undefined;
  const f = await fixture(t, {
    io: {read: durableIdentityIO.read, write: async (...args) => {
      await durableIdentityIO.write(...args);
      if (JSON.parse(args[1]).selfDeletions?.length) {lose?.(); lose = undefined;}
    }},
  });
  const b = (await f.begin()).value.data;
  const statusPeer = f.a.issue();
  lose = () => f.connection.end();
  assert.equal((await f.finish(b)).status, 0);
  assert.equal((await f.invoke(f.buildStatus(b.receipt), statusPeer.handle)).value.data.status, 'localDeleted');
  assert.equal(f.identity.admitDeviceRemote(f.client.cookie().split('=')[1], statusPeer.handle, false), null);
});

test('pending retirement and interrupted shell compaction replay without losing the receipt', async t => {
  for (const frontier of ['erase', 'layout'] as const) await t.test(frontier, async t => {
    const ordinary = new OrdinaryOperations();
    ordinary.open('running');
    let fault = true;
    const f = await fixture(t, {
      ordinaryOperations: ordinary,
      io: {read: durableIdentityIO.read, write: async (...args) => {
        const value = JSON.parse(args[1]);
        if (fault && frontier === 'erase' && value.selfDeletions?.length &&
            value.accounts.some((a: {reason: string | null}) => a.reason === 'mac-admin-delete-v1:complete')) throw Error('synthetic interruption');
        await durableIdentityIO.write(...args);
      }},
      purgeFault: point => {if (fault && frontier === 'layout' && point === 'after-identity') throw Error('synthetic interruption');},
    });
    const b = (await f.begin()).value.data;
    assert.equal((await f.finish(b)).status, 202);
    if (frontier === 'erase') {
      assert.equal((await f.invoke(f.buildStatus(b.receipt), f.connection.handle)).value.data.status, 'pending');
    } else {
      await fs.access(path.join(f.root, PURGE_MARKER));
      assert.equal((await f.invoke(f.buildStatus(b.receipt), f.connection.handle)).status, 503);
    }
    fault = false;
    const reopened = await f.reopen();
    assert.equal(reopened.state, 'ready');
    if (frontier === 'erase') {
      assert.equal((await f.invoke(f.buildStatus(b.receipt), f.connection.handle)).value.data.status, 'pending');
      const host = await f.identity.issueHostSession({description: 'Synthetic cleanup'});
      const admin = f.identity.admit(host.token, 'admin')!;
      try {
        for (const row of f.identity.snapshot()!.accounts.filter(a => a.hold)) {
          const operation = {kind: 'review-hold' as const, targetId: row.id, expectedRevision: row.revision};
          const review = f.identity.review(admin, operation);
          assert.equal(review.status, 'ready');
          if (review.status !== 'ready') throw Error('Synthetic holder review was refused');
          assert.equal((await f.identity.commit(admin, operation, review.effect.operationId)).status, 'confirmed');
        }
        assert.equal(f.identity.recoveryRequired, false);
      } finally {admin.release();}
      // The restored ordinary authority owns disposition of the pre-existing startup hold.
      await f.identity.sweepHiddenAccounts();
    }
    assert.equal((await f.invoke(f.buildStatus(b.receipt), f.connection.handle)).value.data.status, 'localDeleted');
    await assert.rejects(fs.access(path.join(f.root, 'personal', f.accounts[0].partitionId)), {code: 'ENOENT'});
  });
});

test('v9 receipt metadata stays checked and older reader refuses; restored epoch cannot replay the network', async t => {
  const f = await fixture(t);
  const b = (await f.begin()).value.data;
  assert.equal((await f.finish(b)).status, 202);
  const file = path.join(f.root, 'identity', 'store.json'), bytes = await fs.readFile(file, 'utf8');
  assert.equal((await readIdentityCheckpoint(f.root))!.store.schemaVersion, 9);
  assert.throws(() => parseIdentityStore(JSON.stringify({...JSON.parse(bytes), schemaVersion: 8})), /store/);
  assert.throws(() => assertHistoricalIdentityV8(JSON.parse(bytes)), /identity-format-newer/);
  const metadata = "import sys,pathlib; sys.path.insert(0,'scripts'); import content_layout as c, restore_promotion as r, private_connection as p; root=pathlib.Path(sys.argv[1]); assert c.read_layout(root)['layoutVersion']==2; s=r.identity_evidence(root)[0]; assert s['schemaVersion']==9 and p.enrolled(s) is not None";
  execFileSync('/usr/bin/python3',['-B','-c',metadata,f.root]);
  assert.equal(await fs.readFile(file,'utf8'),bytes);
  await f.identity.applyRestoreHold('Synthetic restore epoch');
  f.advance(120_000);
  assert.deepEqual(f.identity.selfDeleteNetworkCandidates(), []);
  assert.equal((await f.invoke(f.buildStatus(b.receipt), f.connection.handle)).status, 403);
  assert.equal(f.identity.snapshot()!.selfDeletions!.length, 1);
});
