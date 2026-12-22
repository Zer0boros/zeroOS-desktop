import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import fs from 'node:fs';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { harness, settle, words, deferred } from './phase2dUiHarness.ts';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../src/components/ui/dialog.tsx';
import type { PendingAssetCleanup } from '../src/lib/zeroos/assetsApi.ts';
import { Button } from '../src/components/ui/button.tsx';
import { MemoryCard } from '../src/components/zeroos/presentation/Memory.tsx';
import { revalidateStudioAccess, studioAccess, pauseStudioContent } from '../src/lib/zeroos/studioAccess.ts';

// Breaks caught: native UI calls, executing before consent, retargeted/duplicate
// acceptance, lost guards/errors, inaccessible/unbounded themed composition.
function nativeCalls(source: string): string[] {
  const tree = ts.createSourceFile('ui.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const aliases = new Set<string>(); const calls: string[] = [];
  const browser = (n: ts.Node) => ['window', 'globalThis', 'self'].includes(n.getText(tree));
  const native = (n: ts.Node) => ts.isPropertyAccessExpression(n) && browser(n.expression)
    && ['confirm', 'alert', 'prompt'].includes(n.name.text)
    || ts.isElementAccessExpression(n) && browser(n.expression) && ts.isStringLiteralLike(n.argumentExpression)
      && ['confirm', 'alert', 'prompt'].includes(n.argumentExpression.text);
  function visit(n: ts.Node) {
    if (ts.isVariableDeclaration(n) && n.initializer) {
      if (ts.isIdentifier(n.name) && native(n.initializer)) aliases.add(n.name.text);
      if (ts.isObjectBindingPattern(n.name) && browser(n.initializer)) {
        for (const e of n.name.elements) if (['confirm', 'alert', 'prompt'].includes((e.propertyName ?? e.name).getText(tree))) aliases.add(e.name.getText(tree));
      }
    }
    if (ts.isCallExpression(n) && (native(n.expression) || ts.isIdentifier(n.expression) && aliases.has(n.expression.text))) calls.push(n.getText(tree));
    ts.forEachChild(n, visit);
  }
  visit(tree); return calls;
}
test('production operation UI contains no browser-native dialog calls (AST, not substring)', () => {
  const dir = new URL('../src/components/', import.meta.url);
  const calls = fs.readdirSync(dir, { recursive: true }).filter(n => /\.tsx?$/.test(String(n))).flatMap(n =>
    nativeCalls(fs.readFileSync(new URL(String(n), dir), 'utf8')).map(c => `${String(n)}: ${c}`));
  assert.deepEqual(calls, []);
  assert.deepEqual(nativeCalls('options.confirm(); server.confirm(token); /* window.confirm("x") */ const text="window.alert()";'), []);
  assert.equal(nativeCalls('window.confirm("x"); const ask=window.prompt; ask("x"); const {alert: notify}=window; notify("x");').length, 3);
});

const notices: string[] = [];
const toast = Object.assign((s: string) => notices.push(s), { success: (s: string) => notices.push(s), error: (s: string) => notices.push(s) });
mock.module('sonner', { exports: { toast } } as never);
const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
let poll: (() => void) | undefined;
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
  setInterval: (fn: () => void) => { poll = fn; return 1; }, clearInterval: () => {},
  setTimeout: (fn: () => void) => { poll = fn; return 1; }, clearTimeout: () => {},
  confirm: () => false, // BASE fails by absence of modal, never by performing deletion.
} });
const [{ useZeroOS }, workspace, { CodingAgentView }, { StorageView }, notice, { conversationDurability }] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'), import('../src/components/zeroos/workspace.tsx'),
  import('../src/components/zeroos/CodingAgentView.tsx'), import('../src/components/zeroos/system/Storage.tsx'),
  import('../src/components/zeroos/ConversationSaveNotice.tsx'), import('../src/lib/zeroos/conversationApi.ts'),
]);
type Props = { children?: React.ReactNode; actions?: React.ReactNode; className?: string; disabled?: boolean;
  open?: boolean; 'aria-label'?: string; 'aria-pressed'?: boolean;
  onClick?: (event: { currentTarget: ReturnType<typeof invoker> }) => unknown;
  onOpenChange?: (open: boolean) => void; onCloseAutoFocus?: (event: { preventDefault(): void }) => void };
