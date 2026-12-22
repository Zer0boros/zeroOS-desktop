// X01.1 mitigation/requalification harness: harmless sentinels in disposable repositories only.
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
const root = await fs.mkdtemp(path.join(trustedTemp, "zeroos-x011-"));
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
let observedSentinel: string | undefined;
let phaseObservations: { phase: string; executed: boolean }[] = [];
async function observe(phase: string) {
  if (observedSentinel) phaseObservations.push({ phase, executed: await exists(observedSentinel) });
}
const actualGit = await import("../server/codingGit.js");
stub("codingGit", { ...actualGit, runCodingGit: async (...args: Parameters<typeof actualGit.runCodingGit>) => {
  try { return await actualGit.runCodingGit(...args); }
  finally { if (args[1][0] === "apply") await observe(args[1].includes("--check") ? "generated-preflight" : "generated-application"); }
} });
const actualCandidate = await import("../server/codingCandidate.js");
stub("codingCandidate", { ...actualCandidate,
  captureCodingCandidate: async (...args: Parameters<typeof actualCandidate.captureCodingCandidate>) => {
    const value = await actualCandidate.captureCodingCandidate(...args); await observe("capture-validation"); return value;
  },
  applyCodingCandidate: async (...args: Parameters<typeof actualCandidate.applyCodingCandidate>) => {
    try { return await actualCandidate.applyCodingCandidate(...args); }
    finally { await observe(args[2] ? "approved-preflight" : "approved-application"); }
  },
});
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
  assert.equal(executed, false, `${vector} must not execute`);
  results.push({
    vector, codePath, executed,
    evidence: executed ? `sentinel ${vector} was created` : `sentinel ${vector} remained absent`,
    consequence: `Corrected exercised path: ${codePath}. Historical risk: ${consequence}`,
    qualification: executed ? "NOT QUALIFIED" : safeWhenAbsent ? "QUALIFIED" : "NOT REACHABLE",
  });
}

