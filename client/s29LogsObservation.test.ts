import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, mock } from "node:test";
import * as ReactActual from "react";

type ElementNode = { type: unknown; props: Record<string, unknown> };
type StateSetter<T> = (next: T | ((current: T) => T)) => void;
type Effect = () => void | (() => void);
type ChannelMode = "route" | "error" | "malformed" | "hang-fetch" | "hang-body" | "deferred";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-s29-implementation-"));
const { createSystemLogs } = await import("../server/systemLogs.ts");
const { createLifecycleAudit } = await import("../server/lifecycleAudit.ts");
const systemLogs = createSystemLogs(async () => root);
const lifecycleAudit = createLifecycleAudit(async () => root);

mock.module(new URL("../server/systemLogs.ts", import.meta.url).href, {
  exports: { systemLogs },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../server/lifecycleAudit.ts", import.meta.url).href, {
  exports: { lifecycleAudit },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../server/supervisor.ts", import.meta.url).href, {
  exports: { status: () => ({ lifecycle: "ready" }) },
} as unknown as Parameters<typeof mock.module>[1]);

const hookState: unknown[] = [];
const effects = new Map<number, { deps: readonly unknown[] | undefined; cleanup?: () => void }>();
const pendingEffects = new Map<number, Effect>();
let hookCursor = 0;

function useState<T>(initial: T | (() => T)): [T, StateSetter<T>] {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  return [hookState[index] as T, (next) => {
    hookState[index] = typeof next === "function"
      ? (next as (current: T) => T)(hookState[index] as T)
      : next;
  }];
}

function useRef<T>(initial: T): { current: T } {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = { current: initial };
  return hookState[index] as { current: T };
}

function useEffect(effect: Effect, deps?: readonly unknown[]) {
  const index = hookCursor++;
  const previous = effects.get(index);
  const changed = !previous || !deps || !previous.deps || deps.length !== previous.deps.length
    || deps.some((value, offset) => !Object.is(value, previous.deps?.[offset]));
  if (!changed) return;
  pendingEffects.set(index, effect);
  effects.set(index, { deps, cleanup: previous?.cleanup });
}

function useCallback<Callback extends (...args: never[]) => unknown>(callback: Callback, deps: readonly unknown[]): Callback {
  const index = hookCursor++;
  const previous = hookState[index] as { callback: Callback; deps: readonly unknown[] } | undefined;
  const changed = !previous || deps.length !== previous.deps.length
    || deps.some((value, offset) => !Object.is(value, previous.deps[offset]));
  if (changed) hookState[index] = { callback, deps };
  return (hookState[index] as { callback: Callback }).callback;
}

const reactNamed = Object.fromEntries(Object.entries(ReactActual).filter(([name]) => name !== "default"));
const reactDefault = (ReactActual as unknown as { default?: unknown }).default ?? ReactActual;
mock.module("react", {
  exports: { ...reactNamed, default: reactDefault, useCallback, useEffect, useRef, useState },
} as unknown as Parameters<typeof mock.module>[1]);

