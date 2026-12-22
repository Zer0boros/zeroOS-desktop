import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, afterEach, mock } from "node:test";
import * as ReactActual from "react";
import * as LucideActual from "lucide-react";

type ElementNode = { type: unknown; props: Record<string, unknown> };
type Effect = () => void | (() => void);
type StateSetter<T> = (next: T | ((current: T) => T)) => void;
type FixtureOperationKind = "continuity-get" | "memory-get" | "mutation-post" | "other";
type FixtureOperation = {
  id: number;
  kind: FixtureOperationKind;
  method: string;
  pathname: string;
  response: Promise<Response>;
  settlement: Promise<void>;
  settled: boolean;
};

const hookState: unknown[] = [];
const effectState = new Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>();
const pendingEffects = new Map<number, Effect>();
let hookCursor = 0;

function changed(previous: readonly unknown[] | undefined, next: readonly unknown[] | undefined) {
  return !previous || !next || previous.length !== next.length || next.some((value, index) => !Object.is(value, previous[index]));
}
function useState<T>(initial: T | (() => T)): [T, StateSetter<T>] {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  return [hookState[index] as T, (next) => {
    hookState[index] = typeof next === "function" ? (next as (value: T) => T)(hookState[index] as T) : next;
  }];
}
function useRef<T>(initial: T) {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = { current: initial };
  return hookState[index] as { current: T };
}
function useEffect(effect: Effect, deps?: readonly unknown[]) {
  const index = hookCursor++;
  const previous = effectState.get(index);
  if (!previous || changed(previous.deps, deps)) {
    pendingEffects.set(index, effect);
    effectState.set(index, { deps, cleanup: previous?.cleanup });
  }
}
function useMemo<T>(factory: () => T, deps?: readonly unknown[]): T {
  const index = hookCursor++;
  const previous = hookState[index] as { deps?: readonly unknown[]; value: T } | undefined;
  if (!previous || changed(previous.deps, deps)) hookState[index] = { deps, value: factory() };
  return (hookState[index] as { value: T }).value;
}
function useCallback<T extends (...args: never[]) => unknown>(callback: T, deps?: readonly unknown[]): T {
  return useMemo(() => callback, deps);
}

const reactNamed = Object.fromEntries(Object.entries(ReactActual).filter(([name]) => name !== "default"));
const reactDefault = (ReactActual as unknown as { default?: unknown }).default ?? ReactActual;
mock.module("react", {
  exports: { ...reactNamed, default: reactDefault, useCallback, useEffect, useMemo, useRef, useState },
} as unknown as Parameters<typeof mock.module>[1]);

function component(name: string) {
  return function Component(props: Record<string, unknown> = {}) {
    return ReactActual.createElement(name, props, props.children as ReactActual.ReactNode);
  };
}
const passthrough = (props: { children?: ReactActual.ReactNode }) => props.children ?? null;

mock.module("lucide-react", {
  exports: Object.fromEntries(Object.keys(LucideActual).filter((name) => name !== "default").map((name) => [name, name])),
} as unknown as Parameters<typeof mock.module>[1]);

