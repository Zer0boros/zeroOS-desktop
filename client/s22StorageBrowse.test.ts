import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) } });
const { useZeroOS } = await import('../src/lib/zeroos/store/index.ts');
const info = (p: string) => ({ path: p, status: 'available', hasMarker: true, presentDirs: [], missingDirs: [], hasForeignEntries: false, usage: null });
const configured = { path: '/synthetic/current', identity: 'observed-root', populated: true, info: info('/synthetic/current') };
function transport(t: TestContext, handler: (url: string, options?: RequestInit) => unknown) {
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, options?: RequestInit) => new Response(JSON.stringify(await handler(String(url), options))));
}

test('read-only observation supersedes empty/stale cache and never creates', async t => {
  useZeroOS.setState({ dataRootPath: '', dataRootInfo: null });
  const calls: string[] = [];
  transport(t, (url, opts) => { calls.push(url); assert.equal(opts?.method, undefined); return { ok: true, data: configured }; });
  assert.deepEqual(await useZeroOS.getState().refreshDataRoot(), configured.info);
  assert.equal(useZeroOS.getState().dataRootPath, configured.path);
  assert.equal(calls.length, 1); assert.match(calls[0], /\/configured$/);
});

test('failed configured observation does not initialize a root', async t => {
  useZeroOS.setState({ dataRootPath: '/cached' });
  transport(t, (_url, options) => { assert.equal(options?.method, undefined); return { ok: false, error: { message: 'unavailable' } }; });
  assert.equal(await useZeroOS.getState().refreshDataRoot(), null);
  assert.equal(useZeroOS.getState().dataRootPath, '/cached');
});

test('adoption binds observed identity and truthfully describes retained data', async t => {
  const writes: unknown[] = [];
  transport(t, (url, options) => {
    if (url.endsWith('/configured')) return { ok: true, data: configured };
    if (url.includes('/status')) return { ok: true, data: { ...info('/synthetic/adopt'), configuredIdentity: configured.identity, configuredPath: configured.path, current: false, currentPopulated: true } };
    assert.match(url, /\/adopt$/); writes.push(JSON.parse(String(options?.body))); return { ok: true, data: info('/synthetic/adopt') };
  });
  const result = await useZeroOS.getState().useDataLocation('/synthetic/adopt', 'adopt', configured.identity);
  assert.equal(result.ok, true); assert.match(result.message ?? '', /Previous data remains at \/synthetic\/current; no data was moved/);
  assert.deepEqual(writes, [{ path: '/synthetic/adopt', expectedConfiguredIdentity: configured.identity }]);
});

test('stale identity or populated-root create cannot mutate or restart', async t => {
  let writes = 0;
  transport(t, (url, options) => {
    if (options?.method === 'POST') writes++;
    return { ok: true, data: url.endsWith('/configured') ? configured : { ...info('/synthetic/empty'), hasMarker: false, configuredIdentity: configured.identity, current: false, currentPopulated: true } };
  });
  assert.equal((await useZeroOS.getState().useDataLocation('/synthetic/empty', 'move', 'stale')).ok, false);
  assert.equal((await useZeroOS.getState().useDataLocation('/synthetic/empty', 'create', 'stale')).ok, false);
  assert.equal((await useZeroOS.getState().useDataLocation('/synthetic/empty', 'create', configured.identity)).ok, false);
  assert.equal(writes, 0);
});
