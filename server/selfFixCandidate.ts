// This owner-facing preparation tool is not a Coding tool or a deployment entry point.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { assertCodingClean, inspectCodingCandidate, materializeCodingBase, type CodingCandidate } from "./codingCandidate.js";
import { codingGit } from "./codingGit.js";
import { assertPickedRepositoryConfig } from "./codingPickedRepository.js";

const exec = promisify(execFile);
const objectId = /^[0-9a-f]{40}$/;
const sha256 = /^[0-9a-f]{64}$/;
const maxBundle = 64 * 1024 * 1024;
const maxReleaseBundle = 8 * 1024 * 1024;
const packageReader = fileURLToPath(new URL("../scripts/self_fix_source.py", import.meta.url));
const releaseID = /^[A-Za-z0-9_-]{1,80}$/;
const helperIdentity = /^[0-9a-f]{64}:[0-9a-f]{40}$/;
type ReleaseProof = {
  schema: 1; releaseID: string; releaseCommit: string; releaseTree: string;
  productInventorySha256: string; bundleSha256: string;
};
type VerifiedReleaseSource = Readonly<ReleaseProof & { release: string }>;
const verifiedPackages = new WeakSet<VerifiedReleaseSource>();
type SourceFile = { path: string; oid: string; raw: Buffer };
const maxText = 256 * 1024;
const maxReviewBytes = 4 * 1024 * 1024;
const maxChanges = 64;
const maxCommits = 64;
const candidateId = /^fix-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isCommit = (value: unknown): value is string => typeof value === "string" && value.length === 40 && objectId.test(value);
const isDigest = (value: unknown): value is string => typeof value === "string" && value.length === 64 && sha256.test(value);
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");

class SelfFixError extends Error {}
const refusal = (message: string) => new SelfFixError(message);
export function selfFixFailure(error: unknown) {
  return error instanceof SelfFixError ? error.message : "The candidate source or its qualification evidence could not be verified.";
}

async function ownedDirectory(directory: string) {
  const info = await fs.lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022)
      || await fs.realpath(directory) !== directory) throw refusal("Choose a private, locally owned candidate location.");
  return info;
}

async function privateDirectory(directory: string) {
  const info = await ownedDirectory(directory);
  if (info.mode & 0o077) throw refusal("The candidate location is not private.");
  return info;
}

async function boundedFile(file: string, limit: number) {
  if (await fs.realpath(file) !== file) throw refusal("Choose the file itself, without links.");
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size <= 0 || before.size > BigInt(limit)) {
      throw refusal("The selected file is unsupported or exceeds its verification limit.");
    }
    const bytes = Buffer.alloc(Number(before.size));
    for (let length = 0; length < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) throw refusal("The selected file changed during verification.");
      length += bytesRead;
    }
    for (const after of [await handle.stat({ bigint: true }), await fs.lstat(file, { bigint: true })]) {
      if (after.dev !== before.dev || after.ino !== before.ino || after.nlink !== before.nlink
          || after.ctimeNs !== before.ctimeNs || after.mtimeNs !== before.mtimeNs || after.size !== before.size) {
        throw refusal("The selected file changed during verification.");
      }
    }
    return bytes;
  } finally { await handle.close(); }
}

async function writePrivate(file: string, data: string | Buffer) {
  await fs.writeFile(file, data, { mode: 0o600, flag: "wx" });
}

function checkPins(bundleSha: string, base: string) {
  if (!isDigest(bundleSha) || !isCommit(base)) throw refusal("An exact source bundle fingerprint and full base commit are required.");
}

function paths(root: string, id: string) {
  if (id.length !== 40 || !candidateId.test(id)) throw refusal("Choose the exact self-fix candidate.");
  const dir = path.join(root, id);
  return { dir, store: path.join(dir, "source.git"), worktree: path.join(dir, "candidate"),
    bundle: path.join(dir, "source.bundle"), metadata: path.join(dir, "candidate.json") };
}

export async function ownerSelfFixRoot(prepare: boolean) {
  const account = os.userInfo();
  if (!account.uid) throw refusal("Use the local account that owns the zeroOS installation.");
  const support = path.join(account.homedir, "Library/Application Support/zeroOS");
  await ownedDirectory(support);
  const root = path.join(support, "self-fix");
  if (prepare) await fs.mkdir(root, { mode: 0o700 }).catch(error => {
    if (error.code !== "EEXIST") throw error;
  });
  await privateDirectory(root);
  return root;
}

