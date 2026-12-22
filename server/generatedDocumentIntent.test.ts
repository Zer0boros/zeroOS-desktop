import assert from 'node:assert/strict';
import test from 'node:test';
import { generatedDocumentFormat, zer0BuildIntent } from '../shared/contracts/generatedDocument.js';
import * as documentContract from '../shared/contracts/generatedDocument.js';
import { partitionFixture } from './contentPartition.fixture.js';
import { resolveContentPartition } from './contentPartition.js';
import { createConversationOwner } from './conversations.js';
import { personalChatRequestView, readPersonalChatRequest, runPersonalChatRequest } from './chatRequests.js';

for (const text of [
  'Build a PDF viewer',
  'Write a function that parses PDF files',
  'Create an index.html with a button that exports to Excel',
  'Make a dashboard that exports Excel',
  'Make a PowerPoint component for an app',
  'Build an Excel parser',
  'Make a PDF editing tool',
  'Create a Word document viewer',
  'Write a page that exports to Excel',
  'Build a PDF merger',
  'Make a PDF renderer',
  'Create a PDF export feature',
  'Create a PDF.js wrapper',
  'Make an Excel-like grid',
  'Write code to read xlsx files',
  'Write a Python CLI to convert Word documents to PDF',
]) test(`document intent leaves software alone: ${text}`, () => {
  assert.equal(generatedDocumentFormat(text), undefined);
});

for (const text of [
  'Write a 100-word summary',
  'Write a 100 word summary',
  'Write a one word summary',
  'Write a word about the garden.',
  'Write a summary of the PDF report',
  'Write a quick tutorial on PDF documents',
]) test(`document intent leaves an ordinary writing request alone: ${text}`, () => {
  assert.equal(generatedDocumentFormat(text), undefined);
});

test('document intent is about the deliverable and can describe software inside it', () => {
  assert.equal(generatedDocumentFormat('Please make a polished analytics report as a PDF with charts.'), 'pdf');
  assert.equal(generatedDocumentFormat('Write a Word document about the PDF parser.'), 'docx');
  assert.equal(generatedDocumentFormat('Prepare an Excel workbook for a dashboard export.'), 'xlsx');
  assert.equal(generatedDocumentFormat('Can you make a PowerPoint deck explaining the app?'), 'pptx');
  assert.equal(generatedDocumentFormat('Create a one-page PDF.'), 'pdf');
  assert.equal(generatedDocumentFormat('Create a 2-page PDF report.'), 'pdf');
  assert.equal(generatedDocumentFormat('Create a meeting agenda for tomorrow as PDF.'), 'pdf');
  assert.equal(generatedDocumentFormat('Make a PDF about the app.'), 'pdf');
  assert.equal(generatedDocumentFormat('Create a PDF summary covering this material.'), 'pdf');
  assert.equal(generatedDocumentFormat('Generate a spreadsheet as xlsx for next week.'), 'xlsx');
  assert.equal(generatedDocumentFormat('Prepare a PowerPoint with three slides.'), 'pptx');
  assert.equal(generatedDocumentFormat('Draft a quarterly report as Word.'), 'docx');
  assert.equal(generatedDocumentFormat('Draft a quarterly report as word'), 'docx');
  assert.equal(generatedDocumentFormat('Create a PDF report on the building project.'), 'pdf');
  assert.equal(generatedDocumentFormat('Write a summary of the meeting as PDF.'), 'pdf');
  assert.equal(generatedDocumentFormat('Write a meeting agenda as described in the PDF.'), undefined);
  assert.equal(generatedDocumentFormat('Build a one-page PDF viewer.'), undefined);
});

