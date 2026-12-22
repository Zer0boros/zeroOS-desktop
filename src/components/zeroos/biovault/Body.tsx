"use client";

import { useRef, useState } from "react";
import { BMI_SCALE, bmiBand, bmiBandFill, bmiMarkerPct, kgForBmi } from "./bodyMath";

export function BmiScale({ recorded, heightCm }: { recorded: number; heightCm: number }) {
  const track = useRef<HTMLDivElement>(null);
  const [explore, setExplore] = useState<number | null>(null);
  const shown = explore ?? recorded;
  const pct = bmiMarkerPct(shown);
  const span = BMI_SCALE.max - BMI_SCALE.min;
  const kg = kgForBmi(heightCm, shown);

  function fromX(clientX: number) {
    const el = track.current;
    if (!el) return recorded;
    const r = el.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return BMI_SCALE.min + t * (BMI_SCALE.max - BMI_SCALE.min);
  }

  return (
    <div className="mt-4">
      <div
        ref={track}
        className="relative h-4 cursor-ew-resize touch-none rounded-full"
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          setExplore(fromX(e.clientX));
        }}
        onPointerMove={(e) => {
          if (e.buttons === 0) return;
          setExplore(fromX(e.clientX));
        }}
        onPointerUp={() => setExplore(null)}
        onPointerCancel={() => setExplore(null)}
      >
        <div className="flex h-3 overflow-hidden rounded-full">
          {BMI_SCALE.bands.map((b) => (
            <div key={b.id} className="h-full" style={{ width: `${((b.hi - b.lo) / span) * 100}%`, background: b.fill }} />
          ))}
        </div>
        <div className="absolute top-1.5 -translate-x-1/2 -translate-y-1/2" style={{ left: `${bmiMarkerPct(recorded)}%` }}>
          <div className="size-2.5 rounded-full bg-fg/50" />
        </div>
        <div className="absolute top-1.5 -translate-x-1/2 -translate-y-1/2" style={{ left: `${pct}%` }}>
          <div className="size-3.5 rounded-full bg-fg shadow-[0_0_0_3px_color-mix(in_oklab,#090b12_70%,transparent)]" />
        </div>
      </div>
      <div className="mt-2 flex text-[9px] tracking-wide text-subtle uppercase sm:text-[10px]">
        {BMI_SCALE.bands.map((b) => (
          <span
            key={b.id}
            className="min-w-0 truncate text-center"
            style={{ width: `${((b.hi - b.lo) / span) * 100}%` }}
          >
            {b.id === "uw" ? "Under" : b.id === "hw" ? "Healthy" : b.id === "ow" ? "Over" : "Obesity"}
          </span>
        ))}
      </div>
      <p className="mt-3 text-center text-sm" style={{ color: bmiBandFill(shown) }}>
        BMI {shown.toFixed(1)} · ~{kg.toFixed(1)} kg at {heightCm} cm · {bmiBand(shown)}
      </p>
      {explore != null ? (
        <p className="mt-1 text-center text-xs text-warn">Explore only — not saved</p>
      ) : (
        <p className="mt-1 text-center text-xs text-subtle">Drag the marker to see weight at another BMI. Recorded value does not change.</p>
      )}
      <p className="mt-3 text-sm text-muted">
        Healthy-weight range at {heightCm} cm: {kgForBmi(heightCm, 18.5).toFixed(1)}–{kgForBmi(heightCm, 24.9).toFixed(1)} kg
      </p>
    </div>
  );
}
