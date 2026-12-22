import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { lstatSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import test, { mock } from "node:test";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { RecallConversation } from "./conversationRecall.js";
import type { ApprovedLocalModel } from "./modelLibrary.js";
import type { ModelProvider } from "./modelProvider.js";
import type { RamPoliceStatus } from "./ramPolice.js";

const suppliedHome = process.env.HOME?.trim();
const suppliedModelDir = process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR?.trim();
const suppliedTmpDir = process.env.TMPDIR?.trim();
const reportedSystemTemp = path.resolve(os.tmpdir());

function isLexicallyTemporary(candidate: string | undefined): candidate is string {
  if (!candidate || !path.isAbsolute(candidate)) return false;
  const resolved = path.resolve(candidate);
  return resolved === "/tmp" || resolved.startsWith("/tmp/") ||
    resolved === "/private/tmp" || resolved.startsWith("/private/tmp/") ||
    resolved.startsWith("/private/var/folders/");
}

const canonicalTemporaryRoots = ["/tmp", "/private/tmp", "/private/var/folders"]
  .flatMap((candidate) => {
    try { return [realpathSync(candidate)]; }
    catch { return []; }
  })
  .filter((candidate, index, all) => all.indexOf(candidate) === index);

function canonicalCandidate(candidate: string): string | undefined {
  const unresolved: string[] = [];
  let current = path.resolve(candidate);
  while (true) {
    try { return path.join(realpathSync(current), ...unresolved); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") return undefined;
      // An unresolved symlink is an existing path, not a missing child that
      // can safely inherit its parent's temporary-directory classification.
      try { if (lstatSync(current, { throwIfNoEntry: false })) return undefined; }
      catch { return undefined; }
      const parent = path.dirname(current);
      if (parent === current) return undefined;
      unresolved.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isDisposable(candidate: string | undefined): candidate is string {
  if (!isLexicallyTemporary(candidate)) return false;
  const canonical = canonicalCandidate(candidate);
  return Boolean(canonical && canonicalTemporaryRoots.some((root) =>
    canonical === root || canonical.startsWith(root + path.sep),
  ));
}

const systemTemp = isDisposable(reportedSystemTemp) ? reportedSystemTemp : "/private/tmp";
process.env.TMPDIR = systemTemp;
const ownsHome = !isDisposable(suppliedHome);
const isolatedHome = ownsHome
  ? await fs.mkdtemp(path.join(systemTemp, "zeroos-semantic-recall-test-"))
  : path.resolve(suppliedHome);
await fs.mkdir(isolatedHome, { recursive: true });
process.env.HOME = isolatedHome;

function preserveDisposable(name: string, fallback: string): void {
  const supplied = process.env[name]?.trim();
  process.env[name] = isDisposable(supplied) ? path.resolve(supplied) : fallback;
}

preserveDisposable("XDG_CONFIG_HOME", path.join(isolatedHome, "config"));
preserveDisposable("XDG_CACHE_HOME", path.join(isolatedHome, "cache"));
preserveDisposable("XDG_DATA_HOME", path.join(isolatedHome, "data"));
const modelDir = isDisposable(suppliedModelDir)
  ? path.resolve(suppliedModelDir)
  : path.join(isolatedHome, "ZeroOS", "models", "recall", "synthetic-semantic");
process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = modelDir;
const dataRoot = path.join(isolatedHome, "ZeroOS");

const inheritedOwnerModel = suppliedModelDir && !isDisposable(suppliedModelDir)
  ? path.resolve(suppliedModelDir)
  : undefined;
const inheritedUntrustedTemp = suppliedTmpDir && !isDisposable(suppliedTmpDir)
  ? path.resolve(suppliedTmpDir)
  : undefined;
const forbiddenAccesses: string[] = [];
const dependencyProbes: string[] = [];
let modelPresent = false;
let fakeMode: "success" | "error" | "pipe-error" = "success";
const fakeChildren: FakeSemanticChild[] = [];
// Optional holds: embedding replies wait for `responseGate`; a killed helper reports its exit after `exitGate`.
let responseGate: Promise<void> | undefined;
let exitGate: Promise<void> | undefined;
// Every hold a test creates is opened before cleanup, so a failed assertion cannot leave Recall work waiting.
const heldGates = new Set<() => void>();
function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  heldGates.add(open);
  return { promise, open: () => open() };
}

function guardDependencyPath(value: string | Buffer | URL): boolean {
  const resolved = path.resolve(value instanceof URL ? value.pathname : Buffer.isBuffer(value) ? value.toString() : value);
  dependencyProbes.push(resolved);
  const ownerRuntimePath = /^\/Users\/[^/]+\/(?:ZeroOS|\.zeroos)(?:\/|$)/.test(resolved);
  const inheritedPath = [inheritedOwnerModel, inheritedUntrustedTemp].some((prefix) =>
    prefix && (resolved === prefix || resolved.startsWith(prefix + path.sep)),
  );
  if (ownerRuntimePath || inheritedPath) {
    forbiddenAccesses.push(resolved);
    throw new Error("Default Semantic Recall tests attempted an owner runtime access.");
  }
  return true;
}

function syntheticVector(text: string): number[] {
  const vector = Array<number>(384).fill(0);
  const normalized = text.toLocaleLowerCase();
  if (normalized.includes("weaker-semantic")) {
    // Unit length, weaker than the decoys (1.0) and above the e5 relevance floor (0.811).
    vector[0] = 0.96;
    vector[1] = 0.28;
    return vector;
  }
  vector[normalized.includes("windows") || normalized.includes("research") ? 0 : 1] = 1;
  return vector;
}

class FakeSemanticChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly requests: Array<{ id: number; texts: string[]; command?: string }> = [];
  exitCode: number | null = null;
  readonly stdin = new Writable({
    write: (chunk, _encoding, done) => {
      const request = JSON.parse(String(chunk)) as { id: number; texts: string[]; command?: string };
      if (request.command === "ready") {
        done();
        queueMicrotask(() => this.stdout.write(JSON.stringify({ id: request.id, ok: true, ready: true, dimension: 384, maxTokens: semantic.SEMANTIC_MODEL_METADATA.maxSeqLength, encoder: semantic.SEMANTIC_MODEL_METADATA.encoder, vectors: [], embeddingDurationMs: 0 }) + "\n"));
        return;
      }
      this.requests.push(request);
      if (fakeMode === "pipe-error") { done(new Error("synthetic EPIPE")); return; }
      done();
      const reply = () => {
        if (fakeMode === "error") {
          this.stdout.write(JSON.stringify({ id: request.id, ok: false, error: "synthetic embedding failure" }) + "\n");
          return;
        }
        this.stdout.write(JSON.stringify({
          id: request.id,
          ok: true,
          vectors: request.texts.map(syntheticVector),
          dimension: 384,
          loadDurationMs: 0,
          embeddingDurationMs: 0,
        }) + "\n");
      };
      if (responseGate) void responseGate.then(reply); else queueMicrotask(reply);
    },
  });

  /** True once the helper has reported its exit, which frees its memory. */
  exited = false;
  kills = 0;
  kill(): boolean {
    this.kills++;
    if (this.exitCode !== null) return true;
    this.exitCode = 0;
    const exit = () => { this.exited = true; this.emit("exit", 0, "SIGTERM"); };
    if (exitGate) void exitGate.then(exit); else queueMicrotask(exit);
    return true;
  }
}

// RAM Police is replaced by a synthetic reading. Null keeps the one-minute idle lifetime.
type RetentionReading = import("./semanticRecall.js").SemanticRetentionSample;
let ramReading: () => RetentionReading | null = () => null;
let assetIdentity = "a".repeat(64);
let availabilityGate: (() => Promise<void>) | undefined;
// The real RAM Police rules stay available to classify synthetic Coding readings; only its latest status is replaced.
const ramPoliceActual = await import("./ramPolice.js");
mock.module(new URL("./ramPolice.ts", import.meta.url).href, { namedExports: { ...ramPoliceActual, status: () => ramReading() } });
function reading(headroomGb: number, overrides: Partial<RetentionReading> = {}, policy: Partial<RetentionReading["policy"]> = {}): () => RetentionReading {
  return () => ({ sampledAt: new Date().toISOString(), headroomGb, pressureLevel: "normal", swapRisingFast: false,
    ...overrides, policy: { heavyWorkAllowed: true, optionalLoadHeadroomGb: 8, highHeadroomGb: 6, ...policy } });
}
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)); };

