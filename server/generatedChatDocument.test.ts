import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PDFDocument } from 'pdf-lib';
import type { RouteContext } from './routes/types.js';
import { GENERATED_DOCUMENT_PROMPT, createGeneratedDocument, generatedDocumentReference, parseGeneratedDocument, parseGeneratedDocumentEntry } from './generatedChatDocument.js';
import { GENERATED_PDF_BYTES, generatedDocumentFormat, type GeneratedDocument } from '../shared/contracts/generatedDocument.js';
import { generatedPdfReviewFixture } from './fixtures/generatedPdfReviewFixture.js';

const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-generated-documents-')));
const fixtureOs = { ...os, homedir: () => home };
mock.module('node:os', { defaultExport: fixtureOs, namedExports: fixtureOs });
const { generatedDocumentLibraryPath, readGeneratedDocument } = await import('./generatedDocumentLibrary.js');
const conversations = await import('./conversations.js');
const { runChatRequest, requireRecallAtPublication, chatRequestSnapshots } = await import('./chatRequests.js');
const { handleLegacyStudio } = await import('./routes/conversations.js');
const { readConfig } = await import('./config.js');
const document = JSON.stringify({ title: 'Service Brief', subtitle: 'Synthetic data', blocks: [
  { kind: 'paragraph', text: 'Four branches received 1240 requests.' },
  { kind: 'chart', title: 'Requests', values: [{ label: 'North', value: 400 }, { label: 'Central', value: 360 }] },
  { kind: 'diagram', title: 'Workflow', steps: [{ label: 'Intake' }, { label: 'Resolve' }] },
] });

test('a requested output suffix occurs once in the generated document filename', async () => {
  const styled = (title: string) => JSON.stringify({title, blocks: [{kind: 'paragraph', text: 'Synthetic content.'}]});
  for (const [title, expected] of [['Spruce209.docx', 'spruce209.docx'], ['Spruce.v2.DOCX', 'spruce-v2.docx'], ['DOCX notes', 'docx-notes.docx']]) {
    const file = await createGeneratedDocument('docx', styled(title));
    assert.equal(file.name, expected);
    assert.ok(file.sizeBytes > 0);
  }
});

test.after(async () => { await conversations.flushConversationWrites(); await fs.rm(home, { recursive: true, force: true }); });

