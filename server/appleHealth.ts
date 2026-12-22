import {renameSync} from 'node:fs';
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { isDeepStrictEqual } from "node:util";
import { readConfig } from "./config.js";
import { HEALTH_GENERATIONS, HEALTH_POINTER, bindHealthGeneration, healthFile, prepareHealthManifest, syncHealthPath, writeHealthFile, type HealthGenerationBinding } from "./appleHealthGeneration.js";
import {
  AppleHealthImportBudget,
  extractAppleHealthZipEntry,
  listAppleHealthZipEntries,
  parseAppleHealthZipXml,
  resolveAppleHealthLimits,
  type AppleHealthImportLimits,
  type AppleHealthResourceOptions,
} from "./appleHealthResources.js";
import type { WeightObservation } from "../shared/contracts/weight.js";
import {HealthAdmissionCancelled, HealthAdmissionRefusal, HealthSourceError, type HealthAdmissionPermit} from './healthAdmission.js';
import {fileIdentity, readBoundedFile, sameFile} from './healthAdmissionFile.js';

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

function healthObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} is invalid.`);
  return value as Record<string, unknown>;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function nonnegativeInteger(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0;
}

function safeStoredName(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || path.basename(value) !== value || /[\x00-\x1f]/.test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

/** Strict, noninitializing parsers reused by the normal reader and restore qualification. */
export function parseAppleHealthImport(value: unknown): HealthImport {
  const item = healthObject(value, "Apple Health import metadata");
  if (typeof item.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(item.id)) throw new Error("Apple Health import identity is invalid.");
  const fileName = safeStoredName(item.fileName, "Apple Health archive filename");
  if (typeof item.importedAt !== "string" || !Number.isFinite(Date.parse(item.importedAt)) || typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error("Apple Health import provenance is invalid.");
  if (!nonnegativeInteger(item.recordCount) || !nonnegativeInteger(item.skipped)) throw new Error("Apple Health import counts are invalid.");
  for (const field of ["dateStart", "dateEnd"] as const) {
    const date = item[field];
    if (date !== null && (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`)))) throw new Error("Apple Health import date range is invalid.");
  }
  const counts = healthObject(item.counts, "Apple Health import counts");
  if (Object.values(counts).some((count) => !nonnegativeInteger(count))) throw new Error("Apple Health import counts are invalid.");
  if (!Array.isArray(item.sources) || item.sources.some((source) => typeof source !== "string" || !source)) throw new Error("Apple Health import sources are invalid.");
  if (!Array.isArray(item.ecgFiles)) throw new Error("Apple Health ECG metadata is invalid.");
  const names = new Set<string>();
  const ecgFiles = item.ecgFiles.map((value) => {
    const ecg = healthObject(value, "Apple Health ECG metadata");
    const name = safeStoredName(ecg.name, "Apple Health ECG filename");
    if (names.has(name) || !name.toLowerCase().endsWith(".csv")) throw new Error("Apple Health ECG identity is invalid.");
    names.add(name);
    if (ecg.date !== null && (typeof ecg.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(ecg.date))) throw new Error("Apple Health ECG date is invalid.");
    if (ecg.classification !== undefined && typeof ecg.classification !== "string") throw new Error("Apple Health ECG classification is invalid.");
    if (!Number.isInteger(ecg.bytes) || Number(ecg.bytes) <= 0 || typeof ecg.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(ecg.sha256) || ecg.source !== "Apple Watch ECG") throw new Error("Apple Health ECG provenance is invalid.");
    return { ...ecg, name } as HealthEcgFile;
  });
  return {
    id: item.id,
    fileName,
    importedAt: item.importedAt,
    sha256: item.sha256,
    recordCount: item.recordCount,
    skipped: item.skipped,
    dateStart: item.dateStart as string | null,
    dateEnd: item.dateEnd as string | null,
    counts: counts as Record<string, number>,
    sources: item.sources as string[],
    ecgFiles,
  };
}

export function parseAppleHealthDaily(value: unknown): HealthDailyPoint[] {
  if (!Array.isArray(value)) throw new Error("Apple Health daily series is invalid.");
  return value.map((rowValue) => {
    const row = healthObject(rowValue, "Apple Health daily record");
    if (typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || Number.isNaN(Date.parse(`${row.date}T12:00:00Z`))) throw new Error("Apple Health daily date is invalid.");
    if (!Array.isArray(row.sources) || row.sources.some((source) => typeof source !== "string" || !source)) throw new Error("Apple Health daily sources are invalid.");
    for (const [field, metric] of Object.entries(row)) {
      if (["date", "sources", "extras"].includes(field)) continue;
      if (!finite(metric)) throw new Error("Apple Health daily metric is invalid.");
    }
    if (row.extras !== undefined) {
      for (const metricValue of Object.values(healthObject(row.extras, "Apple Health extra metrics"))) {
        const metric = healthObject(metricValue, "Apple Health extra metric");
        if (typeof metric.unit !== "string" || !metric.unit || ["sum", "count", "min", "max", "avg"].some((key) => !finite(metric[key]))) throw new Error("Apple Health extra metric is invalid.");
      }
    }
    return row as HealthDailyPoint;
  });
}

export function parseAppleHealthWorkouts(value: unknown): HealthWorkout[] {
  if (!Array.isArray(value)) throw new Error("Apple Health workout series is invalid.");
  return value.map((rowValue) => {
    const row = healthObject(rowValue, "Apple Health workout");
    if (typeof row.start !== "string" || !Number.isFinite(Date.parse(row.start)) || !finite(row.durationMin) || row.durationMin <= 0 || !["strength", "cycling", "swimming", "other"].includes(String(row.activity)) || typeof row.source !== "string" || !row.source) throw new Error("Apple Health workout is invalid.");
    return row as HealthWorkout;
  });
}

