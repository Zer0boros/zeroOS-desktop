import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import mediaProfiles from '../shared/media-model-profiles.json' with {type:'json'};
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { writeFixture } from './firstRunModel.fixture.js';
import { createModelLibrary } from './modelLibrary.js';
import { observeModelFolder } from './modelLibraryScan.js';

const UUID = 'c49233c8-0d2a-4400-a676-02f502bcbfeb';
const OTHER = '70d19306-5ee9-410d-9c38-4effc4876ed5';
const check = () => {};
async function setup(t: TestContext, registrationUuid: string | null = UUID) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-boot-fixture-')));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const folder = path.join(root, 'library');
  const leaf = path.join(folder, 'first');
  const settings = path.join(root, 'settings');
  await writeFixture(leaf, 'Sample');
  const options = {
    configurationDirectory: () => settings,
    builtInSources: async () => [],
    restrictedRoots: async () => ({}),
    volumeForPath: async () => null,
    systemDataUuid: () => registrationUuid,
    pickFolder: async () => ({cancelled: false as const, path:folder}),
    totalMemory: () => 24 * 1024 ** 3,
  };
  const live = createModelLibrary(options);
  const [model] = (await live.updateModelLibrary({action:'choose-folder'}, check)).models;
  await live.updateModelLibrary({action:'approve', modelId:model.id}, check);
  await live.updateModelLibrary({action:'assign', role:'chat', modelId:model.id}, check);
  assert.equal((await live.resolveModelSelection('chat')).model.id, model.id);
  const file = path.join(settings, 'model-library.json');
  const read = () => fs.readFile(file);
  const before = await read();
  const coldStart = (uuid: string | null, field?: 'device'|'birth'|'inode') => createModelLibrary({
    ...options, systemDataUuid: () => uuid,
    observeFolder: async (...args: Parameters<typeof observeModelFolder>) => {
      const observed = await observeModelFolder(...args);
      return field ? {...observed, [field]: String(BigInt(observed[field]!) + 3n)} : observed;
    },
  });
  return {folder, leaf, file, options, model, coldStart, before, unchanged:async () => assert.deepEqual(await read(), before)};
}
test('manual approval reopens with same device, folder and bytes', async t => {
  const {model, coldStart, unchanged} = await setup(t);
  assert.equal((await coldStart(UUID).resolveModelSelection('chat')).model.id, model.id);
  await unchanged();
});
test('a newly picked folder on verified internal Data should survive a device number change', async t => {
  const {model, coldStart, unchanged} = await setup(t);
  const cold = coldStart(UUID, 'device');
  const view = await cold.getModelLibrary();
  const refreshed = await cold.getModelLibrary();
  const resolved = await cold.resolveModelSelection('chat').then(result => result.model.id, () => null);
  await unchanged();
  assert.deepEqual({
    folder:view.folders[0].available, model:view.models[0].availability,
    refreshed:refreshed.models[0].availability, saved:view.assignments.chat === model.id,
    selected:resolved === model.id,
  }, {folder:true, model:'available', refreshed:'available', saved:true, selected:true});
});
test('legacy device-only approval stays invalid even if UUID becomes available later', async t => {
  const {coldStart, unchanged, before} = await setup(t, null);
  const store = JSON.parse(before.toString());
  assert.equal(store.folders[0].identity.volume, null);
  assert.equal(store.approvals[0].identity.volume, null);
  const cold = coldStart(UUID, 'device');
  assert.equal((await cold.getModelLibrary()).folders[0].available, false);
  await assert.rejects(cold.resolveModelSelection('chat'), /changed/);
  await unchanged();
});
for (const field of ['birth', 'inode'] as const) test('changed folder ' + field + ' is refused', async t => {
  const {coldStart, unchanged} = await setup(t);
  const cold = coldStart(UUID, field);
  assert.equal((await cold.getModelLibrary()).folders[0].available, false);
  await assert.rejects(cold.resolveModelSelection('chat'), /changed/);
  await unchanged();
});
test('changed bytes are refused', async t => {
  const {coldStart, leaf, unchanged} = await setup(t);
  await fs.appendFile(path.join(leaf, 'config.json'), ' ');
  const cold = coldStart(UUID);
  assert.equal((await cold.getModelLibrary()).models[0].availability, 'changed');
  await assert.rejects(cold.resolveModelSelection('chat'), /changed/);
  await unchanged();
});
for (const volume of [OTHER, null]) test('new verified pin must reject ' + (volume ? 'different' : 'missing') + ' UUID even if device number repeats', async t => {
  const {coldStart, unchanged} = await setup(t);
  const cold = coldStart(volume);
  const folder = (await cold.getModelLibrary()).folders[0].available;
  const selected = await cold.resolveModelSelection('chat').then(() => true, () => false);
  await unchanged();
  assert.deepEqual({folder, selected}, {folder:false, selected:false});
});