test('generated PDFs accept 2 MiB in Library without raising the Office or historical chat limits', () => {
  function file(format: 'pdf' | 'docx', sizeBytes: number) {
    const bytes = Buffer.alloc(sizeBytes);
    Buffer.from(format === 'pdf' ? '%PDF-' : 'PK\x03\x04', 'latin1').copy(bytes);
    return { format, name: `capacity.${format}`, sizeBytes, data: bytes.toString('base64'),
      sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  const pdf = file('pdf', 2 * 1024 * 1024);
  assert.deepEqual(parseGeneratedDocument(pdf), pdf);
  assert.deepEqual(parseGeneratedDocumentEntry(generatedDocumentReference(pdf)), generatedDocumentReference(pdf));
  assert.throws(() => parseGeneratedDocumentEntry(pdf), /invalid generated document/i);
  assert.throws(() => parseGeneratedDocument(file('pdf', pdf.sizeBytes + 1)), /invalid generated document/i);
  assert.doesNotThrow(() => parseGeneratedDocumentEntry(file('pdf', 512 * 1024)));
  assert.doesNotThrow(() => parseGeneratedDocument(file('docx', 512 * 1024)));
  assert.throws(() => parseGeneratedDocument(file('docx', 512 * 1024 + 1)), /invalid generated document/i);
  assert.throws(() => parseGeneratedDocumentEntry(generatedDocumentReference(file('docx', 512 * 1024 + 1))), /invalid generated document/i);
});

async function readDocuments(suffix: string, experience: 'zeroos' | 'zer0' = 'zeroos', method = 'GET', body = {}) {
  let status = 0, payload: unknown;
  await conversations.withConversationSection(experience, () => handleLegacyStudio({
    req: { method, headers: {} } as IncomingMessage, res: {} as ServerResponse,
    url: new URL(`http://fixture.invalid/conversations/generated-document${suffix}${suffix.includes('?') ? '&' : '?'}experience=${experience}`),
    readJson: async () => body, streamUpload: async () => 0, sessionSecret: "fixture", sendJson: (_res, code, result) => { status = code; payload = result; },
  } as RouteContext));
  return { status, data: (payload as { data?: unknown })?.data };
}

async function seed(experience: 'zeroos' | 'zer0', name: string, prompt: string) {
  const setup = await conversations.loadWorkspace('user');
  const created = await conversations.createConversation({ version: 1, operationId: name, access: 'user',
    expectedRevision: setup.workspace.revision, experience, projectId: null });
  const user = { id: `prompt_${name}`, role: 'user', content: prompt, createdAt: 1 };
  await conversations.mutateWorkspace('user', current => ({ currentId: created.conversationId,
    conversations: current.conversations.map(c => c.id === created.conversationId ? { ...c, messages: [user] } : c) }));
  const origin = { id: `generation_${name}`, access: 'user', conversationId: created.conversationId, userMessageId: user.id,
    capability: 'chat', mode: 'chat' } as const;
  const body = { requestId: origin.id, access: origin.access, conversationId: origin.conversationId, userMessageId: user.id,
    capability: origin.capability, messages: [{ id: user.id, role: user.role, content: user.content }] };
  return { origin, body, id: created.conversationId };
}

test('a revoked Knowledge source publishes no generated file, source citation, or recovery copy', async () => {
  const knowledge = await import('./knowledge.js');
  const source = await knowledge.importSource({name:'withdrawn.txt',base64:Buffer.from('The cobalt invoice lists thirty washers.').toString('base64')});
  try {
    const file = await createGeneratedDocument('pdf',document);
    const {origin,body,id} = await seed('zeroos','revoked-document','Create a PDF about the cobalt invoice.');
    const result = await runChatRequest(origin,body,()=>true,async (_signal,context) => {
      assert.equal(context.documentFormat,'pdf');
      const r = await knowledge.retrieve('cobalt invoice');
      assert.ok(r.verify);
      requireRecallAtPublication(context,r.verify,knowledge.withKnowledgePublication);
      await knowledge.removeSource(source.id);
      return {ok:true,text:'WITHDRAWN_DOCUMENT',generatedDocument:file,sources:r.sources};
    });
    assert.equal(result.status,'interrupted',result.message);
    assert.doesNotMatch(JSON.stringify([result,chatRequestSnapshots(origin.id)]), /WITHDRAWN_DOCUMENT|thirty washers|withdrawn\.txt/);
    const root=(await readConfig()).dataRoot;
    const chat=(await conversations.readConversationWorkspaceAt(root,'user'))?.conversations.find(row=>row.id===id);
    assert.equal(chat?.messages.length,1);
    await assert.rejects(fs.access(path.join(root,generatedDocumentLibraryPath(generatedDocumentReference(file)))));
  } finally { if ((await knowledge.listSources()).sources.some(s=>s.id===source.id)) await knowledge.removeSource(source.id); }
});

test('a six-page Romanian PDF with six charts saves and downloads from its Library reference', async () => {
  const description = generatedPdfReviewFixture();
  const charts = description.blocks.filter(block => block.kind === 'chart');
  assert.equal(charts.length, 6);
  assert.equal(charts.filter(chart => chart.style === 'pie').length, 3);
  const file = await createGeneratedDocument('pdf', JSON.stringify(description));
  assert.ok(file.sizeBytes < GENERATED_PDF_BYTES);
  assert.equal((await PDFDocument.load(Buffer.from(file.data, 'base64'))).getPageCount(), 6);
  await checkSavedPdf(file, 'romanian-six-pages');

  // Fill the remaining budget with PDF trailing whitespace to exercise publication above
  // the old 512 KiB limit even when subsetting makes the real layout much smaller.
  const padded = Buffer.alloc(GENERATED_PDF_BYTES, 0x20);
  Buffer.from(file.data, 'base64').copy(padded);
  const full: GeneratedDocument = { ...file, name: 'capacity.pdf', sizeBytes: padded.length,
    data: padded.toString('base64'), sha256: createHash('sha256').update(padded).digest('hex') };
  await checkSavedPdf(full, 'pdf-at-capacity');
});

async function checkSavedPdf(file: GeneratedDocument, name: string) {
  const { origin, body, id } = await seed('zeroos', name, 'Make a PDF report.');
  const result = await runChatRequest(origin, body, () => true, async (_signal, context) => {
    assert.equal(context.documentFormat, 'pdf');
    return { ok: true, text: 'Created the document.', generatedDocument: file };
  });
  assert.equal(result.status, 'completed', result.message);
  const reference = generatedDocumentReference(file);
  assert.deepEqual(result.assistant?.generatedDocument, reference);
  const root = (await readConfig()).dataRoot;
  const chat = (await conversations.readConversationWorkspaceAt(root, 'user'))?.conversations.find(row => row.id === id);
  assert.deepEqual(chat?.messages.at(-1)?.generatedDocument, reference);
  assert.equal((await fs.stat(path.join(root, generatedDocumentLibraryPath(reference)))).size, file.sizeBytes);
  const download = await readDocuments(`?access=user&conversationId=${id}&messageId=${result.assistant!.id}`);
  assert.equal(download.status, 200);
  assert.deepEqual(download.data, file);
}

test('explicit document requests do not take over ordinary Chat, file questions or Coding apps', () => {
  assert.equal(generatedDocumentFormat('Please make a professional report as a PDF with charts.'), 'pdf');
  assert.equal(generatedDocumentFormat('Can you create a Word document with charts?'), 'docx');
  assert.equal(generatedDocumentFormat('Generate an Excel spreadsheet for this table.'), 'xlsx');
  assert.equal(generatedDocumentFormat('Make a PowerPoint deck.'), 'pptx');
  for (const prompt of ['How do I make a PDF?', 'Do not create a PDF', 'Build an app that exports PDF', 'Build a PDF reader', 'Read this PDF'])
    assert.equal(generatedDocumentFormat(prompt), undefined, prompt);
});

for (const [format, experience, input] of [['pdf', 'zeroos', 'Make a PDF report.'], ['docx', 'zer0', 'Write a Word document.'],
  ['xlsx', 'zeroos', 'Make an Excel workbook.'], ['pptx', 'zer0', 'Create a PowerPoint deck.']] as const) {
  test(`${format} is created in ${experience}, saved once in Chat and read with the same bytes from Library`, async () => {
    const { origin, body, id } = await seed(experience, format, input);
    const result = await runChatRequest(origin, body, () => true, async (signal, current) => {
      assert.equal(current.documentFormat, format);
      return { ok: true, text: 'Created the document.', generatedDocument: await createGeneratedDocument(format, document, signal, current.checkDocumentText) };
    });
    assert.equal(result.status, 'completed', result.message);
    const generated = result.assistant!.generatedDocument!;
    assert.equal(generated.name, `service-brief.${format}`);
    const selector = `?access=user&conversationId=${id}&messageId=${result.assistant!.id}`;
    assert.ok('storage' in generated);
    const downloaded = parseGeneratedDocument((await readDocuments(selector, experience)).data);
    assert.deepEqual(generated, generatedDocumentReference(downloaded));
    const root = (await readConfig()).dataRoot;
    const blob = path.join(root, generatedDocumentLibraryPath(generated));
    assert.deepEqual(await fs.readFile(blob), Buffer.from(downloaded.data, 'base64'));
    assert.equal((await fs.stat(blob)).mode & 0o777, 0o600);
    const workspace = await conversations.readConversationWorkspaceAt(root, 'user');
    assert.ok(!JSON.stringify(workspace).includes(downloaded.data));
    assert.notEqual((await readDocuments(selector, experience === 'zer0' ? 'zeroos' : 'zer0')).status, 200);
    assert.equal((await readDocuments(selector.replace('access=user','access=admin'), experience)).status, 404);
    const listed = (await readDocuments('s?access=user', experience)).data as Array<{ name: string; data?: string }>;
    assert(listed.some(row => row.name === generated.name));
    assert(listed.every(row => row.data === undefined && (row as {experience?:string}).experience === experience));
    assert.equal((await readDocuments('s?access=user&access=admin', experience)).status, 400);
    assert.equal((await readDocuments('/open', experience, 'POST', { access: 'user', conversationId: id, messageId: result.assistant!.id, sha256: generated.sha256 })).status, 403);
    assert.throws(() => parseGeneratedDocument({ ...downloaded, sha256: '0'.repeat(64) }), /verified/);
    const latest = (await conversations.loadWorkspace('user')).workspace;
    await assert.rejects(conversations.mutateWorkspace('user', current => ({ currentId: id,
      conversations: current.conversations.map(chat => chat.id !== id ? chat : { ...chat,
        messages: chat.messages.map(message => message.id !== result.assistant!.id ? message : { ...message,
          generatedDocument: { ...generated, name: `forged.${format}` } }) }) })), /Source claims/);
    assert.equal((await conversations.loadWorkspace('user')).workspace.revision, latest.revision);
    if (format === 'pdf') {
      const { captureDataRoot } = await import('./backupCapture.js');
      const stage = path.join('assets', 'documents', '.generated-55d71bf8-7e1b-4c05-8714-fce0eb2ed95d');
      await fs.writeFile(path.join(root, stage), 'Synthetic interrupted stage', { mode: 0o600 });
      const captured = await captureDataRoot(root, { temporaryRoot: home });
      try {
        await assert.rejects(fs.access(path.join(captured.dataRoot, stage)));
        const capturedRow = (await conversations.readConversationWorkspaceAt(captured.dataRoot, 'user'))!.conversations
          .find(chat => chat.id === id)!.messages.at(-1)!;
        assert.deepEqual(await readGeneratedDocument(capturedRow.generatedDocument!, () => {}, captured.dataRoot), downloaded);
      } finally {
        await captured.cleanup();
        await fs.unlink(path.join(root, stage));
      }
      await fs.rename(blob, blob + '.retained');
      try {
        await fs.symlink(blob + '.retained', blob);
        assert.equal((await readDocuments(selector, experience)).status, 404);
        await fs.unlink(blob);
        await fs.writeFile(blob, Buffer.alloc(generated.sizeBytes), { mode: 0o600 });
        assert.equal((await readDocuments(selector, experience)).status, 404);
      } finally {
        await fs.unlink(blob).catch(() => undefined);
        await fs.rename(blob + '.retained', blob);
      }
      const archived = await conversations.transitionConversation('user', id, 'archived', latest.revision);
      assert.equal((await readDocuments(selector, experience)).status, 200);
      await conversations.transitionConversation('user', id, 'deleted', archived.revision);
      assert.equal((await readDocuments(selector, experience)).status, 404);
    }
  });
}

test('old embedded document bytes survive ordinary save and download', async () => {
  const { id } = await seed('zeroos', 'embedded', 'Make a PDF.');
  const embedded = await createGeneratedDocument('pdf', document);
  const { workspace } = await conversations.loadWorkspace('user');
  const conversation = workspace.conversations.find(chat => chat.id === id)!;
  const messageId = 'legacy_document';
  conversation.messages.push({ id: messageId, role: 'assistant', content: 'Created service-brief.pdf.', createdAt: 2,
    provenanceOrigin: 'server-recorded', generatedDocument: embedded });
  const dataRoot = (await readConfig()).dataRoot;
  const primaryPath = path.join(dataRoot, 'conversations', 'user.json');
  const primary = JSON.parse(await fs.readFile(primaryPath, 'utf8'));
  primary.conversations = primary.conversations.map((chat: { id: string }) => chat.id === id ? conversation : chat);
  await fs.writeFile(primaryPath, JSON.stringify(primary), { mode: 0o600 });
  const revised = await conversations.mutateWorkspace('user', current => ({ currentId: id, conversations: current.conversations.map(chat =>
    chat.id === id ? { ...chat, title: 'Keep legacy document' } : chat) }));
  assert.equal(revised.revision, workspace.revision + 1);
  const loaded = await conversations.readConversationWorkspaceAt(dataRoot, 'user');
  assert.deepEqual(loaded!.conversations.find(chat => chat.id === id)!.messages.at(-1)!.generatedDocument, embedded);
  assert.deepEqual((await readDocuments('?access=user&conversationId=' + id + '&messageId=' + messageId)).data, embedded);
});

test('a late stop or unavailable lifecycle does not publish an orphan document', async () => {
  const { origin, body, id } = await seed('zeroos', 'unavailable', 'Generate a PDF.');
  let ready = true;
  const result = await runChatRequest(origin, body, () => ready, async () => {
    const generatedDocument = await createGeneratedDocument('pdf', document);
    ready = false;
    return { ok: true, text: 'Created the document.', generatedDocument };
  });
  assert.equal(result.status, 'interrupted');
  const saved = (await conversations.loadWorkspace('user')).workspace.conversations.find(chat => chat.id === id);
  assert.equal(saved?.messages.length, 1);
});

test('the full generation example renders, and bare blocks or an extra root kind remain invalid', async () => {
  const example = GENERATED_DOCUMENT_PROMPT.match(/complete output shape is (.*?})\. Replace/)?.[1];
  assert.ok(example);
  const spec = JSON.parse(example);
  assert.equal(spec.blocks[0].kind, 'heading');
  assert.equal(spec.blocks[1].kind, 'paragraph');
  assert.ok((await createGeneratedDocument('docx', example)).sizeBytes > 0);
  await assert.rejects(createGeneratedDocument('docx', JSON.stringify(spec.blocks[1])));
  await assert.rejects(createGeneratedDocument('docx', JSON.stringify({kind:'document',...spec})));
});

test('requested chart appearance follows the current user instruction and preserves the exact values', async () => {
  const { requestedDocumentCharts, generationPrompt, MissingDocumentChart } = await import('./generatedChatDocument.js');
  const { PDFDocument } = await import('pdf-lib');
  const chart = {kind:'chart',title:'Survey',values:[{label:'Print',value:60},{label:'Digital',value:25},{label:'Audio',value:15}]};
  const description = (blocks: unknown[]) => JSON.stringify({title:'Report',blocks});
  const charts = requestedDocumentCharts('Create me a PDF about what I asked you before. Make it look nice, with a pie chart.');
  assert.ok(charts);
  const prompt = generationPrompt('pdf', charts);
  assert.ok(prompt.includes('Example.pdf'));
  assert.ok(!prompt.includes('Example.docx'));
  assert.ok(prompt.includes('"style":"pie"'));
  assert.equal(requestedDocumentCharts('Write a Word document about pie charts.'), undefined);
  assert.equal(requestedDocumentCharts('Make a PDF without charts.')?.minimum, 0);
  assert.equal(requestedDocumentCharts('Create a PDF. Do not include a pie chart.')?.minimum, 0);
  const render = (blocks: unknown[], request = charts) => createGeneratedDocument('pdf', description(blocks), undefined, undefined, {charts:request});
  const file = await render([chart]);
  const page = (await PDFDocument.load(Buffer.from(file.data, 'base64'))).getPage(0);
  assert.ok(page.node.Resources()?.toString().includes('/Image'));
  const saved = await render([{...chart, style:'pie'}]);
  assert.equal(file.sizeBytes, saved.sizeBytes);
  await assert.rejects(render([{kind:'paragraph',text:'I would add a pie chart.'}]), MissingDocumentChart);
  await assert.rejects(render([{...chart,values:chart.values.slice(0,1)}]), MissingDocumentChart);
  await assert.rejects(render([{...chart,values:[{label:'Loss',value:-2},...chart.values]}]), MissingDocumentChart);
  const twice = requestedDocumentCharts('Create a PDF with two charts.');
  assert.ok(twice);
  await assert.rejects(render([chart],twice), MissingDocumentChart);
  const mixed = requestedDocumentCharts('Create a PDF with a pie chart and a bar chart.');
  assert.ok(mixed);
  await assert.rejects(render([chart], mixed), MissingDocumentChart);
  assert.ok((await render([{...chart, style:'pie'},chart], mixed)).sizeBytes > 0);
});

test('a filename extension stays out of the printed report heading', async () => {
  const { PDFDocument } = await import('pdf-lib');
  const doc = JSON.stringify({title:'Reading survey.pdf',blocks:[{kind:'paragraph',text:'Sample report.'}]});
  const file = await createGeneratedDocument('pdf',doc);
  assert.equal(file.name,'reading-survey.pdf');
  const pdf = await PDFDocument.load(Buffer.from(file.data, 'base64'));
  assert.equal(pdf.getTitle(),'Reading survey');
});

test('chart requests distinguish subject matter, exclusions and combinations', async () => {
  const { requestedDocumentCharts: charts } = await import('./generatedChatDocument.js');
  for (const text of ['Create a PDF explaining how to use pie charts.', 'Create a PDF about how to draw a bar chart.',
    'Make a PDF on how to add charts.', 'Create a PDF about the best way to use charts.', 'Write a PDF explaining when to use a pie chart.',
    'Write a PDF on drawing charts and graphs.']) assert.equal(charts(text),undefined,text);
  for (const text of ['Create me a PDF with images and charts.', 'Make a PDF with tables and charts.',
    'Create a PDF with a chart but no images.']) assert.equal(charts(text)?.minimum,1,text);
  assert.equal(charts('Create a PDF with 3 tables and 2 charts.')?.minimum,2);
  assert.deepEqual(charts('Make a PDF with both bar and pie charts.'),{minimum:2,pie:1,bar:1});
  assert.deepEqual(charts('Create a PDF. Include a pie chart but no other illustrations.'),{minimum:1,pie:1,bar:0});
});

test('document chart instructions enforce exclusions, counts and supported styles before saving', async () => {
  const {requestedDocumentCharts: charts, MissingDocumentChart} = await import('./generatedChatDocument.js');
  const text = {kind:'paragraph',text:'Example.'};
  const bar = {kind:'chart',title:'Test',values:[{label:'A',value:12},{label:'B',value:20}]};
  const pie = {...bar,style:'pie'};
  const render = (ask:string, ...blocks:unknown[]) => createGeneratedDocument('pdf',
    JSON.stringify({title:'Evidence',blocks:[text,...blocks]}),undefined,undefined,{charts:charts(ask)});
  for (const ask of ['Make a PDF without charts.', 'Create a PDF. Do not include a chart.']) {
    await assert.rejects(render(ask,pie), MissingDocumentChart);
    assert.ok((await render(ask)).sizeBytes);
  }
  for (const ask of ['Create a PDF with a chart for spring and a chart for summer.',
    'Make a PDF with a chart and a second chart.', 'Generate a PDF with a title and two charts.',
    'Make a PDF including both a bar chart and a pie chart.', 'Please create a PDF including both bar charts and pie charts.']) {
    assert.equal(charts(ask)?.minimum,2,ask);
    await assert.rejects(render(ask,bar), MissingDocumentChart);
    assert.ok((await render(ask,bar,pie)).sizeBytes);
  }
  await assert.rejects(render('Generate a PDF with a title, charts and sources.'), MissingDocumentChart);
  await assert.rejects(render('Make a PDF without any bar charts.',bar), MissingDocumentChart);
  assert.ok((await render('Make a PDF with no images and a chart.',pie)).sizeBytes);
  assert.equal(charts('Make a PDF with both a bar and a pie chart.')?.minimum,2);
  assert.equal(charts('Make a PDF with two charts including a pie chart.')?.minimum,2);
  assert.equal(charts('Make a PDF with two or three charts.')?.minimum,2);
  await assert.rejects(render('Create a PDF with supporting charts and graphs.'), MissingDocumentChart);
  await assert.rejects(render('Create a PDF with a line chart.',bar), MissingDocumentChart);
  await assert.rejects(render('Make a PDF with a bar chart, not a pie chart.',pie), MissingDocumentChart);
  assert.ok((await render('Make a PDF with a pie chart, not a bar chart.',bar)).sizeBytes);
  await assert.rejects(render('Make a PDF with a pie chart, not a bar chart.',pie,bar), MissingDocumentChart);
});

test('normal Chat preserves numeric table cells as literal text, and accepts explicit bar styling only at the model boundary', async () => {
  const {requestedDocumentCharts, generationPrompt, MissingDocumentChart} = await import('./generatedChatDocument.js');
  const {parseStyledDocument} = await import('./styledDocuments.js');
  const chart = {kind:'chart',title:'Results',style:'bar',values:[{label:'A',value:60},{label:'B',value:25}]};
  const table = {kind:'table',headers:['Format','Count'],rows:[['A',60],['B',25]]};
  const ask = requestedDocumentCharts('Create a PDF. Include a table and a bar chart.');
  assert.ok(ask);
  const source = {title:'Results',blocks:[table,chart]};
  assert.throws(()=>parseStyledDocument(source));
  let filter = '';
  const file = await createGeneratedDocument('pdf',JSON.stringify(source),undefined,text=>{filter=text;},{charts:ask});
  assert.equal(file.format,'pdf');
  assert.match(filter,/A\n60\nB\n25/);
  const precise=JSON.stringify(source).replace('["A",60]', '["A",60.00]').replace('["B",25]', '["B",9007199254740993]');
  await createGeneratedDocument('pdf',precise,undefined,text=>{filter=text;},{charts:ask});
  assert.match(filter,/A\n60\.00\nB\n9007199254740993/);
  assert.match(generationPrompt('pdf',ask),/each row/i);
  const render=(blocks:unknown[])=>createGeneratedDocument('pdf',JSON.stringify({title:'R',blocks}),undefined,undefined,{charts:ask});
  await assert.rejects(render([chart]),MissingDocumentChart);
  for (const cell of [false,null,{},['nested']]) {
    await assert.rejects(render([{...table,rows:[['A',cell]]},chart]));
  }
  await assert.rejects(render([table,{...chart,style:'other'}]));
  await assert.rejects(render([{...table,rows:[['A']]},chart]));
  await assert.rejects(createGeneratedDocument('pdf','{"title":"Test","blocks":[[[}'));
});

test('one explicitly requested bar chart can use a single unambiguous count table, never contrary or ambiguous data', async () => {
  const {requestedDocumentCharts, MissingDocumentChart} = await import('./generatedChatDocument.js');
  const table = {kind:'table',headers:['Format','Count'],rows:[['Print','60'],['Digital','25'],['Audio','15']]};
  const pie = {kind:'chart',title:'Results',style:'pie',values:table.rows.map(([label,n])=>({label,value:Number(n)}))};
  const charts = requestedDocumentCharts('Make a PDF with a table and a bar chart.');
  let inspection = '';
  const render=(...blocks:unknown[])=>createGeneratedDocument('pdf',JSON.stringify({title:'Results',blocks}),
    undefined, text=>{inspection=text;}, {charts});
  assert.ok((await render(table)).sizeBytes);
  assert.match(inspection,/Count by Format/);
  assert.ok((await render(table,pie)).sizeBytes);
  assert.doesNotMatch(inspection,/\npie\n/);
  await assert.rejects(render(table,table),MissingDocumentChart);
  for (const headers of [['ID','Count'],['Format','Year'],['Format','Price']]) {
    await assert.rejects(render({...table,headers}),MissingDocumentChart);
  }
  for (const row of [['Total','100'],['Other','3%'],['Audio','1'],['Plus','-1']]) {
    await assert.rejects(render({...table,rows:[...table.rows,row]}),MissingDocumentChart);
  }
  for (const style of [undefined,'pie']) await assert.rejects(render(table,{...pie,style,
    values:[...pie.values.slice(0,2),{label:'Audio',value:30}]}),MissingDocumentChart);
  await assert.rejects(render(table,{...pie,values:pie.values.slice().reverse()}),MissingDocumentChart);
});

test('an explicit metric never defaults to Count or invalidates a supplied percentage series', async () => {
  const {requestedDocumentCharts,MissingDocumentChart} = await import('./generatedChatDocument.js');
  const table={kind:'table',headers:['Format','Count'],rows:[['Print','60'],['Digital','20']]};
  const percent={...table,headers:['Format','Count','Percentage'],rows:[['Print','60','75%'],['Digital','20','25%']]};
  const bar={kind:'chart',title:'Percentage',values:[{label:'Print',value:75},{label:'Digital',value:25}]};
  for (const prompt of ['Create a PDF with a table and a bar chart of percentage by format.',
    'Make a PDF about proportions. Include a table and a bar chart.',
    'Make a PDF with a table and bar chart showing the average cost.']) {
    const render=(...blocks:unknown[])=>createGeneratedDocument('pdf',JSON.stringify({title:'Results',blocks}),
      undefined,undefined,{charts:requestedDocumentCharts(prompt)});
    await assert.rejects(render(table),MissingDocumentChart);
    assert.ok((await render(percent,bar)).sizeBytes);
  }
});

const survey = 'Our Cedar211 survey recorded Print 60, Digital 25 and Audio 15. Please repeat the three counts in order.';
const wordRequest = 'Create a Word document about that survey with a table and a bar chart of the three counts. Use the title Cedar211 Survey.';
const pdfRequest = 'Now create a PDF of that same Cedar211 survey with a pie chart and a table. Keep all three categories and their original counts.';
const counts = {kind:'table',headers:['Category','Count'],rows:[['Print','60'],['Digital','25'],['Audio','15']]};
const results = {kind:'chart',title:'Survey results',style:'pie',values:counts.rows.map(([label,n])=>({label,value:Number(n)}))};
const userTurn = (content:string) => ({role:'user',content});
const history = [userTurn(survey),{role:'assistant',content:'60, 25, 15'},userTurn(wordRequest),{role:'assistant',content:'Created cedar211-survey.docx.'}];
const surveyWord = 'Create a Word document titled QA212 Reading Survey. Include a table and a bar chart of these results from 100 people: Print 60, Digital 25, Audio 15. Add one sentence explaining which format led.';
const surveyPdf = 'Now create a PDF titled QA212 Reading Survey with the same data, a pie chart and a table.';
for (const [format,prompt] of [['docx',surveyWord],['pdf',surveyPdf]] as const) {
  test(`Chat preserves the explicit title and original chart values in ${format}`, async () => {
    const {requestedDocumentCharts} = await import('./generatedChatDocument.js');
    const {extractDocument} = await import('./documentExtraction.js');
    assert.equal(generatedDocumentFormat(prompt),format);
    const charts = requestedDocumentCharts(prompt);
    const chart = {...results,style:format==='pdf'?'pie':'bar'};
    const model = JSON.stringify({title:'QA212 Reading Survey Results',blocks:[
      {kind:'heading',text:'QA212 Reading Survey Results'},counts,chart,{kind:'paragraph',text:'Print led.'}]});
    let checked = '';
    const file = await createGeneratedDocument(format,model,undefined,text=>{checked=text;},
      {requestText:prompt,charts,countContext:charts?.table?(format==="pdf"?[userTurn(surveyWord),userTurn(prompt)]:[userTurn(prompt)]):undefined});
    assert.equal(checked.split('\n')[0],'QA212 Reading Survey');
    assert.doesNotMatch(checked,/QA212 Reading Survey Results/);
    assert.equal(file.name,`qa212-reading-survey.${format}`);
    const bytes = Buffer.from(file.data,'base64');
    if (format==='pdf') assert.equal((await PDFDocument.load(bytes)).getTitle(),'QA212 Reading Survey');
    if (format==='docx'||process.platform==='darwin') {
      const text = await extractDocument(bytes,'.'+format,{bytes:GENERATED_PDF_BYTES,chars:24000,timeoutMs:20000,chat:true});
      const flat = text.replace(/\s+/gu,' ').trim().replace(/^--- PAGE 1 --- /u,'');
      assert.match(flat,/^QA212 Reading Survey Category Count Print 60 Digital 25 Audio 15/);
      assert.match(flat,/Survey results Print (?:· )?60 Digital (?:· )?25 Audio (?:· )?15/);
      assert.match(flat,/Print led\./);
    }
  });
}

for (const [requestText,modelTitle,name] of [
  ['Create a Word document titled Quarterly Review and include a summary.', 'Quarterly Review', 'quarterly-review.docx'],
  ['Create a Word document titled Quarterly Review for my boss.', 'Quarterly Review', 'quarterly-review.docx'],
  ['Create a Word document titled Draft. Include a summary and name the file final.docx.', 'final.docx', 'final.docx'],
] as const) {
  test(`Chat preserves the model filename for ambiguous or separate naming instructions: ${requestText}`, async () => {
    const model = JSON.stringify({title:modelTitle,blocks:[{kind:'heading',text:'Summary'},{kind:'paragraph',text:'Print led.'}]});
    const file = await createGeneratedDocument('docx',model,undefined,undefined,{requestText});
    assert.equal(file.name,name);
    const {extractDocument} = await import('./documentExtraction.js');
    const text = await extractDocument(Buffer.from(file.data,'base64'),'.docx',{bytes:GENERATED_PDF_BYTES,chars:24000,timeoutMs:20000,chat:true});
    assert.match(text,/Summary\s+Print led\./);
  });
}

test('Chat keeps explicit survey titles local to the current request and never infers a title from other text', async () => {
  const {requestedDocumentCharts} = await import('./generatedChatDocument.js');
  const model = JSON.stringify({title:'Survey Results',blocks:[counts,results]});
  const make = (format:'pdf'|'docx',requestText:string,prior:typeof history) => createGeneratedDocument(format,model,undefined,undefined,
    {requestText,charts:requestedDocumentCharts(requestText),countContext:[...prior,userTurn(requestText)]});
  assert.equal((await make('docx',wordRequest,[userTurn(survey)])).name,'cedar211-survey.docx');
  assert.equal((await make('pdf',pdfRequest,history)).name,'survey-results.pdf');
  assert.equal((await make('pdf','Create a PDF titled “Draft 1”. Include a chart titled Survey Results.',[])).name,'draft-1.pdf');
  for (const prompt of ['Create a PDF about a paper titled Old Study.', 'Create a PDF titled Research with illustrations.',
    'Create a PDF titled Draft. Include the title Final instead.', 'Create a PDF titled Draft. Include a filename of final.pdf.']) {
    assert.equal((await make('pdf',prompt,[])).name,'survey-results.pdf',prompt);
  }
});

async function surveyDocument(blocks:unknown[], context = history, prompt = pdfRequest, check?: (text:string)=>void) {
  const { requestedDocumentCharts } = await import('./generatedChatDocument.js');
  const format=generatedDocumentFormat(prompt);
  assert.ok(format);
  return createGeneratedDocument(format,JSON.stringify({title:'Cedar211 Survey',blocks}),undefined,check,
    {charts:requestedDocumentCharts(prompt),countContext:[...context,userTurn(prompt)]});
}

test('Chat creates a follow-up PDF with the original count table and pie when one representation is missing',async () => {
  for (const [index,blocks] of [[counts],[results],[counts,results]].entries()) {
    let checked='';
    const file=await surveyDocument(blocks,history,index===1?pdfRequest.replace('Now create','Create'):pdfRequest,text=>{checked=text;});
    assert.equal(file.format,'pdf');
    assert.match(checked,/Category\nCount\nPrint\n60\nDigital\n25\nAudio\n15/);
    assert.match(checked,/\bpie\b/);
    assert.equal(checked.match(/\bPrint\b/g)?.length,2);
    const pdf=await PDFDocument.load(Buffer.from(file.data,'base64'));
    assert.equal(pdf.getPageCount(),1);
    assert.match(pdf.getPages()[0].node.Resources()?.toString() ?? '',/\/Image-/);
  }
  const docx=await surveyDocument([counts],[userTurn(survey)],wordRequest);
  assert.equal(docx.name,'cedar211-survey.docx');
  await assert.rejects(surveyDocument([results],history,pdfRequest,()=>{throw Error('filter blocked');}),/filter blocked/);
  const distinct = {kind:'chart',title:'Counts',values:[{label:'Oak',value:4},{label:'Pine',value:8}]};
  let checked='';
  await surveyDocument([distinct],[userTurn('Hello.'),userTurn('Survey counts: Oak 4 and Pine 8.')],
    'Make a PDF of that survey with a table and pie chart of the two counts.',text=>{checked=text;});
  assert.match(checked,/Oak\n4\nPine\n8/);
  assert.match(checked,/\bpie\b/);
});

test('verified survey categories accept the real 9B grouping header and still verify the unit and each value', async () => {
  const { MissingDocumentChart } = await import('./generatedChatDocument.js');
  const table = {...counts, headers:['Channel','Count']};
  const chart = {kind:'chart', title:'Cedar211 Survey Results', values:results.values};
  const turns = [userTurn(survey)];
  let text = '';
  const word = await surveyDocument([table,chart],turns,wordRequest,output=>{ text=output; });
  assert.equal(word.format,'docx');
  assert.match(text,/Channel\nCount\nPrint\n60\nDigital\n25\nAudio\n15/);
  for (const label of ['Revenue in USD','Percentage','Count']) {
    const wrongGroup = {...table,headers:[label,'Count']};
    await assert.rejects(surveyDocument([wrongGroup],turns,wordRequest),MissingDocumentChart);
    await assert.rejects(surveyDocument([wrongGroup,chart],turns,wordRequest),MissingDocumentChart);
  }
  const media = await surveyDocument([{...table,headers:['Media Type','Count']}],turns,wordRequest);
  assert.equal(media.format,'docx');
  await assert.rejects(surveyDocument([{...table,headers:['Channel','Cost']},chart],turns,wordRequest),MissingDocumentChart);
  await assert.rejects(surveyDocument([{...table,rows:table.rows.slice().reverse()},chart],turns,wordRequest),MissingDocumentChart);
});

test('Chat never fills missing survey components from unsupported, changed or untrusted data',async () => {
  const { MissingDocumentChart } = await import('./generatedChatDocument.js');
  for (const context of [[],[{role:'assistant',content:survey}],[{role:'system',content:survey}],
    [userTurn(survey.replace('60','60%'))],[userTurn(survey.replace('Audio','Print'))],
    [userTurn(survey.replace('Cedar211','Another'))],[userTurn(survey.replace('25','28'))],
    [...history,userTurn('Change Print to 62.')],[userTurn(survey),userTurn(survey.replace('60','70'))]]) {
    for (const blocks of [[counts],[results],[counts,results]]) await assert.rejects(surveyDocument(blocks,context),MissingDocumentChart);
  }
  for (const prompt of [pdfRequest.replace('three','four'),pdfRequest.replace('original counts','percentages'),
    pdfRequest.replace('pie chart','line chart'), pdfRequest.replace('a pie chart','two pie charts')]) {
    await assert.rejects(surveyDocument([counts],history,prompt),MissingDocumentChart);
  }
  const wrong={...results,values:[{label:'Print',value:65},...results.values.slice(1)]};
  for (const blocks of [[{kind:'paragraph',text:'Here are the results.'}],[wrong],[counts,wrong],
    [counts,counts],[results,results],[{...results,title:'Percentages'}],
    [{...results,title:'Monthly costs in USD'}],[{...results,title:'Days'}],
    [{...results,values:results.values.slice().reverse()}],[{...results,values:results.values.slice(1)}],
    [{...counts,headers:['Category','Revenue']}],[{...counts,rows:counts.rows.slice(1)},results],
    [{...counts,rows:[['Print','65'],...counts.rows.slice(1)]},wrong]]) {
    await assert.rejects(surveyDocument(blocks),MissingDocumentChart);
  }
});

test('single-message survey counts and changed follow-ups are checked for both chart types', async () => {
  const { MissingDocumentChart } = await import('./generatedChatDocument.js');
  const items = 'Print 60, Digital 25 and Audio 15';
  for (const [format,chart] of [['PDF','pie'],['Word document','bar']] as const) {
    const ask = `Make a ${format} of this survey with a table and ${chart} chart. Keep these original counts: ${items}.`;
    const supplied = {kind:'chart',title:'Survey results',values:results.values};
    const wrong = {...supplied,values:[{label:'Print',value:61},...supplied.values.slice(1)]};
    const result = await surveyDocument([counts,supplied],[],ask);
    assert.equal(result.format,chart === 'pie' ? 'pdf' : 'docx');
    await assert.rejects(surveyDocument([counts,wrong],[],ask),MissingDocumentChart);
    await assert.rejects(surveyDocument([counts,supplied],[],ask.replace('Print 60','Print 61')),MissingDocumentChart);
    const edited = [userTurn(survey), userTurn('Update Print to 61.')];
    for (const pair of [[counts,wrong],[counts,supplied]]) {
      await assert.rejects(surveyDocument(pair,edited,chart === 'pie' ? pdfRequest : wordRequest),MissingDocumentChart);
    }
  }
});

test('reconstructing survey counts never rounds a model value or accepts a conflicting unit',async () => {
  const {requestedDocumentCharts,MissingDocumentChart}=await import('./generatedChatDocument.js');
  const options={charts:requestedDocumentCharts(pdfRequest),countContext:[...history,userTurn(pdfRequest)]};
  const chart=JSON.stringify({title:'Cedar211 Survey',blocks:[results]});
  await assert.rejects(createGeneratedDocument('pdf',chart.replace('60','60.0000000000000001'),undefined,undefined,options),MissingDocumentChart);
  await assert.rejects(surveyDocument([results],history,pdfRequest.replace('PDF of','PDF of prices for')),MissingDocumentChart);
  await assert.rejects(surveyDocument([counts],[userTurn(survey.replace(/\. Please.*/,'.'))]),MissingDocumentChart);
  await assert.rejects(surveyDocument([counts],history,pdfRequest.replace('table.', 'table. Convert these to percentages.')),MissingDocumentChart);
});

for (const [format, requestText] of [
  ['pdf', 'Could you create a PDF titled “Reading Survey”?'],
  ['docx', 'Can you please create a Word document titled "Reading Survey"?'],
  ['pdf', 'Would you prepare a PDF titled ‘Reading Survey’?'],
] as const) {
  test('Polite Chat requests keep the exact quoted title in ' + requestText, async () => {
    const model = JSON.stringify({title:'Reading Survey Results',blocks:[{kind:'paragraph',text:'Print led.'}]});
    const file = await createGeneratedDocument(format, model, undefined, undefined, {requestText});
    assert.equal(file.name, 'reading-survey.' + format);
    const bytes = Buffer.from(file.data,'base64');
    if (format === 'pdf') assert.equal((await PDFDocument.load(bytes)).getTitle(), 'Reading Survey');
    else {
      const {extractDocument} = await import('./documentExtraction.js');
      const body = await extractDocument(bytes,'.docx',{bytes:GENERATED_PDF_BYTES,chars:24000,timeoutMs:20000,chat:true});
      assert.match(body.trim(), /^Reading Survey\s+Print led\./);
    }
  });
}

test('214 Word inline survey preserves user counts when changing to PDF', async () => {
  const {MissingDocumentChart} = await import("./generatedChatDocument.js");
  const prior = [userTurn('Create a Word document titled Aster214 Reading Survey. Include a table and a bar chart of these results from 100 people: Print 60, Digital 25, Audio 15.'), {role:'assistant',content:'Created aster214-reading-survey.docx.'}];
  const query = 'Now create a PDF of that same Aster214 survey with a pie chart and a table. Keep all three categories and their original counts.';
  const result = await surveyDocument([counts,results],prior,query);
  assert.equal(result.format,'pdf');
  await assert.rejects(surveyDocument([counts,results],prior,query.replace('Aster214','Other214')),MissingDocumentChart);
  await assert.rejects(surveyDocument([counts,results],[...prior,userTurn('Change Digital to 55.')],query),MissingDocumentChart);
});

test('214 PDF inline people counts to Word preserve the total and reject mixed data', async () => {
  const {MissingDocumentChart} = await import("./generatedChatDocument.js");
  const original = 'Create a PDF titled Aster214 Reading Survey. Include a table and a pie chart of these results from 100 people: Print 60 people, Digital 25 people, Audio 15 people.';
  const query = 'Now create a Word document of that same Aster214 survey with a bar chart and a table. Keep all three categories and their original counts.';
  const chart = {...results,style:'bar'};
  const table = {...counts,headers:['Reading Format','Count']};
  const file = await surveyDocument([table,chart],[userTurn(original)],query);
  assert.equal(file.format,'docx');
  for (const bad of ['99 people:','100 people: Print 1,','100 people: 1,']) {
    await assert.rejects(surveyDocument([table,chart],[userTurn(original.replace('100 people:',bad))],query),MissingDocumentChart);
  }
  for (const value of ['25%', '25 minutes','25','25.5 people','n/a']) {
    await assert.rejects(surveyDocument([table,chart],[userTurn(original.replace('25 people',value))],query),MissingDocumentChart);
  }
});

test('a titled survey export with the same data requires the original user counts even when model blocks agree',async()=>{
  const {MissingDocumentChart}=await import('./generatedChatDocument.js');
  const wrongTable={...counts,rows:[['Print','65'],['Digital','20'],['Audio','15']]};
  const wrongChart={...results,values:wrongTable.rows.map(([label,n])=>({label,value:Number(n)}))};
  for(const context of [[userTurn(surveyWord)], [{role:'assistant',content:surveyWord}],
    [userTurn(surveyWord),userTurn('Change Digital to 20.')],[userTurn(surveyWord.replace('QA212','Other'))]]) {
    await assert.rejects(surveyDocument([wrongTable,wrongChart],context,surveyPdf),MissingDocumentChart);
  }
});
test('a same-data survey conversion accepts a user supplied table even with an accompanying explanation request',async()=>{
  const {MissingDocumentChart}=await import('./generatedChatDocument.js');
  assert.equal((await surveyDocument([results],[userTurn(surveyWord)],surveyPdf)).format,'pdf');
  assert.equal((await surveyDocument([counts],[userTurn(surveyWord)],surveyPdf)).format,'pdf');
  for(const bad of [surveyWord.replace('100 people','99 people'),surveyWord+' Actually use 65 for Print.',surveyWord.replace('25,','25%,')]){
    await assert.rejects(surveyDocument([counts,results],[userTurn(bad)],surveyPdf),MissingDocumentChart);
  }
});
test('the first titled survey document must also preserve supplied counts',async()=>{
  const {MissingDocumentChart}=await import('./generatedChatDocument.js');
  const wrongTable={...counts,rows:[['Print','65'],['Digital','20'],['Audio','15']]};
  const wrongChart={...results,style:'bar',values:wrongTable.rows.map(([label,n])=>({label,value:Number(n)}))};
  for(const context of [[],[userTurn('Hello')]]) {
    await assert.rejects(surveyDocument([wrongTable,wrongChart],context,surveyWord),MissingDocumentChart);
    await assert.rejects(surveyDocument([counts,results],context,surveyWord.replace('100 people','99 people')),MissingDocumentChart);
    assert.equal((await surveyDocument([counts,{...results,style:'bar'}],context,surveyWord)).format,'docx');
  }
});

for (const [description, prior] of [
  ['after a greeting', ['Hello',surveyWord]],
  ['when repeated', [surveyWord,surveyPdf]],
  ['when a repeated export follows a greeting', ['Hello',surveyWord,surveyPdf]],
] as const) {
  test('same-data survey export works '+description, async()=>{
    const { MissingDocumentChart }=await import('./generatedChatDocument.js');
    const turns=prior.map(userTurn);
    const result=await surveyDocument([results],turns,surveyPdf);
    assert.equal(result.format,'pdf');
    const {extractDocument}=await import('./documentExtraction.js');
    const text=await extractDocument(Buffer.from(result.data,'base64'),'.pdf',{bytes:GENERATED_PDF_BYTES,chars:24000,timeoutMs:20000,chat:true});
    assert.match(text.replace(/\s+/g,' '),/Print 60 Digital 25 Audio 15/);
    const changed={...counts,rows:[['Print','65'],['Digital','20'],['Audio','15']]};
    const fake={...results,values:changed.rows.map(([label,n])=>({label,value:Number(n)}))};
    await assert.rejects(surveyDocument([changed,fake],turns,surveyPdf),MissingDocumentChart);
  });
}
test('same-data survey export refuses more than one source, edits and a conflicting conversion', async()=>{
  const { MissingDocumentChart }=await import('./generatedChatDocument.js');
  for (const prior of [
    [surveyWord,surveyWord], [survey,surveyWord], [surveyWord,survey],
    ['Hello',surveyWord,'Change Print to 62.',surveyPdf],
    ['Hello',surveyWord,surveyPdf.replace('QA212','Another')],
    ['Hello',surveyWord.replace('100 people','99 people'),surveyPdf],
  ]) await assert.rejects(surveyDocument([counts,results],prior.map(userTurn),surveyPdf),MissingDocumentChart);
});

for (const [format, source, request, style] of [
  ['pdf', surveyWord, 'Now create a PDF with the same data, a pie chart and a table.', 'pie'],
  ['docx', surveyWord.replace('Word document','PDF').replace('bar chart','pie chart'),
    'Please make a Word document with the same data, a table and a bar chart.', 'bar'],
] as const) {
  test('untitled same-data ' + format + ' conversion checks the original user counts', async () => {
    const {MissingDocumentChart} = await import('./generatedChatDocument.js');
    const turns = [userTurn(source)];
    const changed = {...counts,rows:[['Print','65'],['Digital','20'],['Audio','15']]};
    const fake = {...results,style,values:changed.rows.map(([label,n])=>({label,value:Number(n)}))};
    for (const text of [request,request.replace(' with the','  with  the')]) {
      await assert.rejects(surveyDocument([changed,fake],turns,text),MissingDocumentChart);
    }
    const {extractDocument} = await import('./documentExtraction.js');
    for (const prior of [turns,[...turns,userTurn(request)]]) {
      const file = await surveyDocument([{...results,style}],prior,request);
      assert.equal(file.format,format);
      const body = await extractDocument(Buffer.from(file.data,'base64'),'.'+format,
        {bytes:GENERATED_PDF_BYTES,chars:24000,timeoutMs:20000,chat:true});
      assert.match(body.replace(/\s+/g,' '),/Print\s+60\s+Digital\s+25\s+Audio\s+15/);
    }
    for (const other of [source, 'Change Print to 65.', 'Use a new survey instead.']) {
      await assert.rejects(surveyDocument([counts,{...results,style}],[...turns,userTurn(other)],request),MissingDocumentChart);
    }
  });
}

test('same-data conversion keeps ordinary tables working and refuses changed survey instructions', async () => {
  const {MissingDocumentChart} = await import('./generatedChatDocument.js');
  const request = 'Could you make a PDF with the same data, a pie chart and a table?';
  assert.equal((await surveyDocument([counts,results],[userTurn('Print 60, Digital 25, Audio 15.')],request)).format,'pdf');
  assert.equal((await surveyDocument([results],[userTurn(surveyWord)],request)).format,'pdf');
  await assert.rejects(surveyDocument([counts,results],[userTurn(surveyWord)],request + ' Use percentages instead.'),MissingDocumentChart);
});

test('a new document with its own data ends the previous survey context', async () => {
  const plain = 'Now create a PDF with the same data, a pie chart and a table.';
  const stock = {...counts, rows:[['Pens','12'],['Clips','8'],['Folders','3']]};
  const chart = {...results,title:'Inventory',values:stock.rows.map(([label,n])=>({label,value:Number(n)}))};
  const inventory = 'Create a Word document titled Inventory. Include a table and a bar chart for these stock counts: Pens 12, Clips 8, Folders 3.';
  for (const prior of ['Explain how to prepare a survey. Include an example.',surveyWord]) {
    const file = await surveyDocument([stock,chart],[userTurn(prior),userTurn(inventory)],plain);
    assert.equal(file.format,'pdf');
  }
});

test('same table and pie chart follow-up never saves a table-only PDF', async () => {
  const { requestedDocumentCharts, MissingDocumentChart } = await import('./generatedChatDocument.js');
  const query = 'Now make a PDF with the same table and pie chart. Use the same title and the original counts.';
  const turns = [
    userTurn('For the Cedar reading survey, 60 people chose Print, 25 chose Digital and 15 chose Audio. Reply only with the total number of respondents.'),
    {role:'assistant',content:'95'},
    userTurn('Create a Word document about this survey with a table of the counts and a pie chart. Title it Cedar reading survey.'),
    {role:'assistant',content:'Created cedar-reading-survey.docx.'},
  ];
  for(const blocks of [[counts],[results],[counts,results]]) {
    const file=await surveyDocument(blocks,turns,query);
    assert.equal(file.format,'pdf');
    assert.equal(file.name,'cedar-reading-survey.pdf');
    const pdf = await PDFDocument.load(Buffer.from(file.data,'base64'));
    assert.ok(pdf.getPage(0).node.Resources()?.toString().includes('/Image'), 'the PDF must contain the graphic');
  }
  const wrong={...counts,rows:[['Print','25'],['Digital','60'],['Audio','15']]};
  const fiction={...results,values:wrong.rows.map(([label,n])=>({label,value:Number(n)}))};
  await assert.rejects(surveyDocument([wrong,fiction],turns.slice(1),query),MissingDocumentChart);
  await assert.rejects(surveyDocument([counts],[userTurn('For the Cedar reading survey, 60 people chose Print, 25 chose Print and 15 chose Audio.'),...turns.slice(1)],query),MissingDocumentChart);
  const second=[userTurn('Survey counts: Print 60, Digital 25, Audio 15.')];
  await surveyDocument([counts],[...turns,...second],'Make a PDF about this survey with a table and a pie chart of the counts.');
  await assert.rejects(surveyDocument([wrong,fiction],turns,query),MissingDocumentChart);
  await assert.rejects(surveyDocument([counts],[...turns,userTurn('Change Print to 30.')],query),MissingDocumentChart);
  await assert.rejects(surveyDocument([counts],turns.slice(1),query),MissingDocumentChart);
  await assert.rejects(surveyDocument([counts],turns,query+' Convert to percentages.'),MissingDocumentChart);
  assert.deepEqual(requestedDocumentCharts(query), {minimum:1,pie:1,bar:0,table:true});
  assert.equal((await surveyDocument([counts,results], turns, query)).format, 'pdf');
  assert.equal(requestedDocumentCharts('Write a PDF about the same table and pie chart.'), undefined);
  assert.equal(requestedDocumentCharts('Make a PDF with the same title and a paragraph.'), undefined);
  assert.equal(requestedDocumentCharts('Make a PDF without the same pie chart.')?.excludePie, true);
});


test('another named survey keeps its own zero and multi-digit values on export', async () => {
  const { MissingDocumentChart } = await import('./generatedChatDocument.js');
  const turns = [
    userTurn('For our Harbor survey, 0 people picked Cars, 186 picked Buses and 14 picked Trains.'),
    userTurn('Please create a DOCX for this survey with a table and a pie chart. Title it Harbor survey.'),
  ];
  const query = 'Export a PDF with the same table and pie chart. Keep the same title and the original counts.';
  const data = {...counts,rows:[['Cars','0'],['Buses','186'],['Trains','14']]};
  const doc = await surveyDocument([data],turns,query);
  assert.equal(doc.name,'harbor-survey.pdf');
  await assert.rejects(surveyDocument([counts],turns,query),MissingDocumentChart);
  await assert.rejects(surveyDocument([data],turns,query.replace('pie','bar')),MissingDocumentChart);
});
