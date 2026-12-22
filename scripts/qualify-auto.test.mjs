import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  backupRestoreEnvironment,
  collectTestInventory,
  evidenceCommitMatch,
  parseArgs,
  readGitIdentity,
  readWorktreeState,
  runAutoQualification,
  runEvidenceCommitMatch,
  sameGitIdentity,
  safeRecordAccepted,
} from "./qualify-auto.mjs";

import { createIsolatedRun } from "./validate-safe.mjs";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-autoqa-test-"));
  await Promise.all([
    fs.mkdir(path.join(root, "scripts"), { recursive: true }),
    fs.mkdir(path.join(root, "server"), { recursive: true }),
    fs.mkdir(path.join(root, "client"), { recursive: true }),
  ]);
  await fs.writeFile(path.join(root, "server", "safe.test.ts"), "// safe\n");
  await fs.writeFile(path.join(root, "server", "manual.test.ts"), "// manual\n");
  await fs.writeFile(path.join(root, "client", "unreviewed.test.ts"), "// unreviewed\n");
  await fs.writeFile(path.join(root, "scripts", "runner.test.mjs"), "// safe script test\n");
  await fs.writeFile(path.join(root, "scripts", "validate-safe-manifest.json"), `${JSON.stringify({
    schemaVersion: 1,
    routineSafeTests: ["scripts/runner.test.mjs", "server/safe.test.ts"],
    excludedOptIn: [{ category: "manual", reason: "explicit", files: ["server/manual.test.ts"] }],
    defaultExclusionReason: "unreviewed",
  }, null, 2)}\n`);
  return root;
}

async function passEvidence() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-autoqa-run-"));
  await fs.writeFile(path.join(dir, "run.json"), `${JSON.stringify({
    exitCode: 0,
    commands: [{ name: "safe-tests" }, { name: "typecheck-client" }],
    results: [
      { name: "safe-tests", exitCode: 0, timedOut: false },
      { name: "typecheck-client", exitCode: 0, timedOut: false },
    ],
  })}\n`);
  return { exitCode: 0, evidenceDir: dir };
}

test("argument parsing is bounded and explicit", () => {
  assert.equal(parseArgs([]).repeatSafe, 1);
  assert.equal(parseArgs([]).requireClean, false);
  assert.equal(parseArgs([]).includeBackupRestore, false);
  const parsed = parseArgs(["--repeat-safe", "3", "--include-backup-restore", "--require-clean", "--dry-run", "--evidence-base", "/tmp/example"]);
  assert.equal(parsed.repeatSafe, 3);
  assert.equal(parsed.includeBackupRestore, true);
  assert.equal(parsed.requireClean, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.evidenceBase, "/tmp/example");
  assert.throws(() => parseArgs(["--repeat-safe", "0"]), /1 through 10/);
  assert.throws(() => parseArgs(["--repeat-safe", "11"]), /1 through 10/);
  assert.throws(() => parseArgs(["--unknown"]), /Unknown option/);
});

test("inventory distinguishes reviewed, explicit opt-in, unreviewed and hidden script tests", async (t) => {
  const root = await fixture();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "scripts", "orphan.test.mjs"), "// hidden\n");
  const inventory = await collectTestInventory(root);
  assert.equal(inventory.discoveredServerClientTests, 3);
  assert.equal(inventory.routineSafeEntries, 2);
  assert.equal(inventory.routineSafeServerClientTests, 1);
  assert.equal(inventory.explicitOptInServerClientTests, 1);
  assert.equal(inventory.unreviewedServerClientTests, 1);
  assert.deepEqual(inventory.unreviewedFiles, ["client/unreviewed.test.ts"]);
  assert.deepEqual(inventory.unlistedScriptTests, ["scripts/orphan.test.mjs"]);
  const stale = JSON.parse(await fs.readFile(path.join(root, "scripts", "validate-safe-manifest.json"), "utf8"));
  stale.excludedOptIn[0].files.push("server/missing.test.ts");
  await fs.writeFile(path.join(root, "scripts", "validate-safe-manifest.json"), JSON.stringify(stale));
  await assert.rejects(collectTestInventory(root), /Excluded test file is missing/);
});

