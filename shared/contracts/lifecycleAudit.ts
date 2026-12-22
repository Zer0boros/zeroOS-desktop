/** Additive audit variants. Legacy model-control records retain their original shape. */
export type ImageInferenceFailureEvent = {
  kind: "image_inference_failure";
  schemaVersion: 1;
  eventId: string;
  correlationId: string;
  at: string;
  source: "LOCAL_IMAGE_RUNTIME";
  capability: "image";
  outcome: "failed";
  durationMs: number;
  failureKind: "runtime_error" | "timeout" | "worker_channel" | "worker_exit";
  termination: "not_applicable" | "unconfirmed" | "confirmed";
  action?: never;
  resident?: never;
  message?: never;
};
export type ModelControlAuditEvent = {
  kind?: "model_control";
  at: string;
  capability: "reasoning" | "coding" | "vision" | "image";
  action: "load" | "unload";
  outcome: "completed" | "failed";
  durationMs: number;
  resident: boolean | null;
  message: string;
};
/** Observations made during one accepted Backup creation operation, not current artifact validity. */
export type BackupOperationEvent = {
  kind: "backup_operation";
  schemaVersion: 1;
  eventId: string;
  correlationId: string;
  at: string;
  source: "LOCAL_BACKUP_SERVICE";
  operation: "backup";
  outcome: "succeeded" | "failed";
  durationMs: number;
  artifact: "confirmed" | "unconfirmed";
  verification: "passed" | "failed" | "stale" | "not_run";
  action?: never;
  resident?: never;
  message?: never;
};
/** Facts from one temporary reconstruction/qualification; never live canonical replacement. */
export type TemporaryRestoreOperationEvent = {
  kind: "temporary_restore_operation";
  schemaVersion: 1;
  eventId: string;
  correlationId: string;
  at: string;
  source: "LOCAL_BACKUP_SERVICE";
  operation: "temporary_restore";
  outcome: "succeeded" | "failed";
  durationMs: number;
  verification: "passed" | "failed" | "not_run";
  /** The fixed runner call was attempted; native delivery/termination is not established. */
  restoreInvocation: "invoked" | "not_invoked";
  qualification: "passed" | "degraded" | "unconfirmed";
  action?: never;
  resident?: never;
  message?: never;
};
export type LifecycleAuditEvent = ModelControlAuditEvent | ImageInferenceFailureEvent | BackupOperationEvent | TemporaryRestoreOperationEvent;

export function temporaryRestoreMessage(event: TemporaryRestoreOperationEvent): string {
  if (event.outcome === "succeeded") return event.qualification === "passed"
    ? "Temporary Restore qualification succeeded; pre-restore verification passed and service qualification reported PASS. No live canonical data was replaced."
    : "Temporary Restore qualification completed; pre-restore verification passed and service qualification reported DEGRADED. No live canonical data was replaced.";
  return event.restoreInvocation === "not_invoked"
    ? "Temporary Restore qualification failed before temporary reconstruction was invoked."
    : "Temporary Restore qualification failed after temporary reconstruction was attempted; service qualification was unconfirmed.";
}

export function backupOperationMessage(event: BackupOperationEvent): string {
  const message = event.outcome === "succeeded" ? "Backup operation succeeded; artifact confirmation and verification passed."
    : event.artifact === "unconfirmed" ? "Backup operation failed before artifact confirmation."
    : event.verification === "passed" ? "Backup operation failed after verification passed."
    : event.verification === "stale" ? "Backup operation failed; verification could not be confirmed against an unchanged artifact."
    : event.verification === "failed" ? "Backup operation failed; verification failed."
    : "Backup operation failed after artifact confirmation; no verification result was established.";
  return `${message} These are observations during that operation, not current artifact validity or complete restore qualification.`;
}

export function imageFailureMessage(event: ImageInferenceFailureEvent): string {
  const message = {
    runtime_error: "Image inference failed.",
    timeout: "Image inference timed out.",
    worker_channel: "Image inference failed after the worker channel became unavailable.",
    worker_exit: "Image inference failed because the worker exited.",
  }[event.failureKind];
  return message + (event.termination === "not_applicable" ? "" : event.termination === "confirmed"
    ? " Worker termination was confirmed when recorded." : " Worker termination was unconfirmed when recorded.");
}
