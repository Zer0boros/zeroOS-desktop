import {seedLegacyConversationFixture} from './conversationLegacy.fixture.js';
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteContext } from "./routes/types.js";

const home = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-phase2a-"));
process.env.HOME = home;
const { projects } = await import("./projects.js");
const conversations = await import("./conversations.js");
const { handle: route } = await import("./routes/conversations.js");
const { runChatRequest } = await import("./chatRequests.js");
const { effectiveConversationState } = await import("./conversationLifecycle.js");
const { validateLifecycleIntegrity } = await import("./lifecycleIntegrity.js");
const root = path.join(home, "ZeroOS");
const chat = (id: string, projectId?: string) => ({ id, title: id, createdAt: 1, updatedAt: 2,
  ...(projectId ? { projectId } : {}), messages: [{ id: `m_${id}`, role: "user" as const, content: "heliotrope synthetic fixture", createdAt: 1 }] });
async function request(method: string, pathname: string, body: Record<string, unknown> = {}) {
  let status = 0; let response: any;
  const handled = await route({ req: { method } as IncomingMessage, res: {} as ServerResponse,
    url: new URL(`http://fixture.invalid${pathname}`), sendJson: (_res, code, value) => { status = code; response = value; },
    readJson: async () => body, streamUpload: async () => 0, sessionSecret: "fixture" } as RouteContext);
  return { handled, status, response };
}
test.beforeEach(async () => { await conversations.flushConversationWrites(); await projects.flush(); await fs.rm(root, { recursive: true, force: true }); });
test.after(async () => { await conversations.flushConversationWrites(); await fs.rm(home, { recursive: true, force: true }); });

test("active conversation listing excludes fieldless members of archived Phase-1 Projects across all access stores", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  for (const access of ["user", "advanced", "admin"] as const)
    await conversations.saveWorkspace(access, [chat(`member_${access}`, "p"), chat(`ordinary_${access}`)], `member_${access}`, 0);
  await projects.archive("p");
  for (const access of ["user", "advanced", "admin"] as const) {
    const before = await fs.readFile(await conversations.workspacePath(access), "utf8");
    const active = await request("GET", `/conversations?access=${access}&view=active`);
    assert.equal(active.status, 200);
    assert.deepEqual(active.response.data.workspace.conversations.map((c: {id:string}) => c.id), [`ordinary_${access}`]);
    const archived = await request("GET", `/conversations?access=${access}&view=archived`);
    assert.deepEqual(archived.response.data.workspace.conversations.map((c: {id:string}) => c.id), [`member_${access}`]);
    assert.equal(archived.response.data.workspace.conversations[0].effectiveState, "archived");
    assert.equal(archived.response.data.workspace.conversations[0].projectName, "Atlas");
    assert.equal(await fs.readFile(await conversations.workspacePath(access), "utf8"), before);
  }
  assert.equal("state" in (await conversations.loadWorkspace("user")).workspace.conversations[0], false);
});

test("ordinary Recall search and fetch exclude archived Phase-1 member evidence", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  await conversations.saveWorkspace("user", [chat("member", "p"), chat("ordinary")], "ordinary", 0);
  await projects.archive("p");
  const found = await request("POST", "/conversations/recall/search", { access: "user", query: "heliotrope", scope: "all" });
  assert.equal(found.status, 200);
  assert.deepEqual([...new Set(found.response.data.results.map((r: {conversationId:string}) => r.conversationId))], ["ordinary"]);
  const fetched = await request("POST", "/conversations/recall/fetch", { access: "user", conversationId: "member", messageIds: ["m_member"] });
  assert.deepEqual(fetched.response.data.passages, []);
});

test("archived Phase-1 member cannot be used for an ordinary model request with no Project assertion", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  await conversations.saveWorkspace("user", [chat("member", "p")], "member", 0);
  await projects.archive("p");
  let generated = 0;
  const origin = { id: "phase2a-request", access: "user" as const, conversationId: "member", userMessageId: "m_member", capability: "chat" as const, mode: "chat" as const };
  const result = await runChatRequest(origin, { requestId: origin.id, access: "user", conversationId: "member", userMessageId: "m_member", capability: "chat", messages: [{ id: "m_member", role: "user", content: "heliotrope synthetic fixture" }] }, () => true,
    async () => { generated++; return { ok: true, text: "should not generate" }; });
  assert.equal(generated, 0);
  assert.equal(result.status, "interrupted");
});

test("legacy lifecycle resolver uses authoritative Project state without materializing raw fields", async () => {
  const ordinary = chat("ordinary");
  const member = chat("member", "p");
  const project = await projects.create({ id: "p", name: "Atlas" });
  assert.equal(effectiveConversationState(ordinary, [project]), "active");
  assert.equal(effectiveConversationState(member, [project]), "active");
  const archived = await projects.archive("p");
  assert.equal(effectiveConversationState(member, [archived]), "archived");
  assert.throws(() => effectiveConversationState(member, []), /unavailable Project/);
  assert.throws(() => effectiveConversationState({ ...member, state: "active" }, [archived]), /incompatible/);
});

