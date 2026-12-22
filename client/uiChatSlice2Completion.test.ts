import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatTerminalPresentation } from '../src/lib/zeroos/chatRequest';
import { useChatCompletion } from '../src/components/zeroos/useChatCompletion';
import { harness } from './phase2dUiHarness';
const origin = { id: 'request', access: 'user', conversationId: 'visible', userMessageId: 'question', capability: 'auto', mode: 'chat' } as const;
const event = (sequence = 1, status: ChatTerminalPresentation['status'] = 'completed'): ChatTerminalPresentation => ({ origin, status, sequence });
type Props = Parameters<typeof useChatCompletion>[0];
const initial = (): Props => ({ terminal: null, access: 'user', conversationId: 'visible', activeOrigin: null });
function setup(props = initial()) {
  let current = props;
  const h = harness(() => useChatCompletion(current));
  const render = (patch: Partial<Props> = {}) => { current = { ...current, ...patch }; h.render(); h.flush(); h.render(); h.flush(); return h.render(); };
  return { h, render };
}
test('new authoritative completion triggers once for 360 ms; rerenders do not restart duration', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(); t.after(() => f.h.restore());
  assert.equal(f.render(), null);
  const completed = event();
  assert.equal(f.render({ terminal: completed }), completed);
  t.mock.timers.tick(200);
  assert.equal(f.render({ terminal: { ...completed } }), completed);
  t.mock.timers.tick(159); assert.equal(f.render(), completed);
  t.mock.timers.tick(1); assert.equal(f.render(), null);
  assert.equal(f.render({ terminal: { ...completed } }), null);
  assert.equal(f.render({ terminal: event(2) })?.sequence, 2);
});
for (const status of ['failed', 'cancelled', 'interrupted', 'save_failed'] as const) test(`${status} never triggers completion`, t => {
  const f = setup(); t.after(() => f.h.restore()); f.render();
  assert.equal(f.render({ terminal: event(1, status) }), null);
});
test('initial mount, remount and another subscriber suppress existing terminal', () => {
  for (let i = 0; i < 3; i++) { const f = setup({ ...initial(), terminal: event() }); assert.equal(f.render(), null); f.h.restore(); }
});
for (const change of [{ conversationId: 'other' }, { access: 'admin' as const }]) test(`identity switch ${Object.keys(change)[0]} consumes terminal without replay on return`, t => {
  const f = setup(); t.after(() => f.h.restore()); f.render();
  assert.equal(f.render({ ...change, terminal: event() }), null);
  assert.equal(f.render({ access: 'user', conversationId: 'visible' }), null);
  assert.equal(f.render({ terminal: event(2) })?.sequence, 2);
});
test('new request suppresses check immediately; finishing it can display its fresh event', t => {
  const f = setup(); t.after(() => f.h.restore()); f.render();
  assert.ok(f.render({ terminal: event() }));
  const next = { ...origin, id: 'next', userMessageId: 'next-question' };
  assert.equal(f.render({ activeOrigin: next }), null);
  assert.equal(f.render({ activeOrigin: null }), null);
  const completed = { ...event(2), origin: next };
  assert.equal(f.render({ terminal: completed }), completed);
});
test('coalesced fast completion requires no observed active intermediate frame', t => {
  const f = setup(); t.after(() => f.h.restore()); f.render();
  assert.equal(f.render({ terminal: event() })?.origin, origin);
});
test('event arriving during navigation is consumed even when it matches the destination', t => {
  const f = setup({ ...initial(), conversationId: 'other' }); t.after(() => f.h.restore()); f.render();
  assert.equal(f.render({ conversationId: 'visible', terminal: event() }), null);
  assert.equal(f.render(), null);
});
test('unmount clears the duration timer without later state updates', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(); f.render(); f.render({ terminal: event() }); f.h.unmount();
  const updates = f.h.updates(); t.mock.timers.tick(1000); assert.equal(f.h.updates(), updates); f.h.restore();
});
test('coalesced accepted first send from New Chat can complete after its identity is created', t => {
  const f = setup({ ...initial(), conversationId: '' }); t.after(() => f.h.restore()); f.render();
  const completed = event();
  assert.equal(f.render({ conversationId: 'visible', terminal: completed, admittedOrigin: origin }), completed);
});
test('a reused admission marker cannot authorize a later navigation completion', t => {
  const f = setup({ ...initial(), conversationId: '', admittedOrigin: origin }); t.after(() => f.h.restore()); f.render();
  assert.equal(f.render({ conversationId: 'visible', terminal: event() }), null);
});
test('coalesced first-send exception requires the exact accepted origin object', t => {
  const f = setup({ ...initial(), conversationId: '' }); t.after(() => f.h.restore()); f.render();
  assert.equal(f.render({ conversationId: 'visible', terminal: event(), admittedOrigin: { ...origin } }), null);
});
test('accepted-origin marker never authorizes a completion across an access switch', t => {
  const f = setup({ ...initial(), conversationId: '', access: 'admin' }); t.after(() => f.h.restore()); f.render();
  assert.equal(f.render({ conversationId: 'visible', access: 'user', terminal: event(), admittedOrigin: origin }), null);
});
