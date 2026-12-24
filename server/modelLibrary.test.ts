import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {createModelLibrary, ModelLibraryError} from './modelLibrary.js';
import {createStorageFolderChooser} from './storageFolderChooser.js';
import {checkRuntimeRelease,inspectMlxPrerequisite,inspectRuntimePrerequisite} from './runtimePrerequisites.js';

const run = promisify(execFile);
const GIB = 1024 ** 3;
const UUID = 'c49233c8-0d2a-4400-a676-02f502bcbfeb';
const REVISION = 'c'.repeat(40);
const check = () => {};

import {writeFixture, syntheticVariant} from './firstRunModel.fixture.js';
import {defaultRamLimits, modelFitsWithReserve} from '../shared/contracts/runtimePreferences.js';

async function setup(t: TestContext) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zer0-model-library-test-')));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const configurationDirectory = path.join(root, 'preferences');
  const sources = path.join(root, 'models');
  const first = path.join(sources, 'first');
  const second = path.join(sources, 'second');
  await Promise.all([writeFixture(first, 'First model'), writeFixture(second, 'Second model', 14_000_000_000)]);
  const options: Parameters<typeof createModelLibrary>[0] = {
    configurationDirectory: () => configurationDirectory, builtInSources: async () => [{directory: sources}], restrictedRoots: async () => ({}),
    volumeForPath: async () => null, totalMemory: () => 24 * GIB,
  };
  return {root, options, configurationDirectory, sources, first, second, library: createModelLibrary(options)};
}

test('a nested local image pipeline is listed once without being approved for Chat', async t => {
  const {sources, library} = await setup(t);
  const local = path.join(sources, 'Test image pipeline');
  for (const component of ['text_encoder', 'transformer', 'vae']) {
    const dir = path.join(local, component);
    await fs.mkdir(dir, {recursive:true});
    await fs.writeFile(path.join(dir, '0.safetensors'), 'fixture');
    await fs.writeFile(path.join(dir, 'model.safetensors.index.json'), JSON.stringify({weight_map:{example:'0.safetensors'}}));
  }
  await fs.mkdir(path.join(local, 'tokenizer'));
  await fs.writeFile(path.join(local, 'tokenizer/tokenizer.json'), '{}');
  const inspect = async () => (await library.getModelLibrary()).models.filter(model => model.name === 'Test image pipeline');
  const rows = await inspect();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sizeBytes, 21);
  assert.equal(rows[0].availability, 'unsupported');
  assert.equal(rows[0].approved, false);
  const index = path.join(local, 'vae/model.safetensors.index.json');
  const valid = await fs.readFile(index);
  await fs.writeFile(index, JSON.stringify({weight_map:{example:'../transformer/0.safetensors'}}));
  assert.equal((await inspect()).length, 0);
  await fs.writeFile(index, valid);
  await fs.unlink(path.join(local, 'vae/0.safetensors'));
  assert.equal((await inspect()).length, 0);
  await fs.symlink(path.join(sources, 'first'), path.join(local, 'vae/0.safetensors'));
  assert.equal((await inspect()).length, 0);
});

test('Prerequisites reports MLX metadata without starting the configured interpreter or exposing paths', async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-runtime-metadata-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const runtime=path.join(root,'runtime','mlx');
  const packages=path.join(runtime,'lib','python3.12','site-packages');
  const pythonPath=path.join(runtime,'bin','python');
  const workerPath=fileURLToPath(new URL('./mlxRuntimeWorker.py',import.meta.url));
  const input={pythonPath,workerPath,rootAuthority:'selected' as const};
  assert.deepEqual(await inspectMlxPrerequisite(input),{component:'mlx',state:'missing',versions:[],detectedAt:null});

  await fs.mkdir(path.dirname(pythonPath),{recursive:true});
  await fs.writeFile(pythonPath,'#!/bin/sh\n: > "$0.executed"\nexit 1\n',{mode:0o700});
  await fs.writeFile(path.join(runtime,'pyvenv.cfg'),'version = 3.12.4\n');
  for (const [name,version] of [['mlx','0.32.4'],['mlx_lm','0.32.2']]) {
    const directory=path.join(packages,`${name}-${version}.dist-info`);
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,'METADATA'),`Metadata-Version: 2.4\nName: ${name}\nVersion: ${version}\n\nDescription.\n`);
  }
  const observed=await inspectMlxPrerequisite(input);
  assert.equal(observed.state,'detected');
  assert.deepEqual(observed.versions,[{package:'mlx',version:'0.32.4'},{package:'mlx-lm',version:'0.32.2'}]);
  assert.ok(observed.detectedAt && Number.isFinite(Date.parse(observed.detectedAt)));
  assert.ok(!JSON.stringify(observed).includes(root));
  await assert.rejects(fs.stat(`${pythonPath}.executed`),{code:'ENOENT'});
  const approved=await checkRuntimeRelease('mlx',()=>inspectMlxPrerequisite(input));
  assert.deepEqual(approved.approvedVersions,observed.versions);
  assert.equal(approved.comparison,'matches');

  for (const [name,version] of [['mlx_vlm','0.6.17'],['mflux','0.19.1']]) {
    const dist = path.join(packages, `${name}-${version}.dist-info`);
    await fs.mkdir(dist);
    await fs.writeFile(path.join(dist, 'METADATA'), `Name: ${name}\nVersion: ${version}\n`);
  }
  assert.deepEqual((await inspectMlxPrerequisite(input)).mediaLibraries, {'mlx-vlm':'0.6.17',mflux:'0.19.1'});
  const release = path.join(root,'support/releases/zeroos-release-69209');
  const digest = 'a'.repeat(64);
  const mapped = path.join(root,'support/runtimes/mlx',digest);
  const executable = 'libexec/cpython/arm64/bin/python3.12';
  const site = 'lib/python3.12/site-packages';
  await fs.mkdir(release,{recursive:true});
  await fs.mkdir(path.dirname(path.join(mapped,executable)),{recursive:true});
  await fs.copyFile(pythonPath,path.join(mapped,executable));
  await fs.cp(packages,path.join(mapped,site),{recursive:true});
  const descriptor = {format:'zeroos-ai-runtime',version:1,installedDigest:digest,interpreter:executable,sitePackages:site};
  await fs.writeFile(path.join(release,'ai-runtime.json'),JSON.stringify(descriptor));
  const released = await inspectMlxPrerequisite({...input,pythonPath:path.join(mapped,executable)},release);
  assert.deepEqual(released.versions,observed.versions);
  assert.deepEqual(released.mediaLibraries,{'mlx-vlm':'0.6.17',mflux:'0.19.1'});
  await fs.writeFile(path.join(release,'ai-runtime.json'),JSON.stringify({...descriptor,sitePackages:'../outside'}));
  assert.deepEqual((await inspectMlxPrerequisite({...input,pythonPath:path.join(mapped,executable)},release)).versions,[]);
  await fs.unlink(path.join(packages, 'mflux-0.19.1.dist-info', 'METADATA'));
  const partial = await inspectMlxPrerequisite(input);
  assert.deepEqual(partial.mediaLibraries, {'mlx-vlm':'0.6.17'});
  assert.deepEqual(partial.versions, observed.versions);
  await assert.rejects(fs.stat(`${pythonPath}.executed`),{code:'ENOENT'});
  const metadata=path.join(packages,'mlx-0.32.4.dist-info','METADATA');
  await fs.writeFile(metadata,`Name: mlx\nVersion: ${root}\n`);
  assert.deepEqual((await inspectMlxPrerequisite(input)).versions,[{package:'mlx-lm',version:'0.32.2'}]);
  assert.equal((await checkRuntimeRelease('mlx',()=>inspectMlxPrerequisite(input))).comparison,'unknown');
  await fs.rename(packages,path.join(root,'foreign-metadata'));
  await fs.symlink(path.join(root,'foreign-metadata'),packages);
  assert.deepEqual((await inspectMlxPrerequisite(input)).versions,[]);
  await fs.unlink(pythonPath);
  assert.equal((await inspectMlxPrerequisite(input)).state,'unavailable');
});

test('oMLX version check compares to the reviewed release, including when installation is missing',async()=>{
  const check=await checkRuntimeRelease('omlx',async () => ({
    component:'omlx',state:'missing',versions:[],detectedAt:null,
  }));
  assert.deepEqual(check.approvedVersions,[{package:'omlx',version:'0.8.2'}]);
  assert.equal(check.comparison,'unknown');
});