for (const [relative, exports] of [
  ["../src/components/ui/button.tsx", { Button: component("Button") }],
  ["../src/components/ui/input.tsx", { Input: component("Input") }],
  ["../src/components/ui/textarea.tsx", { Textarea: component("Textarea") }],
  ["../src/components/ui/badge.tsx", { Badge: component("Badge") }],
  ["../src/components/ui/switch.tsx", { Switch: component("Switch") }],
  ["../src/components/ui/dialog.tsx", {
    Dialog: ({ open, children }: { open?: boolean; children?: ReactActual.ReactNode }) => open ? children : null,
    DialogContent: component("DialogContent"), DialogDescription: component("DialogDescription"), DialogTitle: component("DialogTitle"),
  }],
  ["../src/components/ui/dropdown-menu.tsx", {
    DropdownMenu: passthrough, DropdownMenuContent: component("DropdownMenuContent"),
    DropdownMenuItem: component("DropdownMenuItem"), DropdownMenuTrigger: passthrough,
  }],
  ["../src/components/zeroos/primitives.tsx", {
    PageHeader: (props: Record<string, unknown>) => ReactActual.createElement("PageHeader", props, props.actions as ReactActual.ReactNode),
    Panel: component("Panel"), Meta: component("Meta"),
  }],
  ["../src/components/zeroos/users.tsx", { OwnAccessView: component("OwnAccessView") }],
  ["../src/components/zeroos/CodingAgentView.tsx", { CodingAgentView: component("CodingAgentView") }],
] as Array<[string, Record<string, unknown>]>) {
  mock.module(new URL(relative, import.meta.url).href, { exports } as unknown as Parameters<typeof mock.module>[1]);
}

for (const [relative, exports] of [
  ["../src/lib/zeroos/knowledgeApi.ts", {
    importKnowledgeFile: async () => undefined, loadKnowledgeLibrary: async () => undefined, reindexKnowledge: async () => undefined,
    removeKnowledgeSource: async () => undefined, setKnowledgeSourceActive: async () => undefined, syncProjectKnowledge: async () => undefined,
  }],
  ["../src/lib/zeroos/ramPoliceApi.ts", { getRamPoliceStatus: async () => undefined }],
  ["../src/lib/zeroos/lifecycleApi.ts", { getSupervisorStatus: async () => undefined, getRuntimeAvailabilityFacts: async () => null }],
  ["../src/lib/zeroos/uiAuthority.ts", { resolveSystemAuthorityPoll: () => undefined, runtimeAuthority: () => undefined }],
  ["../src/lib/zeroos/aiRuntimeApi.ts", { aiRuntimeApi: {} }],
  ["../src/lib/zeroos/assetsApi.ts", {
    assetDownloadUrl: () => "", assetUrl: () => "", deleteAsset: async () => undefined, listAssets: async () => [], listPendingAssetCleanups: async () => [],
    prepareAssetDeletion: async () => undefined, confirmAssetDeletion: async () => undefined,
    AssetRequestError: class AssetRequestError extends Error { status = 409; },
  }],
] as Array<[string, Record<string, unknown>]>) {
  mock.module(new URL(relative, import.meta.url).href, { exports } as unknown as Parameters<typeof mock.module>[1]);
}
mock.module(new URL("../src/lib/zeroos/hardware.ts", import.meta.url).href, { exports: { HARDWARE: {} } } as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/lib/utils.ts", import.meta.url).href, { exports: { cn: (...values: unknown[]) => values.filter(Boolean).join(" ") } } as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/lib/zeroos/store/index.ts", import.meta.url).href, {
  exports: { conversationHasContent: () => false, useZeroOS: (selector: (state: Record<string, unknown>) => unknown) => selector({ conversations: [], currentId: "", projects: [] }) },
} as unknown as Parameters<typeof mock.module>[1]);

const toasts: string[] = [];
mock.module("sonner", { exports: { toast: (message: string) => { toasts.push(message); } } } as unknown as Parameters<typeof mock.module>[1]);

const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-s27-"));
mock.module(new URL("../server/config.ts", import.meta.url).href, {
  exports: { readConfig: async () => ({ dataRoot: root }) },
} as unknown as Parameters<typeof mock.module>[1]);

const { handle: memoryRoute } = await import("../server/routes/memory.ts");
const memoryService = await import("../server/memory.ts");
const { MemoryView } = await import("../src/components/zeroos/workspace.tsx");

