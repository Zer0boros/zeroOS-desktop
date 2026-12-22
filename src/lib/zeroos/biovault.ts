import { formatDay } from "../../components/zeroos/biovault/bodyMath";
export { calcBmi, kgForBmi, BMI_SCALE, bmiBand, bmiBandFill, bmiMarkerPct, formatDay } from "../../components/zeroos/biovault/bodyMath";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { parseAppleHealthXml } from "./appleHealth";
import { archivePreSupervisorPayload, holdsSupervisorOwnedFields } from "./bioVaultBrowserCopy";

export type SourceKind = "manual" | "lab" | "prescription" | "radiology" | "apple_health";
export type Origin = "entered" | "extracted" | "apple_health" | "profile-backfill";
export type MeasureType = "weight" | "bp" | "hr" | "resting_hr" | "temp" | "glucose" | "spo2" | "steps" | "exercise";
export type RangeStatus = "in" | "high" | "low" | "unknown";
export type MedStatus = "active" | "scheduled" | "past";

export type Measurement = {
  id: string;
  type: MeasureType;
  values: Record<string, number>;
  unit: string;
  date: string;
  time?: string;
  source: SourceKind;
  origin: Origin;
  sourceFileId?: string;
  createdAt: number;
  notes?: string;
};

export const MANUAL_MEASUREMENT_OPTIONS = [
  { id: "weight", label: "Weight", available: true },
  { id: "bp", label: "Blood pressure", available: false },
  { id: "hr", label: "Heart rate", available: false },
  { id: "temp", label: "Temperature", available: false },
  { id: "glucose", label: "Glucose", available: false },
  { id: "spo2", label: "Oxygen", available: false },
] as const satisfies readonly { id: MeasureType; label: string; available: boolean }[];

/** Run manual-measurement persistence and success effects only for supported kinds. */
export async function submitAvailableManualMeasurement(
  type: MeasureType,
  saveWeight: () => Promise<unknown>,
  onSaved: () => void,
) {
  if (type !== "weight") return false;
  await saveWeight();
  onSaved();
  return true;
}

export type LabResult = {
  id: string;
  analyte: string;
  value: number;
  unit: string;
  date: string;
  sourceFileId: string;
  origin: Origin;
  source: SourceKind;
  refLow?: number;
  refHigh?: number;
  createdAt: number;
};

export function labStatus(r: LabResult): RangeStatus {
  if (r.refLow == null && r.refHigh == null) return "unknown";
  if (r.refLow != null && r.value < r.refLow) return "low";
  if (r.refHigh != null && r.value > r.refHigh) return "high";
  return "in";
}

export function labRangeText(r: LabResult) {
  if (r.refLow != null && r.refHigh != null) return `${r.refLow}–${r.refHigh} ${r.unit}`;
  if (r.refHigh != null) return `< ${r.refHigh} ${r.unit}`;
  if (r.refLow != null) return `> ${r.refLow} ${r.unit}`;
  return "No range on file";
}

export function labStatusLabel(s: RangeStatus) {
  return s === "in"
    ? "In reported range"
    : s === "high"
      ? "Above reported range"
      : s === "low"
        ? "Below reported range"
        : "No range on file";
}

export const LAB_GROUPS: { id: string; label: string; analytes: string[] }[] = [
  { id: "glucose", label: "Glucose", analytes: ["HbA1c", "Glucose"] },
  { id: "lipids", label: "Lipids", analytes: ["Total cholesterol", "LDL cholesterol", "HDL cholesterol", "Triglycerides"] },
  { id: "thyroid", label: "Thyroid", analytes: ["TSH", "Free T4"] },
  { id: "kidney", label: "Kidney", analytes: ["eGFR", "Creatinine", "Urea", "Sodium", "Potassium"] },
  { id: "liver", label: "Liver", analytes: ["ALT", "AST", "GGT"] },
  { id: "blood", label: "Blood count", analytes: ["Haemoglobin", "White cells", "Platelets"] },
  { id: "other", label: "Other", analytes: ["Vitamin D"] },
];

export function labsOutside(rows: LabResult[]) {
  return rows.filter((l) => {
    const s = labStatus(l);
    return s === "high" || s === "low";
  });
}

