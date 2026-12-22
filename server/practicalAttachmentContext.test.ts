import assert from 'node:assert/strict';
import test from 'node:test';
import { CHAT_DOCUMENT_LIMITS as L, type DocumentSelection } from '../shared/contracts/chatAttachments.js';
import { resolveChatAttachments, budgetAttachmentContext, type AttachmentContextRecord } from './chatAttachments.js';
import { assembleActiveContext, contextCapacity } from './context.js';
import { extractDocument } from './documentExtraction.js';
import { zipFixture } from './fixtures/chatZipFixture.js';
import { practicalSourceEntries, practicalSourceZip } from './fixtures/practicalAttachmentContextFixture.js';

const selection = (bytes: Buffer): DocumentSelection => ({ messageId: 'source-question', current: true,
  attachments: [{ id: 'synthetic-source', name: 'source.zip', kind: 'file', dataUrl: `data:application/zip;base64,${bytes.toString('base64')}` }] });
const exactSyntheticCount = async (text: string) => Math.ceil(text.length / 4);
const decode = (envelope: string): AttachmentContextRecord[] => JSON.parse(envelope.split('\nATTACHMENT_DATA_V1\n')[1]);
const profile = () => ({ bytes: L.itemBytes, chars: L.textChars, timeoutMs: L.documentMs, chat: true });
const expectedLimit = (usable: number) => Math.max(0, Math.min(24_576, usable - Math.max(8_192, Math.ceil(usable / 4))));

