import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as ReactActual from "react";

type ElementNode = { type: unknown; props: Record<string, unknown> };
type Stage = { name: string; state: string; message: string };
type Status = {
  lifecycle: "ready" | "stopping" | "off" | "recovery";
  shutdownCompletedAt: string | null;
  stopIndex: number;
  stopStages: Stage[];
};

const STAGES = [
  "GATE · Stop new work",
  "DRAIN · Park active tasks",
  "DRAIN · Save state",
  "RELEASE · Flush writes",
  "RELEASE · Close services",
  "RELEASE · Unload models",
  "SEAL · Mark clean shutdown",
] as const;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((next) => { resolve = next; });
  return { promise, resolve };
}

let store: Record<string, unknown>;
const useZeroOS = Object.assign(
  (selector: (state: Record<string, unknown>) => unknown) => selector(store),
  {
    getState: () => store,
    setState: (patch: Record<string, unknown> | ((state: Record<string, unknown>) => Record<string, unknown>)) => {
      Object.assign(store, typeof patch === "function" ? patch(store) : patch);
      renderPending = true;
    },
  },
);

let current: Status;
let transition = deferred();
let stopCount = 0;

mock.module(new URL("../src/lib/zeroos/store/index.ts", import.meta.url).href, {
  exports: { useZeroOS, STOP_HINTS: STAGES.map(() => "Waiting"), STOP_STAGES_LIST: STAGES },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../server/supervisor.ts", import.meta.url).href, {
  exports: {
    stop: () => {
      stopCount += 1;
      current = { ...current, lifecycle: "stopping" };
      return current;
    },
    status: () => current,
    canAcceptAIRequests: () => current.lifecycle === "ready",
    waitForCurrentTransition: () => transition.promise,
    start: () => current,
    restart: async () => current,
    recover: () => current,
    legacyBootstrapStatus: () => ({}),
  },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../server/lifecycleAudit.ts", import.meta.url).href, {
  exports: { lifecycleAudit: { list: async () => [] } },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../server/systemLogs.ts", import.meta.url).href, {
  exports: { systemLogs: { list: async () => [] } },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/zeroos/RoleSwitcher.tsx", import.meta.url).href, {
  exports: { DesignBar: "DesignBar" },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/ui/progress.tsx", import.meta.url).href, {
  exports: { Progress: "Progress" },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("lucide-react", {
  exports: { Check: "Check", Loader2: "Loader2", Power: "Power" },
} as unknown as Parameters<typeof mock.module>[1]);

let now = 0;
let timerId = 0;
let renderPending = false;
let hookCursor = 0;
const timers = new Map<number, { at: number; callback: () => void }>();
const hookState: Array<{ deps?: unknown[]; cleanup?: void | (() => void); value?: unknown }> = [];
const pendingEffects: Array<() => void> = [];

function useState<T>(initial: T | (() => T)): [T, (next: T | ((value: T) => T)) => void] {
  const index = hookCursor++;
  const slot = hookState[index] ??= {};
  if (!("value" in slot)) slot.value = typeof initial === "function" ? (initial as () => T)() : initial;
  return [slot.value as T, (next) => {
    slot.value = typeof next === "function" ? (next as (value: T) => T)(slot.value as T) : next;
    renderPending = true;
  }];
}

function useRef<T>(initial: T): { current: T } {
  const index = hookCursor++;
  const slot = hookState[index] ??= {};
  if (!("value" in slot)) slot.value = { current: initial };
  return slot.value as { current: T };
}

function useEffect(effect: () => void | (() => void), deps: unknown[]) {
  const index = hookCursor++;
  const previous = hookState[index];
  if (!previous?.deps || deps.some((value, depIndex) => value !== previous.deps?.[depIndex])) {
    pendingEffects.push(() => {
      previous?.cleanup?.();
      hookState[index] = { deps, cleanup: effect() };
    });
  }
}

const reactNamed = Object.fromEntries(Object.entries(ReactActual).filter(([name]) => name !== "default"));
const reactDefault = (ReactActual as unknown as { default?: unknown }).default ?? ReactActual;
mock.module("react", {
  exports: { ...reactNamed, default: reactDefault, useEffect, useRef, useState },
} as unknown as Parameters<typeof mock.module>[1]);

Object.assign(globalThis, {
  window: {
    setTimeout: (callback: () => void, delay: number) => {
      const id = ++timerId;
      timers.set(id, { at: now + delay, callback });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
  },
});

const routes = await import("../server/routes/lifecycle.ts");
const requests: Array<{ method: string; path: string; at: number }> = [];
let holdPostDelivery = false;
let remainingStatusFailures = 0;
let dropStatus = false;

globalThis.fetch = (input, init) => new Promise<Response>((resolve, reject) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  requests.push({ method, path: url.pathname + url.search, at: now });
  if (method === "GET" && (dropStatus || remainingStatusFailures > 0)) {
    remainingStatusFailures = Math.max(0, remainingStatusFailures - 1);
    reject(new Error("Synthetic status transport failure"));
    return;
  }
  const handler = method === "GET" ? routes.handleStatus : routes.handleTransitions;
  const context = {
    req: { method },
    res: {},
    url,
    sendJson: (_res: unknown, code: number, body: unknown) => {
      if (method === "POST" && holdPostDelivery) return;
      resolve(Response.json(body, { status: code }));
    },
  };
  Promise.resolve(handler(context as never)).then((handled) => {
    if (!handled) reject(new Error("Unhandled synthetic lifecycle route"));
  }, reject);
});

const { ShutdownScreen } = await import("../src/components/zeroos/ShutdownScreen.tsx");
const { stopSupervisor } = await import("../src/lib/zeroos/lifecycleApi.ts");
let tree: ElementNode;

function render() {
  hookCursor = 0;
  tree = ShutdownScreen() as ElementNode;
  renderPending = false;
  const effects = pendingEffects.splice(0);
  effects.forEach((effect) => effect());
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function settle() {
  for (let index = 0; index < 8; index += 1) {
    await flush();
    if (renderPending) render();
    else break;
  }
}

async function mount() {
  if (store.lifecycleRequest === "stop") store.shutdownHandoff ??= stopSupervisor();
  render();
  await settle();
}

async function advance(ms: number) {
  const end = now + ms;
  for (let guard = 0; guard < 1000; guard += 1) {
    const next = [...timers.entries()]
      .filter(([, timer]) => timer.at <= end)
      .sort((left, right) => left[1].at - right[1].at)[0];
    if (!next) break;
    now = next[1].at;
    timers.delete(next[0]);
    next[1].callback();
    await settle();
  }
  now = end;
  await settle();
}

function content(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(content).join(" ");
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  return content((node as ElementNode).props.children);
}

function elements(node: unknown, result: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(node)) {
    node.forEach((child) => elements(child, result));
    return result;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return result;
  const element = node as ElementNode;
  result.push(element);
  Object.values(element.props).filter((value) => typeof value !== "function")
    .forEach((child) => elements(child, result));
  return result;
}

function stage(index: number) {
  current = {
    ...current,
    lifecycle: "stopping",
    stopIndex: index - 1,
    stopStages: STAGES.map((name, stageIndex) => ({
      name,
      state: stageIndex === 4 && stageIndex < index
        ? "optional"
        : stageIndex < index
          ? "ready"
          : stageIndex === index
            ? "running"
            : "pending",
      message: stageIndex === 4 && stageIndex < index
        ? "No separate managed core-service child processes exist in this development build"
        : "Synthetic stage " + stageIndex,
    })),
  };
}

async function finish(lifecycle: Status["lifecycle"] = "off") {
  current = {
    ...current,
    lifecycle,
    stopIndex: 6,
    shutdownCompletedAt: lifecycle === "off" ? "2026-09-19T12:00:00.000Z" : null,
  };
  transition.resolve();
  await settle();
}

function reset() {
  for (const slot of hookState) slot?.cleanup?.();
  now = 0;
  timerId = 0;
  timers.clear();
  hookState.length = 0;
  pendingEffects.length = 0;
  requests.length = 0;
  renderPending = false;
  hookCursor = 0;
  holdPostDelivery = false;
  remainingStatusFailures = 0;
  dropStatus = false;
  stopCount = 0;
  transition = deferred();
  current = { lifecycle: "ready", shutdownCompletedAt: null, stopIndex: -1, stopStages: [] };
  store = {
    lifecycle: "ready",
    lifecycleRequest: "stop",
    stopIndex: 0,
    capability: "auto",
    reasoningChats: {},
    reasoningLastActivityAt: 0,
    bootIndex: -1,
    residency: {},
  };
}

function unmount() {
  for (const slot of hookState) slot?.cleanup?.();
}

function statusRequestCount() {
  return requests.filter((request) => request.method === "GET").length;
}

test("progress remains observable through the real component API and terminal route while POST waits", async () => {
  reset();
  await mount();
  stage(5);
  await advance(250);

  const progress = elements(tree).find((element) => element.type === "Progress");
  const closeServices = elements(tree).find((element) => element.type === "li" && content(element).includes("RELEASE · Close services"));
  assert.equal(stopCount, 1);
  assert.ok(requests.some((request) => request.method === "GET" && request.path === "/lifecycle/status"));
  assert.equal(progress?.props.value, 71);
  assert.match(content(closeServices), /Not required/);
});

test("responsive status confirms marked OFF while terminal POST delivery remains held", async () => {
  reset();
  holdPostDelivery = true;
  await mount();
  await finish();
  await advance(250);

  assert.equal(stopCount, 1);
  assert.equal(store.lifecycle, "off");
  assert.match(content(tree), /zeroOS has been stopped/);
});

for (const failureCount of [3, 4]) {
  test("status recovers after " + failureCount + " transient errors while terminal POST delivery is held", async () => {
    reset();
    holdPostDelivery = true;
    remainingStatusFailures = failureCount;
    await mount();
    await advance(failureCount * 250);
    assert.equal(statusRequestCount(), failureCount);

    await finish();
    await advance(250);
    assert.equal(store.lifecycle, "off");
    assert.match(content(tree), /zeroOS has been stopped/);

    const settledRequests = statusRequestCount();
    await advance(1000);
    assert.equal(statusRequestCount(), settledRequests, "status requests stop after terminal settlement");
  });
}

test("progress observation resumes after four transient status errors", async () => {
  reset();
  remainingStatusFailures = 4;
  await mount();
  await advance(1000);
  assert.equal(statusRequestCount(), 4);

  stage(5);
  await advance(250);
  const progress = elements(tree).find((element) => element.type === "Progress");
  const closeServices = elements(tree).find((element) => element.type === "li" && content(element).includes("RELEASE · Close services"));
  assert.equal(progress?.props.value, 71);
  assert.match(content(closeServices), /Not required/);
});

test("status recovers RECOVERY after four transient errors", async () => {
  reset();
  holdPostDelivery = true;
  remainingStatusFailures = 4;
  await mount();
  await advance(1000);
  await finish("recovery");
  await advance(250);

  assert.equal(store.lifecycle, "recovery");
  const settledRequests = statusRequestCount();
  await advance(1000);
  assert.equal(statusRequestCount(), settledRequests);
});

test("permanent status failure and held POST expire without further requests", async () => {
  reset();
  holdPostDelivery = true;
  dropStatus = true;
  await mount();
  await advance(90_000);

  assert.notEqual(store.lifecycle, "off");
  assert.match(content(tree), /did not confirm OFF within 90 seconds/i);
  assert.equal(stopCount, 1);
  const expiredRequests = statusRequestCount();
  await advance(1000);
  assert.equal(statusRequestCount(), expiredRequests, "status requests stop after expiry");
});

test("POST-first marked OFF settles once without a later status request", async () => {
  reset();
  await mount();
  await finish();
  assert.equal(store.lifecycle, "off");
  assert.equal(stopCount, 1);

  await advance(1000);
  assert.equal(statusRequestCount(), 0);
});

test("unmount retires observation and ignores later terminal delivery", async () => {
  reset();
  holdPostDelivery = true;
  await mount();
  unmount();
  await advance(1000);
  await finish();

  assert.equal(statusRequestCount(), 0);
  assert.equal(store.lifecycle, "ready");
});