const component = (name: string) => (props: Record<string, unknown>) => ReactActual.createElement(name, props, props.children as ReactActual.ReactNode);
mock.module("lucide-react", {
  exports: Object.fromEntries([
    "Activity", "Check", "Circle", "Cpu", "Folder", "HardDrive", "MemoryStick", "Network",
    "Power", "RefreshCw", "Shield", "ShieldCheck", "Thermometer", "Wifi", "X", "Zap",
  ].map((name) => [name, component(name)])),
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("recharts", {
  exports: { Area: component("Area"), AreaChart: component("AreaChart"), ResponsiveContainer: component("ResponsiveContainer") },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("sonner", {
  exports: { toast: { success: () => undefined, error: () => undefined } },
} as unknown as Parameters<typeof mock.module>[1]);

for (const [relative, exports] of [
  ["src/components/ui/badge.tsx", { Badge: component("Badge") }],
  ["src/components/ui/button.tsx", { Button: component("Button") }],
  ["src/components/ui/dialog.tsx", { Dialog: component("Dialog"), DialogContent: component("DialogContent"), DialogTitle: component("DialogTitle") }],
  ["src/components/ui/input.tsx", { Input: component("Input") }],
  ["src/components/ui/progress.tsx", { Progress: component("Progress") }],
  ["src/lib/utils.ts", { cn: (...values: unknown[]) => values.filter(Boolean).join(" ") }],
  ["src/lib/zeroos/dataRoot.ts", { DATA_LOCATION_PRESETS: [] }],
  ["src/lib/zeroos/dataRootApi.ts", { dataRootApi: {} }],
  ["src/lib/zeroos/store/index.ts", { useZeroOS: () => ({}) }],
  ["src/lib/zeroos/ramPoliceApi.ts", { getRamPoliceStatus: async () => ({}) }],
  ["src/lib/zeroos/permissionsApi.ts", { getPermissionStatus: async () => ({}), revokeProject: async () => ({}) }],
  ["src/lib/zeroos/aiRuntimeApi.ts", { aiRuntimeApi: {} }],
  ["src/lib/zeroos/backupApi.ts", { BackupApiError: class extends Error {}, getBackupObservation: async () => ({}), restoreBackup: async () => ({}), startBackup: async () => ({}) }],
  ["src/lib/zeroos/volumesApi.ts", { ejectVolume: async () => ({}), getVolumeInventory: async () => ({}), isAttachedUserVolume: () => false }],
  ["src/lib/zeroos/storageTelemetryApi.ts", { getStorageTelemetry: async () => ({}) }],
  ["src/lib/zeroos/runtimeResidency.ts", { residentModelCount: () => 0, residencyFromRuntime: () => ({}) }],
  ["src/lib/zeroos/sessionStatusApi.ts", { getSessionStatus: async () => ({}) }],
  ["src/components/zeroos/primitives.tsx", { PageHeader: component("PageHeader"), Panel: component("Panel"), Meta: component("Meta"), Row: component("Row") }],
] as Array<[string, Record<string, unknown>]>) {
  mock.module(new URL(`../${relative}`, import.meta.url).href, {
    exports,
  } as unknown as Parameters<typeof mock.module>[1]);
}

const { handleStatus } = await import("../server/routes/lifecycle.ts");

let logsMode: ChannelMode = "route";
let auditMode: ChannelMode = "route";
let logsCalls = 0;
let auditCalls = 0;
const requestSignals: AbortSignal[] = [];
const deferred = new Map<string, { resolve: (response: Response) => void }>();
// Route-mode reads do real fs I/O on the threadpool; a fixed number of event-loop turns races host load (W59).
// Track them so flush() awaits their real completion. Hang/deferred modes are never tracked.
const routeReads = new Set<Promise<unknown>>();
async function drainRouteReads() {
  while (routeReads.size) await Promise.allSettled([...routeReads]);
}

async function routeResponse(pathname: string): Promise<Response> {
  let status = 0;
  let body: unknown;
  const handled = await handleStatus({
    req: { method: "GET" },
    res: {},
    url: new URL(`http://127.0.0.1:8787${pathname}`),
    sendJson: (_res: unknown, nextStatus: number, nextBody: unknown) => {
      status = nextStatus;
      body = nextBody;
    },
  } as never);
  assert.equal(handled, true);
  return Response.json(body, { status });
}

function hangingFetch(signal?: AbortSignal | null): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  });
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const pathname = new URL(String(input)).pathname;
  const isLogs = pathname === "/logs";
  assert.ok(isLogs || pathname === "/lifecycle/audit", `unexpected S29 request ${pathname}`);
  if (isLogs) logsCalls += 1;
  else auditCalls += 1;
  if (init?.signal) requestSignals.push(init.signal);
  const mode = isLogs ? logsMode : auditMode;
  if (mode === "route") {
    const read = routeResponse(pathname);
    const tracked = read.then(async (response) => { await response.clone().arrayBuffer(); }).catch(() => undefined).finally(() => routeReads.delete(tracked));
    routeReads.add(tracked);
    return read;
  }
  if (mode === "error") return Response.json({ ok: false, error: { message: `${isLogs ? "Supervisor" : "Local operation activity"} records unavailable` } }, { status: 503 });
  if (mode === "malformed") return Response.json({ ok: true }, { status: 200 });
  if (mode === "hang-fetch") return hangingFetch(init?.signal);
  if (mode === "hang-body") {
    return {
      ok: true,
      status: 200,
      json: () => new Promise<never>(() => undefined),
    } as unknown as Response;
  }
  return new Promise<Response>((resolve) => deferred.set(pathname, { resolve }));
};

const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
let timerId = 100_000;
const deadlines = new Map<number, () => void>();
globalThis.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
  if (delay === 8_000 && typeof callback === "function") {
    const id = ++timerId;
    deadlines.set(id, () => (callback as (...values: unknown[]) => void)(...args));
    return id as unknown as ReturnType<typeof setTimeout>;
  }
  return originalSetTimeout(callback, delay, ...args);
}) as typeof setTimeout;
globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
  if (typeof id === "number" && deadlines.delete(id)) return;
  originalClearTimeout(id);
}) as typeof clearTimeout;

