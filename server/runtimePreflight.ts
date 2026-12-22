/**
 * PRODUCT-04 bounded MLX runtime preflight.
 *
 * Validates only the exact interpreter/worker pair the MLX consumer will spawn
 * (mlxRuntime.mainRuntimeDependencies()). It never searches PATH or the
 * environment for another Python, never falls back to HOME by itself, never
 * copies or installs anything, and never loads a model. The optional probe runs
 * the configured interpreter once, isolated (-I -B), with a minimal environment,
 * a hard timeout and a capped stdout; stderr is discarded, never logged.
 *
 * Every message is content-free: absolute paths are replaced by fixed
 * placeholders such as "<data root>/runtime/mlx".
 */
import fs from "node:fs";
import path from "node:path";
import { spawn as nodeSpawn } from "node:child_process";
import { MLX_OFFLINE_ENV, mlxNetworkIsolatedCommand } from "./mlxNetworkIsolation.js";

/** Single shared code list (PRODUCT-03/04 reconciliation): mlxRuntime.ts throws the
 * same RuntimePreflightError with these codes, so startup classification is by code. */
export const RUNTIME_PREFLIGHT_CLASSES = [
  "MLX_RUNTIME_ROOT_UNCONFIGURED",
  "MLX_RUNTIME_NOT_PROVISIONED",
  "MLX_INTERPRETER_MISSING",
  "MLX_BASE_PYTHON_MISSING",
  "MLX_INTERPRETER_INCOMPATIBLE",
  "MLX_RUNTIME_PACKAGE_MISSING",
  "MLX_WORKER_MISSING",
  "MLX_RELEASE_RUNTIME_MISSING",
] as const;
export type RuntimePreflightClass = (typeof RUNTIME_PREFLIGHT_CLASSES)[number];
export function isRuntimePreflightClass(value: unknown): value is RuntimePreflightClass {
  return typeof value === "string" && (RUNTIME_PREFLIGHT_CLASSES as readonly string[]).includes(value);
}

export type RuntimePreflightWarning = "MLX_RUNTIME_ROOT_LEGACY_DEFAULT" | "MLX_RUNTIME_RELOCATED" | "MLX_RUNTIME_NOT_A_VENV";

export type RootAuthority = "selected" | "legacy-default";

export type RuntimePreflightFinding = { code: RuntimePreflightClass; message: string };

export type RuntimePreflightResult =
  | { ok: true; warnings: RuntimePreflightWarning[]; probed: boolean; pythonVersion?: string }
  | { ok: false; code: RuntimePreflightClass; message: string; findings: RuntimePreflightFinding[]; warnings: RuntimePreflightWarning[]; probed: boolean };

export type ProbeOutcome =
  | { kind: "ok"; stdout: string }
  | { kind: "failed" }      // could not execute, non-zero exit, signal
  | { kind: "timeout" }
  | { kind: "oversized" };

export type RuntimePreflightInput = {
  pythonPath: string;
  workerPath: string;
  rootAuthority: RootAuthority;
  /** Disable the interpreter probe (filesystem checks only). */
  probe?: boolean;
};

export type RuntimePreflightDeps = {
  lstat?: (file: string) => fs.Stats | undefined;
  stat?: (file: string) => fs.Stats | undefined;
  readdir?: (dir: string) => string[];
  readSmall?: (file: string, limit: number) => string | undefined;
  executable?: (file: string) => boolean;
  runProbe?: (python: string, args: string[], options: { timeoutMs: number; maxBytes: number; cwd: string }) => Promise<ProbeOutcome>;
};

/** Floor for the worker (dataclasses, typing, f-strings used by the worker). The
 * qualified runtime is a Python 3.12 virtual environment. */
export const MINIMUM_PYTHON: readonly [number, number] = [3, 10];
/** Top-level packages only: find_spec() of a top-level name does not execute it. */
export const REQUIRED_PACKAGES = ["mlx", "mlx_lm", "transformers"] as const;
/** Worker-side modules imported at worker bootstrap, resolved next to the worker. */
export const WORKER_SIBLINGS = ["mlxWorkerProtocol.py", "mlxCallerStructured.py", "mlxBatchScheduler.py", "mlxModelAdmission.py", "omlx/modelPin.py"] as const;
export const PROBE_TIMEOUT_MS = 15_000;
export const PROBE_MAX_BYTES = 4096;
const PYVENV_MAX_BYTES = 4096;