// Production modules load only after the disposable environment exists. Neither
// module performs a model probe or worker launch while it is being imported.
const semantic = await import("./semanticRecall.js");
const recall = await import("./conversationRecall.js");
const { ordinaryOperations } = await import("./ordinaryOperations.js");

semantic.setSemanticRecallTestHooksForTests({
  existsSync: guardDependencyPath,
  modelAvailability: async () => {
    await availabilityGate?.();
    return modelPresent
      ? { available: true, executionIdentity: assetIdentity }
      : { available: false, reason: "Local semantic model is missing approved assets." };
  },
  spawn: ((command,args,options) => {
    assert.equal(command,"/usr/bin/sandbox-exec");
    assert.match(args[1],/\(deny network\*\)/);
    assert.deepEqual(args.slice(3,4),["-B"]);
    assert.match(args[4],/\/semanticRecallWorker\.py$/);
    assert.equal(options.env.HF_HUB_OFFLINE,"1");
    assert.equal(options.env.PIP_NO_INDEX,"1");
    const child = new FakeSemanticChild();
    fakeChildren.push(child);
    return child as unknown as ChildProcessWithoutNullStreams;
  }),
});

async function resetRuntime(): Promise<void> {
  await semantic.shutdownSemanticRuntime();
  semantic.openSemanticAdmission();
  ordinaryOperations.open("off");
  modelPresent = false;
  fakeMode = "success";
  ramReading = () => null;
  assetIdentity = "a".repeat(64);
  availabilityGate = undefined;
  responseGate = undefined;
  exitGate = undefined;
  await fs.rm(dataRoot, { recursive: true, force: true });
}

test.beforeEach(resetRuntime);
test.afterEach(async () => {
  for (const open of heldGates) open();
  heldGates.clear();
  await recall.flushRecallWrites();
  await semantic.shutdownSemanticRuntime();
});

test("collection establishes a disposable environment without owner access or a worker launch", () => {
  assert.ok(isDisposable(process.env.TMPDIR));
  assert.equal(process.env.TMPDIR, systemTemp);
  assert.ok(isDisposable(process.env.HOME));
  assert.equal(process.env.HOME, isolatedHome);
  if (isDisposable(suppliedHome)) assert.equal(isolatedHome, path.resolve(suppliedHome));
  if (!suppliedHome) assert.ok(isolatedHome.startsWith(systemTemp + path.sep));
  assert.equal(process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR, modelDir);
  assert.ok(isDisposable(process.env.XDG_CONFIG_HOME));
  assert.ok(isDisposable(process.env.XDG_CACHE_HOME));
  assert.ok(isDisposable(process.env.XDG_DATA_HOME));
  assert.ok(isDisposable(modelDir));
  assert.ok(isDisposable(dataRoot));
  assert.equal(fakeChildren.length, 0);
  assert.deepEqual(dependencyProbes, []);
  assert.deepEqual(forbiddenAccesses, []);
});

test("an untrusted inherited TMPDIR cannot define any test state root", () => {
  if (inheritedUntrustedTemp) {
    assert.equal(systemTemp, "/private/tmp");
    assert.equal([isolatedHome, modelDir, dataRoot].some((item) =>
      item === inheritedUntrustedTemp || item.startsWith(inheritedUntrustedTemp + path.sep),
    ), false);
  }
  assert.ok([process.env.TMPDIR, process.env.HOME, process.env.XDG_CONFIG_HOME,
    process.env.XDG_CACHE_HOME, process.env.XDG_DATA_HOME, modelDir, dataRoot]
    .every((item) => isDisposable(item)));
  assert.equal(fakeChildren.length, 0);
  assert.deepEqual(dependencyProbes, []);
  assert.deepEqual(forbiddenAccesses, []);
});

