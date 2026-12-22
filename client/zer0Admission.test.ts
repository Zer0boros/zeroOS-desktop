import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import {connectedAvailabilityFixture, availabilityV2Fixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductClient } from '../src/zer0/api/productClient';
import { NavigationController } from '../src/zer0/state/presentation';
import type { ExecutionDetail } from '../src/zer0/api/productTypes';
const ws = 'ws_11111111-1111-4111-8111-111111111111', wt = 'wt_22222222-2222-4222-8222-222222222222', ce = 'ce_33333333-3333-4333-8333-333333333333';
const grant = 'wg_44444444-4444-4444-8444-444444444444';
import {Composer as LegacyCallerComposer} from '../src/zer0/composer/Composer';
import {ConversationStream as LegacyCallerStream} from '../src/zer0/stage/ConversationStream';
function LegacyCallerView({controller,taskController}:{controller:NavigationController;taskController:import('../src/zer0/state/taskController').TaskController}){const state=controller.getSnapshot();return React.createElement(React.Fragment,null,React.createElement(LegacyCallerComposer,{navigation:controller,state,task:taskController,taskState:taskController.getSnapshot(),input:{current:null}}),state.detail.value?React.createElement(LegacyCallerStream,{detail:state.detail.value,stale:state.detail.stale}):null);}
const selection = { provider: 'fixture', model: 'scripted', runtime: 'fixture', mode: 'coding' as const, maxTokens: 1024, temperature: 0 };
const canonical = (): ExecutionDetail => ({ executionId: ce, threadId: wt, turnId: 'wu_55555555-5555-4555-8555-555555555555', threadRevision: 1, requestText: 'Canonical request\n<literal>', phase: 'terminal', outcome: 'completed', publicationAcknowledged: true, previousExecutionId: null, selection, budget: { generations: 1, tools: 0, checks: 0, pendingAccess: 0, dispatchDeadline: 1 }, answer: 'Verified public FINAL\n<literal>', pause: null, live: false, stopTarget: null, historyInert: true, workspaceIsolated: false, scopeBlocked: false, recovery: { callerSettled: true, workspaceAction: null, checkBlocked: false, requiresOwnerReview: false }, pendingAccess: null });
const envelope = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
type Call = { path: string; method: string; body: Record<string, unknown> | null; url: URL };
async function setup(options: { lost?: 'thread' | 'submit'; ready?: boolean; offline?: boolean; existing?: boolean; beforePost?: (call: Call) => Promise<void> } = {}) {
  const { TaskController } = await import('../src/zer0/state/taskController');
  const { CallerClient } = await import('../src/zer0/api/connection');
  const calls: Call[] = []; let published = !!options.existing, loss = options.lost, sessionChanged = false, grants = [grant], detailFails = false;
  const records = new Map<string, ExecutionDetail>(), identities = new Map<string, string>(); let serial = 0;
  const latest = () => [...records.values()].at(-1);
  const requestFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); const call = { path: url.pathname, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null, url }; calls.push(call); if (call.method === 'POST') await options.beforePost?.(call);
    if (call.path === '/health') { if (options.offline) throw new TypeError('offline'); return new Response(JSON.stringify({ ok: true, service:'zeroos-supervisor-api',launcherSessionValid: !sessionChanged })); }
    if (call.path === '/session') return new Response(null, { status: 204 });
    if (call.path === '/runtime/availability') return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));
    if (call.path === '/coding/product/workspaces') return envelope({ items: [{ kind: 'workspace', id: ws, label: 'Fixture Project', registeredAt: 1, rootBinding: 'a'.repeat(64), matchingCodingProjectIds: [], grantIds: grants, grantCount: grants.length, grantIdsTruncated: false, authorityState: 'active', workState: 'available' }], nextCursor: null });
    if (call.path === '/coding/product/threads') {
      if (call.method === 'POST') { published = true; if (loss === 'thread') { loss = undefined; throw new TypeError('lost thread reply'); } return envelope({ threadId: wt, workspaceId: ws, revision: 0, created: false }); }
      return envelope({ items: published ? [{ id: wt, workspaceId: ws, revision: records.size, turnCount: records.size, lastTurnId: latest()?.turnId ?? null, lastExecutionId: latest()?.executionId ?? null }] : [], nextCursor: null });
    }
    if (call.path === '/coding/caller/submit') {
      const key = String(call.body!.idempotencyId); let id = identities.get(key);
      if (!id) { id = records.size === 0 ? ce : 'ce_66666666-6666-4666-8666-666666666666'; identities.set(key, id); records.set(id, { ...canonical(), executionId: id, turnId: records.size === 0 ? canonical().turnId : 'wu_66666666-6666-4666-8666-666666666666', threadRevision: records.size + 1, requestText: String(call.body!.requestText), previousExecutionId: call.body!.previousExecutionId as string | null }); }
      if (loss === 'submit') { loss = undefined; throw new TypeError('lost caller reply'); } return envelope({ duplicate: true, stored: { state: 'completed', executionId: id, text: 'Do not render POST text' } }); }
    if (call.path === '/coding/product/executions') return envelope({ items: [...records.values()].map(value => ({ turnId: value.turnId, executionId: value.executionId, threadId: wt, turnState: 'completed', phase: value.phase, outcome: value.outcome, publicationAcknowledged: value.publicationAcknowledged, previousExecutionId: value.previousExecutionId, requestPreview: value.requestText, requestPreviewTruncated: false })), nextCursor: null });
    if (call.path === '/coding/product/execution') { if (detailFails) return new Response(JSON.stringify({ ok: false, code: 'SOURCE_UNAVAILABLE' }), { status: 503 }); return envelope(records.get(url.searchParams.get('executionId')!) ?? canonical()); }
    throw new Error('Unexpected route ' + call.path);
  };
  const product = new ProductClient(requestFetch), nav = new NavigationController(product);
  const task = new TaskController(nav, product, new CallerClient(requestFetch), { read: async () => ({ eligible: options.ready !== false, reason: options.ready === false ? 'Coding qualification pending' : 'Scripted fixture only', selection: options.ready === false ? null : selection, model: 'scripted' }) }, () => wt, () => serial++ === 0 ? 'stable-send-id' : `send-${serial}`);
  await nav.connect(); await task.refreshReadiness();
  return { nav, task, calls, records, setSessionChanged: () => { sessionChanged = true; }, clearGrants: () => { grants = []; }, failDetail: () => { detailFails = true; } };
}

