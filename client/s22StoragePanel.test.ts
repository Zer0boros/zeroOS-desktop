import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import * as React from 'react';
type Node = { type: unknown; props: Record<string, unknown> };
const state: unknown[] = []; let cursor = 0;
const effects = new Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>();
const queued = new Map<number, () => void | (() => void)>();
function useState<T>(initial: T | (() => T)): [T, (v: T | ((old: T) => T)) => void] {
  const i = cursor++; if (!(i in state)) state[i] = typeof initial === 'function' ? (initial as () => T)() : initial;
  return [state[i] as T, value => { state[i] = typeof value === 'function' ? (value as (old: T) => T)(state[i] as T) : value; }];
}
function useRef<T>(value: T) { const i = cursor++; if (!(i in state)) state[i] = { current: value }; return state[i] as { current: T }; }
function useEffect(fn: () => void | (() => void), deps?: readonly unknown[]) {
  const i = cursor++; const old = effects.get(i);
  if (!old || !deps || !old.deps || deps.some((v,j) => !Object.is(v, old.deps![j]))) { queued.set(i, fn); effects.set(i, { deps, cleanup: old?.cleanup }); }
}
mock.module('react', { namedExports: { useState, useRef, useEffect,
  __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: (React as unknown as Record<string, unknown>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE } } as never);
const element = (name: string) => (p: Record<string, unknown>) => React.createElement(name, p, p.children as React.ReactNode);
for (const [relative, exports] of [
  ['../src/components/ui/button.tsx', { Button: element('button') }],
  ['../src/components/ui/input.tsx', { Input: element('input') }],
  ['../src/components/ui/dialog.tsx', { Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? children : null, DialogContent: element('dialog'), DialogTitle: element('h2') }],
  ['../src/components/zeroos/primitives.tsx', { Panel: element('section') }],
] as Array<[string, Record<string, unknown>]>) mock.module(new URL(relative, import.meta.url).href, { exports } as never);
const listeners = new Map<string, () => void>();
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
  removeEventListener: (type: string) => listeners.delete(type),
} });
const notices: string[] = [];
mock.module('sonner', { exports: { toast: { message: (s: string) => notices.push(s) } } } as never);
const info = (p: string) => ({ path: p, status: 'available' as const, hasMarker: true, presentDirs: [], missingDirs: [], hasForeignEntries: false, usage: null });
const configured = { path: '/server/current', identity: 'current-identity', populated: true, info: info('/server/current') };
const calls: string[] = []; const actions: unknown[] = [];
let observation: unknown; let selection: unknown; let statusResponse: (p: string) => Promise<unknown>; let lifecycle = 'off';
const dataRootApi = {
  configured: async () => { calls.push('configured'); return observation; },
  browse: async () => { calls.push('browse'); return selection; },
  status: async (p: string) => { calls.push(`status:${p}`); return statusResponse(p); },
};
mock.module(new URL('../src/lib/zeroos/dataRootApi.ts', import.meta.url).href, { exports: { dataRootApi } } as never);
mock.module(new URL('../src/lib/zeroos/store/index.ts', import.meta.url).href, { exports: {
  useZeroOS: Object.assign((selector: (s: Record<string, unknown>) => unknown) => selector({ lifecycle,
    useDataLocation: async (...args: unknown[]) => { actions.push(args); return { ok: true, message: 'accepted' }; },
    repairDataRoot: async () => ({ ok: true }),
  }), { setState: () => undefined }),
} } as never);
const imported = await import('../src/components/zeroos/system/DataLocationPanel.tsx').catch(() => ({ DataLocationPanel: () => React.createElement('missing') }));
const { DataLocationPanel } = imported;
function expand(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(expand);
  if (!v || typeof v !== 'object' || !('type' in v)) return v;
  const n = v as Node;
  if (typeof n.type === 'function') return expand((n.type as (props: Record<string,unknown>) => unknown)(n.props));
  return { ...n, props: { ...n.props, children: expand(n.props.children) } };
}
function nodes(v: unknown): Node[] {
  if (Array.isArray(v)) return v.flatMap(nodes);
  if (!v || typeof v !== 'object' || !('type' in v)) return [];
  return [v as Node, ...nodes((v as Node).props.children)];
}
function text(v: unknown): string {
  if (Array.isArray(v)) return v.map(text).join(' ');
  if (v && typeof v === 'object' && 'props' in v) return text((v as Node).props.children);
  return typeof v === 'string' ? v : '';
}
let tree: unknown;
function render() { cursor = 0; tree = expand(DataLocationPanel()); for (const [i, fn] of queued) { effects.get(i)?.cleanup?.(); const cleanup = fn(); effects.get(i)!.cleanup = cleanup || undefined; } queued.clear(); }
async function settle() { for (let i=0;i<5;i++) { render(); await Promise.resolve(); } render(); }
function button(label: string) { const found = nodes(tree).find(n => n.type === 'button' && text(n) === label); assert.ok(found, `button ${label}`); return found; }
async function click(label: string) { const b=button(label); assert.notEqual(b.props.disabled,true,label); await (b.props.onClick as () => unknown)(); await settle(); }
function field() { const found=nodes(tree).find(n=>n.type==='input'); assert.ok(found); return found; }
async function type(value: string) { (field().props.onChange as (e: unknown)=>unknown)({ target: { value } }); await settle(); }
async function reset() {
  for (const e of effects.values()) e.cleanup?.(); state.length=0; effects.clear(); queued.clear(); calls.length=0; actions.length=0; notices.length=0; lifecycle='off';
  observation={ok:true,data:configured}; selection={ok:true,data:{cancelled:true}};
  statusResponse=async p=>({ok:true,data:{...info(p),configuredIdentity:configured.identity,configuredPath:configured.path,current:false,currentPopulated:true}});
  await settle();
}

