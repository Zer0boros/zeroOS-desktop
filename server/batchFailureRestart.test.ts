// batch-failure-2 (CR batch-failure-1 LOW 1): a batched engine failure that stops the worker's batch scheduler ends the
// worker process AFTER the members' failed replies are on the pipe; Node's real WorkerChannel sees the exit and the next
// batched phone reply starts a fresh worker that serves it. End to end on the box: the REAL Python worker process
// (mlxRuntimeWorker main loop, WorkerProtocol, BatchScheduler) via batchRestartWorkerFixture.py, which only swaps
// mlx_lm for a fake engine (no MLX, no model, no network). ZEROOS_PARALLEL_REPLIES is not read here (concurrency is
// injected); its default stays OFF.
import { workerSnapshot } from "./fixtures/workerSnapshot.js";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAIRuntime } from "./mlxRuntime.js";

const FIXTURE = fileURLToPath(new URL("./batchRestartWorkerFixture.py", import.meta.url));
const COPY = "Chat isn't working. Contact your Admin.";
const python = spawnSync("python3", ["--version"]).status === 0;

test("a stopped batch ends the worker after its failed replies; the next batched reply gets a fresh worker and succeeds", { skip: !python && "python3 unavailable", timeout: 60_000 }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "bf2-restart-")), marker = path.join(dir, "abort-once");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const children: ChildProcessWithoutNullStreams[] = [], exits: Promise<number | null>[] = [];
  const runtime = createAIRuntime({
    approvedModel: workerSnapshot(dir),
    canAcceptOptionalWork: () => true, exists: () => true, personalConcurrency: () => 4,
    sampleOptionalPolicy: async () => ({ heavyWorkAllowed: true, reason: "synthetic allow" }),
    spawn: ((_python: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      const child = spawn("python3", ["-B", FIXTURE, "--private-model-channel"], { ...options, env: { ...options.env, ZEROOS_TEST_BATCH_ABORT_MARKER: marker } });
      children.push(child); exits.push(new Promise(resolve => child.once("exit", code => resolve(code))));
      return child;
    }) as unknown as typeof spawn });
  try {
    const model = runtime.getAIRuntimeStatus().model;
    const ask = (content: string) => runtime.chatPersonalAIRuntime([{ role: "user", content }], model, new AbortController().signal, () => {});
    const settle = (p: Promise<unknown>) => p.then(r => ({ ok: true as const, r }), (e: unknown) => ({ ok: false as const, e: e as Error & { code?: string } }));
    const [a, b] = await Promise.all([settle(ask("S one")), settle(ask("S two"))]);
    for (const got of [a, b]) {
      assert.equal(got.ok, false);
      if (got.ok) continue;
      // The member's own failed reply reached Node before the exit: the fixed copy, not a runtime restart.
      assert.equal(got.e.message, COPY);
      assert.notEqual(got.e.code, "PERSONAL_RUNTIME_RESTARTED");
    }
    assert.ok(existsSync(marker), "the first worker armed the one-time failure");
    const exited = await Promise.race([exits[0], new Promise<string>(resolve => setTimeout(() => resolve("still running after 10 s"), 10_000).unref())]);
    assert.equal(exited, 70, "the first worker exited on its own (BATCH_STOPPED_EXIT_CODE)");
    assert.equal(children.length, 1);
    const next = await ask("A again");
    assert.equal(children.length, 2, "the next batched reply started a fresh worker");
    assert.equal(next.text, "bcd");
    assert.equal(next.completionReason, "eos");
  } finally {
    await runtime.stopAIRuntime(0);
  }
});
