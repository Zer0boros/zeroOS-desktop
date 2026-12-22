import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { OFFLINE_TOOLING_ENV, offlineToolEnvironment } from "./offline-tooling.mjs";
import { INSTALLER_TEST, installerValidationPhase, routineInstallerGroups, validationNetworkProbes, validationProcess, scoringValidationPhases, workerValidationPhase } from "./validation-network.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const MANIFEST = path.join(SCRIPT_DIR, "validate-safe-manifest.json");
const TEST_TIMEOUT_MS = 10 * 60_000;
const COMMAND_TIMEOUT_MS = 5 * 60_000;

export const SOURCE_PACKAGE_MARKER = ".zeroos-source-package";

export async function loadManifest(repoRoot = DEFAULT_REPO_ROOT) {
  const file = repoRoot === DEFAULT_REPO_ROOT ? MANIFEST : path.join(repoRoot, "scripts", "validate-safe-manifest.json");
  return JSON.parse(await fs.readFile(file, "utf8"));
}

async function testFiles(repoRoot) {
  const result = [];
  for (const directory of ["server", "client"]) {
    for (const name of await fs.readdir(path.join(repoRoot, directory))) {
      if (/\.test\.tsx?$/.test(name)) result.push(`${directory}/${name}`);
    }
  }
  return result.sort();
}

export async function validateManifest(manifest, repoRoot = DEFAULT_REPO_ROOT) {
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.routineSafeTests)
    || !Array.isArray(manifest.excludedOptIn) || typeof manifest.defaultExclusionReason !== "string") {
    throw new Error("Safe validation manifest is invalid.");
  }
  const notShipped = manifest.notInSourcePackage;
  if (notShipped !== undefined && (typeof notShipped?.reason !== "string" || !Array.isArray(notShipped.directories)
    || notShipped.directories.some((directory) => typeof directory !== "string" || !/^[\w.-]+(\/[\w.-]+)*$/.test(directory) || directory.split("/").includes("..")))) {
    throw new Error("Safe validation source-package exception is invalid.");
  }
  // A test may be absent only in an unpacked source package (package-source.sh writes SOURCE_PACKAGE_MARKER and the
  // package has no .git) and only when its whole not-shipped folder is absent. In a checkout a deleted folder fails;
  // a missing file inside a present folder is always a stale entry.
  const exists = (name) => fs.lstat(path.join(repoRoot, name)).then(() => true, () => false);
  const sourcePackage = await fs.lstat(path.join(repoRoot, SOURCE_PACKAGE_MARKER)).then((entry) => entry.isFile(), () => false) && !(await exists(".git"));
  const absentFolders = [];
  for (const directory of sourcePackage ? (notShipped?.directories ?? []) : []) {
    if (!(await fs.stat(path.join(repoRoot, directory)).then(() => true, () => false))) absentFolders.push(directory);
  }
  const absentFromSourcePackage = (file) => absentFolders.some((directory) => file.startsWith(`${directory}/`));
  const listedTests = [...manifest.routineSafeTests];
  if (listedTests.length === 0 || new Set(listedTests).size !== listedTests.length) {
    throw new Error("Safe validation test list must be explicit, nonempty and unique.");
  }
  for (const file of listedTests) {
    if (typeof file !== "string" || [...file].some((character) => "*?[]".includes(character)) || !(/\.test\.tsx?$/.test(file) || file.endsWith(".test.mjs"))) {
      throw new Error(`Unsafe test selector: ${String(file)}`);
    }
    if (absentFromSourcePackage(file)) continue;
    if (!(await fs.stat(path.join(repoRoot, file)).then((entry) => entry.isFile(), () => false))) {
      throw new Error(`Safe test file is missing: ${file}`);
    }
  }
  const selectedTests = listedTests.filter((file) => !absentFromSourcePackage(file));
  const notInSourcePackage = listedTests.filter(absentFromSourcePackage);
  const exclusions = manifest.excludedOptIn.map((entry) => {
    if (!entry || typeof entry.category !== "string" || typeof entry.reason !== "string" || !Array.isArray(entry.files)) {
      throw new Error("Safe validation exclusion is invalid.");
    }
    return { category: entry.category, reason: entry.reason, files: [...entry.files] };
  });
  const excludedFiles = exclusions.flatMap((entry) => entry.files);
  if (new Set(excludedFiles).size !== excludedFiles.length) throw new Error("Excluded test files must be unique.");
  for (const file of excludedFiles) {
    if (!(await fs.stat(path.join(repoRoot, file)).then((entry) => entry.isFile(), () => false))) {
      throw new Error(`Excluded test file is missing: ${file}`);
    }
  }
  const excluded = new Set(excludedFiles);
  for (const file of listedTests) if (excluded.has(file)) throw new Error(`Test is both safe and excluded: ${file}`);
  const unreviewed = (await testFiles(repoRoot)).filter((file) => !selectedTests.includes(file) && !excluded.has(file));
  return { selectedTests, exclusions, unreviewed, defaultExclusionReason: manifest.defaultExclusionReason, notInSourcePackage };
}

