import { syntheticHostEntryAuthority, syntheticNativeConfirmation } from './identity.fixture.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createIdentityRuntime, durableIdentityIO, IDENTITY_STORE_FILE, IdentityRefusal, initializeIdentityStore,
  type IdentityIO, type IdentityRuntime, type IdentityStore, type Operation,
} from './identity.js';
import { IDENTITY_UNAVAILABLE } from '../shared/contracts/identity.js';

const LIFE = { admin: { idleMs: 60_000, absoluteMs: 600_000 }, personal: { idleMs: 60_000, absoluteMs: 600_000 } };
let clock = Date.parse('2026-10-19T08:00:00Z');
const now = () => clock;

async function directory(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'zeroos-identity-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function runtime(dir: string | null, extra: Partial<Parameters<typeof createIdentityRuntime>[0]> = {}) {
  return createIdentityRuntime({ directory: dir, listenerAudience: 'host-local', lifetimes: LIFE, reviewTtlMs: 60_000, now, hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation, ...extra });
}
async function ready(dir: string, extra: Partial<Parameters<typeof createIdentityRuntime>[0]> = {}) {
  const rt = runtime(dir, extra);
  assert.equal(await rt.open(), 'ready');
  return rt;
}
const admin = (rt: IdentityRuntime) => rt.issueHostSession({ description: 'Studio (test)' });
const personal = (rt: IdentityRuntime) => rt.issueHostSession({ description: 'Studio browser (test) [content-only]' });
const disk = async (dir: string) => JSON.parse(await readFile(join(dir, IDENTITY_STORE_FILE), 'utf8')) as IdentityStore;
function ticket(rt: IdentityRuntime, token: string) {
  const value = rt.admit(token, 'admin') ?? rt.admit(token, 'personal');
  assert.ok(value, 'session is admitted');
  value.release();
  return value;
}
async function reviewAndCommit(rt: IdentityRuntime, token: string, operation: Operation) {
  const reviewed = rt.review(ticket(rt, token), operation);
  if (reviewed.status !== 'ready') return reviewed;
  return rt.commit(ticket(rt, token), operation, reviewed.effect.operationId);
}
/** Writes through the real durable IO until `fail` is set; then fails (optionally leaving a temp file). */
function faultyIO(state: { fail: boolean; leaveTemp?: boolean }): IdentityIO {
  return {
    read: durableIdentityIO.read,
    async write(dir, bytes) {
      if (state.fail) {
        if (state.leaveTemp) await writeFile(join(dir, `${IDENTITY_STORE_FILE}.tmp-crash`), bytes);
        throw new Error('injected write failure');
      }
      await durableIdentityIO.write(dir, bytes);
    },
  };
}
/** Simulates a crash: the open run is never closed. */
async function crashAfterAdmission(dir: string) {
  const rt = await ready(dir);
  await admin(rt);
  return rt;
}

test('disabled Identity (production composition) is unavailable and touches nothing', async () => {
  const rt = runtime(null);
  assert.equal(await rt.open(), 'disabled');
  assert.equal(rt.unavailableReason(), IDENTITY_UNAVAILABLE.disabled);
  await assert.rejects(admin(rt), IdentityRefusal);
  assert.equal(rt.admit('anything'), null);
  assert.equal(await rt.close({ timeoutMs: 50 }), 'disabled');
});

test('missing store is never created implicitly', async (t) => {
  const dir = await directory(t);
  const rt = runtime(dir);
  assert.equal(await rt.open(), 'uninitialized');
  assert.equal(rt.unavailableReason(), IDENTITY_UNAVAILABLE.uninitialized);
  await assert.rejects(admin(rt), IdentityRefusal);
  assert.deepEqual(await readdir(dir), []);
});

test('corrupt, ambiguous or terminal-Owner stores require recovery and are never reset', async (t) => {
  const valid = JSON.stringify(await initializeIdentityStore(await directory(t), { now }));
  const variants: Record<string, string> = {
    'not json': '{',
    'extra field': valid.replace('"recovery":null', '"recovery":null,"admin":true'),
    'owner retired': valid.replace('"lifecycle":"active"', '"lifecycle":"retired"'),
    'missing auth run': valid.replace(/"authRun":\{[^}]*\},/, ''),
    'unknown schema': valid.replace('"schemaVersion":2', '"schemaVersion":99'),
  };
  for (const [name, text] of Object.entries(variants)) {
    const dir = await directory(t);
    await writeFile(join(dir, IDENTITY_STORE_FILE), text);
    const rt = runtime(dir);
    assert.equal(await rt.open(), 'unreadable', name);
    assert.equal(rt.recoveryRequired, true);
    await assert.rejects(admin(rt), IdentityRefusal, name);
    assert.equal(await readFile(join(dir, IDENTITY_STORE_FILE), 'utf8'), text, `${name}: bytes unchanged`);
  }
  const linked = await directory(t);
  const elsewhere = await directory(t);
  await writeFile(join(elsewhere, 'real.json'), valid);
  await symlink(join(elsewhere, 'real.json'), join(linked, IDENTITY_STORE_FILE));
  assert.equal(await runtime(linked).open(), 'unreadable', 'a symlinked store is refused');
});

