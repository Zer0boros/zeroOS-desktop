import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

const exec = promisify(execFile);
const fixtureRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-a07-")));
const actualConfig = await import("./config.js");
mock.module(new URL("./config.ts", import.meta.url).href, {
  namedExports: { ...actualConfig, readConfig: async () => ({ dataRoot: path.join(fixtureRoot, "data"), layoutVersion: 1 }) },
});
mock.module(new URL("./supervisor.ts", import.meta.url).href, {
  namedExports: { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {} },
});
const { createTask, inspectProject, registerProject } = await import("./codingAgent.js");
test.after(async () => { await fs.rm(fixtureRoot, { recursive: true, force: true }); });

async function git(cwd: string, ...args: string[]) {
  const result = await exec("/usr/bin/git", ["-C", cwd, ...args], {
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
  });
  return result.stdout.trim();
}

async function repo() {
  const root = await fs.mkdtemp(path.join(fixtureRoot, "repo-"));
  await fs.mkdir(path.join(root, "src", "module"), { recursive: true });
  await fs.writeFile(path.join(root, "src", "module", "index.ts"), "export const synthetic = true;\n");
  await fs.writeFile(path.join(root, "outside.ts"), "export const outside = true;\n");
  await git(root, "init", "-b", "main");
  await git(root, "add", ".");
  await git(root, "-c", "user.name=A07 fixture", "-c", "user.email=a07@example.invalid", "commit", "-m", "fixture");
  return root;
}

test("a clean selected subdirectory retains its canonical path and Git root", async () => {
  const root = await repo();
  const selected = path.join(root, "src", "module");
  const top = await inspectProject({ path: root });
  assert.equal(top.path, root);
  assert.equal(top.realPath, root);
  const nested = await inspectProject({ path: selected });
  assert.equal(nested.path, selected);
  assert.equal(nested.realPath, root);
  assert.equal(nested.name, path.basename(root));
  assert.deepEqual(nested.suggestedRoots, ["src/module"]);
});

test("registration cannot approve a root above or outside the selected subdirectory", async () => {
  const root = await repo();
  const selected = path.join(root, "src", "module");
  await assert.rejects(registerProject({ path: selected, allowedRoots: ["src"] }), /selected directory|approved selection/i);
  await assert.rejects(registerProject({ path: selected, allowedRoots: ["../outside.ts"] }), /allowed relative path/);
  const project = await registerProject({ path: selected, allowedRoots: ["src/module"] });
  assert.equal(project.path, selected);
  assert.equal(project.realPath, root);
  assert.deepEqual(project.allowedRoots, ["src/module"]);
});

test("non-Git paths and symlinked allowed roots cannot become repository authority", async () => {
  const root = await repo();
  const selected = path.join(root, "src", "module");
  const outside = await fs.mkdtemp(path.join(fixtureRoot, "outside-"));
  await assert.rejects(inspectProject({ path: outside }), /not a Git repository/);
  const alias = path.join(selected, "outside");
  await fs.symlink(outside, alias);
  await assert.rejects(registerProject({ path: selected, allowedRoots: ["src/module/outside"] }), /symlink|outside the selected directory/);
  await assert.rejects(inspectProject({ path: alias }), /not a Git repository/);
  await fs.unlink(alias);
  const insideAlias = path.join(fixtureRoot, "selected-alias");
  await fs.symlink(selected, insideAlias);
  const inspection = await inspectProject({ path: insideAlias });
  assert.equal(inspection.path, selected);
  assert.equal(inspection.realPath, root);
});

test("a selected symlink inside one repository cannot redirect approval into another", async () => {
  const root = await repo();
  const other = await repo();
  const alias = path.join(root, "src", "module", "redirect");
  await fs.symlink(other, alias);
  await assert.rejects(inspectProject({ path: alias }), /outside|ambiguous|alias/i);
  const parentAlias = path.join(root, "linked-parent");
  await fs.symlink(other, parentAlias);
  await assert.rejects(inspectProject({ path: path.join(parentAlias, "src", "module") }), /outside|ambiguous|alias/i);
});

