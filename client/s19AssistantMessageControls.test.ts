import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssistantMessageControls, copyAssistantAnswer } from '../src/components/zeroos/AssistantMessageControls';
import { SourceDisclosure } from '../src/components/zeroos/SourceDisclosure';
import type { ChatMessage } from '../src/lib/zeroos/types';

const answer = 'A public answer.\n\n```ts\nconst value = 1;\n```';
const message = (patch: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'reply-1', role: 'assistant', createdAt: 1, capability: 'reasoning',
  content: answer, thinkingHidden: true, model: 'internal-model', runtime: 'internal-runtime',
  ...patch,
});

test('S19 text answer exposes labelled whole-answer Copy without an empty overflow', () => {
  const html = renderToStaticMarkup(createElement(AssistantMessageControls, { message: message() }));
  assert.match(html, /aria-label="Copy answer"/);
  assert.match(html, />Copy</);
  assert.doesNotMatch(html, /Copied|Assistant actions/);
});

test('S19 Copy writes exact public content including code fences, never metadata or hidden thinking', async () => {
  const original = message({ sources: [{ ref: 'K1', sourceId: 'source', name: 'private-name', chunkId: 'chunk', ordinal: 1,
    score: 1, excerpt: 'private excerpt', sha256: 'private-hash' }] });
  const before = structuredClone(original);
  const writes: string[] = [];
  const ok = await copyAssistantAnswer(original, async text => { writes.push(text); });
  assert.equal(ok, true);
  assert.deepEqual(writes, [answer]);
  assert.deepEqual(original, before);
});

test('S19 Copy reports success only after clipboard resolution', async () => {
  let resolve!: () => void;
  const pending = new Promise<void>(r => { resolve = r; });
  let settled = false;
  const copying = copyAssistantAnswer(message(), () => pending).then(ok => { settled = true; return ok; });
  await Promise.resolve();
  assert.equal(settled, false);
  resolve();
  assert.equal(await copying, true);
});

test('S19 clipboard rejection cannot claim Copy success', async () => {
  const ok = await copyAssistantAnswer(message(), async () => { throw new Error('clipboard unavailable'); });
  assert.equal(ok, false);
});

test('S19 Vision and Image answers copy only their public text', async () => {
  for (const capability of ['vision', 'image'] as const) {
    const writes: string[] = [];
    const reply = message({ capability, content: `${capability} public reply`, imageUrl: 'internal-image-url', assetId: 'internal-asset-id' });
    assert.equal(await copyAssistantAnswer(reply, async text => { writes.push(text); }), true);
    assert.deepEqual(writes, [`${capability} public reply`]);
  }
});

test('S19 existing image download is reachable from labelled secondary overflow', () => {
  const html = renderToStaticMarkup(createElement(AssistantMessageControls, { message: message({ capability: 'image', assetId: 'asset-1' }), assetState: 'active' }));
  assert.match(html, /aria-label="Assistant actions"/);
  assert.match(html, /aria-haspopup="menu"/);
  assert.match(html, /aria-label="Copy answer"/);
});

test('S15 managed image download is absent without backend-confirmed active state', () => {
  for (const assetState of ['checking', 'unavailable', 'unknown', 'deletion_pending', 'deleted'] as const) {
    const html = renderToStaticMarkup(createElement(AssistantMessageControls, {
      message: message({ capability: 'image', assetId: 'asset-1' }), assetState,
    }));
    assert.doesNotMatch(html, /Assistant actions|Download image|\/assets\/asset-1/);
    assert.match(html, /Copy answer/);
  }
});

test('S19 Sources stays absent when empty and exact count is collapsed by default', () => {
  assert.equal(renderToStaticMarkup(createElement(SourceDisclosure, { messageId: 'empty' })), '');
  const sources = [{ ref: 'K1', sourceId: 'source', name: 'evidence.md', chunkId: 'chunk', ordinal: 1,
    score: 1, excerpt: 'Exact supplied evidence', excerptKind: 'complete' as const, sha256: 'abcdef1234567890' }];
  const html = renderToStaticMarkup(createElement(SourceDisclosure, {
    messageId: 'reply', sources, provenanceOrigin: 'server-recorded',
  }));
  assert.match(html, /<details(?![^>]*\sopen\b)/);
  assert.match(html, /Sources \(1\)/);
  assert.match(html, /Exact supplied evidence/);
  assert.match(html, /zeroOS gave these sources to this reply/);
  assert.match(html, /version abcdef123456/);
});

test('S19 Copy cannot act on a user message', async () => {
  const writes: string[] = [];
  const ok = await copyAssistantAnswer(message({ role: 'user' }), async text => { writes.push(text); });
  assert.equal(ok, false);
  assert.deepEqual(writes, []);
});

test('S19 mixed Knowledge and Recall records retain an exact Sources count', () => {
  const sources = [{ ref: 'K1', sourceId: 'source', name: 'evidence.md', chunkId: 'chunk', ordinal: 1,
    score: 1, excerpt: 'Knowledge excerpt', sha256: 'abcdef1234567890' }];
  const recallSources = [{ resultId: 'r1', conversationId: 'earlier', conversationTitle: 'Earlier conversation', sourceMessageIds: ['m1'],
    matchedMessageId: 'm1', timestamp: 1, role: 'user' as const, excerpt: 'Recall excerpt', score: 1, rank: 1,
    matchType: 'text' as const }];
  const html = renderToStaticMarkup(createElement(SourceDisclosure, { messageId: 'reply', sources, recallSources }));
  assert.match(html, /Sources \(2\)/);
  assert.match(html, /Knowledge excerpt/);
  assert.match(html, /Recall excerpt/);
  assert.match(html, /cannot confirm where they came from/);
});
