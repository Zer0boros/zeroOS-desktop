import {captureBackupConfiguration, captureBackupRuntimePreferences, RUNTIME_PREFERENCES_FILE} from './backupConfiguration.js';
import {assertBackupFolder, createBackupFolderPreference, type BackupFolder, type BackupFolderSelection} from './backupFolder.js';
import {nativeEffects,effectDescriptor,effectPathIdentity,type EffectConfirmation} from './nativeEffects.js';
import { qualificationConfigurationDirectory } from './qualification.js';
import { readIdentityCheckpoint, type IdentityRuntime, type IdentityCaptureFence } from './identity.js';
import { flushAgentSessions, validateAgentSessions } from './agentSessions.js';
import { ordinaryOperations, type OrdinaryOperationLease, type OrdinaryOperations } from "./ordinaryOperations.js";
import { acquireDataRootMutation, type DataRootMutationLease } from "./dataRoot.js";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readConfig, type ZeroOSConfig } from "./config.js";
import { inspectBackupArtifact, type BackupArtifactIdentity } from "./backupArtifactIdentity.js";
import { managedCaptureExclusionLabels, validateManagedCapture } from './managedCapture.js';
import { captureDataRoot, type DataRootCaptureOptions, type StagedDataRootCapture } from "./backupCapture.js";
import { lifecycleAudit, type BackupOperationEvent, type TemporaryRestoreOperationEvent } from "./lifecycleAudit.js";

export type BackupRunState = "idle" | "running" | "succeeded" | "failed";
export type BackupVerification = "not-run" | "passed" | "failed";
export type RestoreRunState = "idle" | "validating" | "running" | "succeeded" | "failed";
export type BackupCandidateVerificationState = "verified" | "stale" | "unknown" | "failed";

export type BackupCandidate = {
  name: string;
  verification: "passed" | "failed" | "unavailable";
  verificationState: BackupCandidateVerificationState;
  verificationMessage: string | null;
  capturedAt: string | null;
  verifiedAt: string | null;
  verificationAttemptedAt: string | null;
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
  folder?: BackupFolder;
  lastBackupFolder?: string | null;
  available: boolean;
  state: BackupRunState;
  startedAt: string | null;
  finishedAt: string | null;
  capturedAt: string | null;
  verifiedAt: string | null;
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

export type BackupStartOptions = {
  includeRuntime?: boolean;
  includeConfiguration?: boolean;
};

export type CommandResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
};

export type CommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<CommandResult>;

export type BackupServiceOptions = {
  homeDir?: string;
  repoRoot?: string;
  stateFile?: string;
  backupScript?: string;
  verifyScript?: string;
  restoreScript?: string;
  command?: string;
  resolveConfig?: () => Promise<ZeroOSConfig>;
  runner?: CommandRunner;
  operationCoordinator?: OrdinaryOperations;
  acquireRootLease?: () => DataRootMutationLease | null;
  capture?: (sourceRoot: string, options: Pick<DataRootCaptureOptions, "includeRuntime" | "signal" | "captureIdentity">) => Promise<StagedDataRootCapture>;
  flushPersistentWrites?: () => Promise<void>;
  captureDrainTimeoutMs?: number;
  identity?: IdentityRuntime;
  identityCaptureTimeoutMs?: number;
  now?: () => Date;
  inspectArtifact?: (backupPath: string) => Promise<BackupArtifactIdentity>;
  audit?: Pick<typeof lifecycleAudit, "append">;
};

type VerificationReceipt = {
  schemaVersion: 1;
  name: string;
  result: "passed" | "failed" | "stale";
  artifactFingerprint: string;
  attemptedAt: string;
  verifiedAt: string | null;
  capturedAt: string | null;
  message: string;
};

type VerificationResult = {
  accepted: boolean;
  code?: "invalid_backup" | "busy" | "unavailable";
  status: BackupStatus;
  candidate: BackupCandidate | null;
};

const MAX_VERIFICATION_RECEIPTS = 256;
const MAX_PENDING_VERIFICATIONS = 8;

const DEFAULT_STATUS: BackupStatus = {
  available: false,
  state: "idle",
  startedAt: null,
  finishedAt: null,
  capturedAt: null,
  verifiedAt: null,
  backupName: null,
  latestVerifiedBackup: null,
  verification: "not-run",
  verificationMessage: null,
  error: null,
  backups: [],
  restore: {
    state: "idle",
    backupName: null,
    startedAt: null,
    finishedAt: null,
    temporaryPath: null,
    verification: "not-run",
    verificationMessage: null,
    error: null,
  },
};

function safeText(value: unknown, fallback: string, limit=400): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replaceAll(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, limit) : fallback;
}

// Coverage names are evidence: whitespace inside a path must survive receipt reload.
function verificationText(value:unknown,fallback:string):string {
  return typeof value==='string'&&value.trim()&&value.length<=2*1024*1024?value.trim():fallback;
}

function safeDate(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

function validRestoreStatus(value: unknown): RestoreStatus {
  if (!value || typeof value !== "object") return { ...DEFAULT_STATUS.restore };
  const item = value as Partial<RestoreStatus>;
  const state: RestoreRunState = item.state === "validating" || item.state === "running" || item.state === "succeeded" || item.state === "failed" ? item.state : "idle";
  const verification: BackupVerification = item.verification === "passed" || item.verification === "failed" ? item.verification : "not-run";
  return {
    state,
    backupName: typeof item.backupName === "string" && /^zeroOS-data-backup-\d{8}-\d{6}$/.test(item.backupName) ? item.backupName : null,
    startedAt: safeDate(item.startedAt),
    finishedAt: safeDate(item.finishedAt),
    temporaryPath: typeof item.temporaryPath === "string" ? safeText(item.temporaryPath, "") || null : null,
    verification,
    verificationMessage: item.verificationMessage == null ? null : verificationText(item.verificationMessage, "Verification result unavailable."),
    error: item.error == null ? null : safeText(item.error, "Restore failed."),
  };
}

function validStatus(value: unknown): BackupStatus {
  if (!value || typeof value !== "object") return { ...DEFAULT_STATUS };
  const item = value as Partial<BackupStatus>;
  const state: BackupRunState = item.state === "running" || item.state === "succeeded" || item.state === "failed" ? item.state : "idle";
  const verification: BackupVerification = item.verification === "passed" || item.verification === "failed" ? item.verification : "not-run";
  return {
    available: item.available === true,
    state,
    startedAt: safeDate(item.startedAt),
    finishedAt: safeDate(item.finishedAt),
    capturedAt: safeDate(item.capturedAt),
    lastBackupFolder: typeof item.lastBackupFolder === 'string' && path.isAbsolute(item.lastBackupFolder) ? item.lastBackupFolder : null,
    verifiedAt: safeDate(item.verifiedAt),
    backupName: typeof item.backupName === "string" && /^zeroOS-data-backup-\d{8}-\d{6}$/.test(item.backupName) ? item.backupName : null,
    latestVerifiedBackup: typeof item.latestVerifiedBackup === "string" && /^zeroOS-data-backup-\d{8}-\d{6}$/.test(item.latestVerifiedBackup) ? item.latestVerifiedBackup : null,
    verification,
    verificationMessage: item.verificationMessage == null ? null : verificationText(item.verificationMessage, "Verification result unavailable."),
    error: item.error == null ? null : safeText(item.error, "Backup failed."),
    backups: [],
    restore: validRestoreStatus(item.restore),
  };
}

function validVerificationReceipts(value: unknown): Map<string, VerificationReceipt> {
  const receipts = new Map<string, VerificationReceipt>();
  if (!value || typeof value !== "object" || Array.isArray(value)) return receipts;
  for (const [name, raw] of Object.entries(value).slice(0, MAX_VERIFICATION_RECEIPTS)) {
    if (!/^zeroOS-data-backup-\d{8}-\d{6}$/.test(name) || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Partial<VerificationReceipt>;
    if (item.schemaVersion !== 1 || item.name !== name || (item.result !== "passed" && item.result !== "failed" && item.result !== "stale")) continue;
    if (typeof item.artifactFingerprint !== "string" || !/^[0-9a-f]{64}$/.test(item.artifactFingerprint)) continue;
    const attemptedAt = safeDate(item.attemptedAt);
    const verifiedAt = item.verifiedAt === null ? null : safeDate(item.verifiedAt);
    if (!attemptedAt || (item.result === "passed" && !verifiedAt) || (item.result !== "passed" && verifiedAt !== null)) continue;
    receipts.set(name, {
      schemaVersion: 1,
      name,
      result: item.result,
      artifactFingerprint: item.artifactFingerprint,
      attemptedAt,
      verifiedAt,
      capturedAt: item.capturedAt === null ? null : safeDate(item.capturedAt),
      message: verificationText(item.message, item.result === "passed" ? "Backup verified." : item.result === "failed" ? "Backup verification failed." : "Backup changed during verification."),
    });
  }
  return receipts;
}

const productionHome = process.env.HOME || os.homedir();
const productionRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function runCommand(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    let childError: Error | undefined;
    child.once("error", (error) => { childError = error; });
    child.once("close", (exitCode) => resolve({ exitCode: childError ? null : exitCode, stdout, stderr: childError?.message ?? stderr }));
  });
}