test("requalify corrected production repository and toolchain paths", async () => {
  // Admission must not invoke a repository-controlled fsmonitor helper.
  {
    const repo = await repoFixture(); const mark = sentinel("core-fsmonitor"); const helper = path.join(root, "fsmonitor.sh");
    await executable(helper, `#!/bin/sh\n/bin/date +%s > '${mark}'\nexit 0\n`);
    await configure(repo, "core.fsmonitor", helper);
    await coding.inspectProject({ path: repo }).catch(() => undefined);
    record("core-fsmonitor", "inspectProject → complete raw-object cleanliness", await exists(mark), "Repository config can execute a helper during project inspection.");
  }

  // A repository-local absolute hooksPath is read during production worktree creation.
  {
    const repo = await repoFixture(); const mark = sentinel("post-checkout-hook"); const hooks = path.join(root, "hooks");
    await fs.mkdir(hooks); await executable(path.join(hooks, "post-checkout"), `#!/bin/sh\n/bin/date +%s > '${mark}'\n`);
    await configure(repo, "core.hooksPath", hooks);
    await task(repo);
    record("post-checkout-hook", "createWorktree → metadata-only add and raw blobs", await exists(mark), "Repository hook executes before candidate validation.");
  }

  // Clean/smudge configuration persists while corrected production paths run.
  {
    const repo = await repoFixture({ attributes: "src/context.txt filter=x01\n" });
    const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
    const clean = sentinel("clean-filter"), smudge = sentinel("smudge-filter");
    const cleanHelper = path.join(root, "clean-filter.sh"), smudgeHelper = path.join(root, "smudge-filter.sh");
    await executable(cleanHelper, `#!/bin/sh\n/bin/date +%s > '${clean}'\n/bin/cat\n`);
    await executable(smudgeHelper, `#!/bin/sh\n/bin/date +%s > '${smudge}'\n/bin/cat\n`);
    await configure(repo, "filter.x01.clean", cleanHelper); await configure(repo, "filter.x01.smudge", smudgeHelper);
    await runProject(project);
    record("smudge-filter", "createWorktree → metadata-only add and raw blobs", await exists(smudge), "Repository filter executes while creating the candidate worktree.");
    record("clean-filter", "runWhitelistedChecks → immutable candidate whitespace", await exists(clean), "Repository filter executes while validation examines worktree content.");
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
    record("textconv", "immutable whitespace / R05.1 plumbing capture", await exists(textconv), "No execution is qualified only for current invoked commands.");
    record("external-diff", "immutable whitespace / R05.1 plumbing capture", await exists(external), "No execution is qualified only for current invoked commands.");
  }

  // A hostile local tsc remains data; mandatory validation truthfully fails closed.
  {
    const repo = await repoFixture({ tsconfig: true }); const mark = sentinel("project-local-tsc");
    const bin = path.join(repo, "node_modules", ".bin"); await fs.mkdir(bin, { recursive: true });
    await executable(path.join(bin, "tsc"), `#!/bin/sh\n/bin/date +%s > '${mark}'\nexit 0\n`);
    // Tracked harmless executable keeps admission clean and exercises the actual
    // validation path; an ignored local toolchain is separately denied at admission.
    await git(repo, "add", "-f", "node_modules/.bin/tsc");
    await git(repo, "-c", "user.name=zeroOS synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--no-gpg-sign", "-m", "synthetic toolchain");
    const result = await task(repo);
    assert.equal(result.status, "failed", JSON.stringify(result.error));
    assert.equal(result.evidence.find(item => item.label === "TypeScript")?.ok, false);
    assert.match(result.evidence.find(item => item.label === "TypeScript")!.detail, /Unavailable/);
    record("project-local-tsc", "runWhitelistedChecks → TypeScript unavailable, fail closed", await exists(mark), "Arbitrary project-local executable runs as validation and can still yield review_ready.");
  }

  // R05.2 application must use raw completeness checks after approval.
  // Configure the driver only after candidate capture so this isolates merge preflight.
  {
    const repo = await repoFixture({ attributes: "src/context.txt filter=x01merge\n" });
    const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
    await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ["src"] });
    const candidate = await runProject(project);
    assert.equal(candidate.status, "review_ready", JSON.stringify(candidate.error));
    const mark = sentinel("merge-clean-filter"), helper = path.join(root, "merge-clean-filter.sh");
    await executable(helper, `#!/bin/sh\n/bin/date +%s > '${mark}'\n/bin/cat\n`);
    await coding.reviewTask(candidate.id, "approve", "", candidate.binding!.digest);
    await configure(repo, "filter.x01merge.clean", helper);
    await coding.mergeTask(candidate.id, candidate.binding!.digest);
    record("merge-clean-filter", "mergePreflight → complete raw-object cleanliness", await exists(mark), "Repository filter executes after approval during merge preflight.");
  }

  // Candidate JavaScript is passed to node --check. Its body must not execute.
  {
    const repo = await repoFixture({ javascript: true }); const mark = sentinel("javascript-body");
    const body = `require('node:fs').writeFileSync('${mark}','executed')`;
    const result = await task(repo, "src/check.js", addition("new.js", body));
    assert.equal(result.status, "review_ready", JSON.stringify(result.error));
    record("javascript-body", "runWhitelistedChecks → process.execPath --check <candidate.js>", await exists(mark), "Current syntax-only invocation parses candidate JavaScript without evaluating its body.");
  }

  // Cleanup after failed validation must unlink hostile entries without filters,
  // even with an index no longer suitable for ordinary reset/status commands.
  {
    const repo = await repoFixture({ attributes: "src/context.txt filter=x01cleanup\n" });
    const mark = sentinel("cleanup-filter"), helper = path.join(root, "cleanup.sh");
    await executable(helper, `#!/bin/sh\n/bin/date +%s > '${mark}'\n/bin/cat\n`);
    await configure(repo, "filter.x01cleanup.clean", helper);
    await configure(repo, "filter.x01cleanup.smudge", helper);
    const failed = await task(repo, "src/context.txt", addition("new.txt", "trailing whitespace \n+next"));
    assert.equal(failed.status, "failed");
    assert.equal(failed.evidence.find(item => item.label === "Candidate whitespace")?.ok, false);
    assert.deepEqual(await fs.readdir(failed.worktreePath!), [".git"]);
    const outside = path.join(root, "cleanup-outside");
    await fs.mkdir(outside); await fs.writeFile(path.join(outside, "keep"), "untouched");
    await fs.symlink(outside, path.join(failed.worktreePath!, "hostile"));
    const metadata = (await fs.readFile(path.join(failed.worktreePath!, ".git"), "utf8")).trim().slice("gitdir: ".length);
    await fs.writeFile(path.join(metadata, "index"), "malformed index");
    await coding.discardTask(failed.id);
    assert.equal(await fs.readFile(path.join(outside, "keep"), "utf8"), "untouched");
    record("cleanup-filter", "validation failure cleanup and discard of symlink-containing candidate", await exists(mark), "No checkout/reset conversion during cleanup.");
  }
  {
    const repo = await repoFixture();
    await fs.writeFile(path.join(repo, "ignored.txt"), "unreviewed");
    await assert.rejects(coding.inspectProject({ path: repo }), /clean/);
    await fs.unlink(path.join(repo, "ignored.txt"));
    await git(repo, "rm", "--cached", "src/context.txt");
    await assert.rejects(coding.inspectProject({ path: repo }), /index.*clean/);
  }

  {
    const repo = await repoFixture({ attributes: "src/context.txt filter=x01process\n" });
    const mark = sentinel("process-filter"), helper = path.join(root, "process-filter.sh");
    await executable(helper, `#!/bin/sh\n/bin/date +%s > '${mark}'\nexit 1\n`);
    await configure(repo, "filter.x01process.process", helper);
    await configure(repo, "filter.x01process.required", "true");
    const result = await task(repo);
    assert.equal(result.status, "review_ready", JSON.stringify(result.error));
    assert.equal(await fs.readFile(path.join(result.worktreePath!, "src/context.txt"), "utf8"), "synthetic context\n");
    await coding.discardTask(result.id);
    record("process-filter", "required process filter across admission/materialization/capture/discard", await exists(mark), "Required filters cannot execute or normalize raw approval bytes.");
  }
  {
    const repo = await repoFixture(); const mark = sentinel("inherited-environment");
    const helper = path.join(root, "inherited.sh");
    await executable(helper, `#!/bin/sh\n/bin/date +%s > '${mark}'\nexit 0\n`);
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "core.fsmonitor";
    process.env.GIT_CONFIG_VALUE_0 = helper;
    process.env.GIT_DIR = path.join(root, "nonexistent-misdirection");
    try { await coding.inspectProject({ path: repo }); }
    finally { for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_DIR"]) delete process.env[key]; }
    record("inherited-environment", "inspection strips inherited Git routing and executable configuration", await exists(mark), "Inherited GIT_* cannot select another repository or helper.");
    const preload = path.join(root, "preload.cjs");
    await fs.writeFile(preload, `require('node:fs').writeFileSync('${mark}', 'executed');`);
    process.env.NODE_OPTIONS = `--require=${preload}`;
    try {
      const result = await task(repo, "src/context.txt", addition("check.js", "const harmless = true;"));
      assert.equal(result.status, "review_ready", JSON.stringify(result.error));
    } finally { delete process.env.NODE_OPTIONS; }
    record("node-preload", "Node syntax validation strips inherited preload options", await exists(mark), "Syntax validation must not evaluate inherited preload code.");
  }
  {
    const repo = await repoFixture();
    await fs.writeFile(path.join(repo, "src/context.txt"), "synthetic context\r\n");
    await configure(repo, "core.autocrlf", "true");
    await assert.rejects(coding.inspectProject({ path: repo }), /clean/);
    // Ignored additions also prevent a raw complete-clean admission.
    const cleanRepo = await repoFixture({ tsconfig: true });
    await fs.mkdir(path.join(cleanRepo, "node_modules"));
    await fs.writeFile(path.join(cleanRepo, "node_modules/untracked.txt"), "untracked");
    await assert.rejects(coding.inspectProject({ path: cleanRepo }), /clean/);
  }

  {
    const repo = await repoFixture(); const hooks = path.join(root, "plumbing-hooks");
    await fs.mkdir(hooks);
    for (const name of ["post-index-change", "reference-transaction"]) {
      await executable(path.join(hooks, name), `#!/bin/sh\n/bin/date +%s > '${sentinel(name)}'\nexit 0\n`);
    }
    await configure(repo, "core.hooksPath", hooks);
    const result = await task(repo);
    assert.equal(result.status, "review_ready", JSON.stringify(result.error));
    await coding.discardTask(result.id);
    for (const name of ["post-index-change", "reference-transaction"]) {
      record(name, "metadata-only worktree creation, index-only read-tree and explicit discard/branch deletion", await exists(sentinel(name)), "New plumbing/metadata operations must also suppress executable hooks.");
    }
  }

  // Fixed subcommands never resolve repository aliases. Submodules are not updated;
  // R05.1 capture rejects gitlink mode before review.
  results.push({ vector: "git-alias", codePath: "fixed /usr/bin/git subcommands", executed: false,
    evidence: "source inventory contains no dynamic Git subcommand", consequence: "Repository aliases are not selected by current calls.", qualification: "NOT REACHABLE" });
  results.push({ vector: "submodule-executable", codePath: "no submodule init/update; R05.1 rejects mode 160000", executed: false,
    evidence: "source trace plus existing submodule rejection regression", consequence: "No current submodule execution path was identified.", qualification: "NOT REACHABLE" });

  for (const result of results) console.log(`X011_RESULT ${JSON.stringify(result)}`);
  assert.ok(results.every(result => result.qualification !== "NOT QUALIFIED"), "all exercised corrected vectors must be non-executing");
});