const { LogsView } = await import("../src/components/zeroos/system/Logs.tsx");
let tree: ElementNode;

function render() {
  hookCursor = 0;
  tree = LogsView() as ElementNode;
}

async function runEffects() {
  const pending = [...pendingEffects.entries()];
  pendingEffects.clear();
  for (const [index, effect] of pending) {
    effects.get(index)?.cleanup?.();
    const cleanup = effect();
    const slot = effects.get(index);
    if (slot) slot.cleanup = typeof cleanup === "function" ? cleanup : undefined;
  }
}

async function flush(rounds = 5) {
  for (let index = 0; index < rounds; index += 1) {
    await drainRouteReads();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function settle(rounds = 5) {
  for (let index = 0; index < rounds; index += 1) {
    render();
    await runEffects();
    await flush();
  }
  render();
}

function text(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  return text((node as ElementNode).props.children);
}

function elements(node: unknown, found: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(node)) {
    for (const child of node) elements(child, found);
    return found;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return found;
  const element = node as ElementNode;
  found.push(element);
  for (const value of Object.values(element.props)) {
    if (typeof value !== "function") elements(value, found);
  }
  return found;
}

function action(label: string): ElementNode {
  const match = elements(tree).find((node) => typeof node.props.onClick === "function" && text(node.props.children).includes(label));
  assert.ok(match, `action ${label} is rendered`);
  return match;
}

function click(label: string) {
  const node = action(label);
  assert.equal(node.props.disabled, false, `${label} is enabled`);
  (node.props.onClick as () => void)();
}

async function waitForRefreshEnabled() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    render();
    if (action("Refresh logs").props.disabled === false) return;
    await flush(1);
  }
  assert.fail("Refresh logs did not become enabled after the bounded observations settled");
}

function unmountHooks() {
  for (const state of effects.values()) state.cleanup?.();
  hookState.length = 0;
  effects.clear();
  pendingEffects.clear();
  hookCursor = 0;
}

async function resetHarness() {
  unmountHooks();
  logsMode = "route";
  auditMode = "route";
  logsCalls = 0;
  auditCalls = 0;
  requestSignals.length = 0;
  deferred.clear();
  deadlines.clear();
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });
}

async function appendRecovery(at: string, message: string) {
  await fs.appendFile(path.join(root, "recovery.log"), `${at} ${message}\n`);
}

