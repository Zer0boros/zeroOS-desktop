import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, mock } from "node:test";
import type { CodingTask } from "./codingAgent.js";

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "coding-approval-")));
const data = path.join(root, "data");
mock.module("node:os", { namedExports: { ...os, homedir: () => root }, defaultExport: { ...os, homedir: () => root } });
const exec = promisify(execFile);
const git = async (repo: string, ...args: string[]) => (await exec("/usr/bin/git", ["-C", repo,
  "-c", "user.name=zeroOS validation fixture", "-c", "user.email=validation@zeroos.invalid", ...args])).stdout.trim();
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
let patch = ""; let accepting = true;
const actualConfig = await import("./config.js");
stub("config", { ...actualConfig, readConfig: async () => ({ dataRoot: data }) });
stub("supervisor", { withWorkspaceRecovery: async () => { throw new Error("Recovery outside this legacy approval fixture"); }, canAcceptAIRequests: () => accepting, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: accepting ? "ready" : "off" }) });
stub("ramPolice", { sample: async () => ({ pressureLevel: "normal" }) });
stub("continuity", { recordModelSeen: async () => {} });
stub("modelProvider", { localMlxProvider: { chat: async () => ({ text: patch, model: "fake", runtime: "fake" }) } });
const actual = await import("./codingCandidate.js");
let confirmationHold: (() => Promise<void>) | undefined;
let captureHook: ((directory: string) => Promise<void>) | undefined;
stub("codingCandidate", { ...actual,
  confirmCodingCandidate: async (...args: Parameters<typeof actual.confirmCodingCandidate>) => { await confirmationHold?.(); return actual.confirmCodingCandidate(...args); },
  captureCodingCandidate: async (...args: Parameters<typeof actual.captureCodingCandidate>) => { await captureHook?.(args[0]); return actual.captureCodingCandidate(...args); },
  captureCodingPrimary: async (...args: Parameters<typeof actual.captureCodingPrimary>) => { await captureHook?.(args[0]); return actual.captureCodingPrimary(...args); },
});
const coding = await import("./codingAgent.js");
const permissions = await import("./permissions.js");
const storeFile = path.join(data, "coding/store.json");
const addition = (value: string) => `diff --git a/src/new.txt b/src/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/new.txt\n@@ -0,0 +1 @@\n+${value}\n`;
async function fixture(mixed = false, selectedSubdirectory = false) {
  const repo = await fs.mkdtemp(path.join(root, "repo-"));
  await fs.mkdir(path.join(repo, "src"));
  for (const name of ["edit", "delete", "run"]) await fs.writeFile(path.join(repo, `src/${name}.txt`), `${name}\n`);
  await git(repo, "init", "-b", "main"); await git(repo, "add", "."); await git(repo, "commit", "-m", "synthetic base");
  const project = await coding.registerProject({ path: selectedSubdirectory ? path.join(repo, "src") : repo, allowedRoots: ["src"] });
  await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ["src"] });
  patch = addition("reviewed") + (mixed ? [
    "diff --git a/src/edit.txt b/src/edit.txt\n--- a/src/edit.txt\n+++ b/src/edit.txt\n@@ -1 +1 @@\n-edit\n+edited\n",
    "diff --git a/src/delete.txt b/src/delete.txt\ndeleted file mode 100644\n--- a/src/delete.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-delete\n",
    "diff --git a/src/run.txt b/src/run.txt\nold mode 100644\nnew mode 100755\n",
    "diff --git a/src/empty.txt b/src/empty.txt\nnew file mode 100644\n",
  ].join("") : "");
  const creating = await coding.createTask({ projectId: project.id, prompt: "Synthetic change", targetPaths: ["src/edit.txt"] });
  const deadline = Date.now() + 15_000;
  while ((await coding.listStatus()).activeTaskId) {
    if (Date.now() > deadline) throw new Error("Synthetic creation failed to settle");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const task = (await coding.listStatus()).tasks.find(t => t.id === creating.id)!;
  assert.equal(task.status, "review_ready", JSON.stringify(task.error));
  return { repo, project, task };
}
async function state(repo: string) {
  const files: unknown[] = [];
  async function walk(dir: string, rel = "") {
    for (const entry of (await fs.readdir(dir)).sort()) {
      if (!rel && entry === ".git") continue;
      const name = rel ? `${rel}/${entry}` : entry; const full = path.join(dir, entry); const stat = await fs.lstat(full);
      if (stat.isDirectory()) await walk(full, name);
      else files.push([name, stat.mode, stat.isSymbolicLink() ? await fs.readlink(full) : (await fs.readFile(full)).toString("base64")]);
    }
  }
  await walk(repo);
  return JSON.stringify({ head: await git(repo, "rev-parse", "HEAD"), status: await git(repo, "status", "--porcelain"), files });
}
async function deny(repo: string, action: () => Promise<unknown>, pattern: RegExp = /changed|identity|binding|scope|approval|clean|candidate|revoked|outstanding|base/i) {
  const before = await state(repo); await assert.rejects(action(), pattern); assert.equal(await state(repo), before);
}
const approve = (task: CodingTask) => coding.reviewTask(task.id, "approve", "", task.binding!.digest);
const merge = (task: CodingTask) => coding.mergeTask(task.id, task.binding!.digest);

