import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { createBackupService, type BackupServiceOptions } from "./backup.js";
import { createLifecycleAudit } from "./lifecycleAudit.js";
import { OrdinaryOperations, ordinaryOperations } from "./ordinaryOperations.js";
import { createBackupRoute } from "./routes/backup.js";
import { backupOperationMessage, type BackupOperationEvent } from "../shared/contracts/lifecycleAudit.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "s29-backup-event-"));
  const homeDir = path.join(root, "home");
  const repoRoot = path.join(root, "repo");
  const dataRoot = path.join(root, "data");
  const name = "zeroOS-data-backup-20260920-120000";
  const artifactPath = path.join(homeDir, "Desktop", name);
  const stateFile = path.join(root, "state", "backup-status.json");
  for (const dir of [artifactPath, dataRoot, path.join(repoRoot, "scripts")]) await fs.mkdir(dir, { recursive: true });
  for (const script of ["backup-zeroos-data.sh", "verify-zeroos-data-backup.sh", "restore-zeroos-data.sh"])
    await fs.writeFile(path.join(repoRoot, "scripts", script), "inert fixture; never executed\n");
  const operations = new OrdinaryOperations();
  operations.open("running");
  const audit = createLifecycleAudit(async () => path.join(root, "audit"));
  const control = {
    mode: "success", fingerprint: "a".repeat(64), inspectCount: 0, flushes: 0,
    cleanup: async () => {}, beforeVerify: async () => {}, beforePackage: async () => {},
  };
  const options: BackupServiceOptions = {
    homeDir, repoRoot, stateFile, operationCoordinator: operations,
    acquireRootLease: () => () => {}, resolveConfig: async () => ({ dataRoot, layoutVersion: 1 }),
    flushPersistentWrites: async () => { control.flushes++; await audit.flush(); },
    capture: async () => {
      if (control.mode === "capture") throw new Error("sensitive capture path");
      return { stagingRoot: root, dataRoot, sourceRoot: dataRoot, capturedAt: "2026-09-20T12:00:00.000Z", cleanup: () => control.cleanup() };
    },
    inspectArtifact: async () => {
      control.inspectCount++;
      if (control.mode === "identity") throw new Error("sensitive identity error");
      return { fingerprint: control.fingerprint, capturedAt: "2026-09-20T12:00:00.000Z" };
    },
    runner: async (_cmd, args) => {
      if (args[0].endsWith("backup-zeroos-data.sh")) {
        await control.beforePackage();
        return { exitCode: control.mode === "package" ? 1 : 0,
          stdout: `Path: ${control.mode === "unsafe" ? "/not/an/approved/artifact" : artifactPath}\n`, stderr: "sensitive command output" };
      }
      await control.beforeVerify();
      if (control.mode === "stale" || control.mode === "failed-stale") control.fingerprint = "b".repeat(64);
      return { exitCode: control.mode === "verify" || control.mode === "failed-stale" ? 1 : 0, stdout: "", stderr: "sensitive verifier output" };
    },
    now: () => new Date("2026-09-20T12:00:05.000Z"),
    audit,
  };
  const service = createBackupService(options);
  async function start(lifecycle: "ready" | "off" = "ready", body: unknown = { eventId: "browser", correlationId: "browser" }) {
    let code = 0;
    const route = createBackupRoute({ service, lifecycle: () => lifecycle });
    await route({ req: { method: "POST" }, res: {}, url: new URL("http://synthetic.invalid/backup/start"),
      readJson: async () => body, sendJson: (_res: unknown, status: number) => { code = status; } } as never);
    return code;
  }
  return { root, stateFile, name, options, service, audit, operations, control, start };
}

async function terminal(f: Awaited<ReturnType<typeof fixture>>) {
  assert.equal(await f.start(), 202);
  await f.service.waitForCurrentRun();
  const events = await f.audit.list();
  assert.equal(events.length, 1, "accepted operation must persist one terminal event");
  const event = events[0] as unknown as Record<string, unknown>;
  assert.deepEqual(Object.keys(event).sort(), ["kind", "schemaVersion", "eventId", "correlationId", "at", "source", "operation", "outcome", "durationMs", "artifact", "verification"].sort());
  assert.equal(event.kind, "backup_operation");
  assert.equal(event.source, "LOCAL_BACKUP_SERVICE");
  assert.equal(event.operation, "backup");
  assert.equal(event.at, "2026-09-20T12:00:05.000Z");
  assert.equal(f.service.peek().finishedAt, event.at);
  assert.match(String(event.eventId), /^[a-f0-9]{64}$/);
  assert.match(String(event.correlationId), /^[a-f0-9]{64}$/);
  assert.ok(Number(event.durationMs) >= 0 && Number(event.durationMs) <= 86_400_000);
  assert.doesNotMatch(JSON.stringify(event), /sensitive|browser|Desktop|backup-2026/);
  return event;
}