test('projectless Send preserves exact draft and requires explicit Send again after Project selection', async () => {
  const { nav, task, calls } = await setup(); await nav.newChat(); nav.setDraft('Canonical request\n<literal>');
  await task.send(); assert.equal(task.getSnapshot().phase, 'needs-project'); assert.equal(nav.getSnapshot().draft, canonical().requestText); assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  await nav.selectWorkspace(ws); assert.equal(calls.filter(c => c.method === 'POST').length, 0); assert.match(task.getSnapshot().message!, /Send again/); assert.ok(task.getSnapshot().focusRevision > 0);
  await task.send(); assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => c.path), ['/coding/product/threads', '/coding/caller/submit']);
  assert.equal(nav.getSnapshot().detail.value?.requestText, canonical().requestText);
});

test('duplicate Send click creates at most one thread/request with the exact closed P5 body', async () => {
  const { nav, task, calls } = await setup(); await nav.selectWorkspace(ws); nav.setDraft(canonical().requestText);
  await Promise.all([task.send(), task.send()]); const posts = calls.filter(c => c.method === 'POST'); assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body, { threadId: wt, expectedRevision: 0, idempotencyId: 'stable-send-id', requestText: canonical().requestText, selection, grantIds: [grant], priorEvidenceIds: [], previousExecutionId: null });
  assert.ok(calls.every(c => !c.path.startsWith('/coding/tasks/') && !c.path.includes('/continue')));
});

for (const lost of ['thread', 'submit'] as const) test(`lost ${lost} reply retains exact identity and requires explicit same-action retry`, async () => {
  const { nav, task, calls } = await setup({ lost }); await nav.selectWorkspace(ws); nav.setDraft(canonical().requestText); await task.send();
  assert.equal(task.getSnapshot().phase, 'uncertain'); assert.match(task.getSnapshot().message!, /Outcome not confirmed/);
  assert.equal(nav.getSnapshot().draft, canonical().requestText);
  const before = calls.filter(c => c.method === 'POST').length; await task.refreshCanonical(); assert.equal(calls.filter(c => c.method === 'POST').length, before);
  await task.retrySameAction(); const route = lost === 'thread' ? '/coding/product/threads' : '/coding/caller/submit'; const attempts = calls.filter(c => c.path === route && c.method === 'POST'); assert.equal(attempts.length, 2); assert.deepEqual(attempts[0].body, attempts[1].body);
  assert.equal(task.getSnapshot().phase, 'admitted'); assert.equal(nav.getSnapshot().detail.value?.executionId, ce);
});