test("selected subdirectory remains approved through isolated review and Merge Gate", async () => {
  const { repo, project, task } = await fixture(false, true);
  assert.equal(project.path, path.join(repo, "src"));
  assert.equal(project.realPath, repo);
  assert.deepEqual(project.allowedRoots, ["src"]);
  assert.equal((await approve(task)).status, "approved");
  assert.equal((await merge(task)).status, "merged");
  assert.equal(await fs.readFile(path.join(repo, "src", "new.txt"), "utf8"), "reviewed\n");
});
async function alterStore(action: (store: any) => void) {
  const store = JSON.parse(await fs.readFile(storeFile, "utf8")); action(store); await fs.writeFile(storeFile, JSON.stringify(store));
}
function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }

test("unchanged persisted candidate applies exact add/edit/delete/empty-file/modes after module restart; independent patch ignored", async () => {
  const { task, repo } = await fixture(true);
  const approved = await approve(task);
  assert.equal(approved.review!.candidateDigest, task.binding!.digest);
  await fs.writeFile(path.join(data, "coding/tasks", task.id, "candidate.patch"), addition("not reviewed"));
  const restarted = await import(new URL("./codingAgent.js?isolated-restart", import.meta.url).href) as typeof coding;
  const merged = await restarted.mergeTask(task.id, task.binding!.digest);
  assert.equal(merged.status, "merged");
  const target = await actual.captureCodingCandidate(repo, task.baseCommit!);
  assert.deepEqual(target.entries, task.binding!.candidate.entries);
  assert.equal(await fs.readFile(path.join(repo, "src/new.txt"), "utf8"), "reviewed\n");
  assert.equal((await fs.stat(path.join(repo, "src/run.txt"))).mode & 0o111, 0o111);
  assert.equal((await fs.stat(path.join(repo, "src/empty.txt"))).size, 0);
  await deny(repo, () => restarted.mergeTask(task.id, task.binding!.digest));
});

test("changed file before approval refuses the old review", async () => {
  const { task, repo } = await fixture();
  await fs.writeFile(path.join(task.worktreePath!, "src/new.txt"), "unreviewed\n");
  await deny(repo, () => approve(task));
});
for (const change of ["content", "new-file", "deletion", "mode"] as const) {
  test(`after approval ${change} change cannot inherit approval`, async () => {
    const { task, repo } = await fixture(); await approve(task);
    const full = path.join(task.worktreePath!, "src/new.txt");
    if (change === "content") await fs.writeFile(full, "different\n");
    if (change === "new-file") await fs.writeFile(path.join(task.worktreePath!, "src/late.txt"), "late\n");
    if (change === "deletion") await fs.unlink(full);
    if (change === "mode") await fs.chmod(full, 0o755);
    await deny(repo, () => merge(task));
  });
}

