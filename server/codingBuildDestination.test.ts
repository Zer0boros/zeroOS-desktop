import assert from 'node:assert/strict';
import {mock, test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createStorageFolderChooser} from './storageFolderChooser.js';
import {canonicalDirectory} from './codingBuildProject.js';

const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-destination-')));
mock.module('node:os', {namedExports: {...os, homedir: () => home}, defaultExport: {...os, homedir: () => home}});
const destination = await import('./codingBuildDestination.js').catch(() => null);
test('Build destination suggestion uses existing canonical Documents and falls back without creating folders', async () => {
  assert.ok(destination, 'Build destination adapter is available');
  assert.deepEqual(await destination.suggestBuildDestination(), {path: home, scope: 'app'});
  assert.deepEqual(await fs.readdir(home), []);
  await fs.mkdir(path.join(home, 'Documents'));
  assert.deepEqual(await destination.suggestBuildDestination(), {path: path.join(home, 'Documents'), scope: 'app'});
  await fs.rmdir(path.join(home, 'Documents'));
  await fs.mkdir(path.join(home, 'other'));
  await fs.symlink(path.join(home, 'other'), path.join(home, 'Documents'));
  assert.deepEqual(await destination.suggestBuildDestination(), {path: home, scope: 'app'});
});
test('Build chooser reuses bounded cancellation behavior and starts at home with a fixed creation prompt', async () => {
  let seen = 0;
  const choose = createStorageFolderChooser(async (image, args, options) => {
    assert.equal(image, '/usr/bin/osascript'); assert.equal(args.length, 2);
    assert.match(args[1], /default location \(path to home folder\)/);
    assert.match(args[1], /Build project parent/);
    assert.equal(options.maxBuffer, 8192); seen++; return {stdout: '__ZEROOS_CANCELLED__\n'};
  }, 'darwin', 'build');
  assert.deepEqual(await choose(), {cancelled: true}); assert.equal(seen, 1);
  const storage = createStorageFolderChooser(async (_image, args) => {
    assert.doesNotMatch(args[1], /default location/); return {stdout: '/synthetic/storage\n'};
  }, 'darwin');
  assert.deepEqual(await storage(), {cancelled: false, path: '/synthetic/storage'});
});

test('native chooser trailing separator reaches canonical admission without weakening path checks', async () => {
 const folder=path.join(home,'picked folder');await fs.mkdir(folder);
 const choose=createStorageFolderChooser(async()=>({stdout:folder+'/\n'}),'darwin','build');
 const picked=await choose();assert.equal(picked.cancelled,false);
 if(picked.cancelled)return;
 assert.equal(picked.path,folder);
 assert.equal((await canonicalDirectory(picked.path)).ino,(await fs.stat(folder)).ino);
 const alias=path.join(home,'alias');await fs.symlink(folder,alias);
 for(const value of [alias+'/',folder+'/../picked folder/',folder+'//child/']){
  const result=await createStorageFolderChooser(async()=>({stdout:value+'\n'}),'darwin','build')();
  assert.equal(result.cancelled,false);if(!result.cancelled)await assert.rejects(canonicalDirectory(result.path));
 }
 assert.deepEqual(await createStorageFolderChooser(async()=>({stdout:'/\n'}),'darwin')(),{cancelled:false,path:'/'});
});
