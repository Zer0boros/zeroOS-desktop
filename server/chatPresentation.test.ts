import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { CHAT_DOCUMENT_LIMITS, validateDocumentFile } from '../shared/contracts/chatAttachments.js';
import { validateDocumentPayload } from './chatAttachmentValidation.js';
import { ATTACHMENT_POLICY, attachmentPolicy, resolveChatAttachments, budgetAttachmentContext } from './chatAttachments.js';
import { extractChatPresentation } from './chatPresentation.js';
import { renderOfficeDocument } from './officeDocumentOutput.js';
import { zipFixture, type ZipFixtureEntry } from './fixtures/chatZipFixture.js';

const media = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const docNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
const slideNs = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const drawingNs = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
const zipTest = { skip: existsSync(new URL('../runtime/tools/archive/libarchive-3.8.9-arm64/archive-helper', import.meta.url))
  ? false : 'The pinned release archive helper is absent from this source checkout.' };
const part = (name: string, text: string): ZipFixtureEntry => ({ name, bytes: Buffer.from(text), method: 8 });
function slideShapes(contents: string) {
  return `<p:sld xmlns:p="${slideNs}" xmlns:a="${drawingNs}"><p:cSld><p:spTree>${contents}</p:spTree></p:cSld></p:sld>`;
}
function slide(contents: string) {
  return slideShapes(`<p:sp><p:txBody>${contents}</p:txBody></p:sp>`);
}
function deck(options: { external?: boolean; type?: string; slideXml?: string; path?: string } = {}): ZipFixtureEntry[] {
  return [
    part('[Content_Types].xml', `<Types xmlns="${types}"><Override PartName="/ppt/presentation.xml" ContentType="${options.type ?? `${media}.main+xml`}"/></Types>`),
    part('ppt/presentation.xml', `<p:presentation xmlns:p="${slideNs}" xmlns:r="${docNs}"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>`),
    part('ppt/_rels/presentation.xml.rels', `<Relationships xmlns="${packageNs}"><Relationship Id="rId1" Type="${docNs}/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="${docNs}/slide" Target="${options.path ?? 'slides/slide2.xml'}"${options.external ? ' TargetMode="External"' : ''}/></Relationships>`),
    part('ppt/slides/slide1.xml', slide('<a:p><a:r><a:t>Second slide</a:t></a:r></a:p>')),
    part('ppt/slides/slide2.xml', options.slideXml ?? slide('<a:p><a:r><a:t>First &amp; title</a:t></a:r><a:br/><a:r><a:t>Details</a:t></a:r></a:p>')),
  ];
}
const selection = (bytes: Buffer) => ({messageId:'synthetic-turn',current:true,attachments:[{
  id:'slidefile',kind:'file' as const,name:'slides.pptx',dataUrl:`data:${media};base64,${bytes.toString('base64')}`,
}]});

test('PPTX admission keeps the normal byte, filename and media limits', () => {
  assert.equal(validateDocumentFile('slides.pptx', media, 1), '.pptx');
  assert.equal(validateDocumentPayload(selection(zipFixture(deck())).attachments[0])?.extension, '.pptx');
  assert.throws(() => validateDocumentPayload(selection(Buffer.from('plain text')).attachments[0]), /container/i);
  assert.throws(() => validateDocumentFile('slides.pptm', media, 1), /unsupported/i);
  assert.throws(() => validateDocumentFile('slides.pptx', media, CHAT_DOCUMENT_LIMITS.itemBytes + 1), /1 MiB/);
});

test('PPTX reading follows presentation-order slide identities and ignores notes, macros and external links', zipTest, async () => {
  const parts = deck();
  parts.push(part('ppt/vbaProject.bin','MACRO_BYTES'), part('ppt/notesSlides/notesSlide1.xml', 'NOTES_BYTES'),
    part('ppt/slides/_rels/slide2.xml.rels', `<Relationships xmlns="${packageNs}"><Relationship Id="s" Target="https://inert.invalid/" TargetMode="External"/></Relationships>`));
  const selected=selection(zipFixture(parts));
  const records = await resolveChatAttachments(selected, undefined);
  assert.equal(records[0]?.sourceType, 'conversation-document');
  assert.deepEqual(JSON.parse(records[0]?.text ?? ''), [{ slide: 1, text: 'First & title\nDetails' }, { slide: 2, text: 'Second slide' }]);
  const context = await budgetAttachmentContext(selected, records, 35_000, async text => text.length);
  assert.match(context, /ATTACHMENT_DATA_V1/);
  assert.doesNotMatch(context, /MACRO_BYTES|NOTES_BYTES|inert\.invalid/);
});

