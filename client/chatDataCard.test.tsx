import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatDataCard } from '../src/components/zeroos/ChatDataCard';
import {
  chatDataCardRequested, chatDataCardText, encodeChatDataCard, parseChatDataCard,
  parseChatDataCardMessage, summarizeChatCardForm, type ChatDataCardSpec,
} from '../shared/contracts/chatDataCard.js';

const card: ChatDataCardSpec = {
  version: 1,
  title: 'April <service> & circulation',
  blocks: [
    { kind: 'text', text: '<img src=x onerror=bad()> is plain text.' },
    { kind: 'table', headers: ['Queue', 'Resolved'], rows: [['Returns', '84']] },
    { kind: 'chart', title: 'Weekly change', values: [{ label: 'Messages', value: 12 }, { label: 'Waiting', value: -8 }] },
    { kind: 'form', title: 'Check next steps', fields: [
      { id: 'priority', label: 'Priority', kind: 'choice', choices: ['Now', 'Later'] },
      { id: 'note', label: 'Notes', kind: 'text' },
    ] },
  ],
};

test('interactive card schema only accepts bounded fixed components and strict whole messages', () => {
  assert.deepEqual(parseChatDataCard(card), card);
  const serialized = encodeChatDataCard(card);
  assert.deepEqual(parseChatDataCardMessage(serialized), card);
  assert.equal(parseChatDataCardMessage('Hi\n' + serialized), undefined);
  assert.equal(parseChatDataCardMessage(serialized + '\nLater'), undefined);
  assert.equal(parseChatDataCardMessage(serialized.replace('{', '{ ')), undefined);
  assert.equal(parseChatDataCardMessage(serialized.repeat(10)), undefined);
  for (const block of [
    { kind: 'html', html: '<script>run()</script>' },
    { kind: 'chart', title: 'Value', values: [{ label: 'Invalid', value: NaN }] },
    { kind: 'table', headers: ['Name', 'Value'], rows: [['Too short']] },
    { kind: 'form', title: 'Transfer', fields: [{ id: 'note', label: 'Text', kind: 'text' }], action: 'https://fixture.invalid' },
    { kind: 'form', title: 'Repeated IDs', fields: [{ id: 'note', label: 'Text', kind: 'text' }, { id: 'note', label: 'Other', kind: 'text' }] },
    { kind: 'text', text: 'x'.repeat(801) },
  ]) assert.throws(() => parseChatDataCard({ ...card, blocks: [block] }), /invalid or exceeds/);
  assert.equal(chatDataCardRequested('Please show April figures as an interactive card.'), true);
  assert.equal(chatDataCardRequested('What is an interactive card?'), false);
  assert.equal(chatDataCardRequested('Make a birthday card.'), false);
  assert.equal(chatDataCardRequested('Show the figures, not as an interactive card.'), false);
});

test('interactive card renders accessible components, escaped labels and an inert text view', () => {
  const html = renderToStaticMarkup(<ChatDataCard card={card} />);
  assert.match(html, /<table/);
  assert.match(html, /<th scope="col"/);
  assert.match(html, /<figure/);
  assert.match(html, /<label[^>]*\sfor=/);
  assert.match(html, /<select/);
  assert.match(html, /<button type="button"[^>]*>Review answers/);
  assert.match(html, /<button type="button"[^>]*>Clear/);
  assert.match(html, /&lt;img src=x onerror=bad\(\)&gt;/);
  assert.match(html, /View as text/);
  assert.doesNotMatch(html, /<img|<script|<[a-z][^>]*\s(?:action|onerror)=|<a\s/);
  assert.match(chatDataCardText(card), /Queue \| Resolved\nReturns \| 84/);
  assert.match(chatDataCardText(card), /Waiting -8/);
});

test('local form review checks field membership, choice membership and text size', () => {
  const form = card.blocks.find(block => block.kind === 'form')!;
  assert.deepEqual(summarizeChatCardForm(form, new Map([['priority', 'Later'], ['note', '  Local only  ']])), [
    { label: 'Priority', value: 'Later' }, { label: 'Notes', value: 'Local only' },
  ]);
  assert.deepEqual(summarizeChatCardForm(form, new Map()), []);
  assert.throws(() => summarizeChatCardForm(form, new Map([['priority', 'Send outside']])), /invalid or exceeds/);
  assert.throws(() => summarizeChatCardForm(form, new Map([['unknown', 'No field']])), /invalid or exceeds/);
  assert.throws(() => summarizeChatCardForm(form, new Map([['note', 'x'.repeat(121)]])), /invalid or exceeds/);
});
