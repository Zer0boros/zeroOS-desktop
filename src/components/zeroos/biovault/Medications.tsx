"use client";

import { Meta } from "../primitives";
import type { Medication } from "@/lib/zeroos/biovault";
import { MedRow } from "./shared";

export function MedicationsTab({ activeMeds, scheduledMeds, pastMeds, setMedOpen, setMedEvent }: {
  activeMeds: Medication[]; scheduledMeds: Medication[]; pastMeds: Medication[]; setMedOpen: (value: Medication) => void; setMedEvent: (value: "start" | "stop" | null) => void;
}) {
  return (
        <div className="mt-6 space-y-8">
          <div>
            <Meta>Today’s schedule</Meta>
            {activeMeds.some((m) => m.times.length) ? (
              <ul className="mt-3 space-y-2">
                {activeMeds
                  .flatMap((m) => m.times.map((t) => ({ t, m })))
                  .sort((a, b) => a.t.localeCompare(b.t))
                  .map(({ t, m }) => (
                    <li key={`${m.id}-${t}`} className="flex items-baseline gap-4 text-sm">
                      <span className="w-12 tabular-nums text-muted">{t}</span>
                      <span className="font-medium">{m.name} {m.dose}</span>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-muted">Schedule not recorded for active medications.</p>
            )}
            {activeMeds.some((m) => !m.times.length) ? (
              <p className="mt-2 text-xs text-subtle">
                {activeMeds.filter((m) => !m.times.length).map((m) => m.name).join(", ")} — frequency stored, clock times not in the source.
              </p>
            ) : null}
          </div>
          {scheduledMeds.length ? (
            <div>
              <Meta>Scheduled</Meta>
              {scheduledMeds.map((m) => (
                <MedRow key={m.id} m={m} onOpen={() => { setMedEvent(null); setMedOpen(m); }} />
              ))}
            </div>
          ) : null}
          <div>
            <Meta>Active</Meta>
            {activeMeds.map((m) => (
              <MedRow key={m.id} m={m} onOpen={() => { setMedEvent(null); setMedOpen(m); }} />
            ))}
          </div>
          <div>
            <Meta>Past</Meta>
            {pastMeds.map((m) => (
              <MedRow key={m.id} m={m} onOpen={() => { setMedEvent("stop"); setMedOpen(m); }} />
            ))}
          </div>
        </div>
  );
}
