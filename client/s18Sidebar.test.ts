import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

process.env.HOME = await fs.mkdtemp('/private/tmp/zeroos-s18-sidebar-');
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage, addEventListener: () => {} } });
const { ChatRow } = await import('../src/components/zeroos/Sidebar');
const chat = { id: 'origin', title: 'Origin conversation', createdAt: 1, updatedAt: 1,
  messages: [{ id: 'turn', role: 'user' as const, content: 'question', createdAt: 1 }] };
const row = (requestActive: boolean) => renderToStaticMarkup(React.createElement(ChatRow,
  { chat, active: false, requestActive, onOpen: () => {} }));

test('S18 Recent row renders a subtle marker beside the origin title', () => {
  const html = row(true);
  assert.equal((html.match(/AI request active/g) ?? []).length, 2); // one marker, label and title
  assert.match(html, /Origin conversation<\/button><span[^>]*AI request active/);
});

test('S18 idle Recent row renders no marker', () => {
  assert.doesNotMatch(row(false), /AI request active/);
});
