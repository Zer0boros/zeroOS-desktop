import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const browserStorage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => browserStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void browserStorage.set(key, value),
    removeItem: (key: string) => void browserStorage.delete(key),
  },
});

const {
  conversationHasContent,
  currentConversation,
  migratePersistedBrowserState,
  useZeroOS,
} = await import("../src/lib/zeroos/store/index.ts");
const { hasNewChatSelection, newChatProjectId, setNewChatProjectSelection, setNewChatSelection, shouldOpenNewChat } = await import("../src/lib/zeroos/chatNavigation.ts");

test('startup chat restores only a same-tab same-identity reload; new login and copied new-tab markers start blank',()=>{
 const decide=(identity:string,startupIdentity:string|null,browserReload=true,startupSessionStarted=false)=>shouldOpenNewChat({explicitNewChat:false,startupSessionStarted,browserReload,identity,startupIdentity});
 assert.equal(decide('["person-a","session-new"]','["person-a","session-old"]'),true);
 assert.equal(decide('["person-b","session-new"]','["person-a","session-old"]'),true);
 assert.equal(decide('["person-a","session-new"]','1'),true,'unbound legacy marker cannot restore an authenticated session');
 assert.equal(decide('["person-a","session-new"]','["person-a","session-new"]'),false);
 assert.equal(decide('["person-a","session-new"]','["person-a","session-new"]',false),true,'new tab ignores a copied marker');
 assert.equal(decide('["person-a","session-new"]','["person-a","session-new"]',false,true),false,'same-page access recheck retains its selection');
 assert.equal(decide('disabled','1'),false,'disabled legacy composition remains compatible');
});
const { residencyFromRuntime, residentModelCount } = await import("../src/lib/zeroos/runtimeResidency.ts");

test("an empty New Chat is not eligible for Recents", () => {
  const conversation = { messages: [] };
  assert.equal(conversation.messages.length, 0);
  assert.equal(conversationHasContent(conversation), false);
  assert.equal([conversation].filter(conversationHasContent).length, 0);
});

test("New Chat refresh state is distinct from cold and existing-chat initialization", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };

  assert.equal(hasNewChatSelection(storage), false);
  const conversations = [
    { id: "b", messages: [], title: "B", createdAt: 2, updatedAt: 2 },
    { id: "a", messages: [], title: "A", createdAt: 1, updatedAt: 1 },
  ];
  assert.equal(currentConversation({ conversations, currentId: "" }), undefined);
  assert.equal(currentConversation({ conversations, currentId: "a" })?.id, "a");
  assert.equal(currentConversation({ conversations, currentId: "missing" }), undefined);
  assert.equal(shouldOpenNewChat({ explicitNewChat: false, startupSessionStarted: false, browserReload: false }), true);
  assert.equal(shouldOpenNewChat({ explicitNewChat: false, startupSessionStarted: true, browserReload: true }), false);

  setNewChatSelection(true, storage);
  assert.equal(hasNewChatSelection(storage), true);
  assert.equal(newChatProjectId(storage), undefined);
  assert.equal(shouldOpenNewChat({ explicitNewChat: true, startupSessionStarted: true, browserReload: true }), true);

  setNewChatProjectSelection("project-a", storage);
  assert.equal(hasNewChatSelection(storage), true);
  assert.equal(newChatProjectId(storage), "project-a");

  setNewChatSelection(false, storage);
  assert.equal(hasNewChatSelection(storage), false);
});

test("production store defaults do not seed catalogs or identity rows", () => {
  const state = useZeroOS.getState();
  assert.deepEqual(state.projects, []);
  assert.deepEqual(state.assets, []);
  assert.deepEqual(state.memories, []);
  assert.deepEqual(state.agents, []);
  assert.deepEqual(state.files, []);
  assert.deepEqual(state.activity, []);
  assert.deepEqual(state.conversations, []);
  assert.deepEqual(state.osUsers, []);
});

test("browser migration removes known synthetic rows while preserving unknown rows and preferences", () => {
  const migrated = migratePersistedBrowserState({
    osUsers: [{ id: "u_maya", name: "Demo" }, { id: "legacy-owner", name: "Legacy" }],
    selectedUser: "u_maya",
    nav: "projects",
    settings: { displayName: "Alice" },
    conversations: [
      { id: "u_01", messages: [] },
      { id: "real-chat", messages: [{ id: "m1", role: "user", content: "Keep me" }] },
    ],
  });

  assert.equal("osUsers" in migrated, false);
  assert.equal("selectedUser" in migrated, false);
  assert.deepEqual(migrated.legacyOsUsers, [{ id: "legacy-owner", name: "Legacy" }]);
  assert.equal(migrated.nav, "projects");
  assert.deepEqual(migrated.settings, { displayName: "Alice" });
  assert.deepEqual(migrated.conversations, [
    { id: "real-chat", messages: [{ id: "m1", role: "user", content: "Keep me" }] },
  ]);
});

test("runtime residency reports loaded processes separately from availability", () => {
  const cold = residencyFromRuntime({ loaded: false, visionLoaded: false, imageLoaded: false });
  assert.equal(cold.main, "off");
  assert.equal(cold.vision, "off");
  assert.equal(cold.image, "off");
  assert.equal(residentModelCount({ loaded: false, visionLoaded: false, imageLoaded: false }), 0);

  const optionalLoaded = residencyFromRuntime({ loaded: false, visionLoaded: true, imageLoaded: false });
  assert.equal(optionalLoaded.vision, "hot");
  assert.equal(optionalLoaded.main, "off");
  assert.equal(residentModelCount({ loaded: false, visionLoaded: true, imageLoaded: false }), 1);
});

test("successful OFF screen has no dead restart control", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "src/components/zeroos/ShutdownScreen.tsx"), "utf8");
  assert.match(source, /zero-off-pill[^>]*>OFF<\/p>/);
  assert.match(source, /zeroOS has been stopped\./);
  assert.match(source, /To use zeroOS again, launch zeroOS normally\./);
  assert.doesNotMatch(source, /Start zeroOS again/);
  assert.doesNotMatch(source, /onClick=\{start\}/);
});
