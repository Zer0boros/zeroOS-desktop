import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import test, { mock } from "node:test";
import * as ReactActual from "react";
import * as Icons from "lucide-react";

import type { BackupStatus as ServerBackupStatus } from "../server/backup.ts";
import type { BackupStatus as ClientBackupStatus } from "../src/lib/zeroos/backupApi.ts";

type BackupStatus = ClientBackupStatus & ServerBackupStatus;

type ElementNode = { type: unknown; props: Record<string, unknown> };
type StateSetter<T> = (next: T | ((current: T) => T)) => void;
type Effect = () => void | (() => void);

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

const reactNamed = Object.fromEntries(Object.entries(ReactActual).filter(([name]) => name !== "default"));
const reactDefault = (ReactActual as unknown as { default?: unknown }).default ?? ReactActual;
mock.module("react", {
  exports: { ...reactNamed, default: reactDefault, useEffect, useRef, useState },
} as unknown as Parameters<typeof mock.module>[1]);

mock.module("lucide-react", {
  exports: Object.fromEntries(Object.keys(Icons).filter((name) => name !== "default").map((name) => [name, name])),
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("recharts", {
  exports: { Area: "Area", AreaChart: "AreaChart", ResponsiveContainer: "ResponsiveContainer" },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("sonner", {
  exports: { toast: { success: () => undefined, error: () => undefined } },
} as unknown as Parameters<typeof mock.module>[1]);

const storeState = {
  dataRootInfo: { path: "/private/tmp/zeroos-s14-data", usage: null },
  refreshDataRoot: async () => undefined,
};
const useZeroOS = (selector: (state: typeof storeState) => unknown) => selector(storeState);
mock.module(new URL("../src/lib/zeroos/store/index.ts", import.meta.url).href, {
  exports: { useZeroOS },
} as unknown as Parameters<typeof mock.module>[1]);

mock.module(new URL("../server/dataRoot.ts", import.meta.url).href, {
  exports: { acquireDataRootMutation: () => () => undefined },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../server/supervisor.ts", import.meta.url).href, {
  exports: { status: () => ({ lifecycle: "ready" }), canAcceptAIRequests: () => true },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../server/backup.ts", import.meta.url).href, {
  exports: { backup: {} },
} as unknown as Parameters<typeof mock.module>[1]);

let timerId = 0;
const timers = new Map<number, { delay: number; callback: () => void }>();
Object.assign(globalThis, {
  window: {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout: (callback: () => void, delay: number) => {
      const id = ++timerId;
      timers.set(id, { delay, callback });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
  },
});

const { ordinaryOperations } = await import("../server/ordinaryOperations.ts");
const { dispatchRoutes } = await import("../server/routes/dispatch.ts");
const { createBackupRoute } = await import("../server/routes/backup.ts");

const idleRestore: BackupStatus["restore"] = {
  state: "idle",
  backupName: null,
  startedAt: null,
  finishedAt: null,
  temporaryPath: null,
  verification: "not-run",
  verificationMessage: null,
  error: null,
};

function backupStatus(state: BackupStatus["state"], overrides: Partial<BackupStatus> = {}): BackupStatus {
  return {
    available: true,
    state,
    startedAt: state === "idle" ? null : "2026-09-19T12:00:00.000Z",
    finishedAt: state === "succeeded" || state === "failed" ? "2026-09-19T12:01:00.000Z" : null,
    capturedAt: state === "succeeded" ? "2026-09-19T12:00:30.000Z" : null,
    verifiedAt: state === "succeeded" ? "2026-09-19T12:00:45.000Z" : null,
    backupName: state === "succeeded" ? "zeroOS-data-backup-20260919-120000" : null,
    latestVerifiedBackup: state === "succeeded" ? "zeroOS-data-backup-20260919-120000" : null,
    verification: state === "succeeded" ? "passed" : "not-run",
    verificationMessage: state === "succeeded" ? "Manifest verified." : null,
    error: state === "failed" ? "Synthetic authoritative failure." : null,
    backups: [],
    restore: { ...idleRestore },
    ...overrides,
  };
}

function verifiedCandidate(name: string): BackupStatus["backups"][number] {
  return {
    name,
    verification: "passed",
    verificationState: "verified",
    verificationMessage: null,
    capturedAt: "2026-09-19T12:00:30.000Z",
    verifiedAt: "2026-09-19T12:00:45.000Z",
    verificationAttemptedAt: "2026-09-19T12:00:40.000Z",
  };
}

let authoritativeStatus = backupStatus("running");
let serviceStatus: () => Promise<BackupStatus> = async () => authoritativeStatus;
const unavailableStatus = async (): Promise<BackupStatus> => { throw new Error("Synthetic status transport loss."); };
const requests: Array<{ method: string; path: string }> = [];
const statusSignals: Array<AbortSignal | null> = [];
const pendingAdmissions = new Set<Promise<void>>();
const routeFor = (admitted: () => void) => createBackupRoute({
  lifecycle: () => "ready",
  service: {
    status: () => {
      admitted();
      return serviceStatus();
    },
    start: async () => ({ accepted: false, status: authoritativeStatus }),
    verify: async () => ({ accepted: false, code: "busy" as const, status: authoritativeStatus, candidate: null }),
    startRestore: async () => ({ accepted: false, code: "conflict" as const, status: authoritativeStatus }),
  },
});

globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  requests.push({ method, path: url.pathname });
  if (url.pathname === "/backup/status") statusSignals.push(init?.signal ?? null);
  let responseStatus = 0;
  let responseBody: unknown;
  let admitted!: () => void;
  const admission = new Promise<void>((resolve) => { admitted = resolve; });
  pendingAdmissions.add(admission);
  const finishAdmission = () => {
    pendingAdmissions.delete(admission);
    admitted();
  };
  try {
    await dispatchRoutes({
      req: { method } as IncomingMessage,
      res: {} as ServerResponse,
      url,
      sessionSecret: "s14-test-session",
      sendJson: (_res, status, body) => { responseStatus = status; responseBody = body; },
      readJson: async () => JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      streamUpload: async () => 0,
    }, [routeFor(finishAdmission)]);
    return Response.json(responseBody, { status: responseStatus });
  } finally {
    finishAdmission();
  }
};

const { BackupView } = await import("../src/components/zeroos/system/BackupRecovery.tsx");
let tree: ElementNode;

function render() {
  hookCursor = 0;
  tree = BackupView() as ElementNode;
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

async function flush() {
  // Wait for the dispatcher’s filesystem check, including refusals. The service reply may intentionally hang.
  await Promise.all([...pendingAdmissions]);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function settle(rounds = 3) {
  for (let index = 0; index < rounds; index += 1) {
    render();
    await runEffects();
    await flush();
  }
  render();
}

async function fireTimer(delay: number) {
  const next = [...timers.entries()].find(([, timer]) => timer.delay === delay);
  assert.ok(next, `expected a ${delay} ms timer`);
  timers.delete(next[0]);
  next[1].callback();
  await flush();
  await settle();
}

function content(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(content).join(" ");
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  return content((node as ElementNode).props.children);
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
  const match = elements(tree).find((node) => typeof node.props.onClick === "function" && content(node.props.children).includes(label));
  assert.ok(match, `action ${label} is rendered`);
  return match;
}

function restoreSelect(): ElementNode {
  const match = elements(tree).find((node) => node.props["aria-label"] === "Backup to restore");
  assert.ok(match, "restore selector is rendered");
  return match;
}

function handler(node: ElementNode, name: string): (...args: unknown[]) => unknown {
  const value = node.props[name];
  assert.equal(typeof value, "function", `${name} handler is available`);
  return value as (...args: unknown[]) => unknown;
}

function closeOrdinaryAdmission() {
  const owner = ordinaryOperations.acquire();
  assert.ok(owner, "synthetic backup owns ordinary admission");
  const gate = ordinaryOperations.beginCapture(owner);
  assert.ok(gate, "synthetic backup closes ordinary admission");
  return () => {
    gate.release();
    owner.release();
  };
}

function resetHarness() {
  for (const slot of effects.values()) slot.cleanup?.();
  hookState.length = 0;
  effects.clear();
  pendingEffects.clear();
  timers.clear();
  timerId = 0;
  requests.length = 0;
  statusSignals.length = 0;
  authoritativeStatus = backupStatus("running");
  serviceStatus = async () => authoritativeStatus;
}

function unmount() {
  for (const slot of effects.values()) slot.cleanup?.();
  effects.clear();
  pendingEffects.clear();
}

test("BackupView recovers from capture admission closure through the real helper and route path", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  await settle();
  assert.match(content(tree), /Running/);
  const initialReads = requests.length;
  assert.ok(initialReads >= 1);
  assert.ok(requests.every((request) => request.method === "GET" && request.path === "/backup/status"));

  const reopen = closeOrdinaryAdmission();
  await fireTimer(1_000);
  assert.match(content(tree), /last confirmed/i);
  assert.equal(requests.length, initialReads + 1);

  reopen();
  authoritativeStatus = backupStatus("succeeded");
  await fireTimer(1_000);
  assert.match(content(tree), /Succeeded/);
  assert.equal(requests.length, initialReads + 2);
  assert.ok(requests.every((request) => request.method === "GET"), "status recovery never resubmits backup or restore work");
  ordinaryOperations.open("off");
});

test("retry exhaustion stays explicitly unconfirmed while Refresh status starts a fresh bounded cycle", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  await settle();

  serviceStatus = unavailableStatus;
  for (let failure = 0; failure < 4; failure += 1) await fireTimer(1_000);
  assert.match(content(tree), /Status unavailable/);
  assert.match(content(tree), /Running is the last confirmed backup state, not current confirmation/);
  assert.match(content(tree), /Automatic status retries are paused/);
  assert.equal([...timers.values()].some((timer) => timer.delay === 1_000), false);

  let resolveStatus!: (status: BackupStatus) => void;
  serviceStatus = () => new Promise((resolve) => { resolveStatus = resolve; });
  handler(action("Refresh status"), "onClick")();
  await settle();
  assert.match(content(tree), /last confirmed/i, "refresh does not temporarily present stale Running as current");

  resolveStatus(backupStatus("succeeded"));
  await flush();
  await settle();
  assert.match(content(tree), /Succeeded/);
  assert.ok(requests.every((request) => request.method === "GET"), "refresh only observes status");
  ordinaryOperations.open("off");
});

test("authoritative Running reads reset the consecutive failure budget", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  await settle();

  serviceStatus = unavailableStatus;
  for (let failure = 0; failure < 3; failure += 1) await fireTimer(1_000);
  serviceStatus = async () => authoritativeStatus;
  await fireTimer(1_000);
  assert.doesNotMatch(content(tree), /Status unavailable/);

  serviceStatus = unavailableStatus;
  for (let failure = 0; failure < 3; failure += 1) await fireTimer(1_000);
  assert.ok([...timers.values()].some((timer) => timer.delay === 1_000), "three new consecutive failures still retain one retry");
  authoritativeStatus = backupStatus("succeeded");
  serviceStatus = async () => authoritativeStatus;
  await fireTimer(1_000);
  assert.match(content(tree), /Succeeded/);
  ordinaryOperations.open("off");
});

test("a hung status read times out and its late reply cannot overwrite recovered success", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  await settle();

  let resolveHung!: (status: BackupStatus) => void;
  serviceStatus = () => new Promise((resolve) => { resolveHung = resolve; });
  await fireTimer(1_000);
  assert.ok([...timers.values()].some((timer) => timer.delay === 4_000), "each status read has its own deadline");
  const hungSignal = statusSignals.at(-1);
  assert.ok(hungSignal, "the actual API helper receives the observation abort signal");
  await fireTimer(4_000);
  assert.equal(hungSignal.aborted, true);
  assert.match(content(tree), /request timed out/i);
  assert.match(content(tree), /last confirmed/i);

  serviceStatus = async () => backupStatus("succeeded");
  await fireTimer(1_000);
  assert.match(content(tree), /Succeeded/);
  resolveHung(backupStatus("failed"));
  await flush();
  await settle();
  assert.match(content(tree), /Succeeded/);
  assert.doesNotMatch(content(tree), /Synthetic authoritative failure/);
  ordinaryOperations.open("off");
});

test("initial status loss exhausts truthfully and Refresh status recovers without an operation POST", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  const reopen = closeOrdinaryAdmission();
  await settle();
  for (let failure = 1; failure < 4; failure += 1) await fireTimer(1_000);
  assert.match(content(tree), /no current state has been confirmed/i);
  assert.match(content(tree), /Automatic status retries are paused/);
  assert.equal(action("Run Backup").props.disabled, true);

  reopen();
  authoritativeStatus = backupStatus("idle");
  handler(action("Refresh status"), "onClick")();
  await settle();
  assert.match(content(tree), /Idle/);
  assert.equal(action("Run Backup").props.disabled, false);
  assert.ok(requests.every((request) => request.method === "GET"), "status refresh never submits backup, verification, or restore");
  ordinaryOperations.open("off");
});

test("replacement and unmount fence late replies and stop further observation", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  await settle();

  const reopen = closeOrdinaryAdmission();
  await fireTimer(1_000);
  reopen();
  let resolveOld!: (status: BackupStatus) => void;
  serviceStatus = () => new Promise((resolve) => { resolveOld = resolve; });
  await fireTimer(1_000);
  serviceStatus = async () => backupStatus("succeeded");
  handler(action("Refresh status"), "onClick")();
  await settle();
  assert.match(content(tree), /Succeeded/);
  resolveOld(backupStatus("failed"));
  await flush();
  await settle();
  assert.match(content(tree), /Succeeded/);

  ordinaryOperations.open("off");
  resetHarness();
  ordinaryOperations.open("running");
  await settle();
  let resolveUnmounted!: (status: BackupStatus) => void;
  serviceStatus = () => new Promise((resolve) => { resolveUnmounted = resolve; });
  await fireTimer(1_000);
  unmount();
  resolveUnmounted(backupStatus("failed"));
  await flush();
  assert.equal(timers.size, 0, "unmount aborts request deadlines and future polls");

  resetHarness();
  authoritativeStatus = backupStatus("succeeded");
  await settle();
  assert.match(content(tree), /Succeeded/, "a remount starts a fresh bounded status observation");
  ordinaryOperations.open("off");
});