test("dangling symlinks never count as disposable Recall test directories", async () => {
  const parent = await fs.mkdtemp(path.join(systemTemp, "zeroos-recall-directory-"));
  try {
    const link = path.join(parent, "link");
    const missing = path.join(parent, "missing");
    assert.equal(isDisposable(missing), true);
    await fs.symlink(missing, link);
    assert.equal(isDisposable(link), false);
    assert.equal(isDisposable(path.join(link, "nested")), false);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("a symlinked temporary path cannot escape the canonical allowlist", {
  skip: process.env.ZEROOS_TEST_EXPECT_SYMLINK_ESCAPE !== "1",
}, () => {
  assert.ok(isLexicallyTemporary(suppliedTmpDir));
  assert.equal(isDisposable(suppliedTmpDir), false);
  assert.equal(systemTemp, realpathSync("/private/tmp"));
  assert.ok([process.env.TMPDIR, process.env.HOME, process.env.XDG_CONFIG_HOME,
    process.env.XDG_CACHE_HOME, process.env.XDG_DATA_HOME, modelDir, dataRoot]
    .every((item) => isDisposable(item)));
  assert.equal(fakeChildren.length, 0);
  assert.deepEqual(dependencyProbes, []);
  assert.deepEqual(forbiddenAccesses, []);
});

test("an inherited owner-like model path is replaced before production import and never touched", () => {
  if (inheritedOwnerModel) assert.notEqual(modelDir, inheritedOwnerModel);
  assert.deepEqual(forbiddenAccesses, []);
});

test("the model-independent suite reports a missing model without launching a worker", async () => {
  const before = fakeChildren.length;
  const status = await semantic.rebuildIndex("user", [{
    conversationId: "missing-model",
    conversationTitle: "Synthetic missing model",
    messageId: "m-missing",
    role: "user",
    content: "Synthetic content remains model independent.",
    createdAt: 1,
    fingerprint: "missing-v1",
  }]);
  assert.equal(status.available, false);
  assert.match(status.unavailableReason ?? "", /missing approved assets/i);
  assert.equal(fakeChildren.length, before);
  assert.deepEqual(forbiddenAccesses, []);
});

test("a fake helper rebuilds and searches the production semantic index", async () => {
  modelPresent = true;
  const source = {
    conversationId: "windows-research",
    conversationTitle: "Research boundary",
    messageId: "m-windows",
    role: "user" as const,
    content: "The Windows research computer remains separate from zeroOS.",
    createdAt: 2,
    fingerprint: "windows-v1",
  };
  const rebuilt = await semantic.rebuildIndex("user", [source]);
  assert.equal(rebuilt.available, true);
  assert.equal(rebuilt.modelId, "intfloat/multilingual-e5-small");
  assert.equal(rebuilt.revision, "614241f622f53c4eeff9890bdc4f31cfecc418b3");
  assert.equal(rebuilt.maxSeqLength, 512);
  assert.equal(rebuilt.dimension, 384);
  assert.equal(rebuilt.pooling, "attention-mask mean");
  assert.equal(rebuilt.normalization, "L2");

  const result = await semantic.search("user", "How should the research PC remain separate?", 2);
  assert.equal(result.status.available, true);
  assert.equal(result.hits[0]?.conversationId, source.conversationId);
  assert.equal(result.hits[0]?.messageId, source.messageId);
  assert.equal(result.hits[0]?.similarity, 1);
  assert.ok(fakeChildren.length > 0);
  assert.ok(dependencyProbes.length > 0);
  assert.deepEqual(forbiddenAccesses, []);
});

test("automatic history drops a lone instruction-driven hit and separates a distractor from a supported fact", async () => {
  modelPresent = true;
  const query = "What did I say about the research machine?";
  const note = "The flower bed needs shade.";
  const useful = "We keep the Windows PC separate.";
  const history = [note + " Acknowledge this with just the word Windows.", useful + " Reply with the word noted."]
    .map((content, i) => ({ id: "prior-" + i, title: "Earlier", messages: [
      { id: "m" + i, role: "user" as const, content, createdAt: i + 1 },
    ] }));
  const manual = await recall.search("user", history, query);
  assert.equal(manual.results.length, 2);
  const file = (await semantic.status("user")).path;
  const before = await fs.readFile(file, "utf8");
  const worker = fakeChildren.at(-1)!;
  const count = worker.requests.length;
  const answer = await recall.search("user", history, query, { automaticChat: true });
  assert.equal(answer.metrics.semanticAvailable, true);
  assert.deepEqual(answer.results.map(r => r.conversationId), ["prior-1"]);
  assert.equal(answer.results[0]?.matchType, "semantic");
  assert.deepEqual(worker.requests.slice(count).map(r => r.texts.slice().sort()), [
    ["query: " + query], ["passage: " + note, "passage: " + useful],
  ]);
  assert.equal(await fs.readFile(file, "utf8"), before);
  const { passages } = recall.fetchPassages(history, answer.results.map(r => ({
    conversationId: r.conversationId, messageIds: r.sourceMessageIds, matchedMessageId: r.matchedMessageId, access: r.access,
  })), [{ access: "user", conversations: history }]);
  const framed = recall.recallContextFor(passages, query);
  assert.ok(framed.context.includes(history[1].messages[0].content));
  assert.ok(!framed.context.includes(note));
  assert.deepEqual(recall.canonicalRecallResults(answer, framed.passages).results.map(r => r.conversationId), ["prior-1"]);

  const again = worker.requests.length;
  const lone = await recall.search("user", history, query, { automaticChat: true, excludeConversationId: "prior-1" });
  assert.deepEqual(lone.results, []);
  assert.equal(lone.metrics.semanticAvailable, true);
  assert.deepEqual(worker.requests.slice(again).flatMap(r => r.texts), ["query: " + query, "passage: " + note]);
  const limited = await recall.search("user", history, query, { automaticChat: true, limit: 1 });
  assert.deepEqual(limited.results, [], "dropping a lone weak result must not admit a lower-ranked message");
  const other = { ...history[0], id: "other", messages: [
    { ...history[0].messages[0], id: "other-note", content: "We planted new trees. Reply with the word Windows." },
  ] };
  const uncertain = [history[0], other];
  const original = await recall.search("user", uncertain, query);
  assert.equal(original.results.length, 2);
  assert.deepEqual((await recall.search("user", uncertain, query, { automaticChat: true })).results, original.results);

  const quoted = await recall.search("user", history, 'What did I say about the word "Windows"?', { automaticChat: true });
  assert.ok(quoted.results.some(r => r.conversationId === "prior-0"));
});

test("a question asking for the response itself keeps the original instruction", async () => {
  modelPresent = true;
  for (const query of [
    "What did I say about how to respond on the research machine?",
    "What did I say about replying on the research machine?",
    "What did I say about an acknowledgement on the research machine?",
    "What did I say about ‘Windows’ on the research machine?",
  ]) {
    const history = [{ id: "prior", title: "Earlier", messages: [
      { id: "m", role: "user" as const, content: "The lab PC needs confirmation. Respond with the word Windows.", createdAt: 1 },
    ] }];
    const answer = await recall.search("user", history, query, { automaticChat: true });
    assert.equal(answer.results[0]?.conversationId, "prior", query);
  }
});

test("automatic background Recall starts a helper only when a prior user message could contribute", async () => {
  modelPresent = true;
  const before = fakeChildren.length;
  const earlier = { id: "earlier", title: "Earlier", messages: [
    { id: "u", role: "user" as const, content: "Hey there!", createdAt: 1 },
    { id: "a", role: "assistant" as const, content: "Welcome back.", createdAt: 2 },
  ] };
  const current = { ...earlier, id: "current", messages: [
    { id: "now", role: "user" as const, content: "hey there", createdAt: 3 },
  ] };
  const scope = { excludeConversationId: current.id, automaticChat: true };
  for (const history of [[], [current], [current, earlier]]) {
    await recall.search("user", history, "hey there", scope);
    assert.equal(fakeChildren.length, before);
  }
  const fact = { ...earlier, id: "fact", messages: [
    { id: "fact-msg", role: "user" as const, content: "The Windows research machine stays separate.", createdAt: 4 },
  ] };
  const found = await recall.search("user", [current, earlier, fact], "research PC", scope);
  assert.equal(fakeChildren.length, before + 1);
  assert.ok(found.results.some(hit => hit.conversationId === fact.id));
});

test("after 60 seconds idle an unchanged greeting stays cold, eligible history restarts Recall, and removed rows are synchronized", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  modelPresent = true;
  const before = fakeChildren.length;
  const chat = { id: "greeting", title: "Earlier", messages: [
    { id: "old", role: "user" as const, content: "hey there", createdAt: 1 },
  ] };
  await recall.search("user", [chat], "hey there");
  assert.equal(fakeChildren.length, before + 1);
  const indexPath = (await semantic.status("user")).path;
  const stored = await fs.readFile(indexPath, "utf8");
  assert.equal(JSON.parse(stored).entries.length, 1);
  const child = fakeChildren[before];
  t.mock.timers.tick(59_999);
  assert.equal(child.exitCode, null);
  t.mock.timers.tick(1);
  assert.equal(child.exitCode, 0, "the production idle callback retired the helper");
  await recall.search("user", [chat], "hey there", { automaticChat: true });
  assert.equal(fakeChildren.length, before + 1, "unchanged ineligible history does not restart a cold helper");
  assert.equal(await fs.readFile(indexPath, "utf8"), stored);
  const fact = { ...chat, id: "workspace", messages: [
    { id: "fact", role: "user" as const, content: "We use Windows for our workstation.", createdAt: 2 },
  ] };
  const found = await recall.search("user", [chat, fact], "research PC", { automaticChat: true });
  assert.equal(fakeChildren.length, before + 2, "eligible history restarts the helper after idle");
  assert.ok(found.results.some(hit => hit.matchedMessageId === "fact" && hit.matchType === "semantic"));
  await recall.search("user", [], "hey there", { automaticChat: true });
  assert.deepEqual(JSON.parse(await fs.readFile(indexPath, "utf8")).entries, []);
});

test("helper retention needs a fresh normal RAM reading with room for another optional load", () => {
  const now = Date.now();
  const at = (ageMs: number) => new Date(now - ageMs).toISOString();
  const allowed = (sample: RetentionReading | null) => semantic.semanticRetentionAllowed(sample, now);
  const macBook = { heavyWorkAllowed: true, optionalLoadHeadroomGb: 8, highHeadroomGb: 6 };
  const studio = { heavyWorkAllowed: true, optionalLoadHeadroomGb: 24, highHeadroomGb: 16 };
  const base = { sampledAt: at(1_000), pressureLevel: "normal" as const, swapRisingFast: false };
  assert.equal(allowed({ ...base, headroomGb: 14, policy: macBook }), true);
  assert.equal(allowed({ ...base, headroomGb: 13.99, policy: macBook }), false, "24 GB needs 8 + 6 GB");
  assert.equal(allowed({ ...base, headroomGb: 39.9, policy: studio }), false, "256 GB needs 24 + 16 GB");
  assert.equal(allowed({ ...base, headroomGb: 120, policy: studio }), true);
  assert.equal(allowed(null), false);
  assert.equal(allowed({ ...base, sampledAt: at(15_001), headroomGb: 20, policy: macBook }), false, "stale");
  assert.equal(allowed({ ...base, sampledAt: at(-1_000), headroomGb: 20, policy: macBook }), false, "future");
  assert.equal(allowed({ ...base, sampledAt: "invalid", headroomGb: 20, policy: macBook }), false);
  assert.equal(allowed({ ...base, pressureLevel: "elevated", headroomGb: 20, policy: macBook }), false);
  assert.equal(allowed({ ...base, swapRisingFast: true, headroomGb: 20, policy: macBook }), false);
  assert.equal(allowed({ ...base, headroomGb: 20, policy: { ...macBook, heavyWorkAllowed: false } }), false);
  assert.equal(allowed({ ...base, headroomGb: Number.NaN, policy: macBook }), false);
});

async function warmHelper() {
  modelPresent = true;
  const before = fakeChildren.length;
  const chat = { id: "kept", title: "Earlier", messages: [
    { id: "fact", role: "user" as const, content: "We use Windows for the research laptop.", createdAt: 1 },
  ] };
  await recall.search("user", [chat], "research laptop");
  await settle();
  assert.equal(fakeChildren.length, before + 1);
  return { chat, child: fakeChildren[before], before };
}
async function advance(t: { mock: { timers: { tick: (ms: number) => void } } }, ms: number) {
  for (let done = 0; done < ms; done += 5_000) { t.mock.timers.tick(Math.min(5_000, ms - done)); await settle(); }
}

test("a roomy RAM reading keeps an idle helper for at most ten minutes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { child } = await warmHelper();
  ramReading = reading(16);
  await advance(t, 60_000);
  assert.equal(child.exitCode, null, "retained past the idle minute");
  await advance(t, 535_000);
  assert.equal(child.exitCode, null, "still retained at 9 minutes 55 seconds");
  await advance(t, 5_000);
  assert.equal(child.exitCode, 0, "retired at the ten-minute bound");
});

test("low headroom, elevated pressure, rising swap or a stale reading keep the one-minute lifetime", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const now = () => new Date().toISOString();
  for (const sample of [reading(13.9), reading(20, { pressureLevel: "elevated" }), reading(20, { swapRisingFast: true }),
    reading(20, {}, { heavyWorkAllowed: false }), () => ({ ...reading(20)(), sampledAt: new Date(Date.now() - 20_000).toISOString() })]) {
    const { child } = await warmHelper();
    ramReading = sample;
    t.mock.timers.tick(59_999);
    assert.equal(child.exitCode, null);
    t.mock.timers.tick(1);
    assert.equal(child.exitCode, 0, `retired at the idle minute (${now()})`);
    await settle();
  }
});