// Slash-free on purpose (PRODUCT-03 invariant: a status message carries no path, not even a placeholder).
const RUNTIME = "the runtime › mlx folder of the zeroOS data folder";

export const PREFLIGHT_MESSAGES: Record<RuntimePreflightClass, string> = {
  MLX_RUNTIME_ROOT_UNCONFIGURED:
    "zeroOS could not tell where the local AI runtime belongs on this computer: no zeroOS data folder is selected and no usable home folder is set. zeroOS stopped before loading a model and will not guess a location. Select the zeroOS data folder for this computer in Setup, then Start again.",
  MLX_RUNTIME_NOT_PROVISIONED:
    `The local AI runtime is not set up for this zeroOS data folder (${RUNTIME} is missing or empty). zeroOS stopped before loading a model. Provision the MLX runtime for this computer into that folder, then Start again.`,
  MLX_INTERPRETER_MISSING:
    `The local AI runtime folder exists but its Python interpreter (bin › python in ${RUNTIME}) is missing. zeroOS stopped before loading a model. Re-provision the MLX runtime for this computer, then Start again.`,
  MLX_BASE_PYTHON_MISSING:
    `The local AI runtime points to a base Python installation that is no longer present on this computer. A Python virtual environment cannot be moved or repaired by copying; re-provision the MLX runtime in ${RUNTIME}, then Start again.`,
  MLX_INTERPRETER_INCOMPATIBLE:
    `The Python interpreter in ${RUNTIME} could not be used (not executable, failed to run, or older than Python ${MINIMUM_PYTHON.join(".")}). zeroOS stopped before loading a model. Re-provision the MLX runtime for this computer, then Start again.`,
  MLX_RUNTIME_PACKAGE_MISSING:
    `The Python interpreter in ${RUNTIME} runs, but required AI packages are not installed in it. zeroOS stopped before loading a model. Re-provision the MLX runtime for this computer, then Start again.`,
  MLX_WORKER_MISSING:
    "This zeroOS installation is incomplete: the AI runtime worker files are missing from the application. Reinstall zeroOS on this computer, then Start again.",
  // X20 (F3): a mapped release (ai-runtime.json) started without its verified interpreter; never the data-folder one.
  MLX_RELEASE_RUNTIME_MISSING:
    "This zeroOS installation is incomplete: zeroOS could not confirm the AI runtime that was installed with it. zeroOS stopped before loading a model and did not use an older runtime. Reinstall zeroOS on this computer, then Start again.",
};

export const PROBE_SCRIPT = [
  "import sys, json, importlib.util as u",
  `req = ${JSON.stringify(REQUIRED_PACKAGES)}`,
  "missing = [m for m in req if u.find_spec(m) is None]",
  "print(json.dumps({'v': list(sys.version_info[:2]), 'venv': sys.prefix != sys.base_prefix, 'missing': missing}))",
].join("\n");

const defaults: Required<RuntimePreflightDeps> = {
  lstat: (file) => fs.lstatSync(file, { throwIfNoEntry: false }),
  stat: (file) => { try { return fs.statSync(file); } catch { return undefined; } },
  readdir: (dir) => { try { return fs.readdirSync(dir); } catch { return []; } },
  readSmall: (file, limit) => {
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.size > limit) return undefined;
      const buffer = Buffer.alloc(info.size);
      fs.readSync(fd, buffer, 0, info.size, 0);
      return buffer.toString("utf8");
    } catch { return undefined; } finally { if (fd !== undefined) fs.closeSync(fd); }
  },
  executable: (file) => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } },
  runProbe: runBoundedProbe,
};

/** Run exactly `python` through the local-only worker sandbox. */
export function runBoundedProbe(python: string, args: string[], options: { timeoutMs: number; maxBytes: number; cwd: string }): Promise<ProbeOutcome> {
  return new Promise((resolve) => {
    let settled = false; let size = 0; const chunks: Buffer[] = [];
    const finish = (outcome: ProbeOutcome) => { if (!settled) { settled = true; clearTimeout(timer); resolve(outcome); } };
    let child: ReturnType<typeof nodeSpawn>;
    try {
      const [command, sandboxArgs] = mlxNetworkIsolatedCommand(python, args);
      child = nodeSpawn(command, sandboxArgs, {
        cwd: options.cwd, shell: false, stdio: ["ignore", "pipe", "ignore"],
        // No inherited PYTHON*, HOME-relative or user configuration.
        env: { PATH: "/usr/bin:/bin", LANG: "C", ...MLX_OFFLINE_ENV, PYTHONDONTWRITEBYTECODE: "1" },
      });
    } catch { resolve({ kind: "failed" }); return; }
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish({ kind: "timeout" }); }, options.timeoutMs);
    child.on("error", () => finish({ kind: "failed" }));
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > options.maxBytes) { child.kill("SIGKILL"); finish({ kind: "oversized" }); return; }
      chunks.push(chunk);
    });
    child.on("close", (code, signal) => {
      if (code === 0 && !signal) finish({ kind: "ok", stdout: Buffer.concat(chunks).toString("utf8") });
      else finish({ kind: "failed" });
    });
  });
}

