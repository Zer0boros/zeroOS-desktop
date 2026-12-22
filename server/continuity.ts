import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { rootIdentity } from "./lifecycleStoreIO.js";
import type { CapturedDataRoot } from "./agentSessionContracts.js";

import { readConfig } from "./config.js";

type EvolutionEntry = {
  id: string;
  at: string;
  version: string;
  title: string;
  detail: string;
};

type ModelLedgerEntry = {
  id: string;
  role: string;
  model: string;
  runtime: string;
  environment: "development" | "production";
  firstSeenAt: string;
  lastSeenAt: string;
};

type ChronicleEntry = {
  id: string;
  at: string;
  scope: "system" | "project" | "personal";
  title: string;
  detail: string;
};

type ContinuityFile<T> = {
  schemaVersion: 1;
  entries: T[];
  savedAt: number;
};

const CONTINUITY_COMPONENTS = {
  conversationArchive: "../conversations/",
  memoryStore: "../memory/memories.json",
  knowledgeIndex: "../knowledge/index.json",
  codingTasks: "../coding/store.json",
  permissions: "../permissions/store.json",
  deployment: "../deployment/store.json",
  chronicle: "chronicle.json",
  modelLedger: "model-ledger.json",
  evolution: "evolution.json",
  provenance: "embedded in durable memory records",
} as const;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Continuity record is invalid.");
  return value as Record<string, unknown>;
}

function validDate(value: unknown): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/** Strict, noninitializing parser shared by normal reads and explicit-root recovery validation. */
export function parseContinuityFile(name: string, value: unknown): ContinuityFile<unknown> | Record<string, unknown> {
  const stored = object(value);
  if (name === "manifest.json") {
    if (stored.schemaVersion !== 1 || typeof stored.updatedAt !== "number" || !Number.isFinite(stored.updatedAt)) {
      throw new Error("Continuity manifest is invalid.");
    }
    const components = object(stored.components);
    for (const [key, expected] of Object.entries(CONTINUITY_COMPONENTS)) {
      if (components[key] !== expected) throw new Error("Continuity manifest is invalid.");
    }
    return stored;
  }
  if (!['chronicle.json', 'model-ledger.json', 'evolution.json'].includes(name)) {
    throw new Error(`Unsupported Continuity file: ${name}.`);
  }
  if (stored.schemaVersion !== 1 || typeof stored.savedAt !== "number" || !Number.isFinite(stored.savedAt) || !Array.isArray(stored.entries)) {
    throw new Error("Continuity entry collection is invalid.");
  }
  const ids = new Set<string>();
  for (const value of stored.entries) {
    const entry = object(value);
    if (typeof entry.id !== "string" || !entry.id || ids.has(entry.id)) throw new Error("Continuity entry identity is invalid.");
    ids.add(entry.id);
    if (name === "chronicle.json" && (!validDate(entry.at) || !["system", "project", "personal"].includes(String(entry.scope)) || typeof entry.title !== "string" || typeof entry.detail !== "string")) {
      throw new Error("Continuity Chronicle entry is invalid.");
    }
    if (name === "model-ledger.json" && (typeof entry.role !== "string" || typeof entry.model !== "string" || typeof entry.runtime !== "string" || !["development", "production"].includes(String(entry.environment)) || !validDate(entry.firstSeenAt) || !validDate(entry.lastSeenAt))) {
      throw new Error("Continuity model-ledger entry is invalid.");
    }
    if (name === "evolution.json" && (!validDate(entry.at) || typeof entry.version !== "string" || typeof entry.title !== "string" || typeof entry.detail !== "string")) {
      throw new Error("Continuity Evolution entry is invalid.");
    }
  }
  return { schemaVersion: 1, entries: stored.entries, savedAt: stored.savedAt };
}

let writeChain: Promise<void> = Promise.resolve();

async function continuityDir(): Promise<string> {
  const config = await readConfig();
  return path.join(config.dataRoot, "continuity");
}

function uid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

async function readFile<T>(name: string, root?: CapturedDataRoot): Promise<ContinuityFile<T>> {
  const file = path.join(root ? path.join(root.path, "continuity") : await continuityDir(), name);
  try {
    return parseContinuityFile(name, JSON.parse(await fs.readFile(file, "utf8"))) as ContinuityFile<T>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { schemaVersion: 1, entries: [], savedAt: 0 };
    }
    throw error;
  }
}

