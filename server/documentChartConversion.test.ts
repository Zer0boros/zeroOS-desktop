// Conversion through the same chart decision and rendering functions as Chat.
// Model output is fixed to isolate document behavior from inference.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFRawStream, PDFName } from 'pdf-lib';
import * as gcd from './generatedChatDocument.js';
import { GENERATED_PDF_BYTES, generatedDocumentFormat, type GeneratedDocument } from '../shared/contracts/generatedDocument.js';

type Turn = { role: string; content: string; generatedDocument?: GeneratedDocument; attachments?: unknown[] };
const lastUser = (turns: Turn[]) => [...turns].reverse().find(t => t.role === 'user')?.content ?? '';
const sourceOf = gcd.conversionSourceCharts;
const decide = gcd.conversationDocumentCharts;
const user = (content: string): Turn => ({ role: 'user', content });
const made = (file: GeneratedDocument): Turn => ({ role: 'assistant', content: 'Created ' + file.name + '.', generatedDocument: file });

async function images(format: 'pdf' | 'docx', bytes: Buffer) {
  if (format === 'docx') return gcd.storedDocxCharts(bytes)?.filter(chart => chart.style === 'pie').length ?? 0;
  const pdf = await PDFDocument.load(bytes);
  return pdf.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream &&
    o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')).length;
}
async function text(format: 'pdf' | 'docx', bytes: Buffer) {
  const { extractDocument } = await import('./documentExtraction.js');
  return (await extractDocument(bytes, '.' + format, { bytes: GENERATED_PDF_BYTES, chars: 24000, timeoutMs: 20000, chat: true })).replace(/\s+/g, ' ');
}
type Rows = [string, number][];
const table = (rows: Rows) => ({ kind: 'table', headers: ['Category', 'Count'], rows: rows.map(([l, n]) => [l, String(n)]) });
const chart = (title: string, rows: Rows, style?: 'pie') => ({ kind: 'chart', title, ...(style ? { style } : {}), values: rows.map(([label, value]) => ({ label, value })) });
const model = (title: string, ...blocks: unknown[]) => JSON.stringify({ title, blocks });
const docx = (title: string, ...blocks: unknown[]) => gcd.createGeneratedDocument('docx', model(title, ...blocks));

// The whole conversation, in order; the stored conversation equals it.
async function convert(conversation: Turn[], reply: string) {
  const turns = conversation.map(({ role, content }) => ({ role, content }));
  const latest = lastUser(turns);
  const format = generatedDocumentFormat(latest);
  assert.ok(format === 'pdf' || format === 'docx', 'format for: ' + latest);
  const source = await gcd.conversionSource(turns, conversation);
  const charts = decide(turns, source?.sourceCharts);
  const prompt = gcd.generationPrompt(format, charts);
  const file = await gcd.createGeneratedDocument(format, reply, undefined, undefined,
    { requestText: latest, charts, ...source, countContext: charts?.table ? turns : undefined });
  const bytes = Buffer.from(file.data, 'base64');
  return { format, charts, prompt, bytes, pies: await images(format, bytes) };
}

const cedar: Rows = [['Print', 60], ['Digital', 25], ['Audio', 15]];
const cedarNamed = 'Create a Word document called Cedar Reading Survey. Include a table and a pie chart with these exact counts: Print 60, Digital 25, Audio 15. Show the labels and values.';
const cedarUnnamed = 'Create a Word document called Cedar Reading Survey. Include a table and a chart with these exact counts: Print 60, Digital 25, Audio 15. Show the labels and values.';
const cedarPie = () => docx('Cedar Reading Survey', table(cedar), chart('Cedar Reading Survey', cedar, 'pie'));
const barReply = model('Cedar Reading Survey', table(cedar), chart('Cedar Reading Survey', cedar));
const plain = 'Turn that into a PDF, please.';

test('R1 reported repro: a plain PDF conversion keeps the stored pie, labels and values', async () => {
  const r = await convert([user(cedarNamed), made(await cedarPie()), user(plain)], barReply);
  assert.equal(r.charts?.pie, 1, 'conversion must carry the source pie');
  assert.match(r.prompt, /"style":"pie"/);
  assert.equal(r.pies, 1, 'rendered PDF must contain the pie graphic, not bars');
  if (process.platform === 'darwin') assert.match(await text('pdf', r.bytes), /Print · 60.*Digital · 25.*Audio · 15/);
});

test('S1 case 1: the request never named a pie, the stored Word file has one; a plain conversion keeps it', async () => {
  const r = await convert([user(cedarUnnamed), made(await cedarPie()), user(plain)], barReply);
  assert.equal(r.charts?.pie, 1);
  assert.equal(r.pies, 1);
  if (process.platform === 'darwin') assert.match(await text('pdf', r.bytes), /Print · 60.*Digital · 25.*Audio · 15/);
});

test('R2 alternate topic and wording: "Can you convert it to a PDF?"', async () => {
  const rows: Rows = [['Morning', 40], ['Midday', 35], ['Evening', 25]];
  const src = await docx('Harbor Ferry Usage', table(rows), chart('Trips', rows, 'pie'));
  const r = await convert([user('Create a Word document called Harbor Ferry Usage. Add a table and a chart of these counts: Morning 40, Midday 35, Evening 25.'),
    made(src), user('Can you convert it to a PDF?')], model('Harbor Ferry Usage', table(rows), chart('Trips', rows)));
  assert.equal(r.pies, 1);
});