test("authoritative failure is rendered without retries and status updates preserve the restore selection", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  const first = "zeroOS-data-backup-20260919-120000";
  const selected = "zeroOS-data-backup-20260919-120100";
  authoritativeStatus = backupStatus("running", {
    latestVerifiedBackup: first,
    backups: [
      verifiedCandidate(first),
      verifiedCandidate(selected),
    ],
  });
  for (let round = 0; round < 4; round += 1) {
    await settle();
    if (restoreSelect().props.value === first) break;
  }
  assert.equal(restoreSelect().props.value, first);
  handler(restoreSelect(), "onChange")({ target: { value: selected } });
  await settle();
  assert.equal(restoreSelect().props.value, selected);

  authoritativeStatus = backupStatus("failed", {
    latestVerifiedBackup: first,
    backups: [
      verifiedCandidate(first),
      verifiedCandidate(selected),
    ],
  });
  await fireTimer(1_000);
  assert.match(content(tree), /Failed/);
  assert.match(content(tree), /Synthetic authoritative failure/);
  assert.equal(restoreSelect().props.value, selected);
  assert.equal([...timers.values()].some((timer) => timer.delay === 1_000), false, "authoritative terminal failure ends polling");
  ordinaryOperations.open("off");
});

test("restore-state polling recovers without changing the owner's selected backup", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  const first = "zeroOS-data-backup-20260919-120000";
  const selected = "zeroOS-data-backup-20260919-120100";
  const backups = [
    verifiedCandidate(first),
    verifiedCandidate(selected),
  ];
  authoritativeStatus = backupStatus("idle", {
    latestVerifiedBackup: first,
    backups,
    restore: { ...idleRestore, state: "running", backupName: selected, startedAt: "2026-09-19T12:00:00.000Z" },
  });
  await settle();
  handler(restoreSelect(), "onChange")({ target: { value: selected } });
  await settle();

  const reopen = closeOrdinaryAdmission();
  await fireTimer(1_000);
  assert.match(content(tree), /last confirmed/i);
  reopen();
  authoritativeStatus = backupStatus("idle", {
    latestVerifiedBackup: first,
    backups,
    restore: {
      ...idleRestore,
      state: "succeeded",
      backupName: selected,
      startedAt: "2026-09-19T12:00:00.000Z",
      finishedAt: "2026-09-19T12:01:00.000Z",
      temporaryPath: "/private/tmp/zeroos-restore-s14",
      verification: "passed",
      verificationMessage: "Restore source verified.",
    },
  });
  await fireTimer(1_000);
  assert.match(content(tree), /Succeeded/);
  assert.equal(restoreSelect().props.value, selected);
  assert.match(content(tree), /Restore source verified/);
  ordinaryOperations.open("off");
});