test("git identity is read without invoking repository Git hooks or status", async (t) => {
  const root = await fixture();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = path.join(root, ".git");
  await fs.mkdir(path.join(git, "refs", "heads"), { recursive: true });
  await fs.writeFile(path.join(git, "HEAD"), "ref: refs/heads/main\n");
  await fs.writeFile(path.join(git, "refs", "heads", "main"), `${"A".repeat(40)}\n`);
  assert.deepEqual(await readGitIdentity(root), {
    available: true,
    detached: false,
    head: "a".repeat(40),
    branch: "main",
  });
  assert.equal(await readWorktreeState(root).then((state) => state.state), "NOT_CHECKED");
});

test("worktree status bypasses a status alias and fsmonitor", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-autoqa-git-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-autoqa-hooks-src-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });
  const marker = path.join(outside, "FSMONITOR_RAN");
  await fs.writeFile(path.join(outside, "fsmon.sh"), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 0\n`, { mode: 0o700 });
  await execFileAsync("git", ["init"], { cwd: root });
  await fs.writeFile(path.join(root, "f"), "hi\n");
  const git = ["-c", "user.email=validation@zeroos.invalid", "-c", "user.name=zeroOS validation fixture"];
  await execFileAsync("git", [...git, "add", "f"], { cwd: root });
  await execFileAsync("git", [...git, "commit", "-m", "init"], { cwd: root });
  await execFileAsync("git", ["config", "core.fsmonitor", path.join(outside, "fsmon.sh")], { cwd: root });
  await execFileAsync("git", ["config", "alias.status", `!touch ${path.join(root, "ALIAS_RAN")}`], { cwd: root });
  const clean = await readWorktreeState(root);
  assert.equal(clean.state, "clean");
  assert.equal(clean.check, "hooks-disabled-status");
  assert.equal(await fs.stat(marker).then(() => true, () => false), false);
  assert.equal(await fs.stat(path.join(root, "ALIAS_RAN")).then(() => true, () => false), false);
  await fs.appendFile(path.join(root, "f"), "more\n");
  const dirty = await readWorktreeState(root);
  assert.equal(dirty.state, "dirty");
  assert.equal(evidenceCommitMatch(await readGitIdentity(root), dirty), "UNPROVEN");
  assert.equal(evidenceCommitMatch(await readGitIdentity(root), clean), "PROVEN");
});



test("run evidence is proven only across the same clean Git identity", () => {
  const clean = { state: "clean", reason: null, paths: [], truncated: false, check: "test" };
  const dirty = { state: "dirty", reason: null, paths: [" M package.json"], truncated: false, check: "test" };
  const start = { available: true, detached: false, head: "a".repeat(40), branch: "main" };
  const same = { available: true, detached: false, head: "a".repeat(40), branch: "main" };
  const changedHead = { available: true, detached: false, head: "b".repeat(40), branch: "main" };
  const changedBranch = { available: true, detached: false, head: "a".repeat(40), branch: "other" };
  assert.equal(sameGitIdentity(start, same), true);
  assert.equal(sameGitIdentity(start, changedHead), false);
  assert.equal(sameGitIdentity(start, changedBranch), false);
  assert.equal(runEvidenceCommitMatch(start, clean, same, clean), "PROVEN");
  assert.equal(runEvidenceCommitMatch(start, dirty, same, clean), "UNPROVEN");
  assert.equal(runEvidenceCommitMatch(start, clean, same, dirty), "UNPROVEN");
  assert.equal(runEvidenceCommitMatch(start, clean, changedHead, clean), "UNPROVEN");
});

test("dry-run reports phases but executes no validation", async (t) => {
  const root = await fixture();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const result = await runAutoQualification(root, {
    repeatSafe: 2,
    includeBackupRestore: true,
    requireClean: false,
    evidenceBase: path.join(root, "evidence"),
    dryRun: true,
    help: false,
  });
  assert.equal(result.overall, "NOT_RUN");
  assert.equal(result.evidenceCommitMatch, "UNPROVEN");
  assert.equal(result.startWorktree.state, "NOT_CHECKED");
  assert.deepEqual(result.plannedPhases.map((phase) => phase.name), ["validate-safe-01", "validate-safe-02", "backup-restore-drill"]);
  assert.equal(await fs.stat(path.join(root, "evidence")).then(() => true, () => false), false);
});

test("a failed or incomplete safe phase stops later work and is NOT_PASS", async (t) => {
  const root = await fixture();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let safeCalls = 0;
  let backupCalls = 0;
  const result = await runAutoQualification(root, {
    repeatSafe: 3,
    includeBackupRestore: true,
    requireClean: false,
    evidenceBase: path.join(root, "evidence"),
    dryRun: false,
    help: false,
  }, {
    readWorktreeState: async () => ({ state: "NOT_CHECKED", reason: "test", paths: [], truncated: false, check: "test" }),
    runSafeValidation: async () => {
      safeCalls += 1;
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-autoqa-fail-"));
      await fs.writeFile(path.join(dir, "run.json"), `${JSON.stringify({
        exitCode: 0,
        commands: [{ name: "safe-tests" }, { name: "typecheck-client" }],
        results: [{ name: "safe-tests", exitCode: 0, timedOut: false }],
      })}\n`);
      return { exitCode: 0, evidenceDir: dir };
    },
    runCommand: async () => {
      backupCalls += 1;
      return { exitCode: 0, durationMs: 1, timedOut: false, diagnostic: "", stdoutPath: root, stderrPath: root };
    },
  });
  assert.equal(safeCalls, 1);
  assert.equal(backupCalls, 0);
  assert.equal(result.overall, "NOT_PASS");
  const summary = await fs.readFile(path.join(result.evidenceDir, "summary.txt"), "utf8");
  assert.match(summary, /^overall=NOT_PASS$/m);
  assert.doesNotMatch(summary, /^overall=PASS$/m);
  assert.match(summary, /ownerAcceptance=NOT_RUN/);
  assert.equal(await fs.stat(path.join(result.evidenceDir, "validate-safe-02")).then(() => true, () => false), false);
});



test("a repository change during validation downgrades evidence and require-clean fails closed", async (t) => {
  const root = await fixture();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const clean = { state: "clean", reason: null, paths: [], truncated: false, check: "test" };

  let gitCall = 0;
  const changedHead = await runAutoQualification(root, {
    repeatSafe: 1,
    includeBackupRestore: false,
    requireClean: false,
    evidenceBase: path.join(root, "evidence-head-change"),
    dryRun: false,
    help: false,
  }, {
    readGitIdentity: async () => ({
      available: true,
      detached: false,
      head: (++gitCall === 1 ? "a" : "b").repeat(40),
      branch: "main",
    }),
    readWorktreeState: async () => clean,
    runSafeValidation: passEvidence,
  });
  assert.equal(changedHead.overall, "PASS");
  assert.equal(changedHead.record.evidenceCommitMatch, "UNPROVEN");
  assert.equal(changedHead.record.startGit.head, "a".repeat(40));
  assert.equal(changedHead.record.endGit.head, "b".repeat(40));
  let summary = await fs.readFile(path.join(changedHead.evidenceDir, "summary.txt"), "utf8");
  assert.match(summary, /startHead=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
  assert.match(summary, /endHead=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/);

  let worktreeCall = 0;
  const changedWorktree = await runAutoQualification(root, {
    repeatSafe: 1,
    includeBackupRestore: false,
    requireClean: true,
    evidenceBase: path.join(root, "evidence-worktree-change"),
    dryRun: false,
    help: false,
  }, {
    readGitIdentity: async () => ({ available: true, detached: false, head: "c".repeat(40), branch: "main" }),
    readWorktreeState: async () => (++worktreeCall === 1
      ? clean
      : { state: "dirty", reason: null, paths: [" M server/x.ts"], truncated: false, check: "test" }),
    runSafeValidation: passEvidence,
  });
  assert.equal(changedWorktree.overall, "NOT_PASS");
  assert.equal(changedWorktree.record.evidenceCommitMatch, "UNPROVEN");
  assert.match(changedWorktree.record.integrityFailure, /same clean HEAD and branch/);
  summary = await fs.readFile(path.join(changedWorktree.evidenceDir, "summary.txt"), "utf8");
  assert.match(summary, /endWorktree=dirty/);
  assert.match(summary, /integrityFailure=/);
});

test("backup/restore is opt-in and cannot inherit the owner data root", async (t) => {
  const root = await fixture();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const previous = process.env.ZEROOS_DATA_ROOT;
  process.env.ZEROOS_DATA_ROOT = "/Users/test-owner/ZeroOS";
  let seen;
  try {
    const skipped = await runAutoQualification(root, {
      repeatSafe: 1,
      includeBackupRestore: false,
      requireClean: false,
      evidenceBase: path.join(root, "evidence-skip"),
      dryRun: false,
      help: false,
    }, {
      readWorktreeState: async () => ({ state: "dirty", reason: null, paths: [" M server/x.ts"], truncated: false, check: "test" }),
      runSafeValidation: passEvidence,
      runCommand: async () => {
        throw new Error("backup ran without the opt-in flag");
      },
    });
    assert.equal(skipped.overall, "PASS");
    assert.equal(skipped.record.evidenceCommitMatch, "UNPROVEN");
    assert.match(await fs.readFile(path.join(skipped.evidenceDir, "summary.txt"), "utf8"), /startWorktree=dirty/);

    const ran = await runAutoQualification(root, {
      repeatSafe: 1,
      includeBackupRestore: true,
      requireClean: false,
      evidenceBase: path.join(root, "evidence-backup"),
      dryRun: false,
      help: false,
    }, {
      readWorktreeState: async () => ({ state: "NOT_CHECKED", reason: "test", paths: [], truncated: false, check: "test" }),
      runSafeValidation: passEvidence,
      runCommand: async (spec, context) => {
        seen = { spec, env: context.env };
        await fs.writeFile(context.env && path.join(context.evidenceDir, "backup-restore-drill.stdout.log"), "");
        await fs.writeFile(path.join(context.evidenceDir, "backup-restore-drill.stderr.log"), "");
        return {
          exitCode: 0,
          durationMs: 1,
          timedOut: false,
          diagnostic: "",
          stdoutPath: path.join(context.evidenceDir, "backup-restore-drill.stdout.log"),
          stderrPath: path.join(context.evidenceDir, "backup-restore-drill.stderr.log"),
        };
      },
    });
    assert.equal(ran.overall, "PASS");
    assert.equal(seen.spec.command, "bash");
    assert.deepEqual(seen.spec.args, ["scripts/backup-restore-drill.sh"]);
    assert.notEqual(seen.env.HOME, process.env.HOME);
    assert.equal(seen.env.ZEROOS_DATA_ROOT, undefined);
    assert.equal(Object.keys(seen.env).some((key) => key.startsWith("ZEROOS_")), false);
    assert.equal(backupRestoreEnvironment({ HOME: "/tmp/isolated", ZEROOS_DATA_ROOT: "/Users/test-owner/ZeroOS", PATH: "/usr/bin" }).ZEROOS_DATA_ROOT, undefined);
  } finally {
    if (previous === undefined) delete process.env.ZEROOS_DATA_ROOT;
    else process.env.ZEROOS_DATA_ROOT = previous;
  }
});

test("require-clean does not execute validation unless the worktree is proven clean", async (t) => {
  const root = await fixture();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let safeCalls = 0;
  const blocked = await runAutoQualification(root, {
    repeatSafe: 1,
    includeBackupRestore: false,
    requireClean: true,
    evidenceBase: path.join(root, "evidence"),
    dryRun: false,
    help: false,
  }, {
    readGitIdentity: async () => ({ available: true, detached: false, head: "b".repeat(40), branch: "main" }),
    readWorktreeState: async () => ({ state: "dirty", reason: null, paths: [" M package.json"], truncated: false, check: "test" }),
    runSafeValidation: async () => {
      safeCalls += 1;
      return passEvidence();
    },
  });
  assert.equal(safeCalls, 0);
  assert.equal(blocked.overall, "NOT_PASS");
  assert.match(await fs.readFile(path.join(blocked.evidenceDir, "summary.txt"), "utf8"), /blocked=Clean evidence was required/);

  const proven = await runAutoQualification(root, {
    repeatSafe: 1,
    includeBackupRestore: false,
    requireClean: true,
    evidenceBase: path.join(root, "evidence-clean"),
    dryRun: false,
    help: false,
  }, {
    readGitIdentity: async () => ({ available: true, detached: false, head: "c".repeat(40), branch: "main" }),
    readWorktreeState: async () => ({ state: "clean", reason: null, paths: [], truncated: false, check: "test" }),
    runSafeValidation: async () => {
      safeCalls += 1;
      return passEvidence();
    },
  });
  assert.equal(safeCalls, 1);
  assert.equal(proven.overall, "PASS");
  assert.equal(proven.record.evidenceCommitMatch, "PROVEN");
  assert.equal(safeRecordAccepted({ exitCode: 0, fatal: "x", commands: [{}], results: [{}] }), false);
});

test("this repository admits the AutoQA test and hides no script test", async () => {
  const inventory = await collectTestInventory(repoRoot);
  assert.deepEqual(inventory.unlistedScriptTests, []);
  assert.ok(inventory.routineSafeFiles.includes("scripts/qualify-auto.test.mjs"));
  assert.equal(inventory.routineSafeFiles.includes("scripts/qualify-auto.mjs"), false);
  const pkg = JSON.parse(await fs.readFile(path.join(repoRoot, "package.json"), "utf8"));
  assert.equal(pkg.scripts["qualify:auto"], "node scripts/qualify-auto.mjs");
  assert.equal(pkg.scripts["validate:safe"], "node scripts/validate-safe.mjs");
  const source = await fs.readFile(path.join(repoRoot, "scripts", "qualify-auto.mjs"), "utf8");
  assert.doesNotMatch(source, /test:server|test:client|npm run verify|server\/\*\.test|client\/\*\.test/);
});


test("consolidation removes validator evidence when system tmp differs from TMPDIR", { skip: process.platform === "win32" }, async (t) => {
  const root = await fixture();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const temporary = path.join(root, "different-os-tmp");
  await fs.mkdir(temporary);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  const isolated = await createIsolatedRun(root);
  t.after(isolated.cleanup);
  t.after(() => fs.rm(isolated.evidenceDir, { recursive: true, force: true }));
  try {
    await fs.writeFile(path.join(isolated.evidenceDir, "run.json"), JSON.stringify({
      exitCode: 0,
      commands: [{ name: "safe-tests" }],
      results: [{ name: "safe-tests", exitCode: 0, timedOut: false }],
    }));
    const result = await runAutoQualification(root, {
      ...parseArgs([]), evidenceBase: path.join(root, "evidence"),
    }, {
      runSafeValidation: async () => ({ exitCode: 0, evidenceDir: isolated.evidenceDir }),
    });
    assert.equal(result.overall, "PASS");
    assert.equal(await fs.stat(isolated.evidenceDir).then(() => true, () => false), false);
    assert.equal((await fs.stat(path.join(result.evidenceDir, "validate-safe-01", "run.json"))).isFile(), true);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
});