test('initialization is explicit, Mac-admin-only and refuses to overwrite', async (t) => {
  const dir = await directory(t);
  const store = await initializeIdentityStore(dir, { now });
  assert.deepEqual(store.accounts.map((a) => [a.id, a.template, a.lifecycle, a.hold]), [['studio', 'Mac admin', 'active', null]]);
  assert.deepEqual(store.authRun, { generation: 0, state: 'clean', openedAt: null, closedAt: null });
  const before = await readFile(join(dir, IDENTITY_STORE_FILE), 'utf8');
  await assert.rejects(initializeIdentityStore(dir, { now }), /already exists/);
  assert.equal(await readFile(join(dir, IDENTITY_STORE_FILE), 'utf8'), before);
  assert.doesNotMatch(before, /token|secret|password/i, 'no credential material is stored');
});

test('R4: an open generation is durable before admission; full close records it clean', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  const rt = await ready(dir);
  const { token } = await admin(rt);
  assert.deepEqual([(await disk(dir)).authRun.generation, (await disk(dir)).authRun.state], [1, 'open']);
  assert.doesNotMatch(await readFile(join(dir, IDENTITY_STORE_FILE), 'utf8'), new RegExp(token), 'raw token is never persisted');
  assert.equal(await rt.close({ timeoutMs: 1_000 }), 'clean');
  assert.deepEqual([(await disk(dir)).authRun.generation, (await disk(dir)).authRun.state], [1, 'clean']);
  assert.equal(rt.admit(token), null, 'close revoked every session');
  const next = await ready(dir);
  assert.equal(next.snapshot()!.accounts[0].hold, null, 'a clean close leaves no hold');
});

test('R4: a dirty restart holds Studio and remote with unknown targets; lifecycle never changes', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  await crashAfterAdmission(dir);
  const rt = await ready(dir);
  const store = rt.snapshot()!;
  assert.equal(store.accounts[0].lifecycle, 'active');
  assert.equal(store.accounts[0].hold?.kind, 'recovery');
  assert.equal(store.recovery?.previousGeneration, 1);
  assert.deepEqual((await disk(dir)).recovery, store.recovery, 'the hold is durable before anything is admitted');
  await assert.rejects(personal(rt), /held/);
  const { token } = await admin(rt);
  const directoryView = rt.directory(ticket(rt, token))!;
  assert.deepEqual(directoryView.holdNotice, { kind: 'unknown-targets' });
  // Re-opening again without new admissions is idempotent.
  const records = (await disk(dir)).activity.filter((a) => a.kind === 'recovery-hold-applied').length;
  const again = runtime(dir);
  await again.open();
  assert.equal((await disk(dir)).activity.filter((a) => a.kind === 'recovery-hold-applied').length, records + 1, 'generation 2 was also left open, so it is recorded once');
  const third = runtime(dir);
  await third.open();
  assert.equal((await disk(dir)).activity.filter((a) => a.kind === 'recovery-hold-applied').length, records + 1, 'no duplicate evidence for the same generation');
});

test('hold release is Admin-only with trusted local confirmation; Personal cannot self-clear', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  const live = await ready(dir);
  const { token: personalToken } = await personal(live);
  const ownReview = live.review(ticket(live, personalToken), { kind: 'review-hold', targetId: 'studio', expectedRevision: 1 });
  assert.equal(ownReview.status, 'unavailable');
  assert.match((ownReview as { reason: string }).reason, /Only the Local Admin/);

  await crashAfterAdmission(dir);
  // One live runtime per store (C08-Q19 save-time CAS): the untrusted runtime finishes before the trusted one opens.
  const untrustedRuntime = await ready(dir, { nativeConfirmation: undefined });
  const untrusted = await admin(untrustedRuntime);
  const untrustedRevision = untrustedRuntime.snapshot()!.accounts[0].revision;
  const refused = untrustedRuntime.review(ticket(untrustedRuntime, untrusted.token), { kind: 'review-hold', targetId: 'studio', expectedRevision: untrustedRevision });
  assert.match((refused as { reason: string }).reason, /trusted local confirmation/);
  const rt = await ready(dir);
  const revision = rt.snapshot()!.accounts[0].revision;
  assert.equal(rt.snapshot()!.accounts[0].hold?.kind, 'recovery');

  const trusted = await admin(rt);
  const outcome = await reviewAndCommit(rt, trusted.token, { kind: 'review-hold', targetId: 'studio', expectedRevision: revision });
  assert.equal(outcome.status, 'confirmed');
  const saved = await disk(dir);
  assert.deepEqual([saved.accounts[0].hold, saved.accounts[0].lifecycle], [null, 'active']);
  assert.ok(await personal(rt), 'Studio content is usable again only after the recorded decision');
});

