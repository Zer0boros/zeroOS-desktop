import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {PDFDocument} from 'pdf-lib';

// This suite only creates its own private synthetic home under the system temp volume.
const directory = await fs.mkdtemp('/private/tmp/zeroos-knowledge-69202-test-');
const saved = {...process.env};
Object.assign(process.env, {
  HOME: directory, TMPDIR: directory, XDG_CONFIG_HOME: path.join(directory, 'config'),
  XDG_DATA_HOME: path.join(directory, 'data'), XDG_CACHE_HOME: path.join(directory, 'cache'),
  ZEROOS_RECALL_EMBEDDING_MODEL_DIR: path.join(directory, 'missing-model'),
});
const knowledge = await import('./knowledge.js');
const config = await import('./config.js');
const pdf = (name: string) => ({name: name+'.pdf', base64: Buffer.from('%PDF- synthetic '+name).toString('base64')});
const text = (name: string, content: string) => ({name, base64: Buffer.from(content).toString('base64')});
const policy = 'Staff must keep purchase receipts for seven years after reimbursement.';

test('Vision numeric table rows keep each quantity and price together; paragraph columns retain their native order', async () => {
  const script = await fs.readFile(new URL('./knowledgePdfPages.jxa',import.meta.url),'utf8');
  type Line = {text:string;x:number;y:number;height:number};
  const order = vm.runInNewContext(script+'\norderTableRows', {ObjC:{import:()=>{}}}) as (cells:Line[])=>string[];
  const cell=(text:string,x:number,y:number)=>({text,x,y,height:0.02});
  const columns=[cell('Washers',0.1,0.9),cell('Pins',0.1,0.8),cell('EUR 2,70',0.7,0.901),cell('GBP 3.65',0.7,0.8)];
  assert.deepEqual(Array.from(order(columns)), ['Washers | EUR 2,70','Pins | GBP 3.65']);
  const prose=columns.map((c,i)=>({...c,text:['Paragraph','continues.','Another','paragraph.'][i]}));
  assert.deepEqual(Array.from(order(prose)),prose.map(c=>c.text));
});

test('native PDFKit distinguishes a real digital page from the identical text over a scan', {skip:process.platform!=='darwin'}, async () => {
  const pdf = await PDFDocument.create();
  const image=await pdf.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAC0lEQVR4nGNgQAYAAA4AAamRc7EAAAAASUVORK5CYII=','base64'));
  for (const scan of [false,true]) {
    const page=pdf.addPage([400,600]);
    if (scan) page.drawImage(image,{x:15,y:80,width:360,height:420});
    page.drawText('Supplier invoice page one',{x:20,y:15});
  }
  const file=path.join(directory,'letterhead.pdf');
  await fs.writeFile(file,await pdf.save());
  const result=await promisify(execFile)('/usr/bin/osascript',['-l','JavaScript',
    fileURLToPath(new URL('./knowledgePdfPages.jxa',import.meta.url)),file,'text','80000'],{timeout:10000});
  assert.deepEqual(JSON.parse(result.stdout),[
    {text:'Supplier invoice page one',graphics:false},{text:'Supplier invoice page one',graphics:true},
  ]);
});

test.beforeEach(async () => {
  knowledge.setKnowledgeTestHooksForTests({});
  for (const source of (await knowledge.listSources()).sources) await knowledge.removeSource(source.id);
});
test.after(async () => {
  knowledge.setKnowledgeTestHooksForTests({});
  await knowledge.flushKnowledgeWrites();
  for (const key of ['HOME','TMPDIR','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','ZEROOS_RECALL_EMBEDDING_MODEL_DIR']) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await fs.rm(directory, {recursive: true, force: true});
});

