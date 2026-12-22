"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useZeroOS } from "@/lib/zeroos/store";
import { BackupApiError, getBackupObservation, restoreBackup, startBackup, requestBackupFolderPicker, type BackupStatus, type BackupObservation } from "@/lib/zeroos/backupApi";
import { Panel, Row } from "../primitives";
import { SystemChrome, formatBytes, formatBackupTime } from "./shared";

const BACKUP_STATUS_POLL_MS = 1_000;
const BACKUP_STATUS_REQUEST_TIMEOUT_MS = 4_000;
const BACKUP_STATUS_MAX_CONSECUTIVE_FAILURES = 4;

function operationIsActive(status: BackupStatus): boolean {
  return status.state === "running" || status.restore.state === "validating" || status.restore.state === "running";
}

type BackupStatusObservation = {
  state: "checking" | "current" | "retrying" | "unavailable";
  consecutiveFailures: number;
  message: string | null;
};

export function BackupView() {
  const dataRootInfo = useZeroOS((s) => s.dataRootInfo);
  const refreshDataRoot = useZeroOS((s) => s.refreshDataRoot);
  const [backupStatus, setBackupStatus] = useState<BackupStatus | null>(null);
  const [catalogObservation, setCatalogObservation] = useState<BackupObservation["catalog"] | null>(null);
  const [starting, setStarting] = useState(false);
  const [choosingFolder, setChoosingFolder] = useState(false);
  const pickerRequest = useRef<AbortController | null>(null);
  const pickerHandedOff = useRef(false);
  useEffect(() => {
    const refreshAfterPicker = () => {
      if (pickerHandedOff.current) {pickerHandedOff.current=false;setObservationCycle(current=>current+1);}
    };
    window.addEventListener("focus",refreshAfterPicker);
    return () => {pickerRequest.current?.abort();window.removeEventListener("focus",refreshAfterPicker);};
  }, []);
  async function chooseFolder() {
    if (pickerRequest.current) return;
    const request=new AbortController();pickerRequest.current=request;setChoosingFolder(true);
    try {
      const result=await requestBackupFolderPicker(request.signal);
      if(request.signal.aborted)return;
      if(result.status!=="requested")throw new Error("The folder chooser request was not confirmed.");
      pickerHandedOff.current=true;
      toast.message("Choose the backup folder in zeroOS on this computer.");
    } catch(error) {
      if(!request.signal.aborted)toast.error(error instanceof Error?error.message:"The folder chooser request was not confirmed.");
    } finally {
      if(pickerRequest.current===request)pickerRequest.current=null;
      if(!request.signal.aborted)setChoosingFolder(false);
    }
  }
  const activeOperation = useRef(false);
  const [selectedBackup, setSelectedBackup] = useState("");
  const autoSelectedBackup = useRef<string | null>(null);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [observationCycle, setObservationCycle] = useState(0);
  const [statusObservation, setStatusObservation] = useState<BackupStatusObservation>({
    state: "checking",
    consecutiveFailures: 0,
    message: null,
  });

  useEffect(() => {
    void refreshDataRoot();
  }, [refreshDataRoot]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let requestTimer: number | undefined;
    let controller: AbortController | undefined;
    let consecutiveFailures = 0;
    let scanId: string | undefined;
    const schedule = () => {
      timer = window.setTimeout(() => void poll(), BACKUP_STATUS_POLL_MS);
    };
    const poll = async () => {
      controller = new AbortController();
      try {
        const next = await Promise.race([
          getBackupObservation(scanId, controller.signal),
          new Promise<never>((_resolve, reject) => {
            requestTimer = window.setTimeout(() => {
              controller?.abort();
              reject(new Error("Backup status request timed out."));
            }, BACKUP_STATUS_REQUEST_TIMEOUT_MS);
          }),
        ]);
        if (requestTimer) window.clearTimeout(requestTimer);
        requestTimer = undefined;
        if (cancelled) return;
        consecutiveFailures = 0;
        const versioned = "observationVersion" in next;
        const status: BackupStatus = versioned ? {
          ...next.operation, backups: next.catalog.backups, latestVerifiedBackup: next.catalog.latestVerifiedBackup,
          verification: next.catalog.verification, verificationMessage: next.catalog.verificationMessage, verifiedAt: next.catalog.verifiedAt,
        } : next;
        activeOperation.current = operationIsActive(status);
        setBackupStatus(status);
        setCatalogObservation(versioned ? next.catalog : null);
        scanId = versioned ? next.catalog.scanId ?? undefined : undefined;
        setStatusObservation({ state: "current", consecutiveFailures: 0, message: null });
        if (status.state === "running" || status.restore.state === "validating" || status.restore.state === "running"
          || (versioned && next.catalog.state === "pending")) schedule();
      } catch (error) {
        if (requestTimer) window.clearTimeout(requestTimer);
        requestTimer = undefined;
        if (cancelled) return;
        // The server may temporarily refuse observation during protected work.
        // This confirms no new operation state; keep the last result unconfirmed.
        const deferred = activeOperation.current && error instanceof BackupApiError
          && error.status === 409 && error.code === "ZEROOS-ORDINARY-ADMISSION-CLOSED";
        if (!deferred) consecutiveFailures += 1;
        const exhausted = consecutiveFailures >= BACKUP_STATUS_MAX_CONSECUTIVE_FAILURES;
        const message = controller.signal.aborted
          ? "Backup status request timed out."
          : error instanceof Error ? error.message : "Backup status unavailable.";
        setStatusObservation({
          state: exhausted ? "unavailable" : "retrying",
          consecutiveFailures,
          message,
        });
        if (!exhausted) schedule();
      }
    };
    setStatusObservation({ state: "checking", consecutiveFailures: 0, message: null });
    void poll();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      if (requestTimer) window.clearTimeout(requestTimer);
      controller?.abort();
    };
  }, [observationCycle]);

  useEffect(() => {
    const latest = backupStatus?.latestVerifiedBackup ?? backupStatus?.backups.find((candidate) => candidate.verification === "passed")?.name ?? "";
    if (!latest) return;
    if (!selectedBackup || selectedBackup === autoSelectedBackup.current) {
      setSelectedBackup(latest);
      autoSelectedBackup.current = latest;
    }
  }, [backupStatus?.latestVerifiedBackup, backupStatus?.backups, selectedBackup]);

  const [includeConfiguration, setIncludeConfiguration] = useState(false);

  async function runBackup() {
    if (catalogObservation?.state === "pending") {
      toast.error("Wait for the existing backup check to finish.");
      return;
    }
    if (statusObservation.state !== "current") {
      toast.error("Refresh backup status before starting another operation.");
      return;
    }
    setStarting(true);
    try {
      const next = await startBackup({includeConfiguration});
      activeOperation.current = operationIsActive(next);
      setBackupStatus({ ...next, backups: [], latestVerifiedBackup: null, verification: "not-run", verificationMessage: null, verifiedAt: null });
      setCatalogObservation({ state: "pending", scanId: null, checkedAt: null, message: null, backups: [],
        latestVerifiedBackup: null, verification: "not-run", verificationMessage: null, verifiedAt: null });
      setStatusObservation({ state: "current", consecutiveFailures: 0, message: null });
      setObservationCycle((current) => current + 1);
      setSelectedBackup("");
      autoSelectedBackup.current = null;
      toast.success("Backup started · Supervisor is running the verified scripts.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Backup could not start.");
    } finally {
      setStarting(false);
    }
  }

  async function runRestore() {
    if (!restoreEligible) {
      toast.error("Refresh backup status and select a checked, verified backup before restoring.");
      return;
    }
    setRestoring(true);
    try {
      const next = await restoreBackup(selectedBackup, true);
      activeOperation.current = operationIsActive(next);
      setBackupStatus({ ...next, backups: [], latestVerifiedBackup: null, verification: "not-run", verificationMessage: null, verifiedAt: null });
      setCatalogObservation({ state: "pending", scanId: null, checkedAt: null, message: null, backups: [],
        latestVerifiedBackup: null, verification: "not-run", verificationMessage: null, verifiedAt: null });
      setStatusObservation({ state: "current", consecutiveFailures: 0, message: null });
      setObservationCycle((current) => current + 1);
      setRestoreConfirmOpen(false);
      toast.success("Restore accepted · Follow its status for verification and temporary-copy results.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Restore could not start.");
    } finally {
      setRestoring(false);
    }
  }

  const state = backupStatus?.state ?? "idle";
  const stateLabel = state === "running" ? "Running" : state === "succeeded" ? "Succeeded" : state === "failed" ? "Failed" : "Idle";
  const stateTone = state === "succeeded" ? "ready" : state === "failed" ? "fail" : state === "running" ? "warn" : "default";
  const restoreState = backupStatus?.restore.state ?? "idle";
  const restoreStateLabel = restoreState === "validating" ? "Validating" : restoreState === "running" ? "Running" : restoreState === "succeeded" ? "Succeeded" : restoreState === "failed" ? "Failed" : "Idle";
  const restoreStateTone = restoreState === "succeeded" ? "ready" : restoreState === "failed" ? "fail" : restoreState === "validating" || restoreState === "running" ? "warn" : "default";
  const catalogChecked = catalogObservation === null || catalogObservation.state === "checked";
  const verifiedBackups = catalogChecked ? backupStatus?.backups.filter((candidate) => candidate.verification === "passed"
    && (!candidate.verificationState || candidate.verificationState === "verified")) ?? [] : [];
  const statusUnconfirmed = statusObservation.state !== "current";
  const statusUnavailable = statusObservation.state === "retrying" || statusObservation.state === "unavailable";
  const statusCurrent = statusObservation.state === "current";
  const restoreEligible = statusCurrent && catalogChecked && verifiedBackups.some(candidate => candidate.name === selectedBackup)
    && !restoring && !starting && state !== "running" && restoreState !== "validating" && restoreState !== "running"
    && backupStatus?.available !== false;
  const refreshStatus = () => setObservationCycle((current) => current + 1);

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7">
      <SystemChrome tab="backup" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-medium">Supervisor backup</p>
              <p className="text-sm text-muted">Runs the existing local backup script and verifier.</p>
            </div>
            <Badge variant={statusUnavailable ? "fail" : stateTone}>
              {statusObservation.state === "checking" ? "Checking status" : statusUnavailable ? "Status unavailable" : backupStatus?.available === false ? "Unavailable" : stateLabel}
            </Badge>
          </div>
          <div className="mt-5 space-y-2 text-sm">
            <Row label="Source" value={dataRootInfo?.path ?? "Waiting for Supervisor"} />
            <Row label="Backup folder" value={backupStatus?.folder?.path || (backupStatus?.folder?.error ? "Unavailable" : "Checking folder…")} />
            <Button variant="outline" disabled={choosingFolder || starting || restoring || !statusCurrent || state==="running" || restoreState==="running" || restoreState==="validating"} onClick={()=>void chooseFolder()}>{choosingFolder?"Opening folder chooser…":"Choose Backup Folder…"}</Button>
            <p className="text-sm text-muted">Choose a folder or Desktop on this computer, then make it the default or use it once.</p>
            {backupStatus?.folder?.error && <p role="alert" className="text-sm text-destructive">{backupStatus.folder.error}</p>}
            <Row label="Excluded" value="Model folder, dependency folders, runtime, and temporary files" />
            <Row label="Runtime state" value="Opt in with --include-runtime" />
            <Row label="Restore" value="Supervisor confirmation · temporary only" />
            <Row label="Started" value={formatBackupTime(backupStatus?.startedAt ?? null)} />
            <Row label="Finished" value={formatBackupTime(backupStatus?.finishedAt ?? null)} />
            {backupStatus?.lastBackupFolder && <Row label="Last backup destination" value={backupStatus.lastBackupFolder} />}
            <Row label="Latest verified backup" value={backupStatus?.latestVerifiedBackup ?? "—"} />
            <Row
              label="Verification"
              value={backupStatus?.verification === "passed" ? "Manifest verified" : backupStatus?.verification === "failed" ? "Failed" : "Not run"}
              tone={backupStatus?.verification === "passed" ? "ready" : backupStatus?.verification === "failed" ? "fail" : "muted"}
            />
          </div>
          {backupStatus?.error ? <p className="mt-4 rounded-lg bg-fail/10 px-3 py-2 text-sm text-fail">{backupStatus.error}</p> : null}
          {statusUnconfirmed ? (
            <div className="mt-4 rounded-lg bg-warn/10 px-3 py-2 text-sm text-warn">
              <p>
                {statusObservation.state === "checking"
                  ? backupStatus
                    ? `${stateLabel} is the last confirmed backup state, not current confirmation. Checking current status…`
                    : "Checking backup status; no current state has been confirmed."
                  : backupStatus
                    ? `${stateLabel} is the last confirmed backup state, not current confirmation.`
                    : "Backup status is unavailable; no current state has been confirmed."}
                {statusObservation.state === "retrying"
                  ? " Retrying status…"
                  : statusObservation.state === "unavailable" ? " Automatic status retries are paused." : null}
              </p>
              {statusObservation.message ? <p className="mt-1 text-xs">{statusObservation.message}</p> : null}
              <Button className="mt-2" variant="outline" onClick={refreshStatus} disabled={statusObservation.state === "checking"}>Refresh status</Button>
            </div>
          ) : null}
          {catalogObservation && statusCurrent ? (
            <div className="mt-4 rounded-lg bg-panel px-3 py-2 text-sm">
              <p>{catalogObservation.state === "pending" ? "Checking backups…"
                : catalogObservation.state === "failed" ? "Backup list unavailable."
                : `Backups checked at ${formatBackupTime(catalogObservation.checkedAt)}.`}</p>
              {catalogObservation.message ? <p className="mt-1 text-xs text-muted">{catalogObservation.message}</p> : null}
              <Button className="mt-2" variant="outline" onClick={refreshStatus}>Refresh status</Button>
            </div>
          ) : null}
          {backupStatus?.verificationMessage && backupStatus.verification === "passed" ? <p className="mt-3 text-xs text-muted">{backupStatus.verificationMessage}</p> : null}
          <label className="mt-4 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={includeConfiguration} onChange={(event)=>setIncludeConfiguration(event.target.checked)} disabled={starting||state==='running'} className="mt-1" />
            <span>Include setup configuration<span className="block text-xs text-muted">Includes the selected setup settings without runtime files. Requires a compatible recovery version.</span></span>
          </label>
          <Button className="mt-5" onClick={() => void runBackup()} disabled={!statusCurrent || catalogObservation?.state === "pending" || starting || state === "running" || backupStatus?.available === false}>
            {starting || state === "running" ? "Running backup…" : "Run Backup"}
          </Button>
          <div className="mt-5 rounded-lg bg-panel px-4 py-3 text-sm">
            <p className="font-medium">Current source root</p>
            <p className="mt-1 break-all font-mono text-xs text-muted">{dataRootInfo?.path ?? "—"}</p>
            <p className="mt-2 text-xs text-subtle">
              {dataRootInfo?.usage ? `${formatBytes(dataRootInfo.usage.usedBytes)} used of ${formatBytes(dataRootInfo.usage.totalBytes)}` : "Filesystem usage unavailable"}
            </p>
          </div>
        </Panel>
        <Panel>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-medium">Restore to temporary folder</p>
              <p className="text-sm text-muted">High-risk action · the selected backup is verified again immediately before copying.</p>
            </div>
          </div>
          <div aria-label="Restore selection" className="mt-5 space-y-2 text-sm">
            <Row label="Selected backup" value={selectedBackup || "—"} />
            <p className="text-xs text-muted">Selecting a backup does not run a restore. Review it below to start a new temporary restore.</p>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <select
              aria-label="Backup to restore"
              className="h-10 min-w-0 flex-1 rounded-md border border-border bg-panel px-3 text-sm text-fg"
              value={selectedBackup}
              onChange={(event) => {
                autoSelectedBackup.current = null;
                setSelectedBackup(event.target.value);
              }}
              disabled={verifiedBackups.length === 0 || restoring || restoreState === "validating" || restoreState === "running"}
            >
              <option value="">Select verified backup</option>
              {verifiedBackups.map((candidate) => <option key={candidate.name} value={candidate.name}>{candidate.name}</option>)}
            </select>
            <Button
              variant="outline"
              onClick={() => { if (restoreEligible) setRestoreConfirmOpen(true); }}
              disabled={!restoreEligible}
            >
              Review restore
            </Button>
          </div>
          {verifiedBackups.length === 0 && catalogChecked && statusCurrent ? <p className="mt-3 text-xs text-subtle">No verified backups found in this folder.</p> : null}
          {backupStatus && restoreState !== "idle" ? (
            <section aria-label="Last restore" className="mt-5 border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">Last restore</p>
                <Badge variant={statusUnconfirmed ? "default" : restoreStateTone}>
                  {statusUnconfirmed ? `Last confirmed: ${restoreStateLabel}` : restoreStateLabel}
                </Badge>
              </div>
              <div className="mt-3 space-y-2 text-sm">
                <Row label="Backup used" value={backupStatus.restore.backupName ?? "Not recorded"} />
                <Row label="Verification" value={backupStatus.restore.verification === "passed" ? "Verified" : backupStatus.restore.verification === "failed" ? "Failed" : "Not run"} tone={backupStatus.restore.verification === "passed" ? "ready" : backupStatus.restore.verification === "failed" ? "fail" : "muted"} />
                <Row label="Started" value={formatBackupTime(backupStatus.restore.startedAt)} />
                <Row label="Finished" value={formatBackupTime(backupStatus.restore.finishedAt)} />
                <Row label="Temporary result" value={backupStatus.restore.temporaryPath ?? "—"} />
              </div>
              {backupStatus.restore.error ? <p className="mt-3 rounded-lg bg-fail/10 px-3 py-2 text-sm text-fail">{backupStatus.restore.error}</p> : null}
              {backupStatus.restore.verificationMessage ? <p className="mt-3 text-xs text-muted">{backupStatus.restore.verificationMessage}</p> : null}
            </section>
          ) : statusCurrent ? <p className="mt-5 text-sm text-muted">No restore has been recorded.</p> : null}
          <p className="mt-4 text-xs text-subtle">The existing restore script stages data under a new temporary folder and never overwrites live <span className="font-mono">~/ZeroOS</span>.</p>
        </Panel>
        <Panel>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-medium">Verified commands</p>
              <p className="text-sm text-muted">Run these from the zeroOS source folder.</p>
            </div>
            <Badge variant="default">CLI</Badge>
          </div>
          <div className="mt-5 space-y-3 font-mono text-xs text-muted">
            <p className="rounded-lg bg-panel px-3 py-2.5">./scripts/backup-zeroos-data.sh</p>
            <p className="rounded-lg bg-panel px-3 py-2.5">./scripts/verify-zeroos-data-backup.sh /path/to/backup</p>
          </div>
          <p className="mt-5 text-sm text-muted">
            The Supervisor actions show state from the existing scripts; they do not fabricate percentage progress. Restore remains separate from Recovery and never overwrites the live data root.
          </p>
        </Panel>
      </div>
      <Dialog open={restoreConfirmOpen} onOpenChange={setRestoreConfirmOpen}>
        <DialogContent>
          <DialogTitle>Confirm temporary restore</DialogTitle>
          <p className="mt-3 text-sm text-muted">You are asking Supervisor to validate and copy <span className="font-mono text-fg">{selectedBackup}</span> into a new temporary folder.</p>
          <p className="mt-3 text-sm text-muted">This is a high-risk data operation. The Admin must confirm immediately before execution. No live data is replaced.</p>
          <div className="mt-5 flex justify-end gap-2">
            <p className="text-sm text-muted">When requested, bring the zeroOS controller forward, authenticate and Apply the exact temporary restore.</p>
            <Button variant="outline" onClick={() => setRestoreConfirmOpen(false)} disabled={restoring}>Cancel</Button>
            <Button onClick={() => void runRestore()} disabled={!restoreEligible}>{restoring ? "Processing…" : "Restore to temporary folder"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