async function appendAudit(at: string, message: string, action: "load" | "unload" = "load") {
  await lifecycleAudit.append({
    at,
    capability: "image",
    action,
    outcome: message.includes("failed") ? "failed" : "completed",
    durationMs: action === "load" ? 125 : 40,
    resident: action === "load" ? true : false,
    message,
  });
}

function count(haystack: string, needle: string) {
  return haystack.split(needle).length - 1;
}

test("initial mount is loading rather than a false successful empty observation", async () => {
  await resetHarness();
  render();
  const output = text(tree);
  assert.match(output, /Loading local operation activity records/);
  assert.match(output, /Loading Supervisor events/);
  assert.doesNotMatch(output, /No model load or unload operations recorded/);
  assert.doesNotMatch(output, /No Supervisor events recorded/);
});

test("successful empty reads are scoped to the returned source windows", async () => {
  await resetHarness();
  await settle();
  const output = text(tree);
  assert.match(output, /No local operation activity records were returned by this read/);
  assert.match(output, /No Supervisor events were returned by this read/);
  assert.match(output, /returned source window, not all incidents/);
  assert.match(output, /Supervisor recovery and terminal lifecycle events/);
  assert.match(output, /Last successful read completed in this browser/);
  assert.doesNotMatch(output, /no historical events/i);
});

test("initial failures are unavailable and retain a usable observation-only Refresh action", async () => {
  await resetHarness();
  logsMode = "error";
  auditMode = "error";
  await settle();
  const output = text(tree);
  assert.match(output, /Local operation activity records unavailable/);
  assert.match(output, /Supervisor events unavailable/);
  assert.doesNotMatch(output, /No local operation activity records were returned/);
  assert.doesNotMatch(output, /No Supervisor events were returned/);
  assert.equal(action("Refresh logs").props.disabled, false);
});

test("Refresh observes new route data, replaces snapshots and guards rapid duplicate clicks", async () => {
  await resetHarness();
  await appendRecovery("2026-09-20T08:00:00.000Z", "first recovery event");
  await appendAudit("2026-09-20T08:01:00.000Z", "first model event");
  await settle();
  await waitForRefreshEnabled();
  await appendRecovery("2026-09-20T08:02:00.000Z", "later recovery event");
  await appendAudit("2026-09-20T08:03:00.000Z", "later model event", "unload");
  click("Refresh logs");
  (action("Refresh logs").props.onClick as () => void)();
  await settle();
  await waitForRefreshEnabled();
  const output = text(tree);
  assert.equal(logsCalls, 2);
  assert.equal(auditCalls, 2);
  assert.equal(count(output, "first recovery event"), 1);
  assert.equal(count(output, "later recovery event"), 1);
  assert.equal(count(output, "first model event"), 1);
  assert.equal(count(output, "later model event"), 1);
  assert.match(output, /2\s+returned Supervisor\s+records/);
  assert.match(output, /2\s+returned local operation activity\s+records/);
  assert.match(output, /2026-09-20T08:03:00.000Z/);
});

test("one failed refresh retains last-confirmed rows while the other channel updates", async () => {
  await resetHarness();
  await appendRecovery("2026-09-20T09:00:00.000Z", "retained recovery event");
  await appendAudit("2026-09-20T09:01:00.000Z", "first audit event");
  await settle();
  await waitForRefreshEnabled();
  logsMode = "error";
  await appendAudit("2026-09-20T09:02:00.000Z", "new audit event", "unload");
  click("Refresh logs");
  await settle();
  await waitForRefreshEnabled();
  const output = text(tree);
  assert.match(output, /retained recovery event/);
  assert.match(output, /Last-confirmed Supervisor records/);
  assert.match(output, /latest read failed/);
  assert.match(output, /new audit event/);
  assert.match(output, /Current local operation activity snapshot/);
  assert.equal(action("Refresh logs").props.disabled, false);
});

