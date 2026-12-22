import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import test, { type TestContext } from 'node:test';
import { createBioVaultService } from './biovault.js';
const input = {title:'PRIVATE TITLE',originalName:'secret.txt',source:'PRIVATE SOURCE',base64:Buffer.from('PRIVATE CONTENT').toString('base64')};
async function fixture(t:TestContext) {
 const root=await fs.mkdtemp('/private/tmp/a05-legacy-');t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const vault=path.join(root,'biovault');await fs.mkdir(vault);
 await fs.writeFile(path.join(vault,'vault.json'),JSON.stringify({schemaVersion:1,body:{heightCm:null,weightKg:null},documents:[],updatedAt:null}));
 return {root,vault,service:createBioVaultService(async()=>root)};
}
test('legacy UUID, metadata snapshot and unknown files stay manual, stable and byte-preserved',async t=>{
 const f=await fixture(t);const id=randomUUID(),temp=`vault.json.${randomUUID()}.tmp`;
 const files={'vault.json':await fs.readFile(path.join(f.vault,'vault.json')), [id]:Buffer.from('PRIVATE CONTENT'),[temp]:Buffer.from(JSON.stringify({schemaVersion:1,body:{heightCm:null,weightKg:null},documents:[],updatedAt:null})),unknown:Buffer.from('PRIVATE CONTENT')};
 for(const [name,b] of Object.entries(files))await fs.writeFile(path.join(f.vault,name),b);
 const result=await f.service.legacyInventory();assert.deepEqual(await f.service.legacyInventory(),result);
 assert.equal(result.items.length,3);assert.ok(result.items.every(x=>x.category==='manual'&&!x.deletionAvailable));
 assert.ok(result.items.some(x=>x.name===id));assert.ok(result.items.some(x=>x.name===temp));
 assert.ok(!JSON.stringify(result).includes('PRIVATE CONTENT'));assert.ok(!JSON.stringify(result).includes(f.root));
 for(const [n,b] of Object.entries(files))assert.deepEqual(await fs.readFile(path.join(f.vault,n)),b);
});
test('canonical active documents remain distinct and disclose no metadata or contents',async t=>{
 const f=await fixture(t);const view=await f.service.importDocument(input);const result=await f.service.legacyInventory();
 assert.equal(result.items.find(x=>x.name===view.documents[0].id)?.category,'active');assert.ok(!JSON.stringify(result).includes('PRIVATE'));
 assert.deepEqual((await f.service.document(view.documents[0].id)).bytes,Buffer.from('PRIVATE CONTENT'));
});
test('Phase-1 namespace and owned document identity remain recovery state',async t=>{
 const f=await fixture(t),rename=fs.rename;
 const fault=t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{if(String(args[1])===path.join(f.vault,'vault.json'))throw new Error('synthetic');return rename(...args);});
 await assert.rejects(f.service.importDocument(input));fault.mock.restore();
 const [id]=await fs.readdir(path.join(f.vault,'.document-imports'));
 const result=await f.service.legacyInventory();assert.equal(result.items.find(x=>x.name===id)?.category,'pending');
 assert.equal(result.items.find(x=>x.name==='.document-imports')?.category,'pending');await assert.rejects(f.service.flush());
});
for(const kind of ['symlink','hardlink','directory','fifo'] as const)test(`${kind} is unsafe, preserved and never read`,async t=>{
 const f=await fixture(t),name=randomUUID(),file=path.join(f.vault,name),outside=path.join(f.root,'outside');await fs.writeFile(outside,'PRIVATE CONTENT');
 if(kind==='symlink')await fs.symlink(outside,file);if(kind==='hardlink')await fs.link(outside,file);if(kind==='directory')await fs.mkdir(file);if(kind==='fifo')execFileSync('/usr/bin/mkfifo',[file]);
 const before=await fs.lstat(file);const result=await f.service.legacyInventory();assert.equal(result.items.find(x=>x.name===name)?.category,'unsafe');assert.equal((await fs.lstat(file)).ino,before.ino);assert.equal(await fs.readFile(outside,'utf8'),'PRIVATE CONTENT');
});
test('malformed canonical or temporary metadata stays bounded manual review',async t=>{
 const f=await fixture(t),name=`vault.json.${randomUUID()}.tmp`;await fs.writeFile(path.join(f.vault,'vault.json'),'{');await fs.writeFile(path.join(f.vault,name),'{PRIVATE');
 const result=await f.service.legacyInventory();assert.equal(result.canonical,'unavailable');assert.equal(result.items[0].category,'manual');assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});
test('absent vault inventory creates no directory',async t=>{
 const f=await fixture(t);await fs.rm(f.vault,{recursive:true});assert.deepEqual((await f.service.legacyInventory()).items,[]);await assert.rejects(fs.stat(f.vault),{code:'ENOENT'});
});
test('inventory refuses symlinked root and bounds directory enumeration',async t=>{
 const f=await fixture(t);for(let i=0;i<513;i++)await fs.writeFile(path.join(f.vault,`extra-${i}`),'');await assert.rejects(f.service.legacyInventory(),/limit/);
 const alias=path.join(f.root,'alias');await fs.symlink(f.vault,alias);const other=createBioVaultService(async()=>alias);await assert.rejects(other.legacyInventory(),/unsafe|canonical/i);
});
test('canonical replacement during inspection refuses the stale inventory',async t=>{
 const f=await fixture(t),file=path.join(f.vault,'vault.json'),open=fs.open;let once=false;
 const hook=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const h=await open(...args);if(String(args[0])===file&&!once){once=true;await fs.rename(file,file+'.old');await fs.writeFile(file,'{}');}return h;});
 await assert.rejects(f.service.legacyInventory(),/changed/);hook.mock.restore();
});
test('inventory never opens arbitrary document payloads or traverses Health directories',async t=>{
 const f=await fixture(t),id=randomUUID();await fs.writeFile(path.join(f.vault,id),'PRIVATE CONTENT');await fs.mkdir(path.join(f.vault,'health-generations'));await fs.writeFile(path.join(f.vault,'health-generations','private'),'PRIVATE HEALTH');
 const open=fs.open;const seen:string[]=[];const hook=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{seen.push(String(args[0]));return open(...args);});
 await f.service.legacyInventory();hook.mock.restore();assert.ok(seen.every(n=>n===path.join(f.vault,'vault.json')));
});
