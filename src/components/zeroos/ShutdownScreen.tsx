"use client";

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { STOP_HINTS, STOP_STAGES_LIST, useZeroOS } from "@/lib/zeroos/store";
import {
  getRuntimeAvailability,
  getSupervisorStatus,
  type SupervisorStage,
  type SupervisorStatus,
} from "@/lib/zeroos/lifecycleApi";
import { residencyFromRuntime } from "@/lib/zeroos/runtimeResidency";
import { studioAccess } from "@/lib/zeroos/studioAccess";
import { Mark } from "./Mark";
import { OffNetworkSetup } from "./OffNetworkSetup";

const SHUTDOWN_CONFIRMATION_TIMEOUT_MS = 90_000;
const SHUTDOWN_STATUS_RETRIES = 4;

type ObserverNotice = { kind: "unconfirmed"; detail: string } | { kind: "updates-ended" };

export function ShutdownScreen() {
  const lifecycle = useZeroOS((s) => s.lifecycle);
  const lifecycleRequest = useZeroOS((s) => s.lifecycleRequest);
  const handoff = useZeroOS((s) => s.shutdownHandoff);
  const issue = useZeroOS((s) => s.shutdownIssue);
  const stopIndex = useZeroOS((s) => s.stopIndex);
  const [shutdown, setShutdown] = useState<SupervisorStatus | null>(null);
  const [observerNotice, setObserverNotice] = useState<ObserverNotice | null>(null);
  const sessionRef = useRef(0);
  const shutdownVisible = lifecycle === "stopping" || lifecycleRequest === "stop";

  useEffect(() => {
    if (!shutdownVisible || issue) return;
    setObserverNotice(null);
    setShutdown(null);

    const session = sessionRef.current + 1;
    sessionRef.current = session;
    let cancelled = false;
    let expired = false;
    let settled = false;
    const mayShowDetails = () => {
      const access = studioAccess.get();
      return !access.enabled || access.phase === 'allowed' && access.admin === true;
    };
    let detailAllowed = mayShowDetails();
    const handoffGeneration = studioAccess.get().generation;
    let deadline: number | undefined;
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => window.setTimeout(resolve, ms));

    const ownsShutdown = () => {
      if (cancelled || expired || settled || sessionRef.current !== session) return false;
      const current = useZeroOS.getState();
      return !current.shutdownIssue && current.shutdownHandoff === handoff && (handoff
        ? current.lifecycleRequest === "stop"
        : current.lifecycle === "stopping" && current.lifecycleRequest !== "start");
    };

    const forgetDetails = () => {
      detailAllowed = false;
      setShutdown(null);
      useZeroOS.setState({stopIndex: -1});
    };
    const stopWatchingAccess = studioAccess.subscribe(() => {
      if (ownsShutdown()) forgetDetails();
    });

    const finishUnconfirmed = (detail: string, updatesEnded = false) => {
      if (!ownsShutdown()) return;
      settled = true;
      expired = true;
      if (deadline !== undefined) window.clearTimeout(deadline);
      if (handoff) useZeroOS.setState({
        lifecycleRequest: null, shutdownHandoff: undefined, shutdownIssue: { detail },
      });
      else setObserverNotice(updatesEnded ? { kind: "updates-ended" } : { kind: "unconfirmed", detail });
    };

    const sync = (status: SupervisorStatus | Awaited<ReturnType<typeof getRuntimeAvailability>>) => {
      if (!ownsShutdown()) return true;
      const detailed = "stopStages" in status;

      if (status.lifecycle === "off") {
        if (!detailed || !status.shutdownCompletedAt) {
          finishUnconfirmed("The Supervisor reported OFF without a clean-shutdown completion marker. Shutdown completion is unconfirmed.");
          return true;
        }
        settled = true;
        if (deadline !== undefined) window.clearTimeout(deadline);
        useZeroOS.setState({
          lifecycle: "off",
          lifecycleRequest: null,
          shutdownHandoff: undefined,
          capability: "auto",
          reasoningChats: {},
          reasoningLastActivityAt: 0,
          stopIndex: STOP_STAGES_LIST.length - 1,
          bootIndex: -1,
          residency: {
            main: "off",
            reasoning: "off",
            coding: "off",
            image: "off",
            vision: "off",
            video: "off",
          },
        });
        return true;
      }

      if (status.lifecycle === "recovery") {
        settled = true;
        if (deadline !== undefined) window.clearTimeout(deadline);
        useZeroOS.setState({
          lifecycle: "recovery",
          lifecycleRequest: null,
          shutdownHandoff: undefined,
          capability: "auto",
          reasoningChats: {},
          reasoningLastActivityAt: 0,
          ...(detailed && detailAllowed ? { stopIndex: status.stopIndex } : {}),
        });
        return true;
      }

      if (status.lifecycle !== "stopping") {
        // A window watching Restart follows the Supervisor back through startup.
        // A local Stop still waits for its own terminal result or confirmed OFF/Recovery.
        if (!handoff && ["starting", "ready", "active", "startup_failed"].includes(status.lifecycle)) {
          settled = true;
          if (deadline !== undefined) window.clearTimeout(deadline);
          useZeroOS.setState({
            lifecycle: status.lifecycle,
            ...(detailed ? { bootIndex: status.bootIndex, stopIndex: status.stopIndex } : {}),
            imageAvailable: status.runtime.imageAvailable ?? null,
            residency: residencyFromRuntime({ ...status.runtime, visionLoaded: status.runtime.visionLoaded === true, imageLoaded: status.runtime.imageLoaded === true }),
          });
          return true;
        }
        return false;
      }

      if (!detailed || !detailAllowed) return false;
      setShutdown(status);
      useZeroOS.setState({
        lifecycle: "stopping",
        stopIndex: Math.max(0, status.stopIndex + 1),
      });
      return false;
    };

    const run = async () => {
      deadline = window.setTimeout(() => {
        finishUnconfirmed("The Supervisor did not confirm OFF within 90 seconds. Shutdown completion is unconfirmed.");
      }, SHUTDOWN_CONFIRMATION_TIMEOUT_MS);

      let handoffFinished = !handoff;
      let failures = 0;
      const finishDisconnected = () => {
        if (!handoffFinished || failures < SHUTDOWN_STATUS_RETRIES) return false;
        finishUnconfirmed("The Supervisor control service disconnected before the browser received confirmed OFF. Shutdown may have completed, but this page cannot verify it.", true);
        return true;
      };

      if (handoff) void handoff
        .then((status) => {
          handoffFinished = true;
          if (handoffGeneration !== studioAccess.get().generation) detailAllowed = false;
          if (!sync(status)) finishDisconnected();
        })
        .catch((error: unknown) => {
          handoffFinished = true;
          if ((error as { status?: number })?.status === 409) {
            finishUnconfirmed(error instanceof Error ? error.message : 'Confirmed shutdown was refused.');
            return;
          }
          finishDisconnected();
        });

      while (ownsShutdown()) {
        await sleep(250);
        if (!ownsShutdown()) break;

        try {
          let status;
          const readingGeneration = studioAccess.get().generation;
          try {
            status = await getSupervisorStatus();
            if (readingGeneration !== studioAccess.get().generation) continue;
            detailAllowed = mayShowDetails();
          } catch (error) {
            if (readingGeneration !== studioAccess.get().generation) continue;
            if (!ownsShutdown() || ![401, 403].includes((error as {status?: number})?.status ?? 0)) throw error;
            // Drop earlier Admin data even if the restricted summary never answers.
            forgetDetails();
            if (handoff) throw error;
            status = await getRuntimeAvailability();
            if (readingGeneration !== studioAccess.get().generation) continue;
          }
          failures = 0;
          if (sync(status)) break;
        } catch {
          failures += 1;
          if (failures >= SHUTDOWN_STATUS_RETRIES && finishDisconnected()) {
            break;
          }
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      stopWatchingAccess();
      sessionRef.current += 1;
      if (deadline !== undefined) window.clearTimeout(deadline);
    };
  }, [shutdownVisible, handoff, issue]);

  const notice = !handoff && lifecycle === "stopping" ? observerNotice : null;
  if (!issue && notice?.kind === "updates-ended") {
    return (
      <div className="zero-lifecycle zero-ceremony relative flex min-h-dvh items-center justify-center bg-bg px-6">
        <div className="zero-panel w-full max-w-md rounded-2xl bg-elevated p-8 text-center" role="status" aria-live="polite">
          <Mark className="zero-lifecycle-mark mx-auto mb-6 size-14" />
          <h1 className="text-2xl font-semibold tracking-tight">This window stopped receiving shutdown updates.</h1>
          <p className="mt-2 text-sm text-muted">The zeroOS launcher on the Mac shows the shutdown result.</p>
        </div>
      </div>
    );
  }

  if (issue || notice?.kind === "unconfirmed") {
    return (
      <div className="zero-lifecycle zero-ceremony relative flex min-h-dvh items-center justify-center bg-bg px-6">
        <div className="zero-panel w-full max-w-md rounded-2xl bg-elevated p-8 text-center" role="status" aria-live="polite">
          <Mark className="zero-lifecycle-mark mx-auto mb-6 size-14" />
          <p className="mb-3 text-[11px] tracking-[0.14em] text-warn uppercase">
            Shutdown status unconfirmed
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">
            Shutdown completion unconfirmed.
          </h1>
          <p className="mt-2 text-sm text-muted">{issue?.detail ?? (notice?.kind === "unconfirmed" ? notice.detail : "")}</p>
          <p className="mt-5 text-xs text-subtle">
            Check the launcher output before starting zeroOS again.
          </p>
        </div>
      </div>
    );
  }

  if (lifecycle === "off" && lifecycleRequest !== "stop") {
    return (
      <OffNetworkSetup><div className="zero-lifecycle zero-ceremony zero-sealed relative flex min-h-dvh items-center justify-center bg-bg px-6">
        <div className="zero-lifecycle-stack text-center">
          <div className="zero-lifecycle-header">
            <Mark sealed className="zero-lifecycle-mark size-14" />
            <p className="zero-off-pill">OFF</p>
          </div>
          {/* Same approved stopped title as the phone (personal/ui/accessViews.ts STOPPED_TITLE). */}
          <div role="status" aria-live="polite">
            <h1 className="zero-sealed-heading">
              zeroOS has been stopped.
            </h1>
          </div>
          <details className="zero-sealed-details text-xs text-subtle">
            <summary>Shutdown details</summary>
            <p className="mt-3 text-muted">
              The MLX worker is stopped and the local model is no longer resident.
            </p>
            <p className="mt-3">
              Conversations, durable Memory and Continuity state are persisted under the zeroOS data root. External-volume unmounting is not implemented yet; macOS remains running.
            </p>
            <p className="mt-3">
              To use zeroOS again, launch zeroOS normally.
            </p>
          </details>
        </div>
      </div></OffNetworkSetup>
    );
  }

  const stages = shutdown?.stopStages ?? [];
  const stageMap = new Map<string, SupervisorStage>();
  for (const stage of stages) stageMap.set(stage.name, stage);

  const completed = stages.filter(
    (stage) =>
      stage.state === "ready" ||
      stage.state === "optional",
  ).length;

  const pct = Math.round((completed / STOP_STAGES_LIST.length) * 100);

  return (
    <div className="zero-lifecycle zero-ceremony zero-shutdown-entry relative flex min-h-dvh items-center justify-center bg-bg px-4 py-10">
      <div className="zero-lifecycle-stack">
        <div className="zero-lifecycle-header">
          <Mark variant="working" className="zero-lifecycle-mark size-16" />
          <h1 className="zero-lifecycle-status rounded-full bg-warn/15 px-3 py-1 text-[11px] font-medium text-warn uppercase">
            Shutting down zeroOS…
          </h1>
        </div>
        {handoff || shutdown ? <>
        <Progress value={pct} className="zero-lifecycle-progress mt-5" />
        <div className="mt-2 flex items-start justify-between gap-3 text-xs text-subtle">
          <span>Returning the AI runtime to OFF.</span>
          <span className="shrink-0 text-accent" role="status" aria-live="polite" aria-atomic="true">{completed} of {STOP_STAGES_LIST.length} complete</span>
        </div>

        <ol className="zero-checklist zero-lifecycle-checklist">
          {STOP_STAGES_LIST.map((label, i) => {
            const api = stageMap.get(label);
            const state = api?.state ?? (i < stopIndex ? "ready" : i === stopIndex ? "running" : "pending");
            const done = state === "ready";
            const current = state === "running";
            const optional = state === "optional";
            const waiting = state === "waiting";
            const failed = state === "failed";
            const detail = api?.message ?? STOP_HINTS[i];
            const knowledgeDegraded = state === "optional" && /Knowledge degraded/i.test(detail);
            const notRequired = state === "optional" && /No separate managed core-service child processes/i.test(detail);

            return (
              <li
                key={label}
                className={cn(
                  "zero-stage-row rounded-lg",
                  current && "zero-stage-current bg-panel",
                )}
              >
                <span
                  className={cn(
                    "zero-stage-icon flex items-center justify-center rounded-full",
                    done && "bg-ready/15 text-ready",
                    current && "zero-stage-working bg-accent/15 text-accent",
                    (optional || waiting) && "bg-panel text-accent",
                    failed && "bg-danger/15 text-danger",
                    !done && !current && !optional && !waiting && !failed && "bg-panel text-subtle",
                  )}
                >
                  {done ? (
                    <Check className="size-3.5" />
                  ) : current ? (
                    null
                  ) : (
                    <span className="size-1.5 rounded-full bg-subtle" />
                  )}
                </span>

                <span className="zero-stage-copy min-w-0">
                  <span className="zero-stage-label block font-medium">{label}</span>
                  <span className="zero-stage-detail block text-muted">{detail}</span>
                </span>

                <span className="zero-stage-state text-subtle">
                  {done ? "Done" : current ? "Working…" : knowledgeDegraded ? "Degraded" : notRequired ? "Not required" : optional ? "Optional" : waiting ? "Waiting" : failed ? "Failed" : "Queued"}
                </span>
              </li>
            );
          })}
        </ol>
        </> : <p role="status" aria-live="polite" className="mt-5 text-sm text-muted">Waiting for shutdown updates…</p>}
        <p className="mt-4 text-center text-xs text-subtle">
          The Supervisor owns this shutdown. The browser only reports progress.
        </p>
      </div>
    </div>
  );
}
