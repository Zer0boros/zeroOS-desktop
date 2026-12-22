import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as ReactActual from "react";

type Node = { type: unknown; props: Record<string, unknown> };
type Effect = () => void | (() => void);
type Instance = { slots: unknown[]; effects: Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>; pending: Map<number, Effect>; cursor: number };
const instances = { overview: fresh(), diagnostics: fresh() };
function fresh(): Instance { return { slots: [], effects: new Map(), pending: new Map(), cursor: 0 }; }
let instance = instances.overview;
function useState<T>(initial: T | (() => T)): [T, (next: T | ((current: T) => T)) => void] {
  const index = instance.cursor++;
  if (!(index in instance.slots)) instance.slots[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  const owner = instance;
  return [owner.slots[index] as T, (next) => { owner.slots[index] = typeof next === "function" ? (next as (current: T) => T)(owner.slots[index] as T) : next; }];
}
function useRef<T>(initial: T): { current: T } {
  const index = instance.cursor++;
  if (!(index in instance.slots)) instance.slots[index] = { current: initial };
  return instance.slots[index] as { current: T };
}
function useEffect(effect: Effect, deps?: readonly unknown[]) {
  const index = instance.cursor++;
  const previous = instance.effects.get(index);
  if (previous && deps && previous.deps && deps.length === previous.deps.length && deps.every((value, i) => Object.is(value, previous.deps?.[i]))) return;
  instance.pending.set(index, effect);
  instance.effects.set(index, { deps, cleanup: previous?.cleanup });
}
function useCallback<T extends (...args: never[]) => unknown>(callback: T, deps: readonly unknown[]): T {
  const index = instance.cursor++;
  const previous = instance.slots[index] as { callback: T; deps: readonly unknown[] } | undefined;
  if (!previous || deps.length !== previous.deps.length || deps.some((value, i) => !Object.is(value, previous.deps[i]))) instance.slots[index] = { callback, deps };
  return (instance.slots[index] as { callback: T }).callback;
}
const reactNamed = Object.fromEntries(Object.entries(ReactActual).filter(([name]) => name !== "default"));
const reactDefault = (ReactActual as unknown as { default?: unknown }).default ?? ReactActual;
mock.module("react", { exports: { ...reactNamed, default: reactDefault, useState, useRef, useEffect, useCallback } } as never);

const component = (name: string) => (props: Record<string, unknown>) => ReactActual.createElement(name, props, props.children as ReactActual.ReactNode);
mock.module("recharts", { exports: { ...Object.fromEntries(["Area", "AreaChart", "ResponsiveContainer", "Line", "LineChart", "XAxis", "YAxis"].map(name => [name, component(name)])) } } as never);
mock.module("sonner", { exports: { toast: { success: () => undefined, error: () => undefined } } } as never);

let selectedDiag = "Supervisor";
let access = "admin";
let dataRootInfo: unknown = null;
const dataRootPath = "/synthetic";
let lastNav = "";
let dataRootOk = true;
const dataRoot = { path: "/synthetic", status: "available", usage: { usedBytes: 100, freeBytes: 900, totalBytes: 1000, usedPct: 10 } };
let rootApiResult: unknown = { ok: true, data: dataRoot };
const refreshDataRoot = async () => { if (dataRootOk) dataRootInfo = dataRoot; return dataRootOk ? dataRoot : null; };
const useZeroOS = Object.assign((selector: (state: Record<string, unknown>) => unknown) => selector({
  selectedDiag, selectDiag: (value: string) => { selectedDiag = value; }, setNav: (value: string) => { lastNav = value; },
  access, dataRootInfo, dataRootPath,
  refreshDataRoot,
}), { setState: (_next: unknown) => undefined });

const ready = () => ({
  lifecycle: "ready", acceptingAIRequests: true, bootStages: [{ name: "Supervisor", state: "ready", message: "started" }, { name: "AI runtime", state: "optional", message: "not required" }],
  runtime: { state: "ready", runtime: "mlx-lm", model: "synthetic", loaded: true, imageAvailable: true, visionAvailable: true },
  recovery: { state: "idle", reason: "", progress: 0, checks: [], events: [] },
});
let supervisorResult: unknown = ready();
let ramResult: unknown = { usedGb: 8, totalGb: 32, policyPressurePct: 25, history: [], runtime: { lastGenerationTps: null, activeMode: null }, temperature: { cpuC: null, gpuC: null, source: "unavailable" } };
let volumeResult: unknown = { available: true, volumes: [] };
let telemetryResult: unknown = { available: true, devices: [] };
let logsCalls = 0, ramCalls = 0, backupCalls = 0, retryCalls = 0;
function answer(value: unknown) { return value instanceof Error ? Promise.reject(value) : Promise.resolve(value); }
for (const [relative, exports] of [
  ["src/components/ui/badge.tsx", { Badge: component("Badge") }],
  ["src/components/ui/button.tsx", { Button: component("Button") }],
  ["src/components/ui/dialog.tsx", { Dialog: component("Dialog"), DialogContent: component("DialogContent"), DialogTitle: component("DialogTitle") }],
  ["src/components/ui/input.tsx", { Input: component("Input") }],
  ["src/components/ui/progress.tsx", { Progress: component("Progress") }],
  ["src/lib/utils.ts", { cn: (...values: unknown[]) => values.filter(Boolean).join(" ") }],
  // The overview waits for this read alongside the three synthetic observations.
  // No part of this test should depend on a running local server.
  ["src/lib/zeroos/boundedJsonRead.ts", { boundedJsonRead: async (url: string) => {
    assert.equal(new URL(url).pathname, "/runtime/token-usage");
    return {response: new Response(null, {status: 200}), body: {ok: true, data: null}};
  } }],
  ["src/lib/zeroos/dataRoot.ts", { DATA_LOCATION_PRESETS: [] }],
  ["src/lib/zeroos/dataRootApi.ts", { dataRootApi: { configured: async () => { const result = rootApiResult as { ok: boolean; data?: unknown }; return result.ok ? { ok: true, data: { path: "/synthetic", info: result.data, identity: "synthetic", populated: true } } : result; }, status: async () => rootApiResult, create: async () => rootApiResult } }],
  ["src/lib/zeroos/nav.ts", { DEFAULT_NAV: { user: "chat", advanced: "chat", admin: "overview" }, presentationAccess: (level: string) => level }],
  ["src/lib/zeroos/store/shared.ts", { readyResidency: () => ({}) }],
  ["src/lib/zeroos/store/index.ts", { useZeroOS }],
  ["src/lib/zeroos/lifecycleApi.ts", { getSupervisorStatus: () => answer(supervisorResult), getLifecycleAudit: async () => ({ data: [] }), recoverSupervisor: async () => ({}), restartSupervisor: async () => ({}) }],
  ["src/lib/zeroos/ramPoliceApi.ts", { getRamPoliceStatus: () => { ramCalls++; return answer(ramResult); } }],
  ["src/lib/zeroos/permissionsApi.ts", { getPermissionStatus: async () => ({}), revokeProject: async () => ({}) }],
  ["src/lib/zeroos/logsApi.ts", { getSystemLogs: async () => { logsCalls++; return []; } }],
  ["src/lib/zeroos/aiRuntimeApi.ts", { aiRuntimeApi: { control: async () => { retryCalls++; return ready().runtime; } } }],
  ["src/lib/zeroos/backupApi.ts", { BackupApiError: class extends Error {}, getBackupObservation: async () => { backupCalls++; return {}; }, restoreBackup: async () => ({}), startBackup: async () => ({}) }],
  ["src/lib/zeroos/volumesApi.ts", { getVolumeInventory: () => answer(volumeResult), isAttachedUserVolume: () => true, ejectVolume: async () => ({}) }],
  ["src/lib/zeroos/storageTelemetryApi.ts", { getStorageTelemetry: () => answer(telemetryResult) }],
  ["src/lib/zeroos/sessionStatusApi.ts", { getSessionStatus: async () => ({}) }],
  ["src/components/zeroos/primitives.tsx", { PageHeader: component("PageHeader"), Panel: component("Panel"), Meta: component("Meta"), Row: component("Row") }],
] as Array<[string, Record<string, unknown>]>) mock.module(new URL(`../${relative}`, import.meta.url).href, { exports } as never);

const timers = new Map<number, { delay: number; callback: () => void }>();
let nextTimer = 1;
Object.defineProperty(globalThis, "window", { configurable: true, value: {
  setTimeout: (callback: () => void, delay: number) => { const id = nextTimer++; timers.set(id, { delay, callback }); return id; },
  clearTimeout: (id: number) => { timers.delete(id); },
} });
const { OverviewView } = await import("../src/components/zeroos/system/Overview.tsx");
const { DiagnosticsView } = await import("../src/components/zeroos/system/Diagnostics.tsx");
const { createSystemSlice } = await import("../src/lib/zeroos/store/systemSlice.ts");
let tree: unknown;
function render(view: "overview" | "diagnostics") {
  instance = instances[view]; instance.cursor = 0;
  tree = view === "overview" ? OverviewView() : DiagnosticsView();
  return tree;
}
async function effects(view: "overview" | "diagnostics") {
  instance = instances[view];
  for (const [index, effect] of instance.pending) {
    instance.effects.get(index)?.cleanup?.();
    const cleanup = effect();
    const slot = instance.effects.get(index);
    if (slot) slot.cleanup = typeof cleanup === "function" ? cleanup : undefined;
  }
  instance.pending.clear();
  await new Promise<void>((resolve) => setImmediate(resolve));
}
async function settle(view: "overview" | "diagnostics") {
  for (let i = 0; i < 3; i++) { render(view); await effects(view); }
  render(view);
}
async function poll(delay: number) {
  const entries = [...timers].filter(([, value]) => value.delay === delay);
  for (const [id, value] of entries) { timers.delete(id); value.callback(); }
  await new Promise<void>((resolve) => setImmediate(resolve));
}
function nodes(value: unknown, found: Node[] = []): Node[] {
  if (Array.isArray(value)) { for (const child of value) nodes(child, found); return found; }
  if (!value || typeof value !== "object" || !("props" in value)) return found;
  const node = value as Node;
  if (typeof node.type === "function") return nodes((node.type as (props: Record<string, unknown>) => unknown)(node.props), found);
  found.push(node);
  nodes(node.props.children, found);
  return found;
}
function copy(): string {
  const values: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string" || typeof value === "number") { values.push(String(value)); return; }
    if (Array.isArray(value)) { value.forEach(collect); return; }
    if (!value || typeof value !== "object" || !("props" in value)) return;
    const node = value as Node;
    collect(typeof node.type === "function" ? (node.type as (props: Record<string, unknown>) => unknown)(node.props) : node.props.children);
  };
  collect(tree);
  return values.join(" ");
}
function sourceLine(name: string): string {
  return nodes(tree).map((node) => node.props.children).find((value) => typeof value === "string" && value.startsWith(`${name} · `)) as string ?? "";
}
function nodeText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(nodeText).join("");
  if (value && typeof value === "object" && "props" in value) return nodeText((value as Node).props.children);
  return "";
}
function conditionButtons(): string[] {
  return nodes(tree).filter((node) => node.type === "button" && / · (Supervisor reports|Image unavailable)/.test(nodeText(node))).map(nodeText);
}
function click(label: string) {
  const node = nodes(tree).find((entry) => typeof entry.props.onClick === "function" && nodes(entry).some((child) => child.props.children === label));
  assert.ok(node, `clickable ${label}`);
  (node.props.onClick as () => void)();
}
function reset(view: "overview" | "diagnostics") {
  for (const effect of instances[view].effects.values()) effect.cleanup?.();
  instances[view] = fresh();
  timers.clear();
  supervisorResult = ready();
  ramResult = { usedGb: 8, totalGb: 32, policyPressurePct: 25, history: [], runtime: { lastGenerationTps: null, activeMode: null }, temperature: { cpuC: null, gpuC: null, source: "unavailable" } };
  volumeResult = { available: true, volumes: [] };
  telemetryResult = { available: true, devices: [] };
  dataRootInfo = null;
  dataRootOk = true;
  selectedDiag = "Supervisor";
  logsCalls = 0; ramCalls = 0; backupCalls = 0; retryCalls = 0;
}

