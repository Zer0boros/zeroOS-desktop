import {Area, CartesianGrid, ComposedChart, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis} from "recharts";
import {formatDay} from "./bodyMath";
import type {PlotPoint,Range} from "./types";

export function chartDecimals(unit: string, values: number[]) {
  if (unit === "kg" || unit === "h") return 1;
  if (unit === "mmHg" || unit === "bpm" || unit === "min") return 0;
  const max = Math.max(0, ...values.map((n) => Math.abs(n)));
  if (max >= 40) return 0;
  return 1;
}

export function formatChartNum(n: number, decimals: number) {
  if (!Number.isFinite(n)) return "—";
  if (decimals <= 0) {
    const r = Math.round(n);
    return Math.abs(r) >= 1000 ? r.toLocaleString("en-GB") : String(r);
  }
  return n.toFixed(1);
}

export function formatAxisDay(value: string) {
  const date = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function niceNum(n: number, decimals: number) {
  const f = 10 ** Math.max(0, decimals);
  return Math.round((n + Number.EPSILON) * f) / f;
}

export function chartTicks(values: number[], decimals: number, floor?: number) {
  const nums = values.filter((n) => Number.isFinite(n));
  if (!nums.length) return [0, 1];
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = Math.max(max - min, decimals <= 0 ? 1 : 0.2);
  const pad = Math.max(span * 0.14, decimals <= 0 ? 1 : 0.2);
  const lo = floor == null ? niceNum(min - pad, decimals) : Math.max(floor, niceNum(min - pad, decimals));
  const hi = niceNum(max + pad, decimals);
  const mid = niceNum((lo + hi) / 2, decimals);
  if (mid <= lo || mid >= hi) return [lo, hi];
  return [lo, mid, hi];
}


export function rollupWeekly(data: PlotPoint[], aggregate: "avg" | "sum" = "avg", force = false): PlotPoint[] {
  if (!force && data.length <= 120) return data;
  const buckets = new Map<string, { sum: number; count: number; valuePrefix?: string; workouts: Set<string> }>();
  for (const point of data) {
    const day = new Date(`${point.date ?? point.t}T12:00:00`);
    if (Number.isNaN(day.getTime())) continue;
    const weekday = day.getDay() || 7;
    day.setDate(day.getDate() - weekday + 1);
    const key = day.toISOString().slice(0, 10);
    const bucket = buckets.get(key) ?? { sum: 0, count: 0, workouts: new Set<string>() };
    bucket.sum += point.v;
    bucket.count += 1;
    if (point.valuePrefix) bucket.valuePrefix = point.valuePrefix;
    if (point.workout) bucket.workouts.add(point.workout);
    buckets.set(key, bucket);
  }
  return [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, bucket]) => ({
    t: date,
    v: Number((aggregate === "sum" ? bucket.sum : bucket.sum / bucket.count).toFixed(2)),
    ...(bucket.valuePrefix ? { valuePrefix: bucket.valuePrefix } : {}),
    ...(bucket.workouts.size ? { workout: [...bucket.workouts].join(" · ") } : {}),
  }));
}

export function horizonPoints(data: PlotPoint[], range: Range, aggregate: "avg" | "sum" = "avg"): PlotPoint[] {
  if (range === "1w" || range === "30d") return data;
  return rollupWeekly(data, aggregate, true);
}

/** Weight is a sparse observation series; preserve daily points so its headline is an actual latest measurement. */
export function weightHorizonPoints(data: PlotPoint[]): PlotPoint[] {
  return [...data].sort((a, b) => String(a.date ?? a.t).localeCompare(String(b.date ?? b.t)));
}

