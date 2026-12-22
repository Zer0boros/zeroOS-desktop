import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fullFixture } from './contentLayout.fixture.js';
import { resolveContentPartition } from './contentPartition.js';
import { createPersonalLibrary, LIBRARY_LIMITS } from './personalLibrary.js';
import { withPersonalCapture, serializePersonalContent } from './personalContentQueue.js';
import { createContentInventory, readContentLayout, validateContentInventory } from './contentLayout.js';
import { captureDataRoot } from './backupCapture.js';
const execute = promisify(execFile);
const sample = { name: 'Résumé.txt', contentBase64: 'SGVsbG8h' };
const metadata = { name: sample.name, sizeBytes: 6 };

test('Library uses immutable IDs inside a registered partition, bounds data and never writes on reads', async t => {
  const f = await fullFixture(t), g = await fullFixture(t);
  const scope = await resolveContentPartition(f.ticket, f.binding);
  const library = createPersonalLibrary(scope, () => {});
  const other = createPersonalLibrary(await resolveContentPartition(g.ticket, g.binding), () => {});
  assert.throws(() => createPersonalLibrary({...scope}, () => {}));
  assert.deepEqual(await library.list(), { documents: [], canDelete: true });
  const folder = path.join(f.personal, 'library');
  await assert.rejects(fs.stat(folder), { code: 'ENOENT' });
  for (const name of ['../x', 'a/b', 'a\\b', '..', '.', 'a\nname', 'x'.repeat(256)])
    await assert.rejects(library.upload({...sample, name}));
  for (const contentBase64 of ['a', 'AA==\n', '!!!!', Buffer.alloc(LIBRARY_LIMITS.documentBytes + 1).toString('base64')])
    await assert.rejects(library.upload({...sample, contentBase64}));
  await assert.rejects(library.upload({...sample, owner: 'somebody'}));
  const first = await library.upload(sample), second = await library.upload(sample);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(first, { id:first.id, ...metadata });
  assert.deepEqual(await library.read(first.id), { ...first, contentBase64: sample.contentBase64 });
  assert.equal((await library.list()).documents.length, 2);
  await assert.rejects(library.read('../anything'));
  await assert.rejects(other.read(first.id));
  assert.deepEqual(await other.list(), { documents: [], canDelete: true });
  await withPersonalCapture(f.root, async () => { await assert.rejects(library.upload(sample), /capture/); });
  const fpath = path.join(folder, first.id + '.json');
  const outside = path.join(f.top, 'outside.json');
  await fs.rename(fpath, outside); await fs.symlink(outside, fpath);
  await assert.rejects(library.list());
  await assert.rejects(library.read(first.id));
  await fs.unlink(fpath); await fs.link(outside, fpath);
  await assert.rejects(library.read(first.id));
  await fs.unlink(fpath); await fs.rename(outside, fpath);
  await fs.rename(folder, path.join(f.top, 'original-library'));
  await fs.symlink(path.join(f.top, 'original-library'), folder);
  await assert.rejects(library.upload(sample)); await assert.rejects(library.list());
});

test('revocation plus regrant invalidates a queued upload on the previous grant revision', async t => {
  const f = await fullFixture(t), scope = await resolveContentPartition(f.ticket,f.binding);
  let revision = 12;
  const originalRevision = revision;
  const library = createPersonalLibrary(scope, () => { if (revision !== originalRevision) throw Error('Grant changed.'); });
  let open!: () => void;
  const held = new Promise<void>(r => { open = r; });
  const busy = serializePersonalContent(scope, () => held);
  const pending = library.upload(sample);
  revision += 2;
  open(); await busy;
  await assert.rejects(pending, /Grant changed/);
  await assert.rejects(fs.lstat(path.join(f.personal, 'library')), {code:'ENOENT'});
});

test('per-user quota enforces document count and total decoded bytes', async t => {
  const a = await fullFixture(t), b = await fullFixture(t);
  const count = createPersonalLibrary(await resolveContentPartition(a.ticket,a.binding), () => {});
  const bytes = createPersonalLibrary(await resolveContentPartition(b.ticket,b.binding), () => {});
  const empty = { name:'empty.txt', contentBase64:'' };
  for (let i=0; i<LIBRARY_LIMITS.documents; i++) await count.upload(empty);
  await assert.rejects(count.upload(empty), /limit/);
  assert.equal((await count.list()).documents.length, LIBRARY_LIMITS.documents);
  const full = Buffer.alloc(LIBRARY_LIMITS.documentBytes, 2).toString('base64');
  for (let i=0; i<LIBRARY_LIMITS.totalBytes / LIBRARY_LIMITS.documentBytes; i++)
    await bytes.upload({ name:'same.txt', contentBase64:full });
  await assert.rejects(bytes.upload(sample), /limit/);
  assert.equal((await bytes.list()).documents.reduce((n,row)=>n+row.sizeBytes,0), LIBRARY_LIMITS.totalBytes);
});

