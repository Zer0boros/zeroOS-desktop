import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import ExcelJS from 'exceljs';
import { Document, Footer, Header, LevelFormat, Packer, Paragraph } from 'docx';
import PptxGenJS from 'pptxgenjs';

const fixtureRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-workbench-')));
const fixtureOs = { ...os, homedir: () => fixtureRoot };
mock.module('node:os', { defaultExport: fixtureOs, namedExports: fixtureOs });
const conversations = await import('./conversations.js');
const { inspectWorkbenchSource, saveWorkbenchVersion } = await import('./documentWorkbench.js');
const { createGeneratedDocument } = await import('./generatedChatDocument.js');
const { readGeneratedDocument } = await import('./generatedDocumentLibrary.js');
const { readOfficeAttachmentParts } = await import('./officeAttachmentXml.js');
const { readConfig } = await import('./config.js');
const original = '# Site review\n\n| Location | Count |\n| --- | --- |\n| Reservoir | 7 |\n\nOriginal note.';
const guard = () => undefined;

test.after(async () => { await conversations.flushConversationWrites(); await fs.rm(fixtureRoot, { recursive: true, force: true }); });

async function source(name: string, experience: 'zeroos' | 'zer0' = 'zeroos', payload: { name: string; mime: string; bytes: Buffer } = {
  name: 'site-review.md', mime: 'text/markdown', bytes: Buffer.from(original),
}) {
  const access = 'user' as const;
  const start = await conversations.loadWorkspace(access);
  const created = await conversations.createConversation({ version: 1, operationId: name, access, experience,
    projectId: null, expectedRevision: start.workspace.revision });
  const conversationId = created.conversationId;
  const messageId = `source_${name}`;
  const attachmentId = `attachment_${name}`;
  const file = { id: attachmentId, kind: 'file' as const, name: payload.name,
    dataUrl: `data:${payload.mime};base64,${payload.bytes.toString('base64')}` };
  const first = { id: messageId, role: 'user' as const, content: 'Add this source to the conversation.', createdAt: 1, attachments: [file] };
  const later = { id: `later_${name}`, role: 'assistant' as const, content: 'The source is ready.', createdAt: 2 };
  await conversations.mutateWorkspace(access, current => ({ currentId: conversationId,
    conversations: current.conversations.map(chat => chat.id === conversationId ? { ...chat, messages: [first, later] } : chat) }));
  return { reference: { access, conversationId, messageId, attachmentId }, first, file };
}

async function stored(id: string) {
  const { workspace } = await conversations.loadWorkspace('user');
  return workspace.conversations.find(chat => chat.id === id)!;
}

test('inspect old attachment, edit its table, and append two separate canonical versions', async () => {
  const { reference, first } = await source('version');
  const inspected = await inspectWorkbenchSource(reference, guard);
  assert.equal(inspected.text, original);
  assert.equal(inspected.title, 'site review');
  const request = { ...reference, expectedRevision: inspected.revision, sha256: inspected.sha256, title: 'Site review',
    text: original.replace('Reservoir | 7', 'Reservoir | 12'), format: 'xlsx' };
  const policy: string[] = [];
  const saved = await saveWorkbenchVersion(request, guard, text => policy.push(text));
  assert.ok(policy.length >= 2);
  assert.ok(policy.every(text => text === policy[0]));
  assert.match(policy[0], /12/);
  assert.match(saved.file.name, /site-review-v\d+\.xlsx$/);
  const workbook = new ExcelJS.Workbook();
  assert.equal(saved.file.storage, 'library-v1');
  assert.equal('data' in saved.file, false);
  await workbook.xlsx.load(Uint8Array.from(Buffer.from((await readGeneratedDocument(saved.file)).data, 'base64')).buffer);
  const row = workbook.getWorksheet('Document')!.getRows(1, 20)!.find(row => row.getCell(1).value === 'Reservoir');
  assert.equal(row?.getCell(2).value, '12');
  assert.deepEqual((await stored(reference.conversationId)).messages[0], first);
  assert.equal((await stored(reference.conversationId)).messages.at(-1)?.provenanceOrigin, 'server-recorded');
  await assert.rejects(saveWorkbenchVersion(request, guard, guard), /changed/);
  const second = await saveWorkbenchVersion({ ...request, expectedRevision: saved.revision, text: original + '\n\nA second note.', format: 'docx' }, guard, guard);
  assert.notEqual(second.file.name, saved.file.name);
  const history = (await stored(reference.conversationId)).messages;
  assert.deepEqual(history[0], first);
  assert.deepEqual(history.filter(message => message.generatedDocument).map(message => message.generatedDocument?.sha256), [saved.file.sha256, second.file.sha256]);
});

