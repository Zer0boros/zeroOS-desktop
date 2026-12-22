import assert from "node:assert/strict";
import test from "node:test";
import type { Conversation, Project } from "../src/lib/zeroos/types.js";
import { conversationEffectivelyActive } from "../src/lib/zeroos/conversationLifecycle.js";

const chat = (projectId?: string, state?: Conversation["state"]): Conversation => ({
  id: "synthetic", title: "Synthetic", createdAt: 1, updatedAt: 2, messages: [],
  ...(projectId ? { projectId } : {}), ...(state ? { state } : {}),
});
const project = (state: Project["state"]): Project => ({
  id: "p", name: "Atlas", note: "", updatedAt: 1, chats: 1, files: 0, memory: 0, agents: 0, tasks: 0, state,
});

test("normal Recents hint excludes archived and missing-Project chats without modifying raw records", () => {
  const legacy = chat("p");
  const raw = JSON.stringify(legacy);
  assert.equal(conversationEffectivelyActive(chat(), []), true);
  assert.equal(conversationEffectivelyActive(legacy, [project("active")]), true);
  assert.equal(conversationEffectivelyActive(legacy, [project("archived")]), false);
  assert.equal(conversationEffectivelyActive(legacy, []), false);
  assert.equal(conversationEffectivelyActive(chat(undefined, "archived"), []), false);
  assert.equal(conversationEffectivelyActive(chat("p", "active"), [project("archived")]), false);
  assert.equal(JSON.stringify(legacy), raw);
});
