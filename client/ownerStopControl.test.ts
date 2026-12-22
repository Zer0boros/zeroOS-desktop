import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OwnerStopControl, ownedStopOrigin } from '../src/components/zeroos/OwnerStopControl';
import type { ChatRequestOrigin } from '../shared/contracts/chatRequest';

const base: ChatRequestOrigin = { id: 'owned', access: 'user', conversationId: 'current', userMessageId: 'question', capability: 'chat', mode: 'chat' };

test('owner Stop is available only at the active canonical destination and for supported modes', () => {
  for (const mode of ['chat', 'reasoning', 'vision', 'image'] as const) {
    const origin = { ...base, mode };
    assert.equal(ownedStopOrigin(origin, 'user', 'current'), origin);
    const html = renderToStaticMarkup(React.createElement(OwnerStopControl, { stopping: false, onStop: () => {} }));
    assert.match(html, />Stop</);
    assert.doesNotMatch(html, / disabled=""/);
  }
  assert.equal(ownedStopOrigin(null, 'user', 'current'), null);
  assert.equal(ownedStopOrigin(base, 'admin', 'current'), null);
  assert.equal(ownedStopOrigin(base, 'user', 'other'), null);
  assert.equal(ownedStopOrigin({ ...base, mode: 'video' } as unknown as ChatRequestOrigin, 'user', 'current'), null);
});

test('pending Stop renders a disabled truthful state', () => {
  const html = renderToStaticMarkup(React.createElement(OwnerStopControl, { stopping: true, onStop: () => {} }));
  assert.match(html, /Stopping…/);
  assert.match(html, /disabled/);
  assert.doesNotMatch(html, />Stop</);
});
