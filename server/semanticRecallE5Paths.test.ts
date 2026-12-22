// 205 S6 R1 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md D1, D2, D3, D8, R-b, K1): Recall in a mapped release.
// A synthetic release (<top>/releases/r1 with ai-runtime.json) carries a copy of server/, shared/ and scripts/. Each case
// runs in its own Node process, because mlxRuntime.ts reads ZEROOS_RELEASE_MLX_PYTHON when it is imported. The model
// folder is in memory (the AssetIO boundary) and the helper is a fake; no model or Python runtime is used.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const top = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-s6-paths-")));
test.after(() => fs.rm(top, { recursive: true, force: true }));
const home = path.join(top, "home");
const release = path.join(top, "releases", "r1");
const data = path.join(top, "data");
const config = path.join(home, "zeroos-qualification", ".zeroos");
const interpreter = path.join(top, "runtimes", "mlx", "a".repeat(64), "bin", "python3.12");
const repository = new URL("../", import.meta.url);

await fs.mkdir(release, { recursive: true });
for (const dir of ["server", "shared", "scripts"]) await fs.cp(new URL(dir, repository), path.join(release, dir), { recursive: true });
await fs.symlink(await fs.realpath(new URL("node_modules", repository)), path.join(release, "node_modules"));
await fs.copyFile(new URL("package.json", repository), path.join(release, "package.json"));
await fs.writeFile(path.join(release, "ai-runtime.json"), "{}");
// The packaged qualification selection (server/qualification.ts) reads this answer from the release's own Python.
await fs.mkdir(config, { recursive: true });
await fs.mkdir(data, { recursive: true });
await fs.writeFile(path.join(config, "config.json"), JSON.stringify({ dataRoot: data, layoutVersion: 1 }));
await fs.writeFile(path.join(release, "qualification-build.json"), "{}");
await fs.mkdir(path.join(release, "runtime", "python", "bin"), { recursive: true });
await fs.writeFile(path.join(release, "runtime", "python", "bin", "zeroos-python"),
  "#!/bin/sh\necho '" + JSON.stringify({ root: data, home, uid: process.getuid!(), configurationDirectory: config }) + "'\n", { mode: 0o755 });
// Interpreters and model folders a fallback would use; none of them may be touched in a mapped release.
for (const file of [interpreter, path.join(data, "runtime/mlx/bin/python"), path.join(home, "ZeroOS/runtime/mlx/bin/python")]) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
}
const modelDir = path.join(release, "models", "recall", "multilingual-e5-small-614241f622f53c4eeff9890bdc4f31cfecc418b3");
const overrideDir = path.join(home, "override-model");
for (const dir of [overrideDir, path.join(data, "models/recall/multilingual-e5-small-614241f622f53c4eeff9890bdc4f31cfecc418b3")]) await fs.mkdir(dir, { recursive: true });

// Shared by every case: a fake helper that answers the pinned ready reply, and the pinned nine files in memory.
await fs.writeFile(path.join(release, "s6-case-helpers.ts"), `
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import path from "node:path";
export const spawned: Array<{ command: string; args: string[]; modelDir?: string }> = [];
export const children: any[] = [];
export function spawner(pin: any) {
  return (command: string, args: string[], options: any) => {
    spawned.push({ command, args, modelDir: options.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR });
    const child: any = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
    child.stdin = new Writable({ write(chunk, _e, done) {
      const request = JSON.parse(String(chunk)); done();
      const reply = request.command === "ready"
        ? { id: request.id, ok: true, ready: true, dimension: 384, maxTokens: pin.maxSeqLength, encoder: pin.encoder, vectors: [], embeddingDurationMs: 0 }
        : { id: request.id, ok: true, dimension: 384, vectors: request.texts.map(() => Array(384).fill(0)), embeddingDurationMs: 0 };
      queueMicrotask(() => child.stdout.write(JSON.stringify(reply) + "\\n"));
    } });
    child.kill = () => { if (child.exitCode === null) { child.exitCode = 0; queueMicrotask(() => child.emit("exit", 0, "SIGTERM")); } return true; };
    children.push(child);
    return child;
  };
}
export const touched: string[] = [];
export function pinnedIO(modelDir: string, files: Record<string, { sha256: string; bytes: number }>) {
  const tree = new Map<string, any>([["", { dir: true }]]);
  for (const [name, file] of Object.entries(files)) {
    if (name.includes("/")) tree.set(name.split("/")[0], { dir: true });
    tree.set(name, { size: file.bytes, digest: file.sha256 });
  }
  const rel = (full: string) => { touched.push(String(full)); return String(full) === modelDir ? "" : path.relative(modelDir, String(full)); };
  const get = (full: string) => { const e = tree.get(rel(full)); if (!e) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); return e; };
  return { tree, io: {
    lstat: async (full: string) => { const e = get(full); return { isSymbolicLink: () => false, isDirectory: () => !!e.dir, isFile: () => !e.dir, size: e.size ?? 0 }; },
    readdir: async (full: string) => { const base = rel(full); return [...tree.keys()].filter(n => n && path.posix.dirname(n) === (base || ".")).map(n => path.posix.basename(n)); },
    hash: async (full: string) => get(full).digest,
  } as any };
}
export const result = (value: unknown) => process.stdout.write("S6RESULT " + JSON.stringify(value) + "\\n");
`);

