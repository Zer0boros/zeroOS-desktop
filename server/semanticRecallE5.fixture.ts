// 205 S6 shared fixture for R3/R4/R5: the real semanticRecall.ts with a fake helper that records the wire.
// Temporary HOME only; no model is loaded and no Python process starts unless a test supplies its own spawner.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

export const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-s6-recall-")));
process.env.HOME = home;
process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = path.join(home, "synthetic-model");
delete process.env.ZEROOS_RELEASE_MLX_PYTHON;
export const dataRoot = path.join(home, "ZeroOS");
export const semantic = await import("./semanticRecall.js");
const { ordinaryOperations } = await import("./ordinaryOperations.js");
export const IDENTITY = "a".repeat(64);
export const oldModel = JSON.parse(await fs.readFile(new URL("./fixtures/recall-e5/pre-s6-model.json", import.meta.url), "utf8")).model as Record<string, unknown>;

export type Request = { id: number; texts?: string[]; command?: string };
export const children: FakeHelper[] = [];
/** The ready reply the next helper sends; tests replace fields to model another worker. */
export let readyReply: Record<string, unknown> = {};
export function setReadyReply(reply: Record<string, unknown>): void { readyReply = reply; }
export function pinnedReady(): Record<string, unknown> {
  return { ok: true, ready: true, dimension: 384, maxTokens: semantic.SEMANTIC_MODEL_METADATA.maxSeqLength,
    encoder: semantic.SEMANTIC_MODEL_METADATA.encoder, vectors: [], embeddingDurationMs: 0 };
}
export function unitVector(index = 0): number[] {
  const vector = Array<number>(384).fill(0);
  vector[index] = 1;
  return vector;
}

export class FakeHelper extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly requests: Request[] = [];
  exitCode: number | null = null;
  readonly stdin = new Writable({ write: (chunk, _encoding, done) => {
    const request = JSON.parse(String(chunk)) as Request;
    this.requests.push(request);
    done();
    const reply = request.command === "ready" ? { ...readyReply, id: request.id }
      : { id: request.id, ok: true, dimension: 384, vectors: request.texts!.map(() => unitVector()), embeddingDurationMs: 0 };
    queueMicrotask(() => this.stdout.write(JSON.stringify(reply) + "\n"));
  } });
  /** Texts of embed requests (never the ready command). */
  embedded(): string[][] { return this.requests.filter(request => request.command !== "ready").map(request => request.texts ?? []); }
  kill(): boolean {
    if (this.exitCode === null) { this.exitCode = 0; queueMicrotask(() => this.emit("exit", 0, "SIGTERM")); }
    return true;
  }
}

export function fakeSpawner() {
  return () => {
    const child = new FakeHelper();
    children.push(child);
    return child as unknown as ChildProcessWithoutNullStreams;
  };
}

export async function reset(): Promise<void> {
  await semantic.shutdownSemanticRuntime();
  children.length = 0;
  readyReply = pinnedReady();
  semantic.setSemanticRecallTestHooksForTests({
    modelAvailability: async () => ({ available: true, executionIdentity: IDENTITY }),
    spawn: fakeSpawner(),
  });
  semantic.openSemanticAdmission();
  ordinaryOperations.open("off");
  await fs.rm(dataRoot, { recursive: true, force: true });
}

export async function finish(): Promise<void> {
  await semantic.shutdownSemanticRuntime().catch(() => undefined);
  semantic.setSemanticRecallTestHooksForTests();
  await fs.rm(home, { recursive: true, force: true });
}

export function indexFile(access: "user" | "advanced" | "admin" = "user"): string {
  return path.join(dataRoot, "conversations", "semantic-index-" + access + ".json");
}

export async function writeIndex(model: Record<string, unknown>, executionIdentity = IDENTITY, access: "user" | "advanced" | "admin" = "user"): Promise<void> {
  await fs.mkdir(path.dirname(indexFile(access)), { recursive: true });
  await fs.writeFile(indexFile(access), JSON.stringify({ schemaVersion: 2, model, executionIdentity, savedAt: 1, entries: [{
    conversationId: "c1", conversationTitle: "Earlier", messageId: "m1", access, role: "user", createdAt: 1,
    fingerprint: "f1", embedding: unitVector(),
  }] }));
}

export function source(messageId: string, content: string, conversationId = "c1"): import("./semanticRecall.js").SemanticRecallSource {
  return { conversationId, conversationTitle: "Earlier", messageId, role: "user", content, createdAt: 1, fingerprint: "fp-" + messageId + "-" + content.length };
}
