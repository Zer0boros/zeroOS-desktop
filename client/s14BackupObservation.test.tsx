import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import test, { mock } from "node:test";
import * as ReactActual from "react";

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

mock.module("recharts", {
  exports: { Area: "Area", AreaChart: "AreaChart", ResponsiveContainer: "ResponsiveContainer" },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("sonner", {
  exports: { toast: { message: () => undefined, success: () => undefined, error: () => undefined } },
} as unknown as Parameters<typeof mock.module>[1]);

const storeState = {
  dataRootInfo: { path: "/private/tmp/zeroos-s14-data", usage: null },
  refreshDataRoot: async () => undefined,
};
const useZeroOS = (selector: (state: typeof storeState) => unknown) => selector(storeState);
mock.module(new URL("../src/lib/zeroos/store/index.ts", import.meta.url).href, {
  exports: { useZeroOS },
} as unknown as Parameters<typeof mock.module>[1]);

let timerId = 0;
const timers = new Map<number, { delay: number; callback: () => void }>();
const browserEvents=new EventTarget();
Object.assign(globalThis, {
  window: {
    addEventListener:browserEvents.addEventListener.bind(browserEvents),removeEventListener:browserEvents.removeEventListener.bind(browserEvents),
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
let serviceStart = async () => ({ accepted: false, status: authoritativeStatus });
let wireFailure: { status: number; code: string } | undefined;
let serviceObservation: (scanId?: string) => Promise<unknown> = () => serviceStatus();
const requests: Array<{ method: string; path: string }> = [];
const statusSignals: Array<AbortSignal | null> = [];
const pendingAdmissions = new Set<Promise<void>>();
const routeFor = (admitted: () => void) => createBackupRoute({
  lifecycle: () => "ready",
  service: {
    status: () => { admitted(); return serviceStatus(); },
    observe: (scanId?: string) => { admitted(); return serviceObservation(scanId) as never; },
    start: () => serviceStart(),
    verify: async () => ({ accepted: false, code: "busy" as const, status: authoritativeStatus, candidate: null }),
    startRestore: async () => ({ accepted: false, code: "conflict" as const, status: authoritativeStatus }),
  },
});

globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  requests.push({ method, path: url.pathname });
  if (url.pathname === "/backup/status") statusSignals.push(init?.signal ?? null);
  if (wireFailure) return Response.json({ ok: false, code: wireFailure.code, error: { message: "Synthetic status unavailable." } }, { status: wireFailure.status });
  let responseStatus = 0;
  let responseBody: unknown;
  let admitted!: () => void;
  const admission = new Promise<void>(resolve => { admitted = resolve; });
  pendingAdmissions.add(admission);
  const finishAdmission = () => { pendingAdmissions.delete(admission); admitted(); };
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
  } finally { finishAdmission(); }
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
  // Actual dispatcher admission performs filesystem reads. Await that boundary,
  // not arbitrary event-loop turns or intentionally hung service responses.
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

async function settleUntil(check: () => boolean, label: string) {
  for (let n = 0; n < 200 && !check(); n++) {
    await new Promise(resolve => setTimeout(resolve, 5));
    await settle();
  }
  assert.ok(check(), label);
}

function hasTimer(delay: number) {
  return [...timers.values()].some((timer) => timer.delay === delay);
}

async function fireTimer(delay: number) {
  const find = () => [...timers.entries()].find(([, timer]) => timer.delay === delay);
  // The next poll is scheduled only after the previous (real) status read lands; poll for it, never fire blind.
  await settleUntil(() => find() !== undefined, `expected a ${delay} ms timer`);
  const next = find();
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
  serviceStart = async () => ({ accepted: false, status: authoritativeStatus });
  wireFailure = undefined;
  serviceObservation = () => serviceStatus();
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
  await settleUntil(() => /Running/.test(content(tree)), "initial running status");
  assert.match(content(tree), /Running/);
  const initialReads = requests.length;
  assert.ok(initialReads >= 1);
  assert.ok(requests.every((request) => request.method === "GET" && request.path === "/backup/status"));

  const reopen = closeOrdinaryAdmission();
  await fireTimer(1_000);
  await settleUntil(() => /last confirmed/i.test(content(tree)), "capture refusal leaves last confirmed");
  assert.match(content(tree), /last confirmed/i);
  assert.equal(requests.length, initialReads + 1);

  reopen();
  authoritativeStatus = backupStatus("succeeded");
  await fireTimer(1_000);
  await settleUntil(() => /Succeeded/.test(content(tree)), "recovered succeeded after admission reopen");
  assert.match(content(tree), /Succeeded/);
  assert.equal(requests.length, initialReads + 2);
  assert.ok(requests.every((request) => request.method === "GET"), "status recovery never resubmits backup or restore work");
  ordinaryOperations.open("off");
});

test("active Backup survives prolonged capture refusal and observes completion without manual refresh", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  await settle();
  await settleUntil(() => requests.length >= 1 && hasTimer(1_000), "initial Running read landed before admission closes");
  const reopen = closeOrdinaryAdmission();
  try {
    for (let poll = 0; poll < 20; poll += 1) {
      await fireTimer(1_000);
      await settleUntil(() => /Running is the last confirmed backup state, not current confirmation/.test(content(tree)), "refusal poll stays last confirmed");
      assert.match(content(tree), /Running is the last confirmed backup state, not current confirmation/);
      assert.doesNotMatch(content(tree), /Automatic status retries are paused/);
      assert.equal(action("Running backup…").props.disabled, true);
    }
    reopen();
    authoritativeStatus = backupStatus("succeeded");
    await fireTimer(1_000);
    await settleUntil(() => /Succeeded/.test(content(tree)), "completion observed without manual refresh");
    assert.match(content(tree), /Succeeded/);
    assert.doesNotMatch(content(tree), /Status unavailable|last confirmed/);
    assert.ok(requests.every(request => request.method === "GET"), "observation must never replay Backup or Restore");
  } finally {
    reopen();
    unmount();
    ordinaryOperations.open("off");
  }
});

test("retry exhaustion stays explicitly unconfirmed while Refresh status starts a fresh bounded cycle", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  await settle();

  wireFailure = { status: 503, code: "SYNTHETIC-UNAVAILABLE" };
  for (let failure = 0; failure < 4; failure += 1) await fireTimer(1_000);
  await settleUntil(() => /Status unavailable/.test(content(tree)) && /Running is the last confirmed backup state, not current confirmation/.test(content(tree)) && /Automatic status retries are paused/.test(content(tree)), "four failures pause retries unconfirmed");
  assert.match(content(tree), /Status unavailable/);
  assert.match(content(tree), /Running is the last confirmed backup state, not current confirmation/);
  assert.match(content(tree), /Automatic status retries are paused/);
  assert.equal([...timers.values()].some((timer) => timer.delay === 1_000), false);

  wireFailure = undefined;
  let resolveStatus!: (status: BackupStatus) => void;
  serviceStatus = () => new Promise((resolve) => { resolveStatus = resolve; });
  handler(action("Refresh status"), "onClick")();
  await settleUntil(() => typeof resolveStatus === "function", "refresh started a hung status read");
  assert.match(content(tree), /last confirmed/i, "refresh does not temporarily present stale Running as current");

  resolveStatus(backupStatus("succeeded"));
  await flush();
  await settleUntil(() => /Succeeded/.test(content(tree)), "refresh lands succeeded");
  assert.match(content(tree), /Succeeded/);
  assert.ok(requests.every((request) => request.method === "GET"), "refresh only observes status");
  ordinaryOperations.open("off");
});

test("authoritative Running reads reset the consecutive failure budget", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  await settle();

  wireFailure = { status: 503, code: "SYNTHETIC-UNAVAILABLE" };
  for (let failure = 0; failure < 3; failure += 1) await fireTimer(1_000);
  wireFailure = undefined;
  authoritativeStatus = backupStatus("running");
  await fireTimer(1_000);
  await settleUntil(() => !/Status unavailable/.test(content(tree)), "authoritative Running read clears unavailable");
  assert.doesNotMatch(content(tree), /Status unavailable/);

  wireFailure = { status: 503, code: "SYNTHETIC-UNAVAILABLE" };
  for (let failure = 0; failure < 3; failure += 1) await fireTimer(1_000);
  await settleUntil(() => [...timers.values()].some((timer) => timer.delay === 1_000), "three new consecutive failures still retain one retry");
  assert.ok([...timers.values()].some((timer) => timer.delay === 1_000), "three new consecutive failures still retain one retry");
  wireFailure = undefined;
  authoritativeStatus = backupStatus("succeeded");
  await fireTimer(1_000);
  await settleUntil(() => /Succeeded/.test(content(tree)), "succeeded after failure-budget reset");
  assert.match(content(tree), /Succeeded/);
  ordinaryOperations.open("off");
});

