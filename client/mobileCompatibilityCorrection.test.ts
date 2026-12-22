import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import * as React from 'react';
import { elements, harness, settle, words } from './phase2dUiHarness';
import type { Attachment } from '../src/lib/zeroos/types';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
const resize = new Set<() => void>();
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, innerWidth: 375, innerHeight: 812,
  addEventListener: (name: string, fn: () => void) => { if (name === 'resize') resize.add(fn); },
  removeEventListener: (name: string, fn: () => void) => { if (name === 'resize') resize.delete(fn); },
} });
const [{ Composer }, { Textarea }, { useZeroOS: store }, { ScrollArea }, { FilesView }, { RecentlyDeletedView },
  { ProjectArchiveDialog }, { ChatPane }] = await Promise.all([
  import('../src/components/zeroos/Composer'), import('../src/components/ui/textarea'), import('../src/lib/zeroos/store'),
  import('../src/components/ui/scroll-area'), import('../src/components/zeroos/workspace'),
  import('../src/components/zeroos/RecentlyDeletedView'), import('../src/components/zeroos/ProjectArchiveDialog'),
  import('../src/components/zeroos/ChatPane'),
]);
type Props = Record<string, unknown>;
const nodes = (tree: React.ReactNode) => elements(tree) as React.ReactElement<Props>[];
const input = (tree: React.ReactNode) => nodes(tree).find(e => e.type === Textarea)!;
const label = (tree: React.ReactNode, name: string) => nodes(tree).find(e => e.props['aria-label'] === name)!;
const hasClass = (e: React.ReactElement<Props>, name: string) => String(e.props.className ?? '').split(/\s+/).includes(name);
const isExpanded = (tree: React.ReactNode) => /col-span-[34]/.test(String(input(tree).props.className));
function reset(width = 375, nav: 'chat' | 'imagine' = 'chat', capability: 'auto' | 'image' | 'coding' = 'auto', established = false) {
  values.clear(); window.innerWidth = width; window.innerHeight = width === 375 ? 812 : width === 390 ? 844 : 852;
  store.setState({ nav, capability, sending: false, currentId: 'draft', access: 'user', projects: [], reasoningChats: {}, activeTask: null,
    conversations: [{ id: 'draft', title: '', createdAt: 1, updatedAt: 1, messages: established
      ? [{ id: 'old', role: 'user', content: 'Earlier question', createdAt: 1 }] : [] }] });
}
// Synthetic layout metrics enter the real textarea layout path. The DOM fixture
// models wrapping at the measured column width and grid stretching at nonzero height.
function measuredInput(width: number, nav: 'chat' | 'imagine', tool = false) {
  const style = { height: '', overflowY: '', width: '' };
  let expanded = false;
  const gridWidth = width - 42; // current phone slot + composer border/insets
  const controls = [{ offsetWidth: tool ? 191 : 44 }, ...(nav === 'chat' ? [{ offsetWidth: 52 }] : []), { offsetWidth: 44 }];
  const el = { value: '', style, parentElement: { clientWidth: gridWidth, children: [] as unknown[] },
    get scrollHeight() {
      const actualWidth = style.width ? Number.parseFloat(style.width) : expanded ? gridWidth : gridWidth - controls.reduce((sum, c) => sum + c.offsetWidth, 0);
      const columns = Math.max(1, Math.floor((actualWidth - 16) / 8));
      const lines = this.value.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / columns)), 0);
      return Math.max(16 + lines * 20, Number.parseFloat(style.height) || 0);
    },
  };
  el.parentElement.children = [controls[0], el, ...controls.slice(1)];
  return { el, mount(tree: React.ReactNode) {
    expanded = isExpanded(tree);
    (input(tree).props.ref as React.RefObject<unknown>).current = el;
  } };
}
function change(tree: React.ReactNode, el: { value: string }, value: string) {
  el.value = value; (input(tree).props.onChange as (e: unknown) => void)({ target: el });
}
const sentence = 'Please help me plan a quiet weekend away soon.';
assert.ok(sentence.length <= 64);
for (const width of [375, 390, 393]) for (const nav of ['chat', 'imagine'] as const) for (const established of [false, true]) {
  test(`M1 ${width} ${nav} ${established ? 'established' : 'new'} measured short wrap expands and shrinks`, () => {
    reset(width, nav, 'auto', established); const dom = measuredInput(width, nav);
    const view = harness(() => Composer({ onSend: () => false }));
    try {
      let tree = view.render(); dom.mount(tree); view.flush(); change(tree, dom.el, sentence);
      tree = view.render(); assert.ok(isExpanded(tree), 'natural wrapping must promote the existing expanded row');
      dom.mount(tree); view.flush(); assert.ok(Number.parseFloat(dom.el.style.height) > 36);
      // This shorter draft fits the expanded row but still wraps in the collapsed column.
      change(tree, dom.el, 'Please help me plan a quiet weekend.'); tree = view.render(); dom.mount(tree); view.flush();
      for (let i = 0; i < 4; i++) { tree = view.render(); dom.mount(tree); resize.forEach(fn => fn()); view.flush(); assert.ok(isExpanded(tree), 'no width feedback oscillation'); }
      change(tree, dom.el, 'Hi'); tree = view.render(); dom.mount(tree); view.flush();
      assert.equal(isExpanded(tree), false); assert.equal(dom.el.style.height, '36px'); assert.equal(dom.el.style.overflowY, 'hidden');
      change(tree, dom.el, 'one\ntwo'); tree = view.render(); dom.mount(tree); view.flush(); assert.ok(isExpanded(tree));
      change(tree, dom.el, Array.from({ length: 40 }, () => 'line').join('\n')); tree = view.render(); dom.mount(tree); view.flush();
      assert.ok(Number.parseFloat(dom.el.style.height) <= ({ 375: 225, 390: 235, 393: 238 }[width] ?? 238), 'existing viewport cap remains'); assert.equal(dom.el.style.overflowY, 'auto');
    } finally { view.restore(); }
  });
}
for (const capability of ['image'] as const) test(`M1 tool ${capability} uses the narrower column without changing exit semantics`, () => {
  reset(375, 'chat', capability); const dom = measuredInput(375, 'chat', true);
  const view = harness(() => Composer({ onSend: () => false }));
  try {
    const tree = view.render(); dom.mount(tree); view.flush(); change(tree, dom.el, 'Please help.');
    assert.ok(isExpanded(view.render()));
    const exit = label(view.render(), 'Exit Create image');
    assert.ok(hasClass(exit, 'zero-chat-tool-exit')); (exit.props.onClick as () => void)(); assert.equal(store.getState().capability, 'auto');
  } finally { view.restore(); }
});
test('M1 desktop remains collapsed for short drafts and resize retires only phone wrapping', () => {
  reset(); const dom = measuredInput(375, 'chat'); const view = harness(() => Composer({ onSend: () => false }));
  try {
    let tree = view.render(); dom.mount(tree); view.flush(); change(tree, dom.el, sentence); tree = view.render(); dom.mount(tree); view.flush();
    assert.ok(isExpanded(tree)); window.innerWidth = 640; resize.forEach(fn => fn());
    tree = view.render(); assert.equal(isExpanded(tree), false); dom.mount(tree); view.flush(); assert.equal(dom.el.style.height, '36px');
    change(tree, dom.el, sentence); assert.equal(isExpanded(view.render()), false);
    change(tree, dom.el, 'one\ntwo'); assert.ok(isExpanded(view.render()));
  } finally { view.restore(); }
});

