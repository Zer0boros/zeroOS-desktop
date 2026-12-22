"use client";

import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { bmiBand, bmiBandFill, formatDay } from "./bodyMath";
import type { BodyRange, PlotPoint } from "./types";
import { BmiScale } from "./Body";
import { CompactChart } from "./Charts";

export function BodyTab({ bmi, currentWeightKg, currentWeightDate, heightCm, openProfile, bodyRange, setBodyRange, bodyWeightChart, bmiHist }: {
  bmi: number | null; currentWeightKg: number | null; currentWeightDate: string | null; heightCm: number | null; openProfile: () => void; bodyRange: BodyRange; setBodyRange: (value: BodyRange) => void; bodyWeightChart: PlotPoint[]; bmiHist: PlotPoint[];
}) {
  return (
        <div className="mt-6 space-y-8">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              {bmi != null ? (
                <p className="text-3xl font-semibold tabular-nums" style={{ color: bmiBandFill(bmi) }}>
                  {bmi.toFixed(1)} <span className="text-sm font-normal text-muted">kg/m²</span>
                </p>
              ) : (
                <p className="text-2xl font-semibold">—</p>
              )}
              <p className="text-sm text-muted">
                {currentWeightKg != null ? `${currentWeightKg} kg` : "No weight"}
                {heightCm ? ` · ${heightCm} cm` : " · set height"}
                {currentWeightDate ? ` · ${formatDay(currentWeightDate)}` : ""}
              </p>
              {bmi != null && currentWeightKg != null && heightCm ? (
                <p className="mt-1 break-all font-mono text-xs text-subtle">
                  {currentWeightKg} / {(heightCm / 100).toFixed(2)}² = {bmi.toFixed(1)} · {bmiBand(bmi)} · screening, not a diagnosis
                </p>
              ) : null}
            </div>
            <Button variant="outline" size="sm" onClick={openProfile}>
              <Pencil className="size-3.5" />
              Edit profile
            </Button>
          </div>
          {bmi != null && heightCm ? <BmiScale recorded={bmi} heightCm={heightCm} /> : <p className="text-sm text-muted">Set height and a weight to calculate BMI.</p>}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">History window</p>
            <div className="flex gap-1" aria-label="Body chart range">
              {(["1y", "3y", "5y", "all"] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={bodyRange === id}
                  data-selected={bodyRange === id}
                  onClick={() => setBodyRange(id)}
                  className={cn("zero-action-row min-h-9 rounded-full px-3 text-xs", bodyRange === id ? "bg-elevated text-fg shadow-[var(--shadow-border)]" : "text-muted hover:text-fg")}
                >
                  {id === "1y" ? "1 Year" : id === "3y" ? "3 Years" : id === "5y" ? "5 Years" : "All"}
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-6 md:grid-cols-2">
            <div>
              <p className="text-sm font-medium">Weight</p>
              <CompactChart data={bodyWeightChart} y="Weight" color="var(--color-muted)" unit="kg" />
            </div>
            <div>
              <p className="text-sm font-medium">BMI history</p>
              <CompactChart data={bmiHist} y="BMI" color="var(--color-muted)" unit="" />
            </div>
          </div>
        </div>
  );
}