test('practical extraction caps are 64K per member and 128K aggregate, with unchanged byte limits', () => {
  assert.equal(L.textChars, 65_536); assert.equal(L.totalTextChars, 131_072); assert.equal(L.envelopeTokens, 24_576);
  assert.equal(L.itemBytes, 1_048_576); assert.equal(L.totalBytes, 2_097_152);
});
test('~30 KB source is complete, not rejected at the former 16K character boundary', async () => {
  const entry = practicalSourceEntries()[4];
  assert.equal((await extractDocument(entry.bytes, '.ts', profile())), entry.bytes.toString());
});
test('~76 KB five-file ZIP supplies all complete files and provenance under the normal context', async () => {
  const entries = practicalSourceEntries(); assert.equal(entries.reduce((n, e) => n + e.bytes.length, 0), 76_500);
  const s = selection(practicalSourceZip()); const records = await resolveChatAttachments(s, undefined);
  assert.deepEqual(records.filter(r => r.text).map(r => [r.memberName, r.text]), entries.map(e => [e.name, e.bytes.toString()]));
  const capacity = contextCapacity({ model: 'synthetic-current-capacity', contextWindowTokens: 262_144 }, 768);
  const envelope = await budgetAttachmentContext(s, records, capacity.usableContextTokens!, exactSyntheticCount);
  const rows = decode(envelope); assert.equal(rows[0].inventory?.omitted, 0);
  assert.equal(rows.filter(r => r.memberName && r.availability === 'available').length, 5);
  assert.ok(rows.filter(r => r.text).every(r => r.memberSha256 && r.contentSha256 && r.archiveSha256));
  assert.ok(await exactSyntheticCount(envelope) <= expectedLimit(capacity.usableContextTokens!));
  const assembled = await assembleActiveContext({ baseSystemContext: 'Synthetic system framing', messages: [{ role: 'user', content: 'Summarize all five source files.' + envelope }],
    mode: 'chat', maxTokens: 768, runtime: { model: 'synthetic', contextWindowTokens: 262_144 }, countTokens: items => exactSyntheticCount(items.map(m => m.content).join('\n')) });
  assert.ok(assembled.metrics.contextTokensUsed! <= capacity.usableContextTokens!);
});
for (const usable of [28_000, 20_000, 16_000]) test(`small context ${usable} omits complete members truthfully and deterministically`, async () => {
  const s = selection(practicalSourceZip()); const records = await resolveChatAttachments(s, undefined); const original = structuredClone(records);
  const envelope = await budgetAttachmentContext(s, records, usable, exactSyntheticCount);
  assert.equal(envelope, await budgetAttachmentContext(s, records, usable, exactSyntheticCount)); assert.deepEqual(records, original);
  const rows = decode(envelope); const omitted = rows.filter(r => r.availability === 'omitted');
  assert.ok(omitted.length > 0); assert.equal(rows[0].inventory?.omitted, omitted.length);
  assert.ok(omitted.every(r => r.text === undefined && /token budget/.test(r.reason!)));
  for (const r of rows.filter(r => r.text)) assert.equal(r.text, practicalSourceEntries().find(e => e.name === r.memberName)!.bytes.toString());
  assert.ok(await exactSyntheticCount(envelope) <= expectedLimit(usable));
  const assembled = await assembleActiveContext({ baseSystemContext: 'system', messages: [{ role: 'user', content: 'Read this archive.' + envelope }],
    mode: 'chat', maxTokens: 768, runtime: { model: 'small', contextWindowTokens: usable + 768 }, countTokens: items => exactSyntheticCount(items.map(m => m.content).join('\n')) });
  assert.ok(assembled.metrics.contextTokensUsed! <= usable);
});
test('>64K source member is omitted truthfully while its sibling remains available', async () => {
  const rows = await resolveChatAttachments(selection(zipFixture([{ name: 'large.ts', bytes: Buffer.alloc(65_537, 65) }, { name: 'small.ts', bytes: Buffer.from('export const small = true;') }])), undefined);
  const large = rows.find(r => r.memberName === 'large.ts')!;
  assert.equal(large.availability, 'omitted'); assert.match(large.reason!, /65,536-character/); assert.equal(large.text, undefined);
  assert.equal(rows[0].inventory?.omitted, 1); assert.equal(rows.find(r => r.memberName === 'small.ts')?.availability, 'available');
});
test('>128K aggregate keeps two complete 64K members and truthfully omits excess', async () => {
  const rows = await resolveChatAttachments(selection(zipFixture([{ name: 'a.ts', bytes: Buffer.alloc(65_536, 65) }, { name: 'b.tsx', bytes: Buffer.alloc(65_536, 66) }, { name: 'c.ts', bytes: Buffer.from('extra') }])), undefined);
  assert.equal(rows.filter(r => r.text).reduce((n, r) => n + r.text!.length, 0), 131_072);
  assert.equal(rows.find(r => r.memberName === 'c.ts')?.availability, 'omitted'); assert.equal(rows[0].inventory?.omitted, 1);
});
for (const usable of [0, 1, 8_192, 8_193]) test(`insufficient context ${usable} refuses rather than overflowing`, async () => {
  const s = selection(practicalSourceZip()); const rows = await resolveChatAttachments(s, undefined);
  await assert.rejects(budgetAttachmentContext(s, rows, usable, exactSyntheticCount), /cannot fit/);
});
for (const usable of [9_000, 16_000, 32_768, 50_000, 262_144]) for (const delta of [0, 1])
  test(`adaptive exact-token boundary ${usable}, delta ${delta}`, async () => {
    const s: DocumentSelection = { messageId: 'm', current: true, attachments: [] };
    const rows: AttachmentContextRecord[] = [{ sourceMessageId: 'm', attachmentId: 'a', sourceType: 'conversation-document', name: 'a.ts', availability: 'available', text: 'code' }];
    const run = budgetAttachmentContext(s, rows, usable, async () => expectedLimit(usable) + delta);
    if (delta) await assert.rejects(run, /budget/); else assert.ok(await run);
  });

test('76KB aggregate of five individually sub-16K members is available past the old 32K cap', async () => {
  const entries = Array.from({ length: 5 }, (_, i) => ({ name: `balanced${i}.ts`, bytes: Buffer.alloc(15_300, 65 + i) }));
  const rows = await resolveChatAttachments(selection(zipFixture(entries)), undefined);
  assert.equal(rows.filter(r => r.text).length, 5); assert.equal(rows[0].inventory?.omitted, 0);
});
test('large actual system/question costs remain protected by full prompt admission', async () => {
  const s = selection(practicalSourceZip()); const rows = await resolveChatAttachments(s, undefined);
  const envelope = await budgetAttachmentContext(s, rows, 16_000, exactSyntheticCount);
  await assert.rejects(assembleActiveContext({ baseSystemContext: 'system'.repeat(12_000),
    messages: [{ role: 'user', content: 'Read source.' + envelope }], mode: 'chat', maxTokens: 768,
    runtime: { model: 'small', contextWindowTokens: 16_768 }, countTokens: items => exactSyntheticCount(items.map(m => m.content).join('\n')) }), /too large/);
});
