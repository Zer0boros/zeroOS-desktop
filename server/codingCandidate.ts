import type {VerifiedUndoPaths} from './codingUndoPaths.js';
import fs from "node:fs/promises";
import { constants, lstatSync, realpathSync } from "node:fs";
import {sameRepository,sameRoot} from './fsIdentity.js';
import type {RepositoryIdentity} from '../shared/contracts/scopedAccess.js';
import type {ManagedArea} from '../shared/contracts/managedCoding.js';
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { runCodingGit as codingGit } from "./codingGit.js";
import { ApplyHelper } from "./codingApplyHelper.js";
import {isWebsiteAsset,isWebsiteText,websitePathParts,WEBSITE_COPY_LIMITS,type WebsiteFile,type WebsiteSnapshot} from './codingWebsiteSnapshot.js';
// Full-tree inspection is also bounded: fail closed instead of omitting large,
// ignored, staged, assume-unchanged, or otherwise inconvenient file states.
export const CANDIDATE_LIMITS = Object.freeze({
  files: 10_000, treeBytes: 64 * 1024 * 1024, inspectedFileBytes: 8 * 1024 * 1024,
  textFileBytes: 256 * 1024, reviewBytes: 260_000,
});
type Image = Readonly<{ mode: "100644" | "100755"; text: string }>;
export type CodingCandidate = Readonly<{
  fingerprint: string;
  entries: readonly Readonly<{ path: string; before: Image | null; after: Image | null }>[];
  review: string;
}>;
type FileState = { mode: Image["mode"]; oid: string; bytes?: Buffer };
const hash = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

