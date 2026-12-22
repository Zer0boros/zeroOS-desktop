"use client";

import { ChevronRight } from "lucide-react";
import { formatTimestamp, formatWhen, originLabel, sourceLabel, type TimelineItem } from "@/lib/zeroos/biovault";
import { changeKindLabel } from "./shared";

export function RecentChangesTab({ recentChanges, onOpen }: { recentChanges: TimelineItem[]; onOpen: (item: TimelineItem) => void }) {
  return (
        <div className="mt-6">
          <p className="max-w-2xl text-sm leading-relaxed text-muted">
            Changes made to BioVault in the last year, ordered by the persisted mutation time. The event date stays on Timeline; records without a stored change timestamp stay there only. Comparisons over a week or a month sit in Health Trends.
          </p>
          {recentChanges.length ? (
            <ol className="mt-6 divide-y divide-border rounded-xl bg-elevated shadow-[var(--shadow-border)]">
              {recentChanges.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    className="zero-action-row flex w-full items-start gap-3 px-4 py-4 text-left transition-colors sm:gap-4 sm:px-5"
                    onClick={() => onOpen(e)}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-medium tracking-[0.16em] text-subtle uppercase">
                        {changeKindLabel(e.kind, e.source)}
                      </p>
                      <p className="mt-1 text-sm font-medium">{e.title}</p>
                      <p className="mt-0.5 text-xs text-subtle">
                        Changed {formatTimestamp(e.changedAt) ?? "time unavailable"} · occurred {formatWhen(e.date, e.eventTime)} · {sourceLabel(e.source)}
                        {e.origin ? ` · ${originLabel(e.origin)}` : ""}
                      </p>
                      {e.detail && e.detail !== (e.origin ? originLabel(e.origin) : "") ? (
                        <p className="mt-1 text-sm text-muted">{e.detail}</p>
                      ) : null}
                    </div>
                    <ChevronRight className="mt-1 size-4 shrink-0 text-subtle" />
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-6 text-sm text-muted">No events in the last year. Older items stay on Timeline.</p>
          )}
        </div>
  );
}
