import { createHash, randomUUID } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readConfig } from "./config.js";
import { qualificationDataRoot } from "./qualification.js";
import { MLX_OFFLINE_ENV, mlxNetworkIsolatedCommand } from "./mlxNetworkIsolation.js";
import { mappedReleaseFolder, resolveMlxInterpreter } from "./mlxRuntime.js";
import { SEMANTIC_INDEX_REBUILD_REASON } from "../shared/contracts/recall.js";
import type { RamPoliceStatus } from "./ramPolice.js";

export const SEMANTIC_INDEX_VERSION = 2 as const;
export { SEMANTIC_MODEL_METADATA } from "./semanticExecution.js";
import { SEMANTIC_MODEL_DIRECTORY, SEMANTIC_MODEL_METADATA, isExecutionIdentity, verifyExecutionAssets, verifyReleaseModelAssets, type AssetIO } from "./semanticExecution.js";

// e5 relevance floor, recorded in server/fixtures/recall-e5/floor-result.json (gate 2026-12-07-205-recall-e5 section 9):
// lead 26 option E, rule change after two measured sets; fixed 0.811 accepted on a third, held-out set. Guarded by R8.
export const SEMANTIC_RELEVANCE_FLOOR = 0.811;
export const SEMANTIC_TOP_K = 50;
// One completed exchange and the current user message may wait for a cold helper.
const MAX_DEFERRED_MESSAGES = 3;
// An idle helper always retires after one minute unless a fresh RAM reading shows clear headroom.
// Retention is then bounded, rechecked and ended by memory pressure or changed model assets.
const IDLE_RETIRE_MS = 60_000;
const MAX_RETAINED_IDLE_MS = 10 * 60_000;
const RETENTION_RECHECK_MS = 15_000;
const RETENTION_ASSET_CHECK_MS = 60_000;
// A retained helper's asset re-check that has not finished by then counts as unverified.
const RETENTION_ASSET_VERIFY_MS = 10_000;
const RETENTION_SAMPLE_MAX_AGE_MS = 15_000;

export type SemanticRetentionSample = Pick<RamPoliceStatus, "sampledAt" | "headroomGb" | "pressureLevel" | "swapRisingFast"> & {
  policy: Pick<RamPoliceStatus["policy"], "heavyWorkAllowed" | "optionalLoadHeadroomGb" | "highHeadroomGb">;
};

/** A retained helper must leave room for one further optional load above the high-headroom floor. */
export function semanticRetentionAllowed(sample: SemanticRetentionSample | null | undefined, nowMs = Date.now()): boolean {
  if (!sample) return false;
  const sampledAt = Date.parse(sample.sampledAt);
  const ageMs = nowMs - sampledAt;
  if (!Number.isFinite(sampledAt) || ageMs < 0 || ageMs > RETENTION_SAMPLE_MAX_AGE_MS) return false;
  const { heavyWorkAllowed, optionalLoadHeadroomGb, highHeadroomGb } = sample.policy;
  return heavyWorkAllowed === true && sample.pressureLevel === "normal" && sample.swapRisingFast === false
    && Number.isFinite(sample.headroomGb) && Number.isFinite(optionalLoadHeadroomGb) && Number.isFinite(highHeadroomGb)
    && optionalLoadHeadroomGb >= 0 && highHeadroomGb >= 0
    && sample.headroomGb >= optionalLoadHeadroomGb + highHeadroomGb;
}

// RAM Police is loaded when a helper starts, so the idle decision reads its latest sample synchronously.
// Until it has loaded, or when it has no fresh sample, the helper keeps the one-minute lifetime.
let ramPolice: { status: () => SemanticRetentionSample | null } | undefined;
let ramPoliceLoad: Promise<void> | undefined;
function loadRetentionReader(): void {
  ramPoliceLoad ??= import("./ramPolice.js").then(module => { ramPolice = module; }, () => undefined);
}

function retentionAllowedNow(): boolean {
  try { return semanticRetentionAllowed(ramPolice?.status()); }
  catch { return false; }
}
const PYTHON_RUNTIME_RELATIVE = path.join("ZeroOS", "runtime", "mlx", "bin", "python");

type ModelAvailability = { available: true; executionIdentity: string } | { available: false; reason: string };
type SemanticWorkerSpawner = (
  command: string,
  args: string[],
  options: { stdio: ["pipe", "pipe", "pipe"]; env: NodeJS.ProcessEnv },
) => ChildProcessWithoutNullStreams;
type SemanticRecallTestHooks = {
  existsSync?: typeof existsSync;
  spawn?: SemanticWorkerSpawner;
  modelAvailability?: () => Promise<ModelAvailability>;
  /** Synthetic filesystem for the asset verifiers (the same AssetIO boundary semanticExecution.ts exposes). */
  assetIO?: AssetIO;
};
let testHooks: SemanticRecallTestHooks = {};

/** Dependency boundaries for isolated tests; production callers leave these empty. */
export function setSemanticRecallTestHooksForTests(hooks: SemanticRecallTestHooks = {}): void {
  testHooks = hooks;
}

function runtimeExists(file: Parameters<typeof existsSync>[0]): boolean {
  return (testHooks.existsSync ?? existsSync)(file);
}

type RecallRole = "user" | "assistant";

export type SemanticRecallSource = {
  conversationId: string;
  conversationTitle: string;
  messageId: string;
  role: RecallRole;
  content: string;
  createdAt: number;
  projectId?: string;
  continuationSourceConversationId?: string;
  fingerprint: string;
};

type SemanticIndexEntry = Omit<SemanticRecallSource, "content"> & {
  access: "user" | "advanced" | "admin";
  embedding: number[];
};