test("Overview owns scoped current state without global verdict or duplicate event fetch", async () => {
  reset("overview");
  await settle("overview");
  const value = copy();
  assert.match(value, /Lifecycle/);
  assert.doesNotMatch(value, /Nothing needs a decision|Clear|Attention/);
  assert.equal(logsCalls, 0);
  click("View recorded events in Logs");
  assert.equal(lastNav, "logs");
});

test("Diagnostics is neutral when ready and old selection does not name an incident", async () => {
  reset("diagnostics");
  selectedDiag = "Tailscale";
  await settle("diagnostics");
  const value = copy();
  assert.match(value, /No active diagnostic condition/);
  assert.doesNotMatch(value, /Healthy|Responding within expected range|No action needed|Throughput/);
  assert.equal(logsCalls, 0);
  assert.equal(backupCalls, 0);
  click("View recorded events in Logs");
  assert.equal(lastNav, "logs");
});

test("Overview separates Supervisor, volume and telemetry success, failure and recovery", async () => {
  reset("overview");
  volumeResult = { available: true, volumes: [{ id: "v1", kind: "external", state: "mounted", fileSystem: "apfs", mountPoint: "/Volumes/synthetic", name: "Synthetic", totalBytes: 1000 }] };
  telemetryResult = { available: true, devices: [{ volumeId: "v1", mountPoint: "/Volumes/synthetic", temperatureC: 44 }] };
  await settle("overview");
  assert.match(sourceLine("Supervisor"), /Current/);
  supervisorResult = new Error("unavailable"); volumeResult = new Error("unavailable"); telemetryResult = new Error("unavailable");
  await poll(5_000); render("overview");
  assert.match(sourceLine("Supervisor"), /Last-confirmed/);
  assert.match(sourceLine("Volume inventory"), /Last-confirmed/);
  assert.match(sourceLine("Storage telemetry"), /Last-confirmed/);
  assert.doesNotMatch(copy(), /Synthetic 1000 B|44\.0 °C/);
  supervisorResult = ready(); volumeResult = { available: true, volumes: [] }; telemetryResult = { available: true, devices: [] };
  await poll(5_000); render("overview");
  assert.match(sourceLine("Volume inventory"), /Current/);
  assert.match(sourceLine("Storage telemetry"), /Current/);
});