test('C1 a conversion that names the pie still renders a pie', async () => {
  const r = await convert([user(cedarNamed), made(await cedarPie()), user('Turn that into a PDF with a pie chart and a table.')], barReply);
  assert.equal(r.pies, 1);
});

for (const [name, source] of [['C2 request named the pie', cedarNamed], ['S2 case 2: pie only in the stored file', cedarUnnamed]] as const) {
  test(name + ': an explicit different chart type wins', async () => {
    const conversation = [user(source), made(await cedarPie()), user('Turn that into a PDF with a table and a bar chart instead.')];
    const r = await convert(conversation, barReply);
    assert.equal(r.charts?.bar, 1);
    assert.equal(r.charts?.pie, 0);
    assert.equal(r.pies, 0, 'bar requested, bar rendered');
    await assert.rejects(convert(conversation, model('Cedar Reading Survey', table(cedar), chart('Cedar', cedar, 'pie'))), gcd.MissingDocumentChart);
  });
}

test('C3 missing or changed data is refused, never invented or repaired', async () => {
  const conversation = [user(cedarUnnamed), made(await cedarPie()), user(plain)];
  await assert.rejects(convert(conversation, model('Cedar Reading Survey', table(cedar))), gcd.MissingDocumentChart);
  const changed: Rows = [['Print', 61], ['Digital', 25], ['Audio', 15]];
  await assert.rejects(convert(conversation, model('Cedar Reading Survey', table(changed), chart('Cedar', changed))), gcd.MissingDocumentChart);
});

test('C4 case 3: no cross-conversation or unrelated-turn inheritance', async () => {
  const pie = await cedarPie();
  // A new conversation has no source file.
  assert.equal(decide([user(plain)], await sourceOf([user(plain)], [user(plain)])), undefined);
  // An unrelated exchange between the file and the conversion.
  const between = [user(cedarUnnamed), made(pie), user('What is the capital of Peru?'), { role: 'assistant', content: 'Lima.' }, user(plain)];
  assert.equal(decide(between, await sourceOf(between, between)), undefined);
  // An unrelated request right after the pie file is not a conversion.
  const other = [user(cedarUnnamed), made(pie), user('Create a PDF called Depot Loads with a short paragraph about trucks.')];
  assert.equal(decide(other, await sourceOf(other, other)), undefined);
  // Another conversation whose stored file has a bar chart stays bar.
  const rows: Rows = [['North', 5], ['South', 9]];
  const bar = [user('Create a Word document called Depot Loads. Include a table and a chart: North 5, South 9.'),
    made(await docx('Depot Loads', table(rows), chart('Loads', rows))), user(plain)];
  const r = await convert(bar, model('Depot Loads', table(rows), chart('Loads', rows)));
  assert.equal(r.pies, 0);
});

test('C5 case 4: a document without a chart does not gain one', async () => {
  const notes = await docx('Ferry Notes', { kind: 'paragraph', text: 'Ferries run hourly.' });
  const conversation = [user('Create a Word document called Ferry Notes about ferries.'), made(notes), user(plain)];
  const r = await convert(conversation, model('Ferry Notes', { kind: 'paragraph', text: 'Ferries run hourly.' }));
  assert.equal(r.charts, undefined);
  assert.doesNotMatch(r.prompt, /Include the requested chart blocks|For each requested pie chart/);
  assert.equal(r.pies, 0);
});

test('a rectangular illustration with numeric captions is not a pie', async () => {
  const doc = await docx('Locations', {kind:'illustration',title:'Stops',labels:['East · 12','West · 22']});
  assert.deepEqual(gcd.storedDocxCharts(Buffer.from(doc.data, 'base64')), []);
});

test('a stale history tail cannot supply a chart for another user turn', async () => {
  const file = made(await cedarPie());
  const current = user(plain);
  assert.equal(await sourceOf([current], [file, user('Something else')]), undefined);
  assert.equal(await sourceOf([current], [file]), undefined);
  assert.equal(await sourceOf([current], [file, user('Something else'), current]), undefined);
});

test('a conversion cannot append an invented chart to the stored pie', async () => {
  const turns = [user(cedarNamed), made(await cedarPie()), user(plain)];
  await assert.rejects(convert(turns, model('Cedar Reading Survey', table(cedar),
    chart('Cedar', cedar), chart('Invented', [['Red',1],['Blue',2]]))), gcd.MissingDocumentChart);
});

test('a small positive value written in exponential notation retains its slice', async () => {
  const rows: Rows = [['Small',1e-7],['Large',2]];
  const file = await docx('Sizes', chart('Sizes', rows, 'pie'));
  const result = await convert([user('Create a Word file.'), made(file), user(plain)], model('Sizes', chart('Sizes',rows)));
  assert.equal(result.pies,1);
});

test('an unreadable generated Word file cannot silently produce a different document', async () => {
  const file = await cedarPie();
  const history = [user(cedarNamed),made({...file,sha256:'0'.repeat(64)}),user(plain)];
  await assert.rejects(sourceOf(history,history), /previous Word document/);
});

