import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Mark } from '../src/components/zeroos/Mark';
import { BootScreen, BootChecklist } from '../src/components/zeroos/BootScreen';
import { ShutdownScreen } from '../src/components/zeroos/ShutdownScreen';
import { TopBar } from '../src/components/zeroos/TopBar';
import { PowerView } from '../src/components/zeroos/system/Power';
import { Button } from '../src/components/ui/button';
import { useZeroOS } from '../src/lib/zeroos/store';
import { STOPPED_TITLE } from '../personal/ui/accessViews';

type Element = React.ReactElement<Record<string, unknown>>;
const nodes = (tree: React.ReactNode): Element[] => Array.isArray(tree) ? tree.flatMap(nodes) : React.isValidElement<Record<string, unknown>>(tree) ? [tree, ...nodes(tree.props.children as React.ReactNode)] : [];
const text = (tree: React.ReactNode): string => Array.isArray(tree) ? tree.map(text).join('') : React.isValidElement<Record<string, unknown>>(tree) ? text(tree.props.children as React.ReactNode) : typeof tree === 'string' || typeof tree === 'number' ? String(tree) : '';
const hasClass = (node: Element, value: string) => String(node.props.className ?? '').split(/\s+/).includes(value);

// Render the actual component with deterministic store/state snapshots; effects stay
// inactive so these presentation tests never call the Supervisor or a runtime API.
function view(render: () => React.ReactNode, state: Partial<ReturnType<typeof useZeroOS.getState>>, local: unknown[] = []) {
  const old = useZeroOS.getState();
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  let index = 0;
  internals.H = {
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(), useDebugValue() {},
    useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(),
    useRef: (current: unknown) => ({ current }), useEffect() {}, useLayoutEffect() {}, useEffectEvent: (fn: unknown) => fn,
    useState: (initial: unknown) => [index < local.length ? local[index++] : typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}],
  };
  try { useZeroOS.setState(state); return render(); }
  finally { internals.H = previous; useZeroOS.setState(old); }
}

test('normal OFF has the exact status and Start while failure keeps its retry meaning', () => {
  const off = nodes(view(BootScreen, { lifecycle: 'off', lifecycleRequest: null, access: 'admin' }));
  assert.equal(text(off.find(node => hasClass(node, 'zero-off-pill'))), 'OFF');
  assert.equal(text(off.find(node => hasClass(node, 'zero-start'))), 'Start zeroOS');
  assert.equal(off.find(node => node.type === Mark)?.props.variant, 'normal');
  const failed = nodes(view(BootScreen, { lifecycle: 'startup_failed', lifecycleRequest: null, access: 'admin' }));
  assert.equal(text(failed.find(node => hasClass(node, 'zero-off-pill'))), 'Startup failed');
  assert.equal(text(failed.find(node => hasClass(node, 'zero-start'))), 'Retry startup');
});

test('both working views directly stack the orb and status and use the open checklist', () => {
  for (const [render, lifecycle] of [[BootScreen, 'starting'], [ShutdownScreen, 'stopping']] as const) {
    const all = nodes(view(render, { lifecycle, lifecycleRequest: null, access: 'admin' }, lifecycle === 'stopping' ? [{stopStages: []}] : []));
    if (render === BootScreen) {
      const checklist = all.find(node => node.type === BootChecklist);
      assert.ok(checklist, 'the starting screen mounts BootChecklist');
      all.push(...nodes(BootChecklist(checklist.props as Parameters<typeof BootChecklist>[0])));
    }
    const header = all.find(node => hasClass(node, 'zero-lifecycle-header'));
    assert.ok(header);
    const children = React.Children.toArray(header.props.children as React.ReactNode).filter(React.isValidElement) as Element[];
    assert.equal(children[0].type, Mark);
    assert.equal(children[0].props.variant, 'working');
    assert.ok(hasClass(children[1], 'zero-lifecycle-status'));
    assert.equal(children.length, 2);
    assert.ok(all.some(node => node.type === 'ol' && hasClass(node, 'zero-lifecycle-checklist')));
    assert.ok(!all.some(node => hasClass(node, 'zero-panel')));
    for (const row of all.filter(node => hasClass(node, 'zero-stage-row'))) {
      assert.ok(nodes(row).some(node => hasClass(node, 'zero-stage-label')));
      assert.ok(nodes(row).some(node => hasClass(node, 'zero-stage-detail')));
      assert.ok(nodes(row).some(node => hasClass(node, 'zero-stage-state')));
    }
  }
});