test("Overview distinguishes data-root and RAM last-confirmed from current values", async () => {
  reset("overview");
  ramResult = { ...ramResult as object, headroomGb: 24, pressureLevel: "normal", policy: { emergencyReserveGb: 3 } };
  await settle("overview");
  assert.match(sourceLine("Data root"), /Current/);
  assert.match(copy(), /900 B available · 1000 B total/);
  assert.match(copy(), /24\.0 GiB estimated headroom/);
  assert.match(copy(), /Configured system reserve ·\s*3\.0\s*GiB/);
  assert.match(copy(), /Memory pressure policy · normal/);
  dataRootOk = false;
  // Replacing the observed source in the same mounted view is a refresh, not a new store.
  click("Refresh data-root status");
  await new Promise<void>((resolve) => setImmediate(resolve)); render("overview");
  assert.match(sourceLine("Data root"), /Last-confirmed/);
  ramResult = new Error("unavailable");
  await poll(2_000); render("overview");
  assert.match(sourceLine("RAM Police"), /Last-confirmed/);
  assert.doesNotMatch(copy(), /900 B available|24\.0 GiB estimated headroom|Configured system reserve/);
});

test("Overview keeps unknown samples unknown and offers honest navigation", async () => {
  reset("overview");
  ramResult = new Error("unavailable"); supervisorResult = new Error("unavailable"); dataRootOk = false;
  await settle("overview");
  assert.match(sourceLine("RAM Police"), /Unavailable/);
  assert.match(sourceLine("Supervisor"), /Unavailable/);
  assert.doesNotMatch(copy(), /0\.0 tok\/s|0°|Clear|Waiting for RAM Police|No measured inference sample|CHECKING/);
  click("Open Diagnostics"); assert.equal(lastNav, "diagnostics");
  click("Backup & Recovery →"); assert.equal(lastNav, "backup");
});