test('a pie and a bar chart survive together without accepting unrelated data', async () => {
  const rows: Rows = [['North',-5],['South',9]];
  const file = await docx('Mixed', table(cedar), chart('Change',rows), chart('Readers',cedar,'pie'));
  const turns = [user('Make a mixed chart Word document.'),made(file),user(plain)];
  const result = await convert(turns,model('Mixed',table(cedar),chart('Change',rows),chart('Readers',cedar)));
  assert.equal(result.charts?.bar,1);
  assert.equal(result.charts?.pie,1);
  assert.equal(result.pies,1);
  await assert.rejects(convert(turns,model('Mixed',chart('Readers',cedar))),gcd.MissingDocumentChart);
  await assert.rejects(convert(turns,model('Mixed',chart('Change',[['North',6],['South',9]]),chart('Readers',cedar))),gcd.MissingDocumentChart);
});

test('a table with a label and number is never mistaken for a bar chart', async () => {
  const file = await docx('Plain',table(cedar));
  const turns = [user('Create a table in Word.'),made(file),user(plain)];
  assert.deepEqual(await sourceOf(turns,turns),[]);
});

test('natural document wordings read the stored pie, never another turn', async () => {
  for (const wording of ['Turn the document into a PDF.', 'Convert this document to PDF',
    'Convert the previous Word document to PDF. Keep the title, table, pie chart and all counts and units.',
    'Convert the previous Word document to PDF.', 'Convert this document to a PDF.', 'Turn this document into a PDF, please.']) {
    const turns = [user(cedarNamed), made(await cedarPie()), user(wording)];
    const source = await sourceOf(turns, turns);
    assert.deepEqual(source, [{ documentTitle: 'Cedar Reading Survey', title: 'Cedar Reading Survey', headers:['Category','Count'], style: 'pie', values: cedar.map(([label, value]) => ({ label, value })) }], wording);
    assert.deepEqual(decide(turns, source), { minimum: 1, pie: 1, bar: 0, table:true }, wording);
    const file = await gcd.createGeneratedDocument('pdf', barReply, undefined, undefined, { requestText: wording, charts: decide(turns, source), sourceCharts: source });
    assert.equal(await images('pdf', Buffer.from(file.data, 'base64')), 1, wording);
    assert.match(await text('pdf', Buffer.from(file.data,'base64')), /Category.*Count/,wording);
  }
  for (const question of ['How do I convert this document to a PDF?', 'Is this document a PDF?']) {
    const turns = [user(cedarNamed), made(await cedarPie()), user(question)];
    assert.equal(await sourceOf(turns, turns), undefined, question);
  }
});

test('every accepted lead-in reads the stored pie, and a model bar cannot replace it', async () => {
  for (const wording of ['Hey zeroOS, turn the document into a PDF.', 'Please, convert this document to a PDF.',
    'Please!! convert this document to a PDF.', 'Okay... turn the document into a PDF.', 'Hey zeroOS, turn that into a PDF.']) {
    const turns = [user(cedarNamed), made(await cedarPie()), user(wording)];
    const source = await sourceOf(turns, turns);
    assert.deepEqual(source?.map(c => c.style), ['pie'], wording);
    const charts = decide(turns, source);
    const file = await gcd.createGeneratedDocument('pdf', barReply, undefined, undefined, { requestText: wording, charts, sourceCharts: source });
    assert.equal(await images('pdf', Buffer.from(file.data, 'base64')), 1, wording);
  }
});

test('a new attachment on a bare conversion cannot inherit the previous Word chart', async () => {
  const previous = made(await cedarPie());
  const requested = { ...user('Turn this into a PDF.'), attachments: [{ id: 'new-notes', name: 'notes.txt', kind: 'file', dataUrl: 'data:text/plain;base64,bm90ZXM=' }] };
  assert.equal(await sourceOf([requested], [previous, requested]), undefined);
});

test('219 labeled counts keep units and table through Word, PDF, bars and pie reversal',async()=>{
 const rows:Rows=[['West',27],['Central',6],['East',8]];
 const first=user('Create a Word document with a pie chart. Counts in people are West 27, Central 6 and East 8. Include a labeled table.');
 const charts=gcd.requestedDocumentCharts(first.content);
 assert.equal(charts?.table,true);
 const body=model('Visits',table(rows),chart('Visits',rows,'pie'));
 const word=await gcd.createGeneratedDocument('docx',body,undefined,undefined,{charts,requestText:first.content});
 assert.equal(gcd.storedDocxCharts(Buffer.from(word.data,'base64'),true)?.[0].headers?.[1],'Count (people)');
 const history=[first,made(word)];
 for(const [prompt,pies] of [[plain,1],['Change that PDF to a bar chart and keep all counts and labels.',0],['Change that PDF back to a pie chart with the same data.',1]] as const){
  history.push(user(prompt));
  const sourceCharts=await sourceOf(history,history);
  assert.equal(sourceCharts?.[0].headers?.[1],'Count (people)');
  const demand=decide(history,sourceCharts);
  const file=await gcd.createGeneratedDocument('pdf',body,undefined,undefined,{charts:demand,sourceCharts,requestText:prompt});
  const bytes=Buffer.from(file.data,'base64');
  assert.equal(await images('pdf',bytes),pies);
  assert.match(await text('pdf',bytes),/Count \(people\)/);
  history.push(made(file));
 }
});

