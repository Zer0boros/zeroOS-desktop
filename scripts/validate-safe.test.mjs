import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createIsolatedRun,
  loadManifest,
  runCommand,
  runValidationPhases,
  scoringEnvironment,
  validationCliOptions,
  SOURCE_PACKAGE_MARKER,
  validateManifest,
  validationCommands,
} from "./validate-safe.mjs";
import { stageMaintenanceApiFixture } from "./stage-maintenance-api-fixture.mjs";
import { issuerBuildFixtures, installerValidationPhase, validationNetworkProbes, validationProcess, workerValidationPhase } from "./validation-network.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const scoringFiles = [
  ["server/codingHarness/engineAgentFixture.test.ts", "safe-tests-scoring-engine"],
  ["server/codingHarness/fixtures.test.ts", "safe-tests-scoring-fixtures"],
  ["server/codingHarness/harness.test.ts", "safe-tests-scoring-harness"],
];

// Independent of the registrar so a lost phase or moved boundary fails this test.
const routineSizes = [28, 11, 9, 19, 6, 7, 8, 8, 9, 5, 5, 9, 6, 5];
const routineGroups = routineSizes.map((_, i) => "routine-" + (i + 1));
const routineNames = routineSizes.map((_, i) => i === 0 ? "safe-tests-installer" : "safe-tests-installer-" + (i + 1));

test("general batches preserve manifest order and run final validation alone", () => {
  const isolated = { directories: { build: "/fixture/build", vite: "/fixture/vite" } };
  const slow = "server/codingBuildFinalValidation.test.ts";
  const many = Array.from({ length: 133 }, (_, i) => `server/extra-${133-i}.test.ts`);
  for (const selected of [[], [slow], many, [slow, ...many], [...many, slow],
    [...many.slice(0, 64), slow, ...many.slice(64)]]) {
    const batches = validationCommands(repoRoot, isolated, selected).filter(c => c.name.startsWith("safe-tests"));
    assert.deepEqual(batches.flatMap(c => c.args.slice(5)), selected);
    assert.equal(new Set(batches.map(c => c.name)).size, batches.length);
    for (const group of batches) {
      const files = group.args.slice(5);
      assert.ok(files.length && files.length <= 64);
      if (files.includes(slow)) assert.deepEqual(files, [slow]);
      assert.equal(group.timeoutMs, 600_000);
      assert.equal(group.networkIsolation, "loopback");
      assert.equal(group.args[4], "--test-timeout=120000");
    }
  }
});

test("safe phases schedule the complete manifest exactly once with bounded deadlines", async () => {
  const reviewed = await validateManifest(await loadManifest(repoRoot), repoRoot);
  const isolated = { directories: { build: "/fixture/build", vite: "/fixture/vite" } };
  assert.ok(reviewed.selectedTests.includes("server/documentChartConversion.test.ts"), "Chart conversion regressions must run during routine validation.");
  for (const file of ["client/c10kWaitingNavigation.test.ts", "server/phase2dClockInteraction.test.ts", "server/codingRuntimeNode.test.ts"]) {
    assert.ok(reviewed.selectedTests.includes(file), file + " must run during routine validation.");
  }
  const commands = validationCommands(repoRoot, isolated, reviewed.selectedTests);
  const storage = commands.find((command) => command.name === "safe-tests-installer-storage");
  const installedApi = commands.find((command) => command.name === "safe-tests-installed-api");
  const issuer = commands.find((command) => command.name === "safe-tests-production-issuer");
  const routine = routineNames;
  assert.deepEqual(commands.slice(0, routine.length), routine.map((name) => installerValidationPhase(name, 600_000)));
  assert.deepEqual(commands.slice(0, routine.length).map((phase) => phase.env.ZEROOS_VALIDATE_INSTALLER_GROUP),
    routineGroups);
  // The same registrar supplies disjoint slices. Count its manifest entry once.
  const phases = commands.filter((command) => !routine.slice(1).includes(command.name) && command !== issuer && command !== storage && command !== installedApi && command.name.startsWith("safe-tests"));
  const files = (command) => command.args.slice(5);
  const scoring = scoringFiles.filter(([file]) => reviewed.selectedTests.includes(file));
  const batches = phases.filter(phase => /^safe-tests(?:-batch-\d+)?$/.test(phase.name));
  const rest = phases.slice(1 + batches.length);
  assert.deepEqual(phases.map((command) => command.name), ["safe-tests-installer",
    ...batches.map((_, index) => index === 0 ? "safe-tests" : `safe-tests-batch-${index+1}`), "safe-tests-coding-reviewer",
    "safe-tests-coding-security-visible", "safe-tests-managed-routing", "safe-tests-native-runtime-preflight", "safe-tests-native-mlx-smoke",
    "safe-tests-native-qualification-setup", "safe-tests-controller-open", "safe-tests-chat-request-retention", "safe-tests-coding-session-delete", "safe-tests-identity-setup",
    ...scoring.map(([, name]) => name)]);
  assert.deepEqual(phases.flatMap(files).sort(), [...reviewed.selectedTests].sort());
  assert.equal(new Set(phases.flatMap(files)).size, reviewed.selectedTests.length);
  assert.deepEqual(files(phases[0]), ["scripts/installer-safe.test.mjs"]);
  const slow = "server/codingBuildFinalValidation.test.ts";
  assert.ok(batches.every(phase => files(phase).length <= 64));
  if (reviewed.selectedTests.includes(slow)) assert.ok(batches.some(p => files(p).length === 1 && files(p)[0] === slow));
  assert.deepEqual(batches.flatMap(files), reviewed.selectedTests.filter((file) => !["scripts/installer-safe.test.mjs",
    "server/codingReviewer.test.ts", "server/codingSecurityVisible.test.ts", "server/conversationManagedRouting.test.ts", "server/runtimePreflight.test.ts",
    "server/mlxSandboxSmoke.test.ts", "scripts/qualificationSetup.test.mjs", "scripts/controller-open.test.mjs",
    "server/chatRequestRelease.test.ts", "server/codingSessionDelete.test.ts", "scripts/identity-setup-boundary.test.mjs",
    ...scoring.map(([file]) => file)].includes(file)));
  assert.deepEqual(files(rest[0]), ["server/codingReviewer.test.ts"]);
  assert.deepEqual(files(rest[1]), ["server/codingSecurityVisible.test.ts"]);
  assert.deepEqual(files(rest[2]), ["server/conversationManagedRouting.test.ts"]);
  assert.deepEqual(rest[3], workerValidationPhase("server/runtimePreflight.test.ts", 600_000));
  assert.deepEqual(rest[4], workerValidationPhase("server/mlxSandboxSmoke.test.ts", 600_000));
  assert.deepEqual(rest[5], workerValidationPhase("scripts/qualificationSetup.test.mjs", 600_000));
  assert.deepEqual(files(rest[6]), ["scripts/controller-open.test.mjs"]);
  assert.deepEqual(files(rest[7]), ["server/chatRequestRelease.test.ts"]);
  assert.deepEqual(files(rest[8]), ["server/codingSessionDelete.test.ts"]);
  assert.deepEqual(files(rest[9]), ["scripts/identity-setup-boundary.test.mjs"]);
  assert.deepEqual(rest.slice(10).map(files), scoring.map(([file]) => [file]));
  for (const phase of phases) {
    assert.equal(phase.command, process.execPath);
    assert.deepEqual(phase.args.slice(0, 5), ["--experimental-test-module-mocks", "--import", "tsx", "--test",
      phase.name === "safe-tests-installer" ? "--test-timeout=300000" : "--test-timeout=120000"]);
    assert.equal(phase.timeoutMs, 600_000);
    assert.equal(phase.networkIsolation, phase.name.startsWith("safe-tests-native-") ? "native-mlx-worker" :
      phase.name.startsWith("safe-tests-scoring-") ? "native-scoring" : phase.name==="safe-tests-controller-open" ? "deny" : "loopback");
    assert.ok(files(phase).length > 0);
  }
  const executable = commands.find((command) => command.name === "native-installer-packaged-update");
  const native = commands.find((command) => command.name === "native-installer-launchd");
  assert.deepEqual(executable, installerValidationPhase("native-installer-packaged-update", (24 + 30) * 60_000));
  assert.deepEqual(native, installerValidationPhase("native-installer-launchd", 1_200_000));
  // The single manifest registrar schedules complementary installer groups in sequence.
  assert.deepEqual(storage, installerValidationPhase("safe-tests-installer-storage", 300_000));
  assert.ok(installedApi, "installed API has a dedicated bounded phase");
  assert.deepEqual(installedApi, installerValidationPhase("safe-tests-installed-api", 75_000));
  assert.deepEqual(installedApi.env, { ZEROOS_VALIDATE_INSTALLER_GROUP: "installed-api" });
  assert.equal(installedApi.networkIsolation, "loopback");
  assert.deepEqual(issuer, installerValidationPhase("safe-tests-production-issuer", 480_000));
  assert.equal(issuer.args[4], "--test-timeout=450000");
  assert.deepEqual(issuer.env, { ZEROOS_VALIDATE_INSTALLER_GROUP: "production-issuer" });
  assert.equal(issuer.networkIsolation, "loopback");
  assert.equal(commands[routine.length], issuer);
  assert.equal(commands[commands.indexOf(issuer) + 1], installedApi);
  assert.equal(commands[commands.indexOf(installedApi) + 1], storage);
  assert.equal(commands[commands.indexOf(storage) + 1], executable);
  assert.deepEqual(storage.args, phases[0].args);
  assert.equal(storage.networkIsolation, "loopback");
  assert.deepEqual(storage.env, { ZEROOS_VALIDATE_INSTALLER_GROUP: "storage" });
  assert.deepEqual(executable.env, { ZEROOS_VALIDATE_INSTALLER_GROUP: "packaged-update" });
  assert.deepEqual(native.env, { ZEROOS_VALIDATE_INSTALLER_GROUP: "native-launchd" });
  const buildPhases = commands.filter((command) => !command.name.startsWith("safe-tests") && command.networkIsolation !== "native-launchd");
  assert.equal(buildPhases[0].name, "typecheck-client");
  assert.ok(buildPhases.every((command) => command.networkIsolation === "deny"));
});

