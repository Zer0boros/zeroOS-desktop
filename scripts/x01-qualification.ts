// X01 qualification harness: harmless sentinels in disposable repositories only.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mock, test } from "node:test";

const exec = promisify(execFile);
const trustedTemp = await fs.realpath(os.tmpdir());
assert.match(trustedTemp, /^\/private\/tmp(?:\/|$)|^\/private\/var\/folders\//);
const root = await fs.mkdtemp(path.join(trustedTemp, "zeroos-x01-"));
const dataRoot = path.join(root, "data");
const sentinelRoot = path.join(root, "sentinels");
await fs.mkdir(sentinelRoot, { recursive: true });

for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_") || key === "NODE_OPTIONS" || key === "NODE_PATH") delete process.env[key];
}
process.env.HOME = path.join(root, "home");
process.env.XDG_CONFIG_HOME = path.join(root, "xdg-config");
process.env.XDG_DATA_HOME = path.join(root, "xdg-data");
process.env.XDG_CACHE_HOME = path.join(root, "xdg-cache");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.PATH = "/usr/bin:/bin";

const stub = (name: string, namedExports: Record<string, unknown>) =>
  mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
let proposedPatch = "";
stub("config", { readConfig: async () => ({ dataRoot }) });
stub("supervisor", { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {} });
stub("ramPolice", { sample: async () => ({ pressureLevel: "normal" }) });
stub("continuity", { recordModelSeen: async () => {} });
stub("modelProvider", { localMlxProvider: { chat: async () => ({ text: proposedPatch, model: "synthetic", runtime: "synthetic" }) } });
const coding = await import("../server/codingAgent.js");
const permissions = await import("../server/permissions.js");

