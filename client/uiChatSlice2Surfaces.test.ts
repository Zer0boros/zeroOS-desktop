import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AttachmentFileCard } from '../src/components/zeroos/AttachmentFileCard';
import { PdfAttachmentThumbnail } from '../src/components/zeroos/PdfAttachmentThumbnail';
import { CopyAnswerButton } from '../src/components/zeroos/presentation/CopyAnswer';
import { ProtectedImage } from '../src/components/zeroos/ProtectedResource';
import { AssistantMessageControls } from '../src/components/zeroos/AssistantMessageControls';
import { GeneratedImagePreviewView } from '../src/components/zeroos/GeneratedImagePreview';
import { HistoricalAssetNotice } from '../src/components/zeroos/HistoricalAssetNotice';
import { MarkdownMessage } from '../src/components/zeroos/MarkdownMessage';
import { SourceDisclosure } from '../src/components/zeroos/SourceDisclosure';
import { LiveReply } from '../src/components/zeroos/LiveReply';
import { SaveNotice, OtherViewSaveNotice } from '../src/components/zeroos/ConversationSaveNotice';
import type { ChatMessage } from '../src/lib/zeroos/types';
import type { SaveState } from '../src/lib/zeroos/conversationDurability';
import { elements, harness, settle, words } from './phase2dUiHarness';

const hasClass = (tree: ReactNode, name: string) => elements(tree).some(e => e.props.className?.split(/\s+/).includes(name));
const message: ChatMessage = { id: 'synthetic-answer', role: 'assistant', content: 'Exact public answer.\n```ts\n1\n```', createdAt: 1, assetId: 'synthetic-asset' };

// Catch replacing the current card/removal and retained-byte eligibility while applying its shared recipe.
test('Slice 2 attachment recipe preserves pending removal, retained PDF and generic Library identity', () => {
  let removed = 0;
  const attachment = { id: 'synthetic-file', kind: 'file' as const, name: 'report.pdf', dataUrl: 'data:application/pdf;base64,JVBERg==' };
  const card = AttachmentFileCard({ attachment, onRemove: () => { removed++; } });
  assert.ok(hasClass(card, 'zero-chat-attachment'));
  const remove = elements(card).find(e => e.props['aria-label'] === 'Remove report.pdf')!;
  assert.ok(hasClass(remove, 'zero-chat-inline-action'));
  remove.props.onClick!();
  assert.equal(removed, 1);
  assert.ok(elements(card).some(e => e.type === PdfAttachmentThumbnail));
  const sent = AttachmentFileCard({ attachment });
  assert.equal(elements(sent).filter(e => e.type === 'button').length, 0);
  for (const item of [{ ...attachment, id: 'lib1:synthetic' }, { ...attachment, dataUrl: undefined }]) {
    const generic = AttachmentFileCard({ attachment: item });
    assert.ok(hasClass(generic, 'zero-chat-attachment'));
    assert.equal(elements(generic).filter(e => e.type === PdfAttachmentThumbnail).length, 0);
    assert.match(words(generic), /report\.pdf.*PDF/);
  }
});

