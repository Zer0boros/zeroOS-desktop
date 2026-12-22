// MRE 217 reproducer: Coding model choices carry the global auto-pick flag. Synthetic data only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {createModelLibrary} from './modelLibrary.js';

const check = () => {};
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
async function setup(t: TestContext) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mre-autopick-')));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const sources = path.join(root, 'models');
  await writeFixture(path.join(sources, 'coder'), 'Coder 14B');
  return createModelLibrary({configurationDirectory: () => path.join(root, 'preferences'),
    builtInSources: async () => [{directory: sources}], restrictedRoots: async () => ({}), volumeForPath: async () => null,
    totalMemory: () => 36 * 1024 ** 3});
}

test('Coding model choices report the global auto-pick setting, off by default and after each change', async t => {
  const library = await setup(t);
  const [coder] = (await library.getModelLibrary()).models;
  await library.updateModelLibrary({action: 'approve', modelId: coder.id}, check);
  await library.updateModelLibrary({action: 'assign', role: 'coding', modelId: coder.id}, check);
  const off = await library.getCodingModelChoices('user', 'qa-chat', 'qa-scope');
  assert.equal((off as {autoPick?: boolean}).autoPick, false);
  await library.updateModelLibrary({action: 'auto-pick', enabled: true}, check);
  const on = await library.getCodingModelChoices('user', 'qa-chat', 'qa-scope');
  assert.equal((on as {autoPick?: boolean}).autoPick, true);
  assert.equal(on.assignment, coder.id);
  const cleared = await library.setCodingModelOverride('user', 'qa-chat', null, check, 'qa-scope');
  assert.equal((cleared as {autoPick?: boolean}).autoPick, true, 'choices returned after saving an override carry autoPick');
  await library.updateModelLibrary({action: 'auto-pick', enabled: false}, check);
  assert.equal(((await library.getCodingModelChoices('user')) as {autoPick?: boolean}).autoPick, false);
});

