"use client";

import { Button } from "@/components/ui/button";
import { DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { bmiBand, calcBmi, formatDay, formatTimestamp, formatWhen, labsOnDate, labsOutside, namedOutside, originLabel, seriesOf, sourceLabel, type AppleImport, type LabResult, type Measurement, type TimelineItem, type VaultFile } from "@/lib/zeroos/biovault";
import { Spark, changeKindLabel } from "./shared";

export function ChangeDetail({
  item,
  measurements,
  labs,
  files,
  appleImport,
  heightCm,
  onOpenLabs,
}: {
  item: TimelineItem;
  measurements: Measurement[];
  labs: LabResult[];
  files: VaultFile[];
  appleImport: AppleImport | null;
  heightCm: number | null;
  onOpenLabs: (date: string) => void;
}) {
  const file = files.find((f) => f.id === item.sourceFileId);
  const measure = item.measurementId ? measurements.find((m) => m.id === item.measurementId) : undefined;
  const prevMeasure = measure
    ? [...measurements]
        .filter(
          (m) =>
            m.type === measure.type &&
            m.source !== "apple_health" &&
            m.id !== measure.id &&
            (m.date < measure.date || (m.date === measure.date && m.createdAt < measure.createdAt)),
        )
        .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)[0]
    : undefined;
  const panel = item.panelDate ? labsOnDate(labs, item.panelDate) : [];
  const panelOut = labsOutside(panel);
  const outNames = namedOutside(panelOut);
  const thisBmi = measure?.type === "weight" && heightCm ? calcBmi(measure.values.kg, heightCm) : null;
  const spark = measure
    ? seriesOf(measurements.filter((m) => m.source !== "apple_health"), measure.type).map((m) => ({
        t: m.date,
        v: measure.type === "bp" ? m.values.sys : (Object.values(m.values)[0] ?? 0),
      }))
    : [];

  return (
    <>
      <DialogTitle>{item.title}</DialogTitle>
      <DialogDescription>
        {changeKindLabel(item.kind, item.source)} · occurred {formatWhen(item.date, item.eventTime)}
        {item.changedAt != null && formatTimestamp(item.changedAt) ? ` · changed ${formatTimestamp(item.changedAt)}` : ""}
      </DialogDescription>
      <div className="mt-4 space-y-2 text-sm">
        {measure?.type === "weight" ? (
          <>
            <p><span className="text-muted">Weight · </span>{measure.values.kg} kg</p>
            <p><span className="text-muted">Recorded · </span>{formatWhen(measure.date, measure.time)}</p>
            {prevMeasure ? (
              <p>
                <span className="text-muted">Previous on file · </span>
                {prevMeasure.values.kg} kg · {formatDay(prevMeasure.date)}
              </p>
            ) : null}
            {thisBmi != null && heightCm ? (
              <p>
                <span className="text-muted">BMI · </span>
                {thisBmi.toFixed(1)} at {heightCm} cm · {bmiBand(thisBmi)}
              </p>
            ) : null}
          </>
        ) : measure?.type === "bp" ? (
          <>
            <p>
              <span className="text-muted">Blood pressure · </span>
              {measure.values.sys}/{measure.values.dia} mmHg
              {measure.values.pulse ? ` · pulse ${measure.values.pulse}` : ""}
            </p>
            <p><span className="text-muted">Recorded · </span>{formatWhen(measure.date, measure.time)}</p>
            {prevMeasure ? (
              <p>
                <span className="text-muted">Previous on file · </span>
                {prevMeasure.values.sys}/{prevMeasure.values.dia} mmHg · {formatDay(prevMeasure.date)}
              </p>
            ) : null}
          </>
        ) : item.panelDate ? (
          <>
            <p>
              <span className={panelOut.length ? "text-fail" : "text-ready"}>
                {panelOut.length} of {panel.length} outside reported range
              </span>
            </p>
            {outNames.names ? <p className="text-fail">{outNames.names}{outNames.more ? " and more" : ""}</p> : null}
          </>
        ) : item.source === "apple_health" && appleImport ? (
          <p className="text-muted">{item.detail}</p>
        ) : (
          <p className="text-muted">{item.detail}</p>
        )}

        {spark.length >= 2 ? (
          <div className="max-w-full overflow-hidden py-2">
            <Spark
              series={spark}
              color={measure?.type === "bp" ? "var(--color-ready)" : "var(--color-accent)"}
            />
          </div>
        ) : null}

        <div className="mt-4 rounded-lg bg-elevated p-3">
          <p className="text-[11px] font-medium tracking-[0.16em] text-subtle uppercase">On file</p>
          {file ? (
            <p className="mt-2">
              <span className="text-muted">Document · </span>
              {file.name} · added {formatDay(file.date)}
            </p>
          ) : item.source === "apple_health" && appleImport ? (
            <p className="mt-2">
              <span className="text-muted">Export · </span>
              {appleImport.fileName} · imported {formatDay(item.date)}
            </p>
          ) : (
            <p className="mt-2 text-muted">No source document on file.</p>
          )}
          <p className="mt-2">
            <span className="text-muted">Source · </span>
            {sourceLabel(item.source)}
            {item.origin ? ` · ${originLabel(item.origin)}` : ""}
          </p>
          {item.source === "apple_health" ? (
            <p className="mt-2 text-muted">
              This import replaced previous Apple Health samples. Manual entries were kept. Body profile height/weight may be updated from the latest export; blood pressure remains a manual record.
            </p>
          ) : measure ? (
            <p className="mt-2 text-muted">
              Event occurred on {formatWhen(measure.date, measure.time)}. An empty source file does not change this measurement.
            </p>
          ) : item.panelDate ? (
            <p className="mt-2 text-muted">
              Status is compared only to the interval printed on that report. Not a diagnosis.
            </p>
          ) : null}
          <p className="mt-3 text-xs text-subtle">
            Evidence stays with the file. Observed values are not diagnoses.
          </p>
        </div>

        {file ? (
          <Button variant="outline" size="sm" className="mt-2" onClick={() => toast(`Would open ${file.name} on this Mac.`)}>
            Open source document
          </Button>
        ) : null}
        {item.panelDate ? (
          <Button variant="outline" size="sm" className="mt-2" onClick={() => onOpenLabs(item.panelDate!)}>
            View panel in Labs
          </Button>
        ) : null}
      </div>
    </>
  );
}
