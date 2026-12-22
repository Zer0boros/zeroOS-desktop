import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { configFilePath } from "./config.js";
import modelReference from "./semanticModelReference.json" with { type: "json" };

// The built-in Recall model (205 S6, gate docs/architecture-gates/2026-12-07-205-recall-e5.md D4). Every key is compared
// with !== against each stored index, so an index made by another model, revision, prefix rule or encoder is refused.
export const SEMANTIC_MODEL_METADATA = {
  modelId: modelReference.modelId,
  revision: modelReference.revision,
  weightsSha256: "1a55775f53449dac10a2bcbc312469fac40b96d53198c407081a831f81c98477",
  dimension: 384,
  maxSeqLength: 512,
  pooling: "attention-mask mean",
  normalization: "L2",
  queryPrefix: "query: ",
  passagePrefix: "passage: ",
  encoder: "zeroos-mlx-bert-v1",
} as const;

/** Gate D2: the nine shipped files of the pinned revision with SHA-256 and bytes (from the download record
 *  SHA256-SIZE.txt; README.md is not shipped). A mapped release verifies its model folder against exactly this list. */
export const SEMANTIC_MODEL_FILES: Readonly<Record<string, Readonly<{ sha256: string; bytes: number }>>> =
  Object.freeze(modelReference.files);

/** Gate D1: the model folder name, derived from the metadata (last part of the model id, "-", revision). */
export const SEMANTIC_MODEL_DIRECTORY = SEMANTIC_MODEL_METADATA.modelId.slice(SEMANTIC_MODEL_METADATA.modelId.lastIndexOf("/") + 1)
  + "-" + SEMANTIC_MODEL_METADATA.revision;

export type ExecutionManifest = {
  schemaVersion: 1;
  modelId: string;
  revision: string;
  files: Record<string, string>;
};
const digestPattern = /^[a-f0-9]{64}$/;
export function isExecutionIdentity(value: unknown): value is string {
  return typeof value === "string" && digestPattern.test(value);
}
function inert(name: string): boolean {
  return /^(?:README(?:$|[. -])|LICEN[CS]E(?:$|[. -])|NOTICE(?:$|[. -])|CITATION(?:$|[. -]))/i.test(name)
    || name === ".gitattributes" || name === ".gitkeep";
}
function safeRelative(name: string): boolean {
  return Boolean(name) && !path.isAbsolute(name) && !name.includes("\\") && !name.includes("\0")
    && !name.includes(":") && name.split("/").every(part => part !== "" && part !== "." && part !== "..");
}
export function parseExecutionManifest(value: unknown): ExecutionManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid semantic approval manifest.");
  const item = value as Record<string, unknown>;
  if (item.schemaVersion !== 1 || item.modelId !== SEMANTIC_MODEL_METADATA.modelId || item.revision !== SEMANTIC_MODEL_METADATA.revision
    || !item.files || typeof item.files !== "object" || Array.isArray(item.files)) throw new Error("Incompatible semantic approval manifest.");
  const files: Record<string, string> = Object.create(null);
  for (const [name, digest] of Object.entries(item.files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (!safeRelative(name) || inert(path.posix.basename(name)) || !isExecutionIdentity(digest)) throw new Error("Unsafe semantic manifest file or digest.");
    files[name] = digest;
  }
  if (files["model.safetensors"] !== SEMANTIC_MODEL_METADATA.weightsSha256) throw new Error("Semantic weights do not match the factory digest pin.");
  return { schemaVersion: 1, modelId: SEMANTIC_MODEL_METADATA.modelId, revision: SEMANTIC_MODEL_METADATA.revision, files };
}
export function executionIdentity(manifest: ExecutionManifest): string {
  return createHash("sha256").update(JSON.stringify(parseExecutionManifest(manifest))).digest("hex");
}
export async function fileSha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
// Injectable filesystem boundary for synthetic tests, never a filename allowlist.
export type AssetIO = Pick<typeof fs, "lstat" | "readdir"> & { hash: typeof fileSha256 };
const disk: AssetIO = { lstat: fs.lstat, readdir: fs.readdir, hash: fileSha256 };
export async function captureExecutionManifest(modelDir: string, io: AssetIO = disk): Promise<ExecutionManifest> {
  const files: Record<string, string> = Object.create(null);
  async function walk(relative: string): Promise<void> {
    const full = path.join(modelDir, relative);
    const stat = await io.lstat(full);
    if (stat.isSymbolicLink()) throw new Error("Semantic model symlinks are not admitted.");
    if (stat.isDirectory()) {
      const names = await io.readdir(full);
      for (const name of names.sort()) {
        if (!safeRelative(name) || name.includes("/")) throw new Error("Unsafe semantic directory entry.");
        await walk(relative ? relative + "/" + name : name);
      }
    } else if (stat.isFile() && relative) {
      if (!inert(path.basename(relative))) files[relative] = await io.hash(full);
    } else throw new Error("Unsupported semantic execution asset.");
  }
  await walk("");
  return parseExecutionManifest({ schemaVersion: 1, modelId: SEMANTIC_MODEL_METADATA.modelId, revision: SEMANTIC_MODEL_METADATA.revision, files });
}
/** Lead 25 (after gate 1aa5513): Finder writes .DS_Store into any folder it shows. It must be a regular file; it is
 *  never opened by the loader and is ignored by the release check. Every other extra name refuses. */