// Use file protocol only for importing the independently pinned, privately copied bundle.
async function bootstrapGit(dir: string, args: string[], allowBundle = false, input?: Buffer) {
  const command = exec("/usr/bin/git", ["--no-replace-objects", "--no-pager", "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsmonitor=false", "-c", "protocol.allow=never", "-c", "submodule.recurse=false",
    "-c", "maintenance.auto=false", ...(allowBundle ? ["-c", "protocol.file.allow=always"] : []), ...args],
  { cwd: dir, env: { HOME: dir, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z" }, timeout: 90_000, maxBuffer: 1024 * 1024 });
  command.child.stdin?.on("error", () => {}); // The Git error is captured by exec.
  command.child.stdin?.end(input);
  return (await command).stdout.trim();
}

export async function prepareSelfFixCandidate(root: string, source: string, bundleSha: string, base: string) {
  await privateDirectory(root);
  checkPins(bundleSha, base);
  if (!path.isAbsolute(source)) throw refusal("Choose the reviewed source bundle by its full local path.");
  const bytes = await boundedFile(source, maxBundle);
  if (hash(bytes) !== bundleSha) throw refusal("The source bundle does not match its reviewed fingerprint.");
  const id = "fix-" + randomUUID();
  const p = paths(root, id);
  await fs.mkdir(p.dir, { mode: 0o700 });
  await writePrivate(p.bundle, bytes);
  await bootstrapGit(p.dir, ["init", "-q", "--bare", "--template=", p.store]);
  const advertised = await bootstrapGit(p.dir, ["bundle", "list-heads", p.bundle]);
  if (advertised !== `${base} HEAD`) throw refusal("The reviewed bundle must advertise the exact release commit as HEAD.");
  await bootstrapGit(p.dir, ["--git-dir", p.store, "fetch", "--no-tags", "--no-write-fetch-head", "--no-auto-gc", p.bundle, base], true);
  await bootstrapGit(p.dir, ["--git-dir", p.store, "worktree", "add", "--detach", "--no-checkout", p.worktree, base]);
  await materializeCodingBase(p.worktree, base);
  const configSha = hash(await boundedFile(path.join(p.store, "config"), 64 * 1024));
  await writePrivate(p.metadata, JSON.stringify({ version: 1, id, base, bundleSha, configSha }));
  return { id, base, worktree: p.worktree };
}

// Classify only the currently supported presentation and document-source slice.
// Application authority, routes, diagnostics, build/configuration, and dependency
// paths stay outside this review lane. Further source areas need a scope review.
function candidatePath(name: string) {
  if (!name || name.length > 240 || !/^[A-Za-z0-9]/.test(name) || /[^A-Za-z0-9._/-]/.test(name)
      || name.split("/").some(part => !part || part.startsWith(".") || part.toLowerCase() === "node_modules")
      || !/\.(?:ts|tsx|md)$/.test(name) || /(?:config|\.d)\.[^.]+$/i.test(name)) return false;
  return /^server\/(?:chatPresentation|documentWorkbench|documentGraphics|documentMermaid)(?:\.test)?\.ts$/.test(name)
    || /^src\/components\/ui\//.test(name);
}

function keys(value: unknown, expected: string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === expected.length && expected.every(name => Object.hasOwn(value, name));
}

function releaseProof(value: VerifiedReleaseSource): ReleaseProof {
  if (!keys(value, ["schema", "release", "releaseID", "releaseCommit", "releaseTree", "productInventorySha256", "bundleSha256"])
      || value.schema !== 1 || typeof value.release !== "string" || !path.isAbsolute(value.release)
      || typeof value.releaseID !== "string" || !releaseID.test(value.releaseID)
      || !isCommit(value.releaseCommit) || !isCommit(value.releaseTree)
      || !isDigest(value.productInventorySha256) || !isDigest(value.bundleSha256)) {
    throw refusal("The signed release source verification is incomplete.");
  }
  const { release: _release, ...proof } = value;
  return proof;
}

export async function verifiedSelfFixPackage(packagePath: string, packageSha: string, helper: string): Promise<VerifiedReleaseSource> {
  if (!path.isAbsolute(packagePath) || !isDigest(packageSha) || !helperIdentity.test(helper) || helper.length !== 105) {
    throw refusal("An exact signed installation package and its independent fingerprints are required.");
  }
  let verified: VerifiedReleaseSource;
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile("/usr/bin/python3", ["-I", "-B", packageReader, packagePath, packageSha, helper],
        { cwd: path.dirname(packageReader), env: { PATH: "/usr/bin:/bin" }, timeout: 120_000, maxBuffer: 4096 },
        (error, output) => error ? reject(error) : resolve(output));
    });
    verified = JSON.parse(stdout);
  } catch {
    throw refusal("The pinned signed release source could not be verified.");
  }
  releaseProof(verified);
  Object.freeze(verified);
  verifiedPackages.add(verified);
  return verified;
}