type SemanticIndex = {
  schemaVersion: typeof SEMANTIC_INDEX_VERSION;
  model: typeof SEMANTIC_MODEL_METADATA;
  executionIdentity: string;
  savedAt: number;
  entries: SemanticIndexEntry[];
};

export type SemanticSearchHit = {
  conversationId: string;
  messageId: string;
  similarity: number;
  rank: number;
  weakWithoutInstruction?: true;
};

export type SemanticRecallStatus = {
  available: boolean;
  path: string;
  indexVersion: typeof SEMANTIC_INDEX_VERSION;
  modelId: string;
  revision: string;
  dimension: number;
  maxSeqLength: number;
  pooling: string;
  normalization: string;
  relevanceFloor: number;
  indexedConversations: number;
  indexedMessages: number;
  lastIndexUpdateAt?: number;
  modelLoadDurationMs?: number;
  lastQueryDurationMs?: number;
  lastRebuildDurationMs?: number;
  unavailableReason?: string;
};

type EmbedResponse = {
  ok: true;
  ready?: boolean;
  vectors: number[][];
  dimension: number;
  /** ready reply only (gate D7): the worker's own token limit and encoder version. */
  maxTokens?: number;
  encoder?: string;
  loadDurationMs?: number;
  embeddingDurationMs: number;
};

type PendingRequest = {
  resolve: (value: EmbedResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type Helper = {
  process: ChildProcessWithoutNullStreams; buffer: string; retiring: boolean;
  confirmed: boolean; exited: Promise<void>; confirm: () => void;
  retirement?: Promise<boolean>;
  epoch: number; modelDir: string; executionIdentity?: string;
};
type ReadyHelper = Helper & { executionIdentity: string };
let child: Helper | null = null;
let starting: Promise<ReadyHelper> | undefined;
let admissionOpen = false;
let admissionEpoch = 0;
const operations = new Set<Promise<void>>();
let finalizationFault: Error | undefined;
const closedReason = 'Semantic Recall is unavailable while its lifecycle admission is closed.';

export function closeSemanticAdmission(): void {
  admissionOpen = false;
  admissionEpoch++;
  clearIdleTimer();
  if (child) void retireHelper(child);
}

export function openSemanticAdmission(): void {
  if (starting || operations.size || (child && !child.confirmed) || finalizationFault) {
    throw new Error('Previous semantic helper ownership is unresolved.');
  }
  admissionOpen = true;
}

function admitted<T>(work: () => Promise<T>, declined: () => Promise<T>): Promise<T> {
  if (!admissionOpen) return declined();
  // Reserve the entire operation before its first await, including index queues
  // and final writes. Closing admission makes this set stable for shutdown.
  const run = Promise.resolve().then(work);
  const complete = run.finally(() => { operations.delete(settled); scheduleIdleShutdown(); });
  const settled = complete.then(() => undefined, () => undefined);
  operations.add(settled);
  return complete;
}

function checkAdmission(epoch = admissionEpoch) {
  if (!admissionOpen || epoch !== admissionEpoch) throw new Error(closedReason);
}

async function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}
let nextRequestId = 1;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<number, PendingRequest>();
let embeddingQueue: Promise<unknown> = Promise.resolve();
const lastRuntimeDiagnostics = new Map<string, { modelLoadDurationMs?: number }>();

const writeChains = new Map<string, Promise<void>>();

export function semanticModelPath(): string {
  // Gate D1/D2: a mapped release uses only its own shipped folder; the override and the data-root/HOME folders are ignored.
  const release = mappedReleaseFolder();
  if (release !== undefined) return path.join(release, "models", "recall", SEMANTIC_MODEL_DIRECTORY);
  const configured = process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR?.trim();
  return path.resolve(configured || path.join(qualificationDataRoot() ?? path.resolve(process.env.HOME ?? "", "ZeroOS"), "models", "recall", SEMANTIC_MODEL_DIRECTORY));
}

function pythonPath(): string {
  // Gate D8: a mapped release spawns exactly the interpreter the main runtime resolves, with its refusals; no fallback.
  if (mappedReleaseFolder() !== undefined) return resolveMlxInterpreter();
  const qualifiedRoot = qualificationDataRoot();
  if (qualifiedRoot) return path.join(qualifiedRoot, "runtime", "mlx", "bin", "python");
  const colocated = path.join(path.resolve(semanticModelPath(), "..", "..", ".."), "runtime", "mlx", "bin", "python");
  return runtimeExists(colocated) ? colocated : path.resolve(process.env.HOME ?? "", PYTHON_RUNTIME_RELATIVE);
}

function workerPath(): string {
  return fileURLToPath(new URL("./semanticRecallWorker.py", import.meta.url));
}

export function semanticRuntimeDependencies(): string[] {
  return [pythonPath(), workerPath(), semanticModelPath()];
}

async function semanticIndexPath(access: "user" | "advanced" | "admin"): Promise<string> {
  const config = await readConfig();
  return path.join(config.dataRoot, "conversations", "semantic-index-" + access + ".json");
}

function emptyIndex(executionIdentity = ""): SemanticIndex {
  return {
    schemaVersion: SEMANTIC_INDEX_VERSION,
    model: SEMANTIC_MODEL_METADATA,
    executionIdentity,
    savedAt: 0,
    entries: [],
  };
}

function cleanIndex(value: unknown): SemanticIndex {
  if (!value || typeof value !== "object") throw new Error("Semantic recall index is invalid.");
  const item = value as Record<string, unknown>;
  if (item.schemaVersion !== SEMANTIC_INDEX_VERSION || !isExecutionIdentity(item.executionIdentity) || !Array.isArray(item.entries)) {
    throw new Error("Semantic recall index schema is unsupported.");
  }
  if (!item.model || typeof item.model !== "object") throw new Error("Semantic recall model metadata is missing.");
  const model = item.model as Record<string, unknown>;
  for (const [key, expected] of Object.entries(SEMANTIC_MODEL_METADATA)) {
    if (model[key] !== expected) throw new Error("Semantic recall index model metadata is incompatible.");
  }
  const ids = new Set<string>();
  const entries = item.entries.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("Semantic recall entry is invalid.");
    const row = entry as Record<string, unknown>;
    if (
      typeof row.conversationId !== "string" || !row.conversationId ||
      typeof row.conversationTitle !== "string" ||
      typeof row.messageId !== "string" || !row.messageId ||
      (row.access !== "user" && row.access !== "advanced" && row.access !== "admin") ||
      (row.role !== "user" && row.role !== "assistant") ||
      typeof row.createdAt !== "number" || !Number.isFinite(row.createdAt) ||
      typeof row.fingerprint !== "string" || !row.fingerprint ||
      !Array.isArray(row.embedding) || row.embedding.length !== SEMANTIC_MODEL_METADATA.dimension ||
      row.embedding.some((value) => typeof value !== "number" || !Number.isFinite(value))
    ) throw new Error("Semantic recall entry fields are invalid.");
    const id = row.conversationId + ":" + row.messageId;
    if (ids.has(id)) throw new Error("Semantic recall entry IDs must be unique.");
    ids.add(id);
    return {
      conversationId: row.conversationId,
      conversationTitle: row.conversationTitle,
      messageId: row.messageId,
      access: row.access,
      role: row.role as RecallRole,
      createdAt: row.createdAt,
      ...(typeof row.projectId === "string" ? { projectId: row.projectId } : {}),
      ...(typeof row.continuationSourceConversationId === "string" ? { continuationSourceConversationId: row.continuationSourceConversationId } : {}),
      fingerprint: row.fingerprint,
      embedding: row.embedding as number[],
    } satisfies SemanticIndexEntry;
  });
  return {
    schemaVersion: SEMANTIC_INDEX_VERSION,
    model: SEMANTIC_MODEL_METADATA,
    executionIdentity: item.executionIdentity as string,
    savedAt: typeof item.savedAt === "number" && Number.isFinite(item.savedAt) ? item.savedAt : 0,
    entries,
  };
}

