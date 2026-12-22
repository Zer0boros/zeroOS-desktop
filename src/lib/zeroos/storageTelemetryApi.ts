export type StorageTelemetrySample = {
  at: string;
  readBytesPerSec: number | null;
  writeBytesPerSec: number | null;
  temperatureC: number | null;
  temperatureState: "available" | "provider-unavailable" | "not-exposed" | "unavailable";
  health: "verified" | "reported" | "unavailable";
};

export type StorageTelemetryDevice = {
  id: string;
  volumeId: string;
  name: string;
  mountPoint: string;
  fileSystem: string;
  health: "verified" | "reported" | "unavailable";
  temperatureC: number | null;
  temperatureState: "available" | "provider-unavailable" | "not-exposed" | "unavailable";
  sensors: Array<{ name: string; temperatureC: number }>;
  sessionMinTemperatureC: number | null;
  sessionMaxTemperatureC: number | null;
  driveReportedMinTemperatureC: number | null;
  driveReportedMaxTemperatureC: number | null;
  criticalWarning: number | null;
  availableSparePct: number | null;
  percentageUsed: number | null;
  mediaDataIntegrityErrors: number | null;
  unsafeShutdowns: number | null;
  powerOnHours: number | null;
  readBytesPerSec: number | null;
  writeBytesPerSec: number | null;
  history: StorageTelemetrySample[];
  summary: {
    peakTemperatureC: number | null;
    averageTemperatureC: number | null;
    peakReadBytesPerSec: number | null;
    peakWriteBytesPerSec: number | null;
  };
};

export type StorageTelemetryStatus = {
  available: boolean;
  source: "ioreg+diskutil" | "unavailable";
  persistence: "disk" | "memory";
  stateFile: string | null;
  sampleIntervalMs: number;
  historyLimit: number;
  devices: StorageTelemetryDevice[];
  backupEvents: Array<{
    at: string;
    state: "started" | "completed" | "failed";
    backupName: string | null;
    startTemperatureC?: number | null;
    averageTemperatureC?: number | null;
    peakTemperatureC?: number | null;
    peakReadBytesPerSec?: number | null;
    peakWriteBytesPerSec?: number | null;
    durationSeconds?: number | null;
  }>;
  backupSummary: {
    durationSeconds: number | null;
    startTemperatureC?: number | null;
    averageTemperatureC?: number | null;
    peakTemperatureC?: number | null;
    peakReadBytesPerSec?: number | null;
    peakWriteBytesPerSec?: number | null;
  };
  message: string | null;
};

const API = "http://127.0.0.1:8787";

export async function getStorageTelemetry(): Promise<StorageTelemetryStatus> {
  const response = await fetch(`${API}/storage/telemetry`, { cache: "no-store", credentials: "include" });
  const payload = await response.json() as { ok?: boolean; data?: StorageTelemetryStatus; error?: { message?: string } };
  if (!response.ok || !payload.ok || !payload.data) throw new Error(payload.error?.message || "Storage telemetry unavailable.");
  return payload.data;
}