type DayAccumulator = {
  date: string;
  sources: Set<string>;
  metrics: Map<string, { sum: number; count: number; min: number; max: number; unit: string }>;
  sleepIntervals: Array<[number, number]>;
};

type ParsedHealth = {
  daily: HealthDailyPoint[];
  workouts: HealthWorkout[];
  counts: Record<string, number>;
  sources: string[];
  recordCount: number;
  skipped: number;
  dateStart: string | null;
  dateEnd: string | null;
  latestHeightCm: number | null;
  latestWeightKg: number | null;
  weightObservations: WeightObservation[];
};

const KEEP_QUANTITIES = new Set([
  "HKQuantityTypeIdentifierHeight",
  "HKQuantityTypeIdentifierBodyMass",
  "HKQuantityTypeIdentifierHeartRate",
  "HKQuantityTypeIdentifierRestingHeartRate",
  "HKQuantityTypeIdentifierWalkingHeartRateAverage",
  "HKQuantityTypeIdentifierHeartRateVariabilitySDNN",
  "HKQuantityTypeIdentifierStepCount",
  "HKQuantityTypeIdentifierActiveEnergyBurned",
  "HKQuantityTypeIdentifierBasalEnergyBurned",
  "HKQuantityTypeIdentifierAppleExerciseTime",
  "HKQuantityTypeIdentifierAppleStandTime",
  "HKQuantityTypeIdentifierDistanceWalkingRunning",
  "HKQuantityTypeIdentifierOxygenSaturation",
  "HKQuantityTypeIdentifierRespiratoryRate",
  "HKQuantityTypeIdentifierBodyMassIndex",
  "HKQuantityTypeIdentifierBodyFatPercentage",
  "HKQuantityTypeIdentifierLeanBodyMass",
  "HKQuantityTypeIdentifierSixMinuteWalkTestDistance",
]);

const SLEEP_ASLEEP = new Set([
  "HKCategoryValueSleepAnalysisAsleepCore",
  "HKCategoryValueSleepAnalysisAsleepREM",
  "HKCategoryValueSleepAnalysisAsleepDeep",
  "HKCategoryValueSleepAnalysisAsleepUnspecified",
]);

function sourceLabel(source: string) {
  // Exported source names are provenance labels, not reliable device-type identifiers.
  return source || "Apple Health";
}

function dateKey(raw?: string) {
  const match = raw?.match(/^(\d{4}-\d{2}-\d{2})/);
  return match?.[1] ?? null;
}

function parseDate(raw?: string) {
  if (!raw) return null;
  const normalized = raw.trim().replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})(?:\s+([+-]\d{4}))?$/, (_, date, time, offset) => `${date}T${time}${offset ? offset.replace(/([+-]\d{2})(\d{2})$/, "$1:$2") : ""}`);
  const value = Date.parse(normalized);
  return Number.isFinite(value) ? value : null;
}

function isoDate(raw?: string) {
  const value = parseDate(raw);
  return value === null ? null : new Date(value).toISOString();
}

function numberAttr(attrs: Record<string, string>, key: string) {
  const value = Number(attrs[key]);
  return Number.isFinite(value) ? value : null;
}

function metricKey(type: string) {
  return type
    .replace(/^HKQuantityTypeIdentifier/, "")
    .replace(/^HKCategoryTypeIdentifier/, "")
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase();
}

function normalizeQuantity(type: string, value: number, unit: string) {
  const normalizedUnit = unit.toLowerCase();
  if (type === "HKQuantityTypeIdentifierBodyMass" && ["lb", "lbs"].includes(normalizedUnit)) {
    return { value: value * 0.45359237, unit: "kg" };
  }
  if (type === "HKQuantityTypeIdentifierHeight" && ["in", "inch", "inches"].includes(normalizedUnit)) {
    return { value: value * 2.54, unit: "cm" };
  }
  if (type === "HKQuantityTypeIdentifierDistanceWalkingRunning" && normalizedUnit === "m") {
    return { value: value / 1000, unit: "km" };
  }
  if (type === "HKQuantityTypeIdentifierOxygenSaturation") {
    return { value: value <= 1 ? value * 100 : value, unit: "%" };
  }
  if (type === "HKQuantityTypeIdentifierAppleExerciseTime" || type === "HKQuantityTypeIdentifierAppleStandTime") {
    return { value: normalizedUnit.startsWith("hour") ? value * 60 : value, unit: "min" };
  }
  if (type === "HKQuantityTypeIdentifierActiveEnergyBurned" || type === "HKQuantityTypeIdentifierBasalEnergyBurned") {
    return { value, unit: "kcal" };
  }
  return { value, unit: unit || "count" };
}

function workoutActivity(raw: string): HealthWorkout["activity"] {
  if (/StrengthTraining|FunctionalStrength/i.test(raw)) return "strength";
  if (/Cycling/i.test(raw)) return "cycling";
  if (/Swimming/i.test(raw)) return "swimming";
  return "other";
}

function addMetric(day: DayAccumulator, key: string, value: number, unit: string) {
  const current = day.metrics.get(key) ?? { sum: 0, count: 0, min: value, max: value, unit };
  current.sum += value;
  current.count += 1;
  current.min = Math.min(current.min, value);
  current.max = Math.max(current.max, value);
  if (!current.unit || current.unit === "count") current.unit = unit;
  day.metrics.set(key, current);
}

function metric(day: DayAccumulator, key: string) {
  const item = day.metrics.get(key);
  if (!item || item.count === 0) return undefined;
  return {
    sum: item.sum,
    count: item.count,
    min: item.min,
    max: item.max,
    avg: item.sum / item.count,
    unit: item.unit,
  } satisfies HealthMetric;
}