export function previousLab(list: LabResult[], analyte: string, beforeDate: string) {
  return [...list]
    .filter((l) => l.analyte === analyte && l.date < beforeDate)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)[0];
}

export function labDates(list: LabResult[]) {
  return [...new Set(list.map((l) => l.date))].sort((a, b) => b.localeCompare(a));
}

export function labTone(s: RangeStatus) {
  if (s === "in") return "text-ready";
  if (s === "high" || s === "low") return "text-fail";
  return "text-muted";
}

export type MedCourse = "ongoing" | "until_finished" | "until_review" | "end_date";

export type Medication = {
  id: string;
  name: string;
  strength: string;
  dose: string;
  frequency: string;
  times: string[];
  start: string;
  end?: string;
  source: SourceKind;
  sourceFileId?: string;
  instructions?: string;
  stopKind?: "end_date" | "document_stop";
  course?: MedCourse;
  quantity?: string;
  quantityCount?: number;
  dosesPerDay?: number;
  lastDispensed?: string;
  refillsOnFile?: number;
  reviewDate?: string;
};

export function medStatus(m: Medication, now = new Date()): MedStatus {
  const start = new Date(`${m.start}T00:00:00`);
  if (Number.isNaN(start.getTime())) return "past";
  if (start > now) return "scheduled";
  if (m.end) {
    const end = new Date(`${m.end}T23:59:59`);
    if (!Number.isNaN(end.getTime()) && end < now) return "past";
  }
  return "active";
}

export function packDays(m: Medication) {
  if (!m.quantityCount || !m.dosesPerDay || m.dosesPerDay <= 0) return null;
  return Math.floor(m.quantityCount / m.dosesPerDay);
}