test('manual registration and approval bind the full path and UUID, keeping Coding selections across two remounts', async t => {
  const {folder, before, model, options} = await setup(t);
  const stored = JSON.parse(before.toString());
  assert.equal(stored.folders[0].identity.device, null);
  assert.deepEqual(stored.folders[0].identity.volume, {uuid: UUID, relative: folder.slice(1)});
  assert.deepEqual(stored.folders[0].identity, stored.approvals[0].identity);
  for (const change of [3n, 8n]) {
    const cold = createModelLibrary({...options, observeFolder: async (...args: Parameters<typeof observeModelFolder>) => {
      const actual = await observeModelFolder(...args);
      return {...actual, device:String(BigInt(actual.device!) + change)};
    }});
    const shown = await cold.getCodingModelChoices('owner', 'sample');
    assert.equal(shown.models[0].availability, 'available');
    if (change === 3n) {
      await cold.updateModelLibrary({action:'assign', role:'coding', modelId:model.id}, check);
      await assert.rejects(cold.setCodingModelOverride('owner', 'sample', model.id, check, undefined, shown.selectionRevision), /settings changed/i);
      await cold.setCodingModelOverride('owner', 'sample', model.id, check);
    }
    assert.equal((await cold.resolveModelSelection('coding')).model.id, model.id);
    assert.equal((await cold.resolveModelSelection('coding', 'owner', 'sample')).source, 'chat-override');
    assert.equal((await cold.observeTextSelections()).chat.state, 'available');
    assert.equal((await cold.getModelLibrary()).folders[0].external, false);
  }
});

test('a matching device cannot override mismatched registration and model approval identities', async t => {
  const {folder, file, before, options, model} = await setup(t);
  const local = await observeModelFolder(folder, async () => null);
  for (const which of ['approvals', 'folders']) {
    const mixed = JSON.parse(before.toString());
    mixed[which][0].identity = local;
    const bytes = Buffer.from(JSON.stringify(mixed));
    await fs.writeFile(file, bytes);
    const library = createModelLibrary(options);
    const view = await library.getModelLibrary();
    assert.equal(view.models[0].availability, 'changed');
    assert.equal(view.models[0].reapprovalAvailable, undefined);
    assert.equal((await library.getCodingModelChoices('owner')).models[0].availability, 'changed');
    await assert.rejects(library.resolveModelSelection('chat'), /changed/);
    await assert.rejects(library.updateModelLibrary({action:'approve', modelId:model.id}, check), /changed/);
    assert.deepEqual(await fs.readFile(file), bytes);
  }
});

test('a later verified UUID never promotes a device-only registration during explicit approval', async t => {
  const {file, options, model, coldStart} = await setup(t, null);
  const library = createModelLibrary({...options, systemDataUuid: () => UUID});
  await library.updateModelLibrary({action:'approve', modelId:model.id}, check);
  const next = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(next.folders[0].identity, next.approvals[0].identity);
  assert.equal(next.approvals[0].identity.volume, null);
  await assert.rejects(coldStart(UUID, 'device').resolveModelSelection('chat'), /changed/);
});