test('numbered page evidence resists printed page-marker text and records partial extraction on reindex', async () => {
  let price = '2,70';
  knowledge.setKnowledgeTestHooksForTests({ pdfPages: async () => [
    {page: 1, text: '--- PAGE 92 ---\nThe earlier quote was for 12 brass washers.', method: 'text'},
    {page: 2, text: 'Șaibă de alamă | 14 bucăți | '+price+' EUR / bucată', method: 'ocr'},
    {page: 3, text: '', method: 'unreadable'},
  ]});
  const imported = await knowledge.importSource(pdf('quote'));
  assert.deepEqual(imported.pdfReading, {version: 1, pages: 3, unreadable: [3]});
  assert.equal((await knowledge.retrieve('earlier brass washers')).sources[0]?.page, 1);
  const evidence = (await knowledge.retrieve('14 bucăți alamă')).sources[0];
  assert.equal(evidence?.page, 2);
  assert.equal(evidence.sha256, imported.sha256);
  assert.match(evidence.excerpt, /2,70 EUR/);
  const duplicate = await knowledge.importSource(pdf('quote'));
  assert.equal(duplicate.id, imported.id);
  price = '3,15';
  await knowledge.reindexAll();
  assert.match((await knowledge.retrieve('14 bucăți alamă')).sources[0]?.excerpt ?? '', /3,15 EUR/);
});

test('semantic-only match retains exact source evidence; unavailable model keeps exact keywords', async () => {
  const row = await knowledge.importSource(text('policy.txt', policy));
  const query = 'How long should employees retain proof of payment?';
  const lexical = await knowledge.retrieve(query);
  assert.equal(lexical.sources.length, 0);
  assert.equal(lexical.searchMode, undefined, 'a miss discloses no search or Library details');
  assert.equal((await knowledge.retrieve('purchase receipts')).sources[0]?.sourceId, row.id);
  knowledge.setKnowledgeTestHooksForTests({semanticScores: async (_root, q, chunks) => {
    assert.equal(q, query);
    return {evaluated: chunks.length, scores: new Map(chunks.map(c => [c.id, c.text === policy ? .89 : .12]))};
  }});
  const r = await knowledge.retrieve(query);
  assert.equal(r.searchMode, 'hybrid');
  assert.equal(r.sources[0]?.excerpt, policy);
  assert.equal(r.sources[0]?.sha256, row.sha256);
  assert.equal(r.sources[0]?.sourceId, row.id);
  assert.ok(r.context.includes(policy));
});

test('revocation during ranking rejects stale evidence; turning it back on cannot revive that receipt', async () => {
  const row = await knowledge.importSource(text('receipt-policy.txt', policy));
  let changed = false;
  knowledge.setKnowledgeTestHooksForTests({semanticScores: async (_root, _q, chunks) => {
    if (!changed) {
      changed = true;
      await knowledge.setSourceActive(row.id, false);
      await knowledge.setSourceActive(row.id, true);
    }
    return {evaluated: chunks.length, scores: new Map(chunks.map(c => [c.id, 1]))};
  }});
  await assert.rejects(knowledge.retrieve('purchase receipts'), knowledge.KnowledgeStaleCommitError);
  const current = await knowledge.retrieve('purchase receipts');
  assert.equal(current.sources[0]?.sourceId, row.id);
  await knowledge.setSourceActive(row.id, false);
  await assert.rejects(current.verify!(), knowledge.KnowledgeStaleCommitError);
  assert.deepEqual((await knowledge.retrieve('purchase receipts')).sources, []);
});

test('replaced and removed bytes invalidate held page receipts; explicit reimport creates a new identity', async () => {
  const row = await knowledge.importSource(text('receipts.txt', policy));
  const held = await knowledge.retrieve('purchase receipts');
  await fs.writeFile(row.originalPath, policy.replace('seven','three'));
  await assert.rejects(held.verify!(), knowledge.KnowledgeStaleCommitError);
  await knowledge.reindexAll();
  const revised = await knowledge.retrieve('purchase receipts');
  assert.match(revised.sources[0]?.excerpt ?? '', /three years/);
  assert.notEqual(revised.sources[0]?.sha256, row.sha256);
  await knowledge.removeSource(row.id);
  await assert.rejects(revised.verify!(), knowledge.KnowledgeStaleCommitError);
  const again = await knowledge.importSource(text('receipts.txt', policy));
  assert.notEqual(again.id, row.id);
});