test('a matching oMLX version claim cannot substitute for app verification in Prerequisites', async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-omlx-version-claim-')));
  const previous=process.env.ZEROOS_OMLX_APP_PATH;
  t.after(async()=>{
    if (previous===undefined) delete process.env.ZEROOS_OMLX_APP_PATH;
    else process.env.ZEROOS_OMLX_APP_PATH=previous;
    await fs.rm(root,{recursive:true,force:true});
  });
  const app=path.join(root,'oMLX.app');
  process.env.ZEROOS_OMLX_APP_PATH=app;
  const probe=await inspectRuntimePrerequisite('omlx');
  assert.equal(probe.state,process.platform==='darwin'&&process.arch==='arm64'?'missing':'unavailable');
  const contents=path.join(app,'Contents');
  const interpreter=path.join(contents,'Resources','Python','cpython-3.11','bin','python3.11');
  await fs.mkdir(path.dirname(interpreter),{recursive:true});
  await fs.writeFile(interpreter,'#!/bin/sh\nexit 99\n',{mode:0o700});
  await fs.mkdir(path.join(contents,'_CodeSignature'));
  const seal=path.join(contents,'_CodeSignature','CodeResources');
  await fs.writeFile(seal,'bad seal');
  await fs.truncate(seal,18_276_192);
  await fs.writeFile(path.join(contents,'Info.plist'),'<plist><dict><key>CFBundleShortVersionString</key><string>0.8.2</string></dict></plist>');
  assert.deepEqual(await inspectRuntimePrerequisite('omlx'),{component:'omlx',state:'unavailable',versions:[],detectedAt:null});
  assert.equal((await checkRuntimeRelease('omlx')).comparison,'unknown');
});

test('Prerequisites skips a FIFO at pyvenv.cfg without blocking on another process', async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-prerequisite-fifo-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const pythonPath=path.join(root,'bin','python');
  const workerPath=fileURLToPath(new URL('./mlxRuntimeWorker.py',import.meta.url));
  await fs.mkdir(path.dirname(pythonPath));
  await fs.writeFile(pythonPath,'#!/bin/sh\nexit 1\n',{mode:0o700});
  await run('/usr/bin/mkfifo',[path.join(root,'pyvenv.cfg')]);
  const moduleURL=new URL('./runtimePrerequisites.ts',import.meta.url).href;
  const input={pythonPath,workerPath,rootAuthority:'selected'};
  const {stdout}=await run(process.execPath,['--import','tsx','--input-type=module','-e',
    `import {inspectMlxPrerequisite} from ${JSON.stringify(moduleURL)}; process.stdout.write(JSON.stringify(await inspectMlxPrerequisite(${JSON.stringify(input)})));`,
  ],{cwd:fileURLToPath(new URL('..',import.meta.url)),timeout:5_000,killSignal:'SIGKILL'});
  const observed=JSON.parse(stdout);
  assert.equal(observed.state,'detected');
  assert.deepEqual(observed.versions,[]);
});

test('a readiness observation returns only verified current assigned text choices and does not create settings', async t => {
  const {library, configurationDirectory, first} = await setup(t);
  const empty = await library.observeTextSelections();
  assert.deepEqual(empty, {chat: {state: 'unset'}, coding: {state: 'unset'}, research: {state: 'unset'}});
  await assert.rejects(fs.stat(configurationDirectory), {code: 'ENOENT'});
  const selected = (await library.getModelLibrary()).models.find(row => row.name === 'First model')!;
  await library.updateModelLibrary({action: 'approve', modelId: selected.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'chat', modelId: selected.id}, check);
  const ready = await library.observeTextSelections();
  assert.equal(ready.chat.state, 'available');
  assert.equal(ready.chat.state === 'available' ? ready.chat.model.id : null, selected.id);
  assert.deepEqual(ready.coding, {state: 'unset'});
  await fs.unlink(path.join(first, 'model.safetensors'));
  assert.deepEqual((await library.observeTextSelections()).chat, {state: 'unavailable', fit: 'fits'});
});

test('the readiness producer reports an approved, assigned but cold Chat model as waiting', async t => {
  const {library} = await setup(t);
  const selected = (await library.getModelLibrary()).models.find(row => row.name === 'First model')!;
  await library.updateModelLibrary({action:'approve', modelId:selected.id}, check);
  await library.updateModelLibrary({action:'assign', role:'chat', modelId:selected.id}, check);
  // Only the location of the Model Library changes. The saved assignment, fingerprint,
  // worker residency observation and readiness projection use their real implementations.
  t.mock.module(new URL('./modelLibrary.ts', import.meta.url).href, {namedExports: {
    observeTextSelections: library.observeTextSelections, ModelLibraryError,
  }});
  const {observeTextReadiness} = await import('./roleModels.js');
  const facts = await observeTextReadiness();
  assert.equal(facts.chat.model, selected.name);
  assert.equal(facts.chat.selection, 'assigned');
  assert.equal(facts.chat.admission, 'unknown');
  assert.equal(facts.chat.residency, 'cold');
  assert.equal(facts.chat.readiness, 'waiting');
  assert.equal(facts.reasoning, 'unknown');
});

test('readiness rejects a byte-identical store replacement while verifying an assigned artifact', async t => {
  const {library, options, configurationDirectory} = await setup(t);
  const selected = (await library.getModelLibrary()).models.find(row => row.name === 'First model')!;
  await library.updateModelLibrary({action: 'approve', modelId: selected.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'chat', modelId: selected.id}, check);
  const file = path.join(configurationDirectory, 'model-library.json');
  const bytes = await fs.readFile(file);
  const replacement = path.join(configurationDirectory, 'synthetic-replacement');
  const interrupted = createModelLibrary({...options, builtInSources: async () => {
    await fs.writeFile(replacement, bytes, {mode: 0o600});
    await fs.rename(replacement, file);
    return options!.builtInSources!();
  }});
  await assert.rejects(interrupted.observeTextSelections(), /could not be read safely/);
  assert.deepEqual(await fs.readFile(file), bytes);
});

test('discovery reads metadata, keeps model paths private, and requires approval before assignment or use', async t => {
  const {library, configurationDirectory, first, sources} = await setup(t);
  await fs.writeFile(path.join(sources, 'example.gguf'), 'GGUF fixture');
  await fs.writeFile(path.join(sources, 'impostor.gguf'), 'not a model');
  await fs.symlink(first, path.join(sources, 'linked-folder'));
  const outsideModel = path.join(path.dirname(sources), 'private');
  await writeFixture(outsideModel, 'Never exposed');
  await fs.symlink(outsideModel, path.join(sources, 'untrusted'));
  await assert.rejects(fs.stat(configurationDirectory), {code: 'ENOENT'});
  const inventory = await library.getModelLibrary();
  assert.deepEqual(inventory.models.map(model => model.name), ['example.gguf', 'First model', 'Second model']);
  assert.doesNotMatch(JSON.stringify(inventory), new RegExp(sources));
  assert.deepEqual(inventory.assignments, {chat: null, coding: null, research: null});
  assert.equal(inventory.autoPick, false);
  assert.equal(inventory.models.every(model => !model.approved), true);
  assert.equal(inventory.models[0].availability, 'unsupported');
  const firstModel = inventory.models[1];
  assert.equal(firstModel.quantizationBits, 4);
  assert.equal(firstModel.parameters, 9_000_000_000);
  assert.equal(firstModel.contextTokens, 32768);
  assert.equal(firstModel.fit, 'fits');
  await assert.rejects(library.resolveApprovedModel(firstModel.id), /Approve this model/);
  await assert.rejects(library.updateModelLibrary({action: 'assign', role: 'coding', modelId: firstModel.id}, check), /Approve this model/);
  await assert.rejects(library.updateModelLibrary({action: 'approve', modelId: inventory.models[0].id}, check), /has changed/);
  await assert.rejects(fs.stat(configurationDirectory), {code: 'ENOENT'});
  await library.updateModelLibrary({action: 'approve', modelId: firstModel.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'coding', modelId: firstModel.id}, check);
  const resolved = await library.resolveModelSelection('coding');
  assert.equal(resolved.source, 'assignment');
  assert.equal(resolved.model.modelPath, first);
  assert.equal(resolved.model.locatorKind, 'approved-directory');
  assert.match(resolved.model.modelSnapshot, /^[a-f\d]{40}$/);
  await resolved.model.revalidate();
  assert.equal((await fs.stat(path.join(configurationDirectory, 'model-library.json'))).mode & 0o777, 0o600);
});

test('missing parameter metadata can be read from the model headers without loading weights', async t => {
  const {library, sources} = await setup(t);
  await writeFixture(path.join(sources, 'third'), 'Third model', null);
  assert.equal((await library.getModelLibrary()).models.find(model => model.name === 'Third model')?.parameters, 2);
});