test('denial during final publication leaves no document and preserves earlier bytes', async t => {
  const f = await fullFixture(t), scope = await resolveContentPartition(f.ticket,f.binding);
  const normal = createPersonalLibrary(scope, () => {});
  const original = await normal.upload(sample);
  const dir = path.join(f.personal, 'library');
  let stages = 0;
  const fenced = createPersonalLibrary(scope, () => {
    if (++stages === 4) throw Error('Grant changed at publication.');
  });
  await assert.rejects(fenced.upload(sample), /at publication/);
  assert.equal(stages, 4);
  assert.deepEqual(await fs.readdir(dir), [original.id+'.json']);
  assert.deepEqual((await normal.list()).documents, [{ ...original, canDelete: true }]);
});

test('read and list recheck the grant after reading and return no document after access changes', async t => {
  const f = await fullFixture(t), scope = await resolveContentPartition(f.ticket,f.binding);
  const normal = createPersonalLibrary(scope, () => {});
  const row = await normal.upload(sample);
  for (const method of ['list','read'] as const) {
    let checks = 0;
    const fenced = createPersonalLibrary(scope, () => {
      if (++checks === 3) throw Error('Grant revoked before delivery.');
    });
    await assert.rejects(method === 'list' ? fenced.list() : fenced.read(row.id), /revoked before delivery/);
    assert.equal(checks, 3);
  }
});

test('interrupted publication has one deterministic result for list, read, backup, and the next upload', async t => {
  const f = await fullFixture(t);
  const library = createPersonalLibrary(await resolveContentPartition(f.ticket,f.binding), () => {});
  const published = await library.upload(sample), folder = path.join(f.personal,'library');
  const linked = '.upload-' + published.id, incomplete = '.upload-' + randomUUID();
  // Crash after the exclusive link, before unlink; second stage simulates death before publication.
  await fs.link(path.join(folder,published.id+'.json'), path.join(folder,linked));
  await fs.writeFile(path.join(folder,incomplete),'{"schemaVersion":',{mode:0o600});
  assert.deepEqual(await library.list(),{ documents: [{ ...published, canDelete: true }], canDelete: true });
  assert.equal((await library.read(published.id)).contentBase64,sample.contentBase64);
  const staged = await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:f.captureIdentity});
  const copied = path.join(staged.dataRoot,path.relative(f.root,folder));
  assert.deepEqual(await fs.readdir(copied),[published.id+'.json']);
  assert.equal((await fs.stat(path.join(copied,published.id+'.json'))).nlink,1);
  await validateContentInventory(readContentLayout(staged.dataRoot,2));
  // Read and capture left live stages alone.
  assert.equal((await fs.readdir(folder)).length,3);
  // A same-name symlink or unrelated hard link must never be skipped or reaped.
  const hostile = path.join(folder,'.upload-'+randomUUID());
  await fs.symlink(path.join(f.top,'missing'),hostile);
  await assert.rejects(library.list()); await assert.rejects(library.upload(sample)); await fs.unlink(hostile);
  await fs.link(path.join(folder,incomplete),hostile);
  await assert.rejects(library.list()); await assert.rejects(library.upload(sample)); await fs.unlink(hostile);
  await library.upload(sample);
  assert.equal((await fs.readdir(folder)).find(n=>n.startsWith('.')),undefined);
  assert.equal((await fs.stat(path.join(folder,published.id+'.json'))).nlink,1);
  assert.equal((await library.list()).documents.length,2);
  await staged.cleanup();
});

