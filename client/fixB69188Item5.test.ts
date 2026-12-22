// fix-b69188 item 5, Owner's choice (b): while a reply is running, Send stays usable next to Stop. Pressing it holds
// the typed message and sends it as soon as the current reply ends (finished, stopped, timed out or failed). One
// waiting message; what is in the composer then is what goes out (a cleared composer sends nothing); nothing is sent
// twice; poll errors (the reply stays owned, `sending` stays true) do not release or lose it. Client only.
import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import * as React from 'react';
import { elements, harness, settle } from './phase2dUiHarness';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, innerHeight: 900, addEventListener() {}, removeEventListener() {},
} });
const studio = await import('../src/lib/zeroos/studioAccess');
mock.module(new URL('../src/lib/zeroos/studioAccess.ts', import.meta.url).href, { namedExports: { ...studio,
  studioContentIdentity: () => 'synthetic-composer-identity',
  studioAccess: { get: () => ({ enabled: true, phase: 'allowed', sessionId: 's_synthetic', account: 'studio' }), subscribe: () => () => {} },
} } as unknown as Parameters<typeof mock.module>[1]);
const [{ Composer }, { Textarea }, { OwnerStopControl }, { useZeroOS: store }, { createHeldSend }] = await Promise.all([
  import('../src/components/zeroos/Composer'), import('../src/components/ui/textarea'),
  import('../src/components/zeroos/OwnerStopControl'), import('../src/lib/zeroos/store'), import('../src/lib/zeroos/heldSend'),
]);
type Props = Record<string, unknown>;
const nodes = (tree: React.ReactNode) => elements(tree) as React.ReactElement<Props>[];
const byLabel = (tree: React.ReactNode, label: string) => nodes(tree).find(e => e.props['aria-label'] === label)!;
function reset(sending = true) {
  store.setState({ nav: 'chat', capability: 'auto', sending, currentId: 'one', reasoningChats: {}, composerDrafts: {},
    conversations: [{ id: 'one', title: '', createdAt: 1, updatedAt: 1, messages: [] }, { id: 'two', title: '', createdAt: 1, updatedAt: 1, messages: [] }], activeTask: null });
}
function type(tree: React.ReactNode, value: string) {
  (nodes(tree).find(e => e.type === Textarea)!.props.onChange as (e: unknown) => void)({ target: { value, style: {}, scrollHeight: 60 } });
}
const press = (tree: React.ReactNode) => (byLabel(tree, 'Send').props.onClick as () => void)();
const stop = React.createElement(OwnerStopControl, { stopping: false, onStop: () => {} });
function mount(onSend: (text: string) => boolean | Promise<boolean>) {
  const sent: string[] = [];
  const view = harness(() => Composer({ onSend: text => { sent.push(text); return onSend(text); }, working: store.getState().sending, stopControl: store.getState().sending ? stop : null }));
  const cycle = async () => { view.render(); view.flush(); await settle(); return view.render(); };
  return { view, sent, cycle };
}

test('Send while a reply runs: Stop still shows, Send holds the message, and it goes out once when the reply ends', async () => {
  reset(); const { view, sent, cycle } = mount(() => true);
  try {
    let tree = await cycle(); type(tree, 'next question'); tree = await cycle();
    assert.ok(nodes(tree).some(e => e.type === OwnerStopControl), 'Stop still shows');
    assert.equal(byLabel(tree, 'Send').props.disabled, false, 'Send stays usable while the reply runs');
    press(tree); tree = await cycle();
    assert.deepEqual(sent, [], 'nothing is sent while the reply runs');
    assert.equal(byLabel(tree, 'Send').props['data-send-state'], 'held'); assert.equal(byLabel(tree, 'Send').props['aria-pressed'], true);
    press(tree); press(tree); type(tree, 'next question, edited'); tree = await cycle();
    // Poll errors keep the reply owned (`sending` stays true): the held message keeps waiting.
    for (let i = 0; i < 3; i++) await cycle();
    assert.deepEqual(sent, []);
    store.setState({ sending: false }); tree = await cycle();
    assert.deepEqual(sent, ['next question, edited'], 'the edited text goes out, once');
    for (let i = 0; i < 3; i++) await cycle();
    store.setState({ sending: true }); await cycle(); store.setState({ sending: false }); tree = await cycle();
    assert.deepEqual(sent, ['next question, edited'], 'never sent twice');
    assert.notEqual(byLabel(tree, 'Send').props['data-send-state'], 'held');
  } finally { view.restore(); }
});