test("Overview distinguishes an omitted Image flag from an unavailable Supervisor read", async () => {
  reset("overview");
  const runtime = { ...ready().runtime } as Record<string, unknown>;
  delete runtime.imageAvailable;
  supervisorResult = { ...ready(), runtime };
  await settle("overview");
  assert.match(copy(), /Image availability was not reported in the latest Supervisor observation/);
  assert.doesNotMatch(copy(), /Image availability unknown; Supervisor status is not available/);
});

test("Diagnostics uses unknown cause for Image boolean, keeps retry and scoped impact", async () => {
  reset("diagnostics");
  selectedDiag = "Image Generation";
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, imageAvailable: false } };
  await settle("diagnostics");
  assert.match(copy(), /Image unavailable in Supervisor runtime status/);
  assert.match(copy(), /Cause not established by this observation/);
  assert.match(copy(), /Other capabilities not assessed here/);
  assert.doesNotMatch(copy(), /external zeroOS storage|All other capabilities are unaffected/);
  click("Retry Image Generation");
  click("Retry Image Generation");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(retryCalls, 1);
});

test("Diagnostics shows concrete runtime cause without promoting boot-stage ready or optional", async () => {
  reset("diagnostics");
  selectedDiag = "AI runtime";
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, state: "error", imageAvailable: false, diagnostic: "Synthetic runtime diagnostic" } };
  await settle("diagnostics");
  assert.match(copy(), /Synthetic runtime diagnostic/);
  assert.doesNotMatch(copy(), /Retry Image Generation/);
  assert.doesNotMatch(copy(), /Healthy|Responding within expected range|All other capabilities are unaffected/);
  assert.match(copy(), /not required|Stage.*optional/i);
});