const continuity = {
  ok: true, directory: "/synthetic/continuity", conversationArchive: "/synthetic/archive",
  chronicleCount: 2, modelLedgerCount: 3, evolutionCount: 4,
};
let memoryFailure = false;
let continuityFailure = false;
let failMemoryAfterMutation = false;
let hangMemory = false;
let deferredMemory: { promise: Promise<Response>; resolve: (response: Response) => void } | null = null;
let deferredMutation: { promise: Promise<void>; resolve: () => void } | null = null;
let memoryGets = 0;
let mutationPosts = 0;
let memorySignals: AbortSignal[] = [];
let nextOperationId = 1;
const fixtureOperations: FixtureOperation[] = [];
const pendingFixtureOperations = new Map<number, FixtureOperation>();

function operationKind(url: URL, method: string): FixtureOperationKind {
  if (method !== "GET") return "mutation-post";
  if (url.pathname === "/memory") return "memory-get";
  if (url.pathname === "/continuity/status") return "continuity-get";
  return "other";
}

async function performFakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  if (url.pathname === "/continuity/status") {
    if (continuityFailure) return Response.json({ ok: false, error: { message: "synthetic continuity unavailable" } }, { status: 503 });
    return Response.json({ ok: true, data: continuity });
  }
  if (url.pathname === "/memory" && method === "GET") {
    memoryGets += 1;
    if (init?.signal) memorySignals.push(init.signal);
    if (hangMemory) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    }
    if (deferredMemory) return deferredMemory.promise;
    if (memoryFailure || (failMemoryAfterMutation && mutationPosts > 0)) {
      return Response.json({ ok: false, error: { message: "synthetic memory unavailable" } }, { status: 503 });
    }
  }
  if (method !== "GET") {
    mutationPosts += 1;
    if (deferredMutation) await deferredMutation.promise;
  }
  let status = 0;
  let body: unknown;
  const handled = await memoryRoute({
    req: { method } as never,
    res: {} as never,
    url,
    sessionSecret: "s27-test-session",
    sendJson: (_res, responseStatus, responseBody) => { status = responseStatus; body = responseBody; },
    readJson: async () => JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    streamUpload: async () => 0,
  });
  assert.equal(handled, true);
  return Response.json(body, { status });
}

globalThis.fetch = (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const id = nextOperationId++;
  const response = performFakeFetch(input, init);
  const settlement = response.then(() => undefined, () => undefined).finally(() => {
    const pending = pendingFixtureOperations.get(id);
    if (pending) pending.settled = true;
    pendingFixtureOperations.delete(id);
  });
  const operation = { id, kind: operationKind(url, method), method, pathname: url.pathname, response, settlement, settled: false };
  fixtureOperations.push(operation);
  pendingFixtureOperations.set(id, operation);
  return response;
};