test('C4: Owner block/retire/reject are refused; other administration is unavailable', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  const rt = await ready(dir);
  const { token } = await admin(rt);
  for (const kind of ['block', 'retire', 'reject'] as const) {
    assert.match((rt.review(ticket(rt, token), { kind, targetId: 'studio' }) as { reason: string }).reason, /cannot be blocked/);
  }
  for (const kind of ['invite', 'approve', 'change-grants', 'cancel-invite'] as const) {
    assert.match((rt.review(ticket(rt, token), { kind, targetId: 'studio' }) as { reason: string }).reason, /Not available in this build/);
  }
  assert.equal(rt.snapshot()!.accounts[0].lifecycle, 'active');
});

test('recovery decision write failure: unknown outcome, hold kept, writer latched, still held after restart', async (t) => {
  for (const leaveTemp of [false, true]) {
    const dir = await directory(t);
    await initializeIdentityStore(dir, { now });
    await crashAfterAdmission(dir);
    const io = { fail: false, leaveTemp };
    const rt = await ready(dir, { io: faultyIO(io) });
    const { token } = await admin(rt);
    const revision = rt.snapshot()!.accounts[0].revision;
    const reviewed = rt.review(ticket(rt, token), { kind: 'review-hold', targetId: 'studio', expectedRevision: revision });
    assert.equal(reviewed.status, 'ready');
    io.fail = true;
    const outcome = await rt.commit(ticket(rt, token), { kind: 'review-hold', targetId: 'studio', expectedRevision: revision }, (reviewed as { effect: { operationId: string } }).effect.operationId);
    assert.equal(outcome.status, 'unknown');
    assert.equal(rt.snapshot()!.accounts[0].hold?.kind, 'recovery', 'memory keeps the hold');
    assert.ok(rt.latched);
    await assert.rejects(admin(rt), IdentityRefusal, 'a latched writer refuses issuance');
    assert.equal(await rt.close({ timeoutMs: 200 }), 'left-open', 'a latched writer is never closed clean');
    const restarted = await ready(dir);
    assert.equal(restarted.snapshot()!.accounts[0].hold?.kind, 'recovery', `still held after restart (leaveTemp=${leaveTemp})`);
    assert.equal(restarted.snapshot()!.recovery?.previousGeneration !== undefined, true);
  }
});

test('restore hold (P2 consumer): fresh epoch, sessions and reviews invalidated, lifecycle preserved', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  const rt = await ready(dir);
  const owner = await personal(rt);
  const { token } = await admin(rt);
  const reviewed = rt.review(ticket(rt, token), { kind: 'sign-out' });
  await rt.applyRestoreHold('Restored from a backup (test)');
  const saved = await disk(dir);
  assert.deepEqual([saved.epoch, saved.accounts[0].lifecycle, saved.accounts[0].hold?.kind], [2, 'active', 'restore']);
  assert.equal(rt.admit(owner.token), null);
  assert.equal(rt.admit(token), null);
  const fresh = await admin(rt);
  assert.equal((await rt.commit(ticket(rt, fresh.token), { kind: 'sign-out' }, (reviewed as { effect: { operationId: string } }).effect.operationId)).status, 'refused');
  await assert.rejects(personal(rt), /held/);
});

test('reviews are one-use and bound to session, operation, revision and expiry', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  await crashAfterAdmission(dir);
  const rt = await ready(dir, { reviewTtlMs: 10_000 });
  const a = await admin(rt);
  const b = await admin(rt);
  const revision = rt.snapshot()!.accounts[0].revision;
  const op: Operation = { kind: 'review-hold', targetId: 'studio', expectedRevision: revision };
  const id = () => { const r = rt.review(ticket(rt, a.token), op); assert.equal(r.status, 'ready'); return (r as { effect: { operationId: string } }).effect.operationId; };

  assert.match(JSON.stringify(await rt.commit(ticket(rt, b.token), op, id())), /another session/);
  assert.match(JSON.stringify(await rt.commit(ticket(rt, a.token), { ...op, expectedRevision: revision + 5 }, id())), /differs/);
  const expiring = id();
  clock += 11_000;
  assert.match(JSON.stringify(await rt.commit(ticket(rt, a.token), op, expiring)), /expired/);
  assert.match(JSON.stringify(await rt.commit(ticket(rt, a.token), op, 'op_forged')), /unknown or has expired/);
  const once = id();
  assert.equal((await rt.commit(ticket(rt, a.token), op, once)).status, 'confirmed');
  assert.match(JSON.stringify(await rt.commit(ticket(rt, a.token), op, once)), /already used/);
  const stale = rt.review(ticket(rt, a.token), op);
  assert.equal(stale.status, 'unavailable', 'the hold is gone; a stale revision cannot be reviewed again');
});