test("a failed refresh truthfully retains an empty last-confirmed snapshot", async () => {
  await resetHarness();
  await settle();
  logsMode = "error";
  auditMode = "error";
  click("Refresh logs");
  await settle();
  await waitForRefreshEnabled();
  const output = text(tree);
  assert.match(output, /last successful read returned no local operation activity records/i);
  assert.match(output, /last successful read returned no Supervisor events/i);
  assert.match(output, /current results are unavailable/i);
  assert.doesNotMatch(output, /No local operation activity records were returned by this read/);
  assert.doesNotMatch(output, /No Supervisor events were returned by this read/);
});

test("Refresh recovers both channels after initial failure without changing event timestamps", async () => {
  await resetHarness();
  logsMode = "error";
  auditMode = "error";
  await settle();
  logsMode = "route";
  auditMode = "route";
  await appendRecovery("2026-09-20T10:00:00.000Z", "recovered Supervisor event");
  await appendAudit("2026-09-20T10:01:00.000Z", "recovered audit event");
  click("Refresh logs");
  await settle();
  await waitForRefreshEnabled();
  const output = text(tree);
  assert.match(output, /2026-09-20T10:00:00.000Z/);
  assert.match(output, /2026-09-20T10:01:00.000Z/);
  assert.match(output, /Current Supervisor event snapshot/);
  assert.match(output, /Current local operation activity snapshot/);
});

test("hung fetch and body decoding expire independently and release Refresh", async () => {
  await resetHarness();
  logsMode = "hang-fetch";
  auditMode = "hang-body";
  render();
  await runEffects();
  await flush();
  assert.equal(deadlines.size, 2, "each complete channel read receives one deadline");
  const scheduled = [...deadlines.values()];
  deadlines.clear();
  for (const expire of scheduled) expire();
  await flush();
  render();
  const output = text(tree);
  assert.match(output, /did not complete within 8000 ms/);
  assert.equal(action("Refresh logs").props.disabled, false);
  assert.equal(requestSignals.length, 2);
  assert.ok(requestSignals.every((signal) => signal.aborted));
});

test("malformed responses remain unavailable rather than empty", async () => {
  await resetHarness();
  logsMode = "malformed";
  auditMode = "malformed";
  await settle();
  const output = text(tree);
  assert.match(output, /Local operation activity records unavailable/);
  assert.match(output, /Supervisor events unavailable/);
  assert.doesNotMatch(output, /were returned by this read/);
});

test("timeout, replacement and unmount fence late completions", async () => {
  await resetHarness();
  await appendRecovery("2026-09-20T11:00:00.000Z", "first retained event");
  await appendAudit("2026-09-20T11:01:00.000Z", "first retained audit");
  await settle();
  await waitForRefreshEnabled();
  logsMode = "deferred";
  auditMode = "route";
  click("Refresh logs");
  await flush();
  assert.ok(deadlines.size >= 1, "the deferred Logs read retains a deadline");
  const pendingDeadlines = [...deadlines.values()];
  deadlines.clear();
  for (const expire of pendingDeadlines) expire();
  await waitForRefreshEnabled();
  logsMode = "route";
  await appendRecovery("2026-09-20T11:02:00.000Z", "replacement event");
  click("Refresh logs");
  await settle();
  deferred.get("/logs")?.resolve(Response.json({
    ok: true,
    data: [{ id: "late", at: "old-time", source: "SUPERVISOR", level: "ERROR", message: "late stale event" }],
  }));
  await flush();
  render();
  assert.match(text(tree), /replacement event/);
  assert.doesNotMatch(text(tree), /late stale event/);

  logsMode = "hang-fetch";
  auditMode = "hang-fetch";
  click("Refresh logs");
  await flush();
  unmountHooks();
  assert.ok(requestSignals.slice(-2).every((signal) => signal.aborted), "unmount aborts both active observations");

  logsMode = "route";
  auditMode = "route";
  await appendRecovery("2026-09-20T11:03:00.000Z", "remount event");
  await appendAudit("2026-09-20T11:04:00.000Z", "remount audit", "unload");
  await settle();
  await waitForRefreshEnabled();
  assert.match(text(tree), /remount event/);
  assert.match(text(tree), /remount audit/);
  assert.doesNotMatch(text(tree), /late stale event/);
});