test('a Personal file request saves only a Mac handoff line and skips the model', async t => {
  const fixture = await partitionFixture(t);
  const scope = await resolveContentPartition(fixture.ticket, fixture.binding);
  const owner = createConversationOwner(scope);
  const message = { id: 'question', role: 'user', content: 'Make me a PDF report with charts.', createdAt: 1 };
  await owner.saveWorkspace('user', [{ id: 'doc', title: 'Document', createdAt: 1, updatedAt: 1,
    experience: 'zeroos', messages: [message] }], 'doc', 0);
  const origin = { id: 'personal-document', access: 'user', conversationId: 'doc', userMessageId: message.id,
    capability: 'chat', mode: 'chat' } as const;
  let modelCalls = 0;
  const result = await runPersonalChatRequest(scope, origin, () => true, async () => {
    modelCalls++;
    return { ok: true, text: 'Created sample.pdf' };
  });
  assert.equal(modelCalls, 0);
  assert.equal(result.status, 'completed');
  assert.equal(result.assistant?.content, 'Open zeroOS on your Mac to create this document.');
  assert.equal(Object.hasOwn(result.assistant!, 'generatedDocument'), false);
  assert.deepEqual((await owner.loadWorkspace('user')).workspace.conversations[0].messages.at(-1), result.assistant);
  assert.deepEqual(personalChatRequestView(await readPersonalChatRequest(scope, origin.id)).assistant, result.assistant);
});

test('normal Chat accepts follow-up exports and polite file requests', () => {
  for (const [input,expected] of [
    ['Create me a PDF about what I asked you before.', 'pdf'],
    ['Could you please create a PDF of the above, with a pie chart?', 'pdf'],
    ['Please turn that into a PDF with a pie chart.', 'pdf'],
    ['Turn your last answer into a Word document.', 'docx'],
    ['Can you put this in a PowerPoint presentation?', 'pptx'],
    ['Export this as a PDF.', 'pdf'],
    ['Save the previous answer as an Excel spreadsheet.', 'xlsx'],
    ['Generate that PDF again with a pie chart.', 'pdf'],
    ['Create a report in PDF format.', 'pdf'],
    ['Make me a PDF: include the last chart.', 'pdf'],
    ['Make me a PDF with charts and images.', 'pdf'],
    ['Can you make it a downloadable PDF?', 'pdf'],
    ['Please convert this table to XLSX.', 'xlsx'],
    ['Could you give me that as a Word document?', 'docx'],
    ['Make a PDF on image recognition.', 'pdf'],
    ['Please make a PDF including two charts', 'pdf'],
    ['Create a PDF summarizing what we just talked about', 'pdf'],
    ['Create a PDF comparing our results', 'pdf'],
    ['Make a PDF, include two charts', 'pdf'],
    ['Turn that into a PDF, please', 'pdf'],
    ['Create a PDF titled Design Work', 'pdf'],
    ['Make the same PDF but add charts.', 'pdf'],
    ['Give me a PDF of this conversation.', 'pdf'],
    ['Can you summarize that in a PDF?', 'pdf'],
    ['Can you make it a PDF please?', 'pdf'],
    ['Make a PDF without charts.', 'pdf'],
    ['Create a PDF. Do not include a pie chart.', 'pdf'],
    ['Create a report in PDF format with charts.', 'pdf'],
  ] as const) assert.equal(generatedDocumentFormat(input),expected,input);
});

test('format follow-ups do not create files from reading, software or capability requests', () => {
  for (const input of [
    'Can you read this PDF?', 'What is a PDF?', 'Save this as a PDF viewer.',
    'Export this as a PDF parser using Swift.', 'Write a guide on working in PDF editors.',
    'Please do not make a PDF.', 'Could you please build an Excel parser?',
    'Turn this into a PDF editing app.', 'Make a PDF viewer with charts.',
    'Turn that into a one word answer.', 'How do I turn this into a PDF?',
    'Explain your last answer in Word.', 'Make a PDF.js component.',
    'Create an app in PDF format.', 'Create the report in PDF.js.',
    'Write a guide about saving this as a PDF viewer.', 'Convert this Python script into a PDF reader.',
  ]) assert.equal(generatedDocumentFormat(input),undefined,input);
});