test('a late refusal preserves the original and leaves no audit turn or generated artifact', async () => {
  const { reference, first } = await source('interrupted');
  const inspected = await inspectWorkbenchSource(reference, guard);
  const directory = path.join((await readConfig()).dataRoot, 'conversations');
  const originalEntries = new Set(readdirSync(directory));
  let reachedFinalStage = false;
  await assert.rejects(saveWorkbenchVersion({ ...reference, expectedRevision: inspected.revision, sha256: inspected.sha256,
    title: 'Unique late policy fixture', text: inspected.text, format: 'xlsx' }, guard, () => {
    if (readdirSync(directory).some(name => name.startsWith('user.json.tmp-') && !originalEntries.has(name))) {
      reachedFinalStage = true;
      throw new Error('Synthetic late policy refusal.');
    }
  }), /late policy refusal/);
  assert.equal(reachedFinalStage, true);
  const preserved = (await stored(reference.conversationId)).messages;
  assert.deepEqual(preserved[0], first);
  assert.equal(preserved.length, 2);
  assert.equal((await conversations.loadWorkspace('user')).workspace.revision, inspected.revision);
  assert.equal(preserved.some(message => message.generatedDocument), false);
});

test('another access set, Coding experience or changed source cannot open or publish', async () => {
  const { reference } = await source('modified');
  const inspected = await inspectWorkbenchSource(reference, guard);
  await assert.rejects(inspectWorkbenchSource({ ...reference, access: 'admin' }, guard), /unavailable/);
  const coding = await source('coding', 'zer0');
  await assert.rejects(inspectWorkbenchSource(coding.reference, guard), /unavailable/);
  await conversations.mutateWorkspace('user', current => ({ currentId: current.currentId,
    conversations: current.conversations.map(chat => chat.id === reference.conversationId ? { ...chat,
      messages: chat.messages.map(message => message.id === reference.messageId ? { ...message,
        attachments: message.attachments?.map(file => ({ ...file, dataUrl: 'data:text/markdown;base64,bW9kaWZpZWQ=' })) } : message) } : chat) }));
  await assert.rejects(saveWorkbenchVersion({ ...reference, expectedRevision: inspected.revision, sha256: inspected.sha256,
    title: inspected.title, text: inspected.text, format: 'xlsx' }, guard, guard), /changed/);
  assert.equal((await stored(reference.conversationId)).messages.length, 2);
});


test('inspection refuses 31 paragraph blocks before presenting an unsavable source', async () => {
  const text = Array.from({ length: 31 }, (_, index) => `Paragraph ${index + 1}.`).join('\n\n');
  const { reference, first } = await source('too-many-blocks', 'zeroos', {
    name: 'long.txt', mime: 'text/plain', bytes: Buffer.from(text),
  });
  await assert.rejects(inspectWorkbenchSource(reference, guard), /too complex to edit in the Workbench/);
  assert.deepEqual((await stored(reference.conversationId)).messages[0], first);
});

const workbookChoice = { skip: !existsSync(new URL('../runtime/tools/archive/libarchive-3.8.9-arm64/archive-helper', import.meta.url))
  ? 'The pinned release archive helper is absent from this source checkout.' : false };

test('Workbench rejects PDF editing when PDFKit cannot verify lossless structure', async () => {
  const { reference } = await source('pdf-shape', 'zeroos', {
    name: 'source.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF-1.7\n% synthetic fixture\n'),
  });
  await assert.rejects(inspectWorkbenchSource(reference, guard), /cannot safely preserve images, lists or headers in PDFs/);
});

