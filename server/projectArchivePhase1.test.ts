import {seedLegacyConversationFixture} from './conversationLegacy.fixture.js';
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteContext } from "./routes/types.js";

const home = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-project-archive-"));
process.env.HOME = home;
const { projects, parseProjectsStore } = await import("./projects.js");
const conversations = await import("./conversations.js");
const { runChatRequest } = await import("./chatRequests.js");
const { dispatchRoutes } = await import("./routes/dispatch.js");
const { handle: projectRoute } = await import("./routes/projects.js");
const { handle: conversationRoute } = await import("./routes/conversations.js");
const root = path.join(home, "ZeroOS");
const projectFile = path.join(root, "projects", "index.json");
const conversationFile = path.join(root, "conversations", "user.json");
const legacy = (id = "p") => ({ id, name: "Atlas", note: "Keep this note", updatedAt: 10,
  chats: 3, files: 2, memory: 1, agents: 4, tasks: 5 });
const chat = (id: string, projectId?: string) => ({ id, title: id, createdAt: 1, updatedAt: 2,
  ...(projectId ? { projectId } : {}), messages: [{ id: `m_${id}`, role: "user" as const, content: "Question", createdAt: 1 }] });

async function projectRequest(method: string, pathname: string, body: Record<string, unknown>) {
  let status = 0; let response: any;
  const handled = await dispatchRoutes({ req: { method } as IncomingMessage, res: {} as ServerResponse,
    url: new URL(`http://fixture.invalid${pathname}`), sendJson: (_res, code, value) => { status = code; response = value; },
    readJson: async () => body, streamUpload: async () => 0, sessionSecret: "fixture" } as RouteContext, [projectRoute]);
  return { handled, status, response };
}

async function conversationRequest(body: Record<string, unknown>) {
  let status = 0; let response: any;
  await conversationRoute({ req: { method: "POST" } as IncomingMessage, res: {} as ServerResponse,
    url: new URL("http://fixture.invalid/conversations/save"), sendJson: (_res, code, value) => { status = code; response = value; },
    readJson: async () => body, streamUpload: async () => 0, sessionSecret: "fixture" } as RouteContext);
  return { status, response };
}

test.beforeEach(async () => {
  await conversations.flushConversationWrites();
  await projects.flush();
  await fs.rm(root, { recursive: true, force: true });
});
test.after(async () => { await conversations.flushConversationWrites(); await fs.rm(home, { recursive: true, force: true }); });

test("schema-1 Projects read active without rewriting; archive and restore preserve metadata and conversation bytes", async () => {
  await fs.mkdir(path.dirname(projectFile), { recursive: true });
  const original = JSON.stringify({ schemaVersion: 1, projects: [legacy()], savedAt: 9 });
  await fs.writeFile(projectFile, original);
  await fs.mkdir(path.dirname(conversationFile), { recursive: true });
  const workspace = JSON.stringify({ schemaVersion: 1, revision: 1, access: "user", currentId: "c",
    conversations: [{ ...chat("c", "p"), messages: [{ id: "m", role: "assistant", content: "Done", createdAt: 1,
      assetId: "asset-1", imageUrl: "data:image/png;base64,YQ==", provenanceOrigin: "server-recorded" }] }], savedAt: 3 });
  await fs.writeFile(conversationFile, workspace);
  const workspaceFiles = new Map<string, string>([[conversationFile, workspace]]);
  for (const access of ["advanced", "admin"] as const) {
    const file = path.join(root, "conversations", `${access}.json`);
    const bytes = JSON.stringify({ ...JSON.parse(workspace), access });
    await fs.writeFile(file, bytes);
    workspaceFiles.set(file, bytes);
  }
  assert.deepEqual((await projects.list()).projects[0], { ...legacy(), state: "active" });
  assert.equal(await fs.readFile(projectFile, "utf8"), original);

  const archived = await projects.archive("p");
  assert.equal(archived.id, "p");
  assert.equal(archived.state, "archived");
  assert.equal(typeof archived.archivedAt, "number");
  const { state: _state, archivedAt: _archivedAt, updatedAt: _updatedAt, ...metadata } = archived;
  const { updatedAt: _legacyUpdatedAt, ...legacyMetadata } = legacy();
  assert.deepEqual(metadata, legacyMetadata);
  for (const [file, bytes] of workspaceFiles) assert.equal(await fs.readFile(file, "utf8"), bytes);
  const stored = JSON.parse(await fs.readFile(projectFile, "utf8"));
  assert.equal(stored.schemaVersion, 3);
  assert.equal(parseProjectsStore(stored).projects[0].state, "archived");
  assert.deepEqual((await projects.list()).projects.map(p => p.id), ["p"]);
  assert.deepEqual(await projects.archive("p"), archived);

  const restored = await projects.restore("p");
  assert.equal(restored.id, "p");
  assert.equal(restored.state, "active");
  assert.equal("archivedAt" in restored, false);
  for (const [file, bytes] of workspaceFiles) assert.equal(await fs.readFile(file, "utf8"), bytes);
  assert.deepEqual(await projects.restore("p"), restored);
  assert.equal((await projects.list()).projects.length, 1);
});

test("unknown or malformed archive state fails closed, including an unexpected state in a legacy store", async () => {
  for (const value of [
    { schemaVersion: 2, projects: [{ ...legacy(), state: "frozen" }], savedAt: 1 },
    { schemaVersion: 2, projects: [{ ...legacy(), state: "archived" }], savedAt: 1 },
    { schemaVersion: 2, projects: [{ ...legacy(), state: "active", archivedAt: 12 }], savedAt: 1 },
    { schemaVersion: 1, projects: [{ ...legacy(), state: "frozen" }], savedAt: 1 },
  ]) assert.throws(() => parseProjectsStore(value), /state|archivedAt|schema/i);
});