type Checkpoint = (() => Promise<void>) | undefined;
// Guard each new admission; closing an already-open resource is owned drain.
async function admit<T>(checkpoint: Checkpoint, operation: () => Promise<T>): Promise<T> {
  await checkpoint?.();
  return operation();
}
async function git(root: string, args: string[], checkpoint?: () => Promise<void>) {
  return (await admit(checkpoint, () => codingGit(root, args))).stdout;
}
function safeName(name: string) {
  // Do not normalize candidate names into a different approved path. Reject
  // names that cannot be represented unambiguously by the existing review UI.
  if (!name || name.startsWith("/") || name.includes("\\") || /[\x00-\x20\x7f-\x9f"']/u.test(name)
    || name.split("/").some(part => !part || part === "." || part === ".." || part === ".git")
    || Buffer.from(name).toString("utf8") !== name) throw new Error("Candidate contains an unsupported path.");
}
function mode(value: string): Image["mode"] {
  if (value !== "100644" && value !== "100755") throw new Error("Candidate contains a symlink, submodule or unsupported file mode.");
  return value;
}
// Run64 (Owner re-approved W3): primary-folder checks only may omit a verified
// untracked Finder .DS_Store. Never applied to a candidate worktree; never
// captured, reviewed, committed, seeded, deleted or modified.
export const FINDER_METADATA = Object.freeze({ name: ".DS_Store", maxBytes: 1024 * 1024 });
function finderRefusal(name: string, reason: string) {
  return new Error(`Finder metadata ${name} is ${reason} and cannot be ignored. ZER0 does not delete it; move it out of the project in Finder, then try again.`);
}
function finderHeader(bytes: Buffer) {
  if (bytes.length < 36 || bytes.readUInt32BE(0) !== 1 || bytes.toString("latin1", 4, 8) !== "Bud1") return false;
  const offset = bytes.readUInt32BE(8), size = bytes.readUInt32BE(12);
  return offset === bytes.readUInt32BE(16) && size > 0 && offset + 4 + size <= bytes.length;
}
function text(bytes: Buffer): string {
  if (bytes.length > CANDIDATE_LIMITS.textFileBytes) throw new Error("Candidate text file exceeds the scan limit.");
  const value = bytes.toString("utf8");
  if (!Buffer.from(value).equals(bytes) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(value)) {
    throw new Error("Candidate binary or unsupported text cannot receive a text secret scan.");
  }
  return value;
}
async function gitIdentity(root: string, checkpoint?: () => Promise<void>) {
  const head = (await git(root, ["rev-parse", "HEAD"], checkpoint)).toString("utf8").trim();
  const index = await git(root, ["ls-files", "--stage", "-z"], checkpoint);
  const indexFiles = new Map<string, { mode: Image["mode"]; oid: string }>();
  // Reject unmerged/index-only unsafe modes as well as final worktree modes.
  for (const entry of index.toString("utf8").split("\0").filter(Boolean)) {
    const match = entry.match(/^(\d+) ([a-f0-9]+) ([0-3])\t([\s\S]+)$/);
    if (!match || match[3] !== "0") throw new Error("Candidate index is unresolved or unsupported.");
    safeName(match[4]);
    indexFiles.set(match[4], { mode: mode(match[1]), oid: match[2] });
  }
  return { head, index: hash(index), indexFiles: [...indexFiles] };
}
async function rawTree(root: string, base: string, checkpoint?: () => Promise<void>) {
  if (!/^[a-f0-9]{40,64}$/.test(base)) throw new Error("Full base identity required.");
  const baseFiles = new Map<string, FileState>();
  const tree = await git(root, ["ls-tree", "-r", "-z", "--full-tree", base], checkpoint);
  if (!Buffer.from(tree.toString("utf8")).equals(tree)) throw new Error("Candidate tree has unsupported path encoding.");
  for (const row of tree.toString("utf8").split("\0").filter(Boolean)) {
    const match = row.match(/^(\d+) (blob|commit) ([a-f0-9]+)\t([\s\S]+)$/);
    if (!match) throw new Error("Unsupported candidate tree entry.");
    safeName(match[4]);
    baseFiles.set(match[4], { mode: mode(match[1]), oid: match[3] });
    if (baseFiles.size > CANDIDATE_LIMITS.files) throw new Error("Candidate tree inventory exceeds the capture limit.");
  }
  return baseFiles;
}

// Materialize only raw blobs. Never ask Git to convert working-tree content.
export async function materializeCodingBase(root: string, base: string, tree = base, checkpoint?: () => Promise<void>) {
  await checkpoint?.();
  if (await admit(checkpoint, () => fs.realpath(root)) !== path.resolve(root)) throw new Error("Candidate root is symlinked.");
  const files = await rawTree(root, tree, checkpoint);
  // The optional tree is generated with index-only patch interpretation. Only
  // the caller's owned candidate workspace is replaced, never a primary tree.
  if (tree !== base) {
    for (const name of await admit(checkpoint, () => fs.readdir(root))) {
      await checkpoint?.();
      if (name !== ".git") await admit(checkpoint, () => fs.rm(path.join(root, name), { recursive: true, force: true }));
    }
  }
  const inventory = await admit(checkpoint, () => fs.readdir(root));
  if (inventory.some(name => name !== ".git")) throw new Error("Materialization requires an empty owned workspace.");
  const algorithm = (await git(root, ["rev-parse", "--show-object-format"], checkpoint)).toString().trim();
  if (!["sha1", "sha256"].includes(algorithm)) throw new Error("Unsupported object format.");
  let total = 0;
  for (const [name, file] of files) {
    await checkpoint?.();
    const bytes = await git(root, ["cat-file", "blob", file.oid], checkpoint);
    total += bytes.length;
    if (bytes.length > CANDIDATE_LIMITS.inspectedFileBytes || total > CANDIDATE_LIMITS.treeBytes)
      throw new Error("Candidate base exceeds capture bounds.");
    if (createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest("hex") !== file.oid)
      throw new Error("Candidate base object identity mismatch.");
    const target = path.join(root, name);
    await checkpoint?.();
    await admit(checkpoint, () => fs.mkdir(path.dirname(target), { recursive: true }));
    if (await admit(checkpoint, () => fs.realpath(path.dirname(target))) !== path.dirname(target)) throw new Error("Unsafe materialization directory.");
    await checkpoint?.();
    await admit(checkpoint, () => fs.writeFile(target, bytes, { flag: "wx", mode: file.mode === "100755" ? 0o755 : 0o644 }));
    await checkpoint?.();
    await admit(checkpoint, () => fs.chmod(target, file.mode === "100755" ? 0o755 : 0o644));
  }
  // Index-only plumbing: no -u, no checkout, no filters.
  await checkpoint?.();
  await git(root, ["read-tree", base], checkpoint);
  if (tree === base) await assertCodingClean(root, base, checkpoint);
}

export async function assertCodingClean(root: string, base: string, checkpoint?: () => Promise<void>) {
  await clean(root, base, checkpoint, false);
}
/** Owner primary project folder only: tolerates a verified untracked Finder .DS_Store. */
export async function assertCodingPrimaryClean(root: string, base: string, checkpoint?: () => Promise<void>) {
  await clean(root, base, checkpoint, true);
}
async function clean(root: string, base: string, checkpoint: (() => Promise<void>) | undefined, primary: boolean) {
  const candidate = await capture(root, base, checkpoint, false, primary);
  if (candidate.entries.length) throw new Error("Primary repository must be completely clean before application or admission.");
  await assertCodingPrimaryIndex(root,base,checkpoint);
}
export async function assertCodingPrimaryIndex(root:string,base:string,checkpoint?:()=>Promise<void>) {
  const identity = await gitIdentity(root, checkpoint);
  const tree = await rawTree(root, base, checkpoint);
  if (identity.head !== base || identity.indexFiles.length !== tree.size || identity.indexFiles.some(([name, file]) =>
    tree.get(name)?.oid !== file.oid || tree.get(name)?.mode !== file.mode)) {
    throw new Error("Primary repository index must be clean before application or admission.");
  }
}

async function snapshot(root: string, base: string, checkpoint?: () => Promise<void>, privateFiles = false, primary = false) {
  const identity = await gitIdentity(root, checkpoint);
  if (identity.head !== base) throw new Error("Candidate HEAD changed from its task base.");
  const algorithm = (await git(root, ["rev-parse", "--show-object-format"], checkpoint)).toString("utf8").trim();
  if (!["sha1", "sha256"].includes(algorithm)) throw new Error("Unsupported candidate object format.");
  const baseFiles = await rawTree(root, base, checkpoint);
  const current = new Map<string, FileState>();
  const tracked = new Set([...baseFiles.keys(), ...identity.indexFiles.map(([name]) => name)]);
  let count = 0; let total = 0;
  async function walk(directory: string, relative: string) {
    const dirStat = await admit(checkpoint, () => fs.lstat(directory));
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || await admit(checkpoint, () => fs.realpath(directory)) !== directory) {
      throw new Error("Candidate has a symlinked directory.");
    }
    const dir = await admit(checkpoint, () => fs.opendir(directory));
    try {
      for (;;) {
        const entry = await admit(checkpoint, () => dir.read());
        if (!entry) break;
        if (!relative && entry.name === ".git") continue; // Owned worktree metadata, not candidate content.
        if (++count > CANDIDATE_LIMITS.files) throw new Error("Candidate tree inventory exceeds the capture limit.");
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        safeName(rel);
        const full = path.join(directory, entry.name);
        const stat = await admit(checkpoint, () => fs.lstat(full));
        const finder = primary && entry.name === FINDER_METADATA.name && !stat.isDirectory() && !tracked.has(rel);
        if (finder) {
          const reason = stat.isSymbolicLink() ? "a symlink" : !stat.isFile() || (stat.mode & 0o7000) ? "not an ordinary file"
            : stat.nlink !== 1 ? "hard-linked" : stat.size > FINDER_METADATA.maxBytes ? "larger than 1 MiB" : null;
          if (reason) throw finderRefusal(rel, reason);
        }
        if (stat.isSymbolicLink()) throw new Error("Candidate contains a symlink; text review is unsupported.");
        if (stat.isDirectory()) { await walk(full, rel); continue; }
        if (!stat.isFile() || (stat.mode & 0o7000)) throw new Error("Candidate contains an unsupported file mode.");
        if (privateFiles && stat.nlink !== 1) throw new Error("Candidate contains a linked file; retained inspection is unsupported.");
        if (stat.size > CANDIDATE_LIMITS.inspectedFileBytes || total + stat.size > CANDIDATE_LIMITS.treeBytes) {
          throw new Error("Candidate tree content exceeds the capture limit.");
        }
        const handle = await admit(checkpoint, () => fs.open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
        let bytes: Buffer;
        try {
          const opened = await admit(checkpoint, () => handle.stat());
          if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size || privateFiles && opened.nlink !== 1) {
            throw new Error("Candidate changed during capture.");
          }
          // A growing file cannot make readFile allocate without a bound.
          const buffer = Buffer.alloc(stat.size + 1);
          let length = 0;
          while (length < buffer.length) {
            const { bytesRead } = await admit(checkpoint, () => handle.read(buffer, length, buffer.length - length, length));
            if (!bytesRead) break;
            length += bytesRead;
          }
          bytes = buffer.subarray(0, length);
          const after = await admit(checkpoint, () => handle.stat());
          const named = await admit(checkpoint, () => fs.lstat(full));
          if (length !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs
            || named.ino !== stat.ino || named.dev !== stat.dev || named.mode !== stat.mode
            || privateFiles && (after.nlink !== 1 || named.nlink !== 1)
            || await admit(checkpoint, () => fs.realpath(directory)) !== directory) throw new Error("Candidate changed during capture.");
        } finally { await handle.close(); }
        total += bytes.length;
        if (finder) {
          if (!finderHeader(bytes)) throw finderRefusal(rel, "not a valid Finder file");
          continue; // Verified Finder metadata is outside the primary snapshot.
        }
        const oid = createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
        current.set(rel, { mode: stat.mode & 0o111 ? "100755" : "100644", oid, bytes });
      }
    } finally { await dir.close(); }
    const final = await admit(checkpoint, () => fs.lstat(directory));
    if (dirStat.ino !== final.ino || dirStat.mtimeMs !== final.mtimeMs || dirStat.ctimeMs !== final.ctimeMs) {
      throw new Error("Candidate inventory changed during capture.");
    }
  }
  await walk(root, "");
  // A staged intermediate image different from both HEAD and the worktree
  // would introduce a third, unreviewed version. Refuse that ambiguity.
  for (const [name, staged] of identity.indexFiles) {
    const old = baseFiles.get(name); const final = current.get(name);
    const matches = (file: FileState | undefined) => file?.oid === staged.oid && file.mode === staged.mode;
    if (!matches(old) && !matches(final)) throw new Error("Candidate index contains a different unreviewed image.");
  }
  let retainedTextBytes = 0;
  const entries: CodingCandidate["entries"][number][] = [];
  for (const name of [...new Set([...baseFiles.keys(), ...current.keys()])].sort()) {
    const before = baseFiles.get(name); const after = current.get(name);
    if (before?.oid === after?.oid && before?.mode === after?.mode) continue;
    const oldBytes = before ? await git(root, ["cat-file", "blob", before.oid], checkpoint) : null;
    if (oldBytes && createHash(algorithm).update(`blob ${oldBytes.length}\0`).update(oldBytes).digest("hex") !== before!.oid) {
      throw new Error("Candidate base object content does not match its identity.");
    }
    if ((oldBytes?.length ?? 0) > CANDIDATE_LIMITS.textFileBytes || (after?.bytes?.length ?? 0) > CANDIDATE_LIMITS.textFileBytes) {
      throw new Error("Candidate text file exceeds the scan limit.");
    }
    retainedTextBytes += (oldBytes?.length ?? 0) + (after?.bytes?.length ?? 0);
    if (retainedTextBytes > CANDIDATE_LIMITS.reviewBytes) throw new Error("Complete candidate review exceeds the capture limit; nothing was truncated.");
    entries.push(Object.freeze({ path: name,
      before: before && oldBytes ? Object.freeze({ mode: before.mode, text: text(oldBytes) }) : null,
      after: after ? Object.freeze({ mode: after.mode, text: text(after.bytes!) }) : null,
    }));
  }
  const end = await gitIdentity(root, checkpoint);
  if (JSON.stringify(identity) !== JSON.stringify(end)) throw new Error("Candidate index or HEAD changed during capture.");
  const fingerprint = hash(JSON.stringify({ identity, files: [...current].map(([name, file]) => [name, file.mode, file.oid]).sort() }));
  return { entries: Object.freeze(entries), fingerprint };
}
function lines(value: string, prefix: string) {
  if (!value) return "";
  const terminated = value.endsWith("\n");
  const rows = value.split("\n");
  if (terminated) rows.pop();
  return rows.map(row => `${prefix}${row}\n`).join("") + (terminated ? "" : "\\ No newline at end of file\n");
}
function lineCount(value: string) { return value ? value.split("\n").length - (value.endsWith("\n") ? 1 : 0) : 0; }
function render(entries: CodingCandidate["entries"]) {
  let review = "";
  for (const entry of entries) {
    const { path: name, before, after } = entry;
    review += `diff --git a/${name} b/${name}\n`;
    if (!before) review += `new file mode ${after!.mode}\n`;
    else if (!after) review += `deleted file mode ${before.mode}\n`;
    else if (before.mode !== after.mode) review += `old mode ${before.mode}\nnew mode ${after.mode}\n`;
    // Full before/after content, including mode-only changes. Renames are a
    // lossless delete/add pair; no similarity heuristic hides either path.
    const oldCount = lineCount(before?.text ?? ""); const newCount = lineCount(after?.text ?? "");
    review += `--- ${before ? `a/${name}` : "/dev/null"}\n+++ ${after ? `b/${name}` : "/dev/null"}\n`;
    review += `@@ -${oldCount ? 1 : 0},${oldCount} +${newCount ? 1 : 0},${newCount} @@\n`;
    review += lines(before?.text ?? "", "-") + lines(after?.text ?? "", "+");
    if (Buffer.byteLength(review) > CANDIDATE_LIMITS.reviewBytes) throw new Error("Complete candidate review exceeds the capture limit; nothing was truncated.");
  }
  return review;
}

