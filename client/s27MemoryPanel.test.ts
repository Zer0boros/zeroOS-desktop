import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as ReactActual from "react";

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
  "FileText", "FolderKanban", "HeartPulse", "ImageIcon", "LayoutGrid", "MemoryStick", "Menu", "MessageSquare",
  "MoreHorizontal", "Network", "Plus", "Power", "ScrollText", "Search", "Settings2", "Shield", "Square",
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
    newConversation: () => { throw new Error("opening Memory must not create a conversation"); },
    selectConversation: () => { throw new Error("opening Memory must not select a conversation"); },
    deleteConversation: () => undefined,
    renameConversation: () => undefined,
    togglePin: () => undefined,
    touchReasoningSession: () => undefined,
    expireReasoningSession: () => undefined,
    clearReasoningSession: () => undefined,
    setHydrated: () => undefined,
    hydrateConversations: async () => undefined,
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
  exports: { STOP_STAGES_LIST: ["seal"], conversationHasContent: (row:{messages:unknown[]}) => row.messages.length>0, useZeroOS },
} as unknown as Parameters<typeof mock.module>[1]);

const readyStatus = {
  lifecycle: "ready",
  bootIndex: -1,
  stopIndex: -1,
  recovery: { progress: 0 },
  runtime: { state: "ready", loaded: true, visionLoaded: false, imageLoaded: false, imageAvailable: true },
};
mock.module(new URL("../src/lib/zeroos/lifecycleApi.ts", import.meta.url).href, {
  exports: { getSupervisorStatus: async () => readyStatus, getRuntimeAvailability: async () => { throw new Error("Disabled Memory fixture must use the existing Supervisor status"); } },
} as unknown as Parameters<typeof mock.module>[1]);
// This suite qualifies the existing disabled-Identity Memory presentation only.
// Enabled admission/recovery uses the separate guarded real-shell fixtures.
mock.module(new URL("../src/lib/zeroos/studioAccess.ts", import.meta.url).href, {
  exports: {
    studioAccess: { get: () => ({phase:"disabled",enabled:false,reachable:true,generation:0,message:""}), subscribe: () => () => undefined },
    studioContentIdentity: () => "disabled", studioContentAllowed: () => true, revalidateStudioAccess: async () => undefined,
    pauseStudioContent: () => undefined, observeStudioFetch: () => () => undefined,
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
  exports: { createStartupHydrationCoordinator: () => ({ transition: async () => undefined, cancel: () => undefined }) },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/lib/zeroos/chatNavigation.ts", import.meta.url).href, {
  exports: {
    clearNewChatSelection: () => undefined,
    hasNewChatSelectionForAccess: () => false,
    shouldOpenNewChat: () => false,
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
Object.assign(globalThis, {
  window: {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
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
    documentElement: { dataset: {}, style: { setProperty: () => {} } },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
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
async function mountReady() {
  renderTree();
  await runEffects();
  const tree = renderTree();
  await runEffects();
  return tree;
}
function reset(access: "user" | "advanced" | "admin" = "user") {
  for (const slot of effectState.values()) slot.cleanup?.();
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
function action(tree: unknown, label: string) {
  const match = nodes(tree).find((node) => typeof node.props.onClick === "function" && content(node.props.children).trim() === label);
  assert.ok(match, `action ${label} is rendered`);
  return match;
}
function click(node: ElementNode): unknown {
  assert.equal(typeof node.props.onClick, "function");
  return (node.props.onClick as () => unknown)();
}
function countType(tree: unknown, type: string) {
  return nodes(tree).filter((node) => node.type === type).length;
}

// RB3 Fix B2 (Owner t1060u): the S27 User drawer is replaced by the full Memory page for every
// level. Rewritten deliberately: User Memory now navigates like Advanced and Admin, opens one
// MemoryView in the main area (no right-side Sheet), and leaves the set, chat and Projects alone.
test("User Memory opens the full Memory page, not a sibling drawer, and keeps the open chat selection", async () => {
  reset("user");
  // The separate Chat entry was removed by the 5 November Owner amendment.
  // Return through the exact saved Recents row; opening Memory itself still changes no selection.
  const row={id:'chat-owner',title:'Existing conversation',experience:'zeroos',createdAt:1,updatedAt:1,messages:[{id:'message',role:'user',content:'Saved conversation',createdAt:1}]};
  storeState.conversations=[row];
  (storeState.workspaces as Record<string,unknown>).user={conversations:[row],currentId:row.id};
  storeState.selectConversation=(id:string)=>{assert.equal(id,row.id);storeState.nav='chat';storeState.currentId=id;};
  let tree = await mountReady();
  const before = {
    access: storeState.access,
    currentId: storeState.currentId,
    projects: storeState.projects,
    workspaces: storeState.workspaces,
  };
  assert.equal(countType(tree, "ChatPane"), 1);
  click(action(tree, "Memory"));
  tree = renderTree();

  assert.deepEqual(setNavCalls, ["memory"]);
  assert.equal(storeState.nav, "memory");
  assert.equal(countType(tree, "MemoryView"), 1, "one reused MemoryView is the page");
  assert.equal(countType(tree, "ChatPane"), 0, "Memory replaces Chat in the main area, like Library and Projects");
  assert.equal(nodes(tree).some((node) => node.type === "Sheet" && countType(node, "MemoryView") > 0), false, "no right-side Memory drawer");
  assert.equal(nodes(tree).some((node) => node.type === "SheetContent" && node.props.side === "right"), false);
  assert.deepEqual({
    access: storeState.access,
    currentId: storeState.currentId,
    projects: storeState.projects,
    workspaces: storeState.workspaces,
  }, before, "opening Memory switches no set, chat or Project");

  click(action(tree, "Existing conversation"));
  tree = renderTree();
  assert.equal(countType(tree, "ChatPane"), 1, "Chat comes back with the same selection");
  assert.equal(countType(tree, "MemoryView"), 0);
  assert.equal(storeState.currentId, before.currentId);
});

test("Advanced and Admin retain full-page Memory navigation", async () => {
  for (const access of ["advanced", "admin"] as const) {
    reset(access);
    let tree = await mountReady();
    click(action(tree, "Memory"));
    tree = renderTree();
    assert.deepEqual(setNavCalls, ["memory"]);
    assert.equal(storeState.nav, "memory");
    assert.equal(countType(tree, "MemoryView"), 1);
    assert.equal(countType(tree, "ChatPane"), 0);
  }
});

test("a lifecycle transition supersedes the User Memory page", async () => {
  reset("user");
  let tree = await mountReady();
  click(action(tree, "Memory"));
  tree = renderTree();
  assert.equal(storeState.nav, "memory");
  assert.equal(countType(tree, "MemoryView"), 1);
  storeState.lifecycleRequest = "stop";
  tree = renderTree();
  assert.equal(countType(tree, "ShutdownScreen"), 1);
  assert.equal(countType(tree, "MemoryView"), 0);
});