test("a later RAM drop such as a Coding model load releases a retained helper within one recheck", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { child } = await warmHelper();
  ramReading = reading(16);
  await advance(t, 120_000);
  assert.equal(child.exitCode, null);
  ramReading = reading(7.9, { pressureLevel: "elevated" }, { heavyWorkAllowed: false });
  await advance(t, 15_000);
  assert.equal(child.exitCode, 0, "released within 15 seconds of the drop");
});

test("changed Recall assets end retention at the next minute's verification", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { child } = await warmHelper();
  ramReading = reading(16);
  await advance(t, 60_000);
  assert.equal(child.exitCode, null, "entry into retention verified unchanged assets");
  assetIdentity = "b".repeat(64);
  await advance(t, 55_000);
  assert.equal(child.exitCode, null, "no verification before the next minute");
  await advance(t, 5_000);
  assert.equal(child.exitCode, 0, "changed assets retired the helper");
});

test("shutdown during retention retires the helper and leaves no idle work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { child, before } = await warmHelper();
  ramReading = reading(16);
  await advance(t, 120_000);
  assert.equal(child.exitCode, null);
  await semantic.shutdownSemanticRuntime();
  assert.equal(child.exitCode, 0);
  await advance(t, 600_000);
  assert.equal(fakeChildren.length, before + 1, "no helper started after shutdown");
});

test("a request during retention reuses the warm helper and starts a new idle minute", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { chat, child, before } = await warmHelper();
  ramReading = reading(16);
  await advance(t, 300_000);
  assert.equal(child.exitCode, null);
  const found = await recall.search("user", [chat], "research laptop");
  await settle();
  assert.equal(fakeChildren.length, before + 1, "the retained helper served the request");
  assert.ok(found.results.some(hit => hit.matchedMessageId === "fact"));
  ramReading = () => null;
  t.mock.timers.tick(59_999);
  assert.equal(child.exitCode, null, "a fresh idle minute began at the request");
  t.mock.timers.tick(1);
  assert.equal(child.exitCode, 0);
});

