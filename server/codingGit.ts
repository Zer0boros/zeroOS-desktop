import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { verifiedCodingGit } from "./codingDeveloperTools.js";

const exec = promisify(execFile);
// This is a boundary for the fixed Coding commands, not a general Git sandbox.
// In particular, callers must never introduce checkout/conversion operations.
function processEnvironment(preserveDeveloperDirectory: boolean) {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith("GIT_") && !["NODE_OPTIONS", "NODE_PATH"].includes(key) &&
    (preserveDeveloperDirectory || key !== "DEVELOPER_DIR")));
}
export function codingProcessEnvironment() {
  return processEnvironment(false);
}
function invocation(root: string, args: string[], discovery = false, legacyCapture = false) {
  return {
    args: ["--no-replace-objects", "--no-pager", "-c", "core.hooksPath=/dev/null",
      "-c", "core.fsmonitor=false", "-c", "core.pager=", "-c", "diff.external=",
      "-c", "protocol.allow=never", "-c", "submodule.recurse=false",
      "-c", "maintenance.auto=false", "-c", "gc.auto=0",
      "-c", "core.sparseCheckout=false", "-c", "core.splitIndex=false",
      ...(discovery ? [] : ["--work-tree", root]), "-C", root, ...args],
    env: { ...processEnvironment(legacyCapture), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "", GIT_PAGER: "cat" },
  };
}
/** Let Git discover the worktree containing a canonical selected directory. */
export async function codingGitTopLevel(selectedDirectory: string, signal?: AbortSignal) {
  const command = invocation(selectedDirectory, ["rev-parse", "--show-toplevel"], true);
  const pending = exec(await verifiedCodingGit(signal), command.args, { env: command.env, timeout: 45_000, maxBuffer: 4096, encoding: "buffer", signal });
  // Abort rejects execFile before the child necessarily exits. Keep ownership
  // until this exact invocation closes; Supervisor's existing drain bounds wait.
  const closed = new Promise<void>(resolve => pending.child.once('close', () => resolve()));
  try { return await pending; } finally { await closed; }
}
const legacyManagedBackup = new AsyncLocalStorage<{active: boolean}>();

/** The existing managed Backup owner keeps its read-only Git behavior in 204. */
export function withLegacyManagedBackupGit<T>(observe: () => Promise<T>): Promise<T> {
  const custody = {active: true};
  return legacyManagedBackup.run(custody, async () => {
    try { return await observe(); } finally { custody.active = false; }
  });
}

export async function runCodingGit(root: string, args: string[], timeout = 45_000, maxBuffer = 8 * 1024 * 1024 + 1, signal?: AbortSignal) {
  return executeCodingGit(root, args, timeout, maxBuffer, signal, undefined, legacyManagedBackup.getStore()?.active === true);
}
/** Private index supplied only by the trusted saved-version helper. */
export async function codingGitWithIndex(root: string, args: string[], index: string) {
  return executeCodingGit(root, args, 45_000, 8 * 1024 * 1024 + 1, undefined, index);
}
/** Legacy command for managed capture and the standalone developer CLI. */
export function codingGit(root: string, args: string[], timeout = 45_000, maxBuffer = 8 * 1024 * 1024 + 1, signal?: AbortSignal) {
  return executeCodingGit(root, args, timeout, maxBuffer, signal, undefined, true);
}

async function executeCodingGit(root: string, args: string[], timeout: number, maxBuffer: number, signal?: AbortSignal, index?: string, legacyCapture = false) {
  if (args[0] === "apply" && !args.includes("--cached")) throw new Error("Coding Git apply must be index-only.");
  const command = invocation(root, args, false, legacyCapture);
  if (index) Object.assign(command.env, { GIT_INDEX_FILE: index });
  const executable = legacyCapture ? "/usr/bin/git" : await verifiedCodingGit(signal);
  const pending = exec(executable, command.args, { env: command.env, timeout, maxBuffer, encoding: "buffer", signal });
  const closed = new Promise<void>(resolve => pending.child.once("close", () => resolve()));
  try { return await pending; } finally { await closed; }
}

/** The verified Portable managed-capture producer owns the exclusive stdout file. */
export async function createPortableGitBundle(root: string, descriptor: number) {
  const command = invocation(root, ["bundle", "create", "-", "--all"], false, true);
  const child = spawn("/usr/bin/git", command.args, {
    env: command.env, stdio: ["ignore", descriptor, "pipe"], timeout: 45_000,
  });
  let stderrBytes = 0;
  let failed = false;
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrBytes += chunk.length;
    if (stderrBytes > 8 * 1024 * 1024 + 1) { failed = true; child.kill(); }
  });
  child.once("error", () => { failed = true; });
  await new Promise<void>((resolve, reject) => child.once("close", code => {
    if (code !== 0 || failed) reject(new Error("Portable managed Git bundle failed."));
    else resolve();
  }));
}