test('211 survey follow-up keeps the requested file format after Now', () => {
  for (const [input, expected] of [
    ['Our Cedar211 survey recorded Print 60, Digital 25 and Audio 15. Please repeat the three counts in order.', undefined],
    ['Create a Word document about that survey with a table and a bar chart of the three counts. Use the title Cedar211 Survey.', 'docx'],
    ['Now create a PDF of that same Cedar211 survey with a pie chart and a table. Keep all three categories and their original counts.', 'pdf'],
    ['Now, please turn that into a PDF.', 'pdf'],
    ['Now could you please create a Word document?', 'docx'],
    ['Please now export that as an Excel workbook.', 'xlsx'],
    ['Now, give me a PowerPoint deck.', 'pptx'],
  ] as const) {
    assert.equal(generatedDocumentFormat(input), expected, input);
    assert.equal(zer0BuildIntent(input), false, input);
  }
});

test('a file named only as an exclusion never becomes the export target', () => {
  for (const request of [
    'Now create a report, not a PDF.', 'Now prepare a summary, no PDF.',
    'Now create a report, not a downloadable PDF.', 'Now prepare a summary, no downloadable Excel file.',
    'Create a summary but not as a PDF.', 'Write a report, not in Excel format.',
    'Now create a summary instead of a Word document.', 'Now make a report without a PDF.',
  ]) assert.equal(generatedDocumentFormat(request), undefined, request);
  assert.equal(generatedDocumentFormat('Now create a PDF without charts.'),'pdf');
  assert.equal(generatedDocumentFormat('Create a Word document, not a PDF.'),'docx');
  assert.equal(generatedDocumentFormat('Now create a PDF, not a Word file.'),'pdf');
  assert.equal(generatedDocumentFormat('Write a report without graphs as a PDF.'),'pdf');
});

test('211 follow-up does not route explanations, selections, negation, images or software into document creation', () => {
  for (const input of [
    'Now explain how to create a PDF.', 'Now please do not create a PDF.', 'Now, can you read this PDF?',
    'Now select the PDF.', 'Now choose Word or PDF.', 'Now create an image of a PDF.',
    'Now create a PDF viewer.', 'Now build a PDF merger.', 'Now create a button that exports to Excel.',
  ]) assert.equal(generatedDocumentFormat(input), undefined, input);
  assert.equal(zer0BuildIntent('Now build a PDF merger.'), false);
  assert.equal(zer0BuildIntent('Build a PDF merger.'), true);
});

test('natural document-to-PDF wording is recognised only as a conversion that needs a prior document', () => {
  const conversion = (documentContract as Record<string, unknown>).plainConversionFormat as ((text: string) => string | undefined) | undefined;
  assert.equal(typeof conversion, 'function', 'plainConversionFormat is exported');
  for (const input of ['Turn the document into a PDF.', 'Convert this document to PDF',
    'Convert the previous Word document to PDF. Keep the title, table, pie chart and all counts and units.',
    'Export the previous Word document to PDF.', 'Please export this Word file to PDF.', 'Export my last Word file to PDF.',
    'Convert the previous Word document to PDF.', 'Convert this document to a PDF.',
    'Turn this document into a PDF, please.', 'Can you convert this document to a PDF?', 'Please convert the file to a PDF.',
    'Now save this document as a PDF.', 'Hey zeroOS, turn the document into a PDF.', 'Please, convert this document to a PDF.',
    'Please!! convert this document to a PDF.', 'Okay... turn the document into a PDF.']) {
    assert.equal(conversion?.(input), 'pdf', input);
    // On its own the wording names no content, so the context-free router still starts no file.
    assert.equal(generatedDocumentFormat(input), undefined, input);
    assert.equal(zer0BuildIntent(input), false, input);
  }
  // The existing plain conversions keep their target through the same predicate.
  for (const [input, expected] of [['Turn that into a PDF, please.', 'pdf'], ['Hey zeroOS, turn that into a PDF.', 'pdf'],
    ['Convert it to Word.', 'docx'], ['Make that a PDF.', 'pdf']] as const) assert.equal(conversion?.(input), expected, input);
  for (const input of ['Convert the previous Word document to PDF. Send it to Ana.',
    'Convert the previous Word document to PDF. Keep the title and delete the original.',
    'Do not convert the previous Word document to PDF.', 'Convert the previous Word document to PDF viewer.',
    'How do I convert this document to a PDF?', 'Can I turn the document into a PDF later?',
    'Should I convert this document to PDF?', 'Is this document a PDF?', 'Why would I convert the document to a PDF?',
    'Turn the document into a PDF viewer.', 'Convert this Python script into a PDF reader.', 'Pleaseturn that into a PDF.',
    'Turn the document into a PDF and email it to Ana.', 'Describe how blue and yellow paint mix.']) {
    assert.equal(conversion?.(input), undefined, input);
  }
});

