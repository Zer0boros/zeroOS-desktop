// RB3 fix B6 (Owner t1095s3612 + auditor): while a tab-return access recheck runs, the page stays
// rendered but nothing goes out: 'checking' is never allowed, content requests are refused before
// they reach the network, Send is disabled, and the admin answer of every recheck is used fresh.
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import type { ReactElement } from 'react';
import { elements, harness } from './phase2dUiHarness.ts';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, innerHeight: 800,
  addEventListener: () => {}, removeEventListener: () => {},
} });
const [studio, { useZeroOS }, { Composer }, { identityChipWhere }] = await Promise.all([
  import('../src/lib/zeroos/studioAccess.ts'), import('../src/lib/zeroos/store/index.ts'),
  import('../src/components/zeroos/Composer.tsx'), import('../src/components/zeroos/RoleSwitcher.tsx'),
]);

const previousFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = previousFetch; });
let sessionId='s1';
let admin = true;
let contextStatus = 200;
const network: string[] = [];
function identity() {
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input instanceof Request ? input.url : input); network.push(url);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/session')) return new Response('{}', { status: 200 });
    if (url.endsWith('/health')) return json(200, { ok: true, service: 'zeroos-supervisor-api' });
    if (url.includes('/identity/context')) return contextStatus === 401
      ? json(401, { code: 'ZEROOS-IDENTITY-001' })
      : json(200, { data: { status: 'ready', context: { account: 'studio', sessionId, context: admin ? 'admin' : 'user', writer: 'ok', subcontexts: { content: true, admin } } } });
    return json(200, { ok: true, data: {} });
  }) as typeof fetch;
}
async function allowed() {
  admin = true; contextStatus = 200; identity();
  await studio.revalidateStudioAccess();
  assert.equal(studio.studioAccess.get().phase, 'allowed');
}

test("B6 'checking' is never treated as allowed", async () => {
  await allowed();
  assert.equal(studio.studioContentAllowed(), true);
  studio.pauseStudioContent();
  assert.equal(studio.studioAccess.get().phase, 'checking');
  assert.equal(studio.studioContentAllowed(), false);
});

test('B6 no content request goes out while the recheck is pending (the fence refuses before the network)', async () => {
  await allowed();
  const target = { fetch: globalThis.fetch };
  const restore = studio.observeStudioFetch(target);
  try {
    studio.pauseStudioContent();
    network.length = 0;
    for (const [method, url] of [['GET', 'http://127.0.0.1:8787/assets/asset_1/file'], ['POST', 'http://127.0.0.1:8787/chat'], ['GET', 'http://127.0.0.1:8787/conversations']]) {
      await assert.rejects(target.fetch(url, { method }), (error: { status?: number }) => error.status === 403, `${method} ${url} refused while checking`);
    }
    assert.deepEqual(network, [], 'no content request reached the network while checking');
    await target.fetch('http://127.0.0.1:8787/health');
    assert.deepEqual(network, ['http://127.0.0.1:8787/health'], 'the access check itself still runs');
  } finally { restore(); }
});

test('B6 Send is disabled (and Enter does nothing) while the recheck is pending, enabled again once allowed', async () => {
  await allowed();
  useZeroOS.setState({ nav: 'chat', capability: 'auto', sending: false, currentId: '', reasoningChats: {} });
  const sent: string[] = [];
  const view = harness(() => Composer({ onSend: text => { sent.push(text); return true; } }));
  const send = () => elements(view.render()).find(e => e.props['aria-label'] === 'Send') as ReactElement<{ disabled?: boolean; onClick?: () => void }>;
  const textarea = () => elements(view.render()).find(e => { const props = e.props as Record<string, unknown>; return props.rows === 1 && typeof props.onKeyDown === 'function'; }) as ReactElement<{ onChange: (e: unknown) => void; onKeyDown: (e: unknown) => void }>;
  try {
    const field = { value: 'hello', style: {} as Record<string, string>, scrollHeight: 20 };
    textarea().props.onChange({ target: field, currentTarget: field });
    assert.equal(send().props.disabled, false, 'baseline: allowed + text enables Send');
    studio.pauseStudioContent();
    assert.equal(send().props.disabled, true, 'Send is disabled while checking');
    send().props.onClick?.();
    textarea().props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault() {} });
    assert.deepEqual(sent, [], 'nothing is sent while checking');
    await studio.revalidateStudioAccess();
    assert.equal(send().props.disabled, false, 'Send returns once the recheck answers allowed');
  } finally { view.restore(); }
});

test('B6 an admin change is picked up by the recheck (admin rights are never cached)', async () => {
  await allowed();
  assert.equal(studio.studioAccess.get().admin, true);
  assert.match(identityChipWhere(true, studio.studioAccess.get()), /administration available/i);
  studio.pauseStudioContent();
  assert.doesNotMatch(identityChipWhere(true, studio.studioAccess.get()), /administration available/i, 'admin is not claimed while checking');
  admin = false;
  await studio.revalidateStudioAccess();
  assert.equal(studio.studioAccess.get().phase, 'allowed');
  assert.equal(studio.studioAccess.get().admin, false, 'the fresh answer removes admin');
  assert.doesNotMatch(identityChipWhere(true, studio.studioAccess.get()), /administration available/i);
});

test('B6 a signed-out answer to the recheck is not allowed (blocks at once)', async () => {
  await allowed();
  studio.pauseStudioContent();
  contextStatus = 401;
  await studio.revalidateStudioAccess();
  assert.equal(studio.studioAccess.get().phase, 'no-session');
  assert.equal(studio.studioContentAllowed(), false);
});

test('ordinary draft survives same-account navigation/remount but never another session or persistent storage',async()=>{
 await allowed();useZeroOS.setState({nav:'chat',currentId:'draft-custody',access:'user',sending:false});
 const mount=()=>harness(()=>Composer({onSend:()=>false}));const field=(view:ReturnType<typeof mount>)=>elements(view.render()).find(e=>(e.props as any).rows===1) as ReactElement<any>;
 let view=mount();const input={value:'private unsent witness',style:{},scrollHeight:20};field(view).props.onChange({target:input,currentTarget:input});view.restore();
 useZeroOS.setState({nav:'memory'});useZeroOS.setState({nav:'chat'});view=mount();assert.equal(field(view).props.value,'private unsent witness');view.restore();
 assert.ok(![...values.values()].some(value=>value.includes('private unsent witness')),'draft never enters browser persistence');
 sessionId='s2';await studio.revalidateStudioAccess();view=mount();assert.equal(field(view).props.value,'');view.restore();sessionId='s1';await studio.revalidateStudioAccess();view=mount();assert.equal(field(view).props.value,'','returning to a prior session cannot revive discarded custody');view.restore();
});