test('model folders come from the Mac picker only, and cancellation or refused authority never writes', async t => {
  const {options, root, configurationDirectory} = await setup(t);
  const folder = path.join(root, 'external-choices');
  await writeFixture(folder, 'Chosen');
  let picks = 0;
  const cancelled = createModelLibrary({...options, pickFolder: async () => {picks++; return {cancelled: true};}});
  await assert.rejects(cancelled.updateModelLibrary({action: 'choose-folder', path: folder}, check), /valid model setting/);
  assert.equal(picks, 0);
  await cancelled.updateModelLibrary({action: 'choose-folder'}, check);
  assert.equal(picks, 1);
  await assert.rejects(fs.stat(configurationDirectory), {code: 'ENOENT'});
  const link = path.join(root, 'alias');
  await fs.symlink(folder, link);
  const unsafe = createModelLibrary({...options, pickFolder: async () => ({cancelled: false, path: link})});
  await assert.rejects(unsafe.updateModelLibrary({action: 'choose-folder'}, check), /could not be verified/);
  const protectedScope = createModelLibrary({...options, restrictedRoots: async () => ({dataRoot: folder}),
    pickFolder: async () => ({cancelled: false, path: folder})});
  await assert.rejects(protectedScope.updateModelLibrary({action: 'choose-folder'}, check), /contains local models/);
  const library = createModelLibrary({...options, pickFolder: async () => ({cancelled: false, path: folder})});
  await assert.rejects(library.updateModelLibrary({action: 'choose-folder'}, () => {if (++picks >= 3) throw Error('Consent expired.');}), /Consent expired/);
  await assert.rejects(fs.stat(configurationDirectory), {code: 'ENOENT'});
  const inventory = await library.updateModelLibrary({action: 'choose-folder'}, check);
  const picked = inventory.folders.find(row => !row.builtIn)!;
  const model = inventory.models.find(row => row.folderId === picked.id)!;
  assert.equal(model.name, 'Chosen');
  await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'chat', modelId: model.id}, check);
  const remaining = await library.updateModelLibrary({action: 'remove-folder', folderId: picked.id}, check);
  assert.equal(remaining.assignments.chat, null);
  assert.equal(remaining.models.some(row => row.id === model.id), false);
  assert.equal((await fs.stat(path.join(folder, 'model.safetensors'))).isFile(), true);

  const native = createStorageFolderChooser(async (file, args) => {
    assert.equal(file, '/usr/bin/osascript');
    assert.match(args.join(' '), /Choose a folder for local models/);
    return {stdout: folder + '/\n'};
  }, 'darwin', 'models');
  assert.deepEqual(await native(), {cancelled: false, path: folder});
});

test('the model picker reports confirmed timeouts and preserves Cancel and launch errors', async t => {
  const {options, configurationDirectory} = await setup(t);
  type Runner = NonNullable<Parameters<typeof createStorageFolderChooser>[0]>;
  const choose = (run: Runner) => createModelLibrary({...options,
    pickFolder: createStorageFolderChooser(run, 'darwin', 'models')}).updateModelLibrary({action: 'choose-folder'}, check);
  const timeout = {name: 'ModelLibraryError', message: 'The folder picker timed out. Click Choose folder again.'};
  await t.test('process timeout', async () => {
    await assert.rejects(choose(async (_file, _args, options) => {
      assert.equal(options.timeout, 120_000);
      throw Object.assign(new Error('osascript'), {killed: true, signal: 'SIGTERM', code: null});
    }), timeout);
  });
  await t.test('Apple event timeout', async () => {
    await assert.rejects(choose(async (_file, args) => {
      assert.match(args[1], /on error number -1712\nreturn "__ZEROOS_PICKER_TIMED_OUT__"/);
      return {stdout: '__ZEROOS_PICKER_TIMED_OUT__\n'};
    }), timeout);
  });
  await choose(async () => ({stdout: '__ZEROOS_CANCELLED__\n'}));
  for (const error of [new Error('spawn failed'), Object.assign(new Error('external signal'), {killed: false, signal: 'SIGTERM', code: null})]) {
    await assert.rejects(choose(async () => {throw error;}), {name: 'ModelLibraryError', message: 'The folder picker could not open. Try again.'});
  }
  await assert.rejects(fs.stat(configurationDirectory), {code: 'ENOENT'});
});

test('an unavailable external volume retains approvals and reconnects only to its original identity', async t => {
  const {options, root} = await setup(t);
  const mountBefore = path.join(root, 'first-volume-mount'), mountAfter = path.join(root, 'second-volume-mount');
  const folder = path.join(mountBefore, 'Approved folder');
  await writeFixture(path.join(folder, 'model'), 'External model');
  let currentMount = mountBefore;
  let connected = true;
  let currentUuid = UUID;
  const library = createModelLibrary({...options, builtInSources: async () => [],
    pickFolder: async () => ({cancelled: false, path: folder}),
    findVolume: async uuid => connected && uuid === currentUuid ? {uuid, mount: currentMount} : null,
    volumeForPath: async () => connected ? {uuid: currentUuid, mount: currentMount} : null,
  });
  const added = await library.updateModelLibrary({action: 'choose-folder'}, check);
  const id = added.models[0].id;
  await library.updateModelLibrary({action: 'approve', modelId: id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'chat', modelId: id}, check);
  const held = await library.resolveApprovedModel(id);
  connected = false;
  const offline = await library.getModelLibrary();
  assert.equal(offline.models[0].approved, true);
  assert.equal(offline.models[0].availability, 'disconnected');
  assert.equal(offline.assignments.chat, id);
  assert.equal(offline.folders[0].available, false);
  await assert.rejects(library.resolveApprovedModel(id), /drive is disconnected/);
  await assert.rejects(held.revalidate(), /drive is disconnected/);
  connected = true;
  currentUuid = '70d19306-5ee9-410d-9c38-4effc4876ed5';
  assert.equal((await library.getModelLibrary()).models[0].availability, 'disconnected');
  currentUuid = UUID;
  await fs.rename(mountBefore, mountAfter);
  currentMount = mountAfter;
  const attached = await library.getModelLibrary();
  assert.equal(attached.models[0].id, id);
  assert.equal(attached.models[0].availability, 'available');
  assert.equal((await library.resolveModelSelection('chat')).model.modelPath, path.join(mountAfter, 'Approved folder', 'model'));
  await assert.rejects(held.revalidate(), /has changed/);
  const approvedModel = await library.resolveApprovedModel(id);
  await fs.writeFile(path.join(approvedModel.modelPath, 'model.safetensors'), 'Changed file');
  await assert.rejects(approvedModel.revalidate(), /has changed/);
  assert.equal((await library.getModelLibrary()).models[0].availability, 'changed');
});

test('per-chat choices are scoped, persisted, and preference changes apply only to the next request', async t => {
  const {library, options, configurationDirectory} = await setup(t);
  const [first, second] = (await library.getModelLibrary()).models;
  await Promise.all([first, second].map(model => library.updateModelLibrary({action: 'approve', modelId: model.id}, check)));
  await Promise.all([
    library.updateModelLibrary({action: 'assign', role: 'coding', modelId: first.id}, check),
    library.updateModelLibrary({action: 'auto-pick', enabled: true}, check),
  ]);
  await library.setCodingModelOverride('owner', 'chatA', second.id, check, 'scopeA');
  const restarted = createModelLibrary(options);
  assert.equal((await restarted.getModelLibrary()).autoPick, true);
  assert.equal((await restarted.getCodingModelChoices('owner', 'chatA', 'scopeA')).override, second.id);
  assert.equal((await restarted.getCodingModelChoices('owner', 'chatA', 'scopeB')).override, null);
  assert.equal((await restarted.getCodingModelChoices('another-owner', 'chatA', 'scopeA')).override, null);
  assert.equal((await restarted.getCodingModelChoices('owner', 'chatB', 'scopeA')).override, null);
  const override = await restarted.resolveModelSelection('coding', 'owner', 'chatA', 'scopeA');
  assert.equal(override.model.id, second.id);
  assert.equal(override.source, 'chat-override');
  assert.equal((await restarted.resolveModelSelection('coding', 'owner', 'chatA', 'scopeB')).model.id, first.id);
  const raw = await fs.readFile(path.join(configurationDirectory, 'model-library.json'), 'utf8');
  assert.doesNotMatch(raw, /chatA|scopeA|another-owner/);
  await restarted.updateModelLibrary({action: 'remove', modelId: second.id}, check);
  await assert.doesNotReject(override.model.revalidate());
  await assert.rejects(restarted.resolveApprovedModel(second.id), /Approve this model/);
  assert.equal((await restarted.resolveModelSelection('coding', 'owner', 'chatA', 'scopeA')).model.id, first.id);
});