async function releaseBundle(source: VerifiedReleaseSource) {
  if (!verifiedPackages.has(source)) throw refusal("Choose the exact verified signed installation package.");
  const proof = releaseProof(source);
  const bytes = await boundedFile(path.join(source.release, "self-fix-source.json"), maxReleaseBundle);
  if (hash(bytes) !== proof.bundleSha256) throw refusal("The source bundle no longer matches the sealed release.");
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (!keys(value, ["schema", "releaseID", "releaseCommit", "releaseTree", "productInventorySha256", "files"])
      || value.schema !== proof.schema || value.releaseID !== proof.releaseID || value.releaseCommit !== proof.releaseCommit
      || value.releaseTree !== proof.releaseTree || value.productInventorySha256 !== proof.productInventorySha256
      || !Array.isArray(value.files) || !value.files.length || value.files.length > 128) {
    throw refusal("The source bundle does not describe the verified release.");
  }
  const files: SourceFile[] = [];
  const seen = new Set<string>();
  let previous = "";
  for (const item of value.files) {
    if (!keys(item, ["path", "blob", "sha256", "content"]) || typeof item.path !== "string" || !candidatePath(item.path)
        || item.path <= previous || seen.has(item.path.toLowerCase()) || !isCommit(item.blob) || !isDigest(item.sha256)
        || typeof item.content !== "string" || item.content.length > Math.ceil(maxText / 3) * 4) {
      throw refusal("The sealed release contains an unsupported source file.");
    }
    const raw = Buffer.from(item.content, "base64");
    const oid = createHash("sha1").update("blob " + raw.length + "\0").update(raw).digest("hex");
    if (raw.toString("base64") !== item.content || raw.length > maxText || hash(raw) !== item.sha256 || oid !== item.blob) {
      throw refusal("A source file does not match the sealed inventory.");
    }
    seen.add(item.path.toLowerCase());
    previous = item.path;
    files.push({ path: item.path, oid, raw });
  }
  return { proof, bytes, files };
}

const projectionIdentity = "zeroOS source projection <source@zeroos.invalid> 946684800 +0000";
const projectionTitle = (proof: ReleaseProof) =>
  "Source projection of " + proof.releaseCommit + " (" + proof.bundleSha256 + ")";

function projectionCommit(tree: string, proof: ReleaseProof) {
  const body = Buffer.from("tree " + tree + "\nauthor " + projectionIdentity + "\ncommitter "
    + projectionIdentity + "\n\n" + projectionTitle(proof) + "\n");
  return createHash("sha1").update("commit " + body.length + "\0").update(body).digest("hex");
}

/** Offline worker entry. The caller supplies the result of verification, never an input archive string. */
export async function prepareReleasedSelfFixCandidate(root: string, source: VerifiedReleaseSource) {
  const { proof, bytes, files } = await releaseBundle(source);
  await privateDirectory(root);
  const id = "fix-" + randomUUID();
  const p = paths(root, id);
  await fs.mkdir(p.dir, { mode: 0o700 });
  await writePrivate(p.bundle, bytes);
  await bootstrapGit(p.dir, ["init", "-q", "--bare", "--template=", p.store]);
  const git = (args: string[], input?: Buffer) => bootstrapGit(p.dir, ["--git-dir", p.store, ...args], false, input);
  for (const item of files) {
    if (await git(["hash-object", "-w", "--stdin", "--no-filters"], item.raw) !== item.oid) {
      throw refusal("Local Git could not reproduce the verified source file.");
    }
    await git(["update-index", "--add", "--cacheinfo", ["100644", item.oid, item.path].join(",")]);
  }
  const tree = await git(["write-tree"]);
  const identity = ["-c", "user.name=zeroOS source projection", "-c", "user.email=source@zeroos.invalid", "-c", "commit.gpgsign=false"];
  const base = await git([...identity, "commit-tree", tree, "-m", projectionTitle(proof)]);
  if (!isCommit(tree) || base !== projectionCommit(tree, proof)) throw refusal("The verified source projection changed.");
  await git(["worktree", "add", "--detach", "--no-checkout", p.worktree, base]);
  await materializeCodingBase(p.worktree, base);
  const configSha = hash(await boundedFile(path.join(p.store, "config"), 64 * 1024));
  await writePrivate(p.metadata, JSON.stringify({ version: 2, id, base, bundleSha: proof.bundleSha256, configSha, release: proof }));
  return { id, releaseID: proof.releaseID, releaseCommit: proof.releaseCommit, releaseTree: proof.releaseTree,
    candidateBase: base, worktree: p.worktree };
}