test('explicit chart PDF conversions that name the document are recognised only as conversions that need a prior document', () => {
  const conversion = (documentContract as Record<string, unknown>).plainConversionFormat as ((text: string) => string | undefined) | undefined;
  assert.equal(typeof conversion, 'function', 'plainConversionFormat is exported');
  for (const input of ['Turn the document into a PDF with a bar chart.', 'Convert this document to a PDF with a pie chart.',
    'Turn the document into a PDF with a table and a bar chart instead.',
    // Same shape with the accepted lead-ins and the document/file nouns.
    'Please convert the document to a PDF with a bar chart.', 'Can you turn the document into a PDF with a pie chart?',
    'Turn this file into a PDF with a pie chart.']) {
    assert.equal(conversion?.(input), 'pdf', input);
    // On its own the wording still starts no file; routing needs the preceding generated Word file.
    assert.equal(generatedDocumentFormat(input), undefined, input);
    assert.equal(zer0BuildIntent(input), false, input);
  }
  // Pronoun subjects already route through generatedDocumentFormat and keep their plain-conversion result.
  assert.equal(generatedDocumentFormat('Turn that into a PDF with a table and a bar chart instead.'), 'pdf');
  assert.equal(conversion?.('Turn that into a PDF with a table and a bar chart instead.'), undefined);
  // Quoted, negated, question, no-file, extra-action, other chart and other-format wordings stay unrecognised.
  for (const input of ['"Turn the document into a PDF with a bar chart."', "'Convert this document to a PDF with a pie chart.'",
    'Say "turn the document into a PDF with a bar chart"', "Don't turn the document into a PDF with a bar chart.",
    'Do not convert this document to a PDF with a pie chart.', 'Please don\'t turn the document into a PDF with a bar chart.',
    'Never turn the document into a PDF with a bar chart.', 'How do I turn the document into a PDF with a bar chart?',
    'Can I convert this document to a PDF with a pie chart?', 'Turn the document into a PDF without a file.',
    'Turn the document into a PDF with a bar chart but do not save a file.',
    'Turn the document into a PDF with a bar chart and email it to Ana.', 'Turn the document into a PDF viewer with a bar chart.',
    'Turn the document into a PDF with no chart.', 'Turn the document into a PDF with a line chart.',
    'Turn the document into a PDF with a table.', 'Turn the document into a Word document with a bar chart.',
    'Turn the document into docx with a pie chart.']) {
    assert.equal(conversion?.(input), undefined, input);
  }
  // Other formats keep their bare wording only.
  assert.equal(conversion?.('Turn the document into Word.'), 'docx');
  assert.equal(conversion?.('Convert it to Word.'), 'docx');
});

test('a Word source must not trigger a new Word export on ambiguous PDF requests', () => {
  for (const input of ['Export the previous Word document to PDF. Send it elsewhere.',
    'Export the previous Word document to PDF viewer.', 'Export this Word file as PDF and delete it.']) {
    assert.equal(generatedDocumentFormat(input), undefined, input);
    assert.equal(documentContract.plainConversionFormat(input), undefined, input);
  }
});
