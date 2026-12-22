/** iOS 1112 L3 (box only): one allowlisted, rate-bounded line per refused phone connection, via the REAL ingress.
 *  Synthetic child/helper scripts, synthetic PEM, local UNIX socket. No SDK, tailnet or network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createP3RefusalLog, p3RefusalLine, p3SuppressedLine, P3_REFUSAL_STAGES, P3_REFUSAL_CODES, P3_REFUSAL_BUDGET} from './p3RefusalLog.js';
import {p3IngressFixture} from './p3Ingress.fixture.js';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Every line the ingress may print for a refusal. Nothing else may ever appear. */
const ALLOWED = /^\[private\] p3-refused (?:stage=(?:admission|tls-protocol|sni|alpn|resource) code=ZP-10[1-5]|stage=admission code=ZP-101 reason=(?:peer-query-failed|peer-query-timeout|header-late-or-bad|tag-mismatch|replay|peer-closed)|suppressed=\d+ window=\d+s admission=\d+ tls-protocol=\d+ sni=\d+ alpn=\d+ resource=\d+)$/;
const capture = (t: test.TestContext) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (...a: unknown[]) => {lines.push(a.map(String).join(' '));});
  return {all: lines, refused: () => lines.filter(l => l.includes('p3-refused'))};
};
async function waitFor(check: () => boolean, ms = 3000) {for (let i = 0; i < ms / 20 && !check(); i++) await sleep(20);}

test('L3 stage table is closed: five stages, fixed codes, fixed line shape', () => {
  assert.deepEqual([...P3_REFUSAL_STAGES], ['admission', 'tls-protocol', 'sni', 'alpn', 'resource']);
  assert.deepEqual({...P3_REFUSAL_CODES}, {admission: 'ZP-101', 'tls-protocol': 'ZP-102', sni: 'ZP-103', alpn: 'ZP-104', resource: 'ZP-105'});
  assert(Object.isFrozen(P3_REFUSAL_STAGES) && Object.isFrozen(P3_REFUSAL_CODES));
  for (const stage of P3_REFUSAL_STAGES) assert.equal(p3RefusalLine(stage), `[private] p3-refused stage=${stage} code=${P3_REFUSAL_CODES[stage]}`);
});

test('L3 allowlist: no input outside the five stages can produce or leak a line', t => {
  const probes = ['100.101.102.103', 'fe80::1', 'other.example', 'zeroos.home.arpa', 'tag:foreign', 'CN=Synthetic', 'nodekey:' + 'a'.repeat(64),
    'admission code=ZP-999', 'admission\n[private] forged', 'ADMISSION', ' sni', 'sni ', 'toString', '__proto__', 'constructor', 'hasOwnProperty',
    '', null, undefined, 42, {}, ['sni'], {toString: () => 'sni'}];
  for (const probe of probes) assert.equal(p3RefusalLine(probe), null, String(probe));
  const lines: string[] = [], log = createP3RefusalLog({sink: l => lines.push(l)});
  for (const probe of probes) assert.equal(log.refused(probe), false);
  log.flush(); assert.deepEqual(lines, [], 'dropped input is not even counted as suppressed');
  assert.match(p3SuppressedLine({admission: -1, 'tls-protocol': 1.5, sni: NaN, alpn: 2, resource: 0} as never, 60000), ALLOWED);
});

test('L3 rate cap: at most the budget per window, then one suppressed-count line per window', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const lines: string[] = [], log = createP3RefusalLog({sink: l => lines.push(l)});
  for (let i = 0; i < 25; i++) log.refused('tls-protocol');
  for (let i = 0; i < 5; i++) log.refused('sni');
  assert.equal(lines.length, P3_REFUSAL_BUDGET.lines);
  assert(lines.every(l => l === '[private] p3-refused stage=tls-protocol code=ZP-102'));
  t.mock.timers.tick(P3_REFUSAL_BUDGET.windowMs - 1); assert.equal(lines.length, 20, 'no summary before the window ends');
  t.mock.timers.tick(1);
  assert.equal(lines.at(-1), '[private] p3-refused suppressed=10 window=60s admission=0 tls-protocol=5 sni=5 alpn=0 resource=0');
  // A fresh window logs again; a quiet window prints nothing.
  log.refused('alpn'); assert.equal(lines.at(-1), '[private] p3-refused stage=alpn code=ZP-104'); assert.equal(lines.length, 22);
  t.mock.timers.tick(10 * P3_REFUSAL_BUDGET.windowMs); assert.equal(lines.length, 22);
  // A flood of 10 000 refusals stays bounded: 20 lines + 1 summary per window.
  for (let i = 0; i < 10_000; i++) log.refused('admission');
  t.mock.timers.tick(P3_REFUSAL_BUDGET.windowMs);
  assert.equal(lines.length, 22 + 20 + 1); assert.match(lines.at(-1)!, /suppressed=9980 .*admission=9980/);
  assert(lines.every(l => ALLOWED.test(l)));
  assert.throws(() => createP3RefusalLog({lines: 21})); assert.throws(() => createP3RefusalLog({windowMs: 10}));
  const throwing = createP3RefusalLog({sink: () => {throw Error('sink down');}}); assert.doesNotThrow(() => throwing.refused('sni'));
});

test('L3 real ingress: each refused stage prints exactly its one line; admitted HTTP prints none', async t => {
  const f = await p3IngressFixture(t), log = capture(t);
  const expectOne = async (name: string, c: Parameters<typeof f.attempt>[0], stage: string, reason?: string) => {
    const before = log.refused().length, r = await f.attempt(c);
    await waitFor(() => log.refused().length > before);
    await sleep(50);
    const added = log.refused().slice(before);
    assert.deepEqual(added, [p3RefusalLine(stage, reason)], `${name}: ${JSON.stringify(added)}`);
    return r;
  };
  const ok = await f.attempt(); await sleep(50);
  assert.equal(ok.secure, true); assert.equal(ok.status, 200); assert.equal(f.state.handled, 1); assert.deepEqual(log.refused(), [], 'admitted connection logs nothing');
  // 69169 ZP-101 split: the admission line now carries its closed sub-reason (code unchanged).
  await expectOne('wrong tag', {tag: 'tag:zeroos-phone-srvzzzzzzzzzzzzzzzz'}, 'admission', 'tag-mismatch');
  await expectOne('TLS 1.2 client', {maxVersion: 'TLSv1.2'}, 'tls-protocol');
  await expectOne('wrong SNI', {servername: 'other.example'}, 'sni');
  await expectOne('no SNI', {servername: null}, 'sni');
  await expectOne('no ALPN', {alpn: null}, 'alpn');
  await expectOne('wrong ALPN', {alpn: ['h2']}, 'alpn');
  assert.equal(f.state.handled, 1, 'no refused connection reached the handler');
  // Resource: custody turns invalid; the next connection is refused as 'resource' (the link then fails closed).
  f.state.valid = false;
  await expectOne('custody lost', {}, 'resource');
  await f.stop();
  const all = log.refused();
  assert.equal(all.length, 7);
  for (const line of all) assert.match(line, ALLOWED);
  for (const leak of ['other.example', 'zeroos.home.arpa', 'h2', 'srvzzzz', 'nodekey', 'nSynthetic', 'Synthetic', f.socketPath, '127.0.0.1'])
    assert(!all.some(l => l.includes(leak)), 'leaked ' + leak);
});