test('named Word output keeps the explicit title and table unit independently of model wording', async () => {
  const requestText = 'Create a Word document named Lantern219.docx titled Lantern 219. Include a table and a pie chart with these survey results: North 51 people, South 33 people, East 16 people. Include the unit people in the table.';
  const counts: [string,number][] = [['North',51],['South',33],['East',16]];
  const body = model('Lantern219',table(counts),chart('Survey Results',counts,'pie'));
  const word = await gcd.createGeneratedDocument('docx',body,undefined,undefined,
    {charts:gcd.requestedDocumentCharts(requestText),requestText});
  const bytes=Buffer.from(word.data,'base64');
  assert.equal(word.name,'lantern219.docx');
  assert.equal(gcd.storedDocxCharts(bytes,true)?.[0].headers?.[1],'Count (people)');
  assert.match(await text('docx',bytes), /Lantern 219/);
});

test('preserving a previous table and pie chart uses the Word title, not a new one', async () => {
  const rows: Rows = [['Red',12],['Blue',4]];
  const word = await docx('Group totals', table(rows), chart('Survey results', rows, 'pie'));
  const requestText = 'Export the previous Word document to PDF. Keep the title, table, pie chart and all counts and units.';
  const turns = [user('Create a Word document.'),made(word),user(requestText)];
  const sourceCharts = await sourceOf(turns,turns);
  const result = await gcd.createGeneratedDocument('pdf',model('Wrong topic',table(rows),chart('Different', rows, 'pie')),
    undefined,undefined,{requestText,sourceCharts,charts:decide(turns,sourceCharts)});
  const pdf = await PDFDocument.load(Buffer.from(result.data,'base64'));
  assert.equal(pdf.getTitle(), 'Group totals');
  assert.equal(result.name, 'group-totals.pdf');
});

test('refuse an unverifiable table preservation request before rendering', async () => {
  const word = await docx('Table only', table([['North',8],['East',3]]));
  const prompt = 'Convert the previous Word document to PDF. Keep the title, table and data.';
  const turns = [user('Create a Word document.'),made(word),user(prompt)];
  await assert.rejects(()=>sourceOf(turns, turns));
});

test('do not relabel invented survey counts or a percentage column as people', async () => {
  const requestText = 'Create a Word document named Sample.docx titled Sample. Include a table and a pie chart with these survey results: North 51 people, South 33 people, East 16 people. Include the unit people in the table.';
  const rows: Rows = [['North',51],['South',33],['East',16]];
  const wrong: Rows = [['North',5],['South',3],['East',2]];
  for (const body of [model('Sample', table(wrong),chart('Numbers',wrong,'pie')),
      model('Sample',{...table(rows),headers:['Category','Percentage']},chart('Numbers',rows,'pie'))]) {
    await assert.rejects(()=>gcd.createGeneratedDocument('docx',body,undefined,undefined,
      {charts:gcd.requestedDocumentCharts(requestText),requestText}),gcd.MissingDocumentChart);
  }
});

test('table-only units survive Word export with chart exclusions', async () => {
  const request = 'Create a Word document named Rowan220.docx titled Rowan 220. Include only a table of counts in pieces. Red 12, Blue 7 and Green 9. Do not include charts or images.';
  const body = model('Rowan 220', {...table([['Red',12],['Blue',7],['Green',9]]),headers:['Color','Count']});
  const file = await convert([user(request)],body);
  assert.equal(file.format,'docx');
  assert.equal(file.pies,0);
  assert.match(await text('docx',file.bytes),/Color Count \(pieces\) Red 12 Blue 7 Green 9/);
});

test('table-only units survive direct PDF export without a chart instruction', async () => {
  const request = 'Create a PDF with a table of counts in votes: West 0 and East 19.';
  const file = await convert([user(request)],model('Votes',table([['West',0],['East',19]])));
  assert.equal(file.format,'pdf');
  assert.equal(file.pies,0);
  assert.match(await text('pdf',file.bytes),/Category Count \(votes\) West 0 East 19/);
});

test('table-only units require the complete matching data and an unqualified count column', async () => {
  const data = table([['West',4],['East',9]]);
  const request = 'Create a Word document with a table of counts in items. West 4 and East 9.';
  const matched = await convert([user(request)], model('Sample',data));
  assert.match(await text('docx',matched.bytes), /Category Count \(items\) West 4 East 9/);
  const plainCounts = request.replace('counts','plain counts');
  const cases: [string,ReturnType<typeof table>[]][] = [
    [plainCounts.replace('items','items or votes'),[data]],
    [plainCounts.replace('East 9','East 99'),[data]],
    [plainCounts.replace('East','North'),[data]],
    [plainCounts,[{...data,headers:['Category','Count (votes)']}]],
    [request,[table([['West',4],['East',8]])]],
    [request,[table([['North',4],['East',9]])]],
    [request,[table([['East',9],['West',4]])]],
    [request,[table([['West',4],['East',9],['South',0]])]],
    [request,[{...data,headers:['Category','Percentage']}]],
    [request,[{...data,headers:['Category','Count (votes)']}]],
    [request,[data,data]],
    [request.replace('West 4 and East 9.', 'West 4, East 9 and South 2.'),[data]],
    [request.replace('West 4 and East 9.', 'West 4 and East 9. Add a note without showing units.'),[data]],
    [request.replace('9.', '9.5.'),[data]],
    [request.replace('West 4 and East 9.', 'West 4 and East 9. Use counts in votes instead.'),[data]],
    [request.replace('counts in items','counts'),[data]],
    ['Create a Word document titled Sample. Include a table of counts in votes. West 4 and East 9. Include a table of counts in people. West 4 and East 9.',[data]],
    [request.replace('items','unspecified'),[data]],
  ];
  for (const [prompt,blocks] of cases) {
    const file = await convert([user(prompt)],model('Sample',...blocks));
    const plain = await text('docx',file.bytes);
    for (const block of blocks) {
      const headingAndValues = [...block.headers, ...block.rows.flat()].join(' ');
      assert.ok(plain.includes(headingAndValues),prompt);
    }
  }
});

