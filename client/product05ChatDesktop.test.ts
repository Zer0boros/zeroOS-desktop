import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatRequestOrigin, ChatRequestSnapshot } from '../shared/contracts/chatRequest';
import {
  PRODUCT05_COPY, canSend, canStop, completionForMessage, completionFromSnapshot, composerStatus,
  initialProduct05ChatState, reduceProduct05Chat, shouldFollowTail, showShortenedNotice, stopVisible, visibleText,
  type Product05ChatAction, type Product05ChatState, type Product05Scope,
} from '../src/lib/zeroos/product05ChatState';

const origin = (id = 'r1', conversationId = 'c1', mode: ChatRequestOrigin['mode'] = 'chat'): ChatRequestOrigin =>
  Object.freeze({ id, access: 'user', conversationId, userMessageId: 'u-' + id, capability: 'auto', mode }) as ChatRequestOrigin;
const scope: Product05Scope = { access: 'user', conversationId: 'c1' };
const snap = (o: ChatRequestOrigin, status: ChatRequestSnapshot['status'], extra: Partial<ChatRequestSnapshot> = {}): ChatRequestSnapshot =>
  ({ origin: o, status, ...extra }) as ChatRequestSnapshot;
const completed = (o: ChatRequestOrigin, reason?: unknown, assistantId = 'a-' + o.id) => snap(o, 'completed', {
  assistant: { id: assistantId, role: 'assistant', content: 'answer', createdAt: 1 },
  result: { ok: true, ...(reason === undefined ? {} : { completionReason: reason }) } as ChatRequestSnapshot['result'] });
