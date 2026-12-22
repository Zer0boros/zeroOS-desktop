import { establishAttachmentSession } from './fixtures/attachmentStudioSession';
import assert from 'node:assert/strict';
import { before, mock, test } from 'node:test';
import type { ChangeEvent, InputHTMLAttributes, ReactElement } from 'react';
import type { Attachment, Conversation } from '../src/lib/zeroos/types';
import { elements, harness, settle, words, type TestElement } from './phase2dUiHarness.ts';

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const png = 'data:image/png;base64,UERGX1BBR0VfT05F';
const pdfUrl = 'data:application/pdf;base64,JVBERi0xLjc=';
const jobs: Array<{ dataUrl: string; signal: AbortSignal; result: ReturnType<typeof deferred<string>> }> = [];
mock.module(new URL('../src/lib/zeroos/pdfAttachmentThumbnail.ts', import.meta.url).href, { exports: {
  renderPdfAttachmentThumbnail: (dataUrl: string, signal: AbortSignal) => {
    const result = deferred<string>(); jobs.push({ dataUrl, signal, result }); return result.promise;
  },
} } as unknown as Parameters<typeof mock.module>[1]);
const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage, sessionStorage: storage,
  innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {} } });
Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: class {
  result = ''; onload?: () => void;
  readAsDataURL(file: File) { void file.arrayBuffer().then(bytes => { this.result = `data:${file.type};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }); }
} });
const [{ AttachmentFileCard }, { PdfAttachmentThumbnail }, { Composer }, { ChatPane }, { useZeroOS: store }] = await Promise.all([
  import('../src/components/zeroos/AttachmentFileCard.tsx'), import('../src/components/zeroos/PdfAttachmentThumbnail.tsx'),
  import('../src/components/zeroos/Composer.tsx'), import('../src/components/zeroos/ChatPane.tsx'), import('../src/lib/zeroos/store/index.ts'),
]);
const imageProps = (node: ReactElement | null) => node!.props as { src: string; alt: string; onError: () => void };
const attachment = (name = 'report.pdf', dataUrl: string | undefined = pdfUrl): Attachment => ({ id: 'pdf', kind: 'file', name, dataUrl });
const cards = (tree: ReactElement) => elements(tree).filter(e => typeof e.type === 'function' && e.type.name === 'AttachmentFileCard')
  .map(e => (e.type as (props: typeof e.props) => TestElement)(e.props));
const thumbnail = (card: TestElement) => elements(card).find(e => e.type === PdfAttachmentThumbnail);
function mount(card: TestElement) {
  const node = thumbnail(card); assert.ok(node);
  const props = node.props as unknown as { dataUrl: string; name: string };
  const view = harness(() => PdfAttachmentThumbnail(props)); view.render(); view.flush();
  return { view, job: jobs.at(-1)! };
}
before(establishAttachmentSession);
function composer() {
  const saved: Attachment[][] = [];
  store.setState({ nav: 'chat', capability: 'auto', sending: false, currentId: '', reasoningChats: {} });
  const view = harness(() => Composer({ onSend: (_text, files) => { saved.push(files); return true; } }));
  return { view, saved, async select() {
    const input = elements(view.render()).find(e => e.type === 'input') as ReactElement<InputHTMLAttributes<HTMLInputElement>>;
    input.props.onChange!({ target: { files: [new File(['%PDF-1.7'], 'report.pdf', { type: 'application/pdf' })], value: '' } } as unknown as ChangeEvent<HTMLInputElement>);
    await settle();
  }, send() { elements(view.render()).find(e => e.props['aria-label'] === 'Send')!.props.onClick!(); } };
}
const conversation = (id: string, attachments: Attachment[]): Conversation => ({ id, title: id, createdAt: 1, updatedAt: 1,
  messages: [{ id: id + '-user', role: 'user', content: 'Read PDF.', createdAt: 1, attachments }] });

test('pending retained PDF renders page-one preview, filename/type and accessible removal', async () => {
  const card = AttachmentFileCard({ attachment: attachment(), onRemove: () => {} });
  assert.match(words(card), /report\.pdf.*PDF/); assert.ok(elements(card).some(e => e.props['aria-label'] === 'Remove report.pdf'));
  const f = mount(card);
  try { f.job.result.resolve(png); await settle(); const img = f.view.render(); assert.equal(img?.type, 'img'); assert.equal(imageProps(img).src, png); assert.equal(imageProps(img).alt, 'First page of report.pdf'); }
  finally { f.view.restore(); }
});
test('remove uses existing detach behavior and cancels unmounted thumbnail work', async () => {
  const f = composer();
  try {
    await f.select(); const card = cards(f.view.render())[0]; const t = mount(card);
    elements(card).find(e => e.props['aria-label'] === 'Remove report.pdf')!.props.onClick!();
    assert.equal(cards(f.view.render()).length, 0); t.view.unmount(); assert.equal(t.job.signal.aborted, true);
    t.job.result.resolve(png); await settle(); assert.equal(t.view.render(), null); t.view.restore();
  } finally { f.view.restore(); }
});
test('successful send clears pending preview; canonical user message regenerates after reload and chat switches', async () => {
  const f = composer();
  try {
    await f.select(); assert.ok(thumbnail(cards(f.view.render())[0])); f.send(); assert.equal(cards(f.view.render()).length, 0);
    const saved = [conversation('pdf-chat', f.saved[0]), conversation('other', [attachment('other.pdf', pdfUrl + 'AA==')])];
    assert.equal(saved[0].messages[0].attachments?.[0].dataUrl, pdfUrl);
    store.setState({ access: 'user', conversations: saved, currentId: 'pdf-chat', projects: [], activeTask: null });
    const transcript = harness(() => ChatPane());
    try {
      for (const id of ['pdf-chat', 'other', 'pdf-chat']) {
        store.setState({ currentId: id }); const card = cards(transcript.render())[0]; assert.ok(thumbnail(card));
        assert.ok(!elements(card).some(e => e.type === 'button')); const t = mount(card);
        t.job.result.resolve(png); await settle(); assert.equal(t.view.render()?.type, 'img'); t.view.restore();
      }
      store.setState({ conversations: [], currentId: '' }); assert.equal(cards(transcript.render()).length, 0);
      store.setState({ conversations: JSON.parse(JSON.stringify(saved)) as Conversation[], currentId: 'pdf-chat' });
      const t = mount(cards(transcript.render())[0]); t.job.result.resolve(png); await settle(); assert.equal(t.view.render()?.type, 'img'); t.view.restore();
      assert.ok(!JSON.stringify(saved).includes('image/png'));
    } finally { transcript.restore(); }
  } finally { f.view.restore(); }
});
test('preview failure retains generic identity and does not block send', async () => {
  const f = composer();
  try {
    await f.select(); const card = cards(f.view.render())[0]; const t = mount(card);
    t.job.result.reject(new Error('Malformed preview')); await settle(); assert.equal(t.view.render(), null);
    assert.match(words(card), /report\.pdf.*PDF/); t.view.restore(); f.send(); assert.equal(f.saved.length, 1);
  } finally { f.view.restore(); }
});
test('replacement discards stale thumbnail and aborts old work without repeated render', async () => {
  let dataUrl = pdfUrl; const view = harness(() => PdfAttachmentThumbnail({ dataUrl, name: 'report.pdf' }));
  try {
    view.render(); view.flush(); const first = jobs.at(-1)!;
    first.result.resolve(png); await settle(); assert.ok(view.render());
    dataUrl += 'AA=='; assert.equal(view.render(), null); view.flush(); const second = jobs.at(-1)!; assert.equal(first.signal.aborted, true);
    first.result.resolve('stale'); second.result.resolve(png); await settle(); assert.equal(imageProps(view.render()).src, png);
    const count = jobs.length; view.render(); view.flush(); assert.equal(jobs.length, count);
  } finally { view.restore(); }
});
test('thumbnail decode failure falls back without retry loop', async () => {
  const f = mount(AttachmentFileCard({ attachment: attachment() }));
  try { f.job.result.resolve(png); await settle(); const img = f.view.render()!; imageProps(img).onError(); assert.equal(f.view.render(), null); const n = jobs.length; f.view.flush(); assert.equal(jobs.length, n); }
  finally { f.view.restore(); }
});
for (const name of ['bundle.zip', 'bundle.rar', 'report.docx', 'notes.txt', 'readme.md', 'script.ts', 'view.tsx', 'config.yaml', 'table.csv', 'config.json', 'page.html'])
  test(`generic card remains unchanged: ${name}`, () => { const card = AttachmentFileCard({ attachment: attachment(name) }); assert.equal(thumbnail(card), undefined); assert.ok(words(card).includes(name)); });
test('Library PDF and historical metadata-only PDF keep generic fallback without byte fetch', () => {
  for (const a of [{ ...attachment(), id: `lib1:source:${'a'.repeat(64)}`, dataUrl: undefined }, { id: 'legacy', name: 'old.pdf', kind: 'file' as const }]) {
    const card = AttachmentFileCard({ attachment: a }); assert.equal(thumbnail(card), undefined); assert.ok(words(card).includes('PDF'));
  }
});
test('long PDF identity and preview remain bounded and preserve aspect ratio', () => {
  const card = AttachmentFileCard({ attachment: attachment('long-'.repeat(40) + '.pdf') });
  assert.ok((card as TestElement).props.className?.includes('max-w-')); assert.ok(elements(card).some(e => e.props.className?.includes('truncate'))); assert.ok(thumbnail(card));
});
test('image transcript keeps accepted image thumbnail and bypasses PDF renderer', () => {
  store.setState({ access: 'user', conversations: [conversation('image', [{ id: 'image', kind: 'image', name: 'photo.png', dataUrl: 'data:image/png;base64,aA==' }])], currentId: 'image', projects: [], activeTask: null });
  const view = harness(() => ChatPane());
  try { assert.equal(cards(view.render()).length, 0); assert.ok(elements(view.render()).some(e => e.type === 'img' && (e.props as { alt?: string }).alt === 'photo.png')); }
  finally { view.restore(); }
});

test('chat change cancels active preview and discards the previous chat bitmap', async () => {
  store.setState({ currentId: 'first-preview-chat' });
  const view = harness(() => PdfAttachmentThumbnail({ dataUrl: pdfUrl, name: 'report.pdf' }));
  try {
    view.render(); view.flush(); const first = jobs.at(-1)!;
    store.setState({ currentId: 'second-preview-chat' }); assert.equal(view.render(), null); view.flush();
    const second = jobs.at(-1)!; assert.equal(first.signal.aborted, true);
    first.result.resolve('stale'); await settle(); assert.equal(view.render(), null);
    second.result.resolve(png); await settle(); assert.equal(imageProps(view.render()).src, png);
    store.setState({ currentId: 'first-preview-chat' }); assert.equal(view.render(), null); view.flush(); assert.equal(second.signal.aborted, true);
  } finally { view.restore(); }
});
