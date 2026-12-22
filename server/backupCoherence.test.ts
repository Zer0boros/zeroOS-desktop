import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBackupService, type BackupServiceOptions, type CommandResult } from "./backup.js";
import { captureDataRoot } from "./backupCapture.js";
import { OrdinaryOperations } from "./ordinaryOperations.js";

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

async function turn() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Poll the real condition (ordinary admission refused because backup capture closed
 * the gate) against a wall-clock deadline instead of a fixed number of event-loop
 * turns. The product closes the gate only after async config/realpath/destination
 * checks, which can take longer than any fixed turn count under suite load. */
async function waitForAdmissionClosed(operations: OrdinaryOperations, timeoutMs = 5_000) {
  const startedAt = Date.now();
  for (;;) {
    const probe = operations.acquire();
    if (!probe) return;
    probe.release();
    if (Date.now() - startedAt >= timeoutMs) {
      assert.fail(`Backup capture did not close ordinary admission within ${timeoutMs}ms of an accepted start.`);
    }
    await turn();
  }
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-r08-"));
  const home = path.join(root, "home");
  const data = path.join(root, "data");
  const repo = path.join(root, "repo");
  const temporary = path.join(root, "tmp");
  await Promise.all([
    fs.mkdir(path.join(home, "Desktop"), { recursive: true }),
    fs.mkdir(path.join(repo, "scripts"), { recursive: true }),
    fs.mkdir(path.join(data, "assets", "generated"), { recursive: true }),
    fs.mkdir(path.join(data, "conversations"), { recursive: true }),
    fs.mkdir(path.join(data, "projects"), { recursive: true }),
    fs.mkdir(path.join(data, "memory"), { recursive: true }),
    fs.mkdir(temporary, { recursive: true }),
  ]);
  for (const name of ["backup-zeroos-data.sh", "verify-zeroos-data-backup.sh", "restore-zeroos-data.sh"]) {
    await fs.writeFile(path.join(repo, "scripts", name), "synthetic\n");
  }
  return { root, home, data, repo, temporary };
}

function assetStore(id: string) {
  return { schemaVersion: 1, assets: [{ id, filename: `${id}.png`, sha256: id.repeat(64).slice(0, 64) }], pendingDeletes: [] };
}

function conversationStore(assetId: string) {
  return { schemaVersion: 1, revision: 1, access: "admin", currentId: "chat", savedAt: 1,
    conversations: [{ id: "chat", title: "Chat", createdAt: 1, updatedAt: 1,
      messages: [{ id: "m1", role: "assistant", content: "image", createdAt: 1, assetId }] }] };
}

function projectStore(id: string) {
  return { schemaVersion: 1, projects: [{ id, name: id, path: `/synthetic/${id}`, realPath: `/synthetic/${id}`,
    allowedRoots: ["src"], registeredAt: 1, baseBranch: "main" }], savedAt: 1 };
}

function memoryStore(projectId: string) {
  return { schemaVersion: 1, memories: [{ id: `memory-${projectId}`, title: projectId, body: projectId,
    class: "A", kind: "project_decision", scope: "project", status: "active", tags: [],
    createdAt: 1, updatedAt: 1, projectId, provenance: { sourceType: "manual", createdBy: "user" } }], savedAt: 1 };
}

async function writeGeneration(root: string, id: string) {
  await fs.writeFile(path.join(root, "assets", "index.json"), `${JSON.stringify(assetStore(id))}\n`);
  await fs.writeFile(path.join(root, "assets", "generated", `${id}.png`), id);
  await fs.writeFile(path.join(root, "conversations", "admin.json"), `${JSON.stringify(conversationStore(id))}\n`);
  await fs.writeFile(path.join(root, "projects", "index.json"), `${JSON.stringify(projectStore(id))}\n`);
  await fs.writeFile(path.join(root, "memory", "memories.json"), `${JSON.stringify(memoryStore(id))}\n`);
}

