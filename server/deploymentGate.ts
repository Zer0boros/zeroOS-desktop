import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { readConfig } from "./config.js";

export type DeploymentEnvironment = "development" | "staging" | "production";
export type DeploymentCheck = { name: string; ok: boolean; detail: string };
export type DeploymentArtifact = {
  id: string;
  projectId: string;
  sourceTaskId: string;
  path: string;
  sha256: string;
  bytes: number;
  environment: DeploymentEnvironment;
  checks: DeploymentCheck[];
  status: "prepared" | "approved" | "rejected";
  preparedAt: number;
  approvedAt?: number;
  rejectedAt?: number;
  note?: string;
};

type DeploymentStore = { schemaVersion: 1; artifacts: DeploymentArtifact[]; savedAt: number };
const SCHEMA_VERSION = 1 as const;
let writeChain: Promise<void> = Promise.resolve();

async function deploymentDir() { return path.join((await readConfig()).dataRoot, "deployment"); }
async function storePath() { return path.join(await deploymentDir(), "store.json"); }
function emptyStore(): DeploymentStore { return { schemaVersion: SCHEMA_VERSION, artifacts: [], savedAt: 0 }; }

function cleanStore(value: unknown): DeploymentStore {
  if (!value || typeof value !== "object") throw new Error("Deployment store is invalid.");
  const item = value as Record<string, unknown>;
  if (item.schemaVersion !== SCHEMA_VERSION || !Array.isArray(item.artifacts)) throw new Error("Deployment store schema is unsupported.");
  const artifacts = item.artifacts.map((candidate) => {
    if (!candidate || typeof candidate !== "object") throw new Error("Deployment artifact record is invalid.");
    const artifact = candidate as Record<string, unknown>;
    if (typeof artifact.id !== "string" || typeof artifact.projectId !== "string" || typeof artifact.sourceTaskId !== "string" || typeof artifact.path !== "string" || typeof artifact.sha256 !== "string") throw new Error("Deployment artifact identity is invalid.");
    if (!path.isAbsolute(artifact.path) || !/^[a-f0-9]{64}$/i.test(artifact.sha256)) throw new Error("Deployment artifact path or digest is invalid.");
    if (artifact.status !== "prepared" && artifact.status !== "approved" && artifact.status !== "rejected") throw new Error("Deployment artifact status is invalid.");
    if (artifact.environment !== "development" && artifact.environment !== "staging" && artifact.environment !== "production") throw new Error("Deployment artifact environment is invalid.");
    if (!Array.isArray(artifact.checks) || artifact.checks.some((check) => !check || typeof check !== "object" || typeof (check as Record<string, unknown>).name !== "string" || typeof (check as Record<string, unknown>).ok !== "boolean" || typeof (check as Record<string, unknown>).detail !== "string")) throw new Error("Deployment artifact checks are invalid.");
    return artifact as unknown as DeploymentArtifact;
  });
  if (new Set(artifacts.map((artifact) => artifact.id)).size !== artifacts.length) throw new Error("Deployment artifact IDs must be unique.");
  return { schemaVersion: SCHEMA_VERSION, artifacts, savedAt: typeof item.savedAt === "number" ? item.savedAt : 0 };
}

async function readStore() {
  try { return cleanStore(JSON.parse(await fs.readFile(await storePath(), "utf8")) as unknown); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyStore(); throw error; }
}

async function writeStore(store: DeploymentStore) {
  const dir = await deploymentDir();
  const file = await storePath();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
  const handle = await fs.open(temp, "w", 0o600);
  try { await handle.writeFile(`${JSON.stringify({ ...store, savedAt: Date.now() }, null, 2)}\n`, "utf8"); await handle.sync(); }
  finally { await handle.close(); }
  cleanStore(JSON.parse(await fs.readFile(temp, "utf8")) as unknown);
  await fs.rename(temp, file);
}

function queueWrite(mutator: (store: DeploymentStore) => DeploymentStore) {
  const next = writeChain.catch(() => undefined).then(async () => writeStore(mutator(await readStore())));
  writeChain = next;
  return next;
}

