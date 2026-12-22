// PRODUCT-04 synthetic fixtures only: temp directories, a local base interpreter
// and empty stub packages. The network probe uses only its own loopback listener.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  runRuntimePreflight, runBoundedProbe, preflightLogLine, startupFailureClass, RuntimePreflightError,
  PREFLIGHT_MESSAGES, REQUIRED_PACKAGES, releaseInterpreterToken, type RuntimePreflightResult,
} from "./runtimePreflight.js";

const worker = fileURLToPath(new URL("./mlxRuntimeWorker.py", import.meta.url));
const SUPPORTED_MAC_PYTHON = "/opt/homebrew/bin/python3.12";
const BASE = existsSync(SUPPORTED_MAC_PYTHON) ? SUPPORTED_MAC_PYTHON : "/usr/bin/python3";
const base = await fs.realpath(BASE);
const baseVersion = (await import("node:child_process")).execFileSync(BASE, ["-I", "-c", "import sys;print('%d.%d'%sys.version_info[:2])"], { encoding: "utf8" }).trim();
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "p04-preflight-"));
test.after(() => fs.rm(tmp, { recursive: true, force: true }));
let n = 0;
async function root() { const r = path.join(tmp, `case-${++n}`, "ZeroOS"); await fs.mkdir(r, { recursive: true }); return r; }
const py = (r: string) => path.join(r, "runtime/mlx/bin/python");
async function venv(r: string, opts: { packages?: readonly string[]; home?: string; version?: string; command?: string; link?: string } = {}) {
  const dir = path.join(r, "runtime/mlx");
  await fs.mkdir(path.join(dir, "bin"), { recursive: true });
  await fs.symlink(opts.link ?? base, py(r));
  const lines = [`home = ${opts.home ?? path.dirname(base)}`, "include-system-site-packages = false", `version = ${opts.version ?? baseVersion}`];
  if (opts.command) lines.push(`command = ${opts.command}`);
  await fs.writeFile(path.join(dir, "pyvenv.cfg"), lines.join("\n") + "\n");
  const site = path.join(dir, `lib/python${baseVersion}/site-packages`);
  await fs.mkdir(site, { recursive: true });
  for (const pkg of opts.packages ?? REQUIRED_PACKAGES) { await fs.mkdir(path.join(site, pkg)); await fs.writeFile(path.join(site, pkg, "__init__.py"), ""); }
  return dir;
}
const run = (r: string, extra: Partial<Parameters<typeof runRuntimePreflight>[0]> = {}, deps = {}) =>
  runRuntimePreflight({ pythonPath: py(r), workerPath: worker, rootAuthority: "selected", ...extra }, deps);
function failed(result: RuntimePreflightResult, code: string) {
  assert.equal(result.ok, false, JSON.stringify(result));
  if (!result.ok) assert.equal(result.code, code);
}

test("healthy: provisioned synthetic venv passes with a real bounded probe", async () => {
  const r = await root(); await venv(r, { command: `${base} -m venv ${path.join(r, "runtime/mlx")}` });
  const result = await run(r);
  assert.deepEqual(result, { ok: true, warnings: [], probed: true, pythonVersion: baseVersion });
  assert.match(preflightLogLine(result), /^\[startup\] runtime_preflight_ok \S+ probed=true python=\d+\.\d+ warnings=none$/);
});

