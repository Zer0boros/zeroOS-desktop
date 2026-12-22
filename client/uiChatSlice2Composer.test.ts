import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import * as React from 'react';
import { elements, harness, words } from './phase2dUiHarness';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, innerHeight: 900, addEventListener() {}, removeEventListener() {},
} });
// The current Composer admits drafts only under confirmed identity custody. This older presentation harness
// previously left Studio in 'checking', causing the same six failures on committed da5fcf7.
const studio=await import('../src/lib/zeroos/studioAccess');
mock.module(new URL('../src/lib/zeroos/studioAccess.ts',import.meta.url).href,{exports:{...studio,
 studioContentIdentity:()=> 'synthetic-composer-identity', studioContentAllowed:()=>true,
 studioAccess:{get:()=>({enabled:true,phase:'allowed',sessionId:'s_synthetic',account:'studio'}),subscribe:()=>()=>{}},
}} as unknown as Parameters<typeof mock.module>[1]);
const [{ Composer }, { Textarea }, { OwnerStopControl }, { useZeroOS: store }] = await Promise.all([
  import('../src/components/zeroos/Composer'), import('../src/components/ui/textarea'),
  import('../src/components/zeroos/OwnerStopControl'), import('../src/lib/zeroos/store'),
]);
type Props = Record<string, unknown>;
const nodes = (tree: React.ReactNode) => elements(tree) as React.ReactElement<Props>[];
const byLabel = (tree: React.ReactNode, label: string) => nodes(tree).find(e => e.props['aria-label'] === label)!;
const byClass = (tree: React.ReactNode, name: string) => nodes(tree).find(e => String(e.props.className ?? '').split(/\s+/).includes(name))!;
function reset() {
  store.setState({ nav: 'chat', capability: 'auto', sending: false, currentId: 'draft', reasoningChats: {}, composerDrafts: {},
    conversations: [{ id: 'draft', title: '', createdAt: 1, updatedAt: 1, messages: [] }], activeTask: null });
}
function type(tree: React.ReactNode, value: string) {
  const input = nodes(tree).find(e => e.type === Textarea)!;
  (input.props.onChange as (e: unknown) => void)({ target: { value, style: {}, scrollHeight: 60 } });
}

test('a first Chat draft waits for model setup across Enter and click, and sends after selection', async () => {
  reset(); const calls: string[] = [];
  let setup: 'choose' | 'ask-admin' | undefined = 'choose';
  const view = harness(() => Composer({chatModelSetup:setup,onSend:text=>{calls.push(text);return true;}}));
  try {
    type(view.render(), 'First message');
    const tree = view.render(); const input = nodes(tree).find(e=>e.type === Textarea)!;
    assert.equal(byLabel(tree, 'Send').props.disabled, true);
    assert.equal(input.props.value, 'First message');
    (input.props.onKeyDown as (e:unknown)=>void)({key:'Enter',preventDefault(){}});
    (byLabel(tree,'Send').props.onClick as ()=>void)();
    assert.deepEqual(calls, []);
    const choose = nodes(tree).find(e=>e.props.children==='Choose a Chat model'); assert.ok(choose);
    (choose.props.onClick as ()=>void)(); assert.equal(store.getState().nav,'models');
    const { ChatSetupReturn } = await import('../src/components/zeroos/ChatSetupReturn');
    const setupView = harness(() => ChatSetupReturn());
    try {
      const back = nodes(setupView.render()).find(e=>e.props.children==='Back to Chat');
      assert.ok(back);
      (back.props.onClick as ()=>void)();
      assert.equal(store.getState().nav,'chat');
      assert.equal(store.getState().currentId,'draft');
    } finally { setupView.restore(); }
    setup='ask-admin';
    assert.equal(nodes(view.render()).some(e=>e.props.children==='Choose a Chat model'),false);
    setup=undefined; const ready=view.render(); assert.equal(byLabel(ready,'Send').props.disabled,false);
    (byLabel(ready,'Send').props.onClick as ()=>void)(); assert.deepEqual(calls,['First message']);
  } finally { view.restore(); }
});