function toDailyPoint(day: DayAccumulator): HealthDailyPoint {
  const heart = metric(day, "heart_rate");
  const resting = metric(day, "resting_heart_rate");
  const walking = metric(day, "walking_heart_rate_average");
  const hrv = metric(day, "heart_rate_variability_sdnn");
  const steps = metric(day, "step_count");
  const stand = metric(day, "apple_stand_time");
  const standHours = metric(day, "apple_stand_hour");
  const active = metric(day, "active_energy_burned");
  const basal = metric(day, "basal_energy_burned");
  const exercise = metric(day, "apple_exercise_time");
  const distance = metric(day, "distance_walking_running");
  const spo2 = metric(day, "oxygen_saturation");
  const respiratory = metric(day, "respiratory_rate");
  const weight = metric(day, "body_mass");
  const height = metric(day, "height");
  const bmi = metric(day, "body_mass_index");
  const fat = metric(day, "body_fat_percentage");
  const lean = metric(day, "lean_body_mass");
  const walk = metric(day, "six_minute_walk_test_distance");
  const mindful = metric(day, "mindful_session");
  const asleep = [...day.sleepIntervals].sort((a, b) => a[0] - b[0]);
  let sleepMs = 0;
  let end = 0;
  for (const [start, finish] of asleep) {
    if (finish <= end) continue;
    sleepMs += finish - Math.max(start, end);
    end = finish;
  }

  const point: HealthDailyPoint = {
    date: day.date,
    ...(sleepMs > 0 ? { sleepHours: Number((sleepMs / 3_600_000).toFixed(2)) } : {}),
    ...(heart ? { hrMin: Number(heart.min.toFixed(1)), hrAvg: Number(heart.avg.toFixed(1)), hrMax: Number(heart.max.toFixed(1)) } : {}),
    ...(resting ? { hrResting: Number(resting.avg.toFixed(1)) } : {}),
    ...(walking ? { walkingHrAvg: Number(walking.avg.toFixed(1)) } : {}),
    ...(hrv ? { hrvAvg: Number(hrv.avg.toFixed(1)) } : {}),
    ...(steps ? { steps: Math.round(steps.sum) } : {}),
    ...(stand ? { standMinutes: Number(stand.sum.toFixed(1)) } : {}),
    ...(standHours ? { standHours: Math.round(standHours.sum) } : {}),
    ...(active ? { activeKcal: Number(active.sum.toFixed(1)) } : {}),
    ...(basal ? { basalKcal: Number(basal.sum.toFixed(1)) } : {}),
    ...(exercise ? { exerciseMin: Number(exercise.sum.toFixed(1)) } : {}),
    ...(distance ? { distanceKm: Number(distance.sum.toFixed(2)) } : {}),
    ...(spo2 ? { spo2Min: Number(spo2.min.toFixed(1)), spo2Avg: Number(spo2.avg.toFixed(1)), spo2Max: Number(spo2.max.toFixed(1)) } : {}),
    ...(respiratory ? { respiratoryAvg: Number(respiratory.avg.toFixed(1)) } : {}),
    ...(weight ? { weightKg: Number((weight.sum / weight.count).toFixed(2)) } : {}),
    ...(height ? { heightCm: Number((height.sum / height.count).toFixed(2)) } : {}),
    ...(bmi ? { bmi: Number((bmi.sum / bmi.count).toFixed(2)) } : {}),
    ...(fat ? { bodyFatPct: Number((fat.avg).toFixed(2)) } : {}),
    ...(lean ? { leanMassKg: Number(lean.avg.toFixed(2)) } : {}),
    ...(walk ? { sixMinuteWalkM: Number(walk.sum.toFixed(1)) } : {}),
    ...(mindful ? { mindfulMin: Number(mindful.sum.toFixed(1)) } : {}),
    sources: [...day.sources].sort(),
  };

  const known = new Set([
    "heart_rate", "resting_heart_rate", "walking_heart_rate_average", "heart_rate_variability_sdnn", "step_count", "apple_stand_time", "apple_stand_hour",
    "active_energy_burned", "basal_energy_burned", "apple_exercise_time", "distance_walking_running", "oxygen_saturation", "respiratory_rate", "body_mass", "height",
    "body_mass_index", "body_fat_percentage", "lean_body_mass", "six_minute_walk_test_distance", "mindful_session",
  ]);
  const extras = Object.fromEntries([...day.metrics.entries()].filter(([key]) => !known.has(key)).map(([key]) => [key, metric(day, key)!]));
  if (Object.keys(extras).length) point.extras = extras;
  return point;
}

function attrsFromTag(tag: string) {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(tag))) attrs[match[1]] = match[2];
  return attrs;
}

export type AppleHealthParseOptions = {
  budget?: AppleHealthImportBudget;
  limits?: Partial<AppleHealthImportLimits>;
};

