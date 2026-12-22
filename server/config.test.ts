import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { mock, test } from 'node:test';
const home = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'config-unit-'));
process.env.HOME = home;
const file = path.join(home, '.zeroos/config.json');
let collide = false, occupied = '';
let readFailure: string | undefined, writeFailure = false, renameFailure = false;
mock.module('node:fs/promises', { defaultExport: {
  ...fs,
  readFile: async (...args: Parameters<typeof fs.readFile>) => {
    if (String(args[0]) === file && readFailure) throw Object.assign(new Error('synthetic private detail'), { code: readFailure });
    return fs.readFile(...args);
  },
  open: async (...args: Parameters<typeof fs.open>) => {
    const staging = String(args[0]).startsWith(file + '.tmp-');
    if (staging && collide) {
      occupied = String(args[0]);
      await fs.writeFile(occupied,'other writer',{flag:'wx',mode:0o600});
    }
    const handle = await fs.open(...args);
    if (staging && writeFailure) {
      const write = handle.writeFile.bind(handle);
      mock.method(handle, 'writeFile', async () => {
        await write('partial');
        throw Object.assign(new Error('synthetic'), {code:'ENOSPC'});
      });
    }
    return handle;
  },
  rename: async (from: string, to: string) => {
    if (to === file && renameFailure) throw Object.assign(new Error('synthetic'), { code: 'EIO' });
    return fs.rename(from, to);
  },
} });
const { readConfig, writeConfig, DEFAULT_CONFIG, ConfigurationError } = await import('./config.js');
const valid = { dataRoot: path.join(home, 'selected'), layoutVersion: 1 };
const put = async (value: unknown) => { await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 }); await fs.writeFile(file, JSON.stringify(value), { mode: 0o600 }); };
const fault = (kind: string) => (e: unknown) => e instanceof ConfigurationError && e.kind === kind && e.message.length < 250 && !e.message.includes('private detail');
test('missing config is read-only; first-run write and non-default / legacy paths remain valid', async () => {
  assert.deepEqual(await readConfig(), DEFAULT_CONFIG);
  assert.deepEqual(await readConfig(), DEFAULT_CONFIG);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  await writeConfig({ dataRoot: valid.dataRoot });
  assert.deepEqual(await readConfig(), valid);
  for (const dataRoot of [valid.dataRoot, '~/legacy root', '~']) {
    await put({ dataRoot }); assert.deepEqual(await readConfig(), { dataRoot: dataRoot === "~" ? home : dataRoot.startsWith("~/") ? path.join(home, dataRoot.slice(2)) : dataRoot, layoutVersion: 1 });
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { dataRoot });
  }
});
test('malformed existing records never gain default authority or get overwritten', async () => {
  const invalid = [null, [], 4, 'text', {}, { layoutVersion: 1 }, ...['', ' ', 4, null, [], {}, 'relative', '/bad\0root'].map(dataRoot => ({ dataRoot, layoutVersion: 1 })), ...[null, '1', 0, 2, 1.5, {}, []].map(layoutVersion => ({ ...valid, layoutVersion }))];
  for (const value of invalid) {
    await put(value); const before = await fs.readFile(file);
    await assert.rejects(readConfig(), fault('invalid_schema'));
    await assert.rejects(writeConfig(valid), fault('invalid_schema'));
    assert.deepEqual(await fs.readFile(file), before);
  }
  await fs.writeFile(file, '{"dataRoot":"sensitive fixture",');
  await assert.rejects(readConfig(), fault('invalid_json'));
  await assert.rejects(writeConfig(valid), fault('invalid_json'));
});
test('permission, other I/O, dangling links and absent configured directories stay distinct', async () => {
  await put(valid); const before = await fs.readFile(file);
  for (const code of ['EACCES', 'EPERM', 'EIO', 'ENOTDIR', 'ENOENT']) {
    readFailure = code;
    await assert.rejects(readConfig(), fault(code === 'EACCES' || code === 'EPERM' ? 'permission' : 'io'));
    await assert.rejects(writeConfig(valid), fault(code === 'EACCES' || code === 'EPERM' ? 'permission' : 'io'));
    assert.deepEqual(await fs.readFile(file), before);
  }
  readFailure = undefined;
  await fs.mkdir(valid.dataRoot); await fs.rmdir(valid.dataRoot);
  assert.deepEqual(await readConfig(), valid); assert.deepEqual(await fs.readFile(file), before);
  await fs.unlink(file); await fs.symlink(path.join(home, 'absent-target'), file);
  await assert.rejects(readConfig(), fault('io')); await assert.rejects(writeConfig(valid), fault('io'));
  await fs.unlink(file);
});
test('invalid patches and pre-promotion write/rename failures preserve exact previous bytes', async () => {
  await put(valid); const before = await fs.readFile(file);
  for (const patch of [null, [], 'bad', { dataRoot: '' }, { dataRoot: 1 }, { dataRoot: 'relative' }, { layoutVersion: undefined }, { layoutVersion: 2 }, { unexpected: true }]) {
    await assert.rejects(writeConfig(patch as never), fault('invalid_write'));
    assert.deepEqual(await fs.readFile(file), before);
  }
  writeFailure = true; await assert.rejects(writeConfig({ dataRoot: home }), fault('io')); writeFailure = false;
  assert.deepEqual(await fs.readFile(file), before);
  renameFailure = true; await assert.rejects(writeConfig({ dataRoot: home }), fault('io')); renameFailure = false;
  assert.deepEqual(await fs.readFile(file), before);
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['config.json']);
  assert.deepEqual(await writeConfig({}), valid);
});
test('Connection04 (X M-2: M08/M09/M15): unbound reader closes unknown keys, parses the profile, and a stored profile never transfers roots', async () => {
  const profile = { version: 1, origin: 'https://alpha.test:8443', rpId: 'alpha.test', bindAddress: '127.0.0.1', serviceMode: 'personal-text-projects', certificate: { provider: 'external-pem', certificate: 'leaf.pem', privateKey: 'key.pem' }, storeId: '11111111-1111-4111-8111-111111111111' };
  await put({ ...valid, privateConnection: profile }); assert.deepEqual(await readConfig(), { ...valid, privateConnection: profile });
  await put({ ...valid, extra: true }); await assert.rejects(readConfig(), fault('invalid_schema'), 'unknown top-level key');
  for (const bad of [{ ...profile, version: 2 }, { ...profile, extra: 1 }, { ...profile, bindAddress: '8.8.8.8' }, { ...profile, storeId: undefined }]) {
    await put({ ...valid, privateConnection: bad }); await assert.rejects(readConfig(), 'profile parsed even when unbound: ' + JSON.stringify(bad));
  }
  await put({ ...valid, privateConnection: profile }); const before = await fs.readFile(file, 'utf8');
  await assert.rejects(writeConfig({ dataRoot: path.join(home, 'other') }), fault('invalid_write'), 'store-bound profile cannot transfer roots');
  assert.equal(await fs.readFile(file, 'utf8'), before);
  await writeConfig({ dataRoot: valid.dataRoot }); assert.deepEqual((await readConfig()).privateConnection, profile, 'same-root write keeps the profile');
  await put(valid);
});

test('a competing exclusive config stage survives the rejected save',async()=>{
  await put(valid);
  collide=true;
  try { await assert.rejects(writeConfig(valid),fault('io')); }
  finally { collide=false; }
  assert.equal(await fs.readFile(occupied,'utf8'),'other writer');
  assert.deepEqual(await readConfig(),valid);
});
