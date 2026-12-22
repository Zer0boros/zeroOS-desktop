import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LiveReply } from '../src/components/zeroos/LiveReply';
import { MarkdownMessage } from '../src/components/zeroos/MarkdownMessage';
Object.assign(globalThis, { React });
// web-stream-1121 (Owner via the Coordinator, 21 Nov 2026): the live reply looks exactly like a finished one: the
// assistant frame and the same Markdown renderer, no label, no muted colour, no actions. Re-pinned from the S17
// "Answer preview — not yet saved." presentation, which is removed.
const origin = { id: 'request', access: 'user', conversationId: 'chat', userMessageId: 'q', capability: 'chat', mode: 'chat' } as const;
const props = { origin, access: 'user', conversationId: 'chat', text: '<script>private()</script> [link](https://invalid)' };
test('S17 live reply renders escaped text without Sources, active links or any label', () => {
  const html = renderToStaticMarkup(React.createElement(LiveReply, props));
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script|href=|Sources|server-recorded/);
  assert.doesNotMatch(html, /preview|not yet saved|saved|Preview/i);
  assert.match(html, /zero-chat-assistant-message/); assert.match(html, /text-fg/);
  assert.doesNotMatch(html, /zero-chat-preview|text-muted/);
});
test('S17 navigation and terminal clearing hide the live reply', () => {
  assert.equal(renderToStaticMarkup(React.createElement(LiveReply, { ...props, access: 'admin' })), '');
  assert.equal(renderToStaticMarkup(React.createElement(LiveReply, { ...props, conversationId: 'other' })), '');
  assert.equal(renderToStaticMarkup(React.createElement(LiveReply, { ...props, origin: null })), '');
  assert.equal(renderToStaticMarkup(React.createElement(LiveReply, { ...props, text: '' })), '');
});
test('web-stream-1121: the live reply uses the finished reply\'s Markdown renderer, byte for byte', () => {
  const text = '## Plan\n\nSome **bold** and *em* and `code`.\n\n- one\n- two\n\n```js\nconst a = 1;\n```\n';
  const live = renderToStaticMarkup(React.createElement(LiveReply, { ...props, text }));
  const final = renderToStaticMarkup(React.createElement(MarkdownMessage, { content: text }));
  assert.ok(live.includes(final), 'the same MarkdownMessage output sits inside the live reply');
  assert.match(live, /<strong>bold<\/strong>/); assert.match(live, /<em>em<\/em>/); assert.match(live, /<h2/); assert.match(live, /<ul/); assert.match(live, /zero-chat-code/);
  // A partial reply (an unclosed fence) still renders through the same renderer without throwing.
  const partial = renderToStaticMarkup(React.createElement(LiveReply, { ...props, text: 'Intro **bo' }));
  assert.match(partial, /Intro \*\*bo/);
});


test('paragraph-separated ordered items keep their model-provided starting numbers', () => {
  const content = '1. First item\n\nExplanation.\n\n2. Second item\n\nDetails.\n\n11. Continued item';
  const compiled = renderToStaticMarkup(React.createElement(MarkdownMessage, { content }));
  assert.deepEqual([...compiled.matchAll(/<ol[^>]+start="(\d+)"/g)].map(match => Number(match[1])), [1, 2, 11]);
});

test('live and saved replies preserve underscores inside document identifiers', () => {
  const text = 'ZEROOS_DOCUMENT_COBALT_7421';
  const live = renderToStaticMarkup(React.createElement(LiveReply, { ...props, text }));
  const final = renderToStaticMarkup(React.createElement(MarkdownMessage, { content: text }));
  assert.ok(live.includes(final));
  assert.match(final, />ZEROOS_DOCUMENT_COBALT_7421</);
});

test('in-word underscores stay literal alongside intentional Markdown emphasis and code', () => {
  const content = 'A__B__C é_x_β A_end_ _start_B (_italic_) __bold__ *em* **strong** `a_b_c`';
  const html = renderToStaticMarkup(React.createElement(MarkdownMessage, { content }));
  assert.match(html, /A__B__C é_x_β A_end_ _start_B \(<em>italic<\/em>\) <strong>bold<\/strong> <em>em<\/em> <strong>strong<\/strong> <code[^>]*>a_b_c<\/code>/);
});