test("accepted Backup starts observation through immediate prolonged refusal without a Running GET", async () => {
  resetHarness();ordinaryOperations.open("running");
  authoritativeStatus = backupStatus("idle");
  await settle();
  let reopen: (() => void) | undefined;
  serviceStart = async () => {
    reopen = closeOrdinaryAdmission();
    return { accepted: true, status: backupStatus("running") };
  };
  try {
    await handler(action("Run Backup"), "onClick")();await settle();
    for (let n = 0; n < 8; n++) await fireTimer(1_000);
    await settleUntil(() => /Running is the last confirmed backup state/.test(content(tree)), "accepted backup stays last confirmed through refusal");
    assert.doesNotMatch(content(tree), /Automatic status retries are paused/);
    assert.match(content(tree), /Running is the last confirmed backup state/);
    reopen!();authoritativeStatus = backupStatus("succeeded");
    await fireTimer(1_000);
    await settleUntil(() => /Succeeded/.test(content(tree)), "succeeded after admission reopen following accepted backup");
    assert.match(content(tree), /Succeeded/);
    assert.equal(requests.filter(r => r.method === "POST").length, 1);
    assert.equal(requests.find(r => r.method === "POST")?.path, "/backup/start");
  } finally { reopen?.();unmount();ordinaryOperations.open("off"); }
});

