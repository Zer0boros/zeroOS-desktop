// PRODUCT-05 r02/r03 added a "Local workspace" / "Local Chat" set selector on the Mac seat (1fe36d0).
// RB3 Fix B5 (Owner t1082u) removes it entirely. Rewritten deliberately: the guarantees it carried
// stay tested here. Every saved set's chats stay reachable from Recents (opening one switches to its
// set first), saved Recents retain their open set; New chat, Imagine, Library and Memory use the user set
// (Owner t1094u/t1095u), and no
// saved set is moved or deleted. Synthetic, no I/O.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import React from "react";
import { expandPresentation } from "./sharedPresentationTestUtils";
import { useZeroOS } from "../src/lib/zeroos/store";
import { persistOptions } from "../src/lib/zeroos/store/persistence";
import type { Conversation } from "../src/lib/zeroos/types";
import { ChatRow, OWN_CHAT_SET, Sidebar } from "../src/components/zeroos/Sidebar";

type El = React.ReactElement<Record<string, unknown>>;
type State = ReturnType<typeof useZeroOS.getState>;
const src = (path: string) => fs.readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
function nodes(tree: React.ReactNode): El[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(tree)) return [];
  const expanded = expandPresentation(tree);
  if (expanded) return nodes(expanded);
  return [tree, ...nodes(tree.props.children as React.ReactNode)];
}
function text(tree: React.ReactNode): string {
  if (Array.isArray(tree)) return tree.map(text).filter(Boolean).join(" ");
  if (React.isValidElement<{ children?: React.ReactNode }>(tree)) return text(tree.props.children);
  return typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
}
function view<T>(render: () => T): T {
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  internals.H = {
    useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue: () => {}, useEffect: () => {}, useLayoutEffect: () => {},
    useCallback: (fn: unknown) => fn, useEffectEvent: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(), useRef: (v: unknown) => ({ current: v }),
    useState: (initial: unknown) => [typeof initial === "function" ? (initial as () => unknown)() : initial, () => {}],
  };
  try { return render(); } finally { internals.H = previous; }
}
function withState(patch: Partial<State>, run: () => void) {
  const old = useZeroOS.getState();
  try { useZeroOS.setState(patch); run(); } finally { useZeroOS.setState(old, true); }
}
const chat = (id: string, title: string, updatedAt = 1): Conversation => ({ id, title, createdAt: 1, updatedAt,
  messages: [{ id: `${id}-m`, role: "user", content: "hello", createdAt: 1 }] } as unknown as Conversation);
const mine = chat("c-mine", "Saved in Mine", 3);
const adminChat = chat("c-admin", "Saved in Administration", 2);
const advancedChat = chat("c-advanced", "Saved in Advanced", 1);
function partitions(advanced: Conversation[] = []): Partial<State> {
  return {
    access: "user", localSeat: true, nav: "chat", conversations: [mine], currentId: mine.id,
    workspaces: { user: { conversations: [mine], currentId: mine.id }, advanced: { conversations: advanced, currentId: advanced[0]?.id ?? null }, admin: { conversations: [adminChat], currentId: adminChat.id } } as State["workspaces"],
  };
}
const buttons = (tree: El[]) => tree.filter((n) => typeof n.props.onClick === "function");
const fnName = (n: El) => (typeof n.type === "function" ? (n.type as { name?: string }).name : undefined);
const sidebar = () => nodes(view(() => Sidebar({})));
/** Visible sidebar entries in order: buttons rendered directly, NavButton / CollapseHead labels. */
function entries(tree: El[]) {
  return tree.flatMap((n) => {
    if (fnName(n) === "CollapseHead") return [`[${String(n.props.label)}]`];
    if (fnName(n) === "NavButton" || (n.type === "button" && typeof n.props.onClick === "function")
      || (typeof n.type === "object" && typeof n.props.onClick === "function" && text(n.props.children as React.ReactNode).trim() === "New chat"))
      return [text(n.props.children as React.ReactNode).trim()];
    return [];
  }).filter(Boolean);
}

