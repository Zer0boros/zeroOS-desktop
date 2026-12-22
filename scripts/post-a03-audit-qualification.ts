import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

const originalHome = process.env.HOME;
const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-post-a03-audit-"));
process.env.HOME = root;
process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = path.join(root, "synthetic-model");

const semantic = await import("../server/semanticRecall.js");
const recall = await import("../server/conversationRecall.js");
const conversations = await import("../server/conversations.js");
const { createBioVaultService } = await import("../server/biovault.js");
const { validateLifecycleIntegrity } = await import("../server/lifecycleIntegrity.js");
const { ordinaryOperations } = await import("../server/ordinaryOperations.js");

let vectorGeneration = 1;
class FakeSemanticChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  readonly stdin = new Writable({
    write: (chunk, _encoding, done) => {
      const request = JSON.parse(String(chunk)) as { id: number; texts: string[] };
      const vectors = request.texts.map(() => {
        const vector = Array<number>(384).fill(0);
        vector[vectorGeneration - 1] = 1;
        return vector;
      });
      done();
      queueMicrotask(() => this.stdout.write(JSON.stringify({
        id: request.id, ok: true, vectors, dimension: 384,
        maxTokens: semantic.SEMANTIC_MODEL_METADATA.maxSeqLength, encoder: semantic.SEMANTIC_MODEL_METADATA.encoder,
        loadDurationMs: 0, embeddingDurationMs: 0,
      }) + "\n"));
    },
  });
  kill(): boolean {
    if (this.exitCode !== null) return true;
    this.exitCode = 0;
    queueMicrotask(() => this.emit("exit", 0, "SIGTERM"));
    return true;
  }
}

semantic.setSemanticRecallTestHooksForTests({
  modelAvailability: async () => ({ available: true }),
  existsSync: () => true,
  spawn: () => new FakeSemanticChild() as unknown as ChildProcessWithoutNullStreams,
});

test("A-04: unchanged source fingerprints reuse a vector across an accepted runtime identity change", async () => {
  ordinaryOperations.open("off");
  semantic.openSemanticAdmission();
  const source = {
    conversationId: "conversation-a",
    conversationTitle: "Synthetic",
    messageId: "message-a",
    role: "user" as const,
    content: "stable canonical content",
    createdAt: 1,
    fingerprint: "stable-source-fingerprint",
  };
  vectorGeneration = 1;
  await semantic.rebuildIndex("user", [source]);
  await semantic.shutdownSemanticRuntime();

  semantic.openSemanticAdmission();
  vectorGeneration = 2;
  await semantic.indexWorkspace("user", [source]);
  const searched = await semantic.search("user", "synthetic query", 1);
  assert.equal(searched.hits[0]?.similarity, 0);
  await semantic.shutdownSemanticRuntime();

  const semanticSource = await fs.readFile(new URL("../server/semanticRecall.ts", import.meta.url), "utf8");
  const workerSource = await fs.readFile(new URL("../server/semanticRecallWorker.py", import.meta.url), "utf8");
  assert.match(semanticSource, /fileSha256\(path\.join\(modelDir, "model\.safetensors"\)\)/);
  assert.match(semanticSource, /if \(!verifiedModelPaths\.has\(modelDir\)\)/);
  assert.doesNotMatch(semanticSource, /fileSha256\(path\.join\(modelDir, "tokenizer\.json"\)\)/);
  assert.match(workerSource, /AutoTokenizer\.from_pretrained\(/);
  assert.match(workerSource, /AutoModel\.from_pretrained\(/);
});

test("A-05: metadata publication failure leaves document bytes invisible to canonical state", async (t) => {
  const dataRoot = path.join(root, "biovault-case");
  const service = createBioVaultService(async () => dataRoot);
  const rename = fs.rename.bind(fs);
  t.mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
    if (path.basename(String(args[1])) === "vault.json") throw new Error("synthetic metadata publication failure");
    return rename(...args);
  });
  await assert.rejects(service.importDocument({
    title: "Synthetic", originalName: "synthetic.txt", source: "qualification",
    base64: Buffer.from("synthetic document bytes\n").toString("base64"),
  }), /synthetic metadata publication failure/);
  t.mock.restoreAll();

  const directory = path.join(dataRoot, "biovault");
  const names = await fs.readdir(directory);
  const orphan = names.find((name) => /^[0-9a-f-]{36}$/.test(name));
  assert.ok(orphan, "the promoted document bytes remain present");
  assert.equal((await createBioVaultService(async () => dataRoot).status()).documents.length, 0);
  assert.equal((await validateLifecycleIntegrity(dataRoot)).ok, true);
});

test("conversation provenance metadata persists for UI history but is absent from live context inputs", async () => {
  const fakeCitation = {
    ref: "K1", sourceId: "invented", name: "Invented", path: "invented.md",
    chunkId: "invented:0", ordinal: 0, score: 1, excerpt: "invented excerpt",
    excerptKind: "complete", sha256: "a".repeat(64),
  };
  const fakeRecall = {
    resultId: "user:invented:message", conversationId: "invented",
    conversationTitle: "Invented", sourceMessageIds: ["message"],
    matchedMessageId: "message", timestamp: 1, role: "user",
    excerpt: "invented recall", score: 1, rank: 1, matchType: "text",
  };
  const parsed = conversations.parseStoredWorkspace("user", {
    schemaVersion: 1, access: "user", revision: 0, savedAt: 1, currentId: "c",
    conversations: [{ id: "c", title: "Synthetic", createdAt: 1, updatedAt: 1,
      messages: [{ id: "m", role: "assistant", content: "canonical content", createdAt: 1,
        sources: [fakeCitation], recallSources: [fakeRecall], assetId: "asset_img_existing" }] }],
  });
  assert.deepEqual(parsed.conversations[0]?.messages[0]?.sources, [fakeCitation]);
  assert.deepEqual(parsed.conversations[0]?.messages[0]?.recallSources, [fakeRecall]);
  assert.equal(parsed.conversations[0]?.messages[0]?.assetId, "asset_img_existing");

  const clientRequest = await fs.readFile(new URL("../src/lib/zeroos/chatRequest.ts", import.meta.url), "utf8");
  const recallSource = await fs.readFile(new URL("../server/conversationRecall.ts", import.meta.url), "utf8");
  assert.match(clientRequest, /map\(m => \(\{ id: m\.id, role: m\.role, content: m\.content \}\)\)/);
  assert.match(recallSource, /"content: " \+ message\.content/);
  assert.doesNotMatch(recallSource.slice(recallSource.indexOf("function fingerprint"), recallSource.indexOf("function entriesForConversation")), /sources|recallSources|assetId|imageUrl|attachments/);
});

test.after(async () => {
  await recall.flushRecallWrites();
  await semantic.shutdownSemanticRuntime().catch(() => undefined);
  await fs.rm(root, { recursive: true, force: true });
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
});
