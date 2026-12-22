import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { Line, LineChart, ResponsiveContainer, XAxis, YAxis } from "recharts";
import type { RamSample } from "@/lib/zeroos/ramPoliceApi";
import { HISTORY_MS, systemPerformance } from "@/lib/zeroos/systemPerformance";
import { Panel } from "../primitives";

type Point = { at: number; value: number | null };
const axisWidth = 36;
const rightMargin = 4;
const sampleTime = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function HistoryCursor({ label, unit, points, now }: { label: string; unit: string; points: Point[]; now: number }) {
  const [at, setAt] = useState<number | null>(null);
  const start = now - HISTORY_MS;
  const latest = points[points.length - 1];
  const shownAt = at !== null && at >= start && at <= now ? at : null;
  const selected = shownAt === null ? latest : points.find(point => point.at === shownAt);
  const value = selected?.value == null ? "No reading" : `${selected.value.toLocaleString(undefined, { maximumFractionDigits: 3 })} ${unit}`;
  const timestamp = shownAt ?? latest.at;
  const time = sampleTime.format(timestamp);
  const position = `${(timestamp - start) / HISTORY_MS * 100}%`;

  function inspect(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (!width) return;
    const probe = Math.round(start + Math.min(1, Math.max(0, (event.clientX - left) / width)) * HISTORY_MS);
    const after = points.findIndex(point => point.at >= probe);
    const next = points[after];
    const previous = after === -1 ? latest : points[after - 1];
    const nearest = !previous || (next && next.at - probe < probe - previous.at) ? next : previous;
    // On a drawn segment, inspect its nearer endpoint. In a gap only a dot under the pointer can be hit.
    const onDot = Math.abs(nearest.at - probe) <= HISTORY_MS / width;
    setAt(onDot || (previous?.value != null && next?.value != null) ? nearest.at : probe);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const current = shownAt ?? latest.at;
    switch (event.key) {
      case "Home": setAt(points[0].at); break;
      case "End": setAt(latest.at); break;
      case "ArrowLeft":
      case "ArrowDown": {
        const index = points.findIndex(point => point.at >= current);
        setAt(index < 0 ? latest.at : points[Math.max(0, index - 1)].at);
        break;
      }
      case "ArrowRight":
      case "ArrowUp": setAt(points.find(point => point.at > current)?.at ?? latest.at); break;
      case "Escape": setAt(null); break;
      default: return;
    }
    event.preventDefault();
  }

  return <div role="slider" tabIndex={0} aria-label={`${label} history`} aria-valuemin={start} aria-valuemax={now}
    aria-valuenow={timestamp} aria-valuetext={`${time} · ${value}`}
    className="absolute inset-y-0 cursor-crosshair rounded-sm focus-visible:outline-2 focus-visible:outline-accent"
    style={{ left: axisWidth, right: rightMargin }} onPointerMove={inspect} onPointerDown={inspect}
    onPointerLeave={event => { if (event.pointerType !== "touch") setAt(null); }}
    onFocus={() => setAt(current => current ?? latest.at)} onBlur={() => setAt(null)} onKeyDown={navigate}>
    {shownAt !== null && <>
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 border-l border-accent" style={{ left: position }} />
      <span role="tooltip" className="pointer-events-none absolute bottom-full z-10 mb-1 w-28 max-w-full rounded border border-border bg-elevated px-2 py-1 text-center text-xs tabular-nums text-fg shadow-soft"
        style={{ left: `clamp(0px, calc(${position} - 3.5rem), calc(100% - 7rem))` }}>
        <time dateTime={new Date(timestamp).toISOString()} className="block text-muted">{time}</time>
        <strong className="font-medium">{value}</strong>
      </span>
    </>}
  </div>;
}

export function PerformanceHistory({ history, now }: { history: RamSample[]; now: number }) {
  const trends = systemPerformance(history, now);
  if (!trends.length) return null;
  return <section aria-label="Hardware history" className="mt-5">
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-base font-semibold">Hardware activity</h2>
      <span className="text-xs text-muted">Last 10 minutes · system-wide</span>
    </div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {trends.map(({ key, label, unit, points, last, low, high, stale }) => {
        const format = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 1 });
        const age = Math.round((now - last.at) / 1000);
        return <Panel key={key}>
          <h3 className="text-sm font-medium">{label}</h3>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{format(last.value)} <span className="text-sm text-muted">{unit}</span></p>
          <p className="mt-1 text-xs text-muted">{stale ? "Last observed" : "Updated"} {age}s ago</p>
          <div className="relative mt-3 h-16">
            <div aria-hidden="true" className="h-full"><ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ left: 0, right: rightMargin, top: 4, bottom: 0 }}>
                <XAxis hide type="number" dataKey="at" domain={[now - HISTORY_MS, now]} allowDataOverflow />
                <YAxis width={axisWidth} fontSize={10} tickLine={false} axisLine={false} tickCount={3} domain={[0, unit === "%" ? 100 : "auto"]} />
                <Line dataKey="value" stroke="var(--color-accent, #4d7cff)" strokeWidth={2} dot={{ r: 1.3 }} type="linear" connectNulls={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer></div>
            <HistoryCursor label={label} unit={unit} points={points} now={now} />
          </div>
          <div className="flex justify-between text-[10px] text-muted"><span>−10 min</span><span>Now</span></div>
          <p className="mt-2 text-xs tabular-nums text-muted">Min {format(low)} {unit} · Max {format(high)} {unit}</p>
        </Panel>;
      })}
    </div>
  </section>;
}