after(async () => {
  for (const state of effects.values()) state.cleanup?.();
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
  await lifecycleAudit.flush();
  await fs.rm(root, { recursive: true, force: true });
});

test("Backup operation audit records keep operation-time meaning through route/helper and Logs", async () => {
  await resetHarness();
  const variants = [
    ["succeeded", "confirmed", "passed"], ["failed", "unconfirmed", "not_run"],
    ["failed", "confirmed", "failed"], ["failed", "confirmed", "stale"], ["failed", "confirmed", "passed"],
  ] as const;
  for (const [index, [outcome, artifact, verification]] of variants.entries()) {
    await lifecycleAudit.append({ kind: "backup_operation", schemaVersion: 1,
      eventId: String(index).repeat(64), correlationId: "b".repeat(64), at: "2026-09-20T12:00:05.000Z",
      source: "LOCAL_BACKUP_SERVICE", operation: "backup", outcome, artifact, verification, durationMs: 12 } as never);
  }
  await settle(); await waitForRefreshEnabled();
  let output = text(tree);
  assert.match(output, /Local operation activity/);
  assert.match(output, /Backup operation succeeded/);
  assert.match(output, /failed before artifact confirmation/);
  assert.match(output, /verification failed/);
  assert.match(output, /verification could not be confirmed against an unchanged artifact/);
  assert.match(output, /failed after verification passed/);
  assert.match(output, /not current artifact validity or complete restore qualification/);
  assert.match(output, /2026-09-20T12:00:05.000Z/);
  assert.match(output, /Last successful read completed in this browser/);
  auditMode = "error"; click("Refresh logs"); await settle();
  output = text(tree);
  assert.match(output, /Last-confirmed local operation activity/);
  assert.match(output, /Backup operation succeeded/);
  assert.match(output, /Current Supervisor event snapshot/);
});

test("accepted Backup route/service completion reaches the existing audit read helper and rendered Logs", async () => {
  await resetHarness();
  const { createBackupService } = await import("../server/backup.ts");
  const { createBackupRoute } = await import("../server/routes/backup.ts");
  const { OrdinaryOperations } = await import("../server/ordinaryOperations.ts");
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "s29-backup-logs-"));
  const homeDir = path.join(temporary, "home");
  const repoRoot = path.join(temporary, "repo");
  const dataRoot = path.join(temporary, "data");
  const artifact = path.join(homeDir, "Desktop", "zeroOS-data-backup-20260920-120000");
  for (const dir of [artifact, dataRoot, path.join(repoRoot, "scripts")]) await fs.mkdir(dir, { recursive: true });
  for (const script of ["backup-zeroos-data.sh", "verify-zeroos-data-backup.sh", "restore-zeroos-data.sh"])
    await fs.writeFile(path.join(repoRoot, "scripts", script), "inert, never executed");
  const operations = new OrdinaryOperations(); operations.open("running");
  const service = createBackupService({ homeDir, repoRoot, stateFile: path.join(temporary, "backup-status.json"),
    operationCoordinator: operations, acquireRootLease: () => () => {}, audit: lifecycleAudit,
    resolveConfig: async () => ({ dataRoot, layoutVersion: 1 }), flushPersistentWrites: () => lifecycleAudit.flush(),
    capture: async () => ({ stagingRoot: temporary, dataRoot, sourceRoot: dataRoot, capturedAt: "2026-09-20T12:00:00.000Z", cleanup: async () => {} }),
    inspectArtifact: async () => ({ fingerprint: "a".repeat(64), capturedAt: "2026-09-20T12:00:00.000Z" }),
    runner: async (_command, args) => ({ exitCode: 0, stdout: args[0].endsWith("backup-zeroos-data.sh") ? `Path: ${artifact}\n` : "", stderr: "" }),
  });
  let response = 0;
  await createBackupRoute({ service, lifecycle: () => "ready" })({ req: { method: "POST" }, res: {},
    url: new URL("http://synthetic.invalid/backup/start"), readJson: async () => ({}),
    sendJson: (_res: unknown, code: number) => { response = code; } } as never);
  assert.equal(response, 202); await service.waitForCurrentRun();
  assert.equal(service.peek().state, "succeeded");
  assert.equal((await lifecycleAudit.list()).length, 1);
  await settle(); await waitForRefreshEnabled();
  const output = text(tree);
  assert.match(output, /Backup operation succeeded/);
  assert.match(output, /1\s+returned local operation activity/);
  assert.match(output, /not current artifact validity/);
  assert.doesNotMatch(output, new RegExp(temporary));
});


