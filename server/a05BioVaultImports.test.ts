import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { PathLike } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { fork, execFileSync } from 'node:child_process';
import { inventory } from './relocationValidation.js';
import { createBioVaultImport, stageBioVaultImport } from './biovaultImports.js';
import { createHash } from 'node:crypto';
import { createBioVaultService } from './biovault.js';

const bytes = Buffer.from('Synthetic A05 document; no health information.\n');
const input = { title: 'Synthetic', originalName: 'fixture.txt', source: 'Synthetic test', base64: bytes.toString('base64') };
async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'a05-pending-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, vault: path.join(root, 'biovault'), service: createBioVaultService(async () => root) };
}

test('metadata failure retains import ownership, blocks flush and recovers exactly once', async (t) => {
  const {root, vault, service} = await fixture(t);
  const rename = fs.rename;
  const fault = t.mock.method(fs, 'rename', async (from: PathLike, to: PathLike) => {
    if (String(to) === path.join(vault, 'vault.json')) throw new Error('synthetic metadata failure');
    return rename(from, to);
  });
  await assert.rejects(service.importDocument(input), /synthetic/);
  fault.mock.restore();
  assert.ok((await fs.readdir(vault)).includes('.document-imports'), 'promoted bytes require durable import custody');
  await assert.rejects(service.flush(), /recovery|custody|pending/i);
  const restarted = createBioVaultService(async () => root);
  await restarted.recoverImports();
  await restarted.recoverImports();
  const view = await restarted.status();
  assert.equal(view.documents.length, 1);
  assert.deepEqual((await restarted.document(view.documents[0].id)).bytes, bytes);
  await restarted.flush();
});

test('same operation retry is idempotent while intentional equal-content imports remain separate', async (t) => {
  const {service} = await fixture(t);
  const importRequestId = randomUUID();
  await service.importDocument({...input, importRequestId});
  await service.importDocument({...input, importRequestId});
  assert.equal((await service.status()).documents.length, 1);
  await assert.rejects(service.importDocument({...input, title: 'Different', importRequestId}), /identity|retry|conflict/i);
  await service.importDocument(input);
  assert.equal((await service.status()).documents.length, 2);
});

async function retained(t: TestContext, initialVault = false) {
  const f=await fixture(t);
  if(initialVault)await f.service.saveBody({heightCm:180});
  const rename=fs.rename;
  const fault=t.mock.method(fs,'rename',async(from: PathLike,to: PathLike)=>{if(String(to)===path.join(f.vault,'vault.json'))throw new Error('synthetic metadata failure');return rename(from,to);});
  const importRequestId=randomUUID();
  await assert.rejects(f.service.importDocument({...input,importRequestId}),/synthetic/);fault.mock.restore();
  const [id]=await fs.readdir(path.join(f.vault,'.document-imports'));
  const directory=path.join(f.vault,'.document-imports',id);
  return {...f,id,directory,importRequestId,intent:path.join(directory,'intent.json')};
}

test('intent file and its directory are synced before any payload is opened',async(t)=>{
  const f=await fixture(t);const open=fs.open;let intentSynced=false, directorySynced=false,observed=false;
  const spy=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
    const name=String(args[0]);
    if(path.basename(name)==='payload' && !observed){
      observed=true;assert.ok(intentSynced&&directorySynced);
      const intent=JSON.parse(await fs.readFile(path.join(path.dirname(name),'intent.json'),'utf8'));
      assert.equal(intent.document.bytes,bytes.length);assert.ok(!('body' in intent));assert.ok(!('base64' in intent));
      assert.equal((await fs.stat(path.join(path.dirname(name),'intent.json'))).mode&0o777,0o600);
      assert.equal((await fs.stat(path.dirname(name))).mode&0o777,0o700);
    }
    const h=await open(...args),sync=h.sync.bind(h);
    h.sync=async()=>{await sync();if(path.basename(name)==='intent.json')intentSynced=true;else if(intentSynced&&name.includes('.document-imports/')&&!path.extname(name))directorySynced=true;};return h;
  });
  await f.service.importDocument(input);spy.mock.restore();assert.ok(observed);
});

test('invalid request creates neither intent nor payload',async(t)=>{
  const f=await fixture(t);
  for(const value of [{...input,base64:'!!'},{...input,title:''},{...input,importRequestId:'../escape'}])await assert.rejects(f.service.importDocument(value));
  assert.deepEqual(await fs.readdir(f.root),[]);
});

