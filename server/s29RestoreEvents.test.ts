import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { createBackupService, type BackupServiceOptions } from "./backup.js";
import { createBackupRoute } from "./routes/backup.js";
import { createLifecycleAudit } from "./lifecycleAudit.js";
import { OrdinaryOperations, ordinaryOperations } from "./ordinaryOperations.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "s29-restore-events-"));
  const homeDir = path.join(root, "home"), repoRoot = path.join(root, "repo"), stateFile = path.join(root, "state.json");
  const name = "zeroOS-data-backup-20260921-120000";
  for (const dir of [path.join(homeDir, "Desktop", name), path.join(repoRoot, "scripts")]) await fs.mkdir(dir, { recursive: true });
  for (const script of ["backup-zeroos-data.sh", "verify-zeroos-data-backup.sh", "restore-zeroos-data.sh"])
    await fs.writeFile(path.join(repoRoot, "scripts", script), "inert; never executed");
  const operations = new OrdinaryOperations(); operations.open("running");
  const audit = createLifecycleAudit(async () => path.join(root, "audit"));
  const calls: string[] = [];
  const control = { mode: "pass", beforeRestore: async () => {}, rootHeld: false };
  const temporary = path.join(root, "zeroos-restore.fixture");
  const options: BackupServiceOptions = {
    homeDir, repoRoot, stateFile, operationCoordinator: operations,
    acquireRootLease: () => { control.rootHeld = true; return () => { control.rootHeld = false; }; },
    resolveConfig: async () => ({ dataRoot: path.join(root, "data"), layoutVersion: 1 }),
    capture: async () => { throw new Error("Restore must not capture live stores"); },
    flushPersistentWrites: async () => { throw new Error("Restore must not initiate capture flush"); },
    inspectArtifact: async () => ({ fingerprint: "a".repeat(64), capturedAt: "2026-09-21T00:00:00.000Z" }),
    now: () => new Date("2026-09-21T12:00:00.000Z"), audit,
    runner: async (_command, args) => {
      calls.push(path.basename(args[0]));
      if (args[0].endsWith("verify-zeroos-data-backup.sh")) {
        if (control.mode === "verify-reject") throw new Error("synthetic private verifier error");
        return { exitCode: control.mode === "verify-fail" ? 1 : 0, stdout: "", stderr: "synthetic private verification output" };
      }
      await control.beforeRestore();
      if (control.mode === "reject") throw new Error("synthetic private runner error");
      const stdout = control.mode === "missing" ? "" : `Temporary restore: ${control.mode === "unsafe" ? "/not/temporary" : temporary}\nqualification_overall=${control.mode === "degraded" ? "DEGRADED" : control.mode === "bad-report" ? "FAIL" : "PASS"}\nqualification_receipt=${control.mode === "bad-receipt" ? "/wrong/receipt" : temporary + "/RESTORE-QUALIFICATION.json"}\n`;
      return { exitCode: control.mode === "signal" ? null : control.mode === "script-fail" ? 1 : 0, stdout, stderr: "synthetic private restore output" };
    },
  };
  const service = createBackupService(options);
  async function request(body: unknown = { backupName: name, confirmed: true, eventId: "browser", correlationId: "browser" }, lifecycle: "ready" | "off" = "ready") {
    let code = 0;
    await createBackupRoute({ service, lifecycle: () => lifecycle })({ req: { method: "POST" }, res: {}, url: new URL("http://synthetic.invalid/backup/restore"),
      readJson: async () => body, sendJson: (_res: unknown, value: number) => { code = value; } } as never);
    return code;
  }
  return { root, stateFile, options, name, operations, audit, control, service, calls, request };
}
async function terminal(f: Awaited<ReturnType<typeof fixture>>) {
  assert.equal(await f.request(), 202); await f.service.waitForCurrentRestore();
  const events = await f.audit.list(); assert.equal(events.length, 1, "one accepted Restore must issue one terminal event");
  const event = events[0] as unknown as Record<string, unknown>;
  assert.deepEqual(Object.keys(event).sort(), ["kind", "schemaVersion", "eventId", "correlationId", "at", "source", "operation", "outcome", "durationMs", "verification", "restoreInvocation", "qualification"].sort());
  assert.equal(event.kind, "temporary_restore_operation"); assert.equal(event.operation, "temporary_restore"); assert.equal(event.source, "LOCAL_BACKUP_SERVICE");
  assert.match(String(event.eventId), /^[a-f0-9]{64}$/); assert.match(String(event.correlationId), /^[a-f0-9]{64}$/);
  assert.equal(event.at, "2026-09-21T12:00:00.000Z"); assert.equal(event.at, f.service.peek().restore.finishedAt);
  assert.ok(Number(event.durationMs) >= 0 && Number(event.durationMs) <= 86_400_000);
  assert.ok(Buffer.byteLength(JSON.stringify(event)) < 1024);
  assert.doesNotMatch(JSON.stringify(event), /private|browser|Desktop|fixture|backup-2026/);
  assert.equal(f.operations.hasWork(), false); assert.equal(f.control.rootHeld, false);
  return event;
}
for (const [mode, outcome, verification, invocation, qualification] of [
  ["pass", "succeeded", "passed", "invoked", "passed"], ["degraded", "succeeded", "passed", "invoked", "degraded"],
  ["verify-fail", "failed", "failed", "not_invoked", "unconfirmed"], ["verify-reject", "failed", "failed", "not_invoked", "unconfirmed"],
  ...["script-fail", "reject", "signal", "missing", "unsafe", "bad-report", "bad-receipt"].map(mode => [mode, "failed", "passed", "invoked", "unconfirmed"]),
]) test(`Restore terminal facts: ${mode}`, async () => {
  const f = await fixture(); f.control.mode = mode;
  const event = await terminal(f);
  assert.deepEqual([event.outcome, event.verification, event.restoreInvocation, event.qualification], [outcome, verification, invocation, qualification]);
  assert.equal(f.service.peek().restore.state, outcome);
  assert.equal(f.calls.length, invocation === "invoked" ? 2 : 1);
});