export async function parseAppleHealthStream(stream: AsyncIterable<Buffer | string>, options: AppleHealthParseOptions = {}): Promise<ParsedHealth> {
  const budget = options.budget ?? new AppleHealthImportBudget(resolveAppleHealthLimits(options.limits));
  const days = new Map<string, DayAccumulator>();
  const workouts: HealthWorkout[] = [];
  const counts: Record<string, number> = {};
  const sources = new Set<string>();
  let carry = "";
  let recordCount = 0;
  let skipped = 0;
  let dateStart: string | null = null;
  let dateEnd: string | null = null;
  let latestHeight: { at: number; value: number } | null = null;
  let latestWeight: { at: number; value: number } | null = null;
  const weightObservations = new Map<string, WeightObservation>();
  let expandedBytes = 0;
  let parsedTags = 0;
  let retainedObjects = 0;
  let sawRootOpen = false;
  let sawRootClose = false;
  let envelopeTail = "";

  const retain = () => {
    retainedObjects += 1;
    if (retainedObjects > budget.limits.retainedObjects) throw new Error("Apple Health import retains too many parsed objects.");
  };

  const getDay = (date: string): DayAccumulator => {
    const existing = days.get(date);
    if (existing) return existing;
    retain();
    const current = { date, sources: new Set<string>(), metrics: new Map(), sleepIntervals: [] };
    days.set(date, current);
    return current;
  };
  const includeDate = (date: string | null) => {
    if (!date) return;
    if (!dateStart || date < dateStart) dateStart = date;
    if (!dateEnd || date > dateEnd) dateEnd = date;
  };

  const processTag = (kind: "Record" | "Workout" | "ActivitySummary", tag: string) => {
    const attrs = attrsFromTag(tag);
    const source = sourceLabel(attrs.sourceName ?? "Apple Health");
    if (!sources.has(source)) { retain(); sources.add(source); }
    if (kind === "ActivitySummary") {
      const date = attrs.dateComponents ?? null;
      if (!date) { skipped += 1; return; }
      const day = getDay(date);
      const active = numberAttr(attrs, "activeEnergyBurned");
      const exercise = numberAttr(attrs, "appleExerciseTime");
      const stand = numberAttr(attrs, "appleStandHours");
      if (active !== null && !day.metrics.has("active_energy_burned")) addMetric(day, "active_energy_burned", active, "kcal");
      if (exercise !== null && !day.metrics.has("apple_exercise_time")) addMetric(day, "apple_exercise_time", exercise, "min");
      if (stand !== null) day.metrics.set("apple_stand_hour", { sum: stand, count: 1, min: stand, max: stand, unit: "hours" });
      counts.activity_summary = (counts.activity_summary ?? 0) + 1;
      day.sources.add(source);
      includeDate(date);
      return;
    }
    if (kind === "Workout") {
      const date = dateKey(attrs.startDate);
      const at = parseDate(attrs.startDate);
      const duration = numberAttr(attrs, "duration");
      if (!date || at === null || duration === null || duration <= 0) {
        skipped += 1;
        return;
      }
      const durationUnit = (attrs.durationUnit ?? "min").toLowerCase();
      const durationMin = durationUnit.startsWith("sec") ? duration / 60 : durationUnit.startsWith("hour") ? duration * 60 : duration;
      retain();
      workouts.push({ start: new Date(at).toISOString(), durationMin: Number(durationMin.toFixed(2)), activity: workoutActivity(attrs.workoutActivityType ?? "Workout"), source });
      includeDate(date);
      counts.workouts = (counts.workouts ?? 0) + 1;
      return;
    }

    recordCount += 1;
    const type = attrs.type ?? "";
    const startDate = dateKey(attrs.startDate);
    const endDate = dateKey(attrs.endDate);
    if (type === "HKCategoryTypeIdentifierSleepAnalysis") {
      const value = attrs.value ?? "";
      const start = parseDate(attrs.startDate);
      const end = parseDate(attrs.endDate);
      const sleepDay = endDate ?? startDate;
      if (!sleepDay || start === null || end === null || end <= start) {
        skipped += 1;
        return;
      }
      if (SLEEP_ASLEEP.has(value)) { retain(); getDay(sleepDay).sleepIntervals.push([start, end]); }
      else if (!/InBed|Awake/i.test(value)) skipped += 1;
      counts.sleep = (counts.sleep ?? 0) + 1;
      includeDate(sleepDay);
      getDay(sleepDay).sources.add(source);
      return;
    }
    if (type === "HKCategoryTypeIdentifierAppleStandHour") {
      if (!startDate || !/Stood|stand/i.test(attrs.value ?? "")) {
        skipped += 1;
        return;
      }
      const day = getDay(startDate);
      day.sources.add(source);
      addMetric(day, "apple_stand_hour", 1, "hours");
      counts.apple_stand_hour = (counts.apple_stand_hour ?? 0) + 1;
      includeDate(startDate);
      return;
    }
    if (type === "HKCategoryTypeIdentifierMindfulSession") {
      const start = parseDate(attrs.startDate);
      const end = parseDate(attrs.endDate);
      if (!startDate || start === null || end === null || end <= start) {
        skipped += 1;
        return;
      }
      const day = getDay(startDate);
      day.sources.add(source);
      addMetric(day, "mindful_session", (end - start) / 60_000, "min");
      counts.mindful_session = (counts.mindful_session ?? 0) + 1;
      includeDate(startDate);
      return;
    }
    if (!startDate || !KEEP_QUANTITIES.has(type)) {
      skipped += 1;
      return;
    }
    const raw = numberAttr(attrs, "value");
    if (raw === null) {
      skipped += 1;
      return;
    }
    const normalized = normalizeQuantity(type, raw, attrs.unit ?? "");
    const day = getDay(startDate);
    const key = metricKey(type);
    day.sources.add(source);
    addMetric(day, key, normalized.value, normalized.unit);
    counts[key] = (counts[key] ?? 0) + 1;
    includeDate(startDate);
    const at = parseDate(attrs.startDate) ?? 0;
    if (type === "HKQuantityTypeIdentifierHeight" && (!latestHeight || at >= latestHeight.at)) latestHeight = { at, value: normalized.value };
    if (type === "HKQuantityTypeIdentifierBodyMass" && (!latestWeight || at >= latestWeight.at)) latestWeight = { at, value: normalized.value };
    if (type === "HKQuantityTypeIdentifierBodyMass") {
      const precise = /[T ]\d{2}:\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/.test(attrs.startDate ?? '') && parseDate(attrs.startDate) !== null;
      const id = `apple_weight_${createHash('sha256').update(JSON.stringify(attrs)).digest('hex')}`;
      if (!weightObservations.has(id)) retain();
      weightObservations.set(id, {id,kg:normalized.value,date:startDate,source:'apple_health',sourceName:source,
        precision:precise ? 'instant' : /^\d{4}-\d{2}-\d{2}$/.test(attrs.startDate ?? '') ? 'date' : 'unknown',
        ...(precise ? {instant:attrs.startDate} : {})});
    }
  };

  const iterator = stream[Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = await budget.wait(iterator.next());
      if (next.done) break;
      const rawChunk = next.value;
      expandedBytes += typeof rawChunk === "string" ? Buffer.byteLength(rawChunk) : rawChunk.length;
      if (expandedBytes > budget.limits.expandedXmlBytes) throw new Error("Apple Health expanded XML exceeds its byte limit.");
      const chunk = typeof rawChunk === "string" ? rawChunk : rawChunk.toString("utf8");
      const envelope = envelopeTail + chunk;
      sawRootOpen ||= /<HealthData\b/.test(envelope);
      sawRootClose ||= /<\/HealthData\s*>/.test(envelope);
      envelopeTail = envelope.slice(-64);
      if (/^<(?:Record|Workout|ActivitySummary)\b/.test(carry) && !carry.includes(">")) {
        const closing = chunk.indexOf(">");
        const extension = closing >= 0 ? chunk.slice(0, closing + 1) : chunk;
        if (Buffer.byteLength(carry) + Buffer.byteLength(extension) > budget.limits.xmlTagBytes) {
          throw new Error("Apple Health XML tag exceeds its byte limit.");
        }
      }
      carry += chunk;
      const tagRe = /<(Record|Workout|ActivitySummary)\b[^>]*?(?:\/|)>/g;
      let match: RegExpExecArray | null;
      let consumed = 0;
      while ((match = tagRe.exec(carry))) {
        const tag = match[0];
        if (Buffer.byteLength(tag) > budget.limits.xmlTagBytes) throw new Error("Apple Health XML tag exceeds its byte limit.");
        parsedTags += 1;
        if (parsedTags > budget.limits.parsedTags) throw new Error("Apple Health import contains too many record tags.");
        // Records and workouts may contain nested MetadataEntry or
        // WorkoutStatistics elements. Their opening tags still carry the
        // complete sample attributes we need, so aggregate those attributes
        // even when the element is not self-closing.
        processTag(match[1] as "Record" | "Workout" | "ActivitySummary", tag);
        consumed = tagRe.lastIndex;
      }
      const remainder = carry.slice(consumed);
      const lastTagStart = remainder.lastIndexOf("<");
      const nextCarry = lastTagStart >= 0 ? remainder.slice(lastTagStart) : remainder.slice(-128);
      if (Buffer.byteLength(nextCarry) > budget.limits.xmlTagBytes) throw new Error("Apple Health XML tag exceeds its byte limit.");
      carry = nextCarry;
    }
  } catch (error) {
    const destroy = (stream as { destroy?: () => void }).destroy;
    if (typeof destroy === "function") destroy.call(stream);
    else await iterator.return?.();
    throw error;
  }

  if (!sawRootOpen || !sawRootClose || /<(?:Record|Workout|ActivitySummary)\b[^>]*$/.test(carry)) {
    throw new Error("Apple Health XML is malformed or truncated.");
  }
  if (recordCount === 0 && workouts.length === 0 && days.size === 0) throw new Error("The file does not contain Apple Health records, workouts, or activity summaries.");
  const daily = [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map(toDailyPoint);
  return {
    daily,
    workouts: workouts.sort((a, b) => a.start.localeCompare(b.start)),
    counts,
    sources: [...sources].sort(),
    recordCount,
    skipped,
    dateStart,
    dateEnd,
    latestHeightCm: (latestHeight as { at: number; value: number } | null)?.value ?? null,
    weightObservations: [...weightObservations.values()],
    latestWeightKg: (latestWeight as { at: number; value: number } | null)?.value ?? null,
  };
}