test('sessions: logout, logout everywhere, replay, idle/absolute expiry and wrong audience', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  const rt = await ready(dir);
  const one = await personal(rt);
  const two = await personal(rt);
  const host = await admin(rt);
  assert.equal((await reviewAndCommit(rt, one.token, { kind: 'sign-out' })).status, 'confirmed');
  assert.equal(rt.admit(one.token), null, 'a signed-out token cannot be replayed');
  assert.ok(rt.admit(two.token));
  const everywhere = await reviewAndCommit(rt, two.token, { kind: 'sign-out-everywhere' });
  assert.match(JSON.stringify(everywhere), /Signed out 2 sessions/);
  assert.equal(rt.admit(two.token), null);
  assert.equal(rt.admit(host.token, 'admin'), null, 'Studio sign-out-everywhere ends both subcontexts of every host session');

  const idle = await personal(rt);
  clock += LIFE.personal.idleMs + 1;
  assert.equal(rt.admit(idle.token), null, 'idle expiry');
  const absolute = await personal(rt);
  for (let i = 0; i < 11; i += 1) { clock += 50_000; assert.ok(rt.admit(absolute.token), 'activity keeps it alive until the absolute limit'); }
  clock += 60_000;
  assert.equal(rt.admit(absolute.token), null, 'absolute expiry');

  const fresh = await admin(rt);
  const ownSessions = rt.sessionsFor(ticket(rt, fresh.token), { personId: 'studio' })!;
  assert.ok(ownSessions.sessions.some((s) => s.state === 'revoked') && ownSessions.sessions.some((s) => s.state === 'expired'));
});

test('a failed activity record after revocation latches; the revocation still holds', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  const io = { fail: false };
  const rt = await ready(dir, { io: faultyIO(io) });
  const { token } = await personal(rt);
  const reviewed = rt.review(ticket(rt, token), { kind: 'sign-out' });
  io.fail = true;
  const outcome = await rt.commit(ticket(rt, token), { kind: 'sign-out' }, (reviewed as { effect: { operationId: string } }).effect.operationId);
  assert.equal(outcome.status, 'confirmed');
  assert.match(JSON.stringify(outcome), /recovery is required/);
  assert.equal(rt.admit(token), null);
  assert.ok(rt.latched);
  assert.equal(await rt.close({ timeoutMs: 200 }), 'left-open');
  assert.equal((await ready(dir)).snapshot()!.accounts[0].hold?.kind, 'recovery');
});

test('close is bounded and never finalizes after a drain timeout (Shutdown independence)', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  const rt = await ready(dir);
  const { token } = await admin(rt);
  const inflight = rt.admit(token)!;
  const started = Date.now();
  assert.equal(await rt.close({ timeoutMs: 60 }), 'left-open');
  assert.ok(Date.now() - started < 1_000);
  assert.equal(inflight.valid(), false, 'admission is closed before the drain');
  inflight.release();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal((await disk(dir)).authRun.state, 'open', 'a late drain cannot write clean');
});

test('concurrent first admissions open exactly one generation', async (t) => {
  const dir = await directory(t);
  await initializeIdentityStore(dir, { now });
  const rt = await ready(dir);
  const sessions = await Promise.all([admin(rt), personal(rt), admin(rt)]);
  assert.ok(sessions.every((s) => rt.admit(s.token)));
  const saved = await disk(dir);
  assert.deepEqual([saved.authRun.generation, saved.activity.filter((a) => a.kind === 'auth-run-opened').length], [1, 1]);
});

