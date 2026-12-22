import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { ShutdownScreen } from '../src/components/zeroos/ShutdownScreen';
import { useZeroOS } from '../src/lib/zeroos/store';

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

// W56(2): the offline "Supervisor unavailable" card and each ShutdownScreen branch expose exactly
// one polite status live region, never nested or duplicated, and the visible wording is unchanged
// (texts below are byte-for-byte the b01 wording; Q9 stays open, Option A stopped title settled).
const live = (node: Element) => node.props.role === 'status' || node.props['aria-live'] !== undefined || node.props['aria-atomic'] !== undefined;
const branches = {
  unconfirmed: {
    tree: () => view(ShutdownScreen, { lifecycle: 'stopping', lifecycleRequest: null }, [null, {kind:'unconfirmed',detail:'Synthetic Supervisor confirmation failure.'}]),
    region: (node: Element) => hasClass(node, 'zero-panel'),
    text: 'Shutdown status unconfirmedShutdown completion unconfirmed.Synthetic Supervisor confirmation failure.Check the launcher output before starting zeroOS again.',
  },
  off: {
    tree: () => view(ShutdownScreen, { lifecycle: 'off', lifecycleRequest: null }),
    // Kitty vis-b02: the region is the title alone, so the collapsed "Shutdown details" are not part of the announcement.
    // Helper2 b04 L2: the region is a wrapper whose only child is the h1, so the h1 keeps its heading role.
    region: (node: Element) => {
      const children = React.Children.toArray(node.props.children as React.ReactNode);
      const heading = children[0];
      return node.type !== 'h1' && children.length === 1 && React.isValidElement<Record<string, unknown>>(heading)
        && heading.type === 'h1' && hasClass(heading, 'zero-sealed-heading') && heading.props.role === undefined
        && text(node).trim() === 'zeroOS has been stopped.' && !text(node).includes('Shutdown details');
    },
    text: 'OFFzeroOS has been stopped.Shutdown detailsThe MLX worker is stopped and the local model is no longer resident.Conversations, durable Memory and Continuity state are persisted under the zeroOS data root. External-volume unmounting is not implemented yet; macOS remains running.To use zeroOS again, launch zeroOS normally.',
  },
  progress: {
    tree: () => view(ShutdownScreen, { lifecycle: 'stopping', lifecycleRequest: 'stop' }, [{stopStages: []}]),
    region: (node: Element) => text(node) === '0 of 7 complete',
    text: 'Shutting down zeroOS…Returning the AI runtime to OFF.0 of 7 completeGATE · Stop new workNo new AI requests acceptedQueuedDRAIN · Park active tasksActive generation gets a short grace periodQueuedDRAIN · Save stateServer-side conversations, Memory, Continuity and Knowledge state are savedQueuedRELEASE · Flush writesTracked persistent-state filesystem writes completeQueuedRELEASE · Close servicesManaged child services are quiescedQueuedRELEASE · Unload modelsLocal model stops and leaves memoryQueuedSEAL · Mark clean shutdownPersistent state validated and clean-shutdown marker writtenQueuedThe Supervisor owns this shutdown. The browser only reports progress.',
  },
};

for (const [name, branch] of Object.entries(branches)) {
  test(`ShutdownScreen ${name}: one polite status region on the right element, wording unchanged`, () => {
    const tree = branch.tree();
    const regions = nodes(tree).filter(live);
    assert.equal(regions.length, 1, 'exactly one live region (no duplicates, no nesting)');
    const [region] = regions;
    assert.ok(branch.region(region), 'on the intended element');
    assert.equal(region.props.role, 'status');
    assert.equal(region.props['aria-live'], 'polite');
    if (name === 'progress') {
      assert.equal(region.props['aria-atomic'], 'true', 'the count is read as a whole');
      assert.equal(region.type, 'span');
    } else assert.equal(region.props['aria-atomic'], undefined);
    assert.equal(text(tree), branch.text);
  });
}

test('the offline Supervisor-unavailable card is one polite status region, wording unchanged', async () => {
  const fs = await import('node:fs/promises');
  // b04: the card moved verbatim from AppShell.tsx to SupervisorStatusScreen.tsx.
  const source = await fs.readFile(new URL('../src/components/zeroos/SupervisorStatusScreen.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('  const runtimeUnavailable = screen === "runtime-unavailable";');
  assert.ok(start > 0);
  const block = source.slice(start);
  assert.equal(block.match(/role="status"/g)?.length, 1);
  assert.equal(block.match(/aria-live=/g)?.length, 1);
  assert.equal(block.match(/aria-atomic=|role="alert"|aria-live="assertive"/g), null);
  assert.match(block, /<div className="zero-panel w-full max-w-md rounded-2xl bg-elevated p-7" role="status" aria-live="polite">/);
  for (const wording of [
    '>Supervisor unavailable</p>',
    "'zeroOS runtime status is unavailable.' : 'zeroOS control service is not running.'",
    "'The local service is reachable. Retrying runtime status…' : 'Open zeroOS on this Mac, then refresh this page.'",
    '{view.error}</p>',
  ]) assert.ok(block.includes(wording), wording);
});
