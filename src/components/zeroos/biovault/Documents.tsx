import { downloadProtectedResource } from '../ProtectedResource';
"use client";

import { LegacyInventory } from "./LegacyInventory";
import { FileText, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDay, sourceLabel, type VaultFile } from "@/lib/zeroos/biovault";
import { documentUrl, type HealthEcgFile } from "@/lib/zeroos/bioVaultApi";
import type { RefObject } from "react";

export function DocumentsTab({ durableVault, busy, documentRef, fileRef, files, ecgFiles }: {
  durableVault: boolean; busy: boolean; documentRef: RefObject<HTMLInputElement | null>; fileRef: RefObject<HTMLInputElement | null>; files: VaultFile[]; ecgFiles: HealthEcgFile[];
}) {
  return (
        <div className="mt-6">
          <div className="mb-4 flex flex-wrap gap-2">
            <Button size="sm" disabled={!durableVault || busy} onClick={() => documentRef.current?.click()}><Upload className="size-3.5" />Import document</Button>
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
              <Upload className="size-3.5" />
              Import Apple Health
            </Button>
          </div>
          <p className="mb-4 text-sm text-muted">
            iPhone Health → profile → Export All Health Data. Select the export .zip or export.xml. Re-import when you want newer observations. Raw XML stays on this Mac.
          </p>
          <LegacyInventory />
          <div className="divide-y divide-border">
            {files.map((f) => (
              <div key={f.id} className="flex items-center gap-3 py-3.5">
                <FileText className="size-4 shrink-0 text-accent" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{f.name}</p>
                  <p className="truncate text-xs text-subtle">{f.type} · {formatDay(f.date)} · {sourceLabel(f.source)}</p>
                </div>
                <Button variant="outline" size="sm" onClick={() => { void downloadProtectedResource(documentUrl(f.id)).catch(() => undefined); }}>
                  Open
                </Button>
              </div>
            ))}
            {ecgFiles.map((ecg) => (
              <div key={ecg.name} className="flex items-center gap-3 py-3.5">
                <FileText className="size-4 shrink-0 text-accent" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{ecg.name}</p>
                  <p className="truncate text-xs text-subtle">Apple Watch ECG · {ecg.date ? formatDay(ecg.date) : "recorded date unavailable"} · {ecg.classification ?? "Classification unavailable"}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
  );
}