// Acceptance correction: the ATTRIBUTED path is the actual modified path.
// Separate tests keep generation and post-approval activation independently observable.
for (const driver of ["clean-smudge", "required-process"] as const) {
  for (const activation of ["generation", "after-approval"] as const) {
    test(`changed filtered path: ${driver}, ${activation}`, async () => {
      const repo = await repoFixture({ attributes: "src/context.txt filter=changed\n" });
      const mark = sentinel(`changed-${driver}-${activation}`);
      const helper = path.join(root, `changed-${driver}-${activation}.sh`);
      await executable(helper, `#!/bin/sh\n/bin/date +%s >> '${mark}'\n${driver === "required-process" ? "exit 1" : "/bin/cat"}\n`);
      const enable = async () => {
        if (driver === "required-process") {
          await configure(repo, "filter.changed.process", helper);
          await configure(repo, "filter.changed.required", "true");
        } else {
          await configure(repo, "filter.changed.clean", helper);
          await configure(repo, "filter.changed.smudge", helper);
        }
      };
      const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
      await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ["src"] });
      observedSentinel = mark; phaseObservations = [];
      if (activation === "generation") await enable();
      const patch = "diff --git a/src/context.txt b/src/context.txt\n--- a/src/context.txt\n+++ b/src/context.txt\n@@ -1 +1 @@\n-synthetic context\n+exact approved content\n";
      const candidate = await runProject(project, "src/context.txt", patch);
      console.log(`CHANGED_FILTER_GENERATION ${JSON.stringify({ driver, activation, status: candidate.status, executed: await exists(mark) })}`);
      assert.equal(await exists(mark), false, "generated preflight/application/capture/validation must not execute the changed-path driver");
      assert.equal(candidate.status, "review_ready", JSON.stringify(candidate.error));
      assert.equal(await fs.readFile(path.join(candidate.worktreePath!, "src/context.txt"), "utf8"), "exact approved content\n");
      const indexBefore = (await git(repo, "ls-files", "--stage", "-z")).stdout;
      await coding.reviewTask(candidate.id, "approve", "", candidate.binding!.digest);
      if (activation === "after-approval") await enable();
      let merged: Awaited<ReturnType<typeof coding.mergeTask>> | undefined;
      let failure: unknown;
      try { merged = await coding.mergeTask(candidate.id, candidate.binding!.digest); } catch (error) { failure = error; }
      console.log(`CHANGED_FILTER_APPROVAL ${JSON.stringify({ driver, activation, status: merged?.status, executed: await exists(mark), failure: String(failure ?? "") })}`);
      assert.equal(await exists(mark), false, "approved preflight and actual application must not execute the changed-path driver");
      assert.equal(merged?.status, "merged", String(failure));
      assert.equal(await fs.readFile(path.join(repo, "src/context.txt"), "utf8"), candidate.binding!.candidate.entries[0].after!.text);
      assert.equal((await git(repo, "ls-files", "--stage", "-z")).stdout, indexBefore, "primary index remains at the base");
      assert.equal((await git(candidate.worktreePath!, "ls-files", "--stage", "-z")).stdout, indexBefore, "candidate index restored to the base");
      for (const phase of ["generated-preflight", "generated-application", "capture-validation", "approved-preflight", "approved-application"]) {
        const observations = phaseObservations.filter(item => item.phase === phase);
        assert.ok(observations.length, `${phase} actually exercised`);
        assert.ok(observations.every(item => !item.executed), `${phase} sentinel absent`);
      }
      console.log(`CHANGED_FILTER_PHASES ${JSON.stringify({ driver, activation, observations: phaseObservations })}`);
      observedSentinel = undefined;
      await assert.rejects(coding.mergeTask(candidate.id, candidate.binding!.digest), /repeated|approval/);
    });
  }
}