test("native MLX probe keeps local Python working while the worker policy denies all network", async () => {
  const listener = net.createServer(socket => socket.end());
  try {
    listener.listen(0,"127.0.0.1");
    await once(listener,"listening");
    const address = listener.address();
    assert.ok(address && typeof address === "object");
    const control = net.createConnection(address.port,"127.0.0.1");
    await once(control,"connect");
    control.destroy();
    const marker = path.join(tmp,"local-only.marker");
    const script = [
      "import errno, socket, sys",
      "from pathlib import Path",
      "destination = ('127.0.0.1', int(sys.argv[1]))",
      "def denied(operation):",
      "    try: operation()",
      "    except OSError as failure:",
      "        assert failure.errno in (errno.EACCES, errno.EPERM)",
      "    else: raise AssertionError('network access succeeded')",
      "with socket.socket() as tcp:",
      "    tcp.settimeout(1)",
      "    denied(lambda: tcp.connect(destination))",
      "    denied(lambda: tcp.bind(('127.0.0.1', 0)))",
      "with socket.socket(type=socket.SOCK_DGRAM) as udp:",
      "    denied(lambda: udp.sendto(b'probe', destination))",
      "marker = Path(sys.argv[2])",
      "marker.write_text('local file round trip')",
      "print(marker.read_text())",
    ].join("\n");
    const outcome = await runBoundedProbe(BASE,["-I","-B","-c",script,String(address.port),marker],
      { timeoutMs: 5000, maxBytes: 1024, cwd: tmp });
    assert.deepEqual(outcome,{ kind: "ok", stdout: "local file round trip\n" });
    assert.equal(await fs.readFile(marker,"utf8"),"local file round trip");
  } finally {
    listener.close();
  }
});

test("missing interpreter: unprovisioned root, empty runtime folder, absent bin/python", async () => {
  const a = await root();
  failed(await run(a), "MLX_RUNTIME_NOT_PROVISIONED");
  await fs.mkdir(path.join(a, "runtime/mlx"), { recursive: true });
  failed(await run(a), "MLX_RUNTIME_NOT_PROVISIONED"); // the P5 incident shape: data/runtime/mlx empty
  const b = await root(); await venv(b); await fs.unlink(py(b));
  failed(await run(b), "MLX_INTERPRETER_MISSING");
});

test("missing base-python dependency: dangling interpreter link or absent pyvenv home", async () => {
  const a = await root(); await venv(a, { link: path.join(tmp, "removed-base/python3.12") });
  failed(await run(a), "MLX_BASE_PYTHON_MISSING");
  const b = await root(); await venv(b, { home: path.join(tmp, "removed-base/bin") });
  failed(await run(b), "MLX_BASE_PYTHON_MISSING");
});

