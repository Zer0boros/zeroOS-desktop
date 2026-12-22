import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUILD_RESPONSE_SCHEMA, decodeBuildAction, newBuildProgress, parseBuildProgress } from './codingBuild.js';

type TextSchema = { maxLength: number; pattern?: string };
const branch = (version: number) => BUILD_RESPONSE_SCHEMA.anyOf.find(s => s.properties.version.const === version && s.properties.action.const === 'FINAL')! as unknown as { properties: { note?: TextSchema; summary: TextSchema } };
const wire = (summary: string, note?: string, version = 2) => JSON.stringify({ kind: 'zeroos.build-action', version, action: 'FINAL', summary, ...(note === undefined ? {} : { note }) });
// JSON Schema maxLength counts Unicode code points, unlike JS String.length.
function schemaAccepts(schema: TextSchema, text: string) {
  return [...text].length <= schema.maxLength && (!schema.pattern || new RegExp(schema.pattern, 'u').test(text));
}

test('schema-conforming 200-code-point note decodes without rewriting its astral text', () => {
  const note = '🚀'.repeat(200);
  assert.equal(Buffer.byteLength(note), 800);
  assert.equal(schemaAccepts(branch(2).properties.note as TextSchema, note), true);
  assert.equal(decodeBuildAction(wire('done', note)).note, note);
});

test('schema-conforming 500-code-point FINAL decodes in both versions', () => {
  const summary = '🚀'.repeat(500);
  assert.equal(Buffer.byteLength(summary), 2000);
  for (const version of [1, 2]) {
    assert.equal(schemaAccepts(branch(version).properties.summary as TextSchema, summary), true);
    const action = decodeBuildAction(wire(summary, undefined, version));
    assert.equal(action.action, 'FINAL');
    if (action.action === 'FINAL') assert.equal(action.summary, summary);
  }
});

test('durable parser reads bounded astral model fields and trusted summary by code points', () => {
  const progress = newBuildProgress();
  progress.steps = [{ n: 1, action: 'FINAL', outcome: 'confirmed', summary: '🚀'.repeat(500), modelNote: '🚀'.repeat(200) }];
  progress.finalSummary = '🚀'.repeat(500);
  assert.deepEqual(parseBuildProgress(progress), progress);
});

test('note schema and decoder agree for every C0/C1 control and normal whitespace', () => {
  const schema = branch(2).properties.note as TextSchema;
  assert.equal(typeof schema.pattern, 'string');
  for (const code of [...Array.from({ length: 32 }, (_, i) => i), ...Array.from({ length: 33 }, (_, i) => i + 127)]) {
    const note = `a${String.fromCodePoint(code)}b`, allowed = [9, 10, 13].includes(code);
    assert.equal(schemaAccepts(schema, note), allowed, `schema U+${code.toString(16)}`);
    if (allowed) assert.equal(decodeBuildAction(wire('done', note)).note, note);
    else assert.throws(() => decodeBuildAction(wire('done', note)), /BUILD_NOTE|BUILD_TEXT_INVALID/);
  }
});

test('ASCII, astral and mixed boundaries retain scalar, UTF-8 and closed-version bounds', () => {
  for (const note of ['', 'x'.repeat(200), 'é'.repeat(200), '🚀'.repeat(199) + 'x', 'e\u0301'.repeat(100)]) {
    assert.equal(schemaAccepts(branch(2).properties.note as TextSchema, note), true);
    assert.equal(decodeBuildAction(wire('done', note)).note, note);
  }
  for (const summary of ['', 'x'.repeat(500), 'é'.repeat(500), '🚀'.repeat(499) + 'x']) {
    for (const version of [1, 2]) {
      const action = decodeBuildAction(wire(summary, undefined, version));
      if (action.action === 'FINAL') assert.equal(action.summary, summary);
    }
  }
  for (const note of ['x'.repeat(201), '🚀'.repeat(201), '🚀'.repeat(200) + 'x', '\ud800', '\udc00', 'x\ud800y']) {
    assert.throws(() => decodeBuildAction(wire('done', note)), /BUILD_NOTE|BUILD_TEXT_INVALID/);
    const progress = newBuildProgress();
    progress.steps = [{ n: 1, action: 'FINAL', outcome: 'confirmed', summary: 'FINAL confirmed.', modelNote: note }];
    assert.throws(() => parseBuildProgress(progress), /BUILD_NOTE|BUILD_TEXT_INVALID/);
  }
  for (const summary of ['x'.repeat(501), '🚀'.repeat(501), '🚀'.repeat(500) + 'x', '\ud800', '\udc00', 'bad\0text']) {
    for (const version of [1, 2]) assert.throws(() => decodeBuildAction(wire(summary, undefined, version)), /BUILD_SUMMARY|BUILD_TEXT_INVALID/);
    const progress = newBuildProgress(); progress.finalSummary = summary;
    assert.throws(() => parseBuildProgress(progress), /BUILD_SUMMARY|BUILD_TEXT_INVALID/);
  }
  assert.throws(() => decodeBuildAction(wire('done', 'public', 1)));
  assert.ok(Buffer.byteLength(JSON.stringify(BUILD_RESPONSE_SCHEMA)) <= 16384);
});

// Backend JSON aliases remain valid even when the pinned generation grammar
// chooses literal UTF-8 instead of redundant printable Unicode escapes.
const escapedAlias = (raw: string) => raw.replace(/[^\x00-\x7f]/g,
  unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);

test('backend preserves identical canonical and escaped Unicode notes without normalization', () => {
  for (const note of ['Café 東京 🙂 e\u0301\t\n\r', 'é'.repeat(200), '🙂'.repeat(200)]) {
    const canonical = wire('done', note);
    const alias = escapedAlias(canonical);
    assert.deepEqual(JSON.parse(alias), JSON.parse(canonical));
    assert.deepEqual(decodeBuildAction(alias), decodeBuildAction(canonical));
    assert.equal(decodeBuildAction(alias).note, note);
  }
  const whitespace = '{"kind":"zeroos.build-action","version":2,"action":"FINAL","summary":"done","note":"\\u0009\\u000a\\u000d"}';
  assert.equal(decodeBuildAction(whitespace).note, '\t\n\r');
});

test('backend escaped aliases cannot evade existing note control or length bounds', () => {
  for (const note of ['\u0007', '\u0085', 'é'.repeat(201), '🙂'.repeat(201)]) {
    const canonical = wire('done', note);
    const alias = escapedAlias(canonical);
    assert.throws(() => decodeBuildAction(canonical), /BUILD_NOTE|BUILD_TEXT_INVALID/);
    assert.throws(() => decodeBuildAction(alias), /BUILD_NOTE|BUILD_TEXT_INVALID/);
  }
});
