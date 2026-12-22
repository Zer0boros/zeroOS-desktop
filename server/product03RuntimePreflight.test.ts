// PRODUCT-03 (coordinator addition): no silent runtime-root fallback, and the interpreter must be an
// executable regular file before spawn. Real temp files only; HOME is restored after every test.
import { fixtureModel } from "./mlxBoundModel.fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { spawn } from "node:child_process";
import { createAIRuntime, inspectRuntimeFile, mainRuntimeDependencies, MlxRuntimePreflightError, MLX_RUNTIME_PREFLIGHT_MESSAGES } from "./mlxRuntime.js";
import { qualificationDataRoot } from "./qualification.js";

function withHome(t: import("node:test").TestContext, home: string | undefined) {
  const saved = process.env.HOME; if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
  t.after(() => { if (saved === undefined) delete process.env.HOME; else process.env.HOME = saved; });
}
function tempHome(t: import("node:test").TestContext) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p03-preflight-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
function interpreter(home: string, mode: number | "dir") {
  const file = path.join(home, "ZeroOS", "runtime/mlx/bin/python"); fs.mkdirSync(path.dirname(file), { recursive: true });
  if (mode === "dir") fs.mkdirSync(file); else { fs.writeFileSync(file, "#!/bin/false\n"); fs.chmodSync(file, mode); }
  return file;
}
function spawnSpy() {
  const calls: string[][] = [];
  const fake = ((cmd: string, args: string[]) => { calls.push([cmd, ...args]); throw new Error("synthetic spawn stop"); }) as unknown as typeof spawn;
  return { calls, runtime: createAIRuntime({ approvedModel: fixtureModel, spawn: fake, canAcceptOptionalWork: () => true, sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic" }) }) };
}
async function refused(t: import("node:test").TestContext, code: string) {
  const { calls, runtime } = spawnSpy();
  await assert.rejects(runtime.loadAIRuntime(), (e: unknown) => e instanceof MlxRuntimePreflightError && e.code === code && e.name === "RuntimePreflightError" && e.message === MLX_RUNTIME_PREFLIGHT_MESSAGES[code as keyof typeof MLX_RUNTIME_PREFLIGHT_MESSAGES]);
  assert.deepEqual(calls, [], "nothing is spawned"); const status = runtime.getAIRuntimeStatus();
  assert.equal(status.state, "error"); assert.equal(status.error, MLX_RUNTIME_PREFLIGHT_MESSAGES[code as keyof typeof MLX_RUNTIME_PREFLIGHT_MESSAGES]);
  assert.equal(/\//.test(String(status.error)), false, "status message carries no path");
}

test("product03 unbound model refuses before interpreter inspection or spawn", async () => {
  const runtime = createAIRuntime({
    inspectFile: () => assert.fail("unexpected inspection"),
    spawn: (() => assert.fail("unexpected spawn")) as typeof spawn,
  });
  await assert.rejects(runtime.loadAIRuntime(), /current bound model operation is required/);
});

test("product03 preflight fixture has no selected root", () => { assert.equal(qualificationDataRoot(), null); });

for (const [label, home] of [["unset", undefined], ["empty", ""], ["relative", "relative/home"]] as const)
  test(`product03 root: ${label} HOME is a typed 'no configured root' error, never the current folder`, async t => {
    withHome(t, home);
    assert.throws(() => mainRuntimeDependencies(), (e: unknown) => e instanceof MlxRuntimePreflightError && e.code === "MLX_RUNTIME_ROOT_UNCONFIGURED");
    await refused(t, "MLX_RUNTIME_ROOT_UNCONFIGURED");
  });

test("product03 root: absolute HOME keeps the reported legacy default location", t => {
  const home = tempHome(t); withHome(t, home);
  assert.equal(mainRuntimeDependencies()[0], path.join(home, "ZeroOS", "runtime/mlx/bin/python"));
});

test("product03 interpreter: missing file is MLX_INTERPRETER_MISSING", async t => { withHome(t, tempHome(t)); await refused(t, "MLX_INTERPRETER_MISSING"); });
test("product03 interpreter: non-executable regular file is MLX_INTERPRETER_INCOMPATIBLE", async t => {
  const home = tempHome(t); withHome(t, home); const file = interpreter(home, 0o644);
  assert.equal(inspectRuntimeFile(file, "execute"), "not-permitted"); await refused(t, "MLX_INTERPRETER_INCOMPATIBLE");
});
test("product03 interpreter: a directory at the interpreter path is MLX_INTERPRETER_INCOMPATIBLE", async t => {
  const home = tempHome(t); withHome(t, home); const file = interpreter(home, "dir");
  assert.equal(inspectRuntimeFile(file, "execute"), "not-regular"); await refused(t, "MLX_INTERPRETER_INCOMPATIBLE");
});
test("product03 interpreter: executable regular file passes preflight and reaches spawn", async t => {
  const home = tempHome(t); withHome(t, home); const file = interpreter(home, 0o755);
  assert.equal(inspectRuntimeFile(file, "execute"), "ok");
  const { calls, runtime } = spawnSpy(); await assert.rejects(runtime.loadAIRuntime());
  assert.equal(calls.length, 1);
  const [sandbox, flag, policy, python, noBytecode, worker] = calls[0];
  assert.equal(sandbox, "/usr/bin/sandbox-exec");
  assert.equal(flag, "-p");
  assert.ok(policy.includes("(deny network*)"));
  assert.equal(python, file, "the sandbox starts exactly the checked interpreter");
  assert.equal(noBytecode, "-B");
  assert.equal(worker, mainRuntimeDependencies()[1]);
});
test("product03 worker: missing worker script is MLX_WORKER_MISSING (inspect seam)", async t => {
  const home = tempHome(t); withHome(t, home); const calls: string[] = [];
  const runtime = createAIRuntime({ approvedModel: fixtureModel, inspectFile: (_f, mode) => mode === "execute" ? "ok" : "missing", spawn: ((c: string) => { calls.push(c); throw new Error("x"); }) as unknown as typeof spawn });
  await assert.rejects(runtime.loadAIRuntime(), (e: unknown) => e instanceof MlxRuntimePreflightError && e.code === "MLX_WORKER_MISSING"); assert.deepEqual(calls, []);
});
