"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Check, Circle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import {
  BOOT_HINTS,
  BOOT_STAGES_LIST,
  useZeroOS,
} from "@/lib/zeroos/store";
import { DEFAULT_NAV, presentationAccess } from "@/lib/zeroos/nav";
import {
  getSupervisorStatus,
  startSupervisor,
  type SupervisorStatus,
} from "@/lib/zeroos/lifecycleApi";
import { residencyFromRuntime } from "@/lib/zeroos/runtimeResidency";
import { startupStageLabel, useReadyArtworkExit } from "./primitives";
import { Mark } from "./Mark";
import { AppearanceSelector } from "./AppearanceSelector";
import { PendingPhoneSetup } from "./PendingPhoneSetup";
import { OffNetworkSetup } from "./OffNetworkSetup";

function bootIsReady() {
  const { lifecycle } = useZeroOS.getState();
  return lifecycle === "ready" || lifecycle === "active";
}

export function BootScreen({accessChecking = false}: {accessChecking?: boolean} = {}) {
  const artwork = useRef<HTMLDivElement>(null);
  const lifecycle = useZeroOS((s) => s.lifecycle);
  const lifecycleRequest = useZeroOS((s) => s.lifecycleRequest);
  const start = useZeroOS((s) => s.start);
  const access = useZeroOS((s) => s.access);
  // Administration presentation; `access` stays the content partition for DEFAULT_NAV.
  const level = useZeroOS((s) => presentationAccess(s.access, s.localSeat));

  const [boot, setBootState] = useState<SupervisorStatus | null>(null);
  // Cache the exact display snapshot before the external store can unmount this view.
  // The existing effect still owns status handling, polling and every authority write.
  const finalArtwork = useRef<SupervisorStatus | null>(null);
  const setBoot = useEffectEvent((status: SupervisorStatus | null) => {
    finalArtwork.current = status;
    setBootState(status);
  });
  useReadyArtworkExit(artwork, bootIsReady, finalArtwork);
  const sessionRef = useRef(false);
  const openedStartupChatRef = useRef(false);
  const startupVisible = lifecycle === "starting" || lifecycleRequest === "start";

  useEffect(() => {
    if (!startupVisible || sessionRef.current) return;

    sessionRef.current = true;
    let cancelled = false;
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => window.setTimeout(resolve, ms));

    const sync = (status: SupervisorStatus) => {
      if (cancelled) return;
      setBoot(status);

      if (status.lifecycle === "startup_failed") {
        useZeroOS.setState({
          lifecycle: "startup_failed",
          lifecycleRequest: null,
          bootIndex: status.bootIndex,
        });
        return;
      }

      if (status.lifecycle === "recovery") {
        useZeroOS.setState({
          lifecycle: "recovery",
          lifecycleRequest: null,
          capability: "auto",
          reasoningChats: {},
          reasoningLastActivityAt: 0,
          bootIndex: status.bootIndex,
          recoveryPct: status.recovery.progress,
          nav: presentationAccess(access, useZeroOS.getState().localSeat) === "admin" ? "recovery" : "chat",
          residency: {
            main: "off",
            reasoning: "off",
            coding: "off",
            image: "off",
            vision: "off",
            video: "off",
          },
        });
        return;
      }

      if (status.lifecycle === "off") {
        useZeroOS.setState({
          lifecycle: "off",
          lifecycleRequest: null,
          capability: "auto",
          reasoningChats: {},
          reasoningLastActivityAt: 0,
          bootIndex: -1,
          ...(useZeroOS.getState().nav === "recovery" ? { nav: DEFAULT_NAV[access] } : {}),
          residency: {
            main: "off",
            reasoning: "off",
            coding: "off",
            image: "off",
            vision: "off",
            video: "off",
          },
        });
        return;
      }

      if (status.lifecycle === "ready" || status.lifecycle === "active") {
        if (!openedStartupChatRef.current) {
          openedStartupChatRef.current = true;
          useZeroOS.getState().newConversation();
        }
        useZeroOS.setState({
          lifecycle: status.lifecycle,
          lifecycleRequest: null,
          imageAvailable: status.runtime.imageAvailable ?? null,
          bootIndex: status.bootIndex,
          ...(useZeroOS.getState().nav === "recovery" ? { nav: DEFAULT_NAV[access] } : {}),
          residency: residencyFromRuntime(status.runtime),
        });
        return;
      }

      useZeroOS.setState({
        lifecycle: "starting",
        lifecycleRequest: null,
        bootIndex: Math.max(0, status.bootIndex + 1),
      });
    };

    const run = async () => {
      try {
        // Idempotent: on a browser refresh this simply returns the already-running transition.
        sync(await startSupervisor());

        while (!cancelled) {
          await sleep(250);
          if (cancelled) break;

          const status = await getSupervisorStatus();
          sync(status);

          if (
            status.lifecycle === "ready" ||
            status.lifecycle === "active" ||
            status.lifecycle === "startup_failed" ||
            status.lifecycle === "recovery" ||
            status.lifecycle === "off"
          ) {
            break;
          }
        }
      } catch {
        if (!cancelled) {
          useZeroOS.setState({ lifecycleRequest: null });
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      sessionRef.current = false;
    };
  }, [access, start, startupVisible]);

  useEffect(() => {
    if ((lifecycle === "off" || lifecycle === "startup_failed") && lifecycleRequest !== "start") {
      sessionRef.current = false;
      setBoot(null);
    }
  }, [lifecycle, lifecycleRequest]);

  if (lifecycle === "startup_failed" && level !== "admin") {
    return null;
  }

  if ((lifecycle === "off" || lifecycle === "startup_failed") && lifecycleRequest !== "start") {
    const failed = lifecycle === "startup_failed";
    return (
      <OffNetworkSetup><div ref={artwork} inert={accessChecking || undefined} aria-busy={accessChecking || undefined} className={cn("zero-lifecycle zero-ceremony relative flex min-h-dvh flex-col items-center justify-center bg-bg px-6", !failed && "zero-off")}>
        <div className="zero-off-card flex w-full max-w-sm flex-col items-center text-center">
          <Mark variant="normal" className="zero-lifecycle-mark mb-4 size-[118px]" />
          <p className={cn("zero-off-pill", failed && "text-fail")}>
            {failed ? "Startup failed" : "OFF"}
          </p>
          {failed ? (
            <>
              <h1 className="text-2xl font-semibold tracking-tight">Startup stopped.</h1>
              <p className="mt-3 text-sm text-muted">The Supervisor stopped startup and unloaded the AI runtime.</p>
            </>
          ) : null}
          {level === "admin" ? (
            <Button className={cn("zero-start text-fg", failed && "mt-6")} onClick={start}>
              {failed ? "Retry startup" : "Start zeroOS"}
            </Button>
          ) : (
            <p className="mt-3 text-sm text-muted">Waiting for the administrator to start zeroOS.</p>
          )}
          {!failed && level === 'admin' ? <PendingPhoneSetup /> : null}
          {failed ? <p className="mt-4 text-xs text-subtle">Admin on this Mac can inspect the failed stage before retrying.</p> : null}
        </div>
        {!failed ? <AppearanceSelector initial /> : null}
      </div></OffNetworkSetup>
    );
  }

  return (
    <div ref={artwork} inert={accessChecking || undefined} aria-busy={accessChecking || undefined} data-boot-phase="starting" className="zero-lifecycle zero-ceremony relative flex min-h-dvh flex-col items-center justify-center bg-bg px-4 py-10">
      <BootChecklist boot={boot} />
    </div>
  );
}

export function BootChecklist({ boot }: { boot: Pick<SupervisorStatus, "bootStages" | "lifecycle" | "message"> | null }) {
  const statusMap = new Map(boot?.bootStages.map((stage) => [stage.name, stage]));
  const visibleStages = BOOT_STAGES_LIST.map((label) => statusMap.get(label));
  const readyCount = visibleStages.filter((stage) => stage?.state === "ready").length;
  const finishedCount = visibleStages.filter((stage) =>
    stage?.state === "ready" || stage?.state === "optional" || stage?.state === "waiting").length;
  const complete = boot?.lifecycle === "ready" || boot?.lifecycle === "active";
  const pct = complete ? 100 : Math.round((finishedCount / BOOT_STAGES_LIST.length) * 100);
  const currentStage = visibleStages.find((stage) => stage?.state === "running");

  return (
      <div className="zero-lifecycle-stack">
        <div className="zero-lifecycle-header">
          <Mark variant="working" className="zero-lifecycle-mark size-16" />
          <h1 data-boot-heading className="zero-lifecycle-status rounded-full bg-warn/15 px-3 py-1 text-[11px] font-medium tracking-wide text-warn uppercase">
            Starting zeroOS…
          </h1>
        </div>

        <Progress value={pct} className="zero-lifecycle-progress mt-5" />
        <div className="mt-2 flex items-center justify-between gap-3 text-xs">
          <span className="font-medium">Startup checklist</span>
          <span data-boot-ready-count className="text-accent">
            {readyCount} of {BOOT_STAGES_LIST.length} ready
          </span>
        </div>

        <ol className="zero-checklist zero-lifecycle-checklist">
          {BOOT_STAGES_LIST.map((label, i) => {
            const api = statusMap.get(label);
            const state = api?.state ?? "pending";

            const isDone = state === "ready";
            const isCurrent = state === "running";
            const isOptional = state === "optional";
            const isWaiting = state === "waiting";
            const isFailed = state === "failed";

            const detail = api?.message ?? BOOT_HINTS[i] ?? "Waiting";
            const rightLabel = startupStageLabel(state, detail);

            return (
              <li
                key={label}
                data-stage-name={label}
                data-stage-hint={BOOT_HINTS[i] ?? "Waiting"}
                className={cn(
                  "zero-stage-row rounded-lg",
                  isCurrent && "zero-stage-current bg-panel",
                )}
              >
                <span
                  className={cn(
                    "zero-stage-icon flex items-center justify-center rounded-full",
                    isDone && "bg-ready/15 text-ready",
                    isCurrent && "zero-stage-working bg-accent/15 text-accent",
                    isOptional && "bg-panel text-accent",
                    isWaiting && "bg-warn/15 text-warn",
                    isFailed && "bg-danger/15 text-danger",
                    !isDone &&
                      !isCurrent &&
                      !isOptional &&
                      !isWaiting &&
                      !isFailed &&
                      "bg-panel text-subtle",
                  )}
                >
                  {isDone ? (
                    <Check className="size-3.5" />
                  ) : isCurrent ? (
                    null
                  ) : isFailed ? (
                    <Circle className="size-3" />
                  ) : (
                    <span className="size-1.5 rounded-full bg-subtle" />
                  )}
                </span>

                <span className="zero-stage-copy min-w-0">
                  <span className="zero-stage-label block font-medium">{label}</span>
                  <span data-stage-detail className="zero-stage-detail block text-muted">
                    {detail}
                  </span>
                </span>

                <span data-stage-label className="zero-stage-state text-subtle">
                  {rightLabel}
                </span>
              </li>
            );
          })}
        </ol>

        {currentStage && !complete ? (
          <p data-boot-current-detail className="mt-4 text-center text-xs text-subtle">
            {boot?.message ?? `Checking ${currentStage.name}…`}
          </p>
        ) : null}
      </div>
  );
}
