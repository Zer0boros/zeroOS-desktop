import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";

async function source(relativePath: string): Promise<string> {
  return fs.readFile(new URL(`../${relativePath}`, import.meta.url), "utf8");
}

test("D1 Memory API clients and server use the shared wire contract", async () => {
  const [contract, client, server] = await Promise.all([
    source("shared/contracts/memory.ts"),
    source("src/lib/zeroos/memoryApi.ts"),
    source("server/memory.ts"),
  ]);

  assert.match(client, /shared\/contracts\/memory/);
  assert.match(server, /shared\/contracts\/memory/);
  assert.match(client, /DurableMemory = MemoryApiItem/);
  assert.match(server, /type StoredMemory = MemoryApiItem/);
  assert.match(contract, /provenance: MemoryProvenance/);
  assert.match(contract, /supersedes\?: string/);
  assert.doesNotMatch(contract, /schemaVersion|savedAt/);
  assert.doesNotMatch(client, /schemaVersion|savedAt/);
  assert.match(server, /type MemoryStore =/);
});

test("D1 Knowledge API clients and server use the shared state and response contract", async () => {
  const [contract, client, server] = await Promise.all([
    source("shared/contracts/knowledge.ts"),
    source("src/lib/zeroos/knowledgeApi.ts"),
    source("server/knowledge.ts"),
  ]);

  assert.match(client, /shared\/contracts\/knowledge/);
  assert.match(server, /shared\/contracts\/knowledge/);
  assert.match(contract, /KnowledgeSourceState = "active" \| "inactive"/);
  assert.match(contract, /export type KnowledgeLibrary/);
  assert.match(client, /satisfies KnowledgeImportRequest/);
  assert.match(client, /satisfies KnowledgeToggleRequest/);
  assert.match(server, /type StoredKnowledgeRecord = KnowledgeApiSource/);
  assert.match(server, /type StoredKnowledgeChunk = KnowledgeApiChunk/);
  assert.doesNotMatch(contract, /schemaVersion|savedAt/);
});
