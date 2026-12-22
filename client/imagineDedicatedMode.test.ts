import assert from 'node:assert/strict';
import test from 'node:test';
import { elements, harness, words } from './phase2dUiHarness.ts';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
  removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
} });

const [{ useZeroOS }, { persistOptions }, { Composer }] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'),
  import('../src/lib/zeroos/store/persistence.ts'),
  import('../src/components/zeroos/Composer.tsx'),
]);

function renderComposer() {
  const view = harness(() => Composer({ onSend: () => true }));
  return { view, tree: view.render() };
}

test('Imagine has an image prompt without the removable chip, redundant menu item or incompatible mode controls', () => {
  useZeroOS.setState({ nav: 'chat', capability: 'auto', sending: false, currentId: '', reasoningChats: {} });
  useZeroOS.getState().setNav('imagine');
  const { view, tree } = renderComposer();
  try {
    assert.ok(elements(tree).some(item => 'placeholder' in item.props && item.props.placeholder === 'Describe the image you want to create...'));
    assert.doesNotMatch(words(tree), /Create image|Coding|Reasoning/);
    assert.ok(!elements(tree).some(item => item.props['aria-label'] === 'Exit Create image'));
    assert.match(words(tree), /Add document \/ file|Add from Library/);
  } finally { view.restore(); }
});

test('normal Chat retains optional Create image menu and removable chip', () => {
  useZeroOS.setState({ nav: 'chat', capability: 'auto', sending: false, currentId: '', reasoningChats: {} });
  const plain = renderComposer();
  try { assert.match(words(plain.tree), /Create image/); }
  finally { plain.view.restore(); }
  useZeroOS.getState().setCapability('image');
  const selected = renderComposer();
  try {
    assert.match(words(selected.tree), /Create image/);
    assert.ok(elements(selected.tree).some(item => item.props['aria-label'] === 'Exit Create image'));
  } finally { selected.view.restore(); }
});

test('browser reinitialization retains Imagine navigation while ordinary Chat keeps its optional capability separate', () => {
  useZeroOS.setState({ nav: 'chat', capability: 'auto' });
  useZeroOS.getState().setNav('imagine');
  const current = useZeroOS.getState();
  const persisted = persistOptions.partialize?.(current) as Record<string, unknown>;
  assert.equal(persisted.nav, 'imagine');
  const restored = persistOptions.merge?.(persisted, { ...current, nav: 'chat', capability: 'auto' }) as typeof current;
  assert.equal(restored.nav, 'imagine');
  assert.equal(restored.capability, 'auto');
  const view = harness(() => Composer({ onSend: () => true }));
  try {
    useZeroOS.setState({ nav: restored.nav, capability: restored.capability });
    assert.ok(elements(view.render()).some(item => 'placeholder' in item.props && item.props.placeholder === 'Describe the image you want to create...'));
  } finally { view.restore(); }
});
