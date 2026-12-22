// MRE 217 red test: the remaining user-visible "Mac" model copy says "this computer" or the Design Reviewer Admin wording.
// Synthetic only. Route refusals are exercised through the real route handlers; the memory-refusal text and the
// contract constants are checked against the source and the exported constants.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import type {RouteContext} from './routes/types.js';
import {handle as handleRam} from './routes/ram.js';
import {handleModelLibrary} from './routes/modelLibrary.js';
import {PERSONAL_MODEL_SELECTION_COPY, PERSONAL_MODEL_NOT_READY} from '../shared/contracts/personalReply.js';

async function call(handler: (c: RouteContext) => unknown, method: string, pathname: string) {
  let response: {status: number; body: any} | undefined;
  await handler({req: {method, headers: {}}, res: {}, url: new URL('http://synthetic' + pathname), sessionSecret: 'synthetic',
    readJson: async () => ({}), sendJson: (_r: unknown, status: number, b: unknown) => { response = {status, body: b}; }} as unknown as RouteContext);
  return response!;
}
const noMac = (text: string) => { assert.doesNotMatch(text, /Mac|device/); };
const tick = String.fromCharCode(96);

test('runtime settings refusal for a non-Admin request says "Open Settings from Admin on this computer."', async () => {
  const r = await call(handleRam as never, 'GET', '/runtime/preferences');
  assert.equal(r.status, 403);
  noMac(r.body.error.message);
  assert.equal(r.body.error.message, 'Open Settings from Admin on this computer.');
});

test('Models refusal for a non-Admin request says "Open Models on this computer to continue."', async () => {
  const r = await call(handleModelLibrary as never, 'GET', '/model-library');
  assert.equal(r.status, 403);
  noMac(r.body.error.message);
  assert.equal(r.body.error.message, 'Open Models on this computer to continue.');
});

test('Imagine and Vision memory refusals say "This computer"', () => {
  const source = fs.readFileSync(new URL('./routes/aiRuntime.ts', import.meta.url), 'utf8');
  const start = source.indexOf('function mediaCapacityMessage(');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  noMac(body);
  assert.ok(body.includes(tick + 'This computer is moving more data from memory to disk. Wait for other work to finish, then try '));
  assert.ok(body.includes(tick + 'This computer is using disk space to help with memory. Close unused apps or wait for other work to finish, then try '));
  assert.ok(body.includes(tick + 'This computer doesn\u2019t have enough free memory to start '));
});

test('personal model selection copy uses the Admin wording and says "The AI model"', () => {
  assert.equal(PERSONAL_MODEL_SELECTION_COPY.PERSONAL_MODEL_MISSING, 'Chat needs a model. Contact your Admin.');
  assert.equal(PERSONAL_MODEL_SELECTION_COPY.PERSONAL_MODEL_UNAVAILABLE, "Chat isn't working. Contact your Admin.");
  assert.equal(PERSONAL_MODEL_NOT_READY, "The AI model isn't working. Contact your Admin.");
  for (const text of [PERSONAL_MODEL_SELECTION_COPY.PERSONAL_MODEL_MISSING, PERSONAL_MODEL_SELECTION_COPY.PERSONAL_MODEL_UNAVAILABLE, PERSONAL_MODEL_NOT_READY]) noMac(text);
});

// Extended slice: the rest of the MRE copy list. Source text is checked for each listed line; where a
// constant is exported it is checked directly.
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const sliceStrings: Array<[string, string]> = [
  ['./roleModels.ts', "'This computer is already using another selected model. Try again after it finishes.'"],
  ['./roleModels.ts', "'This computer does not have enough available memory to load the selected model. Close some apps, then try again.'"],
  ['./roleModels.ts', "'This computer’s swap use rose quickly in the last minute. Wait a minute, then try again.'"],
  ['./roleModels.ts', "'Swap use is high and loading this model would leave too little free memory."],
  ['./roleModels.ts', "'This computer could not confirm that the selected model can load safely. Wait a moment, then try again.'"],
  ['./runtimePreflight.ts', 'belongs on this computer:'],
  ['./runtimePreflight.ts', 'Select the zeroOS data folder for this computer in Setup, then Start again.'],
  ['./runtimePreflight.ts', 'Provision the MLX runtime for this computer into that folder, then Start again.'],
  ['./runtimePreflight.ts', 'Re-provision the MLX runtime for this computer, then Start again.'],
  ['./runtimePreflight.ts', 'no longer present on this computer.'],
  ['./runtimePreflight.ts', 'Reinstall zeroOS on this computer, then Start again.'],
  ['./mlxRuntime.ts', '"Image Generation is unavailable at this size. This computer needs more free memory."'],
  ['./runtimePreferences.ts', "'Enter RAM limits between 0 and this computer\u2019s installed memory.'"],
  ['../src/zer0/context/ModelStatusMenu.tsx', "'ZER0 Coding qualification pending \u2014 this computer'"],
  ['../src/zer0/api/connection.ts', "'ZER0 Coding qualification pending \u2014 this computer'"],
  ['../src/zer0/api/connection.ts', "'Coding model unavailable \u00b7 qualification pending \u2014 this computer'"],
  ['../src/zer0/api/connection.ts', "'An Admin session is required. Reconnect first.'"],
];

test('extended slice: every listed model, runtime and Coding status string uses the computer or Admin wording', () => {
  const missing = sliceStrings.filter(([file, text]) => !read(file).includes(text)).map(([file, text]) => file + ': ' + text);
  assert.deepEqual(missing, []);
});

test('extended slice: no user-visible Mac remains in the listed model, runtime and Coding status files', async () => {
  const pre = await import('./runtimePreflight.js');
  for (const [code, message] of Object.entries(pre.PREFLIGHT_MESSAGES)) assert.doesNotMatch(String(message), /\bMac\b/, code);
  for (const file of ['./roleModels.ts', './mlxRuntime.ts', './runtimePreferences.ts', '../src/zer0/context/ModelStatusMenu.tsx', '../src/zer0/api/connection.ts']) {
    const literals = read(file).split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line) && /(['"`])[^'"`]*\bMac\b/.test(line));
    assert.deepEqual(literals, [], file);
  }
});
