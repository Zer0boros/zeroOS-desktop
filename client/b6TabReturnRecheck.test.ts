// RB3 Fix B6 (Owner t1084u): switching Chrome tabs back to zeroOS flashed Users & Access, then
// returned to the page. Cause: AppShell's visibilitychange/pageshow handler calls
// pauseStudioContent() (phase 'checking') before revalidating, and the access-recovery gate it then
// rendered has Users & Access as its body; content then re-hydrated behind the same gate. Owner
// (t1095s3612): on a tab return the current page stays rendered while the recheck runs; only a failed
// recheck blocks, immediately. The initial load and a recheck that was not a tab return still block.
// Harness derived from s27MemoryPanel.test.ts (real AppShell and Sidebar, synthetic store and services).
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as ReactActual from "react";

// mock.module needs --experimental-test-module-mocks (validate:safe passes it); the plain
// `npm run test:client` run records a skip here instead of a file-level failure.
const moduleMocksEnabled = typeof (mock as { module?: unknown }).module === "function";
if (!moduleMocksEnabled) {
  test("B6 tab-return recheck harness", { skip: "needs --experimental-test-module-mocks" }, () => {});
} else {
type ElementNode = { type: unknown; props: Record<string, unknown> };
type Effect = () => void | (() => void);
type StateSetter<T> = (next: T | ((current: T) => T)) => void;

const hookState: unknown[] = [];
const effectState = new Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>();
const pendingEffects = new Map<number, Effect>();
let hookCursor = 0;

function useState<T>(initial: T | (() => T)): [T, StateSetter<T>] {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  return [hookState[index] as T, (next) => {
    hookState[index] = typeof next === "function"
      ? (next as (value: T) => T)(hookState[index] as T)
      : next;
  }];
}
function useRef<T>(initial: T) {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = { current: initial };
  return hookState[index] as { current: T };
}
function changed(previous: readonly unknown[] | undefined, next: readonly unknown[] | undefined) {
  return !previous || !next || previous.length !== next.length || next.some((value, index) => !Object.is(value, previous[index]));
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
  const slot = hookState[index] as { deps?: readonly unknown[]; value: T } | undefined;
  if (!slot || changed(slot.deps, deps)) {
    const value = factory();
    hookState[index] = { deps, value };
    return value;
  }
  return slot.value;
}
function useCallback<T extends (...args: never[]) => unknown>(callback: T, deps?: readonly unknown[]): T {
  return useMemo(() => callback, deps);
}
function useSyncExternalStore<T>(_subscribe: (onStoreChange: () => void) => () => void, getSnapshot: () => T): T {
  return getSnapshot();
}

const reactNamed = Object.fromEntries(Object.entries(ReactActual).filter(([name]) => name !== "default"));
const reactDefault = (ReactActual as unknown as { default?: unknown }).default ?? ReactActual;
mock.module("react", {
  exports: {
    ...reactNamed,
    default: reactDefault,
    useCallback,
    useEffect,
    useLayoutEffect: useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
  },
} as unknown as Parameters<typeof mock.module>[1]);

const iconNames = [
  "Activity", "Box", "Brain", "ChevronDown", "ChevronRight", "Clapperboard", "Code2", "Cpu", "Eye",
  "FileText", "FolderKanban", "HeartPulse", "ImageIcon", "LayoutGrid", "MemoryStick", "MessageSquare",
  "MoreHorizontal", "Menu", "Network", "Plus", "Power", "ScrollText", "Search", "Settings2", "Shield", "Square",
  "ShieldCheck", "Sparkles", "Users", "X",
];
mock.module("lucide-react", {
  exports: Object.fromEntries(iconNames.map((name) => [name, name])),
} as unknown as Parameters<typeof mock.module>[1]);

function component(name: string) {
  return function Component(props: Record<string, unknown> = {}) {
    return ReactActual.createElement(name, props, props.children as ReactActual.ReactNode);
  };
}
function ChatPaneFixture() {
  const [draft, setDraft] = useState("unsent owner text");
  const [attachment, setAttachment] = useState("synthetic-attachment.txt");
  return ReactActual.createElement("ChatPane", { draft, attachment, setDraft, setAttachment });
}
function passthrough(props: { children?: ReactActual.ReactNode }) {
  return props.children ?? null;
}
function sheet(props: { open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactActual.ReactNode }) {
  return ReactActual.createElement("Sheet", { open: props.open, onOpenChange: props.onOpenChange }, props.open ? props.children : null);
}

mock.module(new URL("../src/components/ui/sheet.tsx", import.meta.url).href, {
  exports: { Sheet: sheet, SheetContent: component("SheetContent") },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/ui/tooltip.tsx", import.meta.url).href, {
  exports: { TooltipProvider: passthrough },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/ui/button.tsx", import.meta.url).href, {
  exports: { Button: component("button") },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/ui/dialog.tsx", import.meta.url).href, {
  exports: {
    Dialog: ({ open, children }: { open?: boolean; children?: ReactActual.ReactNode }) => open ? children : null,
    DialogContent: component("DialogContent"),
    DialogDescription: component("DialogDescription"),
    DialogTitle: component("DialogTitle"),
  },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/ui/dropdown-menu.tsx", import.meta.url).href, {
  exports: {
    DropdownMenu: passthrough,
    DropdownMenuContent: component("DropdownMenuContent"),
    DropdownMenuItem: component("DropdownMenuItem"),
    DropdownMenuTrigger: passthrough,
  },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/zeroos/Mark.tsx", import.meta.url).href, {
  exports: { Mark: component("Mark") },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("sonner", {
  exports: { Toaster: component("Toaster"), toast: { error: () => {} } },
} as unknown as Parameters<typeof mock.module>[1]);

let storeState: Record<string, unknown>;
let setNavCalls: string[] = [];
function resetStore(access: "user" | "advanced" | "admin" = "user") {
  setNavCalls = [];
  storeState = {
    hydrated: true,
    lifecycle: "ready",
    lifecycleRequest: null,
    nav: "chat",
    access,
    theme: "light",
    capability: "image",
    sending: true,
    currentId: "chat-owner",
    conversations: [],
    projects: [{ id: "project-a", name: "Project A" }],
    workspaces: {
      user: { conversations: [], currentId: "chat-owner" },
      advanced: { conversations: [], currentId: "advanced-chat" },
      admin: { conversations: [], currentId: "admin-chat" },
    },
    settings: { displayName: "Owner" },
    reasoningChats: {},
    reasoningLastActivityAt: 0,
    bootIndex: -1,
    stopIndex: -1,
    recoveryPct: 0,
    residency: {},
    imageAvailable: true,
    setNav: (nav: string) => {
      setNavCalls.push(nav);
      storeState.nav = nav;
    },
    newConversation: () => { throw new Error("a tab return must not create a conversation"); },
    selectConversation: () => { throw new Error("a tab return must not select a conversation"); },
    deleteConversation: () => undefined,
    renameConversation: () => undefined,
    togglePin: () => undefined,
    touchReasoningSession: () => undefined,
    expireReasoningSession: () => undefined,
    clearReasoningSession: () => undefined,
    setHydrated: () => undefined,
    hydrateConversations: async () => true,
    refreshSelectedConversation: async () => {},
    hydrateProjects: async () => undefined,
  };
}
// Zustand's contract: setState notifies subscribers with (next, previous); subscribe returns its unsubscribe (bc85467 AppShell).
const storeListeners = new Set<(next: Record<string, unknown>, previous: Record<string, unknown>) => void>();
const useZeroOS = Object.assign(
  (selector: (state: Record<string, unknown>) => unknown) => selector(storeState),
  {
    getState: () => storeState,
    setState: (patch: Record<string, unknown> | ((state: Record<string, unknown>) => Record<string, unknown>)) => {
      const previous = { ...storeState };
      Object.assign(storeState, typeof patch === "function" ? patch(storeState) : patch);
      for (const listener of storeListeners) listener(storeState, previous);
    },
    subscribe: (listener: (next: Record<string, unknown>, previous: Record<string, unknown>) => void) => {
      storeListeners.add(listener);
      return () => { storeListeners.delete(listener); };
    },
    persist: {
      onFinishHydration: () => () => undefined,
      hasHydrated: () => true,
    },
  },
);
mock.module(new URL("../src/lib/zeroos/store/index.ts", import.meta.url).href, {
  exports: { STOP_STAGES_LIST: ["seal"], conversationHasContent: () => false, useZeroOS },
} as unknown as Parameters<typeof mock.module>[1]);

const readyStatus = {
  lifecycle: "ready",
  bootIndex: -1,
  stopIndex: -1,
  recovery: { progress: 0 },
  runtime: { state: "ready", loaded: true, visionLoaded: false, imageLoaded: false, imageAvailable: true },
};
mock.module(new URL("../src/lib/zeroos/lifecycleApi.ts", import.meta.url).href, {
  exports: { getSupervisorStatus: async () => readyStatus, getRuntimeAvailability: async () => readyStatus },
} as unknown as Parameters<typeof mock.module>[1]);
// Enabled Identity with a controllable access check. pauseStudioContent/publish mirror
// studioAccess.ts (phase 'checking', generation bump, listeners); the server answer is a deferred.
type Phase = "checking" | "allowed" | "reconnecting" | "held" | "no-session" | "unavailable" | "disabled";
let idState = {sessionId:'synthetic',account:'studio', phase: "allowed" as Phase, enabled: true, reachable: true, generation: 1, message: "", admin: true };
const accessListeners = new Set<() => void>();
let pendingCheck: { promise: Promise<void>; resolve: () => void } | null = null;
let nextAnswer: Phase = "allowed";
let checks = 0;
function publishAccess(phase: Phase, message = "") {
  if (idState.phase === phase && idState.message === message) return;
  idState = { ...idState, phase, message, enabled: phase !== "unavailable" ? true : false, generation: idState.generation + 1 };
  accessListeners.forEach((fn) => fn());
}
mock.module(new URL("../src/lib/zeroos/studioAccess.ts", import.meta.url).href, {
  exports: {
    studioAccess: { get: () => idState, subscribe: (fn: () => void) => { accessListeners.add(fn); return () => accessListeners.delete(fn); } },
    studioContentIdentity:(value=idState)=>value.phase==='disabled'?'disabled':['allowed','checking','reconnecting'].includes(value.phase)&&value.enabled?JSON.stringify([value.account,value.sessionId]):null,
    studioContentAllowed: () => idState.phase === "allowed" || idState.phase === "disabled",
    revalidateStudioAccess: () => {
      checks += 1;
      if (idState.phase !== "checking") return Promise.resolve();
      if (!pendingCheck) {
        let resolve!: () => void;
        const promise = new Promise<void>((r) => { resolve = r; }).then(() => { pendingCheck = null; publishAccess(nextAnswer, nextAnswer === "allowed" ? "" : "Sign-in has ended or is absent."); });
        pendingCheck = { promise, resolve };
      }
      return pendingCheck.promise;
    },
    pauseStudioContent: () => { if (idState.enabled) publishAccess("checking", "Rechecking local access…"); },
    observeStudioFetch: () => () => undefined,
  },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/lib/zeroos/runtimeResidency.ts", import.meta.url).href, {
  exports: { residencyFromRuntime: () => ({}) },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/lib/zeroos/sessionApi.ts", import.meta.url).href, {
  exports: { establishSession: async () => undefined },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/lib/zeroos/chatRequest.ts", import.meta.url).href, {
  exports: {
    recoverChatRequest: async () => undefined,
    setObservationEnabled: () => undefined,
    chatRequestView: {
      get: () => ({ active: null, cancelling: false, stopAvailable: false, notice: "", preview: null, previewStale: false, context: null }),
      subscribe: () => () => undefined,
    },
  },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/lib/zeroos/startupHydration.ts", import.meta.url).href, {
  exports: { createStartupHydrationCoordinator: () => ({ transition: (_l: unknown, _k: unknown, run: (lease: () => boolean) => Promise<unknown>) => run(() => true), cancel: () => undefined }) },
} as unknown as Parameters<typeof mock.module>[1]);
const {shouldOpenNewChat:actualStartupChoice}=await import('../src/lib/zeroos/chatNavigation.ts');
let exerciseStartupChoice=false,startupHasBlank=false;
mock.module(new URL("../src/lib/zeroos/chatNavigation.ts", import.meta.url).href, {
  exports: {
    clearNewChatSelection: () => undefined,
    hasNewChatSelectionForAccess: () => startupHasBlank,
    shouldOpenNewChat: (input:Parameters<typeof actualStartupChoice>[0]) => exerciseStartupChoice&&actualStartupChoice(input),
  },
} as unknown as Parameters<typeof mock.module>[1]);

const simpleModules: Array<[string, Record<string, unknown>]> = [
  ["../src/components/zeroos/BootScreen.tsx", { BootScreen: component("BootScreen") }],
  ["../src/components/zeroos/ShutdownScreen.tsx", { ShutdownScreen: component("ShutdownScreen") }],
  ["../src/components/zeroos/LockoutScreen.tsx", { LockoutScreen: component("LockoutScreen") }],
  ["../src/components/zeroos/TopBar.tsx", { TopBar: component("TopBar") }],
  ["../src/components/zeroos/ConversationSaveNotice.tsx", { ConversationSaveNotice: component("ConversationSaveNotice") }],
  ["../src/components/zeroos/ChatPane.tsx", { ChatPane: ChatPaneFixture }],
  ["../src/components/zeroos/RoleSwitcher.tsx", { useLocalMacSeat: () => true, RoleSwitcher: component("RoleSwitcher") }],
  ["../src/components/zeroos/users.tsx", { UsersAccessView: component("UsersAccessView") }],
  ["../src/components/zeroos/BioVault.tsx", { BioVaultView: component("BioVaultView") }],
  ["../src/components/zeroos/workspace.tsx", {
    ActivityView: component("ActivityView"), AgentsView: component("AgentsView"), AssetsView: component("AssetsView"),
    FilesView: component("FilesView"), HistoryView: component("HistoryView"), KnowledgeView: component("KnowledgeView"),
    MemoryView: component("MemoryView"), ModelsView: component("ModelsView"), ProjectsView: component("ProjectsView"),
    SettingsView: component("SettingsView"),
  }],
  ["../src/components/zeroos/admin.tsx", {
    BackupView: component("BackupView"), DiagnosticsView: component("DiagnosticsView"), LogsView: component("LogsView"),
    NetworkView: component("NetworkView"), OverviewView: component("OverviewView"), PermissionsView: component("PermissionsView"),
    PowerView: component("PowerView"), RamPoliceView: component("RamPoliceView"), RecoveryView: component("RecoveryView"),
    SecurityView: component("SecurityView"), StorageView: component("StorageView"), SystemView: component("SystemView"),
  }],
];
for (const [relative, exports] of simpleModules) {
  mock.module(new URL(relative, import.meta.url).href, { exports } as unknown as Parameters<typeof mock.module>[1]);
}

const storage = new Map<string, string>([["zeroos-startup-chat-session", "1"]]);
const listeners = new Map<string, Set<() => void>>();
const on = (type: string, fn: () => void) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(fn); };
const off = (type: string, fn: () => void) => { listeners.get(type)?.delete(fn); };
const fire = (type: string) => { for (const fn of [...(listeners.get(type) ?? [])]) fn(); };
Object.assign(globalThis, {
  window: {
    addEventListener: on,
    removeEventListener: off,
    setInterval: () => 1,
    clearInterval: () => undefined,
    setTimeout,
    clearTimeout,
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    localStorage: { getItem: () => null, setItem: () => undefined },
    performance: { getEntriesByType: () => [] },
  },
  document: {
    visibilityState: "visible",
    documentElement: { dataset: {}, style: { setProperty: () => {} } },
    addEventListener: on,
    removeEventListener: off,
  },
});

const { AppShell } = await import("../src/components/zeroos/AppShell.tsx");
const { conversationDurability } = await import("../src/lib/zeroos/conversationApi.ts");

function content(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(content).join(" ");
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  return content((node as ElementNode).props.children);
}
function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== "object" || !("type" in node)) return node;
  const element = node as ElementNode;
  if (typeof element.type === "function") return expand((element.type as (props: Record<string, unknown>) => unknown)(element.props));
  return { ...element, props: { ...element.props, children: expand(element.props.children) } };
}
function nodes(node: unknown, result: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(node)) {
    node.forEach((child) => nodes(child, result));
    return result;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return result;
  const element = node as ElementNode;
  result.push(element);
  nodes(element.props.children, result);
  return result;
}
function renderTree() {
  hookCursor = 0;
  return expand(AppShell());
}
async function runEffects() {
  const work = [...pendingEffects.entries()];
  pendingEffects.clear();
  for (const [index, effect] of work) {
    effectState.get(index)?.cleanup?.();
    const cleanup = effect();
    const slot = effectState.get(index);
    if (slot) slot.cleanup = typeof cleanup === "function" ? cleanup : undefined;
  }
  for (let round = 0; round < 8; round += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}
function reset(access: "user" | "advanced" | "admin" = "user") {
  for (const slot of effectState.values()) slot.cleanup?.();
  listeners.clear();
  hookState.length = 0;
  effectState.clear();
  pendingEffects.clear();
  hookCursor = 0;
  resetStore(access);
  // This panel regression starts after canonical startup hydration completes.
  conversationDurability.accept(access, {
    schemaVersion: 1, access, revision: 0, conversations: [], currentId: "", savedAt: 1,
  }, conversationDurability.ticket(access));
}
function countType(tree: unknown, type: string) {
  return nodes(tree).filter((node) => node.type === type).length;
}


async function cycle(rounds = 4) {
  const trees: unknown[] = [];
  for (let i = 0; i < rounds; i += 1) { trees.push(renderTree()); await runEffects(); }
  trees.push(renderTree());
  return trees;
}
function startAllowed() {
  idState = {sessionId:"synthetic",account:"studio", phase: "allowed", enabled: true, reachable: true, generation: 1, message: "", admin: true };
  pendingCheck = null; nextAnswer = "allowed"; checks = 0;
  reset("user");
  storeState.nav = "chat";
  storeState.localSeat = true;
}
const shows = (tree: unknown, type: string) => countType(tree, type) > 0;

const doc = () => (globalThis as unknown as { document: { visibilityState: string } }).document;
const sidebarText = (tree: unknown) => nodes(tree).filter((node) => node.type === "aside").map(content).join(" | ");
function tabAway() { doc().visibilityState = "hidden"; fire("visibilitychange"); }
function tabBack(event: "visibilitychange" | "pageshow") { doc().visibilityState = "visible"; fire(event); }
function assertPageKept(trees: unknown[], label: string, sidebar: string) {
  for (const [i, tree] of trees.entries()) {
    assert.ok(shows(tree, "ChatPane"), `${label} ${i}: the current page stays rendered`);
    assert.equal(shows(tree, "UsersAccessView"), false, `${label} ${i}: Users & Access must not flash`);
    assert.doesNotMatch(content(tree), /Content paused|Refreshing your content|Waiting for the local zeroOS service/, `${label} ${i}: no gate, no blank`);
    assert.equal(sidebarText(tree), sidebar, `${label} ${i}: nav and admin items unchanged`);
  }
}
// While the recheck is in flight the kept page is non-interactive with a subtle notice.
const rechecking = (tree: unknown) => nodes(tree).some((node) => node.props["data-access-rechecking"] !== undefined);
const inertParts = (tree: unknown) => nodes(tree).filter((node) => node.props.inert === true);
function assertNonInteractive(tree: unknown, label: string, checking: boolean) {
  assert.equal(rechecking(tree), checking, `${label}: 'Checking access…' shown only while checking`);
  if (checking) assert.match(content(tree), /Checking access…/);
  const inert = inertParts(tree);
  assert.equal(inert.length, checking ? 2 + Number(shows(tree,"SheetContent")) : 0, `${label}: sidebar, page and portal sheet are inert only while checking`);
  if (checking) {
    assert.ok(inert.some((node) => node.type === "aside"), `${label}: sidebar inert`);
    assert.ok(inert.some((node) => nodes(node).some((child) => child.type === "ChatPane")), `${label}: the page itself is inert`);
  }
}

for (const event of ["visibilitychange", "pageshow"] as const) test(`B6 returning to the tab (${event}) keeps the current page rendered while the recheck is pending, then after it is allowed`, async () => {
  startAllowed();
  const mounted = await cycle();
  const ready = mounted.at(-1);
  assert.ok(shows(ready, "ChatPane"), "control: Chat is shown before the tab switch");
  const sidebar = sidebarText(ready);
  assert.match(sidebar, /System/, "control: admin items are listed");

  tabAway();
  assert.equal(idState.phase, "checking", "hiding the tab still pauses content (fetch fence)");
  const hidden = await cycle();
  tabBack(event);
  assert.ok(pendingCheck, "the recheck runs on every return");
  const during = await cycle();
  nextAnswer = "allowed";
  pendingCheck!.resolve();
  await pendingCheck?.promise;
  const after = await cycle(6);
  assert.ok(checks > 0);
  assertPageKept(hidden, "hidden", sidebar);
  assertPageKept(during, "pending recheck", sidebar);
  assertPageKept(after, "after allowed", sidebar);
  for (const [i, tree] of during.entries()) assertNonInteractive(tree, `pending recheck ${i}`, true);
  assertNonInteractive(after.at(-1), "after allowed", false);
  assertNonInteractive(mounted.at(-1), "before the tab switch", false);
  assert.equal(storeState.nav, "chat", "nav never changes");
  assert.deepEqual(setNavCalls, [], "no navigation during the recheck");
  assert.equal(idState.phase, "allowed");
  doc().visibilityState = "visible";
});

test("B6 a return without a prior hide event (single visibilitychange) also keeps the page; focus alone does not revalidate access", async () => {
  startAllowed();
  const ready = (await cycle()).at(-1);
  const sidebar = sidebarText(ready);
  fire("focus");
  assert.equal(idState.phase, "allowed", "focus is not an access event");
  assertPageKept(await cycle(), "focus", sidebar);
  tabBack("visibilitychange");
  assert.ok(pendingCheck);
  assertPageKept(await cycle(), "pending recheck", sidebar);
  pendingCheck!.resolve(); await pendingCheck?.promise;
  assertPageKept(await cycle(6), "after allowed", sidebar);
});

for (const answer of ["no-session", "held", "unavailable"] as const) test(`B6 if the recheck returns ${answer}, content is blocked on the very next render`, async () => {
  startAllowed();
  const sidebar = sidebarText((await cycle()).at(-1));
  tabAway(); tabBack("visibilitychange");
  assertPageKept(await cycle(), "pending recheck", sidebar);
  nextAnswer = answer;
  pendingCheck!.resolve();
  await pendingCheck?.promise;
  assert.equal(idState.phase, answer);
  const first = renderTree();
  assert.equal(shows(first, "ChatPane"), false, "blocked immediately, before any effect runs");
  const trees = [first, ...await cycle(6)];
  for (const tree of trees) assert.equal(shows(tree, "ChatPane"), false, "no content once the recheck failed");
  if (answer === "unavailable") assert.match(content(trees.at(-1)), /Waiting for the local zeroOS service/);
  else {
    assert.match(content(trees.at(-1)), /Content paused/);
    assert.equal(shows(trees.at(-1), "UsersAccessView"), answer === "held", "only an actual hold mounts account review");
    if (answer === "no-session") assert.match(content(trees.at(-1)), /Open zeroOS to restore access/);
  }
  // A real access change back to allowed still blocks until content is verified and re-hydrated.
  publishAccess("allowed");
  assert.equal(shows(renderTree(), "ChatPane"), false, "access restored: blocked until re-verified content is ready");
  assert.ok(shows((await cycle(6)).at(-1), "ChatPane"));
  // Never cached: the next return runs a fresh recheck.
  const before = checks;
  tabAway(); tabBack("visibilitychange");
  assert.ok(checks > before && pendingCheck, "every return rechecks");
  pendingCheck?.resolve(); await pendingCheck?.promise;
  doc().visibilityState = "visible";
});

test("B6 the initial load still blocks until access is verified", async () => {
  startAllowed();
  idState = { ...idState, phase: "checking", message: "Checking local access…" };
  fire("pageshow");
  const trees = await cycle();
  for (const tree of trees) assert.equal(shows(tree, "ChatPane"), false, "no page before the first verified answer");
  publishAccess("allowed");
  assert.ok(shows((await cycle(6)).at(-1), "ChatPane"), "the page opens once allowed");
});

test("B6 a recheck that was not a tab return keeps the existing notice, with a neutral body while checking", async () => {
  startAllowed();
  await cycle();
  // For example the 2 s revalidation failing, or "Check access again": not a tab return.
  publishAccess("checking", "Rechecking local access…");
  const trees = await cycle();
  for (const tree of trees) {
    assert.equal(shows(tree, "ChatPane"), false, "content stays behind the existing recheck screen");
    assert.equal(shows(tree, "UsersAccessView"), false, "while checking the body is neutral, not Users & Access");
  }
  assert.match(content(trees.at(-1)), /Content paused/, "the existing notice and its buttons remain");
  assert.match(content(trees.at(-1)), /Check access again/);
});

test("B6 a hung recheck fails closed after about 10 s: the page is blocked until access is verified again", async () => {
  startAllowed();
  const win = (globalThis as unknown as { window: { setTimeout: unknown; clearTimeout: unknown } }).window;
  const realSetTimeout = win.setTimeout; const realClearTimeout = win.clearTimeout;
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  win.setTimeout = (fn: () => void, ms: number) => { timers.push({ fn, ms, cleared: false }); return timers.length; };
  win.clearTimeout = (id: number) => { if (timers[id - 1]) timers[id - 1].cleared = true; };
  try {
    const sidebar = sidebarText((await cycle()).at(-1));
    tabAway(); tabBack("pageshow");
    assert.ok(pendingCheck, "the recheck is in flight and never answers");
    assertPageKept(await cycle(), "pending recheck", sidebar);
    const deadline = timers.filter((timer) => !timer.cleared && timer.ms >= 8000 && timer.ms <= 12000);
    assert.equal(deadline.length, 1, "one fail-closed deadline of about 10 s");
    assert.equal(deadline[0].ms, 10_000);
    deadline[0].fn();
    assert.equal(idState.phase, "checking", "still no answer");
    const first = renderTree();
    assert.equal(shows(first, "ChatPane"), false, "a hung check blocks on the next render");
    const trees = [first, ...await cycle(6)];
    for (const tree of trees) {
      assert.equal(shows(tree, "ChatPane"), false, "no content while the check hangs");
      assert.equal(shows(tree, "UsersAccessView"), false, "neutral body while checking");
    }
    assert.match(content(trees.at(-1)), /Content paused/);
    nextAnswer = "allowed"; pendingCheck!.resolve(); await pendingCheck?.promise;
    assert.equal(shows(renderTree(), "ChatPane"), false, "a late allowed answer still re-verifies content first");
    assert.ok(shows((await cycle(6)).at(-1), "ChatPane"));
  } finally {
    win.setTimeout = realSetTimeout; win.clearTimeout = realClearTimeout; doc().visibilityState = "visible";
  }
});

test("B6 a recheck that answers in time cancels the fail-closed deadline (no late block)", async () => {
  startAllowed();
  const win = (globalThis as unknown as { window: { setTimeout: unknown; clearTimeout: unknown } }).window;
  const realSetTimeout = win.setTimeout;
  const timers: Array<() => void> = [];
  win.setTimeout = (fn: () => void) => { timers.push(fn); return timers.length; };
  try {
    const sidebar = sidebarText((await cycle()).at(-1));
    tabAway(); tabBack("visibilitychange");
    await cycle();
    pendingCheck!.resolve(); await pendingCheck?.promise;
    assertPageKept(await cycle(6), "after allowed", sidebar);
    for (const fn of timers) fn();
    assertPageKept(await cycle(), "deadline after allowed", sidebar);
  } finally { win.setTimeout = realSetTimeout; doc().visibilityState = "visible"; }
});
test('a different session returned by routine recheck drops the retained page before hydration',async()=>{
 startAllowed();await cycle();tabAway();tabBack('visibilitychange');await cycle();
 idState={...idState,sessionId:'replacement-session'};pendingCheck!.resolve();await pendingCheck?.promise;
 assert.equal(shows(renderTree(),'ChatPane'),false,'old protected page cannot be retained for a new session');
 assert.ok(shows((await cycle(6)).at(-1),'ChatPane'),'new session can render only after its own hydration');
});

test('an open mobile sheet is inert during checking and removed on denial',async()=>{
 startAllowed();await cycle();const top=nodes(renderTree()).find(node=>node.type==='TopBar')!;(top.props.onMenu as ()=>void)();await cycle();assert.ok(shows(renderTree(),'SheetContent'));
 tabAway();tabBack('visibilitychange');await cycle();const sheet=nodes(renderTree()).find(node=>node.type==='SheetContent')!;assert.equal(sheet.props.inert,true);
 nextAnswer='held';pendingCheck!.resolve();await pendingCheck?.promise;assert.equal(shows(renderTree(),'SheetContent'),false);
});

test('actual AppShell startup callback retains same-session reload but opens blank on changed session and copied new-tab markers',async()=>{
 const win=window as unknown as {performance:{getEntriesByType:()=>unknown[]}},previous=win.performance.getEntriesByType;
 exerciseStartupChoice=true;
 try{
  startAllowed();win.performance.getEntriesByType=()=>[{type:'reload'}];storage.set('zeroos-startup-chat-session',JSON.stringify(['studio','synthetic']));
  let opened=0;storeState.newConversation=()=>{opened++;storeState.currentId='new-blank';};
  await cycle();assert.equal(opened,0);assert.equal(storeState.currentId,'chat-owner');
  idState={...idState,sessionId:'replacement',generation:idState.generation+1};await cycle(6);assert.equal(opened,1);assert.equal(storeState.currentId,'new-blank');
  idState={...idState,generation:idState.generation+1};await cycle();assert.equal(opened,1,'same identity recheck does not open another chat');
  for(const [marker,type] of [['1','reload'],[JSON.stringify(['studio','synthetic']),'navigate']]){
   startAllowed();opened=0;storeState.newConversation=()=>{opened++;};storage.set('zeroos-startup-chat-session',marker);win.performance.getEntriesByType=()=>[{type}];await cycle();assert.equal(opened,1);
  }
 }finally{exerciseStartupChoice=false;win.performance.getEntriesByType=previous;}
});

test('actual AppShell defers fresh blank selection until hydration can admit it and never records a refused attempt',async()=>{
 const win=window as unknown as {performance:{getEntriesByType:()=>unknown[]}},previous=win.performance.getEntriesByType;
 let release!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve;});
 exerciseStartupChoice=true;startAllowed();win.performance.getEntriesByType=()=>[{type:'reload'}];storage.set('zeroos-startup-chat-session','1');
 let ready=false,attempts=0;
 storeState.hydrateConversations=async()=>{await pending;ready=true;return true;};
 storeState.newConversation=()=>{attempts++;if(ready)storeState.currentId='new-after-hydration';};
 try{await cycle();assert.equal(attempts,0,'startup must not call a gated newConversation before fresh hydration');assert.equal(storage.get('zeroos-startup-chat-session'),'1');
  release();await cycle(8);assert.equal(attempts,1);assert.equal(storeState.currentId,'new-after-hydration');assert.equal(storage.get('zeroos-startup-chat-session'),JSON.stringify(['studio','synthetic']));
 }finally{release();exerciseStartupChoice=false;win.performance.getEntriesByType=previous;}
});