async function readIndex(access: "user" | "advanced" | "admin", missingIndexIdentity = ""): Promise<SemanticIndex> {
  const file = await semanticIndexPath(access);
  try {
    return cleanIndex(JSON.parse(await fs.readFile(file, "utf8")) as unknown);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyIndex(missingIndexIdentity);
    throw error;
  }
}

async function writeIndexUnchecked(access: "user" | "advanced" | "admin", index: SemanticIndex): Promise<void> {
  const file = await semanticIndexPath(access);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + ".tmp-" + process.pid + "-" + Date.now() + "-" + randomUUID();
  const payload = JSON.stringify(index, null, 2) + "\n";
  try {
    const handle = await fs.open(temp, "w", 0o600);
    try {
      await handle.writeFile(payload, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    cleanIndex(JSON.parse(await fs.readFile(temp, "utf8")) as unknown);
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function writeIndex(access: 'user' | 'advanced' | 'admin', index: SemanticIndex): Promise<void> {
  try { await writeIndexUnchecked(access, index); }
  catch (error) {
    finalizationFault = new Error('Semantic index finalization failed: ' + (error instanceof Error ? error.message : 'unknown failure'));
    throw finalizationFault;
  }
}

function statusFor(index: SemanticIndex, file: string, available: boolean, reason?: string): SemanticRecallStatus {
  return {
    available,
    path: file,
    indexVersion: SEMANTIC_INDEX_VERSION,
    modelId: SEMANTIC_MODEL_METADATA.modelId,
    revision: SEMANTIC_MODEL_METADATA.revision,
    dimension: SEMANTIC_MODEL_METADATA.dimension,
    maxSeqLength: SEMANTIC_MODEL_METADATA.maxSeqLength,
    pooling: SEMANTIC_MODEL_METADATA.pooling,
    normalization: SEMANTIC_MODEL_METADATA.normalization,
    relevanceFloor: SEMANTIC_RELEVANCE_FLOOR,
    indexedConversations: new Set(index.entries.map((entry) => entry.conversationId)).size,
    indexedMessages: index.entries.length,
    ...(index.savedAt ? { lastIndexUpdateAt: index.savedAt } : {}),
    ...(reason ? { unavailableReason: reason } : {}),
  };
}

async function modelAvailability(modelDir = semanticModelPath()): Promise<ModelAvailability> {
  if (testHooks.modelAvailability) return testHooks.modelAvailability();
  try {
    // Gate D2: a mapped release checks the nine pinned files and reads no approval file; elsewhere the approval route (D3).
    const executionIdentity = mappedReleaseFolder() !== undefined
      ? await verifyReleaseModelAssets(modelDir, testHooks.assetIO) : await verifyExecutionAssets(modelDir, testHooks.assetIO);
    if (!runtimeExists(pythonPath())) throw new Error("The approved local Python runtime is unavailable.");
    if (!runtimeExists(workerPath())) throw new Error("The local semantic worker is unavailable.");
    return { available: true, executionIdentity };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message : "Semantic assets could not be verified." };
  }
}

let idleGeneration = 0;
// The idle period in which a ready helper outlived the one-minute lifetime. Only such a helper may give way to Coding.
let retainedIdle: { owner: Helper; generation: number } | undefined;
let yielding: { owner: Helper; released: Promise<boolean> } | undefined;

function clearIdleTimer(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = undefined;
  idleGeneration++;
  retainedIdle = undefined;
}

function scheduleIdleShutdown(): void {
  clearIdleTimer();
  const owner = child;
  if (!admissionOpen || !owner || owner.retiring || pending.size) return;
  armIdleCheck(owner, idleGeneration, IDLE_RETIRE_MS, { idleMs: 0, assetsCheckedAtMs: 0 });
}

type IdleState = { idleMs: number; assetsCheckedAtMs: number };

function armIdleCheck(owner: Helper, generation: number, delayMs: number, state: IdleState): void {
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    idleCheck(owner, generation, { ...state, idleMs: state.idleMs + delayMs });
  }, delayMs);
  idleTimer.unref();
}

function idleCurrent(owner: Helper, generation: number): boolean {
  return admissionOpen && child === owner && generation === idleGeneration && !pending.size && !operations.size;
}

// Idle time is the sum of elapsed timer delays. Any request clears the generation and starts a new idle minute.
function idleCheck(owner: Helper, generation: number, state: IdleState): void {
  if (!idleCurrent(owner, generation)) return;
  if (state.idleMs >= MAX_RETAINED_IDLE_MS || !retentionAllowedNow()) {
    void retireHelper(owner);
    return;
  }
  retainedIdle = { owner, generation };
  let assetsCheckedAtMs = state.assetsCheckedAtMs;
  if (state.idleMs - assetsCheckedAtMs >= RETENTION_ASSET_CHECK_MS) {
    // Startup verified these assets. A longer lifetime verifies them again at most once a minute. The check runs
    // beside the idle timer, so RAM rechecks, the ten-minute bound and shutdown never wait for it.
    assetsCheckedAtMs = state.idleMs;
    void verifyRetainedAssets(owner, generation);
  }
  armIdleCheck(owner, generation, Math.min(RETENTION_RECHECK_MS, MAX_RETAINED_IDLE_MS - state.idleMs),
    { idleMs: state.idleMs, assetsCheckedAtMs });
}

async function verifyRetainedAssets(owner: Helper, generation: number): Promise<void> {
  const current = await within(modelAvailability(owner.modelDir).catch(() => undefined), RETENTION_ASSET_VERIFY_MS, undefined);
  // A request, retirement or shutdown since the check began makes its result stale.
  if (!idleCurrent(owner, generation)) return;
  if (current?.available !== true || current.executionIdentity !== owner.executionIdentity) void retireHelper(owner);
}

/**
 * Lets a Coding cold load that its memory gate refused ask Recall to release a retained helper. Only a ready helper
 * that has outlived the one-minute idle lifetime, with nothing starting, pending or in progress, is released.
 * Resolves true only after its exit is confirmed while Recall admission stayed open; the caller must then judge a
 * fresh reading under its own unchanged gate. Concurrent callers share one release.
 */
export function releaseIdleSemanticHelper(): Promise<boolean> {
  const owner = child;
  if (owner && yielding?.owner === owner) return yielding.released;
  const retained = retainedIdle;
  if (!owner || starting || retained?.owner !== owner || !idleCurrent(owner, retained.generation) || !isReady(owner)) {
    return Promise.resolve(false);
  }
  const epoch = admissionEpoch;
  const released = retireHelper(owner).then(() => owner.confirmed && admissionOpen && epoch === admissionEpoch, () => false);
  yielding = { owner, released };
  void released.finally(() => { if (yielding?.owner === owner) yielding = undefined; });
  return released;
}

function rejectPending(error: Error): void {
  for (const [id, request] of pending) {
    clearTimeout(request.timer);
    request.reject(error);
    pending.delete(id);
  }
}

function retireHelper(owner: Helper): Promise<boolean> {
  if (owner.confirmed) return Promise.resolve(true);
  if (owner.retirement) return owner.retirement.then(result => owner.confirmed || result);
  owner.retiring = true;
  owner.executionIdentity = undefined;
  clearIdleTimer();
  if (child === owner) rejectPending(new Error('Semantic recall runtime stopped.'));
  owner.retirement = (async () => {
    try { owner.process.kill('SIGTERM'); } catch { /* Confirmation is still required. */ }
    if (await within<boolean>(owner.exited.then(() => true), 2_500, false)) return true;
    try { owner.process.kill('SIGKILL'); } catch { /* Never target another process. */ }
    return within<boolean>(owner.exited.then(() => true), 2_500, false);
  })();
  return owner.retirement;
}

function spawnSemanticRuntime(epoch: number, modelDir: string): Helper {
  checkAdmission();
  checkAdmission(epoch);
  if (child && !child.confirmed) throw new Error('Previous semantic helper ownership is unresolved.');
  const spawnWorker: SemanticWorkerSpawner = testHooks.spawn ?? ((command, args, options) => spawn(command, args, options));
  const [command, args] = mlxNetworkIsolatedCommand(pythonPath(), ["-B", workerPath()]);
  const current = spawnWorker(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...MLX_OFFLINE_ENV, ZEROOS_RECALL_EMBEDDING_MODEL_DIR: modelDir },
  });
  let confirm!: () => void;
  const owner: Helper = { process: current, buffer: '', retiring: false, confirmed: false, epoch, modelDir,
    exited: new Promise<void>(resolve => { confirm = resolve; }), confirm: () => confirm() };
  child = owner;
  const onData = (chunk: string) => {
    if (child !== owner || owner.retiring || owner.confirmed) return;
    owner.buffer += chunk;
    if (owner.buffer.length > 4 * 1024 * 1024) { void retireHelper(owner); return; }
    let newline = owner.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = owner.buffer.slice(0, newline).trim();
      owner.buffer = owner.buffer.slice(newline + 1);
      if (line) {
        try {
          const parsed = JSON.parse(line) as EmbedResponse & { id?: number; error?: string };
          const request = typeof parsed.id === 'number' ? pending.get(parsed.id) : undefined;
          if (request) {
            pending.delete(parsed.id!); clearTimeout(request.timer);
            if (parsed.ok === true && parsed.dimension !== SEMANTIC_MODEL_METADATA.dimension) {
              request.reject(new Error('Semantic model returned an unexpected vector dimension.'));
              void retireHelper(owner);
            } else if (parsed.ok === true) request.resolve(parsed);
            else request.reject(new Error(parsed.error ?? 'Semantic recall worker failed.'));
            scheduleIdleShutdown();
          }
        } catch { /* Malformed responses remain bounded by the request deadline. */ }
      }
      newline = owner.buffer.indexOf('\n');
    }
  };
  const confirmed = () => {
    if (owner.confirmed) return;
    owner.executionIdentity = undefined;
    owner.confirmed = true; owner.buffer = ''; owner.confirm();
    current.stdout.off('data', onData);
    if (child === owner) {
      rejectPending(new Error('Semantic recall worker exited.'));
      clearIdleTimer();
      child = null;
    }
  };
  current.stdout.setEncoding('utf8'); current.stdout.on('data', onData);
  current.stderr.resume();
  const onError = () => { if (child === owner && !owner.confirmed) void retireHelper(owner); };
  current.on('error', onError);
  // Stream errors are separate from ChildProcess errors. Retain these sinks
  // after retirement: late errors belong to this owner, never its replacement.
  current.stdin.on('error', onError);
  current.stdout.on('error', onError);
  current.stderr.on('error', onError);
  current.once('exit', confirmed); current.once('close', confirmed);
  return owner;
}

