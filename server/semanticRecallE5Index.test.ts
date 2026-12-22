// 205 S6 R3 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md D4, section 7): indexes made before the e5 change,
// or by another prefix rule, encoder or execution identity, are never queried and are rebuilt whole.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { semantic, children, oldModel, writeIndex, indexFile, source, reset, finish, IDENTITY } from "./semanticRecallE5.fixture.js";

test.beforeEach(reset);
test.after(finish);

async function storedIndex() {
  return JSON.parse(await fs.readFile(indexFile(), "utf8"));
}

test("an old-model index is never queried with e5 vectors", async () => {
  await writeIndex(oldModel);
  const result = await semantic.search("user", "When does the bakery open?");
  assert.deepEqual(result.hits, []);
  assert.equal(result.status.available, false);
  assert.match(result.status.unavailableReason ?? "", /invalid and will be rebuilt/);
  assert.equal(children.length, 1, "the verified helper started");
  assert.deepEqual(children[0].embedded(), [], "no query was embedded against the old index");
});

test("an old-model index is rebuilt whole on the next index update", async () => {
  await writeIndex(oldModel);
  // m1 has the same id and fingerprint as the old entry: it is still embedded again with the e5 prefix.
  const sources = [{ ...source("m1", "We use Windows for the research laptop."), fingerprint: "f1" }, source("m2", "The bakery opens at seven.")];
  const status = await semantic.indexWorkspace("user", sources);
  assert.equal(status.available, true);
  assert.deepEqual(children[0].embedded().flat().sort(), sources.map(item => "passage: " + item.content).sort());
  const written = await storedIndex();
  assert.deepEqual(written.model, { ...semantic.SEMANTIC_MODEL_METADATA });
  assert.equal(written.model.queryPrefix, "query: ");
  assert.equal(written.model.passagePrefix, "passage: ");
  assert.equal(written.model.encoder, "zeroos-mlx-bert-v1");
  assert.equal(written.executionIdentity, IDENTITY);
  assert.deepEqual(written.entries.map((entry: { messageId: string }) => entry.messageId).sort(), ["m1", "m2"]);
});

test("an e5 index without prefix or encoder keys is rebuilt", async () => {
  for (const missing of ["queryPrefix", "passagePrefix", "encoder"]) {
    await reset();
    const model: Record<string, unknown> = { ...semantic.SEMANTIC_MODEL_METADATA };
    delete model[missing];
    await writeIndex(model);
    const result = await semantic.search("user", "research laptop");
    assert.deepEqual(result.hits, [], missing);
    assert.equal(result.status.available, false, missing);
    assert.deepEqual(children[0].embedded(), [], missing);
    await semantic.indexWorkspace("user", [{ ...source("m1", "We use Windows for the research laptop."), fingerprint: "f1" }]);
    assert.deepEqual(children[0].embedded(), [["passage: We use Windows for the research laptop."]], missing);
    assert.deepEqual((await storedIndex()).model, { ...semantic.SEMANTIC_MODEL_METADATA }, missing);
  }
});

test("an index with another execution identity is not queried", async () => {
  await writeIndex({ ...semantic.SEMANTIC_MODEL_METADATA }, "b".repeat(64));
  const result = await semantic.search("user", "research laptop");
  assert.deepEqual(result.hits, []);
  assert.equal(result.status.available, false);
  assert.match(result.status.unavailableReason ?? "", /execution identity changed/);
  assert.deepEqual(children[0].embedded(), []);
  // The next update replaces it whole.
  await semantic.indexWorkspace("user", [{ ...source("m1", "We use Windows for the research laptop."), fingerprint: "f1" }]);
  assert.deepEqual(children[0].embedded(), [["passage: We use Windows for the research laptop."]]);
  assert.equal((await storedIndex()).executionIdentity, IDENTITY);
});

test("status reports e5 id, revision and maxSeqLength 512", async () => {
  const status = await semantic.status("user");
  assert.equal(status.available, true);
  assert.equal(status.modelId, "intfloat/multilingual-e5-small");
  assert.equal(status.revision, "614241f622f53c4eeff9890bdc4f31cfecc418b3");
  assert.equal(status.maxSeqLength, 512);
  assert.equal(status.dimension, 384);
  // The Recall status contract (shared/contracts/recall.ts) carries the same length.
  const contract = await fs.readFile(new URL("../shared/contracts/recall.ts", import.meta.url), "utf8");
  assert.match(contract, /maxSeqLength: 512;/);
  const recall = await fs.readFile(new URL("./conversationRecall.ts", import.meta.url), "utf8");
  assert.match(recall, /maxSeqLength: 512,/);
});
