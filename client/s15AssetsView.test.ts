import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import * as icons from 'lucide-react';
import * as ReactActual from 'react';

type Node = { type: unknown; props: Record<string, unknown> };
const state: unknown[] = [];
const effects = new Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>();
const pendingEffects = new Map<number, () => void | (() => void)>();
let cursor = 0;
function changed(a?: readonly unknown[], b?: readonly unknown[]) { return !a || !b || a.length !== b.length || b.some((v, i) => !Object.is(v, a[i])); }
function useState<T>(initial: T | (() => T)): [T, (next: T | ((value: T) => T)) => void] {
  const i = cursor++;
  if (!(i in state)) state[i] = typeof initial === 'function' ? (initial as () => T)() : initial;
  return [state[i] as T, next => { state[i] = typeof next === 'function' ? (next as (v: T) => T)(state[i] as T) : next; }];
}
function useRef<T>(initial: T) { const i = cursor++; if (!(i in state)) state[i] = { current: initial }; return state[i] as { current: T }; }
function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
  const i = cursor++;
  const old = effects.get(i);
  if (!old || changed(old.deps, deps)) { pendingEffects.set(i, effect); effects.set(i, { deps, cleanup: old?.cleanup }); }
}
mock.module('react', { namedExports: { ...ReactActual, useState, useRef, useEffect,
  __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: (ReactActual as unknown as Record<string, unknown>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE } } as never);
const component = (name: string) => (props: Record<string, unknown> = {}) => ReactActual.createElement(name, props, props.children as ReactActual.ReactNode);
mock.module('lucide-react', { namedExports: { ...icons, ...Object.fromEntries(['Check','ChevronDown','Download','FileText','Folder','MessageSquare','Pause','Pencil','Plus','Search','Shield','X','FileUp','RefreshCw','Trash2','Archive','ArchiveRestore'].map(name => [name,name])) } } as never);
for (const [relative, exports] of [
  // Exercise the gallery controls without a real access session or protected network read.
  ['../src/components/zeroos/ProtectedResource.tsx', { ProtectedImage: component('img'), ProtectedDownload: component('a') }],
  ['../src/components/ui/button.tsx', { Button: component('Button') }],
  ['../src/components/ui/input.tsx', { Input: component('Input') }],
  ['../src/components/ui/textarea.tsx', { Textarea: component('Textarea') }],
  ['../src/components/ui/badge.tsx', { Badge: component('Badge') }],
  ['../src/components/ui/switch.tsx', { Switch: component('Switch') }],
  ['../src/components/ui/dialog.tsx', { Dialog: ({ open, onOpenChange, children }: { open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactActual.ReactNode }) => open ? ReactActual.createElement('Dialog', { onOpenChange }, children) : null,
    DialogContent: component('DialogContent'), DialogDescription: component('DialogDescription'), DialogTitle: component('DialogTitle') }],
  ['../src/components/ui/dropdown-menu.tsx', { DropdownMenu: component('DropdownMenu'), DropdownMenuContent: component('DropdownMenuContent'),
    DropdownMenuItem: component('DropdownMenuItem'), DropdownMenuTrigger: component('DropdownMenuTrigger') }],
  ['../src/components/zeroos/primitives.tsx', { PageHeader: component('PageHeader'), Panel: component('Panel'), Meta: component('Meta') }],
  ['../src/components/zeroos/users.tsx', { OwnAccessView: component('OwnAccessView') }],
  ['../src/components/zeroos/CodingAgentView.tsx', { CodingAgentView: component('CodingAgentView') }],
] as Array<[string, Record<string, unknown>]>) mock.module(new URL(relative, import.meta.url).href, { exports } as never);
for (const [relative, exports] of [
  ['../src/lib/zeroos/knowledgeApi.ts', { importKnowledgeFile: async () => undefined, loadKnowledgeLibrary: async () => undefined,
    reindexKnowledge: async () => undefined, removeKnowledgeSource: async () => undefined, setKnowledgeSourceActive: async () => undefined,
    syncProjectKnowledge: async () => undefined }],
  ['../src/lib/zeroos/ramPoliceApi.ts', { getRamPoliceStatus: async () => undefined }],
  ['../src/lib/zeroos/lifecycleApi.ts', { getSupervisorStatus: async () => undefined, getRuntimeAvailabilityFacts: async () => null }],
  ['../src/lib/zeroos/uiAuthority.ts', { resolveSystemAuthorityPoll: () => undefined, runtimeAuthority: () => undefined }],
  ['../src/lib/zeroos/aiRuntimeApi.ts', { aiRuntimeApi: {} }],
] as Array<[string, Record<string, unknown>]>) mock.module(new URL(relative, import.meta.url).href, { exports } as never);
mock.module(new URL('../src/lib/zeroos/hardware.ts', import.meta.url).href, { exports: { HARDWARE: {} } } as never);
mock.module(new URL('../src/lib/utils.ts', import.meta.url).href, { exports: { cn: (...values: unknown[]) => values.filter(Boolean).join(' ') } } as never);
mock.module(new URL('../src/lib/zeroos/store/index.ts', import.meta.url).href, { exports: { conversationHasContent: () => false,
  useZeroOS: (selector: (s: Record<string, unknown>) => unknown) => selector({ conversations: [], currentId: '', projects: [] }) } } as never);

const asset = { id: 'asset_img_one', createdAt: '2026-09-23T00:00:00Z', prompt: 'synthetic', filename: 'generated/one.png', sha256: 'a'.repeat(64),
  width: 100, height: 100, source: 'image-generation', presentation: { state: 'active', references: [{ access: 'user', conversationId: 'c1',
    conversationTitle: 'First', projectId: 'p1', projectName: 'Atlas', messageId: 'm1', occurrence: 0, role: 'assistant', state: 'active' }] } };
let library = [asset];
let delayedLists: Array<(rows: typeof library) => void> = [];
let deferLists = false;
let pending: Array<{ id: string; committedAt: string; status: string; message: string }> = [];
let preparation: Record<string, unknown> = {};
let deferredPreparation: Promise<Record<string, unknown>> | null = null;
let outcome: { id: string; cleanupPending: boolean } = { id: asset.id, cleanupPending: false };
let confirmError: Error | null = null;
class SyntheticAssetRequestError extends Error { constructor(message: string, readonly status: number) { super(message); } }
let prepares = 0;
let confirms = 0;
let legacyDeletes = 0;
let listReads = 0;
let pendingReads = 0;
let stateReads = 0;
const notices: string[] = [];
const browserState = new Map<string, string>();
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  addEventListener: () => {}, removeEventListener: () => {},
  sessionStorage: { getItem: (key: string) => browserState.get(key) ?? null,
    setItem: (key: string, value: string) => browserState.set(key, value) },
} });
mock.module('sonner', { exports: { toast: (s: string) => notices.push(s) } } as never);
mock.module(new URL('../src/lib/zeroos/assetsApi.ts', import.meta.url).href, { exports: {
  assetUrl: (id: string) => `/assets/${id}`, assetDownloadUrl: (id: string) => `/assets/${id}?download=1`,
  listAssets: async () => { listReads++; return deferLists ? new Promise<typeof library>(resolve => delayedLists.push(resolve)) : library; },
  listPendingAssetCleanups: async () => { pendingReads++; return pending; },
  deleteAsset: async () => { legacyDeletes++; return outcome; },
  prepareAssetDeletion: async () => { prepares++; return deferredPreparation ?? preparation; },
  confirmAssetDeletion: async () => { confirms++; if (confirmError) throw confirmError; return outcome; },
  getAssetStates: async () => { stateReads++; return {}; },
  AssetRequestError: SyntheticAssetRequestError,
} } as never);