function assertOwner(owner: Helper): void {
  checkAdmission(owner.epoch);
  if (child !== owner || owner.retiring || owner.confirmed || owner.modelDir !== semanticModelPath()) {
    throw new Error("Semantic helper verification lifetime has ended.");
  }
}
function isReady(owner: Helper): owner is ReadyHelper {
  return isExecutionIdentity(owner.executionIdentity) && !owner.retiring && !owner.confirmed;
}
function ensureSemanticRuntime(): Promise<ReadyHelper> {
  checkAdmission();
  if (starting) return starting;
  if (child && !child.confirmed) {
    assertOwner(child);
    if (isReady(child)) return Promise.resolve(child);
    throw new Error("Semantic helper is not ready.");
  }
  const epoch = admissionEpoch;
  const modelDir = semanticModelPath();
  loadRetentionReader();
  const run = (async (): Promise<ReadyHelper> => {
    const before = await modelAvailability(modelDir);
    checkAdmission(epoch); // Closing admission during hashing forbids spawn.
    if (!before.available) throw new Error(before.reason);
    if (!isExecutionIdentity(before.executionIdentity)) throw new Error("Invalid semantic execution identity.");
    const owner = spawnSemanticRuntime(epoch, modelDir);
    try {
      const ready = await requestWorker(owner, { command: "ready" });
      if (ready.ready !== true) throw new Error("Semantic worker did not confirm model readiness.");
      // Gate D7: the helper must run the pinned limit and encoder; any other worker is retired (catch below).
      if (ready.maxTokens !== SEMANTIC_MODEL_METADATA.maxSeqLength || ready.encoder !== SEMANTIC_MODEL_METADATA.encoder) {
        throw new Error("Semantic worker does not run the pinned Recall encoder.");
      }
      const after = await modelAvailability(modelDir);
      assertOwner(owner);
      if (!after.available || after.executionIdentity !== before.executionIdentity) throw new Error("Semantic assets changed during helper startup.");
      owner.executionIdentity = before.executionIdentity;
      if (!isReady(owner)) throw new Error("Semantic helper verification lifetime has ended.");
      return owner;
    } catch (error) {
      await retireHelper(owner);
      throw error;
    }
  })();
  starting = run;
  void run.finally(() => { if (starting === run) starting = undefined; }).catch(() => undefined);
  return run;
}
function requestWorker(owner: Helper, payload: { texts: string[] } | { command: "ready" }): Promise<EmbedResponse> {
  return new Promise<EmbedResponse>((resolve, reject) => {
    assertOwner(owner);
    const id = nextRequestId++;
    const timer = setTimeout(() => {
      if (child === owner) void retireHelper(owner);
      pending.delete(id);
      reject(new Error('Semantic recall worker timed out.'));
    }, 180_000);
    pending.set(id, { resolve, reject, timer });
    clearIdleTimer();
    const failed = (error?: Error | null) => {
      if (!error || !pending.has(id)) return;
      pending.delete(id); clearTimeout(timer); reject(error);
      if (child === owner) void retireHelper(owner);
    };
    try { owner.process.stdin.write(JSON.stringify({ id, ...payload }) + '\n', failed); }
    catch (error) { failed(error instanceof Error ? error : new Error('Semantic stdin failed.')); }
  });
}
/** Gate D5: every text carries the e5 prefix of its role. Stored text, fingerprints and cache keys stay unprefixed. */
export type EmbedRole = "query" | "passage";
async function embed(owner: ReadyHelper, role: EmbedRole, texts: string[]): Promise<EmbedResponse> {
  assertOwner(owner);
  const identity = owner.executionIdentity;
  const prefix = role === "query" ? SEMANTIC_MODEL_METADATA.queryPrefix : SEMANTIC_MODEL_METADATA.passagePrefix;
  const prefixed = texts.map(text => prefix + text);
  const run = embeddingQueue.then(() => {
    assertOwner(owner);
    if (!isReady(owner) || owner.executionIdentity !== identity) throw new Error("Semantic helper is no longer ready.");
    return requestWorker(owner, { texts: prefixed });
  });
  embeddingQueue = run.catch(() => undefined);
  const result = await run;
  assertOwner(owner);
  if (result.dimension !== SEMANTIC_MODEL_METADATA.dimension || result.vectors.length !== texts.length
    || result.vectors.some(vector => !Array.isArray(vector) || vector.length !== SEMANTIC_MODEL_METADATA.dimension
      || vector.some(value => typeof value !== "number" || !Number.isFinite(value)))) {
    void retireHelper(owner);
    throw new Error("Semantic model returned invalid vectors.");
  }
  if (result.loadDurationMs !== undefined) {
    lastRuntimeDiagnostics.set(owner.modelDir, { modelLoadDurationMs: result.loadDurationMs });
  }
  return result;
}