export async function inspectReleasedSelfFixCandidate(root: string, id: string, source: VerifiedReleaseSource) {
  const { proof, files } = await releaseBundle(source);
  await privateDirectory(root);
  const p = paths(root, id);
  await privateDirectory(p.dir);
  const metadata = JSON.parse((await boundedFile(p.metadata, 4096)).toString("utf8"));
  return inspectCandidate(root, id, proof.bundleSha256, metadata?.base, { proof, files });
}

async function textBlob(worktree: string, oid: string, budget: { remaining: number }, guard: () => void) {
  guard();
  const size = Number((await codingGit(worktree, ["cat-file", "-s", oid], 10_000, 64)).stdout.toString());
  if (!Number.isSafeInteger(size) || size < 0 || size > maxText) throw refusal("A changed file exceeds the candidate review limit.");
  budget.remaining -= size;
  if (budget.remaining < 0) throw refusal("The complete change history exceeds the review limit.");
  guard();
  const bytes = (await codingGit(worktree, ["cat-file", "blob", oid], 10_000, maxText + 1)).stdout;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (bytes.length !== size || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(text)) {
    throw refusal("The candidate contains unsupported text.");
  }
  return text;
}

async function changes(worktree: string, from: string, to: string, budget: { remaining: number }, guard: () => void) {
  guard();
  const raw = (await codingGit(worktree, ["diff-tree", "-r", "--no-commit-id", "--raw", "-z", "--no-renames", from, to])).stdout;
  const encoded = raw.toString("utf8");
  if (!Buffer.from(encoded).equals(raw)) throw refusal("The candidate contains an unsupported path encoding.");
  if (!encoded) return [];
  const rows = encoded.slice(0, -1).split("\0");
  if (rows.length % 2 || rows.length > maxChanges * 2) throw refusal("The candidate exceeds its change limit.");
  const entries: CodingCandidate["entries"][number][] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const meta = /^:(000000|100644) (000000|100644) ([0-9a-f]{40}) ([0-9a-f]{40}) ([AMD])$/.exec(rows[i]);
    const name = rows[i + 1];
    if (!meta || !candidatePath(name) || (meta[5] !== "A" && /\.test\.[t]sx?$/.test(name))) {
      throw refusal("A candidate change is outside the reviewed source scope.");
    }
    const [before, after] = await Promise.all([
      meta[1] === "000000" ? null : textBlob(worktree, meta[3], budget, guard).then(text => ({mode: "100644" as const, text})),
      meta[2] === "000000" ? null : textBlob(worktree, meta[4], budget, guard).then(text => ({mode: "100644" as const, text})),
    ]);
    entries.push({ path:name, before, after });
  }
  if (entries.length && !inspectCodingCandidate({ fingerprint:"", review:"", entries }, candidatePath).secretFree) {
    throw refusal("The candidate contains text that needs a private-data review.");
  }
  return entries;
}

function lines(text: string) {
  return text.length ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
}

export async function inspectSelfFixCandidate(root: string, id: string, bundleSha: string, base: string) {
  return inspectCandidate(root, id, bundleSha, base);
}

