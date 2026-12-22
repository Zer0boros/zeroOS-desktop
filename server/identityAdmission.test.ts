// Synthetic P2a contract tests. No content owners, model or installed-root imports.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { createIdentityRuntime, initializeIdentityStore, durableIdentityIO, type IdentityRuntimeOptions } from './identity.js';

const lifetimes = { admin: { idleMs: 10, absoluteMs: 100 }, personal: { idleMs: 100, absoluteMs: 1000 } };
const authority = { authorize: async () => ({ admin: true, valid: () => true }) };
const confirmation = { confirm: async () => ({ valid: () => true }) };
async function setup(t: test.TestContext, extra: Partial<IdentityRuntimeOptions> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'identity-p2a-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = await initializeIdentityStore(directory);
  const options = { directory, listenerAudience: 'host-local' as const, lifetimes, reviewTtlMs: 100, hostEntryAuthority: authority, nativeConfirmation: confirmation, ...extra };
  const rt = createIdentityRuntime(options);
  await rt.open();
  return { directory, initial, rt, options };
}
async function host(rt: ReturnType<typeof createIdentityRuntime>) {
  assert.equal(typeof rt.issueHostSession, 'function', 'host entry must be a distinct injected authority boundary');
  return rt.issueHostSession({ description: 'Synthetic Studio' });
}
function admitted(rt: ReturnType<typeof createIdentityRuntime>, token: string, scope: 'admin' | 'personal') {
  const t = rt.admit(token, scope); assert.ok(t); t.release(); return t;
}
async function classifier() {
  assert.ok(existsSync(new URL('./identityAdmission.ts', import.meta.url)), 'closed route classifier must exist');
  return import('./identityAdmission.js');
}

test('P2a schema2 initializes exactly Studio and remote, refuses v1/unknown/extra without changing bytes', async t => {
  const { directory, initial } = await setup(t);
  assert.equal(initial.schemaVersion, 2);
  assert.deepEqual(initial.accounts.map(a => a.id), ['studio'], 'rb3-r5 (Ruling 16): no second-Owner row is initialized');
  for (const data of [{ ...initial, schemaVersion: 1 }, { ...initial, schemaVersion: 99 }, { ...initial, extra: true }]) {
    const bytes = JSON.stringify(data); await writeFile(join(directory, 'store.json'), bytes);
    const rt = createIdentityRuntime({ directory, listenerAudience: 'host-local', lifetimes });
    assert.equal(await rt.open(), 'unreadable');
    assert.equal(await readFile(join(directory, 'store.json'), 'utf8'), bytes);
    await assert.rejects(initializeIdentityStore(directory));
  }
});

test('P2a one host credential: independent expiry/revoke, no content-to-Admin revival, suspension ends both', async t => {
  let clock = 0;
  const { rt } = await setup(t, { now: () => clock });
  const s = await host(rt);
  assert.equal(admitted(rt, s.token, 'admin').session.principal, 'local-admin');
  assert.equal(admitted(rt, s.token, 'personal').session.principal, 'studio');
  const view = rt.context(admitted(rt, s.token, 'admin')).context;
  assert.equal(view.account, 'studio');
  assert.deepEqual(view.subcontexts, { content: true, admin: true });
  clock = 11;
  assert.equal(rt.admit(s.token, 'admin'), null);
  admitted(rt, s.token, 'personal');
  assert.equal(rt.admit(s.token, 'admin'), null);
  const next = await host(rt); rt.revokeAdmin(next.sessionId);
  assert.equal(rt.admit(next.token, 'admin'), null); admitted(rt, next.token, 'personal');
  rt.suspendHost();
  assert.equal(rt.admit(next.token, 'personal'), null); assert.equal(rt.admit(s.token, 'personal'), null);
});

test('P2a host entry fails without injected proof, stale pending proof cannot survive suspension', async t => {
  const { rt } = await setup(t, { hostEntryAuthority: undefined });
  assert.equal(typeof rt.issueHostSession, 'function');
  await assert.rejects(rt.issueHostSession({ description: 'untrusted' }));
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const second = await setup(t, { hostEntryAuthority: { authorize: async () => { await wait; return { admin: true, valid: () => true }; } } });
  const issuance = second.rt.issueHostSession({ description: 'pending' });
  second.rt.suspendHost(); release(); await assert.rejects(issuance);
});

