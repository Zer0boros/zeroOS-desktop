import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { Button } from '../src/components/ui/button.tsx';
import { DialogTitle } from '../src/components/ui/dialog.tsx';
import { ProjectArchiveDialog, ProjectArchiveChoices } from '../src/components/zeroos/ProjectArchiveDialog.tsx';
import { archiveProject, type ProjectArchiveReview } from '../src/lib/zeroos/projectsApi.ts';

const review = (id: string): ProjectArchiveReview => ({
  project: { id, name: `Project ${id}`, state: 'active' },
  token: `token-${id}`, revisions: { user: 1, advanced: 1, admin: 1 },
  members: [{ access: 'user', id: `chat-${id}`, title: `Chat ${id}` }],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

// Render the real dialog function with a small effect lifecycle harness. This models
// React's setup -> cleanup -> setup replay without a browser or owner data.
function dialogHarness() {
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } })
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  const slots: unknown[] = [];
  let cursor = 0;
  let updates = 0;
  let effects: Array<() => void | (() => void)> = [];
  internals.H = {
    useState(initial?: unknown) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [slots[slot], (value: unknown) => {
        updates++;
        slots[slot] = typeof value === 'function' ? (value as (prior: unknown) => unknown)(slots[slot]) : value;
      }];
    },
    useRef(initial: unknown) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = { current: initial };
      return slots[slot];
    },
    useEffect(effect: () => void | (() => void)) { cursor++; effects.push(effect); },
  };
  return {
    render(projectId: string) {
      cursor = 0; effects = [];
      const tree = ProjectArchiveDialog({ projectId, onClose: () => {}, onArchive: async () => true });
      return { tree, setup: () => {
        const cleanup = effects[0]();
        if (typeof cleanup !== 'function') throw new Error('Dialog review effect must provide cleanup.');
        return cleanup;
      } };
    },
    updates: () => updates,
    restore() { internals.H = previous; },
  };
}

type TestElement = React.ReactElement<{ children?: React.ReactNode; disabled?: boolean; review?: ProjectArchiveReview;
  selected?: unknown[]; type?: string; role?: string; onChange?: () => void }>;
function elements(tree: React.ReactNode): TestElement[] {
  if (!React.isValidElement(tree)) return [];
  const element = tree as TestElement;
  return [element, ...React.Children.toArray(element.props.children).flatMap(elements)];
}

function archiveButton(tree: React.ReactNode) {
  const button = elements(tree).find(element => element.type === Button && element.props.children === 'Archive');
  assert.ok(button, 'Archive button rendered');
  return button;
}
function alert(tree: React.ReactNode) {
  return elements(tree).find(element => element.props.role === 'alert')?.props.children;
}

const settle = async () => { for (let i = 0; i < 4; i++) await new Promise<void>(resolve => setImmediate(resolve)); };

test('effect replay shares one pending review and gives the current setup a usable review', async t => {
  const response = deferred<Response>();
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return requests.length === 1 ? response.promise : Promise.resolve(Response.json({ ok: false, error: { message: 'Project Archive is busy. Reopen the review.' } }, { status: 409 }));
  });
  const harness = dialogHarness();
  try {
    const first = harness.render('A');
    const cleanupA = first.setup();
    assert.equal(typeof cleanupA, 'function');
    cleanupA();
    const second = harness.render('A');
    const cleanupB = second.setup();
    assert.equal(requests.length, 1, 'one logical dialog sends one pending authoritative request');
    const before = harness.updates();
    response.resolve(Response.json({ ok: true, data: review('A') }));
    await settle();
    assert.equal(harness.updates() - before, 3, 'only current setup updates review, selection and busy state');
    const visible = harness.render('A').tree;
    assert.equal(archiveButton(visible).props.disabled, false);
    assert.deepEqual(elements(visible).find(element => element.type === DialogTitle)?.props.children, ['Archive ', 'Project A']);
    const radios = elements(visible).filter(element => element.type === 'input' && element.props.type === 'radio');
    radios[1].props.onChange?.();
    const choices = elements(harness.render('A').tree).find(element => element.type === ProjectArchiveChoices);
    assert.equal(choices?.props.review?.project.name, 'Project A');
    assert.deepEqual(choices?.props.selected, [{ access: 'user', id: 'chat-A' }]);
    cleanupB();
  } finally { harness.restore(); }
});

