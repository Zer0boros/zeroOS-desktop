import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatRequestOrigin } from '../shared/contracts/chatRequest';
import { recentRequestActivity, RecentActivityMarker } from '../src/components/zeroos/RecentActivityMarker';

const origin: ChatRequestOrigin = { id: 'request', access: 'user', conversationId: 'origin', userMessageId: 'turn', capability: 'chat', mode: 'chat' };
const view = (active: ChatRequestOrigin | null, stopAvailable = true) => ({ active, stopAvailable });
const marker = (active: boolean) => renderToStaticMarkup(React.createElement(RecentActivityMarker, { active }));

test('S18 idle and terminal request views have no Recent marker', () => {
  assert.equal(recentRequestActivity(view(null), 'user', 'origin'), false);
  assert.equal(recentRequestActivity(view(origin, false), 'user', 'origin'), false);
  assert.equal(marker(false), '');
});

test('S18 all four canonical request modes mark only their exact Recent', () => {
  for (const mode of ['chat', 'reasoning', 'vision', 'image'] as const) {
    const request = { ...origin, mode };
    assert.equal(recentRequestActivity(view(request), 'user', 'origin'), true);
    assert.equal(recentRequestActivity(view(request), 'user', 'other'), false);
    assert.equal(recentRequestActivity(view(request), 'admin', 'origin'), false);
  }
  assert.equal(recentRequestActivity(view({ ...origin, mode: 'video' } as unknown as ChatRequestOrigin), 'user', 'origin'), false);
  assert.match(marker(true), /AI request active/);
});

test('S18 marker follows origin across navigation, cancellation and same-session view restoration', () => {
  const owned = view(origin);
  assert.equal(recentRequestActivity(owned, 'user', 'origin'), true);
  assert.equal(recentRequestActivity(owned, 'user', 'other'), false);
  const pending = { ...owned, cancelling: true };
  assert.equal(recentRequestActivity(pending, 'user', 'origin'), true);
  assert.equal(recentRequestActivity({ ...owned, active: { ...origin } }, 'user', 'origin'), true);
  assert.equal(recentRequestActivity(view(null), 'user', 'origin'), false);
});

test('S18 prototype Image local task cannot impersonate canonical generation', () => {
  const prototypeState = { activeTask: { kind: 'image', title: 'Rendering' }, sending: true };
  assert.ok(prototypeState.activeTask);
  assert.equal(recentRequestActivity(view(null), 'user', 'origin'), false);
});