test('P2a dirty restart holds the Admin account; Admin recovery remains; exact target confirmation releases only its target', async t => {
  const bindings: unknown[] = [];
  const { rt, options } = await setup(t, { nativeConfirmation: { confirm: async binding => { bindings.push(structuredClone(binding)); return { valid: () => true }; } } });
  await host(rt);
  const next = createIdentityRuntime(options); await next.open();
  assert.deepEqual(next.snapshot()!.accounts.map(a => a.hold?.kind), ['recovery'], 'rb3-r5 (Ruling 16): the Admin is the only initial account');
  assert.match(next.snapshot()!.recovery!.reason, /unknown/i);
  const s = await host(next);
  assert.equal(next.admit(s.token, 'personal'), null);
  const ticket = admitted(next, s.token, 'admin');
  const op = { kind: 'review-hold' as const, targetId: 'studio', expectedRevision: next.snapshot()!.accounts[0].revision };
  const review = next.review(ticket, op); assert.equal(review.status, 'ready'); if (review.status !== 'ready') return;
  assert.equal((await next.commit(ticket, op, review.effect.operationId)).status, 'confirmed');
  assert.equal(bindings.length, 1);
  assert.deepEqual((bindings[0] as { operation: unknown }).operation, op);
  assert.equal(next.snapshot()!.accounts[0].hold, null);
  assert.equal(next.snapshot()!.accounts.length, 1, 'rb3-r5 (Ruling 16): no second-Owner sibling exists to hold');
  assert.equal(next.admit(s.token, 'personal'), null, 'ended content does not resurrect');
  const fresh = await host(next); admitted(next, fresh.token, 'personal');
});

test('P2a both account protections and confirmation denial are enforced in core', async t => {
  const { rt } = await setup(t, { nativeConfirmation: { confirm: async () => null } });
  await rt.applyRestoreHold('synthetic restore');
  const s = await host(rt); const ticket = admitted(rt, s.token, 'admin');
  for (const targetId of ['studio', 'person_' + 'e'.repeat(32)]) for (const kind of ['block', 'retire', 'reject'] as const) {
    assert.equal(rt.review(ticket, { kind, targetId }).status, 'unavailable');
  }
  const op = { kind: 'review-hold' as const, targetId: 'studio', expectedRevision: rt.snapshot()!.accounts[0].revision };
  const review = rt.review(ticket, op); assert.equal(review.status, 'ready'); if (review.status !== 'ready') return;
  assert.equal((await rt.commit(ticket, op, review.effect.operationId)).status, 'refused');
  assert.equal(rt.snapshot()!.accounts[0].hold?.kind, 'restore');
});

test('P2a NB3 latch refuses subsequent release without claiming a second write', async t => {
  let fail = false, attempted = 0;
  const { rt } = await setup(t, { io: { read: durableIdentityIO.read, write: async (dir, bytes) => { if (fail) { attempted++; throw new Error('synthetic'); } await durableIdentityIO.write(dir, bytes); } } });
  await rt.applyRestoreHold('synthetic'); const s = await host(rt); const ticket = admitted(rt, s.token, 'admin');
  const op = { kind: 'review-hold' as const, targetId: 'studio', expectedRevision: rt.snapshot()!.accounts[0].revision };
  async function attempt() { const r = rt.review(ticket, op); assert.equal(r.status, 'ready'); if (r.status !== 'ready') throw Error('review'); return rt.commit(ticket, op, r.effect.operationId); }
  fail = true;
  assert.equal((await attempt()).status, 'unknown');
  assert.equal((await attempt()).status, 'refused'); assert.equal(attempted, 1);
});