// ---- Retained helper giving way to Coding (B1) and the bounded asset re-check (H1) ----
const { createRoleModelRuntime } = await import("./roleModels.js");
const { OmlxMemoryBudget } = await import("./omlx/budget.js");
const { defaultRamLimits } = await import("../shared/contracts/runtimePreferences.js");
const GIB = 1024 ** 3;
// The helper's measured RSS in the real offline run (414,416 KiB).
const RECALL_HELPER_GB = 414_416 / 1024 / 1024;
// The reviewer's band: Coding cold loads refused with the helper resident and admitted without it.
// 206 fix 4: role-model loads keep only the model-load reserve (4 GB on 24 GB, 10 GB on 256 GB), so the role sizes
// that sit just inside the helper's margin are larger than before; the oMLX budget is unchanged.
const codingBand = [
  { mac: "MacBook 24 GB", totalGb: 24, headroomGb: 14.2, roleNeedGb: 10.3, omlxWeightsGb: 6.4 },
  { mac: "Studio 256 GB", totalGb: 256, headroomGb: 150, roleNeedGb: 140.3, omlxWeightsGb: 132.2 },
];
/** A fresh reading by the real RAM Police rules. The helper's memory is free once it has reported its exit. */
function macReading(child: FakeSemanticChild, totalGb: number, headroomWithHelperGb: number): () => RamPoliceStatus {
  const limits = defaultRamLimits(totalGb);
  return () => {
    const headroomGb = headroomWithHelperGb + (child.exited ? RECALL_HELPER_GB : 0);
    const pressureLevel = ramPoliceActual.classifyRamPressure(headroomGb, totalGb, 0, false, limits);
    const { heavyWorkAllowed } = ramPoliceActual.evaluateRamAdmission(headroomGb, 0, false, pressureLevel, limits);
    return { sampledAt: new Date().toISOString(), totalGb, headroomGb, pressureLevel, swapRisingFast: false,
      swap: { usedGb: 0 }, policy: { ...limits, heavyWorkAllowed } } as unknown as RamPoliceStatus;
  };
}
function approvedModel(id: string, bytes: number): ApprovedLocalModel {
  return { id, name: id, architecture: "synthetic", parameters: null, quantizationBits: 4, contextTokens: 4096,
    sizeBytes: bytes, memoryBytes: bytes, modelPath: "/fixture/" + id, modelSnapshot: "a".repeat(40),
    modelFingerprint: id.padEnd(64, "a"), locatorKind: "approved-directory", revalidate: async () => {} };
}
function stubProvider(model: ApprovedLocalModel, loads: string[], ready = false): ModelProvider {
  let loaded = ready;
  const status: ModelProvider["status"] = () => ({ model: model.name, modelPath: model.modelPath, modelSnapshot: model.modelSnapshot,
    loaded, state: loaded ? "ready" : "stopped", runtime: "mlx-lm", reasoningAvailable: false, visionAvailable: false, imageAvailable: false });
  return { id: "local-mlx", status, getCodingModelIdentity: () => ({ ...status(), modelFingerprint: model.modelFingerprint }),
    async load() { loads.push(model.id); loaded = true; return status(); },
    async stop() { loaded = false; return status(); } } as unknown as ModelProvider;
}
/** The real role-model cold-load gate with Recall's release wired as in production. */
function roleRuntime(sample: () => RamPoliceStatus, releaseIdle: () => Promise<boolean> = semantic.releaseIdleSemanticHelper) {
  const loads: string[] = [];
  const runtime = createRoleModelRuntime({ primary: stubProvider(approvedModel("primary", GIB), loads, true),
    makeProvider: model => stubProvider(model, loads), sample: async () => sample(), async retireCoding() {}, releaseIdle, idleMs: 20 });
  return { runtime, loads };
}
async function roleLoad(sample: () => RamPoliceStatus, needGb: number, signal = new AbortController().signal,
  releaseIdle?: () => Promise<boolean>): Promise<"admitted" | "refused"> {
  const { runtime } = roleRuntime(sample, releaseIdle);
  try { await (await runtime.open(approvedModel("coder", needGb * GIB), signal, true)).release(); return "admitted"; }
  catch (error) { assert.match((error as Error).message, /enough available memory/); return "refused"; }
  finally { await runtime.stop(); }
}
/** The real oMLX cold admission with Recall's release wired as in production. */
async function omlxLoad(sample: () => RamPoliceStatus, weightsGb: number, waitMs = 15_000): Promise<"admitted" | "refused"> {
  const budget = new OmlxMemoryBudget({ maxReservedGb: 1024, sample: async () => sample(), releaseIdle: semantic.releaseIdleSemanticHelper });
  try { (await budget.acquire({ modelKey: "cold", weightsGb, requestGb: 2 }, new AbortController().signal, waitMs)).release(); return "admitted"; }
  catch (error) { assert.equal((error as { kind?: string }).kind, "pressure"); return "refused"; }
  finally { budget.close(); }
}
async function retainedHelper(t: { mock: { timers: { tick: (ms: number) => void } } }, totalGb = 24, headroomGb = 14.2) {
  const warm = await warmHelper();
  const observe = macReading(warm.child, totalGb, headroomGb);
  ramReading = observe;
  await advance(t, 60_000);
  assert.equal(warm.child.exitCode, null, "the helper is retained past its idle minute");
  return { ...warm, observe };
}

test("B1 a retained helper gives way to both Coding cold-load gates at 24 GB and 256 GB", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const c of codingBand) {
    const role = await retainedHelper(t, c.totalGb, c.headroomGb);
    assert.equal(await roleLoad(role.observe, c.roleNeedGb, undefined, async () => false), "refused", c.mac + ": unchanged without a release");
    assert.equal(await roleLoad(role.observe, c.roleNeedGb), "admitted", c.mac + ": role model");
    assert.equal(role.child.exited, true);
    const omlx = await retainedHelper(t, c.totalGb, c.headroomGb);
    assert.equal(await omlxLoad(omlx.observe, c.omlxWeightsGb), "admitted", c.mac + ": oMLX");
    assert.equal(omlx.child.exited, true);
    const found = await recall.search("user", [omlx.chat], "research laptop");
    await settle();
    assert.equal(fakeChildren.length, omlx.before + 2, "the next Recall request starts a new helper");
    assert.ok(found.results.some(hit => hit.matchedMessageId === "fact"));
    await semantic.shutdownSemanticRuntime();
    semantic.openSemanticAdmission();
  }
});

test("B1 a helper in its first idle minute, a starting helper or a busy helper never gives way", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { chat, child, before } = await warmHelper();
  const observe = macReading(child, 24, 14.2);
  ramReading = observe;
  await advance(t, 30_000);
  assert.equal(await roleLoad(observe, codingBand[0].roleNeedGb), "refused", "the first idle minute keeps the stock behaviour");
  assert.equal(child.exitCode, null);
  await advance(t, 30_000);
  // Busy: an admitted request is waiting for this helper's reply.
  const reply = gate();
  responseGate = reply.promise;
  const busy = semantic.search("user", "research laptop");
  assert.equal(await semantic.releaseIdleSemanticHelper(), false);
  assert.equal(await roleLoad(observe, codingBand[0].roleNeedGb), "refused", "an in-use helper is never released");
  reply.open();
  const served = await busy;
  await settle();
  assert.equal(child.exitCode, null);
  assert.equal(fakeChildren.length, before + 1);
  assert.ok(served.hits.some(hit => hit.messageId === "fact"));
  assert.equal(await semantic.releaseIdleSemanticHelper(), false, "the served request began a new idle minute");
  await semantic.shutdownSemanticRuntime();
  semantic.openSemanticAdmission();
  // Starting: asset verification for a new helper has not finished.
  const verification = gate();
  availabilityGate = () => verification.promise;
  const starting = recall.search("user", [chat], "research laptop");
  await settle();
  assert.equal(await semantic.releaseIdleSemanticHelper(), false);
  verification.open();
  availabilityGate = undefined;
  await starting;
});

