import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import test from 'node:test';
import {extractDocument} from './documentExtraction.js';
const execute=promisify(execFile);
const profile={bytes:1024*1024,chars:16384,timeoutMs:10000,chat:true};
async function docx(xml:string,duplicate=false){const {stdout}=await execute('python3',['-c',`import io,zipfile,base64,sys\nb=io.BytesIO()\nwith zipfile.ZipFile(b,'w') as z:\n z.writestr('[Content_Types].xml','<Types/>')\n z.writestr('_rels/.rels','<Relationships/>')\n z.writestr('word/document.xml',sys.argv[1])\n if sys.argv[2]=='yes': z.writestr('word/document.xml',sys.argv[1])\nprint(base64.b64encode(b.getvalue()).decode())`,xml,duplicate?'yes':'no'],{maxBuffer:2*1024*1024});return Buffer.from(stdout.trim(),'base64');}
for(const xml of ['<w:document><w:p>broken','<w:document><w:p>bad</w:document>','<!DOCTYPE w:document [<!ENTITY x SYSTEM "file:///never-read">]><w:document>&x;</w:document>'])test('malformed DOCX XML '+xml.slice(0,30),async()=>assert.rejects(extractDocument(await docx(xml),'.docx',profile),/malformed|unsupported/i));
test('DOCX duplicate fixed document refused',async()=>assert.rejects(extractDocument(await docx('<w:document>text</w:document>',true),'.docx',profile),/ambiguous/));
test('DOCX XML output cap applies before markup conversion',async()=>assert.rejects(extractDocument(await docx('<w:document>'+ '<w:t/>'.repeat(45000)+'</w:document>'),'.docx',profile),/output limit/));
test('real PDF cancellation retires child and cleans its own private input',async t=>{
 const directories:string[]=[];const create=fs.mkdtemp.bind(fs);
 t.mock.method(fs,'mkdtemp',async(template:string)=>{const directory=await create(template);if(template.includes('zeroos-knowledge-extract-'))directories.push(directory);return directory;});
 const bytes=await fs.readFile(new URL('../client/fixtures/chatAttachments/sample.pdf',import.meta.url));const c=new AbortController();const pending=extractDocument(bytes,'.pdf',profile,c.signal);setTimeout(()=>c.abort(),25);await assert.rejects(pending);
 for(const directory of directories)await assert.rejects(fs.stat(directory),{code:'ENOENT'});
});
test('real PDF timeout cleans extraction',async()=>{const bytes=await fs.readFile(new URL('../client/fixtures/chatAttachments/sample.pdf',import.meta.url));await assert.rejects(extractDocument(bytes,'.pdf',{...profile,timeoutMs:1}),/time/);});
function pdf(pages:number,withText=true){const objects:string[]=['<< /Type /Catalog /Pages 2 0 R >>',`<< /Type /Pages /Kids [${Array.from({length:pages},(_,i)=>`${4+i} 0 R`).join(' ')}] /Count ${pages} >>`,'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];for(let i=0;i<pages;i++)objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${4+pages} 0 R >>`);const content=withText?'BT /F1 12 Tf 72 720 Td (readable) Tj ET':'';objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);let output='%PDF-1.4\n';const offsets=[0];for(const [i,object]of objects.entries()){offsets.push(Buffer.byteLength(output));output+=`${i+1} 0 obj\n${object}\nendobj\n`;}const xref=Buffer.byteLength(output);output+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;return Buffer.from(output);}
for(const pages of [127,128,129])test(`PDF page limit ${pages}`,async()=>{const result=extractDocument(pdf(pages),'.pdf',profile);if(pages>128)await assert.rejects(result);else assert.match(await result,/readable/);});
test('real no-text and malformed PDFs are rejected',async()=>{await assert.rejects(extractDocument(pdf(1,false),'.pdf',profile));await assert.rejects(extractDocument(Buffer.from('%PDF-1.4\nnot a document'),'.pdf',profile));});
test('Knowledge retains a larger independent extraction profile',async()=>{const text='A'.repeat(20000);assert.equal((await extractDocument(Buffer.from(text),'.txt',{bytes:25*1024*1024,chars:8000000,timeoutMs:30000})).length,20000);});
for(const prefix of ['','alt:'])test(`DOCX valid namespace alias ${prefix||'default'}`,async()=>{const declaration=prefix?'xmlns:alt':'xmlns';const xml=`<${prefix}document ${declaration}="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><${prefix}body><${prefix}p><${prefix}r><${prefix}t>Hello</${prefix}t><${prefix}br/><${prefix}t>world</${prefix}t></${prefix}r></${prefix}p></${prefix}body></${prefix}document>`;assert.equal(await extractDocument(await docx(xml),'.docx',profile),'Hello\nworld');});

test('214 Word chat extraction keeps each table label beside its own count', async()=>{
  const rows = [['Format','Count'],['Print','60'],['Digital','25'],['Audio','15']];
  const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl>'+
    rows.map(row=>'<w:tr>'+row.map(cell=>'<w:tc><w:p><w:r><w:t>'+cell+'</w:t></w:r></w:p></w:tc>').join('\n  ')+'</w:tr>').join('')+
    '</w:tbl><w:p><w:r><w:t>End</w:t></w:r></w:p></w:body></w:document>';
  const file = await docx(xml);
  assert.equal(await extractDocument(file,'.docx',profile),'Format\tCount\nPrint\t60\nDigital\t25\nAudio\t15\nEnd');
});

test('Word numeric labels stay distinct from the count column', async()=>{
  const rows = [['Format','Count'],['Print 2.0','60'],['Digital','25'],['Audio 15+','15']];
  const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl>'+
    rows.map(row=>'<w:tr>'+row.map(cell=>'<w:tc><w:p><w:r><w:t>'+cell+'</w:t></w:r></w:p></w:tc>').join('\n  ')+'</w:tr>').join('')+
    '</w:tbl><w:p><w:r><w:t>End</w:t></w:r></w:p></w:body></w:document>';
  const file = await docx(xml);
  assert.equal(await extractDocument(file,'.docx',profile),'Format\tCount\nPrint 2.0\t60\nDigital\t25\nAudio 15+\t15\nEnd');
});