test('P2a NB4 overlapping restores retain refusal through the final writer', async t => {
  const releases: (() => void)[] = [], entered: (() => void)[] = [];
  let block = false;
  const { rt } = await setup(t, { io: { read: durableIdentityIO.read, write: async (dir, bytes) => {
    if (block) { const wait = new Promise<void>(resolve => releases.push(resolve)); entered.shift()?.(); await wait; }
    await durableIdentityIO.write(dir, bytes);
  } } });
  await host(rt); block = true;
  const firstEntered = new Promise<void>(resolve => entered.push(resolve));
  const first = rt.applyRestoreHold('one'); await firstEntered;
  const secondEntered = new Promise<void>(resolve => entered.push(resolve));
  const second = rt.applyRestoreHold('two'); releases.shift()!(); await first; await secondEntered;
  await assert.rejects(host(rt), /restore/i);
  releases.shift()!(); await second; block = false;
  assert.equal(rt.snapshot()!.epoch, 3); assert.deepEqual(rt.snapshot()!.accounts.map(a => a.hold?.reason), ['one']); // Preserve the first hold's provenance.
  admitted(rt, (await host(rt)).token, 'admin');
});

test('P2a retention bounds sessions and reviews over issue/expire cycles', async t => {
  let clock = 0;
  const { rt } = await setup(t, { now: () => clock });
  for (let i = 0; i < 300; i++) {
    const s = await host(rt); const ticket = admitted(rt, s.token, 'admin');
    for (let n = 0; n < 4; n++) rt.review(ticket, { kind: 'sign-out' });
    clock += 2000;
  }
  const internals = rt as unknown as { sessions: Map<unknown, unknown>; byId: Map<unknown, unknown>; reviews: Map<unknown, unknown> };
  assert.ok(internals.sessions.size <= 128); assert.ok(internals.byId.size <= 128); assert.ok(internals.reviews.size <= 256);
});

test('P2a D1 closes both subcontexts, drains tickets and stays terminal', async t => {
  const { rt } = await setup(t); const s = await host(rt);
  const a = rt.admit(s.token, 'admin')!, c = rt.admit(s.token, 'personal')!;
  const closing = rt.close({ timeoutMs: 1000 });
  assert.equal(a.valid(), false); assert.equal(c.valid(), false); a.release(); c.release();
  assert.equal(await closing, 'clean'); assert.equal(await rt.open(), 'closed');
  assert.equal(rt.admit(s.token, 'admin'), null); assert.equal(rt.admit(s.token, 'personal'), null);
  await assert.rejects(host(rt));
});

test('P2a classifier no union, disabled no-op and safety independence', async t => {
  const c = await classifier(); const { rt } = await setup(t); const s = await host(rt);
  rt.revokeAdmin(s.sessionId);
  assert.equal(c.admitIdentityRoute(rt, 'GET', '/backup/status', s.token).status, 403);
  const content = c.admitIdentityRoute(rt, 'GET', '/conversations', s.token); assert.equal(content.status, 200); content.ticket?.release();
  await rt.applyRestoreHold('held'); const held = await host(rt);
  assert.equal(c.admitIdentityRoute(rt, 'GET', '/conversations', held.token).status, 403);
  const admin = c.admitIdentityRoute(rt, 'GET', '/backup/status', held.token); assert.equal(admin.status, 200); admin.ticket?.release();
  assert.equal(c.classifyIdentityRoute('POST', '/new-route'), 'content');
  assert.equal(c.classifyIdentityRoute('DELETE', '/lifecycle/stop'), 'content');
  assert.equal(c.admitIdentityRoute(rt, 'POST', '/lifecycle/stop', undefined).status, 200);
  assert.equal(c.admitIdentityRoute(rt, 'GET', '/health', undefined).status, 200);
  const disabled = createIdentityRuntime({ directory: null, listenerAudience: 'host-local' });
  assert.equal(c.admitIdentityRoute(disabled, 'GET', '/conversations', undefined).status, 200);
});

test('P2a B7 instructions-approve classifies as content (not needs-folder-consent)', async () => {
  const c = await classifier();
  assert.equal(c.classifyIdentityRoute('POST', '/coding/projects/instructions-approve'), 'content');
});

test('205 S8-e: the Save certificate GET is classified Mac admin, like the p3-setup GET it shares a guard with', async () => {
  const { classifyIdentityRoute } = await classifier();
  const { PRIVATE_CA_CERTIFICATE_ENDPOINT } = await import('../shared/contracts/privateCa.js');
  assert.equal(classifyIdentityRoute('GET', PRIVATE_CA_CERTIFICATE_ENDPOINT), 'admin');
  assert.equal(classifyIdentityRoute('POST', PRIVATE_CA_CERTIFICATE_ENDPOINT), 'content');
});