export async function captureCodingCandidate(rootPath: string, base: string, checkpoint?: () => Promise<void>, privateFiles = false): Promise<CodingCandidate> {
  return capture(rootPath, base, checkpoint, privateFiles, false);
}
/** Owner primary project folder only (applied/saved output); never a candidate worktree. */
export async function captureCodingPrimary(rootPath: string, base: string, checkpoint?: () => Promise<void>, privateFiles = false): Promise<CodingCandidate> {
  return capture(rootPath, base, checkpoint, privateFiles, true);
}
async function capture(rootPath: string, base: string, checkpoint: (() => Promise<void>) | undefined, privateFiles: boolean, primary: boolean): Promise<CodingCandidate> {
  if (!/^[a-f0-9]{40,64}$/.test(base)) throw new Error("Candidate requires a full task base identity.");
  const root = await admit(checkpoint, () => fs.realpath(rootPath));
  if (root !== path.resolve(rootPath)) throw new Error("Candidate worktree root is symlinked; capture is unsupported.");
  const first = await snapshot(root, base, checkpoint, privateFiles, primary);
  const review = render(first.entries);
  const second = await snapshot(root, base, checkpoint, privateFiles, primary);
  if (first.fingerprint !== second.fingerprint || JSON.stringify(first.entries) !== JSON.stringify(second.entries)) {
    throw new Error("Candidate changed during capture; recapture is required.");
  }
  await checkpoint?.();
  return Object.freeze({ ...first, review });
}