test("primary HEAD change and dirty index are rejected before application", async () => {
  const { task, repo } = await fixture(); await approve(task);
  await git(repo, "commit", "--allow-empty", "-m", "later base");
  await deny(repo, () => merge(task));
  const second = await fixture(); await approve(second.task);
  await git(second.repo, "rm", "--cached", "src/edit.txt");
  await deny(second.repo, () => merge(second.task));
});
for (const change of ["scope", "repository", "revocation", "permission-scope"] as const) {
  test(`changed ${change} refuses application`, async () => {
    const { task, repo, project } = await fixture(); await approve(task);
    if (change === "scope") await coding.registerProject({ path: repo, allowedRoots: ["src/edit.txt"] });
    if (change === "repository") await alterStore(store => { store.projects.find((p: any) => p.id === project.id).realPath = root; });
    if (change === "revocation") await permissions.revokeProject(project.id);
    if (change === "permission-scope") await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ["src/edit.txt"] });
    await deny(repo, () => merge(task));
  });
}
for (const field of ["artifact", "digest", "review"] as const) {
  test(`tampered ${field} cannot be applied`, async () => {
    const { task, repo } = await fixture(); await approve(task);
    await alterStore(store => { const t = store.tasks.find((t: any) => t.id === task.id);
      if (field === "artifact") t.binding.candidate.entries[0].after.text = "tampered\n";
      if (field === "digest") t.binding.digest = "0".repeat(64);
      if (field === "review") t.review.candidateDigest = "0".repeat(64);
    });
    await deny(repo, () => merge(task));
  });
}

test("stale UI digest and legacy unbound review/approval fail closed", async () => {
  const { task, repo } = await fixture();
  await deny(repo, () => coding.reviewTask(task.id, "approve", "", "0".repeat(64)));
  await deny(repo, () => coding.reviewTask(task.id, "approve"));
  await alterStore(store => { delete store.tasks.find((t: any) => t.id === task.id).binding; });
  await deny(repo, () => approve(task));
  await alterStore(store => { const t = store.tasks.find((t: any) => t.id === task.id); t.status = "approved"; t.review = { decision: "approved", reviewer: "local-owner", reviewedAt: 1, note: "legacy" }; });
  await deny(repo, () => merge(task));
});

test("deterministic approve/edit overlap is denied; concurrent controls cannot reuse approval", async () => {
  const { task, repo } = await fixture(); const entered = barrier(); const resume = barrier();
  confirmationHold = async () => { entered.release(); await resume.promise; };
  const approving = approve(task); const settled = approving.then(() => null, e => e);
  try {
    await entered.promise;
    await deny(repo, () => approve(task)); await deny(repo, () => merge(task));
    await fs.writeFile(path.join(task.worktreePath!, "src/new.txt"), "edited during approval\n");
    const primary = await state(repo); resume.release(); assert.ok(await settled); assert.equal(await state(repo), primary);
  } finally { confirmationHold = undefined; resume.release(); await settled; }
});

test("R09 owner retains a waiting approval through shutdown deadline and releases after settlement", async () => {
  const { task, repo } = await fixture(); const entered = barrier(); const resume = barrier();
  confirmationHold = async () => { entered.release(); await resume.promise; };
  const pending = approve(task).then(() => null, e => e);
  try {
    await entered.promise; accepting = false;
    await deny(repo, () => coding.prepareForShutdown(10), /deadline/);
    assert.equal((await coding.listStatus()).activeTaskId, task.id);
    resume.release(); assert.match(String(await pending), /cancelled/);
    await coding.prepareForShutdown(1000); assert.equal((await coding.listStatus()).activeTaskId, null);
  } finally { accepting = true; confirmationHold = undefined; resume.release(); await pending; }
  await approve(task); // No stale cancellation flag or leaked operation ownership.
});

