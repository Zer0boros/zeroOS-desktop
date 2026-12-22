import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import test from "node:test";
const home = await fs.mkdtemp("/private/tmp/zeroos-a04-runtime-");
process.env.HOME = home;
process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = path.join(home, "model");
const semantic = await import("./semanticRecall.js");
const recall = await import("./conversationRecall.js");
let identity = "a".repeat(64);
let verifies = 0;
let verifyGate: (() => Promise<void>) | undefined;
let readyGate: (() => Promise<void>) | undefined;
let stubborn = false;
let failedReady = false;
const children: FakeChild[] = [];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  texts: string[] = [];
  loaded = false;
  slot = identity === "a".repeat(64) ? 0 : 1;
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    const request = JSON.parse(String(chunk));
    done();
    void (async () => {
      if (request.command === "ready") {
        await readyGate?.();
        this.loaded = true;
        this.stdout.write(JSON.stringify({ id: request.id, ok: !failedReady, ready: true, dimension: 384, maxTokens: semantic.SEMANTIC_MODEL_METADATA.maxSeqLength, encoder: semantic.SEMANTIC_MODEL_METADATA.encoder, vectors: [], error: "readiness failed" }) + "\n");
      } else {
        this.texts.push(...request.texts);
        this.stdout.write(JSON.stringify({ id: request.id, ok: true, dimension: 384,
          vectors: request.texts.map(() => Array.from({ length: 384 }, (_, i) => i === this.slot ? 1 : 0)) }) + "\n");
      }
    })();
  } });
  kill() { if (!stubborn) queueMicrotask(() => this.emit("exit", 0)); return true; }
}
const source = (id: string, fingerprint = id) => ({ conversationId: "c", conversationTitle: "C", messageId: id,
  role: "user" as const, content: "source " + id, createdAt: 1, fingerprint });
async function stored() { return JSON.parse(await fs.readFile(path.join(home, "ZeroOS/conversations/semantic-index-user.json"), "utf8")); }
test.beforeEach(async () => {
  identity = "a".repeat(64); verifies = 0; verifyGate = undefined; readyGate = undefined; stubborn = false; failedReady = false;
  children.length = 0;
  semantic.setSemanticRecallTestHooksForTests({
    existsSync: () => true,
    modelAvailability: async () => { verifies++; await verifyGate?.(); return { available: true, executionIdentity: identity }; },
    spawn: () => { const child = new FakeChild(); children.push(child); return child as unknown as ChildProcessWithoutNullStreams; },
  });
  await fs.rm(path.join(home, "ZeroOS"), { recursive: true, force: true });
  semantic.openSemanticAdmission();
});
test.afterEach(async () => {
  stubborn = false;
  for (const child of children) child.emit("exit", 0);
  await semantic.shutdownSemanticRuntime();
});
test.after(async () => { await fs.rm(home, { recursive: true, force: true }); });