test('a cold service keeps valid approvals selectable and offers reapproval only for verifiable changes', async t => {
  const {library, options, first, sources} = await setup(t);
  const [one, two] = (await library.getModelLibrary()).models;
  for (const model of [one, two]) await library.updateModelLibrary({action:'approve', modelId:model.id}, check);
  await library.updateModelLibrary({action:'assign', role:'chat', modelId:one.id}, check);
  let sourceAvailable = false;
  const cold = createModelLibrary({...options, builtInSources: async () => sourceAvailable ? [{directory:sources}] : []});
  const missingSource = await cold.getModelLibrary();
  assert.equal(missingSource.assignments.chat, one.id);
  assert.ok(missingSource.models.every(model => model.approved && model.availability === 'changed' && !model.reapprovalAvailable));
  sourceAvailable = true;
  const unchanged = await cold.getModelLibrary();
  assert.deepEqual(unchanged.models.map(model => [model.approved, model.availability, model.fit]),
    [[true, 'available', 'fits'], [true, 'available', 'fits']]);
  assert.equal(unchanged.assignments.chat, one.id);
  await cold.updateModelLibrary({action:'assign', role:'chat', modelId:two.id, selectionRevision:unchanged.selectionRevision}, check);
  assert.equal((await cold.resolveModelSelection('chat')).model.id, two.id);

  await fs.appendFile(path.join(first, 'config.json'), '\n');
  const changed = (await cold.getModelLibrary()).models.find(model => model.id === one.id)!;
  assert.equal(changed.availability, 'changed');
  assert.equal(changed.reapprovalAvailable, true);
  await assert.rejects(cold.updateModelLibrary({action:'assign', role:'chat', modelId:one.id}, check), /has changed/);
  const reapproved = await cold.updateModelLibrary({action:'approve', modelId:one.id}, check);
  assert.equal(reapproved.models.find(model => model.id === one.id)?.availability, 'available');
  assert.equal(reapproved.assignments.chat, two.id);

  await fs.unlink(path.join(first, 'model.safetensors'));
  const missing = (await cold.getModelLibrary()).models.find(model => model.id === one.id)!;
  assert.equal(missing.availability, 'changed');
  assert.equal(missing.reapprovalAvailable, undefined);
  await assert.rejects(cold.updateModelLibrary({action:'approve', modelId:one.id}, check), /has changed/);
});

test('a directory timestamp alone preserves new text approvals across reopen without relaxing the active worker pin', async t => {
  const {library, options, first, configurationDirectory} = await setup(t);
  const [{id}] = (await library.getModelLibrary()).models;
  await library.updateModelLibrary({action:'approve', modelId:id}, check);
  for (const role of ['chat', 'coding']) await library.updateModelLibrary({action:'assign', role, modelId:id}, check);
  await library.setCodingModelOverride('owner', 'example', id, check, 'scope');
  const held = await library.resolveApprovedModel(id);
  const settings = path.join(configurationDirectory, 'model-library.json');
  const bytes = await fs.readFile(settings);
  const later = new Date(Date.now() + 10_000);
  await fs.utimes(first, later, later);
  await assert.rejects(held.revalidate(), /has changed/);
  const cold = createModelLibrary(options);
  const checkSaved = async () => {
    const view = await cold.getModelLibrary();
    assert.equal(view.models.find(row => row.id === id)?.availability, 'available');
    assert.equal(view.assignments.chat, id);
    const choices = await cold.getCodingModelChoices('owner', 'example', 'scope');
    assert.equal(choices.models[0].availability, 'available');
    assert.equal(choices.assignment, id);
    assert.equal(choices.override, id);
    for (const role of ['chat', 'coding'] as const) assert.equal((await cold.resolveModelSelection(role)).model.id, id);
    assert.deepEqual(await fs.readFile(settings), bytes);
  };
  await checkSaved();
  const finder = path.join(first, '.DS_Store');
  await fs.writeFile(finder, 'fixture');
  await assert.rejects(cold.resolveApprovedModel(id), /has changed/);
  await fs.unlink(finder);
  await checkSaved();
  await fs.chmod(first, ((await fs.stat(first)).mode & 0o777) ^ 0o010);
  await assert.rejects(cold.resolveApprovedModel(id), /has changed/);
});

test('text approval still rejects touched files, byte-identical replacements and a replacement model directory', async t => {
  const {library, first, root} = await setup(t);
  const [{id}] = (await library.getModelLibrary()).models;
  const approve = () => library.updateModelLibrary({action:'approve', modelId:id}, check);
  const blocked = async () => {
    await assert.rejects(library.resolveApprovedModel(id), /has changed/);
    await assert.rejects(library.updateModelLibrary({action:'assign', role:'chat', modelId:id}, check), /has changed/);
    assert.equal((await library.getCodingModelChoices('owner')).models[0].availability, 'changed');
  };
  await approve();
  const weights = path.join(first, 'model.safetensors');
  const later = new Date(Date.now() + 10_000);
  await fs.utimes(weights, later, later);
  await blocked();
  await approve();
  await fs.rename(weights, path.join(root, 'saved-weights'));
  await fs.copyFile(path.join(root, 'saved-weights'), weights);
  await blocked();
  await approve();
  const original = path.join(root, 'original');
  await fs.rename(first, original);
  await fs.mkdir(first);
  for (const name of await fs.readdir(original)) await fs.rename(path.join(original, name), path.join(first, name));
  await blocked();
});

test('exact legacy approval works until directory drift, then requires explicit renewal and reselection', async t => {
  const {library, first, sources, configurationDirectory, options} = await setup(t);
  const [{id}] = (await library.getModelLibrary()).models;
  await library.updateModelLibrary({action:'approve', modelId:id}, check);
  await library.updateModelLibrary({action:'assign', role:'chat', modelId:id}, check);
  const file = path.join(configurationDirectory, 'model-library.json');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  const {inspectModelArtifact} = await import('./modelLibraryScan.js');
  saved.approvals[0].fingerprint = (await inspectModelArtifact(first, sources)).approvalFingerprint;
  await fs.writeFile(file, JSON.stringify(saved));
  const legacy = await fs.readFile(file);
  const cold = createModelLibrary(options);
  assert.equal((await cold.resolveModelSelection('chat')).model.id, id);
  assert.equal((await cold.getModelLibrary()).models[0].availability, 'available');
  const later = new Date(Date.now() + 10_000);
  await fs.utimes(first, later, later);
  await assert.rejects(cold.resolveApprovedModel(id), /has changed/);
  assert.equal((await cold.getModelLibrary()).models[0].reapprovalAvailable, true);
  assert.deepEqual(await fs.readFile(file), legacy);
  const renewed = await cold.updateModelLibrary({action:'approve', modelId:id}, check);
  assert.equal(renewed.assignments.chat, null);
  assert.equal(renewed.models[0].availability, 'available');
});

test('a legacy chosen local folder with a changed device stays unavailable until its original identity returns', async t => {
  const {options, sources, configurationDirectory} = await setup(t);
  const {observeModelFolder} = await import('./modelLibraryScan.js');
  const deps = {...options, builtInSources: async () => [], systemDataUuid: () => UUID,
    pickFolder: async () => ({cancelled:false as const, path:sources})};
  const initial = createModelLibrary({...deps, systemDataUuid: () => null});
  const [model] = (await initial.updateModelLibrary({action:'choose-folder'}, check)).models;
  await initial.updateModelLibrary({action:'approve', modelId:model.id}, check);
  await initial.updateModelLibrary({action:'assign', role:'chat', modelId:model.id}, check);
  const file = path.join(configurationDirectory, 'model-library.json'), before = await fs.readFile(file);
  let changed = true;
  const current = createModelLibrary({...deps, observeFolder: async (...args: Parameters<typeof observeModelFolder>) => {
    const actual = await observeModelFolder(...args);
    return changed ? {...actual,device:String(BigInt(actual.device!)+1n)} : actual;
  }});
  const view = await current.getModelLibrary();
  assert.deepEqual(view.folders.map(f => [f.id, f.builtIn, f.external, f.available]), [[model.folderId, false, false, false]]);
  assert.deepEqual(view.models.map(m => [m.id, m.approved, m.availability, m.reapprovalAvailable]), [[model.id, true, 'changed', undefined]]);
  await assert.rejects(current.resolveModelSelection('chat'), /changed/);
  await assert.rejects(current.updateModelLibrary({action:'approve', modelId:model.id}, check), /changed/);
  changed = false;
  assert.equal((await current.getModelLibrary()).models.find(m=>m.id===model.id)?.availability, 'available');
  assert.equal((await current.resolveModelSelection('chat')).model.id, model.id);
  assert.deepEqual(await fs.readFile(file), before);
});

