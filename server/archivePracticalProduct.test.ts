import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inspectArchive, readArchiveMembers } from './archiveEngine.js';
import { resolveChatAttachments, budgetAttachmentContext } from './chatAttachments.js';
import { CHAT_DOCUMENT_LIMITS as L } from '../shared/contracts/chatAttachments.js';
import { zipFixture } from './fixtures/chatZipFixture.js';
import { preservedMacZip, syntheticMacZip } from './fixtures/macZipFixture.js';
const execute=promisify(execFile);
const profile=(bytes:Buffer,name='documents.zip')=>({messageId:'current',current:true,attachments:[{id:'archive',name,kind:'file' as const,dataUrl:`data:${name.endsWith('.rar')?'application/vnd.rar':'application/zip'};base64,${bytes.toString('base64')}`}]});
const fixture=(name:string)=>fs.readFile(new URL(`./fixtures/practicalArchives/${name}`,import.meta.url));
for(const [name,producer] of [['preserved synthetic ditto acceptance',preservedMacZip],['synthetic Finder-style metadata',syntheticMacZip]] as const)test(`${name} reads documents and excludes AppleDouble`,async()=>{
 const records=await resolveChatAttachments(profile(producer()),undefined);const available=records.filter(r=>r.sourceType==='zip-member'&&r.availability==='available');
 assert.equal(available.length,2);assert.match(available.map(r=>r.text).join(' '),/lantern/);assert.match(available.map(r=>r.text).join(' '),/saffron/);
 assert.ok(records.filter(r=>r.memberName?.startsWith('__MACOSX/')).every(r=>r.text===undefined));
});
test('real ditto-produced ZIP reads regular text and skips resource metadata',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-ditto-source-'));try{
  const source=path.join(dir,'folder');await fs.mkdir(source);await fs.writeFile(path.join(source,'notes.txt'),'DITTO_DOC_MARKER');
  const archive=path.join(dir,'archive.zip');await execute('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',source,archive]);
  const bytes=await fs.readFile(archive);const records=await resolveChatAttachments(profile(bytes),undefined);
  assert.ok(records.some(r=>r.text?.includes('DITTO_DOC_MARKER')));assert.equal(records[0].sourceType,'archive-inventory');
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('all supported member document types use the shared extractor',async()=>{
 const ext=['pdf','docx','txt','md','markdown','csv','json','html','htm'];
 const entries=await Promise.all(ext.map(async extension=>({name:`sample.${extension}`,bytes:await fs.readFile(new URL(`../client/fixtures/chatAttachments/sample.${extension}`,import.meta.url))})));
 const records=await resolveChatAttachments(profile(zipFixture(entries)),undefined);const found=records.filter(r=>r.availability==='available'&&r.memberName);
 assert.deepEqual(found.map(r=>r.memberName),ext.map(x=>`sample.${x}`));for(const r of found)assert.match(r.text!,/ZEROOS_DOCUMENT_COBALT_7421/);
});
for(const name of ['test_read_format_rar_windows.rar','test_read_format_rar5_stored.rar'])test(`RAR product read ${name}`,async()=>{
 const bytes=await fixture(name);const records=await resolveChatAttachments(profile(bytes,'normal.rar'),undefined);
 assert.equal(records[0].sourceType,'archive-inventory');assert.ok(records.some(r=>r.availability==='available'&&r.memberName?.endsWith('.txt')));
});
test('malformed supported member is skipped with truthful reason while safe text remains',async()=>{
 const bytes=zipFixture([{name:'good.txt',bytes:Buffer.from('SAFE_CONTENT')},{name:'bad.pdf',bytes:Buffer.from('not PDF')}]);
 const records=await resolveChatAttachments(profile(bytes),undefined);assert.ok(records.some(r=>r.text==='SAFE_CONTENT'));
 const bad=records.find(r=>r.memberName==='bad.pdf')!;assert.equal(bad.availability,'skipped');assert.match(bad.reason!,/PDF/);
});
test('binary executable named TXT and invalid JSON are skipped, not executed',async()=>{
 const bytes=zipFixture([{name:'good.txt',bytes:Buffer.from('SAFE')},{name:'program.txt',bytes:Buffer.from([0,1,2,3])},{name:'invalid.json',bytes:Buffer.from('no JSON')}]);
 const records=await resolveChatAttachments(profile(bytes),undefined);assert.equal(records.filter(r=>r.availability==='available'&&r.memberName).length,1);
 assert.deepEqual(records.filter(r=>r.availability==='skipped').map(r=>r.memberName),['program.txt','invalid.json']);
});
test('truthful inventory and token budget preserve omission counts',async()=>{
 const bytes=zipFixture(Array.from({length:74},(_,i)=>({name:`doc${i}.txt`,bytes:Buffer.from(`Document ${i} CONTENT`)})));
 const records=await resolveChatAttachments(profile(bytes),undefined);assert.equal(records[0].inventory?.total,74);
 const encoded=await budgetAttachmentContext(profile(bytes),records,9000,async text=>Math.ceil(text.length/4));
 const projected=JSON.parse(encoded.split('\nATTACHMENT_DATA_V1\n')[1]);assert.equal(projected[0].inventory.total,74);assert.ok(projected[0].inventory.omitted>0||projected[0].inventory.inventoryOmitted>0);
 assert.ok(projected.every((r:{availability:string;text?:string})=>r.availability!=='omitted'||r.text===undefined));
});
test('backend missing fails truthfully without touching repository tooling',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-backend-missing-'));
 try {
  await fs.mkdir(path.join(dir,'server'));
  for(const name of ['archiveEngine.ts','archivePolicy.ts','documentExtraction.ts'])await fs.copyFile(new URL(`./${name}`,import.meta.url),path.join(dir,'server',name));
  await fs.mkdir(path.join(dir,'shared/contracts'),{recursive:true});
  await fs.copyFile(new URL('../shared/contracts/chatAttachments.ts',import.meta.url),path.join(dir,'shared/contracts/chatAttachments.ts'));
  await fs.copyFile(new URL('./archiveEngine.lock.json',import.meta.url),path.join(dir,'server/archiveEngine.lock.json'));
  const {pathToFileURL}=await import('node:url');
  const isolated=await import(pathToFileURL(path.join(dir,'server/archiveEngine.ts')).href) as {inspectArchive:(bytes:Buffer)=>Promise<unknown>};
  await assert.rejects(isolated.inspectArchive(zipFixture([{name:'good.txt'}])),/backend.*identity/i);
 } finally {await fs.rm(dir,{recursive:true,force:true});}
});
test('136661-byte, 74-entry owner-class ZIP yields names and safe document content',async()=>{
 const bytes=await fixture('owner-class-74.zip');assert.equal(bytes.length,136661);const records=await resolveChatAttachments(profile(bytes),undefined);
 assert.equal(records[0].inventory?.total,74);assert.equal(records[0].inventory?.unsupported,72);assert.ok(records.some(r=>r.text?.includes('USEFUL_DOCUMENT_MARKER')));
 const envelope=await budgetAttachmentContext(profile(bytes),records,16000,async text=>Math.ceil(text.length/4));assert.match(envelope,/"total":74/);
});
test('1,000-entry archive retains exact counts with bounded contextual members',async()=>{
 const bytes=await fixture('common-1000.zip');const records=await resolveChatAttachments(profile(bytes),undefined);
 assert.equal(records[0].inventory?.total,1000);assert.ok(records.length<=101);assert.ok(records[0].inventory?.omitted || records[0].inventory?.inventoryOmitted);
});
test('renamed first RAR volume cannot invent incomplete document or open companion file',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-volume-proof-'));try{
  const companion=path.join(dir,'other.part2.rar');await fs.writeFile(companion,'COMPANION_MUST_NOT_BE_READ');
  const bytes=await fixture('test_rar_multivolume_single_file.part1.rar');
  await assert.rejects(resolveChatAttachments(profile(bytes,'renamed.rar'),undefined),/incomplete|multipart|corrupt|unsupported|unreadable/i);
  assert.equal(await fs.readFile(companion,'utf8'),'COMPANION_MUST_NOT_BE_READ');
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('RAR5 first volume with no readable regular document never fabricates content',async()=>{
 const bytes=await fixture('test_read_format_rar5_multiarchive.part01.rar');
 const records=await resolveChatAttachments(profile(bytes,'renamed.rar'),undefined);
 assert.equal(records[0].inventory?.total,1);assert.ok(records.every(r=>r.text===undefined));
});
test('oversized extracted text is counted as omitted without hiding a safe sibling',async()=>{
 const bytes=zipFixture([{name:'long.txt',bytes:Buffer.from('A'.repeat(L.textChars + 1))},{name:'short.txt',bytes:Buffer.from('SHORT_MARKER')}]);
 const records=await resolveChatAttachments(profile(bytes),undefined);
 assert.equal(records.find(r=>r.memberName==='long.txt')?.availability,'omitted');assert.equal(records[0].inventory?.omitted,1);
 assert.ok(records.some(r=>r.text==='SHORT_MARKER'));
});
test('offline provisioning verifies pinned artifacts before installing helper',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-provision-proof-'));try{
  const bundle=path.join(dir,'bundle');const target=path.join(dir,'target');await fs.mkdir(bundle);await fs.mkdir(path.join(target,'server'),{recursive:true});
  const {createHash}=await import('node:crypto');const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
  await fs.writeFile(path.join(bundle,'archive-helper'),'synthetic helper');await fs.writeFile(path.join(bundle,'libarchive.a'),'synthetic library');await fs.writeFile(path.join(bundle,'libarchive-3.8.9.tar.xz'),'synthetic source');
  await fs.writeFile(path.join(target,'server/archiveEngine.lock.json'),JSON.stringify({version:'3.8.9',helperSha256:sha(await fs.readFile(path.join(bundle,'archive-helper'))),librarySha256:sha(await fs.readFile(path.join(bundle,'libarchive.a'))),sourceSha256:sha(await fs.readFile(path.join(bundle,'libarchive-3.8.9.tar.xz')))}));
  const script=new URL('../scripts/provision-archive-engine.mjs',import.meta.url).pathname;
  await execute(process.execPath,[script,bundle,target]);
  assert.deepEqual(await fs.readFile(path.join(target,'runtime/tools/archive/libarchive-3.8.9-arm64/archive-helper')),await fs.readFile(path.join(bundle,'archive-helper')));
  await fs.writeFile(path.join(bundle,'archive-helper'),'corrupt');
  await assert.rejects(execute(process.execPath,[script,bundle,target]),/hash|identity/i);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('genuine compressed RAR4 reads a text document while skipping its link',async()=>{
 const bytes=await fixture('test_read_format_rar_compress_normal.rar');const records=await resolveChatAttachments(profile(bytes,'compressed.rar'),undefined);
 assert.ok(records.some(r=>r.availability==='available'&&r.memberName?.endsWith('test.txt')&&r.text));
 assert.ok(records.some(r=>r.availability==='skipped'&&/link/i.test(r.reason??'')));
});
test('genuine Unicode RAR5 reads text and skips exposed links',async()=>{
 const bytes=await fixture('test_read_format_rar5_unicode.rar');const records=await resolveChatAttachments(profile(bytes,'unicode.rar'),undefined);
 assert.ok(records.some(r=>r.availability==='available'&&r.memberName==='👋🌎.txt'));
 assert.ok(records.some(r=>r.availability==='skipped'&&r.memberName?.includes('𝒮𝓎𝓂𝒷𝑜𝓁𝒾𝒸')));
});
