import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createLifecycleAudit } from "./lifecycleAudit.js";
import type { LifecycleAuditEvent } from "../shared/contracts/lifecycleAudit.js";

const valid = () => ({ kind: "backup_operation", schemaVersion: 1, eventId: "a".repeat(64), correlationId: "b".repeat(64),
  at: "2026-09-20T12:00:05.000Z", source: "LOCAL_BACKUP_SERVICE", operation: "backup", outcome: "succeeded",
  durationMs: 12, artifact: "confirmed", verification: "passed" });

test("Backup audit copies validated fields before queuing; mixed legacy/Image history and bounded windows survive reload", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "s29-backup-audit-"));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const audit = createLifecycleAudit(async () => { await gate; return root; });
  const value = valid();
  const write = audit.append(value as unknown as LifecycleAuditEvent);
  value.outcome = "failed"; Object.assign(value, { message: "private data" });
  release(); await write;
  const persisted = await audit.list();
  assert.deepEqual(persisted, [valid()]);
  const legacy = { at: "2026-09-20T12:00:06.000Z", capability: "image", action: "load", outcome: "completed", durationMs: 1, resident: true, message: "legacy" } as const;
  const image = { kind: "image_inference_failure", schemaVersion: 1, eventId: "c".repeat(64), correlationId: "d".repeat(64), at: legacy.at,
    source: "LOCAL_IMAGE_RUNTIME", capability: "image", outcome: "failed", durationMs: 1, failureKind: "runtime_error", termination: "not_applicable" } as const;
  await audit.append(legacy); await audit.append(image);
  const bytes = await fs.readFile(await audit.path(), "utf8");
  assert.equal(bytes, [valid(), legacy, image].map(item => JSON.stringify(item) + "\n").join(""));
  const reloaded = createLifecycleAudit(async () => root);
  assert.deepEqual(await reloaded.list(2), [image, legacy]);
  assert.deepEqual(await reloaded.list(), [image, legacy, valid()]);
  assert.equal(await fs.readFile(await audit.path(), "utf8"), bytes);
});

test("Backup audit rejects unknown/sensitive fields and impossible states on write and read", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "s29-backup-validation-"));
  const audit = createLifecycleAudit(async () => root);
  for (const change of [
    { message: "private" }, { path: "/private/owner" }, { artifact: "unconfirmed" }, { verification: "failed" },
    { outcome: "failed", artifact: "unconfirmed", verification: "passed" },
    { outcome: "failed", artifact: "unconfirmed", verification: "stale" },
    { operation: "restore" }, { durationMs: Infinity }, { durationMs: -1 }, { durationMs: 86_400_001 },
    { at: "yesterday" }, { eventId: "owner" }, { correlationId: "browser" }, { schemaVersion: 2 },
    { source: "MODEL" }, { outcome: "running" }, { verification: "unknown" },
  ]) {
    const invalid = { ...valid(), ...change };
    await assert.rejects(audit.append(invalid as unknown as LifecycleAuditEvent), /invalid/);
    await fs.appendFile(await audit.path(), JSON.stringify(invalid) + "\n");
  }
  assert.deepEqual(await audit.list(), []);
  for (const verification of ["not_run", "failed", "stale", "passed"]) {
    await audit.append({ ...valid(), outcome: "failed", verification } as unknown as LifecycleAuditEvent);
  }
  assert.equal((await audit.list()).length, 4);
});
