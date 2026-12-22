"use client";

import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatDay, type AppleImport } from "@/lib/zeroos/biovault";
import type { HealthDailyPoint } from "@/lib/zeroos/bioVaultApi";
import type { RefObject } from "react";
import type { LatestWindow, PlotPoint } from "./types";
import { LatestTile } from "./shared";

export function HealthTab({ latestDisplayDate, latestWindow, setLatestWindow, latestSleepAverage, latestSleepValues, latestSleepSeries, latestStepsAverage, latestStepValues, latestStepsSeries, latestHeartAverage, latestHeartMin, latestHeartMax, latestHeartPoints, latestHeartSeries, appleImport, fileRef, ecgCount }: {
  latestDisplayDate: string | null; latestWindow: LatestWindow; setLatestWindow: (value: LatestWindow) => void;
  latestSleepAverage: number | null; latestSleepValues: number[]; latestSleepSeries: PlotPoint[];
  latestStepsAverage: number | null; latestStepValues: number[]; latestStepsSeries: PlotPoint[];
  latestHeartAverage: number | null; latestHeartMin: number | null; latestHeartMax: number | null; latestHeartPoints: HealthDailyPoint[]; latestHeartSeries: PlotPoint[];
  appleImport: AppleImport | null; fileRef: RefObject<HTMLInputElement | null>; ecgCount: number;
}) {
  return (
        <div className="mt-6 space-y-8">
          <section>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold">Latest</h2>
                <p className="mt-1 text-sm text-muted">{latestDisplayDate ? formatDay(latestDisplayDate) : "—"}</p>
              </div>
              <div className="flex gap-1" aria-label="Latest window">
                {(["day", "week"] as const).map((id) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={latestWindow === id}
                    data-selected={latestWindow === id}
                    onClick={() => setLatestWindow(id)}
                    className={cn("zero-action-row min-h-9 rounded-full px-3 text-xs", latestWindow === id ? "bg-elevated text-fg shadow-[var(--shadow-border)]" : "text-muted hover:text-fg")}
                  >
                    {id === "day" ? "Day" : "Week"}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <LatestTile
                label="Sleep"
                headline={latestSleepAverage != null ? `${latestSleepAverage.toFixed(1)} h` : "—"}
                detail={latestSleepValues.length ? `${latestSleepValues.length} night${latestSleepValues.length === 1 ? "" : "s"} recorded` : "No records"}
                data={latestSleepSeries}
                unit="h"
                color="var(--color-ready)"
                gapStep={1}
              />
              <LatestTile
                label="Steps"
                headline={latestStepsAverage != null ? `${Math.round(latestStepsAverage).toLocaleString()} steps` : "—"}
                detail={latestStepValues.length ? `${latestStepValues.length} day${latestStepValues.length === 1 ? "" : "s"} recorded` : "No records"}
                data={latestStepsSeries}
                unit=""
                color="var(--color-accent)"
                gapStep={1}
              />
              <LatestTile
                label="Heart"
                headline={latestHeartAverage != null ? `${Math.round(latestHeartAverage)} bpm${latestHeartMin != null && latestHeartMax != null ? ` · ${Math.round(latestHeartMin)}–${Math.round(latestHeartMax)}` : ""}` : "—"}
                detail={latestHeartPoints.length ? `${latestHeartPoints.length} day${latestHeartPoints.length === 1 ? "" : "s"} recorded` : "No records"}
                data={latestHeartSeries}
                unit="bpm"
                color="var(--color-muted)"
                marks={latestHeartSeries.filter((point) => !!point.workout)}
                gapStep={1}
              />
            </div>
          </section>
          <div className="rounded-xl bg-elevated p-4 shadow-[var(--shadow-border)]">
            <p className="text-sm font-medium">Apple Health export</p>
            <p className="mt-1 text-sm text-muted">
              {appleImport
                ? `Last import ${appleImport.fileName} · ${new Date(appleImport.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}. Each import replaces the previous Apple Health samples. Manual entries stay.`
                : "Not imported. iPhone Health → profile → Export All Health Data. Select the export .zip or export.xml."}
            </p>
            <p className="mt-2 text-xs text-subtle">Raw XML stays on this Mac. Other BioVault panels remain available in their existing tabs.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                <Upload className="size-3.5" />
                Import Apple Health
              </Button>
            </div>
            {ecgCount ? (
              <p className="mt-3 text-xs text-subtle">{ecgCount} Apple Watch ECG file{ecgCount === 1 ? "" : "s"} archived with this import. ECG samples remain files for review; they are not interpreted as a diagnosis.</p>
            ) : null}
          </div>
        </div>
  );
}