const css = fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
function mediaBlocks(query: string) {
  const blocks: string[] = []; let start = 0;
  while ((start = css.indexOf(query, start)) !== -1) {
    const open = css.indexOf('{', start); let depth = 1, end = open + 1;
    while (depth && end < css.length) { if (css[end] === '{') depth++; if (css[end] === '}') depth--; end++; }
    blocks.push(css.slice(open + 1, end - 1)); start = end;
  }
  return blocks.join('\n');
}
const phoneRules = mediaBlocks('@media (max-width: 639px)');
const touchRules = mediaBlocks('@media (max-width: 639px), (pointer: coarse)');
function scopedRule(scope: string, selector: string) {
  const rule = scope.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]+)\\}`));
  assert.ok(rule, `${selector} needs a scoped presentation rule`); return rule[1];
}
function onlyScoped(selector: string, scope: string) {
  assert.equal(css.split(selector).length - 1, scope.split(selector).length - 1, `${selector} must have no desktop override`);
}
test('M2 long Library list is bounded and keeps late-row source identity and attachment expansion', async t => {
  reset(); const sources = Array.from({ length: 30 }, (_, i) => ({ id: `source-${i}`, name: `source-${i}.txt`, sha256: 'a'.repeat(64), state: 'inactive', availability: 'available' }));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, data: { sources } }));
  const sent: Attachment[][] = []; const view = harness(() => Composer({ onSend: (_text, files) => { sent.push(files); return true; } }));
  try {
    const dialog = nodes(view.render()).find(e => typeof e.props.onOpenChange === 'function' && words(e).includes('Attach an imported'))!;
    (dialog.props.onOpenChange as (open: boolean) => void)(true); view.render(); view.flush(); await settle();
    const tree = view.render(); const list = nodes(tree).find(e => e.type === ScrollArea)!;
    assert.ok(hasClass(list, 'zero-chat-library-list'));
    const rule = scopedRule(phoneRules, '.zero-chat-library-list'); assert.match(rule, /height:\s*min\(18rem,\s*calc\(90dvh\s*-\s*10rem\)\)/);
    onlyScoped('.zero-chat-library-list', phoneRules);
    const viewport = nodes(ScrollArea({ children: list.props.children as React.ReactNode })).find(e => String(e.props.className).includes('h-full'))!;
    assert.ok(viewport, 'shared viewport fills the definite local root height');
    const rows = nodes(list).filter(e => e.type === 'button'); assert.equal(rows.length, 30);
    assert.ok(rows.every(e => hasClass(e, 'zero-chat-library-source')));
    assert.ok(30 * 44 > 288, 'late rows require real viewport scrolling');
    (rows.at(-1)!.props.onClick as () => void)(); assert.ok(isExpanded(view.render()), 'attachment still expands composer');
    (label(view.render(), 'Send').props.onClick as () => void)();
    assert.deepEqual(sent, [[{ id: `lib1:source-29:${'a'.repeat(64)}`, name: 'source-29.txt', kind: 'file' }]]);
  } finally { view.restore(); }
});
test('N1 all four local targets receive 44px phone/coarse sizing only', async t => {
  for (const selector of ['.zero-chat-tool-exit', '.zero-chat-library-source', '.zero-chat-image-close', '.zero-project-archive-choice']) {
    assert.match(scopedRule(touchRules, selector), /min-height:\s*44px/); onlyScoped(selector, touchRules);
  }
  for (const selector of ['.zero-chat-tool-exit', '.zero-chat-image-close']) assert.match(scopedRule(touchRules, selector), /min-width:\s*44px/);
  assert.match(scopedRule(touchRules, '.zero-chat-tool-pill'), /min-height:\s*44px/);
  reset(); t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, data: {
    project: { id: 'fixture-project', name: 'Fixture', state: 'active' }, token: 'fixture', revisions: { user: 1, advanced: 1, admin: 1 }, members: [],
  } }));
  const view = harness(() => ProjectArchiveDialog({ projectId: 'fixture-project', onClose() {}, onArchive: async () => true }));
  try {
    view.render(); view.flush(); await settle(); const tree = view.render();
    const labels = nodes(tree).filter(e => e.type === 'label'); assert.equal(labels.length, 2);
    assert.ok(labels.every(e => hasClass(e, 'zero-project-archive-choice')));
    const radios = nodes(tree).filter(e => e.type === 'input' && e.props.type === 'radio');
    assert.equal(radios[0].props.checked, true); (radios[1].props.onChange as () => void)();
    assert.equal(nodes(view.render()).find(e => e.type === 'input' && e.props.type === 'radio')!.props.checked, false);
  } finally { view.restore(); }
});
test('N1 expanded image Close retains its callback with the local target opt-in', () => {
  reset(); store.setState({ conversations: [{ id: 'draft', title: '', createdAt: 1, updatedAt: 1, messages: [
    { id: 'image-message', role: 'assistant', content: '', createdAt: 1, attachments: [{ id: 'pixel', name: 'pixel.png', kind: 'image', dataUrl: 'data:image/png;base64,fixture' }] },
  ] }] });
  const view = harness(() => ChatPane());
  try {
    const opener = nodes(view.render()).find(e => e.type === 'button' && nodes(e).some(child => child.type === 'img'))!;
    assert.ok(opener); (opener.props.onClick as () => void)(); const close = label(view.render(), 'Close image');
    assert.ok(hasClass(close, 'zero-chat-image-close')); (close.props.onClick as () => void)(); assert.equal(label(view.render(), 'Close image'), undefined);
  } finally { view.restore(); }
});
test('N2 only the three native selects opt into phone sizing while preserving options and state', () => {
  reset(); const rule = scopedRule(phoneRules, '.zero-mobile-select');
  assert.match(rule, /min-height:\s*44px/); assert.match(rule, /font-size:\s*16px/);
  assert.match(rule, /max-width:\s*100%/); assert.match(rule, /min-width:\s*0/); onlyScoped('.zero-mobile-select', phoneRules);
  const library = harness(() => FilesView());
  try {
    const tree = library.render(); const filter = label(tree, 'Filter Library type'); const sort = label(tree, 'Sort Library');
    assert.ok(hasClass(filter, 'zero-mobile-select')); assert.ok(hasClass(sort, 'zero-mobile-select'));
    assert.deepEqual(nodes(sort).filter(e => e.type === 'option').map(e => e.props.value), ['name', 'date', 'size']);
    (sort.props.onChange as (e: unknown) => void)({ target: { value: 'size' } }); assert.equal(label(library.render(), 'Sort Library').props.value, 'size');
    (filter.props.onChange as (e: unknown) => void)({ target: { value: 'all' } }); assert.equal(label(library.render(), 'Filter Library type').props.value, 'all');
  } finally { library.restore(); }
  const recovery = harness(() => RecentlyDeletedView());
  try {
    const sort = label(recovery.render(), 'Sort Recently Deleted'); assert.ok(hasClass(sort, 'zero-mobile-select'));
    assert.deepEqual(nodes(sort).filter(e => e.type === 'option').map(e => e.props.value), ['soonest', 'latest', 'name-asc', 'name-desc', 'recently-deleted', 'oldest-deleted']);
    (sort.props.onChange as (e: unknown) => void)({ target: { value: 'name-desc' } }); assert.equal(label(recovery.render(), 'Sort Recently Deleted').props.value, 'name-desc');
  } finally { recovery.restore(); }
});
