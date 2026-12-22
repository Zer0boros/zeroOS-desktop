import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { BUILD_RESPONSE_SCHEMA } from './codingBuild.js';

test('Build emits a compilable union with 22 single-action pairs plus 2 B9 batch branches', () => {
  assert.deepEqual(Object.keys(BUILD_RESPONSE_SCHEMA), ['anyOf']);
  const branches = BUILD_RESPONSE_SCHEMA.anyOf;
  assert.equal(branches.length, 24);
  const singles = branches.filter(b => !Object.hasOwn(b.properties, 'actions'));
  const batches = branches.filter(b => Object.hasOwn(b.properties, 'actions'));
  assert.equal(singles.length, 22);
  assert.equal(batches.length, 2);
  const pairs: string[] = [];
  for (const branch of singles) {
    for (const key of ['kind', 'version', 'action']) assert.ok(branch.required.includes(key));
    assert.equal(branch.properties.kind.const, 'zeroos.build-action');
    pairs.push(`${branch.properties.version.const}:${branch.properties.action.const}`);
  }
  // Required, distinct const pairs mean no decoded instance can match two single branches.
  assert.equal(new Set(pairs).size, 22);
  const actions = ['LIST', 'READ', 'SEARCH', 'DRAFT_STATUS', 'DRAFT_DIFF', 'WRITE', 'CREATE', 'EDIT', 'RUN', 'PLAN', 'FINAL'];
  assert.deepEqual(pairs.sort(), [1, 2].flatMap(v => actions.map(a => `${v}:${a}`)).sort());
  for (const branch of batches) {
    for (const key of ['kind', 'version', 'actions']) assert.ok(branch.required.includes(key));
    assert.equal(branch.properties.kind.const, 'zeroos.build-action');
    assert.equal(branch.properties.actions.maxItems, 16);
    assert.equal(branch.properties.actions.minItems, 1);
  }
  assert.deepEqual(batches.map(b => b.properties.version.const).sort(), [1, 2]);
});

test('B3 v2 schema puts optional note before action/actions (llguidance key order)', () => {
  for (const branch of BUILD_RESPONSE_SCHEMA.anyOf) {
    const keys = Object.keys(branch.properties);
    const batch = Object.hasOwn(branch.properties, 'actions');
    if (branch.properties.version.const !== 2) {
      assert.equal(branch.properties.note, undefined);
      if (batch) assert.ok(keys.indexOf('actions') > keys.indexOf('version'));
      else assert.ok(keys.indexOf('action') > keys.indexOf('version'));
      continue;
    }
    assert.ok(branch.properties.note);
    assert.ok(keys.indexOf('note') > keys.indexOf('version'));
    if (batch) {
      assert.ok(keys.indexOf('note') < keys.indexOf('actions'), `note before actions: ${keys.join(',')}`);
    } else {
      assert.ok(keys.indexOf('note') < keys.indexOf('action'), `note before action: ${keys.join(',')}`);
    }
    assert.equal(branch.required.includes('note'), false);
  }
});

