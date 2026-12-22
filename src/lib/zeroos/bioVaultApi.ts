import type { BioVaultLegacyInventory } from '../../../shared/contracts/bioVaultLegacy';
import type { WeightObservation } from '../../../shared/contracts/weight';
import { useEffect, useState } from "react";
import { BIOVAULT_BROWSER_KEY, archivePreSupervisorPayload, retireLegacyBrowserCopy } from "./bioVaultBrowserCopy";

const endpoint = "http://127.0.0.1:8787/biovault";

export type HealthMetric = {
  sum: number;
  count: number;
  min: number;
  max: number;
  avg: number;
  unit: string;
};

export type HealthDailyPoint = {
  date: string;
  sleepHours?: number;
  hrMin?: number;
  hrAvg?: number;
  hrMax?: number;
  hrResting?: number;
  walkingHrAvg?: number;
  hrvAvg?: number;
  steps?: number;
  standMinutes?: number;
  standHours?: number;
  activeKcal?: number;
  basalKcal?: number;
  exerciseMin?: number;
  distanceKm?: number;
  spo2Min?: number;
  spo2Avg?: number;
  spo2Max?: number;
  respiratoryAvg?: number;
  weightKg?: number;
  heightCm?: number;
  bmi?: number;
  bodyFatPct?: number;
  leanMassKg?: number;
  sixMinuteWalkM?: number;
  mindfulMin?: number;
  extras?: Record<string, HealthMetric>;
  sources: string[];
};

export type HealthWorkout = {
  start: string;
  durationMin: number;
  activity: "strength" | "cycling" | "swimming" | "other";
  source: string;
};

export type HealthEcgFile = {
  name: string;
  date: string | null;
  classification?: string;
  bytes: number;
  sha256: string;
  source: "Apple Watch ECG";
};

export type HealthImport = {
  id: string;
  fileName: string;
  importedAt: string;
  sha256: string;
  recordCount: number;
  skipped: number;
  dateStart: string | null;
  dateEnd: string | null;
  counts: Record<string, number>;
  sources: string[];
  ecgFiles: HealthEcgFile[];
};

export type HealthStatus = {
  import: HealthImport | null;
  daily: HealthDailyPoint[];
  workouts: HealthWorkout[];
  ecgFiles: HealthEcgFile[];
};

export type DurableManualMeasurement = {
  id: string;
  type: 'weight';
  values: { kg: number };
  unit: 'kg';
  date: string;
  time?: string;
  source: 'manual';
  origin: 'entered' | 'profile-backfill';
  createdAt: number;
};

export type DurableVault = {
  currentWeight?: WeightObservation | null;
  weightObservations?: WeightObservation[];
  body: { heightCm: number | null; weightKg: number | null };
  updatedAt: string | null;
  bmi: number | null;
  documents: { id: string; title: string; originalName: string; importedAt: string; source: string; hash: string; bytes: number }[];
  measurements: DurableManualMeasurement[];
};

export type SaveBodyOptions = {
  recordMeasurement?: boolean;
  measurementDate?: string;
  measurementTime?: string;
  measurementId?: string;
};

export type CurrentWeight = {
  kg: number | null;
  date: string | null;
  source: "body_profile" | "manual_measurement" | "apple_health" | null;
  precision?: WeightObservation["precision"];
  instant?: string;
};

/** The persisted Body profile is authoritative for the current value. */
export function authoritativeWeight(vault: DurableVault | null): CurrentWeight {
  if (!vault) return { kg: null, date: null, source: null };
  if (vault.currentWeight) {
    const observation = vault.currentWeight;
    return {kg:observation.kg,date:observation.date,precision:observation.precision,
      ...(observation.instant ? {instant:observation.instant} : {}),
      source:observation.source === 'apple_health' ? 'apple_health' : observation.source === 'manual' ? 'manual_measurement' : 'body_profile'};
  }
  return { kg: vault.body.weightKg, date: null, source: vault.body.weightKg === null ? null : 'body_profile', precision:'unknown' };

}

type ErrorPayload = { error?: { message?: string } | string };

// Kept as a compatibility helper for the isolated Body/Files service test.
// Live BioVault questions use the Supervisor `/answer` route so Apple Health
// series are included and the local model supplies the response.
export function vaultAnswer(vault: DurableVault | null): string {
  if (!vault) return "BioVault has not loaded. I cannot report health facts yet.";
  const { heightCm, weightKg } = vault.body;
  return `Recorded body profile: height ${heightCm === null ? "unrecorded" : `${heightCm} cm`}; weight ${weightKg === null ? "unrecorded" : `${weightKg} kg`}; BMI ${vault.bmi === null ? "unavailable" : `${vault.bmi.toFixed(1)} kg/m² (calculated)`}. Documents: ${vault.documents.length ? vault.documents.map((d) => `${d.title} (source: ${d.source}, imported ${d.importedAt})`).join("; ") : "none recorded"}. Document contents have not been extracted, so I cannot state their medical findings.`;
}