const { AssetsView } = await import('../src/components/zeroos/workspace.tsx');
function expand(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expand);
  if (!value || typeof value !== 'object' || !('type' in value)) return value;
  const item = value as Node;
  if (typeof item.type === 'function') return expand((item.type as (props: Record<string, unknown>) => unknown)(item.props));
  return { ...item, props: { ...item.props, children: expand(item.props.children) } };
}
function nodes(value: unknown, out: Node[] = []): Node[] {
  if (Array.isArray(value)) { value.forEach(v => nodes(v, out)); return out; }
  if (value && typeof value === 'object' && 'type' in value) { const item = value as Node; out.push(item); nodes(item.props.children, out); }
  return out;
}
function content(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(content).join(' ');
  if (!value || typeof value !== 'object' || !('props' in value)) return '';
  return content((value as Node).props.children);
}
let tree: unknown;
function render() { cursor = 0; tree = expand(AssetsView()); }
async function settle() {
  render();
  const work = [...pendingEffects.entries()]; pendingEffects.clear();
  for (const [i, effect] of work) { effects.get(i)?.cleanup?.(); const cleanup = effect(); const slot = effects.get(i); if (slot) slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined; }
  await new Promise<void>(r => setImmediate(r)); render();
}
function button(label: string) { const found = nodes(tree).find(n => n.type === 'Button' && content(n.props.children).trim() === label); assert.ok(found, `Missing button ${label}`); return found; }
function reset() { state.length = 0; effects.clear(); pendingEffects.clear(); browserState.clear(); library = [asset]; delayedLists = []; deferLists = false; pending = []; prepares = 0; confirms = 0; legacyDeletes = 0; listReads = 0; pendingReads = 0; stateReads = 0; confirmError = null; deferredPreparation = null; notices.length = 0;
  preparation = { token: 'a'.repeat(64), expiresAt: 1_800_000_000_000, asset: { id: asset.id, filename: asset.filename },
    references: [{ access: 'user', conversationId: 'c1', conversationTitle: 'First', projectId: 'p1', messageId: 'm1', occurrence: 0, role: 'assistant' },
      { access: 'advanced', conversationId: 'c2', conversationTitle: 'Second', messageId: 'm2', occurrence: 1, role: 'assistant' }] };
  outcome = { id: asset.id, cleanupPending: false };
}