async function inspectCandidate(root: string, id: string, bundleSha: string, base: string,
  release?: { proof: ReleaseProof; files: SourceFile[] }) {
  checkPins(bundleSha, base);
  await privateDirectory(root);
  const p = paths(root, id);
  await privateDirectory(p.dir);
  await ownedDirectory(p.worktree);
  const proof = JSON.parse((await boundedFile(p.metadata, 4096)).toString("utf8"));
  if (!proof || proof.version !== (release ? 2 : 1) || proof.id !== id || proof.base !== base || proof.bundleSha !== bundleSha
      || (release && JSON.stringify(proof.release) !== JSON.stringify(release.proof))
      || !isDigest(proof.configSha) || hash(await boundedFile(p.bundle, release ? maxReleaseBundle : maxBundle)) !== bundleSha) {
    throw refusal("The candidate no longer matches the reviewed source.");
  }
  const metadata = path.join(p.store, "worktrees/candidate");
  await ownedDirectory(metadata);
  const marker = path.join(p.worktree, ".git");
  const namedStore = path.join(metadata, "commondir");
  const namedWorktree = path.join(metadata, "gitdir");
  const configFile = path.join(p.store, "config");
  const metadataFiles = [marker, namedStore, namedWorktree, configFile];
  const recorded = metadataFiles.map(file => lstatSync(file, { bigint: true }));
  function checkBindings() {
    for (const [index, file] of metadataFiles.entries()) {
      const now = lstatSync(file, { bigint: true });
      const initial = recorded[index];
      if (now.dev !== initial.dev || now.ino !== initial.ino || now.mode !== initial.mode || now.nlink !== initial.nlink
          || now.mtimeNs !== initial.mtimeNs || now.ctimeNs !== initial.ctimeNs || now.size !== initial.size) {
        throw refusal("The candidate worktree or object store changed.");
      }
    }
  }
  if ((await boundedFile(marker, 4096)).toString() !== `gitdir: ${metadata}\n`
      || (await boundedFile(namedStore, 4096)).toString() !== "../..\n"
      || (await boundedFile(namedWorktree, 4096)).toString() !== `${p.worktree}/.git\n`
      || hash(await boundedFile(configFile, 64 * 1024)) !== proof.configSha) {
    throw refusal("The candidate worktree or object store changed.");
  }
  const guard = await assertPickedRepositoryConfig(p.store, checkBindings);
  const git = async (...args: string[]) => {
    guard();
    return (await codingGit(p.worktree, args)).stdout.toString().trim();
  };
  if (release) {
    const tree = await git("rev-parse", base + "^{tree}");
    const listed = (await git("ls-tree", "-r", "-z", base)).split("\0").slice(0, -1).sort();
    const expected = release.files.map(item => "100644 blob " + item.oid + "\t" + item.path).sort();
    if (!isCommit(tree) || base !== projectionCommit(tree, release.proof)
        || JSON.stringify(listed) !== JSON.stringify(expected)) {
      throw refusal("The candidate base no longer matches the sealed release projection.");
    }
  }
  const commit = await git("rev-parse", "HEAD");
  if (!isCommit(commit) || commit === base) throw refusal("Commit the proposed changes in the candidate worktree before reviewing.");
  const candidateTree = release ? await git("rev-parse", commit + "^{tree}") : undefined;
  if (release && !isCommit(candidateTree)) throw refusal("The candidate tree could not be verified.");
  await git("merge-base", "--is-ancestor", base, commit);
  const history = (await git("rev-list", "--reverse", `--max-count=${maxCommits + 1}`, `${base}..${commit}`)).split("\n");
  if (history.length > maxCommits || history.some(item => !isCommit(item))) throw refusal("The candidate history exceeds its review limit.");
  const budget = { remaining: maxReviewBytes };
  let parent = base;
  for (const item of history) {
    if (await git("show", "-s", "--format=%P", item) !== parent) {
      throw refusal("Review the candidate as a bounded linear change from the release commit.");
    }
    await changes(p.worktree, parent, item, budget, guard);
    parent = item;
  }
  const entries = await changes(p.worktree, base, commit, budget, guard);
  if (!entries.length) throw refusal("The candidate contains no changes against its release.");
  await assertCodingClean(p.worktree, commit, async () => guard());
  if (await git("rev-parse", "HEAD") !== commit) throw refusal("The candidate changed during review.");
  const files = entries.map(({ path, before, after }) => ({
    path, previousLines: lines(before?.text ?? ""), proposedLines: lines(after?.text ?? ""),
  }));
  const origin = release ? { candidateBase: base, candidateTree, releaseID: release.proof.releaseID, releaseCommit: release.proof.releaseCommit,
    releaseTree: release.proof.releaseTree, productInventorySha256: release.proof.productInventorySha256 } : { base };
  const review = { version:release ? 2 : 1, status:"review-only", id, ...origin, commit, bundleSha, files,
    evidence: { sourceScope:"checked", signedQualification:"NOT RUN", rollbackRehearsal:"NOT RUN", installedStartup:"NOT RUN" },
    message:"This source proposal has no installation authority. Native approval, signed qualification and startup rollback must be proven first." };
  return { ...review, reviewSha256: hash(Buffer.from(JSON.stringify(review))) };
}