test('plain conversion keeps the verified count unit from the preceding Word table without a chart', async () => {
  const request = 'Create a Word document with a table of counts in pieces. Red 12, Blue 7 and Green 9.';
  const content = model('Stock',table([['Red',12],['Blue',7],['Green',9]]));
  const word = await gcd.createGeneratedDocument('docx',content,undefined,undefined,{requestText:request});
  assert.match(await text('docx',Buffer.from(word.data,'base64')), /Count \(pieces\)/);
  const pdf = await convert([user(request),made(word),user(plain)],content);
  assert.equal(pdf.charts,undefined);
  assert.equal(pdf.pies,0);
  assert.match(await text('pdf',pdf.bytes),/Category Count \(pieces\) Red 12 Blue 7 Green 9/);
});

test('table-only export keeps whole counts in boxes through the full document-table row limit', async () => {
  const names = 'Oak Elm Cedar Fir Ash Lime Beech Pine Larch Alder Willow Palm Yew Holly Maple Hazel Poplar Pear Lilac Bay Apple Plum Mango Birch'.split(' ');
  const data = table(names.map((label,i) => [label,i]));
  const request = 'Create a Word document with a table of counts in boxes. '+data.rows.map(row => row.join(' ')).join(', ')+'.';
  const content = model('Shipment',data);
  const word = await gcd.createGeneratedDocument('docx',content,undefined,undefined,{requestText:request});
  const pdf = await convert([user(request),made(word),user(plain)],content);
  for (const rendered of [await text('docx',Buffer.from(word.data,'base64')), await text('pdf',pdf.bytes)]) {
    assert.match(rendered,/Count \(boxes\)/);
    for (const row of data.rows) assert.ok(rendered.includes(row.join(' ')),row.join(' '));
  }
  assert.equal(pdf.pies,0);
});

test('the Word count header survives plain conversion without relying on chart vocabulary or chart size', async () => {
  const rows: Rows = Array.from({length:11},(_,i) => ['Parcel '+i,i+30]);
  const data = table(rows);
  const original = {...data,headers:['Category','Count (cartons)']};
  const word = made(await docx('Delivery',original));
  const changed = {...data, rows:data.rows.map(([label,value])=>[label.replace(' ','   '),value])};
  const pdf = await convert([word,user(plain)],model('Delivery',changed));
  assert.match(await text('pdf',pdf.bytes),/Count \(cartons\) Parcel 0 30.*Parcel 10 40/);
});

test('plain conversion does not transfer count units across sources or unmatched tables', async () => {
  const data = table([['North',4],['South',8]]);
  const original = {...data, headers:['Category','Count (votes)']};
  const word = made(await docx('Turnout',original));
  const task = user(plain);
  const previous = [word,task];
  const cases: [Turn[],ReturnType<typeof table>[]][] = [
    [previous,[{...data,headers:['Category','Count (items)']}]],
    [previous,[{...data,headers:['Region','Count']}]],
    [previous,[table([['North',4],['South',9]])]],
    [previous,[table([['South',8],['North',4]])]],
    [previous,[table([['East',4],['South',8]])]],
    [previous,[data,data]],
    [[made(await docx('Turnout',original,data)),task],[data]],
    [[made(await docx('Turnout',{...original,headers:['Category','Count (unknown)']})),task],[data]],
    [[made(await docx('Turnout',{...original,headers:['Category','Count (unspecified)']})),task],[data]],
    [[made(await docx('Turnout',{...original,headers:['Category','Count (first or second)']})),task],[data]],
    [[made(await docx('Turnout',{...original,rows:[['North  Bay','4'],['North Bay','8']]})),task],
      [table([['North Bay',4],['North Bay',8]])]],
    [previous,[table([['north',4],['South',8]])]],
    [[made(await docx('Turnout',{...original,rows:[['North','4'],['North','8']]})),task],[data]],
    [[word,{...task,attachments:[{}]}],[data]],
    [[word,user('Different turn'),task],[data]],
    [[task],[data]],
  ];
  for (const [turns,blocks] of cases) {
    const pdf = await convert(turns,model('Turnout',...blocks));
    const plain = await text('pdf',pdf.bytes);
    for (const block of blocks) {
      const headingAndValues = [...block.headers, ...block.rows.flat()].join(' ');
      assert.ok(plain.includes(headingAndValues),plain);
    }
  }
});

