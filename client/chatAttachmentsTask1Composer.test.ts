import {before} from 'node:test';
import {establishAttachmentSession} from './fixtures/attachmentStudioSession';
import {zipFixture} from '../server/fixtures/chatZipFixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test, { after } from 'node:test';
import type { ChangeEvent, InputHTMLAttributes, ReactElement } from 'react';
import { elements, harness, settle, words } from './phase2dUiHarness.ts';
import type { Attachment } from '../src/lib/zeroos/types';

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, innerHeight: 800,
  addEventListener: () => {}, removeEventListener: () => {},
} });
const [{ useZeroOS }, { Composer }] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'), import('../src/components/zeroos/Composer.tsx'),
]);
const originalReader = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: class {
  result = ''; onload?: () => void;
  readAsDataURL(file: File) { void file.arrayBuffer().then(buffer => {
    this.result = `data:${file.type};base64,${Buffer.from(buffer).toString('base64')}`; this.onload?.();
  }); }
} });
after(() => { if (originalReader) Object.defineProperty(globalThis, 'FileReader', originalReader); else Reflect.deleteProperty(globalThis, 'FileReader'); });

before(establishAttachmentSession);

function fixture() {
  useZeroOS.setState({ composerDrafts: {}, composerDraftIdentity: null, nav: 'chat', capability: 'auto', sending: false, currentId: '', reasoningChats: {} });
  const sent: Array<{ text: string; files: Attachment[] }> = [];
  const view = harness(() => Composer({ onSend: (text, files) => { sent.push({ text, files }); return true; } }));
  const input = () => elements(view.render()).find(e => e.type === 'input') as ReactElement<InputHTMLAttributes<HTMLInputElement>>;
  const send = () => elements(view.render()).find(e => e.props['aria-label'] === 'Send')!;
  const select = async (files: File[]) => {
    input().props.onChange!({ target: { files, value: '' } } as unknown as ChangeEvent<HTMLInputElement>);
    await settle();
  };
  return { view, sent, input, send, select };
}