export async function createIsolatedRun(repoRoot = DEFAULT_REPO_ROOT, options = {}) {
  if (!(await fs.stat(repoRoot)).isDirectory()) throw new Error("Repository root is unavailable.");
  const systemTemporary = await fs.realpath(os.platform() === "win32" ? os.tmpdir() : "/tmp");
  const root = await fs.mkdtemp(path.join(systemTemporary, "zeroos-validate-safe-"));
  // Keep the Mac directory pinned for the run. An interrupted installer test
  // can leave read-only folders and a pathname alone cannot identify the run.
  const held = process.platform === "darwin"
    ? await fs.open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    : undefined;
  try {
    const identity = await fs.lstat(root, { bigint: true });
    if (held) {
      const created = await held.stat({ bigint: true });
      const parent = await fs.stat(systemTemporary, { bigint: true });
      if (!identity.isDirectory() || identity.dev !== created.dev || identity.ino !== created.ino ||
          created.dev !== parent.dev || created.uid !== BigInt(process.getuid()) || (created.mode & 0o077n))
        throw new Error("The validation fixture changed.");
    }
    return await configureRun(root, systemTemporary, options, identity, held);
  } catch (error) {
    await held?.close();
    throw error;
  }
}

async function configureRun(root, systemTemporary, options, created, held) {
  const evidenceBase = options.evidenceBase ?? path.join(systemTemporary, "zeroos-validate-safe-evidence");
  const evidenceDir = path.join(evidenceBase, `${new Date().toISOString().replaceAll(":", "-")}-${process.pid}-${randomUUID()}`);
  const directories = {
    home: path.join(root, "home"), tmp: path.join(root, "tmp"), config: path.join(root, "xdg-config"),
    data: path.join(root, "xdg-data"), cache: path.join(root, "xdg-cache"), state: path.join(root, "xdg-state"),
    hf: path.join(root, "model-cache", "huggingface"), build: path.join(root, "build"), vite: path.join(root, "vite-cache"),
  };
  await Promise.all([...Object.values(directories), evidenceDir].map((directory) => fs.mkdir(directory, { recursive: true, mode: 0o700 })));
  const preloadKeys = new Set(["NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONHOME", "DYLD_INSERT_LIBRARIES"]);
  const env = offlineToolEnvironment({
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !preloadKeys.has(key))),
    HOME: directories.home,
    TMPDIR: `${directories.tmp}${path.sep}`,
    XDG_CONFIG_HOME: directories.config,
    XDG_DATA_HOME: directories.data,
    XDG_CACHE_HOME: directories.cache,
    XDG_STATE_HOME: directories.state,
    HF_HOME: directories.hf,
    HF_HUB_CACHE: path.join(directories.hf, "hub"),
    HUGGINGFACE_HUB_CACHE: path.join(directories.hf, "hub"),
    TRANSFORMERS_CACHE: path.join(directories.hf, "transformers"),
    ZEROOS_RECALL_EMBEDDING_MODEL_DIR: path.join(root, "models", "recall"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "zeroOS validation fixture",
    GIT_AUTHOR_EMAIL: "validation@zeroos.invalid",
    GIT_COMMITTER_NAME: "zeroOS validation fixture",
    GIT_COMMITTER_EMAIL: "validation@zeroos.invalid",
    TSX_DISABLE_CACHE: "1",
  });
  let cleaned = false;
  return {
    root, evidenceDir, directories, env,
    cleanup: async () => {
      if (cleaned) return;
      const current = await fs.lstat(root, { bigint: true });
      if (!current.isDirectory() || current.dev !== created.dev || current.ino !== created.ino)
        throw new Error("The validation fixture changed.");
      if (held) {
        const result = spawnSync("/usr/bin/python3", ["-I", "-B", path.join(SCRIPT_DIR, "cleanup-validation-fixture.py"),
          path.basename(root)], { stdio: ["ignore", "ignore", "pipe", held.fd], timeout: 60_000 });
        if (result.status !== 0) throw new Error("Validation fixture cleanup failed.");
        await held.close();
      } else {
        await fs.rm(root, { recursive: true, force: true });
      }
      cleaned = true;
    },
  };
}