for (const [modifier,unit] of [['plain','attendees'],['raw','households'],['total','orders']]) {
  test('verified unit survives '+modifier+' counts in Word, direct PDF and conversion, with or without a chart', async()=>{
    const rows: Rows=[['West',0],['East',29]];
    const data=table(rows);
    const phrase=modifier+' counts in '+unit;
    for (const hasChart of [false,true]) {
      const layout=hasChart ? 'a table and a pie chart. '+phrase+' are ' : 'only a table of '+phrase+'. ';
      const request='Create a Word document titled Sample. Include '+layout+'West 0, East 29.';
      const content=hasChart ? model('Sample',data,chart('Counts',rows,'pie')) : model('Sample',data);
      const direct=async(format:'pdf'|'docx')=>{
        const requestText = format==='pdf' ? request.replace('Word document','PDF') : request;
        return gcd.createGeneratedDocument(format,content,undefined,undefined,{requestText,charts:gcd.requestedDocumentCharts(requestText)});
      };
      const word=await direct('docx');
      const pdf=await direct('pdf');
      const conversion=await convert([user(request),made(word),user(plain)],content);
      const header='Category Count ('+unit+') West 0 East 29';
      for (const file of [word,pdf]) {
        assert.ok(file.format==='docx'||file.format==='pdf');
        const bytes=Buffer.from(file.data,'base64');
        assert.ok((await text(file.format,bytes)).includes(header),request);
        assert.equal(await images(file.format,bytes),hasChart?1:0);
      }
      assert.ok((await text('pdf',conversion.bytes)).includes(header),request);
      assert.equal(conversion.pies,hasChart?1:0);
    }
  });
}

test('a layout-only chart unit keeps the original cross-check and never normalizes unsupported encodings',async()=>{
  const rows: Rows = [['West',11],['East',22]];
  const data = table(rows), pie = chart('Reports',rows,'pie');
  const requestText='Create a Word document with a table and a pie chart. Show the unit people in the table.';
  const render=(content:string)=>gcd.createGeneratedDocument('docx',content,undefined,undefined,
    {requestText,charts:gcd.requestedDocumentCharts(requestText)});
  const doc=await render(model('Test',data,pie));
  assert.match(await text('docx',Buffer.from(doc.data,'base64')),/Count \(people\)/);
  await assert.rejects(()=>render(model('Test',table([['West',11],['East',29]]),pie)),gcd.MissingDocumentChart);
  await assert.rejects(()=>render(model('Test',{...data,unit:'people'},pie)));
  await assert.rejects(()=>render(model('Test',data,{...pie,values:pie.values.map(v=>({...v,value:String(v.value)}))})));
});

test('unit conflicts, inconsistent values and ambiguous or unsupported encodings cannot qualify a chart',async()=>{
  const rows:Rows=[['West',11],['East',22]];
  const data=table(rows), pie=chart('Reports',rows,'pie');
  const request='Create a Word document titled Sample. Include a table and a pie chart with these survey results: West 11 orders, East 22 orders. Include the unit orders in the table.';
  const run=(requestText:string,content:string)=>gcd.createGeneratedDocument('docx',content,undefined,undefined,
    {requestText,charts:gcd.requestedDocumentCharts(requestText)});
  const body=model('Sample',data,pie);
  const direct=await run(request.replace(' Include the unit orders in the table.',''),body);
  assert.ok((await text('docx',Buffer.from(direct.data,'base64'))).includes('Count (orders)'));
  for (const prompt of [
    request.replace('22 orders','22 households'), request.replace('22 orders','22'),
    request.replace('unit orders','unit attendees'), request.replace('22 orders','23 orders'),
    request.replace('West 11','East 11'),request.replace('11 orders','11.9 orders'),
    'Create a Word document with a pie chart and a table. Raw counts in orders are West 11 and East 22. Include the unit people in the table.',
    'Create a Word document with a table and a pie chart. Raw counts in orders are West 11, East 22.9.',
    'Create a Word document with a table and a pie chart. Raw counts in orders or households are West 11, East 22.',
    'Create a Word document with a table and a pie chart. Raw counts in orders are West 11, East 22. Change East to 32.',
    'Create a Word document with a table and a pie chart. Raw counts in orders are West 11, East 22. Use votes instead.',
  ]) await assert.rejects(()=>run(prompt,body),gcd.MissingDocumentChart,prompt);
  for (const altered of [
    model('Sample',{...data,headers:['Category','Count (people)']},pie),
    model('Sample',{...data,unit:'people'},pie),
    model('Sample',{...data,rows:[[['West','11']],['East','22']]},pie),
    model('Sample',{...data,rows:[[['West','11'],['Other','1']],[['East','22']]]},pie),
    model('Sample',{...data,rows:[['West','11'],['East','23']]},pie),
    model('Sample',data,{...pie,values:pie.values.map(v=>({...v,value:'0'+v.value}))}),
    model('Sample',data,{...pie,values:pie.values.map(v=>({...v,value:String(v.value+1)}))}),
    body.replace('"value":11','"value":11.0000000000000001'),body+'\n'+body,
  ]) await assert.rejects(()=>run(request,altered));
});

