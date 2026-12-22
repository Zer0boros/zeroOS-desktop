"use client";

import { backupOperationMessage, imageFailureMessage, temporaryRestoreMessage } from "../../../../shared/contracts/lifecycleAudit";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  RefreshCw
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getLifecycleAudit, type LifecycleAuditEvent } from "@/lib/zeroos/lifecycleApi";
import { getSystemLogs, type SystemLogEntry } from "@/lib/zeroos/logsApi";
import { knownLogLocation } from "@/lib/zeroos/logLocation";
import { PageHeader, Panel } from "../primitives";

type ObservationPhase = "loading" | "current" | "refreshing" | "unavailable" | "stale";

type LogsObservation<Entry> = {
  phase: ObservationPhase;
  data: Entry[] | null;
  error: string;
  completedAt: string | null;
};

const LOGS_OBSERVATION_TIMEOUT_MS = 8_000;

function initialObservation<Entry>(): LogsObservation<Entry> {
  return { phase: "loading", data: null, error: "", completedAt: null };
}

function completedAtLabel(value: string | null) {
  return value ? new Date(value).toLocaleString() : "Unavailable";
}

export function LogsView() {
  const [logsObservation, setLogsObservation] = useState<LogsObservation<SystemLogEntry>>(() => initialObservation());
  const [auditObservation, setAuditObservation] = useState<LogsObservation<LifecycleAuditEvent>>(() => initialObservation());
  const activeRef = useRef({ logs: false, audit: false });
  const sequenceRef = useRef({ logs: 0, audit: 0 });
  const controllersRef = useRef<{ logs: AbortController | null; audit: AbortController | null }>({ logs: null, audit: null });
  const disposedRef = useRef(false);

  const observeLogs = useCallback(() => {
    if (disposedRef.current || activeRef.current.logs) return;
    activeRef.current.logs = true;
    const sequence = ++sequenceRef.current.logs;
    const controller = new AbortController();
    controllersRef.current.logs = controller;
    setLogsObservation((current) => ({
      ...current,
      phase: current.data === null ? "loading" : "refreshing",
      error: "",
    }));
    void getSystemLogs({ signal: controller.signal, timeoutMs: LOGS_OBSERVATION_TIMEOUT_MS })
      .then((data) => {
        if (disposedRef.current || sequence !== sequenceRef.current.logs) return;
        setLogsObservation({ phase: "current", data, error: "", completedAt: new Date().toISOString() });
      })
      .catch((error) => {
        if (disposedRef.current || sequence !== sequenceRef.current.logs) return;
        setLogsObservation((current) => ({
          ...current,
          phase: current.data === null ? "unavailable" : "stale",
          error: error instanceof Error ? error.message : "Supervisor events unavailable",
        }));
      })
      .finally(() => {
        if (sequence !== sequenceRef.current.logs) return;
        activeRef.current.logs = false;
        if (controllersRef.current.logs === controller) controllersRef.current.logs = null;
      });
  }, []);

  const observeAudit = useCallback(() => {
    if (disposedRef.current || activeRef.current.audit) return;
    activeRef.current.audit = true;
    const sequence = ++sequenceRef.current.audit;
    const controller = new AbortController();
    controllersRef.current.audit = controller;
    setAuditObservation((current) => ({
      ...current,
      phase: current.data === null ? "loading" : "refreshing",
      error: "",
    }));
    void getLifecycleAudit({ signal: controller.signal, timeoutMs: LOGS_OBSERVATION_TIMEOUT_MS })
      .then((result) => {
        if (disposedRef.current || sequence !== sequenceRef.current.audit) return;
        setAuditObservation({ phase: "current", data: result.data, error: "", completedAt: new Date().toISOString() });
      })
      .catch((error) => {
        if (disposedRef.current || sequence !== sequenceRef.current.audit) return;
        setAuditObservation((current) => ({
          ...current,
          phase: current.data === null ? "unavailable" : "stale",
          error: error instanceof Error ? error.message : "Local operation activity records unavailable",
        }));
      })
      .finally(() => {
        if (sequence !== sequenceRef.current.audit) return;
        activeRef.current.audit = false;
        if (controllersRef.current.audit === controller) controllersRef.current.audit = null;
      });
  }, []);

  const refreshLogs = useCallback(() => {
    observeAudit();
    observeLogs();
  }, [observeAudit, observeLogs]);

  useEffect(() => {
    const active = activeRef.current;
    const sequences = sequenceRef.current;
    const controllers = controllersRef.current;
    disposedRef.current = false;
    refreshLogs();
    return () => {
      disposedRef.current = true;
      sequences.logs += 1;
      sequences.audit += 1;
      controllers.logs?.abort();
      controllers.audit?.abort();
      controllers.logs = null;
      controllers.audit = null;
      active.logs = false;
      active.audit = false;
    };
  }, [refreshLogs]);

  const logs = logsObservation.data ?? [];
  const audit = auditObservation.data ?? [];
  const observing = logsObservation.phase === "loading" || logsObservation.phase === "refreshing"
    || auditObservation.phase === "loading" || auditObservation.phase === "refreshing";

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7">
      <PageHeader
        title="Logs"
        hint="Recorded local events."
      />
      <p className="mb-4 text-xs text-subtle">
        Coverage: Supervisor recovery and terminal lifecycle events, explicit model load/unload records, recorded Image inference failures, terminal Backup creation operations and temporary Restore qualification operations. Counts describe each returned source window, not all incidents.
      </p>
      <Panel className="mb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-medium">Local operation activity</p>
            <p className="mt-1 text-xs text-subtle">Model load/unload, Image inference failure, terminal Backup and temporary Restore operation records · {knownLogLocation("lifecycleAuditPath")}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={observing} onClick={refreshLogs}>
              <RefreshCw className={cn("mr-2 h-3.5 w-3.5", observing && "animate-spin")} />
              Refresh logs
            </Button>
            <Badge variant="default">Local audit</Badge>
          </div>
        </div>
        {auditObservation.phase === "loading" ? <p className="mt-3 text-sm text-muted">Loading local operation activity records…</p> : null}
        {auditObservation.phase === "unavailable" ? (
          <div className="mt-3">
            <p className="text-sm text-fail">Local operation activity records unavailable.</p>
            <p className="mt-1 text-xs text-muted">{auditObservation.error}</p>
          </div>
        ) : null}
        {auditObservation.phase === "refreshing" ? (
          <p className="mt-3 text-sm text-muted">Refreshing previously observed local operation activity records…</p>
        ) : null}
        {auditObservation.phase === "current" ? (
          <div className="mt-3 text-xs text-subtle">
            <p>Current local operation activity snapshot · {audit.length} returned local operation activity {audit.length === 1 ? "record" : "records"}.</p>
            <p className="mt-1">Last successful read completed in this browser: {completedAtLabel(auditObservation.completedAt)}.</p>
          </div>
        ) : null}
        {auditObservation.phase === "stale" ? (
          <div className="mt-3">
            <p className="text-sm text-warn">Last-confirmed local operation activity records · the latest read failed; displayed records are not current confirmation.</p>
            <p className="mt-1 text-xs text-muted">{auditObservation.error}</p>
            <p className="mt-1 text-xs text-subtle">Last successful read completed in this browser: {completedAtLabel(auditObservation.completedAt)}.</p>
          </div>
        ) : null}
        {auditObservation.phase === "current" && audit.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No local operation activity records were returned by this read. This returned source window is not a complete incident history.</p>
        ) : null}
        {auditObservation.phase === "stale" && audit.length === 0 ? (
          <p className="mt-3 text-sm text-muted">The last successful read returned no local operation activity records; current results are unavailable.</p>
        ) : null}
        {audit.length > 0 ? (
          <div className="mt-3 space-y-2">
            {audit.map((event, index) => (
              <div key={`${event.at}-${(event.kind === "temporary_restore_operation" || event.kind === "image_inference_failure" || event.kind === "backup_operation" ? event.eventId : `${event.capability}-${event.action}`)}-${index}`} className="rounded-lg bg-panel px-3 py-2">
                <p className="text-[11px] tabular-nums text-subtle">{event.at} · {event.durationMs} ms</p>
                <p className="mt-1 text-sm text-fg">{event.kind === "temporary_restore_operation" ? temporaryRestoreMessage(event) : event.kind === "backup_operation" ? backupOperationMessage(event) : event.kind === "image_inference_failure" ? imageFailureMessage(event) : event.message}</p>
                <p className="mt-1 text-xs text-muted">{event.outcome}{event.kind === "temporary_restore_operation" || event.kind === "image_inference_failure" || event.kind === "backup_operation" || event.resident === null ? "" : event.resident ? " · resident" : " · released"}</p>
              </div>
            ))}
          </div>
        ) : null}
      </Panel>
      <Panel padded={false}>
        <div className="border-b border-border px-4 py-3">
          <p className="font-medium">Supervisor events</p>
          <p className="mt-1 text-xs text-subtle">Persisted recovery and terminal lifecycle events · {knownLogLocation("recoveryLogPath")}</p>
          {logsObservation.phase === "loading" ? <p className="mt-2 text-sm text-muted">Loading Supervisor events…</p> : null}
          {logsObservation.phase === "unavailable" ? (
            <div className="mt-2">
              <p className="text-sm text-fail">Supervisor events unavailable.</p>
              <p className="mt-1 text-xs text-muted">{logsObservation.error}</p>
            </div>
          ) : null}
          {logsObservation.phase === "refreshing" ? (
            <p className="mt-2 text-sm text-muted">Refreshing previously observed Supervisor events…</p>
          ) : null}
          {logsObservation.phase === "current" ? (
            <div className="mt-2 text-xs text-subtle">
              <p>Current Supervisor event snapshot · {logs.length} returned Supervisor {logs.length === 1 ? "record" : "records"}.</p>
              <p className="mt-1">Last successful read completed in this browser: {completedAtLabel(logsObservation.completedAt)}.</p>
            </div>
          ) : null}
          {logsObservation.phase === "stale" ? (
            <div className="mt-2">
              <p className="text-sm text-warn">Last-confirmed Supervisor records · the latest read failed; displayed records are not current confirmation.</p>
              <p className="mt-1 text-xs text-muted">{logsObservation.error}</p>
              <p className="mt-1 text-xs text-subtle">Last successful read completed in this browser: {completedAtLabel(logsObservation.completedAt)}.</p>
            </div>
          ) : null}
          {logsObservation.phase === "current" && logs.length === 0 ? (
            <p className="mt-2 text-sm text-muted">No Supervisor events were returned by this read. This returned source window is not a complete incident history.</p>
          ) : null}
          {logsObservation.phase === "stale" && logs.length === 0 ? (
            <p className="mt-2 text-sm text-muted">The last successful read returned no Supervisor events; current results are unavailable.</p>
          ) : null}
        </div>
        <div className="grid grid-cols-[90px_110px_70px_1fr] gap-2 border-b border-border px-4 py-2 text-[10px] tracking-[0.12em] text-subtle uppercase">
          <span>Time</span>
          <span>Source</span>
          <span>Level</span>
          <span>Message</span>
        </div>
        {logs.map((l) => (
          <div
            key={l.id}
            className={cn(
              "grid grid-cols-[90px_110px_70px_1fr] gap-2 px-4 py-2.5 font-mono text-[11px]",
              l.level === "ERROR" && "bg-fail/10",
              l.level === "WARN" && "bg-warn/5",
            )}
          >
            <span className="text-subtle">{l.at}</span>
            <span className="text-accent">{l.source}</span>
            <span className={l.level === "ERROR" ? "text-fail" : l.level === "WARN" ? "text-warn" : "text-ready"}>
              {l.level}
            </span>
            <span>{l.message}</span>
          </div>
        ))}
      </Panel>
    </div>
  );
}
