"use client";

import { chartDecimals, formatChartNum, CompactChart } from "./Charts";
export { rangeDays, filterDateRange, dailyMeasurementSeries, chartDecimals, formatChartNum, formatAxisDay, niceNum, chartTicks, rollupWeekly, horizonPoints, weightHorizonPoints, addGapMarkers, HealthTooltip, CompactChart } from "./Charts";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, Pill } from "lucide-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatDay, labRangeText, labStatus, labStatusLabel, labTone, medStatus, type LabResult, type Medication, type RangeStatus, type TimelineItem } from "@/lib/zeroos/biovault";
import { ecgUrl, type HealthEcgFile } from "@/lib/zeroos/bioVaultApi";
import { Meta } from "../primitives";
import type { EcgStripPoint, PlotPoint, Range, WorkoutEntry } from "./types";

export function mean(values: number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function latestDate(dates: Array<string | null | undefined>) {
  return dates
    .filter((date): date is string => !!date && /^\d{4}-\d{2}-\d{2}$/u.test(date))
    .sort()
    .at(-1) ?? null;
}

export function changeKindLabel(kind: TimelineItem["kind"], source?: TimelineItem["source"]) {
  if (source === "apple_health") return "Import";
  if (kind === "measure") return "Measurement";
  if (kind === "rx") return "Medication";
  if (kind === "lab") return "Labs";
  if (kind === "imaging") return "Imaging";
  if (kind === "note") return "Note";
  return "File";
}

export function MedRow({ m, onOpen }: { m: Medication; onOpen: () => void }) {
  const st = medStatus(m);
  return (
    <button type="button" onClick={onOpen} className="zero-action-row mt-3 flex w-full items-start justify-between gap-3 border-b border-border py-3 text-left last:border-0">
      <div className="flex min-w-0 gap-3">
        <Pill className="mt-1 size-4 shrink-0 text-accent" />
        <div className="min-w-0">
          <p className="font-medium">{m.name}</p>
          <p className="text-sm text-muted">
            {m.dose} · {m.frequency}
            {m.times.length ? ` · ${m.times.join(" · ")}` : ""}
          </p>
          <p className="mt-1 text-xs text-subtle">
            {formatDay(m.start)}
            {m.end ? ` → ${formatDay(m.end)}` : ""}
          </p>
        </div>
      </div>
      <Badge variant={st === "active" ? "ready" : st === "scheduled" ? "warn" : "default"}>
        {st === "active" ? "Active" : st === "scheduled" ? "Scheduled" : "Past"}
      </Badge>
    </button>
  );
}

export function HorizonTile({
  label,
  data,
  unit,
  color,
  aggregate,
  value,
  detail,
  note,
  subtitle,
  marks,
  sparse,
  gapStep,
}: {
  label: string;
  data: PlotPoint[];
  unit: string;
  color: string;
  aggregate?: "avg" | "sum";
  value?: string;
  detail?: string;
  note?: ReactNode;
  subtitle?: ReactNode;
  marks?: PlotPoint[];
  sparse?: boolean;
  gapStep?: number;
}) {
  const latest = data[data.length - 1];
  const decimals = chartDecimals(unit, data.map((point) => point.v));
  return (
    <section className="rounded-xl bg-elevated p-4 shadow-[var(--shadow-border)]">
      <Meta>{label}</Meta>
      <p className="mt-3 text-2xl font-semibold tabular-nums">
        {value ?? (latest ? `${latest.valuePrefix ? `${latest.valuePrefix} ` : ""}${formatChartNum(latest.v, decimals)}${unit ? ` ${unit}` : ""}` : "—")}
      </p>
      <p className="mt-1 text-xs text-subtle">{detail ?? (latest ? formatDay(latest.date ?? latest.t) : "No records")}</p>
      {subtitle ? <p className="mt-1 text-xs text-muted">{subtitle}</p> : null}
      {note ? <p className="mt-2 text-xs text-muted">{note}</p> : null}
      <div className="mt-3">
        {data.length ? <CompactChart data={data} y={label} color={color} unit={unit} aggregate={aggregate} rollup="none" marks={marks} sparse={sparse} gapStep={gapStep} /> : <p className="flex h-32 items-center text-sm text-muted">—</p>}
      </div>
    </section>
  );
}



export function parseEcgCsv(text: string) {
  const lines = text.split(/\r?\n/);
  const sampleLine = lines.find((line) => /^Sample Rate\s*,/i.test(line.trim()));
  const sampleMatch = sampleLine?.match(/([0-9]+(?:[.,][0-9]+)?)/);
  const sampleRate = sampleMatch ? Number(sampleMatch[1].replace(",", ".")) : 512;
  const leadIndex = lines.findIndex((line) => /^Lead\s*,\s*Lead I\s*$/i.test(line.trim()));
  const unitIndex = lines.findIndex((line) => /^Unit\s*,/i.test(line.trim()));
  const start = leadIndex >= 0 ? leadIndex + 2 : unitIndex >= 0 ? unitIndex + 1 : lines.length;
  const values = lines.slice(start).flatMap((line) => {
    const raw = line.trim();
    if (!raw) return [];
    const value = Number(raw.replace(",", "."));
    return Number.isFinite(value) ? [value] : [];
  });
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 512;
  return { sampleRate: safeRate, points: values.map((microvolts, index) => ({ seconds: index / safeRate, microvolts })) as EcgStripPoint[] };
}

export function downsampleEcg(points: EcgStripPoint[], maximum = 1800) {
  if (points.length <= maximum) return points;
  return Array.from({ length: maximum }, (_, index) => points[Math.round(index * (points.length - 1) / (maximum - 1))]);
}

export function EcgStrip({ file }: { file: HealthEcgFile }) {
  const [state, setState] = useState<{ sampleRate: number; points: EcgStripPoint[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    setState(null);
    setError("");
    fetch(ecgUrl(file.name), { cache: "no-store", credentials: "include" })
      .then((response) => { if (!response.ok) throw new Error("ECG samples are unavailable."); return response.text(); })
      .then((text) => { if (!cancelled) setState(parseEcgCsv(text)); })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "ECG samples are unavailable."); });
    return () => { cancelled = true; };
  }, [file.name]);
  const points = state ? downsampleEcg(state.points) : [];
  return (
    <div className="mt-4 rounded-lg border border-border bg-panel/40 p-3">
      <p className="text-sm font-medium">Lead I strip</p>
      <p className="mt-1 text-xs text-subtle">{file.date ? formatDay(file.date) : "Recorded date unavailable"} · {file.classification ?? "Classification unavailable"}{state ? ` · ${state.sampleRate} Hz` : ""}</p>
      {error ? <p className="mt-3 text-sm text-fail">{error}</p> : state && points.length ? (
        <div className="mt-3 h-44">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 8, right: 8, left: 0, bottom: 2 }}>
              <CartesianGrid stroke="var(--color-border)" vertical={false} />
              <XAxis dataKey="seconds" tickCount={5} tickFormatter={(value: number) => `${Number(value).toFixed(1)}s`} tick={{ fill: "var(--color-subtle)", fontSize: 10 }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={(value: number) => `${Math.round(Number(value))}`} tick={{ fill: "var(--color-subtle)", fontSize: 10 }} axisLine={false} tickLine={false} width={42} />
              <Tooltip formatter={(value) => [`${Number(value).toFixed(1)} µV`, "Lead I"]} labelFormatter={(value) => `${Number(value).toFixed(2)} s`} contentStyle={{ background: "var(--color-elevated)", border: "1px solid var(--color-border)", borderRadius: 8, fontSize: 12, color: "var(--color-fg)" }} />
              <Line type="linear" dataKey="microvolts" stroke="var(--color-accent)" strokeWidth={1.25} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : <p className="mt-3 text-sm text-muted">Loading Lead I samples…</p>}
      <p className="mt-2 text-xs text-subtle">Apple Watch Lead I · not medical advice.</p>
    </div>
  );
}