test('the same UUID cannot excuse a device switch within inspection or explicit approval', async t => {
  const {options, model, unchanged} = await setup(t);
  for (const changeAt of [2, 3, 4]) {
    let count = 0;
    const library = createModelLibrary({...options, observeFolder: async (...args: Parameters<typeof observeModelFolder>) => {
      const current = await observeModelFolder(...args);
      return ++count < changeAt ? current : {...current, device:String(BigInt(current.device!) + 3n)};
    }});
    await assert.rejects(library.updateModelLibrary({action:'approve', modelId:model.id}, check), /changed/);
    await unchanged();
    if (changeAt === 2) {
      count = 0;
      await assert.rejects(library.resolveModelSelection('chat'), /changed/);
    }
  }
});

test('a picker cannot publish after losing the verified UUID or observing a different device', async t => {
  const {folder, options, file, unchanged} = await setup(t);
  const extra = path.join(path.dirname(folder), 'extra');
  await fs.mkdir(extra);
  for (const change of ['uuid', 'device']) {
    let calls = 0;
    const library = createModelLibrary({...options,
      pickFolder:async () => ({cancelled:false as const, path:extra}),
      systemDataUuid:directory => directory === extra && change === 'uuid' && ++calls > 1 ? null : UUID,
      observeFolder:async (...args: Parameters<typeof observeModelFolder>) => {
        const current = await observeModelFolder(...args);
        return args[0] === extra && change === 'device' ? {...current, device:String(BigInt(current.device!) + 3n)} : current;
      },
    });
    await assert.rejects(library.updateModelLibrary({action:'choose-folder'}, check), /changed/);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).folders.length, 1);
    await unchanged();
  }
});

test('a system pin cannot be satisfied by an external observation or Data mount alias', async t => {
  const {options, folder, unchanged} = await setup(t);
  const external = createModelLibrary({...options, observeFolder:async (...args: Parameters<typeof observeModelFolder>) => {
    const current = await observeModelFolder(...args);
    return {...current, device:null, volume:{uuid:UUID, relative:folder.slice(1)}};
  }});
  await assert.rejects(external.resolveModelSelection('chat'), /changed/);
  const alias = createModelLibrary({...options, pickFolder:async () => ({cancelled:false as const, path:'/System/Volumes/Data' + folder})});
  await assert.rejects(alias.updateModelLibrary({action:'choose-folder'}, check), /Choose a folder/);
  await unchanged();
});