test('Workbench refuses Markdown images and lists instead of producing an incomplete version', async () => {
  for (const [id, text, feature] of [['images', '# Site\n\n![Image](local.png)', /Markdown images/],
    ['lists', '# Site\n\n- first\n- second', /Markdown lists/]] as const) {
    const { reference } = await source('markdown-' + id, 'zeroos', {
      name: 'review.md', mime: 'text/markdown', bytes: Buffer.from(text),
    });
    await assert.rejects(inspectWorkbenchSource(reference, guard), feature);
  }
});

test('Workbench refuses Word numbered lists, images and headers before offering edits', workbookChoice, async () => {
  const plain = new Paragraph('Editable text');
  const make = async (document: Document, id: string, expected: RegExp) => {
    const { reference } = await source('word-' + id, 'zeroos', {
      name: 'source.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: await Packer.toBuffer(document),
    });
    await assert.rejects(inspectWorkbenchSource(reference, guard), expected);
  };
  await make(new Document({ sections: [{ children: [plain, new Paragraph({ text: 'List item', bullet: { level: 0 } })] }] }), 'list', /Word lists/);
  await make(new Document({
    styles: { paragraphStyles: [
      { id: 'NumberedBase', name: 'Numbered base', paragraph: { numbering: { reference: 'numbers', level: 0 } } },
      { id: 'BodyCopy', name: 'Body copy', basedOn: 'NumberedBase' },
    ] },
    numbering: { config: [{ reference: 'numbers', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.' }] }] },
    sections: [{ children: [new Paragraph({ text: 'Inherited item', style: 'BodyCopy' })] }],
  }), 'inherited-list', /Word lists/);
  await make(new Document({ sections: [{ children: [plain], headers: { default: new Header({ children: [new Paragraph('Page title')] }) } }] }),
    'header', /Word headers or footers/);
  const generated = await createGeneratedDocument('docx', JSON.stringify({ title: 'Source', blocks: [{ kind: 'illustration', title: 'Image',
    labels: ['Base'] }] }));
  const { reference } = await source('word-drawing', 'zeroos', {
    name: 'image.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: Buffer.from(generated.data, 'base64'),
  });
  await assert.rejects(inspectWorkbenchSource(reference, guard), /Word images/);
});

test('Workbench refuses spreadsheet formulas even when the cell has a cached value', workbookChoice, async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Totals');
  sheet.addRows([['Units', 'Total'], [7, { formula: 'A2+A2', result: 14 }]]);
  const { reference } = await source('spreadsheet-formula', 'zeroos', {
    name: 'source.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
  });
  await assert.rejects(inspectWorkbenchSource(reference, guard), /spreadsheet formulas/);
});

test('Workbench refuses a presentation list instead of flattening its contents', workbookChoice, async () => {
  const deck = new PptxGenJS();
  deck.addSlide().addText('Visible list item', { x: 1, y: 1, w: 4, h: 1, bullet: true });
  const { reference } = await source('presentation-list', 'zeroos', {
    name: 'source.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    bytes: Buffer.from(await deck.write({ outputType: 'nodebuffer' }) as Buffer),
  });
  await assert.rejects(inspectWorkbenchSource(reference, guard), /presentation lists/);
});

async function spreadsheetSource(name: string, value: string) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Site review');
  sheet.addRows([['Location', 'Note'], ['Reservoir', value]]);
  return source(name, 'zeroos', { name: 'site-review.xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: Buffer.from(await workbook.xlsx.writeBuffer()) });
}

test('inspection refuses unrenderable XLSX cells without trimming or flattening the source', workbookChoice, async () => {
  for (const [name, value, error] of [['long-cell', 'X'.repeat(141), /too complex to edit in the Workbench/],
    ['multiline-cell', 'Line one\nLine two', /multiline or tabbed cells/]] as const) {
    const { reference, first } = await spreadsheetSource(name, value);
    await assert.rejects(inspectWorkbenchSource(reference, guard), error);
    assert.deepEqual((await stored(reference.conversationId)).messages[0], first);
  }
});

test('a supported workbook draft saves unchanged text at the exact cell limit', workbookChoice, async () => {
  const note = 'A'.repeat(132) + ' | \\ tail';
  assert.equal(note.length, 141);
  const supported = note.slice(1);
  const { reference, first } = await spreadsheetSource('exact-cell', supported);
  const draft = await inspectWorkbenchSource(reference, guard);
  const version = await saveWorkbenchVersion({ ...reference, sha256: draft.sha256, expectedRevision: draft.revision,
    title: draft.title, text: draft.text, format: 'xlsx' }, guard, guard);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(Buffer.from((await readGeneratedDocument(version.file)).data, 'base64')).buffer);
  const row = workbook.getWorksheet('Document')!.getRows(1, 20)!.find(row => row.getCell(1).value === 'Reservoir');
  assert.equal(row?.getCell(2).value, supported);
  assert.deepEqual((await stored(reference.conversationId)).messages[0], first);
});


test('styled Word headings and simple tables stay editable through save and re-inspect', workbookChoice, async () => {
  const styled = await createGeneratedDocument('docx', JSON.stringify({ title: 'Plant inventory', blocks: [
    { kind: 'heading', text: 'Sites' }, { kind: 'paragraph', text: 'March observations.' },
    { kind: 'table', headers: ['Location', 'Count'], rows: [['Reservoir', '7'], ['Pump house', '4']] },
  ] }), undefined, undefined, { omitPageFooter: true });
  const { reference, first } = await source('structured-docx', 'zeroos', { name: styled.name,
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: Buffer.from(styled.data, 'base64') });
  const draft = await inspectWorkbenchSource(reference, guard);
  assert.match(draft.text, /^# Sites$/m);
  assert.match(draft.text, /^\| Location \| Count \|$/m);
  assert.match(draft.text, /^\| Reservoir \| 7 \|$/m);
  const version = await saveWorkbenchVersion({ ...reference, sha256: draft.sha256, expectedRevision: draft.revision,
    title: draft.title, text: draft.text.replace('Reservoir | 7', 'Reservoir | 12'), format: 'docx' }, guard, guard);
  const wordBytes = Buffer.from((await readGeneratedDocument(version.file)).data, 'base64');
  const { files } = await readOfficeAttachmentParts(wordBytes, part => part === 'word/footer1.xml', 1, undefined, Infinity);
  assert.match(files.get('word/footer1.xml')?.toString('utf8') ?? '', /<w:instrText[^>]*>PAGE<\/w:instrText>/);
  const uploaded = await source('reuploaded-footer', 'zeroos', { name: version.file.name,
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: wordBytes });
  await assert.rejects(inspectWorkbenchSource(uploaded.reference, guard), /Word headers or footers/);
  const inspected = await inspectWorkbenchSource({ access: reference.access, conversationId: reference.conversationId,
    messageId: version.location.messageId }, guard);
  assert.match(inspected.text, /^# Sites$/m);
  assert.match(inspected.text, /^\| Reservoir \| 12 \|$/m);
  assert.deepEqual((await stored(reference.conversationId)).messages[0], first);
});


test('Workbench refuses custom footer content even when an issued Word file owns it', workbookChoice, async () => {
  const { reference } = await source('custom-footer');
  const draft = await inspectWorkbenchSource(reference, guard);
  const bytes = await Packer.toBuffer(new Document({ sections: [{
    children: [new Paragraph('Body that could otherwise be edited.')],
    footers: { default: new Footer({ children: [new Paragraph('Keep this custom footer.')] }) },
  }] }));
  const at = Date.now();
  await conversations.publishWorkbenchVersion({
    access: reference.access, conversationId: reference.conversationId, expectedRevision: draft.revision,
    user: { id: 'footer-user', role: 'user', content: 'Save the document.', createdAt: at },
    assistant: { id: 'footer-result', role: 'assistant', content: 'Saved the document.', createdAt: at },
    file: { name: 'source.docx', format: 'docx', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), data: bytes.toString('base64') },
    check: guard, verifySource: async () => {},
  });
  await assert.rejects(inspectWorkbenchSource({ access: reference.access, conversationId: reference.conversationId,
    messageId: 'footer-result' }, guard), /Word headers or footers/);
});