test('existing empty thread is reused and completed acknowledged detail enables exact explicit follow-up', async () => {
  const { nav, task, calls, records } = await setup({ existing: true }); await nav.selectWorkspace(ws); await nav.selectThread(wt); nav.setDraft(canonical().requestText); await task.send();
  assert.equal(calls.filter(c => c.path === '/coding/product/threads' && c.method === 'POST').length, 0);
  await nav.loadThreads(); nav.setDraft('Explicit follow-up'); await task.send();
  const body = calls.filter(c => c.path === '/coding/caller/submit').at(-1)!.body!; assert.equal(body.previousExecutionId, ce); assert.equal(body.expectedRevision, 1); assert.equal(body.requestText, 'Explicit follow-up'); assert.equal(records.get(ce)?.requestText, 'Canonical request\n<literal>'); assert.equal(records.size, 2); assert.notEqual(calls.filter(c => c.path === '/coding/caller/submit')[0].body!.idempotencyId, body.idempotencyId);
});

test('offline and unqualified readiness preserve the draft and never POST', async () => {
  for (const options of [{ offline: true }, { ready: false }]) { const { nav, task, calls } = await setup(options); if (!options.offline) await nav.selectWorkspace(ws); nav.setDraft('Keep this'); await task.send(); assert.equal(nav.getSnapshot().draft, 'Keep this'); assert.equal(calls.filter(c => c.method === 'POST').length, 0); assert.ok(task.sendReason()); }
});

test('mount/reconnect/readiness refresh do not POST or replay an uncertain descriptor', async () => {
  const { nav, task, calls } = await setup({ lost: 'submit' }); await nav.selectWorkspace(ws); nav.setDraft(canonical().requestText); await task.send(); const before = calls.filter(c => c.method === 'POST').length;
  await nav.connect(); await task.refreshReadiness(); assert.equal(calls.filter(c => c.method === 'POST').length, before); assert.equal(task.getSnapshot().descriptor?.body.idempotencyId, 'stable-send-id');
});

test('actual conversation renders canonical public answer and distinct backend states without POST text/private reasoning', async () => {
  const { ConversationStream } = await import('../src/zer0/stage/ConversationStream');
  for (const outcome of ['completed', 'awaiting_access', 'stopped', 'failed', 'interrupted_uncertain', 'budget_exhausted', 'context_limit', 'unavailable']) {
    const value = { ...canonical(), outcome };
    const html = renderToStaticMarkup(React.createElement(ConversationStream, { detail: value, stale: false })); assert.match(html, /Canonical request/); assert.match(html, /Verified public FINAL/); assert.match(html, /&lt;literal&gt;/); assert.ok(html.includes(outcome)); assert.doesNotMatch(html, /Do not render POST text|thinking transcript|chain-of-thought/i);
  }
});

test('production readiness never turns loaded runtime into qualification or changes model defaults', async () => {
  const { ConnectionClient } = await import('../src/zer0/api/connection'); const calls: string[] = [];
  const requestFetch: typeof fetch = async input => { calls.push(String(input)); return new Response(JSON.stringify(availabilityV2Fixture)); };
  const observed = await new ConnectionClient(requestFetch).read(); assert.equal(observed.eligible, false); assert.equal(observed.selection, null); assert.match(observed.reason, /qualification pending/); assert.equal(calls.length, 1); assert.ok(calls.every(url => !/start|load|restart/.test(url)));
});


test('changing context while thread publication is pending prevents caller submission and stale selection', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const { nav, task, calls } = await setup({ beforePost: async call => { if (call.path === '/coding/product/threads') await gate; } });
  await nav.selectWorkspace(ws); nav.setDraft('Keep this request'); const sending = task.send();
  await nav.selectWorkspace(ws); release(); await sending;
  assert.equal(calls.filter(c => c.path === '/coding/caller/submit').length, 0);
  assert.equal(nav.getSnapshot().selection.threadId, null); assert.equal(nav.getSnapshot().draft, 'Keep this request');
});