test('Task1 preserves remaining menu actions and generic picker', () => {
 const f=fixture(); try { const text=words(f.view.render()); for(const name of ['Add document / file','Add from Library','Create image']) assert.ok(text.includes(name)); assert.ok(!text.includes('Add image')); assert.ok(!text.includes('Coding')); } finally { f.view.restore(); }
});
for(const ext of ['pdf','docx','txt','md','markdown','csv','json','html','htm']) test(`Task1 real ${ext} File retains bytes through Composer`, async()=>{
 const f=fixture();const bytes=fs.readFileSync(new URL(`./fixtures/chatAttachments/sample.${ext}`,import.meta.url));
 try { await f.select([new File([bytes],`sample.${ext}`,{type:'application/octet-stream'})]);f.send().props.onClick!();
 assert.equal(f.sent.length,1);const attachment=f.sent[0].files[0];assert.equal(attachment.kind,'file');assert.ok(attachment.dataUrl,'selected document bytes must exist');assert.deepEqual(Buffer.from(attachment.dataUrl.split(',')[1],'base64'),bytes);
 } finally {f.view.restore();}
});
for(const [name,type,content] of [['bad.bin','application/octet-stream','\0bad'],['bad.json','application/pdf','{}']]) test(`Task1 ${name} does not become a fake readable attachment`,async()=>{
 const f=fixture();try{await f.select([new File([content],name,{type})]);assert.ok(!words(f.view.render()).includes(name));assert.ok(elements(f.view.render()).some(e=>e.props.role==='status'));assert.equal(f.send().props.disabled,true);}finally{f.view.restore();}
});
test('unfinished and failed FileReader never permit fake document submission',async()=>{const saved=Object.getOwnPropertyDescriptor(globalThis,'FileReader')!;let pending:{onerror?:()=>void}|undefined;Object.defineProperty(globalThis,'FileReader',{configurable:true,value:class{onerror?:()=>void;readAsDataURL(){pending={onerror:()=>this.onerror?.()};}}});const f=fixture();try{await f.select([new File(['hello'],'held.txt',{type:'text/plain'})]);assert.equal(f.send().props.disabled,true);f.send().props.onClick!();assert.equal(f.sent.length,0);pending!.onerror!();await settle();assert.equal(f.send().props.disabled,true);assert.ok(!words(f.view.render()).includes('held.txt'));}finally{f.view.restore();Object.defineProperty(globalThis,'FileReader',saved);}});
for(const files of [Array.from({length:5},(_,i)=>new File(['x'],`doc${i}.txt`,{type:'text/plain'})),[new File([new Uint8Array(1024*1024+1)],'large.txt',{type:'text/plain'})],[new File([new Uint8Array(1024*1024)],'a.txt',{type:'text/plain'}),new File([new Uint8Array(1024*1024)],'b.txt',{type:'text/plain'}),new File(['x'],'c.txt',{type:'text/plain'})]])test('oversized/count selection creates no partial chips',async()=>{const f=fixture();try{await f.select(files);assert.equal(f.send().props.disabled,true);assert.equal(f.sent.length,0);}finally{f.view.restore();}});
test('real Library choice submits exact inactive source ID/digest without bytes',async()=>{const previous=globalThis.fetch;const source={id:'src_exact',name:'exact.txt',sha256:'a'.repeat(64),state:'inactive',availability:'available'};globalThis.fetch=async()=>new Response(JSON.stringify({ok:true,data:{sources:[source]}}),{status:200});const f=fixture();try{const dialog=elements(f.view.render()).find(e=>typeof e.props.onOpenChange==='function'&&words(e).includes('Attach an imported'))!;dialog.props.onOpenChange!(true);f.view.render();f.view.flush();await settle();const button=elements(f.view.render()).find(e=>e.type==='button'&&words(e).includes('exact.txt'))!;assert.ok(button,words(f.view.render()));button.props.onClick!();f.send().props.onClick!();assert.deepEqual(f.sent[0].files,[{id:`lib1:src_exact:${'a'.repeat(64)}`,name:'exact.txt',kind:'file'}]);}finally{globalThis.fetch=previous;f.view.restore();}});

test('Task2 real ZIP File selection retains bytes; mixed ZIP selection is refused',async()=>{const bytes=zipFixture([{name:'read.txt'}]);const f=fixture();try{await f.select([new File([bytes],'read.zip',{type:'application/zip'})]);f.send().props.onClick!();assert.equal(f.sent.length,1);assert.deepEqual(Buffer.from(f.sent[0].files[0].dataUrl!.split(',')[1],'base64'),bytes);await f.select([new File([bytes],'read.zip',{type:'application/zip'}),new File(['other'],'other.txt',{type:'text/plain'})]);assert.equal(f.send().props.disabled,true);}finally{f.view.restore();}});

for (const [name, mime] of [
  ['example.ts', 'video/mp2t'], ['component.tsx', 'application/octet-stream'], ['example.js', 'text/javascript'],
  ['script.py', 'text/x-python'], ['config.yaml', 'text/yaml'], ['query.sql', 'application/sql'],
  ['Makefile', ''], ['drawing.svg', 'image/svg+xml'],
] as const) test(`source-text Composer admits ${name} as a generic retained file card`, async () => {
  const f = fixture(); const bytes = Buffer.from('SOURCE_COMPOSER_MARKER');
  try {
    await f.select([new File([bytes], name, { type: mime })]);
    const card = elements(f.view.render()).find(e => typeof e.type === 'function' && e.type.name === 'AttachmentFileCard');
    assert.ok(card, 'pending source attachment must use the existing file card');
    f.send().props.onClick!(); assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].files[0].kind, 'file'); assert.equal(f.sent[0].files[0].name, name);
    assert.deepEqual(Buffer.from(f.sent[0].files[0].dataUrl!.split(',')[1], 'base64'), bytes);
  } finally { f.view.restore(); }
});