test('internal built-in model approvals survive device renumbering only on the verified Data volume', async t => {
  const {options, configurationDirectory} = await setup(t);
  const {observeModelFolder} = await import('./modelLibraryScan.js');
  let device = '71', uuid: string | null = UUID;
  let replaced: 'birth' | 'inode' | null = null;
  const deps = {...options, systemDataUuid: () => uuid, observeFolder: async (...args: Parameters<typeof observeModelFolder>) => {
    const actual = await observeModelFolder(...args);
    return {...actual, device, ...(replaced ? {[replaced]:String(BigInt(actual[replaced])+1n)} : {})};
  }};
  const original = createModelLibrary(deps);
  const [model] = (await original.getModelLibrary()).models;
  await original.updateModelLibrary({action:'approve', modelId:model.id}, check);
  await original.updateModelLibrary({action:'assign', role:'chat', modelId:model.id}, check);
  const file = path.join(configurationDirectory, 'model-library.json');
  const before = await fs.readFile(file);
  assert.equal(JSON.parse(before.toString()).approvals[0].identity.volume?.uuid, UUID);
  device = '72';
  const restarted = createModelLibrary(deps);
  assert.equal((await restarted.getModelLibrary()).models[0].availability, 'available');
  assert.equal((await restarted.resolveModelSelection('chat')).model.id, model.id);
  assert.equal((await restarted.getCodingModelChoices('owner')).models[0].availability, 'available');
  for (const otherVolume of ['70d19306-5ee9-410d-9c38-4effc4876ed5', null]) {
    uuid = otherVolume;
    assert.equal((await restarted.getModelLibrary()).models.find(row=>row.id===model.id)?.reapprovalAvailable, undefined);
    await assert.rejects(restarted.resolveModelSelection('chat'), /changed/);
  }
  uuid = UUID;
  for (const field of ['birth', 'inode'] as const) {
    replaced = field;
    assert.equal((await restarted.getModelLibrary()).models.find(row=>row.id===model.id)?.reapprovalAvailable, undefined);
    await assert.rejects(restarted.resolveModelSelection('chat'), /changed/);
  }
  assert.deepEqual(await fs.readFile(file), before);
});

test('a legacy built-in approval can renew only its exact model after the internal device number changes', async t => {
  const {options, sources, second, configurationDirectory} = await setup(t);
  const {observeModelFolder} = await import('./modelLibraryScan.js');
  let device = '71', uuid: string | null = null;
  const deps = {...options, systemDataUuid: () => uuid, observeFolder: async (...args: Parameters<typeof observeModelFolder>) =>
    ({...await observeModelFolder(...args), device})};
  await writeFixture(path.join(sources, 'third'), 'Third model');
  const original = createModelLibrary(deps);
  const [one, two, three] = (await original.getModelLibrary()).models;
  for (const model of [one, two, three]) await original.updateModelLibrary({action:'approve', modelId:model.id}, check);
  await original.updateModelLibrary({action:'assign', role:'chat', modelId:one.id}, check);
  const file = path.join(configurationDirectory, 'model-library.json'), before = await fs.readFile(file);
  assert.equal(JSON.parse(before.toString()).approvals[0].identity.volume, null);
  device = '72';
  uuid = UUID;
  const current = createModelLibrary(deps);
  await fs.appendFile(path.join(second, 'config.json'), ' ');
  await writeFixture(path.join(sources, 'unseen'), 'New unapproved weights');
  const preview = await current.getModelLibrary();
  const rows = preview.models;
  assert.equal(rows.length, 3);
  assert.equal(rows.find(row=>row.id===one.id)?.approvalVolumeChanged, true);
  assert.equal(rows.find(row=>row.id===three.id)?.approvalVolumeChanged, true);
  assert.equal(rows.find(row=>row.id===two.id)?.reapprovalAvailable, undefined);
  await assert.rejects(current.resolveModelSelection('chat'), /changed/);
  await assert.rejects(current.updateModelLibrary({action:'approve', modelId:two.id}, check), /changed/);
  assert.deepEqual(await fs.readFile(file), before);
  const renewed = await current.updateModelLibrary({action:'approve', modelId:one.id}, check);
  assert.equal(renewed.assignments.chat, null);
  assert.equal(renewed.models.find(row=>row.id===one.id)?.availability, 'available');
  assert.equal(renewed.models.find(row=>row.id===two.id)?.reapprovalAvailable, undefined);
  assert.equal(renewed.models.find(row=>row.id===three.id)?.approvalVolumeChanged, true);
  await assert.rejects(current.resolveApprovedModel(three.id), /changed/);
  await assert.rejects(current.updateModelLibrary({action:'assign',role:'chat',modelId:one.id,selectionRevision:preview.selectionRevision},check), /settings changed/i);
  assert.equal(JSON.parse((await fs.readFile(file)).toString()).approvals.find((row:{id:string})=>row.id===two.id).identity.volume, null);
  await current.updateModelLibrary({action:'assign', role:'chat', modelId:one.id}, check);
  device = '73';
  assert.equal((await createModelLibrary(deps).resolveModelSelection('chat')).model.id, one.id);
});

test('reapproval of changed files clears every prior choice for that model', async t => {
  const {library, options, first} = await setup(t);
  const [changed, other] = (await library.getModelLibrary()).models;
  for (const model of [changed, other]) {
    await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  }
  await library.updateModelLibrary({action: 'assign', role: 'chat', modelId: changed.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'coding', modelId: changed.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'research', modelId: other.id}, check);
  await library.setCodingModelOverride('owner', 'edited-model', changed.id, check);
  await library.setCodingModelOverride('owner', 'unrelated-model', other.id, check);
  const old = await library.resolveApprovedModel(changed.id);

  const repeated = await library.updateModelLibrary({action: 'approve', modelId: changed.id}, check);
  assert.deepEqual(repeated.assignments, {chat: changed.id, coding: changed.id, research: other.id});
  assert.equal((await library.getCodingModelChoices('owner', 'edited-model')).override, changed.id);
  const shown = (await library.getModelLibrary()).selectionRevision;
  const shownInCoding = (await library.getCodingModelChoices('owner', 'edited-model')).selectionRevision;

  await fs.appendFile(path.join(first, 'config.json'), '\n');
  await assert.rejects(old.revalidate(), /has changed/);
  const reapproval = library.updateModelLibrary({action: 'approve', modelId: changed.id}, check);
  const oldSettings = assert.rejects(library.updateModelLibrary({
    action: 'assign', role: 'chat', modelId: changed.id, selectionRevision: shown,
  }, check), /settings changed/i);
  const oldCoding = assert.rejects(library.setCodingModelOverride(
    'owner', 'edited-model', changed.id, check, undefined, shownInCoding,
  ), /settings changed/i);
  const reapproved = await reapproval;
  await Promise.all([oldSettings, oldCoding]);
  assert.deepEqual(reapproved.assignments, {chat: null, coding: null, research: other.id});
  const restarted = createModelLibrary(options);
  assert.equal((await restarted.getCodingModelChoices('owner', 'edited-model')).override, null);
  assert.equal((await restarted.getCodingModelChoices('owner', 'unrelated-model')).override, other.id);
  assert.deepEqual((await restarted.getModelLibrary()).assignments, reapproved.assignments);
  assert.notEqual((await restarted.resolveApprovedModel(changed.id)).modelFingerprint, old.modelFingerprint);
  await assert.rejects(restarted.updateModelLibrary({
    action: 'assign', role: 'chat', modelId: changed.id, selectionRevision: shown,
  }, check), /settings changed/i);
  const current = (await restarted.getModelLibrary()).selectionRevision;
  await restarted.updateModelLibrary({action: 'assign', role: 'chat', modelId: changed.id, selectionRevision: current}, check);
  assert.equal((await restarted.resolveModelSelection('chat')).model.id, changed.id);
});

test('a model that exceeds the Mac memory estimate is approved for the library and refused for use', async t => {
  const {options} = await setup(t);
  const library = createModelLibrary({...options, totalMemory: () => 2 * GIB});
  const [model] = (await library.getModelLibrary()).models;
  assert.equal(model.fit, 'too-large');
  await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  await assert.rejects(library.updateModelLibrary({action: 'assign', role: 'coding', modelId: model.id}, check), /too big/);
  await assert.rejects(library.resolveApprovedModel(model.id), /too big/);
});