test("starting with stopped runtime does not create a retryable Image incident", async () => {
  reset("diagnostics");
  selectedDiag = "Image Generation";
  supervisorResult = { ...ready(), lifecycle: "starting", acceptingAIRequests: false, runtime: { ...ready().runtime, state: "stopped", imageAvailable: false } };
  await settle("diagnostics");
  assert.deepEqual(conditionButtons(), []);
  assert.doesNotMatch(copy(), /Retry Image Generation|Image unavailable in Supervisor runtime status/);
});

test("running recovery keeps Image unloaded without a second incident or retry", async () => {
  reset("diagnostics");
  selectedDiag = "Recovery";
  supervisorResult = { ...ready(), lifecycle: "recovery", acceptingAIRequests: false, runtime: { ...ready().runtime, state: "stopped", imageAvailable: false }, recovery: { state: "running", reason: "Synthetic recovery", progress: 20, checks: [], events: [] } };
  await settle("diagnostics");
  assert.equal(conditionButtons().length, 1);
  assert.match(conditionButtons()[0], /^Supervisor recovery/);
  assert.doesNotMatch(copy(), /Retry Image Generation|Image unavailable in Supervisor runtime status/);
});

test("failed AI-runtime startup has one selectable incident and retains transition evidence", async () => {
  reset("diagnostics");
  selectedDiag = "AI runtime";
  supervisorResult = { ...ready(), lifecycle: "startup_failed", acceptingAIRequests: false, bootStages: [{ name: "AI runtime", state: "failed", message: "Synthetic stage failure" }], runtime: { ...ready().runtime, state: "error", imageAvailable: false, error: "Synthetic runtime error" } };
  await settle("diagnostics");
  assert.equal(conditionButtons().filter((label) => label.startsWith("AI runtime")).length, 1);
  assert.match(copy(), /AI runtime\s+·\s+failed\s+·\s+Synthetic stage failure/);
  assert.doesNotMatch(copy(), /Retry Image Generation|Image unavailable in Supervisor runtime status/);
});

test("ready accepting runtime retains the scoped Image condition and retry", async () => {
  reset("diagnostics");
  selectedDiag = "Image Generation";
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, imageAvailable: false } };
  await settle("diagnostics");
  assert.equal(conditionButtons().filter((label) => label.startsWith("Image Generation")).length, 1);
  assert.match(copy(), /Cause not established by this observation/);
  assert.match(copy(), /Retry Image Generation/);
});

test("generic runtime error cannot become the Image-specific cause", async () => {
  reset("diagnostics");
  selectedDiag = "Image Generation";
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, imageAvailable: false, error: "Vision load failed" } };
  await settle("diagnostics");
  assert.match(copy(), /Image unavailable in Supervisor runtime status/);
  assert.match(copy(), /Cause not established by this observation/);
  assert.doesNotMatch(copy(), /Reported cause or diagnostic: Vision load failed/);
});