const secretPatterns=[/AKIA[0-9A-Z]{16}/, /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /(?:password|passwd|api[_-]?key|secret)\s*[:=]\s*["'][^"'\n]{6,}["']/i];
function hasCodingSourceSecret(value:string){return secretPatterns.some(pattern=>pattern.test(value));}

export function inspectCodingCandidate(candidate: CodingCandidate, allowed: (name: string) => boolean) {
  if (!candidate.entries.length) throw new Error("Generated patch produced no candidate changes.");
  for (const entry of candidate.entries) {
    if (!allowed(entry.path)) throw new Error("Captured candidate changed an unapproved path.");
  }
  const secretFree = !candidate.entries.some(entry => [entry.before, entry.after].some(image =>
    image && hasCodingSourceSecret(image.text)));
  // The caller passes this same immutable object to checks and review; no
  // independent diff or truncated substitute can enter the review path.
  return Object.freeze({ candidate, secretFree });
}

export async function confirmCodingCandidate(root: string, base: string, candidate: CodingCandidate, checkpoint?: () => Promise<void>) {
  const current = await captureCodingCandidate(root, base, checkpoint);
  await checkpoint?.();
  if (current.fingerprint !== candidate.fingerprint || current.review !== candidate.review) {
    throw new Error("Candidate changed after validation; recapture and validation are required.");
  }
}

// Persistence/application reuse the captured before/after images, not a second
// patch artifact. Parse defensively when loading a durable approval record.
export function persistedCodingCandidate(value: unknown): CodingCandidate {
  if (!value || typeof value !== "object") throw new Error("Candidate binding is missing.");
  const input = value as CodingCandidate;
  if (!/^[a-f0-9]{64}$/.test(input.fingerprint) || !Array.isArray(input.entries)
    || !input.entries.length || input.entries.length > CANDIDATE_LIMITS.files) throw new Error("Invalid bound candidate identity.");
  let last = ""; let total = 0;
  const entries = input.entries.map(entry => {
    if (!entry || typeof entry.path !== "string") throw new Error("Invalid bound candidate path.");
    safeName(entry.path);
    if (entry.path <= last) throw new Error("Bound candidate paths are not unique and ordered.");
    last = entry.path;
    const image = (part: Image | null) => {
      if (part === null) return null;
      if (!part || typeof part.text !== "string") throw new Error("Invalid bound candidate image.");
      const bytes = Buffer.from(part.text);
      total += bytes.length;
      if (total > CANDIDATE_LIMITS.reviewBytes || text(bytes) !== part.text) throw new Error("Invalid bound candidate text.");
      return Object.freeze({ mode: mode(part.mode), text: part.text });
    };
    const before = image(entry.before); const after = image(entry.after);
    if (!before && !after || JSON.stringify(before) === JSON.stringify(after)) throw new Error("Bound candidate has no change.");
    return Object.freeze({ path: entry.path, before, after });
  });
  const review = render(entries);
  if (review !== input.review) throw new Error("Bound candidate review differs from its content.");
  return Object.freeze({ fingerprint: input.fingerprint, entries: Object.freeze(entries), review });
}

export function codingCandidateContentDigest(candidate: Pick<CodingCandidate, 'entries'>) {
  return hash(JSON.stringify(candidate.entries));
}

/** Reduce a verified draft by exact whole-file paths. The fingerprint still identifies the retained worktree. */
export function selectCodingCandidateFiles(candidate: CodingCandidate, requested: unknown): CodingCandidate {
  if (!Array.isArray(requested) || !requested.length || requested.length > candidate.entries.length
    || requested.some(name => typeof name !== "string")) throw new Error("Select at least one changed file.");
  const paths = new Set<string>(requested);
  const entries = candidate.entries.filter(entry => paths.has(entry.path));
  if (paths.size !== requested.length || entries.length !== paths.size) throw new Error("Selected changes do not match the reviewed files.");
  if (entries.length === candidate.entries.length) return candidate;
  return Object.freeze({ fingerprint: candidate.fingerprint, entries: Object.freeze(entries), review: render(entries) });
}

// Apply only the immutable before/after images already used for review. No
// patch reparsing, Git apply, index update, attribute lookup or conversion.
/** `fence` (optional, synchronous) runs immediately before each primary mutation. */
/** 217 #65: `directories` (optional) records the exact mode of every folder this call removes and gives each folder it
 * recreates its recorded mode, so a Cancel or revert that passes the same map restores folder modes exactly. */
/** 217 #65 SA LOW-2: 'files' (optional) records the exact permission bits of every existing file this call replaces or
 * deletes; a later call with the same map gives such a file its recorded bits back, so Cancel/revert restores file modes exactly. */