test("incompatible interpreter/prerequisites: non-executable, too old, failing, timing out, garbage", async () => {
  const a = await root(); await fs.mkdir(path.join(a, "runtime/mlx/bin"), { recursive: true }); await fs.writeFile(py(a), "not a program", { mode: 0o644 });
  failed(await run(a), "MLX_INTERPRETER_INCOMPATIBLE");
  const b = await root(); await venv(b, { version: "3.8.18" });
  failed(await run(b), "MLX_INTERPRETER_INCOMPATIBLE");
  const c = await root(); await fs.mkdir(path.join(c, "runtime/mlx/bin"), { recursive: true }); await fs.writeFile(py(c), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  failed(await run(c), "MLX_INTERPRETER_INCOMPATIBLE");
  const d = await root(); await fs.mkdir(path.join(d, "runtime/mlx/bin"), { recursive: true }); await fs.writeFile(py(d), "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
  const started = Date.now();
  failed(await run(d, {}, { runProbe: (p: string, args: string[], o: { cwd: string; maxBytes: number }) => runBoundedProbe(p, args, { ...o, timeoutMs: 300 }) }), "MLX_INTERPRETER_INCOMPATIBLE");
  assert.ok(Date.now() - started < 5000, "probe is bounded");
  const e = await root(); await venv(e);
  failed(await run(e, {}, { runProbe: async () => ({ kind: "ok", stdout: '{"v":[3,9],"venv":true,"missing":[]}' }) }), "MLX_INTERPRETER_INCOMPATIBLE");
  failed(await run(e, {}, { runProbe: async () => ({ kind: "ok", stdout: "garbage" }) }), "MLX_INTERPRETER_INCOMPATIBLE");
  failed(await run(e, {}, { runProbe: async () => ({ kind: "oversized" }) }), "MLX_INTERPRETER_INCOMPATIBLE");
});

test("missing required runtime package in an otherwise working venv (real probe)", async () => {
  const a = await root(); await venv(a, { packages: [] });
  failed(await run(a), "MLX_RUNTIME_PACKAGE_MISSING");
  const b = await root(); await venv(b, { packages: ["mlx", "transformers"] });
  const result = await run(b); failed(result, "MLX_RUNTIME_PACKAGE_MISSING");
});

test("missing worker or worker sibling module", async () => {
  const r = await root(); await venv(r);
  failed(await run(r, { workerPath: path.join(tmp, "app/server/mlxRuntimeWorker.py") }), "MLX_WORKER_MISSING");
  const app = path.join(tmp, "app2"); await fs.mkdir(app); await fs.writeFile(path.join(app, "mlxRuntimeWorker.py"), ""); await fs.writeFile(path.join(app, "mlxWorkerProtocol.py"), "");
  failed(await run(r, { workerPath: path.join(app, "mlxRuntimeWorker.py") }), "MLX_WORKER_MISSING");
  // A missing runtime is reported first, the worker gap is retained as a finding.
  const empty = await root(); const both = await run(empty, { workerPath: path.join(app, "absent.py") });
  failed(both, "MLX_RUNTIME_NOT_PROVISIONED");
  assert.deepEqual(!both.ok && both.findings.map((f) => f.code), ["MLX_RUNTIME_NOT_PROVISIONED", "MLX_WORKER_MISSING"]);
});

test("warnings: legacy HOME default authority and relocated (copied) venv are reported, not hidden", async () => {
  const r = await root(); await venv(r, { command: `${base} -m venv /Users/someone-else/ZeroOS/runtime/mlx` });
  const result = await run(r, { rootAuthority: "legacy-default" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.warnings, ["MLX_RUNTIME_ROOT_LEGACY_DEFAULT", "MLX_RUNTIME_RELOCATED"]);
  assert.match(preflightLogLine(result), /warnings=MLX_RUNTIME_ROOT_LEGACY_DEFAULT,MLX_RUNTIME_RELOCATED$/);
});

test("classification is stable and every message is redacted, actionable and says this computer", () => {
  for (const [code, message] of Object.entries(PREFLIGHT_MESSAGES)) {
    assert.doesNotMatch(message, /Studio/, code);
    assert.doesNotMatch(message, /\/(Users|home|private|tmp|opt|usr)\b/, code);
    assert.match(message, /this computer/, code);
    assert.match(message, /Start again/, code);
    const error = new RuntimePreflightError(code as keyof typeof PREFLIGHT_MESSAGES);
    assert.equal(startupFailureClass(error), code);
  }
  assert.equal(startupFailureClass(new Error(`EACCES: ${tmp}/secret-token-123`)), "UNCLASSIFIED");
  assert.equal(startupFailureClass(new Error("MLX Python runtime or worker is not installed")), "MLX_RUNTIME_UNAVAILABLE_AT_SPAWN");
});

test("log redaction: failure lines carry fixed tokens only, never paths, env or stderr", async () => {
  process.env.P04_SYNTHETIC_SECRET = "p04-secret-value";
  try {
    const r = await root(); await fs.mkdir(path.join(r, "runtime/mlx/bin"), { recursive: true });
    await fs.writeFile(py(r), `#!/bin/sh\necho "stderr ${r} $P04_SYNTHETIC_SECRET" >&2\nexit 1\n`, { mode: 0o755 });
    const result = await run(r);
    const line = preflightLogLine(result);
    assert.match(line, /^\[startup\] runtime_preflight_failed \S+ class=MLX_INTERPRETER_INCOMPATIBLE findings=MLX_INTERPRETER_INCOMPATIBLE probed=true warnings=MLX_RUNTIME_NOT_A_VENV$/);
    assert.ok(!line.includes(tmp) && !line.includes("secret") && !line.includes("stderr"));
    assert.ok(!JSON.stringify(result).includes(tmp), "result object is path-free");
    // The probe child never inherits the parent environment.
    const echo = path.join(tmp, "envdump.sh"); await fs.writeFile(echo, "#!/bin/sh\nenv\n", { mode: 0o755 });
    const out = await runBoundedProbe(echo, [], { timeoutMs: 5000, maxBytes: 4096, cwd: tmp });
    assert.equal(out.kind, "ok");
    assert.ok(out.kind === "ok" && !out.stdout.includes("p04-secret-value") && !/^HOME=/m.test(out.stdout));
  } finally { delete process.env.P04_SYNTHETIC_SECRET; }
});

test("filesystem-only mode never spawns", async () => {
  const r = await root(); await venv(r);
  let spawned = 0;
  const result = await run(r, { probe: false }, { runProbe: async () => { spawned++; return { kind: "failed" as const }; } });
  assert.deepEqual(result, { ok: true, warnings: [], probed: false });
  assert.equal(spawned, 0);
});

// X29 (F7): the startup line names which interpreter was checked with a fixed token, never a home or absolute path.
const PRIVATE_PATH = /\/(Users|home|private|tmp|opt|usr)\b/;
const AT = new Date("2026-12-07T10:00:00.000Z");
test("X29 log: a release interpreter is named by its digest prefix and its path inside the runtime only", () => {
  const digest = "0123456789ab" + "c".repeat(52);
  const runtimeHome = "/Users/someone-else/Library/Application Support/zeroOS/runtimes/mlx";
  const token = releaseInterpreterToken(runtimeHome, `${runtimeHome}/${digest}/Python Bin/python3.12`);
  assert.equal(token, "release:0123456789ab/Python%20Bin/python3.12");
  const line = preflightLogLine({ ok: true, warnings: [], probed: true, pythonVersion: "3.12" }, AT, token);
  assert.equal(line, "[startup] runtime_preflight_ok 2026-12-07T10:00:00.000Z interpreter=release:0123456789ab/Python%20Bin/python3.12 probed=true python=3.12 warnings=none");
  assert.doesNotMatch(line, PRIVATE_PATH); assert.ok(!line.includes(digest) && !line.includes("someone-else"));
  // Anything that is not <runtime home>/<64-hex digest>/<path> has no release token.
  for (const outside of ["/Users/someone-else/ZeroOS/runtime/mlx/bin/python", `${runtimeHome}/${digest}`, `${runtimeHome}/${"c".repeat(63)}/bin/python`, `${runtimeHome}/other/${digest}/bin/python`])
    assert.equal(releaseInterpreterToken(runtimeHome, outside), undefined, outside);
});

test("X29 log: a data-folder interpreter is named data-root, on the failure line too", () => {
  const failed: RuntimePreflightResult = { ok: false, code: "MLX_RUNTIME_NOT_PROVISIONED", message: PREFLIGHT_MESSAGES.MLX_RUNTIME_NOT_PROVISIONED,
    findings: [{ code: "MLX_RUNTIME_NOT_PROVISIONED", message: PREFLIGHT_MESSAGES.MLX_RUNTIME_NOT_PROVISIONED }], warnings: [], probed: false };
  const line = preflightLogLine(failed, AT, "data-root");
  assert.equal(line, "[startup] runtime_preflight_failed 2026-12-07T10:00:00.000Z interpreter=data-root class=MLX_RUNTIME_NOT_PROVISIONED findings=MLX_RUNTIME_NOT_PROVISIONED probed=false warnings=none");
  assert.doesNotMatch(line, PRIVATE_PATH);
});

test("X29 log: the HOME default interpreter is named legacy-default", () => {
  const line = preflightLogLine({ ok: true, warnings: ["MLX_RUNTIME_ROOT_LEGACY_DEFAULT"], probed: true, pythonVersion: "3.12" }, AT, "legacy-default");
  assert.equal(line, "[startup] runtime_preflight_ok 2026-12-07T10:00:00.000Z interpreter=legacy-default probed=true python=3.12 warnings=MLX_RUNTIME_ROOT_LEGACY_DEFAULT");
  assert.doesNotMatch(line, PRIVATE_PATH);
});
