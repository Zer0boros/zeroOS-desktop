import {before} from 'node:test';
import {establishAttachmentSession} from './fixtures/attachmentStudioSession';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChangeEvent, InputHTMLAttributes, ReactElement } from 'react';
import type { Attachment, Conversation } from '../src/lib/zeroos/types';
import { elements, harness, settle, words, type TestElement } from './phase2dUiHarness.ts';

const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, innerHeight: 800,
  addEventListener: () => {}, removeEventListener: () => {},
} });
Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: class {
  result = ''; onload?: () => void;
  readAsDataURL(file: File) { void file.arrayBuffer().then(buffer => {
    this.result = `data:${file.type};base64,${Buffer.from(buffer).toString('base64')}`;
    this.onload?.();
  }); }
} });

const [{ useZeroOS }, { Composer }, { ChatPane }] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'),
  import('../src/components/zeroos/Composer.tsx'),
  import('../src/components/zeroos/ChatPane.tsx'),
]);

function cards(tree: ReactElement): TestElement[] {
  return elements(tree).filter(e => typeof e.type === 'function' && e.type.name === 'AttachmentFileCard')
    .map(e => (e.type as (props: typeof e.props) => TestElement)(e.props));
}
const cardTexts = (tree: ReactElement) => cards(tree).map(card => words(card).trim());

before(establishAttachmentSession);

function composer(onSend: (text: string, files: Attachment[]) => boolean = () => true) {
  useZeroOS.setState({ composerDrafts: {}, composerDraftIdentity: null, nav: 'chat', capability: 'auto', sending: false, currentId: '', reasoningChats: {} });
  const view = harness(() => Composer({ onSend }));
  const input = () => elements(view.render()).find(e => e.type === 'input') as ReactElement<InputHTMLAttributes<HTMLInputElement>>;
  const select = async (name: string, type = 'application/octet-stream') => {
    input().props.onChange!({ target: { files: [new File(['content'], name, { type })], value: '' } } as unknown as ChangeEvent<HTMLInputElement>);
    await settle();
  };
  const send = () => elements(view.render()).find(e => e.props['aria-label'] === 'Send')!.props.onClick!();
  return { view, select, send };
}

function conversation(id: string, attachments: Attachment[] = []): Conversation {
  return { id, title: id, createdAt: 1, updatedAt: 1, messages: [
    { id: `${id}-user`, role: 'user', content: 'See attached.', createdAt: 1, attachments },
  ] };
}

function transcript(conversations: Conversation[], currentId: string) {
  useZeroOS.setState({ access: 'user', conversations, currentId, projects: [], activeTask: null, capability: 'auto' });
  const view = harness(() => ChatPane());
  return { view, render: () => view.render() };
}

for (const [name, label] of [
  ['notes.txt', 'Text file'], ['bundle.zip', 'ZIP archive'], ['bundle.rar', 'RAR archive'],
  ['readme.md', 'Markdown'], ['report.pdf', 'PDF'], ['report.docx', 'Word document'],
  ['table.csv', 'CSV'], ['settings.json', 'JSON'], ['page.html', 'HTML'],
] as const) {
  test(`composer file card shows ${name} and ${label}`, async () => {
    const f = composer();
    try {
      await f.select(name);
      const visible = cards(f.view.render());
      assert.equal(visible.length, 1);
      assert.match(words(visible[0]), new RegExp(name.replace('.', '\\.')));
      assert.match(words(visible[0]), new RegExp(label));
      assert.ok(elements(visible[0]).some(e => e.props['aria-label'] === `Remove ${name}`));
    } finally { f.view.restore(); }
  });
}

test('removing a pending document removes its card and disables send', async () => {
  const f = composer();
  try {
    await f.select('notes.txt');
    const button = elements(cards(f.view.render())[0]).find(e => e.props['aria-label'] === 'Remove notes.txt')!;
    button.props.onClick!();
    assert.equal(cards(f.view.render()).length, 0);
    assert.equal(elements(f.view.render()).find(e => e.props['aria-label'] === 'Send')!.props.disabled, true);
  } finally { f.view.restore(); }
});