test('unit conflicts do not add a bare table heading from mixed or invented data',async()=>{
  const data=table([['West',11],['East',22]]);
  const content=model('Sample',data);
  const request='Create a Word document with a table of raw counts in orders. West 11 orders and East 22 orders.';
  for (const prompt of [request,request.replace('22 orders','22 people'),request.replace('11 orders','11'),
      request.replace('West 11','West 12'),request.replace('orders.','orders or items.'),request.replaceAll('orders','unspecified')]) {
    const file=await convert([user(prompt)],content);
    const output=await text('docx',file.bytes);
    assert.ok(output.includes(prompt===request?'Category Count (orders) West 11 East 22':'Category Count West 11 East 22'),prompt);
  }
});

for (const format of ['docx','pdf'] as const) {
  const request = 'Create a '+(format==='docx' ? 'Word document' : 'PDF')+' titled Sample. Include a table and a pie chart';
  const render=(text:string,east=39)=>{
    const rows:Rows=[['West',11],['East',east]];
    const content=model('Sample',table(rows),chart('Reports',rows,'pie'));
    const requestText=request+text;
    const countContext=[{role:'user' as const,content:requestText}];
    return gcd.createGeneratedDocument(format,content,undefined,undefined,
      {requestText,charts:gcd.conversationDocumentCharts(countContext),countContext});
  };
  test('chart source without a space must constrain both model blocks in '+format,async()=>{
    for (const lead of [' with these survey results:', ' with these survey results:\n', '. Counts in people:']) {
      const suffix='West 11, East 22. Include the unit people in the table.';
      const accepted=await render(lead+suffix,22);
      assert.match(await text(format,Buffer.from(accepted.data,'base64')),/Count \(people\) West 11 East 22/);
      await assert.rejects(()=>render(lead+suffix),gcd.MissingDocumentChart);
      await assert.rejects(()=>render(lead+suffix.replace('22.','22.9.'),22),gcd.MissingDocumentChart);
    }
  });
  test('chart source cannot be masked by an unsupported declaration in '+format,async()=>{
    for (const intro of ['Show counts in schools.', 'Use the unit kilograms for graph.']) {
      const mixed='. '+intro+' Counts in people are West 11, East 22.';
      for (const east of [39,22]) await assert.rejects(()=>render(mixed,east),gcd.MissingDocumentChart,mixed);
    }
  });
  test('chart source cannot be treated as layout alone when figures are present in '+format,async()=>{
    for (const lead of [' with these survey results : ', ' with these survey results — ', '. Data: ']) {
      await assert.rejects(()=>render(lead+'West 11, East 22. Include the unit people in the table.'),gcd.MissingDocumentChart);
    }
  });
}

test('accept redundant pie kind only for a verified Word pie and keep canonical model output equivalent',async()=>{
  const request = 'Create a Word document titled Sample. Include a table and a pie chart with these survey results: West 11 orders, East 22 orders. Include the unit orders in the table.';
  const rows:Rows=[['West',11],['East',22]];
  const data=table(rows), canonical=chart('Orders by region',rows,'pie');
  const alternate={...canonical,kind:'pie'};
  const read=async(block:unknown)=>{
    const file=await convert([user(request)],model('Sample',data,block));
    return gcd.storedDocxCharts(file.bytes,true);
  };
  const expected=await read(canonical);
  assert.equal(expected?.[0]?.style,'pie');
  assert.deepEqual(await read(alternate),expected);
  for(const bad of [{...alternate,style:'bar'},{...alternate,style:undefined},{...alternate,other:1},
    {...alternate,values:chart('Orders',[['West',11],['East',39]]).values}]) await assert.rejects(()=>read(bad));
  await assert.rejects(()=>convert([user(request.replace('pie chart','bar chart'))],model('Sample',data,alternate)));
  await assert.rejects(()=>convert([user(request)],'{"title":"Sample","blocks":[{"kind":"pie","values":[11,22,"style":"pie"]}]}'),SyntaxError);
});

const richRequest = 'Create a Word document titled Sample. Include a table and a pie chart. Counts in orders are West 15, East 35.';
const richRows:Rows = [['West',15],['East',35]];
const richTable = {kind:'table',headers:['Region','Count (orders)','Share'],rows:[['West','15','30%'],['East','35','70%']]};
const richModel = (data:unknown=richTable, plot:unknown=chart('Regional results',richRows,'pie')) =>
  JSON.stringify({title:'Sample', subtitle:'Two regions', blocks:[{kind:'paragraph',text:'East leads the survey.'},
    {kind:'heading',text:'Details'}, data, plot, {kind:'paragraph',text:'End of report.'}]});

test('richer count reports preserve introductory prose, headings and share independently of the count column', async()=>{
  for (const [data,expected,suffix] of [
    [richTable,'Region Count (orders) Share West 15 30% East 35 70%',''],
    [table(richRows),'Category Count (orders) West 15 East 35',' Put a summary above the table.'],
  ] as const) {
    for (const format of ['docx','pdf'] as const) {
      const prompt=(richRequest+suffix).replace('Word document',format==='docx'?'Word document':'PDF');
      const file=await convert([user(prompt)],richModel(data));
      const read=await text(format,file.bytes);
      assert.ok(read.includes('Sample Two regions East leads the survey. Details '+expected),read);
      assert.ok(read.includes('Regional results')&&read.includes('End of report.'),read);
      assert.equal(file.pies,1);
    }
  }
});

