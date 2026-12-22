/** 69169 ZP-101 split (box only): every admission refusal names one closed sub-reason, the code stays ZP-101, and a
 *  sidecar close after hand-off prints one fixed line. REAL ingress, synthetic child/helper scripts, synthetic PEM, local
 *  UNIX socket. No SDK, tailnet or network; no peer IP, name, node key or stableId can reach a line. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createP3RefusalLog, p3RefusalLine, P3_ADMISSION_REASONS, P3_CLOSED_LINE, P3_REFUSAL_BUDGET, isP3AdmissionReason} from './p3RefusalLog.js';
import {P3_LINK_LINE_PATTERN} from './p3LinkHealth.js';
import {p3IngressFixture, P3_FIXTURE_TAG} from './p3Ingress.fixture.js';
import {encodeP3SidecarHeader} from '../shared/contracts/p3SidecarHeader.js';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** The shared Network-status contract's own line rule (shared/contracts/p3NetworkStatus.ts LOG_LINE), unchanged. */
const CONTRACT_LINE = /^\[private\] (?:phone link|p3-dropped|p3-refused) [A-Za-z0-9 =-]{1,180}$/;
const LEAKS = ['nSyntheticStable', 'nodekey', 'aaaaaaaa', 'srvzzzz', 'zeroos.home.arpa', '127.0.0.1', 'Synthetic', 'tag:'];
const capture = (t: test.TestContext) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (...a: unknown[]) => {lines.push(a.map(String).join(' '));});
  return {all: lines, private: () => lines.filter(l => l.startsWith('[private] p3-refused') || l.startsWith('[private] phone link closed'))};
};
async function waitFor(check: () => boolean, ms = 4000) {for (let i = 0; i < ms / 20 && !check(); i++) await sleep(20);}
const header = (tag = P3_FIXTURE_TAG, connectionId = randomBytes(16)) =>
  encodeP3SidecarHeader({connectionId, stableNodeId: 'nSyntheticStable', nodeKey: 'nodekey:' + 'a'.repeat(64), tags: [tag]});

test('ZP-101 split: closed sub-reason table, code unchanged, lines fit the existing log and contract shapes', () => {
  assert.deepEqual([...P3_ADMISSION_REASONS], ['peer-query-failed', 'peer-query-timeout', 'header-late-or-bad', 'tag-mismatch', 'replay', 'peer-closed']);
  assert(Object.isFrozen(P3_ADMISSION_REASONS));
  for (const reason of P3_ADMISSION_REASONS) {
    const line = p3RefusalLine('admission', reason)!;
    assert.equal(line, `[private] p3-refused stage=admission code=ZP-101 reason=${reason}`);
    assert.match(line, P3_LINK_LINE_PATTERN); assert.match(line, CONTRACT_LINE);
  }
  assert.equal(p3RefusalLine('admission'), '[private] p3-refused stage=admission code=ZP-101', 'no reason: the old line');
  for (const probe of ['100.64.0.1', 'nodekey:' + 'a'.repeat(64), 'replay\n[private] forged', 'REPLAY', '', null, 42, {}, 'toString'])
    assert.equal(p3RefusalLine('admission', probe), '[private] p3-refused stage=admission code=ZP-101', 'unknown sub-reason is dropped: ' + String(probe));
  assert.equal(p3RefusalLine('sni', 'replay'), '[private] p3-refused stage=sni code=ZP-103', 'only admission carries a sub-reason');
  assert.equal(isP3AdmissionReason('constructor'), false);
  assert.equal(P3_CLOSED_LINE, '[private] phone link closed by=sidecar stage=after-handoff');
  assert.match(P3_CLOSED_LINE, P3_LINK_LINE_PATTERN); assert.match(P3_CLOSED_LINE, CONTRACT_LINE);
});

test('ZP-101 split: the close line has its own budget and a suppressed summary; refusals are never crowded out', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const lines: string[] = [], log = createP3RefusalLog({sink: l => lines.push(l)});
  for (let i = 0; i < 25; i++) log.closed();
  log.refused('admission', 'replay');
  assert.equal(lines.filter(l => l === P3_CLOSED_LINE).length, P3_REFUSAL_BUDGET.lines);
  assert.equal(lines.at(-1), '[private] p3-refused stage=admission code=ZP-101 reason=replay');
  t.mock.timers.tick(P3_REFUSAL_BUDGET.windowMs);
  assert.equal(lines.at(-1), '[private] phone link closed suppressed=5 window=60s');
  assert.match(lines.at(-1)!, P3_LINK_LINE_PATTERN); assert.match(lines.at(-1)!, CONTRACT_LINE);
});

test('ZP-101 split, real ingress: each admission cause logs exactly its one line; a sidecar close after hand-off logs one line', async t => {
  const f = await p3IngressFixture(t), log = capture(t);
  const expect = async (name: string, run: () => Promise<unknown>, line: string) => {
    const before = log.private().length;
    await run(); await waitFor(() => log.private().length > before); await sleep(80);
    assert.deepEqual(log.private().slice(before), [line], name);
  };
  const reason = (r: string) => p3RefusalLine('admission', r)!;
  await expect('tag mismatch', () => f.attempt({tag: 'tag:zeroos-phone-srvzzzzzzzzzzzzzzzz'}), reason('tag-mismatch'));
  const mark = log.private().length, reused = randomBytes(16), first = await f.attempt({connectionId: reused}); assert.equal(first.status, 200);
  await sleep(80); assert(!log.private().slice(mark).some(l => l.startsWith('[private] p3-refused')), 'the first use of the id is admitted');
  await expect('replay', () => f.attempt({connectionId: reused}), reason('replay'));
  await expect('header bad', () => f.rawAttempt(Buffer.alloc(1100, 0x41), 1500), reason('header-late-or-bad'));
  await expect('header late (2 s deadline)', () => f.rawAttempt(null), reason('header-late-or-bad'));
  await expect('closed early by the peer', () => f.rawAttempt(null, 100), reason('peer-closed'));
  await f.helperMode('fail');
  await expect('peer-query helper failed', () => f.rawAttempt(header(), 1500), reason('peer-query-failed'));
  await f.helperMode('wrong-pid');
  await expect('peer-query names another process', () => f.rawAttempt(header(), 1500), reason('peer-query-failed'));
  await f.helperMode('slow');
  assert.equal((await f.attempt()).status,200,'a correct kernel proof at 900ms still fits the bounded header admission');
  await f.helperMode('over-budget');
  await expect('peer-query exceeds bounded subdeadline', () => f.rawAttempt(header(), 1750), reason('peer-query-timeout'));
  await f.helperMode('ok');
  const handled = f.state.handled;
  await expect('sidecar closes after hand-off', () => f.attempt({closeAfterSecure: true, http: false}), P3_CLOSED_LINE);
  assert.equal(f.state.handled, handled, 'no request was sent on the closed connection');
  const ok = await f.attempt(); assert.equal(ok.status, 200, 'admission still works after every refusal');
  await f.stop();
  for (const line of log.private()) {assert.match(line, P3_LINK_LINE_PATTERN); assert.match(line, CONTRACT_LINE);
    for (const leak of [...LEAKS, f.socketPath]) assert(!line.includes(leak), 'leaked ' + leak);}
});