type Node = React.ReactElement<Props>;
const flat = (v: React.ReactNode): Node[] => Array.isArray(v) ? v.flatMap(flat) : React.isValidElement(v) ? [v as Node, ...flat((v as Node).props.children), ...flat((v as Node).props.actions)] : [];
const text = (v: React.ReactNode) => words(v).replace(/\s+/g, ' ').trim();
function button(v: React.ReactNode, label: string) {
  const found = flat(v).find(n => n.props.onClick && (text(n.props.children) === label || n.props['aria-label'] === label));
  assert.ok(found, `Missing button ${label}`); return found;
}
function modal(v: React.ReactNode) {
  const found = flat(v).find(n => n.type === Dialog && n.props.open);
  assert.ok(found, 'operation must open the existing themed Dialog before doing anything'); return found;
}
function expandNotice(v: React.ReactNode): React.ReactNode {
  if (Array.isArray(v)) return v.map(expandNotice);
  if (!React.isValidElement(v)) return v;
  const n = v as Node;
  if (n.type === notice.SaveNotice) return expandNotice(notice.SaveNotice(n.props as Parameters<typeof notice.SaveNotice>[0]));
  return React.cloneElement(n, { children: expandNotice(n.props.children) });
}
const memory = (id: string) => ({ id, title: `Kite ${id}`, body: 'Red kite', class: 'A', provenance: { sourceType: 'manual', createdBy: 'user' }, kind: 'fact', scope: 'personal', status: 'active', tags: [], createdAt: 1, updatedAt: 1 });
const source = (id: string) => ({ id, name: `Notes ${id}.txt`, sourceType: 'import', state: 'active', sizeBytes: 10, chunks: 1, indexedAt: 1, sha256: 'a'.repeat(64) });
const task = (id: string, status = 'review_ready') => ({ id, projectId: 'project-a', prompt: 'Synthetic candidate', status, createdAt: 1, updatedAt: 1, targetPaths: [], evidence: [], binding: { digest: `digest-${id}` } });
const volume = (id: string) => ({ id, name: `Disk ${id}`, kind: 'external', state: 'mounted', mountPoint: `/Volumes/${id}`, fileSystem: 'APFS', totalBytes: 1000, usedBytes: 500, freeBytes: 500 });
const pending = (id: string) => ({ id, committedAt: '2026-10-01T00:00:00Z', status: 'pending' as const, message: 'Verified pending cleanup' });
let memories: ReturnType<typeof memory>[], sources: ReturnType<typeof source>[], tasks: ReturnType<typeof task>[], volumes: ReturnType<typeof volume>[];
let calls: Array<{ path: string; body: Record<string, unknown> | string | null }>; let fail = false;
let gate: ReturnType<typeof deferred<Response>> | null;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input)); const p = url.pathname;
  if (init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>; calls.push({ path: p, body });
    if (gate) return gate.promise;
    if (fail) return Response.json({ ok: false, error: 'Synthetic operation failed' }, { status: 409 });
    return Response.json({ ok: true, data: p.endsWith('/eject') ? { inventory: { available: true, volumes }, message: 'Safely ejected' } : p.startsWith('/coding/') ? tasks[0] : { id: body.id, cleanupPending: false } });
  }
  let data: unknown;
  if (p === '/session') return Response.json({ ok: true });
  if (p === '/health') return Response.json({ ok: true, service: 'zeroos-supervisor-api' });
  if (p === '/identity/context') return Response.json({ data: { status: 'ready', context: {
    account: 'studio', sessionId: 'synthetic-confirmations', writer: 'ok', subcontexts: { content: true, admin: true },
  } } });
  if (p === '/memory') data = { memories, path: '/synthetic/memory' };
  else if (p === '/continuity') data = { chronicleCount: 0, modelLedgerCount: 0, evolutionCount: 0 };
  else if (p === '/knowledge') data = { sources, totals: { active: 1, sources: sources.length, chunks: 1 } };
  else if (p === '/coding/status') data = { projects: [{ id: 'project-a', name: 'Synthetic project', approvalScope: 'scope' }], tasks, activeTaskId: null, limits: { maxTargetFiles: 8 } };
  else if (p === '/storage/volumes') data = { available: true, source: 'synthetic', volumes };
  else if (p.includes('telemetry')) data = { available: false, devices: [], backupEvents: [], backupSummary: { durationSeconds: null } };
  else if (p === '/conversations') { calls.push({ path: p, body: url.searchParams.get('access') }); if (gate) return gate.promise; data = { workspace: { schemaVersion: 2, access: url.searchParams.get('access'), revision: 1, savedAt: 1, currentId: '', conversations: [] } }; }
  else throw new Error(`Unscheduled fixture GET ${p}`);
  return Response.json({ ok: true, data });
};
const discardOriginal = conversationDurability.discardRecovery.bind(conversationDurability);
conversationDurability.discardRecovery = access => { calls.push({ path: 'discardRecovery', body: access }); discardOriginal(access); };
function reset(status = 'review_ready') {
  notices.length = 0; calls = []; fail = false; gate = null; poll = undefined;
  memories = [memory('a'), memory('b')]; sources = [source('a')]; tasks = [task('a', status)]; volumes = [volume('a')];
  useZeroOS.setState({ access: 'admin', lifecycle: 'ready', nav: 'chat', projects: [], dataRootInfo: null });
  for (const access of ['user', 'advanced', 'admin'] as const) Object.assign(conversationDurability.get(access), {
    status: 'conflict', revision: 0, generation: 0, pending: 0, activeRequests: 0, resolving: false, message: '', candidate: null,
    recovery: { conversations: [], currentId: '', baseRevision: 0 }, sparseCandidate: null, sparseRecovery: null,
    rawRecovery: null, recoveryReadFailed: false, hydrationRequired: false, restored: false, storageWarning: false,
  });
}
let cleanups: PendingAssetCleanup[];
type Inventory = NonNullable<NonNullable<Parameters<typeof workspace.AssetsView>[0]>['inventory']>;
const assetInventory: Inventory = { get assets() { return []; }, setAssets: () => {}, get pendingCleanups() { return cleanups; },
  setPendingCleanups: (v) => { cleanups = typeof v === 'function' ? v(cleanups) : v; }, loading: false, setLoading: () => {}, error: '', setError: () => {}, invalidate: () => {}, refresh: async () => {} };