test('richer count reports verify count, label, unit and share before Word creation and PDF conversion',async()=>{
  const word=await gcd.createGeneratedDocument('docx',richModel(),undefined,undefined,
    {requestText:richRequest,charts:gcd.requestedDocumentCharts(richRequest)});
  const turns=[user(richRequest),made(word),user(plain)];
  const pdf=await convert(turns,richModel());
  assert.ok((await text('pdf',pdf.bytes)).includes('Region Count (orders) Share West 15 30% East 35 70%'));
  assert.equal(pdf.pies,1);
  for (const bad of [
    richModel({...richTable,headers:['Region','Count (people)','Share']}),
    richModel({...richTable,headers:['Region','Share','Count (orders)']}),
    richModel({...richTable,rows:[['West','15','31%'],['East','35','69%']]}),
    richModel({...richTable,rows:[['West','15','30%'],['East','39','70%']]}),
    richModel({...richTable,rows:[['West','15','30%']]}),
    richModel({...richTable,rows:[['West','15','30%'],['North','35','70%']]}),
    richModel({...richTable,rows:[['West','15','30%'],['East','35','70']]}),
    richModel({...richTable,unknown:'orders'}),richModel()+'{}',
  ]) {
    await assert.rejects(()=>convert([user(richRequest)],bad));
    await assert.rejects(()=>convert(turns,bad));
  }
  await assert.rejects(()=>convert(turns,richModel(table(richRows))));
  await assert.rejects(()=>convert([user(richRequest+' Put a summary above the table. Change East to 39.')],richModel()));
});

test('structural heading after a complete count list keeps the rich output and cannot swallow a correction', async()=>{
  for(const format of ['docx','pdf'] as const) {
    const request=richRequest.replace('Word document',format==='docx'?'Word document':'PDF');
    const prompt=request+' Add a heading above the table.';
    const file=await convert([user(prompt)],richModel());
    const read=await text(format,file.bytes);
    assert.ok(read.includes('East leads the survey. Details Region Count (orders) Share West 15 30% East 35 70%'),read);
    assert.ok(read.includes('End of report.') && read.includes('Regional results'),read);
    assert.equal(file.pies,1);
    if (format==='docx') assert.equal(gcd.storedDocxCharts(file.bytes,true)?.[0]?.headers?.[1],'Count (orders)');
    for(const suffix of [' Add a heading above the table with 50% growth.', ' Add a heading above the table. Show the unit people in the table.',
      ' Add a heading above the table. East is 12.', ' Add a heading above the table. Add a short introduction before the table.']) {
      await assert.rejects(()=>convert([user(request+suffix)],richModel()),gcd.MissingDocumentChart);
    }
  }
});

for (const [format,kind] of [['docx','pie'],['docx','chart'],['pdf','chart']] as const) {
  const request=richRequest.replace('Word document',format==='docx'?'Word document':'PDF');
  const report=(title:string)=>convert([user(request)],richModel(richTable,{...chart(title,richRows,'pie'),kind}));
  test(format+' '+kind+' rejects a contradictory chart unit after normalization', async()=>{
    for(const label of ['Count (people)','Number of persons','Counts in people','Count (Order) / Count (votes)',
      'Counts (  BOXES )','Regional count ( % )','Count (USD)','Counts in $','Number of people by region','Number of customers','Counts in kilograms']) {
      await assert.rejects(()=>report(label),gcd.MissingDocumentChart,label);
    }
  });
  test(format+' '+kind+' preserves supported and descriptive chart titles', async()=>{
    for (const title of ['Regional results','Count (order)','Number of Orders','COUNTS IN ORDERS','Order count by region','Regional count (Orders)','Order count (2026)','Order count (by region)','Counts in January','Order count (West vs East)']) {
      const file=await report(title);
      if(format==='docx'){
        const saved=gcd.storedDocxCharts(file.bytes,true)?.[0];
        assert.equal(saved?.title,title);
        assert.equal(saved?.headers?.[1],'Count (orders)');
      } else {
        const read=await text(format,file.bytes);
        assert.ok(read.includes(title)&&read.includes('Details Region Count (orders) Share West 15 30% East 35 70%'),read);
      }
    }
  });
}

test('A plain conversion uses the printed Word title when the model repeats the filename stem', async () => {
  const rows: Rows = [['North', 51], ['South', 33], ['East', 16]];
  for (const title of ['Lantern 219', 'Harbor in July']) {
    const original = await docx(title, table(rows), chart('Survey Results', rows, 'pie'));
    const request = [user('Create a Word document with a chart.'), made(original), user(plain)];
    const wrong = model(title.replaceAll(' ', ''), table(rows), chart('Survey Results', rows));
    const converted = await convert(request, wrong);
    assert.equal((await PDFDocument.load(converted.bytes)).getTitle(), title);
    assert.equal(converted.pies, 1);
    const attached = [...request.slice(0, -1), { ...user(plain), attachments: [{}] }];
    assert.equal(await gcd.conversionSource(attached, attached), undefined);
  }
});