test('device-bound lookup never starts a Mac-configured semantic worker and returns only eligible shared sources', async () => {
  const source = await knowledge.importSource(text('policy.txt', policy));
  knowledge.setKnowledgeTestHooksForTests({semanticScores: async () => assert.fail('crossed bound root')});
  const root = (await config.readConfig()).dataRoot;
  const r = await knowledge.retrieve('purchase receipts', 4, {}, {root});
  assert.equal(r.sources[0]?.sourceId, source.id);
  assert.equal(r.searchMode, 'keyword');
  await r.verify!();
  await knowledge.removeSource(source.id);
  await assert.rejects(r.verify!(), knowledge.KnowledgeStaleCommitError);
});

test('revoking a source during page extraction interrupts reindex publication', async () => {
  const fakePages = [{page: 1, text: 'The controlled supplier quotation lists twelve items.', method: 'ocr' as const}];
  knowledge.setKnowledgeTestHooksForTests({pdfPages: async () => fakePages});
  const row = await knowledge.importSource(pdf('slow'));
  knowledge.setKnowledgeTestHooksForTests({
    pdfPages: async () => fakePages,
    afterPreparation: async e => { if (e.operation === 'reindex') await knowledge.setSourceActive(row.id, false); },
  });
  await assert.rejects(knowledge.reindexAll(), knowledge.KnowledgeStaleCommitError);
  assert.equal((await knowledge.retrieve('supplier quotation')).sources.length, 0);
});

test('a revoke arriving inside an admitted final write settles after that write and blocks the next one', async () => {
  const source = await knowledge.importSource(text('queue.txt',policy)), result = await knowledge.retrieve('purchase receipts');
  let markEntered!: () => void, finishWrite!: () => void;
  const entered = new Promise<void>(resolve=>{markEntered=resolve;});
  const finish = new Promise<void>(resolve=>{finishWrite=resolve;});
  const events: string[]=[];
  const writing=knowledge.withKnowledgePublication(async()=>{
    await result.verify!(); markEntered();
    await finish;
    await result.verify!();
    events.push('write');
  });
  await entered;
  const revoking=knowledge.setSourceActive(source.id,false).then(()=>{events.push('revoke');});
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.deepEqual(events,[]);
  finishWrite();
  await Promise.all([writing,revoking]);
  assert.deepEqual(events,['write','revoke']);
  await assert.rejects(knowledge.withKnowledgePublication(result.verify!), knowledge.KnowledgeStaleCommitError);
});

test('a historical PDF opts into scanned text only on explicit reimport of that same file', async () => {
  let reads = 0;
  knowledge.setKnowledgeTestHooksForTests({pdfPages: async () => {
    reads++;
    return [{page: 1, text: 'Supplier offers four brass washers.', method: 'text'},
      {page: 2, text: 'The revised invoice offers fourteen copper washers.', method: 'ocr'}];
  }});
  const input = pdf('legacy'), row = await knowledge.importSource(input);
  const file = path.join((await config.readConfig()).dataRoot,'knowledge/index.json');
  const store = JSON.parse(await fs.readFile(file,'utf8')) as {sources: {id:string;pdfReading?:unknown}[];chunks:{sourceId:string;page?:number}[]};
  delete store.sources.find(s=>s.id===row.id)!.pdfReading;
  store.chunks = store.chunks.filter(c=>!(c.sourceId===row.id && c.page===2));
  await fs.writeFile(file, JSON.stringify(store));
  assert.equal((await knowledge.importSource(input)).pdfReading, undefined);
  assert.equal(reads, 1);
  assert.deepEqual((await knowledge.retrieve('fourteen copper')).sources, []);
  const renewed = await knowledge.importSource({...input, includeScannedPages: true});
  assert.equal(renewed.id, row.id);
  assert.equal(renewed.sha256, row.sha256);
  assert.equal(renewed.pdfReading?.pages, 2);
  assert.equal(reads, 2);
  assert.equal((await knowledge.retrieve('fourteen copper')).sources[0]?.page, 2);
});