test("native scoring is restricted to each exact driver with no added environment or arguments", async () => {
  const isolated = { directories: { build: "/fixture/build", vite: "/fixture/vite" } };
  const env = scoringEnvironment({ HOME: "/fixture/home", TMPDIR: "/fixture/tmp", NODE_OPTIONS: "-r injected",
    PATH: "/unreviewed", EXTRA_CREDENTIAL: "absent", NPM_CONFIG_OFFLINE: "false" });
  assert.equal(env.HOME, "/fixture/home");
  assert.equal(env.TMPDIR, "/fixture/tmp");
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.EXTRA_CREDENTIAL, undefined);
  assert.equal(env.NPM_CONFIG_OFFLINE, "true");
  assert.equal(env.PATH, `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`);
  if (process.platform !== "darwin") {
    const spec = validationCommands(repoRoot, isolated, [scoringFiles[0][0]])[0];
    await assert.rejects(validationProcess(spec), /requires macOS Seatbelt/);
    return;
  }
  const reviewed = await validateManifest(await loadManifest(repoRoot), repoRoot);
  for (const [file, name] of scoringFiles) {
    const phases = validationCommands(repoRoot, isolated, [file, "server/other.test.ts"]);
    const scorer = phases.find((phase) => phase.name === name);
    assert.ok(scorer, name);
    assert.deepEqual(phases[0].args.slice(5), ["server/other.test.ts"]);
    assert.equal(phases[0].networkIsolation, "loopback");
    assert.deepEqual(scorer.args.slice(5), [file]);
    assert.equal(scorer.networkIsolation, "native-scoring");
    await assert.rejects(validationProcess(scorer, path.join(repoRoot, "scripts")), /scoring checkout/);
    if (reviewed.notInSourcePackage.includes(file)) {
      await assert.rejects(validationProcess(scorer), /scoring input/);
      continue;
    }
    const launch = await validationProcess(scorer);
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, scorer.args);
    assert.deepEqual(launch.receipt, { mode: "native-scoring", scope: "scoring-children-only", outerProfile: null,
      policySource: "server/codingBenchmark/sandbox.ts", policySourceSha256: launch.receipt.policySourceSha256 });
    const policyBytes = await fs.readFile(path.join(repoRoot, launch.receipt.policySource));
    assert.equal(launch.receipt.policySourceSha256, createHash("sha256").update(policyBytes).digest("hex"));
    for (const edit of [{ name: "other" }, { command: "/bin/sh" }, { args: ["--eval", file] },
      { args: [...scorer.args, "extra.test.ts"] }, { args: [...scorer.args.slice(0, -1), "server/other.test.ts"] },
      { timeoutMs: 0 }, { env: { NODE_OPTIONS: "-r unexpected" } }]) {
      await assert.rejects(validationProcess({ ...scorer, ...edit }), /exact scoring/);
    }
    await assert.rejects(validationProcess({ ...scorer, networkIsolation: "native-mlx-worker" }), /product-worker/);
  }
});

test("an explicit release test Python reaches only the routine installer phases", () => {
  const python = "/fixture/release-build-python/bin/python3";
  const options = validationCliOptions(["--release-build-python", python]);
  const isolated = { directories: { build: "/fixture/build", vite: "/fixture/vite" } };
  const selected = ["scripts/installer-safe.test.mjs"];
  const phases = validationCommands(repoRoot, isolated, selected, options);
  const routine = phases.filter((phase) => phase.env?.ZEROOS_RELEASE_BUILD_PYTHON);
  assert.deepEqual(routine.map((phase) => phase.name), routineNames);
  for (const phase of routine) {
    assert.equal(phase.env.ZEROOS_RELEASE_BUILD_PYTHON, python);
    assert.equal(phase.timeoutMs, 600_000);
    assert.equal(phase.args[4], "--test-timeout=300000");
    assert.equal(phase.networkIsolation, "loopback");
  }
  assert.ok(validationCommands(repoRoot, isolated, selected, validationCliOptions([]))
    .every((phase) => phase.env?.ZEROOS_RELEASE_BUILD_PYTHON === undefined));
  assert.throws(() => validationCliOptions(["--release-build-python", "python3"]), /absolute path/);
});

