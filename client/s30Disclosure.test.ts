import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SourceDisclosure } from '../src/components/zeroos/SourceDisclosure';

const sources = [{ ref: 'K1', sourceId: 'old', name: '<script>synthetic</script>', chunkId: 'chunk', ordinal: 1,
  score: 1, excerpt: 'Historical text', excerptKind: 'complete' as const, sha256: 'old-version' }];
const recallSources = [{ resultId: 'r', conversationId: 'old-chat', conversationTitle: 'Claimed history', sourceMessageIds: ['m'],
  matchedMessageId: 'm', timestamp: 1, role: 'user' as const, excerpt: 'Claimed excerpt', score: 1, rank: 1, matchType: 'text' as const }];
test('S30 legacy Knowledge is readable but not labelled supplied or server-issued', () => {
  const html = renderToStaticMarkup(createElement(SourceDisclosure, { messageId: 'reply_old', sources }));
  assert.match(html, /cannot confirm where they came from/); assert.match(html, /Historical text/);
  assert.doesNotMatch(html, /Text the model was given|zeroOS gave these sources to this reply|<script>/);
});
test('S30 legacy Recall is explicitly unverified independently of Knowledge', () => {
  const html = renderToStaticMarkup(createElement(SourceDisclosure, { messageId: 'old', recallSources }));
  assert.match(html, /cannot confirm where they came from/); assert.match(html, /Claimed excerpt/);
  assert.doesNotMatch(html, /zeroOS gave these sources to this reply/);
});
test('S30 server-recorded disclosure qualifies issuance, truth and source availability', () => {
  const html = renderToStaticMarkup(createElement(SourceDisclosure, { messageId: 'issued', sources, recallSources,
    ...{ provenanceOrigin: 'server-recorded' as const } }));
  assert.match(html, /zeroOS gave these sources to this reply/); assert.match(html, /Text the model was given/);
  assert.match(html, /does not prove the reply is true/); assert.match(html, /that they are still available/);
});
test('S30 empty bundle renders no invented evidence', () => {
  assert.equal(renderToStaticMarkup(createElement(SourceDisclosure, { messageId: 'empty' })), '');
});