async function hashFile(file: string, budget?: AppleHealthImportBudget, check: () => void = () => undefined) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    budget?.check();
    check();
    hash.update(chunk);
    bytes += Buffer.byteLength(chunk);
  }
  budget?.check();
  check();
  return { sha256: hash.digest("hex"), bytes };
}

async function parseZip(file: string, budget: AppleHealthImportBudget, options: AppleHealthResourceOptions) {
  const entries = await listAppleHealthZipEntries(file, budget, options);
  const xmlEntry = entries.find((entry) => /(?:^|\/)export(?:\.sample)?\.xml$/i.test(entry));
  if (!xmlEntry) throw new Error("The zip does not contain an Apple Health export.xml file.");
  const result = await parseAppleHealthZipXml(file, xmlEntry, budget,
    (stdout) => parseAppleHealthStream(stdout, { budget }), options);
  return { result, entries };
}

async function copyZipEcgs(file: string, entries: string[], destination: string, budget: AppleHealthImportBudget, options: AppleHealthResourceOptions) {
  const ecgEntries = entries.filter((entry) => /(?:^|\/)(?:electrocardiograms|ecg-samples)\/ecg_[^/]+\.csv$/i.test(entry));
  if (ecgEntries.length > budget.limits.ecgFiles) throw new Error("Apple Health zip contains too many ECG files.");
  const copied: HealthEcgFile[] = [];
  let totalBytes = 0;
  for (const entry of ecgEntries) {
    budget.check();
    const name = path.basename(entry);
    const output = path.join(destination, `${randomUUID().slice(0, 8)}-${name}`);
    const remaining = budget.limits.ecgTotalBytes - totalBytes;
    if (remaining <= 0) throw new Error("Apple Health ECG extraction exceeds its aggregate byte limit.");
    const bytes = await extractAppleHealthZipEntry(file, entry, Math.min(budget.limits.ecgFileBytes, remaining), budget, options);
    if (!bytes.length) continue;
    totalBytes += bytes.length;
    budget.check();
    await fs.writeFile(output, bytes, { mode: 0o600 });
    budget.check();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const header = bytes.toString("utf8").split(/\r?\n/);
    const recorded = header.find((line) => /^Recorded Date,/i.test(line))?.replace(/^Recorded Date,\s*/i, "").replace(/^"|"$/g, "").trim() ?? "";
    const classification = header.find((line) => /^Classification,/i.test(line))?.replace(/^Classification,\s*/i, "").replace(/^"|"$/g, "").trim() ?? "";
    const recordedAt = Date.parse(recorded);
    copied.push({
      name: path.basename(output),
      date: Number.isFinite(recordedAt) ? new Date(recordedAt).toISOString().slice(0, 10) : name.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? null,
      ...(classification ? { classification } : {}),
      bytes: bytes.length,
      sha256: digest,
      source: "Apple Watch ECG",
    });
  }
  return copied;
}

