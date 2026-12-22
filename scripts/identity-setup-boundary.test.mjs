import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
test('required selection and private setup protocol use disposable fixtures only',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'identity-setup-boundary-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 for(const file of ['identity-selection.test.py','identity-setup.test.py','identity-profile.test.py','checkpoint-binding.test.py','coding-preview-first-use.test.py','coding-preview-outcome.test.py']){
  const run=spawnSync('/usr/bin/python3',['-B',path.join(import.meta.dirname,file)],{encoding:'utf8',env:{PATH:'/usr/bin:/bin',HOME:root,TMPDIR:root,PYTHONDONTWRITEBYTECODE:'1',...(file==='coding-preview-outcome.test.py'?{ZEROOS_TEST_OWNED_NODE:process.execPath}:{})}});
  assert.equal(run.status,0,`${file}\n${run.stdout}\n${run.stderr}`);
 }
});

test('Coding preview uses the actual root and Backup owners before Identity setup', async t => {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-preview-first-use-')));
  t.after(() => fs.rm(scratch, {recursive: true, force: true}));
  const namespace = path.join(scratch, 'disposable');
  await fs.mkdir(namespace, {mode: 0o700});
  const info = await fs.stat(namespace, {bigint: true});
  const repo = path.resolve(import.meta.dirname, '..');
  const run = () => spawnSync(process.execPath, ['--import', path.join(repo, 'node_modules/tsx/dist/loader.mjs'),
    '--input-type=module', '--eval', "import {prepareEmptyWorkspace} from './scripts/coding-preview-workspace.mjs'; await prepareEmptyWorkspace(...process.argv.slice(1))",
    namespace, String(info.dev), String(info.ino)], {cwd: repo, encoding: 'utf8',
    env: {HOME: namespace, TMPDIR: scratch, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TSX_DISABLE_CACHE: '1'}});
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const checkpoint = path.join(namespace, 'first-use-checkpoint');
  const config = JSON.parse(await fs.readFile(path.join(checkpoint, '.zeroos/config.json'), 'utf8'));
  assert.equal(config.dataRoot, path.join(namespace, 'data'));
  for (const file of ['.zeroos/config.json', 'data/identity', '.zeroos/last-session.json']) {
    await assert.rejects(fs.lstat(path.join(namespace, file)), {code:'ENOENT'});
  }
  const manifest = await fs.readFile(path.join(checkpoint, 'MANIFEST.sha256'));
  assert.notEqual(run().status, 0);
  assert.deepEqual(await fs.readFile(path.join(checkpoint, 'MANIFEST.sha256')), manifest);
});
