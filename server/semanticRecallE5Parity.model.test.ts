// 205 S6 M1 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md section 13, R-a, K1, section 11). Opt-in model test:
// gold vectors made with the official stack (server/fixtures/recall-e5/RECORD.md) against the shipped embed path.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { notRun, modelHarness, cosine, norm, maxAbsDiff, sha256File, writeEvidence, inputs } from "./semanticRecallE5Model.fixture.js";

type GoldItem = { kind: "query" | "passage"; text: string; tokens: number; untruncatedTokens: number; vector: number[] };
const goldFile = new URL("./fixtures/recall-e5/recall-e5-gold.json", import.meta.url);
const GOLD_SHA256 = "79ef4566532529b27f863f0dac312ebb7d54fe6fbbecc2191001781a3bf5610f";
const PARITY = 0.9999;
const results = new Map<number, { kind: string; tokens: number; cosine: number; maxAbsDiff: number; norm: number; via: string }>();
let harness: Awaited<ReturnType<typeof modelHarness>> | undefined;
const timings: Record<string, number> = {};

test.after(async () => { await harness?.cleanup(); });

test("gold parity through the shipped embed path: 14 of 14 at cosine ≥ 0.9999 in fp32", { skip: notRun }, async () => {
  assert.equal(await sha256File(goldFile), GOLD_SHA256);
  const gold = JSON.parse(await fs.readFile(goldFile, "utf8")) as { revision: string; maxTokens: number; items: GoldItem[] };
  harness = await modelHarness();
  const { semantic, pin } = harness;
  assert.equal(gold.revision, pin.SEMANTIC_MODEL_METADATA.revision);
  assert.equal(gold.maxTokens, pin.SEMANTIC_MODEL_METADATA.maxSeqLength);
  timings.approvalHashMs = harness.approvalMs;
  // Passages, longest first, so one padded batch mixes the 512- and 490-token texts with short ones.
  const passages = gold.items.map((item, index) => ({ item, index })).filter(entry => entry.item.kind === "passage")
    .sort((a, b) => b.item.tokens - a.item.tokens);
  const started = performance.now();
  const status = await semantic.indexWorkspace("user", passages.map(({ item, index }) => ({
    conversationId: "gold", conversationTitle: "Gold", messageId: "item-" + index, role: "user" as const,
    content: item.text, createdAt: index, fingerprint: "gold-" + index })));
  timings.coldIndexMs = performance.now() - started;
  assert.equal(status.available, true, status.unavailableReason);
  const stored = await harness.indexVectors();
  assert.deepEqual(stored.model, { ...pin.SEMANTIC_MODEL_METADATA });
  for (const { item, index } of passages) {
    const vector = stored.byId.get("item-" + index)!;
    results.set(index, { kind: item.kind, tokens: item.tokens, cosine: cosine(vector, item.vector), maxAbsDiff: maxAbsDiff(vector, item.vector), norm: norm(vector), via: "index file" });
  }
  for (const [index, item] of gold.items.entries()) {
    if (item.kind !== "query") continue;
    const queryStarted = performance.now();
    const found = await semantic.search("user", item.text);
    timings.lastQueryMs = performance.now() - queryStarted;
    assert.equal(found.status.available, true, found.status.unavailableReason);
    const vector = harness.lastQueryVector();
    results.set(index, { kind: item.kind, tokens: item.tokens, cosine: cosine(vector, item.vector), maxAbsDiff: maxAbsDiff(vector, item.vector), norm: norm(vector), via: "worker reply" });
  }
  const ordered = [...results.entries()].sort(([a], [b]) => a - b).map(([index, value]) => ({ index, ...value }));
  const minimum = Math.min(...ordered.map(item => item.cosine));
  await writeEvidence("M1-parity.json", { test: "M1", date: new Date().toISOString(), goldSha256: GOLD_SHA256,
    componentSha256: await sha256File(new URL("./mlx-offline-component.json", import.meta.url)), runtime: harness.runtime(),
    executionIdentity: harness.executionIdentity, threshold: PARITY, minimumCosine: minimum, items: ordered, timings });
  assert.equal(ordered.length, 14);
  for (const item of ordered) {
    assert.ok(Math.abs(item.norm - 1) <= 1e-4, `item ${item.index} norm ${item.norm}`);
    assert.ok(item.cosine >= PARITY, `item ${item.index} (${item.kind}, ${item.tokens} tokens) cosine ${item.cosine}`);
  }
});