test('Library images show all backed Assets with Supervisor provenance, without lifecycle navigation', async () => {
  reset();
  library = [asset, { ...asset, id: 'asset_img_archived', filename: 'generated/archived.png', presentation: { state: 'archived',
    references: [{ ...asset.presentation.references[0], state: 'archived', conversationTitle: 'Archived chat', projectName: 'Old Project' }] } },
    { ...asset, id: 'asset_img_none', filename: 'generated/none.png', presentation: { state: 'unreferenced', references: [] } }];
  await settle();
  (button('Details').props.onClick as () => void)(); render();
  assert.match(content(tree), /Atlas|First/);
  (button('Details').props.onClick as () => void)(); render();
  assert.match(content(tree), /generated\/archived\.png|Archived chat|Old Project/);
  assert.match(content(tree), /generated\/one\.png/);
  assert.match(content(tree), /generated\/none\.png|Unreferenced/);
  assert.ok(!nodes(tree).some(n => n.props['aria-label'] === 'Asset presentation'));
  for (const label of ['Active', 'Archived', 'Recently Deleted', 'Unreferenced']) {
    assert.ok(!nodes(tree).some(n => n.type === 'Button' && content(n.props.children).trim() === label));
  }
});

test('Phase 2E delayed older Asset inventory cannot replace a later refresh', async () => {
  reset(); await settle(); deferLists = true;
  (button('Refresh Assets').props.onClick as () => void)(); await settle();
  (button('Refresh Assets').props.onClick as () => void)(); await settle();
  assert.equal(delayedLists.length, 2);
  delayedLists[1]([{ ...asset, presentation: { ...asset.presentation, state: 'archived' } }]);
  await settle();
  delayedLists[0]([asset]); await settle();
  assert.match(content(tree), /generated\/one\.png/);
  assert.match(content(tree), /Archived reference/);
});

test('legacy Asset lifecycle tab state does not filter Library images', async () => {
  reset(); await settle();
  browserState.set('zeroos-asset-presentation-tab', 'archived');
  state.length = 0; effects.clear(); pendingEffects.clear(); await settle();
  assert.match(content(tree), /generated\/one\.png/);
  assert.equal(browserState.get('zeroos-asset-presentation-tab'), 'archived');
});

