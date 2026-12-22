import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const wsA = 'ws_11111111-1111-4111-8111-111111111111';
const wsB = 'ws_22222222-2222-4222-8222-222222222222';
const wtA = 'wt_33333333-3333-4333-8333-333333333333';
const wtB = 'wt_44444444-4444-4444-8444-444444444444';
const ceA = 'ce_55555555-5555-4555-8555-555555555555';
const ceB = 'ce_66666666-6666-4666-8666-666666666666';
const newThread = 'wt_77777777-7777-4777-8777-777777777777';
const ps = 'ps_88888888-8888-4888-8888-888888888888';
const workspace = (id: string, label: string, workState = 'available') => ({ kind: 'workspace', id, label, registeredAt: 100, rootBinding: 'a'.repeat(64), matchingCodingProjectIds: [], grantIds: [], grantCount: 0, grantIdsTruncated: false, authorityState: 'none', workState });
const thread = (id: string, workspaceId = wsA) => ({ id, workspaceId, revision: 0, turnCount: 0, lastTurnId: null, lastExecutionId: null });
const row = (executionId = ceA, threadId = wtA, text = 'Repair the synthetic sidebar') => ({ turnId: executionId.replace('ce_', 'wu_'), executionId, threadId, turnState: 'unknown', phase: 'terminal', outcome: 'interrupted_uncertain', publicationAcknowledged: false, previousExecutionId: null, requestPreview: text, requestPreviewTruncated: true });
const detail = (executionId = ceA, threadId = wtA) => ({ executionId, threadId, turnId: executionId.replace('ce_', 'wu_'), threadRevision: 1, requestText: 'Full canonical synthetic request\nKeep this newline and <literal> text.', phase: 'terminal', outcome: 'interrupted_uncertain', publicationAcknowledged: false, previousExecutionId: ceB, selection: { provider: 'fixture', model: 'fixture', runtime: 'fixture', mode: 'coding', maxTokens: 1024, temperature: 0 }, budget: { generations: 1, tools: 0, checks: 0, pendingAccess: 0, dispatchDeadline: 1 }, answer: null, pause: null, live: false, stopTarget: null, historyInert: true, workspaceIsolated: true, scopeBlocked: true, recovery: { callerSettled: true, workspaceAction: null, checkBlocked: false, requiresOwnerReview: false }, pendingAccess: null });
const page = (items: unknown[], nextCursor: string | null = null) => ({ items, nextCursor });
const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const error = (code: string, status = 409) => new Response(JSON.stringify({ ok: false, code, error: { message: 'Fixture refusal' } }), { status });
type Call = { path: string; method: string; body: Record<string, unknown> | null; url: URL; credentials: RequestCredentials | undefined };
type Handler = (call: Call) => Response | Promise<Response> | undefined;
function fixture(handler?: Handler) {
  const calls: Call[] = [];
  const requestFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const call: Call = { path: url.pathname, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null, url, credentials: init?.credentials };
    calls.push(call);
    const custom = await handler?.(call);
    if (custom) return custom;
    if (call.path === '/health') return new Response(JSON.stringify({ ok: true, service: 'zeroos-supervisor-api', launcherSessionValid: true, lifecycle: 'ready' }));
    if (call.path === '/session') return new Response(null, { status: 204 });
    if (call.path === '/runtime/availability') return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));
    if (call.path === '/coding/product/workspaces' && call.method === 'GET') return json(page([workspace(wsA, 'Synthetic A'), workspace(wsB, 'Synthetic B')]));
    if (call.path === '/coding/product/threads' && call.method === 'GET') return json(page([thread(wtA, call.url.searchParams.get('workspaceId')!)]));
    if (call.path === '/coding/product/executions') return json(page([row(ceA, call.url.searchParams.get('threadId')!)]));
    if (call.path === '/coding/product/execution') return json(detail(call.url.searchParams.get('executionId')!));
    throw new Error(`Unexpected fixture route ${call.method} ${call.path}`);
  };
  return { calls, requestFetch };
}
async function modules() {
  assert.ok(fs.existsSync(new URL('../src/zer0/api/productClient.ts', import.meta.url)), 'Run3 product client exists');
  assert.ok(fs.existsSync(new URL('../src/zer0/state/presentation.ts', import.meta.url)), 'Run3 navigation state exists');
  return { ...(await import('../src/zer0/api/productClient')), ...(await import('../src/zer0/state/presentation')) };
}
async function setup(handler?: Handler) {
  const { ProductClient, NavigationController } = await modules();
  const transport = fixture(handler);
  const controller = new NavigationController(new ProductClient(transport.requestFetch), () => newThread);
  await controller.connect();
  return { controller, ...transport };
}
const deferred = () => { let resolve!: (response: Response) => void; const promise = new Promise<Response>(r => { resolve = r; }); return { promise, resolve }; };

