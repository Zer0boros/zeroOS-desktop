import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDocumentPayload } from './chatAttachmentValidation.js';
import { zipFixture } from './fixtures/chatZipFixture.js';
import { inspectArchive, readArchiveMembers } from './archiveEngine.js';
test('RAR retained bytes pass attachment admission', () => {
 assert.equal(validateDocumentPayload({ id:'r',kind:'file',name:'read.rar',dataUrl:'data:application/vnd.rar;base64,'+Buffer.from('526172211a070100','hex').toString('base64') })?.extension,'.rar');
});
test('74 ordinary ZIP entries are inventoried without the old 32-entry refusal',async()=>{
 const bytes=zipFixture(Array.from({length:74},(_,i)=>({name:`file${i}.txt`,data:Buffer.from('hello')})));const inventory=await inspectArchive(bytes);assert.equal(inventory.entries.length,74);assert.equal((await readArchiveMembers(bytes,inventory)).size,74);
});
import { extractDocument } from './documentExtraction.js';
test('JSON decoder refuses non-JSON text',async()=>{
 await assert.rejects(extractDocument(Buffer.from('not JSON'),'.json',{bytes:1048576,chars:16384,timeoutMs:1000,chat:true}),/JSON/);
});
import fs from 'node:fs/promises';
import {applyArchivePolicy,type ArchiveEntry} from './archivePolicy.js';
const fixture=(name:string)=>fs.readFile(new URL(`./fixtures/practicalArchives/${name}`,import.meta.url));
for(const n of [32,33,74,75,256,1000])test(`real common ZIP ${n} entries`,async()=>{
 const bytes=await fixture(`common-${n}.zip`);const inventory=await inspectArchive(bytes);assert.equal(inventory.entries.length,n);assert.equal((await readArchiveMembers(bytes,inventory)).size,n);
});
test('1001 entries refuse truthfully',async()=>{await assert.rejects(inspectArchive(await fixture('common-1001.zip')),/1,000/);});
for(const name of ['test_read_format_zip_zip64a.zip','test_read_format_zip_7z_deflate.zip','test_read_format_rar_windows.rar','test_read_format_rar_unicode.rar','test_read_format_rar5_stored.rar','test_read_format_rar5_compressed.rar','test_read_format_rar5_solid.rar','test_read_format_rar5_unicode.rar'])test(`genuine upstream ${name}`,async()=>{
 const bytes=await fixture(name);const inv=await inspectArchive(bytes);assert.ok(inv.entries.length);const members=await readArchiveMembers(bytes,inv);for(const [ordinal,data]of members)assert.equal(data.length,inv.entries[ordinal].size);
});
for(const name of ['test_read_format_rar4_encrypted.rar','test_read_format_rar5_encrypted.rar','test_rar_multivolume_single_file.part1.rar','test_read_format_zip_winzip_aes256.zip'])test(`refuse upstream ${name}`,async()=>{
 const bytes=await fixture(name);await assert.rejects(async()=>{const inv=await inspectArchive(bytes);await readArchiveMembers(bytes,inv);},/encrypted|password|multipart|links|special|unsupported|corrupt/i);
});
for(const name of ['../escape.txt','/abs.txt','C:/escape.txt','a/../../b.txt','a\u0001.txt'])test(`unsafe visible name ${JSON.stringify(name)}`,async()=>{await assert.rejects(inspectArchive(zipFixture([{name}])),/unsafe|unreadable/);});
for(const names of [['a.txt','A.TXT'],['é.txt','e\u0301.txt'],['ß.txt','ẞ.txt'],['a','a/x.txt']])test(`collision ${names.join(' + ')}`,async()=>{await assert.rejects(inspectArchive(zipFixture(names.map(name=>({name})))),/collision/);});
for(const mode of [0xa1ff,0x21a4,0xc1a4])test(`exposed unsafe filesystem type ${mode} is skipped`,async()=>{const bytes=zipFixture([{name:'unsafe.txt',mode}]);const inv=await inspectArchive(bytes);assert.equal(inv.entries[0].status,'unsupported');assert.match(inv.entries[0].reason!,/Link|special/);assert.equal((await readArchiveMembers(bytes,inv)).size,0);});
test('source text is selected while unsupported and nested files remain inventory-only',async()=>{
 const inv=await inspectArchive(zipFixture(['read.md','code.ts','photo.png','nested.rar'].map(name=>({name}))));assert.deepEqual(inv.entries.map(e=>e.status),['readable','readable','unsupported','unsupported']);assert.match(inv.entries[3].reason!,/Nested/);
});
test('declared expansion bounded even for unsupported files',()=>{const entries=Array.from({length:65},(_,ordinal)=>({ordinal,normalizedDisplayName:`${ordinal}.bin`,type:'file',size:1048576,encrypted:false,status:'unsupported'}as ArchiveEntry));assert.throws(()=>applyArchivePolicy(entries),/64 MiB/);});
test('actual streamed output bounded independently of declared headers',async()=>{const bytes=zipFixture([{name:'bomb.txt',bytes:Buffer.alloc(1048577,65),method:8,declared:1}]);await assert.rejects(async()=>{const inv=await inspectArchive(bytes);await readArchiveMembers(bytes,inv);},/limit|size|corrupt/);});
test('corrupt ZIP rejected',async()=>{await assert.rejects(inspectArchive(Buffer.from('PK\x03\x04broken')),/unreadable|corrupt/);});
test('corrupt RAR rejected',async()=>{await assert.rejects(inspectArchive(Buffer.from('526172211a0700','hex')),/unreadable|empty|corrupt/);});
test('cancelled and expired archive operations reject',async()=>{const bytes=zipFixture([{name:'a.txt'}]);const controller=new AbortController();controller.abort();await assert.rejects(inspectArchive(bytes,controller.signal));await assert.rejects(inspectArchive(bytes,undefined,Date.now()-1),/time/);});