test('sealed OFF keeps all shutdown truth in a native disclosure and offers no Start', () => {
  const tree = view(ShutdownScreen, { lifecycle: 'off', lifecycleRequest: null });
  const all = nodes(tree);
  assert.equal(text(all.find(node => hasClass(node, 'zero-off-pill'))), 'OFF');
  assert.equal(text(all.find(node => node.type === 'h1')), STOPPED_TITLE, 'desktop OFF uses the approved Option A stopped title');
  assert.ok(all.find(node => node.type === Mark)?.props.sealed);
  const disclosure = all.find(node => node.type === 'details');
  assert.ok(disclosure);
  assert.equal(text(nodes(disclosure).find(node => node.type === 'summary')), 'Shutdown details');
  for (const truth of ['MLX worker is stopped', 'model is no longer resident', 'Memory and Continuity', 'data root', 'unmounting is not implemented', 'macOS remains running', 'launch zeroOS normally']) assert.ok(text(disclosure).includes(truth), truth);
  assert.ok(!all.some(node => node.type === Button || node.type === 'button'));
  assert.ok(!all.some(node => hasClass(node, 'zero-panel')));
});

test('unconfirmed shutdown retains warning and cannot show the success composition', () => {
  const tree = view(ShutdownScreen, { lifecycle: 'stopping', lifecycleRequest: null }, [null, {kind:'unconfirmed',detail:'Synthetic Supervisor confirmation failure.'}]);
  assert.match(text(tree), /Shutdown completion unconfirmed/);
  assert.match(text(tree), /Synthetic Supervisor confirmation failure/);
  assert.doesNotMatch(text(tree), /zeroOS has been stopped/);
});

test('visible shutdown copy is concise while both entry points retain hold instructions', () => {
  for (const render of [() => TopBar({ onMenu() {} }), PowerView]) {
    const all = nodes(view(render, { lifecycle: 'ready', lifecycleRequest: null, access: 'admin', nav: 'chat' }));
    const controls = all.filter(node => node.props['aria-label'] === 'Hold to shut down');
    assert.ok(controls.length > 0);
    assert.equal(text(controls.find(node => text(node).length > 0)), 'Shut down');
    for (const control of controls) assert.equal(typeof control.props.onPointerDown, 'function');
  }
});

test('Mark renders the reference ellipse and capsule with distinct safe gradient IDs', () => {
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, React.createElement(Mark), React.createElement(Mark)));
  assert.match(html, /viewBox="0 0 30 42"/);
  assert.match(html, /rx="13.5" ry="19.5"[^>]*stroke-width="3"/);
  assert.match(html, /width="10" height="3" rx="1.5"[^>]*rotate\(-32 15 21\)/);
  const ids = [...html.matchAll(/<linearGradient id="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, 2);
  assert.equal(new Set(ids).size, 2);
  for (const id of ids) assert.ok(html.includes(`url(#${id})`));
  assert.match(html, /var\(--zero-skin-a\)/);
  assert.match(html, /var\(--zero-skin-b\)/);
  assert.match(html, /var\(--zero-skin-c\)/);
  const working = renderToStaticMarkup(React.createElement(Mark, { variant: 'working' }));
  assert.match(working, /zero-mark-working/);
  assert.match(working, /viewBox="0 0 30 42"/);
  const sidebar = renderToStaticMarkup(React.createElement(Mark, { variant: 'sidebar' }));
  assert.match(sidebar, /zero-mark-sidebar/);
  assert.match(sidebar, /viewBox="0 0 12 16"/);
  assert.match(sidebar, /rx="5.15" ry="7.15"[^>]*stroke-width="1.7"/);
});

test('existing compact recovery and unconfirmed Mark callers retain compact sizing by default', () => {
  const markup=renderToStaticMarkup(React.createElement(Mark, { className: 'size-16' }));
  assert.match(markup, /zero-mark-working/);
  assert.doesNotMatch(markup, /zero-mark-normal/);
});
