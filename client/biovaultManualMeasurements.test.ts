import assert from "node:assert/strict";
import test from "node:test";

import {
  MANUAL_MEASUREMENT_OPTIONS,
  authoritativeStoredMeasurements,
  submitAvailableManualMeasurement,
  type Measurement,
  useBioVault,
} from "../src/lib/zeroos/biovault.ts";

function measurement(id: string, type: Measurement["type"]): Measurement {
  return {
    id,
    type,
    values: type === "bp" ? { sys: 120, dia: 80 } : type === "weight" ? { kg: 82 } : { bpm: 60 },
    unit: type === "bp" ? "mmHg" : type === "weight" ? "kg" : "bpm",
    date: "2026-09-14",
    source: "manual",
    origin: "entered",
    createdAt: 1,
  };
}

test("Weight remains the only available manual measurement and uses the durable success path", async () => {
  assert.deepEqual(
    MANUAL_MEASUREMENT_OPTIONS.map(({ id, available }) => [id, available]),
    [
      ["weight", true],
      ["bp", false],
      ["hr", false],
      ["temp", false],
      ["glucose", false],
      ["spo2", false],
    ],
  );

  let durableWeightWrites = 0;
  let durableStyleSuccesses = 0;
  const saved = await submitAvailableManualMeasurement(
    "weight",
    async () => { durableWeightWrites += 1; },
    () => { durableStyleSuccesses += 1; },
  );

  assert.equal(saved, true);
  assert.equal(durableWeightWrites, 1);
  assert.equal(durableStyleSuccesses, 1);
});

test("Blood pressure cannot persist or produce the durable-style success state", async () => {
  let persistenceCalls = 0;
  let durableStyleSuccesses = 0;
  const saved = await submitAvailableManualMeasurement(
    "bp",
    async () => { persistenceCalls += 1; },
    () => { durableStyleSuccesses += 1; },
  );

  assert.equal(saved, false);
  assert.equal(persistenceCalls, 0);
  assert.equal(durableStyleSuccesses, 0);

  const before = useBioVault.getState().measurements;
  const error = useBioVault.getState().addMeasurement({
    type: "bp",
    values: { sys: 120, dia: 80 },
    unit: "mmHg",
    date: "2026-09-14",
    source: "manual",
    origin: "entered",
  });
  assert.equal(error, "Blood pressure entry is not available yet.");
  assert.equal(useBioVault.getState().measurements, before);
});

test("legacy browser-local BP stays stored but is excluded from authoritative views", () => {
  const legacyBp = measurement("legacy-bp", "bp");
  const legacyWeight = measurement("legacy-weight", "weight");
  const legacyHeartRate = measurement("legacy-heart", "hr");
  const stored = [legacyBp, legacyWeight, legacyHeartRate];

  const authoritative = authoritativeStoredMeasurements(stored);

  assert.deepEqual(authoritative.map((item) => item.id), ["legacy-weight", "legacy-heart"]);
  assert.deepEqual(stored.map((item) => item.id), ["legacy-bp", "legacy-weight", "legacy-heart"]);
  assert.equal(stored[0], legacyBp);
});