const PRELUDE = `
import { spawner, spawned, children, pinnedIO, touched, result } from "./s6-case-helpers.ts";
const q = await import("./server/qualification.ts"); q.selectQualification();
const pinModule = await import("./server/semanticExecution.ts");
const pin = pinModule.SEMANTIC_MODEL_METADATA;
`;

async function runCase(name: string, body: string, env: Record<string, string | undefined> = {}, args: string[] = []) {
  const file = path.join(release, "s6-case-" + name + ".ts");
  await fs.writeFile(file, PRELUDE + body);
  const childEnv: Record<string, string> = { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: path.join(top, "tmp") + "/" };
  await fs.mkdir(path.join(top, "tmp"), { recursive: true });
  for (const [key, value] of Object.entries(env)) if (value !== undefined) childEnv[key] = value;
  try {
    const { stdout } = await run(process.execPath, ["--experimental-test-module-mocks", "--import", "tsx", file, ...args],
      { cwd: release, env: childEnv, maxBuffer: 8 << 20 });
    const line = stdout.split("\n").find(entry => entry.startsWith("S6RESULT "));
    assert.ok(line, "case " + name + " printed no result:\n" + stdout);
    return JSON.parse(line.slice("S6RESULT ".length));
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    throw new Error("case " + name + " failed:\n" + (failure.stdout ?? "") + (failure.stderr ?? String(error)));
  }
}

test("mapped release: Recall spawns the launcher-verified interpreter", async () => {
  const out = await runCase("interpreter", `
    const semantic = await import("./server/semanticRecall.ts");
    const mlx = await import("./server/mlxRuntime.ts");
    semantic.setSemanticRecallTestHooksForTests({ spawn: spawner(pin) as any, assetIO: pinnedIO(semantic.semanticModelPath(), pinModule.SEMANTIC_MODEL_FILES).io });
    semantic.openSemanticAdmission();
    const status = await semantic.status("user");
    result({ available: status.available, reason: status.unavailableReason, spawned, token: mlx.mainRuntimeInterpreter(), resolved: mlx.resolveMlxInterpreter() });
    await semantic.shutdownSemanticRuntime();
  `, { ZEROOS_RELEASE_MLX_PYTHON: interpreter });
  assert.equal(out.available, true, out.reason);
  assert.equal(out.spawned.length, 1);
  assert.equal(out.spawned[0].command, "/usr/bin/sandbox-exec", "still inside the product network sandbox");
  assert.equal(out.spawned[0].args[2], interpreter, "the verified release interpreter");
  assert.equal(out.resolved, interpreter, "the same resolver the main runtime uses");
  assert.equal(out.token, "release:aaaaaaaaaaaa/bin/python3.12");
});

test("mapped release without a verified interpreter: Recall is unavailable, no HOME or data-root fallback", async () => {
  const body = `
    const semantic = await import("./server/semanticRecall.ts");
    const { PREFLIGHT_MESSAGES } = await import("./server/runtimePreflight.ts");
    semantic.setSemanticRecallTestHooksForTests({ spawn: spawner(pin) as any, assetIO: pinnedIO(semantic.semanticModelPath(), pinModule.SEMANTIC_MODEL_FILES).io });
    semantic.openSemanticAdmission();
    const status = await semantic.status("user");
    let dependencies: unknown;
    try { dependencies = semantic.semanticRuntimeDependencies(); } catch (error: any) { dependencies = error.code; }
    result({ available: status.available, reason: status.unavailableReason, spawned: spawned.length, dependencies, messages: PREFLIGHT_MESSAGES });
    await semantic.shutdownSemanticRuntime();
  `;
  const missing = await runCase("no-interpreter", body);
  assert.equal(missing.available, false);
  assert.equal(missing.reason, missing.messages.MLX_RELEASE_RUNTIME_MISSING);
  assert.equal(missing.spawned, 0);
  assert.equal(missing.dependencies, "MLX_RELEASE_RUNTIME_MISSING", "no data-root or HOME interpreter is listed");
  const foreign = await runCase("foreign-interpreter", body, { ZEROOS_RELEASE_MLX_PYTHON: path.join(data, "runtime/mlx/bin/python") });
  assert.equal(foreign.available, false);
  assert.equal(foreign.reason, foreign.messages.MLX_INTERPRETER_INCOMPATIBLE);
  assert.equal(foreign.spawned, 0);
});

