import assert from "node:assert/strict";
import test from "node:test";

import { classifyRamPressure, evaluateRamAdmission } from "./ramPolice.js";
import { defaultRamLimits } from "../shared/contracts/runtimePreferences.js";

const macBook = defaultRamLimits(24);

test("stable leftover swap does not block optional loads with ample headroom", () => {
  const level = classifyRamPressure(21.4, 24, 6.25, false);
  const decision = evaluateRamAdmission(21.4, 6.25, false, level, macBook);

  assert.equal(level, "normal");
  assert.equal(decision.admissionState, "allow");
  assert.equal(decision.heavyWorkAllowed, true);
  assert.equal(decision.trigger, "none");
});

test("the 24 GB MacBook admits work at 72% headroom with flat 3.43–3.45 GB of swap", () => {
  const headroomGb = 24 * 0.72;
  for (const swapUsedGb of [3.43, 3.44, 3.45]) {
    const level = classifyRamPressure(headroomGb, 24, swapUsedGb, false);
    const decision = evaluateRamAdmission(headroomGb, swapUsedGb, false, level, macBook);
    assert.equal(level, "normal");
    assert.equal(decision.admissionState, "allow");
    assert.equal(decision.heavyWorkAllowed, true);
    assert.equal(decision.trigger, "none");
  }
});

test("headroom, swap and swap-trend triggers remain explicit", () => {
  function observe(headroomGb: number, swapUsedGb: number, swapRisingFast: boolean) {
    const level = classifyRamPressure(headroomGb, 24, swapUsedGb, swapRisingFast);
    return {level, ...evaluateRamAdmission(headroomGb, swapUsedGb, swapRisingFast, level, macBook)};
  }
  const emergency = observe(3.25, 0.2, false);
  const lowHeadroom = observe(5.5, 0.2, false);
  const nearThresholdWithLowHeadroom = observe(7.5, 5.99, false);
  const highSwapWithLowHeadroom = observe(7.5, 6, false);
  const highAndRisingSwap = observe(17.28, 6, true);
  const risingSwap = observe(17.28, 5.99, true);

  assert.equal(emergency.level, "critical");
  assert.equal(emergency.heavyWorkAllowed, false);
  assert.equal(lowHeadroom.level, "high");
  assert.equal(lowHeadroom.trigger, "headroom");
  assert.equal(lowHeadroom.admissionState, "wait");
  assert.equal(nearThresholdWithLowHeadroom.level, "elevated");
  assert.equal(nearThresholdWithLowHeadroom.trigger, "headroom");
  assert.equal(nearThresholdWithLowHeadroom.admissionState, "caution");
  assert.equal(nearThresholdWithLowHeadroom.heavyWorkAllowed, false);
  assert.equal(highSwapWithLowHeadroom.level, "critical");
  assert.equal(highSwapWithLowHeadroom.trigger, "swap");
  assert.equal(highSwapWithLowHeadroom.heavyWorkAllowed, false);
  assert.equal(highAndRisingSwap.level, "critical");
  assert.equal(highAndRisingSwap.trigger, "swap");
  assert.equal(highAndRisingSwap.heavyWorkAllowed, false);
  assert.equal(risingSwap.level, "high");
  assert.equal(risingSwap.trigger, "swap-trend");
  assert.equal(risingSwap.heavyWorkAllowed, false);
});

test("missing swap telemetry still blocks optional loads", () => {
  const level = classifyRamPressure(17.28, 24, null, false);
  const decision = evaluateRamAdmission(17.28, null, false, level, macBook);
  assert.equal(decision.trigger, "telemetry");
  assert.equal(decision.admissionState, "wait");
  assert.equal(decision.heavyWorkAllowed, false);
});

test("custom limits apply to the next observation and zero disables individual checks", () => {
  const changed = {emergencyReserveGb:7, highHeadroomGb:9, optionalLoadHeadroomGb:12,
    sustainedSwapThresholdGb:4, swapRiseThresholdGb:0};
  const level = classifyRamPressure(10, 24, 3.5, true, changed);
  assert.equal(level, "elevated");
  assert.equal(evaluateRamAdmission(10, 3.5, true, level, changed).trigger, "headroom");
  const noSwapLimits = {...changed, sustainedSwapThresholdGb:0};
  assert.equal(evaluateRamAdmission(14, null, false, "normal", noSwapLimits).heavyWorkAllowed, true);
  // 69191: there is no policy-off bypass. Even with every limit set to 0, a critical sample still waits.
  assert.equal(evaluateRamAdmission(0, null, true, "critical", changed).heavyWorkAllowed, false);
  const zeros = {emergencyReserveGb:0, highHeadroomGb:0, optionalLoadHeadroomGb:0, sustainedSwapThresholdGb:0, swapRiseThresholdGb:0};
  assert.equal(evaluateRamAdmission(0, null, true, "critical", zeros).heavyWorkAllowed, false);
  assert.equal(evaluateRamAdmission(0, null, true, "high", zeros).heavyWorkAllowed, false);
  assert.equal(evaluateRamAdmission(0, null, true, "normal", zeros).heavyWorkAllowed, true, "each zero turns off only its own check");
  assert.equal(evaluateRamAdmission.length, 5, "no enabled parameter");
});

test("the same 21 GiB sample is normal on a 24 GiB Mac and elevated on a 256 GiB Mac", () => {
  assert.equal(classifyRamPressure(21, 24, 3.4, false), "normal");
  assert.equal(classifyRamPressure(21, 256, 3.4, false), "elevated");
  assert.equal(classifyRamPressure(9.5, 256, 3.4, false), "critical");
});
