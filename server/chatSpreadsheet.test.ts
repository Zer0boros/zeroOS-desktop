import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { CHAT_DOCUMENT_LIMITS, validateDocumentFile } from '../shared/contracts/chatAttachments.js';
import { validateDocumentPayload } from './chatAttachmentValidation.js';
import { resolveChatAttachments, budgetAttachmentContext } from './chatAttachments.js';
import { zipFixture, type ZipFixtureEntry } from './fixtures/chatZipFixture.js';

const media = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const bookNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const docRelations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelations = 'http://schemas.openxmlformats.org/package/2006/relationships';
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
const librarySetup = existsSync(new URL('../runtime/tools/archive/libarchive-3.8.9-arm64/archive-helper', import.meta.url));
const zipTest = { skip: librarySetup ? false : 'The pinned release archive helper is absent from this source checkout.' };
const part=(name:string, xml:string):ZipFixtureEntry=>({ name, bytes:Buffer.from(xml), method:8 });
const parts=(cells:string, options:{target?:string; mode?:string; contentType?:string; sheets?:string}={}):ZipFixtureEntry[]=>[
  part('[Content_Types].xml', `<Types xmlns="${types}"><Override PartName="/xl/workbook.xml" ContentType="${options.contentType ?? `${media}.main+xml`}"/></Types>`),
  part('xl/workbook.xml', `<workbook xmlns="${bookNamespace}" xmlns:r="${docRelations}"><sheets>${options.sheets ?? '<sheet name="Sales" sheetId="1" r:id="rId1"/>'}</sheets></workbook>`),
  part('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${packageRelations}"><Relationship Id="rId1" Type="${docRelations}/worksheet" Target="${options.target ?? 'worksheets/sheet1.xml'}"${options.mode ? ` TargetMode="${options.mode}"` : ''}/></Relationships>`),
  part('xl/worksheets/sheet1.xml', `<worksheet xmlns="${bookNamespace}"><sheetData><row r="1">${cells}</row></sheetData></worksheet>`),
];
const attachment=(bytes:Buffer,name='sales.xlsx')=>({id:'xlsx',kind:'file' as const,name,dataUrl:`data:${media};base64,${bytes.toString('base64')}`});
const selected=(entries:ZipFixtureEntry[])=>({messageId:'synthetic-turn',current:true,attachments:[attachment(zipFixture(entries))]});

test('XLSX admission uses the existing attachment limits and refuses other file formats', () => {
  assert.equal(validateDocumentFile('sales.xlsx',media,1),'.xlsx');
  assert.equal(validateDocumentPayload(attachment(zipFixture(parts(''))))?.extension,'.xlsx');
  assert.throws(()=>validateDocumentPayload(attachment(Buffer.from('not a spreadsheet'))),/container/i);
  assert.throws(()=>validateDocumentFile('sales.xlsm',media,1),/unsupported/i);
  assert.throws(()=>validateDocumentFile('sales.xlsx',media,CHAT_DOCUMENT_LIMITS.itemBytes+1),/1 MiB/);
 });

test('owner-selected Chat XLSX supplies sheet cells as data without executing formulas, macros or links',zipTest,async()=>{
  const entries=parts('<c r="A1" t="inlineStr"><is><t>Net &amp; gross</t></is></c><c r="C1"><f>WEBSERVICE("https://inert.invalid/")</f><v>12</v></c><c r="D1"><f>SUM(A1:C1)</f></c><c r="E1" t="b"><v>1</v></c>');
  entries.push(part('xl/vbaProject.bin','MACRO_BYTES_MUST_NOT_BE_READ'),part('xl/externalLinks/externalLink1.xml','EXTERNAL_LINK_BYTES_MUST_NOT_BE_READ'));
  const selection=selected(entries);
  const records=await resolveChatAttachments(selection,undefined);
  assert.equal(records[0]?.sourceType,'conversation-document');
  assert.equal(records[0]?.sourceMessageId,'synthetic-turn');
  assert.deepEqual(JSON.parse(records[0]?.text ?? ''),[{name:'Sales',rows:[['Net & gross',null,12,null,true]]}]);
  const envelope=await budgetAttachmentContext(selection,records,35_000,async text=>text.length);
  assert.match(envelope,/ATTACHMENT_DATA_V1/);
  assert.doesNotMatch(envelope,/WEBSERVICE|inert\.invalid|MACRO_BYTES|EXTERNAL_LINK_BYTES/);
});

test('selected XLSX refuses external worksheet targets and macro-enabled workbook content types',zipTest,async()=>{
  await assert.rejects(resolveChatAttachments(selected(parts('',{target:'https://inert.invalid/sheet.xml',mode:'External'})),undefined),/embedded/i);
  await assert.rejects(resolveChatAttachments(selected(parts('',{contentType:'application/vnd.ms-excel.sheet.macroEnabled.main+xml'})),undefined),/XLSX|workbook/i);
});

test('selected XLSX rejects DTD, duplicate package parts and oversize cells',zipTest,async()=>{
  const dtd = parts('');
  dtd[3] = part(dtd[3].name, `<!DOCTYPE w [<!ENTITY x SYSTEM "file:///never-read">]><worksheet xmlns="${bookNamespace}"><sheetData>&x;</sheetData></worksheet>`);
  await assert.rejects(resolveChatAttachments(selected(dtd),undefined),/malformed|unsupported/i);
  const duplicate = parts('');
  await assert.rejects(resolveChatAttachments(selected([...duplicate,duplicate[1]]),undefined),/collision|duplicate|corrupt|ambiguous/i);
  await assert.rejects(resolveChatAttachments(selected(parts('<c r="BM1"><v>5</v></c>')),undefined),/size limit/i);
  await assert.rejects(resolveChatAttachments(selected(parts(`<c r="A1" t="inlineStr"><is><t>${'x'.repeat(1_048_577)}</t></is></c>`)),undefined),/size limit/i);
});

test('selected XLSX bounds the repeated shared-string expansion before it enters Chat',zipTest,async()=>{
  const entries=parts('<c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>0</v></c>');
  const long='A'.repeat(40_000);
  entries.push(part('xl/sharedStrings.xml', `<sst xmlns="${bookNamespace}"><si><t>${long}</t></si></sst>`));
  await assert.rejects(resolveChatAttachments(selected(entries),undefined),/size limit/i);
});

test('a workbook from the pinned ExcelJS writer round-trips through Chat as bounded values',zipTest,async()=>{
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const budget = workbook.addWorksheet('Budget');
  budget.getCell('A1').value = 'Revenue';
  budget.getCell('B1').value = 24.5;
  budget.getCell('C1').value = { formula: '2+3', result: 5 };
  budget.getCell('D1').value = { text: 'Tip', hyperlink: 'https://inert.invalid/' };
  workbook.addWorksheet('Archive').getCell('A2').value = true;
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  const records=await resolveChatAttachments({messageId:'synthetic-turn',current:true,attachments:[attachment(bytes)]},undefined);
  assert.deepEqual(JSON.parse(records[0]?.text ?? ''),[
    {name:'Budget',rows:[['Revenue',24.5,5,'Tip']]}, {name:'Archive',rows:[[],[true]]},
  ]);
  assert.doesNotMatch(records[0]?.text ?? '',/https:|2\+3/);
});

test('XLSX admission leaves an XLSX nested in a generic archive unread',zipTest,async()=>{
  const nested = zipFixture([{name:'internal.xlsx',bytes:zipFixture(parts('<c r="A1"><v>24</v></c>'))}]);
  const selection = {messageId:'synthetic-turn',current:true,attachments:[{
    id:'nested', kind:'file' as const, name:'nested.zip', dataUrl:`data:application/zip;base64,${nested.toString('base64')}`,
  }]};
  const records = await resolveChatAttachments(selection,undefined);
  assert.equal(records[0].inventory?.unsupported,1);
  assert.equal(records[1].availability,'skipped');
  assert.equal(records[1].text,undefined);
});

test('Chat labels worksheet cells in the model envelope without losing sparse rows or reading formulas',zipTest,async()=>{
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const survey = workbook.addWorksheet('Survey');
  survey.addRows([['Control','Quartz 731'],['Format','People'],['Print',60]]);
  const other = workbook.addWorksheet('Second');
  other.getCell('AA3').value = {formula:'1+5',result:6};
  other.getCell('BL3').value = false;
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  const selection = {messageId:'synthetic-turn',current:true,attachments:[attachment(bytes)]};
  const records = await resolveChatAttachments(selection, undefined);
  const decoded = (envelope:string) => JSON.parse(envelope.split('ATTACHMENT_DATA_V1\n')[1])[0];
  const envelope = await budgetAttachmentContext(selection, records, 35_000, async text=>text.length);
  const record = decoded(envelope);
  const [first,second] = JSON.parse(record.text);
  assert.deepEqual(first, {name:'Survey', rows:[{A1:'Control',B1:'Quartz 731'},{A2:'Format',B2:'People'},{A3:'Print',B3:60}]});
  assert.equal(second.name,'Second');
  assert.equal(second.rows[2].AA3,6);
  assert.equal(second.rows[2].BL3,false);
  assert.equal(second.rows[2].Z3,null);
  assert.doesNotMatch(envelope,/1\+5/);
  assert.equal(record.contentSha256, createHash('sha256').update(record.text).digest('hex'));
  // Keep the entire validated compact workbook when labels alone would overflow the context.
  const compact = await budgetAttachmentContext(selection,records,35_000,async text=>text.includes('BL3') ? 30_000 : 500);
  assert.deepEqual(decoded(compact), records[0]);
  assert.equal(JSON.parse(records[0].text!)[0].rows[0][1],'Quartz 731');
});

test('optional worksheet labels respect extraction limits and never apply to Library text',zipTest,async()=>{
  const chosen = selected(parts('<c r="A1"><v>21</v></c>'));
  const [sheet] = await resolveChatAttachments(chosen,undefined);
  const other = { ...sheet, sourceType:'selected-knowledge' as const, text:'plain reference text' };
  const budget = (records:typeof sheet[]) => budgetAttachmentContext(chosen,records,35_000,async()=>1);
  const decode = (envelope:string) => JSON.parse(envelope.split('ATTACHMENT_DATA_V1\n')[1]);
  const mixed = decode(await budget([sheet,other]));
  assert.equal(JSON.parse(mixed[0].text)[0].rows[0].A1,21);
  assert.deepEqual(mixed[1],other);
  const spare = CHAT_DOCUMENT_LIMITS.totalTextChars - sheet.text!.length;
  const full = [sheet,{...other,text:'a'.repeat(spare/2)},{...other,text:'b'.repeat(spare-Math.floor(spare/2))}];
  assert.deepEqual(decode(await budget(full)),full);
  const dense = selected(parts(Array.from({length:512},(_,i)=>(i ? `</row><row r="${i+1}">` : '') +
    '<c><v>0</v></c>'.repeat(20)).join('')));
  const compact = await resolveChatAttachments(dense,undefined);
  assert.deepEqual(decode(await budget(compact)),compact);
});