export function addGapMarkers(data: PlotPoint[], expectedStep?: number) {
  if (data.length < 2) return data;
  const ordered = data.slice().sort((a, b) => String(a.date ?? a.t).localeCompare(String(b.date ?? b.t)));
  const steps = ordered.slice(1).map((point, index) => {
    const from = new Date(`${ordered[index].date ?? ordered[index].t}T12:00:00`);
    const to = new Date(`${point.date ?? point.t}T12:00:00`);
    return Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) ? 0 : Math.round((to.getTime() - from.getTime()) / 86400000);
  }).filter((step) => step > 0);
  const baseline = steps.length ? steps.slice().sort((a, b) => a - b)[Math.floor(steps.length / 2)] : 1;
  const result: PlotPoint[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const point = ordered[index];
    result.push(point);
    const next = ordered[index + 1];
    if (!next) continue;
    const from = new Date(`${point.date ?? point.t}T12:00:00`);
    const to = new Date(`${next.date ?? next.t}T12:00:00`);
    const gapDays = Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) ? 0 : Math.round((to.getTime() - from.getTime()) / 86400000);
    if (gapDays > (expectedStep ?? Math.max(1, baseline * 1.5))) {
      const midpoint = new Date((from.getTime() + to.getTime()) / 2);
      const date = midpoint.toISOString().slice(0, 10);
      result.push({ date, t: date, v: null as unknown as number, gap: true });
    }
  }
  return result;
}

export function HealthTooltip({
  active,
  payload,
  label,
  name,
  unit,
  decimals,
}: {
  active?: boolean;
  payload?: Array<{ value?: number | string; payload?: { date?: string; t?: string; valuePrefix?: string; workout?: string; gap?: boolean } }>;
  label?: string;
  name: string;
  unit: string;
  decimals: number;
}) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  const date = point?.date ?? point?.t ?? label ?? "";
  if (point?.gap) {
    return (
      <div className="rounded-md border border-border bg-elevated px-2.5 py-2 text-xs text-fg shadow-lg">
        <p>{formatDay(String(date))} · Missing data for this period</p>
      </div>
    );
  }
  const value = Number(payload[0]?.value);
  const prefix = point?.valuePrefix ? `${point.valuePrefix} ` : "";
  const workout = point?.workout ? ` · ${point.workout}` : "";
  return (
    <div className="rounded-md border border-border bg-elevated px-2.5 py-2 text-xs text-fg shadow-lg">
      <p>{formatDay(String(date))} · {name} · {prefix}{formatChartNum(value, decimals)}{unit ? ` ${unit}` : ""}{workout}</p>
    </div>
  );
}

