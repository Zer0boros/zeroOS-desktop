import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

// Execute only the actual reader, never the server composition or listeners.
const source = await fs.readFile(new URL('./index.ts', import.meta.url), 'utf8');
const tree = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
const reader = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'readJson');
assert.ok(reader);
const compiled = ts.transpileModule(reader.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture(refuse = false) {
  const digests: string[] = []; let copies = 0;
  const countingBuffer = new Proxy(Buffer, { get: (target, key) => key === 'concat'
    ? (...args: Parameters<typeof Buffer.concat>) => { copies++; return Buffer.concat(...args); }
    : Reflect.get(target, key) });
  const context = vm.createContext({ Buffer: countingBuffer, createHash, checkIdentityBody: (_req: unknown, digest: string) => {
    digests.push(digest); if (refuse) throw new Error('Identity refused');
  } });
  vm.runInContext(compiled, context);
  return { read: (chunks: Buffer[]) => context.readJson((async function* () { yield* chunks; })()) as Promise<Record<string, unknown>>,
    digests, copies: () => copies };
}
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
test('JSON admission hashes the exact multi-chunk Unicode bytes and copies once', async () => {
  const f = fixture(), bytes = Buffer.from(JSON.stringify({ text: 'é界'.repeat(1000) }));
  const result = await f.read([bytes.subarray(0, 13), bytes.subarray(13, 101), bytes.subarray(101)]);
  assert.equal(result.text, 'é界'.repeat(1000)); assert.deepEqual(f.digests, [hash(bytes)]); assert.equal(f.copies(), 1);
});
test('empty, malformed and over-limit bodies preserve identity and parse ordering', async () => {
  const empty = fixture(); assert.equal(JSON.stringify(await empty.read([])), '{}'); assert.deepEqual(empty.digests, [hash(Buffer.alloc(0))]);
  const invalid = fixture(); await assert.rejects(invalid.read([Buffer.from('{')]), /JSON/); assert.equal(invalid.digests.length, 1);
  const refused = fixture(true); await assert.rejects(refused.read([Buffer.from('{')]), /Identity refused/);
  const oversized = fixture(); await assert.rejects(oversized.read([Buffer.alloc(48 * 1024 * 1024), Buffer.from('x')]), /48 MB/);
  assert.equal(oversized.copies(), 0); assert.equal(oversized.digests.length, 0);
});
