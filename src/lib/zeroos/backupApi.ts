export type BackupRunState = "idle" | "running" | "succeeded" | "failed";
export type BackupVerification = "not-run" | "passed" | "failed";
export type RestoreRunState = "idle" | "validating" | "running" | "succeeded" | "failed";

export type BackupCandidate = {
  name: string;
  verification: "passed" | "failed" | "unavailable";
  verificationState?: "verified" | "stale" | "unknown" | "failed";
  verificationMessage: string | null;
  capturedAt?: string | null;
  verifiedAt?: string | null;
  verificationAttemptedAt?: string | null;
};

export type RestoreStatus = {
  state: RestoreRunState;
  backupName: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  temporaryPath: string | null;
  verification: BackupVerification;
  verificationMessage: string | null;
  error: string | null;
};

export type BackupStatus = {
  folder?: {path: string; saved: boolean; error: string | null};
  lastBackupFolder?: string | null;
  available: boolean;
  state: BackupRunState;
  startedAt: string | null;
  finishedAt: string | null;
  capturedAt?: string | null;
  verifiedAt?: string | null;
  backupName: string | null;
  latestVerifiedBackup: string | null;
  verification: BackupVerification;
  verificationMessage: string | null;
  error: string | null;
  backups: BackupCandidate[];
  restore: RestoreStatus;
};

export type BackupObservation = {
  observationVersion: 1;
  operation: Pick<BackupStatus, "available" | "state" | "startedAt" | "finishedAt" | "capturedAt" | "backupName" | "error" | "restore" | "folder" | "lastBackupFolder">;
  catalog: {
    state: "pending" | "checked" | "failed";
    scanId: string | null;
    checkedAt: string | null;
    message: string | null;
    backups: BackupCandidate[];
    latestVerifiedBackup: string | null;
    verification: BackupVerification;
    verificationMessage: string | null;
    verifiedAt: string | null;
  };
};

export class BackupApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = "BackupApiError";
  }
}

const API = "http://127.0.0.1:8787";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    cache: "no-store",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await response.json()) as { ok?: boolean; data?: T; code?: unknown; error?: { message?: string } | string };
  if (!response.ok || !body.data) {
    const detail = typeof body.error === "string" ? body.error : body.error?.message;
    throw new BackupApiError(detail || `Backup API returned ${response.status}`, response.status, typeof body.code === "string" ? body.code : undefined);
  }
  return body.data;
}

export function getBackupStatus(signal?: AbortSignal): Promise<BackupStatus> {
  return request<BackupStatus>("/backup/status", { signal });
}

export function getBackupObservation(scanId?: string, signal?: AbortSignal): Promise<BackupObservation | BackupStatus> {
  return request<BackupObservation | BackupStatus>(`/backup/status?observation=1${scanId ? `&catalogScan=${encodeURIComponent(scanId)}` : ""}`, { signal });
}

/** Presentation request only: the browser never supplies a destination or a write action. */
export function requestBackupFolderPicker(signal: AbortSignal): Promise<{status: "requested"}> {
  return request("/backup/choose-folder", {method: "POST", body: "{}", signal});
}

export function startBackup(options: {includeConfiguration?: boolean} = {}): Promise<BackupStatus> {
  return request<BackupStatus>("/backup/start", {
    method: "POST",
    body: JSON.stringify(options.includeConfiguration ? {includeConfiguration:true} : {}),
  });
}

export function reverifyBackup(backupName: string): Promise<BackupStatus> {
  return request<BackupStatus>("/backup/verify", {
    method: "POST",
    body: JSON.stringify({ backupName }),
  });
}

export function restoreBackup(backupName: string, confirmed: boolean): Promise<BackupStatus> {
  return request<BackupStatus>("/backup/restore", {
    method: "POST",
    body: JSON.stringify({ backupName, confirmed }),
  });
}
