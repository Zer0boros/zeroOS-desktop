import assert from 'node:assert/strict';
import test from 'node:test';
import { IMAGE_PROMPT_MAX_CODE_UNITS, imageConversationPrompt } from './imagePrompt.js';

const user = (content: string) => ({ role: 'user', content });
const image = { role: 'assistant', capability: 'image', assetId: 'asset_img_synthetic', content: 'assistant prose is not an image description' };

test('image context preserves exact ordered user wording through several successful image turns', () => {
  const prompt = imageConversationPrompt([user(' A dragon walking on the ground\n'), image,
    user('now make it fly'), image, user('same scene at night')]);
  assert.ok(prompt);
  for (const wording of [' A dragon walking on the ground\n', 'now make it fly', 'same scene at night']) assert.ok(prompt.includes(wording));
  assert.ok(prompt.indexOf('dragon') < prompt.indexOf('now make it fly'));
  assert.ok(prompt.indexOf('now make it fly') < prompt.indexOf('same scene at night'));
  assert.doesNotMatch(prompt, /assistant prose|asset_img_synthetic/);
});

test('first image request remains byte-identical, including whitespace and Unicode', () => {
  const wording = '  café 雪\r\nnight\tview  ';
  assert.equal(imageConversationPrompt([user(wording)]), wording);
});

test('ordinary Chat history is excluded even when it precedes the current successful image sequence', () => {
  const prompt = imageConversationPrompt([user('private unrelated discussion'), { role: 'assistant', content: 'chat answer' },
    user('an apple'), image, user('make it red')]);
  assert.ok(prompt); assert.match(prompt, /an apple/); assert.match(prompt, /make it red/);
  assert.doesNotMatch(prompt, /private|chat answer/);
});

test('failed, unfinished, non-image and missing-Asset turns cannot masquerade as successful context', () => {
  for (const boundary of [
    { ...image, error: 'failed' }, { ...image, assetId: undefined }, { ...image, capability: 'auto' },
    user('cancelled before completion'),
  ]) {
    assert.equal(imageConversationPrompt([user('old subject'), boundary, user('new request')]), 'new request');
  }
});

test('existing prompt bound applies to combined context without silently truncating earlier subjects', () => {
  const full = 'x'.repeat(IMAGE_PROMPT_MAX_CODE_UNITS);
  assert.equal(imageConversationPrompt([user(full)]), full);
  assert.equal(imageConversationPrompt([user(full), image, user('make it fly')]), null);
});

test('invalid current or included historical text is rejected, not normalized', () => {
  for (const text of ['', '  ', 'bad\u0000text', 'x'.repeat(IMAGE_PROMPT_MAX_CODE_UNITS + 1)]) {
    assert.equal(imageConversationPrompt([user(text)]), null);
    assert.equal(imageConversationPrompt([user(text), image, user('make it fly')]), null);
  }
  assert.equal(imageConversationPrompt([]), null);
  assert.equal(imageConversationPrompt([image]), null);
});