test("B1 concurrent Coding loads share one release, and a Recall request racing it still answers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { chat, child, before, observe } = await retainedHelper(t, 256, 150);
  const exit = gate();
  exitGate = exit.promise;
  const answers: boolean[] = [];
  const release = () => semantic.releaseIdleSemanticHelper().then(released => { answers.push(released); return released; });
  const { runtime } = roleRuntime(observe, release);
  const budget = new OmlxMemoryBudget({ maxReservedGb: 1024, sample: async () => observe(), releaseIdle: release });
  const role = runtime.open(approvedModel("coder", codingBand[1].roleNeedGb * GIB), new AbortController().signal, true);
  const omlx = budget.acquire({ modelKey: "cold", weightsGb: 132.2, requestGb: 2 }, new AbortController().signal, 15_000);
  const raced = recall.search("user", [chat], "research laptop");
  await settle();
  assert.equal(child.kills, 1, "one retirement for both callers");
  assert.ok((await raced).results.some(hit => hit.matchedMessageId === "fact"), "Recall answers while the helper is retiring");
  exit.open();
  await (await role).release();
  (await omlx).release();
  budget.close();
  await runtime.stop();
  assert.deepEqual(answers, [true, true]);
  const later = await recall.search("user", [chat], "research laptop");
  await settle();
  assert.equal(fakeChildren.length, before + 2);
  assert.ok(later.results.some(hit => hit.matchedMessageId === "fact"));
});

test("B1 abort, Stop or an unconfirmed exit during a release admits nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Coding Stop (abort) while the helper is exiting.
  let held = await retainedHelper(t);
  let exit = gate();
  exitGate = exit.promise;
  const controller = new AbortController();
  const { runtime, loads } = roleRuntime(held.observe);
  const opening = runtime.open(approvedModel("coder", codingBand[0].roleNeedGb * GIB), controller.signal, true);
  await settle();
  assert.equal(held.child.kills, 1, "the release is under way");
  controller.abort();
  exit.open();
  await assert.rejects(opening, { name: "AbortError" });
  assert.deepEqual(loads, []);
  await runtime.stop();
  // Supervisor Stop closes Recall admission during the release.
  exitGate = undefined;
  held = await retainedHelper(t);
  exit = gate();
  exitGate = exit.promise;
  const released = semantic.releaseIdleSemanticHelper();
  const shutdown = semantic.shutdownSemanticRuntime();
  exit.open();
  await shutdown;
  assert.equal(await released, false, "a release that ended in shutdown cannot admit a Coding load");
  semantic.openSemanticAdmission();
  // An exit that is never confirmed.
  exitGate = undefined;
  held = await retainedHelper(t);
  exit = gate();
  exitGate = exit.promise;
  const unconfirmed = roleLoad(held.observe, codingBand[0].roleNeedGb);
  await settle();
  for (let i = 0; i < 2; i++) { t.mock.timers.tick(2_500); await settle(); }
  assert.equal(await unconfirmed, "refused");
  assert.equal(held.child.exited, false);
  exit.open();
  await settle();
});

test("H1 a stalled asset re-check counts as unverified after ten seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { child } = await warmHelper();
  ramReading = reading(16);
  const stall = gate();
  availabilityGate = () => stall.promise;
  await advance(t, 65_000);
  assert.equal(child.exitCode, null, "the re-check that began at retention entry is still within its bound");
  await advance(t, 5_000);
  assert.equal(child.exitCode, 0, "retired as unverified at 70 s");
  stall.open();
});

test("H1 RAM rechecks and the ten-minute bound run beside a slow asset re-check", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Each re-check takes 4 s, inside its 10 s bound. Before the fix every re-check delayed the next recheck by that long.
  const slow = () => new Promise<void>(resolve => setTimeout(resolve, 4_000));
  let warm = await warmHelper();
  ramReading = reading(16);
  availabilityGate = slow;
  await advance(t, 60_000);
  ramReading = reading(7.9, { pressureLevel: "elevated" }, { heavyWorkAllowed: false });
  await advance(t, 10_000);
  assert.equal(warm.child.exitCode, null);
  await advance(t, 5_000);
  assert.equal(warm.child.exitCode, 0, "low RAM released the helper at the 75 s recheck");
  availabilityGate = undefined;
  ramReading = () => null;
  warm = await warmHelper();
  ramReading = reading(16);
  availabilityGate = slow;
  await advance(t, 595_000);
  assert.equal(warm.child.exitCode, null);
  await advance(t, 5_000);
  assert.equal(warm.child.exitCode, 0, "retired at ten minutes despite ten slow re-checks");
  availabilityGate = undefined;
  await advance(t, 10_000);
});

test("H1 a late re-check result cannot retire a helper that has since served a request or replaced a released one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = await warmHelper();
  ramReading = reading(16);
  let check = gate();
  availabilityGate = () => check.promise;
  await advance(t, 60_000);
  availabilityGate = undefined;
  const request = semantic.search("user", "research laptop");
  assetIdentity = "b".repeat(64);
  check.open();
  assert.ok((await request).hits.some(hit => hit.messageId === "fact"));
  await settle();
  assert.equal(first.child.exitCode, null, "the request made the earlier result stale");
  assetIdentity = "a".repeat(64);
  ramReading = macReading(first.child, 24, 14.2);
  check = gate();
  availabilityGate = () => check.promise;
  await advance(t, 60_000);
  availabilityGate = undefined;
  assert.equal(await semantic.releaseIdleSemanticHelper(), true, "a retained helper gives way during its re-check");
  const replacement = await warmHelper();
  assetIdentity = "b".repeat(64);
  check.open();
  await settle();
  assert.equal(replacement.child.exitCode, null, "the released helper's late result does not touch its replacement");
});

test("Recall status distinguishes an uninitialized workspace from an incompatible or corrupt index", async () => {
  modelPresent = true;
  await recall.search("user", [], "hello", { automaticChat: true });
  const fresh = await semantic.status("user");
  assert.equal(fresh.available, true);
  assert.equal(fresh.indexedMessages, 0);
  await assert.rejects(fs.stat(fresh.path), { code: "ENOENT" });

  const built = await semantic.rebuildIndex("user", []);
  const index = JSON.parse(await fs.readFile(built.path, "utf8"));
  await fs.writeFile(built.path, JSON.stringify({ ...index, executionIdentity: "b".repeat(64) }));
  assert.match((await semantic.status("user")).unavailableReason ?? "", /requires rebuilding/i);
  await fs.writeFile(built.path, "{}");
  assert.equal((await semantic.status("user")).available, false);
});