test('Identity stays outside Supervisor, PE and content owners; test entries stay out of production', async () => {
  const source = await readFile(new URL('./identity.ts', import.meta.url), 'utf8');
  const route = await readFile(new URL('./routes/identity.ts', import.meta.url), 'utf8');
  for (const text of [source, route]) {
    assert.doesNotMatch(text, /from ['"]\.\.?\/(supervisor|permissions|signalShutdown|stateIntegrity|conversations|memory|knowledge|assets)\.js['"]/);
  }
  const index = await readFile(new URL('./index.ts', import.meta.url), 'utf8');
  assert.match(index, /^import \{ qualification, requiredIdentity \} from '\.\/qualificationStartup\.js';/, 'account/root selection runs before production owners');
  const composition = await readFile(new URL('./applicationIdentity.ts', import.meta.url), 'utf8');
  assert.match(index, /composeApplicationIdentity\(requiredIdentity, qualification, hostEntry\)/, 'entry consumes the verified composition');
  assert.match(composition, /directory:binding\?`\$\{binding.selection.root\}\/identity`:qualification\?/, 'required profile takes explicit precedence over qualification/legacy');
  const selection = await readFile(new URL('./qualification.ts', import.meta.url), 'utf8');
  assert.match(selection, /qualificationCommand\('check'\).*: null/, 'absent source-bound policy defaults OFF');
  assert.doesNotMatch(selection, /process\.env|syntheticHostEntryAuthority|syntheticNativeConfirmation/, 'no environment/browser enable or fake authority');
  assert.doesNotMatch(index, /identity\.fixture|identity-preview|initializeIdentityStore|issueSession/);
  const shutdown = index.indexOf('await shutdownForSignal()');
  assert.ok(shutdown > 0 && index.indexOf('identity.close(') > shutdown, 'identity close runs only after safety Shutdown');
  const files = (await readdir(new URL('.', import.meta.url))).filter((f) => f.endsWith('.ts') && !/\.(test|fixture|worker)\.ts$/.test(f) && f !== 'identity.ts' && f !== 'localIdentitySetup.ts');
  for (const file of files) {
    const text = await readFile(new URL(`./${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /initializeIdentityStore|\.issueSession\(/, `${file} has no production issuance or store creation`);
  }
});

// Run4: barriers control the actual writer schedule; clocks control only policy expiry.
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
function writeBarrier() {
  const entered = deferred(), release = deferred(), completed = deferred();
  let armed = false;
  const attempted: IdentityStore[] = [];
  const pending: Promise<void>[] = [];
  const io: IdentityIO = {
    read: durableIdentityIO.read,
    write(dir, bytes) {
      attempted.push(JSON.parse(bytes) as IdentityStore);
      const task = (async () => {
        const gated = armed;
        if (gated) { armed = false; entered.resolve(); await release.promise; }
        await durableIdentityIO.write(dir, bytes);
        if (gated) completed.resolve();
      })();
      pending.push(task);
      return task;
    },
  };
  return { io, attempted, settled: () => Promise.all(pending), entered: entered.promise, release: release.resolve, completed: completed.promise, arm: () => { armed = true; } };
}
function boundReview(rt: IdentityRuntime, token: string, op: Operation) {
  const reviewed = rt.review(ticket(rt, token), op);
  assert.equal(reviewed.status, 'ready');
  assert.ok('effect' in reviewed);
  return reviewed.effect.operationId;
}
const holdOperation = (rt: IdentityRuntime): Operation => ({ kind: 'review-hold', targetId: 'studio', expectedRevision: rt.snapshot()!.accounts[0].revision });

for (const interruption of ['revocation', 'review-expiry', 'idle-expiry', 'absolute-expiry', 'restore', 'close'] as const) {
  test(`Run4 F1 queued hold release refuses ${interruption}`, async (t) => {
    const dir = await directory(t);
    await initializeIdentityStore(dir, { now });
    await crashAfterAdmission(dir);
    let at = clock;
    const gate = writeBarrier(); t.after(gate.release);
    const lifetime = interruption === 'absolute-expiry' ? { idleMs: 100_000, absoluteMs: 2_000 } : { idleMs: 2_000, absoluteMs: 100_000 };
    const rt = await ready(dir, { io: gate.io, now: () => at, lifetimes: { admin: lifetime, personal: lifetime }, reviewTtlMs: interruption === 'review-expiry' ? 1_000 : 90_000 });
    // All three credentials belong to the ONE Local Admin principal.
    const a = await admin(rt), b = await admin(rt), c = await admin(rt);
    const op = holdOperation(rt), id = boundReview(rt, a.token, op);
    const bt = ticket(rt, b.token), bid = boundReview(rt, b.token, { kind: 'sign-out' });
    gate.arm();
    const busy = rt.commit(bt, { kind: 'sign-out' }, bid); await gate.entered;
    const actor = ticket(rt, a.token), pending = rt.commit(actor, op, id);
    let interference: Promise<unknown> = Promise.resolve();
    if (interruption === 'revocation') interference = reviewAndCommit(rt, c.token, { kind: 'revoke-session', sessionId: a.sessionId });
    if (interruption === 'review-expiry') at += 1_001;
    if (interruption === 'idle-expiry' || interruption === 'absolute-expiry') at += 2_001;
    if (interruption === 'restore') interference = rt.applyRestoreHold('Run4 synthetic restore');
    if (interruption === 'close') interference = rt.close({ timeoutMs: 25 });
    if (interruption === 'close') await interference;
    gate.release();
    await busy; const outcome = await pending; await interference;
    assert.equal(outcome.status, 'refused');
    const saved = await disk(dir);
    assert.ok(saved.accounts[0].hold);
    assert.equal(saved.activity.some((event) => event.kind === 'hold-released'), false);
    // Restore invalidates the queued release while preserving the pre-existing recovery hold.
    if (interruption === 'restore') assert.equal(saved.accounts[0].hold?.kind, 'recovery');
  });
}

test('Run4 F1 positive: revocation after the writer decision preserves the decision and fences delivery', async (t) => {
  const dir = await directory(t); await initializeIdentityStore(dir, { now }); await crashAfterAdmission(dir);
  const gate = writeBarrier(); t.after(gate.release);
  const rt = await ready(dir, { io: gate.io });
  const a = await admin(rt), c = await admin(rt), op = holdOperation(rt);
  const id = boundReview(rt, a.token, op), actor = ticket(rt, a.token);
  gate.arm(); const releasing = rt.commit(actor, op, id); await gate.entered;
  const revoking = reviewAndCommit(rt, c.token, { kind: 'revoke-session', sessionId: a.sessionId });
  assert.equal(actor.valid(), false);
  gate.release();
  assert.equal((await releasing).status, 'confirmed'); await revoking;
  const saved = await disk(dir);
  assert.equal(saved.accounts[0].hold, null);
  assert.deepEqual(saved.activity.filter((event) => ['hold-released', 'session-revoked'].includes(event.kind)).map((event) => event.kind), ['hold-released', 'session-revoked']);
});

test('Run4 F2 timeout after the finalization commit point is unknown, with truthful late clean', async (t) => {
  const dir = await directory(t); await initializeIdentityStore(dir, { now });
  const gate = writeBarrier(); t.after(gate.release);
  const rt = await ready(dir, { io: gate.io }); const a = await admin(rt);
  gate.arm(); const started = Date.now(), closing = rt.close({ timeoutMs: 25 }); await gate.entered;
  const result = await closing;
  assert.ok(Date.now() - started < 1_000);
  assert.equal(rt.admit(a.token), null);
  await assert.rejects(admin(rt), IdentityRefusal);
  assert.equal((await disk(dir)).authRun.state, 'open');
  gate.release(); await gate.completed;
  assert.equal(result, 'unknown');
  assert.equal((await disk(dir)).authRun.state, 'clean');
  assert.equal((await ready(dir)).snapshot()!.accounts[0].hold, null);
});

test('Run4 F2 timeout before finalization abandons the queued clean write permanently', async (t) => {
  const dir = await directory(t); await initializeIdentityStore(dir, { now });
  const gate = writeBarrier(); t.after(gate.release);
  const rt = await ready(dir, { io: gate.io }); const a = await admin(rt);
  gate.arm(); const busy = reviewAndCommit(rt, a.token, { kind: 'sign-out' }); await gate.entered;
  const result = await rt.close({ timeoutMs: 25 });
  gate.release(); await busy;
  // Let the queued clean build (or refusal) and its promise continuation settle.
  await new Promise((resolve) => setImmediate(resolve));
  await gate.settled();
  assert.equal(result, 'left-open');
  assert.equal(gate.attempted.some((store) => store.authRun.state === 'clean'), false, 'abandoned finalization never starts clean IO');
  assert.equal((await disk(dir)).authRun.state, 'open');
  const restarted = await ready(dir);
  assert.equal(restarted.snapshot()!.accounts[0].hold?.kind, 'recovery');
  assert.ok(restarted.snapshot()!.recovery);
});

for (const frontier of ['before-replacement', 'after-replacement'] as const) {
  test(`Run4 F2 finalization failure ${frontier} is unknown and latches`, async (t) => {
    const dir = await directory(t); await initializeIdentityStore(dir, { now });
    let fail = false;
    const io: IdentityIO = { read: durableIdentityIO.read, async write(root, bytes) {
      if (fail && frontier === 'before-replacement') throw new Error('Synthetic pre-replacement failure');
      await durableIdentityIO.write(root, bytes);
      if (fail) throw new Error('Synthetic visible-replacement failure');
    } };
    const rt = await ready(dir, { io }); await admin(rt); fail = true;
    const outcome = await rt.close({ timeoutMs: 1_000 });
    assert.equal(outcome, 'unknown'); assert.ok(rt.latched);
    const state = (await disk(dir)).authRun.state;
    assert.equal(state, frontier === 'before-replacement' ? 'open' : 'clean');
    const restarted = await ready(dir);
    assert.equal(!!restarted.snapshot()!.accounts[0].hold, frontier === 'before-replacement');
  });
}

const nonAdmin = (rt: IdentityRuntime) => [...(rt as unknown as { byId: Map<string, { admin?: unknown }> }).byId.values()].filter((s) => !s.admin).length;
test('Run4 F3 restore before first issuance refuses Personal without creating a session', async (t) => {
  const dir = await directory(t); await initializeIdentityStore(dir, { now }); const rt = await ready(dir);
  const restoring = rt.applyRestoreHold('Synthetic restore');
  // Attach rejection handling immediately, including on the unfixed baseline.
  const issuing = personal(rt).then((value) => ({ value }), (error: unknown) => ({ error }));
  await restoring; const outcome = await issuing;
  assert.ok('error' in outcome && outcome.error instanceof IdentityRefusal);
  const a = await admin(rt);
  assert.equal(nonAdmin(rt), 0, 'no Personal session was created');
  assert.equal((await disk(dir)).accounts[0].hold?.kind, 'restore');
});

for (const context of ['personal', 'admin'] as const) {
  test(`Run4 F3 ${context} issuance begun before restore cannot adopt its epoch`, async (t) => {
    const dir = await directory(t); await initializeIdentityStore(dir, { now });
    const gate = writeBarrier(); t.after(gate.release); const rt = await ready(dir, { io: gate.io });
    gate.arm(); const issuing = (context === 'personal' ? personal(rt) : admin(rt)).then((value) => ({ value }), (error: unknown) => ({ error }));
    await gate.entered; const restoring = rt.applyRestoreHold('Synthetic restore');
    gate.release(); await restoring; const outcome = await issuing;
    assert.ok('error' in outcome && outcome.error instanceof IdentityRefusal);
    const a = await admin(rt); assert.ok(ticket(rt, a.token).valid());
    assert.equal(nonAdmin(rt), 0, 'no Personal session was created');
    await assert.rejects(personal(rt), IdentityRefusal);
  });
}

test('Run4 F3 already-open run refuses issuance while restore is pending; Admin recovery then works', async (t) => {
  const dir = await directory(t); await initializeIdentityStore(dir, { now });
  const gate = writeBarrier(); t.after(gate.release); const rt = await ready(dir, { io: gate.io });
  const oldAdmin = await admin(rt), oldPersonal = await personal(rt);
  gate.arm(); const restoring = rt.applyRestoreHold('Synthetic restore'); await gate.entered;
  assert.equal(rt.admit(oldAdmin.token), null); assert.equal(rt.admit(oldPersonal.token), null);
  const issuing = Promise.allSettled([personal(rt), admin(rt)]);
  let timer: NodeJS.Timeout | undefined;
  const attempts = await Promise.race([issuing, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 250); })]);
  clearTimeout(timer);
  gate.release(); await restoring; await issuing;
  assert.ok(attempts, 'pending restore must refuse immediately, not wait to adopt the new epoch');
  assert.deepEqual(attempts.map((result) => result.status), ['rejected', 'rejected']);
  await assert.rejects(personal(rt), IdentityRefusal);
  const a = await admin(rt);
  assert.equal((await reviewAndCommit(rt, a.token, holdOperation(rt))).status, 'confirmed');
  assert.equal(rt.admit(oldPersonal.token), null, 'ended Personal never resurrects after release');
  assert.ok(ticket(rt, (await personal(rt)).token).valid());
});

test('Run4 F3 close during pending issuance returns no credential', async (t) => {
  const dir = await directory(t); await initializeIdentityStore(dir, { now });
  const gate = writeBarrier(); t.after(gate.release); const rt = await ready(dir, { io: gate.io });
  gate.arm(); const issuing = personal(rt).then((value) => ({ value }), (error: unknown) => ({ error }));
  await gate.entered; const closing = rt.close({ timeoutMs: 25 }); await closing;
  gate.release(); const outcome = await issuing;
  assert.ok('error' in outcome && outcome.error instanceof IdentityRefusal);
  assert.equal((await disk(dir)).authRun.state, 'open');
});

// Run6: one regression, with independent barrier-controlled schedules for NB-1/NB-2.
test('Run6 terminal open and memoized close preserve frozen clean facts', async (t) => {
  const failures: string[] = [];
  const check = (label: string, assertion: () => void) => {
    try { assertion(); }
    catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push(`${label}: ${error.message}`);
    }
  };

  // a. Run5 E3: re-enter open while a held ticket keeps close draining.
  {
    const dir = await directory(t);
    await initializeIdentityStore(dir, { now });
    let reads = 0;
    const rt = await ready(dir, { io: {
      read: async (path) => { reads++; return durableIdentityIO.read(path); },
      write: durableIdentityIO.write,
    } });
    const issued = await admin(rt);
    const held = rt.admit(issued.token);
    assert.ok(held);
    t.after(held.release);
    const first = rt.close({ timeoutMs: 1_000 });
    const reopened = await rt.open();
    const attempted = await admin(rt).then((value) => ({ value, error: null }), (error: unknown) => ({ value: null, error }));
    const admitted = attempted.value ? rt.admit(attempted.value.token) : null;
    admitted?.release();
    held.release();
    const outcome = await first;
    check('a repeated open is closed', () => assert.equal(reopened, 'closed'));
    check('a repeated open performs no IO', () => assert.equal(reads, 1));
    check('a issuance is refused', () => assert.ok(attempted.error instanceof IdentityRefusal));
    check('a no new token is issued', () => assert.equal(attempted.value, null));
    check('a no new token is admitted', () => assert.equal(admitted, null));
    check('a close is clean', () => assert.equal(outcome, 'clean'));
    check('a runtime stays closed', () => assert.equal(rt.state, 'closed'));
    const stored = await disk(dir);
    check('a disk matches clean result', () => assert.equal(stored.authRun.state, outcome));
  }

  // b. Run5 P7: duplicate close while finalizing and after completion.
  {
    const dir = await directory(t);
    await initializeIdentityStore(dir, { now });
    const gate = writeBarrier(); t.after(gate.release);
    const rt = await ready(dir, { io: gate.io });
    await admin(rt);
    gate.arm();
    const first = rt.close({ timeoutMs: 1_000 });
    await gate.entered;
    const second = rt.close({ timeoutMs: 0 });
    gate.release();
    const outcomes = await Promise.all([first, second]);
    const third = rt.close({ timeoutMs: 0 });
    const thirdOutcome = await third;
    await gate.settled();
    check('b same pending promise', () => assert.equal(second, first));
    check('b both clean', () => assert.deepEqual(outcomes, ['clean', 'clean']));
    check('b same completed promise', () => assert.equal(third, first));
    check('b completed result stays clean', () => assert.equal(thirdOutcome, 'clean'));
    const stored = await disk(dir);
    check('b disk is clean', () => assert.equal(stored.authRun.state, 'clean'));
    const disabled = runtime(null);
    const disabledFirst = disabled.close({ timeoutMs: 0 });
    check('b disabled promise is memoized', () => assert.equal(disabled.close({ timeoutMs: 1 }), disabledFirst));
    const awaitedDisabled = await disabledFirst;
    check('b disabled result', () => assert.equal(awaitedDisabled, 'disabled'));
  }

  // c. Newly reproduced in Run6: close before the first read settles.
  for (const result of ['valid', 'missing', 'failure'] as const) {
    const dir = await directory(t);
    const bytes = JSON.stringify(await initializeIdentityStore(dir, { now }));
    const entered = deferred(), release = deferred(); t.after(release.resolve);
    let reads = 0;
    const rt = runtime(dir, { io: {
      async read() {
        reads++; entered.resolve(); await release.promise;
        if (result === 'failure') throw new Error('injected initial read failure');
        return result === 'missing' ? null : bytes;
      },
      write: durableIdentityIO.write,
    } });
    const opening = rt.open();
    await entered.promise;
    const repeatedOpening = rt.open();
    const first = rt.close({ timeoutMs: 1_000 });
    const original = await first;
    release.resolve();
    const opened = await opening;
    const repeated = await repeatedOpening;
    const stateAfterOpen = rt.state;
    const adminAttempt = await admin(rt).then(() => null, (error: unknown) => error);
    const personalAttempt = await personal(rt).then(() => null, (error: unknown) => error);
    const second = rt.close({ timeoutMs: 0 });
    const later = await second;
    check(`c ${result} first open stays closed`, () => assert.equal(opened, 'closed'));
    check(`c ${result} one-shot before await`, () => assert.equal(reads, 1));
    check(`c ${result} second open returns current state`, () => assert.equal(repeated, 'uninitialized'));
    check(`c ${result} terminal state`, () => assert.equal(stateAfterOpen, 'closed'));
    check(`c ${result} Admin refused`, () => assert.ok(adminAttempt instanceof IdentityRefusal));
    check(`c ${result} Personal refused`, () => assert.ok(personalAttempt instanceof IdentityRefusal));
    check(`c ${result} original close outcome`, () => assert.equal(original, 'left-open'));
    check(`c ${result} same close promise`, () => assert.equal(second, first));
    check(`c ${result} same close outcome`, () => assert.equal(later, original));
  }
  assert.deepEqual(failures, [], 'all three Run6 schedules must preserve terminal close');
});

for (const frontier of ['queued', 'writing', 'writing-uncertain'] as const) test(`hold disconnect at ${frontier} respects writer frontier`, async t => {
  const dir=await directory(t); await initializeIdentityStore(dir,{now}); await crashAfterAdmission(dir);
  const gate=writeBarrier();t.after(gate.release);
  let uncertain=false;
  const io:IdentityIO={read:gate.io.read,write:async(dir,bytes)=>{await gate.io.write(dir,bytes);if(uncertain)throw Error('synthetic lost write acknowledgement');}};
  const rt=await ready(dir,{io});const a=await admin(rt),b=await admin(rt);
  const op=holdOperation(rt),id=boundReview(rt,a.token,op),controller=new AbortController();
  gate.arm();
  const busy=frontier==='queued'?reviewAndCommit(rt,b.token,{kind:'sign-out'}):null;
  if(busy)await gate.entered;
  const pending=rt.commit(ticket(rt,a.token),op,id,controller.signal);
  if(!busy)await gate.entered; else await new Promise(resolve=>setImmediate(resolve));
  controller.abort();uncertain=frontier==='writing-uncertain';gate.release();await busy;
  assert.equal((await pending).status,frontier==='queued'?'refused':frontier==='writing-uncertain'?'unknown':'confirmed');
  assert.equal((await disk(dir)).accounts[0].hold===null,frontier!=='queued');
});