function safeName(value) {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-");
}

export function scoringEnvironment(env) {
  const allowed = ["HOME", "TMPDIR", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL", "GIT_TERMINAL_PROMPT",
    "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "TSX_DISABLE_CACHE"];
  return offlineToolEnvironment({
    ...Object.fromEntries(allowed.map((key) => [key, env[key]])),
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
  });
}

export async function runCommand(spec, context) {
  const launch = await validationProcess(spec, context.cwd);
  const stdoutPath = path.join(context.evidenceDir, `${safeName(spec.name)}.stdout.log`);
  const stderrPath = path.join(context.evidenceDir, `${safeName(spec.name)}.stderr.log`);
  const stdout = await fs.open(stdoutPath, "w", 0o600);
  const stderr = await fs.open(stderrPath, "w", 0o600);
  const writes = [];
  const startedAt = new Date().toISOString();
  const started = Date.now();
  let timedOut = false;
  let diagnostic = "";
  let child;
  const env = launch.receipt?.mode === "native-scoring" ? scoringEnvironment(context.env) :
    offlineToolEnvironment({ ...context.env, ...(spec.env ?? {}) });
  const offlineEnvironment = Object.fromEntries(Object.keys(OFFLINE_TOOLING_ENV).map((name) => [name, env[name]]));
  try {
    const exitCode = await new Promise((resolve) => {
      child = spawn(launch.command, launch.args, {
        cwd: context.cwd,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.on("data", (bytes) => { if (context.forwardOutput !== false) process.stdout.write(bytes); writes.push(stdout.write(bytes)); });
      child.stderr.on("data", (bytes) => { if (context.forwardOutput !== false) process.stderr.write(bytes); writes.push(stderr.write(bytes)); });
      child.once("error", (error) => { diagnostic = `NOT PASS ${spec.name}: child error ${error.message}`; resolve(1); });
      child.once("close", (code, signal) => resolve(timedOut ? 124 : (code ?? (signal ? 1 : 0))));
      const timer = setTimeout(() => {
        timedOut = true;
        diagnostic = `NOT PASS ${spec.name}: PID ${child.pid ?? "unknown"} exceeded ${spec.timeoutMs}ms; terminating fixture-owned process group.`;
        const message = `${diagnostic}\n`;
        if (context.forwardOutput !== false) process.stderr.write(message);
        writes.push(stderr.write(message));
        const target = child.pid === undefined ? undefined : (process.platform === "win32" ? child.pid : -child.pid);
        try { if (target === undefined) child.kill("SIGTERM"); else process.kill(target, "SIGTERM"); } catch { child.kill("SIGTERM"); }
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            try { if (target === undefined) child.kill("SIGKILL"); else process.kill(target, "SIGKILL"); } catch { child.kill("SIGKILL"); }
          }
        }, 1_000).unref();
      }, spec.timeoutMs);
      child.once("close", () => clearTimeout(timer));
    });
    return { name: spec.name, startedAt, durationMs: Date.now() - started, exitCode, timedOut, diagnostic, stdoutPath, stderrPath,
      offlineEnvironment, networkIsolation: launch.receipt };
  } finally {
    await Promise.all(writes);
    await Promise.all([stdout.close(), stderr.close()]);
  }
}

