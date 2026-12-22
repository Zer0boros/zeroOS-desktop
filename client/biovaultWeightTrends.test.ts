import assert from "node:assert/strict";
import test from "node:test";

import { authoritativeWeight, type DurableManualMeasurement } from "../src/lib/zeroos/bioVaultApi.ts";
import { mergeMeasurements, type Measurement } from "../src/lib/zeroos/biovault.ts";
import { dailyMeasurementSeries, weightHorizonPoints } from "../src/components/zeroos/biovault/shared.tsx";

function weight(id: string, date: string, kg: number, source: Measurement["source"] = "manual"): Measurement {
  return {
    id,
    type: "weight",
    values: { kg },
    unit: "kg",
    date,
    source,
    origin: source === "apple_health" ? "apple_health" : "entered",
    createdAt: Date.parse(`${date}T12:00:00Z`),
  };
}

function trend(measurements: Measurement[]) {
  return weightHorizonPoints(dailyMeasurementSeries(measurements, (measurement) => measurement.values.kg));
}

test("manual weight appears as the latest Health Trends observation", () => {
  const points = trend([
    weight("manual-2026-09-07", "2026-09-07", 82.3),
    weight("manual-2026-09-12", "2026-09-12", 82.2),
  ]);
  assert.deepEqual(points.map((point) => [point.date, point.v]), [
    ["2026-09-07", 82.3],
    ["2026-09-12", 82.2],
  ]);
  assert.deepEqual(points.at(-1) && [points.at(-1)?.date, points.at(-1)?.v], ["2026-09-12", 82.2]);
});

test("multiple newer manual weights remain in chronological Trends order", () => {
  const points = trend([
    weight("manual-2026-09-12", "2026-09-12", 82.2),
    weight("manual-2026-09-07", "2026-09-07", 82.3),
    weight("manual-2026-09-11", "2026-09-11", 82.4),
  ]);
  assert.deepEqual(points.map((point) => [point.date, point.v]), [
    ["2026-09-07", 82.3],
    ["2026-09-11", 82.4],
    ["2026-09-12", 82.2],
  ]);
});

test("newer manual weight remains latest beside an older Apple Health point", () => {
  const measurements = mergeMeasurements(
    [weight("ah-weight-2026-09-07", "2026-09-07", 82.3, "apple_health")],
    [weight("manual-2026-09-12", "2026-09-12", 82.2)],
  );
  assert.deepEqual(measurements.map((measurement) => measurement.source).sort(), ["apple_health", "manual"]);
  assert.deepEqual(trend(measurements).at(-1), { date: "2026-09-12", t: "2026-09-12", v: 82.2 });
});

test("older historical weight enters Trends without rolling current Body backward", () => {
  const durableMeasurements: DurableManualMeasurement[] = [
    { id: "manual-2026-09-12", type: "weight", values: { kg: 82.2 }, unit: "kg", date: "2026-09-12", source: "manual", origin: "entered", createdAt: Date.parse("2026-09-12T12:00:00Z") },
    { id: "manual-2026-09-05", type: "weight", values: { kg: 83 }, unit: "kg", date: "2026-09-05", source: "manual", origin: "entered", createdAt: Date.parse("2026-09-05T12:00:00Z") },
  ];
  const measurements: Measurement[] = durableMeasurements;
  const current = authoritativeWeight({
    body: { heightCm: 183, weightKg: 82.2 },
    updatedAt: "2026-09-12T05:01:03.792Z",
    bmi: 82.2 / (1.83 ** 2),
    documents: [],
    measurements: durableMeasurements,
  });
  assert.deepEqual(trend(measurements).map((point) => [point.date, point.v]), [
    ["2026-09-05", 83],
    ["2026-09-12", 82.2],
  ]);
  assert.deepEqual(current, { kg: 82.2, date: null, source: "body_profile", precision: "unknown" });
});

test("equal weights on different dates remain distinct Trends observations", () => {
  const points = trend([
    weight("manual-2026-09-07", "2026-09-07", 82.2),
    weight("manual-2026-09-12", "2026-09-12", 82.2),
  ]);
  assert.deepEqual(points.map((point) => [point.date, point.v]), [
    ["2026-09-07", 82.2],
    ["2026-09-12", 82.2],
  ]);
});
