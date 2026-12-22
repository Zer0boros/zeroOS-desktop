import assert from 'node:assert/strict';
import test from 'node:test';
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
const { useZeroOS } = await import('../src/lib/zeroos/store/index.ts');
const info = (root: string) => ({ configuredIdentity: 'fixture-identity', configuredPath: '/fixture/old', current: false, currentPopulated: true, path: root, status: 'available', hasMarker: true, presentDirs: [], missingDirs: [], hasForeignEntries: false, usage: null });

test('published relocation warning updates client authority and displays retained-copy status', async t => {
  useZeroOS.setState({ dataRootPath: '/fixture/old' });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => new Response(JSON.stringify({ ok: true, data: String(input).endsWith('/configured') ? { path: '/fixture/old', identity: 'fixture-identity', populated: true, info: info('/fixture/old') } : String(input).includes('/status') ? info('/fixture/new') : { ...info('/fixture/new'), relocation: { previousRoot: '/fixture/old', message: 'New root active; previous copy retained.', warning: 'Reporting unavailable.' } } })));
  const result = await useZeroOS.getState().useDataLocation('/fixture/new', 'move', 'fixture-identity');
  assert.equal(result.ok, true);
  assert.equal(useZeroOS.getState().dataRootPath, '/fixture/new');
  assert.match(result.message ?? '', /New root active; previous copy retained.*Reporting unavailable/);
});

test('prepublication failure leaves client authority unchanged and exposes the failure', async t => {
  useZeroOS.setState({ dataRootPath: '/fixture/old' });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).endsWith('/configured') ? { ok: true, data: { path: '/fixture/old', identity: 'fixture-identity', populated: true, info: info('/fixture/old') } } : String(input).includes('/status') ? { ok: true, data: info('/fixture/new') } : { ok: false, error: { code: 'MOVE_COPY_FAILED', message: 'Nested copy incomplete; source unchanged.' } })));
  const result = await useZeroOS.getState().useDataLocation('/fixture/new', 'move', 'fixture-identity');
  assert.equal(result.ok, false);
  assert.equal(useZeroOS.getState().dataRootPath, '/fixture/old');
  assert.match(result.message ?? '', /Nested copy incomplete/);
});

test('unfinished relocation status blocks client adoption before mutation', async t => {
  useZeroOS.setState({ dataRootPath: '/fixture/old' });
  let mutations = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') mutations += 1;
    if (String(input).endsWith('/configured')) return new Response(JSON.stringify({ ok: true, data: { path: '/fixture/old', identity: 'fixture-identity', populated: true, info: info('/fixture/old') } }));
    return new Response(JSON.stringify({ ok: true, data: { ...info('/fixture/partial'), relocationState: 'incomplete' } }));
  });
  const result = await useZeroOS.getState().useDataLocation('/fixture/partial', 'adopt', 'fixture-identity');
  assert.equal(result.ok, false);
  assert.equal(mutations, 0);
  assert.equal(useZeroOS.getState().dataRootPath, '/fixture/old');
  assert.match(result.message ?? '', /unfinished data-root relocation/);
});