for (const [name, response, expected] of [
  ['happy', () => json(page([workspace(wsA, 'Synthetic A')])), null],
  ['empty', () => json(page([])), null],
  ['error', () => error('SOURCE_UNAVAILABLE'), 'SOURCE_UNAVAILABLE'],
  ['not activated', () => error('NOT_ACTIVATED'), 'NOT_ACTIVATED'],
] as const) test(`P1 workspace list ${name} is represented without invented rows`, async () => {
  const { controller } = await setup(call => call.path === '/coding/product/workspaces' ? response() : undefined);
  const view = controller.getSnapshot().workspaces;
  assert.equal(view.error?.code ?? null, expected);
  assert.equal(view.items.length, name === 'happy' ? 1 : 0);
  if (name === 'not activated') assert.match(view.error!.message, /not enabled for this data root/);
});

test('mount/connect/reconnect issue only the necessary read/bootstrap GETs and include cookies', async () => {
  const { controller, calls } = await setup();
  await controller.connect();
  assert.ok(calls.every(call => call.method === 'GET' && call.credentials === 'include'));
  assert.deepEqual(new Set(calls.map(c => c.path)), new Set(['/health', '/session', '/runtime/availability', '/coding/product/workspaces']));
  assert.deepEqual(controller.getSnapshot().selection, { workspaceId: null, threadId: null, executionId: null });
});

test('folder picker cancellation is a normal result and performs no publication', async () => {
  const { controller, calls } = await setup(call => call.path === '/coding/product/workspace-selection' ? json({ cancelled: true }) : undefined);
  await controller.openWorkspace();
  assert.equal(controller.getSnapshot().review, null);
  assert.equal(controller.getSnapshot().actionError, null);
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => [c.path, c.body]), [['/coding/product/workspace-selection', { projectId: null }]]);
});

test('approved Coding project selection uses its supplied ID and confirms only the supplied review ID', async () => {
  const review = { cancelled: false, selectionId: ps, expiresAt: Date.now() + 60000, label: 'Chosen folder', canonicalPath: '/synthetic/real/path', rootBinding: 'a'.repeat(64), existingWorkspaceId: wsA, suggestedScopes: [] };
  const { controller, calls } = await setup(call => call.path === '/coding/product/workspace-selection' ? json(review) : call.path === '/coding/product/workspaces' && call.method === 'POST' ? json({ workspaceId: wsA, created: false }) : undefined);
  await controller.openWorkspace('approved-coding-project');
  assert.equal(controller.getSnapshot().review?.canonicalPath, '/synthetic/real/path');
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  await controller.confirmWorkspace();
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => c.body), [{ projectId: 'approved-coding-project' }, { selectionId: ps, confirm: true }]);
  assert.equal(controller.getSnapshot().selection.workspaceId, wsA);
});

test('expired reviews cannot be confirmed and cancellation makes no POST', async () => {
  const { controller, calls } = await setup(call => call.path === '/coding/product/workspace-selection' ? json({ cancelled: false, selectionId: ps, expiresAt: Date.now() - 1, label: 'Expired', canonicalPath: '/synthetic/path', rootBinding: 'a'.repeat(64), existingWorkspaceId: null, suggestedScopes: [] }) : undefined);
  await controller.openWorkspace(); await controller.confirmWorkspace(); controller.dismissReview();
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  assert.equal(controller.getSnapshot().review, null);
});