test('a held message that is cleared before the reply ends sends nothing', async () => {
  reset(); const { view, sent, cycle } = mount(() => true);
  try {
    let tree = await cycle(); type(tree, 'maybe'); tree = await cycle(); press(tree);
    type(await cycle(), ''); await cycle();
    store.setState({ sending: false }); tree = await cycle();
    assert.deepEqual(sent, []); assert.notEqual(byLabel(tree, 'Send').props['data-send-state'], 'held');
  } finally { view.restore(); }
});

test('the hold belongs to its chat: switching chats before the end sends nothing anywhere and keeps the draft', async () => {
  reset(); const { view, sent, cycle } = mount(() => true);
  try {
    let tree = await cycle(); type(tree, 'for chat one'); tree = await cycle(); press(tree); await cycle();
    store.setState({ currentId: 'two' }); await cycle();
    store.setState({ sending: false }); await cycle();
    store.setState({ currentId: 'one' }); tree = await cycle();
    assert.deepEqual(sent, []);
    assert.equal(nodes(tree).find(e => e.type === Textarea)!.props.value, 'for chat one', 'the draft stays where it was typed');
  } finally { view.restore(); }
});

test('a failed reply ends the wait too, and a send refused right after the end is retried until accepted, once', async () => {
  reset(); let refusals = 1; const { view, sent, cycle } = mount(() => refusals-- > 0 ? false : true);
  try {
    let tree = await cycle(); type(tree, 'after the failure'); tree = await cycle(); press(tree); await cycle();
    store.setState({ sending: false }); // a failed, stopped or timed-out reply releases `sending` exactly like a finished one
    await cycle(); assert.deepEqual(sent, ['after the failure']);
    await new Promise(r => setTimeout(r, 400)); tree = await cycle();
    assert.deepEqual(sent, ['after the failure', 'after the failure'], 'refused once, then accepted');
    await new Promise(r => setTimeout(r, 400)); await cycle();
    assert.equal(sent.length, 2, 'an accepted send is never repeated');
  } finally { view.restore(); }
});

test('createHeldSend: one at a time, waits while running, bounded retries, concurrent settles send once', async () => {
  const timers: Array<() => void> = [];
  const held = createHeldSend({ retries: 2, setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  assert.equal(held.hold('a'), true); assert.equal(held.hold('b'), false, 'one waiting message'); assert.equal(held.held(), 'a');
  let calls = 0, running = true;
  const now = () => ({ running, key: 'a', send: async () => { calls++; return false as const; } });
  await held.settle(now); assert.equal(calls, 0);
  running = false; await Promise.all([held.settle(now), held.settle(now)]); assert.equal(calls, 1, 'concurrent settles send once');
  timers.shift()!(); await settle(); timers.shift()!(); await settle();
  assert.equal(calls, 3); assert.equal(held.held(), null, 'retries are bounded'); assert.equal(timers.length, 0);
  held.hold('a'); let ok = 0;
  await held.settle(() => ({ running: false, key: 'a', send: async () => { ok++; return true; } }));
  await held.settle(() => ({ running: false, key: 'a', send: async () => { ok++; return true; } }));
  assert.equal(ok, 1); assert.equal(held.held(), null);
  held.hold('a'); let other = 0;
  await held.settle(() => ({ running: false, key: 'b', send: async () => { other++; return true; } }));
  assert.equal(other, 0); assert.equal(held.held(), null);
});