export async function flushDeploymentWrites(): Promise<void> {
  await writeChain.catch(() => undefined);
}

export async function ensureDeploymentStore() {
  const store = await readStore();
  if (store.savedAt === 0) await queueWrite((current) => current);
  return { ok: true as const, path: await storePath() };
}

function validEnvironment(value: unknown): DeploymentEnvironment {
  if (value === "development" || value === "staging" || value === "production") return value;
  throw new Error("Deployment environment must be development, staging or production.");
}

export async function prepareArtifact(input: { id: string; projectId: string; sourceTaskId: string; projectPath: string; artifactPath: string; environment: unknown }) {
  const environment = validEnvironment(input.environment);
  if (!/^task_[a-z0-9-]+$/i.test(input.sourceTaskId)) throw new Error("Deployment artifact must reference a Coding Agent task.");
  const projectRoot = await fs.realpath(input.projectPath);
  const sourceStat = await fs.lstat(input.artifactPath);
  if (sourceStat.isSymbolicLink()) throw new Error("Deployment artifact must not be a symbolic link.");
  const artifact = await fs.realpath(input.artifactPath);
  if (artifact !== projectRoot && !artifact.startsWith(`${projectRoot}${path.sep}`)) throw new Error("Deployment artifact must remain inside the approved project.");
  const stat = await fs.lstat(artifact);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Deployment artifact must be a regular file, not a symlink.");
  const digest = createHash("sha256").update(await fs.readFile(artifact)).digest("hex");
  if (stat.size === 0 || stat.size > 250 * 1024 * 1024) throw new Error("Deployment artifact must be between 1 byte and 250 MB.");
  const checks: DeploymentCheck[] = [
    { name: "Source task identity", ok: true, detail: `Merged Coding Agent task ${input.sourceTaskId}.` },
    { name: "Artifact exists", ok: true, detail: "Regular file resolved inside the approved project." },
    { name: "Artifact size", ok: true, detail: `${stat.size} bytes.` },
    { name: "SHA-256 recorded", ok: true, detail: digest },
    { name: "Environment policy", ok: environment !== "production", detail: environment === "production" ? "Production release remains disabled in v1." : `${environment} is eligible for future gated release.` },
  ];
  const record: DeploymentArtifact = { id: input.id, projectId: input.projectId, sourceTaskId: input.sourceTaskId, path: artifact, sha256: digest, bytes: stat.size, environment, checks, status: "prepared", preparedAt: Date.now() };
  await queueWrite((store) => ({ ...store, artifacts: [record, ...store.artifacts.filter((item) => item.id !== record.id)].slice(0, 80) }));
  return record;
}

export async function approveArtifact(id: string, note = "") {
  let result: DeploymentArtifact | undefined;
  await queueWrite((store) => ({ ...store, artifacts: store.artifacts.map((item) => {
    if (item.id !== id) return item;
    if (item.status !== "prepared") throw new Error("Only a prepared artifact can be approved.");
    if (!item.checks.every((check) => check.ok)) throw new Error("Artifact preflight contains a failed check and cannot be approved.");
    result = { ...item, status: "approved", approvedAt: Date.now(), note: note.trim().slice(0, 2_000) };
    return result;
  }) }));
  if (!result) throw new Error("Deployment artifact not found.");
  return result;
}

export async function rejectArtifact(id: string, note = "") {
  let result: DeploymentArtifact | undefined;
  await queueWrite((store) => ({ ...store, artifacts: store.artifacts.map((item) => {
    if (item.id !== id) return item;
    result = { ...item, status: "rejected", rejectedAt: Date.now(), note: note.trim().slice(0, 2_000) };
    return result;
  }) }));
  if (!result) throw new Error("Deployment artifact not found.");
  return result;
}

export async function releaseArtifact(_id: string): Promise<never> {
  throw new Error("Deployment is disabled in v1. The artifact and approval record are retained for a future governed release action.");
}

export async function status() {
  return { enabled: false, releaseMode: "disabled", environments: ["development", "staging", "production"], artifacts: (await readStore()).artifacts, storePath: await storePath() };
}

// Pure parser reused by noninitializing relocation reads.
export { cleanStore as parseDeploymentStore };