test('workspace selection reads threads and clears incompatible thread/detail/history presentation', async () => {
  const { controller, calls } = await setup();
  await controller.selectWorkspace(wsA); await controller.selectThread(wtA); await controller.selectExecution(ceA);
  await controller.selectWorkspace(wsB);
  const state = controller.getSnapshot();
  assert.deepEqual(state.selection, { workspaceId: wsB, threadId: null, executionId: null });
  assert.deepEqual(state.histories, {}); assert.equal(state.detail.value, null);
  assert.equal(state.threads.items[0].workspaceId, wsB);
  assert.ok(calls.every(c => c.method === 'GET'));
});

test('New Task creates only an empty thread; response-loss retry preserves the exact identity', async () => {
  let attempts = 0;
  const { controller, calls } = await setup(call => {
    if (call.path === '/coding/product/threads' && call.method === 'POST') {
      if (++attempts === 1) throw new TypeError('Synthetic lost reply after publication');
      return json({ threadId: newThread, workspaceId: wsA, revision: 0, created: false });
    }
    if (call.path === '/coding/product/threads' && call.method === 'GET') return json(page(attempts ? [thread(newThread)] : []));
    if (call.path === '/coding/product/executions') return json(page([]));
  });
  await controller.selectWorkspace(wsA); await controller.newTask();
  assert.equal(controller.getSnapshot().pendingThread?.threadId, newThread);
  await controller.retryNewTask();
  const posts = calls.filter(c => c.method === 'POST');
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[0].body, { workspaceId: wsA, threadId: newThread, confirm: true });
  assert.deepEqual(posts[1].body, posts[0].body);
  assert.equal(controller.getSnapshot().selection.threadId, newThread);
  assert.equal(controller.getSnapshot().selection.executionId, null);
  assert.ok(calls.every(c => !c.path.startsWith('/coding/caller/') && !c.path.startsWith('/coding/tasks/')));
});

test('opaque history paging sends the cursor unchanged and keeps truncated previews distinct', async () => {
  const cursor = 'opaque+/=?.server-bound';
  const { controller, calls } = await setup(call => call.path === '/coding/product/executions' ? json(call.url.searchParams.has('cursor') ? page([row(ceB)], null) : page([row()], cursor)) : undefined);
  await controller.selectWorkspace(wsA); await controller.selectThread(wtA); await controller.loadMoreHistory();
  assert.equal(calls.filter(c => c.path === '/coding/product/executions').at(-1)!.url.searchParams.get('cursor'), cursor);
  assert.equal(controller.getSnapshot().histories[wtA].items.length, 2);
  assert.equal(controller.getSnapshot().histories[wtA].items[0].requestPreviewTruncated, true);
});

for (const code of ['STALE_VIEW', 'INVALID_REQUEST']) test(`${code} cursor refusal discards the affected chain and restarts page one`, async () => {
  let firstPages = 0;
  const { controller, calls } = await setup(call => {
    if (call.path !== '/coding/product/executions') return;
    if (call.url.searchParams.has('cursor')) return error(code, code === 'INVALID_REQUEST' ? 400 : 409);
    return json(++firstPages === 1 ? page([row()], 'old-cursor') : page([row(ceB, wtA, 'Fresh chain')], null));
  });
  await controller.selectWorkspace(wsA); await controller.selectThread(wtA); await controller.loadMoreHistory();
  assert.deepEqual(controller.getSnapshot().histories[wtA].items.map(r => r.executionId), [ceB]);
  assert.deepEqual(calls.filter(c => c.path === '/coding/product/executions').map(c => c.url.searchParams.get('cursor')), [null, 'old-cursor', null]);
});

test('rapid workspace switching rejects the older workspace thread response', async () => {
  const old = deferred();
  const { controller } = await setup(call => call.path === '/coding/product/threads' && call.url.searchParams.get('workspaceId') === wsA ? old.promise : undefined);
  const pending = controller.selectWorkspace(wsA); await controller.selectWorkspace(wsB);
  old.resolve(json(page([thread(wtA, wsA)]))); await pending;
  assert.equal(controller.getSnapshot().threads.items[0].workspaceId, wsB);
});