for(const boundary of ['write','sync'] as const)test(`intent ${boundary} failure cannot create document payload`,async(t)=>{
  const f=await fixture(t),open=fs.open;
  const fault=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
    const h=await open(...args);
    if(path.basename(String(args[0]))==='intent.json'){
      if(boundary==='sync')h.sync=async()=>{throw new Error('synthetic intent sync failure');};
      else {const write=h.writeFile.bind(h);h.writeFile=async()=>{await write('{');throw new Error('synthetic intent write failure');};}
    }return h;
  });
  await assert.rejects(f.service.importDocument(input),/synthetic/);fault.mock.restore();
  assert.deepEqual((await fs.readdir(f.vault)).filter(n=>/^[a-f0-9-]{36}$/.test(n)),[]);
  const [id]=await fs.readdir(path.join(f.vault,'.document-imports'));
  assert.deepEqual(await fs.readdir(path.join(f.vault,'.document-imports',id)),['intent.json']);
  await assert.rejects(f.service.flush());
});

test('exclusive final creation failure leaves a complete recoverable stage',async(t)=>{
  const f=await fixture(t),open=fs.open;
  const fault=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
    if(path.dirname(String(args[0]))===f.vault&&/^[a-f0-9-]{36}$/.test(path.basename(String(args[0]))))throw new Error('synthetic promotion failure');return open(...args);
  });
  await assert.rejects(f.service.importDocument(input),/synthetic/);fault.mock.restore();
  const [id]=await fs.readdir(path.join(f.vault,'.document-imports'));
  assert.deepEqual(await fs.readFile(path.join(f.vault,'.document-imports',id,'payload')),bytes);
  await createBioVaultService(async()=>f.root).recoverImports();
  assert.equal((await f.service.status()).documents.length,1);
});

for(const kind of ['missing','partial'] as const)test(`${kind} pending payload stays non-serving and unresolved`,async(t)=>{
  const f=await fixture(t),open=fs.open;
  const fault=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
    if(path.basename(String(args[0]))==='payload'&&kind==='missing')throw new Error('synthetic missing payload');
    const h=await open(...args);
    if(path.basename(String(args[0]))==='payload'&&kind==='partial'){const write=h.writeFile.bind(h);h.writeFile=async()=>{await write(bytes.subarray(0,4));throw new Error('synthetic partial payload');};}return h;
  });
  await assert.rejects(f.service.importDocument(input),/synthetic/);fault.mock.restore();
  const before=await inventory(f.root);const restart=createBioVaultService(async()=>f.root);
  assert.equal((await restart.status()).documents.length,0);
  await assert.rejects(restart.recoverImports(),/recovery/);
  await assert.rejects(restart.flush());
  assert.deepEqual(await inventory(f.root),before);
});

test('metadata rename followed by sync failure never deletes canonical bytes',async(t)=>{
  const f=await fixture(t),rename=fs.rename,open=fs.open;let renamed=false;
  const renameSpy=t.mock.method(fs,'rename',async(a: PathLike,b: PathLike)=>{await rename(a,b);if(String(b)===path.join(f.vault,'vault.json'))renamed=true;});
  const fault=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const h=await open(...args);if(renamed&&String(args[0])===f.vault)h.sync=async()=>{throw new Error('synthetic post-rename sync failure');};return h;});
  await assert.rejects(f.service.importDocument(input),/synthetic/);fault.mock.restore();renameSpy.mock.restore();
  const restart=createBioVaultService(async()=>f.root),doc=(await restart.status()).documents[0];assert.ok(doc);
  assert.deepEqual((await restart.document(doc.id)).bytes,bytes);
  await assert.rejects(restart.flush(),/recovery/);
  await restart.recoverImports();assert.equal((await restart.status()).documents.length,1);
});

for(const boundary of ['payload','empty-directory'] as const)test(`retirement failure at ${boundary} retains recoverable completion`,async(t)=>{
  const f=await fixture(t);const unlink=fs.unlink,rmdir=fs.rmdir;
  const fault=boundary==='payload'?t.mock.method(fs,'unlink',async(file: PathLike)=>{if(path.basename(String(file))==='payload')throw new Error('synthetic retirement failure');return unlink(file);}):t.mock.method(fs,'rmdir',async(file: PathLike)=>{if(String(file).includes('.document-imports/'))throw new Error('synthetic retirement failure');return rmdir(file);});
  await assert.rejects(f.service.importDocument(input),/synthetic/);fault.mock.restore();
  const restart=createBioVaultService(async()=>f.root);assert.equal((await restart.status()).documents.length,1);await assert.rejects(restart.flush());
  await restart.recoverImports();await restart.recoverImports();await restart.flush();assert.equal((await restart.status()).documents.length,1);
});

