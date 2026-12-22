import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GeneratedImagePreview, GeneratedImagePreviewView } from '../src/components/zeroos/GeneratedImagePreview';
import { AssistantMessageControls } from '../src/components/zeroos/AssistantMessageControls';
import { assetDownloadUrl, assetUrl } from '../src/lib/zeroos/assetsApi';
import {elements} from './phase2dUiHarness';
import {ProtectedImage} from '../src/components/zeroos/ProtectedResource';
import type { ChatMessage } from '../src/lib/zeroos/types';

const assetId = 'disposable-generated-image';
const inlineCopy = 'data:image/png;base64,aW1hZ2U=';

test('active generated image is inline from its managed asset and opens that same asset', () => {
  const opened: string[] = [];
  const props = { assetId, imageUrl: inlineCopy, assetState: 'active' as const, onOpen: (src: string) => opened.push(src) };
  const html = renderToStaticMarkup(createElement(GeneratedImagePreview, props));
  assert.match(html, /<img[^>]+alt="Generated image"/);
  assert.doesNotMatch(html, /src="http:\/\/127\.0\.0\.1:8787/, "protected images do not expose a raw URL before access is confirmed");
  assert.ok(!html.includes(inlineCopy), 'managed asset, not stale inline copy, supplies the preview');
  assert.match(html, /aria-label="Open generated image"/);
  assert.doesNotMatch(html, /Loading asset|The image is ready\.|Preview unavailable/);

  let loadFailures = 0;
  const view = GeneratedImagePreviewView({ ...props, failed: false, onError: () => { loadFailures += 1; } });
  const button = elements(view).find(node => node.type === 'button')!;
  assert.equal(button.type, 'button');
  assert.equal((elements(view).find(node => node.type === ProtectedImage)?.props as {src?:string}).src,assetUrl(assetId));
  assert.ok(isValidElement<{ onClick: () => void; children: unknown }>(button));
  button.props.onClick();
  assert.deepEqual(opened, [assetUrl(assetId)]);
  const image = button.props.children;
  assert.ok(isValidElement<{ onError: () => void }>(image));
  image.props.onError();
  assert.equal(loadFailures, 1);
});

test('image-only historical reply can still open its inline image', () => {
  const opened: string[] = [];
  const props = { imageUrl: inlineCopy, onOpen: (src: string) => opened.push(src) };
  const html = renderToStaticMarkup(createElement(GeneratedImagePreview, props));
  assert.match(html, /<img[^>]+alt="Generated image"/);
  assert.ok(html.includes(`src="${inlineCopy}"`));
  const view = GeneratedImagePreviewView({ ...props, failed: false, onError: () => {} });
  const button = elements(view).find(node => node.type === 'button')!;
  assert.ok(isValidElement<{ onClick: () => void }>(button));
  button.props.onClick();
  assert.deepEqual(opened, [inlineCopy]);
});

test('deleted or unavailable generated file keeps a truthful non-clickable fallback', () => {
  const onOpen = () => assert.fail('unavailable image must not open a preview');
  const deleted = renderToStaticMarkup(createElement(GeneratedImagePreview, {
    assetId, imageUrl: inlineCopy, assetState: 'deleted', onOpen,
  }));
  assert.match(deleted, /Generated Asset deleted/);
  assert.doesNotMatch(deleted, /<img|Open generated image/);

  const missing = renderToStaticMarkup(createElement(GeneratedImagePreviewView, {
    assetId, imageUrl: inlineCopy, assetState: 'active', failed: true, onOpen, onError: () => {},
  }));
  assert.match(missing, /Generated image preview unavailable/);
  assert.doesNotMatch(missing, /<button|<img|Open generated image/);
});

test('image reply retains Copy, overflow and managed Download action', () => {
  const message: ChatMessage = {
    id: 'image-reply', role: 'assistant', createdAt: 1, capability: 'image',
    content: 'The image is ready.', assetId, imageUrl: inlineCopy,
  };
  const html = renderToStaticMarkup(createElement(AssistantMessageControls, { message, assetState: 'active' }));
  assert.match(html, /aria-label="Copy answer"/);
  assert.match(html, /aria-label="Assistant actions"/);
  assert.equal(assetDownloadUrl(assetId), `${assetUrl(assetId)}?download=1`);
});