test("known admission refusals do not reset preceding genuine status failures", async () => {
  resetHarness();ordinaryOperations.open("running");await settle();
  wireFailure = { status: 503, code: "SYNTHETIC-UNAVAILABLE" };
  for (let n = 0; n < 3; n++) await fireTimer(1_000);
  wireFailure = undefined;
  const reopen = closeOrdinaryAdmission();
  try {
    for (let n = 0; n < 8; n++) await fireTimer(1_000);
    await settleUntil(() => hasTimer(1_000), "eighth refused poll landed and scheduled the next retry");
    assert.doesNotMatch(content(tree), /Automatic status retries are paused/);
    reopen();wireFailure = { status: 503, code: "SYNTHETIC-UNAVAILABLE" };
    await fireTimer(1_000);
    await settleUntil(() => /Automatic status retries are paused/.test(content(tree)), "fourth genuine failure pauses retries");
    assert.match(content(tree), /Automatic status retries are paused/);
    assert.equal(timers.size, 0);
  } finally { reopen();unmount();ordinaryOperations.open("off"); }
});

for (const state of ["idle", "succeeded", "failed"] as const) test(`known refusal after ${state} keeps bounded exhaustion`, async () => {
  resetHarness();ordinaryOperations.open("running");
  authoritativeStatus = backupStatus(state);
  serviceObservation = async () => observation(authoritativeStatus, "checked");
  await settle();
  const reopen = closeOrdinaryAdmission();
  try {
    handler(action("Refresh status"), "onClick")();await settle();
    for (let n = 1; n < 4; n++) await fireTimer(1_000);
    await settleUntil(() => /Automatic status retries are paused/.test(content(tree)), "bounded exhaustion after known refusal");
    assert.match(content(tree), /Automatic status retries are paused/);
    assert.equal(timers.size, 0);
  } finally { reopen();unmount();ordinaryOperations.open("off"); }
});

for (const failure of [
  { status: 409, code: "ZEROOS-DATA-ROOT-MOVE-CONFLICT" },
  { status: 403, code: "ZEROOS-ORDINARY-ADMISSION-CLOSED" },
]) test(`active operation does not exempt ${failure.status}/${failure.code}`, async () => {
  resetHarness();ordinaryOperations.open("running");await settle();
  wireFailure = failure;
  for (let n = 0; n < 4; n++) await fireTimer(1_000);
  await settleUntil(() => /Automatic status retries are paused/.test(content(tree)), "known admission error still exhausts retries");
  assert.match(content(tree), /Automatic status retries are paused/);
  assert.equal(timers.size, 0);
  unmount();ordinaryOperations.open("off");
});

test("unmount retires prolonged capture observation with no further requests", async () => {
  resetHarness();ordinaryOperations.open("running");await settle();
  await settleUntil(() => requests.length >= 1 && hasTimer(1_000), "initial Running read landed before admission closes");
  const reopen = closeOrdinaryAdmission();
  try {
    for (let n = 0; n < 8; n++) await fireTimer(1_000);
    await settleUntil(() => hasTimer(1_000), "eighth refused poll landed and scheduled the next poll");
    const reads = requests.length;
    unmount();reopen();await flush();
    assert.equal(timers.size, 0);
    assert.equal(requests.length, reads);
    assert.ok(requests.every(r => r.method === "GET"));
  } finally { reopen();ordinaryOperations.open("off"); }
});

