import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { migratePersistedBrowserState } from "../src/lib/zeroos/store.ts";

test("Consolidation A migration removes known synthetic identities but preserves unknown legacy rows", () => {
  const migrated = migratePersistedBrowserState({
    osUsers: [
      { id: "u_you", name: "Owner" },
      { id: "u_maya", name: "Maya Chen" },
      { id: "legacy-owner-42", name: "Imported account" },
      { legacy: true },
    ],
    selectedUser: "u_you",
    nav: "projects",
    access: "admin",
    theme: "dark",
    settings: { displayName: "Alice", density: "comfortable" },
    conversations: [
      { id: "u_01", messages: [] },
      { id: "u_99", messages: [{ role: "user", content: "Unknown but real" }] },
      { id: "conversation-real", messages: [{ role: "user", content: "Keep me" }] },
    ],
    workspaces: {
      user: { conversations: [{ id: "a_01" }, { id: "a_99" }], currentId: "a_99" },
    },
    diagnostics: [{ code: "ZEROOS-IMG-120" }, { code: "REAL-1" }],
  });

  assert.equal("osUsers" in migrated, false);
  assert.equal("selectedUser" in migrated, false);
  assert.deepEqual(migrated.legacyOsUsers, [
    { id: "legacy-owner-42", name: "Imported account" },
    { legacy: true },
  ]);
  assert.equal(migrated.nav, "projects");
  assert.equal(migrated.access, "admin");
  assert.equal(migrated.theme, "dark");
  assert.deepEqual(migrated.settings, { displayName: "Alice", density: "comfortable" });
  assert.deepEqual(migrated.conversations, [
    { id: "u_99", messages: [{ role: "user", content: "Unknown but real" }] },
    { id: "conversation-real", messages: [{ role: "user", content: "Keep me" }] },
  ]);
  assert.deepEqual(migrated.workspaces, {
    user: { conversations: [{ id: "a_99" }], currentId: "a_99" },
  });
  assert.deepEqual(migrated.diagnostics, [{ code: "REAL-1" }]);
});

test("Consolidation A keeps production defaults empty and local-owner authority in the Supervisor path", async () => {
  const source = await fs.readFile(new URL("../src/lib/zeroos/store/index.ts", import.meta.url), "utf8");
  const persistence = await fs.readFile(new URL("../src/lib/zeroos/store/persistence.ts", import.meta.url), "utf8");
  const compatibility = await fs.readFile(new URL("../src/lib/zeroos/store.ts", import.meta.url), "utf8");
  const usersSource = await fs.readFile(new URL("../src/components/zeroos/users.tsx", import.meta.url), "utf8");

  assert.match(source, /conversations: \[\]/);
  assert.match(source, /projects: \[\]/);
  assert.match(source, /assets: \[\]/);
  assert.match(source, /memories: \[\]/);
  assert.match(source, /agents: \[\]/);
  assert.match(source, /files: \[\]/);
  assert.match(source, /activity: \[\]/);
  assert.match(source, /diagnostics: \[\]/);
  assert.match(source, /osUsers: \[\]/);
  assert.doesNotMatch(source, /const seedUsers/);
  assert.doesNotMatch(source, /USER_CHATS/);
  assert.doesNotMatch(source, /Maya Chen/);
  assert.doesNotMatch(source, /observability-notes\.md/);
  assert.doesNotMatch(source, /osUsers: s\.osUsers/);
  assert.doesNotMatch(source, /selectedUser: s\.selectedUser/);
  assert.match(persistence, /version: 6/);
  assert.match(persistence, /migrate: \(persistedState\) => migratePersistedBrowserState\(persistedState\)/);
  assert.equal(compatibility.trim(), 'export * from "./store/index";');
  assert.match(usersSource, /getSessionStatus/);
  assert.match(usersSource, /getPermissionStatus/);
  // rb3-r5 v2: users.tsx copy changed in delta-clean A7 (Mac admin naming); the test follows the copy.
  assert.match(usersSource, /Mac admin session/);
});
