"use client";

import { DataLocationPanel } from "./DataLocationPanel";

import { useEffect, useRef, useState } from "react";
import {
  HardDrive
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { useZeroOS } from "@/lib/zeroos/store";
import { ejectVolume, getVolumeInventory, isAttachedUserVolume, type VolumeInventory } from "@/lib/zeroos/volumesApi";
import { getStorageTelemetry, type StorageTelemetryStatus } from "@/lib/zeroos/storageTelemetryApi";
import { Panel } from "../primitives";
import { SystemChrome, formatBytes, formatRate, formatDuration, storageHealthLabel, storageTemperatureLabel, nvmeHealthLabel, formatBackupTime, dataStatusLabel } from "./shared";

export function StorageView() {
  const dataRootInfo = useZeroOS((s) => s.dataRootInfo);
  const access = useZeroOS(s => s.access);
  const [ejection, setEjection] = useState<{ id: string; name: string; access: string; invoker: HTMLButtonElement } | null>(null);
  const ejectionRef = useRef<typeof ejection>(null);
  function dismissEjection() { ejectionRef.current = null; setEjection(null); }
  useEffect(() => () => { ejectionRef.current = null; }, []);
  const [volumeInventory, setVolumeInventory] = useState<VolumeInventory | null>(null);
  const [telemetry, setTelemetry] = useState<StorageTelemetryStatus | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [ejectingId, setEjectingId] = useState<string | null>(null);
  const [ejectError, setEjectError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      const [volumeResult, telemetryResult] = await Promise.allSettled([getVolumeInventory(), getStorageTelemetry()]);
      if (cancelled) return;
      if (volumeResult.status === "fulfilled") setVolumeInventory(volumeResult.value);
      else setVolumeInventory((current) => current ?? { available: false, source: "unavailable", volumes: [], message: "Volume inventory unavailable." });
      if (telemetryResult.status === "fulfilled") setTelemetry(telemetryResult.value);
      if (!cancelled) timer = window.setTimeout(poll, 5_000);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const attachedVolumes = volumeInventory?.volumes.filter(isAttachedUserVolume) ?? [];

  useEffect(() => {
    if (ejection && (ejection.access !== access || !volumeInventory?.volumes.some(volume => volume.id === ejection.id && isAttachedUserVolume(volume)))) dismissEjection();
  }, [access, volumeInventory, ejection]);
  function openEjection(volume: VolumeInventory["volumes"][number], invoker: HTMLButtonElement) {
    const intent = { id: volume.id, name: volume.name, access, invoker };
    ejectionRef.current = intent; setEjection(intent);
  }
  function confirmEjection() {
    const intent = ejectionRef.current;
    dismissEjection();
    if (!intent || intent.access !== useZeroOS.getState().access || ejectingId !== null || !attachedVolumes.some(volume => volume.id === intent.id)) return;
    void handleEject(intent.id);
  }
  async function handleEject(id: string) {
    setEjectingId(id);
    setEjectError(null);
    try {
      const result = await ejectVolume(id);
      setVolumeInventory(result.inventory);
      toast.success(result.message);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The volume could not be ejected safely.";
      setEjectError(message);
      toast.error(message);
    } finally {
      setEjectingId(null);
    }
  }

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7 [&>:first-child]:mx-auto [&>:first-child]:max-w-5xl">
      <SystemChrome tab="storage" />
      <div className="mx-auto max-w-5xl">
      <DataLocationPanel />
      {ejectingId ? <p role="status">When requested, bring the zeroOS controller forward, authenticate and Apply the exact device eject.</p> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <p className="font-medium">Volumes</p>
          <p className="text-sm text-muted">Configured zeroOS storage is reported by the Supervisor.</p>
          <div className="mt-4 space-y-3">
            <VolumeCard
              title="Configured data root"
              hint={dataRootInfo?.path ?? "Waiting for Supervisor"}
              used={dataRootInfo?.usage ? `${formatBytes(dataRootInfo.usage.usedBytes)} of ${formatBytes(dataRootInfo.usage.totalBytes)}` : "Unavailable"}
              deps={dataRootInfo?.presentDirs.length ? dataRootInfo.presentDirs.join(", ") : "No directory report"}
              badge={dataRootInfo ? dataStatusLabel(dataRootInfo.status) : "Waiting"}
              badgeTone={dataRootInfo?.status === "available" ? "ready" : dataRootInfo?.status === "not_mounted" ? "warn" : "default"}
              pct={dataRootInfo?.usage?.usedPct ?? null}
            />
          </div>
        </Panel>
        <Panel>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-medium">Attached volumes</p>
              <p className="text-sm text-muted">Mounted external user volumes reported by the Supervisor. Internal and unmounted devices are omitted.</p>
            </div>
            <Badge variant={volumeInventory?.available ? "ready" : "default"}>{volumeInventory?.available ? "Supervisor" : "Unavailable"}</Badge>
          </div>
          {attachedVolumes.length ? (
            <div className="mt-4 space-y-3">
              {attachedVolumes.map((volume) => {
                const pct = volume.totalBytes && volume.usedBytes !== null
                  ? Math.min(100, (volume.usedBytes / volume.totalBytes) * 100)
                  : null;
                return (
                  <div key={volume.id} className="rounded-lg bg-panel p-4">
                    {(() => {
                      const deviceId = volume.id.match(/(disk\d+)/i)?.[1]?.toLowerCase();
                      const device = telemetry?.devices.find((candidate) => candidate.id === deviceId || candidate.volumeId === volume.id || candidate.mountPoint === volume.mountPoint);
                      const expanded = historyId === volume.id;
                      return (
                        <>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{volume.name}</p>
                        <p className="mt-1 truncate text-xs text-subtle">{volume.mountPoint} · External · {volume.fileSystem}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Badge variant="ready">Mounted</Badge>
                        <Button size="sm" variant="outline" onClick={event => openEjection(volume, event.currentTarget)} disabled={ejectingId !== null}>
                          {ejectingId === volume.id ? "Awaiting confirmation / eject…" : "Eject"}
                        </Button>
                      </div>
                    </div>
                    {pct !== null ? <Progress value={pct} className="mt-3" /> : null}
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                      <span>Total {volume.totalBytes === null ? "—" : formatBytes(volume.totalBytes)}</span>
                      <span>Used {volume.usedBytes === null ? "—" : formatBytes(volume.usedBytes)}</span>
                      <span>Free {volume.freeBytes === null ? "—" : formatBytes(volume.freeBytes)}</span>
                    </div>
                    <div className="mt-3 border-t border-border/60 pt-3 text-xs text-muted">
                      <div className="grid gap-1 sm:grid-cols-2">
                        <span>Health: {device ? storageHealthLabel(device.health) : "Unavailable"}</span>
                        <span>Temperature: {device ? storageTemperatureLabel(device) : "Unavailable"}</span>
                        <span>Read: {formatRate(device?.readBytesPerSec ?? null)}</span>
                        <span>Write: {formatRate(device?.writeBytesPerSec ?? null)}</span>
                      </div>
                      {device ? <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Button size="sm" variant="ghost" onClick={() => setHistoryId(expanded ? null : volume.id)}>{expanded ? "Hide history" : "View history"}</Button>
                        {expanded ? <span>Peak read {formatRate(device.summary.peakReadBytesPerSec)} · peak write {formatRate(device.summary.peakWriteBytesPerSec)} · session {device.sessionMinTemperatureC === null ? "—" : `${device.sessionMinTemperatureC.toFixed(1)}–${device.sessionMaxTemperatureC?.toFixed(1) ?? "—"} °C`}</span> : null}
                      </div> : null}
                      {expanded && device ? <div className="mt-2 space-y-1 text-subtle">
                        {device.sensors.length ? <div>Current sensors: {device.sensors.map((sensor) => `${sensor.name} ${sensor.temperatureC.toFixed(1)} °C`).join(" · ")}</div> : null}
                        {device.driveReportedMinTemperatureC !== null || device.driveReportedMaxTemperatureC !== null ? <div>Drive-reported range: {device.driveReportedMinTemperatureC === null ? "—" : `${device.driveReportedMinTemperatureC.toFixed(1)} °C`}–{device.driveReportedMaxTemperatureC === null ? "—" : `${device.driveReportedMaxTemperatureC.toFixed(1)} °C`}</div> : null}
                        {nvmeHealthLabel(device) ? <div>NVMe health: {nvmeHealthLabel(device)}</div> : null}
                        {device.history.slice(-8).reverse().map((sample) => <div key={sample.at} className="flex flex-wrap justify-between gap-x-3"><span>{formatBackupTime(sample.at)}</span><span>{formatRate(sample.readBytesPerSec)} read · {formatRate(sample.writeBytesPerSec)} write{sample.temperatureC === null ? ` · ${sample.temperatureState === "not-exposed" ? "Temperature not exposed" : sample.temperatureState === "provider-unavailable" ? "Temperature provider unavailable" : "Temperature unavailable"}` : ` · ${sample.temperatureC.toFixed(1)} °C`}</span></div>)}
                        {telemetry?.backupEvents.length ? <div className="mt-2 border-t border-border/40 pt-2">Backup events: {telemetry.backupEvents.slice(-3).map((event) => `${event.state} · ${formatBackupTime(event.at)}${event.peakTemperatureC === null || event.peakTemperatureC === undefined ? "" : ` · peak ${event.peakTemperatureC.toFixed(1)} °C`}${event.durationSeconds === null || event.durationSeconds === undefined ? "" : ` · ${formatDuration(event.durationSeconds)}`}`).join("; ")}</div> : null}
                      </div> : null}
                    </div>
                        </>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mt-5 rounded-lg bg-panel px-3 py-2.5 text-sm text-muted">{volumeInventory?.message ?? (volumeInventory?.available ? "No mounted external user volumes reported." : "Waiting for Supervisor volume information.")}</p>
          )}
          {ejectError ? <p className="mt-3 text-sm text-fail">{ejectError}</p> : null}
          {telemetry && telemetry.backupSummary.durationSeconds !== null ? <p className="mt-3 text-xs text-subtle">Last observed backup duration: {formatDuration(telemetry.backupSummary.durationSeconds)}.</p> : null}
          <p className="mt-5 text-xs text-subtle">Eject uses macOS safe removal through the Supervisor. zeroOS does not force-eject, format, migrate, or select backup destinations from this page.</p>
        </Panel>
      </div>
      </div>
      {ejection ? <Dialog open onOpenChange={open => { if (!open) dismissEjection(); }}>
        <DialogContent className="zero-workspace zero-workspace-dialog [overflow-wrap:anywhere]" onCloseAutoFocus={event => {
          event.preventDefault();
          if (ejection.invoker.isConnected) ejection.invoker.focus({ preventScroll: true });
        }}>
          <DialogTitle>Eject volume safely?</DialogTitle>
          <DialogDescription>{`Eject ${ejection.name} safely? Make sure files on this volume are closed.`}</DialogDescription>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" className="h-auto min-h-11 whitespace-normal py-2" onClick={dismissEjection}>Cancel</Button>
            <Button type="button" variant="default" className="h-auto min-h-11 whitespace-normal py-2" disabled={ejectingId !== null} onClick={confirmEjection}>Eject</Button>
          </div>
        </DialogContent>
      </Dialog> : null}
    </div>
  );
}

function VolumeCard({
  title,
  hint,
  used,
  deps,
  badge,
  badgeTone,
  pct,
}: {
  title: string;
  hint: string;
  used: string;
  deps: string;
  badge: string;
  badgeTone: "ready" | "warn" | "default";
  pct: number | null;
}) {
  return (
    <div className="rounded-lg bg-panel p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <HardDrive className="mt-0.5 size-4 text-muted" />
          <div>
            <p className="text-sm font-medium">{title}</p>
            <p className="text-xs text-subtle">{hint}</p>
          </div>
        </div>
        <Badge variant={badgeTone}>{badge}</Badge>
      </div>
      <Progress value={pct ?? 0} className="mt-4" />
      <div className="mt-3 flex justify-between text-xs text-muted">
        <span>Used</span>
        <span>{used}</span>
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted">
        <span>Dependencies</span>
        <span className="text-right">{deps}</span>
      </div>
    </div>
  );
}