test('Project switch ignores the old result and gives each identity its own review', async t => {
  const a = deferred<Response>(), b = deferred<Response>();
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init); requests.push(request);
    return request.url.endsWith('/A/archive-review') ? a.promise : b.promise;
  });
  const harness = dialogHarness();
  try {
    const cleanupA = harness.render('A').setup();
    cleanupA?.();
    const cleanupB = harness.render('B').setup();
    assert.equal(requests.length, 2);
    assert.equal(archiveButton(harness.render('B').tree).props.disabled, true);
    b.resolve(Response.json({ ok: true, data: review('B') })); await settle();
    assert.deepEqual(elements(harness.render('B').tree).find(element => element.type === DialogTitle)?.props.children, ['Archive ', 'Project B']);
    a.resolve(Response.json({ ok: true, data: review('A') })); await settle();
    assert.deepEqual(elements(harness.render('B').tree).find(element => element.type === DialogTitle)?.props.children, ['Archive ', 'Project B']);
    assert.equal(archiveButton(harness.render('B').tree).props.disabled, false);
    cleanupB?.();
  } finally { harness.restore(); }
});

test('unmount ignores its result and reopening makes a fresh authoritative request', async t => {
  const first = deferred<Response>();
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return requests.length === 1 ? first.promise : Promise.resolve(Response.json({ ok: true, data: review('A') }));
  });
  const closed = dialogHarness();
  try {
    const cleanup = closed.render('A').setup(); cleanup?.();
    const before = closed.updates();
    first.resolve(Response.json({ ok: true, data: review('A') })); await settle();
    assert.equal(closed.updates(), before, 'unmounted subscriber receives no state update');
  } finally { closed.restore(); }
  const reopened = dialogHarness();
  try {
    const cleanup = reopened.render('A').setup(); await settle();
    assert.equal(requests.length, 2, 'a new dialog does not reuse a settled token');
    assert.equal(archiveButton(reopened.render('A').tree).props.disabled, false);
    cleanup?.();
  } finally { reopened.restore(); }
});

for (const message of ['Project Archive is busy. Reopen the review.', 'Project Archive transition is incomplete.',
  'Project Archive transition intent is malformed.',
  'This Project still has chats in Recently Deleted. Restore those chats before archiving the Project.']) {
  test(`shared review preserves authoritative error: ${message}`, async t => {
    const response = deferred<Response>(); let requests = 0;
    t.mock.method(globalThis, 'fetch', () => { requests++; return response.promise; });
    const harness = dialogHarness();
    try {
      const cleanupA = harness.render('A').setup(); cleanupA?.();
      const cleanupB = harness.render('A').setup();
      response.resolve(Response.json({ ok: false, error: { message } }, { status: 409 })); await settle();
      assert.equal(requests, 1);
      assert.equal(alert(harness.render('A').tree), message);
      assert.equal(archiveButton(harness.render('A').tree).props.disabled, true);
      cleanupB?.();
    } finally { harness.restore(); }
  });
}

test('Archive commits remain independent requests', async t => {
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Promise.resolve(Response.json({ ok: true, data: { id: 'A', state: 'archived' } }));
  });
  await archiveProject('A', { token: 'first', selected: [] });
  await archiveProject('A', { token: 'second', selected: [] });
  assert.equal(requests.length, 2);
  assert.deepEqual(await requests[0].json(), { token: 'first', selected: [] });
  assert.deepEqual(await requests[1].json(), { token: 'second', selected: [] });
});