test('Image settings belong only to Imagine and send a size advertised by its renderer', async t => {
  reset();
  const api = (await import('../src/lib/zeroos/aiRuntimeApi')).aiRuntimeApi;
  const options = [{width:1280, height:832, label:'Landscape · 1280 × 832', fitsHost:true}];
  const capabilities = t.mock.method(api, 'capabilities', async () => ({ data: { image: {
    available:true, model:'fixture', defaultSize:{width:1024,height:1024}, sizes:options,
  } } }));
  const sent: unknown[] = [];
  const view = harness(() => Composer({onSend:(_text,_files,size) => {sent.push(size); return true;}}));
  try {
    for (const capability of ['auto','image'] as const) {
      store.setState({nav:'chat', capability});
      assert.equal(byLabel(view.render(),'Image settings'),undefined);
      assert.equal(byLabel(view.render(),'Image size'),undefined);
    }
    assert.equal(capabilities.mock.callCount(), 0);
    store.setState({nav:'imagine', capability:'auto'});
    view.render(); view.flush();
    const trigger = byLabel(view.render(),'Image settings');
    assert.ok(trigger);
    const { DropdownMenuSub } = await import('../src/components/ui/dropdown-menu');
    const submenu = nodes(view.render()).find(node => node.type === DropdownMenuSub)!;
    (submenu.props.onOpenChange as (open:boolean)=>void)(true);
    view.render(); view.flush(); await new Promise(resolve=>setImmediate(resolve));
    const tree = view.render();
    assert.match(words(tree), /Model default.*1024\s*×\s*1024/);
    const option = byLabel(tree, options[0].label);
    (option.props.onSelect as ()=>void)();
    type(view.render(),'An apple');
    (byLabel(view.render(),'Send').props.onClick as ()=>void)();
    assert.deepEqual(sent,[{width:1280,height:832}]);
    store.setState({nav:'chat',capability:'image'});
    assert.equal(byLabel(view.render(),'Image settings'),undefined);
    type(view.render(),'Another apple');
    (byLabel(view.render(),'Send').props.onClick as ()=>void)();
    assert.equal(sent[1],undefined);
  } finally { view.restore(); }
});

test('Imagine with no available image model offers no size choices', async t => {
  reset(); store.setState({nav:'imagine'});
  const api = (await import('../src/lib/zeroos/aiRuntimeApi')).aiRuntimeApi;
  t.mock.method(api, 'capabilities', async () => ({ data: { image: {
    available:false, model:null, defaultSize:null, sizes:[],
  } } }));
  const { DropdownMenuSub } = await import('../src/components/ui/dropdown-menu');
  const view = harness(() => Composer({onSend:()=>true}));
  try {
    view.render(); view.flush();
    const submenu = nodes(view.render()).find(node => node.type === DropdownMenuSub)!;
    (submenu.props.onOpenChange as (open:boolean)=>void)(true);
    view.render(); view.flush(); await new Promise(resolve=>setImmediate(resolve));
    assert.match(words(view.render()), /needs an available local image model/);
    assert.doesNotMatch(words(view.render()), /4K UHD|Square ·|Model default ·/);
  } finally { view.restore(); }
});

test('composer keeps real textarea, idle Send and integrated Plus inside stationary glass body', () => {
  reset(); const view = harness(() => Composer({ onSend: () => false }));
  try {
    const tree = view.render();
    const body = byClass(tree, 'zero-chat-composer-body'); assert.ok(body);
    assert.ok(nodes(body).some(e => e.type === Textarea));
    assert.equal(byClass(tree, 'zero-chat-composer').props['data-working'], false);
    assert.equal(byClass(tree, 'zero-chat-composer-shell').props['aria-hidden'], true);
    assert.equal(nodes(byClass(tree, 'zero-chat-composer-shell')).filter(e => e.type === Textarea).length, 0);
    assert.equal(byLabel(tree, 'Send').props['data-send-state'], 'idle');
    assert.equal(byLabel(tree, 'Send').props.disabled, true);
    assert.ok(byClass(byLabel(tree, 'Add'), 'zero-chat-plus'));
    assert.match(words(tree), /Add document \/ file.*Add from Library.*Create image/);
    assert.doesNotMatch(words(tree), /Coding/);
  } finally { view.restore(); }
});