type WriteId={dev:number;ino:number};
export type ApplyWrites = {
  created?: Map<string,{root:WriteId;parents:{op:"enter";name:string;id:WriteId}[];id:WriteId}>;
  fileModes:Map<string,number>;
  appliedFileModes:Map<string,number>;
  identities: Map<string,string>;
  completed: Set<string>;
  protectedDepths: Map<string,number>;
};
// Git cannot account for empty directories. Restore only our own held and still empty entries.
export async function retireCancelledFolders(root:string,writes:ApplyWrites,guard:()=>void) {
  if(!writes.created)return;
  for(const [key,receipt] of [...writes.created].reverse()){
    const present=await fs.lstat(path.join(root,key)).catch(e=>{
      if(e.code!=="ENOENT")throw e;
      return null;
    });
    if(!present)continue; // An inverse file operation already removed it.
    if(!present.isDirectory()||present.dev!==receipt.id.dev||present.ino!==receipt.id.ino)
      throw new Error("Cancelled folder changed.");
    guard();
    const helper=await ApplyHelper.open(root,receipt.root,guard);
    try{
      await helper.run([...receipt.parents,{op:"rmdir",name:path.basename(key),id:receipt.id}]);
    }finally{await helper.close();}
  }
}
export async function applyCodingCandidate(root: string, input: CodingCandidate, check: boolean, fence?: () => void, directories?: Map<string, number>, files?: Map<string, number>, undoPaths?: VerifiedUndoPaths, writes?: ApplyWrites) {
  const candidate = persistedCodingCandidate(input);
  if (await fs.realpath(root) !== path.resolve(root)) throw new Error("Application root is symlinked.");
  const deleted = new Set(candidate.entries.filter(entry => entry.before && !entry.after).map(entry => entry.path));
  const stat = async (file: string) => fs.lstat(file).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const base = path.resolve(root);
  // Carry the authenticated Apply identities into the helper's own preconditions.
  // A matching replacement observed between these two stages is still a replacement.
  const recorded = undoPaths && new Map(undoPaths.identities);
  function assertRecorded(location:string, value:Awaited<ReturnType<typeof fs.lstat>>) {
    if (!recorded) return;
    const key = path.relative(base,location).split(path.sep).join("/");
    const expected = recorded.get(key);
    if (expected !== [value.dev,value.ino,value.isDirectory()?'d':'f'].join('/'))
      throw new Error("Application path changed after Undo verification.");
  }
  async function canonicalParent(directory: string) {
    const value = await fs.lstat(directory);
    assertRecorded(directory,value);
    if ((directory !== base && !directory.startsWith(base + path.sep)) || !value.isDirectory() || value.isSymbolicLink()
      || await fs.realpath(directory) !== directory) throw new Error("Application parent is not a canonical directory.");
    return value;
  }
  // 217 #65 (CR): every folder mutation pins its folder and parent and re-checks both after the fence.
  async function same(directory: string, pinned: { dev: number; ino: number }) {
    const now = await canonicalParent(directory).catch(() => null);
    if (!now || now.dev !== pinned.dev || now.ino !== pinned.ino) throw new Error("Application parent changed during the write.");
  }
  const relative = (directory: string) => path.relative(base, directory).split(path.sep).join("/");
  type Identity = { dev: number; ino: number };
  const identityOf = (value: Identity): Identity => ({ dev: value.dev, ino: value.ino });
  const matches = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino;
  // 217 #65 (Coordinator and SA design): Node has no directory-handle calls, so every unlink, rmdir, mkdir and final
  // placement goes through the Apply helper (codingApplyHelper.ts/.mjs), a child process that holds each folder as its
  // working directory (checked against the pinned root and, one level at a time, against each folder and its parent)
  // and acts only on single names inside it. Nothing is moved through a shared folder, so nothing can be stranded.
  /** The helper route to a folder: one 'enter' per level, each with the (dev, ino) pinned here. */
  async function route(directory: string) {
    const steps: { op: "enter"; name: string; id: Identity; mode: number }[] = [];
    let current = base;
    for (const name of relative(directory).split("/").filter(Boolean)) {
      current = path.join(current, name);
      const value = await canonicalParent(current);
      steps.push({ op: "enter", name, id: identityOf(value), mode: value.mode & 0o7777 });
    }
    return steps;
  }
  const enterSteps = (steps: Awaited<ReturnType<typeof route>>) => steps.map(({ op, name, id }) => ({ op, name, id }));
  let helper: ApplyHelper | null = null;
  // Check the same route passed to the helper before creating a child or placing a file.
  function verifyCreatedParents(target: string, parents: {id: Identity}[], complete: boolean) {
    if (!writes) return;
    const keep = writes.protectedDepths.get(target);
    if (keep === undefined || keep < 0 || (complete && keep > parents.length))
      throw new Error("Missing parent depth.");
    if (!complete && parents.length < keep) throw new Error("A retained folder disappeared during Apply.");
    const parts = target.split("/");
    for (let i = keep; i < parents.length; i++) {
      const made = writes.created?.get(parts.slice(0, i + 1).join("/"));
      if (!made || !matches(parents[i].id, made.id)) throw new Error("A different folder appeared during Apply.");
    }
  }
  async function ensureDirectory(directory: string, target: string) {
    let current = base;
    for (const part of relative(directory).split("/").filter(Boolean)) {
      const child = path.join(current, part);
      if (await stat(child)) { await canonicalParent(child); current = child; continue; }
      await same(current, await canonicalParent(current));
      const parentRoute=enterSteps(await route(current));
      verifyCreatedParents(target, parentRoute, false);
      const results = await helper!.run([...parentRoute, { op: "mkdir", name: part, mode: directories?.get(relative(child)) }]);
      if (recorded || writes) {
        const made = results.at(-1);
        if (made?.op !== 'mkdir' || !made.id) throw new Error("Missing restored directory identity.");
        if(writes)(writes.created??=new Map()).set(relative(child),{root:rootId,parents:parentRoute,id:made.id});
        recorded?.set(relative(child), [made.id.dev,made.id.ino,'d'].join('/'));
      }
      current = child;
    }
  }
  async function parents(name: string, preparing: boolean) {
    const parts = name.split("/"); parts.pop();
    let rel = ""; let deletedParent = false;
    for (const part of parts) {
      rel = rel ? `${rel}/${part}` : part;
      if (deletedParent) continue;
      const full = path.join(root, rel); const value = await stat(full);
      if (!value) continue;
      if (preparing && deleted.has(rel) && value.isFile()) { deletedParent = true; continue; }
      if (!value.isDirectory() || value.isSymbolicLink() || await fs.realpath(full) !== full)
        throw new Error("Application parent is not a canonical directory.");
    }
  }
  // Directory-to-file transitions are possible only if every current leaf is
  // an explicitly approved deletion. The preceding complete-clean preflight
  // includes ignored/untracked files; this check does not silently remove them.
  let visited = 0;
  async function removableDirectory(directory: string, relative: string) {
    for (const name of await fs.readdir(directory)) {
      if (++visited > CANDIDATE_LIMITS.files) throw new Error("Application directory exceeds candidate bounds.");
      const rel = `${relative}/${name}`; const full = path.join(directory, name); const value = await fs.lstat(full);
      if (value.isDirectory() && !value.isSymbolicLink()) await removableDirectory(full, rel);
      else if (!value.isFile() || !deleted.has(rel)) throw new Error("Application addition would replace unapproved content.");
    }
  }
  async function verifyBefore(name: string, before: Image | null, preparing: boolean): Promise<(Identity & { text: string; mode: number }) | null> {
    await parents(name, preparing);
    const full = path.join(root, name);
    // A file parent explicitly scheduled for deletion can become a directory.
    const value = await stat(full).catch(error => {
      if (preparing && !before && error.code === "ENOTDIR"
        && [...deleted].some(rel => name.startsWith(`${rel}/`))) return null;
      throw error;
    });
    if (value) assertRecorded(full,value);
    if (!before) {
      if (preparing && value?.isDirectory() && !value.isSymbolicLink()) {
        if(writes)throw new Error("Cannot replace an existing folder with a file. Choose a different file name.");
        await removableDirectory(full, name); return null;
      }
      if (value) throw new Error("Application addition already exists.");
      return null;
    }
    if (!value?.isFile() || value.isSymbolicLink() || (value.mode & 0o7000)
      || (value.mode & 0o111 ? "100755" : "100644") !== before.mode
      || value.size !== Buffer.byteLength(before.text)) throw new Error("Application before-image changed.");
    const handle = await fs.open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.ino !== value.ino || opened.dev !== value.dev) throw new Error("Application before-image changed.");
      const modes=undoPaths?.appliedFileModes ?? writes?.fileModes;
      if(modes && modes.get(name)!==(opened.mode & 0o7777)) throw new Error("Application file permissions changed.");
      const bytes = Buffer.alloc(Buffer.byteLength(before.text) + 1);
      let length = 0;
      while (length < bytes.length) {
        const read = await handle.read(bytes, length, bytes.length - length, length);
        if (!read.bytesRead) break;
        length += read.bytesRead;
      }
      if (!bytes.subarray(0, length).equals(Buffer.from(before.text))) throw new Error("Application before-image changed.");
      return { dev: opened.dev, ino: opened.ino, text: before.text, mode: value.mode };
    } finally { await handle.close(); }
  }
  for (const entry of candidate.entries) await verifyBefore(entry.path, entry.before, true);
  if (check) return;
  async function removeEmpty(directory: string) {
    const pinned = await canonicalParent(directory);
    for (const name of await fs.readdir(directory)) {
      if (++visited > CANDIDATE_LIMITS.files) throw new Error("Application directory exceeds candidate bounds.");
      const child = path.join(directory, name); const value = await fs.lstat(child);
      if (!value.isDirectory() || value.isSymbolicLink()) throw new Error("Application directory changed.");
      await removeEmpty(child);
    }
    // The helper re-checks this folder's own (dev, ino) inside its held parent immediately before rmdir.
    await helper!.run([...enterSteps(await route(path.dirname(directory))), { op: "rmdir", name: path.basename(directory), id: identityOf(pinned) }]);
    directories?.set(relative(directory), pinned.mode & 0o7777);
  }
  const rootId=identityOf(await canonicalParent(base));
  helper = await ApplyHelper.open(base, rootId, fence);
  function report(name:string, levels:Awaited<ReturnType<typeof route>>, file?:Identity) {
    if(!writes)return;
    let key="";
    function pin(id:Identity,kind:string){
      const value=[id.dev,id.ino,kind].join("/");
      if(writes!.identities.has(key)&&writes!.identities.get(key)!==value)throw new Error("Application path changed.");
      writes!.identities.set(key,value);
    }
    pin(rootId,"d");
    for(const level of levels){key=key?key+"/"+level.name:level.name;pin(level.id,"d");}
    if(file){key=name;pin(file,"f");}
    writes.completed.add(name);
  }
  try {
    for (const entry of candidate.entries.filter(entry => !entry.after)) {
      const identity = await verifyBefore(entry.path, entry.before, false);
      const target = path.join(base, entry.path), directory = path.dirname(target);
      await canonicalParent(directory);
      const prior = await fs.lstat(target);
      if (!identity || !matches(prior, identity)) throw new Error("Application before-image changed.");
      if (files && !files.has(entry.path)) files.set(entry.path, prior.mode & 0o777);
      // One request: the file is deleted in its held folder, then each emptied folder is removed on the way up
      // (chdir('..') checked against the saved parent; a folder that is not empty ends the climb).
      const levels = await route(directory);
      // Go back may prune only the suffix created by this Apply.
      const keep = undoPaths ? undoPaths.protectedDepths.get(entry.path) : writes ? levels.length : 0;
      if (keep === undefined || keep < 0 || keep > levels.length) throw new Error("Missing folder identity.");
      const climb = levels.slice(keep).reverse().flatMap(level => [{ op: "up" as const }, { op: "rmdir" as const, name: level.name, id: level.id, ifEmpty: true }]);
      const results = await helper.run([...enterSteps(levels), { op: "unlink", name: path.basename(target), id: identity }, ...climb]);
      report(entry.path,levels);
      const removed = results.filter(result => result.op === "rmdir" && !result.notEmpty).length;
      for (let k = 0; k < removed; k++) {
        const at = levels.length - 1 - k;
        directories?.set(levels.slice(0, at + 1).map(step => step.name).join("/"), levels[at].mode);
      }
    }
    visited = 0;
    for (const entry of candidate.entries.filter(entry => entry.after)) {
      const full = path.join(root, entry.path);
      await parents(entry.path, false);
      if (!entry.before && (await stat(full))?.isDirectory()) {
        if(writes)throw new Error("Cannot replace an existing folder with a file.");
        fence?.(); await removeEmpty(full);
      }
      const identity = await verifyBefore(entry.path, entry.before, false);
      await ensureDirectory(path.dirname(full), entry.path);
      await parents(entry.path, false);
      const directory = path.dirname(full);
      await canonicalParent(directory);
      const existing = entry.before ? await fs.lstat(full) : null;
      if (existing && (!identity || !matches(existing, identity))) throw new Error("Application before-image changed.");
      // 217 #65: a modified file keeps its exact permission bits unless the approved change flips the
      // executable bit, so Apply never widens a private file and a Cancel restore is exact.
      // 217 #65 SA LOW-2: an exec-bit flip changes only the exec bits (0600 -> 0700, 0750 -> 0640); a file recorded in 'files'
      // by an earlier call of this operation gets its exact recorded bits back when they match the approved exec state.
      const recorded = files?.get(entry.path), wantsExec = entry.after!.mode === "100755";
      let permissions: number;
      if (recorded !== undefined && Boolean(recorded & 0o111) === wantsExec) permissions = recorded;
      else if (!existing) permissions = wantsExec ? 0o755 : 0o644;
      else {
        const bits = existing.mode & 0o777;
        permissions = !wantsExec ? bits & ~0o111 : bits & 0o111 ? bits : bits | (((bits & 0o444) >> 2) || 0o100);
      }
      if (existing && files && !files.has(entry.path)) files.set(entry.path, existing.mode & 0o777);
      // The temporary file is made in the same held folder; a new file is linked into place (never replacing a name),
      // a modified file replaces only its verified before-image there.
      const placement = await route(directory);
      verifyCreatedParents(entry.path, placement, true);
      const published = await helper.run([...enterSteps(placement), { op: "place", temp: ".zeroos-apply-" + randomUUID(), name: path.basename(full),
        mode: permissions, text: entry.after!.text, old: identity }]);
      const result=published.at(-1);
      if(result?.op!=="place"||!result.id)throw new Error("Missing writer identity.");
      writes?.appliedFileModes.set(entry.path,permissions);
      report(entry.path,placement,result.id);
    }
  } finally { await helper.close(); }
}