test("refusals and busy duplicates issue nothing; sequential accepted operations have new IDs", async () => {
  const f = await fixture(), entered = deferred(), hold = deferred();
  assert.equal(await f.request(undefined, "off"), 409);
  assert.equal(await f.request({ backupName: f.name, confirmed: false }), 409);
  assert.equal(await f.request({ backupName: "../invalid", confirmed: true }), 400);
  assert.equal(await f.request({ backupName: "zeroOS-data-backup-20260101-000000", confirmed: true }), 409);
  assert.equal(f.calls.length, 0); assert.deepEqual(await f.audit.list(), []);
  f.control.beforeRestore = async () => { entered.resolve(); await hold.promise; };
  assert.equal(await f.request(), 202); await entered.promise;
  assert.equal(await f.request(), 409); assert.equal(f.calls.length, 2); assert.deepEqual(await f.audit.list(), []);
  hold.resolve(); await f.service.waitForCurrentRestore();
  assert.equal(await f.request(), 202); await f.service.waitForCurrentRestore();
  const events = await f.audit.list() as unknown as Record<string, unknown>[];
  assert.equal(events.length, 2); assert.notEqual(events[0].eventId, events[1].eventId); assert.notEqual(events[0].correlationId, events[1].correlationId);
  f.operations.close(); await assert.rejects(f.service.startRestore(f.name, true), /admission/i);
  assert.equal((await f.audit.list()).length, 2);
});

test("standalone verification, completed reload and interrupted discovery never backfill", async () => {
  const f = await fixture(); await terminal(f);
  await f.service.verify(f.name); await f.service.status();
  const bytes = await fs.readFile(await f.audit.path());
  assert.equal((await createBackupService(f.options).status()).restore.state, "succeeded");
  for (const state of ["running", "validating"]) {
    const stored = JSON.parse(await fs.readFile(f.stateFile, "utf8")); stored.restore.state = state;
    await fs.writeFile(f.stateFile, JSON.stringify(stored));
    const restarted = createBackupService(f.options); assert.equal((await restarted.status()).restore.state, "failed");
    assert.match(restarted.peek().restore.error ?? "", /interrupted/);
  }
  assert.deepEqual(await fs.readFile(await f.audit.path()), bytes);
  assert.equal((await createLifecycleAudit(async () => path.join(f.root, "audit")).list()).length, 1);
});

test("late completion after drain timeout retains ownership and issues once", async () => {
  const f = await fixture(), entered = deferred(), hold = deferred();
  f.control.beforeRestore = async () => { entered.resolve(); await hold.promise; };
  assert.equal(await f.request(), 202); await entered.promise;
  await assert.rejects(f.operations.drain(5), /deadline/); assert.equal(f.operations.hasWork(), true);
  assert.deepEqual(await f.audit.list(), []);
  hold.resolve(); await f.service.waitForCurrentRestore(); await f.operations.drain(50);
  assert.equal((await f.audit.list()).length, 1); assert.equal(f.service.peek().restore.state, "succeeded");
});