test('rapid thread switching rejects older history and execution detail responses', async () => {
  const oldHistory = deferred(), oldDetail = deferred();
  const { controller } = await setup(call => {
    if (call.path === '/coding/product/threads') return json(page([thread(wtA), thread(wtB)]));
    if (call.path === '/coding/product/executions' && call.url.searchParams.get('threadId') === wtA) return oldHistory.promise;
    if (call.path === '/coding/product/execution') return oldDetail.promise;
  });
  await controller.selectWorkspace(wsA);
  const pending = controller.selectThread(wtA); await controller.selectThread(wtB);
  oldHistory.resolve(json(page([row(ceA, wtA)]))); await pending;
  const pendingDetail = controller.selectExecution(ceA); await controller.selectThread(wtA);
  oldDetail.resolve(json(detail(ceA, wtB))); await pendingDetail;
  assert.equal(controller.getSnapshot().selection.threadId, wtA);
  assert.equal(controller.getSnapshot().detail.value, null);
});

test('bounded Search uses loaded previews in this workspace, and no extra route is requested', async () => {
  const { controller, calls } = await setup();
  await controller.selectWorkspace(wsA); await controller.selectThread(wtA);
  const before = calls.length; controller.setQuery('sidebar'); controller.setScreen('search');
  const { searchLoaded } = await modules();
  assert.equal(searchLoaded(controller.getSnapshot()).executions.length, 1);
  assert.equal(calls.length, before);
  await controller.selectWorkspace(wsB);
  assert.equal(searchLoaded(controller.getSnapshot()).executions.length, 0);
});

test('offline retains verified detail as stale, and invalid Owner session reconnect invalidates old selections', async () => {
  let unavailable = false, sessionValid = true;
  const { controller, calls } = await setup(call => {
    if (call.path === '/health') {
      if (unavailable) throw new TypeError('Synthetic offline');
      return new Response(JSON.stringify({ ok: true, service: 'zeroos-supervisor-api', launcherSessionValid: sessionValid, lifecycle: 'ready' }));
    }
  });
  await controller.selectWorkspace(wsA); await controller.selectThread(wtA); await controller.selectExecution(ceA);
  unavailable = true; await controller.connect();
  assert.equal(controller.getSnapshot().detail.value?.requestText, detail().requestText);
  assert.equal(controller.getSnapshot().detail.stale, true);
  unavailable = false; sessionValid = false; await controller.connect();
  assert.deepEqual(controller.getSnapshot().selection, { workspaceId: null, threadId: null, executionId: null });
  assert.equal(controller.getSnapshot().detail.value, null);
  assert.ok(calls.every(c => c.method === 'GET'));
});

test('canonical detail preserves original uncertain outcome, settlement and prior execution', async () => {
  const { controller } = await setup();
  await controller.selectWorkspace(wsA); await controller.selectThread(wtA); await controller.selectExecution(ceA);
  const value = controller.getSnapshot().detail.value!;
  assert.equal(value.requestText, detail().requestText);
  assert.equal(value.outcome, 'interrupted_uncertain'); assert.equal(value.publicationAcknowledged, false);
  assert.equal(value.historyInert, true); assert.equal(value.previousExecutionId, ceB);
});

test('navigation surfaces render source-backed history and truthful empty/not-activated states', async () => {
  assert.ok(fs.existsSync(new URL('../src/zer0/navigation/NavigationWorkspace.tsx', import.meta.url)), 'Run3 navigation surface exists');
  const { NavigationWorkspace } = await import('../src/zer0/navigation/NavigationWorkspace');
  const { controller } = await setup();
  await controller.selectWorkspace(wsA); await controller.selectThread(wtA); controller.setScreen('history');
  let html = renderToStaticMarkup(React.createElement(NavigationWorkspace, { controller, state: controller.getSnapshot() }));
  assert.match(html, /Repair the synthetic sidebar/); assert.match(html, /interrupted_uncertain/); assert.match(html, /truncated/i);
  const empty = await setup(c => c.path === '/coding/product/workspaces' ? json(page([])) : undefined);
  empty.controller.setScreen('projects');
  html = renderToStaticMarkup(React.createElement(NavigationWorkspace, { controller: empty.controller, state: empty.controller.getSnapshot() }));
  assert.match(html, /No Projects/);
  const inactive = await setup(c => c.path === '/coding/product/workspaces' ? error('NOT_ACTIVATED') : undefined);
  inactive.controller.setScreen('projects');
  html = renderToStaticMarkup(React.createElement(NavigationWorkspace, { controller: inactive.controller, state: inactive.controller.getSnapshot() }));
  assert.match(html, /not enabled for this data root/);
});