/** Pin ZER0's generated primary and its own Git directory for this operation. */
export function captureManagedRepositoryFence(repository:RepositoryIdentity,area?:Pick<ManagedArea,'path'|'dev'|'ino'|'volume'>){
 const observe=(directory:string)=>{
  const stat=lstatSync(directory);
  if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(directory)!==directory)throw new Error('Managed folder identity changed.');
  return {path:directory,dev:stat.dev,ino:stat.ino};
 };
 if(repository.commonPath!==path.join(repository.path,'.git')||(area&&area.path!==path.dirname(repository.path)))throw new Error('Managed Git or folder location changed.');
 const parent=observe(path.dirname(repository.path)),root=observe(repository.path),gitDirectory=observe(repository.commonPath);
 if(!sameRepository(repository,root,gitDirectory)||(area&&!sameRoot(area,parent)))throw new Error('Managed folder identity changed.');
 return ()=>{
  for(const recorded of [parent,root,gitDirectory]){
   const now=observe(recorded.path);
   if(recorded.dev!==now.dev||recorded.ino!==now.ino)throw new Error('Managed folder identity changed.');
  }
 };
}

export async function codingRepositoryIdentity(root: string, checkpoint?: () => Promise<void>) {
  const canonical = await admit(checkpoint, () => fs.realpath(root));
  if (canonical !== path.resolve(root)) throw new Error("Approved repository path is no longer canonical.");
  const top = (await git(root, ["rev-parse", "--show-toplevel"], checkpoint)).toString("utf8").trim();
  if (await admit(checkpoint, () => fs.realpath(top)) !== canonical) throw new Error("Git repository routing differs from the approved path.");
  const common = (await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], checkpoint)).toString("utf8").trim();
  const commonPath = await admit(checkpoint, () => fs.realpath(common));
  const repository = await admit(checkpoint, () => fs.stat(canonical)); const metadata = await admit(checkpoint, () => fs.stat(commonPath));
  await checkpoint?.();
  return { path: canonical, device: repository.dev, inode: repository.ino,
    commonPath, commonDevice: metadata.dev, commonInode: metadata.ino };
}

