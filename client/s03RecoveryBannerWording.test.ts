import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SaveNotice } from "../src/components/zeroos/ConversationSaveNotice";
import { ConversationDurability, type SaveState, type WorkspacePayload } from "../src/lib/zeroos/conversationDurability";
import type { Conversation } from "../src/lib/zeroos/types";

const recoveryKey = "zeroos-chat-recovery-user";
const conversation: Conversation = {
  id: "chat", title: "Chat", createdAt: 1, updatedAt: 1,
  messages: [{ id: "question", role: "user", content: "Question", createdAt: 1 }],
};
const workspace = (): WorkspacePayload => ({
  schemaVersion: 1, access: "user", revision: 1, currentId: "chat",
  conversations: [conversation], savedAt: 1,
});
const candidate = { conversations: [conversation], currentId: "chat", baseRevision: 1 };

function storage(raw?: string) {
  const data = new Map<string, string>();
  if (raw !== undefined) data.set(recoveryKey, raw);
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}
function notice(state: SaveState) {
  return renderToStaticMarkup(createElement(SaveNotice, {
    state, onExport: () => {}, onLoad: () => {}, onDiscard: () => {},
  }));
}

test("shared Chat conflicts explain the manual step, and two copies block loading without blocking export", () => {
  const state: SaveState = { ...new ConversationDurability(async () => workspace(), storage()).get("user"),
    status: "conflict", candidate, activeRequests: 0, resolving: false, pending: 0 };
  const first = notice(state);
  assert.match(first, /another chat/i);
  assert.match(first, /reapply/i);
  assert.match(first, /<button(?![^>]*disabled)[^>]*>Load server version/);
  const both = notice({ ...state, recovery: { ...candidate, baseRevision: 0 } });
  assert.match(both, /export both/i);
  assert.match(both, /older recovery copy/i);
  assert.match(both, /<button[^>]*disabled[^>]*>Load server version/);
  for (const caption of ["Export local copy", "Discard recovery copy"]) {
    assert.match(both, new RegExp("<button(?![^>]*disabled)[^>]*>" + caption));
  }
  for (const busy of [{ pending: 1 }, { activeRequests: 1 }, { resolving: true }]) {
    assert.match(notice({ ...state, ...busy }), /<button[^>]*disabled[^>]*>Load server version/);
  }
  assert.doesNotMatch(notice({ ...state, status: "error", candidate: null, recovery: candidate }), /another chat|export both/i);
});

test("after reopening with two copies the instructions do not direct an impossible load", () => {
  const storageWithBoth = storage(JSON.stringify({ candidate, recovery: { ...candidate, baseRevision: 0 } }));
  const durability = new ConversationDurability(async () => workspace(), storageWithBoth);
  const state = durability.get("user");
  assert.equal(state.restored, true);
  const html = notice(state);
  assert.match(html, /export both/i);
  assert.doesNotMatch(html, /then explicitly load|another chat/i);
  assert.match(html, /<button[^>]*disabled[^>]*>Load server version/);
  const exported = JSON.parse(durability.export("user")) as { unsaved: typeof candidate; previousRecovery: typeof candidate };
  assert.equal(exported.unsaved.baseRevision, 1);
  assert.equal(exported.previousRecovery.baseRevision, 0);
  durability.discardRecovery("user");
  assert.equal(durability.get("user").candidate?.baseRevision, 1);
  assert.match(notice(durability.get("user")), /<button(?![^>]*disabled)[^>]*>Load server version/);
});

test("a validated previous recovery copy is identified and retains its controls", () => {
  const durability = new ConversationDurability(async () => workspace(), storage(JSON.stringify({ candidate: null, recovery: candidate })));
  assert.equal(durability.accept("user", workspace(), 0), true);
  const html = notice(durability.get("user"));
  assert.match(html, /previous recovery copy is retained separately/i);
  assert.match(html, /Export local copy/);
  assert.match(html, /Discard recovery copy/);
});

