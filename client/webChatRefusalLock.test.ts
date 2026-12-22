import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { elements, harness, settle, words } from './phase2dUiHarness.ts';
import { Input } from '../src/components/ui/input.tsx';

/**
 * WEB-REFUSAL-LOCK-01: a definite server refusal of a chat action (409 PROJECT_ARCHIVED or CODING_CONTROL_REFUSED,
 * proven pre-write on the server) with nothing unsaved no longer locks the zeroOS web chat list. Every other failure keeps
 * the existing durability protection. Real store and durability; simulated Supervisor responses only.
 */
const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
} });
const [studio, { useZeroOS }, { conversationDurability }, { SaveNotice }, { RecentlyDeletedView }, { HistoryView }] = await Promise.all([
  import('../src/lib/zeroos/studioAccess.ts'), import('../src/lib/zeroos/store/index.ts'),
  import('../src/lib/zeroos/conversationApi.ts'), import('../src/components/zeroos/ConversationSaveNotice.tsx'),
  import('../src/components/zeroos/RecentlyDeletedView.tsx'), import('../src/components/zeroos/workspace.tsx'),
]);
type Scope = 'user' | 'advanced' | 'admin';
const now = Date.now();
const msg = (id: string) => [{ id: `${id}-m`, role: 'user' as const, content: 'synthetic', createdAt: now }];
const rows = () => [
  { id: 'gone', title: 'Expired synthetic', createdAt: now, updatedAt: now, state: 'deleted' as const, deletedAt: now - 31 * 864e5, purgeAfter: now - 864e5, beforeDeleteState: 'active' as const, messages: msg('gone') },
  { id: 'busy', title: 'Busy synthetic', createdAt: now, updatedAt: now, state: 'active' as const, messages: msg('busy') },
  { id: 'other', title: 'Other synthetic', createdAt: now, updatedAt: now, state: 'active' as const, messages: msg('other') },
];
const revisions: Record<Scope, number> = { user: 5, advanced: 5, admin: 5 };
const workspace = (scope: Scope) => ({ schemaVersion: 5 as const, access: scope, revision: revisions[scope], currentId: 'other', savedAt: now, conversations: rows() });
type Reply = { status: number; body: unknown } | 'network' | 'pause-then-409' | 'adopt-then-409' | 'pending-save-then-409' | 'hang';
let releaseHang: (() => void) | null = null;
let transitionReply: Reply | null = null;
let saveReply: Reply | null = null;
const calls: string[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const eligible409 = () => json(409, { ok: false, error: { code: 'PROJECT_ARCHIVED', message: 'Recovery deadline passed; pending permanent deletion.' } });
async function respond(reply: Reply, scope: Scope): Promise<Response> {
  if (reply === 'network') throw new TypeError('Failed to fetch');
  if (reply === 'pause-then-409') { studio.pauseStudioContent(); return eligible409(); }
  // Guard probes: another durability event happens while the eligible refusal is in flight.
  if (reply === 'adopt-then-409') { transitionReply = null; await useZeroOS.getState().hydrateConversations(scope); return eligible409(); }
  if (reply === 'pending-save-then-409') {
    saveReply = 'hang';
    void conversationDurability.save(scope, [...rows(), { id: 'draft', title: 'Unsaved synthetic', createdAt: now, updatedAt: now, messages: msg('draft') }], 'draft');
    await Promise.resolve(); return eligible409();
  }
  if (reply === 'hang') { await new Promise<void>(resolve => { releaseHang = resolve; }); throw new TypeError('Failed to fetch'); }
  return json(reply.status, reply.body);
}
globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.pathname.endsWith('/session')) return new Response('{}', { status: 200 });
  if (url.pathname.endsWith('/health')) return json(200, { ok: true, service: 'zeroos-supervisor-api' });
  if (url.pathname.includes('/identity/context')) return json(200, { data: { status: 'ready', context: { account: 'studio', sessionId: 's1', context: 'admin', writer: 'ok', subcontexts: { content: true, admin: true } } } });
  if (url.pathname.endsWith('/purge-clock')) return json(200, { ok: true, data: { confirmationRequired: false, fault: null } });
  const scope = (url.searchParams.get('access') ?? (init.body ? (JSON.parse(String(init.body)) as { access?: Scope }).access : 'admin')) as Scope;
  calls.push(`${init.method ?? 'GET'} ${url.pathname}${url.searchParams.get('view') ? '?view=' + url.searchParams.get('view') : ''}`);
  if (url.pathname === '/conversations' && url.searchParams.get('view') === 'archived')
    return json(200, { ok: true, data: { workspace: { ...workspace(scope), conversations: [] } } });
  if (url.pathname === '/conversations' && url.searchParams.get('view') === 'deleted')
    return json(200, { ok: true, data: { workspace: { ...workspace(scope), conversations: rows().filter(r => r.state === 'deleted').map(r => ({ ...r, effectiveState: 'deleted' })) } } });
  if (url.pathname === '/conversations') return json(200, { ok: true, data: { exists: true, workspace: workspace(scope) } });
  if (url.pathname === '/conversations/save' && saveReply) return respond(saveReply, scope);
  if (/^\/conversations\/(archive|delete|restore)$/.test(url.pathname)) {
    if (transitionReply) return respond(transitionReply, scope);
    revisions[scope]++; return json(200, { ok: true, data: { workspace: workspace(scope) } });
  }
  return json(200, { ok: true, data: {} });
}) as typeof fetch;