const RELEASE_IGNORED_NAME = ".DS_Store";
function pinnedManifest(): ExecutionManifest {
  const files: Record<string, string> = Object.create(null);
  for (const [name, pin] of Object.entries(SEMANTIC_MODEL_FILES)) files[name] = pin.sha256;
  return parseExecutionManifest({ schemaVersion: 1, modelId: SEMANTIC_MODEL_METADATA.modelId, revision: SEMANTIC_MODEL_METADATA.revision, files });
}
/** The execution identity of the pinned release model: a constant of the release (gate D2). */
export const SEMANTIC_RELEASE_EXECUTION_IDENTITY = executionIdentity(pinnedManifest());
/**
 * Gate D2 [R-c]: the mapped-release check. No approval file. Only regular files and directories, no links, exactly the
 * nine pinned paths with their pinned size and SHA-256. Every name counts, including the names the development route
 * treats as inert (README, LICENSE, ...); the only exception is a regular .DS_Store file, which is ignored.
 */
export async function verifyReleaseModelAssets(modelDir: string, io: AssetIO = disk): Promise<string> {
  const pinnedDirectories = new Set<string>([""]);
  for (const name of Object.keys(SEMANTIC_MODEL_FILES)) {
    for (let at = name.indexOf("/"); at >= 0; at = name.indexOf("/", at + 1)) pinnedDirectories.add(name.slice(0, at));
  }
  const found = new Set<string>();
  const extra = (name: string) => new Error("The built-in Recall model folder contains a file that is not part of the release (" + name + ").");
  async function walk(relative: string): Promise<void> {
    const full = relative ? path.join(modelDir, relative) : modelDir;
    let stat;
    try { stat = await io.lstat(full); }
    catch { throw new Error("The built-in Recall model is not part of this release."); }
    if (stat.isSymbolicLink()) throw new Error("The built-in Recall model folder contains a link (" + (relative || ".") + ").");
    if (stat.isDirectory()) {
      if (!pinnedDirectories.has(relative)) throw extra(relative);
      for (const name of (await io.readdir(full)).sort()) {
        if (!safeRelative(name) || name.includes("/")) throw new Error("The built-in Recall model folder contains an unsafe name.");
        await walk(relative ? relative + "/" + name : name);
      }
      return;
    }
    if (!stat.isFile() || !relative) throw new Error("The built-in Recall model folder contains an unsupported item (" + (relative || ".") + ").");
    if (path.posix.basename(relative) === RELEASE_IGNORED_NAME) return;
    const pin = Object.hasOwn(SEMANTIC_MODEL_FILES, relative) ? SEMANTIC_MODEL_FILES[relative] : undefined;
    if (!pin) throw extra(relative);
    if (stat.size !== pin.bytes || (await io.hash(full)) !== pin.sha256) {
      throw new Error("The built-in Recall model file " + relative + " differs from the release.");
    }
    found.add(relative);
  }
  await walk("");
  const missing = Object.keys(SEMANTIC_MODEL_FILES).filter(name => !found.has(name));
  if (missing.length) throw new Error("The built-in Recall model folder is missing " + missing.join(", ") + ".");
  return SEMANTIC_RELEASE_EXECUTION_IDENTITY;
}
export function semanticApprovalPath(): string {
  return path.join(path.dirname(configFilePath()), "semantic-recall-approval.json");
}
async function checkTrustLocation(modelDir: string): Promise<void> {
  // Canonical parent comparison also rejects a config directory redirected into MODEL_DIR.
  const model = await fs.realpath(modelDir);
  const parent = await fs.realpath(path.dirname(semanticApprovalPath()));
  const relative = path.relative(model, parent);
  if (!relative || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))) {
    throw new Error("Semantic approval must be outside MODEL_DIR.");
  }
}
export async function verifyExecutionAssets(modelDir: string, io: AssetIO = disk): Promise<string> {
  await checkTrustLocation(modelDir);
  const approval = semanticApprovalPath();
  if (!(await fs.lstat(approval)).isFile()) throw new Error("Semantic approval must be a regular file.");
  const approved = parseExecutionManifest(JSON.parse(await fs.readFile(approval, "utf8")));
  const actual = await captureExecutionManifest(modelDir, io);
  const identity = executionIdentity(approved);
  if (executionIdentity(actual) !== identity) throw new Error("Semantic execution assets differ from owner approval.");
  return identity;
}
/** Explicit owner/engineering command only. Normal Recall never calls this. */
export async function admitExecutionAssets(modelDir: string): Promise<string> {
  await fs.mkdir(path.dirname(semanticApprovalPath()), { recursive: true, mode: 0o700 });
  await checkTrustLocation(modelDir);
  const first = await captureExecutionManifest(modelDir);
  const second = await captureExecutionManifest(modelDir);
  const identity = executionIdentity(first);
  if (executionIdentity(second) !== identity) throw new Error("Semantic assets changed during admission.");
  const temporary = semanticApprovalPath() + ".tmp-" + randomUUID();
  try {
    await fs.writeFile(temporary, JSON.stringify(first, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, semanticApprovalPath());
  } finally { await fs.rm(temporary, { force: true }); }
  return identity;
}