test("unavailable recovery storage with no validated copy never claims a separate copy", () => {
  const durability = new ConversationDurability(async () => workspace(), {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => { throw new Error("storage denied"); },
  });
  assert.equal(durability.accept("user", workspace(), 0), true);
  const state = durability.get("user");
  assert.equal(state.storageWarning, true);
  assert.equal(state.candidate, null);
  assert.equal(state.recovery, null);
  const html = notice(state);
  assert.match(html, /browser recovery store is unavailable or unreadable/i);
  assert.doesNotMatch(html, /separate local recovery copy is available/i);
  assert.doesNotMatch(html, /Export local copy|Load server version|Discard recovery copy/);
});

test("unverified raw recovery bytes are never described as a validated copy after canonical loading", async () => {
  const invalid = JSON.stringify({ candidate: null, recovery: { ...candidate, baseRevision: "invalid" } });
  const durability = new ConversationDurability(async () => workspace(), storage(invalid));
  assert.equal(durability.get("user").rawRecovery, invalid);
  await durability.resolve("user", async () => workspace());
  const html = notice(durability.get("user"));
  assert.match(html, /untrusted raw recovery data is retained unchanged/i);
  assert.match(html, /Export untrusted raw recovery/);
  assert.doesNotMatch(html, /separate local recovery copy is available/i);
});

test("unreadable recovery storage never gains an availability claim after canonical loading", async () => {
  const durability = new ConversationDurability(async () => workspace(), {
    getItem: () => { throw new Error("read denied"); },
    setItem: () => {}, removeItem: () => {},
  });
  await durability.resolve("user", async () => workspace());
  const html = notice(durability.get("user"));
  assert.match(html, /browser recovery store is unavailable or unreadable/i);
  assert.doesNotMatch(html, /separate local recovery copy is available/i);
  assert.doesNotMatch(html, /Export local copy/);
});

test("healthy transcript and active request alone have no recovery banner", () => {
  const durability = new ConversationDurability(async () => workspace(), storage());
  assert.equal(durability.accept("user", workspace(), 0), true);
  assert.equal(notice(durability.get("user")), "");
  const end = durability.attachGeneration("user");
  assert.equal(notice(durability.get("user")), "");
  end();
});

test("active response with warning but no loadable recovery state has no pending-load claim", () => {
  const durability = new ConversationDurability(async () => workspace(), {
    getItem: () => null, setItem: () => {},
    removeItem: () => { throw new Error("storage denied"); },
  });
  assert.equal(durability.accept("user", workspace(), 0), true);
  const end = durability.attachGeneration("user");
  const html = notice(durability.get("user"));
  assert.match(html, /browser recovery store is unavailable or unreadable/i);
  assert.doesNotMatch(html, /Wait for the outstanding chat response before loading the server version/i);
  assert.doesNotMatch(html, /Load server version/);
  end();
});

test("active response with a real unresolved candidate keeps the pending-load warning", () => {
  const durability = new ConversationDurability(async () => workspace(), storage(JSON.stringify({ candidate, recovery: null })));
  const end = durability.attachGeneration("user");
  const html = notice(durability.get("user"));
  assert.match(html, /unsaved local candidate/i);
  assert.match(html, /Wait for the outstanding chat response before loading the server version/i);
  assert.match(html, /Load server version/);
  assert.match(html, /disabled/);
  end();
});

test("an error without recoverable state does not offer a load or recover action", () => {
  const durability = new ConversationDurability(async () => workspace(), storage());
  assert.equal(durability.accept("user", workspace(), 0), true);
  durability.fail("user", new Error("canonical request failed"));
  const html = notice(durability.get("user"));
  assert.match(html, /canonical request failed/);
  assert.doesNotMatch(html, /Load server version|Export local copy|Discard recovery copy/);
});

test("failed canonical loading with a validated previous recovery copy retains server-load control", () => {
  const durability = new ConversationDurability(async () => workspace(), storage(JSON.stringify({ candidate: null, recovery: candidate })));
  durability.fail("user", new Error("canonical load failed"));
  const html = notice(durability.get("user"));
  assert.match(html, /previous recovery copy is retained separately/i);
  assert.match(html, /Load server version/);
});