test("index-only interpretation failure restores candidate index and remains safely discardable", async () => {
  const repo = await repoFixture();
  const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
  const index = (await git(repo, "ls-files", "--stage", "-z")).stdout;
  const failed = await runProject(project, "src/context.txt", "diff --git a/src/context.txt b/src/context.txt\n--- a/src/context.txt\n+++ b/src/context.txt\n@@ -1 +1 @@\n-wrong before image\n+unapproved\n");
  assert.equal(failed.status, "failed");
  assert.equal((await git(failed.worktreePath!, "ls-files", "--stage", "-z")).stdout, index);
  assert.equal(await fs.readFile(path.join(failed.worktreePath!, "src/context.txt"), "utf8"), "synthetic context\n");
  await coding.discardTask(failed.id);
  await assert.rejects(fs.lstat(failed.worktreePath!), { code: "ENOENT" });
});

test("approved replacement does not mutate a hardlink outside the approved root", async () => {
  const repo = await repoFixture(); const outside = path.join(root, "outside-hardlink.txt");
  await fs.link(path.join(repo, "src/context.txt"), outside);
  const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
  await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ["src"] });
  const candidate = await runProject(project, "src/context.txt", "diff --git a/src/context.txt b/src/context.txt\n--- a/src/context.txt\n+++ b/src/context.txt\n@@ -1 +1 @@\n-synthetic context\n+approved replacement\n");
  assert.equal(candidate.status, "review_ready");
  await coding.reviewTask(candidate.id, "approve", "", candidate.binding!.digest);
  await coding.mergeTask(candidate.id, candidate.binding!.digest);
  assert.equal(await fs.readFile(outside, "utf8"), "synthetic context\n");
  assert.equal(await fs.readFile(path.join(repo, "src/context.txt"), "utf8"), "approved replacement\n");
});