test("a hung status read times out and its late reply cannot overwrite recovered success", async () => {
  resetHarness();
  ordinaryOperations.open("running");
  await settle();

  let resolveHung!: (status: BackupStatus) => void;
  serviceStatus = () => new Promise((resolve) => { resolveHung = resolve; });
  await fireTimer(1_000);
  await settleUntil(() => [...timers.values()].some((timer) => timer.delay === 4_000) && statusSignals.length > 0, "each status read has its own deadline");
  assert.ok([...timers.values()].some((timer) => timer.delay === 4_000), "each status read has its own deadline");
  const hungSignal = statusSignals.at(-1);
  assert.ok(hungSignal, "the actual API helper receives the observation abort signal");
  await fireTimer(4_000);
  assert.equal(hungSignal.aborted, true);
  await settleUntil(() => /request timed out/i.test(content(tree)) && /last confirmed/i.test(content(tree)), "deadline surfaces timeout and last confirmed");
  assert.match(content(tree), /request timed out/i);
  assert.match(content(tree), /last confirmed/i);

  serviceStatus = async () => backupStatus("succeeded");
  await fireTimer(1_000);
  await settleUntil(() => /Succeeded/.test(content(tree)), "poll after timeout lands succeeded");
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
  await settleUntil(() => /no current state has been confirmed/i.test(content(tree)) && /Automatic status retries are paused/.test(content(tree)), "initial loss exhausts unconfirmed");
  assert.match(content(tree), /no current state has been confirmed/i);
  assert.match(content(tree), /Automatic status retries are paused/);
  assert.equal(action("Run Backup").props.disabled, true);

  reopen();
  authoritativeStatus = backupStatus("idle");
  handler(action("Refresh status"), "onClick")();
  await settleUntil(() => /Idle/.test(content(tree)) && action("Run Backup").props.disabled === false, "refresh recovers idle and enables Run Backup");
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
  await settleUntil(() => /Succeeded/.test(content(tree)), "replacement refresh lands succeeded");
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
  await settleUntil(() => /Succeeded/.test(content(tree)), "a remount starts a fresh bounded status observation");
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
  await settle();
  await settleUntil(() => restoreSelect().props.value === first, "initial restore selection");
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
  await settleUntil(() => /Failed/.test(content(tree)) && /Synthetic authoritative failure/.test(content(tree)), "authoritative failure is rendered");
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
  await settleUntil(() => requests.length >= 1 && hasTimer(1_000), "initial restore-state read landed before admission closes");

  const reopen = closeOrdinaryAdmission();
  await fireTimer(1_000);
  await settleUntil(() => /last confirmed/i.test(content(tree)), "restore-state refusal leaves last confirmed");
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
  await settleUntil(() => /Succeeded/.test(content(tree)) && /Restore source verified/.test(content(tree)) && restoreSelect().props.value === selected, "restore-state poll recovers succeeded and keeps selection");
  assert.match(content(tree), /Succeeded/);
  assert.equal(restoreSelect().props.value, selected);
  assert.match(content(tree), /Restore source verified/);
  ordinaryOperations.open("off");
});

