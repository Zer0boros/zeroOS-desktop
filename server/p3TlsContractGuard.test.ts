/** iOS 1112 L3.3 guard: the phone ingress stays TLS 1.3-only with ALPN http/1.1 REQUIRED. No relaxation.
 *  Behavioural, against the real ingress (synthetic child/helper/PEM, local UNIX socket; no network). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {P3_TLS_MINIMUM} from './p3UnixIngress.js';
import {p3IngressFixture} from './p3Ingress.fixture.js';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test('guard: TLS 1.3 + ALPN http/1.1 is the only admitted contract', async t => {
  assert.equal(P3_TLS_MINIMUM, 'TLSv1.3');
  const f = await p3IngressFixture(t);
  t.mock.method(console, 'log', () => {});
  const ok = await f.attempt();
  assert.deepEqual(ok, {secure: true, status: 200, protocol: 'TLSv1.3', alpn: 'http/1.1'});
  for (const [name, c] of [
    ['TLS 1.2 client', {maxVersion: 'TLSv1.2'}],
    ['TLS 1.2 client without ALPN', {maxVersion: 'TLSv1.2', alpn: null}],
    ['no ALPN', {alpn: null}],
    ['wrong ALPN h2', {alpn: ['h2']}],
    ['wrong ALPN http/1.0', {alpn: ['http/1.0']}],
  ] as const) {
    const r = await f.attempt(c as Parameters<typeof f.attempt>[0]); await sleep(20);
    assert.equal(r.status, null, `${name}: no HTTP response`);
    if (r.secure) assert.equal(r.protocol, 'TLSv1.3', `${name}: never below TLS 1.3`);
  }
  assert.equal(f.state.handled, 1, 'only the TLS 1.3 + http/1.1 connection reached the handler');
  await f.stop();
});

test('guard: ingress source keeps the strict TLS options (no lower version, no optional ALPN)', () => {
  const source = readFileSync(new URL('./p3UnixIngress.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /TLSv1(?:\.[012])?['"]/, 'no TLS 1.0-1.2 literal');
  assert.doesNotMatch(source, /maxVersion|ALPNCallback|rejectUnauthorized|allowHalfOpen/, 'no relaxation hooks');
  assert.equal(source.match(/minVersion: P3_TLS_MINIMUM/g)?.length, 2, 'socket and secure context both pin the minimum');
  assert.match(source, /ALPNProtocols: \['http\/1\.1'\]/);
  assert.match(source, /socket\.alpnProtocol !== 'http\/1\.1'/);
  assert.match(source, /socket\.getProtocol\(\) !== 'TLSv1\.3'/);
});