/** Inert v1 finding metadata shared by scanner and historical shape validation. */
export const SECURITY_FINDING_DETAILS = Object.freeze({
  'aws-access-key': 'AWS access-key-shaped text present.',
  'private-key': 'Private-key header present.',
  'secret-assignment': 'Quoted secret-shaped assignment present.',
});

/** Pure advisory check seam; no tool, process, filesystem or authority object. */
export async function inspectSecuritySnapshot(input: CodingCandidate, signal: AbortSignal): Promise<{
  checkSetVersion: 1; coverage: { entries: number; images: number };
  findings: { ruleId: 'aws-access-key' | 'private-key' | 'secret-assignment'; path: string;
    side: 'before' | 'after'; line: number; severity: 'warning'; detail: string }[];
}> {
  const check = () => { if (signal.aborted) throw new Error('Security snapshot inspection cancelled.'); };
  check();
  if (Buffer.byteLength(JSON.stringify(input)) > 64 * 1024) throw new Error('Security snapshot exceeds inspection bound.');
  const candidate = persistedCodingCandidate(input);
  const rules = [
    { ruleId: 'aws-access-key' as const, pattern: /AKIA[0-9A-Z]{16}/g, detail: SECURITY_FINDING_DETAILS['aws-access-key'] },
    { ruleId: 'private-key' as const, pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, detail: SECURITY_FINDING_DETAILS['private-key'] },
    { ruleId: 'secret-assignment' as const, pattern: /(?:password|passwd|api[_-]?key|secret)\s*[:=]\s*["'][^"'\n]{6,}["']/gi, detail: SECURITY_FINDING_DETAILS['secret-assignment'] },
  ];
  const findings: Awaited<ReturnType<typeof inspectSecuritySnapshot>>['findings'] = [];
  let images = 0;
  for (const entry of candidate.entries) for (const side of ['before', 'after'] as const) {
    check(); const image = entry[side]; if (!image) continue;
    images++;
    for (const rule of rules) {
      await new Promise<void>(resolve => setImmediate(resolve)); check();
      rule.pattern.lastIndex = 0;
      for (const match of image.text.matchAll(rule.pattern)) {
        check();
        if (findings.length === 16) throw new Error('Security findings exceed the 16-finding bound; no partial result.');
        findings.push({ ruleId: rule.ruleId, path: entry.path, side, line: image.text.slice(0, match.index).split('\n').length,
          severity: 'warning', detail: rule.detail });
      }
    }
  }
  check();
  findings.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.side !== b.side ? (a.side === 'before' ? -1 : 1)
    : a.line - b.line || (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0));
  return { checkSetVersion: 1, coverage: { entries: candidate.entries.length, images }, findings };
}

