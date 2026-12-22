import assert from "node:assert/strict";
import childProcess, { execFileSync, type ExecFileOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { inspectSelfFixCandidate, prepareSelfFixCandidate } from "./selfFixCandidate.js";

const fixturePrefix = "zeroos-self-fix-";
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const git = (root: string, ...args: string[]) => execFileSync("/usr/bin/git", [
  "--no-replace-objects", "-C", root, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture",
  "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "-c", "protocol.allow=never", ...args,
], { env: { PATH:"/usr/bin:/bin", GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:"/dev/null", GIT_TERMINAL_PROMPT:"0" },
  encoding:"utf8", stdio:["ignore", "pipe", "pipe"] }).trim();

function commit(root: string, ...files: string[]) {
  git(root, "add", "--", ...files);
  git(root, "commit", "-qm", "Synthetic proposal");
}

async function fixture(t: TestContext) {
  const tmp = await fs.realpath(os.tmpdir());
  assert.match(tmp, /^\/private\/(?:tmp\b|var\/folders\/)/);
  const home = await fs.mkdtemp(path.join(tmp, fixturePrefix));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const root = path.join(home, "proposals");
  const source = path.join(home, "origin");
  const presentation = "server/chatPresentation.ts";
  await fs.mkdir(path.join(source, "server"), { recursive: true });
  await fs.mkdir(root, { mode: 0o700 });
  await fs.writeFile(path.join(source, presentation), "export const fallback = 'Older hello';\n");
  await fs.writeFile(path.join(source, "server/identity.ts"), "export const protectedIdentity = 1;\n");
  await fs.writeFile(path.join(source, "server/chatPresentation.test.ts"), "const existingCheck = true;\n");
  await fs.writeFile(path.join(source, ".gitattributes"), "server/chatPresentation.ts filter=untrusted\n");
  git(source, "init", "-q", "--template=");
  commit(source, presentation, "server/identity.ts", "server/chatPresentation.test.ts", ".gitattributes");
  const bundle = path.join(home, "reviewed.bundle");
  const base = git(source, "rev-parse", "HEAD");
  git(source, "bundle", "create", bundle, "HEAD");
  const bundleSha = hash(await fs.readFile(bundle));
  return { root, source, base, bundle, bundleSha, presentation };
}

test("prepares one detached self-fix worktree from a local pinned bundle and reports a clean committed proposal", async t => {
  const f = await fixture(t);
  const result = await prepareSelfFixCandidate(f.root, f.bundle, f.bundleSha, f.base);
  assert.equal(git(result.worktree, "rev-parse", "HEAD"), f.base);
  assert.equal(git(result.worktree, "status", "--porcelain"), "");
  assert.equal(await fs.readFile(path.join(result.worktree, f.presentation), "utf8"), "export const fallback = 'Older hello';\n");
  await assert.rejects(() => inspectSelfFixCandidate(f.root, result.id, f.bundleSha, f.base), /Commit the proposed changes/);
  await fs.writeFile(path.join(result.worktree, f.presentation), "export const fallback = 'New hello';\n");
  commit(result.worktree, f.presentation);
  await fs.writeFile(path.join(result.worktree, f.presentation), "export const fallback = 'Final hello';\n\nexport const ready = true;\n");
  commit(result.worktree, f.presentation);
  const report = await inspectSelfFixCandidate(f.root, result.id, f.bundleSha, f.base);
  assert.equal(report.status, "review-only");
  assert.equal(report.base, f.base);
  assert.equal(report.commit, git(result.worktree, "rev-parse", "HEAD"));
  assert.deepEqual(report.files, [{ path: f.presentation, previousLines: 1, proposedLines: 3 }]);
  assert.equal(report.evidence.signedQualification, "NOT RUN");
  assert.equal(report.evidence.rollbackRehearsal, "NOT RUN");
  assert.equal(report.evidence.installedStartup, "NOT RUN");
  assert.equal(report.reviewSha256.length, 64);
  assert.deepEqual(await inspectSelfFixCandidate(f.root, result.id, f.bundleSha, f.base), report);
  assert.doesNotMatch(JSON.stringify(report), /Final hello|Older hello|\/private\/tmp|aictl apply/);
  assert.deepEqual(git(f.source, "status", "--porcelain"), "");
  assert.equal(git(f.source, "rev-parse", "HEAD"), f.base);
  await fs.appendFile(path.join(result.worktree, f.presentation), "const unsaved = true;\n");
  await assert.rejects(() => inspectSelfFixCandidate(f.root, result.id, f.bundleSha, f.base), /clean/);
});

test("rejects unpinned archives, symlink picks, and bundles advertising any other release", async t => {
  const f = await fixture(t);
  await assert.rejects(() => prepareSelfFixCandidate(f.root, f.bundle, "0".repeat(64), f.base), /reviewed fingerprint/);
  const link = f.bundle + ".lnk";
  await fs.symlink(f.bundle, link);
  await assert.rejects(() => prepareSelfFixCandidate(f.root, link, f.bundleSha, f.base), /without links/);
  assert.deepEqual(await fs.readdir(f.root), []);
  await assert.rejects(() => prepareSelfFixCandidate(f.root, f.bundle, f.bundleSha, "1".repeat(40)), /exact release commit/);
});

test("rejects protected intermediate changes even if the final tree reverts them", async t => {
  const f = await fixture(t);
  const result = await prepareSelfFixCandidate(f.root, f.bundle, f.bundleSha, f.base);
  for (const source of ["export const protectedIdentity = 2;\n", "export const protectedIdentity = 1;\n"]) {
    await fs.writeFile(path.join(result.worktree, "server/identity.ts"), source);
    commit(result.worktree, "server/identity.ts");
  }
  await fs.appendFile(path.join(result.worktree, f.presentation), "export const ready = true;\n");
  commit(result.worktree, f.presentation);
  await assert.rejects(() => inspectSelfFixCandidate(f.root, result.id, f.bundleSha, f.base), /outside the reviewed source scope/);
});

test("keeps existing tests intact and refuses secret-like source before showing a change summary", async t => {
  const f = await fixture(t);
  const testChange = await prepareSelfFixCandidate(f.root, f.bundle, f.bundleSha, f.base);
  await fs.writeFile(path.join(testChange.worktree, "server/chatPresentation.test.ts"), "const modifiedCheck = true;\n");
  commit(testChange.worktree, "server/chatPresentation.test.ts");
  await assert.rejects(() => inspectSelfFixCandidate(f.root, testChange.id, f.bundleSha, f.base), /outside the reviewed source scope/);
  const secretChange = await prepareSelfFixCandidate(f.root, f.bundle, f.bundleSha, f.base);
  await fs.writeFile(path.join(secretChange.worktree, f.presentation), "const password = 'synthetic example';\n");
  commit(secretChange.worktree, f.presentation);
  await assert.rejects(() => inspectSelfFixCandidate(f.root, secretChange.id, f.bundleSha, f.base), /private-data review/);
});

test("refuses changed worktree metadata, source pin or object store configuration", async t => {
  const f = await fixture(t);
  const prep = await prepareSelfFixCandidate(f.root, f.bundle, f.bundleSha, f.base);
  await fs.appendFile(path.join(prep.worktree, f.presentation), "export const ready = true;\n");
  commit(prep.worktree, f.presentation);
  await assert.rejects(() => inspectSelfFixCandidate(f.root, prep.id, "0".repeat(64), f.base), /reviewed source/);
  const store = path.join(f.root, prep.id, "source.git");
  const config = path.join(store, "config");
  await fs.appendFile(config, "\n[include]\npath = never-read-this\n");
  await assert.rejects(() => inspectSelfFixCandidate(f.root, prep.id, f.bundleSha, f.base), /object store changed/);
});

test("prepares a verified release projection with distinct exact source and candidate commit IDs", async t => {
  const { prepareReleasedSelfFixCandidate, inspectReleasedSelfFixCandidate, verifiedSelfFixPackage } = await import("./selfFixCandidate.js");
  const f = await fixture(t);
  const release = path.join(path.dirname(f.bundle), "sealed-release-source");
  await fs.mkdir(release);
  const raw = await fs.readFile(path.join(f.source, f.presentation));
  const releaseTree = git(f.source, "rev-parse", "HEAD^{tree}");
  const metadata = { schema: 1 as const, releaseID: "sealed-release", releaseCommit: f.base, releaseTree,
    productInventorySha256: "c".repeat(64) };
  const value = { ...metadata, files: [{
    path: f.presentation, blob: git(f.source, "rev-parse", "HEAD:" + f.presentation), sha256: hash(raw), content: raw.toString("base64"),
  }] };
  const sourceBundle = path.join(release, "self-fix-source.json");
  const encoded = Buffer.from(JSON.stringify(value));
  await fs.writeFile(sourceBundle, encoded);
  const verifierOutput = { ...metadata, release, bundleSha256: hash(encoded) };
  await assert.rejects(() => prepareReleasedSelfFixCandidate(f.root, verifierOutput), /verified signed installation package/);
  assert.deepEqual(await fs.readdir(f.root), []);
  // Positive signature verification is covered by the release verifier. Here its
  // process output is synthetic so no signed fixture or key access is required.
  const helper = "a".repeat(64) + ":" + "b".repeat(40);
  const verifier = t.mock.method(childProcess, "execFile", (command: string, args: readonly string[],
    _options: ExecFileOptions, callback: (error: Error | null, output: string) => void) => {
    assert.equal(command, "/usr/bin/python3");
    assert.equal(args[2].endsWith("/scripts/self_fix_source.py"), true);
    assert.deepEqual(args.slice(3), [f.bundle, f.bundleSha, helper]);
    callback(null, JSON.stringify(verifierOutput));
  });
  syncBuiltinESMExports();
  let proof;
  try {
    proof = await verifiedSelfFixPackage(f.bundle, f.bundleSha, helper);
  } finally {
    verifier.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(Object.isFrozen(proof), true);
  const result = await prepareReleasedSelfFixCandidate(f.root, proof);
  assert.equal(result.releaseCommit, f.base);
  assert.equal(result.releaseTree, releaseTree);
  assert.notEqual(result.candidateBase, f.base);
  assert.equal(git(result.worktree, "rev-parse", "HEAD"), result.candidateBase);
  assert.equal(git(result.worktree, "status", "--porcelain"), "");
  assert.deepEqual(await fs.readFile(path.join(result.worktree, f.presentation)), raw);
  await assert.rejects(() => fs.access(path.join(result.worktree, "server/identity.ts")));

  await fs.appendFile(path.join(result.worktree, f.presentation), "export const fixed = true;\n");
  commit(result.worktree, f.presentation);
  const report = await inspectReleasedSelfFixCandidate(f.root, result.id, proof);
  assert.equal(report.candidateBase, result.candidateBase);
  assert.equal(report.candidateTree, git(result.worktree, "rev-parse", "HEAD^{tree}"));
  assert.equal(report.releaseCommit, f.base);
  assert.equal(report.releaseTree, releaseTree);
  assert.equal(report.evidence.signedQualification, "NOT RUN");
  assert.equal(report.status, "review-only");
  assert.deepEqual(report.files, [{ path: f.presentation, previousLines: 1, proposedLines: 2 }]);

  const receipt = path.join(f.root, result.id, "candidate.json");
  const saved = JSON.parse(await fs.readFile(receipt, "utf8"));
  await fs.writeFile(receipt, JSON.stringify({ ...saved, base: git(result.worktree, "rev-parse", "HEAD") }));
  await assert.rejects(() => inspectReleasedSelfFixCandidate(f.root, result.id, proof), /base no longer matches/);
  await fs.appendFile(sourceBundle, " ");
  await assert.rejects(() => inspectReleasedSelfFixCandidate(f.root, result.id, proof), /sealed release/);
});

test("offline package verification rejects a standalone source archive", async t => {
  const { verifiedSelfFixPackage } = await import("./selfFixCandidate.js");
  const f = await fixture(t);
  await assert.rejects(() => verifiedSelfFixPackage(f.bundle, f.bundleSha, "a".repeat(64) + ":" + "b".repeat(40)), /could not be verified/);
  assert.deepEqual(await fs.readdir(f.root), []);
});

test("self-fix review accepts UI implementation files and refuses TypeScript declaration edits", async t => {
  const f = await fixture(t);
  const names = ["src/components/ui/Button.tsx", "src/components/ui/Props.d.ts", "src/components/ui/Theme.D.ts"];
  // A legacy source bundle may already carry a definition. It still cannot be edited.
  const existing = names[1];
  await fs.mkdir(path.dirname(path.join(f.source,existing)),{recursive:true});
  await fs.writeFile(path.join(f.source,existing),"export declare const baseline: number;\n");
  commit(f.source,existing);
  const legacyBase = git(f.source,"rev-parse","HEAD");
  const legacyBundle = path.join(path.dirname(f.bundle),"legacy-with-definition.bundle");
  git(f.source,"bundle","create",legacyBundle,"HEAD");
  const legacySha = hash(await fs.readFile(legacyBundle));
  for (const name of names) {
    const [bundle, bundleSha, base] = name === existing ? [legacyBundle,legacySha,legacyBase] : [f.bundle,f.bundleSha,f.base];
    const result = await prepareSelfFixCandidate(f.root,bundle,bundleSha,base);
    const file = path.join(result.worktree,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,name.endsWith(".tsx") ? "export const Button = () => null;\n" : "export declare const fixture: string;\n");
    commit(result.worktree,name);
    const inspection = () => inspectSelfFixCandidate(f.root,result.id,bundleSha,base);
    if (name.endsWith(".tsx")) assert.deepEqual((await inspection()).files.map(row=>row.path),[name]);
    else await assert.rejects(inspection,/outside the reviewed source scope/);
  }
});