test('Vision and Imagine retain verified registrations after a cold start and reject a missing UUID', async t => {
  const {options, folder, file} = await setup(t);
  // Tiny inert files and in-memory profile digests only, scoped to this test.
  for (const id of ['qwen3-vl-2b-4bit-mlx', 'z-image-turbo-4bit-mflux']) {
    const profile = mediaProfiles.find(row => row.id === id)!;
    const files = profile.files;
    t.after(() => {profile.files = files;});
    const dir = path.join(folder, profile.role);
    if (profile.role === 'vision') {
      await writeFixture(dir, 'Vision');
      const config = path.join(dir, 'config.json');
      await fs.writeFile(config, (await fs.readFile(config, 'utf8')).replace('Qwen3ForCausalLM', 'Qwen3VLForConditionalGeneration'));
    } else {
      for (const sub of ['transformer', 'vae', 'tokenizer', 'text_encoder']) {
        await fs.mkdir(path.join(dir, sub), {recursive:true});
        await fs.writeFile(path.join(dir, sub, 'fixture.safetensors'), 'fixture');
      }
    }
    profile.files = await Promise.all((await fs.readdir(dir, {recursive:true, withFileTypes:true}))
      .filter(entry => entry.isFile()).map(async entry => {
        const full = path.join(entry.parentPath, entry.name);
        const bytes = await fs.readFile(full);
        return {file:path.relative(dir, full), bytes:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex')};
      }));
  }
  const mediaOptions = {...options, captureMediaSelection:() => check};
  const library = createModelLibrary(mediaOptions);
  for (const role of ['vision', 'image'] as const) {
    const model = (await library.getModelLibrary()).models.find(row => row.mediaRole === role);
    assert.ok(model, role);
    await library.updateModelLibrary({action:'approve', modelId:model.id}, check);
    await library.updateModelLibrary({action:'assign', role, modelId:model.id}, check);
  }
  const stored = await fs.readFile(file);
  let uuid:string|null = UUID;
  const cold = createModelLibrary({...mediaOptions, systemDataUuid:() => uuid,
    observeFolder:async (...args: Parameters<typeof observeModelFolder>) => {
      const current = await observeModelFolder(...args);
      return {...current, device:String(BigInt(current.device!)+3n)};
    }});
  for (const role of ['vision', 'image'] as const) {
    assert.equal((await cold.resolveMediaSelection(role)).id, cold.getModelAssignments()[role]);
  }
  // The media-specific file check must keep the same raw observation too.
  for (const role of ['vision', 'image'] as const) {
    let count = 0;
    const switched = createModelLibrary({...mediaOptions, observeFolder:async (...args: Parameters<typeof observeModelFolder>) => {
      const current = await observeModelFolder(...args);
      return ++count <= 2 ? current : {...current, device:String(BigInt(current.device!)+3n)};
    }});
    await assert.rejects(switched.resolveMediaSelection(role), /changed/);
  }
  uuid = null;
  for (const role of ['vision', 'image'] as const) await assert.rejects(cold.resolveMediaSelection(role), /changed/);
  assert.deepEqual(await fs.readFile(file), stored);
});

for (const [name,uuid] of [['verified',UUID],['missing',null],['invalid','malformed']] as const) {
 test('picked folder communicates restart limits with '+name+' system volume',async t=>{
  const sample=await setup(t,uuid);
  const library=await sample.coldStart(uuid).getModelLibrary();
  const folder=library.folders[0];
  assert.ok(folder.available);
  assert.equal(folder.recheckAfterRestart===true,name!=='verified');
  await sample.unchanged();
 });
}

test('Klein preview packages work from local and Hub folders and reject substituted files', async t => {
  const {options, folder, model} = await setup(t);
  const media = {...options, totalMemory: () => 256 * 1024 ** 3, captureMediaSelection: () => check};
  const library = createModelLibrary(media);
  for (const profile of mediaProfiles.filter(row => row.previewKlein)) {
    const original = profile.files;
    t.after(() => { profile.files = original; });
    const repo = path.join(folder, 'models--' + profile.repository.replace('/', '--'));
    const snapshot = path.join(repo, 'snapshots', profile.revision);
    const blobs = path.join(repo, 'blobs');
    await fs.mkdir(blobs, {recursive:true});
    const directory = profile.previewKlein!.parametersB === 4 ? snapshot : path.join(folder, profile.id);
    // Tiny files use the real package layout. Never fetch model data for this test.
    profile.files = await Promise.all(original.map(async ({file}) => {
      const filename = path.join(directory, file);
      await fs.mkdir(path.dirname(filename), {recursive:true});
      const bytes = Buffer.from(profile.id + '/' + file);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (directory === snapshot) {
        await fs.writeFile(path.join(blobs,sha256), bytes);
        await fs.symlink('../../../blobs/'+sha256, filename);
      } else await fs.writeFile(filename, bytes);
      return {file,bytes:bytes.length,sha256};
    }));
    const finder = path.join(directory, '.DS_Store');
    if (directory === snapshot) {
      const name = 'f'.repeat(40);
      await fs.writeFile(path.join(blobs, name), 'Finder');
      await fs.symlink('../../blobs/'+name, finder);
    } else await fs.writeFile(finder, 'Finder');
    const view = await library.getModelLibrary();
    const entry = view.models.find(row => row.name === profile.repository.split('/')[1]);
    assert.equal(entry?.mediaRole, 'image', profile.id);
    assert.equal(entry?.quantizationBits, profile.previewKlein!.bits);
    assert.equal(entry?.fit, 'fits');
    const modelId = entry!.id;
    await library.updateModelLibrary({action:'approve', modelId}, check);
    await library.updateModelLibrary({action:'assign', role:'image', modelId}, check);
    const restarted = createModelLibrary(media);
    assert.equal((await restarted.resolveMediaSelection('image')).profile, profile.id);
    assert.equal((await restarted.resolveModelSelection('chat')).model.id, model.id);
    const weight = path.join(directory, 'transformer/0.safetensors');
    const bytes = await fs.readFile(weight);
    bytes[0] ^= 1;
    await fs.writeFile(weight, bytes);
    await assert.rejects(restarted.resolveMediaSelection('image'));
  }
});