function memory(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id, title: `Record ${id}`, body: "Synthetic saved preference.", class: "A", kind: "preference", scope: "personal",
    status: "active", tags: [], createdAt: 1, updatedAt: 1, provenance: { sourceType: "manual", createdBy: "user" }, ...overrides,
  };
}
async function writeMemories(records: unknown[]) {
  const dir = path.join(root, "memory");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "memories.json"), `${JSON.stringify({ schemaVersion: 1, memories: records, savedAt: 1 })}\n`);
}
function resetHooks() {
  assertNoPendingFixtureOperations("resetHooks");
  for (const state of effectState.values()) state.cleanup?.();
  hookState.length = 0;
  effectState.clear();
  pendingEffects.clear();
  hookCursor = 0;
  memoryFailure = false;
  continuityFailure = false;
  failMemoryAfterMutation = false;
  hangMemory = false;
  deferredMemory = null;
  deferredMutation = null;
  memoryGets = 0;
  mutationPosts = 0;
  memorySignals = [];
  toasts.length = 0;
  fixtureOperations.length = 0;
}
let tree: unknown;
function render() {
  hookCursor = 0;
  tree = MemoryView();
}
async function effects() {
  const work = [...pendingEffects.entries()];
  pendingEffects.clear();
  for (const [index, effect] of work) {
    effectState.get(index)?.cleanup?.();
    const cleanup = effect();
    const slot = effectState.get(index);
    if (slot) slot.cleanup = typeof cleanup === "function" ? cleanup : undefined;
  }
}
function operationSummary(operations: FixtureOperation[]) {
  return operations.map((operation) => `${operation.id}:${operation.kind}:${operation.method} ${operation.pathname}`).join(", ");
}
function assertNoPendingFixtureOperations(context: string) {
  const pending = [...pendingFixtureOperations.values()];
  assert.equal(pending.length, 0, `${context} requires zero pending fixture-owned requests; pending: ${operationSummary(pending)}`);
}
function operationStart() {
  return nextOperationId;
}
function operationsFrom(firstId: number) {
  return fixtureOperations.filter((operation) => operation.id >= firstId);
}
async function waitForOperation(firstId: number, predicate: (operation: FixtureOperation) => boolean, description: string) {
  const deadline = Date.now() + 2_000;
  while (true) {
    const operation = operationsFrom(firstId).find(predicate);
    if (operation) return operation;
    assert.ok(Date.now() < deadline, `fixture-owned ${description} must start; observed: ${operationSummary(operationsFrom(firstId))}`);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
async function waitForSettlement(operation: FixtureOperation, description: string) {
  const deadline = Date.now() + 2_000;
  while (!operation.settled) {
    assert.ok(Date.now() < deadline, `fixture-owned ${description} must settle; pending: ${operationSummary([...pendingFixtureOperations.values()])}`);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
async function drainOwnedOperations(firstId: number) {
  const deadline = Date.now() + 2_000;
  while (true) {
    const owned = operationsFrom(firstId);
    const pending = owned.filter((operation) => !operation.settled);
    if (pending.length > 0) {
      assert.ok(Date.now() < deadline, `fixture-owned request chain must settle; pending: ${operationSummary(pending)}`);
      await new Promise<void>((resolve) => setImmediate(resolve));
      continue;
    }
    const observedCount = owned.length;
    await new Promise<void>((resolve) => setImmediate(resolve));
    const afterTurn = operationsFrom(firstId);
    if (afterTurn.length === observedCount && afterTurn.every((operation) => operation.settled)) return afterTurn;
    assert.ok(Date.now() < deadline, `fixture-owned request chain must reach quiescence; observed: ${operationSummary(afterTurn)}`);
  }
}
async function clickAndDrainObservation(label: string) {
  const firstId = operationStart();
  assert.equal(click(action(label)), undefined, `${label} intentionally returns synchronously`);
  await waitForOperation(firstId, (operation) => operation.kind === "memory-get", `${label} Memory GET`);
  return drainOwnedOperations(firstId);
}
async function clickAndDrainMutation(label: string, clicks = 1, followupExpected = true) {
  const control = action(label);
  const firstId = operationStart();
  for (let index = 0; index < clicks; index += 1) {
    assert.equal(click(control), undefined, `${label} intentionally returns synchronously`);
  }
  const mutation = await waitForOperation(firstId, (operation) => operation.kind === "mutation-post", `${label} mutation POST`);
  await waitForSettlement(mutation, `${label} mutation POST`);
  if (followupExpected) {
    await waitForOperation(
      firstId,
      (operation) => operation.kind === "memory-get" && operation.id > mutation.id,
      `${label} follow-up Memory GET`,
    );
  }
  return drainOwnedOperations(firstId);
}
async function settle() {
  const firstId = operationStart();
  render();
  await effects();
  await waitForOperation(firstId, (operation) => operation.kind === "memory-get", "initial Memory GET");
  await waitForOperation(firstId, (operation) => operation.kind === "continuity-get", "initial Continuity GET");
  await drainOwnedOperations(firstId);
  render();
}
function content(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(content).join(" ");
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  return content((node as ElementNode).props.children);
}
function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== "object" || !("type" in node)) return node;
  const item = node as ElementNode;
  if (typeof item.type === "function") return expand((item.type as (props: Record<string, unknown>) => unknown)(item.props));
  return { ...item, props: { ...item.props, children: expand(item.props.children) } };
}
function nodes(node: unknown, result: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(node)) { node.forEach((child) => nodes(child, result)); return result; }
  if (!node || typeof node !== "object" || !("props" in node)) return result;
  const item = node as ElementNode;
  result.push(item);
  nodes(item.props.children, result);
  return result;
}
function viewText() { return content(expand(tree)); }
function findAction(label: string) {
  return nodes(expand(tree)).find((node) => typeof node.props.onClick === "function" && content(node.props.children).trim() === label);
}
function action(label: string) {
  const match = findAction(label);
  assert.ok(match, `action ${label} is rendered`);
  return match;
}
function click(node: ElementNode): unknown {
  assert.equal(typeof node.props.onClick, "function");
  return (node.props.onClick as () => unknown)();
}
function input(placeholder: string) {
  const match = nodes(expand(tree)).find((node) => node.props.placeholder === placeholder);
  assert.ok(match, `input ${placeholder} is rendered`);
  return match;
}

test("rendered mutation stays fixture-owned until its POST and follow-up GET reach quiescence", async () => {
  resetHooks();
  await writeMemories([memory("owned")]);
  await settle();
  let release!: () => void;
  deferredMutation = { promise: new Promise<void>((resolve) => { release = resolve; }), resolve: () => release() };
  const firstId = operationStart();
  assert.equal(click(action("Archive memory")), undefined, "the rendered handler intentionally returns synchronously");
  const mutation = await waitForOperation(firstId, (operation) => operation.kind === "mutation-post", "deferred Archive POST");
  assert.equal(mutation.settled, false);
  assert.equal(pendingFixtureOperations.has(mutation.id), true);
  assert.throws(() => resetHooks(), /requires zero pending fixture-owned requests/);

  deferredMutation.resolve();
  deferredMutation = null;
  await waitForSettlement(mutation, "deferred Archive POST");
  await waitForOperation(
    firstId,
    (operation) => operation.kind === "memory-get" && operation.id > mutation.id,
    "Archive follow-up Memory GET",
  );
  const operations = await drainOwnedOperations(firstId);
  assert.deepEqual(operations.map((operation) => operation.kind), ["mutation-post", "memory-get"]);
  assert.equal(new Set(operations.map((operation) => operation.id)).size, operations.length);
  assertNoPendingFixtureOperations("completed Archive chain");
});

test("initial failure is unavailable without false zero or empty; Retry recovers", async () => {
  resetHooks();
  await writeMemories([memory("kept")]);
  memoryFailure = true;
  render();
  assert.match(viewText(), /Loading Memory/);
  assert.match(viewText(), /No canonical Memory listing has been successfully observed yet/);
  assert.doesNotMatch(viewText(), /most recent successfully read canonical Memory listing/);
  assert.doesNotMatch(viewText(), /Active memory\s*0/);
  await settle();
  assert.match(viewText(), /Memory listing unavailable/);
  assert.match(viewText(), /No canonical Memory listing has been successfully observed yet/);
  assert.doesNotMatch(viewText(), /most recent successfully read canonical Memory listing/);
  assert.doesNotMatch(viewText(), /Active memory\s*0/);
  assert.doesNotMatch(viewText(), /No durable memories yet/);
  memoryFailure = false;
  await clickAndDrainObservation("Retry Memory");
  render();
  assert.match(viewText(), /Record kept/);
  assert.match(viewText(), /Current canonical listing/);
});

test("a successful current empty read is the only current canonical empty-store conclusion", async () => {
  resetHooks();
  await writeMemories([]);
  await settle();
  assert.match(viewText(), /Current canonical listing/);
  assert.match(viewText(), /No durable memories yet/);
  assert.match(viewText(), /successful current canonical read/);
  assert.doesNotMatch(viewText(), /last-confirmed canonical listing was empty/);
});

test("an empty last-confirmed listing stays unavailable after a failed refresh", async () => {
  resetHooks();
  await writeMemories([]);
  await settle();
  memoryFailure = true;
  await clickAndDrainObservation("Refresh Memory");
  render();
  assert.match(viewText(), /Last-confirmed canonical listing/);
  assert.match(viewText(), /Memory listing unavailable/);
  assert.match(viewText(), /last-confirmed canonical listing was empty; current Memory state is unavailable/);
  assert.doesNotMatch(viewText(), /successful current canonical read/);
});

test("Continuity failure is independent from a successful Memory read", async () => {
  resetHooks();
  await writeMemories([memory("kept")]);
  continuityFailure = true;
  await settle();
  assert.match(viewText(), /Record kept/);
  assert.match(viewText(), /Continuity status unavailable/);
  assert.doesNotMatch(viewText(), /Memory listing unavailable/);
});

test("search and archived filtering do not claim an empty canonical store", async () => {
  resetHooks();
  await writeMemories([memory("kept"), memory("archived", { status: "archived" })]);
  await settle();
  (input("Search durable memory…").props.onChange as (event: unknown) => void)({ target: { value: "no match" } });
  render();
  assert.match(viewText(), /No memories match the current search/);
  assert.match(viewText(), /current canonical listing/i);
  assert.doesNotMatch(viewText(), /No durable memories yet/);
  (input("Search durable memory…").props.onChange as (event: unknown) => void)({ target: { value: "" } });
  render();
  assert.match(viewText(), /1\s+archived\s+memory\s+hidden/);
});

test("an archived-only current observation describes the filter rather than an empty store", async () => {
  resetHooks();
  await writeMemories([memory("archived", { status: "archived" })]);
  await settle();
  assert.match(viewText(), /Current canonical listing/);
  assert.match(viewText(), /All canonical memories are archived and hidden/);
  assert.doesNotMatch(viewText(), /No durable memories yet/);
  assert.match(viewText(), /current canonical listing/i);
});

test("later failure retains and truthfully labels the last-confirmed listing", async () => {
  resetHooks();
  await writeMemories([memory("kept")]);
  await settle();
  memoryFailure = true;
  await clickAndDrainObservation("Refresh Memory");
  render();
  assert.match(viewText(), /Record kept/);
  assert.match(viewText(), /Last-confirmed canonical listing/);
  assert.match(viewText(), /Memory listing unavailable/);
  assert.match(viewText(), /Displayed records come from the last successful read and are not current confirmation/);
  assert.doesNotMatch(viewText(), /most recent successfully read canonical Memory listing/);
});

test("archive succeeds once even when the observation refresh fails", async () => {
  resetHooks();
  await writeMemories([memory("kept")]);
  await settle();
  failMemoryAfterMutation = true;
  const operations = await clickAndDrainMutation("Archive memory", 2);
  render();
  assert.deepEqual(operations.map((operation) => operation.kind), ["mutation-post", "memory-get"]);
  assert.equal(mutationPosts, 1);
  assert.equal((await memoryService.listMemories()).memories[0]?.status, "archived");
  assert.deepEqual(toasts, ["Memory archived. Future Memory selections will exclude it; context already captured for a request is unchanged."]);
  assert.match(viewText(), /Last-confirmed canonical listing/);
  assert.match(viewText(), /Memory listing unavailable/);
});

test("archived Memory can be reactivated once through the existing route", async () => {
  resetHooks();
  await writeMemories([memory("archived", {
    status: "archived",
    scope: "project",
    projectId: "project-alpha",
    provenance: { sourceType: "conversation", createdBy: "user", sourceId: "conversation-1" },
  })]);
  await settle();
  assert.match(viewText(), /Reactivate memory/, viewText());
  const operations = await clickAndDrainMutation("Reactivate memory", 2);
  render();
  assert.deepEqual(operations.map((operation) => operation.kind), ["mutation-post", "memory-get"]);
  const updated = (await memoryService.listMemories()).memories[0];
  assert.equal(mutationPosts, 1);
  assert.equal(updated?.status, "active");
  assert.equal(updated?.id, "archived");
  assert.equal(updated?.scope, "project");
  assert.equal(updated?.projectId, "project-alpha");
  assert.deepEqual(updated?.provenance, { sourceType: "conversation", createdBy: "user", sourceId: "conversation-1" });
  assert.ok((updated?.updatedAt ?? 0) > 1);
  assert.match(await memoryService.buildMemoryContext("Synthetic saved preference.", "project-alpha", "identity"), /"memory_id":"archived"/);
  assert.doesNotMatch(await memoryService.buildMemoryContext("Synthetic saved preference.", "project-beta", "identity"), /"memory_id":"archived"/);
  assert.deepEqual(toasts, [
    "Memory reactivated. Future Memory selections may include it under existing scope, ranking and budget rules; context already captured for a request is unchanged.",
  ]);
});

test("Reactivate is offered only for archived records", async () => {
  for (const status of ["active", "candidate", "superseded"] as const) {
    resetHooks();
    await writeMemories([memory(status, { status })]);
    await settle();
    assert.equal(findAction("Reactivate memory"), undefined, `${status} record has no Reactivate action`);
  }
  resetHooks();
  await writeMemories([memory("archived-only", { status: "archived" })]);
  await settle();
  assert.ok(findAction("Reactivate memory"));
});

test("reactivation success remains acknowledged when refresh fails and Retry only observes", async () => {
  resetHooks();
  await writeMemories([memory("personal", { status: "archived" })]);
  await settle();
  failMemoryAfterMutation = true;
  const reactivate = action("Reactivate memory");
  const operations = await clickAndDrainMutation("Reactivate memory", 2);
  render();
  assert.deepEqual(operations.map((operation) => operation.kind), ["mutation-post", "memory-get"]);
  assert.equal(mutationPosts, 1);
  assert.equal((await memoryService.listMemories()).memories[0]?.status, "active");
  assert.deepEqual(toasts, [
    "Memory reactivated. Future Memory selections may include it under existing scope, ranking and budget rules; context already captured for a request is unchanged.",
  ]);
  assert.match(viewText(), /Last-confirmed canonical listing/);
  assert.match(viewText(), /Memory listing unavailable/);
  assert.equal(findAction("Reactivate memory"), undefined, "acknowledged reactivation is not offered again from retained stale data");
  const retainedStart = operationStart();
  assert.equal(click(reactivate), undefined);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(operationStart(), retainedStart, "a retained handler starts no new request");
  assert.equal(mutationPosts, 1, "a retained handler cannot repeat an acknowledged reactivation");

  failMemoryAfterMutation = false;
  await clickAndDrainObservation("Refresh Memory");
  render();
  assert.equal(mutationPosts, 1, "observation Retry does not replay reactivation");
  assert.equal(findAction("Reactivate memory"), undefined);
  assert.ok(findAction("Archive memory"));
  assert.match(await memoryService.buildMemoryContext("Synthetic saved preference.", undefined, "identity"), /"memory_id":"personal"/);
});

test("a missing archived record rejects reactivation without a false success", async () => {
  resetHooks();
  await writeMemories([memory("removed", { status: "archived" })]);
  await settle();
  await writeMemories([]);
  const operations = await clickAndDrainMutation("Reactivate memory", 1, false);
  render();
  assert.deepEqual(operations.map((operation) => operation.kind), ["mutation-post"]);
  assert.equal(mutationPosts, 1);
  assert.deepEqual(toasts, ["Memory record was not found."]);
  assert.equal((await memoryService.listMemories()).memories.length, 0);
});

test("replacement fences a late Memory response", async () => {
  resetHooks();
  await writeMemories([memory("old")]);
  let resolve!: (response: Response) => void;
  deferredMemory = { promise: new Promise<Response>((done) => { resolve = done; }), resolve: (response) => resolve(response) };
  const firstId = operationStart();
  render();
  await effects();
  const deferredOperation = await waitForOperation(firstId, (operation) => operation.kind === "memory-get", "deferred Memory GET");
  deferredMemory = null;
  await writeMemories([memory("new")]);
  await clickAndDrainObservation("Retry Memory");
  assert.equal(memorySignals[0]?.aborted, true, "replacement aborts the superseded bounded read");
  render();
  resolve(Response.json({ ok: true, data: { path: "/late", memories: [memory("old")] } }));
  await waitForSettlement(deferredOperation, "late replacement Memory GET");
  await drainOwnedOperations(firstId);
  render();
  assert.match(viewText(), /Record new/);
  assert.doesNotMatch(viewText(), /Record old/);
  assert.ok(memoryGets >= 2);
});

test("opening and closing the nested Add memory dialog performs no mutation", async () => {
  resetHooks();
  await writeMemories([]);
  await settle();
  click(action("Add memory"));
  render();
  assert.match(viewText(), /Add durable memory/);
  click(action("Cancel"));
  render();
  assert.doesNotMatch(viewText(), /Add durable memory/);
  assert.equal(mutationPosts, 0);
});

test("unmount aborts the active bounded Memory observation", async () => {
  resetHooks();
  await writeMemories([memory("kept")]);
  let resolve!: (response: Response) => void;
  deferredMemory = { promise: new Promise<Response>((done) => { resolve = done; }), resolve: (response) => resolve(response) };
  const firstId = operationStart();
  render();
  await effects();
  const deferredOperation = await waitForOperation(firstId, (operation) => operation.kind === "memory-get", "unmount Memory GET");
  assert.equal(memorySignals.length, 1);
  for (const state of effectState.values()) state.cleanup?.();
  assert.equal(memorySignals[0]?.aborted, true);
  resolve(Response.json({ ok: true, data: { path: "/late", memories: [memory("kept")] } }));
  await waitForSettlement(deferredOperation, "unmounted Memory GET");
  await drainOwnedOperations(firstId);
});

test("a hung Memory request reaches bounded unavailable feedback", async () => {
  resetHooks();
  await writeMemories([memory("kept")]);
  hangMemory = true;
  const originalSetTimeout = globalThis.setTimeout;
  const deadlines: Array<() => void> = [];
  globalThis.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
    if (delay === 8_000 && typeof callback === "function") {
      const run = callback as (...values: unknown[]) => void;
      deadlines.push(() => run(...args));
      return 987_654 as unknown as ReturnType<typeof setTimeout>;
    }
    return originalSetTimeout(() => {
      if (typeof callback === "function") (callback as (...values: unknown[]) => void)(...args);
    }, delay);
  }) as unknown as typeof setTimeout;
  try {
    const firstId = operationStart();
    render();
    await effects();
    await waitForOperation(firstId, (operation) => operation.kind === "memory-get", "hung Memory GET");
    assert.ok(deadlines[0], "bounded Memory read deadline is scheduled first");
    deadlines[0]();
    await drainOwnedOperations(firstId);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
  render();
  assert.match(viewText(), /Memory listing unavailable/);
  assert.match(viewText(), /bounded Memory status read did not complete/);
  assert.doesNotMatch(viewText(), /Active memory\s*0/);
});

afterEach(() => {
  assertNoPendingFixtureOperations("ordinary test end");
});

after(async () => {
  for (const state of effectState.values()) state.cleanup?.();
  assertNoPendingFixtureOperations("suite teardown");
  await memoryService.flushMemoryWrites();
  await fs.rm(root, { recursive: true, force: true });
});