test("Image failure variants pass through the real audit route/helper to fixed UI wording and retain stale observation", async () => {
  await resetHarness();
  await appendAudit("2026-09-20T01:00:00.000Z", "legacy load");
  for (const [index, failureKind] of (["runtime_error", "timeout", "worker_channel", "worker_exit"] as const).entries()) {
    await lifecycleAudit.append({ kind: "image_inference_failure", schemaVersion: 1,
      eventId: String(index).repeat(64), correlationId: "a".repeat(64), at: "2026-09-20T02:00:00.000Z",
      source: "LOCAL_IMAGE_RUNTIME", capability: "image", outcome: "failed", durationMs: 10,
      failureKind, termination: failureKind === "runtime_error" ? "not_applicable" : failureKind === "worker_exit" ? "confirmed" : "unconfirmed" });
  }
  await settle(); await waitForRefreshEnabled();
  let output = text(tree);
  assert.match(output, /Image inference failed\./);
  assert.match(output, /Image inference timed out/);
  assert.match(output, /channel became unavailable/);
  assert.match(output, /Worker termination was unconfirmed when recorded/);
  assert.match(output, /Worker termination was confirmed when recorded/);
  assert.match(output, /legacy load/);
  assert.match(output, /5\s+returned local operation activity/);
  assert.match(output, /2026-09-20T02:00:00.000Z/);
  assert.match(output, /Last successful read completed in this browser/);
  auditMode = "error"; click("Refresh logs"); await settle();
  output = text(tree);
  assert.match(output, /Last-confirmed local operation activity/);
  assert.match(output, /Image inference timed out/);
  assert.match(output, /Current Supervisor event snapshot/);
});


test("temporary Restore records retain scoped wording through Refresh and unavailable observations", async () => {
  await resetHarness(); auditMode = "error"; await settle();
  assert.match(text(tree), /Local operation activity records unavailable/);
  const rows = [
    ["succeeded", "passed", "invoked", "passed"], ["succeeded", "passed", "invoked", "degraded"],
    ["failed", "passed", "invoked", "unconfirmed"], ["failed", "failed", "not_invoked", "unconfirmed"],
    ["failed", "not_run", "not_invoked", "unconfirmed"],
  ];
  for (const [index, [outcome, verification, restoreInvocation, qualification]] of rows.entries()) {
    await lifecycleAudit.append({ kind: "temporary_restore_operation", schemaVersion: 1,
      eventId: String(index).repeat(64), correlationId: "c".repeat(64), at: "2026-09-21T12:00:00.000Z",
      source: "LOCAL_BACKUP_SERVICE", operation: "temporary_restore", outcome, verification, restoreInvocation, qualification, durationMs: 1 } as never);
  }
  auditMode = "route"; click("Refresh logs"); await settle(); await waitForRefreshEnabled();
  let output = text(tree);
  assert.match(output, /Temporary Restore qualification succeeded/); assert.match(output, /service qualification reported PASS/);
  assert.match(output, /service qualification reported DEGRADED/); assert.match(output, /failed before temporary reconstruction was invoked/);
  assert.match(output, /failed after temporary reconstruction was attempted; service qualification was unconfirmed/);
  assert.match(output, /No live canonical data was replaced/); assert.match(output, /2026-09-21T12:00:00.000Z/);
  assert.match(output, /5\s+returned local operation activity/); assert.match(output, /Last successful read completed in this browser/);
  assert.doesNotMatch(output, /cleanup succeeded|rollback occurred|owner data was restored/);
  const keys = elements(tree).map(node => (node as ElementNode & { key?: string }).key).filter(key => key?.startsWith("2026-09-21T12:00:00.000Z-"));
  assert.equal(keys.length, 5); assert.equal(new Set(keys).size, 5);
  auditMode = "error"; click("Refresh logs"); await settle(); await waitForRefreshEnabled(); output = text(tree);
  assert.match(output, /Last-confirmed local operation activity/); assert.match(output, /Temporary Restore qualification succeeded/);
  assert.match(output, /Current Supervisor event snapshot/);
});


