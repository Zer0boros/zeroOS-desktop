"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity, Cpu, MemoryStick
} from "lucide-react";
import type {TokenUsage} from '../../../../shared/contracts/tokenUsage';
import {boundedJsonRead} from '@/lib/zeroos/boundedJsonRead';
import { ModelReplies } from "./ModelReplies";
import { PerformanceHistory } from "./PerformanceHistory";
import { Badge } from "@/components/ui/badge";
import { type DataRootInfo } from "@/lib/zeroos/dataRoot";
import { useZeroOS } from "@/lib/zeroos/store";
import { getSupervisorStatus, type SupervisorStatus } from "@/lib/zeroos/lifecycleApi";
import { getVolumeInventory, isAttachedUserVolume, type VolumeInventory } from "@/lib/zeroos/volumesApi";
import { getStorageTelemetry, type StorageTelemetryStatus } from "@/lib/zeroos/storageTelemetryApi";
import { residentModelCount } from "@/lib/zeroos/runtimeResidency";
import { runtimeAuthority } from "@/lib/zeroos/uiAuthority";
import { Panel, Row } from "../primitives";
import { SystemChrome, StatCard, UsageBar, currentObservation, failedObservation, formatBytes, observationLabel, useLiveRamObservation, type SourceObservation } from "./shared";

