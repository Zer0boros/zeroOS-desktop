export type ParsedPoint = {
  type: string;
  value: number;
  unit: string;
  date: string;
  time?: string;
  sourceName: string;
};

export type ParsedWorkout = {
  activity: string;
  date: string;
  time?: string;
  durationMin: number;
};

export type ParsedSleep = {
  date: string;
  minutes: number;
  kind: string;
};

export type AppleParseResult = {
  points: ParsedPoint[];
  workouts: ParsedWorkout[];
  sleep: ParsedSleep[];
  skipped: number;
};

const QUANTITY_KEEP = new Set([
  "HKQuantityTypeIdentifierBodyMass",
  "HKQuantityTypeIdentifierHeartRate",
  "HKQuantityTypeIdentifierRestingHeartRate",
  "HKQuantityTypeIdentifierWalkingHeartRateAverage",
  "HKQuantityTypeIdentifierBloodPressureSystolic",
  "HKQuantityTypeIdentifierBloodPressureDiastolic",
  "HKQuantityTypeIdentifierStepCount",
  "HKQuantityTypeIdentifierAppleExerciseTime",
  "HKQuantityTypeIdentifierActiveEnergyBurned",
  "HKQuantityTypeIdentifierDistanceWalkingRunning",
]);

function attr(tag: string, name: string) {
  const m = tag.match(new RegExp(`${name}="([^"]*)"`));
  return m?.[1];
}

function isoDate(raw?: string) {
  if (!raw) return null;
  const wall = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (wall) return { date: wall[1], time: wall[2] };
  const d = new Date(raw.replace(" +", "+").replace(" -", "-"));
  if (Number.isNaN(d.getTime())) return null;
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return { date, time: `${hh}:${mm}` };
}

function minutesBetween(start?: string, end?: string) {
  if (!start || !end) return 0;
  const a = new Date(start.replace(" +", "+").replace(" -", "-")).getTime();
  const b = new Date(end.replace(" +", "+").replace(" -", "-")).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0;
  return Math.round((b - a) / 60000);
}

function toKg(value: number, unit: string) {
  const u = unit.toLowerCase();
  if (u === "lb" || u === "lbs") return value * 0.453592;
  return value;
}

export function workoutLabel(activity: string) {
  const raw = activity.replace(/^HKWorkoutActivityType/, "");
  return raw.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
}

export function parseAppleHealthXml(xml: string): AppleParseResult {
  const points: ParsedPoint[] = [];
  const sleep: ParsedSleep[] = [];
  const workouts: ParsedWorkout[] = [];
  let skipped = 0;

  const recRe = /<Record\b([^>]*)\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = recRe.exec(xml))) {
    const tag = m[1];
    const type = attr(tag, "type") ?? "";
    const sourceName = attr(tag, "sourceName") ?? "Apple Health";

    if (type === "HKCategoryTypeIdentifierSleepAnalysis") {
      const startRaw = attr(tag, "startDate");
      const endRaw = attr(tag, "endDate") ?? startRaw;
      const when = isoDate(startRaw);
      const whenEnd = isoDate(endRaw);
      const mins = minutesBetween(startRaw, endRaw);
      const value = attr(tag, "value") ?? "";
      if (!when || mins <= 0) {
        skipped += 1;
        continue;
      }
      if (/Asleep|InBed/i.test(value)) {
        sleep.push({
          date: whenEnd?.date ?? when.date,
          minutes: mins,
          kind: value.replace(/^HKCategoryValueSleepAnalysis/, "") || "Sleep",
        });
      } else {
        skipped += 1;
      }
      continue;
    }

    if (!QUANTITY_KEEP.has(type)) {
      skipped += 1;
      continue;
    }
    const value = Number(attr(tag, "value"));
    if (!Number.isFinite(value)) {
      skipped += 1;
      continue;
    }
    const when = isoDate(attr(tag, "startDate"));
    if (!when) {
      skipped += 1;
      continue;
    }
    const unit = attr(tag, "unit") ?? "";
    points.push({
      type,
      value: type === "HKQuantityTypeIdentifierBodyMass" ? toKg(value, unit) : value,
      unit: type === "HKQuantityTypeIdentifierBodyMass" ? "kg" : unit,
      date: when.date,
      time: when.time,
      sourceName,
    });
    if (points.length > 8000) break;
  }

  const workRe = /<Workout\b([^>]*)\/?>/g;
  while ((m = workRe.exec(xml))) {
    const tag = m[1];
    const when = isoDate(attr(tag, "startDate"));
    const duration = Number(attr(tag, "duration"));
    const unit = (attr(tag, "durationUnit") ?? "min").toLowerCase();
    if (!when || !Number.isFinite(duration)) {
      skipped += 1;
      continue;
    }
    const durationMin = unit.startsWith("sec") ? duration / 60 : unit.startsWith("hour") ? duration * 60 : duration;
    workouts.push({
      activity: workoutLabel(attr(tag, "workoutActivityType") ?? "Workout"),
      date: when.date,
      time: when.time,
      durationMin: Math.round(durationMin),
    });
  }

  return { points, workouts, sleep, skipped };
}