test('recovery merges latest canonical records and serializes all vault writers',async(t)=>{
  const f=await retained(t,true);
  const current=JSON.parse(await fs.readFile(path.join(f.vault,'vault.json'),'utf8'));current.body.heightCm=171;current.updatedAt='2026-09-23T00:00:00Z';
  await fs.writeFile(path.join(f.vault,'vault.json'),JSON.stringify(current));
  await assert.rejects(f.service.saveBody({heightCm:190}),/recovery/);
  const restart=createBioVaultService(async()=>f.root);
  await Promise.all([restart.recoverImports(),restart.saveWeight({weightKg:75,date:'2026-09-23',measurementId:'synthetic-weight'}),restart.recordAppleWeights([{id:'synthetic-apple',source:'apple_health',precision:'date',date:'2026-09-24',kg:76}])]);
  const status=await restart.status();assert.equal(status.body.heightCm,171);assert.equal(status.body.weightKg,76);assert.equal(status.documents.length,1);assert.equal(status.measurements.length,1);
});

test('retry of retained operation cannot allocate another document',async(t)=>{
  const f=await retained(t);const before=await inventory(f.root);
  await assert.rejects(f.service.importDocument({...input,importRequestId:f.importRequestId}),/recovery/);
  assert.deepEqual(await inventory(f.root),before);
  await f.service.recoverImports();await f.service.importDocument({...input,importRequestId:f.importRequestId});
  assert.equal((await f.service.status()).documents.length,1);
});

for(const change of ['version','traversal','extra','corrupt'] as const)test(`invalid intent ${change} preserves evidence and fails closed`,async(t)=>{
  const f=await retained(t);const v=JSON.parse(await fs.readFile(f.intent,'utf8'));
  if(change==='version')v.version=2;if(change==='traversal')v.final='../outside';if(change==='extra')v.body={weightKg:77};
  await fs.writeFile(f.intent,change==='corrupt'?'{':JSON.stringify(v));
  const before=await inventory(f.root);await assert.rejects(createBioVaultService(async()=>f.root).recoverImports());assert.deepEqual(await inventory(f.root),before);
});

for(const kind of ['symlink','hardlink','directory','fifo'] as const)test(`${kind} pending control cannot gain recovery authority`,async(t)=>{
  const f=await retained(t);const original=await fs.readFile(f.intent);await fs.unlink(f.intent);
  const outside=path.join(f.root,'synthetic-outside');await fs.writeFile(outside,original);
  if(kind==='symlink')await fs.symlink(outside,f.intent);
  if(kind==='hardlink')await fs.link(outside,f.intent);
  if(kind==='directory')await fs.mkdir(f.intent);
  if(kind==='fifo')execFileSync('/usr/bin/mkfifo',[f.intent]);
  await assert.rejects(createBioVaultService(async()=>f.root).recoverImports(),/recovery/);
  assert.deepEqual(await fs.readFile(outside),original);
});

test('missing old canonical vault and conflicting canonical record require manual recovery',async(t)=>{
  const f=await retained(t,true),file=path.join(f.vault,'vault.json');const original=await fs.readFile(file);
  await fs.unlink(file);await assert.rejects(createBioVaultService(async()=>f.root).recoverImports(),/canonical vault is missing/);
  const v=JSON.parse(original.toString());const intent=JSON.parse(await fs.readFile(f.intent,'utf8'));v.documents.push({...intent.document,title:'Conflicting'});await fs.writeFile(file,JSON.stringify(v));
  const before=await inventory(f.root);await assert.rejects(createBioVaultService(async()=>f.root).recoverImports(),/conflict/);assert.deepEqual(await inventory(f.root),before);
});

test('legacy unlisted UUID and metadata temporary never become active or get removed',async(t)=>{
  const f=await fixture(t);await f.service.status();const id=randomUUID();
  await fs.writeFile(path.join(f.vault,id),bytes);await fs.writeFile(path.join(f.vault,'vault.json.old.tmp'),'legacy synthetic');
  const before=await inventory(f.root);await f.service.recoverImports();await f.service.flush();
  assert.equal((await f.service.status()).documents.length,0);assert.deepEqual(await inventory(f.root),before);
});