export function packUntil(m: Medication) {
  const days = packDays(m);
  if (days == null) return null;
  const from = m.lastDispensed ?? m.start;
  const d = new Date(`${from}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

export function namedOutside(out: { analyte: string }[], cap = 5) {
  if (!out.length) return { names: "", more: false };
  if (out.length <= cap) return { names: out.map((l) => l.analyte).join(" · "), more: false };
  return { names: out.slice(0, 4).map((l) => l.analyte).join(" · "), more: true };
}

export type VaultFile = {
  id: string;
  name: string;
  date: string;
  type: string;
  source: SourceKind;
  /** Mutation/import time when the owning service records it. */
  changedAt?: number;
};

export type Note = {
  id: string;
  date: string;
  title: string;
  body: string;
  sourceFileId?: string;
  source: SourceKind;
};

export type BodyProfile = {
  heightCm: number | null;
  heightUnit: "cm";
};

export type TimelineItem = {
  id: string;
  date: string;
  /** Event/measurement clock time, only when the source preserves it. */
  eventTime?: string;
  kind: "measure" | "rx" | "file" | "note" | "imaging" | "lab";
  title: string;
  detail: string;
  source: SourceKind;
  origin?: Origin;
  sourceFileId?: string;
  measurementId?: string;
  medicationId?: string;
  labId?: string;
  panelDate?: string;
  rxEvent?: "start" | "stop";
  /** When BioVault was changed, when that mutation timestamp is persisted. */
  changedAt?: number;
  /** Kept for compatibility with older callers that use it as a tie-breaker. */
  createdAt?: number;
};

export type AppleWorkout = {
  activity: string;
  date: string;
  time?: string;
  durationMin: number;
};

export type AppleImport = {
  at: number;
  fileName: string;
  counts: Record<string, number>;
  workouts: AppleWorkout[];
  sleepMinutesByDate: { date: string; minutes: number }[];
  skipped: number;
};




export function formatWhen(date: string, time?: string) {
  return time ? `${formatDay(date)} ${time}` : formatDay(date);
}

/** Render a persisted mutation timestamp at the precision the service stores. */
export function formatTimestamp(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function eventSortValue(item: TimelineItem) {
  if (item.eventTime) {
    const precise = Date.parse(`${item.date}T${item.eventTime}`);
    if (Number.isFinite(precise)) return precise;
  }
  const dateOnly = Date.parse(`${item.date}T12:00:00`);
  return Number.isFinite(dateOnly) ? dateOnly : 0;
}

export function sortTimeline(items: TimelineItem[]) {
  return [...items].sort(
    (a, b) => eventSortValue(b) - eventSortValue(a)
      || (b.changedAt ?? b.createdAt ?? 0) - (a.changedAt ?? a.createdAt ?? 0)
      || a.id.localeCompare(b.id),
  );
}

/** Mutation-time view used by Recent Changes; event dates remain Timeline's job. */
export function recentTimelineChanges(items: TimelineItem[], now = Date.now(), days = 365) {
  const windowMs = days * 86400000;
  return items
    .filter((item) => item.changedAt != null && Number.isFinite(item.changedAt) && Math.abs(now - item.changedAt) <= windowMs)
    .sort((a, b) => (b.changedAt! - a.changedAt!) || eventSortValue(b) - eventSortValue(a) || a.id.localeCompare(b.id));
}

export function dailySum(list: Measurement[], pick: (m: Measurement) => number) {
  const map = new Map<string, number>();
  for (const m of list) map.set(m.date, (map.get(m.date) ?? 0) + pick(m));
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({ date, t: formatDay(date), v }));
}

export function dailyAvg(list: Measurement[], pick: (m: Measurement) => number) {
  const map = new Map<string, { s: number; n: number }>();
  for (const m of list) {
    const cur = map.get(m.date) ?? { s: 0, n: 0 };
    cur.s += pick(m);
    cur.n += 1;
    map.set(m.date, cur);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { s, n }]) => ({ date, t: formatDay(date), v: Math.round(s / n) }));
}

export function hourOf(m: Measurement) {
  if (!m.time) return null;
  const h = Number(m.time.slice(0, 2));
  return Number.isFinite(h) ? h : null;
}

export function hrSpikes(list: Measurement[], minBpm = 100) {
  return [...list]
    .filter((m) => m.type === "hr" && (m.values.bpm ?? 0) >= minBpm)
    .sort((a, b) => (b.values.bpm ?? 0) - (a.values.bpm ?? 0));
}

export function morningVsRest(list: Measurement[]) {
  const morning: number[] = [];
  const rest: number[] = [];
  for (const m of list.filter((x) => x.type === "hr")) {
    const h = hourOf(m);
    if (h == null) continue;
    if (h >= 5 && h < 9) morning.push(m.values.bpm);
    else rest.push(m.values.bpm);
  }
  if (!morning.length || !rest.length) return null;
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  return {
    morning: Math.round(avg(morning)),
    rest: Math.round(avg(rest)),
    morningN: morning.length,
    restN: rest.length,
  };
}

export function sourceLabel(s: SourceKind) {
  return s === "manual"
    ? "Manual"
    : s === "lab"
      ? "Lab"
      : s === "prescription"
        ? "Rx"
        : s === "radiology"
          ? "Radiology"
          : "Apple Health";
}

export function originLabel(o: Origin) {
  return o === "entered"
    ? "Manually entered"
    : o === "profile-backfill"
      ? "Profile backfill"
    : o === "extracted"
      ? "Extracted from document"
      : "Imported from Apple Health export";
}

export function latestLab(list: LabResult[], analyte?: string) {
  const rows = analyte ? list.filter((l) => l.analyte === analyte) : list;
  return [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)[0];
}

export function labsOnDate(list: LabResult[], date: string) {
  return list.filter((l) => l.date === date);
}

export function seriesLab(list: LabResult[], analyte: string) {
  return [...list].filter((l) => l.analyte === analyte).sort((a, b) => a.date.localeCompare(b.date));
}

export function latestOf(list: Measurement[], type: MeasureType) {
  return [...list]
    .filter((m) => m.type === type)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)[0];
}

export function seriesOf(list: Measurement[], type: MeasureType) {
  return [...list].filter((m) => m.type === type).sort((a, b) => a.date.localeCompare(b.date));
}

/** Merge service/browser views without rendering one persisted measurement twice. */
export function mergeMeasurements(...lists: Measurement[][]) {
  const byId = new Map<string, Measurement>();
  for (const measurement of lists.flat()) byId.set(measurement.id, measurement);
  return [...byId.values()];
}

/**
 * Browser-stored manual BP was prototype state, not Supervisor-owned evidence.
 * Keep the persisted record intact while excluding it from authoritative views.
 */
export function authoritativeStoredMeasurements(measurements: Measurement[]) {
  return measurements.filter((measurement) => measurement.type !== "bp");
}

export function filterRange(list: Measurement[], range: "90d" | "1y" | "all") {
  if (range === "all") return list;
  const last = list[list.length - 1];
  const end = last ? new Date(`${last.date}T12:00:00`) : new Date();
  const days = range === "90d" ? 90 : 365;
  const start = new Date(end);
  start.setDate(start.getDate() - days);
  return list.filter((m) => new Date(`${m.date}T12:00:00`) >= start);
}

export function compareRecent(days: { date: string; v: number }[]) {
  if (days.length < 8) return null;
  const last = days[days.length - 1].date;
  const end = new Date(`${last}T12:00:00`);
  if (Number.isNaN(end.getTime())) return null;
  const recentStart = new Date(end);
  recentStart.setDate(end.getDate() - 6);
  const y = recentStart.getFullYear();
  const mo = String(recentStart.getMonth() + 1).padStart(2, "0");
  const da = String(recentStart.getDate()).padStart(2, "0");
  const r0 = `${y}-${mo}-${da}`;
  const recent = days.filter((d) => d.date >= r0 && d.date <= last);
  const base = days.filter((d) => d.date < r0);
  if (recent.length < 3 || base.length < 3) return null;
  const mean = (xs: { v: number }[]) => xs.reduce((s, d) => s + d.v, 0) / xs.length;
  const rm = mean(recent);
  const bm = mean(base);
  if (!Number.isFinite(rm) || !Number.isFinite(bm) || bm === 0) return null;
  return {
    recentMean: rm,
    baseMean: bm,
    pct: ((rm - bm) / bm) * 100,
    recentN: recent.length,
    baseN: base.length,
  };
}

export function buildTimeline(
  measurements: Measurement[],
  medications: Medication[],
  files: VaultFile[],
  notes: Note[],
  labs: LabResult[] = [],
  appleImport: AppleImport | null = null,
): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const m of measurements) {
    if (m.source === "apple_health") continue;
    const title =
      m.type === "weight"
        ? `Weight ${m.values.kg} kg`
        : m.type === "bp"
          ? `Blood pressure ${m.values.sys}/${m.values.dia} mmHg`
          : m.type === "hr"
            ? `Heart rate ${m.values.bpm} bpm`
            : m.type === "steps"
              ? `Steps ${m.values.count}`
              : `${m.type} ${Object.values(m.values)[0]} ${m.unit}`;
    items.push({
      id: `tl_${m.id}`,
      date: m.date,
      eventTime: m.time,
      kind: "measure",
      title,
      detail: originLabel(m.origin),
      source: m.source,
      origin: m.origin,
      sourceFileId: m.sourceFileId,
      measurementId: m.id,
      changedAt: m.createdAt,
      createdAt: m.createdAt,
    });
  }
  if (appleImport) {
    const d = new Date(appleImport.at);
    const date = Number.isNaN(d.getTime())
      ? new Date().toISOString().slice(0, 10)
      : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const parts = Object.entries(appleImport.counts).map(([k, n]) => `${n} ${k}`);
    items.push({
      id: `tl_apple_${appleImport.at}`,
      date,
      kind: "file",
      title: `Apple Health import · ${appleImport.fileName}`,
      detail: parts.join(" · ") || "export",
      source: "apple_health",
      origin: "apple_health",
      changedAt: appleImport.at,
      createdAt: appleImport.at,
    });
  }
  const labGroups = new Map<string, LabResult[]>();
  for (const lab of labs) {
    const k = `${lab.date}|${lab.sourceFileId}`;
    const arr = labGroups.get(k) ?? [];
    arr.push(lab);
    labGroups.set(k, arr);
  }
  for (const [k, rows] of labGroups) {
    const [date, fileId] = k.split("|");
    const out = labsOutside(rows).length;
    items.push({
      id: `tl_labpanel_${k}`,
      date,
      kind: "lab",
      title: `${rows.length} lab results`,
      detail: `${out} of ${rows.length} outside reported range`,
      source: "lab",
      origin: "extracted",
      sourceFileId: fileId,
      panelDate: date,
      changedAt: Math.max(...rows.map((row) => row.createdAt).filter((value) => Number.isFinite(value)), 0) || undefined,
    });
  }
  for (const rx of medications) {
    items.push({
      id: `tl_start_${rx.id}`,
      date: rx.start,
      kind: "rx",
      title: `${rx.name} started`,
      detail: `${rx.strength} · ${rx.frequency}`,
      source: rx.source,
      sourceFileId: rx.sourceFileId,
      medicationId: rx.id,
      rxEvent: "start",
    });
    if (rx.end) {
      items.push({
        id: `tl_stop_${rx.id}`,
        date: rx.end,
        kind: "rx",
        title: `${rx.name} stopped`,
        detail: `${rx.strength} · ${rx.frequency}`,
        source: rx.source,
        sourceFileId: rx.sourceFileId,
        medicationId: rx.id,
        rxEvent: "stop",
      });
    }
  }
  for (const f of files) {
    if (f.source === "lab") continue;
    items.push({
      id: `tl_file_${f.id}`,
      date: f.date,
      kind: f.source === "radiology" && f.type === "X-ray" ? "imaging" : "file",
      title: f.name,
      detail: f.type,
      source: f.source,
      sourceFileId: f.id,
      changedAt: f.changedAt,
    });
  }
  for (const n of notes) {
    items.push({
      id: `tl_note_${n.id}`,
      date: n.date,
      kind: n.source === "radiology" ? "imaging" : "note",
      title: n.title,
      detail: n.body,
      source: n.source,
      sourceFileId: n.sourceFileId,
    });
  }
  return sortTimeline(items);
}

export function retrieveVault(
  q: string,
  ctx: {
    measurements: Measurement[];
    medications: Medication[];
    files: VaultFile[];
    notes: Note[];
    labs: LabResult[];
    heightCm: number | null;
  },
) {
  const s = q.toLowerCase();
  const fileName = (id?: string) => ctx.files.find((f) => f.id === id)?.name;
  if (/break|broke|bone|fracture|x-?ray|wrist|radius/.test(s)) {
    const n = ctx.notes.find((x) => /fracture|radius/i.test(x.title));
    if (!n) return "No fracture or x-ray report is stored in this vault.";
    return `${n.title} on ${formatDay(n.date)}. Source: ${fileName(n.sourceFileId) ?? "radiology file"} and wrist-xray-2023.jpg. I am quoting the report in the vault. I am not a radiologist.`;
  }
  if (/height|tall|cm/.test(s)) {
    return ctx.heightCm
      ? `Height on file: ${ctx.heightCm} cm (profile). BMI is calculated from latest weight. Not a diagnosis.`
      : "No height on file. Open Body profile.";
  }
  const weights = seriesOf(ctx.measurements, "weight");
  if (/weight|kg/.test(s) && weights.length) {
    const a = weights[0];
    const b = weights[weights.length - 1];
    return `Weight: ${a.values.kg} kg (${formatDay(a.date)}, ${sourceLabel(a.source)}) → ${b.values.kg} kg (${formatDay(b.date)}, ${sourceLabel(b.source)}). Observed change only.`;
  }
  if (/stopped|stop|ended this year/.test(s)) {
    const stopped = ctx.medications.filter((m) => medStatus(m) === "past");
    if (!stopped.length) return "No stopped medications in this vault.";
    return stopped
      .map((m) => {
        const why = m.stopKind === "document_stop" ? "document indicates stop" : m.end ? `end date ${formatDay(m.end)}` : "inactive";
        return `${m.name} ${m.strength} ${m.frequency}, ${formatDay(m.start)} → ${m.end ? formatDay(m.end) : "?"} (${why}; ${fileName(m.sourceFileId) ?? sourceLabel(m.source)}).`;
      })
      .join(" ");
  }
  if (/currently taking|taking now|active med/.test(s)) {
    const live = ctx.medications.filter((m) => medStatus(m) === "active");
    if (!live.length) return "No active medications in this vault.";
    return live.map((m) => `${m.name} ${m.dose} ${m.frequency} since ${formatDay(m.start)}.`).join(" ");
  }
  if (/med|drug|took|prescription|ramipril|metformin|atorvastatin|levothyroxine|amlodipine|aspirin|when did i start/.test(s)) {
    return ctx.medications
      .map((m) => {
        const st = medStatus(m);
        const times = m.times.length ? ` times ${m.times.join(", ")}` : " schedule not recorded";
        return `${st}: ${m.name} ${m.strength} ${m.frequency}${times}, ${formatDay(m.start)}${m.end ? `–${formatDay(m.end)}` : ""} (${fileName(m.sourceFileId) ?? sourceLabel(m.source)}).`;
      })
      .join(" ");
  }
  if (/outside range|out of range|ldl|hba1c|a1c|lab/.test(s) && ctx.labs.length) {
    const latestDate = latestLab(ctx.labs)?.date;
    const panel = latestDate ? labsOnDate(ctx.labs, latestDate) : [];
    const out = labsOutside(panel);
    const a1 = seriesLab(ctx.labs, "HbA1c");
    const bits = [
      latestDate
        ? `${panel.length} results on ${formatDay(latestDate)}. ${out.length} outside the range printed on that report${out.length ? ` (${out.map((l) => l.analyte).join(", ")})` : ""}.`
        : "",
      a1.length >= 2
        ? `HbA1c observed ${a1[0].value}% (${formatDay(a1[0].date)}) → ${a1[a1.length - 1].value}% (${formatDay(a1[a1.length - 1].date)}). Status vs printed range, not a diagnosis.`
        : "",
    ].filter(Boolean);
    return bits.join(" ") || "No lab records.";
  }
  const bp = seriesOf(ctx.measurements, "bp");
  if (/bp|pressure|blood/.test(s) && bp.length) {
    const b = bp[bp.length - 1];
    const a = bp[0];
    return `Last BP ${b.values.sys}/${b.values.dia} on ${formatDay(b.date)} (${sourceLabel(b.source)}). Observed systolic ${a.values.sys} → ${b.values.sys}. I am not a clinician.`;
  }
  if (/changed|trend|pattern/.test(s)) {
    const bits: string[] = [];
    if (weights.length >= 2) bits.push(`Weight ${weights[0].values.kg} → ${weights[weights.length - 1].values.kg} kg`);
    const a1 = seriesLab(ctx.labs, "HbA1c");
    if (a1.length >= 2) bits.push(`HbA1c ${a1[0].value} → ${a1[a1.length - 1].value}%`);
    if (bp.length >= 2) bits.push(`Systolic ${bp[0].values.sys} → ${bp[bp.length - 1].values.sys}`);
    return bits.length ? `Observed: ${bits.join(". ")}. Not diagnoses.` : "Not enough points for a trend.";
  }
  return "I only answer from records in this vault, with their source. I cannot diagnose or invent a file.";
}

type VaultState = {
  body: BodyProfile;
  measurements: Measurement[];
  medications: Medication[];
  files: VaultFile[];
  notes: Note[];
  labs: LabResult[];
  appleImport: AppleImport | null;
  setBody: (patch: Partial<BodyProfile>) => void;
  addMeasurement: (m: Omit<Measurement, "id" | "createdAt">) => string | null;
  importAppleHealth: (xml: string, fileName: string) => { ok: true; summary: string } | { ok: false; error: string };
};

export const useBioVault = create<VaultState>()(
  // Remaining prototype panels retain their browser storage. Body profile and
  // documents are Supervisor-owned; the previous browser payload is archived.
  persist(
    (set, get) => ({
      body: { heightCm: null, heightUnit: "cm" },
      measurements: [],
      medications: [],
      files: [],
      notes: [],
      labs: [],
      appleImport: null,
      setBody: (patch) => set((s) => ({ body: { ...s.body, ...patch } })),
      addMeasurement: (m) => {
        if (m.type === "weight" && !(m.values.kg > 0)) return "Enter a weight greater than 0.";
        if (m.type === "bp") return "Blood pressure entry is not available yet.";
        if (!m.date) return "Enter a date.";
        const id = `m_${Date.now()}`;
        set((s) => ({
          measurements: [...s.measurements, { ...m, id, createdAt: Date.now() }],
        }));
        return null;
      },
      importAppleHealth: (xml, fileName) => {
        if (!xml.includes("<Record") && !xml.includes("<HealthData") && !xml.includes("<Workout")) {
          return { ok: false, error: "That file does not look like an Apple Health export.xml." };
        }
        const parsed = parseAppleHealthXml(xml);
        const extra: Measurement[] = [];
        const counts: Record<string, number> = {};

        for (const p of parsed.points) {
          const stamp = Date.now() + extra.length;
          if (p.type === "HKQuantityTypeIdentifierBodyMass" || p.type === "HKQuantityTypeIdentifierBloodPressureSystolic" || p.type === "HKQuantityTypeIdentifierBloodPressureDiastolic") {
            continue;
          } else if (p.type === "HKQuantityTypeIdentifierHeartRate" || p.type === "HKQuantityTypeIdentifierWalkingHeartRateAverage") {
            extra.push({
              id: `ah_hr_${stamp}`,
              type: "hr",
              values: { bpm: Math.round(p.value) },
              unit: "bpm",
              date: p.date,
              time: p.time,
              source: "apple_health",
              origin: "apple_health",
              createdAt: stamp,
              notes: p.sourceName,
            });
            counts.heart = (counts.heart ?? 0) + 1;
          } else if (p.type === "HKQuantityTypeIdentifierRestingHeartRate") {
            extra.push({
              id: `ah_rhr_${stamp}`,
              type: "resting_hr",
              values: { bpm: Math.round(p.value) },
              unit: "bpm",
              date: p.date,
              time: p.time,
              source: "apple_health",
              origin: "apple_health",
              createdAt: stamp,
              notes: p.sourceName,
            });
            counts.restingHr = (counts.restingHr ?? 0) + 1;
          } else if (p.type === "HKQuantityTypeIdentifierStepCount") {
            extra.push({
              id: `ah_st_${stamp}`,
              type: "steps",
              values: { count: Math.round(p.value) },
              unit: "steps",
              date: p.date,
              time: p.time,
              source: "apple_health",
              origin: "apple_health",
              createdAt: stamp,
              notes: p.sourceName,
            });
            counts.steps = (counts.steps ?? 0) + 1;
          } else if (p.type === "HKQuantityTypeIdentifierAppleExerciseTime") {
            extra.push({
              id: `ah_ex_${stamp}`,
              type: "exercise",
              values: { min: Math.round(p.value) },
              unit: "min",
              date: p.date,
              time: p.time,
              source: "apple_health",
              origin: "apple_health",
              createdAt: stamp,
              notes: p.sourceName,
            });
            counts.exercise = (counts.exercise ?? 0) + 1;
          }
        }

        const sleepMap = new Map<string, number>();
        for (const s of parsed.sleep) sleepMap.set(s.date, (sleepMap.get(s.date) ?? 0) + s.minutes);
        const sleepMinutesByDate = [...sleepMap.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, minutes]) => ({ date, minutes }));
        if (sleepMinutesByDate.length) counts.sleepNights = sleepMinutesByDate.length;
        if (parsed.workouts.length) counts.workouts = parsed.workouts.length;

        set({
          measurements: [...get().measurements.filter((m) => m.source !== "apple_health"), ...extra],
          appleImport: {
            at: Date.now(),
            fileName,
            counts,
            workouts: parsed.workouts,
            sleepMinutesByDate,
            skipped: parsed.skipped,
          },
        });
        const parts = Object.entries(counts).map(([k, n]) => `${n} ${k}`);
        return {
          ok: true,
          summary: `Imported ${parts.join(", ") || "no mapped records"}. ${parsed.skipped} other record types skipped. Previous Apple Health samples were replaced. Manual entries were kept.`,
        };
      },
    }),
    {
      name: "zeroos-biovault-v012",
      storage: createJSONStorage(() => ({
        getItem: (key: string) => {
          const old = localStorage.getItem(key);
          // Archive only a pre-Supervisor payload whose body, files or import summary the merge below drops (REVIEW2 L5).
          if (old && holdsSupervisorOwnedFields(old)) archivePreSupervisorPayload(localStorage, old);
          return old;
        },
        setItem: (key: string, value: string) => localStorage.setItem(key, value),
        removeItem: (key: string) => localStorage.removeItem(key),
      })),
      partialize: ({ body: _body, files: _files, appleImport: _appleImport, measurements, ...rest }) => ({
        ...rest,
        measurements: measurements.filter((item) => item.source !== "apple_health"),
      }),
      merge: (persisted, current) => {
        const { body: _body, files: _files, appleImport: _appleImport, measurements, ...rest } = (persisted ?? {}) as Partial<VaultState>;
        return {
          ...current,
          ...rest,
          measurements: Array.isArray(measurements) ? measurements.filter((item) => item.source !== "apple_health") : current.measurements,
          appleImport: null,
        };
      },
    },
  ),
);
