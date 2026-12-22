import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Fixed, read-only locations. A browser request never chooses an executable. */
export const SMARTCTL_PATHS = ["/opt/homebrew/sbin/smartctl", "/usr/local/sbin/smartctl", "/usr/sbin/smartctl"] as const;

export type SmartTemperatureSensor = { name: string; temperatureC: number };

export type SmartctlReading = {
  status: "available" | "provider-unavailable" | "not-exposed" | "unavailable";
  providerPath: string | null;
  temperatureC: number | null;
  sensors: SmartTemperatureSensor[];
  driveReportedMinTemperatureC: number | null;
  driveReportedMaxTemperatureC: number | null;
  criticalWarning: number | null;
  availableSparePct: number | null;
  percentageUsed: number | null;
  mediaDataIntegrityErrors: number | null;
  unsafeShutdowns: number | null;
  powerOnHours: number | null;
};

export type SmartctlOptions = {
  platform?: NodeJS.Platform;
  access?: (file: string) => Promise<void>;
  run?: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<{ stdout: string }>;
};

const empty = (status: SmartctlReading["status"], providerPath: string | null = null): SmartctlReading => ({
  status,
  providerPath,
  temperatureC: null,
  sensors: [],
  driveReportedMinTemperatureC: null,
  driveReportedMaxTemperatureC: null,
  criticalWarning: null,
  availableSparePct: null,
  percentageUsed: null,
  mediaDataIntegrityErrors: null,
  unsafeShutdowns: null,
  powerOnHours: null,
});

function finite(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function firstNumber(values: unknown[]): number | null {
  for (const value of values) {
    const number = finite(value);
    if (number !== null) return number;
  }
  return null;
}

/** Parse smartctl JSON without assigning meaning to fields it did not expose. */
export function parseSmartctlJson(text: string, providerPath: string | null = null): SmartctlReading {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return empty("unavailable", providerPath); }
  const root = object(parsed);
  if (!root) return empty("unavailable", providerPath);

  const temperature = object(root.temperature);
  const nvmeLog = object(root.nvme_smart_health_information_log);
  const current = firstNumber([
    temperature?.current,
    temperature?.value,
    nvmeLog?.temperature,
    root.temperature_celsius,
  ]);
  const low = firstNumber([temperature?.lowest, temperature?.min, nvmeLog?.lowest_temperature]);
  const high = firstNumber([temperature?.highest, temperature?.max, nvmeLog?.highest_temperature]);
  const criticalWarning = firstNumber([nvmeLog?.critical_warning, root.critical_warning]);
  const availableSparePct = firstNumber([nvmeLog?.available_spare, nvmeLog?.available_spare_percentage, root.available_spare]);
  const percentageUsed = firstNumber([nvmeLog?.percentage_used, root.percentage_used]);
  const mediaDataIntegrityErrors = firstNumber([nvmeLog?.media_errors, nvmeLog?.media_data_integrity_errors, root.media_errors]);
  const unsafeShutdowns = firstNumber([nvmeLog?.unsafe_shutdowns, root.unsafe_shutdowns]);
  const powerOnHours = firstNumber([nvmeLog?.power_on_hours, root.power_on_hours]);
  const sensors: SmartTemperatureSensor[] = [];
  const rawSensors = Array.isArray(root.temperature_sensors)
    ? root.temperature_sensors
    : Array.isArray(root.sensors) ? root.sensors : [];
  rawSensors.forEach((raw, index) => {
    const item = object(raw);
    const value = firstNumber([item?.temperature, item?.current, item?.value, raw]);
    if (value === null) return;
    const name = typeof item?.name === "string" && item.name.trim() ? item.name.trim() : `Temperature sensor ${index + 1}`;
    sensors.push({ name, temperatureC: value });
  });
  const sensorCurrent = sensors.length ? sensors[0].temperatureC : null;
  const temperatureC = current ?? sensorCurrent;
  if (temperatureC === null && sensors.length === 0 && low === null && high === null && criticalWarning === null && availableSparePct === null && percentageUsed === null && mediaDataIntegrityErrors === null && unsafeShutdowns === null && powerOnHours === null) return empty("not-exposed", providerPath);
  return {
    status: "available",
    providerPath,
    temperatureC,
    sensors,
    driveReportedMinTemperatureC: low,
    driveReportedMaxTemperatureC: high,
    criticalWarning,
    availableSparePct,
    percentageUsed,
    mediaDataIntegrityErrors,
    unsafeShutdowns,
    powerOnHours,
  };
}

export async function findSmartctl(options: SmartctlOptions = {}): Promise<string | null> {
  if ((options.platform ?? process.platform) !== "darwin") return null;
  const access = options.access ?? (async (file) => { await fs.access(file); });
  for (const candidate of SMARTCTL_PATHS) {
    try { await access(candidate); return candidate; } catch { /* try the next fixed location */ }
  }
  return null;
}

export async function readSmartctl(device: string, options: SmartctlOptions = {}): Promise<SmartctlReading> {
  const providerPath = await findSmartctl(options);
  if (!providerPath) return empty("provider-unavailable");
  const run = options.run ?? (async (command, args, runOptions) => {
    const result = await execFileAsync(command, args, { ...runOptions, encoding: "utf8", timeout: 4_000, maxBuffer: 2 * 1024 * 1024 });
    return { stdout: result.stdout };
  });
  try {
    const result = await run(providerPath, ["-j", "-a", device], { cwd: "/", env: process.env });
    return parseSmartctlJson(result.stdout, providerPath);
  } catch {
    return empty("unavailable", providerPath);
  }
}
