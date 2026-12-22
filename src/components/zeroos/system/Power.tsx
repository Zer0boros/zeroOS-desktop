"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useZeroOS } from "@/lib/zeroos/store";
import { recoverSupervisor, restartSupervisor } from "@/lib/zeroos/lifecycleApi";
import { residencyFromRuntime } from "@/lib/zeroos/runtimeResidency";
import { useShutdownHold } from "../useShutdownHold";
import { PageHeader, Panel } from "../primitives";

export function PowerView({ safetyOnly = false }: { safetyOnly?: boolean } = {}) {
  const lifecycle = useZeroOS((s) => s.lifecycle);
  const start = useZeroOS((s) => s.start);
  const beginStop = useZeroOS((s) => s.beginStop);
  const setNav = useZeroOS((s) => s.setNav);
  const bootIndex = useZeroOS((s) => s.bootIndex);
  const failed = !safetyOnly && lifecycle === "startup_failed";
  const running = lifecycle === "ready" || lifecycle === "active";
  const canStop = running || lifecycle === "recovery" || safetyOnly;
  const shutdownHold = useShutdownHold(canStop, beginStop);
  const [restartConfirmOpen, setRestartConfirmOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);

  async function enterRecovery() {
    try {
      const next = await recoverSupervisor();
      useZeroOS.setState({
        lifecycle: next.lifecycle,
        bootIndex: next.bootIndex,
        stopIndex: next.stopIndex,
        recoveryPct: next.recovery.progress,
        residency: residencyFromRuntime(next.runtime),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Recovery could not start.");
    }
  }

  async function restart() {
    setRestarting(true);
    try {
      const next = await restartSupervisor();
      useZeroOS.setState({
        lifecycle: next.lifecycle,
        bootIndex: next.bootIndex,
        stopIndex: next.stopIndex,
        recoveryPct: next.recovery.progress,
        imageAvailable: next.runtime.imageAvailable ?? null,
        residency: residencyFromRuntime({
          ...next.runtime,
          loaded: (next.lifecycle === "ready" || next.lifecycle === "active") && next.runtime.state === "ready" && next.runtime.loaded,
          visionLoaded: (next.lifecycle === "ready" || next.lifecycle === "active") && next.runtime.state === "ready" && next.runtime.visionLoaded,
          imageLoaded: (next.lifecycle === "ready" || next.lifecycle === "active") && next.runtime.state === "ready" && next.runtime.imageLoaded,
        }),
      });
      setRestartConfirmOpen(false);
      if (next.lifecycle === "ready" || next.lifecycle === "active") toast.success("zeroOS restarted cleanly.");
      else toast.error(`Restart ended in ${next.lifecycle}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Restart could not complete.");
    } finally {
      setRestarting(false);
    }
  }

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7">
      <PageHeader title="Power" hint="Start and shut down zeroOS. This computer stays running." />
      {failed ? (
        <div className="mb-4 rounded-xl bg-fail/10 p-5 ring-1 ring-fail/30">
          <Badge variant="fail">Startup failed · Checkpoint {Math.max(1, bootIndex + 1)} of 9</Badge>
          <h2 className="mt-3 text-2xl font-semibold">Startup stopped at local state.</h2>
          <p className="mt-1 text-sm text-muted">
            Other people currently see that zeroOS is temporarily unavailable. No technical details are shown to them.
          </p>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            <Panel>
              <p className="font-medium">What failed</p>
              <p className="mt-2 text-sm text-muted">Local workspace could not be opened. Main Assistant and Reasoning were not started.</p>
            </Panel>
            <Panel>
              <p className="font-medium">Why</p>
              <p className="mt-2 text-sm text-muted">The previous session did not close cleanly.</p>
            </Panel>
            <Panel>
              <p className="font-medium">What to do next</p>
              <p className="mt-2 text-sm text-muted">Enter Recovery to verify state, then retry startup. Nothing has been deleted.</p>
            </Panel>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="destructive" size="sm" onClick={start}>
              Retry Startup
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setNav("diagnostics")}>
              Open Diagnostics
            </Button>
            <Button variant="outline" size="sm" onClick={() => void enterRecovery()}>
              Enter Recovery
            </Button>
          </div>
        </div>
      ) : (
        <Panel className="max-w-xl">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="font-medium">Lifecycle</p>
              <p className="text-sm text-muted">
                {safetyOnly ? "Content access is paused. Safety Stop is still available through the Supervisor." : running ? "zeroOS is running. Restart or shut down through the Supervisor." : `Current state: ${safetyOnly ? "ACCESS RECOVERY" : lifecycle.toUpperCase()}`}
              </p>
            </div>
            <Badge variant={lifecycle === "ready" ? "ready" : lifecycle === "active" ? "active" : "default"}>
              {safetyOnly ? "ACCESS RECOVERY" : lifecycle.toUpperCase()}
            </Badge>
          </div>
          <div className="mt-5 flex gap-2">
            {safetyOnly ? null : running ? (
              <Button size="sm" onClick={() => setRestartConfirmOpen(true)} disabled={restarting}>
                {restarting ? "Restarting…" : "Restart zeroOS"}
              </Button>
            ) : (
              <Button size="sm" onClick={start} disabled={lifecycle === "starting" || lifecycle === "stopping" || lifecycle === "recovery"}>
                Start zeroOS
              </Button>
            )}
            <Button variant="outline" size="sm" className="zero-hold" {...shutdownHold} disabled={!canStop}>
              <span className="zero-hold-fill" aria-hidden="true" />
              <span>Shut down</span>
            </Button>
          </div>
        </Panel>
      )}
      <Dialog open={restartConfirmOpen} onOpenChange={setRestartConfirmOpen}>
        <DialogContent>
          <DialogTitle>Restart zeroOS?</DialogTitle>
          <p className="mt-3 text-sm text-muted">Active AI/model tasks may be interrupted. Supervisor will complete its normal drain, persistence, runtime unload, and clean restart sequence.</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRestartConfirmOpen(false)} disabled={restarting}>Cancel</Button>
            <Button onClick={() => void restart()} disabled={restarting}>{restarting ? "Restarting…" : "Restart"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