test('S15 owner sees backend inventory before any confirm, and dismissing does not mutate', async () => {
  reset(); await settle();
  (button('Delete').props.onClick as () => void)(); await settle();
  assert.equal(prepares, 1); assert.equal(confirms, 0);
  assert.match(content(tree), /2 references|First|Second|Project p1/);
  assert.ok(nodes(tree).some(n => n.type === 'DialogContent'));
  assert.ok(nodes(tree).some(n => n.type === 'DialogTitle' && /Delete generated Asset/.test(content(n.props.children))));
  assert.ok(nodes(tree).some(n => n.type === 'DialogDescription'));
  assert.equal(button('Delete stored file').props.type, 'button');
  (button('Cancel').props.onClick as () => void)(); await settle();
  assert.equal(confirms, 0); assert.equal(library.length, 1);
});

test('S15 explicit confirm shows pending cleanup rather than terminal deletion', async () => {
  reset(); await settle(); (button('Delete').props.onClick as () => void)(); await settle();
  outcome = { id: asset.id, cleanupPending: true };
  pending = [{ id: asset.id, committedAt: '2026-09-23T00:00:00Z', status: 'manual-review-required', message: 'Manual review needed.' }];
  (button('Delete stored file').props.onClick as () => void)(); await settle();
  assert.equal(confirms, 1);
  assert.match(content(tree), /Manual review required|Retry cleanup/);
  assert.doesNotMatch(notices.join(' '), /permanently deleted|completed/i);
});

test('S15 zero-reference Asset uses the same single review and reaches terminal history only on backend success', async () => {
  reset(); preparation.references = []; await settle();
  (button('Delete').props.onClick as () => void)(); await settle();
  assert.match(content(tree), /0\s+references/);
  (button('Delete stored file').props.onClick as () => void)(); await settle();
  assert.equal(confirms, 1); assert.doesNotMatch(content(tree), /generated\/one\.png/);
  assert.match(notices.join(' '), /historical Asset identity retained/);
});

test('S15 stale inventory refuses success and requires a new backend preparation', async () => {
  reset(); await settle(); (button('Delete').props.onClick as () => void)(); await settle();
  confirmError = new SyntheticAssetRequestError('Asset or reference inventory changed. Prepare again.', 409);
  (button('Delete stored file').props.onClick as () => void)(); await settle();
  assert.equal(confirms, 1); assert.equal(library.length, 1);
  assert.match(content(tree), /Prepare again/);
  assert.doesNotMatch(notices.join(' '), /deleted|completed/i);
  confirmError = null;
  (button('Prepare again').props.onClick as () => void)(); await settle();
  assert.equal(prepares, 2);
});

test('S15 uncertain confirmation failure refreshes pending state without claiming completion', async () => {
  reset(); await settle(); (button('Delete').props.onClick as () => void)(); await settle();
  confirmError = new Error('Settlement response unavailable');
  library = [];
  pending = [{ id: asset.id, committedAt: '2026-09-23T00:00:00Z', status: 'pending', message: 'Verified cleanup pending.' }];
  (button('Delete stored file').props.onClick as () => void)(); await settle();
  assert.match(content(tree), /Cleanup pending|Settlement response unavailable|Prepare again/);
  assert.doesNotMatch(notices.join(' '), /deleted|completed/i);
});

test('S15 repeated confirmation click sends only one backend confirmation', async () => {
  reset(); await settle(); (button('Delete').props.onClick as () => void)(); await settle();
  const click = button('Delete stored file').props.onClick as () => void;
  click(); click(); await settle();
  assert.equal(confirms, 1);
});

test('S15 dismissal during slow prepare ignores its later response', async () => {
  reset(); await settle();
  let finish!: (value: Record<string, unknown>) => void;
  deferredPreparation = new Promise(resolve => { finish = resolve; });
  (button('Delete').props.onClick as () => void)(); await settle();
  assert.match(content(tree), /Preparing the authoritative reference inventory/);
  (button('Cancel').props.onClick as () => void)(); await settle();
  finish(preparation); await settle();
  assert.doesNotMatch(content(tree), /Delete generated Asset|Delete stored file/);
  assert.equal(confirms, 0);
});