test('typing and multiline expansion do not fabricate working state or replace textarea behavior', () => {
  reset(); const view = harness(() => Composer({ onSend: () => false }));
  try {
    type(view.render(), 'line one\nline two'); const tree = view.render();
    const input = nodes(tree).find(e => e.type === Textarea)!;
    assert.equal(input.props.value, 'line one\nline two'); assert.equal(input.props.rows, 1);
    assert.match(String(input.props.className), /row-start-1/);
    assert.equal(byClass(tree, 'zero-chat-composer').props['data-working'], false);
    assert.equal(byLabel(tree, 'Send').props.disabled, false);
    let prevented = false;
    (input.props.onKeyDown as (e: unknown) => void)({ key: 'Enter', shiftKey: true, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, false, 'Shift+Enter stays available for multiline input');
  } finally { view.restore(); }
});

test('accepted Send calls admission immediately, then starts presentation and clears the draft', () => {
  reset(); const calls: string[] = [];
  const view = harness(() => Composer({ onSend: text => { calls.push(text); return true; } }));
  try {
    type(view.render(), '  accepted now  '); const ready = view.render();
    (byLabel(ready, 'Send').props.onClick as () => void)();
    assert.deepEqual(calls, ['accepted now'], 'no timer or animation gates admission');
    const sent = view.render();
    assert.equal(nodes(sent).find(e => e.type === Textarea)!.props.value, '');
    assert.equal(byClass(sent, 'zero-chat-send-motion').props['data-activation'], true);
    assert.ok(byClass(sent, 'zero-chat-send-outgoing'));
  } finally { view.restore(); }
});

for (const outcome of ['accepted', 'refused', 'edited', 'new-selection', 'rejected'] as const)
test(`async Send ${outcome} preserves draft ownership and excludes duplicates`, async () => {
  reset(); let resolve!: (value: boolean) => void, reject!: () => void, calls = 0;
  const admission = new Promise<boolean>((yes, no) => { resolve = yes; reject = () => no(new Error('synthetic')); });
  const view = harness(() => Composer({ onSend: () => { calls++; return admission; } }));
  try {
    type(view.render(), 'original draft');
    const button = byLabel(view.render(), 'Send');
    (button.props.onClick as () => void)(); (button.props.onClick as () => void)();
    assert.equal(calls, 1);
    assert.equal(nodes(view.render()).find(e => e.type === Textarea)!.props.value, 'original draft');
    assert.equal(byLabel(view.render(), 'Send').props.disabled, true);
    if (outcome === 'edited') type(view.render(), 'newer edit');
    if (outcome === 'new-selection') { store.setState({ currentId: 'other-draft' }); type(view.render(), 'other draft text'); }
    if (outcome === 'rejected') reject(); else resolve(outcome !== 'refused');
    await admission.catch(() => false); await Promise.resolve();
    const expected = outcome === 'accepted' ? '' : outcome === 'edited' ? 'newer edit'
      : outcome === 'new-selection' ? 'other draft text' : 'original draft';
    assert.equal(nodes(view.render()).find(e => e.type === Textarea)!.props.value, expected);
    if (outcome === 'new-selection') assert.equal(store.getState().composerDrafts[JSON.stringify([store.getState().access, 'draft'])].text, '');
  } finally { view.restore(); }
});

test('rejected Send retains the draft and never starts accepted choreography', () => {
  reset(); const view = harness(() => Composer({ onSend: () => false }));
  try {
    type(view.render(), 'keep this'); (byLabel(view.render(), 'Send').props.onClick as () => void)();
    const rejected = view.render();
    assert.equal(nodes(rejected).find(e => e.type === Textarea)!.props.value, 'keep this');
    assert.equal(byClass(rejected, 'zero-chat-send-motion').props['data-activation'], false);
    assert.equal(byClass(rejected, 'zero-chat-send-outgoing'), undefined);
  } finally { view.restore(); }
});

test('visible-owner working prop is independent of global admission lock and typing', () => {
  reset(); store.setState({ sending: true }); let working = false;
  const stop = React.createElement(OwnerStopControl, { stopping: false, onStop: () => {} });
  const view = harness(() => Composer({ onSend: () => true, working, stopControl: working ? stop : null }));
  try {
    assert.equal(byClass(view.render(), 'zero-chat-composer').props['data-working'], false);
    assert.equal(byLabel(view.render(), 'Send').props.disabled, true);
    working = true; const active = view.render();
    assert.equal(byClass(active, 'zero-chat-composer').props['data-working'], true);
    assert.ok(nodes(active).some(e => e.type === OwnerStopControl));
  } finally { view.restore(); }
});

test('already-authorized completion decorates the existing Send action without disabling new admission', () => {
  reset(); let completed = false;
  const view = harness(() => Composer({ onSend: () => false, completed }));
  try {
    type(view.render(), 'next question'); completed = true;
    let tree = view.render(); assert.equal(byLabel(tree, 'Send').props['data-send-state'], 'complete');
    assert.equal(byLabel(tree, 'Send').props.disabled, false); assert.ok(byClass(tree, 'zero-chat-completion-glyph'));
    completed = false; tree = view.render();
    assert.equal(byLabel(tree, 'Send').props['data-send-state'], 'idle'); assert.ok(byClass(tree, 'zero-chat-send-arrow'));
  } finally { view.restore(); }
});

test('Reasoning uses the current per-chat toggle and rotates only its brain opt-in', () => {
  reset(); const view = harness(() => Composer({ onSend: () => false }));
  try {
    const before = byLabel(view.render(), 'Reasoning'); assert.equal(before.props['aria-pressed'], false);
    (before.props.onClick as () => void)();
    assert.equal(store.getState().reasoningChats.draft, true);
    const selected = byLabel(view.render(), 'Reasoning'); assert.equal(selected.props['aria-pressed'], true);
    assert.ok(byClass(selected, 'zero-chat-reasoning-brain'));
    assert.ok(nodes(selected).some(e => e.type === 'span' && e.props.children === 'Reasoning' && !String(e.props.className).includes('brain')));
    (selected.props.onClick as () => void)(); assert.equal(store.getState().reasoningChats.draft, undefined);
  } finally { view.restore(); }
});

test('Imagine keeps dedicated controls while sharing the composer recipe', () => {
  reset(); store.setState({ nav: 'imagine' }); const view = harness(() => Composer({ onSend: () => false }));
  try {
    const tree = view.render(); assert.ok(byClass(tree, 'zero-chat-composer'));
    assert.equal(nodes(tree).find(e => e.type === Textarea)!.props.placeholder, 'Describe the image you want to create...');
    assert.doesNotMatch(words(tree), /Create image|Coding|Reasoning/);
    assert.match(words(tree), /Add document \/ file.*Add from Library/);
  } finally { view.restore(); }
});

test('reduced motion admits immediately without leaving a stale accepted-send animation', () => {
  reset(); let reduce = true; let admitted = 0;
  const original = window.matchMedia;
  window.matchMedia = (() => ({ matches: reduce, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const view = harness(() => Composer({ onSend: () => { admitted++; return true; } }));
  try {
    type(view.render(), 'reduced'); (byLabel(view.render(), 'Send').props.onClick as () => void)();
    assert.equal(admitted, 1); let tree = view.render(); view.flush();
    assert.equal(byClass(tree, 'zero-chat-send-motion').props['data-activation'], false);
    reduce = false; tree = view.render(); view.flush();
    assert.equal(byClass(tree, 'zero-chat-send-motion').props['data-activation'], false, 'reenabling motion must not replay an old send');
    type(tree, 'ordinary'); (byLabel(view.render(), 'Send').props.onClick as () => void)();
    assert.equal(byClass(view.render(), 'zero-chat-send-motion').props['data-activation'], true);
    reduce = true; view.render(); view.flush(); reduce = false;
    assert.equal(byClass(view.render(), 'zero-chat-send-motion').props['data-activation'], false, 'changing preference clears an in-flight decorative pop');
  } finally { view.restore(); window.matchMedia = original; }
});

test('accepted decoration clears after its display window even when CSS animations are disabled', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); reset();
  const view = harness(() => Composer({ onSend: () => true }));
  try {
    view.render(); view.flush(); type(view.render(), 'accepted');
    (byLabel(view.render(), 'Send').props.onClick as () => void)(); view.render(); view.flush();
    t.mock.timers.tick(259);
    assert.equal(byClass(view.render(), 'zero-chat-send-motion').props['data-activation'], true);
    t.mock.timers.tick(1);
    const tree = view.render(); assert.equal(byClass(tree, 'zero-chat-send-motion').props['data-activation'], false);
    assert.equal(byClass(tree, 'zero-chat-send-outgoing'), undefined);
  } finally { view.restore(); }
});

test('composer light is decorative perimeter geometry and has no request or interaction authority', () => {
  reset(); const view = harness(() => Composer({ onSend: () => false, working: true }));
  try {
    const tree = view.render();
    const light = byClass(tree, 'zero-chat-perimeter');
    assert.ok(light, 'bounded SVG path follows the composer perimeter');
    assert.equal(light.props['aria-hidden'], true);
    assert.equal(light.props.focusable, 'false');
    const paths = nodes(light).filter(e => e.type === 'rect');
    assert.equal(paths.length, 1, 'one segment for idle focus and model work');
    assert.ok(paths.every(e => e.props.pathLength === 1000));
    assert.equal(byClass(tree, 'zero-chat-composer').props['data-working'], true);
    assert.equal(byLabel(tree, 'Send').props.disabled, true, 'light never enables Send');
    assert.doesNotMatch(String(byLabel(tree, 'Reasoning').props.className), /bg-ready|text-ready|font-medium/);
  } finally { view.restore(); }
});
