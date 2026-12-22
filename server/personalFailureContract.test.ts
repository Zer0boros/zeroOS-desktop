import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';
// Next6 Step02: actual signed private handler + actual client; no sockets/services/browser.
import assert from 'node:assert/strict';
import test, { mock, type TestContext } from 'node:test';
import { PersonalClient } from '../client/personalClient.js';
mock.module('./supervisor.js', { namedExports: { canAcceptAIRequests: () => false, beginAIRequest: () => false, endAIRequest: () => {} } });
const { privateListenerFixture } = await import('./privateListener.fixture.js');
const { PRIVATE_ORIGIN } = await import('./privateRequestGuard.js');
async function composed(t: TestContext) {
 const f = await privateListenerFixture(t, {}, async () => ({ ok: true, text: 'Must not run while not ready' })); await f.enroll();
 const key = { privateKey: await crypto.subtle.importKey('jwk', f.keys.privateKey.export({ format: 'jwk' }) as JsonWebKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']), publicKey: await crypto.subtle.importKey('jwk', f.keys.publicKey.export({ format: 'jwk' }) as JsonWebKey, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']) };
 const transport = { override: null as null | ((target: string, init: RequestInit) => Promise<Response | undefined>), calls: [] as string[] };
 const fetcher: typeof fetch = async (url, init = {}) => {
  const u = new URL(String(url)); assert.equal(u.origin, PRIVATE_ORIGIN); const target = u.pathname + u.search; transport.calls.push(target);
  const special = await transport.override?.(target, init); if (special) return special;
  const response = await f.request(init.method ?? 'GET', target, init.body ? JSON.parse(String(init.body)) : {}, Object.fromEntries(new Headers(init.headers)), false, init.signal ?? undefined);
  return new Response(response.text, { status: response.status, headers: response.headers });
 };
 const client = new PersonalClient(fetcher,LEGACY_PRIVATE_ORIGIN); await client.useBrowserKey(key); client.acceptSession(f.getSessionId()); t.after(() => client.clear());
 return { f, client, transport };
}
const kind = (value: unknown) => (value as { kind?: string }).kind;
test('Next6 real handler generic proof refusal becomes typed access failure, never account details', async t => {
 const { f, client, transport } = await composed(t);
 transport.override = async (target, init) => {
  const r = await f.request('GET', target, {}, { ...Object.fromEntries(new Headers(init.headers)), 'x-zeroos-proof': 'invalid' });
  assert.equal(r.status, 401); assert.deepEqual(r.value, { ok: false, code: 'ZEROOS-IDENTITY-001', error: { message: 'Sign in again.' } });
  return new Response(r.text, { status: r.status });
 };
 await assert.rejects(client.read('/context'), e => { assert.equal(kind(e), 'access'); assert.doesNotMatch((e as Error).message, /expired|blocked|offline|reach/); return true; }); assert.equal(client.signedIn, false);
});
test('Next6 real handler recovery after transport/malformed response requires fresh signed context', async t => {
 const { f, client, transport } = await composed(t); const first = await client.read('/context'); assert.equal(first.sessionId, f.getSessionId());
 transport.override = async () => { throw Error('SYNTHETIC_TRANSPORT_DETAIL'); };
 await assert.rejects(client.read('/projects'), e => { assert.equal(kind(e), 'transport'); return true; }); assert.equal(client.signedIn, true);
 transport.override = async (target, init) => { const r = await f.request('GET', target, {}, Object.fromEntries(new Headers(init.headers))); assert.equal(r.status, 200); return new Response('{', { status: 200 }); };
 await assert.rejects(client.read('/context'), e => { assert.equal(kind(e), 'malformed'); return true; }); assert.equal(client.signedIn, true);
 transport.override = null; assert.equal((await client.read('/context')).sessionId, first.sessionId);
 await assert.rejects(client.write('/chat', { requestId: 'not_ready', conversationId: 'none', userMessageId: 'none' }), e => { assert.equal(kind(e), 'operation'); assert.equal((e as { code?: string }).code, 'PERSONAL_NOT_READY'); return true; }); assert.equal(client.signedIn, true);
 await client.write('/logout', {});
 await assert.rejects(client.read('/context'), e => { assert.equal(kind(e), 'access'); return true; }); assert.equal(client.signedIn, false);
});
test('Next6 delayed real signed request after server revocation cannot return private data', async t => {
 const { f, client, transport } = await composed(t); let release!: () => void, entered!: () => void; const gate = new Promise<void>(r => release = r), ready = new Promise<void>(r => entered = r);
 transport.override = async () => { entered(); await gate; return undefined; };
 const pending = client.read('/projects'); const checked = assert.rejects(pending, e => { assert.equal(kind(e), 'access'); return true; });
 await ready; assert.equal((await f.request('POST', '/logout', {}, {}, true)).status, 200); release(); await checked; assert.equal(client.signedIn, false); assert.deepEqual(transport.calls, ['/projects']);
});
test('Next6 actual old403 response arriving after new login cannot clear the new projection', async t => {
 const { f, client, transport } = await composed(t); let release!: () => void, entered!: () => void; const gate = new Promise<void>(r => release = r), ready = new Promise<void>(r => entered = r);
 transport.override = async target => { const denied = await f.request('GET', target, {}, { 'x-zeroos-proof': 'invalid' }); assert.equal(denied.status, 401); entered(); await gate; return new Response(denied.text, { status: 403 }); };
 const pending = client.read('/context'); const checked = assert.rejects(pending, e => { assert.equal(kind(e), 'session-changed'); return true; });
 await ready; await f.enroll(); client.acceptSession(f.getSessionId()); release(); await checked; assert.equal(client.signedIn, true);
 transport.override = null; assert.equal((await client.read('/context')).sessionId, f.getSessionId());
});