test("raw interpretation and approved images preserve file-directory transitions", async () => {
  const repo = await repoFixture();
  await fs.mkdir(path.join(repo, "src/directory"));
  await fs.writeFile(path.join(repo, "src/directory/old.txt"), "old\n");
  await git(repo, "add", ".");
  await git(repo, "-c", "user.name=zeroOS synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "--no-gpg-sign", "-m", "directory fixture");
  const project = await coding.registerProject({ path: repo, allowedRoots: ["src"] });
  await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ["src"] });
  const patch = [
    "diff --git a/src/context.txt b/src/context.txt\ndeleted file mode 100644\n--- a/src/context.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-synthetic context\n",
    "diff --git a/src/context.txt/nested/new.txt b/src/context.txt/nested/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/context.txt/nested/new.txt\n@@ -0,0 +1 @@\n+new nested content\n",
    "diff --git a/src/directory/old.txt b/src/directory/old.txt\ndeleted file mode 100644\n--- a/src/directory/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n",
    "diff --git a/src/directory b/src/directory\nnew file mode 100644\n--- /dev/null\n+++ b/src/directory\n@@ -0,0 +1 @@\n+replacement file\n",
  ].join("");
  const candidate = await runProject(project, "src/context.txt", patch);
  assert.equal(candidate.status, "review_ready", JSON.stringify(candidate.error));
  await coding.reviewTask(candidate.id, "approve", "", candidate.binding!.digest);
  assert.equal((await coding.mergeTask(candidate.id, candidate.binding!.digest)).status, "merged");
  assert.equal(await fs.readFile(path.join(repo, "src/context.txt/nested/new.txt"), "utf8"), "new nested content\n");
  assert.equal(await fs.readFile(path.join(repo, "src/directory"), "utf8"), "replacement file\n");
});

test.after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