async function flushPersistentWrites(): Promise<void> {
  const [bioVaultModule, assetsModule, healthModule, auditModule, projectsModule, permissionsModule, deploymentModule, codingModule, conversationsModule, memoryModule, continuityModule, knowledgeModule] = await Promise.all([
    import("./biovault.js"), import("./assets.js"), import("./appleHealth.js"), import("./lifecycleAudit.js"),
    import("./projects.js"), import("./permissions.js"), import("./deploymentGate.js"), import("./codingAgent.js"),
    import("./conversations.js"), import("./memory.js"), import("./continuity.js"), import("./knowledge.js"),
  ]);
  await Promise.all([
    bioVaultModule.bioVault.flush(), assetsModule.assets.flush(), healthModule.appleHealth.flush(),
    auditModule.lifecycleAudit.flush(), projectsModule.projects.flush(), permissionsModule.flushPermissionWrites(),
    deploymentModule.flushDeploymentWrites(), codingModule.flushCodingWrites(),
    conversationsModule.flushConversationWrites(), memoryModule.flushMemoryWrites(),
    continuityModule.flushContinuityWrites(), knowledgeModule.flushKnowledgeWrites(),
  ]);
}

export function createBackupService(options: BackupServiceOptions = {}) {
  const homeDir = options.homeDir ?? productionHome;
  const repoRoot = options.repoRoot ?? productionRepoRoot;
  const resolveStateFile = () => options.stateFile ?? path.join(qualificationConfigurationDirectory(homeDir), "backup-status.json");
  const backupScript = options.backupScript ?? path.join(repoRoot, "scripts", "backup-zeroos-data.sh");
  const verifyScript = options.verifyScript ?? path.join(repoRoot, "scripts", "verify-zeroos-data-backup.sh");
  const restoreScript = options.restoreScript ?? path.join(repoRoot, "scripts", "restore-zeroos-data.sh");
  const command = options.command ?? "/bin/bash";
  const runner = options.runner ?? runCommand;
  const resolveConfig = options.resolveConfig ?? readConfig;
  const desktop = path.resolve(homeDir, 'Desktop');
  const backupFolders = createBackupFolderPreference(() => path.dirname(resolveStateFile()), desktop,
    async (dataRoot) => [dataRoot ?? (await resolveConfig()).dataRoot, repoRoot, ...(options.stateFile ? [] : [path.dirname(resolveStateFile())])]);
  const operationCoordinator = options.operationCoordinator ?? ordinaryOperations;
  const acquireRootLease = options.acquireRootLease ?? acquireDataRootMutation;
  const capture = options.capture ?? ((sourceRoot: string, captureOptions: Pick<DataRootCaptureOptions, "includeRuntime" | "signal" | "captureIdentity">) => captureDataRoot(sourceRoot, captureOptions));
  const flushForCapture = options.flushPersistentWrites ?? flushPersistentWrites;
  const captureDrainTimeoutMs = options.captureDrainTimeoutMs ?? 5_000;
  const identityCaptureTimeoutMs = options.identityCaptureTimeoutMs ?? 30_000;
  let identity = options.identity;
  let used = false;
  const now = options.now ?? (() => new Date());
  const inspectArtifactIdentity = options.inspectArtifact ?? inspectBackupArtifact;
  const audit = options.audit ?? lifecycleAudit;
  let statusState: BackupStatus = { ...DEFAULT_STATUS };
  let verificationReceipts = new Map<string, VerificationReceipt>();
  let hydration: Promise<void> | undefined;
  let admitting = false;
  let changingFolder = false;
  let observedFolder: BackupFolder | undefined;
  let folderObservation: Promise<BackupFolder> | undefined;
  let requiredFailure: Error | undefined;
  let runPromise: Promise<void> | null = null;
  let lateCapture: Promise<void> | null = null;
  let restorePromise: Promise<void> | null = null;
  const verificationTasks = new Map<string, Promise<VerificationResult>>();
  let verifierTail: Promise<void> = Promise.resolve();
  let catalogRevision = 0;
  type CatalogAttempt = { id: string; revision: number; owner?: OrdinaryOperationLease;
    result: BackupObservation["catalog"]; done: Promise<void> };
  let catalogAttempt: CatalogAttempt | null = null;
  let catalogInFlight: CatalogAttempt | null = null;

  function invalidateCatalog(): void { catalogRevision += 1; }
  function operationActive(): boolean {
    return admitting || changingFolder || !!lateCapture || !!runPromise || !!restorePromise || verificationTasks.size > 0
      || statusState.state === "running" || statusState.restore.state === "validating" || statusState.restore.state === "running";
  }
  function emptyCatalog(state: "pending" | "failed", scanId: string | null, message: string | null): BackupObservation["catalog"] {
    return { state, scanId, checkedAt: null, message, backups: [], latestVerifiedBackup: null,
      verification: "not-run", verificationMessage: null, verifiedAt: null };
  }
  function observedCatalog(attempt: CatalogAttempt): BackupObservation["catalog"] {
    if (attempt.revision !== catalogRevision) return emptyCatalog("failed", attempt.id, "The backup check was superseded. Refresh status to check backups again.");
    return { ...attempt.result, backups: attempt.result.backups.map(candidate => ({ ...candidate })) };
  }
  function beginCatalog(owner?: OrdinaryOperationLease): CatalogAttempt {
    if (catalogInFlight) return catalogInFlight;
    const attempt: CatalogAttempt = { id: randomBytes(16).toString("hex"), revision: catalogRevision, owner,
      result: emptyCatalog("pending", null, null), done: Promise.resolve() };
    attempt.result.scanId = attempt.id;
    catalogAttempt = catalogInFlight = attempt;
    attempt.done = (async () => {
      try {
        const folders = statusState.available ? await listCandidates() : null;
        if (attempt.revision !== catalogRevision) return;
        const backups = folders?.backups ?? [];
        const showLast = !statusState.lastBackupFolder || statusState.lastBackupFolder === folders?.folder;
        const current = showLast ? backups.find(candidate => candidate.name === statusState.backupName) : undefined;
        const completed = statusState.state === "succeeded" && showLast;
        attempt.result = { state: "checked", scanId: attempt.id, checkedAt: now().toISOString(), message: null,
          backups, latestVerifiedBackup: backups.find(candidate => candidate.verificationState === "verified")?.name ?? null,
          verification: completed ? current?.verificationState === "verified" ? "passed" : current?.verificationState === "failed" ? "failed" : "not-run" : statusState.verification,
          verificationMessage: completed ? current?.verificationMessage ?? "The completed backup artifact is no longer available." : statusState.verificationMessage,
          verifiedAt: completed ? current?.verificationState === "verified" ? current.verifiedAt : null : statusState.verifiedAt };
      } catch {
        attempt.result = emptyCatalog("failed", attempt.id, "Backups could not be checked. Refresh status to try again.");
      } finally {
        if (catalogInFlight === attempt) catalogInFlight = null;
        attempt.owner = undefined;
      }
    })();
    return attempt;
  }

  async function scriptAvailable(): Promise<boolean> {
    try {
      await Promise.all([fs.access(backupScript), fs.access(verifyScript), fs.access(restoreScript)]);
      return true;
    } catch {
      return false;
    }
  }

  async function persist(): Promise<void> {
    const stateFile = resolveStateFile();
    let temporary: string | undefined;
    try {
    await fs.mkdir(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    // Audit F7: overlapping writers (receipt verification, run completion) must never share a temporary file.
    const staged = `${stateFile}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
    const handle = await fs.open(staged, "wx", 0o600);
    temporary = staged; // only a file this call created is ever removed
    try {
      const stored = { ...statusState, backups: [], verificationReceipts: Object.fromEntries(verificationReceipts) };
      await handle.writeFile(`${JSON.stringify(stored, null, 2)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, stateFile);
    temporary = undefined;
    } catch (error) {
      // SSE #7: remove this call's own temporary (wx + UUID: never another writer's); the failure still latches.
      if (temporary) await fs.unlink(temporary).catch(() => undefined);
      requiredFailure = new Error("Backup required status persistence failed.");
      ordinaryOperations.failFinalization(requiredFailure.message);
      throw error;
    }
  }

  function hydrate(): Promise<void> {
    return hydration ??= hydrateOwned();
  }
  async function hydrateOwned(): Promise<void> {
    // Selection refusal is an authority error, not an unreadable status record.
    const stateFile = resolveStateFile();
    try {
      const stored: unknown = JSON.parse(await fs.readFile(stateFile, "utf8"));
      statusState = validStatus(stored);
      verificationReceipts = validVerificationReceipts(
        stored && typeof stored === "object" && !Array.isArray(stored)
          ? (stored as { verificationReceipts?: unknown }).verificationReceipts
          : undefined,
      );
      if (statusState.state === "running") {
        statusState.state = "failed";
        statusState.finishedAt = new Date().toISOString();
        statusState.error = "The previous backup run was interrupted before completion.";
        statusState.verification = "not-run";
        await persist();
      }
      if (statusState.restore.state === "validating" || statusState.restore.state === "running") {
        statusState.restore = {
          ...statusState.restore,
          state: "failed",
          finishedAt: new Date().toISOString(),
          error: "The previous restore run was interrupted before completion.",
          verification: "not-run",
        };
        await persist();
      }
    } catch (error) {
      if (requiredFailure) throw requiredFailure;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") statusState = { ...DEFAULT_STATUS, state: "failed", error: "Stored backup status could not be read." };
    }
  }

  function reportedBackupPath(stdout: string, folder: BackupFolderSelection): string | null {
    const match = stdout.match(/^Path:\s*(.+)$/m);
    if (!match) return null;
    const candidate = path.resolve(match[1]);
    if (path.dirname(candidate) !== folder.path || !/^zeroOS-data-backup-\d{8}-\d{6}$/.test(path.basename(candidate))) return null;
    return candidate;
  }

  function reportedRestorePath(stdout: string, temporaryRoot = path.resolve(os.tmpdir())): string | null {
    const match = stdout.match(/^Temporary restore:\s*(.+)$/m);
    if (!match) return null;
    const candidate = path.resolve(match[1].trim());
    const relative = path.relative(temporaryRoot, candidate);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
    if (!/^zeroos-restore\.[A-Za-z0-9]+$/.test(path.basename(candidate))) return null;
    return candidate;
  }

  function reportedQualification(stdout: string, temporaryPath: string): "PASS" | "DEGRADED" | null {
    const overall = stdout.match(/^qualification_overall=(PASS|DEGRADED)$/m)?.[1];
    const receipt = stdout.match(/^qualification_receipt=(.+)$/m)?.[1]?.trim();
    if ((overall !== "PASS" && overall !== "DEGRADED") || !receipt) return null;
    if (path.resolve(receipt) !== path.join(temporaryPath, "RESTORE-QUALIFICATION.json")) return null;
    return overall;
  }

  function safeBackupName(value: string): boolean {
    return /^zeroOS-data-backup-\d{8}-\d{6}$/.test(value);
  }

  function currentBackupFolder(): Promise<BackupFolder> {
    return folderObservation ??= backupFolders.observe().then(folder => { observedFolder = folder; return folder; })
      .finally(() => { folderObservation = undefined; });
  }

  async function resolveBackupPath(name: string, folder: BackupFolderSelection): Promise<string | null> {
    if (!safeBackupName(name)) return null;
    const candidate = path.join(folder.path, name);
    try {
      await assertBackupFolder(folder);
      const info = await fs.lstat(candidate);
      return info.isDirectory() && await fs.realpath(candidate) === candidate ? candidate : null;
    } catch { return null; }
  }

  function candidateStatus(name: string, current: BackupArtifactIdentity | null): BackupCandidate {
    const receipt = verificationReceipts.get(name);
    if (!receipt) return {
      name,
      verification: "unavailable",
      verificationState: "unknown",
      verificationMessage: "This backup has no current full-verification receipt.",
      capturedAt: current?.capturedAt ?? null,
      verifiedAt: null,
      verificationAttemptedAt: null,
    };
    if (!current || receipt.artifactFingerprint !== current.fingerprint || receipt.result === "stale") return {
      name,
      verification: "unavailable",
      verificationState: "stale",
      verificationMessage: "This backup changed after its last verification attempt and must be verified again.",
      capturedAt: current?.capturedAt ?? receipt.capturedAt,
      verifiedAt: receipt.verifiedAt,
      verificationAttemptedAt: receipt.attemptedAt,
    };
    if (receipt.result === "failed") return {
      name,
      verification: "failed",
      verificationState: "failed",
      verificationMessage: receipt.message,
      capturedAt: current.capturedAt,
      verifiedAt: null,
      verificationAttemptedAt: receipt.attemptedAt,
    };
    return {
      name,
      verification: "passed",
      verificationState: "verified",
      verificationMessage: receipt.message,
      capturedAt: receipt.capturedAt,
      verifiedAt: receipt.verifiedAt,
      verificationAttemptedAt: receipt.attemptedAt,
    };
  }

  async function inspectArtifact(backupPath: string): Promise<BackupArtifactIdentity | null> {
    try {
      return await inspectArtifactIdentity(backupPath);
    } catch {
      return null;
    }
  }

  async function listCandidates(): Promise<{folder: string; backups: BackupCandidate[]}> {
    const folder = await backupFolders.catalog();
    const entries = await fs.readdir(folder.path, { withFileTypes: true });
    const names = entries
      .filter((entry) => entry.isDirectory() && safeBackupName(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a));
    const candidates: BackupCandidate[] = [];
    for (const name of names) {
      const backupPath = await resolveBackupPath(name, folder);
      if (!backupPath) continue;
      candidates.push(candidateStatus(name, await inspectArtifact(backupPath)));
    }
    await assertBackupFolder(folder);
    return { folder: folder.path, backups: candidates };
  }

  function errorMessage(prefix: string, result: CommandResult): string {
    const detail = safeText(result.stderr || result.stdout, "The backup operation failed.").replaceAll(homeDir, "~");
    return `${prefix}: ${detail}`;
  }

  function snapshot(): BackupStatus {
    const catalog = catalogAttempt?.revision === catalogRevision && catalogAttempt.result.state === "checked"
      ? catalogAttempt.result : { ...emptyCatalog("pending", null, null), verification: statusState.verification,
        verificationMessage: statusState.verificationMessage, verifiedAt: statusState.verifiedAt };
    const current = catalog.backups.find(candidate => candidate.name === statusState.backupName);
    return { ...statusState, backups: catalog.backups.map(candidate => ({ ...candidate })),
      capturedAt: statusState.state === "succeeded" && statusState.lastBackupFolder == null && current?.verificationState === "verified" ? current.capturedAt : statusState.capturedAt,
      latestVerifiedBackup: catalog.latestVerifiedBackup, verification: catalog.verification,
      verificationMessage: catalog.verificationMessage, verifiedAt: catalog.verifiedAt,
      error: lateCapture ? `${statusState.error ?? "Backup stopped."} Waiting for the previous copy to settle and clean up; new Backup/Restore attempts are refused until it finishes.` : statusState.error,
      restore: { ...statusState.restore } };
  }

  function unconfirmedSnapshot(): BackupStatus {
    return { ...snapshot(), backups: [], latestVerifiedBackup: null, verification: "not-run", verificationMessage: null, verifiedAt: null };
  }

  async function refreshCandidates(): Promise<BackupStatus> {
    // Operation responses retain their legacy shape, but a busy catalogue has no
    // qualified candidates. Never wait on an operation that owns this response.
    if (operationActive()) return unconfirmedSnapshot();
    // A prior scan may still be settling after the operation that invalidated it.
    // Join its physical work first, then permit one fresh scan; never overlap it.
    if (catalogInFlight && catalogInFlight.revision !== catalogRevision) {
      await catalogInFlight.done;
      if (operationActive()) return unconfirmedSnapshot();
    }
    const attempt = beginCatalog();
    await attempt.done;
    const catalog = observedCatalog(attempt);
    if (catalog.state !== "checked") throw new Error(catalog.message ?? "Backup check unavailable.");
    return snapshot();
  }

  async function storeReceipt(receipt: VerificationReceipt): Promise<void> {
    invalidateCatalog();
    const previous = verificationReceipts.get(receipt.name);
    let evicted: VerificationReceipt | undefined;
    if (!previous && verificationReceipts.size >= MAX_VERIFICATION_RECEIPTS) {
      const oldest = [...verificationReceipts.values()].sort((left, right) => left.attemptedAt.localeCompare(right.attemptedAt))[0];
      if (oldest) {
        evicted = oldest;
        verificationReceipts.delete(oldest.name);
      }
    }
    verificationReceipts.set(receipt.name, receipt);
    try {
      await persist();
    } catch (error) {
      if (previous) verificationReceipts.set(receipt.name, previous);
      else verificationReceipts.delete(receipt.name);
      if (evicted) verificationReceipts.set(evicted.name, evicted);
      throw error;
    }
  }

  async function verifyArtifact(name: string, backupPath: string, admittedIdentity: BackupArtifactIdentity): Promise<VerificationResult> {
    const before = await inspectArtifact(backupPath);
    if (!before || before.fingerprint !== admittedIdentity.fingerprint) {
      statusState.available = await scriptAvailable();
      return { accepted: true, status: snapshot(), candidate: candidateStatus(name, before) };
    }
    const attemptedAt = now().toISOString();
    let result: CommandResult;
    try {
      result = await runner(command, [verifyScript, backupPath], { cwd: repoRoot, env: { ...process.env } });
    } catch (error) {
      result = { exitCode: null, stdout: "", stderr: error instanceof Error ? error.message : "Verifier execution failed." };
    }
    const after = await inspectArtifact(backupPath);
    if (!after || after.fingerprint !== before.fingerprint) {
      await storeReceipt({
        schemaVersion: 1,
        name,
        result: "stale",
        artifactFingerprint: before.fingerprint,
        attemptedAt,
        verifiedAt: null,
        capturedAt: before.capturedAt,
        message: "The backup changed while full verification was running.",
      });
    } else if (result.exitCode === 0) {
      const verifiedAt = now().toISOString();
      await storeReceipt({
        schemaVersion: 1,
        name,
        result: "passed",
        artifactFingerprint: after.fingerprint,
        attemptedAt,
        verifiedAt,
        capturedAt: after.capturedAt,
        message: verificationReceipts.get(name)?.result==='passed'&&verificationReceipts.get(name)?.artifactFingerprint===after.fingerprint ? verificationReceipts.get(name)!.message : `Full backup verification passed at ${verifiedAt}.`,
      });
    } else {
      await storeReceipt({
        schemaVersion: 1,
        name,
        result: "failed",
        artifactFingerprint: after.fingerprint,
        attemptedAt,
        verifiedAt: null,
        capturedAt: after.capturedAt,
        message: errorMessage("Backup verification failed", result),
      });
    }
    statusState.available = await scriptAvailable();
    return { accepted: true, status: snapshot(), candidate: candidateStatus(name, after) };
  }

  async function execute(owner: OrdinaryOperationLease, startOptions: BackupStartOptions, folder: BackupFolderSelection, correlationId: string): Promise<void> {
    const started = performance.now();
    let outcome: BackupOperationEvent["outcome"] = "failed";
    let artifact: BackupOperationEvent["artifact"] = "unconfirmed";
    let verification: BackupOperationEvent["verification"] = "not_run";
    let staged: StagedDataRootCapture | undefined;
    let configurationSnapshot: string | undefined;
    let runtimePreferencesSnapshot: string | undefined;
    try {
      const config = await resolveConfig();
      const configuredRootInput = config.dataRoot.startsWith("~/")
        ? path.join(homeDir, config.dataRoot.slice(2))
        : config.dataRoot === "~"
          ? homeDir
          : config.dataRoot;
      const configuredRoot = await fs.realpath(configuredRootInput);
      await backupFolders.assertDestination(folder, configuredRoot);
      const gate = operationCoordinator.beginCapture(owner);
      if (!gate) throw new Error("Backup capture could not close mutation admission.");
      let task: IdentityCaptureFence | undefined;
      const enabledIdentity = identity && identity.state !== 'disabled' ? identity : undefined;
      const cancelIdentity = () => identity?.cancelBackupCapture();
      gate.signal.addEventListener('abort', cancelIdentity, { once: true });
      try {
        task = enabledIdentity?.beginBackupCaptureTask();
        await gate.drain(captureDrainTimeoutMs);
        const configuration = startOptions.includeConfiguration ? await captureBackupConfiguration(path.join(qualificationConfigurationDirectory(homeDir), "config.json"), configuredRoot, config.layoutVersion, homeDir) : undefined;
        const runtimePreferences = startOptions.includeConfiguration ? await captureBackupRuntimePreferences(path.join(qualificationConfigurationDirectory(homeDir), RUNTIME_PREFERENCES_FILE)) : undefined;
        // Canonical flushes keep their original ownership until they actually settle.
        // Only the later read-only copy may be abandoned on capture cancellation.
        await flushForCapture();
        await flushAgentSessions(configuredRoot);
        await validateAgentSessions(configuredRoot);
        gate.assertCurrent(); task?.assertCurrent();
        if (identity?.state === 'disabled') {
          // Ordinary Backup has no Identity writer to freeze or deadline to impose.
          if (await readIdentityCheckpoint(configuredRoot)) throw new Error('Identity-bearing Backup requires its ready Identity writer.');
        } else if (identity) {
          // Preserve early root/writer refusal, but release before ordinary copying.
          const preflight = await identity.beginBackupCapture(configuredRoot, identityCaptureTimeoutMs);
          preflight.release();
        } else if (await readIdentityCheckpoint(configuredRoot)) {
          throw new Error('Identity-bearing Backup has no bound Identity writer.');
        }
        gate.assertCurrent();
        let identityPhaseStarted = false, identityCaptured = false;
        const captureIdentity = enabledIdentity ? async (copyAndProtect: () => Promise<void>) => {
          task!.assertCurrent(); gate.assertCurrent();
          if (identityPhaseStarted) throw new Error('Identity capture phase was repeated.');
          identityPhaseStarted = true;
          let fence: IdentityCaptureFence;
          try { fence = await enabledIdentity.beginBackupCapture(configuredRoot, identityCaptureTimeoutMs); }
          catch (error) {
            // Validation may fail before a fence is returned. Settle the task now;
            // the existing late-copy bound still owns any delayed stage cleanup.
            enabledIdentity.cancelBackupCapture(error instanceof Error ? error.message : 'Identity capture refused.');
            throw error;
          }
          const invalidate = () => enabledIdentity.cancelBackupCapture('Identity capture deadline or authority ended.');
          fence.signal.addEventListener('abort', invalidate, { once: true });
          try {
            task!.assertCurrent(); fence.assertCurrent();
            // Await actual IO before capture cleans staging. The outer task wait
            // settles cancellation promptly and retains the one-late-copy bound.
            await copyAndProtect();
            gate.assertCurrent(); task!.assertCurrent(); fence.assertCurrent();
            identityCaptured = true;
          } finally {
            fence.signal.removeEventListener('abort', invalidate);
            fence.release();
          }
        } : undefined;
        const work = (async () => {
          const currentConfig = await resolveConfig();
          const currentRootInput = currentConfig.dataRoot.startsWith("~/")
            ? path.join(homeDir, currentConfig.dataRoot.slice(2))
            : currentConfig.dataRoot === "~" ? homeDir : currentConfig.dataRoot;
          if (await fs.realpath(currentRootInput) !== configuredRoot) throw new Error("The authoritative data root changed before backup capture.");
          gate.assertCurrent(); task?.assertCurrent();
          return capture(configuredRoot, { includeRuntime: startOptions.includeRuntime === true, signal: task?.signal ?? gate.signal, ...(captureIdentity ? {captureIdentity} : {}) });
        })();
        try {
          staged = task ? await task.wait(work) : await work;
          gate.assertCurrent(); task?.assertCurrent();
          if (configuration) {
            await configuration.assertCurrent();
            const directory = path.join(staged.stagingRoot, ".zeroos");
            await fs.mkdir(directory, {mode: 0o700});
            configurationSnapshot = path.join(directory, "config.json");
            await fs.writeFile(configurationSnapshot, configuration.bytes, {flag: "wx", mode: 0o600});
            if (runtimePreferences) {
              await runtimePreferences.assertCurrent();
              runtimePreferencesSnapshot = path.join(directory, RUNTIME_PREFERENCES_FILE);
              await fs.writeFile(runtimePreferencesSnapshot, runtimePreferences.bytes, {flag: "wx", mode: 0o600});
              await runtimePreferences.assertCurrent();
            }
            await configuration.assertCurrent();
            gate.assertCurrent(); task?.assertCurrent();
          }
          if (enabledIdentity && !identityCaptured) throw new Error('Identity capture phase did not complete.');
        } catch (error) {
          // Late read-only capture can only produce private staging. Never package it.
          // Existing capture cleans failures; a late successful result owns its cleanup.
          lateCapture = work.then(late => staged === late ? undefined : late.cleanup())
            .catch(() => { /* The run already failed; no successful stage is available. */ })
            .finally(() => { lateCapture = null; });
          throw error;
        }
      } finally {
        gate.signal.removeEventListener('abort', cancelIdentity);
        task?.release();
        gate.release();
      }

      await assertBackupFolder(folder);
      const env = {
        ...process.env,
        ZEROOS_BACKUP_SELECTED_FOLDER: folder.path,
        ZEROOS_BACKUP_SELECTED_DEVICE: folder.device,
        ZEROOS_BACKUP_SELECTED_INODE: folder.inode,
        ZEROOS_DATA_ROOT: staged.dataRoot,
        ZEROOS_BACKUP_CONFIG_DIR: qualificationConfigurationDirectory(homeDir),
        ZEROOS_BACKUP_ORIGINAL_ROOT: configuredRoot,
        ZEROOS_BACKUP_STAGING_ROOT: staged.stagingRoot,
        ZEROOS_BACKUP_CAPTURED_AT: staged.capturedAt,
        ...(configurationSnapshot ? {ZEROOS_BACKUP_CONFIG_SNAPSHOT: configurationSnapshot} : {}),
        // Always set (empty = no Runtime settings file) so an inherited value can never name another file.
        ZEROOS_BACKUP_RUNTIME_PREFERENCES_SNAPSHOT: runtimePreferencesSnapshot ?? "",
      };
      const backupResult = await runner(command, [backupScript, ...(startOptions.includeRuntime === true ? ["--include-runtime"] : []), ...(startOptions.includeConfiguration === true ? ["--include-configuration"] : [])], { cwd: repoRoot, env });
      if (backupResult.exitCode !== 0) throw new Error(errorMessage("Backup script failed", backupResult));

      await assertBackupFolder(folder);
      const backupPath = reportedBackupPath(backupResult.stdout, folder);
      if (!backupPath) throw new Error("Backup script did not report a receipt in the selected folder.");
      statusState.backupName = path.basename(backupPath);
      statusState.capturedAt = staged.capturedAt;

      const identityBeforeVerification = await inspectArtifact(backupPath);
      if (!identityBeforeVerification) throw new Error("Backup artifact identity could not be inspected before verification.");
      artifact = "confirmed";
      const attemptedAt = now().toISOString();
      const verifyResult = await runner(command, [verifyScript, backupPath], { cwd: repoRoot, env });
      const identityAfterVerification = await inspectArtifact(backupPath);
      if (verifyResult.exitCode !== 0) {
        verification = identityAfterVerification?.fingerprint === identityBeforeVerification.fingerprint ? "failed" : "stale";
        statusState.verification = "failed";
        statusState.verificationMessage = errorMessage("Backup verification failed", verifyResult);
        await storeReceipt({
          schemaVersion: 1,
          name: statusState.backupName,
          result: identityAfterVerification?.fingerprint === identityBeforeVerification.fingerprint ? "failed" : "stale",
          artifactFingerprint: identityBeforeVerification.fingerprint,
          attemptedAt,
          verifiedAt: null,
          capturedAt: identityBeforeVerification.capturedAt ?? staged.capturedAt,
          message: statusState.verificationMessage,
        });
        throw new Error(statusState.verificationMessage);
      }
      if (!identityAfterVerification || identityAfterVerification.fingerprint !== identityBeforeVerification.fingerprint) {
        verification = "stale";
        statusState.verification = "not-run";
        statusState.verificationMessage = "The backup changed while full verification was running.";
        await storeReceipt({
          schemaVersion: 1,
          name: statusState.backupName,
          result: "stale",
          artifactFingerprint: identityBeforeVerification.fingerprint,
          attemptedAt,
          verifiedAt: null,
          capturedAt: identityBeforeVerification.capturedAt ?? staged.capturedAt,
          message: statusState.verificationMessage,
        });
        throw new Error(statusState.verificationMessage);
      }

      const verifiedAt = now().toISOString();
      const coverage=staged.managedCoverage;
      const namedExclusions=coverage?managedCaptureExclusionLabels({...coverage,excluded:coverage.taskExclusions??[]}):[];
      const coverageMessage = `Full backup verification passed at ${verifiedAt}.` + (coverage ? ` ${namedExclusions.length||coverage.excluded||coverage.external.length?'Completed with exclusions':'Complete'} — ${coverage.excluded} failed drafts not capturable. ${coverage.locations} primary bundles; ${coverage.failed} failed candidates. ${namedExclusions.length?'Excluded (not protected, restorable or adoptable): '+namedExclusions.join('; ')+'. ':''}External folders not captured: ${coverage.external.join(", ") || "none"}.` : "");
      if(coverageMessage.length>2097152)throw new Error("Backup coverage disclosure exceeds the complete receipt bound.");
      verification = "passed";
      await storeReceipt({
        schemaVersion: 1,
        name: statusState.backupName,
        result: "passed",
        artifactFingerprint: identityAfterVerification.fingerprint,
        attemptedAt,
        verifiedAt,
        capturedAt: identityAfterVerification.capturedAt ?? staged.capturedAt,
        message: coverageMessage,
      });
      statusState.state = "succeeded";
      outcome = "succeeded";
      statusState.verification = "passed";
      statusState.verificationMessage = coverageMessage;
      statusState.verifiedAt = verifiedAt;
      statusState.error = null;
    } catch (error) {
      statusState.state = "failed";
      statusState.verification = statusState.verification === "passed" ? "passed" : statusState.verification;
      statusState.error = safeText(error instanceof Error ? error.message : error, "Backup failed.");
    } finally {
      if (staged) {
        try {
          await staged.cleanup();
        } catch (error) {
          outcome = "failed";
          statusState.state = "failed";
          statusState.error = safeText(
            `${statusState.error ? `${statusState.error} ` : ""}Backup staging cleanup failed: ${error instanceof Error ? error.message : error}`,
            "Backup staging cleanup failed.",
          );
        }
      }
      const at = now().toISOString();
      const durationMs = Math.min(86_400_000, Math.max(0, performance.now() - started));
      statusState.finishedAt = at;
      await persist();
      // A recovered final write cannot erase an earlier required receipt/status fault.
      // Enqueue before this operation settles; never await audit disk during capture/completion.
      if (!requiredFailure) {
        const event: BackupOperationEvent = Object.freeze({
          kind: "backup_operation", schemaVersion: 1,
          eventId: createHash("sha256").update(`${correlationId}:terminal`).digest("hex"), correlationId,
          at, source: "LOCAL_BACKUP_SERVICE", operation: "backup", outcome, durationMs, artifact, verification,
        });
        void audit.append(event).catch(() => undefined);
      }
    }
  }

  function restoreAttempt() {
    return { correlationId: randomBytes(32).toString("hex"), started: performance.now(),
      outcome: "failed" as TemporaryRestoreOperationEvent["outcome"],
      verification: "not_run" as TemporaryRestoreOperationEvent["verification"],
      restoreInvocation: "not_invoked" as TemporaryRestoreOperationEvent["restoreInvocation"],
      qualification: "unconfirmed" as TemporaryRestoreOperationEvent["qualification"] };
  }
  type RestoreAttempt = ReturnType<typeof restoreAttempt>;
  async function verifyRestore(backupPath: string, attempt: RestoreAttempt) {
    try {
      const result = await runner(command, [verifyScript, backupPath], { cwd: repoRoot, env: { ...process.env } });
      if (result.exitCode !== 0) throw Error(errorMessage("Backup verification failed", result));
      attempt.verification = "passed";
      statusState.restore.verification = "passed";
      statusState.restore.verificationMessage = "Backup integrity verified; confirmation and target revalidation precede copying.";
    } catch (error) {
      attempt.verification = "failed";
      statusState.restore.verification = "failed";
      statusState.restore.verificationMessage = safeText(error instanceof Error ? error.message : error, "Backup verification failed.");
      throw error;
    }
  }
  async function finishRestore(attempt: RestoreAttempt) {
    const { correlationId, outcome, verification, restoreInvocation, qualification } = attempt;
    const at = now().toISOString();
    const event: TemporaryRestoreOperationEvent = Object.freeze({
      kind: "temporary_restore_operation", schemaVersion: 1,
      eventId: createHash("sha256").update(`${correlationId}:terminal`).digest("hex"), correlationId,
      at, source: "LOCAL_BACKUP_SERVICE", operation: "temporary_restore", outcome,
      durationMs: Math.min(86_400_000, Math.max(0, performance.now() - attempt.started)),
      verification, restoreInvocation, qualification,
    });
    statusState.restore.finishedAt = at;
    await persist();
    // Required status faults still exclude issuance; audit disk remains separate from the effect.
    if (!requiredFailure) void audit.append(event).catch(() => undefined);
  }
  async function prepareNativeRestore(backupPath:string,attempt:RestoreAttempt,confirmEffect?:EffectConfirmation){
    if(identity&&identity.state!=='disabled'&&!confirmEffect)throw Error('Native restore authority is required.');
    if(!nativeEffects.enabled&&!confirmEffect)return undefined;
    const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-restore-parent.')));
    const destination=path.join(parent,'zeroos-restore.data');
    const parentStat=await fs.stat(parent),parentId=`${parentStat.dev}:${parentStat.ino}`;
    const cleanup=()=>fs.rmdir(parent).catch(()=>undefined); // Only our still-empty reservation.
    try {
      const describe=async()=>{
        const artifact=await inspectArtifact(backupPath);if(!artifact)throw Error('Backup inventory identity is unavailable.');
        if((await fs.readdir(parent)).length)throw Error('Reserved restore destination is no longer empty.');
        const config=await resolveConfig();
        return effectDescriptor('backup.restore',destination,
          `Restore ${path.basename(backupPath)} into this temporary folder only. The live data root is not replaced.`,
          {backup:await effectPathIdentity(backupPath),artifact:artifact.fingerprint,root:await effectPathIdentity(config.dataRoot),
           parent:await effectPathIdentity(parent),parentId,destination,
           scripts:await Promise.all([verifyScript,restoreScript].map(async file=>({file,sha:createHash('sha256').update(await fs.readFile(file)).digest('hex')})))});
      };
      const prepared = await describe();
      // Full hashing may take minutes. Do it before starting the short human proof.
      await verifyRestore(backupPath, attempt);
      if (JSON.stringify(await describe()) !== JSON.stringify(prepared)) throw Error('Backup target changed during verification.');
      const permit=await nativeEffects.confirm(prepared,confirmEffect);
      return {destination,parent,parentId,cleanup,consume:async()=>permit.consume(await describe())};
    }catch(error){await cleanup();throw error;}
  }
  async function executeRestore(backupName: string, backupPath: string,attempt: RestoreAttempt,approval?:Awaited<ReturnType<typeof prepareNativeRestore>>): Promise<void> {
    const env = { ...process.env };
    try {
      if (!approval) {
        statusState.restore = { ...statusState.restore, state: "validating", backupName, verification: "not-run", verificationMessage: null, error: null };
        await persist();
        await verifyRestore(backupPath, attempt);
      }
      statusState.restore.state = "running";
      await persist();

      await approval?.consume();
      attempt.restoreInvocation = "invoked";
      const restoreResult = await runner(command, [restoreScript, backupPath,...(approval?['--reserved-parent',approval.parent,approval.parentId]:[])], { cwd: repoRoot, env });
      if (restoreResult.exitCode !== 0) throw new Error(errorMessage("Restore script failed", restoreResult));
      // Native preparation already proved this canonical parent namespace; macOS
      // os.tmpdir() may name its /var alias. Exact approved destination still binds below.
      const temporaryPath = reportedRestorePath(restoreResult.stdout, approval ? path.dirname(approval.parent) : undefined);
      if(approval&&temporaryPath!==approval.destination)throw Error('Restore returned a different destination; result unconfirmed.');
      if (!temporaryPath) throw new Error("Restore script did not report a safe temporary restore path.");
      const qualificationResult = reportedQualification(restoreResult.stdout, temporaryPath);
      if (!qualificationResult) throw new Error("Restore script did not report a valid service-qualification receipt.");
      attempt.qualification = qualificationResult === "PASS" ? "passed" : "degraded";
      attempt.outcome = "succeeded";
      statusState.restore.state = "succeeded";
      statusState.restore.temporaryPath = temporaryPath;
      const capture=await validateManagedCapture(path.join(temporaryPath,'ZeroOS')),exclusions=capture?managedCaptureExclusionLabels(capture):[];
      statusState.restore.verificationMessage = `Backup integrity passed and temporary service qualification is ${qualificationResult}.`+(exclusions.length?' Completed with exclusions (not protected, restorable or adoptable): '+exclusions.join('; ')+'.':'');
      statusState.restore.error = null;
    } catch (error) {
      statusState.restore.state = "failed";
      statusState.restore.error = safeText(error instanceof Error ? error.message : error, "Restore failed.");
    } finally {
      await approval?.cleanup();
      await finishRestore(attempt);
    }
  }

  const service = {
    peek(): BackupStatus {
      return snapshot();
    },

    async observe(scanId?: string, owner?: OrdinaryOperationLease): Promise<BackupObservation> {
      await hydrate();
      void currentBackupFolder().catch(() => undefined);
      statusState.available = await scriptAvailable();
      let catalog: BackupObservation["catalog"];
      if (scanId !== undefined) {
        catalog = catalogAttempt?.id === scanId ? observedCatalog(catalogAttempt)
          : emptyCatalog("failed", scanId, "This backup check is no longer available. Refresh status to check backups again.");
      } else if (!statusState.available) {
        catalog = emptyCatalog("failed", null, "Backup scripts are unavailable; the backup list has not been checked.");
      } else if (operationActive()) {
        catalog = emptyCatalog("pending", null, "Backups will be checked after the current operation settles.");
      } else {
        catalog = observedCatalog(beginCatalog(owner));
      }
      const { available, state, startedAt, finishedAt, backupName, error, restore, lastBackupFolder } = snapshot();
      return { observationVersion: 1, operation: { available, state, startedAt, finishedAt, capturedAt: statusState.capturedAt, backupName, error, restore, lastBackupFolder, ...(observedFolder ? { folder: observedFolder } : {}) }, catalog };
    },

    async status(): Promise<BackupStatus> {
      await hydrate();
      statusState.available = await scriptAvailable();
      const folder = await currentBackupFolder();
      return { ...(folder.error ? unconfirmedSnapshot() : await refreshCandidates()), folder };
    },

    async start(owner: OrdinaryOperationLease, startOptions: BackupStartOptions = {}, selected?: {path: string; valid(): boolean}): Promise<{ accepted: boolean; status: BackupStatus }> {
      if (startOptions.includeRuntime && startOptions.includeConfiguration) throw new Error("Choose runtime or configuration-only Backup, not both.");
      await hydrate();
      statusState.available = await scriptAvailable();
      if (!statusState.available) {
        invalidateCatalog();
        statusState.state = "failed";
        statusState.error = "The verified zeroOS backup scripts are unavailable.";
        statusState.finishedAt = new Date().toISOString();
        await persist();
        return { accepted: false, status: { ...statusState } };
      }
      if (lateCapture || runPromise || statusState.state === "running" || restorePromise || statusState.restore.state === "validating" || statusState.restore.state === "running" || verificationTasks.size > 0) return { accepted: false, status: snapshot() };

      let folder: BackupFolderSelection;
      try {
        folder = selected ? await backupFolders.select(selected.path) : await backupFolders.catalog();
        if (selected && !selected.valid()) throw new Error("Backup folder selection ended.");
      } catch (error) {
        return { accepted: false, status: { ...snapshot(), error: (error as Error).message } };
      }
      invalidateCatalog();
      statusState = {
        ...statusState,
        state: "running",
        startedAt: new Date().toISOString(),
        finishedAt: null,
        capturedAt: null,
        verifiedAt: null,
        backupName: null,
        lastBackupFolder: folder.path,
        verification: "not-run",
        verificationMessage: null,
        error: null,
      };
      await persist();
      runPromise = execute(owner, { includeRuntime: startOptions.includeRuntime === true, includeConfiguration: startOptions.includeConfiguration === true }, folder, randomBytes(32).toString("hex")).finally(() => { runPromise = null; });
      void runPromise.catch(() => undefined);
      return { accepted: true, status: { ...statusState } };
    },

    async startRestore(backupName: string, confirmed: boolean, confirmEffect?:EffectConfirmation): Promise<{ accepted: boolean; status: BackupStatus; code?: string }> {
      await hydrate();
      statusState.available = await scriptAvailable();
      if (!confirmed) return { accepted: false, code: "confirmation_required", status: { ...statusState } };
      if (!statusState.available) {
        invalidateCatalog();
        statusState.restore = { ...statusState.restore, state: "failed", finishedAt: new Date().toISOString(), error: "The verified zeroOS restore scripts are unavailable.", verification: "not-run" };
        await persist();
        return { accepted: false, code: "unavailable", status: { ...statusState } };
      }
      if (lateCapture || runPromise || statusState.state === "running" || restorePromise || statusState.restore.state === "validating" || statusState.restore.state === "running" || verificationTasks.size > 0) return { accepted: false, code: "conflict", status: snapshot() };
      const folder = await currentBackupFolder();
      const selected = folder.error ? null : await backupFolders.catalog().catch(() => null);
      const backupPath = selected ? await resolveBackupPath(backupName, selected) : null;
      if (!backupPath) {
        invalidateCatalog();
        statusState.restore = { ...statusState.restore, state: "failed", backupName: safeBackupName(backupName) ? backupName : null, finishedAt: new Date().toISOString(), error: "Only an existing Desktop zeroOS backup can be restored.", verification: "not-run" };
        await persist();
        return { accepted: false, code: "invalid_backup", status: { ...statusState } };
      }
      invalidateCatalog();
      statusState.restore = {
        state: "validating",
        backupName,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        temporaryPath: null,
        verification: "not-run",
        verificationMessage: null,
        error: null,
      };
      // Claim the existing operation state before any verification/native await.
      const attempt = restoreAttempt();
      let approval: Awaited<ReturnType<typeof prepareNativeRestore>>;
      try {
        await persist();
        approval = await prepareNativeRestore(backupPath,attempt,confirmEffect);
      } catch (error) {
        statusState.restore.state = 'failed';
        statusState.restore.error = safeText(error instanceof Error ? error.message : error, 'Restore preparation failed.');
        await finishRestore(attempt);
        throw error;
      }
      restorePromise = executeRestore(backupName, backupPath,attempt,approval).finally(() => { restorePromise = null; });
      void restorePromise.catch(() => undefined);
      return { accepted: true, status: { ...statusState } };
    },

    async verify(backupName: string): Promise<VerificationResult> {
      await hydrate();
      if (changingFolder) return { accepted: false, code: 'busy', status: unconfirmedSnapshot(), candidate: null };
      statusState.available = await scriptAvailable();
      if (!statusState.available) return { accepted: false, code: "unavailable", status: await refreshCandidates(), candidate: null };
      if (lateCapture || runPromise || restorePromise || statusState.state === "running" || statusState.restore.state === "validating" || statusState.restore.state === "running") {
        return { accepted: false, code: "busy", status: await refreshCandidates(), candidate: null };
      }
      const folder = await currentBackupFolder();
      if (folder.error) return { accepted: false, code: "invalid_backup", status: { ...unconfirmedSnapshot(), folder, error: folder.error }, candidate: null };
      const selected = await backupFolders.catalog().catch(() => null);
      const backupPath = selected ? await resolveBackupPath(backupName, selected) : null;
      if (!backupPath) return { accepted: false, code: "invalid_backup", status: await refreshCandidates(), candidate: null };
      const admittedIdentity = await inspectArtifact(backupPath);
      if (!admittedIdentity) return { accepted: false, code: "invalid_backup", status: await refreshCandidates(), candidate: null };
      if (lateCapture || runPromise || restorePromise) {
        return { accepted: false, code: "busy", status: await refreshCandidates(), candidate: null };
      }
      const key = `${backupName}:${admittedIdentity.fingerprint}`;
      const existing = verificationTasks.get(key);
      if (existing) return existing;
      if (verificationTasks.size >= MAX_PENDING_VERIFICATIONS) {
        return { accepted: false, code: "busy", status: await refreshCandidates(), candidate: null };
      }
      invalidateCatalog();
      const task = verifierTail.then(
        () => verifyArtifact(backupName, backupPath, admittedIdentity),
        () => verifyArtifact(backupName, backupPath, admittedIdentity),
      );
      verificationTasks.set(key, task);
      verifierTail = task.then(() => undefined, () => undefined);
      void task.finally(() => {
        if (verificationTasks.get(key) === task) verificationTasks.delete(key);
      }).catch(() => undefined);
      return task;
    },

    async waitForCurrentRun(): Promise<void> {
      await runPromise;
      if (requiredFailure) throw requiredFailure;
    },

    async waitForCurrentRestore(): Promise<void> {
      await restorePromise;
      if (requiredFailure) throw requiredFailure;
    },
  };
  async function owned<T>(operation: (ownership: OrdinaryOperationLease) => Promise<T>, launch = false): Promise<T> {
    used = true;
    const ownership = operationCoordinator.acquire();
    if (!ownership) throw new Error("Backup admission is closed.");
    const rootLease = acquireRootLease();
    if (!rootLease) { ownership.release(); throw new Error("Data-root relocation is in progress."); }
    const release = () => { rootLease(); ownership.release(); };
    if (launch) admitting = true;
    let transferred = false;
    try {
      await ownership.prepare();
      const result = await operation(ownership);
      const pending = launch ? runPromise ?? restorePromise
        : catalogInFlight?.owner === ownership ? catalogInFlight.done : null;
      if (pending) {
        // Transfer this already-registered lease before the admitting call returns.
        transferred = true;
        void pending.finally(release).catch(() => undefined);
      }
      return result;
    } finally { if (launch) admitting = false; if (!transferred) release(); }
  }
  function startOwned(startOptions: BackupStartOptions, selected?: {path: string; valid(): boolean}) {
    if (admitting || changingFolder || lateCapture || runPromise || restorePromise || verificationTasks.size > 0) return Promise.resolve({ accepted: false, status: service.peek() });
    if (catalogInFlight) return Promise.resolve({ accepted: false, status: { ...snapshot(), error: "Existing backups are still being checked. Try again when the check finishes." } });
    return owned(owner => service.start(owner, startOptions, selected), true);
  }
  return { ...service,
    backupFolder: currentBackupFolder,
    async chooseDefaultFolder(folder: string, valid: () => boolean) {
      if (operationActive()) throw new Error("Backup is busy. Try again after the current operation settles.");
      changingFolder = true;
      try {
        await owned(async () => {
          const selected = await backupFolders.select(folder);
          await backupFolders.remember(selected, valid);
          await currentBackupFolder();
          observedFolder = { path: selected.path, saved: true, error: null };
          invalidateCatalog();
        });
      } finally { changingFolder = false; }
    },
    startAtFolder: (folder: string, valid: () => boolean) => startOwned({}, { path: folder, valid }),
    bindIdentity(runtime: IdentityRuntime) {
      if (used || identity) throw new Error('Backup Identity binding must be established once before service use.');
      identity = runtime;
    },
    status: () => owned(() => service.status()),
    observe: (scanId?: string) => owned(owner => service.observe(scanId, owner)),
    start: (startOptions: BackupStartOptions = {}) => startOwned(startOptions),
    startRestore: (name: string, confirmed: boolean, confirmEffect?:EffectConfirmation) => admitting || changingFolder || lateCapture || runPromise || restorePromise || verificationTasks.size > 0
      ? Promise.resolve({ accepted: false, status: service.peek(), code: "conflict" })
      : owned(() => service.startRestore(name, confirmed,confirmEffect), true),
    verify: (name: string) => owned(async () => {
      const result = await service.verify(name);
      if (!result.accepted) return result;
      const status = await refreshCandidates();
      return { ...result, status, candidate: result.candidate ? status.backups.find(candidate => candidate.name === name) ?? null : null };
    }),
  };

}

export const backup = createBackupService();
