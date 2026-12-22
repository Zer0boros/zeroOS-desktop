import { qualificationConfigurationDirectory } from './qualification.js';
import fs from "node:fs/promises";
import path from "node:path";
import { sanitizeAuditMessage } from "./auditMessage.js";

export type LifecycleAuditCapability = "reasoning" | "coding" | "vision" | "image";
export type LifecycleAuditAction = "load" | "unload";
export type LifecycleAuditOutcome = "completed" | "failed";

import type { LifecycleAuditEvent, ImageInferenceFailureEvent, BackupOperationEvent, TemporaryRestoreOperationEvent } from "../shared/contracts/lifecycleAudit.js";
export type { LifecycleAuditEvent, ImageInferenceFailureEvent, BackupOperationEvent, TemporaryRestoreOperationEvent } from "../shared/contracts/lifecycleAudit.js";

function temporaryRestoreEvent(value: Record<string, unknown>): TemporaryRestoreOperationEvent | null {
  const { kind, schemaVersion, eventId, correlationId, at, source, operation, outcome, durationMs, verification, restoreInvocation, qualification } = value;
  if (kind !== "temporary_restore_operation" || schemaVersion !== 1 || source !== "LOCAL_BACKUP_SERVICE" || operation !== "temporary_restore"
    || typeof eventId !== "string" || !/^[a-f0-9]{64}$/.test(eventId)
    || typeof correlationId !== "string" || !/^[a-f0-9]{64}$/.test(correlationId)
    || typeof at !== "string" || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at
    || typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 86_400_000) return null;
  // Terminal facts include verification success followed by pre-copy refusal.
  const reachable = outcome === "succeeded"
    ? verification === "passed" && restoreInvocation === "invoked" && (qualification === "passed" || qualification === "degraded")
    : outcome === "failed" && qualification === "unconfirmed" && (
      (verification === "passed" && (restoreInvocation === "invoked" || restoreInvocation === "not_invoked"))
      || ((verification === "failed" || verification === "not_run") && restoreInvocation === "not_invoked"));
  if (!reachable) return null;
  const copied = { kind, schemaVersion, eventId, correlationId, at, source, operation, outcome, durationMs, verification, restoreInvocation, qualification } as TemporaryRestoreOperationEvent;
  if (Object.keys(value).some(key => !Object.hasOwn(copied, key))) return null;
  return Object.freeze(copied);
}

function backupEvent(value: Record<string, unknown>): BackupOperationEvent | null {
  const { kind, schemaVersion, eventId, correlationId, at, source, operation, outcome, durationMs, artifact, verification } = value;
  if (kind !== "backup_operation" || schemaVersion !== 1 || source !== "LOCAL_BACKUP_SERVICE" || operation !== "backup"
    || typeof eventId !== "string" || !/^[a-f0-9]{64}$/.test(eventId)
    || typeof correlationId !== "string" || !/^[a-f0-9]{64}$/.test(correlationId)
    || typeof at !== "string" || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at
    || typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 86_400_000
    || (outcome !== "succeeded" && outcome !== "failed")
    || (artifact !== "confirmed" && artifact !== "unconfirmed")
    || (verification !== "passed" && verification !== "failed" && verification !== "stale" && verification !== "not_run")
    || (artifact === "unconfirmed" && verification !== "not_run")
    || (outcome === "succeeded" && (artifact !== "confirmed" || verification !== "passed"))) return null;
  const copied = { kind, schemaVersion, eventId, correlationId, at, source, operation, outcome, durationMs, artifact, verification } as BackupOperationEvent;
  if (Object.keys(value).some(key => !Object.hasOwn(copied, key))) return null;
  return Object.freeze(copied);
}