export function OverviewView() {
  const setNav = useZeroOS((s) => s.setNav);
  const refreshDataRoot = useZeroOS((s) => s.refreshDataRoot);
  const ramObservation = useLiveRamObservation();
  const ram = ramObservation.phase === "current" ? ramObservation.data : null;
  const [dataRootObservation, setDataRootObservation] = useState<SourceObservation<DataRootInfo>>({ data: null, phase: "loading", completedAt: null });
  const [volumeObservation, setVolumeObservation] = useState<SourceObservation<VolumeInventory>>({ data: null, phase: "loading", completedAt: null });
  const [telemetryObservation, setTelemetryObservation] = useState<SourceObservation<StorageTelemetryStatus>>({ data: null, phase: "loading", completedAt: null });
  const [supervisorObservation, setSupervisorObservation] = useState<SourceObservation<SupervisorStatus>>({ data: null, phase: "loading", completedAt: null });
  const [usage, setUsage] = useState<TokenUsage | null>(null);
  const dataRootSequence = useRef(0);
  const dataRootInfo = dataRootObservation.phase === "current" ? dataRootObservation.data : null;
  const volumeInventory = volumeObservation.phase === "current" ? volumeObservation.data : null;
  const overviewTelemetry = telemetryObservation.phase === "current" ? telemetryObservation.data : null;
  const supervisorStatus = supervisorObservation.phase === "current" ? supervisorObservation.data : null;

  const observeDataRoot = useCallback(() => {
    const sequence = ++dataRootSequence.current;
    void refreshDataRoot().then((next) => {
      if (sequence !== dataRootSequence.current) return;
      setDataRootObservation(next ? currentObservation(next) : failedObservation);
    }).catch(() => {
      if (sequence === dataRootSequence.current) setDataRootObservation(failedObservation);
    });
  }, [refreshDataRoot]);

  useEffect(() => {
    observeDataRoot();
    return () => { dataRootSequence.current += 1; };
  }, [observeDataRoot]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      const [supervisorResult, volumeResult, telemetryResult, usageResult] = await Promise.allSettled([
        getSupervisorStatus(undefined, "overview"),
        getVolumeInventory(),
        getStorageTelemetry(),
        boundedJsonRead<{ok: boolean; data?: TokenUsage}>('http://127.0.0.1:8787/runtime/token-usage',
          {cache:'no-store', credentials:'include', redirect:'error'}, {timeoutMs:5000}, 'Token usage'),
      ]);
      if (cancelled) return;
      setUsage(usageResult.status === 'fulfilled' && usageResult.value.response.ok && usageResult.value.body.ok
        ? usageResult.value.body.data ?? null : null);
      setSupervisorObservation(supervisorResult.status === "fulfilled" ? currentObservation(supervisorResult.value) : failedObservation);
      setVolumeObservation(volumeResult.status === "fulfilled" && volumeResult.value.available ? currentObservation(volumeResult.value) : failedObservation);
      setTelemetryObservation(telemetryResult.status === "fulfilled" && telemetryResult.value.available ? currentObservation(telemetryResult.value) : failedObservation);
      timer = window.setTimeout(poll, 5_000);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const authority = runtimeAuthority(supervisorStatus);
  const runtime = authority.runtime;
  const supervisorRunning = authority.running;
  const runtimeResidency = authority.residency;
  const runtimeImageAvailable = authority.imageAvailable;
  const memoryUsedLiveGb = ram?.usedGb ?? null;
  const memTotal = ram?.totalGb ?? null;
  const memPct = memTotal !== null && memoryUsedLiveGb !== null
    ? Math.min(100, Math.round((memoryUsedLiveGb / Math.max(1, memTotal)) * 100))
    : 0;
  const headroomGb = ram?.headroomGb ?? null;
  const reserveGb = ram?.policy?.emergencyReserveGb;
  const residentModels = runtime ? residentModelCount(runtime) : null;

  const caps = [
    { name: "Chat", r: runtimeResidency.main, available: supervisorRunning, need: "Selected local model" },
    { name: "Reasoning", r: runtimeResidency.reasoning, available: supervisorRunning, need: "Uses the Chat model" },
    { name: "Coding", r: runtimeResidency.coding, available: supervisorRunning, need: "Conversational · on demand" },
    { name: "Vision", r: runtimeResidency.vision, available: supervisorRunning === null || authority.visionAvailable === null ? null : (supervisorRunning && authority.visionAvailable), need: "On demand" },
    {
      name: "Image",
      r: runtimeResidency.image,
      available: supervisorRunning === null || authority.imageAvailable === null ? null : (supervisorRunning && authority.imageAvailable),
      need: runtime?.imageAvailable === false ? "Unavailable on this runtime" : "On demand",
    },
  ];
  const attachedVolumes = volumeInventory?.volumes.filter(isAttachedUserVolume) ?? [];

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7">
      <SystemChrome tab="overview" />

      <div className="mb-4 grid gap-1 text-xs text-muted sm:grid-cols-2">
        <p>{observationLabel("Supervisor", supervisorObservation)}</p>
        <p>{observationLabel("RAM Police", ramObservation)}</p>
        <p>{observationLabel("Volume inventory", volumeObservation)}</p>
        <p>{observationLabel("Storage telemetry", telemetryObservation)}</p>
        <p>{observationLabel("Data root", dataRootObservation)}</p>
        <button type="button" className="zero-action-row text-left font-medium text-accent hover:underline" onClick={observeDataRoot}>Refresh data-root status</button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard
          label="Lifecycle"
          value={authority.lifecycle?.toUpperCase() ?? (supervisorObservation.phase === "loading" ? "CHECKING" : "UNKNOWN")}
          hint={observationLabel("Supervisor", supervisorObservation)}
          icon={Activity}
          tone={authority.running ? "ready" : authority.lifecycle === "recovery" ? "warn" : authority.lifecycle ? "fail" : "accent"}
        />
        <StatCard
          label="System memory"
          value={memoryUsedLiveGb === null ? "—" : `${memoryUsedLiveGb.toFixed(1)} GiB`}
          hint={memTotal === null ? observationLabel("RAM Police", ramObservation) : `Estimated system use · ${memPct}% of ${memTotal.toFixed(1)} GiB · ${observationLabel("RAM Police", ramObservation)}`}
          icon={MemoryStick}
          tone={ram ? (memPct > 85 ? "fail" : memPct > 70 ? "warn" : "accent") : "accent"}
        />
        <StatCard
          label="Runtime"
          value={runtime?.state.toUpperCase() ?? "—"}
          hint={runtime?.model ?? observationLabel("Supervisor", supervisorObservation)}
          icon={Cpu}
        />
      </div>

      {ram && <PerformanceHistory history={ram.history} now={Date.now()} />}
      <details className="my-4 rounded-lg border border-border p-4">
        <summary className="cursor-pointer font-medium">Recorded tokens · {usage ? (usage.chat + usage.coding).toLocaleString() : 'Unavailable'}</summary>
        {usage && <div className="mt-2 space-y-1 text-sm">
          <p>Chat · {usage.chat.toLocaleString()}</p>
          <p>ZER0 Coding · {usage.coding.toLocaleString()}</p>
          <p className="text-muted">{usage.since === null ? 'Awaiting the first measured reply.' : 'Since ' + new Date(usage.since).toLocaleString()}</p>
          <p className="text-muted">Includes input and output tokens reported by completed model calls.</p>
        </div>}
      </details>
      <ModelReplies
        runtime={runtime}
        codingInference={supervisorStatus?.codingInference}
        unavailable={supervisorStatus ? "Runtime status was not reported by the Supervisor" : observationLabel("Supervisor", supervisorObservation)}
      />

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <Panel>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="font-medium">Unified memory</p>
              <p className="text-sm text-muted">System-wide macOS unified-memory telemetry, sampled every few seconds.</p>
            </div>
            <p className="text-xs tabular-nums text-muted">
              {headroomGb === null ? (ramObservation.phase === "loading" ? "Waiting for RAM Police" : "Memory headroom unavailable") : `${headroomGb.toFixed(1)} GiB estimated headroom`}
            </p>
          </div>
          <div className="mt-4 h-2 overflow-hidden rounded-full bg-panel">
            <div className="h-full rounded-full bg-accent shadow-[0_0_16px_color-mix(in_oklab,#4d7cff_50%,transparent)]" style={{ width: `${memPct}%` }} />
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted">
            <span>{ram?.pressureLevel ? `Memory pressure policy · ${ram.pressureLevel}` : "Pressure unavailable"}</span>
            <span>
              {residentModels === null ? "Residency unknown" : `${residentModels} resident model${residentModels === 1 ? "" : "s"}`} · {ram ? (ram.runtime.activeMode ? `${ram.runtime.activeMode} active` : "idle") : "activity unavailable"}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-subtle">
            <span>macOS + other · unavailable</span>
            <span>zeroOS · unavailable</span>
            <span>Models · {residentModels === null ? "residency unknown" : `${residentModels} resident`}</span>
          </div>
          <details className="mt-4 rounded-lg border border-border/70 bg-panel/50 px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium text-accent">View memory details</summary>
            <div className="mt-3 space-y-2 text-xs text-muted">
              <p>System-wide macOS unified-memory sample. Shared pages, compression, cache and GPU allocations are not separable into exact app totals here.</p>
              {typeof reserveGb === "number" && Number.isFinite(reserveGb) && <p>Configured system reserve · {reserveGb.toFixed(1)} GiB</p>}
              <div className="grid gap-1 sm:grid-cols-2">
                <span>macOS + other applications · Not separately measurable</span>
                <span>zeroOS core · Not separately measurable</span>
                <span>AI model/runtime · Not separately measurable</span>
                <span>Shared/unattributed · Included in system sample</span>
              </div>
              <p className="pt-1 font-medium text-fg">Resident model</p>
              <p>{runtime?.model ?? "Runtime status unavailable"} · {runtime ? (runtime.loaded ? "Resident" : "Not resident") : "Residency unknown"} · allocation unavailable</p>
              <p>Chat and Coding use the models selected in Settings. Reasoning uses the Chat model when it supports thinking.</p>
              {runtime ? (runtime.visionAvailable === undefined ? <p>Vision · Status unknown</p> : runtime.visionAvailable ? <p>Vision · {runtime.visionModel ?? "optional model"} · {runtime.visionLoaded ? "Resident" : "Not resident"}</p> : <p>Vision · Unavailable</p>) : <p>Vision · Status unknown</p>}
              {runtime ? (runtime.imageAvailable === undefined ? <p>Image · Status unknown</p> : runtime.imageAvailable ? <p>Image · {runtime.imageModel ?? "optional model"} · {runtime.imageLoaded ? "Resident" : "Not resident"}</p> : <p>Image · Unavailable</p>) : <p>Image · Status unknown</p>}
              <p>Process RSS is partial and is not added to the unified-memory figure.</p>
            </div>
          </details>
        </Panel>

        {runtimeImageAvailable !== true ? <Panel>
          <p className="font-medium">Image availability</p>
          <div className="mt-4 space-y-3">
            {runtimeImageAvailable === false ? (
              <button
                type="button"
                onClick={() => setNav("diagnostics")}
                className="zero-action-row w-full rounded-lg bg-fail/10 px-4 py-3 text-left"
              >
                <Badge variant="fail">Unavailable</Badge>
                <p className="mt-2 text-sm font-medium">Image generation</p>
                <p className="text-xs text-muted">Image unavailable in the last Supervisor observation · Open Diagnostics.</p>
              </button>
            ) : null}
            {runtimeImageAvailable === null ? <>
              <p className="text-sm text-muted">{supervisorObservation.phase === "loading" ? "Image availability unknown; waiting for Supervisor observation." : supervisorObservation.phase === "current" ? "Image availability was not reported in the latest Supervisor observation." : "Image availability unknown; Supervisor status is not available."}</p>
              <button type="button" onClick={() => setNav("diagnostics")} className="zero-action-row text-sm text-accent underline">Open Diagnostics</button>
            </> : null}
          </div>
        </Panel> : null}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel>
          <p className="font-medium">Capabilities</p>
          <p className="text-sm text-muted">Availability and residency on this machine.</p>
          <ul className="mt-3">
            {caps.map((c) => (
              <li key={c.name} className="flex items-center justify-between gap-3 border-b border-border py-2.5 last:border-0">
                <span>
                  <span className="block text-sm font-medium">{c.name}</span>
                  <span className="text-xs text-subtle">{c.need}</span>
                </span>
                <span className="flex items-center gap-2">
                  <Badge variant={c.r === "hot" ? "ready" : c.r === "warm" ? "warn" : "default"}>{c.r === "warm" && c.name === "Reasoning" ? "SHARED" : c.r.toUpperCase()}</Badge>
                  <Badge variant={c.available === null ? "default" : c.available ? "ready" : "fail"}>
                    {c.available === null ? (supervisorObservation.phase === "loading" ? "Loading" : "Unknown") : c.available ? "Available" : "Unavailable"}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel>
          <p className="font-medium">Storage</p>
          <p className="text-sm text-muted">Configured data-root capacity from the Supervisor.</p>
          <div className="mt-4 space-y-4">
            {dataRootInfo?.usage ? (
              <UsageBar
                label={dataRootInfo.path}
                usedPct={dataRootInfo.usage.usedPct}
                detail={`${formatBytes(dataRootInfo.usage.freeBytes)} available · ${formatBytes(dataRootInfo.usage.totalBytes)} total`}
              />
            ) : (
              <p className="text-sm text-muted">Filesystem usage unavailable.</p>
            )}
          </div>
          <div className="mt-5 border-t border-border/70 pt-4">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-medium">External volumes</p>
              <span className="text-xs text-subtle">Mounted user volumes</span>
            </div>
            {!volumeInventory ? <p className="mt-2 text-sm text-muted">Unavailable</p> : attachedVolumes.length === 0 ? (
              <p className="mt-2 text-sm text-muted">No mounted external user volumes.</p>
            ) : (
              <div className="mt-2 space-y-2">
                {attachedVolumes.map((volume) => {
                  const device = overviewTelemetry?.devices.find((candidate) => candidate.volumeId === volume.id || candidate.mountPoint === volume.mountPoint);
                  return <div key={volume.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-panel px-3 py-2 text-sm">
                    <span><span className="font-medium">{volume.name}</span><span className="ml-2 text-xs text-subtle">{volume.mountPoint}</span></span>
                    <span className="text-xs text-muted">{volume.totalBytes === null ? "—" : formatBytes(volume.totalBytes)} · Mounted{device?.temperatureC === null || device?.temperatureC === undefined ? "" : ` · ${device.temperatureC.toFixed(1)} °C`}</span>
                  </div>;
                })}
              </div>
            )}
          </div>
          <button
            type="button"
            className="zero-action-row mt-4 text-sm font-medium text-accent hover:underline"
            onClick={() => setNav("storage")}
          >
            Manage storage →
          </button>
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel>
          <p className="font-medium">Machine</p>
          <div className="mt-2">
            <Row label="Identity" value="Mac admin · Admin controls" />
            <Row label="Resident models" value={residentModels === null ? "Unknown" : `${residentModels}`} />
            <Row label="External volumes" value={volumeInventory?.available ? `${volumeInventory.volumes.filter(isAttachedUserVolume).length} mounted` : "Unavailable"} />
            <Row label="Access" value="Session-authenticated access" />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="zero-action-row text-sm font-medium text-accent hover:underline" onClick={() => setNav("backup")}>Backup & Recovery →</button>
            <button type="button" className="zero-action-row text-sm font-medium text-accent hover:underline" onClick={() => setNav("network")}>
              Network →
            </button>
            <button type="button" className="zero-action-row text-sm font-medium text-accent hover:underline" onClick={() => setNav("ram")}>
              Memory →
            </button>
          </div>
        </Panel>
        <Panel className="lg:col-span-2">
          <p className="font-medium">Recorded events</p>
          <p className="mt-2 text-sm text-muted">Logs shows recorded evidence and whether each source window is current, unavailable or last-confirmed.</p>
          <button type="button" className="zero-action-row mt-3 text-sm font-medium text-accent hover:underline" onClick={() => setNav("logs")}>View recorded events in Logs</button>
        </Panel>
      </div>
    </div>
  );
}