function serviceOptions(paths: Awaited<ReturnType<typeof fixture>>, overrides: Partial<BackupServiceOptions> = {}): BackupServiceOptions {
  return {
    homeDir: paths.home,
    repoRoot: paths.repo,
    stateFile: path.join(paths.root, "backup-status.json"),
    resolveConfig: async () => ({ dataRoot: paths.data, layoutVersion: 1 }),
    flushPersistentWrites: async () => undefined,
    audit: { append: async () => undefined },
    ...overrides,
  };
}

const ok = (stdout: string): CommandResult => ({ exitCode: 0, stdout, stderr: "" });

test("baseline live copy can mix valid Conversation and Asset generations", async () => {
  const paths = await fixture();
  try {
    await writeGeneration(paths.data, "a");
    let changed = false;
    const capture = await captureDataRoot(paths.data, {
      temporaryRoot: paths.temporary,
      beforeEntry: async (relative) => {
        if (relative === "conversations" && !changed) {
          changed = true;
          await writeGeneration(paths.data, "b");
        }
      },
    });
    try {
      const assets = JSON.parse(await fs.readFile(path.join(capture.dataRoot, "assets", "index.json"), "utf8"));
      const conversations = JSON.parse(await fs.readFile(path.join(capture.dataRoot, "conversations", "admin.json"), "utf8"));
      assert.equal(assets.assets[0].id, "a");
      assert.equal(conversations.conversations[0].messages[0].assetId, "b");
      assert.equal(await fs.readFile(path.join(capture.dataRoot, "assets", "generated", "a.png"), "utf8"), "a");
    } finally { await capture.cleanup(); }
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("coherent capture drains other owners, blocks new mutations, and releases before packaging", async () => {
  const paths = await fixture();
  const operations = new OrdinaryOperations();
  operations.open("running");
  const admittedMutation = operations.acquire();
  assert.ok(admittedMutation);
  await admittedMutation.prepare();
  const captureEntered = barrier();
  const packaging = barrier();
  const packagingEntered = barrier();
  let rootLeases = 0;
  let capturedRoot = "";
  let service: ReturnType<typeof createBackupService> | undefined;
  try {
    await writeGeneration(paths.data, "a");
    const receipt = path.join(paths.home, "Desktop", "zeroOS-data-backup-20260913-120000");
    await fs.mkdir(receipt);
    service = createBackupService(serviceOptions(paths, {
      operationCoordinator: operations,
      acquireRootLease: () => {
        rootLeases += 1;
        let released = false;
        return () => { if (!released) { released = true; rootLeases -= 1; } };
      },
      capture: async (source) => {
        captureEntered.release();
        const result = await captureDataRoot(source, { temporaryRoot: paths.temporary });
        capturedRoot = result.dataRoot;
        return result;
      },
      runner: async (_command, args, options) => {
        if (args[0].endsWith("backup-zeroos-data.sh")) {
          packagingEntered.release();
          assert.equal(options.env.ZEROOS_BACKUP_ORIGINAL_ROOT, await fs.realpath(paths.data));
          assert.equal(options.env.ZEROOS_DATA_ROOT, capturedRoot);
          assert.equal(options.env.ZEROOS_BACKUP_STAGING_ROOT, path.dirname(capturedRoot));
          const assets = JSON.parse(await fs.readFile(path.join(capturedRoot, "assets", "index.json"), "utf8"));
          const conversations = JSON.parse(await fs.readFile(path.join(capturedRoot, "conversations", "admin.json"), "utf8"));
          const projects = JSON.parse(await fs.readFile(path.join(capturedRoot, "projects", "index.json"), "utf8"));
          const memories = JSON.parse(await fs.readFile(path.join(capturedRoot, "memory", "memories.json"), "utf8"));
          assert.equal(assets.assets[0].id, "b");
          assert.equal(conversations.conversations[0].messages[0].assetId, "b");
          assert.equal(projects.projects[0].id, "b");
          assert.equal(memories.memories[0].projectId, "b");
          await packaging.promise;
          return ok(`Path: ${receipt}\n`);
        }
        return ok("Backup valid.\n");
      },
    }));

    assert.equal((await service.start()).accepted, true);
    await waitForAdmissionClosed(operations);
    assert.equal(operations.acquire(), null);
    let entered = false;
    void captureEntered.promise.then(() => { entered = true; });
    await turn();
    assert.equal(entered, false);

    await writeGeneration(paths.data, "b");
    admittedMutation.release();
    await packagingEntered.promise;
    const afterCapture = operations.acquire();
    assert.ok(afterCapture);
    afterCapture.release();
    assert.equal(rootLeases, 1);
    packaging.release();
    await service.waitForCurrentRun();
    assert.equal(service.peek().state, "succeeded", service.peek().error ?? undefined);
    assert.equal(rootLeases, 0);
    await assert.rejects(fs.lstat(path.dirname(capturedRoot)), { code: "ENOENT" });
  } finally {
    admittedMutation.release();
    packaging.release();
    await service?.waitForCurrentRun().catch(() => {});
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("a lifecycle close supersedes capture release and prevents premature admission", async () => {
  const operations = new OrdinaryOperations();
  operations.open("running");
  const owner = operations.acquire();
  assert.ok(owner);
  const gate = operations.beginCapture(owner);
  assert.ok(gate);
  operations.close();
  gate.release();
  assert.equal(operations.acquire(), null);
  owner.release();
  await operations.drain(10);
  operations.open("off");
  const reopened = operations.acquire();
  assert.ok(reopened);
  reopened.release();
});

test("shutdown ownership remains held through pre-drain, staged copy, and packaging", async () => {
  for (const phase of ["pre-drain", "copy", "packaging"] as const) {
    const paths = await fixture();
    const operations = new OrdinaryOperations();
    operations.open("running");
    const phaseEntered = barrier();
    const phaseRelease = barrier();
    const other = phase === "pre-drain" ? operations.acquire() : null;
    let service: ReturnType<typeof createBackupService> | undefined;
    try {
      await writeGeneration(paths.data, "a");
      const receipt = path.join(paths.home, "Desktop", `zeroOS-data-backup-20260913-12000${phase === "pre-drain" ? 3 : phase === "copy" ? 4 : 5}`);
      await fs.mkdir(receipt);
      service = createBackupService(serviceOptions(paths, {
        operationCoordinator: operations,
        capture: async (sourceRoot) => {
          if (phase === "copy") { phaseEntered.release(); await phaseRelease.promise; }
          return { stagingRoot: paths.temporary, dataRoot: sourceRoot, sourceRoot,
            capturedAt: "2026-09-13T12:00:00.000Z", cleanup: async () => undefined };
        },
        runner: async (_command, args) => {
          if (args[0].endsWith("backup-zeroos-data.sh")) {
            if (phase === "packaging") { phaseEntered.release(); await phaseRelease.promise; }
            return ok(`Path: ${receipt}\n`);
          }
          return ok("Backup valid.\n");
        },
      }));
      assert.equal((await service.start()).accepted, true);
      if (phase === "pre-drain") {
        await waitForAdmissionClosed(operations);
        phaseEntered.release();
      }
      await phaseEntered.promise;
      await assert.rejects(operations.drain(0), /shutdown deadline/);
      assert.equal(operations.hasWork(), true);
      other?.release();
      phaseRelease.release();
      await service.waitForCurrentRun();
      await turn();
      await operations.drain(10);
      assert.equal(operations.hasWork(), false);
    } finally {
      other?.release();
      phaseRelease.release();
      await service?.waitForCurrentRun().catch(() => {});
      await fs.rm(paths.root, { recursive: true, force: true });
    }
  }
});

test("staged-copy failure leaves live data untouched, publishes no receipt, and reopens safe admission", async () => {
  const paths = await fixture();
  const operations = new OrdinaryOperations();
  operations.open("running");
  let runnerCalls = 0;
  try {
    await writeGeneration(paths.data, "a");
    const before = await fs.readFile(path.join(paths.data, "conversations", "admin.json"));
    const service = createBackupService(serviceOptions(paths, {
      operationCoordinator: operations,
      capture: async () => { throw new Error("synthetic staged-copy failure"); },
      runner: async () => { runnerCalls += 1; return ok(""); },
    }));
    assert.equal((await service.start()).accepted, true);
    await service.waitForCurrentRun();
    assert.equal(service.peek().state, "failed");
    assert.match(service.peek().error ?? "", /staged-copy failure/);
    assert.equal(runnerCalls, 0);
    assert.deepEqual(await fs.readFile(path.join(paths.data, "conversations", "admin.json")), before);
    const admitted = operations.acquire();
    assert.ok(admitted);
    admitted.release();
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("drain and flush failures stop before capture and safely release the temporary gate", async () => {
  for (const point of ["drain", "flush"] as const) {
    const paths = await fixture();
    const operations = new OrdinaryOperations();
    operations.open("running");
    const held = point === "drain" ? operations.acquire() : null;
    let captures = 0;
    try {
      await writeGeneration(paths.data, "a");
      const service = createBackupService(serviceOptions(paths, {
        operationCoordinator: operations,
        captureDrainTimeoutMs: 0,
        flushPersistentWrites: async () => { if (point === "flush") throw new Error("synthetic flush failure"); },
        capture: async (sourceRoot) => {
          captures += 1;
          return { stagingRoot: paths.temporary, dataRoot: sourceRoot, sourceRoot,
            capturedAt: "2026-09-13T12:00:00.000Z", cleanup: async () => undefined };
        },
      }));
      assert.equal((await service.start()).accepted, true);
      await service.waitForCurrentRun();
      assert.equal(service.peek().state, "failed");
      assert.match(service.peek().error ?? "", point === "drain" ? /capture deadline/ : /flush failure/);
      assert.equal(captures, 0);
      const admitted = operations.acquire();
      assert.ok(admitted);
      admitted.release();
    } finally {
      held?.release();
      await fs.rm(paths.root, { recursive: true, force: true });
    }
  }
});

test("partial-staging cleanup failure remains visible and never removes an unrelated path", async () => {
  const paths = await fixture();
  const unrelated = path.join(paths.temporary, "unrelated");
  await fs.mkdir(unrelated);
  try {
    await writeGeneration(paths.data, "a");
    await assert.rejects(
      captureDataRoot(paths.data, {
        temporaryRoot: paths.temporary,
        beforeEntry: async (relative) => { if (relative === "conversations") throw new Error("copy interrupted"); },
        remove: async () => { throw new Error("cleanup denied"); },
      }),
      /copy interrupted.*cleanup also failed/i,
    );
    assert.equal((await fs.lstat(unrelated)).isDirectory(), true);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("runtime capture is opt-in and keeps only the data root's model folder excluded", async () => {
  const paths = await fixture();
  const operations = new OrdinaryOperations();
  operations.open("running");
  const receipts = [
    path.join(paths.home, "Desktop", "zeroOS-data-backup-20260913-120010"),
    path.join(paths.home, "Desktop", "zeroOS-data-backup-20260913-120011"),
  ];
  let backupRuns = 0;
  try {
    await Promise.all(receipts.map((receipt) => fs.mkdir(receipt)));
    await fs.mkdir(path.join(paths.data, "runtime", "models"), { recursive: true });
    await fs.mkdir(path.join(paths.data, "models"), { recursive: true });
    await fs.writeFile(path.join(paths.data, "runtime", "session.json"), "runtime state\n");
    await fs.writeFile(path.join(paths.data, "runtime", "worker.bin"), "runtime binary\n");
    await fs.writeFile(path.join(paths.data, "runtime", "models", "nested.txt"), "runtime data\n");
    await fs.writeFile(path.join(paths.data, "models", "weights.safetensors"), "model cache\n");
    const service = createBackupService(serviceOptions(paths, {
      operationCoordinator: operations,
      capture: (source, options) => captureDataRoot(source, { ...options, temporaryRoot: paths.temporary }),
      runner: async (_command, args, options) => {
        if (args[0].endsWith("backup-zeroos-data.sh")) {
          const explicit = args.includes("--include-runtime");
          assert.equal(explicit, backupRuns === 1);
          const stagedRoot = options.env.ZEROOS_DATA_ROOT;
          assert.ok(stagedRoot);
          if (explicit) {
            assert.equal(await fs.readFile(path.join(stagedRoot, "runtime", "session.json"), "utf8"), "runtime state\n");
            assert.equal(await fs.readFile(path.join(stagedRoot, "runtime", "worker.bin"), "utf8"), "runtime binary\n");
            assert.equal(await fs.readFile(path.join(stagedRoot, "runtime", "models", "nested.txt"), "utf8"), "runtime data\n");
          } else {
            await assert.rejects(fs.access(path.join(stagedRoot, "runtime")), { code: "ENOENT" });
          }
          await assert.rejects(fs.access(path.join(stagedRoot, "models")), { code: "ENOENT" });
          return ok(`Path: ${receipts[backupRuns++]!}\n`);
        }
        return ok("Backup valid.\n");
      },
    }));

    assert.equal((await service.start()).accepted, true);
    await service.waitForCurrentRun();
    assert.equal(service.peek().state, "succeeded");
    assert.equal((await service.start({ includeRuntime: true })).accepted, true);
    await service.waitForCurrentRun();
    assert.equal(service.peek().state, "succeeded");
    assert.equal(backupRuns, 2);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("capture rejects canonical staging containment before creating a stage", async () => {
  const paths = await fixture();
  const contained = path.join(paths.data, "staging");
  const alias = path.join(paths.root, "staging-alias");
  try {
    await fs.mkdir(contained);
    await fs.symlink(contained, alias);
    for (const temporaryRoot of [paths.data, contained, alias]) {
      await assert.rejects(
        captureDataRoot(paths.data, { temporaryRoot }),
        /staging parent must be outside/i,
      );
      const entries = await fs.readdir(contained);
      assert.equal(entries.some((name) => name.startsWith("zeroos-backup-capture-")), false);
    }

    const external = await captureDataRoot(paths.data, { temporaryRoot: paths.temporary });
    assert.equal(path.relative(await fs.realpath(paths.temporary), external.stagingRoot).startsWith(".."), false);
    await external.cleanup();
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("packaging or verification failure stays failed after a coherent capture", async () => {
  for (const failure of ["packaging", "verification"] as const) {
    const paths = await fixture();
    const operations = new OrdinaryOperations();
    operations.open("running");
    try {
      await writeGeneration(paths.data, "a");
      const receipt = path.join(paths.home, "Desktop", "zeroOS-data-backup-20260913-120001");
      await fs.mkdir(receipt);
      const service = createBackupService(serviceOptions(paths, {
        operationCoordinator: operations,
        capture: (source) => captureDataRoot(source, { temporaryRoot: paths.temporary }),
        runner: async (_command, args) => failure === "packaging" || args[0].endsWith("verify-zeroos-data-backup.sh")
          ? { exitCode: 1, stdout: "", stderr: `synthetic ${failure} failure` }
          : ok(`Path: ${receipt}\n`),
      }));
      assert.equal((await service.start()).accepted, true);
      await service.waitForCurrentRun();
      assert.equal(service.peek().state, "failed");
      assert.match(service.peek().error ?? "", new RegExp(failure));
    } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
  }
});

test("identity-owned cleanup failure turns an otherwise verified backup red", async () => {
  const paths = await fixture();
  const operations = new OrdinaryOperations();
  operations.open("running");
  try {
    await writeGeneration(paths.data, "a");
    const receipt = path.join(paths.home, "Desktop", "zeroOS-data-backup-20260913-120002");
    await fs.mkdir(receipt);
    const service = createBackupService(serviceOptions(paths, {
      operationCoordinator: operations,
      capture: async (sourceRoot) => ({
        stagingRoot: paths.temporary,
        dataRoot: paths.data,
        sourceRoot,
        capturedAt: "2026-09-13T12:00:00.000Z",
        cleanup: async () => { throw new Error("synthetic owned cleanup failure"); },
      }),
      runner: async (_command, args) => args[0].endsWith("backup-zeroos-data.sh")
        ? ok(`Path: ${receipt}\n`) : ok("Backup valid.\n"),
    }));
    assert.equal((await service.start()).accepted, true);
    await service.waitForCurrentRun();
    assert.equal(service.peek().state, "failed");
    assert.match(service.peek().error ?? "", /staging cleanup failed.*owned cleanup failure/i);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});