const fs = await import('node:fs/promises');
const os = await import('node:os');
const path = await import('node:path');
const {createBackupService}=await import("../server/backup.ts");
const {inspectBackupArtifact}=await import("../server/backupArtifactIdentity.ts");
const {OrdinaryOperations}=await import("../server/ordinaryOperations.ts");
async function eventually(check:()=>boolean,label:string){
 for(let n=0;n<200&&!check();n++)await new Promise(resolve=>setTimeout(resolve,5));
 assert.ok(check(),label);
}
async function actualFixture(count:number,slow:()=>Promise<void>){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'s14-status-proof-'));
 const home=path.join(root,'home'),repo=path.join(root,'repo'),stateFile=path.join(root,'backup-status.json');
 await fs.mkdir(path.join(home,'Desktop'),{recursive:true});await fs.mkdir(path.join(repo,'scripts'),{recursive:true});
 for(const name of ['backup-zeroos-data.sh','verify-zeroos-data-backup.sh','restore-zeroos-data.sh'])await fs.writeFile(path.join(repo,'scripts',name),'synthetic\n');
 for(let i=0;i<count;i++){
  const folder=path.join(home,'Desktop',`zeroOS-data-backup-20261105-1200${String(i).padStart(2,'0')}`);
  await fs.mkdir(path.join(folder,'ZeroOS'),{recursive:true});
  await fs.writeFile(path.join(folder,'ZeroOS','payload.txt'),'synthetic');
  await fs.writeFile(path.join(folder,'MANIFEST.sha256'),`${'a'.repeat(64)}  ZeroOS/payload.txt\n`);
  await fs.writeFile(path.join(folder,'BACKUP-INFO.txt'),'zeroOS data backup\ncreatedAt=2026-11-05T12:00:00.000Z\n');
 }
 await fs.writeFile(stateFile,JSON.stringify(backupStatus('succeeded')));
 const operations=new OrdinaryOperations();operations.open('running');
 const metrics={started:0,completed:0,active:0,maxActive:0,runnerCalls:0};
 const service=createBackupService({homeDir:home,repoRoot:repo,stateFile,operationCoordinator:operations,
  acquireRootLease:()=>()=>undefined,flushPersistentWrites:async()=>undefined,
  runner:async()=>{metrics.runnerCalls++;throw Error('No backup/verify/restore execution allowed');},
  inspectArtifact:async(p:string)=>{assert.ok(p.startsWith(root+'/'));metrics.started++;metrics.active++;metrics.maxActive=Math.max(metrics.maxActive,metrics.active);try{await slow();return await inspectBackupArtifact(p);}finally{metrics.active--;metrics.completed++;}}
 });
 return{root,service,metrics,operations,cleanup:()=>fs.rm(root,{recursive:true,force:true})};
}


test('slow real catalogue leaves succeeded operation observable and shares one scan across Refresh and remount', async () => {
  resetHarness(); ordinaryOperations.open('running');
  let release!: () => void; const barrier = new Promise<void>(resolve => { release = resolve; });
  const f = await actualFixture(1, () => barrier);
  serviceStatus = () => f.service.status() as Promise<BackupStatus>;
  serviceObservation = (id) => (f.service as unknown as {observe(id?: string): Promise<unknown>}).observe(id);
  try {
    await settle(); await eventually(() => f.metrics.started === 1, 'real inspection entered');
    await settleUntil(() => /Succeeded/.test(content(tree)) && /Checking backups/i.test(content(tree)), 'operation state is not blocked by catalogue inspection');
    assert.match(content(tree), /Succeeded/, 'operation state is not blocked by catalogue inspection');
    assert.match(content(tree), /Checking backups/i);
    assert.equal(action('Run Backup').props.disabled,true,'catalogue work must settle before starting a capture');
    await handler(action('Run Backup'),'onClick')();await settle();
    assert.equal(requests.some(request=>request.method==='POST'),false,'disabled pending action does not submit');
    for (let n = 0; n < 5; n++) await fireTimer(1_000);
    assert.equal(f.metrics.started, 1);
    handler(action('Refresh status'), 'onClick')(); await settle();
    unmount(); await settle();
    assert.equal(f.metrics.started, 1); assert.equal(f.metrics.maxActive, 1);
    assert.equal(action('Review restore').props.disabled, true);
    release(); await eventually(() => f.metrics.completed === 1, 'inspection completed');
    await fireTimer(1_000);
    await settleUntil(() => /Backups checked/.test(content(tree)) && action('Run Backup').props.disabled === false, 'completed catalogue shows Backups checked');
    assert.match(content(tree), /Backups checked/);
    assert.equal(action('Run Backup').props.disabled,false,'settled catalogue permits the normal explicit action');
    assert.equal(f.metrics.started, 1, 'poll retrieves the same completed scan');
    assert.equal(f.metrics.runnerCalls, 0);
    assert.ok(requests.every(r => r.method === 'GET' && r.path === '/backup/status'));
  } finally { release(); unmount(); await eventually(() => !f.operations.hasWork(), "scan lease released"); await f.cleanup(); }
});

