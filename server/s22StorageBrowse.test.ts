import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as roots from './dataRoot.js';

async function fixture() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-s22-')));
  const current = path.join(dir, 'current');
  const target = path.join(dir, 'target');
  await fs.mkdir(target);
  let configured = current;
  const writes: string[] = [];
  const authority = {
    readConfig: async () => ({ dataRoot: configured, layoutVersion: 1 }),
    writeConfig: async (patch: { dataRoot?: string }) => { configured = patch.dataRoot!; writes.push(configured); return { dataRoot: configured, layoutVersion: 1 }; },
  };
  return { dir, current, target, writes, authority, switchTo: (p: string) => { configured = p; } };
}

for (const input of ['', 'relative/path']) test(`status refuses ${JSON.stringify(input)} before cwd inspection`, async () => {
  const cwd = process.cwd(); const f = await fixture();
  try { process.chdir(f.dir); assert.equal((await roots.status(input)).ok, false); } finally { process.chdir(cwd); }
});

test('regular file has a file-specific refusal; dangling link is refused', async () => {
  const f = await fixture();
  const file = path.join(f.dir, 'file'); await fs.writeFile(file, 'synthetic');
  const result = await roots.status(file);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error.message, /file/i);
  const link = path.join(f.dir, 'dangling'); await fs.symlink(path.join(f.dir, 'absent'), link);
  assert.equal((await roots.status(link)).ok, false);
});

test('read-only configured observation and canonical alias inspection use synthetic config', async () => {
  const f = await fixture();
  assert.equal(typeof roots.configuredRoot, 'function');
  const before = await roots.configuredRoot(f.authority);
  assert.equal(before.path, f.current); assert.equal(before.populated, false); assert.equal(before.info.status, 'missing');
  assert.deepEqual(f.writes, []); assert.equal(await fs.stat(f.current).then(() => true, () => false), false);
  const alias = path.join(f.dir, 'alias'); await fs.symlink(f.target, alias);
  const r = await roots.inspectCandidate(alias, f.authority);
  assert.equal(r.ok, true);
  if (r.ok) { assert.equal(r.data.path, f.target); assert.equal(r.data.configuredIdentity, before.identity); }
  assert.deepEqual(await fs.readdir(f.target), []);
});

test('root/home/code overlap are refused before the write probe', async t => {
  const f = await fixture();
  const home = path.join(f.dir, 'home'); const repository = path.join(f.dir, 'repo');
  await fs.mkdir(home); await fs.mkdir(repository);
  const deps = { ...f.authority, home, repository };
  let writes = 0;
  t.mock.method(fs, 'writeFile', async () => { writes++; throw new Error("unsafe write probe"); });
  for (const p of ['/', home, repository, path.join(repository, 'nested'), f.dir]) {
    const r = await roots.inspectCandidate(p, deps);
    assert.equal(r.ok, false, p);
  }
  assert.equal(writes, 0);
  assert.deepEqual(await fs.readdir(home), []); assert.deepEqual(await fs.readdir(repository), []);
});

test('manual home-relative path is expanded by the Supervisor', async () => {
  const f = await fixture();
  const r = await roots.inspectCandidate('~/new-root', { ...f.authority, home: f.dir });
  assert.equal(r.ok, true); if (r.ok) assert.equal(r.data.path, path.join(f.dir, 'new-root'));
});

test('current canonical root is a no-op; nesting is refused', async () => {
  const f = await fixture(); await roots.create(f.current);
  const observed = await roots.configuredRoot(f.authority);
  const alias = path.join(f.dir, 'alias'); await fs.symlink(f.current, alias);
  const preview = await roots.inspectCandidate(alias, f.authority);
  assert.equal(preview.ok, true); if (preview.ok) assert.equal(preview.data.current, true);
  const owner = roots.beginDataRootTransition()!;
  try {
    let preparations = 0;
    const result = await roots.changeAuthority({ action: 'adopt', path: alias, expectedConfiguredIdentity: observed.identity }, owner, f.authority, async () => { preparations++; });
    assert.equal(preparations, 0);
    assert.equal(result.ok, true); assert.deepEqual(f.writes, []);
  } finally { owner(); }
  assert.equal((await roots.inspectCandidate(path.join(f.current, 'nested'), f.authority)).ok, false);
});

test('populated configured root cannot switch through create', async () => {
  const f = await fixture(); await roots.create(f.current);
  const observed = await roots.configuredRoot(f.authority);
  const owner = roots.beginDataRootTransition()!;
  try {
    const result = await roots.changeAuthority({ action: 'create', path: f.target, expectedConfiguredIdentity: observed.identity }, owner, f.authority);
    assert.equal(result.ok, false); if (!result.ok) assert.match(result.error.message, /separate Move confirmation/);
    assert.deepEqual(f.writes, []); assert.deepEqual(await fs.readdir(f.target), []);
  } finally { owner(); }
});