test("concurrent first operations own one startup; readiness precedes binding; same helper never rehashes", async () => {
  const entered = deferred(), gate = deferred();
  readyGate = async () => { entered.resolve(); await gate.promise; };
  const first = semantic.rebuildIndex("user", [source("one")]);
  const second = semantic.rebuildIndex("admin", [source("two")]);
  await entered.promise;
  assert.equal(children.length, 1); assert.equal(verifies, 1);
  assert.equal(children[0].loaded, false); assert.deepEqual(children[0].texts, []);
  await assert.rejects(stored(), { code: "ENOENT" });
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(verifies, 2); assert.equal(children.length, 1);
  assert.equal((await stored()).executionIdentity, identity);
  await semantic.search("user", "query"); await semantic.status("user");
  await semantic.indexWorkspace("user", [source("one")]);
  assert.equal(verifies, 2);
});
test("asset change during actual load prevents readiness and index publication", async () => {
  readyGate = async () => { identity = "b".repeat(64); };
  const result = await semantic.rebuildIndex("user", [source("one")]);
  assert.equal(result.available, false); assert.match(result.unavailableReason ?? "", /changed/);
  assert.deepEqual(children[0].texts, []);
  await assert.rejects(stored(), { code: "ENOENT" });
});
test("failed readiness retires its generation and the next generation reverifies", async () => {
  failedReady = true;
  assert.equal((await semantic.rebuildIndex("user", [source("one")])).available, false);
  failedReady = false;
  assert.equal((await semantic.rebuildIndex("user", [source("one")])).available, true);
  assert.equal(children.length, 2); assert.equal(verifies, 3);
});
test("helper crash forces fresh verification; B first search never scores A vectors", async () => {
  await semantic.rebuildIndex("user", [source("one")]);
  children[0].emit("exit", 1);
  identity = "b".repeat(64);
  const result = await semantic.search("user", "query");
  assert.equal(result.status.available, false); assert.deepEqual(result.hits, []);
  assert.equal(children.length, 2); assert.equal(verifies, 4);
  assert.deepEqual(children[1].texts, []);
});
test("B incremental update rebuilds unchanged A vectors from canonical text", async () => {
  await semantic.rebuildIndex("user", [source("one"), source("two")]);
  children[0].emit("close", 0);
  identity = "b".repeat(64);
  await semantic.indexWorkspace("user", [source("one"), source("two", "updated")]);
  assert.deepEqual(children[1].texts, ["passage: source one", "passage: source two"]);
  const index = await stored(); assert.equal(index.executionIdentity, identity);
  assert.ok(index.entries.every((row: { embedding: number[] }) => row.embedding[0] === 0 && row.embedding[1] === 1));
});
test("legacy semantic v1 rebuilds while lexical schema stays v1 and semantic reports v2", async () => {
  await semantic.rebuildIndex("user", [source("one")]);
  const index = await stored(); index.schemaVersion = 1; delete index.executionIdentity;
  await fs.writeFile(path.join(home, "ZeroOS/conversations/semantic-index-user.json"), JSON.stringify(index));
  assert.throws(() => semantic.parseSemanticIndex(index), /unsupported/);
  await semantic.indexWorkspace("user", [source("one")]);
  assert.equal((await stored()).schemaVersion, 2);
  assert.equal((await semantic.status("user")).indexVersion, 2);
  assert.equal(recall.parseRecallIndex({ schemaVersion: 1, entries: [], savedAt: 0 }).schemaVersion, 1);
  const outerStatus = await recall.status("user");
  assert.equal(outerStatus.indexVersion, 1);
  assert.equal(outerStatus.semantic?.indexVersion, 2);
  assert.equal(children[0].texts.length, 2);
});
test("shutdown during blocked pre-spawn verification forbids later spawn", async () => {
  const entered = deferred(), gate = deferred();
  verifyGate = async () => { entered.resolve(); await gate.promise; };
  const work = semantic.rebuildIndex("user", [source("one")]);
  await entered.promise;
  await assert.rejects(semantic.shutdownSemanticRuntime(20), /deadline/);
  assert.throws(() => semantic.openSemanticAdmission(), /unresolved/);
  gate.resolve();
  assert.equal((await work).available, false);
  assert.equal(children.length, 0);
});
test("stubborn helper termination makes bounded shutdown fail; retiring is not terminated", async () => {
  await semantic.rebuildIndex("user", [source("one")]);
  stubborn = true;
  const started = performance.now();
  await assert.rejects(semantic.shutdownSemanticRuntime(20), /termination is not confirmed/);
  assert.ok(performance.now() - started < 500);
  assert.throws(() => semantic.openSemanticAdmission(), /unresolved/);
});


test("shutdown during post-load verification prevents identity publication", async () => {
  const entered = deferred(), gate = deferred();
  verifyGate = async () => { if (verifies === 2) { entered.resolve(); await gate.promise; } };
  const work = semantic.rebuildIndex("user", [source("one")]);
  await entered.promise;
  assert.equal(children[0].loaded, true);
  await assert.rejects(semantic.shutdownSemanticRuntime(20), /deadline/);
  gate.resolve();
  assert.equal((await work).available, false);
  assert.deepEqual(children[0].texts, []);
  await assert.rejects(stored(), { code: "ENOENT" });
});

test("closing admission during readiness retires that helper before a new epoch", async () => {
  const entered = deferred(), gate = deferred();
  readyGate = async () => { entered.resolve(); await gate.promise; };
  const work = semantic.rebuildIndex("user", [source("one")]);
  await entered.promise;
  await semantic.shutdownSemanticRuntime(100);
  gate.resolve();
  assert.equal((await work).available, false);
  assert.equal(verifies, 1);
  readyGate = undefined;
  semantic.openSemanticAdmission();
  assert.equal((await semantic.rebuildIndex("user", [source("one")])).available, true);
  assert.equal(children.length, 2);
  assert.equal(verifies, 3);
});


test("normal status/search/rebuild never auto-admit an unapproved installation", async () => {
  const modelDir = process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR!;
  await fs.mkdir(modelDir, { recursive: true });
  await fs.writeFile(path.join(modelDir, "approval.json"), JSON.stringify({ ownerApproved: true }));
  semantic.setSemanticRecallTestHooksForTests({ existsSync: () => true,
    spawn: () => { throw new Error("Unapproved installation must never spawn."); } });
  assert.equal((await semantic.status("user")).available, false);
  assert.equal((await semantic.search("user", "query")).status.available, false);
  assert.equal((await semantic.rebuildIndex("user", [source("one")])).available, false);
  assert.equal((await semantic.indexWorkspace("user", [source("one")])).available, false);
  await assert.rejects(fs.stat(path.join(home, ".zeroos/semantic-recall-approval.json")), { code: "ENOENT" });
  assert.equal(children.length, 0);
});