// A Knowledge query reuses the approved offline helper, never the conversation index.
// Vectors belong to this particular verified worker and data root, and expire on retirement.
const documentVectors = new WeakMap<ReadyHelper, {root: string; byHash: Map<string, number[]>}>();
export type DocumentSimilarities = {scores: Map<string, number>; evaluated: number};
export function scoreKnowledgePassages(root: string, query: string, passages: readonly {id: string; text: string}[], check?: () => Promise<void>): Promise<DocumentSimilarities | null> {
  return admitted(async () => {
    try {
      const owner = await ensureSemanticRuntime();
      let cache = documentVectors.get(owner);
      if (!cache || cache.root !== root) {
        cache = {root, byHash: new Map()};
        documentVectors.set(owner, cache);
      }
      const [queryVector] = (await embed(owner, "query", [query.slice(0, 2000)])).vectors;
      const scores = new Map<string, number>();
      const missing = new Map<string, {text: string; ids: string[]}>();
      const score = (vector: number[]) => vector.reduce((sum, value, i) => sum + value * queryVector[i], 0);
      for (const passage of passages) {
        const hash = createHash("sha256").update(passage.text).digest("hex");
        const known = cache.byHash.get(hash);
        if (known) { scores.set(passage.id, score(known)); continue; }
        const slot = missing.get(hash);
        if (slot) slot.ids.push(passage.id);
        else missing.set(hash, {text: passage.text, ids: [passage.id]});
      }
      const work = [...missing], deadline = Date.now() + 2500;
      const pending = new Map<string, number[]>();
      // Keep cold searches bounded. Later searches can reuse completed batches.
      for (let i = 0; i < work.length && i < 128 && Date.now() < deadline; i += 16) {
        const batch = work.slice(i, i + 16);
        await check?.();
        const result = await embed(owner, "passage", batch.map(([, entry]) => entry.text));
        for (const [index, [hash, entry]] of batch.entries()) {
          const vector = result.vectors[index], similarity = score(vector);
          pending.set(hash, vector);
          for (const id of entry.ids) scores.set(id, similarity);
        }
      }
      await check?.();
      assertOwner(owner);
      for (const [hash, vector] of pending) {
        if (cache.byHash.size >= 4096 && !cache.byHash.has(hash)) {
          const oldest = cache.byHash.keys().next().value;
          if (oldest !== undefined) cache.byHash.delete(oldest);
        }
        cache.byHash.set(hash, vector);
      }
      return {scores, evaluated: scores.size};
    } catch { return null; }
  }, async () => null);
}

