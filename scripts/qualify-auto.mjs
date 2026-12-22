import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { createIsolatedRun, loadManifest, runCommand, runSafeValidation, validateManifest } from "./validate-safe.mjs";

const execFileAsync = promisify(execFile);
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_EVIDENCE_BASE = path.join(os.tmpdir(), "zeroos-autoqa-evidence");
const BACKUP_RESTORE_TIMEOUT_MS = 10 * 60_000;
const WORKTREE_PATH_LIMIT = 50;

function usage() {
  return `Usage: node scripts/qualify-auto.mjs [options]\n\n` +
    `Runs the reviewed routine-safe zeroOS validation unattended and writes one consolidated evidence directory.\n` +
    `It does not broaden the validate:safe allowlist, run installed/model qualification, or claim owner acceptance.\n\n` +
    `Options:\n` +
    `  --repeat-safe <n>          Repeat the complete reviewed validate:safe run n times (1-10).\n` +
    `  --include-backup-restore  Also run the isolated backup/restore drill (explicit opt-in).\n` +
    `  --require-clean           NOT_PASS unless the run starts and ends at the same observed clean HEAD and branch.\n` +
    `  --evidence-base <path>    Parent directory for consolidated evidence.\n` +
    `  --dry-run                 Inventory coverage and planned phases without executing validation.\n` +
    `  --help                    Show this help.\n`;
}

export function parseArgs(argv) {
  const options = {
    repeatSafe: 1,
    includeBackupRestore: false,
    requireClean: false,
    evidenceBase: DEFAULT_EVIDENCE_BASE,
    dryRun: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--include-backup-restore") {
      options.includeBackupRestore = true;
      continue;
    }
    if (argument === "--require-clean") {
      options.requireClean = true;
      continue;
    }
    if (argument === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    if (argument === "--repeat-safe") {
      const raw = argv[++index];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--repeat-safe requires an integer from 1 through 10.");
      const value = Number(raw);
      if (value < 1 || value > 10) throw new Error("--repeat-safe requires an integer from 1 through 10.");
      options.repeatSafe = value;
      continue;
    }
    if (argument === "--evidence-base") {
      const raw = argv[++index];
      if (!raw) throw new Error("--evidence-base requires a path.");
      options.evidenceBase = path.resolve(raw);
      continue;
    }
    throw new Error(`Unknown option: ${argument}`);
  }

  return options;
}

async function listTestFiles(repoRoot) {
  const files = [];
  for (const directory of ["server", "client"]) {
    for (const name of await fs.readdir(path.join(repoRoot, directory))) {
      if (name.endsWith(".test.ts")) files.push(`${directory}/${name}`);
    }
  }
  return files.sort();
}

export async function collectTestInventory(repoRoot = DEFAULT_REPO_ROOT) {
  const manifest = await loadManifest(repoRoot);
  const reviewed = await validateManifest(manifest, repoRoot);
  const discovered = await listTestFiles(repoRoot);
  const explicitFiles = reviewed.exclusions.flatMap((entry) => entry.files);
  const known = new Set([...reviewed.selectedTests, ...explicitFiles]);
  const scriptNames = (await fs.readdir(path.join(repoRoot, "scripts"))).filter((name) => name.endsWith(".test.mjs"));
  const unlistedScriptTests = scriptNames.map((name) => `scripts/${name}`).filter((file) => !known.has(file)).sort();
  return {
    discoveredServerClientTests: discovered.length,
    routineSafeEntries: reviewed.selectedTests.length,
    routineSafeServerClientTests: reviewed.selectedTests.filter((file) => file.endsWith(".test.ts")).length,
    explicitOptInServerClientTests: explicitFiles.length,
    unreviewedServerClientTests: reviewed.unreviewed.length,
    unlistedScriptTests,
    routineSafeFiles: reviewed.selectedTests,
    explicitOptIn: reviewed.exclusions,
    unreviewedFiles: reviewed.unreviewed,
    defaultExclusionReason: reviewed.defaultExclusionReason,
  };
}

async function resolveGitDir(repoRoot) {
  const dotGit = path.join(repoRoot, ".git");
  const stat = await fs.stat(dotGit).catch(() => null);
  if (!stat) return null;
  if (stat.isDirectory()) return dotGit;
  if (!stat.isFile()) return null;
  const pointer = (await fs.readFile(dotGit, "utf8")).trim();
  const match = /^gitdir:\s*(.+)$/i.exec(pointer);
  if (!match) return null;
  return path.resolve(repoRoot, match[1]);
}

