"use client";

import { useEffect, useRef, useState } from "react";
import {
  Activity,
  Check, RefreshCw,
  Shield
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { useZeroOS } from "@/lib/zeroos/store";
import { presentationAccess } from "@/lib/zeroos/nav";
import { getSupervisorStatus, recoverSupervisor, type SupervisorStatus } from "@/lib/zeroos/lifecycleApi";
import { logLocationLabel } from "@/lib/zeroos/logLocation";
import { PageHeader, Panel } from "../primitives";
import { PurgeClockNotice } from "../PurgeClockNotice";
import { RecoveryDetails } from "./RecoveryDetails";

export function RecoveryView() {
  const lifecycle = useZeroOS((s) => s.lifecycle);
  // Administration presentation: the local Mac seat, or the stored value when unknown.
  const access = useZeroOS((s) => presentationAccess(s.access, s.localSeat));
  const [status, setStatus] = useState<SupervisorStatus | null>(null);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [confirming,setConfirming]=useState(false);
  const recoveryRequest=useRef(false);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;

    const apply = (next: SupervisorStatus) => {
      if (cancelled) return;
      setStatus(next);
      useZeroOS.setState({
        lifecycle: next.lifecycle,
        recoveryPct: next.recovery.progress,
      });
    };

    const poll = async () => {
      try {
        const next = await getSupervisorStatus();
        apply(next);
        if (!cancelled) setError("");

        // While Recovery is active, keep the page live. If the Supervisor
        // resumes STARTING, AppShell immediately hands control back to BootScreen.
        if (!cancelled && next.lifecycle === "recovery") {
          timer = window.setTimeout(poll, 250);
        }
      } catch (caught) {
        if (!cancelled) {
          setStatus(null);
          setError(caught instanceof Error ? caught.message : "Recovery status unavailable");
          timer = window.setTimeout(poll, 800);
        }
      }
    };

    void poll();

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const recovery = status?.recovery;
  const pct = recovery?.progress ?? 0;
  const checks = recovery?.checks ?? [];
  const events = recovery?.events ?? [];
  const required = recovery?.state === "required";
  const failed = recovery?.state === "failed";
  const active = status?.lifecycle === "recovery";
  const complete = recovery?.state === "complete";

  const retry = async () => {
    if(recoveryRequest.current)return;recoveryRequest.current=true;setConfirming(true);
    try {
      // Polling alone owns the displayed status. A delayed command response
      // must not republish protected details after a later refused status read.
      await recoverSupervisor();
      setActionError("");
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Recovery retry failed");
    } finally {recoveryRequest.current=false;setConfirming(false);}
  };

  const title = !status ? error ? "Recovery status unavailable." : "Checking Recovery status…" : required ? "Recovery is waiting for your approval." : failed
    ? "An integrity check failed."
    : active
      ? "Checking integrity — AI models stay unloaded."
      : complete
        ? "Last recovery completed successfully."
        : "Recovery is not currently required.";

  const badgeText = !status ? "Status unconfirmed" : required ? "Recovery approval required" : failed
    ? "Recovery checks failed"
    : active
      ? `Recovery in progress · ${pct}%`
      : complete
        ? "Last recovery · passed"
        : "Recovery idle";

  const effectivePct = complete ? 100 : pct;

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7">
      <PageHeader
        title="Recovery"
        hint={active ? "Lifecycle: RECOVERY · Verifying persistent state before AI is allowed to load" : `Lifecycle: ${lifecycle.toUpperCase()} · Recovery history and integrity status`}
      />

      <div className={cn("rounded-xl p-5", failed ? "bg-danger/10" : complete ? "bg-ready/10" : "bg-recovery/15")}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            {failed ? (
              <Shield className="mt-1 size-6 text-danger" />
            ) : active || !status ? (
              <RefreshCw className="mt-1 size-6 text-recovery spin-slow" />
            ) : (
              <Check className={cn("mt-1 size-6", complete ? "text-ready" : "text-muted")} />
            )}
            <div>
              <Badge variant={failed ? "fail" : active ? "recovery" : complete ? "ready" : "default"}>
                {badgeText}
              </Badge>
              <h2 className="mt-2 text-xl font-semibold">{title}</h2>
              <p className="mt-1 text-sm text-muted">
                {!status ? "The current Recovery details could not yet be verified. Use Open zeroOS in the Mac launcher if local access has ended." : recovery?.reason || (complete
                  ? "The Supervisor verified persistent state and returned to OFF. Start zeroOS when ready."
                  : "No abnormal or unsealed previous session is currently blocking startup.")}
              </p>
            </div>
          </div>
          {status ? <div className="text-right">
            <p className="text-3xl font-semibold tabular-nums">{effectivePct}%</p>
            <p className="text-xs text-subtle">{complete ? "Supervisor verified" : "Reported progress"}</p>
          </div> : null}
        </div>
        {status ? <Progress value={effectivePct} className="mt-4 h-1.5" /> : null}
        {(failed || required) && access === "admin" ? (
          <div className="mt-4 space-y-3">
            <Button size="sm" disabled={confirming} onClick={retry}>{confirming ? "Awaiting confirmation / recovery…" : "Review and run recovery"}</Button>
            <p className="text-sm text-muted">Bring the native zeroOS app to the front. Follow the prompts to authorize lifecycle recovery on this Mac; an existing authorization may be reused. Return here to see the result. Stop cancels pending approval.</p>
            {actionError ? <p role="alert" className="text-xs text-danger">{actionError}</p> : null}
          </div>
        ) : error ? (
          <p className="mt-4 text-xs text-danger">{error}</p>
        ) : null}
      </div>

      {checks.length > 0 ? (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {checks.map((check) => {
            const knowledgeDegraded = check.state === "optional" && /Knowledge degraded/i.test(check.message);
            return <Panel key={check.name} className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="font-medium">{check.name}</p>
                <p className="mt-1 text-xs text-muted">{check.message}</p>
              </div>
              <span className={cn(
                "shrink-0 text-xs",
                check.state === "ready" && "text-ready",
                check.state === "optional" && "text-warn",
                check.state === "running" && "text-accent",
                check.state === "failed" && "text-danger",
                check.state === "pending" && "text-subtle",
              )}>
                {check.state === "ready"
                  ? "Done"
                  : knowledgeDegraded
                    ? "Degraded"
                    : check.state === "optional"
                      ? "Optional"
                  : check.state === "running"
                    ? "Working…"
                    : check.state === "failed"
                      ? "Failed"
                      : "Queued"}
              </span>
            </Panel>
          })}
        </div>
      ) : null}

      <Panel className="mt-3">
        <div className="flex items-start gap-3">
          <Shield className="mt-0.5 size-4 text-accent" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">Why Recovery started</p>
            <p className="mt-1 text-sm text-muted">
              {!status ? "Recovery details are unavailable until the Supervisor status can be read." : recovery?.reason || "No recovery trigger is recorded for the current Supervisor session."}
            </p>
          </div>
        </div>
      </Panel>

      <Panel className="mt-3">
        <div className="flex items-start gap-3">
          <Activity className="mt-0.5 size-4 text-accent" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">Recovery log</p>
            <p className="mt-1 text-xs text-subtle">
              {status ? logLocationLabel(status.recoveryLogPath) : "Recovery log status unavailable"}
            </p>
            {events.length > 0 ? (
              <div className="mt-3 space-y-2">
                {events.map((event, index) => (
                  <div key={`${event.at}-${index}`} className="rounded-lg bg-panel px-3 py-2">
                    <p className="text-[11px] tabular-nums text-subtle">{event.at}</p>
                    <p className="mt-1 text-xs text-muted">{event.message}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted">{status ? "No Recovery events have been recorded in this Supervisor session." : "Recovery history has not been verified."}</p>
            )}
          </div>
        </div>
      </Panel>

      {access === "admin" ? <section aria-label="Deletion timing" className="mt-5">
        <h2 className="mb-2 text-lg font-semibold">Deletion timing</h2>
        <PurgeClockNotice />
      </section> : null}

      {access === "admin" ? <RecoveryDetails /> : null}

      <Panel className="mt-3">
        <div className="flex items-start gap-3">
          <Shield className="mt-0.5 size-4 text-accent" />
          <div>
            <p className="font-medium">Recovery boundary</p>
            <p className="mt-1 text-sm text-muted">
              Recovery verifies the local runtime is stopped, the configured data root is writable, conversation JSON, durable Memory and Continuity state can be parsed and validated, and the previous-session marker is understood. It does not silently repair corrupted user data.
            </p>
          </div>
        </div>
      </Panel>
    </div>
  );
}
