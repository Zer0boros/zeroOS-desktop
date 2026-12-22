"use client";

import { useEffect, useState } from "react";
import {
  Activity, Cpu, HardDrive,
  MemoryStick, Shield
} from "lucide-react";
import { Area, AreaChart, ResponsiveContainer } from "recharts";
import { Badge } from "@/components/ui/badge";
import { getSupervisorStatus, type SupervisorStatus } from "@/lib/zeroos/lifecycleApi";
import { getRamPoliceStatus, type RamPoliceStatus } from "@/lib/zeroos/ramPoliceApi";
import { resolveSystemAuthorityPoll, runtimeAuthority } from "@/lib/zeroos/uiAuthority";
import { PageHeader, Panel, Meta } from "../primitives";
import { StatCard } from "./shared";
import { RAM_LIMIT_COPY, formatGb } from "./RuntimeSettings";
import { RAM_LIMIT_KEYS } from "../../../../shared/contracts/runtimePreferences";

export function RamPoliceView() {
  const [ram, setRam] = useState<RamPoliceStatus | null>(null);
  const [supervisor, setSupervisor] = useState<SupervisorStatus | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const poll = async () => {
      const results = await Promise.allSettled([getRamPoliceStatus(), getSupervisorStatus()]);
      const resolved = resolveSystemAuthorityPoll(results[0], results[1]);
      if (!cancelled) {
        setRam(resolved.ram);
        setSupervisor(resolved.supervisor);
        setError(resolved.errors.join(" · "));
      }
      if (!cancelled) timer = window.setTimeout(poll, 2_000);
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const level = ram?.pressureLevel;
  const tone = !level ? "accent" : level === "critical" ? "fail" : level === "high" || level === "elevated" ? "warn" : "ready";
  const swapBlocked = ram?.policy.trigger === "swap" || ram?.policy.trigger === "swap-trend";
  const authority = runtimeAuthority(supervisor);
  const series = (ram?.history ?? []).map((sample, index) => ({ t: index, used: sample.usedGb }));

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7">
      <PageHeader
        title="RAM Police"
        hint="Reactive unified-memory telemetry and admission policy owned below the assistant layer."
      />

      {error ? (
        <Panel className="mb-4">
          <p className="text-sm text-danger">{error}</p>
        </Panel>
      ) : null}

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="System-wide memory"
          value={ram ? `${ram.usedGb.toFixed(1)} GB` : "—"}
          hint={ram ? `macOS unified-memory sample · local model process memory not separated` : "Waiting for Supervisor telemetry"}
          icon={MemoryStick}
          tone={tone}
        />
        <StatCard
          label="Headroom"
          value={ram ? `${ram.headroomGb.toFixed(1)} GB` : "—"}
          hint={ram ? `${ram.headroomPct.toFixed(0)}% available · ${ram.sources.headroom}` : "Waiting"}
          icon={Activity}
          tone={!ram ? "accent" : ram.headroomGb < ram.policy.emergencyReserveGb ? "fail" : "ready"}
        />
        <StatCard
          label="Policy pressure"
          value={ram ? `${ram.policyPressurePct.toFixed(0)}%` : "—"}
          hint={ram ? `${ram.pressureLevel.toUpperCase()} · reactive v1` : "Waiting"}
          icon={Cpu}
          tone={tone}
        />
        <StatCard
          label="Swap"
          value={ram?.swap.usedGb == null ? "—" : `${ram.swap.usedGb.toFixed(2)} GB`}
          hint={ram ? "Checked with memory headroom and swap trend" : "Waiting"}
          icon={HardDrive}
          tone={ram?.swap.usedGb == null ? "accent" : swapBlocked ? "fail" : "ready"}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <Panel>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <Meta>Unified memory · recent samples</Meta>
              <p className="mt-1 text-sm text-muted">System-wide macOS unified-memory telemetry, sampled every few seconds.</p>
            </div>
            <p className="text-xs tabular-nums text-muted">
              {ram ? `${ram.usedGb.toFixed(1)} used · ${ram.headroomGb.toFixed(1)} headroom` : "Waiting"}
            </p>
          </div>
          <div className="mt-4 h-48">
            {series.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="ramFillLive" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#3dba8a" stopOpacity={0.4} />
                      <stop offset="100%" stopColor="#3dba8a" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Area type="monotone" dataKey="used" stroke="#3dba8a" fill="url(#ramFillLive)" strokeWidth={2} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-muted">Collecting telemetry…</div>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted">
            <span>Platform {ram?.platform ?? "—"}</span>
            <span>Sample {ram?.sampledAt ? new Date(ram.sampledAt).toLocaleTimeString() : "—"}</span>
          </div>
        </Panel>

        <div className="space-y-4">
          <Panel>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">Admission policy</p>
                <p className="text-sm text-muted">New heavy optional loads only.</p>
              </div>
              <Badge variant={ram?.policy.admissionState === "allow" ? "ready" : "warn"}>
                {(ram?.policy.admissionState ?? "wait").toUpperCase()}
              </Badge>
            </div>
            <p className="mt-4 text-sm text-muted">{ram?.policy.reason ?? "Waiting for telemetry."}</p>
            <div className="mt-4 space-y-2 text-xs text-muted">
              {/* 69191: the same five labels as Settings → Runtime → Advanced limits (RAM_LIMIT_COPY). */}
              {RAM_LIMIT_KEYS.map(key => <div key={key} className="flex justify-between gap-4"><span>{RAM_LIMIT_COPY[key].label}</span><span>{ram ? formatGb(ram.policy[key]) : "—"}</span></div>)}
              {ram?.swapDeltaGb != null ? <div className="flex justify-between gap-4"><span>Swap change (last minute)</span><span>{ram.swapDeltaGb >= 0 ? "+" : ""}{ram.swapDeltaGb.toFixed(2)} GB</span></div> : null}
              <div className="flex justify-between gap-4"><span>Decision trigger</span><span>{ram?.policy.trigger ?? "—"}</span></div>
            </div>
          </Panel>

          <Panel>
            <Meta>Model residency</Meta>
            <div className="mt-4 space-y-2 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span>Main Assistant</span>
                <Badge variant={authority.residency.main === "hot" ? "ready" : "default"}>{authority.residency.main.toUpperCase()}</Badge>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span>Reasoning</span>
                <Badge variant={authority.residency.reasoning === "warm" ? "ready" : "default"}>{authority.residency.reasoning === "warm" ? "SHARED · HOT" : authority.residency.reasoning.toUpperCase()}</Badge>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span>Active mode</span>
                <span className="text-muted">{ram ? (ram.runtime.activeMode ?? "Idle") : "Unknown"}</span>
              </div>
            </div>
            <div className="mt-4 border-t border-border pt-3 text-xs text-muted">
              <p className="truncate">{authority.runtime?.model ?? "Runtime status unavailable"}</p>
              {ram?.runtime.lastInferencePeakGb != null && Number.isFinite(ram.runtime.lastInferencePeakGb) && ram.runtime.lastInferencePeakGb > 0 ? <p className="mt-1">Last MLX reply peak · {ram.runtime.lastInferencePeakGb.toFixed(2)} GiB (MLX worker only, not whole Mac)</p> : null}
              {ram?.runtime.lastGenerationTps != null ? <p className="mt-1">Last generation · {ram.runtime.lastGenerationTps.toFixed(1)} tok/s</p> : null}
            </div>
          </Panel>
        </div>
      </div>

      <Panel className="mt-4">
        <div className="flex items-start gap-3">
          <Shield className="mt-0.5 size-4 text-accent" />
          <div>
            <p className="font-medium">RAM Police v1 boundary</p>
            <p className="mt-1 text-sm text-muted">
              This first version is reactive and conservative. It measures memory headroom, swap and real model residency, then reports whether a new heavy optional workload should be admitted. It does not override macOS memory management and does not unload the critical Main Assistant automatically yet.
            </p>
          </div>
        </div>
      </Panel>
    </div>
  );
}
