import assert from 'node:assert/strict';
import test from 'node:test';
import { Button } from '../src/components/ui/button.tsx';
import type { Project } from '../src/lib/zeroos/types.ts';
import { elements, harness, words } from './phase2dUiHarness.ts';

const sessionValues = new Map<string, string>();
const localValues = new Map<string, string>();
let storageReadable = true;
let storageWritable = true;
const sessionStorage = {
  getItem(key: string) {
    if (!storageReadable) throw new Error('Session storage unavailable');
    return sessionValues.get(key) ?? null;
  },
  setItem(key: string, value: string) {
    if (!storageWritable) throw new Error('Session storage unavailable');
    sessionValues.set(key, value);
  },
  removeItem(key: string) { sessionValues.delete(key); },
};
const localStorage = {
  getItem: (key: string) => localValues.get(key) ?? null,
  setItem: (key: string, value: string) => void localValues.set(key, value),
  removeItem: (key: string) => void localValues.delete(key),
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage, sessionStorage, addEventListener: () => {}, removeEventListener: () => {},
} });

const [{ ProjectsView }, { useZeroOS }] = await Promise.all([
  import('../src/components/zeroos/workspace.tsx'),
  import('../src/lib/zeroos/store/index.ts'),
]);

const base = { name: 'Fixture', note: '', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 };
const projects: Project[] = [
  { ...base, id: 'active-project', state: 'active' },
  { ...base, id: 'archived-project', state: 'archived', archivedAt: 2 },
  { ...base, id: 'deleted-project', state: 'deleted', deletedAt: 3, purgeAfter: 30 * 24 * 60 * 60 * 1000 + 3,
    beforeDeleteState: 'active', deletionReceipt: { members: [] } },
];

function reset() {
  sessionValues.clear();
  localValues.clear();
  storageReadable = true;
  storageWritable = true;
  useZeroOS.setState({ access: 'user', nav: 'projects', projects, conversations: [] });
}

function mount() {
  const view = harness(ProjectsView);
  view.render();
  view.flush();
  return view;
}

function tab(view: ReturnType<typeof mount>, label: string) {
  const found = elements(view.render()).find(element =>
    element.type === Button && element.props.role === 'tab' && words(element.props.children).startsWith(label));
  assert.ok(found, `${label} tab exists`);
  return found;
}

function selected(view: ReturnType<typeof mount>) {
  return (['Active', 'Archived'] as const).find(label =>
    Reflect.get(tab(view, label).props, 'aria-selected') === true);
}

for (const label of ['Active', 'Archived'] as const) {
  test(`Projects ${label} tab survives a fresh view after browser reload`, () => {
    reset();
    const before = mount();
    try {
      tab(before, label).props.onClick?.();
      assert.equal(selected(before), label);
    } finally { before.restore(); }

    const after = mount();
    try { assert.equal(selected(after), label); }
    finally { after.restore(); }
  });
}

test('Projects tab survives ordinary navigation away and back without retaining a Project selection', () => {
  reset();
  const before = mount();
  try { tab(before, 'Archived').props.onClick?.(); }
  finally { before.restore(); }
  useZeroOS.setState({ nav: 'chat', projects: projects.filter(project => project.state !== 'archived') });
  useZeroOS.setState({ nav: 'projects' });

  const after = mount();
  try {
    assert.equal(selected(after), 'Archived');
    assert.match(words(after.render()), /No archived projects/);
  } finally { after.restore(); }
});

test('saved legacy Recently Deleted tab falls back to Active after recovery moves to Settings', () => {
  reset();
  sessionValues.set('zeroos-project-lifecycle-tab', 'deleted');
  const view = mount();
  try { assert.equal(selected(view), 'Active'); }
  finally { view.restore(); }
});

test('invalid saved Projects tab falls back to Active', () => {
  reset();
  const before = mount();
  try { tab(before, 'Archived').props.onClick?.(); }
  finally { before.restore(); }
  const saved = [...sessionValues.entries()].find(([, value]) => value === 'archived');
  assert.ok(saved, 'the tab is saved for this browser session');
  sessionValues.set(saved[0], 'unexpected-tab');

  const after = mount();
  try { assert.equal(selected(after), 'Active'); }
  finally { after.restore(); }
});

test('blocked session storage keeps Projects tabs usable and defaults to Active after reload', () => {
  reset();
  storageReadable = false;
  storageWritable = false;
  const before = mount();
  try {
    assert.equal(selected(before), 'Active');
    tab(before, 'Archived').props.onClick?.();
    assert.equal(selected(before), 'Archived');
  } finally { before.restore(); }

  const after = mount();
  try { assert.equal(selected(after), 'Active'); }
  finally { after.restore(); }
});