export function validationCommands(_repoRoot, isolated, selectedTests, { releaseBuildPython } = {}) {
  // These complete, Git-heavy files retain every case/assertion and the same per-test
  // deadline. Subsequent phases run sequentially, outside the parallel batch.
  const reviewerTests = selectedTests.filter((file) => file === "server/codingReviewer.test.ts");
  const securityTests = selectedTests.filter((file) => file === "server/codingSecurityVisible.test.ts");
  const managedRoutingTests = selectedTests.filter((file) => file === "server/conversationManagedRouting.test.ts");
  const controllerTests = selectedTests.filter((file) => file === "scripts/controller-open.test.mjs");
  const scoring = scoringValidationPhases(selectedTests);
  const workerTests = selectedTests.map((file) => workerValidationPhase(file, TEST_TIMEOUT_MS)).filter(Boolean);
  // Each file needs the existing deadline without contention from other test processes.
  const standaloneTests = [
    ["server/chatRequestRelease.test.ts", "safe-tests-chat-request-retention"],
    ["server/codingSessionDelete.test.ts", "safe-tests-coding-session-delete"],
    // The real Backup owner verifies each ancestor while opening it. Avoid sibling writes to the shared test TMPDIR.
    ["scripts/identity-setup-boundary.test.mjs", "safe-tests-identity-setup"],
  ].filter(([file]) => selectedTests.includes(file));
  const individuallyScheduled = new Set([...standaloneTests.map(([file]) => file), ...reviewerTests, ...securityTests, ...managedRoutingTests, ...controllerTests, INSTALLER_TEST,
    ...[...workerTests, ...scoring].map((phase) => phase.args.at(-1))]);
  const batchTests = selectedTests.filter((file) => !individuallyScheduled.has(file));
  // A single 500+ file phase can exhaust its ten minutes before later
  // files start. Keep manifest order and each existing per-test deadline.
  const batches = [];
  const isolatedBuild = "server/codingBuildFinalValidation.test.ts";
  for (const file of batchTests) {
    const last = batches.at(-1);
    if (!last || last.length === 64 || last[0] === isolatedBuild || file === isolatedBuild) {
      batches.push([file]);
    } else {
      last.push(file);
    }
  }
  const installer = selectedTests.includes(INSTALLER_TEST);
  const routineInstallers = Object.keys(routineInstallerGroups).map((name) => {
    const phase = installerValidationPhase(name, TEST_TIMEOUT_MS);
    if (releaseBuildPython !== undefined) phase.env.ZEROOS_RELEASE_BUILD_PYTHON = releaseBuildPython;
    return phase;
  });
  const testPhase = (name, files) => ({ name, command: process.execPath,
    args: ["--experimental-test-module-mocks", "--import", "tsx", "--test", "--test-timeout=120000", ...files],
    timeoutMs: TEST_TIMEOUT_MS, networkIsolation: "loopback" });
  const typecheck = (name, config) => ({ name: `typecheck-${name}`, command: process.execPath,
    args: ["node_modules/typescript/bin/tsc", "--noEmit", "-p", config], timeoutMs: COMMAND_TIMEOUT_MS, networkIsolation: "deny" });
  const lint = (name, files) => ({ name, command: process.execPath,
    args: ["node_modules/eslint/bin/eslint.js", ...files], timeoutMs: COMMAND_TIMEOUT_MS, networkIsolation: "deny" });
  return [
    // An empty file list makes Node discover tests; never issue that command.
    ...(installer ? [...routineInstallers,
      installerValidationPhase("safe-tests-production-issuer", 480_000),
      installerValidationPhase("safe-tests-installed-api", 75_000),
      installerValidationPhase("safe-tests-installer-storage", 5 * 60_000),
      installerValidationPhase("native-installer-packaged-update", (24 + 30) * 60_000),
      installerValidationPhase("native-installer-launchd", 20 * 60_000)] : []),
    ...batches.map((files, index) => testPhase(index === 0 ? "safe-tests" : `safe-tests-batch-${index + 1}`, files)),
    ...(reviewerTests.length ? [testPhase("safe-tests-coding-reviewer", reviewerTests)] : []),
    ...(securityTests.length ? [testPhase("safe-tests-coding-security-visible", securityTests)] : []),
    ...(managedRoutingTests.length ? [testPhase("safe-tests-managed-routing", managedRoutingTests)] : []),
    ...workerTests,
    ...(controllerTests.length ? [{...testPhase("safe-tests-controller-open", controllerTests), networkIsolation: "deny"}] : []),
    ...standaloneTests.map(([file, name]) => testPhase(name, [file])),
    ...scoring,
    typecheck("client", "tsconfig.json"),
    typecheck("personal", "tsconfig.personal.json"),
    typecheck("server", "tsconfig.server.json"),
    lint("lint", ["src", "server", "shared", "client", "personal", "eslint.config.js"]),
    lint("lint-safe-infrastructure", ["scripts/validate-safe.mjs", "scripts/validate-safe-build.mjs", "scripts/validate-safe.test.mjs",
      "scripts/qualify-auto.mjs", "scripts/qualify-auto.test.mjs", "scripts/offline-tooling.mjs", "scripts/offline-build-preload.mjs",
      "scripts/offline-tooling.test.mjs", "scripts/validation-network.mjs", "scripts/validation-network-probe.mjs"]),
    { name: "build", command: process.execPath, args: ["scripts/validate-safe-build.mjs", "--configLoader=native"], timeoutMs: COMMAND_TIMEOUT_MS,
      networkIsolation: "deny",
      env: { ZEROOS_VALIDATE_SAFE_BUILD_OUTDIR: isolated.directories.build, ZEROOS_VALIDATE_SAFE_VITE_CACHE: isolated.directories.vite } },
    { name: "build-personal-evidence", command: process.execPath,
      args: ["scripts/build-personal.mjs", path.join(isolated.directories.build, "..", "personal-build")],
      timeoutMs: COMMAND_TIMEOUT_MS, networkIsolation: "deny" },
  ];
}

