import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

const exec = promisify(execFile);
const fixtureRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-s25-")));
let configuredDataRoot = path.join(fixtureRoot, "data");
mock.module("node:os", { namedExports: { ...os, homedir: () => fixtureRoot }, defaultExport: { ...os, homedir: () => fixtureRoot } });
const actualConfig = await import("./config.js");
mock.module(new URL("./config.ts", import.meta.url).href, {
  namedExports: { ...actualConfig, readConfig: async () => ({ dataRoot: configuredDataRoot, layoutVersion: 1 }) },
});
mock.module(new URL("./supervisor.ts", import.meta.url).href, {
  namedExports: { withWorkspaceRecovery: async () => { throw new Error("Recovery outside this legacy tree fixture"); }, canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {} },
});
mock.module(new URL("./ramPolice.ts", import.meta.url).href, {
  namedExports: { sample: async () => ({ pressureLevel: "high" }) },
});
const coding = await import("./codingAgent.js");
const permissions = await import("./permissions.js");
const codingRoute = await import("./routes/coding.js");
test.after(async () => { await fs.rm(fixtureRoot, { recursive: true, force: true }); });

async function git(cwd: string, ...args: string[]) {
  return (await exec("/usr/bin/git", ["-C", cwd, ...args], {
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
  })).stdout.trim();
}

async function repo() {
  const root = await fs.mkdtemp(path.join(fixtureRoot, "repo-"));
  await fs.mkdir(path.join(root, "src", "nested"), { recursive: true });
  await fs.mkdir(path.join(root, "tests"));
  await fs.mkdir(path.join(root, "node_modules"));
  await fs.writeFile(path.join(root, "src", "one.ts"), "export const one = 1;\n");
  await fs.writeFile(path.join(root, "src", "two.ts"), "export const two = 2;\n");
  await fs.writeFile(path.join(root, "src", "nested", "deep.ts"), "export const deep = 3;\n");
  await fs.writeFile(path.join(root, "src", "picture.png"), "binary fixture");
  await fs.writeFile(path.join(root, "src", "secrets.ts"), "export const fixture = true;\n");
  await fs.writeFile(path.join(root, "src", "credentials.json"), "{}\n");
  await fs.writeFile(path.join(root, "tests", "one.test.ts"), "export const test = true;\n");
  await fs.writeFile(path.join(root, "node_modules", "hidden.ts"), "hidden\n");
  await fs.writeFile(path.join(root, ".env"), "secret\n");
  await git(root, "init", "-b", "main");
  await git(root, "add", ".");
  await git(root, "-c", "user.name=S25 fixture", "-c", "user.email=s25@example.invalid", "commit", "-m", "fixture");
  return root;
}

async function approve(root: string, selected = root, roots = ["src"]) {
  const project = await coding.registerProject({ path: selected, allowedRoots: roots });
  await permissions.grantProject({ projectId: project.id, path: project.realPath, allowedRoots: project.allowedRoots });
  return project;
}

