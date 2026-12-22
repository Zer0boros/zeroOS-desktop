import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const directory = path.dirname(fileURLToPath(import.meta.url));
const profiles = Object.freeze({ deny: "deny-build-network.sb", loopback: "loopback-test-network.sb" });
const installerGroup = "ZEROOS_VALIDATE_INSTALLER_GROUP";
const launchdGroups = Object.freeze({
  "native-installer-launchd": "native-launchd",
  "native-installer-packaged-update": "packaged-update",
});
// Split costly fixture groups without increasing per-test deadlines. Each boundary is
// an exclusive end in registration order. The final group includes the remaining tests.
export const routineInstallerEnds = Object.freeze([28, 39, 48, 67, 73, 80, 88, 96, 105, 110, 115, 124, 130]);
export const routineInstallerGroups = Object.freeze(Object.fromEntries(
  Array.from({ length: routineInstallerEnds.length + 1 }, (_, i) => [
    i === 0 ? "safe-tests-installer" : "safe-tests-installer-" + (i + 1), "routine-" + (i + 1),
  ]),
));
const loopbackInstallerGroups = Object.freeze({
  ...routineInstallerGroups,
  "safe-tests-installer-storage": "storage",
  "safe-tests-production-issuer": "production-issuer",
  "safe-tests-installed-api": "installed-api",
});
export const INSTALLER_TEST = "scripts/installer-safe.test.mjs";
// Only the protected-destination test applies its own Seatbelt profile.
export const issuerBuildFixtures = [
  ["installer-unified-issuer-build", 9, 60_000, "routine", "IssuerStagingTests"],
  ["installer-unified-issuer-build", 1, 60_000, "native-launchd", "IssuerSandboxTests"],
];
const workerPolicy = "server/mlxNetworkIsolation.ts";
const workerTests = Object.freeze({
  "server/runtimePreflight.test.ts": "safe-tests-native-runtime-preflight",
  "server/mlxSandboxSmoke.test.ts": "safe-tests-native-mlx-smoke",
  "scripts/qualificationSetup.test.mjs": "safe-tests-native-qualification-setup",
});

// These private test drivers invoke the actual scoring sandbox with disposable fixtures.
// macOS refuses a second Seatbelt profile inside the default loopback profile.
const scoringTests = Object.freeze({
  "server/codingHarness/engineAgentFixture.test.ts": "safe-tests-scoring-engine",
  "server/codingHarness/fixtures.test.ts": "safe-tests-scoring-fixtures",
  "server/codingHarness/harness.test.ts": "safe-tests-scoring-harness",
});

export function scoringValidationPhases(selectedTests) {
  return Object.entries(scoringTests).filter(([file]) => selectedTests.includes(file)).map(([file, name]) => ({
    name, command: process.execPath,
    args: ["--experimental-test-module-mocks", "--import", "tsx", "--test", "--test-timeout=120000", file],
    timeoutMs: 600_000, networkIsolation: "native-scoring",
  }));
}

export function installerValidationPhase(name, timeoutMs) {
  const native = Object.hasOwn(launchdGroups, name);
  const group = native ? launchdGroups[name] : (loopbackInstallerGroups[name] ?? "routine");
  // Give the Python issuer deadline time to report its result before Node times out.
  const testTimeoutMs = group === "production-issuer" ? 450_000 : 300_000;
  return {
    name, command: process.execPath,
    args: ["--experimental-test-module-mocks", "--import", "tsx", "--test", `--test-timeout=${testTimeoutMs}`, INSTALLER_TEST],
    timeoutMs, networkIsolation: native ? "native-launchd" : "loopback",
    env: { [installerGroup]: group },
  };
}

export function validationNetworkProbes() {
  return Object.keys(profiles).map((networkIsolation) => ({
    name: `network-probe-${networkIsolation}`,
    command: process.execPath,
    args: [path.join(directory, "validation-network-probe.mjs"), networkIsolation],
    timeoutMs: 10_000,
    networkIsolation,
  }));
}

export function workerValidationPhase(file, timeoutMs) {
  if (!Object.hasOwn(workerTests, file)) return null;
  return {
    name: workerTests[file], command: process.execPath,
    args: ["--experimental-test-module-mocks", "--import", "tsx", "--test", "--test-timeout=120000", file],
    timeoutMs, networkIsolation: "native-mlx-worker",
  };
}