async function fresh(scope: Scope) {
  await studio.revalidateStudioAccess();
  assert.equal(studio.studioAccess.get().phase, 'allowed');
  transitionReply = null; saveReply = null;
  useZeroOS.setState({ access: scope });
  if (conversationDurability.get(scope).status !== 'loading') await conversationDurability.resolve(scope, async () => workspace(scope));
  assert.equal(await useZeroOS.getState().hydrateConversations(scope), true, 'starts from an adopted canonical workspace');
  assert.equal(conversationDurability.protected(scope), false);
  calls.length = 0;
}
const refusal = (code: string, message: string): Reply => ({ status: 409, body: { ok: false, error: { code, message } } });
const notice = (scope: Scope) => renderToStaticMarkup(React.createElement(SaveNotice, {
  state: conversationDurability.get(scope), onExport: () => {}, onLoad: () => {}, onDiscard: () => {} }));
const EXPIRED = 'Recovery deadline passed; pending permanent deletion.';

test('definite PROJECT_ARCHIVED refusal of Restore keeps the list usable and the reason visible', async () => {
  await fresh('user');
  transitionReply = refusal('PROJECT_ARCHIVED', EXPIRED);
  assert.equal(await useZeroOS.getState().transitionConversation('gone', 'active', 'user'), false);
  const state = conversationDurability.get('user');
  assert.equal(state.status, 'saved');
  assert.equal(conversationDurability.protected('user'), false);
  const banner = notice('user');
  assert.match(banner, /role="status"/);
  assert.ok(banner.includes(EXPIRED), banner);
  assert.doesNotMatch(banner, /Load server version/);
  transitionReply = null; calls.length = 0;
  assert.equal(await useZeroOS.getState().hydrateConversations('user'), true, 'a later refresh is adopted');
  assert.equal(await useZeroOS.getState().transitionConversation('other', 'archived', 'user'), true, 'another chat action works');
  assert.deepEqual(calls, ['GET /conversations', 'POST /conversations/archive']);
  assert.ok(!notice('user').includes(EXPIRED), 'the reason clears after the next successful action');
});

test('definite CODING_CONTROL_REFUSED refusal of the sidebar Delete keeps the chat and the list usable', async () => {
  await fresh('advanced');
  transitionReply = refusal('CODING_CONTROL_REFUSED', 'Linked Coding work is active.');
  await useZeroOS.getState().deleteConversation('busy');
  assert.ok(useZeroOS.getState().conversations.some(c => c.id === 'busy' && c.state !== 'deleted'), 'the chat stays');
  assert.equal(conversationDurability.protected('advanced'), false);
  assert.ok(notice('advanced').includes('Linked Coding work is active.'));
  transitionReply = null;
  assert.equal(await useZeroOS.getState().hydrateConversations('advanced'), true);
});