test("B5 the Sidebar renders no Local workspace heading or Local Chat item, on or off the Mac seat", () => {
  assert.equal(fs.existsSync(new URL("../src/components/zeroos/ConversationSetSwitch.tsx", import.meta.url)), false, "the set selector is gone");
  for (const localSeat of [true, false, null]) for (const access of ["user", "advanced", "admin"] as const)
    withState({ ...partitions([advancedChat]), access, localSeat }, () => {
      const tree = sidebar();
      assert.doesNotMatch(text(tree as unknown as React.ReactNode), /Local workspace|Local Chat/i, `${access}/${String(localSeat)}`);
      assert.equal(tree.some((n) => "data-conversation-set" in n.props), false);
    });
  assert.doesNotMatch(src("components/zeroos/Sidebar.tsx"), /ConversationSetSwitch|"Local workspace"|"Local Chat"/);
});

test("B5 Mac seat sidebar order: New chat, Imagine, Search chats, Workspace, System, then Recents", () => {
  withState(partitions([advancedChat]), () => {
    const tree = sidebar();
    const order = entries(tree);
    const at = (label: string) => { const i = order.indexOf(label); assert.ok(i >= 0, `${label} in ${JSON.stringify(order)}`); return i; };
    assert.deepEqual(order.slice(at("New chat"), at("[Workspace]")), ["New chat", "Imagine", "Search chats"]);
    assert.equal(order.includes("Chat"),false,"5 November Owner amendment removes the separate Chat entry");
    for (const item of ["Library", "Projects", "Knowledge", "Memory"]) assert.ok(at(item) > at("[Workspace]") && at(item) < at("[System]"), item);
    const navigation = tree.find((n) => n.props["data-sidebar-section"] === "navigation")!;
    const recents = tree.find((n) => n.props["data-sidebar-section"] === "recents")!;
    assert.ok(tree.indexOf(recents) > tree.indexOf(navigation), "Recents follows the navigation (System included)");
    assert.equal(nodes(navigation).some((n) => n.type === ChatRow), false);
  });
});

test("B5 a chat from each saved set still opens from Recents, switching to its set without moving data", () => {
  for (const target of [mine, adminChat, advancedChat]) withState(partitions([advancedChat]), () => {
    const before = useZeroOS.getState().workspaces;
    const rows = sidebar().filter((n) => n.type === ChatRow);
    assert.deepEqual(rows.map((n) => (n.props.chat as Conversation).id).sort(), [adminChat.id, advancedChat.id, mine.id].sort(), "Recents lists every saved set");
    const row = rows.find((n) => (n.props.chat as Conversation).id === target.id);
    assert.ok(row, target.title);
    (row.props.onOpen as () => void)();
    const after = useZeroOS.getState();
    const set = target === mine ? "user" : target === adminChat ? "admin" : "advanced";
    assert.equal(after.access, set, `${target.title} opens its own set`);
    assert.equal(after.currentId, target.id);
    assert.equal(after.nav, "chat");
    assert.ok(after.conversations.some((c) => c.id === target.id));
    for (const other of ["user", "admin", "advanced"] as const) if (other !== set)
      assert.deepEqual(after.workspaces[other].conversations.map((c) => c.id), before[other].conversations.map((c) => c.id), `${other} set kept, nothing migrated`);
  });
});

test("B5 saved Recents stay in their set; New chat always starts in the user set on this Mac (Owner t1094u)", async () => {
  assert.equal(OWN_CHAT_SET, "user", "the single New chat target set");
  for (const access of ["user", "admin", "advanced"] as const) withState({ ...partitions([advancedChat]), access,
    ...(access === "admin" ? { conversations: [adminChat], currentId: adminChat.id } : access === "advanced" ? { conversations: [advancedChat], currentId: advancedChat.id } : {}), nav: "history" }, () => {
    const chatRow = sidebar().find(n=>n.type===ChatRow&&(n.props.chat as Conversation).id===useZeroOS.getState().currentId);
    assert.ok(chatRow, "the exact saved conversation remains reachable from Recents");
    (chatRow.props.onOpen as () => void)();
    assert.equal(useZeroOS.getState().nav, "chat");
    assert.equal(useZeroOS.getState().access, access, "Chat does not switch the saved set");
    const newChat = buttons(sidebar()).find((n) => text(n.props.children as React.ReactNode).trim() === "New chat");
    assert.ok(newChat);
    (newChat.props.onClick as () => void)();
    const after = useZeroOS.getState();
    assert.equal(after.access, "user", `New chat from the ${access} set starts in the user set`);
    assert.equal(after.nav, "chat");
    const fresh = after.conversations.find((c) => c.id === after.currentId);
    assert.ok(fresh && fresh.id !== mine.id && fresh.messages.length === 0, "a new empty chat is open in the user set");
    assert.ok(after.conversations.some((c) => c.id === mine.id), "the user set keeps its chats");
    assert.ok(after.workspaces.admin.conversations.some((c) => c.id === adminChat.id), "Admin data retained, nothing migrated");
    assert.ok(after.workspaces.advanced.conversations.some((c) => c.id === advancedChat.id), "Advanced data retained, nothing migrated");
    assert.ok(!after.workspaces.admin.conversations.some((c) => c.id === fresh.id) && !after.workspaces.advanced.conversations.some((c) => c.id === fresh.id));
  });
  // Off the Mac seat there is only the open set; New chat does not switch it.
  withState({ ...partitions(), access: "admin", localSeat: false, conversations: [adminChat], currentId: adminChat.id }, () => {
    const newChat = buttons(sidebar()).find((n) => text(n.props.children as React.ReactNode).trim() === "New chat")!;
    (newChat.props.onClick as () => void)();
    assert.equal(useZeroOS.getState().access, "admin", "off the Mac seat New chat stays in the open set");
  });
});