async function queueIndexWrite<T>(access: "user" | "advanced" | "admin", operation: () => Promise<T>): Promise<T> {
  const previous = writeChains.get(access) ?? Promise.resolve();
  let result!: T;
  const next = previous.catch(() => undefined).then(async () => {
    result = await operation();
  });
  writeChains.set(access, next);
  try {
    await next;
  } finally {
    if (writeChains.get(access) === next) writeChains.delete(access);
  }
  return result;
}

function sourceKey(source: Pick<SemanticRecallSource, "conversationId" | "messageId">): string {
  return source.conversationId + ":" + source.messageId;
}

function indexEntry(source: SemanticRecallSource, access: "user" | "advanced" | "admin", embedding: number[]): SemanticIndexEntry {
  return {
    conversationId: source.conversationId,
    conversationTitle: source.conversationTitle,
    messageId: source.messageId,
    access,
    role: source.role,
    createdAt: source.createdAt,
    ...(source.projectId ? { projectId: source.projectId } : {}),
    ...(source.continuationSourceConversationId ? { continuationSourceConversationId: source.continuationSourceConversationId } : {}),
    fingerprint: source.fingerprint,
    embedding,
  };
}

async function unavailableStatus(access: "user" | "advanced" | "admin", reason: string): Promise<SemanticRecallStatus> {
  return statusFor(emptyIndex(), await semanticIndexPath(access), false, reason);
}

export function indexWorkspace(access: 'user' | 'advanced' | 'admin', sources: SemanticRecallSource[], deferUnusedIndex = false): Promise<SemanticRecallStatus> {
  return admitted(() => indexWorkspaceAdmitted(access, sources, deferUnusedIndex), () => unavailableStatus(access, closedReason));
}
export function rebuildIndex(access: 'user' | 'advanced' | 'admin', sources: SemanticRecallSource[]): Promise<SemanticRecallStatus> {
  return admitted(() => rebuildIndexAdmitted(access, sources), () => unavailableStatus(access, closedReason));
}
export function search(
  access: 'user' | 'advanced' | 'admin',
  query: string,
  limit = SEMANTIC_TOP_K,
  allowedSourceKeys?: ReadonlySet<string>,
  evidenceText?: (hit: SemanticSearchHit) => string | undefined,
): Promise<{ hits: SemanticSearchHit[]; status: SemanticRecallStatus }> {
  return admitted(() => searchAdmitted(access, query, limit, allowedSourceKeys, evidenceText), async () => ({ hits: [], status: await unavailableStatus(access, closedReason) }));
}