export function parsePyvenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_-]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) out[match[1].toLowerCase()] = match[2];
  }
  return out;
}

function versionTooOld(major: number, minor: number) {
  return major !== MINIMUM_PYTHON[0] || minor < MINIMUM_PYTHON[1];
}

function fail(code: RuntimePreflightClass, findings: RuntimePreflightFinding[], warnings: RuntimePreflightWarning[], probed: boolean): RuntimePreflightResult {
  const all = [{ code, message: PREFLIGHT_MESSAGES[code] }, ...findings.filter((item) => item.code !== code)];
  return { ok: false, code, message: PREFLIGHT_MESSAGES[code], findings: all, warnings, probed };
}

export async function runRuntimePreflight(input: RuntimePreflightInput, injected: RuntimePreflightDeps = {}): Promise<RuntimePreflightResult> {
  const d = { ...defaults, ...injected };
  const warnings: RuntimePreflightWarning[] = [];
  if (input.rootAuthority === "legacy-default") warnings.push("MLX_RUNTIME_ROOT_LEGACY_DEFAULT");
  const findings: RuntimePreflightFinding[] = [];
  const note = (code: RuntimePreflightClass) => findings.push({ code, message: PREFLIGHT_MESSAGES[code] });

  // Worker is part of the application, independent of the data root.
  const worker = d.lstat(input.workerPath);
  const siblingsPresent = WORKER_SIBLINGS.every((name) => d.lstat(path.join(path.dirname(input.workerPath), name))?.isFile());
  if (!worker?.isFile() || !siblingsPresent) note("MLX_WORKER_MISSING");

  const python = input.pythonPath;
  const runtimeDir = path.dirname(path.dirname(python));
  const dir = d.lstat(runtimeDir);
  if (!dir?.isDirectory() || d.readdir(runtimeDir).length === 0) {
    note("MLX_RUNTIME_NOT_PROVISIONED");
    return fail("MLX_RUNTIME_NOT_PROVISIONED", findings, warnings, false);
  }

  const link = d.lstat(python);
  if (!link) { note("MLX_INTERPRETER_MISSING"); return fail("MLX_INTERPRETER_MISSING", findings, warnings, false); }
  const target = d.stat(python);
  if (!target) { note("MLX_BASE_PYTHON_MISSING"); return fail("MLX_BASE_PYTHON_MISSING", findings, warnings, false); }
  if (!target.isFile() || !d.executable(python)) { note("MLX_INTERPRETER_INCOMPATIBLE"); return fail("MLX_INTERPRETER_INCOMPATIBLE", findings, warnings, false); }

  const cfgText = d.readSmall(path.join(runtimeDir, "pyvenv.cfg"), PYVENV_MAX_BYTES);
  if (cfgText === undefined) warnings.push("MLX_RUNTIME_NOT_A_VENV");
  else {
    const cfg = parsePyvenv(cfgText);
    if (cfg.home && path.isAbsolute(cfg.home) && !d.stat(cfg.home)?.isDirectory()) {
      note("MLX_BASE_PYTHON_MISSING"); return fail("MLX_BASE_PYTHON_MISSING", findings, warnings, false);
    }
    const version = /^(\d+)\.(\d+)/.exec(cfg.version_info ?? cfg.version ?? "");
    if (version && versionTooOld(Number(version[1]), Number(version[2]))) {
      note("MLX_INTERPRETER_INCOMPATIBLE"); return fail("MLX_INTERPRETER_INCOMPATIBLE", findings, warnings, false);
    }
    // Python >= 3.11 records the creation command. A venv is not relocatable:
    // a different recorded destination means this folder was copied/moved.
    const created = /\s-m\s+venv\s+(?:--?\S+\s+)*(\/\S+)\s*$/.exec(cfg.command ?? "");
    if (created && path.resolve(created[1]) !== path.resolve(runtimeDir)) warnings.push("MLX_RUNTIME_RELOCATED");
  }

  if (findings.length) return fail(findings[0].code, findings, warnings, false);
  if (input.probe === false) return { ok: true, warnings, probed: false };

  const outcome = await d.runProbe(python, ["-I", "-B", "-c", PROBE_SCRIPT], { timeoutMs: PROBE_TIMEOUT_MS, maxBytes: PROBE_MAX_BYTES, cwd: runtimeDir });
  if (outcome.kind !== "ok") { note("MLX_INTERPRETER_INCOMPATIBLE"); return fail("MLX_INTERPRETER_INCOMPATIBLE", findings, warnings, true); }
  let parsed: { v?: unknown; venv?: unknown; missing?: unknown };
  try { parsed = JSON.parse(outcome.stdout.trim().split("\n").pop() ?? ""); } catch { parsed = {}; }
  const v = Array.isArray(parsed.v) && parsed.v.length === 2 && parsed.v.every((n) => Number.isInteger(n)) ? parsed.v as [number, number] : null;
  if (!v || versionTooOld(v[0], v[1])) { note("MLX_INTERPRETER_INCOMPATIBLE"); return fail("MLX_INTERPRETER_INCOMPATIBLE", findings, warnings, true); }
  if (parsed.venv === false && !warnings.includes("MLX_RUNTIME_NOT_A_VENV")) warnings.push("MLX_RUNTIME_NOT_A_VENV");
  const missing = Array.isArray(parsed.missing) ? parsed.missing.filter((m): m is string => typeof m === "string" && (REQUIRED_PACKAGES as readonly string[]).includes(m)) : null;
  if (missing === null || missing.length) { note("MLX_RUNTIME_PACKAGE_MISSING"); return fail("MLX_RUNTIME_PACKAGE_MISSING", findings, warnings, true); }
  return { ok: true, warnings, probed: true, pythonVersion: `${v[0]}.${v[1]}` };
}

