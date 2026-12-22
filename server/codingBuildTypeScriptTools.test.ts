import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { buildTypeScriptCheckProfileForHost, isBuildTypeScriptCheckProfile, stageBuildTypeScriptCheck } from './codingBuildTypeScriptTools.js';

const supported = process.platform === 'darwin' && process.arch === 'arm64' && os.release() === '27.2.0';
const fixture = async (t: TestContext) => {
  const job = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-ts-tools-')));
  t.after(() => fs.rm(job, { recursive: true, force: true }));
  const parts = { candidate: path.join(job, 'candidate'), dependencies: path.join(job, 'node_modules'), runtime: path.join(job, 'runtime') };
  for (const directory of Object.values(parts)) await fs.mkdir(directory, { mode: 0o700 });
  const manifest = { name: 'hello', type: 'module', dependencies: { react: '19.2.8' }, devDependencies: { '@types/react': '19.2.18' } };
  const lock = { lockfileVersion: 3, packages: {
    '': { dependencies: manifest.dependencies, devDependencies: manifest.devDependencies },
    'node_modules/react': { version: '19.2.8' },
    'node_modules/@types/react': { version: '19.2.18', dependencies: { csstype: '^3.2.2' } },
    'node_modules/csstype': { version: '3.2.3' }
  } };
  const config = { compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, types: [], target: 'ES2022', lib: ['ES2022','DOM'] }, files: ['Greeting.ts'] };
  for (const [name, value] of [['package.json', manifest], ['package-lock.json', lock], ['tsconfig.json', config]] as const)
    await fs.writeFile(path.join(parts.candidate, name), JSON.stringify(value));
  await fs.writeFile(path.join(parts.candidate, 'Greeting.ts'), "import {createElement} from 'react'; export const view = createElement('h1', null, 'Hello');");
  await fs.writeFile(path.join(parts.candidate, 'test.test.mjs'), "import './Greeting.ts';");
  return { parts, config, lock };
};

test('Build host selection requires exact native qualification and historical receipts retain their own identity', () => {
  const host = {platform: 'darwin', arch: 'arm64', release: '27.2.0'};
  const id = buildTypeScriptCheckProfileForHost(host);
  assert.equal(id, 'build-react-node24-ts59-darwin27.2/v1');
  for (const other of [{...host, release: '27.2.1'}, {...host, arch: 'x64'}, {...host, platform: 'linux'}])
    assert.throws(() => buildTypeScriptCheckProfileForHost(other), /requalification/);
  assert.equal(isBuildTypeScriptCheckProfile(id), true);
  assert.equal(isBuildTypeScriptCheckProfile('offline-node24-ts59/v1'), false);
  assert.equal(isBuildTypeScriptCheckProfile('offline-node24-ts59-darwin27.2/v1'), false);
});

test('fixed Build recipes stage only the three pinned dependencies and produce closed argv', { skip: !supported }, async t => {
  for (const kind of ['typescript', 'react-test'] as const) {
    const { parts } = await fixture(t);
    const recipe = await stageBuildTypeScriptCheck(kind, parts);
    assert.equal(recipe.profileId, 'build-react-node24-ts59-darwin27.2/v1');
    assert.deepEqual((await fs.readdir(parts.dependencies)).sort(), ['@types', 'csstype', 'react']);
    assert.equal(JSON.parse(await fs.readFile(path.join(parts.dependencies, 'react/package.json'), 'utf8')).version, '19.2.8');
    if (kind === 'typescript') {
      assert.deepEqual(recipe.argv, [path.join(parts.runtime, 'typescript/lib/tsc.js'), '--noEmit', '--incremental', 'false', '--project', path.join(parts.candidate, 'tsconfig.json')]);
      assert.ok((await fs.stat(recipe.argv[0])).isFile());
    } else {
      assert.deepEqual(recipe.argv, ['--test', '--test-concurrency=1', path.join(parts.candidate, 'test.test.mjs')]);
      assert.deepEqual(await fs.readdir(parts.runtime), []);
    }
  }
});

test('fixed Build recipes decline a different lock, unsupported compiler settings, and missing approved inputs', { skip: !supported }, async t => {
  const {parts, config, lock} = await fixture(t);
  const lockPath=path.join(parts.candidate, 'package-lock.json');
  await fs.writeFile(lockPath,JSON.stringify({...lock,packages:{...lock.packages,'node_modules/react':{version:'18.0.0'}}}));
  await assert.rejects(stageBuildTypeScriptCheck('typescript',parts), /lock/i);
  await fs.writeFile(lockPath, JSON.stringify({...lock, packages: {...lock.packages, 'node_modules/react': {version: '19.2.8', integrity: 'different'}}}));
  await assert.rejects(stageBuildTypeScriptCheck('typescript',parts), /lock artifact/i);
  await fs.writeFile(lockPath,JSON.stringify(lock));
  await fs.writeFile(path.join(parts.candidate,'tsconfig.json'),JSON.stringify({...config, compilerOptions:{...config.compilerOptions, incremental:true}}));
  await assert.rejects(stageBuildTypeScriptCheck('typescript',parts), /config/i);
  await fs.writeFile(path.join(parts.candidate,'tsconfig.json'),JSON.stringify(config));
  await fs.unlink(path.join(parts.candidate,'test.test.mjs'));
  await assert.rejects(stageBuildTypeScriptCheck('react-test',parts), /test\.test\.mjs/);
  assert.deepEqual(await fs.readdir(parts.dependencies), []);
});

test('unavailable Build authority stops before staging', async t => {
  const {parts} = await fixture(t);
  await assert.rejects(stageBuildTypeScriptCheck('typescript', parts, undefined, async () => { throw new Error('Current task grant expired'); }), /grant expired/);
  assert.deepEqual(await fs.readdir(parts.dependencies), []);
});

test('the final compiler covers every changed TypeScript after-image', {skip:!supported}, async t => {
  const {parts} = await fixture(t);
  for (const name of ['Other.ts', 'Other.tsx', 'other.mts']) {
    await fs.writeFile(path.join(parts.candidate, name), 'export const n = 1;');
    await assert.rejects(stageBuildTypeScriptCheck('typescript', parts, undefined, undefined, ['Greeting.ts', name]),
      /changed TypeScript file is outside the compiler inputs/);
    assert.deepEqual(await fs.readdir(parts.dependencies), []);
  }
});