for (const [mode, outcome, artifact, verification] of [
  ["success", "succeeded", "confirmed", "passed"],
  ["capture", "failed", "unconfirmed", "not_run"],
  ["package", "failed", "unconfirmed", "not_run"],
  ["unsafe", "failed", "unconfirmed", "not_run"],
  ["identity", "failed", "unconfirmed", "not_run"],
  ["verify", "failed", "confirmed", "failed"],
  ["stale", "failed", "confirmed", "stale"],
  ["failed-stale", "failed", "confirmed", "stale"],
] as const) test(`terminal Backup records operation facts: ${mode}`, async () => {
  const f = await fixture(); f.control.mode = mode;
  const event = await terminal(f);
  assert.deepEqual([event.outcome, event.artifact, event.verification], [outcome, artifact, verification]);
  assert.equal(f.service.peek().state, outcome);
  assert.equal(f.operations.hasWork(), false);
  assert.equal(f.control.flushes, 1);
});

test("cleanup failure retains passed verification as an operation fact", async () => {
  const f = await fixture();
  f.control.cleanup = async () => { throw new Error("private cleanup path"); };
  const event = await terminal(f);
  assert.deepEqual([event.outcome, event.verification], ["failed", "passed"]);
  assert.equal(f.service.peek().verification, "passed");
});

test("deferred catalogue observation during cleanup cannot replace operation verification", async () => {
  const f = await fixture();
  f.control.cleanup = async () => {
    f.control.fingerprint = "c".repeat(64);
    assert.equal((await f.service.status()).verification, "not-run");
  };
  const event = await terminal(f);
  assert.deepEqual([event.outcome, event.verification], ["succeeded", "passed"]);
  assert.equal(f.service.peek().verification, "passed", "deferred catalogue reads preserve the recorded operation fact");
  assert.equal((await f.service.status()).verification, "not-run", "a post-operation catalogue check detects the changed artifact");
});

test("busy/refused requests issue nothing; identical sequential admissions are distinct", async () => {
  const f = await fixture(); const hold = deferred(); const entered = deferred();
  f.control.beforePackage = async () => { entered.resolve(); await hold.promise; };
  assert.equal(await f.start("off"), 409);
  assert.equal(await f.start(), 202); await entered.promise;
  assert.equal(await f.start(), 409);
  assert.deepEqual(await f.audit.list(), []);
  hold.resolve(); await f.service.waitForCurrentRun();
  assert.equal(await f.start(), 202); await f.service.waitForCurrentRun();
  const events = await f.audit.list() as unknown as Record<string, unknown>[];
  assert.equal(events.length, 2);
  assert.notEqual(events[0].eventId, events[1].eventId);
  assert.notEqual(events[0].correlationId, events[1].correlationId);
  await f.service.status(); await f.service.status();
  await createBackupService(f.options).status();
  assert.deepEqual(await createLifecycleAudit(async () => path.join(f.root, "audit")).list(), events);
});

test("deferred catalogue during final persistence cannot change the queued observation", async () => {
  const f = await fixture(); const original = fs.rename; let writes = 0;
  const spy = mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
    if (String(args[1]) === f.stateFile && ++writes === 3) {
      f.control.fingerprint = "e".repeat(64);
      assert.equal((await f.service.status()).verification, "not-run");
    }
    return original(...args);
  });
  try {
    const event = await terminal(f);
    assert.deepEqual([event.outcome, event.verification], ["succeeded", "passed"]);
    assert.equal(f.service.peek().verification, "passed", "deferred catalogue reads preserve the recorded operation fact");
    assert.equal((await f.service.status()).verification, "not-run", "the post-operation check detects the changed artifact");
  } finally { spy.mock.restore(); }
});

test("unavailable/invalid admissions, standalone verification and interrupted hydration never backfill events", async () => {
  const f = await fixture();
  assert.equal(await f.start("ready", { includeRuntime: "invalid" }), 400);
  const unavailable = createBackupService({ ...f.options, backupScript: path.join(f.root, "absent-script") });
  assert.equal((await unavailable.start()).accepted, false);
  assert.deepEqual(await f.audit.list(), []);
  // Existing verification is explicitly exercised with an injected runner, never a script.
  const result = await f.service.verify(f.name);
  assert.equal(result.accepted, true);
  assert.equal(result.candidate?.verification, "passed");
  assert.deepEqual(await f.audit.list(), []);
  const stored = JSON.parse(await fs.readFile(f.stateFile, "utf8"));
  await fs.writeFile(f.stateFile, JSON.stringify({ ...stored, state: "running" }));
  const restarted = createBackupService(f.options);
  assert.equal((await restarted.status()).state, "failed");
  assert.match(restarted.peek().error ?? "", /interrupted/);
  assert.deepEqual(await f.audit.list(), []);
});