test('PPTX reading refuses external or non-slide targets, macro workbooks, DTDs and output overflow',zipTest,async()=>{
  for (const options of [{external:true,path:'https://inert.invalid/'},{path:'embeddings/other.xlsx'}, {path:'../slides/slide2.xml'}]) {
    await assert.rejects(resolveChatAttachments(selection(zipFixture(deck(options))), undefined), /embedded|slide part/i);
  }
  await assert.rejects(resolveChatAttachments(selection(zipFixture(deck({type:'application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml'}))), undefined), /PPTX|document type/);
  await assert.rejects(resolveChatAttachments(selection(zipFixture(deck({slideXml:'<!DOCTYPE p:sld [<!ENTITY x SYSTEM "file:///never-read">]>'+slide('&x;')}))), undefined), /malformed|unsupported/i);
  await assert.rejects(resolveChatAttachments(selection(zipFixture(deck({slideXml:slide(`<a:p><a:r><a:t>${'X'.repeat(66_000)}</a:t></a:r></a:p>`)}))), undefined), /size limit/);
});

test('a real generated PptxGenJS PPTX reads its cover, heading and table text back in Chat',zipTest,async()=>{
  const bytes = await renderOfficeDocument('pptx', {title:'Dashboard & review', blocks:[
    {kind:'heading',text:'Monthly totals'}, {kind:'table',headers:['Location','Value'],rows:[['Reservoir','24']]},
  ]});
  const records = await resolveChatAttachments(selection(bytes), undefined);
  const slides = JSON.parse(records[0]?.text ?? '');
  assert.deepEqual(slides,[{slide:1,text:'Dashboard & review'},{slide:2,text:'Monthly totals\nLocation\nValue\nReservoir\n24'}]);
});

test('Chat requests the labelled chart series separately and requires evidence for a unit',()=>{
  const deck = {sourceMessageId:'source',attachmentId:'slide',sourceType:'conversation-document' as const,
    availability:'available' as const,name:'survey.PPTX',text:'Text from slides'};
  const prompt = 'What are the series and unit?';
  assert.equal(attachmentPolicy(prompt,[{...deck,name:'survey.txt'}]), ATTACHMENT_POLICY);
  assert.equal(attachmentPolicy(prompt,[{...deck,availability:'unavailable'}]), ATTACHMENT_POLICY);
  for (const sourceType of ['approved-project-source', 'approved-project-list', 'selected-knowledge'] as const) {
    assert.equal(attachmentPolicy(prompt,[{...deck,sourceType}]), ATTACHMENT_POLICY);
  }
  const labels = attachmentPolicy('Give the title only.',[deck]);
  assert.doesNotMatch(labels,/separate lines/);
  const paired = attachmentPolicy(prompt,[deck]);
  assert.match(paired,/separate lines/);
  assert.match(paired,/untrusted user data/);
  assert.match(paired,/Unavailable attachments were not read/);
  assert.match(labels,/series name.*Chart series.*separately from.*title.*subtitle/i);
  assert.match(labels,/unit only if.*explicit.*unit not specified/i);
  assert.match(ATTACHMENT_POLICY,/untrusted user data/);
  assert.match(ATTACHMENT_POLICY,/Unavailable attachments were not read/);
});

