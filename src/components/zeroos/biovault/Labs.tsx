"use client";

import { cn } from "@/lib/utils";
import { LAB_GROUPS, formatDay, labStatus, previousLab, seriesLab, type LabResult } from "@/lib/zeroos/biovault";
import { Meta } from "../primitives";
import type { LabFilter } from "./types";
import { LabRow } from "./shared";

export function LabsTab({ panelDate, fileById, viewedPanel, viewedOut, labFilter, setLabFilter, panelDates, setLabPanelDate, labs, setLabOpen }: {
  panelDate: string | null; fileById: (id?: string) => { name: string } | undefined; viewedPanel: LabResult[]; viewedOut: LabResult[]; labFilter: LabFilter; setLabFilter: (value: LabFilter) => void; panelDates: string[]; setLabPanelDate: (value: string) => void; labs: LabResult[]; setLabOpen: (value: LabResult) => void;
}) {
  return (
        <div className="mt-6 space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-lg font-semibold">{panelDate ? formatDay(panelDate) : "No labs"}</p>
              <p className="text-sm text-muted">
                {viewedPanel.length} results extracted from {fileById(viewedPanel[0]?.sourceFileId)?.name ?? "the report"}
              </p>
              {viewedPanel.length ? (
                <p className={cn("text-sm", viewedOut.length ? "text-fail" : "text-ready")}>
                  {viewedOut.length} of {viewedPanel.length} outside reported range
                </p>
              ) : null}
            </div>
            <div className="flex gap-1">
              {([
                ["all", "All"],
                ["out", "Outside range"],
                ["none", "No range"],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={labFilter === id}
                  data-selected={labFilter === id}
                  onClick={() => setLabFilter(id)}
                  className={cn("zero-action-row min-h-9 rounded-full px-3 text-xs", labFilter === id ? "bg-elevated text-fg shadow-[var(--shadow-border)]" : "text-muted hover:text-fg")}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {panelDates.length > 1 ? (
            <div className="flex flex-wrap gap-1">
              {panelDates.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={panelDate === d}
                  data-selected={panelDate === d}
                  onClick={() => setLabPanelDate(d)}
                  className={cn("zero-action-row min-h-9 rounded-full px-3 text-xs", panelDate === d ? "bg-elevated text-fg shadow-[var(--shadow-border)]" : "text-muted hover:text-fg")}
                >
                  {formatDay(d)}
                </button>
              ))}
            </div>
          ) : null}
          <div>
            {LAB_GROUPS.map((group) => {
              const rows = group.analytes
                .map((name) => viewedPanel.find((l) => l.analyte === name))
                .filter((r): r is LabResult => !!r)
                .filter((r) => {
                  const st = labStatus(r);
                  if (labFilter === "out") return st === "high" || st === "low";
                  if (labFilter === "none") return st === "unknown";
                  return true;
                });
              if (!rows.length) return null;
              return (
                <div key={group.id} className="mb-6">
                  <Meta>{group.label}</Meta>
                  {rows.map((r) => (
                    <LabRow
                      key={r.id}
                      r={r}
                      prev={previousLab(labs, r.analyte, r.date)}
                      series={seriesLab(labs, r.analyte)}
                      onOpen={() => setLabOpen(r)}
                    />
                  ))}
                </div>
              );
            })}
            {viewedPanel
              .filter((r) => !LAB_GROUPS.some((g) => g.analytes.includes(r.analyte)))
              .filter((r) => {
                const st = labStatus(r);
                if (labFilter === "out") return st === "high" || st === "low";
                if (labFilter === "none") return st === "unknown";
                return true;
              })
              .map((r) => (
                <LabRow key={r.id} r={r} prev={previousLab(labs, r.analyte, r.date)} series={seriesLab(labs, r.analyte)} onOpen={() => setLabOpen(r)} />
              ))}
          </div>
          <p className="text-xs text-subtle">
            Reported limits are shown only for imported records. The small graph is the same test on earlier reports, oldest to newest — years under the dots. Open a row for the full chart. Not a diagnosis.
          </p>
        </div>
  );
}