test("audit queue precedes lease settlement and later flush owns pending disk work", async () => {
  const f = await fixture(); const disk = deferred(); const writing = deferred();
  const originalAppend = f.audit.append;
  const appendSpy = mock.method(f.audit, "append", (event: Parameters<typeof f.audit.append>[0]) => {
    assert.equal(f.operations.hasWork(), true, "enqueue must precede operation ownership release");
    const terminalStatus = JSON.parse(readFileSync(f.stateFile, "utf8"));
    assert.equal(terminalStatus.state, "succeeded", "enqueue must follow required terminal persistence");
    assert.equal(terminalStatus.finishedAt, event.at);
    assert.ok(Object.isFrozen(event));
    return originalAppend(event);
  });
  const original = fs.appendFile;
  const spy = mock.method(fs, "appendFile", async (...args: Parameters<typeof fs.appendFile>) => {
    if (String(args[0]).startsWith(f.root)) { writing.resolve(); await disk.promise; }
    return original(...args);
  });
  try {
    assert.equal(await f.start(), 202); await f.service.waitForCurrentRun(); await writing.promise;
    assert.equal(f.operations.hasWork(), false);
    assert.equal(f.service.peek().state, "succeeded");
    let flushed = false; const flushing = f.audit.flush().then(() => { flushed = true; });
    await new Promise(resolve => setImmediate(resolve)); assert.equal(flushed, false);
    disk.resolve(); await flushing;
    assert.equal((await f.audit.list()).length, 1);
  } finally { disk.resolve(); spy.mock.restore(); appendSpy.mock.restore(); }
});

test("audit append failure leaves Backup outcome intact and list/flush unavailable", async () => {
  const f = await fixture();
  const original = fs.appendFile;
  const spy = mock.method(fs, "appendFile", async (...args: Parameters<typeof fs.appendFile>) => {
    if (String(args[0]).startsWith(f.root)) throw new Error("synthetic audit disk failure");
    return original(...args);
  });
  try {
    assert.equal(await f.start(), 202); await f.service.waitForCurrentRun();
    assert.equal(f.service.peek().state, "succeeded");
    assert.equal(f.service.peek().verification, "passed");
    await assert.rejects(f.audit.flush(), /synthetic audit disk failure/);
    await assert.rejects(f.audit.list(), /synthetic audit disk failure/);
  } finally { spy.mock.restore(); }
});

for (const faultAt of [2, 3]) test(`required persistence fault at write ${faultAt} excludes event even if final write later succeeds`, async () => {
  const f = await fixture(); const original = fs.rename; let writes = 0;
  const spy = mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
    if (String(args[1]) === f.stateFile && ++writes === faultAt) throw new Error("synthetic required persistence failure");
    return original(...args);
  });
  try {
    assert.equal(await f.start(), 202);
    await assert.rejects(f.service.waitForCurrentRun(), /persistence/);
    assert.deepEqual(await f.audit.list(), []);
    assert.equal(writes, 3);
    if (faultAt === 2) assert.equal(JSON.parse(await fs.readFile(f.stateFile, "utf8")).state, "failed");
    assert.equal(ordinaryOperations.acquire(), null, "existing global finalization latch still refuses admission");
    await assert.rejects(f.service.waitForCurrentRun(), /persistence/, "a later successful final write does not clear the service latch");
  } finally { spy.mock.restore(); }
});


test("unavailable post-verification identity is not proof that the artifact changed", async () => {
  const f = await fixture();
  const artifactFile = path.join(f.options.homeDir!, "Desktop", f.name, "synthetic-unchanged.txt");
  await fs.writeFile(artifactFile, "unchanged synthetic artifact bytes");
  const before = await fs.readFile(artifactFile);
  // Initial inspection succeeds; only reinspection after verifier completion fails.
  f.control.beforeVerify = async () => { f.control.mode = "identity"; };
  const event = await terminal(f);
  assert.deepEqual([event.outcome, event.artifact, event.verification], ["failed", "confirmed", "stale"]);
  assert.ok(f.control.inspectCount >= 2);
  assert.equal(f.control.fingerprint, "a".repeat(64));
  assert.deepEqual(await fs.readFile(artifactFile), before);
  assert.equal(backupOperationMessage(event as unknown as BackupOperationEvent),
    "Backup operation failed; verification could not be confirmed against an unchanged artifact. These are observations during that operation, not current artifact validity or complete restore qualification.");
});
