import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mock, test } from "node:test";

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "candidate-boundary-")));
mock.module("node:os", { namedExports: { ...os, homedir: () => root }, defaultExport: { ...os, homedir: () => root } });
let configuredDataRoot = path.join(root, "data");
const exec = promisify(execFile);
function stub(name: string, namedExports: Record<string, unknown>) {
  mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
}
let proposed = "";
stub("config", { configFilePath:()=>path.join(root,".zeroos","config.json"),readConfig: async () => ({ dataRoot: configuredDataRoot }) });
stub("supervisor", { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {} });
stub("ramPolice", { sample: async () => ({ pressureLevel: "normal" }) });
stub("continuity", { recordModelSeen: async () => {} });
stub("modelProvider", { localMlxProvider: { chat: async () => ({ text: proposed, model: "fake", runtime: "fake" }) } });
const actualCandidate = await import("./codingCandidate.js");
let changeDuringConfirmation = false;
let checked: ReturnType<typeof actualCandidate.inspectCodingCandidate> | undefined;
let confirmed: Parameters<typeof actualCandidate.confirmCodingCandidate>[2] | undefined;
stub("codingCandidate", { ...actualCandidate, inspectCodingCandidate: (...args: Parameters<typeof actualCandidate.inspectCodingCandidate>) => {
  checked = actualCandidate.inspectCodingCandidate(...args); return checked;
}, confirmCodingCandidate: async (...args: Parameters<typeof actualCandidate.confirmCodingCandidate>) => {
  confirmed = args[2];
  if (changeDuringConfirmation) {
    changeDuringConfirmation = false;
    await fs.writeFile(path.join(args[0], "src/new.txt"), "synthetic check changed file\n");
  }
  return actualCandidate.confirmCodingCandidate(...args);
} });
const coding = await import("./codingAgent.js");
const permissions = await import("./permissions.js");
async function run(content: string, changeDuringCheck = false) {
  const repo = await fs.mkdtemp(path.join(root, "repo-"));
  await fs.mkdir(path.join(repo, "src"));
  await fs.writeFile(path.join(repo, "src/context.txt"), "Harmless synthetic context\n");
  changeDuringConfirmation = changeDuringCheck;
  for (const args of [["init", "-b", "main"], ["add", "."], ["commit", "-m", "fixture"]]) {
    await exec("/usr/bin/git", ["-C", repo, ...(args[0] === "commit"
      ? ["-c", "user.name=S25 fixture", "-c", "user.email=s25@example.invalid", ...args]
      : args)]);
  }
  const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
  await permissions.grantProject({ projectId: project.id, path: project.realPath, allowedRoots: project.allowedRoots });
  proposed = `diff --git a/src/new.txt b/src/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/new.txt\n@@ -0,0 +1 @@\n+${content}\n`;
  const task = await coding.createTask({ projectId: project.id, prompt: "Add synthetic file", targetPaths: ["src/context.txt"] });
  const deadline = Date.now() + 10_000;
  for (;;) {
    const status = await coding.listStatus();
    const completed = status.tasks.find(item => item.id === task.id)!;
    if (["review_ready", "failed"].includes(completed.status) && !status.activeTaskId) return completed;
    if (Date.now() > deadline) throw new Error("Synthetic task did not settle");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function stageOverlappingSyntheticDataRoot() {
  for (const section of ["coding", "permissions"]) {
    await fs.mkdir(path.join(root, section), { recursive: true });
    await fs.copyFile(path.join(configuredDataRoot, section, "store.json"), path.join(root, section, "store.json"));
  }
  configuredDataRoot = root;
}

async function storedAuthority(dataRoot: string, projectId: string) {
  const codingStore = JSON.parse(await fs.readFile(path.join(dataRoot, "coding", "store.json"), "utf8")) as {
    projects: Array<Record<string, unknown>>;
    tasks: Array<{ id: string; status: string; binding?: unknown }>;
  };
  const permissionStore = JSON.parse(await fs.readFile(path.join(dataRoot, "permissions", "store.json"), "utf8")) as {
    grants: Array<Record<string, unknown>>;
  };
  return {
    project: codingStore.projects.find((item) => item.id === projectId),
    grant: permissionStore.grants.find((item) => item.projectId === projectId),
    tasks: codingStore.tasks,
  };
}

test("a safe synthetic candidate still passes review and Merge Gate", async () => {
  const task = await run("safe final candidate");
  const repo = task.binding!.repository.path;
  assert.equal(task.status, "review_ready");
  assert.equal((await coding.reviewTask(task.id, "approve", "", task.binding!.digest)).status, "approved");
  assert.equal((await coding.mergeTask(task.id, task.binding!.digest)).status, "merged");
  assert.equal(await fs.readFile(path.join(repo, "src", "new.txt"), "utf8"), "safe final candidate\n");
});

test("a current data-root overlap consumes stale review authority without touching the primary repository", async () => {
  const task = await run("unapplied review candidate");
  const repo = task.binding!.repository.path;
  const beforeHead = (await exec("/usr/bin/git", ["-C", repo, "rev-parse", "HEAD"])).stdout.trim();
  const beforeStatus = (await exec("/usr/bin/git", ["-C", repo, "status", "--porcelain"])).stdout;
  await stageOverlappingSyntheticDataRoot();
  try {
    const before = await storedAuthority(root, task.projectId);
    assert.equal((await coding.listStatus()).projects.find((item) => item.id === task.projectId)?.approvalScope, null);
    await assert.rejects(coding.reviewTask(task.id, "approve", "", task.binding!.digest), /data root/i);
    const after = await storedAuthority(root, task.projectId);
    assert.deepEqual(after.project, before.project);
    assert.deepEqual(after.grant, before.grant);
    assert.equal(after.tasks.find((item) => item.id === task.id)?.status, "failed", "stale approval is consumed");
    assert.deepEqual(after.tasks.find((item) => item.id === task.id)?.binding, task.binding);
    assert.equal((await exec("/usr/bin/git", ["-C", repo, "rev-parse", "HEAD"])).stdout.trim(), beforeHead);
    assert.equal((await exec("/usr/bin/git", ["-C", repo, "status", "--porcelain"])).stdout, beforeStatus);
    await assert.rejects(fs.stat(path.join(repo, "src", "new.txt")), { code: "ENOENT" });
    assert.equal((await coding.discardTask(task.id)).status, "discarded", "owned isolated work remains discardable while the root is unsafe");
  } finally {
    configuredDataRoot = path.join(root, "data");
  }
});

test("a current data-root overlap consumes approved Merge Gate authority before application", async () => {
  const task = await run("unapplied merge candidate");
  const repo = task.binding!.repository.path;
  assert.equal((await coding.reviewTask(task.id, "approve", "", task.binding!.digest)).status, "approved");
  const beforeHead = (await exec("/usr/bin/git", ["-C", repo, "rev-parse", "HEAD"])).stdout.trim();
  const beforeStatus = (await exec("/usr/bin/git", ["-C", repo, "status", "--porcelain"])).stdout;
  await stageOverlappingSyntheticDataRoot();
  try {
    const before = await storedAuthority(root, task.projectId);
    assert.equal((await coding.listStatus()).projects.find((item) => item.id === task.projectId)?.approvalScope, null);
    await assert.rejects(coding.mergeTask(task.id, task.binding!.digest), /data root/i);
    const after = await storedAuthority(root, task.projectId);
    assert.deepEqual(after.project, before.project);
    assert.deepEqual(after.grant, before.grant);
    assert.equal(after.tasks.find((item) => item.id === task.id)?.status, "failed", "stale merge approval is consumed");
    assert.deepEqual(after.tasks.find((item) => item.id === task.id)?.binding, task.binding);
    assert.equal((await exec("/usr/bin/git", ["-C", repo, "rev-parse", "HEAD"])).stdout.trim(), beforeHead);
    assert.equal((await exec("/usr/bin/git", ["-C", repo, "status", "--porcelain"])).stdout, beforeStatus);
    await assert.rejects(fs.stat(path.join(repo, "src", "new.txt")), { code: "ENOENT" });
    const restored = await fs.mkdtemp(path.join(root, "restored-data-"));
    for (const section of ["coding", "permissions"]) {
      await fs.mkdir(path.join(restored, section));
      await fs.copyFile(path.join(root, section, "store.json"), path.join(restored, section, "store.json"));
    }
    configuredDataRoot = restored;
    assert.ok((await coding.listStatus()).projects.find((item) => item.id === task.projectId)?.approvalScope);
    assert.equal((await coding.listStatus()).tasks.find((item) => item.id === task.id)?.status, "failed");
    await assert.rejects(coding.mergeTask(task.id, task.binding!.digest), /current human approval|required/i,
      "restoring a safe root cannot resurrect a consumed candidate");
  } finally {
    configuredDataRoot = path.join(root, "data");
  }
});

test("production new-file scanning and review use complete candidate text", async () => {
  const marker = "AKIA" + "A".repeat(16); // Harmless synthetic pattern, not a credential.
  const task = await run(marker);
  assert.equal(task.status, "failed");
  assert.equal(task.evidence.find(item => item.label === "Secret scan")?.ok, false);
  assert.ok(task.diff?.includes(marker));
  const valid = await run("Harmless new file");
  assert.equal(valid.status, "review_ready");
  assert.ok(valid.diff?.includes("+Harmless new file\n"));
  assert.deepEqual(valid.changedFiles, ["src/new.txt"]);
  assert.equal(checked?.candidate, confirmed);
  assert.equal(valid.diff, checked?.candidate.review);
  assert.equal(checked?.secretFree, true);
});

test("changes at validation confirmation fail review readiness without executing a toolchain", async () => {
  const task = await run("initial captured content", true);
  assert.equal(task.status, "failed");
  assert.match(task.error!.why, /changed after validation/);
  assert.ok(task.diff?.includes("+initial captured content\n"));
  assert.ok(!task.diff?.includes("synthetic check changed file"));
  await assert.rejects(fs.lstat(path.join(task.worktreePath!, "node_modules")), { code: "ENOENT" });
});