/** Incrementally updates only vectors whose canonical source fingerprint changed. */
async function indexWorkspaceAdmitted(
  access: "user" | "advanced" | "admin",
  sources: SemanticRecallSource[],
  deferUnusedIndex: boolean,
): Promise<SemanticRecallStatus> {
  return queueIndexWrite(access, async () => {
    checkAdmission();
    if (deferUnusedIndex && !starting && !(child && isReady(child))) {
      // Bound the work a later chat inherits. Keep indexing incrementally with
      // a warm helper, and synchronize any changed or removed stored rows.
      const current = await readIndex(access).catch(() => undefined);
      if (current && sources.length - current.entries.length <= MAX_DEFERRED_MESSAGES) {
        const fingerprints = new Map(sources.map(source => [sourceKey(source), source.fingerprint]));
        if (current.entries.every(row => row.access === access && fingerprints.get(sourceKey(row)) === row.fingerprint)) {
          return statusFor(current, await semanticIndexPath(access), false, "No eligible background to search.");
        }
      }
    }
    let owner: ReadyHelper;
    try { owner = await ensureSemanticRuntime(); }
    catch (error) { return unavailableStatus(access, error instanceof Error ? error.message : "Semantic runtime unavailable."); }

    let current: SemanticIndex;
    try {
      current = await readIndex(access);
    } catch {
      current = emptyIndex();
    }
    const incompatible = current.executionIdentity !== owner.executionIdentity;
    if (incompatible) current = emptyIndex(owner.executionIdentity);
    const currentByKey = new Map(current.entries.map((entry) => [sourceKey(entry), entry]));
    const toEmbed = sources.filter((source) => {
      const existing = currentByKey.get(sourceKey(source));
      return !existing || existing.fingerprint !== source.fingerprint;
    });
    let modelLoadDurationMs: number | undefined;
    if (toEmbed.length) {
      const vectors: number[][] = [];
      for (let start = 0; start < toEmbed.length; start += 32) {
        const batch = toEmbed.slice(start, start + 32);
        const embedded = await embed(owner, "passage", batch.map((source) => source.content));
        if (modelLoadDurationMs === undefined && embedded.loadDurationMs !== undefined) modelLoadDurationMs = embedded.loadDurationMs;
        vectors.push(...embedded.vectors);
      }
      for (let index = 0; index < toEmbed.length; index += 1) {
        currentByKey.set(sourceKey(toEmbed[index]), indexEntry(toEmbed[index], access, vectors[index] ?? []));
      }
    }
    const entries = sources
      .map((source) => currentByKey.get(sourceKey(source)))
      .filter((entry): entry is SemanticIndexEntry => Boolean(entry))
      .sort((a, b) => sourceKey(a).localeCompare(sourceKey(b)));
    const changed = incompatible || entries.length !== current.entries.length || entries.some((entry, index) => {
      const existing = current.entries[index];
      return !existing || sourceKey(existing) !== sourceKey(entry) || existing.fingerprint !== entry.fingerprint;
    });
    const next = changed ? { ...emptyIndex(owner.executionIdentity), entries, savedAt: Date.now() } : current;
    assertOwner(owner);
    if (changed) await writeIndex(access, next);
    const status = statusFor(next, await semanticIndexPath(access), true);
    const diagnostics = lastRuntimeDiagnostics.get(semanticModelPath());
    return {
      ...status,
      ...(modelLoadDurationMs ?? diagnostics?.modelLoadDurationMs
        ? { modelLoadDurationMs: modelLoadDurationMs ?? diagnostics?.modelLoadDurationMs }
        : {}),
    };
  });
}

/** Rebuilds the derived semantic index from canonical source entries. */
async function rebuildIndexAdmitted(
  access: "user" | "advanced" | "admin",
  sources: SemanticRecallSource[],
): Promise<SemanticRecallStatus> {
  return queueIndexWrite(access, async () => {
    checkAdmission();
    let owner: ReadyHelper;
    try { owner = await ensureSemanticRuntime(); }
    catch (error) { return unavailableStatus(access, error instanceof Error ? error.message : "Semantic runtime unavailable."); }
    const started = performance.now();
    const vectors: number[][] = [];
    let modelLoadDurationMs: number | undefined;
    for (let start = 0; start < sources.length; start += 32) {
      const batch = sources.slice(start, start + 32);
      const embedded = await embed(owner, "passage", batch.map((source) => source.content));
      if (modelLoadDurationMs === undefined && embedded.loadDurationMs !== undefined) modelLoadDurationMs = embedded.loadDurationMs;
      vectors.push(...embedded.vectors);
    }
    const next: SemanticIndex = {
      ...emptyIndex(owner.executionIdentity),
      entries: sources.map((source, index) => indexEntry(source, access, vectors[index] ?? []))
        .sort((a, b) => sourceKey(a).localeCompare(sourceKey(b))),
      savedAt: Date.now(),
    };
    assertOwner(owner);
    await writeIndex(access, next);
    const status = statusFor(next, await semanticIndexPath(access), true);
    const diagnostics = lastRuntimeDiagnostics.get(semanticModelPath());
    return {
      ...status,
      lastRebuildDurationMs: Math.max(0, Math.round(performance.now() - started)),
      ...(modelLoadDurationMs ?? diagnostics?.modelLoadDurationMs
        ? { modelLoadDurationMs: modelLoadDurationMs ?? diagnostics?.modelLoadDurationMs }
        : {}),
    };
  });
}