test("490-token passage parity, not truncated", { skip: notRun }, () => {
  const item = results.get(12);
  assert.ok(item);
  assert.equal(item.tokens, 490);
  assert.ok(item.cosine >= PARITY, String(item.cosine));
});

test("2164-token passage truncated to 512, parity", { skip: notRun }, () => {
  const item = results.get(13);
  assert.ok(item);
  assert.equal(item.tokens, 512);
  assert.ok(item.cosine >= PARITY, String(item.cosine));
});

test("a text without a prefix is refused by the real worker", { skip: notRun }, async () => {
  assert.ok(harness);
  const { mlxNetworkIsolatedCommand, MLX_OFFLINE_ENV } = await import("./mlxNetworkIsolation.js");
  const [command, args] = mlxNetworkIsolatedCommand(harness.python, ["-B", fileURLToPath(new URL("./semanticRecallWorker.py", import.meta.url))]);
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...MLX_OFFLINE_ENV, ZEROOS_RECALL_EMBEDDING_MODEL_DIR: harness.model } });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ask = async (request: Record<string, unknown>) => {
    child.stdin.write(JSON.stringify(request) + "\n");
    return JSON.parse(String((await lines.next()).value));
  };
  try {
    const ready = await ask({ id: 1, command: "ready" });
    assert.deepEqual({ ok: ready.ok, dimension: ready.dimension, maxTokens: ready.maxTokens, encoder: ready.encoder },
      { ok: true, dimension: 384, maxTokens: 512, encoder: "zeroos-mlx-bert-v1" });
    const refused = await ask({ id: 2, texts: ["How do I turn on Semantic Recall?"] });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /must start with 'query: ' or 'passage: '/);
  } finally { child.stdin.end(); child.kill(); }
});

test("after ready, the model folder renamed away, embedding still matches gold", { skip: notRun }, async () => {
  assert.ok(harness);
  const gold = JSON.parse(await fs.readFile(goldFile, "utf8")) as { items: GoldItem[] };
  const { semantic } = harness;
  // The helper started in the first test is still ready (idle lifetime one minute).
  await fs.rename(harness.model, harness.model + "-moved");
  try {
    const query = gold.items[2];
    const found = await semantic.search("user", query.text);
    assert.equal(found.status.available, true, found.status.unavailableReason);
    const vector = harness.lastQueryVector();
    assert.ok(cosine(vector, query.vector) >= PARITY);
    const passage = gold.items[3];
    const before = harness.replies.length;
    await semantic.indexWorkspace("user", [{ conversationId: "gold", conversationTitle: "Gold", messageId: "after-move", role: "user",
      content: passage.text, createdAt: 99, fingerprint: "after-move" }]);
    assert.ok(harness.replies.length > before, "the passage was embedded by the running helper");
    const stored = await harness.indexVectors();
    assert.ok(cosine(stored.byId.get("after-move")!, passage.vector) >= PARITY);
  } finally { await fs.rename(harness.model + "-moved", harness.model); }
});