export async function runValidationPhases(probes, commands, run) {
  for (const phase of probes) {
    const result = await run(phase);
    if (result.exitCode !== 0) return result.exitCode;
  }
  let status = 0;
  for (const phase of commands) {
    const result = await run(phase);
    status ||= result.exitCode;
  }
  return status;
}

export function validationCliOptions(args) {
  const { values } = parseArgs({ args, options: { "release-build-python": { type: "string" } } });
  const releaseBuildPython = values["release-build-python"];
  if (releaseBuildPython !== undefined && !path.isAbsolute(releaseBuildPython)) {
    throw new Error("--release-build-python needs the absolute path to the Python executable.");
  }
  return { releaseBuildPython };
}

export async function runSafeValidation(repoRoot = DEFAULT_REPO_ROOT, options = {}) {
  const manifest = await loadManifest(repoRoot);
  const reviewed = await validateManifest(manifest, repoRoot);
  const isolated = await createIsolatedRun(repoRoot);
  const probes = validationNetworkProbes();
  const commands = validationCommands(repoRoot, isolated, reviewed.selectedTests, options);
  const record = {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${os.release()} ${os.arch()}`,
    disposableRoot: isolated.root,
    selectedTests: reviewed.selectedTests,
    excludedOptIn: reviewed.exclusions,
    unreviewedExcluded: { reason: reviewed.defaultExclusionReason, files: reviewed.unreviewed },
    absentNotShipped: { reason: manifest.notInSourcePackage?.reason ?? null, files: reviewed.notInSourcePackage },
    commands: [...probes, ...commands].map(({ name, command, args, timeoutMs, networkIsolation }) => ({
      name, command: path.basename(command), args, timeoutMs, networkIsolation,
    })),
    results: [],
  };
  let status = 0;
  try {
    await fs.writeFile(path.join(isolated.evidenceDir, "run.json"), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    status = await runValidationPhases(probes, commands, async (command) => {
      const result = await runCommand(command, { cwd: repoRoot, env: isolated.env, evidenceDir: isolated.evidenceDir });
      record.results.push(result);
      await fs.writeFile(path.join(isolated.evidenceDir, "run.json"), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
      if (command.name === "build" && result.exitCode === 0) {
        await fs.cp(isolated.directories.build, path.join(isolated.evidenceDir, "frontend-build"), { recursive: true, errorOnExist: true });
        await fs.copyFile(path.join(isolated.root, "build-environment.json"), path.join(isolated.evidenceDir, "build-environment.json"));
      }
      if (command.name === "build-personal-evidence" && result.exitCode === 0) {
        const source = path.join(isolated.directories.build, "..", "personal-build");
        const destination = path.join(isolated.evidenceDir, "personal-build");
        await fs.mkdir(destination, {mode: 0o700});
        for (const file of ["index.html", "personal.js", "personal.css"]) {
          await fs.copyFile(path.join(source,file),path.join(destination,file));
        }
      }
      return result;
    });
  } catch (error) {
    status = 1;
    record.fatal = error instanceof Error ? error.message : "Safe validation failed unexpectedly.";
  } finally {
    try {
      await isolated.cleanup();
    } catch {
      status = 1;
      record.cleanupFailure = "Could not retire this run's disposable validation directory.";
    }
    record.finishedAt = new Date().toISOString();
    record.exitCode = status;
    await fs.writeFile(path.join(isolated.evidenceDir, "run.json"), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  }
  process.stdout.write(`validate:safe evidence: ${isolated.evidenceDir}\n`);
  return { exitCode: status, evidenceDir: isolated.evidenceDir };
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const result = await runSafeValidation(DEFAULT_REPO_ROOT, validationCliOptions(process.argv.slice(2)));
  process.exitCode = result.exitCode;
}