test("accepted temporary Restore completion reaches route/helper and Logs", async () => {
  await resetHarness();
  const { createBackupService } = await import("../server/backup.ts");
  const { createBackupRoute } = await import("../server/routes/backup.ts");
  const { OrdinaryOperations } = await import("../server/ordinaryOperations.ts");
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "s29-restore-logs-"));
  const homeDir = path.join(temporary, "home");
  const repoRoot = path.join(temporary, "repo");
  const dataRoot = path.join(temporary, "data");
  const artifact = path.join(homeDir, "Desktop", "zeroOS-data-backup-20260920-120000");
  for (const dir of [artifact, dataRoot, path.join(repoRoot, "scripts")]) await fs.mkdir(dir, { recursive: true });
  for (const script of ["backup-zeroos-data.sh", "verify-zeroos-data-backup.sh", "restore-zeroos-data.sh"])
    await fs.writeFile(path.join(repoRoot, "scripts", script), "inert, never executed");
  const operations = new OrdinaryOperations(); operations.open("running");
  const service = createBackupService({ homeDir, repoRoot, stateFile: path.join(temporary, "backup-status.json"),
    operationCoordinator: operations, acquireRootLease: () => () => {}, audit: lifecycleAudit,
    resolveConfig: async () => ({ dataRoot, layoutVersion: 1 }), flushPersistentWrites: () => lifecycleAudit.flush(),
    capture: async () => ({ stagingRoot: temporary, dataRoot, sourceRoot: dataRoot, capturedAt: "2026-09-20T12:00:00.000Z", cleanup: async () => {} }),
    inspectArtifact: async () => ({ fingerprint: "a".repeat(64), capturedAt: "2026-09-20T12:00:00.000Z" }),
    runner: async (_command, args) => ({ exitCode: 0, stdout: args[0].endsWith("restore-zeroos-data.sh") ? `Temporary restore: ${temporary}/zeroos-restore.fixture\nqualification_overall=PASS\nqualification_receipt=${temporary}/zeroos-restore.fixture/RESTORE-QUALIFICATION.json\n` : "", stderr: "" }),
  });
  let response = 0;
  await createBackupRoute({ service, lifecycle: () => "ready" })({ req: { method: "POST" }, res: {},
    url: new URL("http://synthetic.invalid/backup/restore"), readJson: async () => ({ backupName: path.basename(artifact), confirmed: true }),
    sendJson: (_res: unknown, code: number) => { response = code; } } as never);
  assert.equal(response, 202); await service.waitForCurrentRestore();
  assert.equal(service.peek().restore.state, "succeeded");
  assert.equal((await lifecycleAudit.list()).length, 1);
  await settle(); await waitForRefreshEnabled();
  const output = text(tree);
  assert.match(output, /Temporary Restore qualification succeeded/);
  assert.match(output, /1\s+returned local operation activity/);
  assert.match(output, /No live canonical data was replaced/);
  assert.doesNotMatch(output, new RegExp(temporary));
});