test("B5 on this Mac Imagine, Library and Memory use the user set (one own chat list, Owner t1095u)", () => {
  for (const label of ["Imagine", "Library", "Memory"]) for (const access of ["admin", "advanced"] as const)
    withState({ ...partitions([advancedChat]), access, conversations: access === "admin" ? [adminChat] : [advancedChat],
      currentId: access === "admin" ? adminChat.id : advancedChat.id, nav: "chat" }, () => {
      const target = { Imagine: "imagine", Library: "files", Memory: "memory" }[label];
      const entry = buttons(sidebar()).find((n) => text(n.props.children as React.ReactNode).trim() === label);
      assert.ok(entry, `${label} entry`);
      (entry.props.onClick as () => void)();
      const after = useZeroOS.getState();
      assert.equal(after.access, "user", `${label} from the ${access} set opens in the user set`);
      assert.equal(after.nav, target);
      assert.ok(after.workspaces.admin.conversations.some((c) => c.id === adminChat.id), "Admin data retained");
      assert.ok(after.workspaces.advanced.conversations.some((c) => c.id === advancedChat.id), "Advanced data retained");
    });
  // Off the Mac seat there is only the open set.
  withState({ ...partitions(), access: "advanced", localSeat: false, conversations: [advancedChat], currentId: advancedChat.id }, () => {
    const entry = buttons(sidebar()).find((n) => text(n.props.children as React.ReactNode).trim() === "Library")!;
    (entry.props.onClick as () => void)();
    assert.equal(useZeroOS.getState().access, "advanced");
    assert.equal(useZeroOS.getState().nav, "files");
  });
});

test("05C-r02 M1 identity chip alone in the footer; no role menu or preview returns", () => {
  withState(partitions(), () => {
    const tree = sidebar();
    const profile = tree.find((n) => typeof n.props.className === "string" && (n.props.className as string).includes("zero-profile"));
    assert.ok(profile);
    const kids = React.Children.toArray(profile.props.children as React.ReactNode) as El[];
    assert.deepEqual(kids.map((k) => (k.type as { name?: string }).name), ["RoleSwitcher"]);
  });
  const role = src("components/zeroos/RoleSwitcher.tsx");
  assert.doesNotMatch(role, /DropdownMenu|Preview state|setAccess\("(advanced|admin)"/);
  assert.deepEqual(role.match(/setAccess\([^)]*\)/g), ['setAccess("user")'], "identity chip side only keeps the off-seat fallback");
});

test("05 closeout: rehydrated current Admin and its saved Recents row retain their existing partition", () => {
  const restored = persistOptions.merge!({ access: "admin", nav: "history" }, { ...useZeroOS.getState(), ...partitions([advancedChat]) });
  withState(restored, () => {
    assert.equal(useZeroOS.getState().access, "admin");
    assert.deepEqual(useZeroOS.getState().conversations, [adminChat]);
    const chatRow = sidebar().find(n=>n.type===ChatRow&&(n.props.chat as Conversation).id===useZeroOS.getState().currentId);
    assert.ok(chatRow, "the exact saved conversation remains reachable from Recents");
    (chatRow.props.onOpen as () => void)();
    assert.equal(useZeroOS.getState().nav, "chat");
    assert.equal(useZeroOS.getState().access, "admin", "Chat navigation does not silently redirect writes");
    assert.deepEqual(useZeroOS.getState().conversations, [adminChat]);
  });
});