test('Browse cancellation leaves field and config unchanged, without inspection', async () => {
  await reset(); await click('Change location'); const before=field().props.value; const inspections=calls.filter(c=>c.startsWith('status:')).length;
  await click('Browse…'); assert.equal(field().props.value,before); assert.equal(calls.filter(c=>c.startsWith('status:')).length,inspections); assert.deepEqual(actions,[]);
});
test('chooser failure displays manual fallback', async () => {
  await reset(); await click('Change location'); selection={ok:false,error:{message:'denied'}}; await click('Browse…');
  assert.match(text(tree),/Folder chooser unavailable. Enter a path manually/); assert.ok(field()); assert.deepEqual(actions,[]);
});
test('valid selection fills only candidate and displays truthful message', async () => {
  await reset(); await click('Change location'); selection={ok:true,data:{cancelled:false,path:'/selected'}}; await click('Browse…');
  assert.equal(field().props.value,'/selected'); assert.match(text(tree),/Selected folder: \/selected. No storage change yet/); assert.deepEqual(actions,[]);
});
test('late preview cannot overwrite exact current field; current root is a no-op', async () => {
  await reset(); await click('Change location'); let old!: (v: unknown)=>void;
  statusResponse=p=>p==='/old'?new Promise(r=>{old=r;}):Promise.resolve({ok:true,data:{...info(p),configuredIdentity:configured.identity,current:true,currentPopulated:true}});
  await type('/old'); await type('/server/current');
  old({ok:true,data:{...info('/old'),configuredIdentity:configured.identity,current:false,currentPopulated:true}}); await settle();
  assert.match(text(tree),/Already using this data root/); assert.equal(nodes(tree).some(n=>n.type==='button'&&text(n)==='Use existing zeroOS root'),false); assert.deepEqual(actions,[]);
});
test('unavailable observation disables storage actions and shows no cached configured truth', async () => {
  await reset(); observation={ok:false,error:{message:'unavailable'}}; await click('Refresh location');
  assert.match(text(tree),/Configured data location unavailable/); assert.doesNotMatch(text(tree),/\/server\/current/);
});
test('populated root plus empty candidate exposes separate explicit Move; Browse does not select Move', async () => {
  await reset(); await click('Change location'); statusResponse=async p=>({ok:true,data:{...info(p),hasMarker:false,configuredIdentity:configured.identity,current:false,currentPopulated:true}});
  await type('/empty'); assert.match(text(tree),/Moving existing data requires the separate Move confirmation/); assert.deepEqual(actions,[]);
  await click('Move existing data…'); assert.deepEqual(actions,[]); await click('Move'); assert.deepEqual(actions,[['/empty','move',configured.identity]]);
});
test('adopt confirmation explains retained data and is disabled outside OFF', async () => {
  await reset(); await click('Change location'); await type('/existing'); await click('Use existing zeroOS root');
  assert.match(text(tree),/Previous data remains at \/server\/current; no data will be moved/);
  lifecycle='ready'; await settle(); assert.equal(button('Use this folder').props.disabled,true); assert.deepEqual(actions,[]);
});

test('native chooser focus return preserves the selected candidate; rejoin clears replaced identity', async () => {
  await reset(); await click('Change location');
  let choose!: (result: unknown) => void;
  selection = new Promise(resolve => { choose = resolve; });
  await click('Browse…');
  listeners.get('focus')!(); await settle();
  choose({ ok: true, data: { cancelled: false, path: '/chosen-after-focus' } }); await settle();
  assert.equal(field().props.value, '/chosen-after-focus');
  assert.ok(button('Use existing zeroOS root'));
  observation = { ok: true, data: { ...configured, path: '/new-root', identity: 'replaced', info: info('/new-root') } };
  listeners.get('focus')!(); await settle();
  assert.equal(nodes(tree).some(n => n.type === 'button' && text(n) === 'Use existing zeroOS root'), false);
  assert.deepEqual(actions, []);
});
test('closing the dialog ignores a late chooser result without inspection', async () => {
  await reset(); await click('Change location'); let choose!: (result: unknown) => void;
  selection = new Promise(resolve => { choose = resolve; }); await click('Browse…'); await click('Cancel');
  const count = calls.length; choose({ ok: true, data: { cancelled: false, path: '/too-late' } }); await settle();
  assert.equal(calls.length, count); assert.deepEqual(actions, []);
});