test('Recently Deleted keeps the 30-day guidance and can try again without a reload', async () => {
  await fresh('admin');
  transitionReply = refusal('PROJECT_ARCHIVED', EXPIRED);
  const ui = harness(RecentlyDeletedView);
  try {
    ui.render(); ui.flush(); await settle();
    const press = async () => {
      const action = elements(ui.render()).find(item => item.props.onClick && words(item.props.children) === 'Restore chat');
      assert.ok(action); action.props.onClick?.(); await settle();
    };
    await press();
    assert.ok(words(ui.render()).includes('This chat was deleted more than 30 days ago.'), words(ui.render()));
    calls.length = 0;
    await press();
    assert.ok(calls.includes('POST /conversations/restore'), 'the second attempt reaches the server instead of a refresh refusal');
    assert.doesNotMatch(words(ui.render()), /could not be refreshed safely/);
  } finally { ui.restore(); }
});

for (const [name, reply, status] of [
  ['stale revision 409 CONVERSATION_CONFLICT', refusal('CONVERSATION_CONFLICT', 'This workspace changed on the server. Export your unsaved copy before loading the server version.'), 'conflict'],
  ['400 CONVERSATION_SAVE_FAILED (ambiguous, includes write failures)', { status: 400, body: { ok: false, error: { code: 'CONVERSATION_SAVE_FAILED', message: 'Confirm the computer clock in Recently Deleted before deciding recovery expiry.' } } }, 'error'],
  ['409 without a code', { status: 409, body: { ok: false, error: { message: 'Content access changed; response discarded.' } } }, 'conflict'],
  ['500 server fault', { status: 500, body: { ok: false, error: { code: 'PROJECT_ARCHIVED', message: 'Internal failure' } } }, 'error'],
  ['network error', 'network', 'error'],
  ['identity change while the refusal was in flight', 'pause-then-409', 'conflict'],
] as const) {
  test(`protection kept: ${name} still locks exactly as before`, async () => {
    await fresh('user');
    transitionReply = reply as Reply;
    assert.equal(await useZeroOS.getState().transitionConversation('gone', 'active', 'user'), false);
    assert.equal(conversationDurability.get('user').status, status);
    assert.equal(conversationDurability.protected('user'), true);
  });
}

test('protection kept: with unsaved local work no chat action is sent and the work is retained', async () => {
  await fresh('advanced');
  saveReply = 'network';
  await conversationDurability.save('advanced', [...rows(), { id: 'draft', title: 'Unsaved synthetic', createdAt: now, updatedAt: now, messages: msg('draft') }], 'draft');
  assert.ok(conversationDurability.get('advanced').candidate, 'an unsaved candidate exists');
  calls.length = 0; transitionReply = refusal('PROJECT_ARCHIVED', EXPIRED);
  assert.equal(await useZeroOS.getState().transitionConversation('other', 'archived', 'advanced'), false);
  assert.ok(!calls.some(c => c.startsWith('POST /conversations/archive')), 'nothing sent');
  assert.ok(conversationDurability.get('advanced').candidate, 'unsaved work retained');
  assert.equal(conversationDurability.protected('advanced'), true);
});

test('Recently Deleted shows another definite refusal as its own reason instead of a reload hint', async () => {
  await fresh('admin');
  transitionReply = refusal('PROJECT_ARCHIVED', 'Restore the parent Project explicitly before changing this chat.');
  const ui = harness(RecentlyDeletedView);
  try {
    ui.render(); ui.flush(); await settle();
    const action = elements(ui.render()).find(item => item.props.onClick && words(item.props.children) === 'Restore chat');
    assert.ok(action); action.props.onClick?.(); await settle();
    const text = words(ui.render());
    assert.ok(text.includes('Restore the parent Project explicitly before changing this chat.'), text);
    assert.doesNotMatch(text, /Reload its current state/);
    assert.equal(conversationDurability.protected('admin'), false);
  } finally { ui.restore(); }
});

for (const [name, reply] of [
  ['a refresh adopted while the refusal was in flight', 'adopt-then-409'],
  ['a save still pending when the refusal arrived', 'pending-save-then-409'],
] as const) {
  test(`guard kept: ${name} still locks even for an eligible refusal`, async () => {
    await fresh('advanced');
    transitionReply = reply;
    assert.equal(await useZeroOS.getState().transitionConversation('gone', 'active', 'advanced'), false);
    assert.equal(conversationDurability.get('advanced').status, 'conflict');
    assert.equal(conversationDurability.protected('advanced'), true);
    if (reply === 'pending-save-then-409') assert.ok(conversationDurability.get('advanced').candidate, 'the pending unsaved work is kept');
    releaseHang?.(); releaseHang = null; await settle();
  });
}