test('Slice 2 assistant controls retain exact copy and managed-download state gates', async () => {
  const writes: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (value: string) => { writes.push(value); } } } });
  let assetState: 'active' | 'deleted' = 'active';
  const view = harness(() => CopyAnswerButton({ message }));
  try {
    const tree = AssistantMessageControls({ message, assetState });
    const copyTree = view.render(); view.flush();
    assert.ok(hasClass(tree, 'zero-chat-message-controls'));
    const controls = elements(tree).find(e => e.props.className?.includes('zero-chat-message-controls'))!;
    assert.equal((controls.props as Record<string,unknown>)['data-transcript-noncontent'], '');
    const copy = elements(copyTree).find(e => e.props['aria-label'] === 'Copy answer')!;
    assert.ok(hasClass(copy, 'zero-chat-inline-action'));
    copy.props.onClick!(); await settle();
    assert.deepEqual(writes, [message.content]);
    assert.ok(elements(view.render()).some(e => e.props['aria-label'] === 'Copied answer'));
    assert.ok(elements(tree).some(e => e.props['aria-label'] === 'Assistant actions'));
    assetState = 'deleted';
    assert.ok(!elements(AssistantMessageControls({message,assetState})).some(e => e.props['aria-label'] === 'Assistant actions'));
  } finally {
    view.restore();
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('Slice 2 generated-image material opens the same managed source and retains decode failure', () => {
  const opened: string[] = []; let failed = 0;
  const props = { assetId: 'synthetic-asset', imageUrl: 'data:image/png;base64,aA==', assetState: 'active' as const,
    failed: false, onOpen: (src: string) => opened.push(src), onError: () => { failed++; } };
  const tree = GeneratedImagePreviewView(props);
  assert.ok(hasClass(tree, 'zero-chat-image'));
  elements(tree).find(e => e.type === 'button')!.props.onClick!();
  assert.equal(opened.length, 1);
  assert.equal(new URL(opened[0]).pathname, '/assets/synthetic-asset');
  const img = elements(tree).find(e => e.type === ProtectedImage)!;
  (img.props as unknown as { onError: () => void }).onError();
  assert.equal(failed, 1);
  const unavailable = GeneratedImagePreviewView({ ...props, failed: true });
  assert.ok(hasClass(unavailable, 'zero-chat-notice'));
  assert.equal(elements(unavailable).filter(e => e.type === 'button' || e.type === 'img').length, 0);
});

test('Slice 2 asset notices preserve custody explanations without offering forbidden previews', () => {
  for (const state of ['checking', 'unavailable', 'deleted', 'deletion_pending'] as const) {
    const notice = HistoricalAssetNotice({ state, inlineCopyPresent: true });
    assert.ok(hasClass(notice, 'zero-chat-notice'));
    assert.equal(notice.props.role, 'status');
    assert.match(words(notice), state === 'deleted' || state === 'deletion_pending' ? /cannot be previewed or downloaded/ : /withheld until the backend confirms/);
    const html = renderToStaticMarkup(createElement(GeneratedImagePreviewView, {
      assetId: 'synthetic-asset', imageUrl: 'data:image/png;base64,aA==', assetState: state,
      failed: false, onOpen: () => assert.fail('withheld asset'), onError: () => {},
    }));
    assert.doesNotMatch(html, /<img|<button/);
  }
});

test('Slice 2 source disclosure stays native, collapsed, noncontent and truthful about provenance', () => {
  const sources = [{ ref: 'K1', sourceId: 'synthetic', name: 'source.md', chunkId: 'chunk', ordinal: 1,
    score: 1, excerpt: 'Literal source excerpt', sha256: 'abcdef1234567890' }];
  assert.equal(SourceDisclosure({ messageId: 'empty' }), null);
  const tree = SourceDisclosure({ messageId: 'answer', sources });
  assert.ok(hasClass(tree, 'zero-chat-source-disclosure'));
  assert.ok(hasClass(tree, 'zero-chat-source-disclosure__record'));
  const html = renderToStaticMarkup(tree);
  assert.match(html, /<details(?![^>]*\sopen\b)/);
  assert.match(html, /data-transcript-noncontent=""/);
  assert.match(html, /Sources \(1\)/);
  assert.match(html, /cannot confirm where they came from/);
  assert.match(html, /Literal source excerpt/);
});

test('Slice 2 code material preserves literal content and excludes copy chrome from selection mode', () => {
  const content = 'Inline `x`\n\n```ts\nconst html = "<script>";\n```';
  const normal = renderToStaticMarkup(createElement(MarkdownMessage, { content }));
  assert.match(normal, /zero-chat-code/);
  assert.match(normal, /zero-copy-text/);
  assert.match(normal, /aria-label="Copy code"/);
  const selected = renderToStaticMarkup(createElement(MarkdownMessage, { content, selectionMode: true }));
  assert.match(selected, /const html = &quot;&lt;script&gt;&quot;/);
  assert.doesNotMatch(selected, /Copy code|data-transcript-noncontent|<button/);
});

test('Slice 2 live reply is owned by the visible request origin and renders as an assistant message (web-stream-1121)', () => {
  const origin = { id: 'synthetic-request', access: 'user', conversationId: 'synthetic-chat', userMessageId: 'question', capability: 'chat', mode: 'chat' } as const;
  const props = { origin, access: 'user', conversationId: 'synthetic-chat', text: '<script>content</script>' };
  const html = renderToStaticMarkup(createElement(LiveReply, props));
  assert.match(html, /zero-chat-assistant-message/); assert.doesNotMatch(html, /zero-chat-preview/);
  assert.match(html, /&lt;script&gt;content&lt;\/script&gt;/);
  assert.equal(LiveReply({ ...props, conversationId: 'other' }), null);
  assert.equal(LiveReply({ ...props, access: 'admin' }), null);
  assert.equal(LiveReply({ ...props, origin: null }), null);
});

test('Slice 2 recovery recipe retains distinct actions, active-request disable and other-view opening', () => {
  const state: SaveState = { revision: 1, generation: 0, pending: 0, status: 'conflict', message: 'Synthetic recovery',
    candidate: null, recovery: { conversations: [], currentId: '', baseRevision: 1 }, sparseCandidate: null, sparseRecovery: null,
    legacyRecoveryFormat: false, recoveryWriteFailed: false, storageWarning: false, rawRecovery: null, recoveryReadFailed: false,
    hydrationRequired: false, restored: false, resolving: false, activeRequests: 0 };
  const calls: string[] = [];
  const props = { state, onExport: () => calls.push('export'), onLoad: () => calls.push('load'), onDiscard: () => calls.push('discard') };
  const tree = SaveNotice(props);
  assert.ok(hasClass(tree, 'zero-chat-notice'));
  const buttons = elements(tree).filter(e => e.type === 'button');
  assert.equal(buttons.length, 3);
  buttons.forEach(button => { assert.ok(hasClass(button, 'zero-chat-inline-action')); button.props.onClick!(); });
  assert.deepEqual(calls, ['export', 'load', 'discard']);
  const busy = SaveNotice({ ...props, state: { ...state, activeRequests: 1 } });
  assert.equal(elements(busy).find(e => words(e) === 'Load server version…')!.props.disabled, true);
  const other = OtherViewSaveNotice({ access: 'admin', state, onOpen: () => calls.push('open') });
  assert.ok(hasClass(other, 'zero-chat-notice'));
  elements(other).find(e => e.type === 'button')!.props.onClick!();
  assert.equal(calls.at(-1), 'open');
  assert.equal(SaveNotice({ ...props, state: { ...state, status: 'saved', recovery: null } }), null);
});
