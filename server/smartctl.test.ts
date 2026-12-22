import assert from "node:assert/strict";
import test from "node:test";

import { findSmartctl, parseSmartctlJson, readSmartctl, SMARTCTL_PATHS } from "./smartctl.js";

test("smartctl parser keeps current, sensors and drive range when exposed", () => {
  const reading = parseSmartctlJson(JSON.stringify({
    temperature: { current: 42, lowest: 31, highest: 57 },
    nvme_smart_health_information_log: {
      critical_warning: 0,
      available_spare: 99,
      percentage_used: 12,
      media_errors: 3,
      unsafe_shutdowns: 4,
      power_on_hours: 1234,
    },
    temperature_sensors: [{ name: "Composite", temperature: 42 }, { name: "Controller", temperature: 45 }],
  }), "/usr/sbin/smartctl");
  assert.equal(reading.status, "available");
  assert.equal(reading.temperatureC, 42);
  assert.deepEqual(reading.sensors, [{ name: "Composite", temperatureC: 42 }, { name: "Controller", temperatureC: 45 }]);
  assert.equal(reading.driveReportedMinTemperatureC, 31);
  assert.equal(reading.driveReportedMaxTemperatureC, 57);
  assert.equal(reading.criticalWarning, 0);
  assert.equal(reading.availableSparePct, 99);
  assert.equal(reading.percentageUsed, 12);
  assert.equal(reading.mediaDataIntegrityErrors, 3);
  assert.equal(reading.unsafeShutdowns, 4);
  assert.equal(reading.powerOnHours, 1234);
});

test("smartctl parser distinguishes malformed and not-exposed output", () => {
  assert.equal(parseSmartctlJson("not json").status, "unavailable");
  assert.equal(parseSmartctlJson(JSON.stringify({ model_name: "ACASIS" })).status, "not-exposed");
});

test("smartctl lookup is fixed-path and read-only", async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const reading = await readSmartctl("/dev/disk4", {
    platform: "darwin",
    access: async (file) => { if (file !== SMARTCTL_PATHS[1]) throw new Error("missing"); },
    run: async (command, args) => {
      calls.push({ command, args });
      return { stdout: JSON.stringify({ temperature: { current: 40 } }) };
    },
  });
  assert.equal(reading.status, "available");
  assert.deepEqual(calls, [{ command: SMARTCTL_PATHS[1], args: ["-j", "-a", "/dev/disk4"] }]);
  assert.equal(calls.some((call) => call.args.some((arg) => /self-test|write|format|erase|-t/.test(arg))), false);
});

test("missing smartctl provider is explicit", async () => {
  assert.equal(await findSmartctl({ platform: "darwin", access: async () => { throw new Error("missing"); } }), null);
  const reading = await readSmartctl("/dev/disk4", { platform: "darwin", access: async () => { throw new Error("missing"); } });
  assert.equal(reading.status, "provider-unavailable");
});