test('Build model wire preserves every accepted Run57 branch field constraint', () => {
  // Independent anchor from the accepted Run8 schema export (2c5dee6d...).
  // B19 added optional READ startLine/endLine; B6 adds PLAN branches + optional itemNumber on non-PLAN actions.
  // B3 moves v2 `note` before `action`. B9 adds v1/v2 LIST/READ batch envelopes (`actions`).
  // B14 adds SEARCH / DRAFT_STATUS / DRAFT_DIFF single-action branches.
  // Live digest updates; historical recovery strips B14→B9 then restores note-last order before stripping B6.
  const digest = createHash('sha256').update(JSON.stringify(BUILD_RESPONSE_SCHEMA.anyOf)).digest('hex');
  assert.equal(digest, 'a96154ff63073aa2440edcd68bb4569db4528be6c464666a79f40034c679b331');
  type Branch = (typeof BUILD_RESPONSE_SCHEMA.anyOf)[number];
  const stripB14 = (branches: Branch[]) => branches.filter(b => {
    if (Object.hasOwn(b.properties, 'actions')) return true;
    const a = (b.properties.action as { const?: string } | undefined)?.const;
    return a !== 'SEARCH' && a !== 'DRAFT_STATUS' && a !== 'DRAFT_DIFF';
  });
  const stripB9 = (branches: Branch[]) => branches.filter(b => !Object.hasOwn(b.properties, 'actions'));
  const historicalNoteLast = (branches: Branch[]) => branches.map(b => {
    const props = b.properties as Record<string, unknown>;
    if (!props.note) return b;
    const { note, startLine, endLine, itemNumber, actions, ...rest } = props;
    return { ...b, properties: {
      ...rest, note,
      ...(startLine !== undefined ? { startLine } : {}),
      ...(endLine !== undefined ? { endLine } : {}),
      ...(itemNumber !== undefined ? { itemNumber } : {}),
      ...(actions !== undefined ? { actions } : {}),
    } } as Branch;
  });
  const stripB6 = (branches: Branch[]) => branches
    .filter(b => !Object.hasOwn(b.properties, 'actions') && (b.properties.action as { const: string }).const !== 'PLAN')
    .map(b => ({ ...b, properties: Object.fromEntries(Object.entries(b.properties).filter(([k]) => k !== 'itemNumber')) } as Branch));
  // Strip B14 → prior B9 live digest; then strip B9 batches → prior B3 live digest.
  assert.equal(createHash('sha256').update(JSON.stringify(stripB14(BUILD_RESPONSE_SCHEMA.anyOf))).digest('hex'),
    'dcf56d17214195bb21d790a92c8d730e5f33fd99251f30b771cb6d63bc38406f');
  assert.equal(createHash('sha256').update(JSON.stringify(stripB9(stripB14(BUILD_RESPONSE_SCHEMA.anyOf)))).digest('hex'),
    '3682d6d6ae3ec7abe1c3b398334e84811696ad51b83ad7254c7b08bffcdaf8ce');
  const hist = historicalNoteLast(stripB9(stripB14(BUILD_RESPONSE_SCHEMA.anyOf)));
  assert.equal(createHash('sha256').update(JSON.stringify(hist)).digest('hex'),
    '5f249d226e9907784aa9fdbf4755e50ca0ecb99d0d83f59ed52a1a06ce9f57f6');
  assert.equal(createHash('sha256').update(JSON.stringify(stripB6(hist))).digest('hex'),
    '7baee9985e9d13e1955f45869fd704fc921b95008a0905bbb374c1df1074eaeb');
  const withoutRange = stripB6(hist).map(b => (b.properties.action as { const: string }).const !== 'READ' ? b
    : { ...b, properties: Object.fromEntries(Object.entries(b.properties).filter(([k]) => k !== 'startLine' && k !== 'endLine')) } as Branch);
  assert.equal(createHash('sha256').update(JSON.stringify(withoutRange)).digest('hex'), '6f4e403be4997375f9cec64c6a5b27373dfc329ce9da521fdd5260e53ae00405');
});

test('caller wire binds the exact Build schema and refuses substituted branch constraints', async () => {
  const { verifyCallerWire } = await import('./modelProvider.js');
  const messages = [{ role: 'user', content: 'synthetic owner request' }];
  const selection = { provider: 'local-mlx', model: 'synthetic', runtime: 'mlx-lm',
    mode: 'coding' as const, maxTokens: 256, temperature: 0.2 };
  const wire = { op: 'chat', messages, maxTokens: 256, mode: 'coding',
    requireContextAdmission: true, temperature: 0.2, protocol: 1, id: 'fixture:1',
    callerResponseFormat: 'json-object', callerResponseSchema: BUILD_RESPONSE_SCHEMA };
  verifyCallerWire(JSON.stringify(wire), messages, selection, BUILD_RESPONSE_SCHEMA);
  const substituted = structuredClone(BUILD_RESPONSE_SCHEMA);
  substituted.anyOf.pop();
  assert.throws(() => verifyCallerWire(JSON.stringify({ ...wire, callerResponseSchema: substituted }),
    messages, selection, BUILD_RESPONSE_SCHEMA), /WIRE_SCHEMA/);
});