function similarity(vector: number[], query: number[]): number {
  return vector.reduce((sum, value, i) => sum + value * (query[i] ?? 0), 0);
}

async function searchAdmitted(
  access: "user" | "advanced" | "admin",
  query: string,
  limit = SEMANTIC_TOP_K,
  allowedSourceKeys?: ReadonlySet<string>,
  evidenceText?: (hit: SemanticSearchHit) => string | undefined,
): Promise<{ hits: SemanticSearchHit[]; status: SemanticRecallStatus }> {
  let owner: ReadyHelper;
  try { owner = await ensureSemanticRuntime(); }
  catch (error) { return { hits: [], status: await unavailableStatus(access, error instanceof Error ? error.message : "Semantic runtime unavailable.") }; }
  let index: SemanticIndex;
  const file = await semanticIndexPath(access);
  try {
    index = await readIndex(access);
  } catch {
    return { hits: [], status: statusFor(emptyIndex(), file, false, "The derived semantic index is invalid and will be rebuilt on the next request.") };
  }
  if (index.executionIdentity !== owner.executionIdentity) {
    return { hits: [], status: statusFor(index, file, false, "Semantic execution identity changed; rebuild the derived index.") };
  }
  const eligibleEntries = allowedSourceKeys
    ? index.entries.filter((entry) => allowedSourceKeys.has(sourceKey(entry)))
    : index.entries;
  if (!eligibleEntries.length) return { hits: [], status: statusFor(index, file, true) };
  const started = performance.now();
  try {
    const embedded = await embed(owner, "query", [query]);
    const queryVector = embedded.vectors[0] ?? [];
    const hits: SemanticSearchHit[] = eligibleEntries
      .map((entry) => ({
        conversationId: entry.conversationId,
        messageId: entry.messageId,
        similarity: similarity(entry.embedding, queryVector),
      }))
      .filter((hit) => Number.isFinite(hit.similarity))
      .sort((a, b) => b.similarity - a.similarity || a.conversationId.localeCompare(b.conversationId) || a.messageId.localeCompare(b.messageId))
      .slice(0, Math.max(1, Math.min(SEMANTIC_TOP_K, Math.floor(limit))))
      .map((hit, index) => ({ ...hit, rank: index + 1 }));
    // Recheck only the admitted shortlist. Never change the canonical
    // score, rank or stored embedding. Selection belongs to the caller.
    if (evidenceText) {
      const checks = hits.flatMap(hit => {
        const text = hit.similarity >= SEMANTIC_RELEVANCE_FLOOR ? evidenceText(hit) : undefined;
        return text ? [{ hit, text }] : [];
      });
      for (let start = 0; start < checks.length; start += 32) {
        const batch = checks.slice(start, start + 32);
        const { vectors } = await embed(owner, "passage", batch.map(check => check.text));
        batch.forEach(({ hit }, i) => {
          if (similarity(vectors[i], queryVector) < SEMANTIC_RELEVANCE_FLOOR) hit.weakWithoutInstruction = true;
        });
      }
    }
    const status = statusFor(index, file, true);
    return {
      hits,
      status: {
        ...status,
        lastQueryDurationMs: Math.max(0, Math.round(performance.now() - started)),
        ...(embedded.loadDurationMs !== undefined ? { modelLoadDurationMs: embedded.loadDurationMs } : {}),
      },
    };
  } catch (error) {
    return { hits: [], status: statusFor(index, file, false, error instanceof Error ? error.message : "Semantic recall is unavailable.") };
  }
}

export function status(access: "user" | "advanced" | "admin"): Promise<SemanticRecallStatus> {
  return admitted(async () => {
    const file = await semanticIndexPath(access);
    let index = emptyIndex();
    try {
      const owner = await ensureSemanticRuntime();
      // A missing index has no incompatible vectors. The verified runtime is
      // available for its first lookup. Reading status must not create a file.
      index = await readIndex(access, owner.executionIdentity);
      assertOwner(owner);
      const compatible = index.executionIdentity === owner.executionIdentity;
      return statusFor(index, file, compatible, compatible ? undefined : SEMANTIC_INDEX_REBUILD_REASON);
    } catch (error) {
      return statusFor(index, file, false, error instanceof Error ? error.message : "Semantic Recall unavailable.");
    }
  }, () => unavailableStatus(access, closedReason));
}

export async function shutdownSemanticRuntime(timeoutMs = 5_000): Promise<void> {
  closeSemanticAdmission();
  const owner = child;
  const retirement = owner ? retireHelper(owner) : Promise.resolve(true);
  const complete = Promise.all([...operations, ...(starting ? [starting.catch(() => undefined)] : [])]).then(() => true);
  const [drained, retired] = await Promise.all([within(complete, timeoutMs, false), within(retirement, timeoutMs, false)]);
  if (!drained || operations.size) throw new Error('Admitted semantic work did not finish before the shutdown deadline.');
  if (!retired && !owner?.confirmed) throw new Error('Semantic helper termination is not confirmed.');
  if (finalizationFault) throw finalizationFault;
}

export async function flushSemanticWrites(): Promise<void> {
  // Normal flush is not an admission boundary. Supervisor closes admission first.
  while (operations.size || writeChains.size) await Promise.allSettled([...operations, ...writeChains.values()]);
  await embeddingQueue;
  if (finalizationFault) throw finalizationFault;
}

// Pure parser; relocation validation does not inspect model installations.
export { cleanIndex as parseSemanticIndex };