/** Complete approved app image and its optional managed entry, with no working-tree discovery. */
export type CodingSeedFile=Readonly<{path:string;mode:Image['mode'];text:string}>;
export function codingSeedFilesDigest(files:readonly CodingSeedFile[]){return hash(JSON.stringify(files));}
export function candidateBetweenSeedFiles(before:readonly CodingSeedFile[],after:readonly CodingSeedFile[]):CodingCandidate{
 const left=new Map(before.map(f=>[f.path,f])),right=new Map(after.map(f=>[f.path,f]));
 const image=(f:CodingSeedFile|undefined):Image|null=>f?{mode:f.mode,text:f.text}:null;
 const entries=[...new Set([...left.keys(),...right.keys()])].sort().flatMap(name=>{
  const a=image(left.get(name)),b=image(right.get(name));return JSON.stringify(a)===JSON.stringify(b)?[]:[{path:name,before:a,after:b}];
 });
 return persistedCodingCandidate({fingerprint:hash(JSON.stringify(entries)),entries,review:render(entries)});
}
export async function readCodingSeedFiles(root:string,base:string,candidate:CodingCandidate|undefined,allowed:(name:string)=>boolean,
 checkpoint?:()=>Promise<void>,managedRootEntry?:'index.html'):Promise<CodingSeedFile[]>{
 const inventory=await rawTree(root,base,checkpoint),files=new Map<string,CodingSeedFile>();
 const seedPath=(name:string)=>name.startsWith('app/')||name===managedRootEntry;
 for(const [name,file] of inventory){
  if(!seedPath(name))continue;
  if(!allowed(name))throw new Error('Seed contains an unapproved app path.');
  const bytes=await git(root,['cat-file','blob',file.oid],checkpoint);
  const oid=createHash(file.oid.length===40?'sha1':'sha256').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  if(oid!==file.oid)throw new Error('App base object content does not match its identity.');
  files.set(name,{path:name,mode:file.mode,text:text(bytes)});
 }
 for(const entry of candidate?.entries??[]){
  if(!seedPath(entry.path)||!allowed(entry.path))throw new Error('Seed contains an unapproved path.');
  if(entry.after)files.set(entry.path,{path:entry.path,...entry.after});else files.delete(entry.path);
 }
 const result=[...files.values()].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 if(!result.length||result.length>CANDIDATE_LIMITS.files)throw new Error('Seed file inventory is empty or exceeds bounds.');
 const full=candidateBetweenSeedFiles([],result);
 if(!inspectCodingCandidate(full,allowed).secretFree)throw new Error('Seed secret screening refused.');
 await checkpoint?.();return result;
}

/** The caller already verified this exact result. Only immutable base objects and its accepted after-images enter. */
export async function readCodingWebsiteSnapshot(root:string,base:string,candidate:CodingCandidate,entry:string,
 allowed:(name:string)=>boolean,checkpoint:()=>Promise<void>):Promise<WebsiteSnapshot>{
 if(entry!=='app/index.html'&&entry!=='index.html')throw Error('The verified website entry is unavailable.');
 const folder=entry==='app/index.html'?'app/':'';
 // A legacy root index has no dedicated output folder. Export its entry alone.
 const include=(name:string)=>(folder?name.startsWith(folder):name===entry)&&isWebsiteAsset(name)&&allowed(name);
 const baseFiles=folder?await rawTree(root,base,checkpoint):new Map<string,FileState>();
 const changes=new Map(candidate.entries.map(change=>[change.path,change.after]));
 const names=[...new Set([...baseFiles.keys(),...changes.keys()])].filter(name=>include(name)&&changes.get(name)!==null).sort();
 if(!names.includes(entry)||names.length>WEBSITE_COPY_LIMITS.files)throw Error('The website copy is missing its entry file or has too many assets.');

 const aliases=new Map<string,string>();
 const files:WebsiteFile[]=[];
 let size=0;
 for(const name of names){
  await checkpoint();
  const relative=name.slice(folder.length);
  const parts=websitePathParts(relative);
  for(let end=1;end<=parts.length;end++){
   const prefix=parts.slice(0,end).join('/');
   const key=prefix.toLowerCase();
   if(aliases.has(key)&&aliases.get(key)!==prefix)throw Error('The website contains conflicting file paths.');
   aliases.set(key,prefix);
  }
  const image=changes.get(name);
  let bytes:Buffer;
  if(image)bytes=Buffer.from(image.text);
  else{
   const file=baseFiles.get(name)!;
   const remaining=WEBSITE_COPY_LIMITS.bytes-size;
   const response=await admit(checkpoint,()=>codingGit(root,['cat-file','blob',file.oid],45_000,remaining+1));
   bytes=response.stdout;
   if(createHash(file.oid.length===40?'sha1':'sha256').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')!==file.oid)
    throw Error('The website asset does not match its verified object.');
  }
  size+=bytes.length;
  if(size>WEBSITE_COPY_LIMITS.bytes)throw Error('The website exceeds the 4 MiB copy limit.');
  if(isWebsiteText(name)){
   const decoded=bytes.toString('utf8');
   const quotedSecret= /["'](?:password|passwd|api[_-]?key|secret)["']\s*:\s*["'][^"'\n]{6,}["']/i.test(decoded);
   if(!Buffer.from(decoded).equals(bytes)||decoded.includes('\0')||hasCodingSourceSecret(decoded)||quotedSecret)
    throw Error('Website source content is unavailable for the copy.');
  }
  files.push(Object.freeze({path:relative,bytes,sha256:hash(bytes)}));
 }
 await checkpoint();
 return Object.freeze({entry:'index.html',files:Object.freeze(files)});
}
