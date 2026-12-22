import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {createModelLibrary, ModelLibraryError} from './modelLibrary.js';
import type {ModelProvider} from './modelProvider.js';
import {createRoleModelSelection, openRoleModel, openRoutingModel, requireApprovedMacModels, type RoleModelLease} from './roleModels.js';

const GIB = 1024 ** 3;
const UUID = 'c49233c8-0d2a-4400-a676-02f502bcbfeb';
const check = () => {};
const signal = () => new AbortController().signal;
const scope = {access: 'user', conversationId: 'chat-1', scopeKey: 'scope-1'};

async function writeFixture(directory: string, name: string) {
  await fs.mkdir(directory, {recursive: true});
  const header = Buffer.from('{"layer":{"dtype":"F32","shape":[1,2],"data_offsets":[0,8]}}');
  const length = Buffer.alloc(8); length.writeBigUInt64LE(BigInt(header.length));
  await Promise.all([
    fs.writeFile(path.join(directory, 'config.json'), JSON.stringify({name, architectures: ['Qwen3ForCausalLM'],
      max_position_embeddings: 32768, num_hidden_layers: 32, hidden_size: 4096, num_attention_heads: 32,
      num_key_value_heads: 8, num_parameters: 9_000_000_000, quantization: {bits: 4}})),
    fs.writeFile(path.join(directory, 'tokenizer.json'), '{}'),
    fs.writeFile(path.join(directory, 'model.safetensors'), Buffer.concat([length, header, Buffer.alloc(8)])),
  ]);
}

async function setup(t: TestContext, extra: Partial<Parameters<typeof createModelLibrary>[0]> = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'int-b69190-roles-')));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const sources = path.join(root, 'models'), configurationDirectory = path.join(root, 'preferences');
  await writeFixture(path.join(sources, 'first'), 'First model');
  const options: Parameters<typeof createModelLibrary>[0] = {configurationDirectory: () => configurationDirectory,
    builtInSources: async () => [{directory: sources}], restrictedRoots: async () => ({}), volumeForPath: async () => null,
    totalMemory: () => 24 * GIB, ...extra};
  const library = createModelLibrary(options);
  const opened: string[] = [];
  const roles = (lib = library, pickTested?: Parameters<typeof createRoleModelSelection>[0]['pickTested']) =>
    createRoleModelSelection({
      library: async () => lib, pickTested,
      open: async (model, _signal, coding): Promise<RoleModelLease> => {
        opened.push(model.id + (coding ? ' coding' : ''));
        return {provider: {id: 'approved'} as unknown as ModelProvider, model, release: async () => {}};
      },
    });
  return {library, options, sources, configurationDirectory, opened, roles};
}

test('R1: an unassigned role and no chat choice refuses implicit use for Chat, Research, Coding Build and the classifier', async t => {
  const {opened, roles} = await setup(t);
  const selection = roles();
  for (const role of ['chat', 'research', 'coding'] as const) {
    await assert.rejects(selection.openRoleModel(role, signal(), scope), {name: 'ModelLibraryError', message: /Choose an approved model/});
  }
  await assert.rejects(selection.openRoutingModel(signal(), scope), {name: 'ModelLibraryError', message: /Choose an approved model/});
  assert.deepEqual(opened, [], 'no approved model is opened');
});

test('R1: an assignment for one role allows only assigned roles to open a model', async t => {
  const {library, opened, roles} = await setup(t);
  const [model] = (await library.getModelLibrary()).models;
  await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'coding', modelId: model.id}, check);
  const selection = roles();
  assert.equal((await selection.openRoleModel('coding', signal(), scope)).model?.id, model.id);
  assert.equal((await selection.openRoutingModel(signal(), scope)).model?.id, model.id, 'Coding-only Mac classifies with Coding');
  assert.deepEqual(opened, [model.id + ' coding', model.id]);
  await assert.rejects(selection.openRoleModel('chat', signal()), {name: 'ModelLibraryError', message: /Choose an approved model/});
  await assert.rejects(selection.openRoleModel('research', signal()), {name: 'ModelLibraryError', message: /Choose an approved model/});
});

test('R1: an assigned or chosen model that changed or is too big is still refused for every role', async t => {
  const {library, options, sources, opened, roles} = await setup(t);
  const [model] = (await library.getModelLibrary()).models;
  await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  for (const role of ['chat', 'research', 'coding'] as const) await library.updateModelLibrary({action: 'assign', role, modelId: model.id}, check);
  await library.setCodingModelOverride(scope.access, scope.conversationId, model.id, check, scope.scopeKey);
  const tooBig = roles(createModelLibrary({...options, totalMemory: () => 2 * GIB}));
  for (const role of ['chat', 'research', 'coding'] as const) await assert.rejects(tooBig.openRoleModel(role, signal(), scope), /too big/, role);
  await assert.rejects(tooBig.openRoutingModel(signal(), scope), /too big/);
  await fs.writeFile(path.join(sources, 'first', 'model.safetensors'), 'Changed file');
  const selection = roles();
  for (const role of ['chat', 'research', 'coding'] as const) await assert.rejects(selection.openRoleModel(role, signal(), scope), /has changed/, role);
  await assert.rejects(selection.openRoutingModel(signal(), scope), /has changed/);
  await library.updateModelLibrary({action: 'remove', modelId: model.id}, check);
  await assert.rejects(selection.openRoleModel('chat', signal()), {name: 'ModelLibraryError', message: /Choose an approved model/});
  assert.deepEqual(opened, []);
});