test("routine installer slices preserve every registration, order and skip option exactly once", async (t) => {
  const isolated = await createIsolatedRun(repoRoot);
  t.after(isolated.cleanup);
  // Inspect registration only in a fresh process. Never execute an installer fixture here.
  const inspect = `
    import { registerHooks } from "node:module";
    const hooks = {
      "node:test": "export const test = (name, ...args) => globalThis.rows.push([name, args.length === 2 ? args[0] : null]);",
      "node:child_process": "export function spawnSync() { throw Error('Unexpected fixture execution'); }"
    };
    globalThis.rows = [];
    registerHooks({ resolve(spec, context, next) {
      if (Object.hasOwn(hooks, spec)) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(hooks[spec]) };
      return next(spec, context);
    } });
    await import("./scripts/installer-safe.test.mjs");
    console.log(JSON.stringify(globalThis.rows));
  `;
  function registrations(group) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", inspect], {
      cwd: repoRoot, encoding: "utf8", timeout: 10_000, env: { ...isolated.env, ZEROOS_VALIDATE_INSTALLER_GROUP: group },
    });
    assert.equal(result.status, 0, String(result.error ?? "") + result.stderr);
    return JSON.parse(result.stdout);
  }
  const all = registrations("routine");
  const chunks = routineGroups.map(registrations);
  assert.deepEqual(chunks.map((rows) => rows.length), routineSizes);
  assert.equal(new Set(all.map(([name]) => name)).size, all.length);
  assert.deepEqual(chunks.flat(), all);
});

test("issuer case registration covers the whole fixture and keeps only the offline child case native", async () => {
  assert.deepEqual(issuerBuildFixtures, [
    ["installer-unified-issuer-build", 9, 60_000, "routine", "IssuerStagingTests"],
    ["installer-unified-issuer-build", 1, 60_000, "native-launchd", "IssuerSandboxTests"],
  ]);
  const check = spawnSync("/usr/bin/python3", ["-I", "-B", "-c", [
    "import runpy, sys, types, unittest",
    "sys.path.insert(0, 'scripts')",
    "m = types.SimpleNamespace(**runpy.run_path('scripts/installer-unified-issuer-build.test.py'))",
    "m.check_registration(m)",
    "class Unregistered(unittest.TestCase):",
    "    def test_extra(self): pass",
    "m.Unregistered = Unregistered",
    "with unittest.TestCase().assertRaises(ValueError): m.check_registration(m)",
    "del m.Unregistered",
    "m.IssuerSandboxTests = m.IssuerStagingTests",
    "with unittest.TestCase().assertRaises(ValueError): m.check_registration(m)",
  ].join("\n")], { cwd: repoRoot, encoding: "utf8", timeout: 15000 });
  assert.equal(check.status, 0, String(check.error ?? "") + check.stderr);
});

