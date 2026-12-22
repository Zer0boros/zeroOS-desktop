"use client";

import { cn } from "@/lib/utils";
import { formatDay } from "@/lib/zeroos/biovault";
import type { HealthEcgFile } from "@/lib/zeroos/bioVaultApi";
import type { MutableRefObject } from "react";
import type { PlotPoint, Range, WorkoutEntry } from "./types";
import { CompactChart, EcgStrip, HorizonTile, WorkoutTile } from "./shared";

export function TrendsTab({ range, setRange, rangeAutoRef, horizonSleep, horizonSleepAverage, sleepRecentMean, sleepPriorMean, horizonSteps, horizonHeart, horizonWeight, horizonEnergy, horizonWorkouts, horizonWorkoutSessions, horizonSpO2, horizonStand, horizonRespiratory, horizonWalkTest, horizonBp, horizonPulse, horizonWalkingHr, horizonHrv, heartWorkoutMarks, ecgFiles, orderedEcgFiles, selectedEcgFile, setSelectedEcgName }: {
  range: Range; setRange: (value: Range) => void; rangeAutoRef: MutableRefObject<boolean>; horizonSleep: PlotPoint[]; horizonSleepAverage: number | null; sleepRecentMean: number | null; sleepPriorMean: number | null; horizonSteps: PlotPoint[]; horizonHeart: PlotPoint[]; horizonWeight: PlotPoint[]; horizonEnergy: PlotPoint[]; horizonWorkouts: PlotPoint[]; horizonWorkoutSessions: WorkoutEntry[]; horizonSpO2: PlotPoint[]; horizonStand: PlotPoint[]; horizonRespiratory: PlotPoint[]; horizonWalkTest: PlotPoint[]; horizonBp: PlotPoint[]; horizonPulse: PlotPoint[]; horizonWalkingHr: PlotPoint[]; horizonHrv: PlotPoint[]; heartWorkoutMarks: PlotPoint[]; ecgFiles: HealthEcgFile[]; orderedEcgFiles: HealthEcgFile[]; selectedEcgFile: HealthEcgFile | null; setSelectedEcgName: (value: string) => void;
}) {
  return (
        <div className="mt-6 space-y-8">
          <section>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold">Horizon</h2>
                <p className="mt-1 text-sm text-muted">Long-view observed series. Short windows stay daily; longer windows are grouped for readability.</p>
              </div>
              <div className="flex max-w-full gap-1 overflow-x-auto pb-1" aria-label="Horizon range">
                {(["1w", "30d", "6m", "1y", "5y", "all"] as const).map((id) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={range === id}
                    data-selected={range === id}
                    onClick={() => { rangeAutoRef.current = false; setRange(id); }}
                    className={cn("zero-action-row min-h-9 shrink-0 rounded-full px-3 text-xs", range === id ? "bg-elevated text-fg shadow-[var(--shadow-border)]" : "text-muted hover:text-fg")}
                  >
                    {id === "1w" ? "1W" : id === "30d" ? "30D" : id === "6m" ? "6M" : id === "1y" ? "1Y" : id === "5y" ? "5Y" : "All"}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <HorizonTile
                label="Sleep"
                data={horizonSleep}
                unit="h"
                color="var(--color-ready)"
                value={horizonSleepAverage != null ? `${horizonSleepAverage.toFixed(1)} h` : "—"}
                detail={horizonSleep.length ? `Last recorded ${formatDay(horizonSleep[horizonSleep.length - 1].date ?? horizonSleep[horizonSleep.length - 1].t)}` : "No records"}
                note={sleepRecentMean != null && sleepPriorMean != null ? `7 days averaged ${sleepRecentMean.toFixed(1)} h. Prior 7 days averaged ${sleepPriorMean.toFixed(1)} h.` : undefined}
              />
              <HorizonTile label="Steps" data={horizonSteps} unit="" color="var(--color-accent)" />
              <HorizonTile label="Heart" data={horizonHeart} unit="bpm" color="var(--color-muted)" marks={heartWorkoutMarks} gapStep={range === "1w" || range === "30d" ? 1 : 7} />
              <HorizonTile label="Weight" data={horizonWeight} unit="kg" color="var(--color-accent)" />
              <HorizonTile label="Energy" data={horizonEnergy} unit="kcal" color="var(--color-accent)" subtitle="Apple Watch estimate · not measured calories" />
              <WorkoutTile data={horizonWorkouts} count={horizonWorkoutSessions.length} sessions={horizonWorkoutSessions} />
              {horizonSpO2.length ? <HorizonTile label="SpO2" data={horizonSpO2} unit="%" color="var(--color-ready)" /> : null}
              {horizonStand.length ? <HorizonTile label="Stand" data={horizonStand} unit="min" color="var(--color-muted)" /> : null}
            </div>
          </section>

          <details className="rounded-xl bg-elevated shadow-[var(--shadow-border)]">
            <summary className="cursor-pointer list-none px-4 py-4 text-sm font-medium sm:px-5">Deep Vitals</summary>
            <div className="space-y-6 border-t border-border px-4 py-4 sm:px-5">
              {horizonRespiratory.length || horizonWalkTest.length || horizonBp.length || horizonPulse.length || horizonWalkingHr.length || horizonHrv.length || ecgFiles.length ? (
                <>
                  {horizonRespiratory.length ? (
                    <div>
                      <p className="text-sm font-medium">Respiratory rate</p>
                      <p className="mt-1 text-xs text-subtle">{formatDay(horizonRespiratory[horizonRespiratory.length - 1].date ?? horizonRespiratory[horizonRespiratory.length - 1].t)}</p>
                      <CompactChart data={horizonRespiratory} y="Respiratory rate" color="var(--color-muted)" unit="/min" rollup="none" />
                    </div>
                  ) : null}
                  {horizonWalkTest.length ? (
                    <div>
                      <p className="text-sm font-medium">Six-minute walk</p>
                      <p className="mt-1 text-xs text-subtle">{formatDay(horizonWalkTest[horizonWalkTest.length - 1].date ?? horizonWalkTest[horizonWalkTest.length - 1].t)}</p>
                      <CompactChart data={horizonWalkTest} y="Six-minute walk" color="var(--color-muted)" unit="m" rollup="none" sparse />
                    </div>
                  ) : null}
                  {horizonBp.length ? (
                    <div>
                      <p className="text-sm font-medium">Blood pressure</p>
                      <p className="mt-1 text-xs text-subtle">Systolic · {formatDay(horizonBp[horizonBp.length - 1].date ?? horizonBp[horizonBp.length - 1].t)}</p>
                      <CompactChart data={horizonBp} y="Blood pressure" color="var(--color-muted)" unit="mmHg" rollup="none" />
                    </div>
                  ) : null}
                  {horizonPulse.length ? (
                    <div>
                      <p className="text-sm font-medium">Pulse</p>
                      <p className="mt-1 text-xs text-subtle">{formatDay(horizonPulse[horizonPulse.length - 1].date ?? horizonPulse[horizonPulse.length - 1].t)}</p>
                      <CompactChart data={horizonPulse} y="Pulse" color="var(--color-muted)" unit="bpm" rollup="none" />
                    </div>
                  ) : null}
                  {horizonWalkingHr.length ? (
                    <div>
                      <p className="text-sm font-medium">Walking HR</p>
                      <p className="mt-1 text-xs text-subtle">{formatDay(horizonWalkingHr[horizonWalkingHr.length - 1].date ?? horizonWalkingHr[horizonWalkingHr.length - 1].t)}</p>
                      <CompactChart data={horizonWalkingHr} y="Walking HR" color="var(--color-muted)" unit="bpm" rollup="none" />
                    </div>
                  ) : null}
                  {horizonHrv.length ? (
                    <div>
                      <p className="text-sm font-medium">HRV (SDNN, ms)</p>
                      <p className="mt-1 text-xs text-subtle">{formatDay(horizonHrv[horizonHrv.length - 1].date ?? horizonHrv[horizonHrv.length - 1].t)}</p>
                      <CompactChart data={horizonHrv} y="HRV (SDNN, ms)" color="var(--color-muted)" unit="ms" rollup="none" />
                    </div>
                  ) : null}
                  {ecgFiles.length ? (
                    <div>
                      <p className="text-sm font-medium">ECG files</p>
                      {selectedEcgFile ? <EcgStrip file={selectedEcgFile} /> : null}
                      <ul className="mt-3 divide-y divide-border text-sm">
                        {orderedEcgFiles.map((ecg) => (
                          <li key={ecg.name} className="py-1">
                            <button type="button" onClick={() => setSelectedEcgName(ecg.name)} className={cn("zero-action-row w-full rounded-md px-2 py-2 text-left text-sm", selectedEcgFile?.name === ecg.name ? "bg-panel/60" : "")} aria-pressed={selectedEcgFile?.name === ecg.name}>
                              <span className="block truncate">{ecg.date ? formatDay(ecg.date) : "Recorded date unavailable"} · {ecg.classification ?? "Classification unavailable"}</span>
                              <span className="mt-0.5 block truncate text-xs text-subtle">{ecg.name}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </>
              ) : <p className="text-sm text-muted">No archived metrics on file.</p>}
            </div>
          </details>
        </div>
  );
}
