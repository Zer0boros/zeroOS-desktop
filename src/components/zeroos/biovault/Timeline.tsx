"use client";

import { formatWhen, originLabel, sourceLabel, type TimelineItem } from "@/lib/zeroos/biovault";

export function TimelineTab({ years, timeline, onOpen }: { years: string[]; timeline: TimelineItem[]; onOpen: (item: TimelineItem) => void }) {
  return (
        <div className="mt-6 space-y-8">
          {years.map((year) => (
            <div key={year}>
              <p className="mb-3 text-[11px] font-medium tracking-[0.16em] text-subtle uppercase">{year}</p>
              <ol className="relative space-y-3 border-l border-border pl-5">
                {timeline
                  .filter((e) => e.date.startsWith(year))
                  .map((e) => (
                    <li key={e.id} className="relative">
                      <span className="absolute top-1.5 -left-[23px] size-2 rounded-full bg-accent" />
                      <button
                        type="button"
                        className="zero-action-row w-full text-left"
                        onClick={() => onOpen(e)}
                      >
                        <p className="text-sm font-medium">{e.title}</p>
                        <p className="text-xs text-subtle">
                          Occurred {formatWhen(e.date, e.eventTime)} · {sourceLabel(e.source)}
                          {e.origin ? ` · ${originLabel(e.origin)}` : ""}
                        </p>
                      </button>
                    </li>
                  ))}
              </ol>
            </div>
          ))}
        </div>
  );
}