test("mapped release: the model comes only from the release folder, ZEROOS_RECALL_EMBEDDING_MODEL_DIR is ignored", async () => {
  const out = await runCase("model-folder", `
    const semantic = await import("./server/semanticRecall.ts");
    semantic.setSemanticRecallTestHooksForTests({ spawn: spawner(pin) as any, assetIO: pinnedIO(semantic.semanticModelPath(), pinModule.SEMANTIC_MODEL_FILES).io });
    semantic.openSemanticAdmission();
    const status = await semantic.status("user");
    result({ available: status.available, reason: status.unavailableReason, path: semantic.semanticModelPath(), spawned, touched });
    await semantic.shutdownSemanticRuntime();
  `, { ZEROOS_RELEASE_MLX_PYTHON: interpreter, ZEROOS_RECALL_EMBEDDING_MODEL_DIR: overrideDir });
  assert.equal(out.available, true, out.reason);
  assert.equal(out.path, modelDir);
  assert.equal(out.spawned[0].modelDir, modelDir, "the worker loads only the verified release folder");
  assert.ok(out.touched.length >= 2 * 9, "verified before and after the helper start");
  assert.deepEqual(out.touched.filter((file: string) => file !== modelDir && !file.startsWith(modelDir + path.sep)), []);
});

test("mapped release: no approval file is read and a stale one changes nothing", async () => {
  const approval = path.join(config, "semantic-recall-approval.json");
  const stale = JSON.stringify({ schemaVersion: 1, modelId: "an-older-recall-model", revision: "0".repeat(40), files: {} });
  await fs.writeFile(approval, stale);
  try {
    const out = await runCase("approval", `
      import fsp from "node:fs/promises";
      const opened: string[] = [];
      for (const method of ["readFile", "lstat", "stat", "open", "realpath", "access"] as const) {
        const original = (fsp as any)[method];
        (fsp as any)[method] = (file: unknown, ...rest: unknown[]) => { opened.push(String(file)); return original.call(fsp, file, ...rest); };
      }
      const semantic = await import("./server/semanticRecall.ts");
      semantic.setSemanticRecallTestHooksForTests({ spawn: spawner(pin) as any, assetIO: pinnedIO(semantic.semanticModelPath(), pinModule.SEMANTIC_MODEL_FILES).io });
      semantic.openSemanticAdmission();
      const status = await semantic.status("user");
      result({ available: status.available, reason: status.unavailableReason, approvalPath: pinModule.semanticApprovalPath(), opened });
      await semantic.shutdownSemanticRuntime();
    `, { ZEROOS_RELEASE_MLX_PYTHON: interpreter });
    assert.equal(out.available, true, out.reason);
    assert.equal(out.approvalPath, approval);
    assert.deepEqual(out.opened.filter((file: string) => file.includes("semantic-recall-approval")), []);
    assert.equal(await fs.readFile(approval, "utf8"), stale, "left in place, unchanged");
  } finally { await fs.rm(approval, { force: true }); }
});

test("mapped release: the admission command refuses", async () => {
  const approval = path.join(config, "semantic-recall-approval.json");
  await assert.rejects(run(process.execPath, ["--import", "tsx", path.join(release, "scripts/admit-semantic-recall.ts"), "--approve-installed-recall-model"],
    { cwd: release, env: { PATH: "/usr/bin:/bin", HOME: home, ZEROOS_RELEASE_MLX_PYTHON: interpreter } }),
  (error: { stderr?: string }) => /This release carries its built-in Recall model; no approval is written or used\./.test(error.stderr ?? ""));
  await assert.rejects(fs.lstat(approval), { code: "ENOENT" });
  // Any other argument is refused before anything is imported.
  await assert.rejects(run(process.execPath, ["--import", "tsx", path.join(release, "scripts/admit-semantic-recall.ts"), "--approve"],
    { cwd: release, env: { PATH: "/usr/bin:/bin", HOME: home } }),
  (error: { stderr?: string }) => /pass --approve-installed-recall-model/.test(error.stderr ?? ""));
});