test('refreshing the same historical task retains its full canonical request if the read fails', async () => {
  let fail = false;
  const { controller } = await setup(call => call.path === '/coding/product/execution' && fail ? error('SOURCE_UNAVAILABLE') : undefined);
  await controller.selectWorkspace(wsA);
  await controller.selectThread(wtA);
  await controller.selectExecution(ceA);
  const verified = controller.getSnapshot().detail.value;
  fail = true;
  await controller.selectExecution(ceA);
  assert.deepEqual(controller.getSnapshot().detail.value, verified);
  assert.equal(controller.getSnapshot().detail.stale, true);
  assert.equal(controller.getSnapshot().detail.error?.code, 'SOURCE_UNAVAILABLE');
});

test('canonical shell never substitutes legacy Caller history for saved conversations', async () => {
  const { controller } = await setup();
  await controller.selectWorkspace(wsA);
  await controller.selectThread(wtA);
  await controller.selectExecution(ceA);
  const { ZER0Shell } = await import('../src/zer0/ZER0Shell');
  const html = renderToStaticMarkup(React.createElement(ZER0Shell, { controller }));
  assert.match(html, /aria-label="Recents"/);
  assert.doesNotMatch(html, /Active Project summary|Full canonical synthetic request|interrupted_uncertain|aria-label="Select Project"/);
  assert.match(html, /New Chat/);
  assert.match(html, /<button[^>]*aria-label="Send"[^>]*disabled=""/);
});


test('P1 and P2 Load more locate explicitly published records on later pages', async () => {
  let published = false, created = false;
  const cursor = 'opaque-page-two';
  const review = { cancelled: false, selectionId: ps, expiresAt: Date.now() + 60000, label: 'B', canonicalPath: '/synthetic/b', rootBinding: 'a'.repeat(64), existingWorkspaceId: null, suggestedScopes: [] };
  const { controller, calls } = await setup(call => {
    if (call.path === '/coding/product/workspace-selection') return json(review);
    if (call.path === '/coding/product/workspaces') {
      if (call.method === 'POST') { published = true; return json({ workspaceId: wsB, created: true }); }
      return json(call.url.searchParams.has('cursor') ? page([workspace(wsB, 'B')]) : page([workspace(wsA, 'A')], published ? cursor : null));
    }
    if (call.path === '/coding/product/threads') {
      if (call.method === 'POST') { created = true; return json({ threadId: newThread, workspaceId: wsB, revision: 0, created: true }); }
      return json(call.url.searchParams.has('cursor') ? page([thread(newThread, wsB)]) : page([thread(wtB, wsB)], created ? cursor : null));
    }
    if (call.path === '/coding/product/executions') return json(page([]));
  });
  await controller.openWorkspace(); await controller.confirmWorkspace();
  assert.equal(controller.getSnapshot().selection.workspaceId, wsB);
  const { selectedProjectPath } = await modules();
  assert.equal(selectedProjectPath(controller.getSnapshot()), '/synthetic/b');
  await controller.newTask();
  assert.equal(controller.getSnapshot().selection.threadId, newThread);
  for (const path of ['/coding/product/workspaces', '/coding/product/threads']) assert.equal(calls.filter(c => c.path === path && c.url.searchParams.has('cursor')).at(-1)!.url.searchParams.get('cursor'), cursor);
  assert.equal(calls.filter(c => c.method === 'POST').length, 3);
});