test('R1: an assigned model on a disconnected drive is still refused, not replaced by the fallback', async t => {
  let connected = true;
  const base = await setup(t);
  const folder = path.join(path.dirname(base.sources), 'volume', 'Approved folder');
  await writeFixture(path.join(folder, 'model'), 'External model');
  const mount = path.dirname(folder);
  const library = createModelLibrary({...base.options, builtInSources: async () => [],
    pickFolder: async () => ({cancelled: false, path: folder}),
    findVolume: async uuid => connected && uuid === UUID ? {uuid, mount} : null,
    volumeForPath: async () => connected ? {uuid: UUID, mount} : null});
  const id = (await library.updateModelLibrary({action: 'choose-folder'}, check)).models[0].id;
  await library.updateModelLibrary({action: 'approve', modelId: id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'chat', modelId: id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'coding', modelId: id}, check);
  connected = false;
  const selection = base.roles(library);
  await assert.rejects(selection.openRoleModel('chat', signal()), /drive is disconnected/);
  await assert.rejects(selection.openRoutingModel(signal(), scope), /drive is disconnected/);
  await assert.rejects(selection.openRoleModel('research', signal()), {name: 'ModelLibraryError', message: /Choose an approved model/});
  assert.deepEqual(base.opened, []);
});

test('R1: the production composition (requireApprovedMacModels, empty library) refuses all unassigned model use', async () => {
  requireApprovedMacModels();
  for (const role of ['chat', 'research', 'coding'] as const) {
    await assert.rejects(openRoleModel(role, signal(), scope), {name: 'ModelLibraryError', message: /Choose an approved model/});
  }
  await assert.rejects(openRoutingModel(signal(), scope), {name: 'ModelLibraryError', message: /Choose an approved model/});
});

test('C3: newer and corrupt stores refuse each role and the classifier before opening a model', async t => {
  const {configurationDirectory, opened, roles} = await setup(t);
  await fs.mkdir(configurationDirectory, {mode: 0o700});
  const file = path.join(configurationDirectory, 'model-library.json');
  for (const [body, code] of [['{"version":3}', 'STORE_NEWER'], ['{invalid', 'STORE_CORRUPT']] as const) {
    await fs.writeFile(file, body, {mode: 0o600});
    const rejects = (e: unknown) => e instanceof ModelLibraryError && e.code === code;
    const selection = roles();
    for (const role of ['chat', 'research', 'coding'] as const) {
      await assert.rejects(selection.openRoleModel(role, signal(), scope), rejects);
    }
    await assert.rejects(selection.openRoutingModel(signal(), scope), rejects);
    assert.deepEqual(opened, []);
  }
});

test('C3: Coding classification uses its own selected model while Chat and Research keep their assignments', async t => {
  const {library, sources, roles, opened} = await setup(t);
  await writeFixture(path.join(sources, 'second'), 'Second model');
  const [chat, coding] = (await library.getModelLibrary()).models;
  for (const model of [chat, coding]) await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'chat', modelId: chat.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'research', modelId: chat.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'coding', modelId: coding.id}, check);
  const selection = roles();
  assert.equal((await selection.openRoutingModel(signal(), scope)).model?.id, coding.id);
  for (const role of ['chat', 'research'] as const) {
    assert.equal((await selection.openRoleModel(role, signal(), scope)).model?.id, chat.id);
  }
  assert.equal((await selection.openRoleModel('coding', signal(), scope)).model?.id, coding.id);
  assert.deepEqual(opened, [coding.id, chat.id, chat.id, coding.id + ' coding']);
  await fs.writeFile(path.join(sources, 'first', 'model.safetensors'), 'Changed Chat model');
  await assert.rejects(selection.openRoleModel('chat', signal(), scope), /has changed/);
  assert.equal((await selection.openRoutingModel(signal(), scope)).model?.id, coding.id);
});

test('C3: a Coding override reaches Build and Coding-only classification but never Chat', async t => {
  const {library, sources, roles, opened} = await setup(t);
  await writeFixture(path.join(sources, 'second'), 'Second model');
  const [assigned, override] = (await library.getModelLibrary()).models;
  for (const model of [assigned, override]) await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'coding', modelId: assigned.id}, check);
  await library.setCodingModelOverride(scope.access, scope.conversationId, override.id, check, scope.scopeKey);
  const selection = roles();
  assert.equal((await selection.openRoleModel('coding', signal(), scope)).model?.id, override.id);
  assert.equal((await selection.openRoutingModel(signal(), scope)).model?.id, override.id);
  await assert.rejects(selection.openRoleModel('chat', signal(), scope), /Choose an approved model/);
  assert.deepEqual(opened, [override.id + ' coding', override.id]);
});

test('C4: Coding Auto-pick only considers an assignment and respects a scoped override', async t => {
  const {library, sources, roles} = await setup(t);
  await writeFixture(path.join(sources, 'second'), 'Second model');
  const [assigned, winner] = (await library.getModelLibrary()).models;
  for (const model of [assigned, winner]) await library.updateModelLibrary({action: 'approve', modelId: model.id}, check);
  for (const role of ['chat', 'coding', 'research'] as const) {
    await library.updateModelLibrary({action: 'assign', role, modelId: assigned.id}, check);
  }
  await library.updateModelLibrary({action: 'auto-pick', enabled: true}, check);
  const choices: string[] = [];
  const selection = roles(library, async model => {
    choices.push(model.id);
    return {model: await library.resolveApprovedModel(winner.id), reason: 'tested synthetic result'};
  });
  assert.equal((await selection.openRoleModel('coding', signal(), scope)).model?.id, winner.id);
  await library.setCodingModelOverride(scope.access, scope.conversationId, assigned.id, check, scope.scopeKey);
  assert.equal((await selection.openRoleModel('coding', signal(), scope)).model?.id, assigned.id);
  for (const role of ['chat', 'research'] as const) {
    assert.equal((await selection.openRoleModel(role, signal(), scope)).model?.id, assigned.id);
  }
  assert.deepEqual(choices, [assigned.id]);
});