test("runtime error owns the incident even if Image availability is false", async () => {
  reset("diagnostics");
  selectedDiag = "AI runtime";
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, state: "error", imageAvailable: false, error: "Synthetic runtime error" } };
  await settle("diagnostics");
  assert.equal(conditionButtons().filter((label) => label.startsWith("AI runtime")).length, 1);
  assert.equal(conditionButtons().filter((label) => label.startsWith("Image Generation")).length, 0);
  assert.doesNotMatch(copy(), /Retry Image Generation/);
});

test("old Retry handler refuses after admission or runtime readiness changes", async () => {
  reset("diagnostics");
  selectedDiag = "Image Generation";
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, imageAvailable: false } };
  await settle("diagnostics");
  const retry = nodes(tree).find((node) => node.type === "Button" && node.props.children === "Retry Image Generation");
  assert.ok(retry);
  const oldClick = retry.props.onClick as () => void;
  supervisorResult = { ...ready(), acceptingAIRequests: false, runtime: { ...ready().runtime, imageAvailable: false } };
  await poll(2_000); render("diagnostics");
  oldClick();
  assert.equal(retryCalls, 0);
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, state: "error", imageAvailable: false } };
  await poll(2_000); render("diagnostics");
  oldClick();
  assert.equal(retryCalls, 0);
});

test("Diagnostics represents every authoritative recovery phase without inventing a cause", async () => {
  reset("diagnostics");
  for (const state of ["required", "running", "failed", "complete"]) {
    supervisorResult = { ...ready(), recovery: { state, reason: state === "failed" ? "Synthetic recovery reason" : "", progress: 50, checks: [{ name: "State integrity", state: state === "failed" ? "failed" : "running", message: "Synthetic check" }], events: [] } };
    if (state === "required") await settle("diagnostics"); else { await poll(2_000); render("diagnostics"); }
    assert.match(copy(), new RegExp(state, "i"));
    if (state === "failed") assert.match(copy(), /Synthetic recovery reason/);
    if (state === "complete") assert.doesNotMatch(copy(), /Synthetic recovery reason/);
  }
  assert.equal(logsCalls, 0); assert.equal(backupCalls, 0); assert.equal(ramCalls, 0);
});

test("Diagnostics distinguishes unobserved, initial failure and last-confirmed state", async () => {
  reset("diagnostics");
  supervisorResult = new Error("unavailable");
  render("diagnostics");
  assert.match(copy(), /Waiting for Supervisor observation/);
  assert.doesNotMatch(copy(), /latest available observation/);
  await settle("diagnostics");
  assert.match(copy(), /Supervisor status unavailable/);
  assert.doesNotMatch(copy(), /latest available observation/);
  supervisorResult = ready(); await poll(2_000); render("diagnostics");
  assert.match(copy(), /No active diagnostic condition/);
  supervisorResult = new Error("unavailable"); await poll(2_000); render("diagnostics");
  assert.match(copy(), /Last-confirmed/);
  assert.doesNotMatch(copy(), /latest available observation/);
});

test("stale selected component cannot force a diagnosis when another condition exists", async () => {
  reset("diagnostics");
  selectedDiag = "Tailscale";
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, imageAvailable: false } };
  await settle("diagnostics");
  assert.match(copy(), /Image unavailable in Supervisor runtime status/);
  assert.match(copy(), /No active diagnostic condition is selected/);
  assert.doesNotMatch(copy(), /Retry Image Generation/);
});

test("failed stage message is scoped transition evidence, not comprehensive health", async () => {
  reset("diagnostics");
  selectedDiag = "Critical storage";
  supervisorResult = { ...ready(), bootStages: [
    { name: "Supervisor", state: "ready", message: "started" },
    { name: "Critical storage", state: "failed", message: "Synthetic stage failure" },
  ] };
  await settle("diagnostics");
  assert.match(copy(), /Synthetic stage failure/);
  assert.doesNotMatch(copy(), /Healthy|No action needed/);
});