test("nested Git repository is identified as itself, not the enclosing repository", async () => {
  const outer = await repo();
  const inner = path.join(outer, "nested");
  await fs.mkdir(path.join(inner, "src"), { recursive: true });
  await fs.writeFile(path.join(inner, "src", "inner.ts"), "export const inner = true;\n");
  await git(inner, "init", "-b", "nested");
  await git(inner, "add", ".");
  await git(inner, "-c", "user.name=A07 fixture", "-c", "user.email=a07@example.invalid", "commit", "-m", "nested fixture");
  const inspected = await inspectProject({ path: path.join(inner, "src") });
  assert.equal(inspected.realPath, inner);
  assert.equal(inspected.path, path.join(inner, "src"));
  assert.deepEqual(inspected.suggestedRoots, ["src"]);
});

test("linked Git worktree selection retains that worktree as its repository root", async () => {
  const primary = await repo();
  const linked = path.join(fixtureRoot, "linked-worktree");
  await git(primary, "worktree", "add", "-b", "linked-a07", linked);
  const selected = path.join(linked, "src", "module");
  const inspected = await inspectProject({ path: selected });
  assert.equal(inspected.path, selected);
  assert.equal(inspected.realPath, linked);
  assert.equal(inspected.baseBranch, "linked-a07");
});

test("read-only discovery does not change synthetic Git metadata or the index", async () => {
  const root = await repo();
  async function metadata() {
    const records: string[] = [];
    async function walk(dir: string, prefix = "") {
      for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        const rel = path.join(prefix, entry.name);
        if (entry.isDirectory()) await walk(full, rel);
        else records.push(`${rel}:${createHash("sha256").update(await fs.readFile(full)).digest("hex")}`);
      }
    }
    await walk(path.join(root, ".git"));
    return records;
  }
  const before = await metadata();
  await inspectProject({ path: path.join(root, "src", "module") });
  assert.deepEqual(await metadata(), before);
  assert.equal(await git(root, "status", "--porcelain"), "");
});

test("approved nested repository identity is the ID sent by the Coding submission helper", async () => {
  const root = await repo();
  const project = await registerProject({ path: path.join(root, "src", "module"), allowedRoots: ["src/module"] });
  const client = await import("../src/lib/zeroos/codingApi.js");
  const visible = client.selectCodingProject([project], project.id);
  assert.equal(visible?.path, path.join(root, "src", "module"));
  assert.equal(visible?.realPath, root);
  const originalFetch = globalThis.fetch;
  const submitted: Array<{ projectId: string; targetPaths: string[] }> = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { projectId: string; targetPaths: string[] };
    submitted.push(body);
    return Response.json({ ok: true, data: { id: "synthetic-task", ...body } });
  };
  try {
    await client.createCodingTask({ projectId: visible!.id, prompt: "Edit synthetic source", targetPaths: ["src/module/index.ts"] });
  } finally { globalThis.fetch = originalFetch; }
  assert.deepEqual(submitted, [{ projectId: project.id, prompt: "Edit synthetic source", targetPaths: ["src/module/index.ts"] }]);
});

test("reapproval records the new canonical selection without widening allowed roots", async () => {
  const root = await repo();
  const original = await registerProject({ path: root, allowedRoots: ["src"] });
  const selected = path.join(root, "src", "module");
  const narrowed = await registerProject({ path: selected, allowedRoots: ["src/module"] });
  assert.equal(narrowed.id, original.id);
  assert.equal(narrowed.path, selected);
  assert.equal(narrowed.realPath, root);
  assert.deepEqual(narrowed.allowedRoots, ["src/module"]);
  await assert.rejects(registerProject({ path: selected, allowedRoots: ["src"] }), /outside the selected directory/);
});

test("admission refuses a selected directory that is replaced by an outside alias", async () => {
  const root = await repo();
  const selected = path.join(root, "src", "module");
  const project = await registerProject({ path: selected, allowedRoots: ["src/module"] });
  const outside = await fs.mkdtemp(path.join(fixtureRoot, "replacement-"));
  await fs.rename(selected, path.join(root, "src", "old-module"));
  await fs.symlink(outside, selected);
  await assert.rejects(createTask({ projectId: project.id, prompt: "Synthetic admission", targetPaths: ["src/module/index.ts"] }), /selection|scope changed/);
});