async function writeFile<T>(name: string, data: ContinuityFile<T>, root?: CapturedDataRoot, checkpoint?: () => void): Promise<void> {
  if (root) await requireModelLedgerRoot(root);
  checkpoint?.();
  const dir = root ? path.join(root.path, "continuity") : await continuityDir();
  const file = path.join(dir, name);
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
  const payload = JSON.stringify(data, null, 2) + "\n";
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  // The queued writer owns this check; no root is resolved again for output.
  if (root) await requireModelLedgerRoot(root);
  checkpoint?.();
  const handle = await fs.open(temp, "w", 0o600);
  try {
    await handle.writeFile(payload, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  parseContinuityFile(name, JSON.parse(await fs.readFile(temp, "utf8")));
  await fs.rename(temp, file);
}

async function queuedWrite<T>(name: string, data: ContinuityFile<T>, root?: CapturedDataRoot, checkpoint?: () => void): Promise<void> {
  const next = writeChain.catch(() => undefined).then(() => writeFile(name, data, root, checkpoint));
  writeChain = next;
  await next;
}

export async function ensureContinuityService(): Promise<{ ok: true; directory: string }> {
  const dir = await continuityDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });

  const chronicle = await readFile<ChronicleEntry>("chronicle.json");
  if (chronicle.savedAt === 0) await queuedWrite("chronicle.json", { ...chronicle, savedAt: Date.now() });

  const ledger = await readFile<ModelLedgerEntry>("model-ledger.json");
  if (ledger.savedAt === 0) await queuedWrite("model-ledger.json", { ...ledger, savedAt: Date.now() });

  const evolution = await readFile<EvolutionEntry>("evolution.json");
  if (!evolution.entries.some((entry) => entry.id === "memory-continuity-v1")) {
    evolution.entries.unshift({
      id: "memory-continuity-v1",
      at: new Date().toISOString(),
      version: "Memory + Continuity v1",
      title: "Dedicated Memory Service and Continuity foundations initialized",
      detail: "Canonical durable memory moved to a local backend service. Conversation archive, Chronicle, Model Ledger, Evolution Record and provenance boundaries are now represented independently of the LLM.",
    });
    await queuedWrite("evolution.json", { ...evolution, savedAt: Date.now() });
  }

  if (!evolution.entries.some((entry) => entry.id === "reasoning-v1")) {
    evolution.entries.unshift({
      id: "reasoning-v1",
      at: new Date().toISOString(),
      version: "Reasoning v1",
      title: "Main Assistant model refresh and real Reasoning capability",
      detail: "zeroOS moved from the Llama 3.2 3B smoke-test model to Qwen3.5 9B 4-bit for development. Normal chat uses non-thinking mode; Reasoning uses thinking mode through a distinct backend path while private thinking remains inside the MLX worker.",
    });
    await queuedWrite("evolution.json", { ...evolution, savedAt: Date.now() });
  }

  if (!evolution.entries.some((entry) => entry.id === "ram-police-v1")) {
    evolution.entries.unshift({
      id: "ram-police-v1",
      at: new Date().toISOString(),
      version: "RAM Police v1",
      title: "Reactive unified-memory telemetry and admission foundation",
      detail: "zeroOS now samples real memory headroom on this computer, swap and AI model residency below the assistant layer. The first policy reports whether new heavy optional work should wait; it does not override the system memory management or automatically unload the critical Main Assistant.",
    });
    await queuedWrite("evolution.json", { ...evolution, savedAt: Date.now() });
  }

  if (!evolution.entries.some((entry) => entry.id === "rag-v1")) {
    evolution.entries.unshift({
      id: "rag-v1",
      at: new Date().toISOString(),
      version: "Practical RAG v1",
      title: "Local Library retrieval with source provenance",
      detail: "zeroOS now imports local PDF/DOCX/text sources into a validated local knowledge index, retrieves relevant chunks for Chat/Reasoning, and returns source provenance while treating all document content as untrusted data rather than instructions or authority.",
    });
    await queuedWrite("evolution.json", { ...evolution, savedAt: Date.now() });
  }

  if (!evolution.entries.some((entry) => entry.id === "coding-agent-v1")) {
    evolution.entries.unshift({
      id: "coding-agent-v1",
      at: new Date().toISOString(),
      version: "Coding Agent v1",
      title: "Task-scoped local Coding Agent boundary initialized",
      detail: "zeroOS can now grant explicit project roots to a local Coding Agent, create isolated Git worktrees, generate candidate unified diffs with the resident Qwen model, run whitelisted validation checks and preserve review evidence. Automatic merge and deployment remain deliberately unavailable.",
    });
    await queuedWrite("evolution.json", { ...evolution, savedAt: Date.now() });
  }

  const manifest = {
    schemaVersion: 1,
    updatedAt: Date.now(),
    components: {
      conversationArchive: "../conversations/",
      memoryStore: "../memory/memories.json",
      knowledgeIndex: "../knowledge/index.json",
      codingTasks: "../coding/store.json",
      permissions: "../permissions/store.json",
      deployment: "../deployment/store.json",
      chronicle: "chronicle.json",
      modelLedger: "model-ledger.json",
      evolution: "evolution.json",
      provenance: "embedded in durable memory records",
    },
  };
  const manifestPath = path.join(dir, "manifest.json");
  const temp = `${manifestPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
  await fs.writeFile(temp, JSON.stringify(manifest, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await fs.rename(temp, manifestPath);
  return { ok: true, directory: dir };
}

type ModelSeen = { role: string; model: string; runtime: string };
async function requireModelLedgerRoot(root: CapturedDataRoot) {
  if (!isDeepStrictEqual(await rootIdentity(root.path), root)
    || !isDeepStrictEqual(await rootIdentity((await readConfig()).dataRoot), root)) {
    throw new Error("Continuity captured root changed.");
  }
}
export function recordModelSeen(input: ModelSeen): Promise<void> {
  return recordModelSeenCore(input);
}
/** Migrated Coding only; same ledger owner and writer, no legacy caller change. */
export async function recordModelSeenAtRoot(root: CapturedDataRoot, input: ModelSeen, checkpoint?: () => void): Promise<void> {
  const captured = structuredClone(root);
  await requireModelLedgerRoot(captured);
  checkpoint?.();
  return recordModelSeenCore(input, captured, checkpoint);
}
async function recordModelSeenCore(input: ModelSeen, root?: CapturedDataRoot, checkpoint?: () => void): Promise<void> {
  const ledger = await readFile<ModelLedgerEntry>("model-ledger.json", root);
  const now = new Date().toISOString();
  const existing = ledger.entries.find(
    (entry) => entry.role === input.role && entry.model === input.model && entry.runtime === input.runtime,
  );
  if (existing) {
    existing.lastSeenAt = now;
  } else {
    ledger.entries.unshift({
      id: uid("model"),
      role: input.role,
      model: input.model,
      runtime: input.runtime,
      environment: "development",
      firstSeenAt: now,
      lastSeenAt: now,
    });
  }
  await queuedWrite("model-ledger.json", { ...ledger, savedAt: Date.now() }, root, checkpoint);
}

export async function status() {
  const dir = await continuityDir();
  const [chronicle, ledger, evolution] = await Promise.all([
    readFile<ChronicleEntry>("chronicle.json"),
    readFile<ModelLedgerEntry>("model-ledger.json"),
    readFile<EvolutionEntry>("evolution.json"),
  ]);
  return {
    ok: true as const,
    directory: dir,
    conversationArchive: path.join((await readConfig()).dataRoot, "conversations"),
    chronicleCount: chronicle.entries.length,
    modelLedgerCount: ledger.entries.length,
    evolutionCount: evolution.entries.length,
  };
}

export async function validateContinuityStore(): Promise<{ ok: boolean; directory: string; message: string }> {
  try {
    const state = await status();
    return {
      ok: true,
      directory: state.directory,
      message: `${state.chronicleCount} Chronicle · ${state.modelLedgerCount} Model Ledger · ${state.evolutionCount} Evolution entries validated`,
    };
  } catch (error) {
    return {
      ok: false,
      directory: await continuityDir(),
      message: error instanceof Error ? error.message : "Continuity store validation failed",
    };
  }
}

export async function flushContinuityWrites(): Promise<void> {
  await writeChain.catch(() => undefined);
}
