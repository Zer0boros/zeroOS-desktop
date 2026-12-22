import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GeneratedDocumentCard } from '../src/components/zeroos/GeneratedDocumentCard';

test('document card puts format and truncated filename above size and both actions', () => {
  const name = 'a-long-readable-document-name-that-needs-a-tooltip.pdf';
  const view = renderToStaticMarkup(<GeneratedDocumentCard access="user"
    file={{ name, format: 'pdf', sizeBytes: 6758, sha256: 'a'.repeat(64) }}
    location={{ experience: 'zeroos', conversationId: 'chat', messageId: 'answer' }} />);
  assert.match(view, /rounded border border-border[^>]*>PDF<\/span>.*class="min-w-0 truncate font-medium" title="a-long-readable-document-name-that-needs-a-tooltip\.pdf"/);
  assert.match(view, /whitespace-nowrap[^>]*><span>6\.6 KB<\/span>.*>Open<\/button>.*>Download<\/button><\/div>/);
  assert.equal(view.match(/>PDF<\/span>/g)?.length, 1);
  assert.doesNotMatch(view, /break-all|base64|blob:/);
});