test('verified private document survives a real backup and temporary restore; frozen 69151 refuses populated Library', async t => {
  const f = await fullFixture(t), scope = await resolveContentPartition(f.ticket, f.binding);
  const env = { PATH: process.env.PATH, HOME: f.top, TMPDIR: f.top };
  const before = await createContentInventory(readContentLayout(f.root, 2));
  assert.equal(before.version, 3);
  await fs.writeFile(path.join(f.root, 'CONTENT-INVENTORY.json'), JSON.stringify(before));
  await validateContentInventory(readContentLayout(f.root, 2));
  if (process.env.ZEROOS_LIBRARY_PREDECESSOR) {
    const old = "const f=await import('node:fs/promises'),l=await import('./server/contentLayout.ts'),root=process.argv[1]; await l.validateContentInventory(l.readContentLayout(root,2)); const inv=await l.createContentInventory(l.readContentLayout(root,2)); await f.writeFile(root+'/CONTENT-INVENTORY.json',JSON.stringify(inv));";
    await execute(process.execPath,['--import','tsx','--input-type=module','--eval',old,f.root],{cwd:process.env.ZEROOS_LIBRARY_PREDECESSOR,env});
    await validateContentInventory(readContentLayout(f.root,2));
  }
  await fs.unlink(path.join(f.root, 'CONTENT-INVENTORY.json'));
  const library = createPersonalLibrary(scope, () => {}), row = await library.upload(sample);
  const staged = await captureDataRoot(f.root, {temporaryRoot: f.top, captureIdentity: f.captureIdentity});

  const snapshot = JSON.parse(await fs.readFile(path.join(staged.dataRoot, 'CONTENT-INVENTORY.json'), 'utf8'));
  assert.equal(snapshot.version, 4);
  assert.ok(snapshot.partitions[0].stores.some((s: {path:string}) => s.path === 'library/' + row.id + '.json'));
  const backup = path.join(f.top, 'package'), restored = path.join(f.top, 'restored');
  await execute('/bin/bash', ['scripts/backup-zeroos-data.sh', '--output', backup], {env: {...env,
    ZEROOS_DATA_ROOT: staged.dataRoot, ZEROOS_BACKUP_ORIGINAL_ROOT:f.root, ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,
    ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt}, timeout:30000});
  await execute('python3',['-B','scripts/backup_inventory.py','verify',backup],{env,timeout:10000});
  await execute('python3',['-B','scripts/backup_inventory.py','restore',backup,restored],{env,timeout:10000});
  const root = path.join(restored,'ZeroOS'), location = path.join(path.relative(f.root, f.personal),'library',row.id+'.json');
  assert.deepEqual(await fs.readFile(path.join(root,location)),await fs.readFile(path.join(f.root,location)));
  const info = await validateContentInventory(readContentLayout(root,2));
  assert.match(info.inventoryDigest,/^[0-9a-f]{64}$/);
  const qualification = path.join(restored, 'RESTORE-QUALIFICATION.json');
  await execute(process.execPath, ['--import','tsx','scripts/qualify-zeroos-restore.ts','--temporary-path',restored,'--root',root,
    '--backup-name','package','--backup-info',path.join(backup,'BACKUP-INFO.txt'),'--receipt',qualification],{env,timeout:30000});
  const qualified = JSON.parse(await fs.readFile(qualification,'utf8'));
  assert.equal(qualified.offlinePromotion?.content.readerFingerprint, info.readerFingerprint);
  if (process.env.ZEROOS_LIBRARY_PREDECESSOR) {
    const cwd = process.env.ZEROOS_LIBRARY_PREDECESSOR;
    const git = await execute('git',['rev-parse','HEAD'],{cwd});
    assert.equal(git.stdout.trim(),'53e871adc11c1b13c6396e7f92bbccadf7826b06');
    await assert.rejects(execute('python3',['-B','scripts/backup_inventory.py','verify',backup],{cwd,env}), /Invalid content inventory/);
    const script="const l=await import('./server/contentLayout.ts');await l.validateContentInventory(l.readContentLayout(process.argv[1],2));";
    await assert.rejects(execute(process.execPath,['--import','tsx','--input-type=module','--eval',script,root],{cwd,env}), /inventory version/);
  } else t.diagnostic('Frozen predecessor executable checks require ZEROOS_LIBRARY_PREDECESSOR.');
  snapshot.version = 3;
  await fs.writeFile(path.join(root,'CONTENT-INVENTORY.json'),JSON.stringify(snapshot));
  await assert.rejects(validateContentInventory(readContentLayout(root,2)),/inventory version/);
  await assert.rejects(execute('python3',['-B','-c',
    "import sys; sys.path.insert(0,'scripts'); from content_layout import validate_inventory; validate_inventory(sys.argv[1])",root],{env}),/Unknown Personal content/);
  await staged.cleanup();
});