test("macOS validation selects both exact committed Seatbelt profiles and requires explicit probes", async () => {
  const probes = validationNetworkProbes();
  assert.deepEqual(probes.map(({ name, networkIsolation }) => [name, networkIsolation]), [
    ["network-probe-deny", "deny"], ["network-probe-loopback", "loopback"],
  ]);
  if (process.platform !== "darwin") {
    await assert.rejects(validationProcess(probes[0]), /requires macOS Seatbelt/);
    return;
  }
  for (const [probe, name] of [[probes[0], "deny-build-network.sb"], [probes[1], "loopback-test-network.sb"]]) {
    const source = await fs.readFile(path.join(repoRoot, "scripts", name), "utf8");
    const launch = await validationProcess(probe);
    assert.equal(launch.command, "/usr/bin/sandbox-exec");
    assert.deepEqual(launch.args, ["-p", source, probe.command, ...probe.args]);
    assert.equal(launch.receipt.profile, name);
    assert.match(launch.receipt.sha256, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(JSON.stringify(launch.receipt), /\/Users\//);
  }
  await assert.rejects(validationProcess({ ...probes[0], networkIsolation: "missing" }), /network profile/);
  const storage = installerValidationPhase("safe-tests-installer-storage", 300_000);
  assert.deepEqual((await validationProcess(storage)).receipt, (await validationProcess(probes[1])).receipt);
  await assert.rejects(validationProcess({ ...storage, networkIsolation: "native-launchd" }), /fixed disposable launchd registrar/);
  for (const name of ["native-installer-launchd", "native-installer-packaged-update"]) {
    const registrar = installerValidationPhase(name, 600_000);
    const launch = await validationProcess(registrar);
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, registrar.args);
    assert.deepEqual(launch.receipt, { ...(await validationProcess(probes[1])).receipt,
      mode: "native-launchd", scope: "disposable-children-only", outerProfile: null,
      ...(name === "native-installer-launchd" ? { issuerBuild: {
        driverProfile: null, suite: "IssuerSandboxTests", children: 2,
        baseProfile: "deny-build-network.sb", baseSha256: (await validationProcess(probes[0])).receipt.sha256,
        additionalRule: "deny writes under the disposable release destination",
      } } : {}) });
    if (name === "native-installer-launchd")
      await assert.rejects(validationProcess(registrar, path.dirname(repoRoot)), /issuer checkout/);
    for (const edited of [{ command: "/bin/sh" }, { args: [...registrar.args, "unreviewed.js"] },
      { env: { ...registrar.env, extra: "unreviewed" } }, { name: "unsafe" }]) {
      await assert.rejects(validationProcess({ ...registrar, ...edited }), /fixed disposable launchd registrar/);
    }
  }
  for (const file of ["server/runtimePreflight.test.ts", "server/mlxSandboxSmoke.test.ts", "scripts/qualificationSetup.test.mjs"]) {
    const worker = workerValidationPhase(file, 600_000);
    const run = await validationProcess(worker);
    assert.equal(run.command, process.execPath);
    assert.deepEqual(run.args, worker.args);
    assert.deepEqual(run.receipt, { mode: "native-mlx-worker", scope: "product-workers-only", outerProfile: null,
      policySource: "server/mlxNetworkIsolation.ts", policySourceSha256: run.receipt.policySourceSha256 });
    assert.match(run.receipt.policySourceSha256, /^[0-9a-f]{64}$/);
    for (const edited of [{ command: "/bin/sh" }, { args: [...worker.args, "unreviewed.test.ts"] },
      { args: ["--eval", file] }, { env: { NODE_OPTIONS: "--import unreviewed" } }, { name: "unsafe" }]) {
      await assert.rejects(validationProcess({ ...worker, ...edited }), /exact disposable product-worker tests/);
    }
  }
  assert.equal(workerValidationPhase("server/semanticRecall.test.ts", 600_000), null);
});

test("validation fails closed on a policy probe but records all independent qualification phases", async () => {
  const probes = [{ name: "deny" }, { name: "loopback" }];
  const phases = [{ name: "native" }, { name: "tests" }, { name: "build" }];
  const results = [];
  const simulate = (failed) => async ({ name }) => {
    results.push(name);
    return {exitCode: name === failed ? 1 : 0};
  };
  assert.equal(await runValidationPhases(probes, phases, simulate("loopback")), 1);
  assert.deepEqual(results, ["deny", "loopback"]);
  results.length = 0;
  assert.equal(await runValidationPhases(probes, phases, simulate("native")), 1);
  assert.deepEqual(results, ["deny", "loopback", "native", "tests", "build"]);
});

test("safe phase partitions never trigger empty Node autodiscovery or invent selected tests", () => {
  const isolated = { directories: { build: "/fixture/build", vite: "/fixture/vite" } };
  for (const selected of [[], ["server/codingReviewer.test.ts"], ["server/codingSecurityVisible.test.ts"],
    ["server/codingReviewer.test.ts", "server/codingSecurityVisible.test.ts"], ["one.test.ts", "two.test.ts"],
    ["one.test.ts", "server/codingReviewer.test.ts", "two.test.ts"],
    ["one.test.ts", "server/codingSecurityVisible.test.ts", "two.test.ts"],
    ["one.test.ts", "server/codingReviewer.test.ts", "server/codingSecurityVisible.test.ts", "two.test.ts"]]) {
    const commands = validationCommands(repoRoot, isolated, selected);
    assert.ok(!commands.some((command) => command.name === "safe-tests-installer-storage"));
    const phases = commands.filter((command) => command.name.startsWith("safe-tests"));
    assert.deepEqual(phases.flatMap((command) => command.args.slice(5)).sort(), [...selected].sort());
    assert.ok(phases.every((command) => command.args.length > 5));
    const main = phases.find((command) => command.name === "safe-tests");
    assert.deepEqual(main?.args.slice(5) ?? [], selected.filter((file) => !["server/codingReviewer.test.ts", "server/codingSecurityVisible.test.ts"].includes(file)));
    assert.equal(phases.some((command) => command.name === "safe-tests-coding-reviewer"), selected.includes("server/codingReviewer.test.ts"));
    assert.equal(phases.some((command) => command.name === "safe-tests-coding-security-visible"), selected.includes("server/codingSecurityVisible.test.ts"));
    assert.deepEqual(phases.map((command) => command.name), ["safe-tests", "safe-tests-coding-reviewer", "safe-tests-coding-security-visible"].filter((name) => phases.some((phase) => phase.name === name)));
    assert.equal(commands[phases.length].name, "typecheck-client");
  }
});

test("standalone phases only schedule their selected complete files", () => {
  const isolated = { directories: { build: "/fixture/build", vite: "/fixture/vite" } };
  for (const file of ["server/chatRequestRelease.test.ts", "server/codingSessionDelete.test.ts", "scripts/identity-setup-boundary.test.mjs"]) {
    const phases = validationCommands(repoRoot, isolated, [file]).filter((command) => command.name.startsWith("safe-tests"));
    assert.equal(phases.length, 1);
    assert.notEqual(phases[0].name, "safe-tests");
    assert.deepEqual(phases[0].args.slice(5), [file]);
  }
});

test("staged API projection keeps only runnable source and existing dependencies", async (t) => {
  const isolated = await createIsolatedRun(repoRoot);
  t.after(isolated.cleanup);
  const source = path.join(isolated.root, "synthetic-repo");
  for (const name of ["server", "shared", "scripts", "src", "personal", "node_modules"]) {
    await fs.mkdir(path.join(source, name), { recursive: true });
  }
  for (const name of ["package.json", "tsconfig.json", "tsconfig.server.json", "identity-build.json", "personal-access.json"]) {
    await fs.writeFile(path.join(source, name), "{}");
  }
  const index = path.join(source, "server", "index.ts");
  await fs.writeFile(index, "export {}");
  await fs.writeFile(path.join(source, "server", ".env"), "synthetic");
  await fs.writeFile(path.join(source, "server", "unrelated.txt"), "synthetic");
  await fs.symlink(index, path.join(source, "server", "linked.ts"));
  const destination = path.join(isolated.root, "api-source");
  stageMaintenanceApiFixture(source, destination);
  assert.deepEqual(await fs.readdir(path.join(destination, "server")), ["index.ts"]);
  assert.equal(await fs.readFile(path.join(destination, "server", "index.ts"), "utf8"), "export {}");
  assert.equal(await fs.readlink(path.join(destination, "node_modules")), path.join(source, "node_modules"));
  for (const marker of ["identity-build.json", "personal-access.json"]) {
    await assert.rejects(fs.lstat(path.join(destination, marker)), { code: "ENOENT" });
  }
  assert.throws(() => stageMaintenanceApiFixture(source, destination), { code: "EEXIST" });

  const pointed = path.join(isolated.root, "outside.json");
  await fs.writeFile(pointed, '{"synthetic":"outside the copy"}');
  await fs.unlink(path.join(source, "tsconfig.server.json"));
  await fs.symlink(pointed, path.join(source, "tsconfig.server.json"));
  const second = path.join(isolated.root, "api-source-retry");
  assert.throws(() => stageMaintenanceApiFixture(source, second), /regular source file/);
  await assert.rejects(fs.lstat(second), { code: "ENOENT" });
});

test("safe validation binds project imports to disposable HOME, TMP and XDG roots", async (t) => {
  const isolated = await createIsolatedRun(repoRoot);
  t.after(isolated.cleanup);

  assert.notEqual(isolated.env.HOME, process.env.HOME);
  for (const key of ["HOME", "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "HF_HOME", "HF_HUB_CACHE", "HUGGINGFACE_HUB_CACHE", "TRANSFORMERS_CACHE"]) {
    assert.ok(isolated.env[key]?.startsWith(`${isolated.root}${path.sep}`), `${key} is disposable`);
  }
  assert.equal(isolated.env.GIT_CONFIG_NOSYSTEM, "1");
  assert.equal(isolated.env.GIT_CONFIG_GLOBAL, "/dev/null");
  assert.equal(isolated.env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(isolated.env.GIT_AUTHOR_NAME, "zeroOS validation fixture");
  assert.equal(isolated.env.GIT_AUTHOR_EMAIL, "validation@zeroos.invalid");

  const imported = await runCommand({
    name: "environment-binding-probe",
    command: process.execPath,
    args: ["--import", "tsx", "--input-type=module", "--eval", "import('./server/config.ts').then(({DEFAULT_CONFIG}) => console.log(JSON.stringify(DEFAULT_CONFIG)))"],
    timeoutMs: 10_000,
  }, { cwd: repoRoot, env: isolated.env, evidenceDir: isolated.evidenceDir, forwardOutput: false });
  assert.equal(imported.exitCode, 0);
  const config = JSON.parse((await fs.readFile(imported.stdoutPath, "utf8")).trim());
  assert.ok(config.dataRoot.startsWith(`${isolated.env.HOME}${path.sep}`));
  assert.equal(config.dataRoot.includes(process.env.HOME ?? "owner-home-must-not-appear"), false);
});

test("safe manifest is explicit and deterministically excludes Backup and Restore scripts", async () => {
  const manifest = await loadManifest(repoRoot);
  const reviewed = await validateManifest(manifest, repoRoot);
  assert.ok(reviewed.selectedTests.includes("scripts/validate-safe.test.mjs"));
  // RB3 C2 (review L1): pin the key-helper and preview wrappers and their manifest entries.
  assert.ok(reviewed.selectedTests.includes("scripts/key-helper-pin.test.mjs"));
  assert.ok(reviewed.selectedTests.includes("scripts/preview-identity.test.mjs"));
  assert.ok(reviewed.selectedTests.includes("scripts/preview-namespace.test.mjs"));
  for (const file of ["scripts/key-helper-pin.test.mjs", "scripts/preview-namespace.test.mjs"]) assert.ok(manifest.routineSafeTests.includes(file), `${file} is listed in routineSafeTests`);
  const khp = await fs.readFile(path.join(repoRoot, "scripts", "key-helper-pin.test.mjs"), "utf8");
  assert.match(khp, /ran >= 13\b/);
  assert.match(khp, /CommittedHelperTests\[\.\)\]/);
  assert.match(khp, /'-I', '-B'/);
  const pid = await fs.readFile(path.join(repoRoot, "scripts", "preview-identity.test.mjs"), "utf8");
  assert.match(pid, /ran >= 14\b/);
  assert.match(pid, /'-I', '-B'/);
  // RB3 C2 (review L2): both wrappers read the count only from the end-anchored unittest summary.
  const summaryPattern = String.raw`/\n-{70}\nRan (\d+) tests? in \d+(?:\.\d+)?s\n\nOK\n$/.exec(result.stderr)`;
  assert.ok(khp.includes(summaryPattern), "key-helper-pin wrapper uses the anchored unittest summary");
  assert.ok(pid.includes(summaryPattern), "preview-identity wrapper uses the anchored unittest summary");
  for(const file of ["server/contentPartition.test.ts", "server/contentPartitionPublication.test.ts", "server/contentPartitionRoutes.test.ts", "client/contentPartitionHydration.test.ts"]) assert.ok(reviewed.selectedTests.includes(file));
  for (const file of ["client/browserProofUpload.test.ts", "server/uploadBody.test.ts", "server/runtimeAvailability.test.ts", "server/identityRestoreEvidence.test.ts", "client/studioAccess.test.ts", "client/studioHydrationFence.test.ts", "client/identityRecoveryShutdown.test.ts", "client/identityShutdownCompletion.test.ts"]) assert.ok(reviewed.selectedTests.includes(file));
  assert.ok(reviewed.exclusions.some(entry => entry.files.includes("scripts/identity-promotion.test.py")));
  assert.ok(reviewed.selectedTests.includes("client/r17ReplyOwnership.test.ts"));
  assert.ok(reviewed.selectedTests.includes("client/s27MemoryPanel.test.ts"));
  assert.equal(reviewed.selectedTests.some((file) => [...file].some((character) => "*?[]".includes(character))), false);
  assert.equal(reviewed.selectedTests.includes("server/restoreQualification.test.ts"), false);
  assert.equal(reviewed.selectedTests.includes("server/lazyAdminBackup.test.ts"), false);
  assert.equal(reviewed.selectedTests.includes("server/packagedRestoreQualification.test.ts"), false);
  assert.ok(reviewed.exclusions.some(entry => entry.files.includes("server/packagedRestoreQualification.test.ts") && /Backup\/Restore scripts/.test(entry.reason)));
  assert.ok(reviewed.exclusions.some(entry => entry.files.includes("server/lazyAdminBackup.test.ts") && /Backup\/Restore scripts/.test(entry.reason)));
  assert.equal(reviewed.selectedTests.includes("server/backupCoherence.test.ts"), false);
  assert.ok(reviewed.exclusions.some((entry) => entry.files.includes("server/restoreQualification.test.ts") && /Backup\/Restore scripts/.test(entry.reason)));
  assert.ok(reviewed.exclusions.some((entry) => entry.files.includes("server/backupCoherence.test.ts") && /Backup\/Restore scripts/.test(entry.reason)));
  const runner = await fs.readFile(path.join(repoRoot, "scripts", "validate-safe.mjs"), "utf8");
  assert.doesNotMatch(runner, /test-name-pattern/);
  assert.doesNotMatch(runner, /server\/\*\.test|client\/\*\.test/);
});

test("safe manifest lists the client Owner-role and principal guards (RB3 T9)", async () => {
  const manifest = await loadManifest(repoRoot);
  const reviewed = await validateManifest(manifest, repoRoot);
  for (const file of ["client/rb3CopyNoOwnerRole.test.ts", "client/rb3T9SessionScope.test.ts", "client/rb3T9r4PrincipalLabel.test.ts"]) {
    assert.ok(manifest.routineSafeTests.includes(file), `${file} is listed in routineSafeTests`);
    assert.ok(reviewed.selectedTests.includes(file), `${file} is selected`);
  }
});

test("safe manifest lists the RB3 Track B sidebar/chat/Library/tab-return guards", async () => {
  const manifest = await loadManifest(repoRoot);
  const reviewed = await validateManifest(manifest, repoRoot);
  for (const file of ["client/b5SearchEverySet.test.ts", "client/b6TabReturnRecheck.test.ts", "client/b6RecheckNonInteractive.test.ts", "client/chatImageLightboxSource.test.ts", "client/libraryMacSeatImages.test.ts", "client/b1ImageTabReturn.test.ts"]) {
    assert.ok(manifest.routineSafeTests.includes(file), `${file} is listed in routineSafeTests`);
    assert.ok(reviewed.selectedTests.includes(file), `${file} is selected`);
  }
});

test("safe manifest refuses stale exclusion entries", async () => {
  const manifest = await loadManifest(repoRoot);
  const stale = JSON.parse(JSON.stringify(manifest));
  stale.excludedOptIn[0].files.push("server/missing-backup-fixture.test.ts");
  await assert.rejects(validateManifest(stale, repoRoot), /Excluded test file is missing/);
});

test("an unpacked source package skips only a wholly absent not-shipped folder; a stale entry still fails", async (t) => {
  const manifest = await loadManifest(repoRoot);
  assert.deepEqual(manifest.notInSourcePackage.directories, ["server/codingHarness"]);
  const listed = manifest.routineSafeTests.filter((file) => file.startsWith("server/codingHarness/"));
  assert.ok(listed.length > 0, "the repository lists the harness tests");
  // The same validator test also ships in the source ZIP, without the private benchmark folder.
  const live = await validateManifest(manifest, repoRoot);
  const serverEntries = await fs.readdir(path.join(repoRoot, "server"));
  const hasHarness = serverEntries.includes("codingHarness");
  if (!hasHarness) {
    assert.ok((await fs.lstat(path.join(repoRoot, SOURCE_PACKAGE_MARKER))).isFile());
    await assert.rejects(fs.lstat(path.join(repoRoot, ".git")), { code: "ENOENT" });
  }
  assert.deepEqual(live.notInSourcePackage, hasHarness ? [] : listed);
  assert.deepEqual(live.selectedTests, manifest.routineSafeTests.filter((file) => hasHarness || !listed.includes(file)));
  const root = await fs.mkdtemp(path.join(process.env.TMPDIR || "/tmp", "validate-safe-source-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const directory of ["server", "client"]) await fs.mkdir(path.join(root, directory));
  await fs.writeFile(path.join(root, "server/a.test.ts"), "");
  const synthetic = { schemaVersion: 1, routineSafeTests: ["server/a.test.ts", "server/codingHarness/h.test.ts"], excludedOptIn: [],
    defaultExclusionReason: "x", notInSourcePackage: { reason: "not shipped", directories: ["server/codingHarness"] } };
  // A checkout (no marker) with the folder deleted fails; so does a marker next to a .git.
  await assert.rejects(validateManifest(synthetic, root), /Safe test file is missing: server\/codingHarness\/h\.test\.ts/);
  await fs.writeFile(path.join(root, SOURCE_PACKAGE_MARKER), "{}\n");
  await fs.mkdir(path.join(root, ".git"));
  await assert.rejects(validateManifest(synthetic, root), /Safe test file is missing/);
  await fs.rm(path.join(root, ".git"), { recursive: true });
  const reviewed = await validateManifest(synthetic, root);
  assert.deepEqual(reviewed.selectedTests, ["server/a.test.ts"]);
  assert.deepEqual(reviewed.notInSourcePackage, ["server/codingHarness/h.test.ts"]);
  await fs.mkdir(path.join(root, "server/codingHarness"));
  await assert.rejects(validateManifest(synthetic, root), /Safe test file is missing: server\/codingHarness\/h\.test\.ts/);
  await assert.rejects(validateManifest({ ...synthetic, notInSourcePackage: undefined }, root), /Safe test file is missing/);
  for (const directories of [["../server"], ["server/../x"], [""], [7]]) {
    await assert.rejects(validateManifest({ ...synthetic, notInSourcePackage: { reason: "r", directories } }, root), /source-package exception is invalid/);
  }
  // With the complete folder present the marker never suppresses a registered test.
  await fs.writeFile(path.join(root, "server/codingHarness/h.test.ts"), "");
  const complete = await validateManifest(synthetic, root);
  assert.deepEqual(complete.notInSourcePackage, []);
  assert.deepEqual(complete.selectedTests, synthetic.routineSafeTests);
});

test("safe validation keeps full verify unchanged and isolates native-loader build output and cache", async (t) => {
  const isolated = await createIsolatedRun(repoRoot);
  t.after(isolated.cleanup);
  const manifest = await loadManifest(repoRoot);
  const reviewed = await validateManifest(manifest, repoRoot);
  const commands = validationCommands(repoRoot, isolated, reviewed.selectedTests);
  const build = commands.find((command) => command.name === "build");
  const infrastructureLint = commands.find((command) => command.name === "lint-safe-infrastructure");
  assert.ok(build);
  assert.ok(infrastructureLint);
  assert.equal(infrastructureLint.command, process.execPath);
  assert.deepEqual(infrastructureLint.args, ["node_modules/eslint/bin/eslint.js", "scripts/validate-safe.mjs", "scripts/validate-safe-build.mjs",
    "scripts/validate-safe.test.mjs", "scripts/qualify-auto.mjs", "scripts/qualify-auto.test.mjs", "scripts/offline-tooling.mjs",
    "scripts/offline-build-preload.mjs", "scripts/offline-tooling.test.mjs", "scripts/validation-network.mjs",
    "scripts/validation-network-probe.mjs"]);
  assert.deepEqual(build.args.slice(0, 2), ["scripts/validate-safe-build.mjs", "--configLoader=native"]);
  assert.ok(build.env.ZEROOS_VALIDATE_SAFE_BUILD_OUTDIR.startsWith(`${isolated.root}${path.sep}`));
  assert.ok(build.env.ZEROOS_VALIDATE_SAFE_VITE_CACHE.startsWith(`${isolated.root}${path.sep}`));
  const pkg = JSON.parse(await fs.readFile(path.join(repoRoot, "package.json"), "utf8"));
  const personal = commands.find((command) => command.name === "typecheck-personal");
  assert.equal(personal?.command, process.execPath);
  assert.deepEqual(personal?.args, ["node_modules/typescript/bin/tsc", "--noEmit", "-p", "tsconfig.personal.json"]);
  assert.equal(pkg.scripts["typecheck:personal"], "node --import ./scripts/offline-build-preload.mjs node_modules/typescript/bin/tsc --noEmit -p tsconfig.personal.json");
  assert.ok(pkg.scripts.typecheck.split(" && ").includes("node --run typecheck:personal"));
  assert.ok(pkg.scripts.lint.split(" ").includes("personal"));

  assert.equal(pkg.scripts["validate:safe"], "node scripts/validate-safe.mjs");
  assert.equal(pkg.scripts.verify, "node --run test:server && node --run test:client && node --run typecheck && node --run lint && node --run build");
});

test("fixture-owned child timeout is NOT PASS and records diagnostics plus raw streams", async (t) => {
  const isolated = await createIsolatedRun(repoRoot);
  t.after(isolated.cleanup);
  const result = await runCommand({
    name: "timeout-probe",
    command: process.execPath,
    args: ["--eval", "setInterval(() => {}, 1000)"],
    timeoutMs: 100,
  }, { cwd: repoRoot, env: isolated.env, evidenceDir: isolated.evidenceDir, forwardOutput: false });
  assert.equal(result.exitCode, 124);
  assert.equal(result.timedOut, true);
  assert.match(result.diagnostic, /NOT PASS timeout-probe: PID/);
  assert.equal((await fs.stat(result.stdoutPath)).isFile(), true);
  assert.match(await fs.readFile(result.stderrPath, "utf8"), /NOT PASS timeout-probe: PID/);
});

test("each isolated run receives a fresh canonical root and removes only that root", async () => {
  const first = await createIsolatedRun(repoRoot);
  const second = await createIsolatedRun(repoRoot);
  assert.notEqual(first.root, second.root);
  assert.equal(first.root, await fs.realpath(first.root));
  assert.equal(second.root, await fs.realpath(second.root));
  await first.cleanup();
  assert.equal(await fs.stat(first.root).then(() => true, () => false), false);
  assert.equal((await fs.stat(second.root)).isDirectory(), true);
  await second.cleanup();
});


test("interrupted read-only installer fixture is retired without following links", { skip: process.platform !== "darwin" }, async () => {
  const first = await createIsolatedRun(repoRoot);
  const other = await createIsolatedRun(repoRoot);
  const reference = path.join(other.root, "untouched");
  const locked = path.join(first.directories.tmp, "joined", "ai-runtime");
  try {
    await fs.writeFile(reference, "outside", { mode: 0o400 });
    await fs.mkdir(path.join(locked, "Python Bin"), { recursive: true });
    await fs.symlink(other.root, path.join(locked, "elsewhere"));
    await fs.chmod(locked, 0o555);
    await first.cleanup();
    await first.cleanup();
    await assert.rejects(fs.stat(first.root), { code: "ENOENT" });
    assert.equal(await fs.readFile(reference, "utf8"), "outside");
    assert.equal((await fs.stat(reference)).mode & 0o777, 0o400);
  } finally {
    await other.cleanup();
    await first.cleanup();
  }
});

test("a substituted validation root is refused and cleanup can be retried", async () => {
  const run = await createIsolatedRun(repoRoot);
  const moved = run.root + "-moved";
  await fs.rename(run.root, moved);
  try {
    await fs.mkdir(run.root, { mode: 0o700 });
    await assert.rejects(run.cleanup(), /changed/);
    assert.ok((await fs.stat(run.root)).isDirectory());
  } finally {
    await fs.rmdir(run.root).catch(error => { if (error.code !== "ENOENT") throw error; });
    await fs.rename(moved, run.root);
    await run.cleanup();
    await assert.rejects(fs.stat(run.root), { code: "ENOENT" });
  }
});

test("the routine run includes Chat return, Recall, Coding approval, post-Undo and caller cache regressions", async () => {
  const reviewed = await validateManifest(await loadManifest(repoRoot), repoRoot);
  for (const file of [
    "client/chatRefreshPresentation.test.ts",
    "client/conversationDurability.test.ts",
    "client/draftUx.test.ts",
    "client/startupHydration.test.ts",
    "client/zer0Conversation.test.tsx",
    "client/zer0aGatesEntry.test.tsx",
    "server/conversationBuildContext.test.ts",
    "server/codingBuildFinalValidation.test.ts",
    "server/codingNeedsYouControls.test.ts",
    "server/conversationRecall.test.ts",
    "server/phoneRecallBackground.test.ts",
    "server/s28RecallAccessWording.test.ts",
    "server/mlxCallerSeed.test.ts",
  ]) assert.ok(reviewed.selectedTests.includes(file), file);
});

test("TSX tests are visible to manifest accounting and explicit selection", async () => {
  const manifest = await loadManifest(repoRoot);
  const reviewed = await validateManifest(manifest, repoRoot);
  const file = "client/b07AppNameCopy.test.tsx";
  assert.ok([...reviewed.selectedTests, ...reviewed.unreviewed, ...reviewed.exclusions.flatMap(e => e.files)].includes(file));
  const selected = { ...manifest, routineSafeTests: [...manifest.routineSafeTests, file] };
  assert.ok((await validateManifest(selected, repoRoot)).selectedTests.includes(file));
});

test("package test runners enable module mocks and expose TSX coverage", async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(repoRoot, "package.json"), "utf8"));
  for (const name of ["test:server", "test:client"]) assert.match(pkg.scripts[name], /--experimental-test-module-mocks/);
  assert.match(pkg.scripts["test:client"], /client\/\*\.test\.tsx/);
});

test("safe manifest includes selected-configuration settlement with disposable fixture boundaries", async () => {
  const manifest = await loadManifest(repoRoot);
  const reviewed = await validateManifest(manifest, repoRoot);
  const file = "server/privateConfigurationSettlement.test.ts";
  assert.ok(reviewed.selectedTests.includes(file));
  const source = await fs.readFile(path.join(repoRoot, file), "utf8");
  assert.match(source, /privateListenerFixture/);
  assert.match(source, /fixture uses only the disposable OS temporary directory/);
  assert.match(source, /No model authorized/);
  assert.match(source, /No transport authorized/);
});

test('routine TypeScript staging uses disposable inputs and keeps real native execution opt-in', async () => {
  const {selectedTests, exclusions} = await validateManifest(await loadManifest(repoRoot), repoRoot);
  const staging = 'server/codingBuildTypeScriptTools.test.ts';
  const native = 'server/codingBuildReactQualification.test.ts';
  assert.ok(selectedTests.includes(staging));
  assert.ok(!selectedTests.includes(native));
  assert.ok(exclusions.some(entry => entry.files.includes(native)));
  const source = await fs.readFile(path.join(repoRoot, staging), 'utf8');
  assert.match(source, /fs\.mkdtemp\(path\.join\(os\.tmpdir\(\)/);
  assert.match(source, /t\.after\(\(\) => fs\.rm\(job/);
  assert.doesNotMatch(source, /child_process|executeBuildRun|codingBuildRun\.fixture|process\.env/);
});

test("safe manifest includes Mac hold UI tests with read-only synthetic adapters", async () => {
  const reviewed = await validateManifest(await loadManifest(repoRoot), repoRoot);
  const file = "client/macAccessHoldReview.test.ts";
  assert.ok(reviewed.selectedTests.includes(file));
  assert.ok(reviewed.selectedTests.includes("server/macAccessHoldEntry.test.ts"));
  const source = await fs.readFile(path.join(repoRoot, file), "utf8");
  assert.match(source, /actual directory hook cancels replaced\/unmounted reads and performs no review or commit/);
  assert.doesNotMatch(source, /await fetch\(|fetch\(['"]https?:/);
});

test("safe manifest includes actual AppShell recovery rendering with inert effects", async () => {
  const reviewed = await validateManifest(await loadManifest(repoRoot), repoRoot);
  const file = "client/appShellRecoveryPresentation.test.ts";
  assert.ok(reviewed.selectedTests.includes(file));
  const source = await fs.readFile(path.join(repoRoot, file), "utf8");
  assert.match(source, /runHydration/);
  assert.match(source, /vm.runInNewContext/);
  assert.doesNotMatch(source, /await fetch\(|fetch\(['"]https?:/);
});

test("safe manifest includes portless host-to-Personal qualification with synthetic isolation", async () => {
  const reviewed = await validateManifest(await loadManifest(repoRoot), repoRoot);
  const file = "server/personalHostEnrollmentPage.test.ts";
  assert.ok(reviewed.selectedTests.includes(file));
  const source = await fs.readFile(path.join(repoRoot, file), "utf8");
  assert.match(source, /in-process transport and scripted provider only/);
  assert.match(source, /No network, models, GUI, installed apps or Owner data/);
  assert.match(source, /personalPageFixture/);
  assert.doesNotMatch(source, /await fetch\(|fetch\(['"]https?:/);
});

test("responsive Personal UI selection uses only synthetic DOM/media and source fixtures", async () => {
 const manifest=await loadManifest(repoRoot);
 for(const name of ['product05AccessPhoneDetect','product05AccessPhoneShell','product05AccessPhoneCapability','product05AccessPhoneWiring','product05PhoneCssScope','rb3PhoneShell','rb3Delta5']){
  const file=`client/${name}.test.ts`;assert.ok(manifest.routineSafeTests.includes(file));
  const source=await fs.readFile(path.join(repoRoot,file),'utf8');
  assert.doesNotMatch(source,/\b(?:execFile|spawn|createServer)\s*\(|await fetch\(/,'no live browser, server or transport');
 }
});

test("shared Personal presentation and mixed-grant regressions use only synthetic fixtures", async () => {
 const manifest = await loadManifest(repoRoot);
 for (const file of ['client/personalSharedPresentation.test.tsx', 'server/personalMixedGrants.test.ts', 'server/personalChatBaseline.test.ts']) {
  assert.ok(manifest.routineSafeTests.includes(file));
  const source = await fs.readFile(path.join(repoRoot, file), 'utf8');
  assert.doesNotMatch(source, /\b(?:execFile|spawn|createServer)\s*\(|await fetch\(/);
  assert.match(source, file.startsWith('client') ? /renderToStaticMarkup/ : /personalPageFixture/);
 }
});

test("Chat policy companion tests keep native and lifecycle effects synthetic", async () => {
 const manifest=await loadManifest(repoRoot);
 for(const file of ['client/rb3UsersAccessBoard.test.ts','server/rb3SuperRoles.test.ts']){assert.ok(manifest.routineSafeTests.includes(file));const source=await fs.readFile(path.join(repoRoot,file),'utf8');assert.doesNotMatch(source,/\b(?:execFile|spawn|createServer)\s*\(|await fetch\(/);assert.match(source,file.startsWith('client')?/fakeHost/:/native confirmation and the lifecycle owner are synthetic/);}
});

test("appearance preference regression uses only in-memory browser storage",async()=>{
 const manifest=await loadManifest(repoRoot);assert.ok(manifest.routineSafeTests.includes('client/uiAppearancePersistence.test.ts'));
 const source=await fs.readFile(path.join(repoRoot,'client/uiAppearancePersistence.test.ts'),'utf8');assert.match(source,/const values = new Map/);assert.doesNotMatch(source,/\b(?:execFile|spawn|createServer)\s*\(|await fetch\(/);
});

test('Personal lifecycle qualification stays in disposable partition fixtures',async()=>{
 const manifest=await loadManifest(repoRoot);assert.ok(manifest.routineSafeTests.includes('server/personalChatLifecycle.test.ts'));
 const source=await fs.readFile(path.join(repoRoot,'server/personalChatLifecycle.test.ts'),'utf8');assert.match(source,/partitionFixture/);assert.doesNotMatch(source,/\b(?:execFile|spawn|createServer)\s*\(|await fetch\(/);
});

test('ZER0 result-read retirement uses injected fetch and in-memory synthetic conversations only',async()=>{
 const manifest=await loadManifest(repoRoot);assert.ok(manifest.routineSafeTests.includes('client/zer0BuildResult.test.ts'));
 for(const file of ['client/zer0BuildResult.test.ts','client/fixtures/zer0ConversationFixture.ts']){
  const source=await fs.readFile(path.join(repoRoot,file),'utf8');
  assert.doesNotMatch(source,/\b(?:execFile|spawn|createServer)\s*\(|await fetch\(|fetch\(['"]https?:|node:(?:fs|child_process|net|http|https)/);
  assert.match(source,/new BuildClient\(fetcher\)/);
 }
});


test('first-use folder checks run with an in-memory workspace and a synthetic picker',async()=>{
 const file='client/zer0FirstWorkingLocation.test.tsx';
 const manifest=await loadManifest(repoRoot);
 assert.ok(manifest.routineSafeTests.includes(file));
 const source=await fs.readFile(path.join(repoRoot,file),'utf8');
 assert.match(source,/await conversationFixture\(\)/);
 assert.match(source,/mock\.method\(ConversationClient\.prototype,'chooseWorkingLocation'/);
 assert.doesNotMatch(source,/node:(?:fs|child_process|net|http|https)|\b(?:spawn|execFile|createServer|fetch)\s*\(/);
});

test('S14 status observation runs only disposable catalogues and injected commands through synthetic transport',async()=>{
  const manifest=await loadManifest(repoRoot);
  for(const file of ['server/backupObservation.test.ts','client/s14BackupObservation.test.tsx']) {
    assert.ok(manifest.routineSafeTests.includes(file));
    const source=await fs.readFile(path.join(repoRoot,file),'utf8');
    assert.match(source,/fs\.mkdtemp\(path\.join\(os\.tmpdir\(\)/);
    assert.match(source,/runner:/);
    assert.doesNotMatch(source,/child_process|\bspawn\(|\bexecFile\(|createServer\(|\.listen\(/);
  }
  const server=await fs.readFile(path.join(repoRoot,'server/backupObservation.test.ts'),'utf8');
  assert.match(server,/No command execution permitted/);
  assert.match(server,/audit:\{append:async/);
  const client=await fs.readFile(path.join(repoRoot,'client/s14BackupObservation.test.tsx'),'utf8');
  assert.match(client,/globalThis\.fetch = async/);
  assert.match(client,/No backup\/verify\/restore execution allowed/);
});

test('phone QR qualification uses synthetic pure codecs and rendered markup only',async()=>{
 const manifest=await loadManifest(repoRoot),file='client/phoneInvitationQr.test.ts';
 assert.ok(manifest.routineSafeTests.includes(file));
 const source=await fs.readFile(path.join(repoRoot,file),'utf8');
 assert.match(source,/Synthetic pure codecs and rendered markup only/);
 assert.match(source,/renderToStaticMarkup/);
 assert.doesNotMatch(source,/child_process|\b(?:spawn|execFile|createServer)\s*\(|\.listen\(|await fetch\(/);
});

test('Network A5.1-1 lane uses rendered markup, injected status reads and in-memory fetch stubs only',async()=>{
 const manifest=await loadManifest(repoRoot);
 for(const file of ['client/networkA51Moves.test.ts','client/networkA51Page.test.tsx','client/networkA51SimpleCopyGuard.test.ts','client/networkStatusSource.test.ts']){
  assert.ok(manifest.routineSafeTests.includes(file),`${file} is listed in routineSafeTests`);
  const source=await fs.readFile(path.join(repoRoot,file),'utf8');
  assert.doesNotMatch(source,/child_process|\b(?:spawn|execFile|createServer)\s*\(|\.listen\(|await fetch\(|fetch\(['"]https?:/,'no live server, process or transport');
 }
 assert.match(await fs.readFile(path.join(repoRoot,'client/networkStatusSource.test.ts'),'utf8'),/createNetworkStatusSource\('',async/,'the N1 read is exercised through an injected request only');
 for(const file of ['client/networkA51Page.test.tsx','client/networkA51SimpleCopyGuard.test.ts'])assert.match(await fs.readFile(path.join(repoRoot,file),'utf8'),/renderToStaticMarkup/);
});

test('Mac account deletion qualification stays in disposable registered-person fixtures',async()=>{
 const manifest=await loadManifest(repoRoot),file='server/accountDeletion.test.ts';
 assert.ok(manifest.routineSafeTests.includes(file));
 const source=await fs.readFile(path.join(repoRoot,file),'utf8');
 assert.match(source,/Routine-safe: disposable canonical fixture only/);
 assert.match(source,/registeredFoundation/);
 assert.doesNotMatch(source,/child_process|\b(?:spawn|execFile|createServer)\s*\(|\.listen\(|await fetch\(/);
 assert.doesNotMatch(source,/\/Users\/[^/\s'"`]+\/(?:ZeroOS|zeroos-qualification)/);
});

test('storage telemetry admission regression stays in disposable registered-person fixtures',async()=>{
 const manifest=await loadManifest(repoRoot),file='server/storageTelemetryAdmission.test.ts';
 assert.ok(manifest.routineSafeTests.includes(file));
 const source=await fs.readFile(path.join(repoRoot,file),'utf8');
 assert.match(source,/Routine-safe: disposable temp roots/);
 assert.match(source,/registeredAdmissionFixture/);
 assert.match(source,/fs\.mkdtemp\(/);
 assert.match(source,/ordinaryOperations\.close\(\);\s*ordinaryOperations\.open\('off'\);/);
 assert.doesNotMatch(source,/child_process|\b(?:spawn|execFile|createServer)\s*\(|\.listen\(|await fetch\(/);
 assert.doesNotMatch(source,/\/Users\/|homedir\(/);
});