async function packedRef(gitDir, ref) {
  const content = await fs.readFile(path.join(gitDir, "packed-refs"), "utf8").catch(() => "");
  for (const line of content.split(/\r?\n/)) {
    if (!line || line.startsWith("#") || line.startsWith("^")) continue;
    const separator = line.indexOf(" ");
    if (separator > 0 && line.slice(separator + 1) === ref) return line.slice(0, separator).toLowerCase();
  }
  return null;
}

export async function readGitIdentity(repoRoot = DEFAULT_REPO_ROOT) {
  const gitDir = await resolveGitDir(repoRoot);
  if (!gitDir) return { available: false, reason: ".git metadata is unavailable in this snapshot." };

  const headText = (await fs.readFile(path.join(gitDir, "HEAD"), "utf8")).trim();
  if (/^[0-9a-f]{40}$/i.test(headText)) {
    return { available: true, detached: true, head: headText.toLowerCase(), branch: null };
  }
  const match = /^ref:\s*(.+)$/.exec(headText);
  if (!match) return { available: false, reason: "Git HEAD is not in a recognized format." };
  const ref = match[1];
  const direct = await fs.readFile(path.join(gitDir, ref), "utf8").then((value) => value.trim(), () => null);
  const head = (direct ?? await packedRef(gitDir, ref) ?? "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(head)) return { available: false, reason: `Unable to resolve ${ref}.` };
  const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
  return { available: true, detached: false, head, branch };
}

export function evidenceCommitMatch(git, worktree) {
  const headOk = Boolean(git?.available) && /^[0-9a-f]{40}$/.test(git.head ?? "");
  return headOk && worktree?.state === "clean" ? "PROVEN" : "UNPROVEN";
}

export function sameGitIdentity(startGit, endGit) {
  if (!startGit?.available || !endGit?.available) return false;
  if (!/^[0-9a-f]{40}$/.test(startGit.head ?? "") || !/^[0-9a-f]{40}$/.test(endGit.head ?? "")) return false;
  return startGit.head === endGit.head
    && startGit.detached === endGit.detached
    && (startGit.branch ?? null) === (endGit.branch ?? null);
}

export function runEvidenceCommitMatch(startGit, startWorktree, endGit, endWorktree) {
  return evidenceCommitMatch(startGit, startWorktree) === "PROVEN"
    && evidenceCommitMatch(endGit, endWorktree) === "PROVEN"
    && sameGitIdentity(startGit, endGit)
    ? "PROVEN"
    : "UNPROVEN";
}

export async function readWorktreeState(repoRoot = DEFAULT_REPO_ROOT) {
  const identity = await readGitIdentity(repoRoot);
  if (!identity.available) {
    return { state: "NOT_CHECKED", reason: identity.reason, paths: [], truncated: false, check: "git-metadata-unavailable" };
  }
  const hooks = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-autoqa-hooks-"));
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_OPTIONAL_LOCKS: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[key];
  try {
    const { stdout } = await execFileAsync("git", [
      "-C", path.resolve(repoRoot),
      "-c", "alias.status=",
      "-c", "core.fsmonitor=",
      "-c", `core.hooksPath=${hooks}`,
      "--no-pager",
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "-z",
    ], { timeout: 15_000, maxBuffer: 1024 * 1024, env });
    const entries = stdout.split("\0").filter((entry) => entry.length > 0);
    return {
      state: entries.length === 0 ? "clean" : "dirty",
      reason: null,
      paths: entries.slice(0, WORKTREE_PATH_LIMIT).map((entry) => entry.replace(/[\r\n]/g, " ")),
      truncated: entries.length > WORKTREE_PATH_LIMIT,
      check: "hooks-disabled-status",
    };
  } catch (error) {
    return {
      state: "NOT_CHECKED",
      reason: error instanceof Error ? error.message : "git status could not be collected",
      paths: [],
      truncated: false,
      check: "hooks-disabled-status-failed",
    };
  } finally {
    await fs.rm(hooks, { recursive: true, force: true });
  }
}

export function backupRestoreEnvironment(isolatedEnv) {
  const env = { ...isolatedEnv };
  for (const key of Object.keys(env)) {
    if (key.startsWith("ZEROOS_") || key === "GIT_DIR" || key === "GIT_WORK_TREE" || key === "GIT_INDEX_FILE" || key === "GIT_PREFIX") {
      delete env[key];
    }
  }
  return env;
}

export function safeRecordAccepted(runRecord) {
  if (!runRecord || runRecord.exitCode !== 0 || runRecord.fatal) return false;
  if (!Array.isArray(runRecord.commands) || !Array.isArray(runRecord.results)) return false;
  if (runRecord.commands.length === 0 || runRecord.results.length !== runRecord.commands.length) return false;
  const byName = new Map(runRecord.results.map((result) => [result.name, result]));
  return runRecord.commands.every((command) => {
    const result = byName.get(command.name);
    return Boolean(result) && result.exitCode === 0 && result.timedOut !== true;
  });
}

function timestamp() {
  return new Date().toISOString().replaceAll(":", "-");
}

function summaryText(record) {
  const lines = [
    "zeroOS AutoQA",
    `overall=${record.overall}`,
    `evidenceCommitMatch=${record.evidenceCommitMatch}`,
    `startEvidenceCommitMatch=${record.startEvidenceCommitMatch}`,
    `startWorktree=${record.startWorktree?.state ?? "NOT_CHECKED"}`,
    `startWorktreeCheck=${record.startWorktree?.check ?? "none"}`,
    `endWorktree=${record.endWorktree?.state ?? "NOT_CHECKED"}`,
    `endWorktreeCheck=${record.endWorktree?.check ?? "none"}`,
    `startedAt=${record.startedAt}`,
    `finishedAt=${record.finishedAt ?? ""}`,
    `routineSafeEntries=${record.inventory.routineSafeEntries}`,
    `discoveredServerClientTests=${record.inventory.discoveredServerClientTests}`,
    `explicitOptInServerClientTests=${record.inventory.explicitOptInServerClientTests}`,
    `unreviewedServerClientTests=${record.inventory.unreviewedServerClientTests}`,
    `unlistedScriptTests=${record.inventory.unlistedScriptTests?.length ?? 0}`,
  ];
  if (record.startGit?.available) {
    lines.push(`startHead=${record.startGit.head}`);
    lines.push(`startBranch=${record.startGit.branch ?? "DETACHED"}`);
  } else {
    lines.push("startGitIdentity=unavailable");
  }
  if (record.endGit?.available) {
    lines.push(`endHead=${record.endGit.head}`);
    lines.push(`endBranch=${record.endGit.branch ?? "DETACHED"}`);
  } else {
    lines.push("endGitIdentity=unavailable");
  }
  if (record.startWorktree?.state === "dirty") {
    for (const entry of record.startWorktree.paths) lines.push(`startDirty=${entry}`);
    if (record.startWorktree.truncated) lines.push("startDirty=TRUNCATED");
  }
  if (record.endWorktree?.state === "dirty") {
    for (const entry of record.endWorktree.paths) lines.push(`endDirty=${entry}`);
    if (record.endWorktree.truncated) lines.push("endDirty=TRUNCATED");
  }
  if (record.blocked) lines.push(`blocked=${record.blocked}`);
  if (record.integrityFailure) lines.push(`integrityFailure=${record.integrityFailure}`);
  if (record.fatal) lines.push(`fatal=${record.fatal}`);
  for (const phase of record.phases) {
    lines.push(`phase=${phase.name}|${phase.status}|exit=${phase.exitCode ?? ""}|durationMs=${phase.durationMs ?? ""}`);
  }
  lines.push("ownerAcceptance=NOT_RUN");
  lines.push("installedModelQualification=NOT_RUN");
  lines.push("finalSoak=NOT_RUN");
  lines.push("limit=A NOT_RUN or incomplete phase is not a PASS.");
  lines.push("limit=Installed qualification, soak, and owner acceptance were not run.");
  lines.push("limit=evidenceCommitMatch=PROVEN requires the same clean HEAD and branch at both start and finish.");
  lines.push("limit=The repository was observed at the same clean HEAD and branch at the beginning and end only when evidenceCommitMatch=PROVEN; this does not prove continuous absence of transient edits.");
  return `${lines.join("\n")}\n`;
}

async function writeRecord(evidenceDir, record) {
  await fs.writeFile(path.join(evidenceDir, "autoqa.json"), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  await fs.writeFile(path.join(evidenceDir, "summary.txt"), summaryText(record), { mode: 0o600 });
}

async function removeCopiedEvidence(source, consolidated, repoRoot) {
  const src = await fs.realpath(source).catch(() => null);
  if (!src) return;
  const temporaryRoots = await Promise.all([os.tmpdir(), os.platform() === "win32" ? os.tmpdir() : "/tmp"].map((root) => fs.realpath(root)));
  const kept = await fs.realpath(consolidated);
  const repo = await fs.realpath(repoRoot);
  const inside = (parent, child) => child === parent || child.startsWith(`${parent}${path.sep}`);
  if (!temporaryRoots.some((root) => inside(root, src)) || inside(kept, src) || inside(repo, src)) return;
  await fs.rm(src, { recursive: true, force: true });
}

function plannedPhaseNames(options) {
  return [
    ...Array.from({ length: options.repeatSafe }, (_, index) => `validate-safe-${String(index + 1).padStart(2, "0")}`),
    ...(options.includeBackupRestore ? ["backup-restore-drill"] : []),
  ];
}

export async function runAutoQualification(repoRoot = DEFAULT_REPO_ROOT, options = parseArgs([]), deps = {}) {
  const inventory = await collectTestInventory(repoRoot);
  const readGit = deps.readGitIdentity ?? readGitIdentity;
  const readWorktree = deps.readWorktreeState ?? readWorktreeState;
  const startGit = await readGit(repoRoot);
  const startWorktree = await readWorktree(repoRoot);
  const startMatch = evidenceCommitMatch(startGit, startWorktree);
  const planned = plannedPhaseNames(options).map((name) => ({
    name,
    kind: name === "backup-restore-drill" ? "explicit-opt-in" : "routine-safe",
  }));

  if (options.dryRun) {
    return {
      dryRun: true,
      inventory,
      startGit,
      startWorktree,
      startEvidenceCommitMatch: startMatch,
      evidenceCommitMatch: "UNPROVEN",
      plannedPhases: planned,
      overall: "NOT_RUN",
    };
  }

  const evidenceDir = path.join(path.resolve(options.evidenceBase), `${timestamp()}-${process.pid}-${randomUUID()}`);
  await fs.mkdir(evidenceDir, { recursive: true, mode: 0o700 });
  const record = {
    schemaVersion: 2,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    overall: "RUNNING",
    startEvidenceCommitMatch: startMatch,
    evidenceCommitMatch: "UNPROVEN",
    repoRoot,
    startGit,
    startWorktree,
    endGit: null,
    endWorktree: null,
    inventory,
    options: {
      repeatSafe: options.repeatSafe,
      includeBackupRestore: options.includeBackupRestore,
      requireClean: options.requireClean,
    },
    boundaries: {
      repositoryObservation: "The repository was observed at the same clean HEAD and branch at the beginning and end of the qualification run only when evidenceCommitMatch=PROVEN. This does not prove continuous absence of transient edits.",
      ownerAcceptance: "NOT_RUN",
      installedModelQualification: "NOT_RUN",
      finalSoak: "NOT_RUN",
      note: "AutoQA only executes the existing reviewed routine-safe validation plus an explicitly requested isolated backup/restore drill. It does not expand safe-test admission.",
    },
    phases: [],
  };
  await writeRecord(evidenceDir, record);

  const finalizeRepositoryEvidence = async () => {
    try {
      record.endGit = await readGit(repoRoot);
    } catch (error) {
      record.endGit = { available: false, reason: error instanceof Error ? error.message : "End Git identity could not be collected." };
    }
    try {
      record.endWorktree = await readWorktree(repoRoot);
    } catch (error) {
      record.endWorktree = {
        state: "NOT_CHECKED",
        reason: error instanceof Error ? error.message : "End worktree state could not be collected.",
        paths: [],
        truncated: false,
        check: "end-status-failed",
      };
    }
    record.evidenceCommitMatch = runEvidenceCommitMatch(
      record.startGit,
      record.startWorktree,
      record.endGit,
      record.endWorktree,
    );
  };

  if (options.requireClean && startMatch !== "PROVEN") {
    record.blocked = `Clean evidence was required but startEvidenceCommitMatch=${startMatch} startWorktree=${startWorktree.state}.`;
    await finalizeRepositoryEvidence();
    record.finishedAt = new Date().toISOString();
    record.overall = "NOT_PASS";
    await writeRecord(evidenceDir, record);
    return { dryRun: false, overall: record.overall, evidenceDir, record };
  }

  const runSafe = deps.runSafeValidation ?? runSafeValidation;
  const run = deps.runCommand ?? runCommand;
  const isolate = deps.createIsolatedRun ?? createIsolatedRun;
  let failed = false;
  try {
    for (let index = 0; index < options.repeatSafe; index += 1) {
      const name = `validate-safe-${String(index + 1).padStart(2, "0")}`;
      const started = Date.now();
      const result = await runSafe(repoRoot);
      const destination = path.join(evidenceDir, name);
      await fs.cp(result.evidenceDir, destination, { recursive: true, force: false, errorOnExist: true });
      let runRecord = null;
      try {
        runRecord = JSON.parse(await fs.readFile(path.join(destination, "run.json"), "utf8"));
      } catch {
        runRecord = null;
      }
      const accepted = result.exitCode === 0 && safeRecordAccepted(runRecord);
      record.phases.push({
        name,
        kind: "routine-safe",
        status: accepted ? "PASS" : "NOT_PASS",
        exitCode: result.exitCode,
        durationMs: Date.now() - started,
        evidence: path.relative(evidenceDir, destination),
        validationStartedAt: runRecord?.startedAt ?? null,
        validationFinishedAt: runRecord?.finishedAt ?? null,
      });
      await removeCopiedEvidence(result.evidenceDir, evidenceDir, repoRoot);
      await writeRecord(evidenceDir, record);
      if (!accepted) {
        failed = true;
        break;
      }
    }

    if (!failed && options.includeBackupRestore) {
      const isolated = await isolate(repoRoot, { evidenceBase: path.join(evidenceDir, "backup-restore-isolation") });
      try {
        const result = await run({
          name: "backup-restore-drill",
          command: "bash",
          args: ["scripts/backup-restore-drill.sh"],
          timeoutMs: BACKUP_RESTORE_TIMEOUT_MS,
        }, {
          cwd: repoRoot,
          env: backupRestoreEnvironment(isolated.env),
          evidenceDir: isolated.evidenceDir,
          forwardOutput: deps.forwardOutput,
        });
        record.phases.push({
          name: "backup-restore-drill",
          kind: "explicit-opt-in",
          status: result.exitCode === 0 && result.timedOut !== true ? "PASS" : "NOT_PASS",
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          timedOut: result.timedOut === true,
          diagnostic: result.diagnostic,
          stdout: path.relative(evidenceDir, result.stdoutPath),
          stderr: path.relative(evidenceDir, result.stderrPath),
        });
        if (result.exitCode !== 0 || result.timedOut === true) failed = true;
      } finally {
        await isolated.cleanup();
      }
      await writeRecord(evidenceDir, record);
    }
  } catch (error) {
    failed = true;
    record.fatal = error instanceof Error ? error.message : "AutoQA failed unexpectedly.";
  } finally {
    await finalizeRepositoryEvidence();
    if (options.requireClean && record.evidenceCommitMatch !== "PROVEN") {
      failed = true;
      record.integrityFailure = "Clean evidence was required, but the run did not finish at the same clean HEAD and branch where it started.";
    }
    const complete = record.phases.length === planned.length
      && record.phases.every((phase) => phase.status === "PASS" && phase.exitCode === 0 && phase.timedOut !== true);
    record.finishedAt = new Date().toISOString();
    record.overall = !failed && !record.fatal && !record.blocked && complete ? "PASS" : "NOT_PASS";
    await writeRecord(evidenceDir, record);
  }

  return { dryRun: false, overall: record.overall, evidenceDir, record };
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(usage());
    } else if (options.dryRun) {
      const result = await runAutoQualification(DEFAULT_REPO_ROOT, options);
      process.stdout.write(`${JSON.stringify({
        overall: result.overall,
        evidenceCommitMatch: result.evidenceCommitMatch,
        startEvidenceCommitMatch: result.startEvidenceCommitMatch,
        startWorktree: result.startWorktree,
        startGit: result.startGit,
        plannedPhases: result.plannedPhases,
        inventory: {
          routineSafeEntries: result.inventory.routineSafeEntries,
          discoveredServerClientTests: result.inventory.discoveredServerClientTests,
          explicitOptInServerClientTests: result.inventory.explicitOptInServerClientTests,
          unreviewedServerClientTests: result.inventory.unreviewedServerClientTests,
          unlistedScriptTests: result.inventory.unlistedScriptTests,
        },
      }, null, 2)}\n`);
    } else {
      const result = await runAutoQualification(DEFAULT_REPO_ROOT, options);
      process.stdout.write(`zeroOS AutoQA ${result.overall}\n`);
      process.stdout.write(`evidenceCommitMatch=${result.record.evidenceCommitMatch}\n`);
      process.stdout.write(`startWorktree=${result.record.startWorktree.state}\n`);
      process.stdout.write(`endWorktree=${result.record.endWorktree?.state ?? "NOT_CHECKED"}\n`);
      process.stdout.write(`AutoQA evidence: ${result.evidenceDir}\n`);
      process.exitCode = result.overall === "PASS" ? 0 : 1;
    }
  } catch (error) {
    process.stderr.write(`qualify-auto: ${error instanceof Error ? error.message : "unknown failure"}\n`);
    process.exitCode = 1;
  }
}