test('a source-stale folder review is invalidated rather than reused for publication', async () => {
  const review = { cancelled: false, selectionId: ps, expiresAt: Date.now() + 60000, label: 'Stale', canonicalPath: '/synthetic/stale', rootBinding: 'a'.repeat(64), existingWorkspaceId: null, suggestedScopes: [] };
  const { controller, calls } = await setup(call => call.path === '/coding/product/workspace-selection' ? json(review) : call.path === '/coding/product/workspaces' && call.method === 'POST' ? error('STALE_VIEW') : undefined);
  await controller.openWorkspace(); await controller.confirmWorkspace();
  assert.equal(controller.getSnapshot().reviewExpired, true);
  await controller.confirmWorkspace();
  assert.equal(calls.filter(c => c.path === '/coding/product/workspaces' && c.method === 'POST').length, 1);
});

function namedButton(node: React.ReactNode, label: string): React.ReactElement<{ disabled?: boolean; onClick?: () => void; children?: React.ReactNode }> | undefined {
  for (const child of React.Children.toArray(node)) {
    if (!React.isValidElement<{ 'aria-label'?: string; disabled?: boolean; onClick?: () => void; children?: React.ReactNode }>(child)) continue;
    if (child.type === 'button' && child.props['aria-label'] === label) return child;
    const found = namedButton(child.props.children, label);
    if (found) return found;
  }
}

test('New Chat is enabled on first launch and its actual no-Project click creates only local draft state with zero requests', async () => {
  const { ProductClient, NavigationController } = await modules();
  const transport = fixture();
  const controller = new NavigationController(new ProductClient(transport.requestFetch), () => { throw new Error('Projectless chat must not generate a canonical thread ID'); });
  const { NavigationSidebar } = await import('../src/zer0/navigation/NavigationSidebar');
  const button = namedButton(NavigationSidebar({ controller, state: controller.getSnapshot(), compact: false, overlay: false, onToggle() {} }), 'New Chat');
  assert.ok(button, 'New Chat has an actual navigation action');
  assert.equal(button.props.disabled, false);
  controller.setScreen('tasks');
  const { NavigationWorkspace } = await import('../src/zer0/navigation/NavigationWorkspace');
  const historyHtml = renderToStaticMarkup(React.createElement(NavigationWorkspace, { controller, state: controller.getSnapshot() }));
  assert.match(historyHtml, /Select a Project to browse its threads/);
  assert.doesNotMatch(historyHtml, /New Chat creates an empty thread/);
  button.props.onClick!();
  const state = controller.getSnapshot();
  assert.deepEqual(state.selection, { workspaceId: null, threadId: null, executionId: null });
  assert.equal(state.screen, 'task');
  assert.equal(state.localChatRevision, 1);
  assert.equal(state.draft, '');
  assert.equal(state.pendingThread, null);
  assert.equal(state.review, null);
  assert.equal(state.detail.value, null);
  assert.equal(transport.calls.length, 0, 'click performs zero GETs and zero POSTs');
});