const run = (state: Product05ChatState, ...actions: Product05ChatAction[]) => actions.reduce(reduceProduct05Chat, state);
const working = (o = origin()) => run(initialProduct05ChatState, { type: 'SEND_STARTED', origin: o }, { type: 'SNAPSHOT_OBSERVED', origin: o, snapshot: snap(o, 'running') });
function deferred<T>() { let resolve!: (v: T) => void; let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

/** Mirrors the dispatch order specified for chatRequest.ts in 05-CHAT.md. */
function harness() {
  let state = initialProduct05ChatState;
  const dispatch = (a: Product05ChatAction) => { state = reduceProduct05Chat(state, a); };
  return {
    get state() { return state; }, dispatch,
    async stop(o: ChatRequestOrigin, cancel: () => Promise<unknown>) {
      dispatch({ type: 'STOP_REQUESTED', origin: o });
      try { await cancel(); dispatch({ type: 'CANCEL_ACKNOWLEDGED', origin: o }); }
      catch { dispatch({ type: 'CANCEL_FAILED', origin: o }); }
    },
    async post(o: ChatRequestOrigin, response: Promise<ChatRequestSnapshot>) {
      dispatch({ type: 'SEND_STARTED', origin: o });
      const s = await response;
      if (s.status === 'admitting' || s.status === 'running') dispatch({ type: 'SNAPSHOT_OBSERVED', origin: o, snapshot: s });
      else dispatch({ type: 'REQUEST_SETTLED', origin: o, snapshot: s });
    },
  };
}

test('05C delayed reply: Sending… until accepted, Working… only after an accepted snapshot', async () => {
  const h = harness(); const o = origin(); const reply = deferred<ChatRequestSnapshot>();
  const posting = h.post(o, reply.promise);
  assert.equal(composerStatus(h.state, scope)?.text, PRODUCT05_COPY.sending);
  assert.equal(canStop(h.state, scope), false, 'nothing accepted yet, nothing to stop');
  assert.equal(canSend(h.state), false);
  reply.resolve(snap(o, 'admitting'));
  await posting;
  assert.equal(composerStatus(h.state, scope)?.text, PRODUCT05_COPY.working);
  assert.equal(canStop(h.state, scope), true);
});

test('05C delayed reply: a slow completed reply settles once and re-enables Send', async () => {
  const h = harness(); const o = origin(); const reply = deferred<ChatRequestSnapshot>();
  const posting = h.post(o, reply.promise);
  await new Promise(r => setTimeout(r, 5));
  assert.equal(h.state.phase, 'sending');
  reply.resolve(completed(o, 'eos'));
  await posting;
  assert.equal(h.state.phase, 'idle'); assert.equal(canSend(h.state), true);
  assert.equal(composerStatus(h.state, scope), null, 'completed has no composer status');
});

test('05C competing sends are blocked while a request is owned, including in another conversation', () => {
  const a = origin('r1'); const b = origin('r2', 'c2');
  const s = working(a);
  assert.equal(canSend(s), false);
  assert.equal(reduceProduct05Chat(s, { type: 'SEND_STARTED', origin: b }), s);
  assert.equal(canStop(s, scope), true, 'Stop remains usable while sends are blocked');
});

test('05C Stop is applied synchronously, before the cancel network await', async () => {
  const h = harness(); const o = origin(); h.dispatch({ type: 'SEND_STARTED', origin: o });
  h.dispatch({ type: 'SNAPSHOT_OBSERVED', origin: o, snapshot: snap(o, 'running') });
  const cancel = deferred<void>();
  let observedDuringAwait: string | undefined;
  const stopping = h.stop(o, () => { observedDuringAwait = h.state.phase; return cancel.promise; });
  assert.equal(observedDuringAwait, 'stopping');
  assert.equal(h.state.phase, 'stopping');
  assert.equal(composerStatus(h.state, scope)?.text, PRODUCT05_COPY.stopping);
  assert.equal(canStop(h.state, scope), false, 'no duplicate cancel while stopping');
  assert.equal(stopVisible(h.state, scope), true, 'Stop control stays mounted while stopping');
  cancel.resolve(); await stopping;
  assert.equal(h.state.phase, 'stopping', 'acknowledgement is not settlement');
  assert.equal(composerStatus(h.state, scope)?.text, PRODUCT05_COPY.stoppingAcknowledged);
  assert.notEqual(composerStatus(h.state, scope)?.text, PRODUCT05_COPY.stopped);
});

test('05C Stopped only after a confirmed cancelled settlement', () => {
  const o = origin();
  let s = run(working(o), { type: 'STOP_REQUESTED', origin: o }, { type: 'CANCEL_ACKNOWLEDGED', origin: o },
    { type: 'SNAPSHOT_OBSERVED', origin: o, snapshot: snap(o, 'running', { cancellationRequested: true }) });
  assert.equal(s.phase, 'stopping'); assert.equal(canSend(s), false);
  s = reduceProduct05Chat(s, { type: 'REQUEST_SETTLED', origin: o, snapshot: snap(o, 'cancelled', { result: { ok: false, cancelled: true, completionReason: 'cancelled' } as ChatRequestSnapshot['result'] }) });
  assert.equal(s.phase, 'idle'); assert.equal(canSend(s), true);
  assert.equal(composerStatus(s, scope)?.text, PRODUCT05_COPY.stopped);
  assert.equal(showShortenedNotice(s, 'a-r1'), false);
});

test('05C cancellation that loses the race to completion shows the reply, not Stopped', () => {
  const o = origin();
  const s = run(working(o), { type: 'STOP_REQUESTED', origin: o }, { type: 'CANCEL_ACKNOWLEDGED', origin: o },
    { type: 'REQUEST_SETTLED', origin: o, snapshot: completed(o, 'eos') });
  assert.equal(s.outcome?.status, 'completed');
  assert.equal(composerStatus(s, scope), null);
  assert.equal(completionForMessage(s, 'a-r1'), 'eos');
});

test('05C transport failure during stop is neither a stop nor a save, and Stop is usable again', async () => {
  const h = harness(); const o = origin(); h.dispatch({ type: 'SEND_STARTED', origin: o });
  h.dispatch({ type: 'SNAPSHOT_OBSERVED', origin: o, snapshot: snap(o, 'running') });
  await h.stop(o, () => Promise.reject(new Error('network down')));
  assert.equal(h.state.phase, 'stop_unconfirmed');
  assert.equal(h.state.outcome, null, 'no outcome: not stopped, not saved');
  assert.equal(composerStatus(h.state, scope)?.text, PRODUCT05_COPY.stopUnconfirmed);
  assert.equal(canStop(h.state, scope), true);
  assert.equal(canSend(h.state), false);
  h.dispatch({ type: 'SNAPSHOT_OBSERVED', origin: o, snapshot: snap(o, 'running') });
  assert.equal(h.state.phase, 'stop_unconfirmed', 'a running poll does not pretend the stop landed');
  await h.stop(o, () => Promise.resolve());
  assert.equal(h.state.phase, 'stopping');
});

test('05C connection loss while working is reconnecting, never Stopped or failed', () => {
  const o = origin();
  const s = run(working(o), { type: 'CONNECTION_LOST', origin: o });
  assert.equal(composerStatus(s, scope)?.text, PRODUCT05_COPY.reconnecting);
  assert.equal(s.outcome, null); assert.equal(canSend(s), false); assert.equal(canStop(s, scope), true);
  const back = reduceProduct05Chat(s, { type: 'SNAPSHOT_OBSERVED', origin: o, snapshot: snap(o, 'running') });
  assert.equal(composerStatus(back, scope)?.text, PRODUCT05_COPY.working);
});

test('05C Stop while scrolled: scroll intent never changes Stop availability, and Stop never changes scroll intent', () => {
  const o = origin();
  const s = working(o);
  const scrolled = reduceProduct05Chat(s, { type: 'SCROLLED', atBottom: false });
  assert.equal(shouldFollowTail(scrolled), false);
  assert.equal(canStop(scrolled, scope), canStop(s, scope));
  assert.equal(stopVisible(scrolled, scope), true);
  const stopped = reduceProduct05Chat(scrolled, { type: 'STOP_REQUESTED', origin: o });
  assert.equal(stopped.phase, 'stopping');
  assert.equal(shouldFollowTail(stopped), false, 'Stop must not yank the user back to the bottom');
  const settled = reduceProduct05Chat(stopped, { type: 'REQUEST_SETTLED', origin: o, snapshot: snap(o, 'cancelled') });
  assert.equal(shouldFollowTail(settled), false);
  assert.equal(reduceProduct05Chat(settled, { type: 'SCROLLED', atBottom: false }), settled);
});

test('05C late result for a superseded request is ignored', () => {
  const a = origin('r1'); const b = origin('r2');
  let s = run(working(a), { type: 'REQUEST_SETTLED', origin: a, snapshot: completed(a, 'eos') });
  s = run(s, { type: 'SEND_STARTED', origin: b }, { type: 'SNAPSHOT_OBSERVED', origin: b, snapshot: snap(b, 'running') });
  for (const late of [
    { type: 'REQUEST_SETTLED', origin: a, snapshot: completed(a, 'length') },
    { type: 'SNAPSHOT_OBSERVED', origin: a, snapshot: snap(a, 'running') },
    { type: 'CANCEL_FAILED', origin: a }, { type: 'CONNECTION_LOST', origin: a }, { type: 'STOP_REQUESTED', origin: a },
  ] as Product05ChatAction[]) assert.equal(reduceProduct05Chat(s, late), s, late.type);
});

test('05C duplicate settlement is idempotent (POST return and GET poll both deliver)', () => {
  const o = origin();
  const once = run(working(o), { type: 'REQUEST_SETTLED', origin: o, snapshot: completed(o, 'length') });
  assert.equal(reduceProduct05Chat(once, { type: 'REQUEST_SETTLED', origin: o, snapshot: completed(o, 'length') }), once);
  assert.equal(reduceProduct05Chat(once, { type: 'REQUEST_SETTLED', origin: o, snapshot: completed(o, 'eos') }), once);
  assert.equal(reduceProduct05Chat(once, { type: 'SEND_STARTED', origin: o }), once, 'a settled id cannot be reopened');
  assert.equal(once.settled.filter(id => id === 'r1').length, 1);
});

test('05C settlement whose snapshot origin does not match is ignored', () => {
  const o = origin(); const s = working(o);
  const foreign = { ...completed(o, 'length'), origin: { ...o, conversationId: 'other' } } as ChatRequestSnapshot;
  assert.equal(reduceProduct05Chat(s, { type: 'REQUEST_SETTLED', origin: o, snapshot: foreign }), s);
  assert.equal(reduceProduct05Chat(s, { type: 'SNAPSHOT_OBSERVED', origin: o, snapshot: snap(o, 'completed') }), s,
    'a terminal snapshot alone is not settlement');
});

test('05C EOS completion: no shortened notice', () => {
  const o = origin(); const s = run(working(o), { type: 'REQUEST_SETTLED', origin: o, snapshot: completed(o, 'eos') });
  assert.equal(completionForMessage(s, 'a-r1'), 'eos');
  assert.equal(showShortenedNotice(s, 'a-r1'), false);
});

test('05C length completion: shortened notice only on that assistant message', () => {
  const o = origin(); const s = run(working(o), { type: 'REQUEST_SETTLED', origin: o, snapshot: completed(o, 'length') });
  assert.equal(showShortenedNotice(s, 'a-r1'), true);
  assert.equal(showShortenedNotice(s, 'some-other-message'), false);
  assert.equal(PRODUCT05_COPY.shortened, 'Reply was shortened');
});

test('05C length reason on a non-completed status never shows the notice', () => {
  for (const status of ['failed', 'cancelled', 'interrupted', 'save_failed'] as const) {
    const o = origin('r-' + status);
    const s = run(working(o), { type: 'REQUEST_SETTLED', origin: o, snapshot: snap(o, status, {
      assistant: { id: 'a-x', role: 'assistant', content: '', createdAt: 1 },
      result: { ok: true, completionReason: 'length' } as ChatRequestSnapshot['result'] }) });
    assert.equal(showShortenedNotice(s, 'a-x'), false, status);
    assert.equal(completionForMessage(s, 'a-x'), 'unknown', status);
  }
});

test('05C unknown or missing reasons stay unknown; no reason is inferred from token counts', () => {
  for (const reason of [undefined, 'cancelled', 'failed', 'LENGTH', 'truncated', 1] as unknown[]) {
    const o = origin('r-' + String(reason));
    const snapshot = completed(o, reason);
    (snapshot.result as Record<string, unknown>).tokens = 768; (snapshot.result as Record<string, unknown>).maxTokens = 768;
    const s = run(working(o), { type: 'REQUEST_SETTLED', origin: o, snapshot });
    assert.equal(completionForMessage(s, snapshot.assistant!.id), 'unknown', String(reason));
    assert.equal(showShortenedNotice(s, snapshot.assistant!.id), false, String(reason));
  }
  assert.equal(completionFromSnapshot(null), 'unknown');
  assert.equal(completionFromSnapshot(snap(origin(), 'completed', { result: { ok: false, completionReason: 'length' } as ChatRequestSnapshot['result'] })), 'unknown');
});

test('05C reopening a saved turn: history has no reason; recovered terminal is historical and neutral', () => {
  assert.equal(completionForMessage(initialProduct05ChatState, 'a-saved'), 'unknown');
  assert.equal(showShortenedNotice(initialProduct05ChatState, 'a-saved'), false);
  const savedMessage = { id: 'a-saved', role: 'assistant', content: 'old answer', createdAt: 1 };
  assert.deepEqual(Object.keys(savedMessage).sort(), ['content', 'createdAt', 'id', 'role'], 'strict message shape untouched');
  const o = origin();
  const s = run(initialProduct05ChatState, { type: 'SEND_STARTED', origin: o },
    { type: 'REQUEST_SETTLED', origin: o, snapshot: completed(o, 'length'), historical: true });
  assert.equal(showShortenedNotice(s, 'a-r1'), false);
  assert.equal(completionForMessage(s, 'a-r1'), 'unknown');
  assert.equal(composerStatus(s, scope), null);
  const dismissed = reduceProduct05Chat(run(working(origin('r9')), { type: 'REQUEST_SETTLED', origin: origin('r9'), snapshot: completed(origin('r9'), 'length') }), { type: 'OUTCOME_DISMISSED' });
  assert.equal(showShortenedNotice(dismissed, 'a-r9'), false, 'notice is page state, not stored history');
});

test('05C outcome copy is fixed and status-specific', () => {
  const cases: Array<[ChatRequestSnapshot['status'], string]> = [
    ['interrupted', PRODUCT05_COPY.interrupted], ['failed', PRODUCT05_COPY.failed], ['save_failed', PRODUCT05_COPY.saveFailed]];
  for (const [status, text] of cases) {
    const o = origin('r-' + status);
    const s = run(working(o), { type: 'REQUEST_SETTLED', origin: o, snapshot: snap(o, status, { message: 'server private detail' }) });
    assert.equal(composerStatus(s, scope)?.text, text);
  }
  const o = origin('r-ended');
  const ended = run(initialProduct05ChatState, { type: 'SEND_STARTED', origin: o }, { type: 'REQUEST_ENDED', origin: o, reason: 'not_saved' });
  assert.equal(composerStatus(ended, scope)?.text, PRODUCT05_COPY.notSaved);
  assert.equal(canSend(ended), true);
  for (const value of Object.values(PRODUCT05_COPY)) assert.doesNotMatch(value, /\bMac\b/);
});

test('05C status for another conversation is not shown in the visible one', () => {
  const o = origin('r1', 'c2'); const s = working(o);
  assert.equal(composerStatus(s, scope), null);
  assert.equal(canStop(s, scope), false);
  assert.equal(canSend(s), false);
});

test('05C modes outside the cancel route never offer Stop (defensive, mirrors chatRequest.ts)', () => {
  const o = origin('r1', 'c1', 'unknown' as unknown as ChatRequestOrigin['mode']);
  const s = working(o);
  assert.equal(canStop(s, scope), false);
  assert.equal(reduceProduct05Chat(s, { type: 'STOP_REQUESTED', origin: o }), s);
});

test('05C visible text never includes private reasoning', () => {
  const message = { id: 'a1', role: 'assistant', content: 'final answer', createdAt: 1,
    reasoning: 'private chain', thinking: 'private', result: { text: 'raw' }, thinkingHidden: true };
  assert.equal(visibleText(message), 'final answer');
  assert.equal(visibleText({ content: undefined, reasoning: 'x' } as { content?: unknown }), '');
  assert.equal(visibleText(null), '');
});

test('05C module is UI-agnostic: imports only shared contracts, no React/DOM/client globals', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/lib/zeroos/product05ChatState.ts', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import[^;]*from\s+'([^']+)'/gm)].map(m => m[1]);
  assert.deepEqual(imports.sort(), ['../../../shared/contracts/chatRequest', '../../../shared/contracts/personalReply']);
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /\b(window|document|localStorage|sessionStorage|fetch|setTimeout|setInterval|React|HTMLElement)\b/);
});


test('waiting for memory is visible only in the owning chat and remains stoppable', () => {
  const o=origin();
  const state=run(working(o),{type:'SNAPSHOT_OBSERVED',origin:o,snapshot:snap(o,'running',{phase:'waiting',waitingReason:'memory'})});
  assert.deepEqual(composerStatus(state,scope),{kind:'waiting',text:PRODUCT05_COPY.waitingForRoom,tone:'neutral'});
  assert.equal(composerStatus(state,{access:'user',conversationId:'other'}),null);
  assert.equal(canStop(state,scope),true);
  const admitted=run(state,{type:'SNAPSHOT_OBSERVED',origin:o,snapshot:snap(o,'running')});
  assert.equal(composerStatus(admitted,scope)?.text,PRODUCT05_COPY.working);
});