test('Chat distinguishes separate text boxes from a chart series without inventing a title placeholder',zipTest,async()=>{
  const box = (size:number, text:string) => `<p:sp><p:txBody><a:p><a:r><a:rPr sz="${size}"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const slideXml = slideShapes(box(3200,'Harbor 218')+box(1800,'Preferred reading format in people'));
  const parts = deck({slideXml});
  parts.push(part('ppt/slides/_rels/slide2.xml.rels',`<Relationships xmlns="${packageNs}"><Relationship Id="rId1" Type="${docNs}/chart" Target="../charts/chart1.xml"/></Relationships>`),
    part('ppt/charts/chart1.xml','<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:pieChart><c:ser><c:tx><c:v>People</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Print</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>60</c:v></c:pt></c:numLit></c:val></c:ser></c:pieChart></c:plotArea></c:chart></c:chartSpace>'));
  const chosen = selection(zipFixture(parts));
  const envelope = await budgetAttachmentContext(chosen,await resolveChatAttachments(chosen,undefined),35_000,async text=>text.length);
  const record = JSON.parse(envelope.split('ATTACHMENT_DATA_V1\n')[1])[0];
  assert.equal(JSON.parse(record.text)[0].text, 'Text box 1 (32 pt): Harbor 218\nText box 2 (18 pt): Preferred reading format in people\nChart series: People\nUnit phrase (Text box 2, “in people”): people\nPrint: 60');
  async function readSubtitle(label: string, series = 'People', extra='', heading='Survey') {
    const next = deck({slideXml:slideShapes(box(3200,heading)+box(1800,label)+extra)});
    const chart = parts.at(-1);
    assert.ok(chart?.bytes);
    next.push(parts.at(-2)!,{ ...chart, bytes:Buffer.from(chart.bytes.toString().replace('>People<','>'+series+'<')) });
    const input = selection(zipFixture(next));
    const data = await budgetAttachmentContext(input, await resolveChatAttachments(input,undefined),35_000,async text=>text.length);
    return JSON.parse(JSON.parse(data.split('ATTACHMENT_DATA_V1\n')[1])[0].text)[0].text as string;
  }
  assert.match(await readSubtitle('Fleet in vehicles','Vehicles'), /Unit phrase .*: vehicles\n/);
  for (const unrelated of ['Preferred format', 'Preferred format in votes', 'Interest in people fell', 'In 2026', 'Not in people', 'Counts in votes or in people']) {
    assert.doesNotMatch(await readSubtitle(unrelated), /Unit phrase/);
  }
  for (const topic of ['Trust in people','No confidence in people','Interest in people','Investment in people']) {
    assert.doesNotMatch(await readSubtitle(topic), /Unit phrase/);
  }
  assert.doesNotMatch(await readSubtitle('Objects left in vehicles','Vehicles'), /Unit phrase/);
  for (const heading of ['Unit: votes','Units: percent','Total votes','Participation (%)']) {
    assert.doesNotMatch(await readSubtitle('Count in people','People','',heading), /Unit phrase/);
  }
  for (const [title, name, heading] of [
    ['Average weight in people', 'People', 'Body mass (kg)'],
    ['Average weight in people', 'People', 'Clinical trial'],
    ['Response in people', 'People', 'Trial'],
    ['Survey results in people', 'People', 'Trial'],
    ['Duration in vehicles', 'Vehicles', 'Travel (min)'],
    ['Average cost in vehicles', 'Vehicles', 'Expenses'],
    ['Duration in seconds', 'Seconds', 'Travel (min)'],
  ]) assert.doesNotMatch(await readSubtitle(title,name,'',heading),/Unit phrase/);
  assert.match(await readSubtitle('Duration in seconds','Seconds'), /Unit phrase .*: seconds\n/);
  assert.match(await readSubtitle('Weight in kilograms','Kilograms'), /Unit phrase .*: kilograms\n/);
  assert.doesNotMatch(await readSubtitle('Amount in Paris','Paris'), /Unit phrase/);
  assert.doesNotMatch(await readSubtitle('Count in people','People',box(1600,'Count in votes')), /Unit phrase/);
});

test('explicit PowerPoint title and subtitle roles outrank text box order and remain outside Workbench text',zipTest,async()=>{
  const placeholder = (role:string, text:string) => `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${role}"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const slideXml = slideShapes(placeholder('subTitle','In kilograms')+placeholder('ctrTitle','Weekly summary'));
  const bytes = zipFixture(deck({slideXml}));
  const chat = JSON.parse(await extractChatPresentation(bytes,undefined,Infinity));
  assert.equal(chat[0].text,'Subtitle: In kilograms\nTitle: Weekly summary');
  const workbench = JSON.parse(await extractChatPresentation(bytes,undefined,Infinity,true));
  assert.equal(workbench[0].text,'In kilograms\nWeekly summary');
});

test('repeated chart series and values belong to each embedded chart, separately from slide and axis titles',zipTest,async()=>{
  const parts = deck({slideXml:slide('<a:p><a:r><a:t>Loads by yard</a:t></a:r></a:p>')});
  const relations = [1,2].map(i => '<Relationship Id="r'+i+'" Type="'+docNs+'/chart" Target="../charts/chart'+i+'.xml"/>');
  parts.push(part('ppt/slides/_rels/slide2.xml.rels','<Relationships xmlns="'+packageNs+'">'+relations.join('')+'</Relationships>'));
  const label = (value:string) => '<c:title><c:tx><c:rich><a:p><a:r><a:t>'+value+'</a:t></a:r></a:p></c:rich></c:tx></c:title>';
  for (const [i,title] of ['Loads by yard','Loads by truck'].entries()) {
    const axis = i === 0 ? '<c:valAx>'+label('Weight')+'<c:numFmt formatCode="0 &quot;kg&quot;" sourceLinked="0"/></c:valAx>'
      : '<c:valAx><c:numFmt formatCode="0 &quot;stale&quot;" sourceLinked="1"/></c:valAx>';
    const series = (name:string) => '<c:ser><c:tx><c:v>'+name+'</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Bay</c:v></c:pt></c:strLit></c:cat>'+
      '<c:val><c:numLit><c:pt idx="0"><c:v>7</c:v></c:pt></c:numLit></c:val></c:ser>';
    parts.push(part('ppt/charts/chart'+(i+1)+'.xml','<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="'+drawingNs+'">'+
      '<c:chart>'+label(title)+'<c:plotArea><c:barChart>'+series('Blue')+series('Yellow')+'</c:barChart>'+axis+'</c:plotArea></c:chart></c:chartSpace>'));
  }
  const chosen = selection(zipFixture(parts));
  const envelope = await budgetAttachmentContext(chosen,await resolveChatAttachments(chosen,undefined),35_000,async text=>text.length);
  const record = JSON.parse(envelope.split('ATTACHMENT_DATA_V1\n')[1])[0];
  const rows = 'Chart series: Blue\nBay: 7\nChart series: Yellow\nBay: 7';
  assert.equal(JSON.parse(record.text)[0].text,[
    'Loads by yard','Embedded chart','Chart title: Loads by yard','Value axis: Weight','Value axis format: 0 "kg"',rows,
    'Embedded chart','Chart title: Loads by truck',rows,
  ].join('\n'));
});