type Result = {
  vector: string;
  codePath: string;
  executed: boolean;
  evidence: string;
  consequence: string;
  qualification: "QUALIFIED" | "NOT QUALIFIED" | "NOT REACHABLE";
};
const results: Result[] = [];
const sentinel = (name: string) => path.join(sentinelRoot, name);
async function exists(file: string) { return fs.stat(file).then(() => true, () => false); }
async function executable(file: string, content: string) {
  await fs.writeFile(file, content, { mode: 0o700 });
  await fs.chmod(file, 0o700);
}
async function git(repo: string, ...args: string[]) {
  return exec("/usr/bin/git", ["-C", repo, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
    env: process.env, timeout: 20_000, maxBuffer: 1024 * 1024,
  });
}
async function configure(repo: string, key: string, value: string) {
  await exec("/usr/bin/git", ["-C", repo, "config", "--local", key, value], { env: process.env });
}
async function repoFixture(options: { attributes?: string; tsconfig?: boolean; javascript?: boolean } = {}) {
  const repo = await fs.mkdtemp(path.join(root, "repo-"));
  await fs.mkdir(path.join(repo, "src"));
  const source = options.javascript ? "globalThis.__x01_must_not_execute = true;\n" : "synthetic context\n";
  await fs.writeFile(path.join(repo, "src", options.javascript ? "check.js" : "context.txt"), source);
  if (options.attributes) await fs.writeFile(path.join(repo, ".gitattributes"), options.attributes);
  if (options.tsconfig) {
    await fs.writeFile(path.join(repo, "tsconfig.json"), "{}\n");
    await fs.writeFile(path.join(repo, ".gitignore"), "node_modules/\n");
  }
  await git(repo, "init", "-b", "main");
  await git(repo, "-c", "user.name=zeroOS synthetic", "-c", "user.email=synthetic@example.invalid", "add", ".");
  await git(repo, "-c", "user.name=zeroOS synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--no-gpg-sign", "-m", "fixture");
  return repo;
}
function addition(name = "new.txt", text = "candidate") {
  return `diff --git a/src/${name} b/src/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/src/${name}\n@@ -0,0 +1 @@\n+${text}\n`;
}
async function runProject(project: Awaited<ReturnType<typeof coding.registerProject>>, target = "src/context.txt", patch = addition()) {
  proposedPatch = patch;
  const created = await coding.createTask({ projectId: project.id, prompt: "Synthetic qualification change", targetPaths: [target] });
  const deadline = Date.now() + 20_000;
  while ((await coding.listStatus()).activeTaskId) {
    assert.ok(Date.now() < deadline, "qualification task settled within its bound");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return (await coding.listStatus()).tasks.find(item => item.id === created.id)!;
}
async function task(repo: string, target = "src/context.txt", patch = addition()) {
  const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
  return runProject(project, target, patch);
}
function record(vector: string, codePath: string, executed: boolean, consequence: string, safeWhenAbsent = true) {
  results.push({
    vector, codePath, executed,
    evidence: executed ? `sentinel ${vector} was created` : `sentinel ${vector} remained absent`,
    consequence,
    qualification: executed ? "NOT QUALIFIED" : safeWhenAbsent ? "QUALIFIED" : "NOT REACHABLE",
  });
}

test("qualify reachable repository and toolchain execution vectors", async () => {
  // Registration calls status. A local fsmonitor helper is repository-controlled.
  {
    const repo = await repoFixture(); const mark = sentinel("core-fsmonitor"); const helper = path.join(root, "fsmonitor.sh");
    await executable(helper, `#!/bin/sh\n/bin/date +%s > '${mark}'\nexit 0\n`);
    await configure(repo, "core.fsmonitor", helper);
    await coding.inspectProject({ path: repo }).catch(() => undefined);
    record("core-fsmonitor", "inspectProject → git status --porcelain", await exists(mark), "Repository config can execute a helper during project inspection.");
  }

  // A repository-local absolute hooksPath is read during production worktree creation.
  {
    const repo = await repoFixture(); const mark = sentinel("post-checkout-hook"); const hooks = path.join(root, "hooks");
    await fs.mkdir(hooks); await executable(path.join(hooks, "post-checkout"), `#!/bin/sh\n/bin/date +%s > '${mark}'\n`);
    await configure(repo, "core.hooksPath", hooks);
    await task(repo);
    record("post-checkout-hook", "createWorktree → git worktree add", await exists(mark), "Repository hook executes before candidate validation.");
  }

  // Local clean/smudge drivers are exercised by checkout/diff paths.
  {
    const repo = await repoFixture({ attributes: "src/context.txt filter=x01\n" });
    const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
    const clean = sentinel("clean-filter"), smudge = sentinel("smudge-filter");
    const cleanHelper = path.join(root, "clean-filter.sh"), smudgeHelper = path.join(root, "smudge-filter.sh");
    await executable(cleanHelper, `#!/bin/sh\n/bin/date +%s > '${clean}'\n/bin/cat\n`);
    await executable(smudgeHelper, `#!/bin/sh\n/bin/date +%s > '${smudge}'\n/bin/cat\n`);
    await configure(repo, "filter.x01.clean", cleanHelper); await configure(repo, "filter.x01.smudge", smudgeHelper);
    await runProject(project);
    record("smudge-filter", "createWorktree → git worktree add checkout conversion", await exists(smudge), "Repository filter executes while creating the candidate worktree.");
    record("clean-filter", "runWhitelistedChecks → git diff --check", await exists(clean), "Repository filter executes while validation examines worktree content.");
  }

  // include.path can import the same executable configuration indirectly.
  {
    const repo = await repoFixture(); const mark = sentinel("include-path"); const hooks = path.join(root, "include-hooks");
    await fs.mkdir(hooks); await executable(path.join(hooks, "post-checkout"), `#!/bin/sh\n/bin/date +%s > '${mark}'\n`);
    const included = path.join(root, "included.cfg"); await fs.writeFile(included, `[core]\n\thooksPath = ${hooks}\n`);
    await configure(repo, "include.path", included); await task(repo);
    record("include-path", "git config include → createWorktree → post-checkout", await exists(mark), "Config indirection can activate an executable hook.");
  }

  // core.attributesFile can apply a filter without a repository .gitattributes file.
  {
    const repo = await repoFixture(); const mark = sentinel("attributes-file"); const helper = path.join(root, "attributes-filter.sh");
    await executable(helper, `#!/bin/sh\n/bin/date +%s > '${mark}'\n/bin/cat\n`);
    const attrs = path.join(root, "external.attributes"); await fs.writeFile(attrs, "src/context.txt filter=x01attrs\n");
    await configure(repo, "core.attributesFile", attrs); await configure(repo, "filter.x01attrs.smudge", helper);
    await task(repo);
    record("attributes-file", "core.attributesFile → worktree checkout filter", await exists(mark), "Attributes indirection can activate an executable filter.");
  }

  // Textconv/external diff config is present, but current production uses diff --check
  // and plumbing capture; test whether either helper is actually called.
  {
    const repo = await repoFixture({ attributes: "src/context.txt diff=x01diff\n" });
    const textconv = sentinel("textconv"), external = sentinel("external-diff");
    const textHelper = path.join(root, "textconv.sh"), externalHelper = path.join(root, "external-diff.sh");
    await executable(textHelper, `#!/bin/sh\n/bin/date +%s > '${textconv}'\n/bin/cat "$1"\n`);
    await executable(externalHelper, `#!/bin/sh\n/bin/date +%s > '${external}'\nexit 0\n`);
    await configure(repo, "diff.x01diff.textconv", textHelper); await configure(repo, "diff.external", externalHelper);
    await task(repo);
    record("textconv", "git diff --check / R05.1 plumbing capture", await exists(textconv), "No execution is qualified only for current invoked commands.");
    record("external-diff", "git diff --check / R05.1 plumbing capture", await exists(external), "No execution is qualified only for current invoked commands.");
  }

  // The current validation explicitly invokes the primary repository's local tsc.
  {
    const repo = await repoFixture({ tsconfig: true }); const mark = sentinel("project-local-tsc");
    const bin = path.join(repo, "node_modules", ".bin"); await fs.mkdir(bin, { recursive: true });
    await executable(path.join(bin, "tsc"), `#!/bin/sh\n/bin/date +%s > '${mark}'\nexit 0\n`);
    const result = await task(repo);
    assert.equal(result.status, "review_ready", JSON.stringify(result.error));
    record("project-local-tsc", "runWhitelistedChecks → <project>/node_modules/.bin/tsc --noEmit", await exists(mark), "Arbitrary project-local executable runs as validation and can still yield review_ready.");
  }

  // R05.2's bound application still runs an ordinary primary status check.
  // Configure the driver only after candidate capture so this isolates merge preflight.
  {
    const repo = await repoFixture({ attributes: "src/context.txt filter=x01merge\n" });
    const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
    await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ["src"] });
    const candidate = await runProject(project);
    assert.equal(candidate.status, "review_ready", JSON.stringify(candidate.error));
    const mark = sentinel("merge-clean-filter"), helper = path.join(root, "merge-clean-filter.sh");
    await executable(helper, `#!/bin/sh\n/bin/date +%s > '${mark}'\n/bin/cat\n`);
    await configure(repo, "filter.x01merge.clean", helper);
    await coding.reviewTask(candidate.id, "approve", "", candidate.binding!.digest);
    await coding.mergeTask(candidate.id, candidate.binding!.digest);
    record("merge-clean-filter", "mergePreflight → primary git status --porcelain", await exists(mark), "Repository filter executes after approval during merge preflight.");
  }

  // Candidate JavaScript is passed to node --check. Its body must not execute.
  {
    const repo = await repoFixture({ javascript: true }); const mark = sentinel("javascript-body");
    const body = `require('node:fs').writeFileSync('${mark}','executed')`;
    const result = await task(repo, "src/check.js", addition("new.js", body));
    assert.equal(result.status, "review_ready", JSON.stringify(result.error));
    record("javascript-body", "runWhitelistedChecks → process.execPath --check <candidate.js>", await exists(mark), "Current syntax-only invocation parses candidate JavaScript without evaluating its body.");
  }

  // Fixed subcommands never resolve repository aliases. Submodules are not updated;
  // R05.1 capture rejects gitlink mode before review.
  results.push({ vector: "git-alias", codePath: "fixed /usr/bin/git subcommands", executed: false,
    evidence: "source inventory contains no dynamic Git subcommand", consequence: "Repository aliases are not selected by current calls.", qualification: "NOT REACHABLE" });
  results.push({ vector: "submodule-executable", codePath: "no submodule init/update; R05.1 rejects mode 160000", executed: false,
    evidence: "source trace plus existing submodule rejection regression", consequence: "No current submodule execution path was identified.", qualification: "NOT REACHABLE" });

  for (const result of results) console.log(`X01_RESULT ${JSON.stringify(result)}`);
  assert.ok(results.some(result => result.qualification === "NOT QUALIFIED"), "qualification must preserve reproduced bypasses");
});

test.after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