test('fresh local New Chat resets the draft and renders a usable composer with autofocus', async () => {
  const { controller, calls } = await setup();
  await controller.newChat();
  controller.setDraft('A local draft');
  await controller.newChat();
  assert.equal(controller.getSnapshot().draft, '');
  assert.equal(controller.getSnapshot().localChatRevision, 2);
  const { ZER0Shell } = await import('../src/zer0/ZER0Shell');
  const html = renderToStaticMarkup(React.createElement(ZER0Shell, { controller }));
  const textarea = html.match(/<textarea\b[^>]*>/)?.[0];
  assert.ok(textarea);
  assert.match(textarea, /autofocus=""/);
  assert.doesNotMatch(textarea, /disabled|readonly/);
  assert.match(html, /Start a new chat/);
  assert.match(html, /Ask a question or describe what you want to create/);
  assert.doesNotMatch(html, /Draft only · not attached to a Project/i);
  assert.match(html, /title="Send · Enter/);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
});

test('a local draft survives navigation and later Project selection without thread creation or submission', async () => {
  const { controller, calls } = await setup();
  await controller.newChat();
  const draft = 'Draft before choosing a folder\nKeep <literal> text.';
  controller.setDraft(draft);
  for (const screen of ['projects', 'tasks', 'history', 'search'] as const) { controller.setScreen(screen); assert.equal(controller.getSnapshot().draft, draft); }
  await controller.selectWorkspace(wsA);
  assert.equal(controller.getSnapshot().draft, draft);
  assert.equal(controller.getSnapshot().selection.workspaceId, wsA);
  assert.equal(controller.getSnapshot().selection.threadId, null);
  assert.equal(controller.getSnapshot().selection.executionId, null);
  assert.equal(controller.getSnapshot().pendingThread, null);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  const { ZER0Shell } = await import('../src/zer0/ZER0Shell');
  const html = renderToStaticMarkup(React.createElement(ZER0Shell, { controller }));
  assert.match(html, /Draft before choosing a folder\nKeep &lt;literal&gt; text\./);
  assert.match(html, /aria-label="Send"[^>]*disabled=""/);
});

test('local draft survives explicit Open Project review/confirmation; only the two P1 actions POST', async () => {
  const review = { cancelled: false, selectionId: ps, expiresAt: Date.now() + 60000, label: 'A', canonicalPath: '/synthetic/a', rootBinding: 'a'.repeat(64), existingWorkspaceId: wsA, suggestedScopes: [] };
  const { controller, calls } = await setup(call => call.path === '/coding/product/workspace-selection' ? json(review) : call.path === '/coding/product/workspaces' && call.method === 'POST' ? json({ workspaceId: wsA, created: false }) : undefined);
  await controller.newChat(); controller.setDraft('Keep my draft while opening a Project');
  await controller.openWorkspace(); await controller.confirmWorkspace();
  assert.equal(controller.getSnapshot().draft, 'Keep my draft while opening a Project');
  assert.equal(controller.getSnapshot().selection.workspaceId, wsA);
  assert.equal(controller.getSnapshot().selection.threadId, null);
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => c.path), ['/coding/product/workspace-selection', '/coding/product/workspaces']);
});

test('explicit Project-bound New Chat preserves the empty-thread action and clears historical selection', async () => {
  let published = false;
  const { controller, calls } = await setup(call => {
    if (call.path === '/coding/product/threads' && call.method === 'POST') { published = true; return json({ threadId: newThread, workspaceId: wsA, revision: 0, created: true }); }
    if (call.path === '/coding/product/threads' && call.method === 'GET' && published) return json(page([thread(wtA), thread(newThread)]));
    if (call.path === '/coding/product/executions' && call.url.searchParams.get('threadId') === newThread) return json(page([]));
  });
  await controller.selectWorkspace(wsA); await controller.selectThread(wtA); await controller.selectExecution(ceA);
  await controller.newChat();
  assert.equal(controller.getSnapshot().selection.threadId, newThread);
  assert.equal(controller.getSnapshot().selection.executionId, null);
  assert.equal(controller.getSnapshot().detail.value, null);
  assert.equal(controller.getSnapshot().localChatRevision, 0);
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => [c.path, c.body]), [['/coding/product/threads', { workspaceId: wsA, threadId: newThread, confirm: true }]]);
  assert.ok(calls.every(c => !c.path.startsWith('/coding/tasks/') && !c.path.startsWith('/coding/caller/')));
});


test('projectless New Chat remains available offline and does not retry any backend action', async () => {
  const { controller, calls } = await setup(call => { if (call.path === '/health') throw new TypeError('Synthetic offline'); return undefined; });
  assert.equal(controller.getSnapshot().connection.status, 'offline');
  const { NavigationSidebar } = await import('../src/zer0/navigation/NavigationSidebar');
  const button = namedButton(NavigationSidebar({ controller, state: controller.getSnapshot(), compact: true, overlay: false, onToggle() {} }), 'New Chat');
  assert.ok(button);
  assert.equal(button.props.disabled, false);
  const before = calls.length;
  button.props.onClick!(); controller.setDraft('Drafting while offline');
  assert.equal(controller.getSnapshot().localChatRevision, 1);
  assert.equal(controller.getSnapshot().draft, 'Drafting while offline');
  assert.equal(calls.length, before);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
});
