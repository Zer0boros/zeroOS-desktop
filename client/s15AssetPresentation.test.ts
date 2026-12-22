import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssetDeletionDetails } from '../src/components/zeroos/AssetDeletionDetails';
import { HistoricalAssetNotice } from '../src/components/zeroos/HistoricalAssetNotice';

const preparation = {
  token: 'a'.repeat(64), expiresAt: 1_800_000_000_000,
  asset: { id: 'asset_img_a', filename: 'generated/a.png', sha256: 'private-hash', prompt: 'private prompt' },
  message: 'Deleting removes the stored generated file.',
  references: [
    { access: 'user', conversationId: 'chat-1', conversationTitle: 'First chat', projectId: 'project-1', messageId: 'm1', occurrence: 1, role: 'assistant' },
    { access: 'advanced', conversationId: 'chat-2', conversationTitle: 'Second chat', messageId: 'm2', occurrence: 3, role: 'assistant' },
  ],
};

const actions = { onConfirm: () => {}, onCancel: () => {}, onPrepareAgain: () => {} };

test('S15 review shows every backend reference, access and Project with explicit erasure limits', () => {
  const html = renderToStaticMarkup(createElement(AssetDeletionDetails, { phase: 'ready', preparation, ...actions }));
  for (const expected of ['2 references', 'First chat', 'Second chat', 'user', 'advanced', 'project-1', 'chat-1', 'chat-2', 'm1', 'm2', 'Delete stored file', 'inline', 'downloaded copies', 'old backups']) {
    assert.match(html, new RegExp(expected));
  }
  assert.doesNotMatch(html, /private-hash|private prompt|aaaaaaaaaaaaaaaa/);
  assert.match(html, /type="button"/);
});

test('S15 unreferenced review stays one clear confirmation and dismissal changes nothing', () => {
  const html = renderToStaticMarkup(createElement(AssetDeletionDetails, {
    phase: 'ready', preparation: { ...preparation, references: [] }, ...actions,
  }));
  assert.match(html, /0 references/);
  assert.match(html, /Delete stored file/);
  assert.match(html, /Cancel/);
  assert.doesNotMatch(html, /First chat/);
});

test('S15 stale and pending confirmation states never claim terminal deletion', () => {
  const stale = renderToStaticMarkup(createElement(AssetDeletionDetails, { phase: 'stale', preparation: null,
    error: 'Inventory changed. Prepare again.', ...actions }));
  assert.match(stale, /Prepare again/);
  assert.doesNotMatch(stale, /Delete stored file/);
  const busy = renderToStaticMarkup(createElement(AssetDeletionDetails, { phase: 'confirming', preparation, ...actions }));
  assert.match(busy, /Confirming/);
  assert.match(busy, /disabled/);
  assert.doesNotMatch(busy, /Deletion completed/);
});

test('S15 owner can dismiss while inventory preparation is still pending', () => {
  const html = renderToStaticMarkup(createElement(AssetDeletionDetails, { phase: 'preparing', preparation: null, ...actions }));
  assert.match(html, /Preparing the authoritative reference inventory/);
  assert.match(html, /<button(?![^>]*\sdisabled=)[^>]*>Cancel<\/button>/);
  assert.doesNotMatch(html, /Delete stored file/);
});

test('S15 historical message suppresses managed preview and distinguishes pending, deleted and unknown', () => {
  const pending = renderToStaticMarkup(createElement(HistoricalAssetNotice, { state: 'deletion_pending', inlineCopyPresent: true }));
  assert.match(pending, /deletion pending/i);
  assert.doesNotMatch(pending, /Generated Asset deleted|owner|\/assets\//i);
  const deleted = renderToStaticMarkup(createElement(HistoricalAssetNotice, { state: 'deleted', inlineCopyPresent: true }));
  assert.match(deleted, /Generated Asset deleted/);
  assert.doesNotMatch(deleted, /owner/i);
  assert.match(deleted, /inline historical copy may remain/);
  assert.doesNotMatch(deleted, /\/assets\/|<img/);
  for (const state of ['checking', 'unknown', 'unavailable'] as const) {
    const html = renderToStaticMarkup(createElement(HistoricalAssetNotice, { state, inlineCopyPresent: false }));
    assert.doesNotMatch(html, /Generated Asset deleted|owner/i);
    assert.doesNotMatch(html, /\/assets\/|<img/);
  }
});
