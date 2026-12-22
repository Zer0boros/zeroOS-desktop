import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { createLifecycleAudit } from "./lifecycleAudit.js";
import type { LifecycleAuditEvent } from "../shared/contracts/lifecycleAudit.js";
const valid = () => ({ kind: "temporary_restore_operation", schemaVersion: 1, eventId: "a".repeat(64), correlationId: "b".repeat(64), at: "2026-09-21T12:00:00.000Z", source: "LOCAL_BACKUP_SERVICE", operation: "temporary_restore", outcome: "succeeded", durationMs: 1, verification: "passed", restoreInvocation: "invoked", qualification: "passed" });
const cast = (value: unknown) => value as LifecycleAuditEvent;
const states = new Set(["succeeded/passed/invoked/passed", "succeeded/passed/invoked/degraded", "failed/passed/invoked/unconfirmed", "failed/passed/not_invoked/unconfirmed", "failed/failed/not_invoked/unconfirmed", "failed/not_run/not_invoked/unconfirmed"]);

test("all 36 terminal combinations accept exactly six on write and read", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "s29-restore-matrix-")), audit = createLifecycleAudit(async () => root);
  const accepted: unknown[] = [], rejected: unknown[] = [];
  for (const outcome of ["succeeded", "failed"]) for (const verification of ["passed", "failed", "not_run"])
    for (const restoreInvocation of ["invoked", "not_invoked"]) for (const qualification of ["passed", "degraded", "unconfirmed"]) {
      const row = { ...valid(), outcome, verification, restoreInvocation, qualification };
      if (states.has([outcome, verification, restoreInvocation, qualification].join("/"))) { await audit.append(cast(row)); accepted.push(row); }
      else { await assert.rejects(audit.append(cast(row)), /invalid/); rejected.push(row); }
    }
  assert.equal(accepted.length, 6); assert.equal(rejected.length, 30);
  const file = await audit.path(); await fs.appendFile(file, rejected.map(row => JSON.stringify(row) + "\n").join(""));
  const bytes = await fs.readFile(file);
  assert.deepEqual(await createLifecycleAudit(async () => root).list(), accepted.reverse()); assert.deepEqual(await fs.readFile(file), bytes);
});

test("strict fields, identity, UTC and duration reject on write and read", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "s29-restore-invalid-")), audit = createLifecycleAudit(async () => root);
  const changes = [
    ...["backupName", "path", "temporaryPath", "receipt", "stdout", "stderr", "error", "stack", "command", "browserId", "secret", "message"].map(key => ({ [key]: "private" })),
    { eventId: "browser" }, { correlationId: "A".repeat(64) }, { at: "2026-09-21T12:00:00+00:00" }, { at: "yesterday" },
    { outcome: "running" }, { verification: "unknown" }, { restoreInvocation: "completed" }, { qualification: "FAIL" }, { schemaVersion: 2 }, { source: "BROWSER" }, { operation: "backup" }, { durationMs: -1 }, { durationMs: Infinity }, { durationMs: NaN }, { durationMs: 86_400_001 },
  ];
  for (const change of changes) { const row = { ...valid(), ...change }; await assert.rejects(audit.append(cast(row)), /invalid/); await fs.appendFile(await audit.path(), JSON.stringify(row) + "\n"); }
  assert.deepEqual(await audit.list(), []);
  for (const durationMs of [0, 86_400_000]) await audit.append(cast({ ...valid(), durationMs }));
  assert.equal((await audit.list()).length, 2);
});

test("queue captures immutable allowlisted values; mixed history reload preserves bytes and list windows", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "s29-restore-mixed-")); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const audit = createLifecycleAudit(async () => { await gate; return root; });
  const row = valid(), pending = audit.append(cast(row)); row.outcome = "failed"; Object.assign(row, { secret: "private" }); release(); await pending;
  const legacy = { at: valid().at, capability: "image", action: "load", outcome: "completed", durationMs: 1, resident: true, message: "legacy" };
  const image = { kind: "image_inference_failure", schemaVersion: 1, eventId: "c".repeat(64), correlationId: "d".repeat(64), at: valid().at, source: "LOCAL_IMAGE_RUNTIME", capability: "image", outcome: "failed", durationMs: 1, failureKind: "runtime_error", termination: "not_applicable" };
  const backup = { kind: "backup_operation", schemaVersion: 1, eventId: "e".repeat(64), correlationId: "f".repeat(64), at: valid().at, source: "LOCAL_BACKUP_SERVICE", operation: "backup", outcome: "succeeded", durationMs: 1, artifact: "confirmed", verification: "passed" };
  for (const old of [legacy, image, backup]) await audit.append(cast(old));
  const expected = [valid(), legacy, image, backup]; const file = await audit.path();
  assert.equal(await fs.readFile(file, "utf8"), expected.map(item => JSON.stringify(item) + "\n").join(""));
  assert.deepEqual(await createLifecycleAudit(async () => root).list(), [...expected].reverse());
  const script = `import {createLifecycleAudit} from ${JSON.stringify(new URL("./lifecycleAudit.ts", import.meta.url).href)}; console.log(JSON.stringify(await createLifecycleAudit(async()=>${JSON.stringify(root)}).list()));`;
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr); assert.deepEqual(JSON.parse(child.stdout), [...expected].reverse());
  for (let i = 0; i < 501; i++) await audit.append(cast({ ...valid(), eventId: i.toString(16).padStart(64, "0") }));
  assert.equal((await audit.list()).length, 100); assert.equal((await audit.list(999)).length, 500); assert.equal((await audit.list(1)).length, 1);
});
