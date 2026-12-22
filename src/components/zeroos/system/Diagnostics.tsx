"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useZeroOS } from "@/lib/zeroos/store";
import { getSupervisorStatus, type SupervisorStage, type SupervisorStatus } from "@/lib/zeroos/lifecycleApi";
import { aiRuntimeApi } from "@/lib/zeroos/aiRuntimeApi";
import { Panel } from "../primitives";
import { SystemChrome, currentObservation, failedObservation, observationLabel, type SourceObservation } from "./shared";

type Condition = { id: string; title: string; observed: string; cause: string | null; impact: string; stage?: SupervisorStage; retryImage?: boolean };

function imageDiagnosticEligible(status: SupervisorStatus | null): boolean {
  return status?.acceptingAIRequests === true
    && status.runtime?.state === "ready"
    && status.runtime.imageAvailable === false;
}

function observedConditions(status: SupervisorStatus): Condition[] {
  const conditions: Condition[] = [];
  const recovery = status.recovery;
  if (recovery && recovery.state !== "idle") conditions.push({
    id: "Recovery", title: "Supervisor recovery",
    observed: `Supervisor reports recovery ${recovery.state}${Number.isFinite(recovery.progress) ? ` · ${recovery.progress}%` : ""}.`,
    cause: recovery.reason || recovery.checks.find((check) => check.state === "failed")?.message || null,
    impact: "Recovery may affect the local service; other subsystem outcomes are not established here.",
  });
  for (const stage of status.bootStages ?? []) {
    if (stage.state !== "failed") continue;
    if (stage.name === "AI runtime" && status.runtime?.state === "error") continue;
    conditions.push({ id: stage.name, title: `${stage.name} startup stage`, observed: "Supervisor reports this startup stage failed.",
      cause: stage.message || null, impact: "The effect on other capabilities is not established by the stage record.", stage });
  }
  if (status.runtime?.state === "error") conditions.push({
    id: "AI runtime", title: "AI runtime", observed: "Supervisor reports a local AI runtime error.",
    cause: status.runtime.error || status.runtime.diagnostic || null,
    impact: "Local AI runtime operation may be affected; other subsystems are not assessed here.",
  });
  if (imageDiagnosticEligible(status)) conditions.push({
    id: "Image Generation", title: "Image Generation", observed: "Image unavailable in Supervisor runtime status.",
    cause: null,
    impact: "Other capabilities not assessed here.", retryImage: true,
  });
  return conditions;
}