test('actual AppShell leaves refused startup incomplete and retains a freshly hydrated same-tab blank Imagine',async()=>{
 const win=window as unknown as {performance:{getEntriesByType:()=>unknown[]}},previous=win.performance.getEntriesByType;
 exerciseStartupChoice=true;win.performance.getEntriesByType=()=>[{type:'reload'}];
 try{
  startAllowed();storage.set('zeroos-startup-chat-session','1');storeState.newConversation=()=>{};await cycle();
  assert.equal(storage.get('zeroos-startup-chat-session'),'1','refused navigation cannot mark startup done');assert.equal(shows(renderTree(),'ChatPane'),false);
  storeState.newConversation=()=>{storeState.currentId='accepted-blank';};idState={...idState,generation:idState.generation+1};await cycle();
  assert.equal(storeState.currentId,'accepted-blank');assert.equal(storage.get('zeroos-startup-chat-session'),JSON.stringify(['studio','synthetic']));
  startAllowed();startupHasBlank=true;storage.set('zeroos-startup-chat-session',JSON.stringify(['studio','synthetic']));
  storeState.hydrateConversations=async()=>{storeState.currentId='blank-imagine';storeState.nav='imagine';return true;};
  storeState.newConversation=()=>assert.fail('same-tab blank Imagine must not create ordinary Chat');await cycle();assert.equal(storeState.currentId,'blank-imagine');assert.equal(storeState.nav,'imagine');
 }finally{exerciseStartupChoice=false;startupHasBlank=false;win.performance.getEntriesByType=previous;}
});

test("one System transport failure keeps the page mounted and inert, then recovers in place", async () => {
  startAllowed();
  storeState.nav = "system";
  assert.ok(shows((await cycle()).at(-1), "SystemView"));
  publishAccess("reconnecting", "Reconnecting…");
  for (const tree of await cycle()) {
    assert.ok(shows(tree, "SystemView"), "keep System page mounted after a transport failure");
    assert.match(content(tree), /Reconnecting…/);
    assert.ok(inertParts(tree).some(node => shows(node, "SystemView")));
  }
  publishAccess("allowed");
  for (const tree of await cycle()) assert.ok(shows(tree, "SystemView"), "keep already mounted page while reads are refreshed");
  assert.equal(inertParts(renderTree()).length, 0);
  publishAccess("reconnecting", "Reconnecting…");
  publishAccess("held", "Content ended");
  assert.equal(shows(renderTree(), "SystemView"), false, "an explicit refusal blocks on the first render");
});
}
