import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button } from '../src/components/ui/button';
import { OwnerStopControl, ownedStopOrigin } from '../src/components/zeroos/OwnerStopControl';
import type { ChatRequestOrigin } from '../shared/contracts/chatRequest';

test('active Stop exposes the shared working glyph while retaining its accessible action', () => {
  const html = renderToStaticMarkup(React.createElement(OwnerStopControl, { stopping: false, onStop: () => {} }));
  assert.match(html, /<button[^>]*class="[^"]*zero-chat-send-state/);
  assert.match(html, /data-send-state="working"/);
  assert.match(html, /aria-label="Stop"/);
  assert.match(html, /<span class="zero-chat-stop-glyph" aria-hidden="true"><\/span>/);
  assert.match(html, /<span class="sr-only">Stop<\/span>/);
  assert.doesNotMatch(html, /disabled=""/);
});

test('stopping retains a disabled truthful accessible action without a visible text label', () => {
  const element = OwnerStopControl({ stopping: true, onStop: () => { throw new Error('rendering must not cancel'); } });
  assert.equal(element.type, Button);
  assert.equal(element.props.disabled, true);
  const html = renderToStaticMarkup(element);
  assert.match(html, /data-send-state="stopping"/);
  assert.match(html, /aria-label="Stopping…"/);
  assert.match(html, /disabled=""/);
  assert.match(html, /<span class="sr-only">Stopping…<\/span>/);
  assert.match(html, /<span class="zero-chat-stop-glyph" aria-hidden="true"><\/span>/);
});

test('the existing Stop button invokes its supplied exact-owner closure once', () => {
  const origin: ChatRequestOrigin = { id: 'owned', access: 'user', conversationId: 'current', userMessageId: 'question', capability: 'chat', mode: 'chat' };
  const eligibleOrigin = ownedStopOrigin(origin, 'user', 'current');
  assert.equal(eligibleOrigin, origin);
  const requested: ChatRequestOrigin[] = [];
  const onStop = () => { if (eligibleOrigin) requested.push(eligibleOrigin); };
  const element = OwnerStopControl({ stopping: false, onStop });
  assert.equal(element.type, Button);
  assert.equal(element.props.disabled, false);
  assert.equal(element.props.onClick, onStop);
  assert.deepEqual(requested, []);
  element.props.onClick();
  assert.equal(requested.length, 1);
  assert.equal(requested[0], origin);
});