test('HF cache allows only repository-local content-addressed blobs and inventory agrees with the inference worker', async t => {
  const {library, sources, root} = await setup(t);
  const repo = path.join(sources, 'models--example--Fixture'), blobs = path.join(repo, 'blobs');
  const snapshot = path.join(repo, 'snapshots', REVISION);
  await writeFixture(snapshot, 'Cached model');
  await fs.mkdir(blobs);
  const weight = path.join(snapshot, 'model.safetensors'), hash = 'a'.repeat(64);
  await fs.rename(weight, path.join(blobs, hash));
  await fs.symlink('../../blobs/' + hash, weight);
  const model = (await library.getModelLibrary()).models.find(row => row.name === 'Cached model')!;
  assert.equal(model.availability, 'available');
  await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  const bound = await library.resolveApprovedModel(model.id);
  assert.equal(bound.locatorKind, 'hf-snapshot');
  assert.equal(bound.modelSnapshot, REVISION);
  const script = path.join(process.cwd(), 'server', 'omlx');
  await t.test('Python worker and Node use the same fingerprint', async parity => {
    const interpreters = ['python3', '/opt/homebrew/bin/python3', '/usr/local/bin/python3'];
    let interpreter: string | undefined;
    for (const executable of interpreters) {
      const supported = await run(executable, ['-B', '-c', 'import sys;sys.exit(sys.version_info < (3,10))'])
        .then(() => true, () => false);
      if (supported) { interpreter = executable; break; }
    }
    if (!interpreter) { parity.skip('Python 3.10 or newer is unavailable'); return; }
    const python = await run(interpreter, ['-B', '-c',
      'import sys;sys.path.insert(0,sys.argv[1]);from modelPin import snapshot_fingerprint;print(snapshot_fingerprint(sys.argv[2]))',
      script, snapshot]);
    assert.equal(python.stdout.trim(), bound.modelFingerprint);
  });
  await fs.rename(path.join(blobs, hash), path.join(root, hash));
  await fs.symlink(path.join(root, hash), path.join(blobs, hash));
  await assert.rejects(bound.revalidate(), /has changed/);
  assert.equal((await library.getModelLibrary()).models.find(row => row.id === model.id)?.availability, 'changed');
});

test('corrupt model settings are reported and never silently replaced', async t => {
  const {library, configurationDirectory} = await setup(t);
  await fs.mkdir(configurationDirectory, {mode: 0o700});
  const file = path.join(configurationDirectory, 'model-library.json');
  const invalid = '{"version":1}';
  await fs.writeFile(file, invalid, {mode: 0o600});
  const error = {name: ModelLibraryError.name, message: 'Model settings could not be read safely.'};
  await assert.rejects(library.getModelLibrary(), error);
  await assert.rejects(library.updateModelLibrary({action: 'auto-pick', enabled: true}, check), error);
  assert.equal(await fs.readFile(file, 'utf8'), invalid);
});

test('model fit follows the current reserve and Manual zero limits use physical memory', async t => {
  const {options} = await setup(t);
  // 206 fix 4: "Fits" uses the model-load reserve (the emergency reserve column).
  let limits = {emergencyReserveGb:23, highHeadroomGb:23.5, optionalLoadHeadroomGb:24,
    sustainedSwapThresholdGb:3, swapRiseThresholdGb:0.5};
  const library = createModelLibrary({...options, ramPolicy:() => ({limits})});
  const [model] = (await library.getModelLibrary()).models;
  assert.equal(model.fit, 'too-large');
  await library.updateModelLibrary({action:'approve',modelId:model.id},check);
  await assert.rejects(library.resolveApprovedModel(model.id), /too big/);
  limits = {...limits, emergencyReserveGb:0, highHeadroomGb:0, optionalLoadHeadroomGb:0};
  assert.equal((await library.getModelLibrary()).models[0].fit, 'fits');
  assert.equal((await library.resolveApprovedModel(model.id)).id, model.id);
});

test('ambiguous and newer stores refuse before publication and retain the original bytes', async t => {
  const {library, configurationDirectory} = await setup(t);
  await fs.mkdir(configurationDirectory, {mode: 0o700});
  const file = path.join(configurationDirectory, 'model-library.json');
  const v1 = '{"version":1,"folders":[],"approvals":[],"assignments":{"chat":null,"coding":null,"research":null},"overrides":[],"autoPick":false}';
  const cases = [
    [v1.replace('"version":1', '"version":3,"version":1'), 'STORE_CORRUPT'],
    [v1.replace('"chat":null', String.raw`"chat":null,"ch\u0061t":null`), 'STORE_CORRUPT'],
    ['{"version":3,"futureShape":{"token":null}}', 'STORE_NEWER'],
    ['{"version":3,"futureShape":{"x":1,"x":2}}', 'STORE_CORRUPT'],
  ];
  for (const [raw, code] of cases) {
    await fs.writeFile(file, raw, {mode: 0o600});
    const before = await fs.stat(file);
    const error = {name: 'ModelLibraryError', code};
    assert.throws(() => library.getModelAssignments(), error);
    await assert.rejects(library.updateModelLibrary({action:'auto-pick',enabled:true}, check), error);
    assert.equal(await fs.readFile(file,'utf8'), raw);
    assert.equal((await fs.stat(file)).ino, before.ino);
    assert.deepEqual(await fs.readdir(configurationDirectory), ['model-library.json']);
  }
});

test('shared reader projects v1 without writing and reads an unassigned Image approval in v2', async t => {
  const {decodeSharedLibrary} = await import('./modelLibrary.js');
  const {library, configurationDirectory} = await setup(t);
  const model = (await library.getModelLibrary()).models[0];
  await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  const file = path.join(configurationDirectory, 'model-library.json');
  const bytes = await fs.readFile(file);
  const previous = decodeSharedLibrary(bytes, new Set());
  assert.equal(previous.version, 1);
  assert.equal(previous.assignments.vision, null);
  assert.equal(previous.assignments.image, null);
  assert.deepEqual(await fs.readFile(file), bytes);
  const next = JSON.parse(bytes.toString());
  next.version = 2;
  next.assignments = {...next.assignments, vision: null, image: null};
  next.approvals[0].profile = 'flux2-klein-4b-4bit-mlx';
  const read = () => decodeSharedLibrary(Buffer.from(JSON.stringify(next)), new Set());
  assert.equal(read().approvals[0].profile, 'flux2-klein-4b-4bit-mlx');
  for (const type of ['4b-8bit', '9b-4bit', '9b-8bit']) {
    next.approvals[0].profile = 'flux2-klein-'+type+'-mlx';
    next.assignments.image = model.id;
    assert.equal(read().approvals[0].profile, next.approvals[0].profile);
    next.assignments.coding = model.id;
    assert.throws(read);
    next.assignments.coding = null;
  }
  for (const profile of ['flux2-klein-9b-16bit-mlx', 'qwen3-vl-2b-4bit-mlx']) {
    next.approvals[0].profile = profile;
    assert.throws(read);
  }
  next.approvals[0].profile = 'flux2-klein-4b-4bit-mlx';
  next.assignments.image = model.id;
  assert.equal(read().assignments.image, model.id);
  for (const role of ['chat', 'research', 'coding', 'vision']) {
    next.assignments[role] = model.id;
    assert.throws(read);
    next.assignments[role] = null;
  }
  next.overrides.push({key: 'c'.repeat(64), modelId: model.id});
  assert.throws(read);
  next.overrides = [];
  delete next.approvals[0].profile;
  assert.throws(read);
  next.assignments.image = null;
  next.approvals[0].profile = 'other';
  assert.throws(read);
});

test('one approved family may serve Chat and Vision only with matching family policy', async t => {
  const {decodeSharedLibrary} = await import('./modelLibrary.js');
  const {library, configurationDirectory} = await setup(t);
  const model = (await library.getModelLibrary()).models[0];
  await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  const next = JSON.parse(await fs.readFile(path.join(configurationDirectory, 'model-library.json'), 'utf8'));
  next.version = 2;
  next.assignments = {...next.assignments, chat: model.id, vision: model.id, image: null};
  const bytes = Buffer.from(JSON.stringify(next));
  assert.throws(() => decodeSharedLibrary(bytes, new Set()));
  const decoded = decodeSharedLibrary(bytes, new Set([next.approvals[0].details.architecture]));
  assert.equal(decoded.assignments.vision, decoded.assignments.chat);
  delete next.assignments.image;
  assert.throws(() => decodeSharedLibrary(Buffer.from(JSON.stringify(next)), new Set()));
});

test('209 can open and edit text settings in a v2 workspace without a live media grant', async t => {
  const {library, configurationDirectory} = await setup(t);
  await fs.mkdir(configurationDirectory, {mode:0o700});
  const file=path.join(configurationDirectory,'model-library.json');
  const assignments={chat:null,coding:null,research:null,vision:null,image:null};
  await fs.writeFile(file,JSON.stringify({version:2,folders:[],approvals:[],assignments,overrides:[],autoPick:false}),{mode:0o600});
  const view=await library.getModelLibrary();
  assert.equal(view.mediaSetupAvailable,false);
  await library.updateModelLibrary({action:'auto-pick',enabled:true},check);
  const reopened=JSON.parse(await fs.readFile(file,'utf8'));
  assert.equal(reopened.version,2);
  assert.equal(reopened.autoPick,true);
  assert.deepEqual(reopened.assignments,assignments);
  await assert.rejects(library.updateModelLibrary({action:'assign',role:'vision',modelId:'c'.repeat(64)},check));
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),reopened);
});