export function LatestTile({
  label,
  headline,
  detail,
  data,
  unit,
  color,
  marks,
  gapStep,
}: {
  label: string;
  headline: string;
  detail: string;
  data: PlotPoint[];
  unit: string;
  color: string;
  marks?: PlotPoint[];
  gapStep?: number;
}) {
  return (
    <section className="rounded-xl bg-elevated p-4 shadow-[var(--shadow-border)]">
      <Meta>{label}</Meta>
      <p className="mt-3 text-3xl font-semibold tabular-nums">{headline}</p>
      <p className="mt-1 text-xs text-subtle">{detail}</p>
      <div className="mt-3">
        <CompactChart data={data} y={label} color={color} unit={unit} rollup="none" marks={marks} gapStep={gapStep} />
      </div>
    </section>
  );
}

export function WorkoutTile({ data, count, sessions }: { data: PlotPoint[]; count: number; sessions: WorkoutEntry[] }) {
  const latest = data[data.length - 1];
  return (
    <section className="rounded-xl bg-elevated p-4 shadow-[var(--shadow-border)]">
      <Meta>Workouts</Meta>
      <p className="mt-3 text-2xl font-semibold tabular-nums">{count ? count : "—"}</p>
      <p className="mt-1 text-xs text-subtle">{count ? "sessions in selected range" : "No records"}</p>
      <div className="mt-3">
        {data.length >= 2 ? <CompactChart data={data} y="Workouts" color="var(--color-accent)" unit="" aggregate="sum" rollup="none" /> : count ? null : <p className="flex h-32 items-center text-sm text-muted">—</p>}
      </div>
      {latest || sessions.length ? (
        <ul className="mt-2 space-y-1 text-xs text-muted">
          {sessions.slice().sort((a, b) => b.start.localeCompare(a.start)).slice(0, 3).map((session) => (
            <li key={session.start}>{formatDay(session.date)} · {session.activity} {Math.round(session.durationMin)} min</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}


export function sparkLabel(n: number) {
  if (!Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 100) return String(Math.round(n));
  if (Math.abs(n - Math.round(n)) < 0.05) return String(Math.round(n));
  return n.toFixed(1);
}

export function sparkYear(t: string) {
  const y = t.slice(0, 4);
  return y.length === 4 ? `’${y.slice(2)}` : t;
}

export function Spark({ series, color }: { series: { v: number; t: string }[]; color: string }) {
  if (series.length < 2) return null;
  const data = series.filter((s) => Number.isFinite(s.v));
  if (data.length < 2) return null;
  const min = Math.min(...data.map((s) => s.v));
  const max = Math.max(...data.map((s) => s.v));
  const span = max - min || 1;
  const w = 160;
  const h = 72;
  const padL = 30;
  const padR = 8;
  const padT = 8;
  const padB = 20;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const pts = data.map((s, i) => ({
    x: padL + (i / (data.length - 1)) * innerW,
    y: padT + innerH - ((s.v - min) / span) * innerH,
    v: s.v,
    t: s.t,
  }));
  const line = pts
    .map((p, i) => {
      if (i === 0) return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
      const prev = pts[i - 1];
      const cx = (prev.x + p.x) / 2;
      return `C ${cx.toFixed(1)} ${prev.y.toFixed(1)}, ${cx.toFixed(1)} ${p.y.toFixed(1)}, ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    })
    .join(" ");
  const area = `${line} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;
  const title = data.map((s) => `${sparkLabel(s.v)} · ${formatDay(s.t)}`).join(" → ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-[4.5rem] w-full max-w-[11.5rem] shrink-0" preserveAspectRatio="xMidYMid meet" aria-hidden>
      <title>{title}</title>
      <rect x={padL} y={padT} width={innerW} height={innerH} rx="4" fill={color} fillOpacity="0.06" />
      <line x1={padL} y1={padT} x2={padL + innerW} y2={padT} stroke={color} strokeOpacity="0.18" />
      <line x1={padL} y1={padT + innerH} x2={padL + innerW} y2={padT + innerH} stroke={color} strokeOpacity="0.22" />
      <path d={area} fill={color} fillOpacity="0.16" />
      <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      {pts.map((p, i) => (
        <circle key={`${p.t}-${i}`} cx={p.x} cy={p.y} r={i === pts.length - 1 ? 3 : 2.2} fill={color} />
      ))}
      <text x={padL - 4} y={padT + 4} textAnchor="end" fill="var(--color-subtle)" fontSize="9">
        {sparkLabel(max)}
      </text>
      <text x={padL - 4} y={padT + innerH + 3} textAnchor="end" fill="var(--color-subtle)" fontSize="9">
        {sparkLabel(min)}
      </text>
      {pts.map((p, i) => {
        const y = sparkYear(p.t);
        const prevY = i > 0 ? sparkYear(pts[i - 1].t) : null;
        const isEnd = i === 0 || i === pts.length - 1;
        const yearChange = prevY != null && y !== prevY;
        if (!isEnd && !yearChange) return null;
        const prevShown = i > 0 ? pts[i - 1] : null;
        if (!isEnd && prevShown && p.x - prevShown.x < 26) return null;
        return (
          <text key={`y-${p.t}-${i}`} x={p.x} y={h - 4} textAnchor={i === 0 ? "start" : i === pts.length - 1 ? "end" : "middle"} fill="var(--color-subtle)" fontSize="9">
            {y}
          </text>
        );
      })}
    </svg>
  );
}

export function Snap({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  const inner = (
    <>
      <div className="flex items-start justify-between gap-2">
        <Meta>{label}</Meta>
        {onClick ? <ChevronRight className="size-3.5 text-subtle group-hover:text-fg" /> : null}
      </div>
      {children}
    </>
  );
  if (!onClick) return <div>{inner}</div>;
  return (
    <button
      type="button"
      onClick={onClick}
      className="zero-action-card group w-full rounded-lg p-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      {inner}
    </button>
  );
}


export function LabChip({ status }: { status: RangeStatus }) {
  return (
    <span className={cn("text-xs font-medium", labTone(status))}>
      {labStatusLabel(status)}
    </span>
  );
}

export function LabRow({
  r,
  prev,
  series,
  onOpen,
}: {
  r: LabResult;
  prev?: LabResult;
  series: LabResult[];
  onOpen: () => void;
}) {
  const st = labStatus(r);
  const prevSt = prev ? labStatus(prev) : null;
  const intoRange = prevSt && (prevSt === "high" || prevSt === "low") && st === "in";
  const sparkColor = st === "in" ? "var(--color-ready)" : st === "unknown" ? "var(--color-muted)" : "var(--color-fail)";
  const spark = series.map((l) => ({ v: l.value, t: l.date }));
  return (
    <button
      type="button"
      onClick={onOpen}
      className="zero-action-row grid w-full grid-cols-[minmax(0,1.2fr)_auto] items-start gap-x-3 gap-y-1 border-b border-border py-3 text-left last:border-0 sm:grid-cols-[minmax(0,1fr)_0.65fr_minmax(0,1fr)_11rem] sm:items-center"
    >
      <span className="min-w-0 truncate text-sm font-medium">{r.analyte}</span>
      <span className={cn("text-right text-sm font-semibold tabular-nums sm:text-left", labTone(st))}>
        {r.value} <span className="font-normal text-muted">{r.unit}</span>
      </span>
      <span className="col-span-2 min-w-0 sm:col-span-1">
        <span className={cn("block text-xs", labTone(st))}>{labStatusLabel(st)}</span>
        <span className="block truncate text-xs text-subtle">{labRangeText(r)}</span>
        {prev ? (
          <span className="block text-xs text-subtle">
            Previous {prev.value} {prev.unit} · {formatDay(prev.date)}
            {intoRange ? " · now in this report’s range" : ""}
          </span>
        ) : null}
      </span>
      <span className="col-span-2 min-w-0 sm:col-span-1 sm:justify-self-end">{spark.length >= 2 ? <Spark series={spark} color={sparkColor} /> : null}</span>
    </button>
  );
}