function imageEvent(value: Record<string, unknown>): ImageInferenceFailureEvent | null {
  const { kind, schemaVersion, eventId, correlationId, at, source, capability, outcome, durationMs, failureKind, termination } = value;
  if (kind !== "image_inference_failure" || schemaVersion !== 1 || source !== "LOCAL_IMAGE_RUNTIME" || capability !== "image" || outcome !== "failed"
    || typeof eventId !== "string" || !/^[a-f0-9]{64}$/.test(eventId)
    || typeof correlationId !== "string" || !/^[a-f0-9]{64}$/.test(correlationId)
    || typeof at !== "string" || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at
    || typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 86_400_000
    || (failureKind !== "runtime_error" && failureKind !== "timeout" && failureKind !== "worker_channel" && failureKind !== "worker_exit")
    || (termination !== "not_applicable" && termination !== "unconfirmed" && termination !== "confirmed")
    || (failureKind === "runtime_error" ? termination !== "not_applicable" : termination === "not_applicable")
    || (failureKind === "worker_exit" && termination !== "confirmed")) return null;
  const copied = { kind, schemaVersion, eventId, correlationId, at, source, capability, outcome, durationMs, failureKind, termination } as ImageInferenceFailureEvent;
  if (Object.keys(value).some(key => !Object.hasOwn(copied, key))) return null;
  return Object.freeze(copied);
}

const AUDIT_FILE = "lifecycle-audit.log";

/** RB3 phone: the audit file this process writes, under its selected configuration directory (the bound
 * <home>/<identity.workspace>/.zeroos on an installed schema-3 build; never a fixed ~/.zeroos label). */
export function lifecycleAuditPath(): string {
  return path.join(qualificationConfigurationDirectory(), AUDIT_FILE);
}

function validEvent(value: unknown): value is LifecycleAuditEvent {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  if (item.kind === "temporary_restore_operation") return temporaryRestoreEvent(item) !== null;
  if (item.kind === "backup_operation") return backupEvent(item) !== null;
  if (item.kind === "image_inference_failure") return imageEvent(item) !== null;
  if (item.kind !== undefined && item.kind !== "model_control") return false;
  return (
    typeof item.at === "string" && Number.isFinite(Date.parse(item.at)) &&
    (item.capability === "reasoning" || item.capability === "coding" || item.capability === "vision" || item.capability === "image") &&
    (item.action === "load" || item.action === "unload") &&
    (item.outcome === "completed" || item.outcome === "failed") &&
    typeof item.durationMs === "number" && Number.isFinite(item.durationMs) && item.durationMs >= 0 &&
    (item.resident === null || typeof item.resident === "boolean") &&
    typeof item.message === "string" && item.message.length <= 1_000
  );
}

export function createLifecycleAudit(resolveStateDir: () => Promise<string>) {
  let writeChain: Promise<void> = Promise.resolve();

  async function filePath() {
    const directory = await resolveStateDir();
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    if ((await fs.lstat(directory)).isSymbolicLink()) throw new Error("Lifecycle audit directory must not be a symbolic link.");
    return path.join(directory, AUDIT_FILE);
  }

  function append(event: LifecycleAuditEvent): Promise<void> {
    // Capture the new variant once before asynchronous queueing.
    const queued = event?.kind === "temporary_restore_operation"
      ? temporaryRestoreEvent(event as unknown as Record<string, unknown>)
      : event?.kind === "image_inference_failure"
      ? imageEvent(event as unknown as Record<string, unknown>)
      : event?.kind === "backup_operation" ? backupEvent(event as unknown as Record<string, unknown>)
      : validEvent(event) ? event : null;
    if (!queued) return Promise.reject(new Error("Lifecycle audit event is invalid."));
    const next = writeChain.catch(() => undefined).then(async () => {
      const file = await filePath();
      await fs.appendFile(file, `${JSON.stringify(queued)}\n`, { encoding: "utf8", mode: 0o600 });
    });
    writeChain = next;
    return next;
  }

  async function list(limit = 100): Promise<LifecycleAuditEvent[]> {
    await writeChain;
    const file = await filePath();
    let raw = "";
    try {
      raw = await fs.readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const events = raw
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          const value = JSON.parse(line) as unknown;
          return validEvent(value) ? value : null;
        } catch {
          return null;
        }
      })
      .filter((event): event is LifecycleAuditEvent => event !== null);

    return events.slice(-Math.max(1, Math.min(500, Math.floor(limit)))).reverse().map(event =>
      typeof event.message === "string" ? { ...event, message: sanitizeAuditMessage(event.message) } : event);
  }

  return {
    append,
    list,
    flush: async () => { await writeChain; },
    path: async () => filePath(),
  };
}

export const lifecycleAudit = createLifecycleAudit(async () => qualificationConfigurationDirectory());