test('engine-normalized backslash path is safe display metadata',async()=>{
 const inv=await inspectArchive(zipFixture([{name:'a\\b.txt'}]));assert.equal(inv.entries[0].normalizedDisplayName,'a/b.txt');
});
for(const name of ['test_read_format_zip_7z_deflate.zip','test_read_format_rar_unicode.rar','test_read_format_rar5_unicode.rar','test_read_format_rar5_symlink.rar','test_read_format_rar5_hardlink.rar'])test(`links and regular documents coexist in ${name}`,async()=>{
 const bytes=await fixture(name);const inv=await inspectArchive(bytes);
 const skipped=inv.entries.filter(e=>['symlink','hardlink','special'].includes(e.type));assert.ok(skipped.length);assert.ok(skipped.every(e=>e.status==='unsupported'&&/link|special/i.test(e.reason??'')));
 const members=await readArchiveMembers(bytes,inv);assert.ok([...members.keys()].every(index=>inv.entries[index].type==='file'));
 if(name.includes('unicode'))assert.ok(inv.entries.some(e=>/[^\x00-\x7f]/.test(e.normalizedDisplayName)&&e.type==='file'));
});
test('FIFO-normalized bytes have document-only behavior and create no FIFO',async()=>{
 const os=await import('node:os');const path=await import('node:path');const temp=os.tmpdir();
 for(const name of ['regular.zip','fifo.zip']){
  const before=new Set(await fs.readdir(temp));const bytes=await fixture(name);const inv=await inspectArchive(bytes);assert.equal(inv.entries[0].type,'file');
  const members=await readArchiveMembers(bytes,inv);assert.equal((await extractDocument(members.get(0)!,'.txt',{bytes:1048576,chars:16384,timeoutMs:1000,chat:true})),'SYNTHETIC_TYPE_BOUNDARY');
  const after=await fs.readdir(temp);for(const item of after.filter(item=>!before.has(item)&&item.startsWith('zeroos-archive-')))assert.notEqual((await fs.lstat(path.join(temp,item))).mode&0o170000,0o010000);
 }
});
test('clearly multipart attachment filename is refused before archive reading',async()=>{
 const {resolveChatAttachments}=await import('./chatAttachments.js');const bytes=await fixture('test_read_format_rar5_multiarchive.part01.rar');
 await assert.rejects(resolveChatAttachments({messageId:'m',current:true,attachments:[{id:'f',kind:'file',name:'fixture.part01.rar',dataUrl:'data:application/vnd.rar;base64,'+bytes.toString('base64')}]},undefined),/multipart|split|volume/i);
});
test('signed data descriptor is read and its document bytes checked',async()=>{
 const bytes=zipFixture([{name:'notes.txt',bytes:Buffer.from('DESCRIPTOR_DOC'),method:8,flags:8,descriptor:'signed'}]);
 const inv=await inspectArchive(bytes);assert.equal((await readArchiveMembers(bytes,inv)).get(0)?.toString(),'DESCRIPTOR_DOC');
});
test('corrupt selected CRC and compressed data never provide text',async()=>{
 for(const entry of [{name:'bad.txt',bytes:Buffer.from('real'),crc:1},{name:'bad.txt',bytes:Buffer.from('real'),method:8,compressed:Buffer.from([255,255])}]){
  const bytes=zipFixture([entry]);await assert.rejects(async()=>{const inv=await inspectArchive(bytes);await readArchiveMembers(bytes,inv);},/corrupt|unreadable|mismatch|unsupported/i);
 }
});
test('unsafe normalized Mac metadata path rejects before selection',async()=>{
 await assert.rejects(inspectArchive(zipFixture([{name:'ok.txt'},{name:'__MACOSX/../evil.txt'}])),/unsafe/);
});
test('engine-suppressed AppleDouble metadata never supplies document content',async()=>{
 const bytes=zipFixture([{name:'ok.txt'},{name:'__MACOSX/._x.txt',bytes:Buffer.from('RESOURCE_A')},{name:'__macosx/._X.txt',bytes:Buffer.from('RESOURCE_B')}]);
 const inv=await inspectArchive(bytes);assert.ok(inv.entries.every(e=>e.normalizedDisplayName==='ok.txt'||e.status==='unsupported'));
 const members=await readArchiveMembers(bytes,inv);assert.equal(members.size,1);assert.equal(members.get(0)?.toString(),'ZIP_MEMBER_MARKER');
});
test('archive admission keeps compressed upload at one MiB',()=>{
 const bytes=Buffer.alloc(1048577);assert.throws(()=>validateDocumentPayload({id:'too-large',kind:'file',name:'big.zip',dataUrl:'data:application/zip;base64,'+bytes.toString('base64')}),/1 MiB/);
});
for(const name of ['test_read_format_rar5_compressed.rar','test_read_format_rar5_solid.rar'])test(`genuine ${name} compressed bytes stream by ordinal`,async()=>{
 const bytes=await fixture(name);const inventory=await inspectArchive(bytes);
 // Binary members are intentionally unsupported documents; this probes only the engine's bounded ordinal stream.
 for(const entry of inventory.entries)if(entry.type==='file')entry.status='readable';
 const members=await readArchiveMembers(bytes,inventory);assert.ok(members.size>0);
 for(const [ordinal,content]of members)assert.equal(content.length,inventory.entries[ordinal].size);
});