test('session change during caller reply preserves invalid binding and never permits retry', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const { nav, task, calls, setSessionChanged } = await setup({ existing: true, lost: 'submit', beforePost: async () => gate });
  await nav.selectWorkspace(ws); await nav.selectThread(wt); nav.setDraft('Keep session draft'); const sending = task.send();
  setSessionChanged(); await nav.connect(); release(); await sending;
  assert.equal(task.getSnapshot().descriptor?.bindingValid, false); const before = calls.length;
  await task.retrySameAction(); assert.equal(calls.length, before); assert.equal(nav.getSnapshot().draft, 'Keep session draft');
});

test('qualification loss before caller submission prevents P5 and preserves frozen request', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const options = { ready: true, beforePost: async (call: Call) => { if (call.path === '/coding/product/threads') await gate; } };
  const { nav, task, calls } = await setup(options); await nav.selectWorkspace(ws); nav.setDraft('Keep model draft'); const sending = task.send();
  options.ready = false; await task.refreshReadiness(); release(); await sending;
  assert.equal(calls.filter(c => c.path === '/coding/caller/submit').length, 0); assert.equal(nav.getSnapshot().draft, 'Keep model draft');
});

test('receipt with unavailable P3 never invents a canonical request/answer and refresh does not repost', async () => {
  const { nav, task, calls, failDetail } = await setup(); await nav.selectWorkspace(ws); nav.setDraft(canonical().requestText); failDetail(); await task.send();
  assert.equal(task.getSnapshot().descriptor?.executionId, ce); assert.equal(task.getSnapshot().descriptor?.body.requestText, canonical().requestText); assert.equal(nav.getSnapshot().detail.value, null);
  const count = calls.filter(c => c.method === 'POST').length; await task.refreshCanonical(); assert.equal(calls.filter(c => c.method === 'POST').length, count);
});

test('existing grants and both request encoding limits gate without truncation or POST', async () => {
  const { requestLimitReason } = await import('../src/zer0/state/taskController');
  assert.equal(requestLimitReason('a'.repeat(8000)), null); assert.ok(requestLimitReason('a'.repeat(8001))); assert.ok(requestLimitReason('€'.repeat(5462))); assert.equal(requestLimitReason('😀'.repeat(4000)), null);
  const { nav, task, calls, clearGrants } = await setup(); await nav.selectWorkspace(ws); nav.setDraft('Exact draft'); clearGrants(); await nav.loadWorkspaces(); await task.send(); assert.match(task.sendReason()!, /grants/); assert.equal(calls.filter(c => c.method === 'POST').length, 0); assert.equal(nav.getSnapshot().draft, 'Exact draft');
});


test('retained legacy Caller composer keeps pending local text distinct, disables duplicate Send, then renders only canonical P3', async () => {
  const ZER0Shell = LegacyCallerView;
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const { nav, task, calls } = await setup({ beforePost: async call => { if (call.path === '/coding/product/threads') await gate; } });
  await nav.selectWorkspace(ws); nav.setDraft(canonical().requestText); const sending = task.send();
  let html = renderToStaticMarkup(React.createElement(ZER0Shell, { controller: nav, taskController: task }));
  assert.match(html, /Local Send request/); assert.match(html, /Admission pending/); assert.doesNotMatch(html, /<h2[^>]*>Your request|Verified public FINAL/);
  assert.match(html, /<button[^>]*disabled=""[^>]*aria-label="Send"/);
  nav.setDraft('Next draft typed while waiting'); release(); await sending;
  html = renderToStaticMarkup(React.createElement(ZER0Shell, { controller: nav, taskController: task }));
  assert.match(html, /<h2 class="zer0-sr-only">Your request<\/h2>/); assert.match(html, /Verified public FINAL/); assert.doesNotMatch(html, /Do not render POST text/); assert.equal(nav.getSnapshot().draft, 'Next draft typed while waiting'); assert.equal(calls.filter(c => c.method === 'POST').length, 2);
});