test("post-application mismatch never marks merged or permits replay; retained changes require reconciliation", async () => {
  const { task, repo } = await fixture(); await approve(task);
  captureHook = async directory => {
    if (directory === repo && await fs.stat(path.join(repo, "src/new.txt")).then(() => true, () => false)) {
      captureHook = undefined; await fs.writeFile(path.join(repo, "src/new.txt"), "concurrent target edit\n");
    }
  };
  try { await assert.rejects(merge(task), /differs from the approved/); }
  finally { captureHook = undefined; }
  const failed = (await coding.listStatus()).tasks.find(t => t.id === task.id)!;
  assert.equal(failed.status, "failed"); assert.equal(failed.mergedAt, undefined);
  assert.equal(await fs.readFile(path.join(repo, "src/new.txt"), "utf8"), "concurrent target edit\n");
  await deny(repo, () => merge(task));
});

test("actual client review/apply requests carry displayed identity through the Merge Gate route", async () => {
  const { task, repo } = await fixture();
  const { handle } = await import("./routes/coding.js");
  const client = await import("../src/lib/zeroos/codingApi.js");
  const originalFetch = globalThis.fetch;
  const sent: Record<string, unknown>[] = [];
  globalThis.fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body)); sent.push(body);
    let result!: Response;
    await handle({ req: { method: "POST" }, res: {}, url: new URL(String(input)),
      readJson: async () => body, sendJson: (_res: unknown, status: number, value: unknown) => { result = new Response(JSON.stringify(value), { status }); },
    } as unknown as Parameters<typeof handle>[0]);
    return result;
  };
  try {
    await deny(repo, () => client.reviewCodingTask(task.id, "approve", "", "0".repeat(64)));
    await client.reviewCodingTask(task.id, "approve", "", task.binding!.digest);
    await deny(repo, () => client.mergeCodingTask(task.id, "0".repeat(64)));
    const result = await client.mergeCodingTask(task.id, task.binding!.digest);
    assert.equal(result.status, "merged");
    assert.equal(sent[1].candidateDigest, task.binding!.digest);
    assert.equal(sent[3].candidateDigest, task.binding!.digest);
    assert.equal(sent[3].confirm, true);
  } finally { globalThis.fetch = originalFetch; }
});

test("durable applying intent cannot be replayed after interruption", async () => {
  const { task, repo } = await fixture(); await approve(task);
  await alterStore(store => { store.tasks.find((t: any) => t.id === task.id).status = "applying"; });
  const restarted = await import(new URL("./codingAgent.js?interrupted-restart", import.meta.url).href) as typeof coding;
  await deny(repo, () => restarted.mergeTask(task.id, task.binding!.digest));
});

test("R09 drain retains an in-flight application through verification and consumes interrupted approval", async () => {
  const { task, repo } = await fixture(); await approve(task);
  const entered = barrier(); const resume = barrier();
  captureHook = async directory => {
    if (directory === repo && await fs.stat(path.join(repo, "src/new.txt")).then(() => true, () => false)) {
      captureHook = undefined; entered.release(); await resume.promise;
    }
  };
  const pending = merge(task).then(() => null, error => error);
  try {
    await entered.promise; accepting = false;
    await assert.rejects(coding.prepareForShutdown(10), /deadline/);
    const held = (await coding.listStatus()).tasks.find(t => t.id === task.id)!;
    assert.equal(held.status, "applying"); assert.equal(held.mergedAt, undefined);
    assert.equal((await coding.listStatus()).activeTaskId, task.id);
    resume.release(); assert.match(String(await pending), /cancelled/);
    await coding.prepareForShutdown(1000);
    assert.equal((await coding.listStatus()).tasks.find(t => t.id === task.id)!.status, "failed");
  } finally { accepting = true; captureHook = undefined; resume.release(); await pending; }
  await deny(repo, () => merge(task));
});