const cases = [
  { name: 'N1 Knowledge', render: () => { const e = workspace.KnowledgeView() as Node; return (e.type as (props: unknown) => React.ReactNode)(e.props); }, trigger: 'Remove Notes a.txt', title: 'Remove Knowledge source?', label: 'Remove source', body: /Notes a.txt.*canonical project file.*stays untouched/, expected: { path: '/knowledge/remove', body: { id: 'a' } } },
  { name: 'N2 Memory', render: () => workspace.MemoryView(), trigger: 'Delete permanently', title: 'Permanently delete Memory?', label: 'Delete permanently', body: /Kite a.*cannot be undone/, expected: { path: '/memory/delete', body: { id: 'a', confirm: true } } },
  { name: 'N3 Asset cleanup', render: () => workspace.AssetsView({ inventory: assetInventory }), trigger: 'Retry cleanup', title: 'Retry verified Asset cleanup?', label: 'Retry cleanup', body: /a.*original deletion proof/, expected: { path: '/assets/delete', body: { id: 'a', confirm: true } } },
  { name: 'N4 recovery discard', render: () => expandNotice(notice.ConversationSaveNotice()), trigger: 'Discard recovery copy…', title: 'Permanently discard recovery copy?', label: 'Discard recovery copy', body: /Permanently discard.*Export it first/, expected: { path: 'discardRecovery', body: 'admin' } },
  { name: 'N5 Coding discard', render: () => CodingAgentView(), trigger: 'Clean up candidate', title: 'Discard isolated candidate?', label: 'Discard candidate', body: /isolated candidate.*No primary repository files/, expected: { path: '/coding/tasks/discard', body: { id: 'a' } } },
  { name: 'N6 Coding approve', render: () => CodingAgentView(), trigger: 'Approve for Merge Gate', title: 'Approve candidate?', label: 'Approve for Merge Gate', body: /Approve this candidate for the human Merge Gate/, expected: { path: '/coding/tasks/review', body: { id: 'a', decision: 'approve', note: '', candidateDigest: 'digest-a' } } },
  { name: 'N6 Coding reject', render: () => CodingAgentView(), trigger: 'Reject', title: 'Reject candidate?', label: 'Reject', body: /remain isolated until discarded/, expected: { path: '/coding/tasks/review', body: { id: 'a', decision: 'reject', note: '', candidateDigest: 'digest-a' } } },
  { name: 'N7 Coding Apply', render: () => CodingAgentView(), trigger: 'Apply to repository', title: 'Apply approved candidate?', label: 'Apply to repository', body: /clean and unchanged since generation/, status: 'approved', expected: { path: '/coding/tasks/merge', body: { id: 'a', confirm: true, candidateDigest: 'digest-a' } } },
  { name: 'N8 server version', render: () => expandNotice(notice.ConversationSaveNotice()), trigger: 'Load server version…', title: 'Load current server version?', label: 'Load server version', body: /retained previous recovery copy.*Export available local work/, expected: { path: '/conversations', body: 'admin' } },
  { name: 'N9 Eject', render: () => StorageView(), trigger: 'Eject', title: 'Eject volume safely?', label: 'Eject', body: /Disk a safely.*files on this volume are closed/, expected: { path: '/storage/volumes/eject', body: { volumeId: 'a' } } },
];
async function mounted(c: typeof cases[number]) {
  reset(c.status); cleanups = [pending('a')];
  if (c === cases[8]) {
    await revalidateStudioAccess();
    assert.equal(studioAccess.get().phase, 'allowed');
  }
  const view = harness(c.render);
  view.render(); view.flush(); await settle(); view.render(); view.flush();
  return view;
}
const invoker = () => ({ isConnected: true, focus: () => {} });
function click(n: Node, origin = invoker()) { assert.ok(n.props.onClick); return n.props.onClick({ currentTarget: origin }); }
for (const c of cases) {
  test(`${c.name}: opens before execution; exact meaning, once-only captured API and invoker focus`, async () => {
    const v = await mounted(c);
    try {
      let focus = 0; const origin = { isConnected: true, focus: () => { focus++; } };
      click(button(v.render(), c.trigger), origin);
      const m = modal(v.render()); assert.deepEqual(calls, []);
      assert.ok(flat(m).some(n => n.type === DialogTitle && text(n.props.children) === c.title));
      const desc = flat(m).find(n => n.type === DialogDescription); assert.ok(desc); assert.match(text(desc.props.children), c.body);
      const content = flat(m).find(n => n.type === DialogContent)!;
      assert.match(content.props.className!, /overflow-wrap:anywhere/);
      for (const n of flat(m).filter(n => n.type === Button)) assert.match(n.props.className!, /min-h-11.*whitespace-normal/);
      assert.ok(content.props.onCloseAutoFocus); content.props.onCloseAutoFocus({ preventDefault() {} }); assert.equal(focus, 1);
      const confirm = button(m, c.label); click(confirm); click(confirm); await settle();
      assert.deepEqual(calls, [c.expected]); assert.ok(!flat(v.render()).some(n => n.type === Dialog && n.props.open));
    } finally { v.restore(); }
  });
  for (const dismiss of ['Cancel', 'Close', 'Escape', 'backdrop']) test(`${c.name}: ${dismiss} performs no operation and consumes intent`, async () => {
    const v = await mounted(c);
    try {
      click(button(v.render(), c.trigger)); const m = modal(v.render()); const oldConfirm = button(m, c.label);
      if (dismiss === 'Cancel') click(button(m, 'Cancel'));
      else { assert.ok(m.props.onOpenChange); m.props.onOpenChange(false); } // Existing shared Radix close/Escape/outside route; real DOM dispatch is owner UAT.
      click(oldConfirm); await settle(); assert.deepEqual(calls, []);
      assert.ok(!flat(v.render()).some(n => n.type === Dialog && n.props.open));
    } finally { v.restore(); }
  });
  test(`${c.name}: access change and unmount retire captured intent`, async () => {
    const v = await mounted(c);
    try {
      click(button(v.render(), c.trigger)); const old = button(modal(v.render()), c.label);
      useZeroOS.setState({ access: 'user' }); v.render(); v.flush(); click(old); await settle(); assert.deepEqual(calls, []);
    } finally { v.restore(); }
    const next = await mounted(c);
    try { click(button(next.render(), c.trigger)); const old = button(modal(next.render()), c.label); next.unmount(); click(old); await settle(); assert.deepEqual(calls, []); }
    finally { next.restore(); }
  });
}
test('Memory selection, disappearing Knowledge/Asset/volume and changed Coding digest retire targets', async () => {
  for (const index of [0, 1, 2, 5, 9]) {
    const c = cases[index]; const v = await mounted(c);
    try {
      click(button(v.render(), c.trigger)); const old = button(modal(v.render()), c.label);
      if (index === 0) { sources = []; click(button(v.render(), 'Re-index')); await settle(); calls = []; }
      if (index === 1) {
        const cards = flat(v.render()).filter(n => n.type === MemoryCard)
          .map(n => MemoryCard(n.props as Parameters<typeof MemoryCard>[0]) as Node);
        const row = cards.find(n => n.props.onClick && n.props['aria-pressed'] === false && text(n.props.children).includes('Kite b'));
        assert.ok(row); click(row);
      }
      if (index === 2) cleanups = [];
      if (index === 5) { tasks = [task('a')]; tasks[0].binding.digest = 'new-digest'; poll?.(); }
      if (index === 9) { volumes = [volume('b')]; poll?.(); }
      await settle(); v.render(); v.flush(); click(old); await settle(); assert.deepEqual(calls, [], c.name);
    } finally { v.restore(); }
  }
});
test('Memory/cleanup/Eject retain pending labels, disabled triggers and original failure feedback', async () => {
  for (const index of [1, 2, 9]) {
    const c = cases[index]; const v = await mounted(c);
    try {
      gate = deferred<Response>(); click(button(v.render(), c.trigger)); click(button(modal(v.render()), c.label));
      const tree = v.render();
      const label = index === 2 ? 'Retrying…' : index === 9 ? 'Awaiting confirmation / eject…' : 'Delete permanently';
      assert.equal(button(tree, label).props.disabled, true);
      gate.resolve(Response.json({ ok: false, error: 'Synthetic operation failed' }, { status: 409 }));
      await settle(); assert.ok(notices.includes('Synthetic operation failed')); assert.equal(button(v.render(), c.trigger).props.disabled, false);
    } finally { v.restore(); }
  }
});
test('server-version guards/detail branches and existing resolving error remain intact', async () => {
  const c = cases[8]; const v = await mounted(c);
  try {
    const state = conversationDurability.get('admin');
    for (const field of ['pending', 'activeRequests', 'resolving'] as const) {
      Object.assign(state, { [field]: field === 'resolving' ? true : 1 }); assert.equal(button(v.render(), c.trigger).props.disabled, true);
      Object.assign(state, { [field]: field === 'resolving' ? false : 0 });
    }
    state.candidate = { conversations: [], currentId: '', baseRevision: 0 };
    assert.ok(state.recovery);
    const blocked = button(v.render(), c.trigger);
    assert.equal(blocked.props.disabled, true);
    click(blocked);
    assert.ok(!flat(v.render()).some(n => n.type === Dialog && n.props.open));
    assert.deepEqual(calls, []);
    state.recovery = null;
    assert.equal(button(v.render(), c.trigger).props.disabled, false);
    click(button(v.render(), c.trigger)); assert.match(text(modal(v.render())), /unsaved local candidate will remain as a separate recovery copy/);
    click(button(modal(v.render()), 'Cancel'));
    state.candidate = null; state.recovery = null; state.rawRecovery = 'untrusted';
    click(button(v.render(), c.trigger)); assert.match(text(modal(v.render())), /Unreadable recovery data cannot establish/);
    state.activeRequests = 1; v.render(); v.flush(); click(button(modal(v.render()), c.label)); await settle(); assert.deepEqual(calls, []);
  } finally { v.restore(); }
});
test('actual shared Dialog supplies accessible SSR title/body and bounded themed content; DOM events deferred', () => {
  const html = renderToStaticMarkup(React.createElement(Dialog, { open: true },
    React.createElement(DialogTitle, null, 'Remove Knowledge source?'), React.createElement(DialogDescription, null, 'Canonical file stays untouched.')));
  assert.match(html, /<h2[^>]*id=/); assert.match(html, /<p[^>]*id=/); assert.match(html, /Canonical file stays untouched/);
  const view = harness(() => DialogContent({ children: 'LongName'.repeat(100), onCloseAutoFocus: () => {} }));
  let content: Node;
  try { content = view.render() as Node; } finally { view.restore(); }
  const inner = flat(content).find(n => String(n.props.className).includes('zero-dialog')); assert.ok(inner);
  assert.match(inner.props.className!, /90dvh/); assert.match(inner.props.className!, /100vw/); assert.match(inner.props.className!, /overflow-y-auto/);
  assert.equal(typeof inner.props.onCloseAutoFocus, 'function');
  const markup = renderToStaticMarkup(React.createElement(Button, { variant: 'destructive' }, 'Delete permanently'));
  assert.match(markup, /h-11/); assert.match(markup, /bg-fail/);
  const css = fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.zero-dialog[^}]*--zero-day/s);
});

