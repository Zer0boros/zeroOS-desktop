import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

export async function writeFixture(directory: string, name: string, parameters: number | null = 9_000_000_000) {
  await fs.mkdir(directory, {recursive: true});
  const header = Buffer.from('{"layer":{"dtype":"F32","shape":[1,2],"data_offsets":[0,8]}}');
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(header.length));
  await Promise.all([
    fs.writeFile(path.join(directory, 'config.json'), JSON.stringify({
      name, architectures: ['Qwen3ForCausalLM'], max_position_embeddings: 32768,
      num_hidden_layers: 32, hidden_size: 4096, num_attention_heads: 32, num_key_value_heads: 8,
      num_parameters: parameters, quantization: {bits: 4},
    })),
    fs.writeFile(path.join(directory, 'tokenizer.json'), '{}'),
    // One regular safetensors artifact with a header and synthetic weights.
    fs.writeFile(path.join(directory, 'model.safetensors'), Buffer.concat([length, header, Buffer.alloc(8)])),
  ]);
}

export async function syntheticVariant(directory:string,revision:string) {
  const hash = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');
  const names=(await fs.readdir(directory)).sort();
  const closure=createHash('sha256');
  for (const name of names) {
    const raw=await fs.readFile(path.join(directory,name));
    closure.update(JSON.stringify([name,raw.length,hash(raw)])+'\n');
  }
  return {repository:'fixture/chat',revision,name:'Synthetic Chat',variant:'fixture',
    layout:'hf-snapshot',runtime:'direct-mlx',closureSHA256:closure.digest('hex'),
    weightBytes:(await fs.stat(path.join(directory,'model.safetensors'))).size,
    memoryBytes:4*1024**3,testedMemoryGiB:24,chatEvidence:'c'.repeat(64),codingEvidence:'d'.repeat(64),
    recommendationEvidence:'a'.repeat(64),instructions:'https://example.invalid/synthetic'};
}