async function waitForTaskToSettle() {
  const deadline = Date.now() + 15_000;
  while ((await coding.listStatus()).activeTaskId) {
    if (Date.now() > deadline) throw new Error("Synthetic Coding task did not settle");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function stageSyntheticDataRootInside(root: string) {
  const next = path.join(root, "src");
  for (const section of ["coding", "permissions"]) {
    await fs.mkdir(path.join(next, section), { recursive: true });
    await fs.copyFile(path.join(configuredDataRoot, section, "store.json"), path.join(next, section, "store.json"));
  }
  return next;
}

test("current data-root overlap removes Coding approval scope while preserving the project and grant", async () => {
  const root = await repo();
  const project = await approve(root);
  assert.ok((await coding.listStatus()).projects.find((item) => item.id === project.id)?.approvalScope);
  const admitted = await coding.createTask({ projectId: project.id, prompt: "Change synthetic source", targetPaths: ["src/one.ts"] });
  assert.equal(admitted.status, "queued", "safe matching authority permits manual admission");
  await waitForTaskToSettle();
  const overlapping = await stageSyntheticDataRootInside(root);
  configuredDataRoot = overlapping;
  try {
    assert.equal((await coding.listStatus()).projects.find((item) => item.id === project.id)?.approvalScope, null);
    await assert.rejects(coding.listProjectTree({ projectId: project.id }), /data root/i);
  } finally {
    configuredDataRoot = path.join(fixtureRoot, "data");
  }
  assert.ok((await coding.listStatus()).projects.find((item) => item.id === project.id)?.approvalScope,
    "restoring the safe synthetic data-root boundary restores the existing approval");
});

test("manual and blank-target admission refuse a current data-root overlap before persisting", async () => {
  const root = await repo();
  const project = await approve(root);
  const overlapping = await stageSyntheticDataRootInside(root);
  configuredDataRoot = overlapping;
  try {
    const before = (await coding.listStatus()).tasks.length;
    await assert.rejects(coding.createTask({ projectId: project.id, prompt: "Change synthetic source", targetPaths: ["src/one.ts"] }), /data root|boundary|scope|approval/i);
    assert.equal((await coding.listStatus()).tasks.length, before);
    await assert.rejects(coding.createTask({ projectId: project.id, prompt: "Change synthetic source", targetPaths: [] }), /data root|boundary|scope|approval/i);
    assert.equal((await coding.listStatus()).tasks.length, before);
  } finally {
    await waitForTaskToSettle();
    configuredDataRoot = path.join(fixtureRoot, "data");
  }
});

test("the task route refuses an active grant when the current data root overlaps its repository", async () => {
  const root = await repo();
  const project = await approve(root);
  const overlapping = await stageSyntheticDataRootInside(root);
  configuredDataRoot = overlapping;
  try {
    const before = (await coding.listStatus()).tasks.length;
    await assert.rejects(codingRoute.handle({
      req: { method: "POST" } as Parameters<typeof codingRoute.handle>[0]["req"],
      res: {} as Parameters<typeof codingRoute.handle>[0]["res"],
      url: new URL("http://localhost/coding/tasks/create"),
      sessionSecret: "synthetic",
      sendJson: () => {},
      readJson: async () => ({ projectId: project.id, prompt: "Change synthetic source", targetPaths: ["src/one.ts"] }),
      streamUpload: async () => 0,
    }), /data root|boundary|scope|approval/i);
    assert.equal((await coding.listStatus()).tasks.length, before);
  } finally {
    await waitForTaskToSettle();
    configuredDataRoot = path.join(fixtureRoot, "data");
  }
});

test("manual admission requires the stored project and active grant to match before queuing", async () => {
  const root = await repo();
  const project = await approve(root, root, ["src"]);
  const updated = await coding.registerProject({ path: root, allowedRoots: ["tests"] });
  assert.equal(updated.id, project.id, "reapproval updates the same project ID");
  assert.equal((await coding.listStatus()).projects.find((item) => item.id === project.id)?.approvalScope, null);
  const before = (await coding.listStatus()).tasks.length;
  try {
    await assert.rejects(coding.createTask({ projectId: project.id, prompt: "Change synthetic test", targetPaths: ["tests/one.test.ts"] }), /approval|scope/i);
    assert.equal((await coding.listStatus()).tasks.length, before, "refusal cannot persist a queued task");
  } finally {
    await waitForTaskToSettle();
  }
  await permissions.grantProject({ projectId: project.id, path: updated.realPath, allowedRoots: updated.allowedRoots });
  assert.ok((await coding.listStatus()).projects.find((item) => item.id === project.id)?.approvalScope);
  const admitted = await coding.createTask({ projectId: project.id, prompt: "Change synthetic test", targetPaths: ["tests/one.test.ts"] });
  assert.equal(admitted.status, "queued", "manual entry remains supported with a matching grant");
  await waitForTaskToSettle();
});

test("task route cannot admit a manual target when the project ID grant has an old scope", async () => {
  const root = await repo();
  const project = await approve(root, root, ["src"]);
  await coding.registerProject({ path: root, allowedRoots: ["tests"] });
  assert.equal((await coding.listStatus()).projects.find((item) => item.id === project.id)?.approvalScope, null);
  const before = (await coding.listStatus()).tasks.length;
  try {
    await assert.rejects(codingRoute.handle({
      req: { method: "POST" } as Parameters<typeof codingRoute.handle>[0]["req"],
      res: {} as Parameters<typeof codingRoute.handle>[0]["res"],
      url: new URL("http://localhost/coding/tasks/create"),
      sessionSecret: "synthetic",
      sendJson: () => {},
      readJson: async () => ({ projectId: project.id, prompt: "Change synthetic test", targetPaths: ["tests/one.test.ts"] }),
      streamUpload: async () => 0,
    }), /approval|scope/i);
    assert.equal((await coding.listStatus()).tasks.length, before, "outer project ID authorization is insufficient");
  } finally {
    await waitForTaskToSettle();
  }
});

test("tree root exposes only approved roots and nested requests return immediate supported children", async () => {
  const root = await repo();
  const project = await approve(root, root, ["src"]);
  const rootTree = await coding.listProjectTree({ projectId: project.id });
  assert.deepEqual(rootTree.entries.map((item) => [item.path, item.kind]), [["src", "directory"]]);
  const src = await coding.listProjectTree({ projectId: project.id, directory: "src", expectedScope: rootTree.scope });
  assert.deepEqual(src.entries.map((item) => [item.path, item.kind]), [
    ["src/nested", "directory"], ["src/one.ts", "file"], ["src/two.ts", "file"],
  ]);
  const nested = await coding.listProjectTree({ projectId: project.id, directory: "src/nested", expectedScope: rootTree.scope });
  assert.deepEqual(nested.entries.map((item) => item.path), ["src/nested/deep.ts"]);
});

test("A-07 selected subdirectory returns its approved repository-relative root", async () => {
  const root = await repo();
  const selected = path.join(root, "src", "nested");
  const project = await approve(root, selected, ["src/nested"]);
  const tree = await coding.listProjectTree({ projectId: project.id });
  assert.deepEqual(tree.entries.map((item) => item.path), ["src/nested"]);
  assert.deepEqual((await coding.listProjectTree({ projectId: project.id, directory: "src/nested", expectedScope: tree.scope })).entries.map((item) => item.path), ["src/nested/deep.ts"]);
});

test("unapproved, malformed and escaped tree requests are refused", async () => {
  const root = await repo();
  const project = await coding.registerProject({ path: root, allowedRoots: ["src"] });
  await assert.rejects(coding.listProjectTree({ projectId: project.id }), /approval/i);
  await permissions.grantProject({ projectId: project.id, path: project.realPath, allowedRoots: project.allowedRoots });
  for (const directory of ["/tmp", "../tests", "src/../tests", "node_modules", ".git", "tests", "src/one.ts"]) {
    await assert.rejects(coding.listProjectTree({ projectId: project.id, directory }), /path|directory|root|scope|blocked/i, directory);
  }
  await assert.rejects(coding.listProjectTree({ projectId: project.id, directory: "C:\\Windows\\System32" }), /allowed relative path/i);
});

test("symlink entries stay hidden and direct symlink directory requests fail", async () => {
  const root = await repo();
  const outside = await fs.mkdtemp(path.join(fixtureRoot, "outside-"));
  await fs.writeFile(path.join(outside, "outside.ts"), "private\n");
  const project = await approve(root);
  await fs.symlink(outside, path.join(root, "src", "alias"));
  await fs.symlink(path.join(root, "tests", "one.test.ts"), path.join(root, "src", "alias.ts"));
  const tree = await coding.listProjectTree({ projectId: project.id, directory: "src" });
  assert.ok(!tree.entries.some((item) => item.path.includes("alias")));
  await assert.rejects(coding.listProjectTree({ projectId: project.id, directory: "src/alias" }), /symlink|directory/i);
});

test("changed approval invalidates a tree scope and selected path alias cannot escape", async () => {
  const root = await repo();
  const project = await approve(root);
  const tree = await coding.listProjectTree({ projectId: project.id });
  assert.equal((await coding.listStatus()).projects.find((item) => item.id === project.id)?.approvalScope, tree.scope);
  await permissions.grantProject({ projectId: project.id, path: project.realPath, allowedRoots: ["tests"] });
  assert.equal((await coding.listStatus()).projects.find((item) => item.id === project.id)?.approvalScope, null);
  await assert.rejects(coding.listProjectTree({ projectId: project.id, directory: "src", expectedScope: tree.scope }), /scope|approval/i);
  await assert.rejects(coding.createTask({ projectId: project.id, prompt: "Change synthetic source", targetPaths: ["src/one.ts"], expectedScope: tree.scope }), /scope|approval/i);
  const selected = path.join(root, "src");
  const narrowed = await approve(root, selected, ["src"]);
  const outside = await fs.mkdtemp(path.join(fixtureRoot, "replacement-"));
  await fs.rename(selected, path.join(root, "old-src"));
  await fs.symlink(outside, selected);
  await assert.rejects(coding.listProjectTree({ projectId: narrowed.id }), /selection|scope|alias/i);
});

test("explicit targets must still exist as regular supported files before a task is queued", async () => {
  const root = await repo();
  const project = await approve(root);
  const alias = path.join(root, "src", "alias.ts");
  await fs.symlink(path.join(root, "src", "one.ts"), alias);
  for (const target of ["src/missing.ts", "src/nested", "src/alias.ts", "src/picture.png"]) {
    await assert.rejects(coding.createTask({ projectId: project.id, prompt: "Change synthetic source", targetPaths: [target] }), /regular|supported|missing|unavailable|symlink/i, target);
  }
  assert.deepEqual((await coding.listStatus()).tasks.filter((task) => task.projectId === project.id), []);
});

test("tree results are bounded explicitly instead of silently omitting children", async () => {
  const root = await repo();
  const project = await approve(root);
  for (let index = 0; index < 205; index++) await fs.writeFile(path.join(root, "src", `extra-${index}.ts`), "x\n");
  await assert.rejects(coding.listProjectTree({ projectId: project.id, directory: "src" }), /too many|limit|bounded/i);
});

test("browsing a clean repository does not write Git metadata or source files", async () => {
  const root = await repo();
  const project = await approve(root);
  const index = path.join(root, ".git", "index");
  const before = await fs.readFile(index);
  const tree = await coding.listProjectTree({ projectId: project.id });
  await coding.listProjectTree({ projectId: project.id, directory: "src", expectedScope: tree.scope });
  assert.deepEqual(await fs.readFile(index), before);
  assert.equal(await git(root, "status", "--porcelain"), "");
});

test("a later data-root overlap cannot be browsed as Coding source", async () => {
  const root = await repo();
  const project = await approve(root);
  await fs.cp(path.join(configuredDataRoot, "coding"), path.join(root, "src", "coding"), { recursive: true });
  await fs.cp(path.join(configuredDataRoot, "permissions"), path.join(root, "src", "permissions"), { recursive: true });
  configuredDataRoot = path.join(root, "src");
  try {
    await assert.rejects(coding.listProjectTree({ projectId: project.id }), /data root/i);
  } finally {
    configuredDataRoot = path.join(fixtureRoot, "data");
  }
});

test("tree route requires the active Coding grant and returns only its approved scope", async () => {
  const root = await repo();
  const project = await coding.registerProject({ path: root, allowedRoots: ["src"] });
  const replies: Array<{ status: number; body: unknown }> = [];
  const request = async () => codingRoute.handle({
    req: { method: "GET" } as Parameters<typeof codingRoute.handle>[0]["req"],
    res: {} as Parameters<typeof codingRoute.handle>[0]["res"],
    url: new URL(`http://localhost/coding/projects/tree?projectId=${project.id}`),
    sessionSecret: "synthetic",
    sendJson: (_res, status, body) => { replies.push({ status, body }); },
    readJson: async () => ({}),
    streamUpload: async () => 0,
  });
  assert.equal(await request(), true);
  assert.equal(replies.at(-1)?.status, 403);
  await permissions.grantProject({ projectId: project.id, path: project.realPath, allowedRoots: project.allowedRoots });
  assert.equal(await request(), true);
  assert.equal(replies.at(-1)?.status, 200);
  const body = replies.at(-1)?.body as { data: { entries: Array<{ path: string }> } };
  assert.deepEqual(body.data.entries.map((item) => item.path), ["src"]);
  const scope = (replies.at(-1)?.body as { data: { scope: string } }).data.scope;
  await permissions.grantProject({ projectId: project.id, path: project.realPath, allowedRoots: ["tests"] });
  await assert.rejects(codingRoute.handle({
    req: { method: "POST" } as Parameters<typeof codingRoute.handle>[0]["req"],
    res: {} as Parameters<typeof codingRoute.handle>[0]["res"],
    url: new URL("http://localhost/coding/tasks/create"),
    sessionSecret: "synthetic",
    sendJson: (_res, status, responseBody) => { replies.push({ status, body: responseBody }); },
    readJson: async () => ({ projectId: project.id, prompt: "Change synthetic source", targetPaths: ["src/missing.ts"], expectedScope: scope }),
    streamUpload: async () => 0,
  }), /scope|approval/i);
  assert.deepEqual((await coding.listStatus()).tasks.filter((task) => task.projectId === project.id), []);
});