test("completed recovery is not styled as an active failure", async () => {
  reset("diagnostics");
  supervisorResult = { ...ready(), recovery: { state: "complete", reason: "", progress: 100, checks: [], events: [] } };
  await settle("diagnostics");
  const badge = nodes(tree).find((node) => node.type === "Badge" && node.props.children === "Observed condition");
  assert.ok(badge);
  assert.notEqual(badge.props.variant, "fail");
});

test("same-owner view labels keep System navigation without granting new authority", async () => {
  for (const level of ["user", "advanced", "admin"]) {
    reset("overview"); access = level;
    await settle("overview");
    assert.match(copy(), /Overview Diagnostics Storage Backup & Recovery/);
    click("Diagnostics");
    assert.equal(lastNav, "diagnostics");
  }
  access = "admin";
});

test("existing data-root refresh returns its canonical read result without erasing retained data on failure", async () => {
  const state: { dataRootPath: string; dataRootInfo: unknown } = { dataRootPath: "/synthetic", dataRootInfo: null };
  const set = (next: Partial<typeof state>) => Object.assign(state, next);
  const slice = createSystemSlice(set as never, (() => state) as never);
  rootApiResult = { ok: true, data: dataRoot };
  assert.deepEqual(await slice.refreshDataRoot(), dataRoot);
  assert.deepEqual(state.dataRootInfo, dataRoot);
  rootApiResult = { ok: false, error: { code: "PATH_MISSING", message: "synthetic unavailable" } };
  assert.equal(await slice.refreshDataRoot(), null);
  assert.deepEqual(state.dataRootInfo, dataRoot);
});

test("Overview puts the last completed MLX reply beside live hardware, replaces it on the next reply and never falls back to older figures", async () => {
  reset("overview");
  const at = Date.now() - 60_000;
  const clock = (value: number) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const hardware = { at: new Date(Date.now() - 1_000).toISOString(), totalGb: 32, headroomGb: 20, usedGb: 12, policyPressurePct: 25, swapUsedGb: 0, swapDeltaGb: 0, swapRisingFast: false, level: "normal", performance: { at: Date.now() - 1_000, values: { gpuActivityPct: 36 } } };
  // RAM Police still carries older reply figures; the Overview must not use them.
  ramResult = { ...ramResult as object, history: [hardware], runtime: { lastGenerationTps: 99, lastInferencePeakGb: 20, activeMode: null } };
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, lastReplyAt: at, lastGenerationTps: 31.5, lastInferencePeakGb: 7.25 } };
  await settle("overview");
  let value = copy();
  assert.match(value, /GPU activity/, "hardware history renders");
  assert.match(value, new RegExp(`Last model reply .*Direct MLX · finished ${clock(at)}`));
  assert.match(value, /31\.5 tok\/s/); assert.match(value, /7\.25 GiB/);
  assert.match(value, /not whole-Mac memory/); assert.match(value, /oMLX \(ZER0 Coding\) does not report speed or peak memory/);
  assert.doesNotMatch(value, /99\.0 tok\/s|20\.00 GiB|Throughput|Last measured inference sample/);

  // A parallel reply finishes: it reports neither figure and is now the last completed reply.
  supervisorResult = { ...ready(), runtime: { ...ready().runtime, lastReplyAt: at + 30_000 } };
  await poll(5_000); render("overview");
  value = copy();
  assert.match(value, new RegExp(`Direct MLX · finished ${clock(at + 30_000)}`));
  assert.match(value, /Generation speed Not measured/); assert.match(value, /Peak memory Not measured/);
  assert.doesNotMatch(value, /31\.5 tok\/s|7\.25 GiB|99\.0 tok\/s/);

  // Supervisor read fails: no reply figures, the panel says why, and hardware history still works.
  supervisorResult = new Error("unavailable");
  await poll(5_000); render("overview");
  value = copy();
  assert.match(value, /Last model reply .*Supervisor · Last-confirmed \/ unavailable/);
  assert.doesNotMatch(value, /tok\/s|Not measured|Direct MLX ·/);
  assert.match(value, /GPU activity/);

  // Before any reply.
  supervisorResult = ready();
  await poll(5_000); render("overview");
  assert.match(copy(), /Direct MLX · no reply has finished since zeroOS started/);
});