// K1 (review B-1): an open file handle survives a rename, so a lazy load would pass the case above. Here a fresh helper
// is ready and checked, then the weights file is overwritten in place (same inode) before its first embedding.
test("after ready, the weights file overwritten in place, embedding still matches gold", { skip: notRun }, async () => {
  assert.ok(harness);
  const gold = JSON.parse(await fs.readFile(goldFile, "utf8")) as { items: GoldItem[] };
  const { semantic } = harness;
  const weights = path.join(harness.model, "model.safetensors");
  const inode = (await fs.stat(weights)).ino;
  await semantic.shutdownSemanticRuntime();
  semantic.openSemanticAdmission();
  let overwritten = false;
  harness.armBeforeNextEmbed(() => { overwriteTensorData(weights); overwritten = true; });
  try {
    const query = gold.items[2];
    const before = harness.replies.length;
    const found = await semantic.search("user", query.text);
    assert.equal(found.status.available, true, found.status.unavailableReason);
    assert.ok(overwritten, "the weights were overwritten before the fresh helper's first embedding");
    assert.equal((await fs.stat(weights)).ino, inode);
    assert.ok(harness.replies.length > before, "the query was embedded by the fresh helper");
    const vector = harness.lastQueryVector();
    assert.ok(cosine(vector, query.vector) >= PARITY, `query cosine ${cosine(vector, query.vector)}`);
    const passage = gold.items[3];
    const beforePassage = harness.replies.length;
    await semantic.indexWorkspace("user", [{ conversationId: "gold", conversationTitle: "Gold", messageId: "after-overwrite", role: "user",
      content: passage.text, createdAt: 100, fingerprint: "after-overwrite" }]);
    assert.ok(harness.replies.length > beforePassage, "the passage was embedded by the fresh helper");
    const stored = await harness.indexVectors();
    assert.ok(cosine(stored.byId.get("after-overwrite")!, passage.vector) >= PARITY, "passage parity after the overwrite");
  } finally {
    harness.armBeforeNextEmbed(() => undefined);
    if (overwritten) await restoreInPlace(path.join(inputs.model, "model.safetensors"), weights);
  }
});

// Every tensor byte after the safetensors header becomes float32 0.01; the header, size and inode stay.
function overwriteTensorData(file: string): void {
  const fd = openSync(file, "r+");
  try {
    const head = Buffer.alloc(8);
    readSync(fd, head, 0, 8, 0);
    const size = fstatSync(fd).size;
    const fill = Buffer.alloc(8 << 20);
    for (let at = 0; at < fill.length; at += 4) fill.writeFloatLE(0.01, at);
    for (let at = 8 + Number(head.readBigUInt64LE(0)); at < size; at += fill.length) writeSync(fd, fill, 0, Math.min(fill.length, size - at), at);
  } finally { closeSync(fd); }
}

// Writes the original bytes back into the same file (APFS clone: the read-only input is never written).
async function restoreInPlace(source: string, target: string): Promise<void> {
  const from = await fs.open(source, "r");
  const to = await fs.open(target, "r+");
  try {
    const chunk = Buffer.alloc(8 << 20);
    for (let at = 0; ; at += chunk.length) {
      const { bytesRead } = await from.read(chunk, 0, chunk.length, at);
      if (!bytesRead) break;
      await to.write(chunk, 0, bytesRead, at);
    }
  } finally { await from.close(); await to.close(); }
}

test("the release check of the nine pinned files takes at most 2.5 seconds on this Mac", { skip: notRun }, async () => {
  assert.ok(harness);
  const { pin } = harness;
  // A release-shaped folder: hard links to the nine shipped files (README.md is not shipped).
  const release = path.join(harness.top, "release-model");
  for (const name of Object.keys(pin.SEMANTIC_MODEL_FILES)) {
    await fs.mkdir(path.dirname(path.join(release, name)), { recursive: true });
    await fs.link(path.join(harness.model, name), path.join(release, name));
  }
  const runs: number[] = [];
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    assert.equal(await pin.verifyReleaseModelAssets(release), pin.SEMANTIC_RELEASE_EXECUTION_IDENTITY);
    runs.push(performance.now() - started);
  }
  await writeEvidence("M1-release-check-timing.json", { date: new Date().toISOString(), limitMs: 2500, runsMs: runs, model: inputs.model, coldStart: timings });
  for (const ms of runs) assert.ok(ms <= 2500, `release check took ${ms} ms`);
});