test("direct Project routes archive and restore canonically and refuse rename while archived", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  const review = await projectRequest("POST", "/projects/p/archive-review", {});
  assert.equal(review.status, 200);
  const archived = await projectRequest("POST", "/projects/p/archive", { token: review.response.data.token,
    selected: review.response.data.members.map(({access,id}: {access:string;id:string}) => ({access,id})) });
  assert.equal(archived.handled, true);
  assert.equal(archived.status, 200);
  assert.equal(archived.response.data.state, "archived");
  const rename = await projectRequest("PATCH", "/projects/p", { name: "Unauthorized rename" });
  assert.equal(rename.status, 409);
  assert.equal((await projects.list()).projects[0].name, "Atlas");
  const restored = await projectRequest("POST", "/projects/p/restore", {});
  assert.equal(restored.status, 200);
  assert.equal(restored.response.data.state, "active");
  assert.equal((await projectRequest("PATCH", "/projects/p", { name: "Allowed rename" })).status, 200);
});

test("archived Project blocks stale conversation saves and continuation; unrelated chat remains writable", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  const base = await seedLegacyConversationFixture([chat("member", "p"), chat("ordinary")], "member", 1, 1);
  await projects.archive("p");
  const bytes = await fs.readFile(conversationFile, "utf8");
  await assert.rejects(conversations.saveWorkspace("user", [chat("member", "p"), chat("new-member", "p"), chat("ordinary")], "member", base.revision), /archived/i);
  await assert.rejects(conversations.saveWorkspace("user", [chat("member"), chat("ordinary")], "member", base.revision), /archived/i);
  await assert.rejects(conversations.saveWorkspace("user", [chat("ordinary")], "ordinary", base.revision), /Recently Deleted/i);
  await assert.rejects(conversations.continueConversation("user", "member", base.revision), /archived/i);
  const bypass = await conversationRequest({ access: "user", conversations: [chat("member", "p"), chat("rogue", "p")],
    currentId: "rogue", expectedRevision: base.revision });
  assert.equal(bypass.status, 409);
  assert.equal(bypass.response.error.code, "PROJECT_ARCHIVED");
  assert.equal(await fs.readFile(conversationFile, "utf8"), bytes);
  const selected = await conversations.saveWorkspace("user", base.conversations, "ordinary", base.revision);
  const ordinaryEdited = await conversations.saveWorkspace("user", selected.conversations.map(c => c.id === "ordinary"
    ? { ...c, title: "Changed outside Project" } : c), "ordinary", selected.revision);
  assert.equal(ordinaryEdited.conversations.find(c => c.id === "member")?.projectId, "p");
  await projects.restore("p");
  const editable = await conversations.saveWorkspace("user", ordinaryEdited.conversations.map(c => c.id === "member"
    ? { ...c, title: "Writable again" } : c), "member", ordinaryEdited.revision);
  assert.equal(editable.conversations.find(c => c.id === "member")?.title, "Writable again");
  assert.equal((await conversations.continueConversation("user", "member", editable.revision)).conversation.projectId, "p");
});

test("archived Project cannot be admitted as model context, then can after Restore", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  const base = await conversations.saveWorkspace("user", [chat("member", "p")], "member", 0);
  await projects.archive("p");
  let calls = 0;
  const body = { conversationId: "member", userMessageId: "m_member", access: "user", projectId: "p", capability: "chat",
    messages: [{ id: "m_member", role: "user", content: "Question" }] };
  const origin = { id: "archived-request", conversationId: "member", userMessageId: "m_member", access: "user" as const,
    capability: "chat" as const, mode: "chat" as const };
  const denied = await runChatRequest(origin, { ...body, requestId: origin.id }, () => true, async () => {
    calls++; return { ok: true, text: "should not run" };
  });
  assert.equal(denied.status, "interrupted");
  assert.equal(calls, 0);
  assert.equal((await conversations.loadWorkspace("user")).workspace.revision, base.revision);
  await projects.restore("p");
  const accepted = await runChatRequest({ ...origin, id: "restored-request" }, { ...body, requestId: "restored-request" }, () => true, async () => {
    calls++; return { ok: true, text: "normal response" };
  });
  assert.equal(accepted.status, "completed");
  assert.equal(calls, 1);
});

test("Archive refuses an in-flight Project reply and leaves its owner active", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  await conversations.saveWorkspace("user", [chat("member", "p")], "member", 0);
  let entered!: () => void; let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const finish = new Promise<void>(resolve => { release = resolve; });
  const origin = { id: "running-request", conversationId: "member", userMessageId: "m_member", access: "user" as const,
    capability: "chat" as const, mode: "chat" as const };
  const pending = runChatRequest(origin, { requestId: origin.id, conversationId: "member", userMessageId: "m_member",
    access: "user", projectId: "p", capability: "chat", messages: [{ id: "m_member", role: "user", content: "Question" }] },
  () => true, async () => { entered(); await finish; return { ok: true, text: "completed" }; });
  await started;
  try {
    await assert.rejects(projects.archive("p"), /active|running|outstanding/i);
    assert.equal((await projects.list()).projects[0].state, "active");
  } finally { release(); }
  assert.equal((await pending).status, "completed");
  assert.equal((await projects.archive("p")).state, "archived");
});