export function DiagnosticsView() {
  const selected = useZeroOS((s) => s.selectedDiag);
  const selectDiag = useZeroOS((s) => s.selectDiag);
  const setNav = useZeroOS((s) => s.setNav);
  const [supervisorObservation, setSupervisorObservation] = useState<SourceObservation<SupervisorStatus>>({ data: null, phase: "loading", completedAt: null });
  const latestObservation = useRef<SourceObservation<SupervisorStatus> | null>(supervisorObservation);
  const [retryingImage, setRetryingImage] = useState(false);
  const retryInFlight = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await getSupervisorStatus();
        if (!cancelled) {
          const observation = currentObservation(next);
          latestObservation.current = observation;
          setSupervisorObservation(observation);
        }
      } catch {
        if (!cancelled && latestObservation.current) {
          const observation = failedObservation(latestObservation.current);
          latestObservation.current = observation;
          setSupervisorObservation(observation);
        }
      }
      if (!cancelled) timer = window.setTimeout(poll, 2_000);
    };
    void poll();
    return () => { cancelled = true; latestObservation.current = null; if (timer) window.clearTimeout(timer); };
  }, []);

  const status = supervisorObservation.data;
  const conditions = status ? observedConditions(status) : [];
  const current = conditions.find((item) => item.id === selected)
    ?? (selected === "Supervisor" ? conditions.find((item) => item.id === "Recovery") : undefined);
  const observationCurrent = supervisorObservation.phase === "current";
  const neutralCopy = supervisorObservation.phase === "loading"
    ? "No diagnostic observation yet; waiting for Supervisor status."
    : supervisorObservation.phase === "unavailable"
      ? "Supervisor status unavailable before any successful read. No diagnostic conclusion is available."
      : supervisorObservation.phase === "stale"
        ? "No condition was recorded in the last-confirmed observation; current diagnostic state is unknown."
        : "No active diagnostic condition is selected from the latest available observation. This does not assess every subsystem.";

  async function retryImage() {
    const latest = latestObservation.current;
    if (retryInFlight.current || latest?.phase !== "current" || !imageDiagnosticEligible(latest.data)) return;
    retryInFlight.current = true;
    setRetryingImage(true);
    try {
      const nextRuntime = await aiRuntimeApi.control("image", "load");
      useZeroOS.setState({ imageAvailable: nextRuntime.imageAvailable });
      if (nextRuntime.imageAvailable) toast.success("Image Generation loaded. Waiting for the next Supervisor status observation.");
      else toast.error("Image Generation remains unavailable in the returned runtime status.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Image Generation could not be loaded.");
    } finally {
      retryInFlight.current = false;
      setRetryingImage(false);
    }
  }

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7">
      <SystemChrome tab="diagnostics" />
      <Panel>
        <p className="font-medium">Diagnostics</p>
        <p className="mt-1 text-sm text-muted">Observed failures, recovery evidence and existing actions.</p>
        <p className="mt-2 text-xs text-muted">{observationLabel("Supervisor", supervisorObservation)}</p>
        {status ? <p className="mt-1 text-xs text-muted">Supervisor lifecycle in this observation: {status.lifecycle}</p> : null}
        {supervisorObservation.phase === "loading" ? <p className="mt-3 text-sm">Waiting for Supervisor observation.</p> : null}
        {supervisorObservation.phase === "unavailable" ? <p className="mt-3 text-sm">Supervisor status unavailable; no current diagnostic conclusion is possible.</p> : null}
        {supervisorObservation.phase === "stale" ? <p className="mt-3 text-sm">Supervisor status unavailable. Conditions below are last-confirmed, not current.</p> : null}
      </Panel>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel>
          <p className="font-medium">Observed conditions</p>
          {conditions.length === 0 ? <p className="mt-3 text-sm text-muted">{neutralCopy}</p> : (
            <div className="mt-3 space-y-2">{conditions.map((item) => (
              <button key={item.id} type="button" aria-pressed={selected === item.id} data-selected={selected === item.id} onClick={() => selectDiag(item.id)} className="zero-action-row block w-full rounded-md border border-border px-3 py-2 text-left text-sm">{item.title} · {item.observed}</button>
            ))}</div>
          )}
          <details className="mt-4 text-sm text-muted">
            <summary className="cursor-pointer">Startup transition evidence</summary>
            <p className="mt-2 text-xs">These stage outcomes describe the reported transition, not comprehensive current health.</p>
            {(status?.bootStages ?? []).map((stage) => <p key={stage.name} className="mt-1 text-xs">{stage.name} · {stage.state === "optional" ? "not required" : stage.state} · {stage.message}</p>)}
          </details>
        </Panel>
        <Panel>
          {current ? <>
            <p className="font-medium">{current.title}</p>
            <Badge variant={!observationCurrent ? "default" : current.id === "Recovery" && status?.recovery.state === "complete" ? "ready" : "fail"}>{observationCurrent ? "Observed condition" : "Last-confirmed condition"}</Badge>
            <p className="mt-3 text-sm">{current.observed}</p>
            <p className="mt-3 text-xs text-muted">Source and time: {observationLabel("Supervisor", supervisorObservation)}</p>
            <p className="mt-4 text-xs font-medium uppercase">What is known about why</p>
            <p className="mt-1 text-sm">{current.cause ? `Reported cause or diagnostic: ${current.cause}` : "Cause not established by this observation."}</p>
            <p className="mt-4 text-xs font-medium uppercase">Affected function</p>
            <p className="mt-1 text-sm">{current.impact}</p>
            {current.id === "Recovery" && status?.recovery ? <div className="mt-4">
              <p className="text-xs font-medium uppercase">Recovery checks</p>
              {status.recovery.checks.length === 0 ? <p className="mt-1 text-sm">No check result reported in this observation.</p> : status.recovery.checks.map((check) => <p key={check.name} className="mt-1 text-sm">{check.name} · {check.state} · {check.message}</p>)}
            </div> : null}
            {current.retryImage && observationCurrent ? <Button className="mt-5" size="sm" disabled={retryingImage} onClick={() => void retryImage()}>{retryingImage ? "Loading Image Generation…" : "Retry Image Generation"}</Button> : null}
          </> : <p className="text-sm text-muted">{neutralCopy}</p>}
          <div className="mt-5 flex flex-wrap gap-3 border-t border-border pt-4">
            <button type="button" className="zero-action-row text-sm font-medium text-accent hover:underline" onClick={() => setNav("logs")}>View recorded events in Logs</button>
            <button type="button" className="zero-action-row text-sm font-medium text-accent hover:underline" onClick={() => setNav("backup")}>Backup & Recovery →</button>
          </div>
          <p className="mt-2 text-xs text-muted">Logs and Backup & Recovery report their own observation availability; missing records are not proof of health.</p>
        </Panel>
      </div>
    </div>
  );
}