test('shared reader applies the byte limit including BOM and accepts only complete integral versions', async () => {
  const {decodeSharedLibrary} = await import('./modelLibrary.js');
  const read = (bytes: Buffer) => decodeSharedLibrary(bytes, new Set());
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const v1 = Buffer.from('{"version":1,"folders":[],"approvals":[],"assignments":{"chat":null,"coding":null,"research":null},"overrides":[],"autoPick":false}');
  for (const prefix of [Buffer.alloc(0), bom]) {
    const limit = Buffer.concat([prefix, v1, Buffer.alloc(2 * 1024 * 1024 - prefix.length - v1.length, 32)]);
    assert.equal(read(limit).version, 1);
    assert.throws(() => read(Buffer.concat([limit, Buffer.from(' ')])), {code: 'STORE_CORRUPT'});
  }
  assert.throws(() => read(Buffer.concat([bom, bom, v1])), {code: 'STORE_CORRUPT'});
  for (const version of ['3', '3.0', '3e0']) {
    assert.throws(() => read(Buffer.from('{"version":' + version + '}')), {code: 'STORE_NEWER'});
  }
  for (const version of ['3.5', '"3"', '-3', '1e400', '9007199254740993']) {
    assert.throws(() => read(Buffer.from('{"version":' + version + '}')), {code: 'STORE_CORRUPT'});
  }
  assert.throws(() => read(Buffer.from('{}')), {code: 'STORE_CORRUPT'});
});

test('v1 approval rows cannot carry an Image profile', async t => {
  const {decodeSharedLibrary} = await import('./modelLibrary.js');
  const {library, configurationDirectory} = await setup(t);
  const model = (await library.getModelLibrary()).models[0];
  await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  const v1 = JSON.parse(await fs.readFile(path.join(configurationDirectory, 'model-library.json'), 'utf8'));
  v1.approvals[0].profile = 'flux2-klein-4b-4bit-mlx';
  assert.throws(() => decodeSharedLibrary(Buffer.from(JSON.stringify(v1)), new Set()), {code: 'STORE_CORRUPT'});
});

test('the first-run host decodes only the exact catalog bytes pinned by the release', async () => {
  const {decodeVariantCatalog} = await import('./firstRunVariants.js');
  const bytes = Buffer.from('{"schema":1,"variants":[]}\n');
  const {createHash} = await import('node:crypto');
  const sha = createHash('sha256').update(bytes).digest('hex');
  assert.deepEqual(decodeVariantCatalog(bytes, sha), []);
  assert.throws(() => decodeVariantCatalog(Buffer.from('{"schema":1,"variants":{}}\n'), sha));
});

async function setupFirstRun(t:TestContext) {
  const {createHash} = await import('node:crypto');
  const f = await setup(t);
  const scope = path.join(f.root,'service-data');
  await Promise.all([fs.mkdir(scope),fs.mkdir(f.configurationDirectory,{mode:0o700})]);
  const epoch = {}, admin = {sessionId:'fixture-admin',check};
  const directory=path.join(f.sources,'models--fixture--chat','snapshots',REVISION);
  await writeFixture(directory,'Synthetic Chat');
  const hash = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');
  const row=await syntheticVariant(directory,REVISION);
  const previous = [process.env.ZEROOS_RELEASE_MODEL_VARIANTS_BYTES,process.env.ZEROOS_RELEASE_MODEL_VARIANTS_SHA256];
  t.after(()=>{
    for (const [i,key] of ['ZEROOS_RELEASE_MODEL_VARIANTS_BYTES','ZEROOS_RELEASE_MODEL_VARIANTS_SHA256'].entries()) {
      if (previous[i]===undefined) delete process.env[key];else process.env[key]=previous[i];
    }
  });
  const put = (rows:unknown[])=>{
    const data=Buffer.from(JSON.stringify({schema:1,variants:rows}));
    process.env.ZEROOS_RELEASE_MODEL_VARIANTS_BYTES=data.toString('base64');
    process.env.ZEROOS_RELEASE_MODEL_VARIANTS_SHA256=hash(data);
  };
  put([row]);
  let compatible=true;
  const library=createModelLibrary({...f.options,restrictedRoots:async()=>({dataRoot:scope}),
    compatibleLoader:async()=>compatible});
  const issue=async(preferred?:{chatId:string;codingId:string|null})=>{
    const offer=await library.firstRunOffer(admin,check,epoch,preferred);
    assert.ok(offer.state==='offer',JSON.stringify(offer));return offer;
  };
  return {...f,library,epoch,admin,directory,row,put,issue,setCompatible:(value:boolean)=>{compatible=value;},
    confirm:(offer:{offerId:string;digest:string})=>library.confirmFirstRun(admin,check,epoch,offer.offerId,offer.digest,check)};
}

test('first-run consent uses a picked folder registration without replacing it with this boot’s device', async t => {
  const f = await setupFirstRun(t);
  const {observeModelFolder} = await import('./modelLibraryScan.js');
  const options = {...f.options, builtInSources:async () => [], compatibleLoader:async () => true,
    restrictedRoots:async () => ({dataRoot:path.join(f.root, 'service-data')}),
    pickFolder:async () => ({cancelled:false as const, path:f.sources}), systemDataUuid:() => UUID};
  const library = createModelLibrary(options);
  await library.updateModelLibrary({action:'choose-folder'}, check);
  const offer = await library.firstRunOffer(f.admin,check,f.epoch);
  assert.ok(offer.state === 'offer');
  await library.confirmFirstRun(f.admin,check,f.epoch,offer.offerId,offer.digest,check);
  const cold = createModelLibrary({...options, observeFolder:async (...args: Parameters<typeof observeModelFolder>) => {
    const actual = await observeModelFolder(...args);
    return {...actual, device:String(BigInt(actual.device!)+3n)};
  }});
  assert.equal((await cold.resolveModelSelection('chat')).model.id, offer.chat.id);
  assert.equal((await cold.resolveModelSelection('coding')).model.id, offer.coding!.id);
});

test('first-run approval binds an exact observation, then preserves approved choices across directory-only changes', async t => {
  const f = await setupFirstRun(t);
  const pending = await f.issue();
  const first = new Date(Date.now() + 10_000);
  await fs.utimes(f.directory, first, first);
  await assert.rejects(f.confirm(pending));
  assert.equal(f.library.getModelAssignments().chat, null);
  const fresh = await f.issue();
  await f.confirm(fresh);
  const second = new Date(Date.now() + 20_000);
  await fs.utimes(f.directory, second, second);
  assert.equal((await f.library.resolveModelSelection('chat')).model.id, fresh.chat.id);
  assert.equal((await f.library.resolveModelSelection('coding')).model.id, fresh.coding!.id);
});

test('Admin confirms the displayed shared Chat and Coding artifact exactly once in one v1 write',async t=>{
  const f=await setupFirstRun(t);
  const offer=await f.issue();
  const file=path.join(f.configurationDirectory,'model-library.json');
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  assert.equal(offer.chat.name,'Synthetic Chat');
  assert.equal(offer.chat.id,offer.coding?.id);
  await f.confirm(offer);
  const stored=JSON.parse(await fs.readFile(file,'utf8'));
  assert.equal(stored.version,1);assert.equal(stored.approvals.length,1);
  assert.deepEqual(stored.assignments,{chat:offer.chat.id,coding:offer.chat.id,research:null});
  assert.throws(()=>f.confirm(offer));
  assert.deepEqual(await f.library.firstRunOffer(f.admin,check,f.epoch),{state:'not-offered'});
});

test('reissue invalidates the displayed token and a changed slot, bytes or runtime prevents confirmation',async t=>{
  const f=await setupFirstRun(t);
  const first=await f.issue(), later=await f.issue({chatId:first.chat.id,codingId:null});
  assert.throws(()=>f.confirm(first));
  assert.throws(()=>f.library.confirmFirstRun({...f.admin,sessionId:'other'},check,f.epoch,later.offerId,later.digest,check));
  assert.throws(()=>f.library.confirmFirstRun(f.admin,check,{},later.offerId,later.digest,check));
  await f.library.updateModelLibrary({action:'auto-pick',enabled:true},check);
  await f.library.updateModelLibrary({action:'auto-pick',enabled:false},check);
  await assert.rejects(f.confirm(later));
  const offer=await f.issue();
  f.setCompatible(false);
  await assert.rejects(f.confirm(offer));
  f.setCompatible(true);
  const replacement=await f.issue();
  await fs.appendFile(path.join(f.directory,'tokenizer.json'),' ');
  await assert.rejects(f.confirm(replacement));
  assert.equal(f.library.getModelAssignments().chat,null);
  assert.deepEqual(await f.library.firstRunOffer(f.admin,check,f.epoch),{state:'no-qualified-model'});
});

