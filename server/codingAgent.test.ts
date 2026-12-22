import assert from "node:assert/strict";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { inspectProject, registerProject } from "./codingAgent.js";

const execFileAsync = promisify(execFile);

async function createCleanRepo() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-coding-project-test-"));
  await fs.mkdir(path.join(root, "src"));
  await fs.mkdir(path.join(root, "server"));
  await fs.writeFile(path.join(root, "src", "index.ts"), "export const fixture = true;\n");
  await fs.writeFile(path.join(root, "server", "index.ts"), "export const serverFixture = true;\n");
  await execFileAsync("/usr/bin/git", ["-C", root, "init", "-b", "main"]);
  await execFileAsync("/usr/bin/git", ["-C", root, "config", "user.email", "zeroos-test@example.invalid"]);
  await execFileAsync("/usr/bin/git", ["-C", root, "config", "user.name", "zeroOS isolated test"]);
  await execFileAsync("/usr/bin/git", ["-C", root, "add", "."]);
  await execFileAsync("/usr/bin/git", ["-C", root, "commit", "-m", "isolated fixture"]);
  return root;
}

test("project inspection populates the directory name and only in-repository root suggestions", async () => {
  const root = await createCleanRepo();
  try {
    const inspected = await inspectProject({ path: root });
    assert.equal(inspected.name, path.basename(root));
    assert.equal(inspected.baseBranch, "main");
    assert.deepEqual(inspected.suggestedRoots, ["server", "src"]);
    for (const suggested of inspected.suggestedRoots) {
      assert.equal(path.dirname(path.join(inspected.realPath, suggested)), inspected.realPath);
      await assert.doesNotReject(fs.stat(path.join(inspected.realPath, suggested)));
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("project inspection rejects non-Git and broad/blocked paths truthfully", async () => {
  const nonGit = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-non-git-test-"));
  const root = await createCleanRepo();
  try {
    await assert.rejects(inspectProject({ path: nonGit }), /not a Git repository/);
    await assert.rejects(inspectProject({ path: path.join(nonGit, "missing") }), /Not found/);
    await assert.rejects(inspectProject({ path: os.homedir() }), /not a Git repository|whole home|filesystem root/);
    await assert.rejects(registerProject({ path: root, allowedRoots: [".git"] }), /blocked location/);
    await assert.rejects(registerProject({ path: root, allowedRoots: ["../"] }), /allowed relative path/);
  } finally {
    await fs.rm(nonGit, { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  }
});