test('S16 active Asset thumbnail opens a bounded large preview from the exact serving URL', async () => {
  reset(); await settle();
  const opener = nodes(tree).find(n => n.type === 'button' && n.props['aria-label'] === 'Preview generated/one.png');
  assert.ok(opener, 'active Asset has a labelled keyboard button');
  assert.equal(opener.props.type, 'button');
  assert.match(String(opener.props.className), /focus-visible:ring/);
  (opener.props.onClick as () => void)(); render();
  const dialog = nodes(tree).find(n => n.type === 'Dialog');
  assert.ok(dialog, 'preview opens in the existing modal');
  assert.ok(nodes(tree).some(n => n.type === 'DialogTitle' && /Preview generated Asset/.test(content(n.props.children))));
  const image = nodes(tree).find(n => n.type === 'img' && n.props.alt === 'Large preview of generated/one.png');
  assert.ok(image);
  assert.equal(image.props.src, `/assets/${asset.id}`);
  assert.match(String(image.props.className), /max-h-full/);
  assert.match(String(image.props.className), /max-w-full/);
  assert.match(String(image.props.className), /object-contain/);
  const panel = nodes(tree).find(n => n.type === 'DialogContent');
  assert.ok(panel);
  assert.match(String(panel.props.className), /100dvh/);
  assert.match(String(panel.props.className), /100vw/);
  assert.ok(nodes(tree).some(n => n.type === 'a' && n.props.href === `/assets/${asset.id}?download=1`), 'Download remains available');
  assert.ok(nodes(tree).some(n => n.type === 'Button' && /Delete/.test(content(n.props.children))), 'deletion stays separate');
  assert.equal(prepares, 0);
  assert.equal(confirms, 0);
  assert.equal(library.length, 1);
});

test('S16 modal dismissal closes the preview and reopening uses the active Asset identity', async () => {
  reset(); await settle();
  const open = () => { const opener = nodes(tree).find(n => n.type === 'button' && n.props['aria-label'] === 'Preview generated/one.png');
    assert.ok(opener); (opener.props.onClick as () => void)(); render(); };
  const readsBefore = { listReads, pendingReads, stateReads };
  open();
  const dialog = nodes(tree).find(n => n.type === 'Dialog');
  assert.ok(dialog);
  assert.equal(typeof dialog.props.onOpenChange, 'function', 'Radix Dialog handles Escape and its close control');
  (dialog.props.onOpenChange as (open: boolean) => void)(false); render();
  assert.ok(!nodes(tree).some(n => n.type === 'DialogTitle' && /Preview generated Asset/.test(content(n.props.children))));
  open();
  assert.ok(nodes(tree).some(n => n.type === 'DialogTitle' && /Preview generated Asset/.test(content(n.props.children))));
  assert.equal(prepares, 0); assert.equal(confirms, 0); assert.equal(legacyDeletes, 0);
  assert.deepEqual({ listReads, pendingReads, stateReads }, readsBefore, 'opening and closing send no storage or state request');
});

test('S16 failed serving read shows unavailable and never claims owner deletion', async () => {
  reset(); await settle();
  const opener = nodes(tree).find(n => n.type === 'button' && n.props['aria-label'] === 'Preview generated/one.png');
  assert.ok(opener); (opener.props.onClick as () => void)(); render();
  const image = nodes(tree).find(n => n.type === 'img' && n.props.alt === 'Large preview of generated/one.png');
  assert.ok(image);
  (image.props.onError as () => void)(); render();
  assert.match(content(tree), /Preview unavailable/);
  assert.doesNotMatch(content(tree), /Generated Asset deleted|owner/i);
  assert.ok(!nodes(tree).some(n => n.type === 'img' && n.props.alt === 'Large preview of generated/one.png'));
});

test('S16 pending historical identity has no managed thumbnail preview path', async () => {
  reset(); library = [];
  pending = [{ id: asset.id, committedAt: '2026-09-23T00:00:00Z', status: 'pending', message: 'Synthetic cleanup pending.' }];
  await settle();
  assert.ok(!nodes(tree).some(n => n.type === 'button' && /Preview /.test(String(n.props['aria-label'] ?? ''))));
  assert.ok(!nodes(tree).some(n => n.type === 'img' && n.props.src === `/assets/${asset.id}`));
  assert.match(content(tree), /Cleanup pending/);
});
