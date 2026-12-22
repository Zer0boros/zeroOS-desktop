import assert from 'node:assert/strict';
import test from 'node:test';
import {parsePerformanceSample, buildPerformanceTelemetry} from './performanceTelemetry.js';
const NOW = 1_800_000_000_000;
const raw = {cpu_active_ratio: .25, cpu_scaled_ratio: .1, cpu_usage_pct: .1, gpu_active_ratio: .5,
  temp: {cpu_temp_avg: 38, gpu_temp_avg: 37}, memory: {ram_total: 24 * 1024 ** 3, ram_usage: 12 * 1024 ** 3}, sys_power: 6.25};
test('performance uses measured active ratios, RAM bytes, Celsius and reported watts', () => {
  const s = parsePerformanceSample(raw, NOW);
  assert.deepEqual(s, {at: NOW, values: {cpuActivityPct: 25, gpuActivityPct: 50, cpuTemperatureC: 38, gpuTemperatureC: 37,
    ramTotalGiB: 24, ramUsedGiB: 12, ramUsedPct: 50, systemPowerWatts: 6.25}});
  assert.deepEqual(parsePerformanceSample({cpu_usage_pct: 98, gpu_scaled_ratio: .8}, NOW).values, {});
});
test('invalid and missing values are absent; legitimate zero stays zero', () => {
  for (const value of [NaN, Infinity, -1, 1.1, '0.5', null]) assert.equal(parsePerformanceSample({cpu_active_ratio: value}, NOW).values.cpuActivityPct, undefined);
  for (const memory of [{ram_total: 0, ram_usage: 0}, {ram_total: 24, ram_usage: 25}, {ram_total: 24, ram_usage: -1}]) assert.equal(parsePerformanceSample({memory}, NOW).values.ramUsedPct, undefined);
  assert.equal(parsePerformanceSample({temp: {cpu_temp_avg: Infinity}, sys_power: -1}, NOW).values.systemPowerWatts, undefined);
  assert.equal(parsePerformanceSample({cpu_active_ratio: 0, sys_power: 0}, NOW).values.cpuActivityPct, 0);
  for (const value of [null, [], 'secret', 42]) assert.deepEqual(parsePerformanceSample(value, NOW).values, {});
});
test('recent measurements have their own min, peak, count and observed time', () => {
  const first = parsePerformanceSample({...raw, cpu_active_ratio: .1}, NOW - 5000);
  const last = parsePerformanceSample({...raw, cpu_active_ratio: .4, gpu_active_ratio: undefined}, NOW);
  const view = buildPerformanceTelemetry([last, first], NOW + 1000)!;
  assert.deepEqual(view.metrics.cpuActivityPct, {value: 40, unit: '%', observedAt: NOW, stale: false, minimum: 10, peak: 40, from: NOW - 5000, samples: 2});
  assert.equal(view.metrics.gpuActivityPct?.observedAt, NOW - 5000);
  assert.equal(view.metrics.gpuActivityPct?.samples, 1);
  assert.equal(buildPerformanceTelemetry([first, last], NOW + 15001)?.metrics.cpuActivityPct?.stale, true);
});
test('clock rollback, ten-minute window, duplicate timestamps and last-120 cap are explicit', () => {
  const one = parsePerformanceSample(raw, NOW);
  assert.equal(buildPerformanceTelemetry([one], NOW - 1), undefined);
  assert.equal(buildPerformanceTelemetry([one], NOW + 600001), undefined);
  assert.equal(buildPerformanceTelemetry([one, one], NOW)?.metrics.cpuActivityPct?.samples, 1);
  const series = Array.from({length: 150}, (_, i) => parsePerformanceSample(raw, NOW - i * 1000));
  assert.equal(buildPerformanceTelemetry(series, NOW)?.metrics.cpuActivityPct?.samples, 120);
});
test('projection revalidates internal samples and never copies unknown or private fields', () => {
  const hostile = {at: NOW, values: {cpuActivityPct: 200, ramUsedPct: NaN, systemPowerWatts: 6, secret: '/Users/person/private'}, secret: 'PROMPT'};
  const view = buildPerformanceTelemetry([hostile] as never, NOW)!;
  assert.deepEqual(Object.keys(view.metrics), ['systemPowerWatts']);
  assert.doesNotMatch(JSON.stringify(view), /Users|private|PROMPT|secret/);
  assert.equal(buildPerformanceTelemetry([], NOW), undefined);
});
