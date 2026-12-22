"use client";

import { useEffect, useState } from "react";
import {
  Cpu
} from "lucide-react";
import { cn } from "@/lib/utils";
import { type DataRootStatus } from "@/lib/zeroos/dataRoot";
import { useZeroOS } from "@/lib/zeroos/store";
import { presentationAccess } from "@/lib/zeroos/nav";
import type { NavId } from "@/lib/zeroos/types";
import { getRamPoliceStatus, type RamPoliceStatus } from "@/lib/zeroos/ramPoliceApi";
import { type StorageTelemetryStatus } from "@/lib/zeroos/storageTelemetryApi";
import { Panel, Meta } from "../primitives";

export type SourceObservation<T> = {
  data: T | null;
  phase: "loading" | "current" | "unavailable" | "stale";
  completedAt: string | null;
};

export function currentObservation<T>(data: T): SourceObservation<T> {
  return { data, phase: "current", completedAt: new Date().toISOString() };
}

export function failedObservation<T>(previous: SourceObservation<T>): SourceObservation<T> {
  return { ...previous, phase: previous.data === null ? "unavailable" : "stale" };
}

export function observationLabel<T>(source: string, observation: SourceObservation<T>): string {
  if (observation.phase === "loading") return `${source} · Loading / unobserved`;
  if (observation.phase === "unavailable") return `${source} · Unavailable before a successful read`;
  const time = observation.completedAt ? new Date(observation.completedAt).toLocaleString() : "time unavailable";
  return `${source} · ${observation.phase === "current" ? "Current" : "Last-confirmed / unavailable"} · browser read completed ${time}`;
}

export function useLiveRamObservation(): SourceObservation<RamPoliceStatus> {
  const [observation, setObservation] = useState<SourceObservation<RamPoliceStatus>>({ data: null, phase: "loading", completedAt: null });

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const poll = async () => {
      try {
        const next = await getRamPoliceStatus();
        if (!cancelled) setObservation(currentObservation(next));
      } catch {
        if (!cancelled) setObservation(failedObservation);
      }
      if (!cancelled) timer = window.setTimeout(poll, 2_000);
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  return observation;
}

export function useLiveRamStatus() {
  const observation = useLiveRamObservation();
  return observation.phase === "current" ? observation.data : null;
}

export function temperatureCard(ram: RamPoliceStatus | null) {
  if (!ram) return { value: "—", hint: "Waiting for RAM Police", tone: "accent" as const };
  if (!("temperature" in ram)) return { value: "—", hint: "Restart zeroOS to enable live sensor", tone: "accent" as const };
  const { cpuC, gpuC, source } = ram.temperature;
  if (cpuC === null && gpuC === null) return { value: "—", hint: "No supported sensor exposed", tone: "accent" as const };
  const hottest = Math.max(cpuC ?? -Infinity, gpuC ?? -Infinity);
  return {
    value: `CPU ${cpuC === null ? "—" : cpuC.toFixed(0)}° · GPU ${gpuC === null ? "—" : gpuC.toFixed(0)}°`,
    hint: source === "macmon" ? "Live die readings" : "No supported sensor exposed",
    tone: hottest > 85 ? "fail" as const : hottest > 70 ? "warn" as const : "ready" as const,
  };
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  icon: typeof Cpu;
  tone?: "ready" | "warn" | "fail" | "accent";
}) {
  const color =
    tone === "ready"
      ? "text-ready"
      : tone === "warn"
        ? "text-warn"
        : tone === "fail"
          ? "text-fail"
          : "text-accent";
  return (
    <Panel>
      <div className="flex items-start justify-between gap-3">
        <Meta>{label}</Meta>
        <Icon className={cn("size-4", color)} />
      </div>
      <p className="mt-3 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted">{hint}</p>
    </Panel>
  );
}

export function UsageBar({
  label,
  usedPct,
  detail,
}: {
  label: string;
  usedPct: number;
  detail: string;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-muted">{detail}</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-panel">
        <div
          className={cn("h-full rounded-full", usedPct > 85 ? "bg-fail" : usedPct > 70 ? "bg-warn" : "bg-accent")}
          style={{ width: `${Math.min(100, usedPct)}%` }}
        />
      </div>
    </div>
  );
}

export const SYSTEM_TABS: { id: NavId; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "diagnostics", label: "Diagnostics" },
  { id: "storage", label: "Storage" },
  { id: "backup", label: "Backup & Recovery" },
];

export function SystemChrome({ tab }: { tab: NavId }) {
  const setNav = useZeroOS((s) => s.setNav);
  // Administration presentation: the local Mac seat, or the stored value when unknown.
  const access = useZeroOS((s) => presentationAccess(s.access, s.localSeat));

  return (
    <div className="mb-6">
      {access === "admin" ? (
        <p className="mb-1 text-[11px] font-medium tracking-[0.16em] text-subtle uppercase">
          Administrator area
        </p>
      ) : null}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight md:text-[28px]">System</h1>
        <p className="mt-1 max-w-xl text-sm text-muted">
          These controls are yours. The assistant cannot use them.
        </p>
      </div>
      <div className="mt-5 flex flex-wrap gap-1 border-b border-border">
        {SYSTEM_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={tab === t.id}
            data-selected={tab === t.id}
            onClick={() => setNav(t.id)}
            className={cn(
              "zero-action-row -mb-px border-b-2 px-3 py-2.5 text-sm",
              tab === t.id
                ? "border-fg font-medium text-fg"
                : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function dataStatusLabel(status: DataRootStatus) {
  if (status === "available") return "Available";
  if (status === "missing") return "Not created";
  if (status === "not_writable") return "Not writable";
  return "Volume not available";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "Unavailable";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function formatRate(bytesPerSec: number | null): string {
  if (bytesPerSec === null || !Number.isFinite(bytesPerSec)) return "—";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return minutes ? `${minutes}m ${remainder}s` : `${remainder}s`;
}

export function storageHealthLabel(value: "verified" | "reported" | "unavailable"): string {
  if (value === "verified") return "SMART verified";
  if (value === "reported") return "Reported by macOS";
  return "Unavailable";
}

export function storageTemperatureLabel(device: StorageTelemetryStatus["devices"][number]): string {
  if (device.temperatureC !== null && Number.isFinite(device.temperatureC)) return `${device.temperatureC.toFixed(1)} °C`;
  if (device.temperatureState === "provider-unavailable") return "NVMe temperature provider requires smartmontools.";
  if (device.temperatureState === "not-exposed") return "Temperature not exposed";
  if (device.temperatureState === "unavailable") return "Temperature unavailable";
  return "Temperature unavailable";
}

export function nvmeHealthLabel(device: StorageTelemetryStatus["devices"][number]): string {
  const values: string[] = [];
  if (device.criticalWarning !== null) values.push(`critical warning ${device.criticalWarning}`);
  if (device.availableSparePct !== null) values.push(`spare ${device.availableSparePct}%`);
  if (device.percentageUsed !== null) values.push(`${device.percentageUsed}% used`);
  if (device.mediaDataIntegrityErrors !== null) values.push(`media/data errors ${device.mediaDataIntegrityErrors}`);
  if (device.unsafeShutdowns !== null) values.push(`unsafe shutdowns ${device.unsafeShutdowns}`);
  if (device.powerOnHours !== null) values.push(`power-on ${device.powerOnHours} h`);
  return values.join(" · ");
}

export function formatBackupTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