function observation(status: BackupStatus, state: "pending" | "checked" | "failed") {
  const {available, startedAt, finishedAt, capturedAt, backupName, error, restore} = status;
  return {observationVersion:1, operation:{available,state:status.state,startedAt,finishedAt,capturedAt,backupName,error,restore},
    catalog:{state,scanId:state === "pending" ? "a".repeat(32) : "b".repeat(32), checkedAt:state === "checked" ? "2026-11-05T12:00:00.000Z" : null,
      message:state === "failed" ? "Refresh status to check backups again." : null,
      backups:state === "checked" ? status.backups : [],latestVerifiedBackup:state === "checked" ? status.latestVerifiedBackup : null,
      verification:state === "checked" ? status.verification : "not-run",verificationMessage:null,verifiedAt:null}};
}

test('pending, failed and changed catalogues refuse both stale Review and final Apply handlers',async()=>{
  resetHarness();ordinaryOperations.open('running');
  const first='zeroOS-data-backup-20261105-120000',second='zeroOS-data-backup-20261105-120001';
  authoritativeStatus=backupStatus('succeeded',{latestVerifiedBackup:first,backups:[verifiedCandidate(first)]});
  let next=observation(authoritativeStatus,'checked'); serviceObservation=async()=>next;
  await settle();await settleUntil(()=>action('Review restore').props.disabled===false,'checked restore selection');assert.equal(action('Review restore').props.disabled,false);
  handler(action('Review restore'),'onClick')();await settle();
  await settleUntil(()=>action('Restore to temporary folder').props.disabled===false,'review of checked catalogue enables Restore');
  assert.equal(action('Restore to temporary folder').props.disabled,false);
  for(const state of ['pending','failed','checked'] as const){
    next=observation({...authoritativeStatus,backups:[verifiedCandidate(second)],latestVerifiedBackup:null},state);
    // Retain an explicit Owner choice even if another verified backup appears.
    handler(restoreSelect(),'onChange')({target:{value:first}});
    handler(action('Refresh status'),'onClick')();await settle();
    await settleUntil(() => restoreSelect().props.value === first && action('Review restore').props.disabled === true && action('Restore to temporary folder').props.disabled === true, 'refresh of pending/failed/changed catalogue disables stale restore actions');
    assert.equal(restoreSelect().props.value,first);
    assert.equal(action('Review restore').props.disabled,true);assert.equal(action('Restore to temporary folder').props.disabled,true);
    handler(action('Review restore'),'onClick')();await handler(action('Restore to temporary folder'),'onClick')();await settle();
    assert.equal(requests.some(request=>request.method==='POST'),false);
  }
  unmount();
});

test('four timed-out observation responses, Refresh and remount retain one real scan and fence late transport replies',async()=>{
  resetHarness();ordinaryOperations.open('running');
  const scan=barrierForUi(),transport=barrierForUi(); const f=await actualFixture(1,()=>scan.promise);
  let holdTransport=true;const pending:Promise<unknown>[]=[];
  serviceObservation=(id)=>{const request=(async()=>{const value=await f.service.observe(id);if(holdTransport)await transport.promise;return value;})();pending.push(request);return request;};
  try{
    await settle();await eventually(()=>f.metrics.started===1,'scan entered');
    for(let n=0;n<4;n++){await fireTimer(4000);if(n<3)await fireTimer(1000);}
    await settleUntil(()=>/Automatic status retries are paused/.test(content(tree)),'four timed-out observations pause retries');
    assert.match(content(tree),/Automatic status retries are paused/);assert.equal(f.metrics.started,1);
    holdTransport=false;handler(action('Refresh status'),'onClick')();
    await settleUntil(()=>/Succeeded/.test(content(tree))&&/Checking backups/.test(content(tree)),'refresh lands succeeded while catalogue is still checking');
    assert.match(content(tree),/Succeeded/);assert.match(content(tree),/Checking backups/);
    unmount();await settle();assert.equal(f.metrics.started,1);
    transport.release();await Promise.all(pending);await settle();
    await settleUntil(()=>/Checking backups/.test(content(tree)),'late transport replies leave catalogue checking');
    assert.match(content(tree),/Checking backups/);scan.release();await eventually(()=>f.metrics.completed===1,'scan completed');await fireTimer(1000);
    await settleUntil(()=>/Backups checked/.test(content(tree)),'completed scan shows Backups checked');
    assert.match(content(tree),/Backups checked/);assert.equal(f.metrics.maxActive,1);assert.equal(f.metrics.started,1);assert.equal(f.metrics.runnerCalls,0);
  }finally{scan.release();transport.release();await Promise.allSettled(pending);unmount();await eventually(()=>!f.operations.hasWork(),"scan lease released");await f.cleanup();}
});
function barrierForUi(){let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});return {promise,release};}
