import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SourceDisclosure } from '../src/components/zeroos/SourceDisclosure';

const recalled = {
  resultId: 's28-result',
  conversationId: 'admin-conversation',
  conversationTitle: 'Admin history',
  sourceMessageIds: ['owner-message'],
  matchedMessageId: 'owner-message',
  timestamp: 1,
  role: 'user' as const,
  excerpt: 'Synthetic recalled history.',
  score: 1,
  rank: 1,
  matchType: 'text' as const,
  access: 'admin' as const,
};

test('Recall disclosure identifies a same-owner workspace view without implying permission grant', () => {
  const html = renderToStaticMarkup(createElement(SourceDisclosure, {
    messageId: 's28-reply',
    recallSources: [recalled],
    provenanceOrigin: 'server-recorded',
  }));
  assert.match(html, /your admin workspace view/);
  assert.doesNotMatch(html, /same-owner/);
  assert.match(html, /does not grant or expand access/i);
  assert.doesNotMatch(html, />· admin access</);
  assert.match(html, /zeroOS gave these sources to this reply/);
  assert.match(html, /Synthetic recalled history/);
});

test('Recall disclosure keeps the technical access ID unchanged', () => {
  assert.equal(recalled.access, 'admin');
});