test('retained legacy Caller projectless gate shows choose/open actions and Project selection preserves explicit Send', async () => {
  const ZER0Shell = LegacyCallerView;
  const { nav, task, calls } = await setup({ ready: false }); nav.setDraft('Keep projectless draft'); await task.send();
  const html = renderToStaticMarkup(React.createElement(ZER0Shell, { controller: nav, taskController: task })); assert.match(html, /Choose or open a Project/); assert.match(html, /Select Project/); assert.match(html, /Open Project…/);
  await nav.selectWorkspace(ws); assert.equal(nav.getSnapshot().draft, 'Keep projectless draft'); assert.equal(calls.filter(c => c.method === 'POST').length, 0); assert.match(task.getSnapshot().message!, /Send again/); assert.match(task.sendReason()!, /qualification pending/);
});

test('running, settling, unacknowledged and recovery-blocked canonical detail cannot trigger follow-up', async () => {
  const { nav, task, calls, records } = await setup({ existing: true }); await nav.selectWorkspace(ws); await nav.selectThread(wt); nav.setDraft(canonical().requestText); await task.send();
  const count = calls.filter(c => c.method === 'POST').length;
  for (const patch of [{ phase: 'running', outcome: null }, { phase: 'settling', publicationAcknowledged: false }, { publicationAcknowledged: false }, { recovery: { ...canonical().recovery, requiresOwnerReview: true } }, { outcome: 'failed' }]) {
    records.set(ce, { ...canonical(), ...patch }); await nav.selectExecution(ce); nav.setDraft('No automatic continuation'); assert.ok(task.sendReason()); await task.send(); assert.equal(calls.filter(c => c.method === 'POST').length, count);
  }
});

test('canonical refresh failure retains last verified public content as stale without reposting', async () => {
  const { nav, task, calls, failDetail } = await setup(); await nav.selectWorkspace(ws); nav.setDraft(canonical().requestText); await task.send(); failDetail(); const count = calls.filter(c => c.method === 'POST').length;
  await nav.selectExecution(ce); assert.equal(nav.getSnapshot().detail.value?.answer, canonical().answer); assert.equal(nav.getSnapshot().detail.stale, true); assert.equal(calls.filter(c => c.method === 'POST').length, count);
});

test('conversation distinguishes running/publication-awaiting and literal stale public answer', async () => {
  const { ConversationStream } = await import('../src/zer0/stage/ConversationStream');
  for (const [patch, expected] of [[{ phase: 'running', outcome: null, publicationAcknowledged: false }, /Running/], [{ phase: 'settling', publicationAcknowledged: false }, /publication awaiting acknowledgement/], [{ publicationAcknowledged: false }, /publication awaiting acknowledgement/]] as const) {
    const html = renderToStaticMarkup(React.createElement(ConversationStream, { detail: { ...canonical(), ...patch }, stale: true })); assert.match(html, expected); assert.match(html, /stale/); assert.doesNotMatch(html, /Completed · publication acknowledged/);
  }
});

test('known pre-admission refusal is definite; unknown caller failure remains uncertain without raw backend detail', async () => {
  const { CallerClient, CallerRefusal } = await import('../src/zer0/api/connection');
  const body = { threadId: wt, expectedRevision: 0, idempotencyId: 'stable-id', requestText: 'Exact request', selection, grantIds: [grant], priorEvidenceIds: [], previousExecutionId: null };
  for (const [reason, definite] of [['THREAD_REVISION', true], ['ADMISSION_CHANGED: raw digest', false]] as const) {
    const client = new CallerClient(async () => new Response(JSON.stringify({ ok: false, code: 'CALLER_REFUSED', error: { message: reason } }), { status: 409 }));
    await assert.rejects(client.submit(body), (error: unknown) => error instanceof CallerRefusal && error.definite === definite && !error.message.includes('raw digest'));
  }
});


test('explicit same-action recovery remains available after inspecting canonical history in the same Project/thread', async () => {
  const { nav, task, calls } = await setup({ lost: 'submit' }); await nav.selectWorkspace(ws); nav.setDraft(canonical().requestText); await task.send();
  await nav.selectExecution(ce); const before = calls.filter(c => c.method === 'POST').length;
  assert.equal(task.canRetry(), true); assert.equal(task.getSnapshot().phase, 'uncertain'); assert.equal(calls.filter(c => c.method === 'POST').length, before);
  await task.retrySameAction(); const attempts = calls.filter(c => c.path === '/coding/caller/submit'); assert.equal(attempts.length, 2); assert.deepEqual(attempts[0].body, attempts[1].body); assert.equal(task.getSnapshot().phase, 'admitted');
});