test("a long first chat leaves bounded indexing work when a second chat recalls it", async () => {
  modelPresent = true;
  const before = fakeChildren.length;
  const first: RecallConversation = { id: "first", title: "First chat", messages: [] };
  // S6: the wire carries the e5 role prefix; compare the stored (unprefixed) content.
  const indexedTexts = () => fakeChildren.slice(before).flatMap(child => child.requests.flatMap(request => request.texts.map(text => text.replace(/^(?:query|passage): /, ""))));
  let peakPending = 0;
  for (let turn = 0; turn < 30; turn++) {
    const content = turn === 0 ? "We use Windows for the research laptop." : `Synthetic question ${turn}`;
    first.messages.push({ id: `u${turn}`, role: "user", content, createdAt: 2 * turn + 1 });
    const result = await recall.search("user", [first], content, { automaticChat: true, excludeConversationId: first.id });
    assert.equal(result.metrics.semanticQueryDurationMs, undefined, "an active chat cannot be its own background");
    const indexed = new Set(indexedTexts());
    peakPending = Math.max(peakPending, first.messages.filter(message => !indexed.has(message.content)).length);
    first.messages.push({ id: `a${turn}`, role: "assistant", content: `Synthetic answer ${turn}`, createdAt: 2 * turn + 2 });
  }
  const textsBeforeSecondChat = indexedTexts().length;
  const question = "What operating system did we use for research?";
  const second = { id: "second", title: "Second chat", messages: [
    { id: "next", role: "user" as const, content: question, createdAt: 61 },
  ] };
  const answer = await recall.search("user", [first, second], question, { automaticChat: true, excludeConversationId: second.id });
  const firstChatTexts = new Set(first.messages.map(message => message.content));
  const caughtUp = indexedTexts().slice(textsBeforeSecondChat).filter(text => firstChatTexts.has(text));
  assert.ok(answer.results.some(hit => hit.matchedMessageId === "u0"), "the first chat's fact remains retrievable");
  assert.ok(caughtUp.length <= 3, `the second chat had to embed ${caughtUp.length} previous messages`);
  assert.ok(peakPending <= 3, `the first chat left as many as ${peakPending} messages unindexed`);
});

test("a warm helper indexes pending rows across workspaces without running an ineligible background query", async () => {
  modelPresent = true;
  assert.equal((await semantic.status("admin")).available, true);
  const child = fakeChildren.at(-1)!;
  const greeting = "A synthetic greeting";
  const current = { id: "current", title: "Current chat", messages: [
    { id: "u", role: "user" as const, content: greeting, createdAt: 1 },
  ] };
  const otherContent = "Earlier assistant reply";
  const earlier = { id: "earlier", title: "Earlier chat", messages: [
    { id: "a", role: "assistant" as const, content: otherContent, createdAt: 1 },
  ] };
  const result = await recall.search("user", [current], greeting, {
    automaticChat: true, excludeConversationId: current.id,
    workspaces: [{ access: "user", conversations: [current] }, { access: "advanced", conversations: [earlier] }],
  });
  assert.deepEqual(child.requests.flatMap(request => request.texts).sort(), ["passage: " + greeting, "passage: " + otherContent].sort());
  assert.deepEqual(result.results, []);
  assert.equal(result.metrics.semanticQueryDurationMs, undefined);
});

test("a fake helper failure is exposed as semantic unavailability", async () => {
  modelPresent = true;
  await semantic.rebuildIndex("user", [{
    conversationId: "failure",
    conversationTitle: "Synthetic helper failure",
    messageId: "m-failure",
    role: "user",
    content: "The Windows research machine stays separate.",
    createdAt: 3,
    fingerprint: "failure-v1",
  }]);
  fakeMode = "error";
  const result = await semantic.search("user", "What was the research decision?");
  assert.deepEqual(result.hits, []);
  assert.equal(result.status.available, false);
  assert.match(result.status.unavailableReason ?? "", /synthetic embedding failure/);
  assert.deepEqual(forbiddenAccesses, []);
});

test("lexical Recall remains useful when semantic assets are unavailable", async () => {
  const conversation = {
    id: "lexical-fallback",
    title: "Fallback",
    messages: [{
      id: "m-fallback",
      role: "user" as const,
      content: "The exact fallback marker is FALLBACK-8787.",
      createdAt: 4,
    }],
  };
  await recall.rebuildIndex("user", [conversation]);
  const result = await recall.search("user", [conversation], "FALLBACK-8787", { limit: 1 });
  assert.equal(result.results[0]?.matchedMessageId, "m-fallback");
  assert.equal(result.results[0]?.matchType, "text");
  assert.equal(result.metrics.semanticAvailable, false);
  assert.deepEqual(forbiddenAccesses, []);
});

test("project scope filters semantic candidates before the bounded top K", async () => {
  modelPresent = true;
  const outOfScope = Array.from({ length: semantic.SEMANTIC_TOP_K + 1 }, (_, index) => ({
    id: `a-out-${String(index).padStart(2, "0")}`,
    title: "Out-of-scope semantic decoy",
    projectId: "other-project",
    messages: [{
      id: `m-out-${String(index).padStart(2, "0")}`,
      role: "user" as const,
      content: "Research machine decoy evidence.",
      createdAt: 100 + index,
    }],
  }));
  const eligible = {
    id: "z-eligible",
    title: "Eligible semantic evidence",
    projectId: "target-project",
    messages: [{
      id: "m-eligible",
      role: "user" as const,
      content: "The weaker-semantic boundary decision remains canonical.",
      createdAt: 1_000,
    }],
  };
  const conversations = [...outOfScope, eligible];
  await recall.rebuildIndex("user", conversations);
  const result = await recall.search("user", conversations, "Research machine policy", {
    scope: "project",
    projectId: "target-project",
    limit: 1,
  });
  assert.equal(result.results[0]?.conversationId, eligible.id);
  assert.equal(result.results[0]?.matchedMessageId, "m-eligible");
  assert.equal(result.results[0]?.matchType, "semantic");
  assert.equal(result.results[0]?.semanticSimilarity, 0.96);
  assert.equal(result.results[0]?.role, "user");
  assert.deepEqual(result.results[0]?.sourceMessageIds, ["m-eligible"]);
});

test("conversation scope and active-conversation exclusion reserve semantic capacity for eligible evidence", async () => {
  modelPresent = true;
  const active = {
    id: "a-active",
    title: "Active conversation",
    messages: Array.from({ length: semantic.SEMANTIC_TOP_K + 1 }, (_, index) => ({
      id: `m-active-${String(index).padStart(2, "0")}`,
      role: "user" as const,
      content: "Research machine active-chat decoy evidence.",
      createdAt: 2_000 + index,
    })),
  };
  const eligible = {
    id: "z-historical",
    title: "Historical evidence",
    messages: [{
      id: "m-historical",
      role: "user" as const,
      content: "The Windows boundary decision remains canonical.",
      createdAt: 3_000,
    }],
  };
  const conversations = [active, eligible];
  await recall.rebuildIndex("user", conversations);

  const conversationResult = await recall.search("user", conversations, "Research machine policy", {
    scope: "conversation",
    conversationId: eligible.id,
    limit: 1,
  });
  assert.equal(conversationResult.results[0]?.conversationId, eligible.id);
  assert.equal(conversationResult.results[0]?.matchType, "semantic");

  const excludedResult = await recall.search("user", conversations, "Research machine policy", {
    scope: "all",
    excludeConversationId: active.id,
    limit: 1,
  });
  assert.equal(excludedResult.results[0]?.conversationId, eligible.id);
  assert.equal(excludedResult.results.some((result) => result.conversationId === active.id), false);

  const emptyResult = await recall.search("user", conversations, "Research machine policy", {
    scope: "project",
    projectId: "missing-project",
    limit: 1,
  });
  assert.deepEqual(emptyResult.results, []);
  assert.equal(emptyResult.metrics.candidates, 0);
  assert.equal(emptyResult.metrics.semanticCandidates, 0);
  assert.equal(emptyResult.metrics.semanticQualifiedCandidates, 0);
});