test('existing Coding selection and Auto-pick survive Chat-only confirmation',async t=>{
  const f=await setupFirstRun(t);
  const prior=(await f.library.getModelLibrary()).models.find(row=>row.name==='First model')!;
  await f.library.updateModelLibrary({action:'approve',modelId:prior.id},check);
  await f.library.updateModelLibrary({action:'assign',role:'coding',modelId:prior.id},check);
  await f.library.updateModelLibrary({action:'auto-pick',enabled:true},check);
  const offer=await f.issue();
  assert.equal(offer.coding,null);assert.deepEqual(offer.choices.coding,[]);
  await f.confirm(offer);
  const state=await f.library.getModelLibrary();
  assert.equal(state.assignments.coding,prior.id);
  assert.equal(state.assignments.chat,offer.chat.id);
  assert.equal(state.autoPick,true);
});

test('plain folder exact closure and the ranked alternative preserve the displayed roles',async t=>{
  const f=await setupFirstRun(t);
  const other=await syntheticVariant(f.first,'d'.repeat(40));
  f.put([f.row,{...other,repository:'fixture/other',layout:'approved-directory',name:'Plain folder',memoryBytes:9*GIB,
    codingEvidence:null}]);
  const ranked=await f.issue();
  assert.equal(ranked.chat.name,'Synthetic Chat');
  assert.equal(ranked.choices.chat.length,2);
  assert.equal(ranked.choices.coding.length,1);
  const selected=await f.issue({chatId:ranked.choices.chat[1].id,codingId:ranked.coding!.id});
  assert.equal(selected.chat.name,'Plain folder');
  assert.equal(selected.coding?.name,'Synthetic Chat');
  await f.confirm(selected);
  assert.deepEqual(f.library.getModelAssignments(),{chat:selected.chat.id,coding:selected.coding!.id,research:null});
});

test('expired offer and a changed absent-store incarnation cannot publish',async t=>{
  const f=await setupFirstRun(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const expired=await f.issue();
  now+=120_001;
  await assert.rejects(f.confirm(expired));
  const offer=await f.issue(),file=path.join(f.configurationDirectory,'model-library.json');
  await fs.writeFile(file,'{}',{mode:0o600});
  await fs.unlink(file);
  await assert.rejects(f.confirm(offer));
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
});

test('failed directory sync reloads the committed whole choice and consumes the offer',async t=>{
  const f=await setupFirstRun(t);
  const offer=await f.issue();
  const native=(await import('node:fs')).default;
  const fault=t.mock.method(native,'fsyncSync',()=>{throw new Error('fixture fsync failure');});
  try {await assert.rejects(f.confirm(offer),/Disk durability is uncertain/);}
  finally {fault.mock.restore();}
  assert.throws(()=>f.confirm(offer));
  assert.deepEqual(f.library.getModelAssignments(),{chat:offer.chat.id,coding:offer.chat.id,research:null});
});

test('post-save loading remains bound to the displayed Chat through revocation and reselection',async t=>{
  const f=await setupFirstRun(t),offer=await f.issue();
  const saved=await f.confirm(offer);
  const model=await f.library.resolveApprovedModel(offer.chat.id);
  saved(model);
  assert.throws(()=>saved({...model,id:'e'.repeat(64)}));
  await f.library.updateModelLibrary({action:'assign',role:'chat',modelId:null},check);
  await f.library.updateModelLibrary({action:'assign',role:'chat',modelId:offer.chat.id},check);
  assert.throws(()=>saved(model));
});

test('restored data cannot grant model selection across configurations or a copied model directory', async t => {
  const {root, configurationDirectory, options, library, sources, first} = await setup(t);
  const a = (await library.getModelLibrary()).models.find(row => row.name === 'First model')!;
  const b = (await library.getModelLibrary()).models.find(row => row.name === 'Second model')!;
  await library.updateModelLibrary({action: 'approve', modelId: a.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'chat', modelId: a.id}, check);
  const before = await library.resolveModelSelection('chat');
  const file = path.join(configurationDirectory, 'model-library.json');
  const bytes = await fs.readFile(file);
  const different = path.join(root, 'different-config');
  const other = createModelLibrary({...options, configurationDirectory: () => different});
  await assert.rejects(other.resolveModelSelection('chat'), /Choose an approved model/);
  await other.updateModelLibrary({action: 'approve', modelId: b.id}, check);
  await other.updateModelLibrary({action: 'assign', role: 'chat', modelId: b.id}, check);
  assert.equal((await other.resolveModelSelection('chat')).model.id, b.id);
  const resumed = createModelLibrary(options);
  const fresh = await resumed.resolveModelSelection('chat');
  assert.equal(fresh.model.id, a.id);
  assert.notStrictEqual(fresh.model, before.model);
  const archived = path.join(root, 'retained-model-directory');
  await fs.rename(first, archived);
  await fs.cp(archived, path.join(sources, 'first'), {recursive: true});
  await assert.rejects(before.model.revalidate());
  await assert.rejects(fresh.model.revalidate());
  await assert.rejects(resumed.resolveModelSelection('chat'));
  assert.deepEqual(await fs.readFile(file), bytes);
  assert.equal((await other.resolveModelSelection('chat')).model.id, b.id);
});

// 206 fix 4 (Owner, plan item 4): Models "Fits" and the chat load use the same "model + reserve" rule.
test('206 fix 4: Fits on a 24 GB-row Mac is the model plus the 4 GB reserve, the same rule the load uses', async t => {
  const {options} = await setup(t);
  const limits = defaultRamLimits(24);
  for (const [totalGib, expected] of [[6.5, 'fits'], [5.9, 'too-large']] as const) {
    const library = createModelLibrary({...options, totalMemory: () => totalGib * GIB, ramPolicy: () => ({limits})});
    const model = (await library.getModelLibrary()).models.find(row => row.name === 'First model')!;
    assert.equal(model.fit, expected, `${totalGib} GiB`);
    assert.equal(modelFitsWithReserve(model.memoryBytes! / GIB, totalGib, limits), expected === 'fits', `${totalGib} GiB rule`);
  }
});

test('missing Vision and Imagine files return actionable errors without local paths, including recheck', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-media-error-'));
  t.after(() => fs.rm(folder, { recursive:true, force:true }));
  const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path.cwd() / "server"))
from mlxMediaModel import MediaModelFiles
root = Path(sys.argv[1]).resolve()
profiles = json.loads(Path("shared/media-model-profiles.json").read_text())
def refused(fn):
    try:
        fn()
    except ValueError as error:
        print(error)
    else:
        raise AssertionError("missing model was accepted")
for profile in profiles:
    for directory in [root / "missing", root]:
        selection = dict(modelPath=str(directory), name="fixture", modelFingerprint="0"*64, profile=profile["id"])
        refused(lambda: MediaModelFiles(selection))
view = MediaModelFiles.__new__(MediaModelFiles)
view.root = root / "vanished"
view.directories = {view.root: root.stat()}
refused(view.recheck)

# A missing private copy or packaged catalog cannot diagnose the user's folder.
view.directories = {}
view.view_directories = {root / "private-copy": ()}
refused(view.recheck)
import mlxMediaModel
mlxMediaModel.__file__ = str(root / "server" / "mlxMediaModel.py")
refused(lambda: MediaModelFiles(selection))
`;
  const { stdout } = await run('python3', ['-IB', '-c', script, folder]);
  const errors = stdout.trim().split('\n');
  const profiles = JSON.parse(await fs.readFile('shared/media-model-profiles.json', 'utf8'));
  assert.equal(errors.length, profiles.length * 2 + 3);
  for (const error of errors) assert.ok(!error.includes(folder) && !error.includes('Errno'));
  for (const error of errors.slice(0, -2)) assert.match(error, /Settings → Models/);
  for (const error of errors.slice(-2)) assert.match(error, /could not be verified/);
});

test('a local transformer grant cannot be supplied by the caller or attached to a text model', async t => {
  const {library} = await setup(t);
  const modelId = (await library.getModelLibrary()).models[0].id;
  const action = {action:'approve-local-image',modelId,offer:'0'.repeat(64)};
  await assert.rejects(library.updateModelLibrary({...action, localTransformer:['a'.repeat(64)]},check),/valid model setting/);
  await assert.rejects(library.updateModelLibrary({...action,offer:''},check),/valid model setting/);
  await assert.rejects(library.updateModelLibrary(action,check),/offer changed/);
  assert.equal((await library.getModelLibrary()).models.some(row=>row.approved),false);
});