test('phone setup reads and changes stay on the Mac admin routes', async () => {
  const { classifyIdentityRoute } = await classifier();
  const { P3_SETUP_ENDPOINT } = await import('../shared/contracts/p3Setup.js');
  assert.equal(classifyIdentityRoute('GET', P3_SETUP_ENDPOINT), 'admin');
  assert.equal(classifyIdentityRoute('POST', P3_SETUP_ENDPOINT), 'admin');
});

test('P2a classifier source inventory covers every route file and detects changed handlers', async () => {
  const c = await classifier();
  const files = (await readdir(new URL('./routes/', import.meta.url))).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort();
  assert.deepEqual(Object.keys(c.REVIEWED_ROUTE_MODULES).sort(), files);
  const { createHash } = await import('node:crypto');
  for (const file of files) {
    const bytes = await readFile(new URL(`./routes/${file}`, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), c.REVIEWED_ROUTE_MODULES[file], `${file}: re-review method/path classifications when handler changes`);
  }
});

test('P2a confirmation transport failure before writer entry is a refusal, never fabricated durable ambiguity', async t => {
  let writes = 0;
  const { rt } = await setup(t, {
    nativeConfirmation: { confirm: async () => { throw new Error('Synthetic native controller disconnected before confirmation'); } },
    io: { read: durableIdentityIO.read, write: async (dir, bytes) => { writes++; await durableIdentityIO.write(dir, bytes); } },
  });
  await rt.applyRestoreHold('synthetic'); const s = await host(rt); const ticket = admitted(rt, s.token, 'admin');
  const operation = { kind: 'review-hold' as const, targetId: 'studio', expectedRevision: rt.snapshot()!.accounts[0].revision };
  const review = rt.review(ticket, operation); assert.equal(review.status, 'ready'); if (review.status !== 'ready') return;
  const before = writes, snapshot = rt.snapshot();
  const result = await rt.commit(ticket, operation, review.effect.operationId);
  assert.equal(writes, before, 'no durable IO attempted');
  assert.deepEqual(rt.snapshot(), snapshot, 'hold and evidence unchanged');
  assert.equal(rt.latched, null, 'writer did not fail');
  assert.equal(result.status, 'refused', 'a confirmation failure cannot be reported as ambiguous durable release');
});

for (const failure of ['no-proof', 'valid-false', 'valid-throws', 'writer-valid-false', 'writer-valid-throws', 'revoked', 'restore'] as const) {
  test(`Run3 confirmation frontier ${failure}: no hold-release IO or fabricated ambiguity`, async t => {
    let sessionId = '', checks = 0, releaseWrites = 0;
    const { rt } = await setup(t, { now: () => 0,
      nativeConfirmation: { confirm: async () => {
        if (failure === 'no-proof') return null;
        if (failure === 'revoked') rt.revokeAdmin(sessionId);
        if (failure === 'restore') await rt.applyRestoreHold('concurrent restore');
        return { valid: () => {
          checks++;
          if (failure === 'valid-throws' || (failure === 'writer-valid-throws' && checks === 2)) throw new Error('proof connection lost');
          return !(failure === 'valid-false' || (failure === 'writer-valid-false' && checks === 2));
        } };
      } },
      io: { read: durableIdentityIO.read, write: async (dir, bytes) => {
        if (JSON.parse(bytes).activity.at(-1).kind === 'hold-released') releaseWrites++;
        await durableIdentityIO.write(dir, bytes);
      } },
    });
    await rt.applyRestoreHold('synthetic'); const s = await host(rt); sessionId = s.sessionId;
    const ticket = admitted(rt, s.token, 'admin');
    const operation = { kind: 'review-hold' as const, targetId: 'studio', expectedRevision: rt.snapshot()!.accounts[0].revision };
    const review = rt.review(ticket, operation); assert.equal(review.status, 'ready'); if (review.status !== 'ready') return;
    const before = rt.snapshot();
    const result = await rt.commit(ticket, operation, review.effect.operationId);
    assert.equal(result.status, 'refused'); assert.match(JSON.stringify(result), /Nothing changed/);
    assert.equal(releaseWrites, 0); assert.equal(rt.latched, null);
    if (failure !== 'restore') assert.deepEqual(rt.snapshot(), before);
    else {
      assert.deepEqual(rt.snapshot()!.accounts[0].hold, before!.accounts[0].hold);
      assert.equal(rt.snapshot()!.epoch, before!.epoch + 1);
    }
  });
}