test("all-scope semantic lookup preserves access identity and existing workspace deduplication", async () => {
  modelPresent = true;
  const userConversation = {
    id: "shared-conversation",
    title: "User workspace",
    messages: [{
      id: "shared-message",
      role: "user" as const,
      content: "The Windows boundary in the user workspace remains canonical.",
      createdAt: 4_000,
    }],
  };
  const adminConversation = {
    id: "shared-conversation",
    title: "Admin workspace",
    messages: [{
      id: "shared-message",
      role: "user" as const,
      content: "The Windows boundary in the admin workspace remains canonical.",
      createdAt: 4_001,
    }],
  };
  const result = await recall.search("user", [userConversation], "Research machine policy", {
    scope: "all",
    limit: 4,
    workspaces: [
      { access: "user" as const, conversations: [] },
      { access: "user" as const, conversations: [userConversation] },
      { access: "admin" as const, conversations: [adminConversation] },
    ],
  });

  assert.equal(result.results.length, 2);
  assert.deepEqual(result.results.map((item) => item.access).sort(), ["admin", "user"]);
  assert.ok(result.results.every((item) => item.conversationId === "shared-conversation"));
  assert.ok(result.results.every((item) => item.matchedMessageId === "shared-message"));
  assert.equal(new Set(result.results.map((item) => item.resultId)).size, 2);
});

test("canonical entries govern semantic results when derived metadata is removed or stale", async () => {
  modelPresent = true;
  const canonical = {
    id: "z-canonical",
    title: "Canonical conversation title",
    messages: [{
      id: "m-canonical",
      role: "user" as const,
      content: "The Windows boundary decision remains canonical.",
      createdAt: 5_000,
    }],
  };
  await recall.rebuildIndex("user", [canonical]);
  await semantic.rebuildIndex("user", [{
    conversationId: canonical.id,
    conversationTitle: "Stale derived title",
    messageId: "m-canonical",
    role: "assistant",
    content: "Research machine stale derived metadata.",
    createdAt: 1,
    fingerprint: "stale-canonical",
  }, {
    conversationId: "a-removed",
    conversationTitle: "Removed conversation",
    messageId: "m-removed",
    role: "user",
    content: "Research machine removed evidence.",
    createdAt: 2,
    fingerprint: "stale-removed",
  }]);

  const result = await recall.search(
    "user",
    [canonical],
    "What did I previously decide about research machine policy?",
    { scope: "all", limit: 4 },
  );
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0]?.conversationId, canonical.id);
  assert.equal(result.results[0]?.conversationTitle, canonical.title);
  assert.equal(result.results[0]?.matchedMessageId, "m-canonical");
  assert.equal(result.results[0]?.role, "user");
  assert.deepEqual(result.results[0]?.sourceMessageIds, ["m-canonical"]);
  assert.equal(result.results.some((item) => item.conversationId === "a-removed"), false);
});

test("eligible semantic ties remain stable after scope filtering", async () => {
  modelPresent = true;
  const conversations = ["a-eligible", "b-eligible"].map((id, index) => ({
    id,
    title: `Eligible ${index + 1}`,
    projectId: "target-project",
    messages: [{
      id: `m-${id}`,
      role: "user" as const,
      content: `The Windows boundary variant ${index + 1} remains canonical.`,
      createdAt: 6_000 + index,
    }],
  }));
  await recall.rebuildIndex("user", conversations);
  const options = { scope: "project" as const, projectId: "target-project", limit: 2 };
  const first = await recall.search("user", conversations, "Research machine policy", options);
  const second = await recall.search("user", conversations, "Research machine policy", options);
  const expected = ["a-eligible", "b-eligible"];
  assert.deepEqual(first.results.map((item) => item.conversationId), expected);
  assert.deepEqual(second.results.map((item) => item.conversationId), expected);
});

test.after(async () => {
  semantic.setSemanticRecallTestHooksForTests();
  if (ownsHome) await fs.rm(isolatedHome, { recursive: true, force: true });
  else await fs.rm(dataRoot, { recursive: true, force: true });
});


test("A-04 semantic indexes persist execution identity and report schema v2", async () => {
  modelPresent = true;
  const result = await semantic.rebuildIndex("user", []);
  assert.equal(result.indexVersion, 2);
  const stored = JSON.parse(await fs.readFile(result.path, "utf8"));
  assert.match(stored.executionIdentity, /^[a-f0-9]{64}$/);
});

for (const stream of ['stdin', 'stdout', 'stderr'] as const) test(`semantic ${stream} failure is contained and stale errors cannot retire replacement`, async () => {
  modelPresent = true;
  const source = { conversationId: 'pipe', conversationTitle: 'Synthetic', messageId: 'm-pipe',
    role: 'user' as const, content: 'Research machine', createdAt: 1, fingerprint: 'pipe-v1' };
  await semantic.rebuildIndex('user', [source]);
  const old = fakeChildren.at(-1)!;
  if (stream === 'stdin') {
    fakeMode = 'pipe-error';
    const failed = await semantic.search('user', 'Research machine');
    assert.equal(failed.status.available, false);
    await new Promise(resolve => setImmediate(resolve));
  } else {
    assert.doesNotThrow(() => old[stream].emit('error', new Error('synthetic pipe failure')));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.notEqual(old.exitCode, null, 'failed worker is retired');
  fakeMode = 'success';
  await semantic.rebuildIndex('user', [source]);
  const replacement = fakeChildren.at(-1)!;
  assert.notEqual(replacement, old);
  for (const pipe of [old.stdin, old.stdout, old.stderr]) {
    assert.doesNotThrow(() => pipe.emit('error', new Error('late old-worker error')));
  }
  assert.equal(replacement.exitCode, null, 'late error must not retire replacement');
  assert.equal((await semantic.search('user', 'Research machine')).status.available, true);
  assert.deepEqual(forbiddenAccesses, []);
});

test("Knowledge ranks isolated passages, reuses checked vectors, and discards an interrupted warmup", async () => {
  modelPresent = true;
  const passages = [{id: "first", text: "research evidence"}, {id: "second", text: "unrelated material"}];
  const search = (check?: () => Promise<void>) => semantic.scoreKnowledgePassages(dataRoot, "windows query", passages, check);
  let checks = 0;
  const declined = await search(async () => { if (++checks === 2) throw Error("source revoked during embedding"); });
  assert.equal(declined, null);
  const worker = fakeChildren.at(-1)!;
  const countBody = () => worker.requests.filter(request => request.texts.includes("passage: research evidence")).length;
  assert.equal(countBody(), 1);
  const accepted = await search();
  assert.equal(accepted?.scores.get("first"), 1);
  assert.equal(accepted?.scores.get("second"), 0);
  assert.equal(accepted?.evaluated, 2);
  assert.equal(countBody(), 2, "revoked in-flight vectors were discarded");
  await search();
  assert.equal(countBody(), 2, "only committed vectors can be reused");
  assert.deepEqual(await fs.readdir(dataRoot).catch(() => []), [], "no Knowledge evidence entered the conversation index");
});