test('actual process death after final sync recovers the retained identity exactly once',async(t)=>{
  const f=await fixture(t),childFile=path.join(f.root,'child.mjs');
  const source=new URL('./biovault.ts',import.meta.url).href;
  await fs.writeFile(childFile,`import fs from 'node:fs/promises';import path from 'node:path';import {createBioVaultService} from ${JSON.stringify(source)};const open=fs.open;fs.open=async(...args)=>{if(path.basename(String(args[0]))==='vault-next'){process.send({boundary:'final-synced-before-metadata'});setInterval(()=>{},1000);await new Promise(()=>{});}return open(...args);};await createBioVaultService(async()=>${JSON.stringify(f.root)}).importDocument(${JSON.stringify(input)});`);
  const child=fork(childFile,[],{execArgv:['--import',path.resolve('node_modules/tsx/dist/loader.mjs')],silent:true});
  t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL');});
  let stderr='';child.stderr!.on('data',b=>stderr+=String(b));
  const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Child did not reach boundary: '+stderr)),10000);child.once('message',m=>{clearTimeout(timer);resolve(m);});child.once('error',reject);});
  child.kill('SIGKILL');assert.deepEqual(await exited,{code:null,signal:'SIGKILL'});
  const [id]=await fs.readdir(path.join(f.vault,'.document-imports'));assert.deepEqual(await fs.readFile(path.join(f.vault,id)),bytes);
  const restart=createBioVaultService(async()=>f.root);assert.equal((await restart.status()).documents.length,0);
  await restart.recoverImports();await restart.recoverImports();
  assert.deepEqual((await restart.status()).documents.map(d=>d.id),[id]);assert.deepEqual((await restart.document(id)).bytes,bytes);
});

for(const replacement of ['directory','intent'] as const)test(`payload admission refuses replaced ${replacement} identity after intent persistence`,async(t)=>{
  const f=await fixture(t);await f.service.status();
  const id=randomUUID();
  const intent=await createBioVaultImport(f.vault,{id,title:'Synthetic',originalName:'fixture.txt',source:'Synthetic test',importedAt:'2026-09-23T00:00:00Z',hash:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length},false);
  const dir=path.join(f.vault,'.document-imports',id),control=path.join(dir,'intent.json');
  const original=await fs.readFile(control);
  if(replacement==='directory') {await fs.rename(dir,path.join(f.root,'preserved-original'));await fs.mkdir(dir,{mode:0o700});await fs.writeFile(control,original,{mode:0o600});}
  else {
    // W71 test-only workaround: unlink + rewrite let ext4 reuse the inode within one ~4 ms timestamp tick, so the replacement
    // was sometimes indistinguishable and the test flaked. Write beside the original and rename over it: the original is still
    // linked while the replacement is created, so the inode must differ. The real product fix is W63 (biovaultImports.ts sameEntry).
    const before=await fs.lstat(control),beside=path.join(dir,'intent.json.w71-replacement');
    await fs.writeFile(beside,original,{mode:0o600,flag:'wx'});await fs.rename(beside,control);
    const after=await fs.lstat(control);
    assert.notEqual(after.ino,before.ino,`W71: intent.json replacement kept inode ${before.ino} (ctimeMs ${before.ctimeMs} -> ${after.ctimeMs}); the identity did not change, so this test would pass vacuously`);
  }
  await assert.rejects(stageBioVaultImport(f.vault,intent,bytes),/identity|changed|custody/i);
  await assert.rejects(fs.stat(path.join(dir,'payload')),{code:'ENOENT'});
});

test('recovery refuses a replaced BioVault parent before reading canonical state',async(t)=>{
  const f=await fixture(t);await f.service.status();
  const outside=path.join(f.root,'synthetic-other-vault');await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,'vault.json'),'{}');
  await fs.rmdir(f.vault);await fs.symlink(outside,f.vault);
  const read=fs.readFile;let accessed=false;
  const spy=t.mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{if(String(args[0])===path.join(f.vault,'vault.json'))accessed=true;return read(...args);});
  await assert.rejects(f.service.recoverImports());spy.mock.restore();assert.equal(accessed,false,'unsafe parent cannot supply canonical authority');
});