test("Recall and the main runtime use the same exported mapped-release check", async () => {
  const recall = await fs.readFile(new URL("./semanticRecall.ts", import.meta.url), "utf8");
  const mlxSource = await fs.readFile(new URL("./mlxRuntime.ts", import.meta.url), "utf8");
  assert.match(recall, /import \{ mappedReleaseFolder, resolveMlxInterpreter \} from "\.\/mlxRuntime\.js";/);
  assert.doesNotMatch(recall, /ai-runtime\.json/, "Recall never tests the release marker itself");
  assert.equal(mlxSource.match(/"ai-runtime\.json"/g)?.length, 1, "one mapped-release test in mlxRuntime.ts");
  assert.match(mlxSource, /export function mappedReleaseFolder\(\): string \| undefined \{/);
  const resolver = mlxSource.slice(mlxSource.indexOf("function pythonPath()"), mlxSource.indexOf("\n}", mlxSource.indexOf("function pythonPath()")));
  assert.equal(resolver.match(/mappedReleaseFolder\(\)/g)?.length, 2, "both interpreter resolution paths share the mapped-release check");
  // Behaviour: both consumers follow the marker together.
  const out = await runCase("shared-check", `
    import fsp from "node:fs/promises";
    const semantic = await import("./server/semanticRecall.ts");
    const mlx = await import("./server/mlxRuntime.ts");
    const marker = "./ai-runtime.json";
    const mapped = { release: mlx.mappedReleaseFolder(), model: semantic.semanticModelPath() };
    await fsp.rename(marker, marker + ".away");
    const unmapped = { release: mlx.mappedReleaseFolder() ?? null, model: semantic.semanticModelPath() };
    await fsp.rename(marker + ".away", marker);
    result({ mapped, unmapped });
  `, { ZEROOS_RECALL_EMBEDDING_MODEL_DIR: overrideDir });
  assert.equal(out.mapped.release, release + path.sep);
  assert.equal(out.mapped.model, modelDir);
  assert.equal(out.unmapped.release, null);
  assert.equal(out.unmapped.model, overrideDir, "outside a mapped release the development route is unchanged");
});

test("retention re-check uses the nine-file release check and retires the helper when a file changed", async () => {
  const out = await runCase("retention", `
    import { mock } from "node:test";
    const ramActual = await import("./server/ramPolice.ts");
    const roomy = () => ({ sampledAt: new Date().toISOString(), headroomGb: 30, pressureLevel: "normal", swapRisingFast: false,
      policy: { heavyWorkAllowed: true, optionalLoadHeadroomGb: 8, highHeadroomGb: 6 } });
    mock.module(new URL("./server/ramPolice.ts", import.meta.url).href, { namedExports: { ...ramActual, status: roomy } });
    mock.timers.enable({ apis: ["setTimeout"] });
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
    const semantic = await import("./server/semanticRecall.ts");
    const folder = pinnedIO(semantic.semanticModelPath(), pinModule.SEMANTIC_MODEL_FILES);
    let hashes = 0;
    const io = { ...folder.io, hash: async (file: string) => { hashes++; return folder.io.hash(file); } };
    semantic.setSemanticRecallTestHooksForTests({ spawn: spawner(pin) as any, assetIO: io });
    semantic.openSemanticAdmission();
    const status = await semantic.status("user");
    await settle();
    const atStart = hashes;
    const advance = async (ms: number) => { for (let done = 0; done < ms; done += 5000) { mock.timers.tick(5000); await settle(); } };
    await advance(60_000);
    const firstCheck = { hashes: hashes - atStart, exitCode: children[0].exitCode };
    const config = folder.tree.get("config.json");
    folder.tree.set("config.json", { ...config, digest: "c".repeat(64) });
    await advance(60_000);
    result({ available: status.available, reason: status.unavailableReason, atStart, firstCheck, secondExit: children[0].exitCode, spawned: spawned.length });
    mock.timers.reset();
    await semantic.shutdownSemanticRuntime();
  `, { ZEROOS_RELEASE_MLX_PYTHON: interpreter });
  assert.equal(out.available, true, out.reason);
  assert.equal(out.atStart, 18, "nine files hashed before and nine after the helper start");
  assert.deepEqual(out.firstCheck, { hashes: 9, exitCode: null }, "the minute's re-check hashed the nine pinned files and kept the helper");
  assert.equal(out.secondExit, 0, "a changed file retired the helper at the next re-check");
  assert.equal(out.spawned, 1);
});