test("Phase-1 archive and restore keep member identities, messages and raw fieldless bytes across an unrelated save", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  await seedLegacyConversationFixture([chat("member", "p"), chat("other")], "other", 1, 1);
  const before = (await conversations.loadWorkspace("user")).workspace.conversations[0];
  await projects.archive("p");
  const archived = await conversations.servingConversations("user", "archived");
  assert.deepEqual(archived.conversations.map(c => c.id), ["member"]);
  await assert.rejects(conversations.saveWorkspace("user", [{ ...before, title: "changed" }, chat("other")], "other", archived.workspace.revision), /read-only/);
  const saved = await conversations.saveWorkspace("user", [before, { ...chat("other"), title: "edited" }], "other", archived.workspace.revision);
  assert.deepEqual(saved.conversations[0], before);
  await projects.restore("p");
  const active = await conversations.servingConversations("user", "active");
  assert.deepEqual(active.conversations.find(c => c.id === "member"), before);
  assert.equal("state" in active.conversations[0], false);
});

test("stale derived Recall entry is refused at canonical fetch after archive", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  await conversations.saveWorkspace("user", [chat("member", "p")], "member", 0);
  const first = await request("POST", "/conversations/recall/search", { access: "user", query: "heliotrope", scope: "all" });
  assert.equal(first.response.data.results[0]?.conversationId, "member");
  await projects.archive("p");
  const fetched = await request("POST", "/conversations/recall/fetch", { access: "user", conversationId: "member", messageIds: ["m_member"] });
  assert.deepEqual(fetched.response.data.passages, []);
  const rebuilt = await request("POST", "/conversations/recall/rebuild", { access: "user" });
  assert.equal(rebuilt.response.data.indexedConversations, 0);
});

test("all four model modes reject archived canonical destination before generation", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  await conversations.saveWorkspace("user", [chat("member", "p")], "member", 0);
  await projects.archive("p");
  for (const mode of ["chat", "reasoning", "image", "vision"] as const) {
    let generated = 0;
    const origin = { id: `phase2a-${mode}`, access: "user" as const, conversationId: "member", userMessageId: "m_member", capability: mode === "chat" ? "chat" as const : mode, mode };
    const outcome = await runChatRequest(origin, { messages: [{ id: "m_member", role: "user", content: "heliotrope synthetic fixture" }], projectId: "p", prompt: "heliotrope synthetic fixture", images: [] }, () => true,
      async () => { generated++; return { ok: true, text: "forbidden" }; });
    assert.equal(outcome.status, "interrupted", mode);
    assert.equal(generated, 0, mode);
  }
});

test("ordinary chat archive/restore is explicit, read-only, stable and schema-2 round-trippable", async () => {
  const initial = await seedLegacyConversationFixture([chat("ordinary")], "ordinary", 1, 1);
  const archived = await conversations.transitionConversation("user", "ordinary", "archived", initial.revision);
  assert.equal(archived.schemaVersion, 2);
  assert.equal(archived.conversations[0].archiveCause?.kind, "individual");
  assert.deepEqual((await conversations.servingConversations("user", "active")).conversations, []);
  assert.deepEqual((await conversations.servingConversations("user", "archived")).conversations.map(c => c.id), ["ordinary"]);
  await assert.rejects(conversations.saveWorkspace("user", [{ ...archived.conversations[0], title: "changed" }], "ordinary", archived.revision), /read-only/);
  const raw = await fs.readFile(await conversations.workspacePath("user"), "utf8");
  assert.deepEqual(conversations.parseStoredWorkspace("user", JSON.parse(raw)).conversations, archived.conversations);
  const restored = await conversations.transitionConversation("user", "ordinary", "active", archived.revision);
  assert.equal(restored.conversations[0].id, "ordinary");
  assert.deepEqual(restored.conversations[0].messages, initial.conversations[0].messages);
  assert.equal(restored.conversations[0].state, "active");
});

test("malformed explicit lifecycle, missing Project and incompatible Project member fail closed", async () => {
  assert.throws(() => conversations.parseStoredWorkspace("user", { schemaVersion: 2, access: "user", conversations: [{ ...chat("x"), state: "archived" }] }), /archivedAt/);
  assert.throws(() => conversations.parseStoredWorkspace("user", { schemaVersion: 2, access: "user", conversations: [{ ...chat("x"), state: "deleted" }] }), /state/);
  const file = await conversations.workspacePath("user");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, access: "user", revision: 0, currentId: "orphan", savedAt: 1, conversations: [chat("orphan", "missing")] }));
  assert.deepEqual((await conversations.servingConversations("user", "active")).conversations, []);
  assert.throws(() => effectiveConversationState({ ...chat("x", "p"), state: "active" }, [{ ...({ id: "p", name: "Atlas", note: "", updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0, state: "archived", archivedAt: 2 }) }]), /incompatible/);
});

