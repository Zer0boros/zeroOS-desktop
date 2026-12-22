// 206 fix 5 (Owner, plan item 5) and plan item 10 (Knowledge wording), exercised through the real Knowledge page
// and the real client API module. The Supervisor answers are synthetic; the refusal text is the real server's.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { elements, harness, settle, words } from './phase2dUiHarness.ts';

const values = new Map<string, string>();
const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {} } });
// Node has File but no FileReader; this one reads a Blob the way the browser's readAsDataURL does.
class TestFileReader {
  result: string | null = null; error: Error | null = null;
  onload: (() => void) | null = null; onerror: (() => void) | null = null;
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then(buffer => {
      this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(buffer).toString('base64')}`;
      this.onload?.();
    });
  }
}
Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: TestFileReader });

// The real server's refusal for a short text file (server/knowledge.ts importSource).
const TOO_LITTLE = 'The source contains too little extractable text to index.';
const imported: string[] = [];
let semanticAvailable = true;
const library = () => ({ path: '', sources: [], chunkCount: 0, activeCount: 0, supportedExtensions: ['.txt', '.md'], approvedProjectPaths: [] });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.pathname === '/knowledge') return json(200, { ok: true, data: library() });
  if (url.pathname === '/conversations/recall/status') {
    return json(200, { ok: true, data: { path: '', indexVersion: 1, indexedConversations: 0, indexedMessages: 0,
      semantic: { available: semanticAvailable, path: '', indexVersion: 2, modelId: 'm', revision: 'r', dimension: 1, maxSeqLength: 512,
        pooling: 'mean', normalization: 'l2', relevanceFloor: 0.8, indexedConversations: 0, indexedMessages: 0 } } });
  }
  if (url.pathname === '/knowledge/import') {
    const body = JSON.parse(String(init?.body)) as { name: string; base64: string };
    imported.push(body.name);
    // A 20-character Chinese note is refused by the server today; every other file is accepted.
    if (body.name === 'note-zh.txt') return json(400, { ok: false, error: TOO_LITTLE });
    return json(200, { ok: true, data: { id: `src_${imported.length}`, name: body.name } });
  }
  return json(404, { ok: false, error: 'not found' });
}) as typeof fetch;

const { KnowledgeView } = await import('../src/components/zeroos/workspace.tsx');
const { importKnowledgeBatch, knowledgeImportTitle, plainImportRefusal } = await import('../src/lib/zeroos/knowledgeImport.ts');
const { knowledgeSearchHint } = await import('../src/lib/zeroos/recallIndicator.ts');
const { SEMANTIC_INDEX_REBUILD_REASON } = await import('../shared/contracts/recall.ts');

/** The Knowledge page itself (KnowledgeView renders the library view). */
function page() {
  return harness(() => {
    const outer = KnowledgeView() as React.ReactElement;
    return (outer.type as (props: unknown) => React.ReactElement)(outer.props);
  });
}
function hintOf(tree: React.ReactNode): string {
  const header = elements(tree).find(item => typeof (item.props as { hint?: unknown }).hint === 'string');
  return header ? (header.props as { hint: string }).hint : '';
}

test('206 fix 5: one refused file no longer stops the batch, and the page names what was and was not imported', async () => {
  imported.length = 0;
  const view = page();
  try {
    view.render(); view.flush(); await settle();
    const tree = view.render();
    const input = elements(tree).find(item => (item.props as { type?: string }).type === 'file')!;
    const files = [new File(['短笔记：明天下午三点和王医生见面，记得带报告。'], 'note-zh.txt', { type: 'text/plain' }),
      ...['a.md', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt'].map(name => new File([`Plain text source ${name} with enough words.`], name, { type: 'text/plain' }))];
    (input.props as { onChange: (event: unknown) => void }).onChange({ target: { files } });
    for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 5)); await settle(); }
    view.flush(); await settle();
    // Every file is tried, including the seventh.
    assert.deepEqual(imported, ['note-zh.txt', 'a.md', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt']);
    const text = words(view.render());
    assert.match(text, /6 of 7 files were imported\./);
    assert.match(text, /Imported:\s+a\.md, b\.txt, c\.txt, d\.txt, e\.txt, f\.txt/);
    assert.match(text, /Not imported:/);
    // Review F5: plain words with a next step that fits the reason; no server jargon.
    assert.match(text, /note-zh\.txt\s*:\s+This file has too little text to import\.\s+Add more text to it, or put it in a longer document, then import that\./);
    assert.doesNotMatch(text, /RAG v1 (sources|supports)|extractable|to index\./);
  } finally { view.restore(); }
});

test('206 fix 5: the batch helper tries every file and words the result plainly', async () => {
  const outcome = await importKnowledgeBatch([{ name: 'x.txt' }, { name: 'y.txt' }, { name: 'z.txt' }],
    async file => { if (file.name !== 'y.txt') throw new Error(file.name === 'x.txt' ? 'Too short.' : ''); });
  const general = { reason: 'zeroOS could not import this file.', advice: 'Try once more. If it fails again, save it as a PDF or text file and import that.' };
  assert.deepEqual(outcome, { imported: ['y.txt'], notImported: [{ name: 'x.txt', ...general }, { name: 'z.txt', ...general }] });
  assert.equal(knowledgeImportTitle(outcome), '1 of 3 files were imported.');
  assert.equal(knowledgeImportTitle({ imported: ['a'], notImported: [] }), 'The file was imported.');
  assert.equal(knowledgeImportTitle({ imported: ['a', 'b'], notImported: [] }), 'All 2 files were imported.');
  const no = { reason: 'r', advice: 'a' };
  assert.equal(knowledgeImportTitle({ imported: [], notImported: [{ name: 'a', ...no }] }), 'The file was not imported.');
  assert.equal(knowledgeImportTitle({ imported: [], notImported: [{ name: 'a', ...no }, { name: 'b', ...no }] }), 'None of the 2 files were imported.');
});

// Review F5: every refusal text the server or browser gives today maps to plain words and a next step that fits.
test('206 F5: known refusal texts become plain reasons with a fitting next step, never raw jargon', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['The source contains too little extractable text to index.', /too little text/, /Add more text/],
    ['No usable text chunks were produced from this source.', /too little text/, /Add more text/],
    ['The PDF contains no extractable text. Scanned/image-only PDFs need OCR, which is intentionally deferred beyond RAG v1.', /any readable text in this PDF/, /pages show text/],
    ['Encrypted PDFs are not supported', /password-protected/, /without a password/],
    ['Unsupported Library source type .xyz. RAG v1 supports PDF, DOCX, TXT, Markdown, CSV, JSON and HTML.', /cannot import this kind of file/, /Use a PDF, Word/],
    ['RAG v1 sources are limited to 25 MB each.', /larger than 25 MB/, /Split it/],
    ['Knowledge sources are limited to 25 MB each.', /larger than 25 MB/, /Split it/],
    ['Knowledge extraction exceeds the 8,000,000-character output limit.', /too much text/, /Split it/],
    ['PDF exceeds 128 pages', /more than 128 pages/, /Split it into smaller PDFs/],
    ['Source file is empty.', /is empty/, /has text in it/],
    ['Knowledge import became stale because the Library changed before commit.', /Library changed/, /^Import it again\.$/],
    ['This source changed during import. Choose it again.', /Library changed/, /^Import it again\.$/],
    ['Source file data must be valid base64.', /could not read this file/, /opens on this Mac/],
    ['Failed to fetch', /did not answer/, /zeroOS is running/],
  ];
  for (const [message, reason, advice] of cases) {
    const plain = plainImportRefusal('f', new Error(message));
    assert.match(plain.reason, reason, message);
    assert.match(plain.advice, advice, message);
    assert.doesNotMatch(plain.reason + ' ' + plain.advice, /RAG|extractable|OCR|base64|index|chunk|stale|commit/i, message);
  }
});

// Delta review B (D-M1, D-M2): the REAL refusal texts of the PDF path the Library import uses
// (importSource -> extractSource(..., true) -> readKnowledgePdf) and of the source-file read, taken from the source
// files themselves, both bare and as osascript reports a helper error.
test('206 D-M1/D-M2: the real PDF-path and file-changed refusals get their own plain reason and step', async () => {
  const fs = await import('node:fs');
  const source = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
  const literal = (text: string, pattern: RegExp) => {
    const found = text.match(pattern);
    assert.ok(found, String(pattern));
    return found[1];
  };
  const jxa = source('../server/knowledgePdfPages.jxa');
  const pages = source('../server/knowledgePdfPages.ts');
  const knowledge = source('../server/knowledge.ts');
  assert.match(knowledge, /extractSource\(bytes, extension, true\)/);
  const cases: Array<[string, RegExp, RegExp]> = [
    [literal(jxa, /throw new Error\('(Knowledge PDFs support up to 128 pages\.)'\)/), /^This PDF has more than 128 pages\.$/, /^Split it into smaller PDFs, then import those\.$/],
    [literal(jxa, /throw new Error\('(Encrypted or unreadable PDF\.)'\)/), /^This PDF is password-protected or damaged\.$/, /without a password/],
    [literal(pages, /throw new Error\('(No pages could be read[^']*)'\)/), /any readable text in this PDF/, /pages show text/],
    [literal(pages, /throw new Error\('(PDF reading timed out\.)'\)/), /^Reading this PDF took too long\.$/, /less busy|smaller PDFs/],
    [literal(knowledge, /throw new Error\("(Knowledge source changed while opening\.)"\)/), /^This file changed while it was being read\.$/, /^Import it again\.$/],
    [literal(knowledge, /throw new Error\("(Knowledge source changed while reading\.)"\)/), /^This file changed while it was being read\.$/, /^Import it again\.$/],
  ];
  for (const [message, reason, advice] of cases) {
    for (const shown of [message, `Command failed: /usr/bin/osascript -l JavaScript helper.jxa original.pdf text 1\nhelper.jxa: execution error: Error: ${message} (-2700)`]) {
      const plain = plainImportRefusal('f', new Error(shown));
      assert.match(plain.reason, reason, shown);
      assert.match(plain.advice, advice, shown);
      assert.doesNotMatch(plain.reason + ' ' + plain.advice, /OCR|extraction|Try once more/i, shown);
    }
  }
});

test('206 item 10: the Knowledge hint follows the real semantic-model state', async () => {
  semanticAvailable = true;
  const available = page();
  try {
    available.render(); available.flush(); await settle();
    const hint = hintOf(available.render());
    assert.match(hint, /Search uses meaning and keywords\./);
    assert.doesNotMatch(hint, /unavailable|not available/);
  } finally { available.restore(); }
  semanticAvailable = false;
  const keyword = page();
  try {
    keyword.render(); keyword.flush(); await settle();
    assert.match(hintOf(keyword.render()), /search-by-meaning model is not available right now, so search uses keywords\./);
  } finally { keyword.restore(); semanticAvailable = true; }
  // Review F6: only the chats' index is out of date: the hint must not say the model is unavailable.
  const rebuild = knowledgeSearchHint({ ok: true, status: { path: '', indexVersion: 1, indexedConversations: 0, indexedMessages: 0,
    semantic: { available: false, unavailableReason: SEMANTIC_INDEX_REBUILD_REASON, path: '', indexVersion: 2, modelId: 'm', revision: 'r',
      dimension: 1, maxSeqLength: 512, pooling: 'mean', normalization: 'l2', relevanceFloor: 0.8, indexedConversations: 0, indexedMessages: 0 } } });
  assert.match(rebuild, /Search uses meaning and keywords\. zeroOS is updating its search index for earlier chats; this happens by itself\./);
  assert.doesNotMatch(rebuild, /not available|unavailable/);
  // Before the check answers, or when it fails, the hint claims neither state.
  for (const state of [null, { ok: false as const, message: 'x' }]) {
    assert.doesNotMatch(knowledgeSearchHint(state), /meaning|keywords|available/);
  }
});