export class RuntimePreflightError extends Error {
  readonly code: RuntimePreflightClass;
  constructor(code: RuntimePreflightClass) { super(PREFLIGHT_MESSAGES[code]); this.name = "RuntimePreflightError"; this.code = code; }
}

/** X29 (F7): which interpreter the preflight checked, as a log token. Never a home or absolute path. */
export type InterpreterLogToken = `release:${string}` | "data-root" | "legacy-default";

/** X29: `release:<first 12 of the digest>/<path inside runtimes/mlx/<digest>>` (URI-escaped, so no spaces), or
 * undefined when `python` is not <runtimeHome>/<64-hex digest>/<path>. The runtime home itself never appears. */
export function releaseInterpreterToken(runtimeHome: string, python: string): `release:${string}` | undefined {
  const member = /^([a-f0-9]{64})\/([^\u0000-\u001f\u007f]+)$/.exec(path.relative(runtimeHome, python));
  return member ? `release:${member[1].slice(0, 12)}/${encodeURI(member[2])}` : undefined;
}

/** Fixed-vocabulary api.log line. Contains no path, message text, env or stderr; the optional interpreter token
 * (X29) is one of the InterpreterLogToken forms. */
export function preflightLogLine(result: RuntimePreflightResult, at = new Date(), interpreter?: InterpreterLogToken): string {
  const warn = result.warnings.length ? result.warnings.join(",") : "none";
  const head = `${at.toISOString()}${interpreter ? ` interpreter=${interpreter}` : ""}`;
  if (result.ok) return `[startup] runtime_preflight_ok ${head} probed=${result.probed} python=${result.pythonVersion ?? "unprobed"} warnings=${warn}`;
  const all = result.findings.map((item) => item.code).join(",");
  return `[startup] runtime_preflight_failed ${head} class=${result.code} findings=${all} probed=${result.probed} warnings=${warn}`;
}

/** Classify any startup failure into a log-safe token; free text is never logged. */
export function startupFailureClass(error: unknown): string {
  if (error instanceof RuntimePreflightError) return error.code;
  // Recognise by code, not by message text or module identity (e.g. a duplicated
  // module instance under test mocks): name + a code from the shared list.
  if (error instanceof Error && error.name === "RuntimePreflightError") {
    const code = (error as Error & { code?: unknown }).code;
    if (isRuntimePreflightClass(code)) return code;
  }
  if (error instanceof Error && error.message === "MLX Python runtime or worker is not installed") return "MLX_RUNTIME_UNAVAILABLE_AT_SPAWN";
  return "UNCLASSIFIED";
}