/** Strict bound read shared by service readers and R07 temporary restore qualification. */
async function readHealthBinding(binding: HealthGenerationBinding, budget?: AppleHealthImportBudget, verifyPayloadDigests = true, admission?: HealthAdmissionPermit): Promise<{data: HealthStatus; references: string[]; digests?: Record<string, string>}> {
  const {root, id, files: inventory} = binding;
  const names = ['series/meta.json', 'series/daily.json', 'series/workouts.json'];
  const presence = await Promise.all(names.map(name => fs.lstat(path.join(root, name)).then(() => true, error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  })));
  if (!presence.some(Boolean) && !id) return {data: {import: null, daily: [], workouts: [], ecgFiles: []}, references: []};
  if (!presence.every(Boolean)) throw new Error('Apple Health canonical series is incomplete.');
  const digests: Record<string, string> = {};
  const read = async (relative: string): Promise<unknown> => {
    const file = await healthFile(root, relative);
    if (!admission) return JSON.parse(await fs.readFile(file, 'utf8'));
    admission.check();
    const cap = relative.endsWith('/daily.json') ? admission.policy.dailyBytes
      : relative.endsWith('/workouts.json') ? admission.policy.workoutsBytes : admission.policy.metaBytes;
    const raw = await readBoundedFile(file, cap, undefined, () => admission.check());
    admission.account('materialization', raw.bytes.length);
    const expected = inventory?.find(entry => entry.path === relative);
    if (expected && (expected.bytes !== raw.bytes.length || expected.sha256 !== raw.sha256)) throw new HealthAdmissionRefusal('source_changed');
    digests[relative] = raw.sha256;
    return JSON.parse(raw.bytes.toString('utf8'));
  };
  const info = parseAppleHealthImport(await read(names[0]));
  const daily = parseAppleHealthDaily(await read(names[1]));
  const workouts = parseAppleHealthWorkouts(await read(names[2]));
  if (id && info.id !== id) throw new Error('Apple Health import and generation identities disagree.');
  const archiveMeta = `imports/${info.id}/meta.json`;
  const archive = `imports/${info.id}/${info.fileName}`;
  // meta.json cannot also be the raw archive, even for an older stored record.
  if (archiveMeta === archive) throw new Error('Apple Health raw archive aliases metadata.');
  if (!isDeepStrictEqual(parseAppleHealthImport(await read(archiveMeta)), info)) throw new Error('Apple Health archive metadata does not match the canonical import generation.');
  if (verifyPayloadDigests && (await hashFile(await healthFile(root, archive), budget, () => admission?.check())).sha256 !== info.sha256) throw new Error('Apple Health archive digest does not match its canonical metadata.');
  await healthFile(root, archive);
  const references = [...names, archiveMeta, archive];
  for (const ecg of info.ecgFiles) {
    const relative = `files/ecg/${ecg.name}`;
    const file = await healthFile(root, relative);
    const actual = verifyPayloadDigests ? await hashFile(file, budget, () => admission?.check()) : { bytes: (await fs.stat(file)).size, sha256: ecg.sha256 };
    if (actual.bytes !== ecg.bytes || actual.sha256 !== ecg.sha256) throw new Error('Apple Health ECG reference failed integrity validation.');
    references.push(relative);
  }
  if (inventory && !isDeepStrictEqual(inventory.map(file => file.path).sort(), [...references].sort())) throw new Error('Apple Health generation inventory does not match its required references.');
  return {data: {import: info, daily, workouts, ecgFiles: info.ecgFiles}, references, digests};
}

export async function validateAppleHealthAtRoot(dataRoot: string): Promise<{present: boolean; records: number; ecgFiles: number}> {
  const {data} = await readHealthBinding(await bindHealthGeneration(path.join(dataRoot, 'biovault')));
  return {present: data.import !== null, records: data.daily.length + data.workouts.length, ecgFiles: data.ecgFiles.length};
}

/** Lifecycle checks structure and reference sizes, never scans raw archives/ECG payloads. */
export async function validateAppleHealthLifecycle(dataRoot: string) {
  const binding = await bindHealthGeneration(path.join(dataRoot, 'biovault'), false);
  await readHealthBinding(binding, undefined, false);
}

export type HealthPublicationStage = 'directory' | 'archive' | 'daily' | 'workouts' | 'metadata' | 'ecg' | 'validated' | 'pointer-synced' | 'published' | 'cleanup';
/** Direct factory-only deterministic test barriers; no production configuration override. */
export type HealthGenerationHooks = AppleHealthResourceOptions & {
  stage?: (stage: HealthPublicationStage) => Promise<void>;
  bound?: (id: string | undefined) => Promise<void>;
};