async function request<T>(path = "", body?: unknown, init: RequestInit = {}): Promise<T> {
  const response = await fetch(endpoint + path, {
    ...init,
    method: init.method ?? (body === undefined ? "GET" : "POST"),
    cache: "no-store",
    credentials: "include",
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(init.headers ?? {}) },
    body: body === undefined ? init.body : JSON.stringify(body),
  });
  const data = await response.json() as T & ErrorPayload;
  if (!response.ok) {
    const detail = typeof data.error === "string" ? data.error : data.error?.message;
    throw new Error(detail || "BioVault request failed.");
  }
  return data;
}

export async function askBioVault(question: string): Promise<{ text: string }> {
  return request<{ text: string }>("/answer", { question });
}

export const loadLegacyInventory = () => request<BioVaultLegacyInventory>("/legacy-inventory");

export const documentUrl = (id: string) => `${endpoint}/documents/${encodeURIComponent(id)}`;
export const ecgUrl = (name: string) => `${endpoint}/ecg/${encodeURIComponent(name)}`;

/** After a successful Supervisor hydrate: strip Supervisor-owned fields from the browser copy, then retire the archive once the read-back holds it (REVIEW2 L5). */
export function settleBrowserCopyAfterHydrate(localStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">, loaded: DurableVault) {
  // Retire only these legacy browser fields after the Supervisor has hydrated.
  const key = BIOVAULT_BROWSER_KEY, old = localStorage.getItem(key);
  if (old) {
    const payload = JSON.parse(old);
    if (payload.state && ("body" in payload.state || "files" in payload.state || "appleImport" in payload.state)) {
      archivePreSupervisorPayload(localStorage, old);
      delete payload.state.body; delete payload.state.files; delete payload.state.appleImport;
      if (Array.isArray(payload.state.measurements)) payload.state.measurements = payload.state.measurements.filter((item: { source?: string }) => item.source !== "apple_health");
      localStorage.setItem(key, JSON.stringify(payload));
    }
  }
  // The archived copy goes once the Supervisor read-back holds everything in it.
  return retireLegacyBrowserCopy(localStorage, loaded);
}

export function useDurableBioVault() {
  const [vault, setVault] = useState<DurableVault | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function hydrate() {
    try {
      const [loaded, loadedHealth] = await Promise.all([
        request<DurableVault>(),
        request<HealthStatus>("/health"),
      ]);
      settleBrowserCopyAfterHydrate(localStorage, loaded);
      setVault(loaded);
      setHealth(loadedHealth);
      setError("");
    } catch (e) { setError(String(e)); }
  }

  useEffect(() => { void hydrate(); }, []);

  async function mutate(path: string, data: unknown) {
    if (!vault) throw new Error("Wait for BioVault to load before saving.");
    setBusy(true);
    try { setVault(await request<DurableVault>(path, data)); setError(""); }
    catch (e) { setError(String(e)); throw e; }
    finally { setBusy(false); }
  }

  async function importDocument(file: File) {
    if (!file.size || file.size > 20 * 1024 * 1024) throw new Error("Choose a document between 1 byte and 20 MB.");
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("Could not read this document."));
      reader.readAsDataURL(file);
    });
    await mutate("/documents", { title: file.name, originalName: file.name, source: "Manual file import", base64 });
  }

  async function importAppleHealth(file: File) {
    if (!file.size || file.size > 400 * 1024 * 1024) throw new Error("Choose an Apple Health export up to 400 MB.");
    setBusy(true);
    try {
      const loaded = await request<HealthStatus>(`/apple-health?filename=${encodeURIComponent(file.name)}`, undefined, {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream", "X-Filename": file.name },
        body: file,
      });
      setHealth(loaded);
      setVault(await request<DurableVault>());
      setError("");
      return loaded;
    } catch (e) {
      const error = new Error(`${String(e)} Import may have saved data before the failure. Re-enter and refresh Health and BioVault before retrying.`);
      setError(error.message); throw error;
    }
    finally { setBusy(false); }
  }

  return {
    vault,
    health,
    error,
    busy,
    hydrate,
    saveBody: (body: Partial<DurableVault["body"]>, options: SaveBodyOptions = {}) => mutate("/body", { ...body, ...options }),
    saveWeight: (weightKg: number, date: string, time?: string, measurementId = `manual_weight_${crypto.randomUUID()}`) => mutate("/weight", { weightKg, date, ...(time ? { time } : {}), measurementId }),
    importDocument,
    importAppleHealth,
  };
}