test('B1: an earlier refusal is never shown for a later, different failure', async () => {
  await fresh('admin');
  transitionReply = refusal('CODING_CONTROL_REFUSED', 'Linked Coding work is active.');
  await useZeroOS.getState().deleteConversation('busy');
  assert.ok(notice('admin').includes('Linked Coding work is active.'));
  transitionReply = { status: 400, body: { ok: false, error: { code: 'CONVERSATION_SAVE_FAILED', message: 'Confirm the computer clock in Recently Deleted before deciding recovery expiry.' } } };
  const ui = harness(HistoryView);
  try {
    let tree = ui.render(); ui.flush();
    const search = elements(tree).find(item => item.type === Input);
    assert.ok(search);
    (search.props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: 'synthetic' } });
    tree = ui.render(); ui.flush(); await settle(); tree = ui.render();
    const action = elements(tree).find(item => item.props.onClick && words(item.props.children) === 'Restore');
    assert.ok(action, 'Search offers Restore for the deleted synthetic chat');
    action.props.onClick?.(); await settle();
    const text = words(ui.render());
    assert.match(text, /Restore is paused because the clock on this computer/);
    assert.doesNotMatch(text, /Linked Coding work is active/);
  } finally { ui.restore(); }
});

test('B2: the reason stays visible while a retained recovery copy notice is showing', async () => {
  await fresh('user');
  saveReply = 'network';
  await conversationDurability.save('user', [...rows(), { id: 'draft', title: 'Unsaved synthetic', createdAt: now, updatedAt: now, messages: msg('draft') }], 'draft');
  saveReply = null;
  await conversationDurability.resolve('user', async () => workspace('user'));
  assert.ok(conversationDurability.get('user').recovery, 'a previous recovery copy is retained');
  assert.equal(await useZeroOS.getState().hydrateConversations('user'), true);
  transitionReply = refusal('CODING_CONTROL_REFUSED', 'Linked Coding work is active.');
  useZeroOS.setState({ access: 'user' });
  await useZeroOS.getState().deleteConversation('busy');
  assert.equal(conversationDurability.protected('user'), false);
  const banner = notice('user');
  assert.ok(banner.includes('Linked Coding work is active.'), banner);
  assert.match(banner, /previous recovery copy/);
});

test('R1: an action stopped in the browser before sending never shows an older refusal; a fresh refusal still shows', async () => {
  await fresh('admin');
  transitionReply = refusal('CODING_CONTROL_REFUSED', 'Linked Coding work is active.');
  await useZeroOS.getState().deleteConversation('busy');
  assert.ok(notice('admin').includes('Linked Coding work is active.'));
  const end = conversationDurability.attachGeneration('admin'); // a reply is now running, so the next action is not sent
  const ui = harness(HistoryView);
  const archive = async () => {
    let tree = ui.render(); ui.flush();
    const search = elements(tree).find(item => item.type === Input);
    assert.ok(search);
    (search.props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: 'Other synthetic' } });
    tree = ui.render(); ui.flush(); await settle(); tree = ui.render();
    const action = elements(tree).find(item => item.props.onClick && words(item.props.children) === 'Archive');
    assert.ok(action, 'Search offers Archive for the other active synthetic chat');
    action.props.onClick?.(); await settle();
    return words(ui.render());
  };
  try {
    calls.length = 0;
    const blocked = await archive();
    assert.ok(!calls.some(c => c.startsWith('POST ')), 'nothing sent while the reply runs');
    assert.match(blocked, /The chat state did not change/);
    assert.doesNotMatch(blocked, /Linked Coding work is active/);
    assert.equal(conversationDurability.get('admin').refusal ?? '', '', 'the older reason is gone from the store as well');
    end();
    transitionReply = refusal('PROJECT_ARCHIVED', 'Restore the parent Project explicitly before changing this chat.');
    calls.length = 0;
    const fresh = await archive();
    assert.ok(calls.includes('POST /conversations/archive'), 'the next action reaches the server');
    assert.match(fresh, /Restore the parent Project explicitly before changing this chat\./);
    assert.doesNotMatch(fresh, /Linked Coding work is active|The chat state did not change/);
    assert.equal(conversationDurability.protected('admin'), false);
  } finally { end(); ui.restore(); }
});