test('stale or absent expected configured identity refuses before destination mutation', async () => {
  const f = await fixture(); const observed = await roots.configuredRoot(f.authority);
  f.switchTo(path.join(f.dir, 'replacement'));
  for (const expectedConfiguredIdentity of [observed.identity, undefined]) {
    const owner = roots.beginDataRootTransition()!;
    try {
      const result = await roots.changeAuthority({ action: 'create', path: f.target, expectedConfiguredIdentity }, owner, f.authority);
      assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.message, 'Data location changed. Refresh and try again.');
      assert.deepEqual(f.writes, []); assert.deepEqual(await fs.readdir(f.target), []);
    } finally { owner(); }
  }
});

test('explicit create and adopt publish accepted config; adoption retains prior root', async () => {
  const f = await fixture(); let observed = await roots.configuredRoot(f.authority);
  let owner = roots.beginDataRootTransition()!;
  try {
    let preparations = 0;
    assert.equal((await roots.changeAuthority({ action: 'create', path: f.target, expectedConfiguredIdentity: observed.identity }, owner, f.authority, async () => { preparations++; assert.deepEqual(await fs.readdir(f.target), []); })).ok, true);
    assert.equal(preparations, 1);
  } finally { owner(); }
  assert.equal((await f.authority.readConfig()).dataRoot, f.target);
  const other = path.join(f.dir, 'other'); await roots.create(other);
  observed = await roots.configuredRoot(f.authority); owner = roots.beginDataRootTransition()!;
  try {
    assert.equal((await roots.changeAuthority({ action: 'adopt', path: other, expectedConfiguredIdentity: observed.identity }, owner, f.authority)).ok, true);
  } finally { owner(); }
  assert.equal((await f.authority.readConfig()).dataRoot, other);
  assert.equal((await fs.stat(f.target)).isDirectory(), true);
});

test('native chooser cancellation, validation, bounds, failure and single admission', async () => {
  const module = await import('./storageFolderChooser.js').catch(() => null);
  assert.ok(module, 'Storage chooser must exist');
  const { createStorageFolderChooser } = module;
  const cancel = createStorageFolderChooser(async () => ({ stdout: '__ZEROOS_CANCELLED__\n' }), 'darwin');
  assert.deepEqual(await cancel(), { cancelled: true });
  for (const output of ['', 'relative\n', '/one\n/two\n', '/one\0bad', '/'+ 'x'.repeat(9000)]) {
    await assert.rejects(createStorageFolderChooser(async () => ({ stdout: output }), 'darwin')(), /Folder chooser unavailable/);
  }
  let release!: (r: { stdout: string }) => void;
  const choose = createStorageFolderChooser(async (file, args, options) => {
    assert.equal(file, '/usr/bin/osascript'); assert.equal(args.length, 2);
    assert.ok(options.timeout > 0 && options.timeout <= 120000); assert.ok(options.maxBuffer <= 8192);
    return new Promise(resolve => { release = resolve; });
  }, 'darwin');
  const first = choose(); await assert.rejects(choose(), /Folder chooser unavailable/);
  release({ stdout: '/synthetic/chosen folder/\n' });
  assert.deepEqual(await first, { cancelled: false, path: '/synthetic/chosen folder' });
  await assert.rejects(createStorageFolderChooser(async () => { throw new Error('denied'); }, 'darwin')(), /Folder chooser unavailable/);
  await assert.rejects(createStorageFolderChooser(async () => { throw new Error('must not run'); }, 'linux')(), /Folder chooser unavailable/);
});

test('configured-root observation of an existing layout never writes a probe', async t => {
  const f = await fixture(); await roots.create(f.current);
  let writes = 0;
  t.mock.method(fs, 'writeFile', async () => { writes++; throw new Error('read-only observation attempted a write'); });
  const result = await roots.configuredRoot(f.authority);
  assert.equal(result.path, f.current); assert.equal(result.populated, true); assert.equal(writes, 0);
});

test('native root denial and substituted destination precede the dirty marker and root writes',async()=>{
 for(const swap of [false,true]){
  const f=await fixture(),observed=await roots.configuredRoot(f.authority),owner=roots.beginDataRootTransition()!;let prepared=0,prompts=0;
  try {await assert.rejects((roots.changeAuthority as any)({action:'create',path:f.target,expectedConfiguredIdentity:observed.identity},owner,f.authority,async()=>{prepared++;},async()=>{
   prompts++;if(!swap)throw Error('denied');await fs.rename(f.target,f.target+'-old');await fs.mkdir(f.target);return {consume:()=>{}};
  }));assert.equal(prompts,1);assert.equal(prepared,0);assert.deepEqual(f.writes,[]);}
  finally{owner();await fs.rm(f.dir,{recursive:true,force:true});}
 }
});