export async function validationProcess(spec, cwd = path.resolve(directory, "..")) {
  if (spec.networkIsolation === undefined) return { command: spec.command, args: spec.args, receipt: null };
  const registrar = spec.networkIsolation === "native-launchd";
  const worker = spec.networkIsolation === "native-mlx-worker";
  const scoring = spec.networkIsolation === "native-scoring";
  if ((!registrar && !worker && !scoring && !Object.hasOwn(profiles, spec.networkIsolation)) || process.platform !== "darwin") {
    throw new Error("The selected validation network profile requires macOS Seatbelt.");
  }
  if (scoring) {
    const expected = scoringValidationPhases(Object.keys(scoringTests)).find(({ name }) => name === spec.name);
    if (!expected || spec.command !== expected.command || spec.env !== undefined || spec.timeoutMs !== expected.timeoutMs ||
        !Array.isArray(spec.args) || spec.args.length !== expected.args.length ||
        expected.args.some((arg, index) => arg !== spec.args[index])) {
      throw new Error("Only the exact scoring fixtures may start the native scorer.");
    }
    const policySource = "server/codingBenchmark/sandbox.ts";
    const root = path.resolve(directory, "..");
    if (await fs.realpath(cwd) !== root) throw new Error("A different scoring checkout is not permitted.");
    for (const relative of [expected.args.at(-1), "server/codingHarness/sandbox.ts", policySource]) {
      const file = path.join(root, relative);
      const entry = await fs.lstat(file).catch(() => null);
      if (!entry?.isFile() || await fs.realpath(file) !== file) throw new Error("Expected a regular scoring input in this checkout.");
    }
    const source = await fs.readFile(path.join(root, policySource));
    return { command: expected.command, args: expected.args, receipt: { mode: spec.networkIsolation,
      scope: "scoring-children-only", outerProfile: null, policySource,
      policySourceSha256: createHash("sha256").update(source).digest("hex") } };
  }
  if (registrar || worker) {
    const expected = registrar ? (Object.hasOwn(launchdGroups, spec.name) ? installerValidationPhase(spec.name, spec.timeoutMs) : null)
      : workerValidationPhase(spec.args?.at(-1), spec.timeoutMs);
    if (!expected || spec.name !== expected.name || spec.command !== expected.command
        || JSON.stringify(spec.args) !== JSON.stringify(expected.args)
        || JSON.stringify(spec.env) !== JSON.stringify(expected.env)) {
      throw new Error(registrar ? "Only the fixed disposable launchd registrar may start outside Seatbelt."
        : "Only the exact disposable product-worker tests may start outside Seatbelt.");
    }
  }
  if (worker) {
    // macOS cannot apply the stricter product Seatbelt profile inside an
    // existing one. The fixed drivers use only disposable paths and local fixtures.
    const source = await fs.readFile(path.join(directory, "..", workerPolicy));
    return { command: spec.command, args: spec.args, receipt: { mode: spec.networkIsolation,
      scope: "product-workers-only", outerProfile: null, policySource: workerPolicy,
      policySourceSha256: createHash("sha256").update(source).digest("hex") } };
  }
  const name = profiles[registrar ? "loopback" : spec.networkIsolation];
  const profile = path.join(directory, name);
  if (!(await fs.lstat(profile)).isFile()) throw new Error("The validation network profile is not a regular source file.");
  const contents = await fs.readFile(profile);
  const receipt = { mode: spec.networkIsolation, profile: name, sha256: createHash("sha256").update(contents).digest("hex") };
  if (registrar && spec.name === "native-installer-launchd") {
    // The Python driver runs outside Seatbelt. Its two simulated build children
    // use the build policy with one additional fixture-specific write denial.
    const root = path.resolve(directory, "..");
    if (await fs.realpath(cwd) !== root) throw new Error("A different issuer checkout is not permitted.");
    for (const input of [INSTALLER_TEST, "scripts/installer-unified-issuer-build.test.py", "scripts/" + profiles.deny]) {
      const file = path.join(root, input);
      if (!(await fs.lstat(file)).isFile() || await fs.realpath(file) !== file) throw new Error("Expected a regular issuer fixture input.");
    }
    const policy = await fs.readFile(path.join(directory, profiles.deny));
    receipt.issuerBuild = {
      driverProfile: null, suite: "IssuerSandboxTests", children: 2,
      baseProfile: profiles.deny, baseSha256: createHash("sha256").update(policy).digest("hex"),
      additionalRule: "deny writes under the disposable release destination",
    };
  }
  // macOS rejected launchctl registration even with an allow-default Seatbelt
  // profile. The named disposable jobs start inside the loopback profile.
  if (registrar) return { command: spec.command, args: spec.args,
    receipt: { ...receipt, scope: "disposable-children-only", outerProfile: null } };
  return {
    command: "/usr/bin/sandbox-exec",
    args: ["-p", contents.toString("utf8"), spec.command, ...spec.args],
    receipt,
  };
}