test('successful send clears pending card and renders its canonical user-message card', async () => {
  const saved: Conversation[] = [];
  const f = composer((_text, files) => { saved.push(conversation('sent', files)); return true; });
  try {
    await f.select('notes.txt');
    assert.equal(cards(f.view.render()).length, 1);
    f.send();
    assert.equal(cards(f.view.render()).length, 0);
    const t = transcript(saved, 'sent');
    try {
      const visible = cards(t.render());
      assert.equal(visible.length, 1);
      assert.match(words(visible[0]), /notes\.txt.*Text file/);
      assert.ok(!elements(visible[0]).some(e => e.type === 'button'));
    } finally { t.view.restore(); }
  } finally { f.view.restore(); }
});

test('historical canonical attachments survive rerender, reload-shaped state, and chat switching', () => {
  const first = conversation('first', [
    { id: 'one', kind: 'file', name: 'bundle.zip' },
    { id: 'two', kind: 'file', name: 'notes.md' },
  ]);
  const second = conversation('second', [{ id: 'three', kind: 'file', name: 'other.json' }]);
  const t = transcript([first, second], 'first');
  try {
    assert.deepEqual(cardTexts(t.render()), ['bundle.zip ZIP archive', 'notes.md Markdown']);
    assert.equal(cards(t.render()).length, 2);
    useZeroOS.setState({ currentId: 'second' });
    assert.deepEqual(cardTexts(t.render()), ['other.json JSON']);
    useZeroOS.setState({ currentId: 'first' });
    assert.deepEqual(cardTexts(t.render()), ['bundle.zip ZIP archive', 'notes.md Markdown']);
    useZeroOS.setState({ conversations: [], currentId: '' });
    assert.equal(cards(t.render()).length, 0);
    useZeroOS.setState({ conversations: JSON.parse(JSON.stringify([first, second])) as Conversation[], currentId: 'first' });
    assert.deepEqual(cardTexts(t.render()), ['bundle.zip ZIP archive', 'notes.md Markdown']);
  } finally { t.view.restore(); }
});

test('images keep their thumbnail while plain text messages have no file chrome', () => {
  const image = { id: 'image', kind: 'image' as const, name: 'photo.png', dataUrl: 'data:image/png;base64,aGVsbG8=' };
  const t = transcript([conversation('image', [image]), conversation('empty')], 'image');
  try {
    assert.equal(cards(t.render()).length, 0);
    assert.ok(elements(t.render()).some(e => e.type === 'img' && (e.props as { alt?: string }).alt === 'photo.png'));
    useZeroOS.setState({ currentId: 'empty' });
    assert.equal(cards(t.render()).length, 0);
  } finally { t.view.restore(); }
});

test('Library reference renders as a file card without exposing internal identity', () => {
  const attachment = { id: `lib1:source:${'a'.repeat(64)}`, kind: 'file' as const, name: 'library.txt' };
  const t = transcript([conversation('library', [attachment])], 'library');
  try {
    const visible = cards(t.render());
    assert.equal(visible.length, 1);
    assert.equal(words(visible[0]).trim(), 'library.txt Text file');
    assert.ok(!words(visible[0]).includes('lib1:'));
  } finally { t.view.restore(); }
});

test('long filenames are bounded and truncate in the composer and transcript', async () => {
  const name = `${'long-name-'.repeat(20)}.txt`;
  const f = composer();
  try {
    await f.select(name);
    const composerCard = cards(f.view.render())[0];
    assert.ok(composerCard.props.className?.includes('max-w-'));
    assert.ok(elements(composerCard).some(e => e.props.className?.includes('truncate')));
    const t = transcript([conversation('long', [{ id: 'long', kind: 'file', name }])], 'long');
    try {
      const transcriptCard = cards(t.render())[0];
      assert.ok(transcriptCard.props.className?.includes('max-w-'));
      assert.ok(elements(transcriptCard).some(e => e.props.className?.includes('truncate')));
    } finally { t.view.restore(); }
  } finally { f.view.restore(); }
});