export function createAppleHealthService(resolveRoot: () => Promise<string>, hooks: HealthGenerationHooks = {}) {
  let queue: Promise<unknown> = Promise.resolve();
  // A pointer durability failure must remain visible to lifecycle flush until a later successful publication.
  let publicationFailure: Error | undefined;
  async function bind() {
    const binding = await bindHealthGeneration(path.join(await resolveRoot(), 'biovault'));
    await hooks.bound?.(binding.id);
    return binding;
  }
  function serial<T>(action: () => Promise<T>) {
    const result = queue.then(action);
    queue = result.catch(() => undefined);
    return result;
  }
  return {
    async status(): Promise<HealthStatus> { return (await readHealthBinding(await bind())).data; },
    async preflightAnswer(permit: HealthAdmissionPermit) {
      permit.check();
      const root = path.join(await resolveRoot(), 'biovault');
      const rootEntry = await fs.lstat(root);
      if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) throw new HealthSourceError();
      const canonical = ['series/meta.json', 'series/daily.json', 'series/workouts.json'];
      const limits = [permit.policy.metaBytes, permit.policy.dailyBytes, permit.policy.workoutsBytes];
      let binding: HealthGenerationBinding;
      const expected = new Map<string, ReturnType<typeof fileIdentity>>();
      const expectedReferences = new Map<string, ReturnType<typeof fileIdentity>>();
      const sourceFiles: Record<string, number> = {};
      try {
        binding = await bindHealthGeneration(root, true, {
          maxManifestBytes: permit.policy.manifestBytes,
          check: () => permit.check(),
          beforePayloadDigest: async (files, generationRoot, manifestBytes) => {
            permit.account('source', manifestBytes);
            sourceFiles['manifest.json'] = manifestBytes;
            for (const entry of files) {
              permit.check();
              expectedReferences.set(entry.path, fileIdentity(await fs.lstat(await healthFile(generationRoot, entry.path))));
            }
            for (let i = 0; i < canonical.length; i++) {
              const entry = files.find(item => item.path === canonical[i]);
              if (!entry) throw new HealthSourceError();
              if (entry.bytes > limits[i]) throw new HealthAdmissionRefusal('source');
              const identity = expectedReferences.get(canonical[i])!;
              if (identity.size !== entry.bytes) throw new HealthAdmissionRefusal('source_changed');
              expected.set(canonical[i], identity);
              sourceFiles[canonical[i]] = identity.size;
              permit.account('source', entry.bytes);
            }
          },
        });
        if (!binding.id) {
          for (let i = 0; i < canonical.length; i++) {
            const file = path.join(binding.root, canonical[i]);
            try {
              const identity = fileIdentity(await fs.lstat(file));
              if (identity.size > limits[i]) throw new HealthAdmissionRefusal('source');
              expected.set(canonical[i], identity);
              sourceFiles[canonical[i]] = identity.size;
              permit.account('source', identity.size);
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
        }
      } catch (error) {
        if (error instanceof HealthAdmissionRefusal || error instanceof HealthAdmissionCancelled) throw error;
        throw new HealthSourceError();
      }
      const sourceBytes = [...expected.values()].reduce((total, value) => total + value.size, 0);
      let observed: Record<string, string> | undefined;
      return {
        sourceBytes,
        sourceFiles,
        async materialize() {
          permit.check();
          try {
            for (const [relative, identity] of expected) {
              const current = fileIdentity(await fs.lstat(await healthFile(binding.root, relative)));
              if (!sameFile(identity, current)) throw new HealthAdmissionRefusal('source_changed');
            }
            const result = await readHealthBinding(binding, undefined, true, permit);
            observed = result.digests ?? {};
            return {data: result.data, identity: {generationId: binding.id ?? null, manifestSha256: binding.manifestSha256 ?? null, files: observed}, sourceBytes};
          } catch (error) {
            if (error instanceof HealthAdmissionRefusal || error instanceof HealthAdmissionCancelled) throw error;
            if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof HealthSourceError) throw new HealthAdmissionRefusal('source_changed');
            throw new HealthSourceError();
          }
        },
        async confirm() {
          permit.check();
          try {
            if (binding.id) {
              const pointer = JSON.parse((await readBoundedFile(await healthFile(root, HEALTH_POINTER), 1024, undefined, () => permit.check())).bytes.toString('utf8')) as {id?:string;manifestSha256?:string};
              if (pointer.id !== binding.id || pointer.manifestSha256 !== binding.manifestSha256) throw new HealthAdmissionRefusal('source_changed');
              const manifest = await readBoundedFile(await healthFile(binding.root, 'manifest.json'), permit.policy.manifestBytes, undefined, () => permit.check());
              if (manifest.sha256 !== binding.manifestSha256) throw new HealthAdmissionRefusal('source_changed');
            } else {
              try { await fs.lstat(path.join(root, HEALTH_POINTER)); throw new HealthAdmissionRefusal('source_changed'); }
              catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
            }
            for (const [relative, identity] of expected) {
              const file = await healthFile(binding.root, relative);
              if (!sameFile(identity, fileIdentity(await fs.lstat(file)))) throw new HealthAdmissionRefusal('source_changed');
              if (observed && (await readBoundedFile(file, limits[canonical.indexOf(relative)], identity, () => permit.check())).sha256 !== observed[relative]) throw new HealthAdmissionRefusal('source_changed');
            }
            for (const [relative, identity] of expectedReferences) {
              permit.check();
              if (!sameFile(identity, fileIdentity(await fs.lstat(await healthFile(binding.root, relative))))) throw new HealthAdmissionRefusal('source_changed');
            }
          } catch (error) {
            if (error instanceof HealthAdmissionRefusal || error instanceof HealthAdmissionCancelled) throw error;
            if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof HealthSourceError) throw new HealthAdmissionRefusal('source_changed');
            throw new HealthSourceError();
          }
        },
      };
    },
    importFile(file: string, fileName: string, checkAdmission?: () => void) {
      return serial(async () => {
        const limits = resolveAppleHealthLimits(hooks.limits);
        let published = false;
        const budget = new AppleHealthImportBudget(limits, Date.now(), () => { if (!published) checkAdmission?.(); });
        budget.check();
        const dataRoot = await resolveRoot();
        const root = path.join(dataRoot, 'biovault');
        const generations = path.join(root, HEALTH_GENERATIONS);
        await fs.mkdir(generations, {recursive: true, mode: 0o700});
        // Validate existing authority before replacing it. Never silently repair corruption by importing.
        await readHealthBinding(await bindHealthGeneration(root));
        const archiveId = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID()}`;
        const stagingParent = path.join(root, '.health-staging');
        await fs.mkdir(stagingParent, {recursive: true, mode: 0o700});
        for (const dir of [root, generations, stagingParent]) {
          const stat = await fs.lstat(dir);
          if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Apple Health generation directories must not be symbolic links.');
        }
        const generation = path.join(stagingParent, archiveId);
        const completed = path.join(generations, archiveId);
        const series = path.join(generation, 'series');
        const archiveDir = path.join(generation, 'imports', archiveId);
        const ecg = path.join(generation, 'files', 'ecg');
        const temporary = path.join(root, `.health-current-${randomUUID()}.tmp`);
        let publicationAttempted = false;
        try {
          budget.check();
          await fs.mkdir(generation, {mode: 0o700});
          await hooks.stage?.('directory');
          await Promise.all([series, archiveDir, ecg].map(dir => fs.mkdir(dir, {recursive: true, mode: 0o700})));
          let safeName = path.basename(fileName || 'export.xml').replace(/[^A-Za-z0-9._-]/g, '_');
          if (!safeName || ['.', '..', 'meta.json'].includes(safeName)) safeName = 'export.xml';
          const archived = path.join(archiveDir, safeName);
          await fs.copyFile(file, archived, fs.constants.COPYFILE_EXCL);
          budget.check();
          await fs.chmod(archived, 0o600);
          const digest = await hashFile(archived, budget);
          await hooks.stage?.('archive');
          const header = Buffer.alloc(4);
          const handle = await fs.open(archived, 'r');
          try { await handle.read(header, 0, header.length, 0); } finally { await handle.close(); }
          const isZip = /\.zip$/i.test(safeName) || header.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
          // Derive everything, including returned R15 observations, from the archived byte.
          const parsed = isZip ? await parseZip(archived, budget, hooks)
            : {result: await parseAppleHealthStream(createReadStream(archived), { budget }), entries: [] as string[]};
          const write = (target: string, value: unknown) => writeHealthFile(target, JSON.stringify(value, null, 2) + '\n', () => budget.check());
          await write(path.join(series, 'daily.json'), parsed.result.daily);
          await hooks.stage?.('daily');
          await write(path.join(series, 'workouts.json'), parsed.result.workouts);
          await hooks.stage?.('workouts');
          const ecgFiles = isZip ? await copyZipEcgs(archived, parsed.entries, ecg, budget, hooks) : [];
          await hooks.stage?.('ecg');
          const info: HealthImport = {
            id: archiveId, fileName: safeName, importedAt: new Date().toISOString(), sha256: digest.sha256,
            recordCount: parsed.result.recordCount, skipped: parsed.result.skipped,
            dateStart: parsed.result.dateStart, dateEnd: parsed.result.dateEnd,
            counts: {...parsed.result.counts}, sources: parsed.result.sources, ecgFiles,
          };
          await write(path.join(series, 'meta.json'), info);
          await write(path.join(archiveDir, 'meta.json'), info);
          await hooks.stage?.('metadata');
          const validated = await readHealthBinding({root: generation, id: archiveId}, budget);
          const pointer = await prepareHealthManifest(generation, archiveId, validated.references, () => budget.check());
          budget.check();
          // All new ancestor directory entries precede the pointer's durable publication.
          await hooks.stage?.('validated');
          // Promotion into completed storage is still invisible: only the pointer selects it.
          await fs.rename(generation, completed);
          budget.check();
          await syncHealthPath(stagingParent, () => budget.check());
          await syncHealthPath(generations, () => budget.check());
          await syncHealthPath(root, () => budget.check());
          await syncHealthPath(dataRoot, () => budget.check());
          await writeHealthFile(temporary, JSON.stringify(pointer) + '\n', () => budget.check());
          await hooks.stage?.('pointer-synced');
          budget.check();
          publicationAttempted = true;
          // No await between admission decision and publication. Revocation cannot
          // interleave in this JS process; durability after publication must settle.
          if (checkAdmission) renameSync(temporary, path.join(root, HEALTH_POINTER));
          else await fs.rename(temporary, path.join(root, HEALTH_POINTER));
          published = true;
          await hooks.stage?.('published');
          await syncHealthPath(root, () => budget.check());
          publicationFailure = undefined;
          // No generation GC: previous generations and legacy archives remain recoverable.
          // Cleanup is best effort only after confirmed pointer durability, and remains awaited/owned.
          let cleanupPending = false;
          try { await fs.rm(temporary, {force: true}); await hooks.stage?.('cleanup'); }
          catch { cleanupPending = true; }
          return {data: validated.data, weightObservations: parsed.result.weightObservations,
            latestHeightCm: parsed.result.latestHeightCm, latestWeightKg: parsed.result.latestWeightKg,
            archiveRoot: root, ...(cleanupPending ? {cleanupPending: true} : {})};
        } catch (error) {
          if (published || publicationAttempted) {
            publicationFailure = error instanceof Error ? error : new Error('Apple Health pointer durability is unconfirmed.');
          } else {
            // Never remove a possibly published generation. Failed unpublished artifacts are not authority.
            await fs.rm(generation, {recursive: true, force: true}).catch(() => undefined);
            await fs.rm(completed, {recursive: true, force: true}).catch(() => undefined);
          }
          await fs.rm(temporary, {force: true}).catch(() => undefined);
          throw error;
        }
      });
    },
    async ecgFile(name: string) {
      if (path.basename(name) !== name || !/^[A-Za-z0-9._-]+\.csv$/i.test(name)) throw new Error('Invalid ECG file name.');
      const binding = await bind();
      const {data} = await readHealthBinding(binding);
      const meta = data.ecgFiles.find(file => file.name === name);
      if (!meta) throw new Error('ECG file not found.');
      const bytes = await fs.readFile(await healthFile(binding.root, `files/ecg/${name}`));
      if (bytes.length !== meta.bytes || createHash('sha256').update(bytes).digest('hex') !== meta.sha256) throw new Error('ECG file integrity check failed.');
      return {meta, bytes};
    },
    async flush() { await queue; if (publicationFailure) throw publicationFailure; },
  };
}

export const appleHealth = createAppleHealthService(async () => (await readConfig()).dataRoot);