export function CompactChart({
  data,
  y,
  color,
  unit,
  refHi,
  refLo,
  aggregate,
  rollup = "auto",
  marks,
  sparse = false,
  gapStep,
}: {
  data: PlotPoint[];
  y: string;
  color: string;
  unit: string;
  refHi?: number;
  refLo?: number;
  aggregate?: "avg" | "sum";
  rollup?: "auto" | "none";
  marks?: PlotPoint[];
  sparse?: boolean;
  gapStep?: number;
}) {
  const clean = data.filter((d) => Number.isFinite(d.v));
  const basePts = rollup === "none" ? clean : rollupWeekly(clean, aggregate);
  const pts = rollup === "none" ? addGapMarkers(basePts, gapStep) : basePts;
  const valuePts = pts.filter((point) => !point.gap && Number.isFinite(point.v));
  if (!valuePts.length) {
    return (
      <div className="flex h-32 items-center">
        <p className="text-sm text-muted">—</p>
      </div>
    );
  }
  const vals = valuePts.map((d) => d.v);
  if (refHi != null && Number.isFinite(refHi)) vals.push(refHi);
  if (refLo != null && Number.isFinite(refLo)) vals.push(refLo);
  const decimals = chartDecimals(unit, vals);
  const nonNegative = y === "Steps" || unit === "h" || unit === "kcal" || unit === "bpm";
  const ticks = chartTicks(vals, decimals, nonNegative ? 0 : undefined);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  return (
    <div className="h-32">
      <ResponsiveContainer width="100%" height="100%">
        {sparse ? (
          <ScatterChart margin={{ top: 8, right: 6, left: 0, bottom: 2 }}>
            <CartesianGrid stroke="var(--color-border)" vertical={false} />
            <XAxis
              dataKey="x"
              tickCount={4}
              type="category"
              tick={{ fill: "var(--color-subtle)", fontSize: 10 }}
              axisLine={false}
              tickLine={false}
              minTickGap={18}
              interval="preserveStartEnd"
              tickFormatter={(v: string) => formatAxisDay(String(v))}
            />
            <YAxis
              type="number"
              domain={[lo, hi]}
              ticks={ticks}
              interval={0}
              width={44}
              tickFormatter={(v: number) => formatChartNum(Number(v), decimals)}
              tick={{ fill: "var(--color-subtle)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              contentStyle={{ background: "var(--color-elevated)", border: "1px solid var(--color-border)", borderRadius: 8, fontSize: 12, color: "var(--color-fg)" }}
              cursor={{ stroke: "var(--color-muted)", strokeDasharray: "3 3" }}
              content={<HealthTooltip name={y} unit={unit} decimals={decimals} />}
            />
            <Scatter data={pts.map((point) => ({ ...point, x: point.t, y: point.v }))} dataKey="y" fill={color} shape="circle" />
          </ScatterChart>
        ) : (
        <ComposedChart data={pts} margin={{ top: 8, right: 6, left: 0, bottom: 2 }}>
          <CartesianGrid stroke="var(--color-border)" vertical={false} />
          <XAxis
            dataKey="t"
            tickCount={4}
            tick={{ fill: "var(--color-subtle)", fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            minTickGap={18}
            interval="preserveStartEnd"
            tickFormatter={(v: string) => formatAxisDay(String(v))}
          />
          <YAxis
            type="number"
            domain={[lo, hi]}
            ticks={ticks}
            interval={0}
            width={44}
            tickFormatter={(v: number) => formatChartNum(Number(v), decimals)}
            tick={{ fill: "var(--color-subtle)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            contentStyle={{ background: "var(--color-elevated)", border: "1px solid var(--color-border)", borderRadius: 8, fontSize: 12, color: "var(--color-fg)" }}
            cursor={{ stroke: "var(--color-muted)", strokeDasharray: "3 3" }}
            content={<HealthTooltip name={y} unit={unit} decimals={decimals} />}
          />
          {refHi != null ? <ReferenceLine y={refHi} stroke="var(--color-fail)" strokeDasharray="3 3" strokeOpacity={0.5} /> : null}
          {refLo != null ? <ReferenceLine y={refLo} stroke="var(--color-muted)" strokeDasharray="3 3" strokeOpacity={0.45} /> : null}
          <Area type="monotone" dataKey="v" connectNulls={false} stroke={color} fill={color} fillOpacity={0.16} strokeWidth={2} />
          {valuePts.length === 1 ? <Scatter data={valuePts.map((point) => ({ ...point, x: point.t, y: point.v }))} dataKey="y" fill={color} shape="circle" /> : null}
          {marks?.length ? <Scatter data={marks.map((point) => ({ ...point, x: point.t, y: point.v }))} dataKey="y" fill="var(--color-fg)" shape="circle" /> : null}
        </ComposedChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}


export function rangeDays(range: Range) {
  if (range === "1w") return 7;
  if (range === "30d") return 30;
  if (range === "6m") return 183;
  if (range === "1y") return 365;
  if (range === "3y") return 1095;
  if (range === "5y") return 1825;
  return null;
}

export function filterDateRange<T extends { date: string }>(list: T[], range: Range, anchor?: string | null) {
  const days = rangeDays(range);
  if (days == null) return list;
  const end = anchor ? new Date(`${anchor}T12:00:00`) : new Date();
  if (Number.isNaN(end.getTime())) return list;
  const start = new Date(end);
  start.setDate(start.getDate() - days + 1);
  return list.filter((item) => {
    const date = new Date(`${item.date}T12:00:00`);
    return !Number.isNaN(date.getTime()) && date >= start && date <= end;
  });
}

export function dailyMeasurementSeries<T extends {date:string}>(list: T[], pick: (measurement: T) => number) {
  const buckets = new Map<string, { sum: number; count: number }>();
  for (const measurement of list) {
    const value = pick(measurement);
    if (!Number.isFinite(value)) continue;
    const bucket = buckets.get(measurement.date) ?? { sum: 0, count: 0 };
    bucket.sum += value;
    bucket.count += 1;
    buckets.set(measurement.date, bucket);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, bucket]) => ({ date, t: date, v: Number((bucket.sum / bucket.count).toFixed(2)) }));
}