test('a paused Studio content lease cannot load a server version even with an open confirmation', async () => {
  const c = cases[8]; const v = await mounted(c);
  try {
    click(button(v.render(), c.trigger)); const confirm = button(modal(v.render()), c.label);
    pauseStudioContent();
    assert.equal(studioAccess.get().phase, 'checking');
    click(confirm); await settle();
    assert.deepEqual(calls, []);
    assert.equal(conversationDurability.get('admin').resolving, false);
  } finally { v.restore(); }
});

test('server-version existing resolving guard and inline error survive a failed canonical load', async () => {
  const c = cases[8]; const v = await mounted(c);
  try {
    gate = deferred<Response>(); click(button(v.render(), c.trigger)); click(button(modal(v.render()), c.label));
    assert.equal(button(v.render(), c.trigger).props.disabled, true);
    gate.resolve(Response.json({ ok: false, error: 'Synthetic canonical load failed' }, { status: 409 }));
    await settle(); assert.match(text(v.render()), /Synthetic canonical load failed/);
    assert.equal(button(v.render(), c.trigger).props.disabled, false);
    assert.deepEqual(calls, [{ path: '/conversations', body: 'admin' }]);
  } finally { v.restore(); }
});
for (const index of [0, 4, 5, 6, 7]) test(`${cases[index].name}: no invented operation lock or spinner`, async () => {
  const c = cases[index]; const v = await mounted(c);
  try {
    gate = deferred<Response>(); click(button(v.render(), c.trigger)); click(button(modal(v.render()), c.label));
    assert.notEqual(button(v.render(), c.trigger).props.disabled, true);
    gate.resolve(Response.json({ ok: false, error: 'Synthetic operation failed' }, { status: 409 }));
    await settle(); assert.deepEqual(calls, [c.expected]); assert.ok(notices.includes('Synthetic operation failed'));
  } finally { v.restore(); }
});