test("terminal queue precedes ownership release and flush waits for audit disk only", async () => {
  const f = await fixture(), disk = deferred(), entered = deferred();
  const append = f.audit.append;
  const enqueue = mock.method(f.audit, "append", (event: Parameters<typeof f.audit.append>[0]) => {
    assert.equal(f.operations.hasWork(), true); assert.equal(f.control.rootHeld, true);
    const stored = JSON.parse(readFileSync(f.stateFile, "utf8")); assert.equal(stored.restore.state, "succeeded"); assert.equal(stored.restore.finishedAt, event.at);
    assert.ok(Object.isFrozen(event)); return append(event);
  });
  const original = fs.appendFile;
  const write = mock.method(fs, "appendFile", async (...args: Parameters<typeof fs.appendFile>) => {
    if (String(args[0]).startsWith(f.root)) { entered.resolve(); await disk.promise; } return original(...args);
  });
  try {
    assert.equal(await f.request(), 202); await f.service.waitForCurrentRestore();
    assert.equal(enqueue.mock.callCount(), 1); await entered.promise;
    assert.equal(f.operations.hasWork(), false); assert.equal(f.control.rootHeld, false);
    let flushed = false; const flush = f.audit.flush().then(() => { flushed = true; });
    await new Promise(resolve => setImmediate(resolve)); assert.equal(flushed, false);
    disk.resolve(); await flush; assert.equal((await f.audit.list()).length, 1);
  } finally { disk.resolve(); write.mock.restore(); enqueue.mock.restore(); }
});

test("mutable status replacement during terminal persistence cannot change captured event facts", async () => {
  const f = await fixture(), original = fs.rename; let writes = 0;
  const spy = mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
    if (String(args[1]) === f.stateFile && ++writes === 4) {
      const current = await f.service.status(); current.restore.verification = "failed"; current.restore.state = "failed";
      await f.service.verify(f.name); // Existing busy refusal; no second operation.
    }
    return original(...args);
  });
  try { const event = await terminal(f); assert.equal(event.qualification, "passed"); assert.equal(event.verification, "passed"); }
  finally { spy.mock.restore(); }
});

test("audit disk failure leaves Restore result intact and list/flush report failure", async () => {
  const f = await fixture(), original = fs.appendFile;
  const spy = mock.method(fs, "appendFile", async (...args: Parameters<typeof fs.appendFile>) => {
    if (String(args[0]).startsWith(f.root)) throw new Error("synthetic audit disk failure"); return original(...args);
  });
  try {
    assert.equal(await f.request(), 202); await f.service.waitForCurrentRestore(); assert.equal(f.service.peek().restore.state, "succeeded");
    await assert.rejects(f.audit.flush(), /synthetic audit disk failure/); await assert.rejects(f.audit.list(), /synthetic audit disk failure/);
    assert.equal(f.operations.hasWork(), false);
  } finally { spy.mock.restore(); }
});
for (const faultAt of [2, 3, 4]) test(`required persistence fault ${faultAt} excludes event even if final write succeeds`, async () => {
  const f = await fixture(), original = fs.rename; let writes = 0;
  const spy = mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
    if (String(args[1]) === f.stateFile && ++writes === faultAt) throw new Error("synthetic required persistence failure"); return original(...args);
  });
  try {
    assert.equal(await f.request(), 202); await assert.rejects(f.service.waitForCurrentRestore(), /persistence/);
    assert.deepEqual(await f.audit.list(), []); await assert.rejects(f.service.waitForCurrentRestore(), /persistence/);
    assert.equal(ordinaryOperations.acquire(), null);
    if (faultAt !== 4) assert.equal(JSON.parse(await fs.readFile(f.stateFile, "utf8")).restore.state, "failed");
  } finally { spy.mock.restore(); }
});

for (const mode of ['deny', 'drift', 'verify-fail'] as const) test(`native preparation records verification and one terminal event: ${mode}`, async t => {
  const f = await fixture(); t.after(() => fs.rm(f.root, {recursive:true, force:true}));
  let fingerprint = 'a'.repeat(64), prompts = 0;
  const service = createBackupService({...f.options,
    inspectArtifact: async () => ({fingerprint, capturedAt:'2026-09-21T00:00:00.000Z'}),
    runner: async () => { if(mode==='drift') fingerprint='b'.repeat(64); return {exitCode:mode==='verify-fail'?1:0,stdout:'',stderr:'synthetic verification failure'}; },
  });
  await assert.rejects(service.startRestore(f.name,true,async () => { prompts++; throw Error('Native approval denied'); }), mode==='drift'?/changed during verification/:mode==='verify-fail'?/verification failed/:/denied/);
  assert.equal(prompts,mode==='deny'?1:0,'drift and verification failure must precede any native prompt');
  assert.equal(service.peek().restore.verification,mode==='verify-fail'?'failed':'passed');
  const events=await f.audit.list() as unknown as Record<string,unknown>[];
  assert.equal(events.length,1); assert.equal(events[0].verification,mode==='verify-fail'?'failed':'passed');
  assert.equal(events[0].restoreInvocation,'not_invoked'); assert.equal(events[0].outcome,'failed');
  assert.equal(events[0].at,service.peek().restore.finishedAt);
});