test("untouched orphan cannot block an ordinary chat or enter active serving and Recall", async () => {
  const ordinary = chat("ordinary");
  const orphan = { ...chat("orphan"), projectId: "missing" };
  const file = await conversations.workspacePath("user");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, access: "user", revision: 0,
    currentId: "ordinary", savedAt: 1, conversations: [ordinary, orphan] }));
  await assert.rejects(validateLifecycleIntegrity(root), /missing Project/);
  const saved = await conversations.saveWorkspace("user", [{ ...ordinary, title: "updated" }, orphan], "ordinary", 0);
  assert.equal(saved.conversations[0].title, "updated");
  assert.equal(JSON.stringify(saved.conversations[1]), JSON.stringify(orphan));
  const active = await conversations.servingConversations("user", "active");
  assert.deepEqual(active.conversations.map(item => item.id), ["ordinary"]);
  const archived = await conversations.servingConversations("user", "archived");
  assert.deepEqual(archived.conversations, []);
  const search = await request("POST", "/conversations/recall/search", { access: "user", query: "heliotrope", scope: "conversation", conversationId: "orphan" });
  // N1: an orphan is not a served chat, so it cannot ask Recall at all (refused, not defaulted).
  assert.equal(search.status, 400);
  assert.equal(search.response.data?.results, undefined);
  const fetch = await request("POST", "/conversations/recall/fetch", { access: "user", conversationId: "orphan", messageIds: ["m_orphan"] });
  assert.equal(fetch.status, 200);
  assert.deepEqual(fetch.response.data.passages, []);
  let generated = 0;
  const generate = async () => { generated++; return { ok: true as const, text: "synthetic reply" }; };
  const ordinaryOrigin = { id: "orphan-isolation-ordinary", access: "user" as const,
    conversationId: "ordinary", userMessageId: "m_ordinary", capability: "chat" as const, mode: "chat" as const };
  const ordinaryResult = await runChatRequest(ordinaryOrigin, { messages: [{ id: "m_ordinary", role: "user", content: "heliotrope synthetic fixture" }] }, () => true, generate);
  assert.equal(ordinaryResult.status, "completed");
  assert.equal(generated, 1);
  const orphanOrigin = { ...ordinaryOrigin, id: "orphan-isolation-orphan", conversationId: "orphan", userMessageId: "m_orphan" };
  const orphanResult = await runChatRequest(orphanOrigin, { messages: [{ id: "m_orphan", role: "user", content: "heliotrope synthetic fixture" }], projectId: "missing" }, () => true, generate);
  assert.equal(orphanResult.status, "interrupted");
  assert.equal(generated, 1);
  assert.equal(JSON.stringify((await conversations.loadWorkspace("user")).workspace.conversations[1]), JSON.stringify(orphan));
  await assert.rejects(conversations.saveWorkspace("user", [{ ...ordinary, title: "updated" }, { ...orphan, title: "changed" }], "ordinary", 2), /unavailable Project/);
});

test("Project-only Archive and Restore refuse an explicit member pending 2B coordination", async () => {
  await projects.create({ id: "p", name: "Atlas" });
  const explicit = { ...chat("member", "p"), state: "active" };
  const file = await conversations.workspacePath("user");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ schemaVersion: 2, access: "user", revision: 0, currentId: "member", savedAt: 1, conversations: [explicit] }));
  await assert.rejects(projects.archive("p"), /coordinated Project transition/);
  assert.equal((await projects.list()).projects[0].state, "active");
  await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, access: "user", revision: 0, currentId: "member", savedAt: 1, conversations: [chat("member", "p")] }));
  await projects.archive("p");
  await fs.writeFile(file, JSON.stringify({ schemaVersion: 2, access: "user", revision: 0, currentId: "member", savedAt: 1,
    conversations: [{ ...chat("member", "p"), state: "archived", archivedAt: 2, archiveCause: { kind: "project", projectId: "p" } }] }));
  await assert.rejects(projects.restore("p"), /coordinated Project transition/);
  assert.equal((await projects.list()).projects[0].state, "archived");
});

test("an in-flight generation blocks individual archive until its reply is published", async () => {
  const initial = await seedLegacyConversationFixture([chat("ordinary")], "ordinary", 1, 1);
  let release!: () => void;
  let began!: () => void;
  const entered = new Promise<void>(resolve => { began = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const origin = { id: "phase2a-publication", access: "user" as const, conversationId: "ordinary", userMessageId: "m_ordinary", capability: "chat" as const, mode: "chat" as const };
  const pending = runChatRequest(origin, { messages: [{ id: "m_ordinary", role: "user", content: "heliotrope synthetic fixture" }] }, () => true,
    async () => { began(); await gate; return { ok: true, text: "synthetic reply" }; });
  await entered;
  await assert.rejects(conversations.transitionConversation("user", "ordinary", "archived", initial.revision), /active reply/);
  release();
  assert.equal((await pending).status, "completed");
  const published = (await conversations.loadWorkspace("user")).workspace;
  assert.equal(published.conversations[0].messages.at(-1)?.content, "synthetic reply");
  const archived = await conversations.transitionConversation("user", "ordinary", "archived", published.revision);
  assert.equal(archived.conversations[0].messages.at(-1)?.content, "synthetic reply");
});