function isoLocal(day: string, time: string) {
  return `${day} ${time}:00 +0200`;
}

function buildSampleAppleXml() {
  const days: string[] = [];
  for (let i = 0; i < 14; i++) {
    const d = new Date(2026, 7, 23 + i);
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, "0");
    const da = String(d.getDate()).padStart(2, "0");
    days.push(`${y}-${mo}-${da}`);
  }
  const rec: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', "<HealthData>"];
  rec.push(`  <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Health" unit="kg" value="81.9" startDate="${isoLocal(days[13], "08:12")}"/>`);

  for (let i = 0; i < days.length; i++) {
    const day = days[i];
    const steps = 5100 + ((i * 137) % 4200) + (i % 3 === 0 ? 1800 : 0);
    rec.push(`  <Record type="HKQuantityTypeIdentifierStepCount" sourceName="iPhone" unit="count" value="${steps}" startDate="${isoLocal(day, "21:50")}"/>`);
    rec.push(`  <Record type="HKQuantityTypeIdentifierRestingHeartRate" sourceName="Apple Watch" unit="count/min" value="${56 + (i % 5)}" startDate="${isoLocal(day, "07:00")}"/>`);
    const morning = i === 12 ? 112 : 94 + (i % 6);
    rec.push(`  <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch" unit="count/min" value="${morning}" startDate="${isoLocal(day, i === 12 ? "06:22" : "06:41")}"/>`);
    rec.push(`  <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch" unit="count/min" value="${72 + (i % 4)}" startDate="${isoLocal(day, "13:10")}"/>`);
    rec.push(`  <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch" unit="count/min" value="${62 + (i % 3)}" startDate="${isoLocal(day, "21:04")}"/>`);
    if (i % 2 === 0) {
      rec.push(`  <Record type="HKQuantityTypeIdentifierAppleExerciseTime" sourceName="Apple Watch" unit="min" value="${22 + (i % 5) * 4}" startDate="${isoLocal(day, "18:00")}"/>`);
    }
    const prev = i === 0 ? "2026-08-22" : days[i - 1];
    const endH = String(6 + (i % 2)).padStart(2, "0");
    const endM = String((372 + (i % 5) * 18) % 60).padStart(2, "0");
    rec.push(
      `  <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Apple Watch" value="HKCategoryValueSleepAnalysisAsleepCore" startDate="${isoLocal(prev, "23:12")}" endDate="${isoLocal(day, `${endH}:${endM}`)}"/>`,
    );
  }

  rec.push(`  <Record type="HKQuantityTypeIdentifierBloodPressureSystolic" sourceName="Health" unit="mmHg" value="121" startDate="${isoLocal(days[13], "08:20")}"/>`);
  rec.push(`  <Record type="HKQuantityTypeIdentifierBloodPressureDiastolic" sourceName="Health" unit="mmHg" value="77" startDate="${isoLocal(days[13], "08:20")}"/>`);
  rec.push(`  <Record type="HKQuantityTypeIdentifierBloodPressureSystolic" sourceName="Health" unit="mmHg" value="124" startDate="${isoLocal(days[6], "08:18")}"/>`);
  rec.push(`  <Record type="HKQuantityTypeIdentifierBloodPressureDiastolic" sourceName="Health" unit="mmHg" value="79" startDate="${isoLocal(days[6], "08:18")}"/>`);

  rec.push(`  <Workout workoutActivityType="HKWorkoutActivityTypeWalking" duration="34" durationUnit="min" startDate="${isoLocal(days[2], "18:05")}"/>`);
  rec.push(`  <Workout workoutActivityType="HKWorkoutActivityTypeWalking" duration="28" durationUnit="min" startDate="${isoLocal(days[5], "07:40")}"/>`);
  rec.push(`  <Workout workoutActivityType="HKWorkoutActivityTypeTraditionalStrengthTraining" duration="41" durationUnit="min" startDate="${isoLocal(days[8], "17:50")}"/>`);
  rec.push(`  <Workout workoutActivityType="HKWorkoutActivityTypeCycling" duration="22" durationUnit="min" startDate="${isoLocal(days[11], "12:15")}"/>`);
  rec.push(`  <Workout workoutActivityType="HKWorkoutActivityTypeWalking" duration="32" durationUnit="min" startDate="${isoLocal(days[13], "18:00")}"/>`);
  rec.push("</HealthData>");
  return rec.join("\n");
}

export const SAMPLE_APPLE_XML = buildSampleAppleXml();