for (const frontier of ['before-replacement', 'after-replacement', 'io-refusal-error'] as const) {
  test(`Run3 attempted write ${frontier}: UNKNOWN, latched, conservative restart`, async t => {
    let armed = false, attempts = 0;
    const { IdentityRefusal } = await import('./identity.js');
    const { rt, options, directory } = await setup(t, { now: () => 0,
      io: { read: durableIdentityIO.read, write: async (dir, bytes) => {
        if (!armed) return durableIdentityIO.write(dir, bytes);
        attempts++;
        if (frontier === 'after-replacement') await durableIdentityIO.write(dir, bytes);
        if (frontier === 'io-refusal-error') throw new IdentityRefusal('IO rejected this write');
        throw new Error('synthetic durable write uncertainty');
      } },
    });
    await rt.applyRestoreHold('synthetic'); const s = await host(rt); const ticket = admitted(rt, s.token, 'admin');
    const operation = { kind: 'review-hold' as const, targetId: 'studio', expectedRevision: rt.snapshot()!.accounts[0].revision };
    const review = rt.review(ticket, operation); assert.equal(review.status, 'ready'); if (review.status !== 'ready') return;
    armed = true;
    const result = await rt.commit(ticket, operation, review.effect.operationId);
    assert.equal(result.status, 'unknown'); assert.equal(attempts, 1); assert.ok(rt.latched);
    assert.ok(rt.snapshot()!.accounts[0].hold, 'memory remains conservative');
    assert.doesNotMatch(JSON.stringify(result), /hold stays in place/, 'ambiguous IO cannot certify durable old hold');
    const disk = JSON.parse(await readFile(join(directory, 'store.json'), 'utf8'));
    assert.equal(disk.accounts[0].hold === null, frontier === 'after-replacement');
    armed = false;
    const restarted = createIdentityRuntime(options); await restarted.open();
    assert.ok(restarted.snapshot()!.accounts[0].hold, 'open auth-run conservatively holds again after restart');
  });
}

test('Run3 exact classifier table covers privileged pairs; wrong methods, subpaths and dynamic content never upgrade', async () => {
  const { IDENTITY_ROUTE_TABLE, classifyIdentityRoute } = await classifier();
  assert.equal(new Set(IDENTITY_ROUTE_TABLE.map(row => `${row.method} ${row.path}`)).size, IDENTITY_ROUTE_TABLE.length);
  for (const row of IDENTITY_ROUTE_TABLE) {
    assert.equal(classifyIdentityRoute(row.method, row.path), row.scope);
    assert.equal(classifyIdentityRoute('DELETE', row.path), 'content');
    assert.equal(classifyIdentityRoute(row.method, row.path + '/unexpected'), 'content');
  }
  for (const path of ['/conversations', '/conversations/archive', '/conversations/delete', '/conversations/restore', '/conversations/recall/fetch', '/assets/file%2Fname', '/biovault/documents/id/file', '/biovault/ecg/id', '/memory', '/knowledge', '/projects/id', '/coding/product/status', '/coding/caller/stop', '/coding/tasks/undo-apply', '/coding/tasks/undo-resume', '/coding/tasks/undo-abandon', '/coding/tasks/needs-you', '/coding/tasks/needs-you-resume', '/coding/tasks/steer', '/coding/tasks/steer-flip', '/coding/tasks/steer-cancel', '/coding/tasks/steer-now', '/coding/projects/instructions-approve', '/permissions/status', '/logs', '/lifecycle/audit']) {
    for (const method of ['GET', 'POST']) assert.equal(classifyIdentityRoute(method, path), 'content', `${method} ${path}`);
  }
  for (const capability of ['reasoning', 'coding', 'vision', 'image']) for (const action of ['load', 'unload']) {
    assert.equal(classifyIdentityRoute('POST', `/ai-runtime/capabilities/${capability}/${action}`), 'admin');
    assert.equal(classifyIdentityRoute('GET', `/ai-runtime/capabilities/${capability}/${action}`), 'content');
  }
});
