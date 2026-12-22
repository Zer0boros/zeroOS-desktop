import {establishAttachmentSession} from './fixtures/attachmentStudioSession';
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import test from "node:test";
test.before(establishAttachmentSession);
import type { ChatRequestOrigin, ChatRequestSnapshot } from "../shared/contracts/chatRequest";

const fixtureParent = process.env.ZEROOS_HYDRATION_FOLLOWUP_ROOT;
assert.ok(fixtureParent);
const root = path.join(fixtureParent, "hydration-followup");
process.env.HOME = root;
const dataRoot = path.join(root, "data");
await fs.mkdir(path.join(root, ".zeroos"), { recursive: true });
await fs.mkdir(path.join(dataRoot, "projects"), { recursive: true });
await fs.writeFile(path.join(root, ".zeroos", "config.json"), `${JSON.stringify({ dataRoot, layoutVersion: 1 })}\n`);

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) };
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage, sessionStorage: storage, addEventListener: () => undefined } });

const [{ useZeroOS }, { conversationDurability }, chatRequests, hydration, { dispatchRoutes }, conversationRoutes, projectRoutes, integrity, { ordinaryOperations }] = await Promise.all([
  import("../src/lib/zeroos/store/index.ts"),
  import("../src/lib/zeroos/conversationApi.ts"),
  import("../src/lib/zeroos/chatRequest.ts"),
  import("../src/lib/zeroos/startupHydration.ts"),
  import("../server/routes/dispatch.ts"),
  import("../server/routes/conversations.ts"),
  import("../server/routes/projects.ts"),
  import("../server/stateIntegrity.ts"),
  import("../server/ordinaryOperations.ts"),
]);

const calls: string[] = [];
const conversationService = await import("../server/conversations.ts");
let syntheticRequest: ChatRequestSnapshot | undefined;
async function routeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  calls.push(`${method} ${url.pathname}${url.search}`);
  // Synthetic generation follows the current request snapshot protocol; the
  // production Conversations service owns publication and canonical reload.
  if (url.pathname === "/ai-runtime/requests") return Response.json({
    sessionId: "hydration-fixture", requests: syntheticRequest ? [syntheticRequest] : [],
  });
  if (url.pathname === "/ai-runtime/chat" && method === "POST") {
    const body = JSON.parse(String(init?.body)) as Omit<ChatRequestOrigin, "id" | "mode"> & { requestId: string };
    const origin: ChatRequestOrigin = { id: body.requestId, access: body.access,
      conversationId: body.conversationId, userMessageId: body.userMessageId, capability: body.capability, mode: "chat" };
    const { workspace } = await conversationService.loadWorkspace(origin.access);
    const target = workspace.conversations.find(item => item.id === origin.conversationId);
    assert.ok(target);
    const position = target.messages.findIndex(item => item.id === origin.userMessageId);
    assert.ok(position >= 0);
    const publication = conversationService.protectGenerationTurn(origin, target.messages[position], position);
    syntheticRequest = { origin, status: "running" };
    const assistant = { id: "m_hydration_answer", role: "assistant" as const, content: "Synthetic answer", createdAt: Date.now() };
    try { await publication.publish(assistant); } finally { publication.release(); }
    syntheticRequest = { origin, status: "completed", assistant, result: { ok: true, text: assistant.content } };
    return Response.json({ ok: true, request: syntheticRequest });
  }
  const sent: Array<{ status: number; body: unknown }> = [];
  await dispatchRoutes({
    req: { method, headers: {} } as IncomingMessage,
    res: {} as ServerResponse,
    url,
    sessionSecret: "fixture",
    sendJson: (_res, status, body) => sent.push({ status, body }),
    readJson: async () => init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {},
    streamUpload: async () => 0,
  }, [conversationRoutes.handle, projectRoutes.handle]);
  assert.equal(sent.length, 1);
  return new Response(JSON.stringify(sent[0].body), { status: sent[0].status });
}
function barrier<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
const conversation = (id: string) => ({ id, title: "Fixture", createdAt: 1, updatedAt: 1, messages: [{ id: `m_${id}`, role: "user" as const, content: "Retained fixture", createdAt: 1 }] });

test("H1: first send remains intact until initial workspace hydration supplies a base", async (t) => {
  const responseGate = barrier<void>();
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await routeFetch(input, init);
    const url = new URL(String(input));
    if (url.pathname === "/conversations") await responseGate.promise;
    return response;
  });
  useZeroOS.setState({ access: "user", lifecycle: "ready", conversations: [], currentId: "" });
  useZeroOS.getState().newConversation();
  const loading = useZeroOS.getState().hydrateConversations("user");
  while (!calls.some((call) => call.startsWith("GET /conversations?access=user"))) await new Promise<void>((done) => setImmediate(done));

  const files = [{ id: "file", name: "fixture.txt", kind: "file" as const, dataUrl: "data:text/plain;base64,U3ludGhldGljIGZpeHR1cmUu" }];
  const request = chatRequests.startChatRequest("First question", files);
  assert.equal(request, null);
  assert.equal(conversationDurability.get("user").revision, null);
  assert.equal(conversationDurability.get("user").status, "loading");
  assert.equal(conversationDurability.get("user").candidate, null);
  assert.equal(useZeroOS.getState().conversations.flatMap((item) => item.messages).length, 0);

  responseGate.resolve();
  await loading;
  assert.equal(conversationDurability.get("user").revision, 0);

  const admitted = chatRequests.startChatRequest("First question", files);
  assert.ok(admitted);
  await admitted.done;
  while (conversationDurability.get("user").pending) await new Promise<void>((done) => setImmediate(done));
  assert.equal(conversationDurability.get("user").status, "saved");
  const messages = useZeroOS.getState().conversations.flatMap((item) => item.messages);
  assert.equal(messages[0]?.content, "First question");
  assert.equal(messages[0]?.attachments?.[0]?.name, "fixture.txt");
  assert.equal(messages[1]?.content, "Synthetic answer");
});

test("H2: old conversation hydration cannot migrate after shutdown and legal OFF reopen", async (t) => {
  calls.length = 0;
  ordinaryOperations.open("running");
  await fs.rm(path.join(dataRoot, "conversations", "advanced.json"), { force: true });
  const local = conversation("advanced");
  const state = useZeroOS.getState();
  useZeroOS.setState({ access: "advanced", lifecycle: "ready", conversations: [local], currentId: local.id, workspaces: { ...state.workspaces, advanced: { conversations: [local], currentId: local.id } } });
  const gate = barrier<void>();
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await routeFetch(input, init);
    if (new URL(String(input)).pathname === "/conversations" && !init?.method) await gate.promise;
    return response;
  });
  const coordinator = hydration.createStartupHydrationCoordinator();
  const pending = coordinator.transition("ready", "conversations:advanced", (lease) => useZeroOS.getState().hydrateConversations("advanced", lease));
  while (!calls.some((call) => call.startsWith("GET /conversations?access=advanced"))) await new Promise<void>((done) => setImmediate(done));

  coordinator.transition("stopping", "conversations:advanced", async () => undefined);
  useZeroOS.setState({ lifecycle: "off" });
  await integrity.markCleanShutdown("completed fixture shutdown");
  ordinaryOperations.open("off");
  gate.resolve();
  await pending;

  assert.ok(!calls.includes("POST /conversations/save"));
  assert.equal((await integrity.inspectPreviousSession()).kind, "clean");
  assert.equal(useZeroOS.getState().conversations[0]?.id, "advanced");

  ordinaryOperations.open("running");
  useZeroOS.setState({ lifecycle: "ready" });
  const next = hydration.createStartupHydrationCoordinator();
  await next.transition("ready", "conversations:advanced", (lease) => useZeroOS.getState().hydrateConversations("advanced", lease));
  while (conversationDurability.get("advanced").pending) await new Promise<void>((done) => setImmediate(done));
  assert.ok(calls.includes("POST /conversations/save"));
  assert.equal(conversationDurability.get("advanced").status, "saved");
});

test("H2: old Projects result cannot overwrite a second READY lifecycle", async (t) => {
  calls.length = 0;
  ordinaryOperations.open("running");
  const file = path.join(dataRoot, "projects", "index.json");
  const record = (id: string, updatedAt: number) => ({ id, name: id, note: "", updatedAt, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 });
  const write = (projects: ReturnType<typeof record>[]) => fs.writeFile(file, `${JSON.stringify({ schemaVersion: 1, projects, savedAt: Date.now() })}\n`);
  await write([record("old", 1)]);
  useZeroOS.setState({ lifecycle: "ready", projects: [] });
  const oldGate = barrier<void>();
  let projectReads = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await routeFetch(input, init);
    if (new URL(String(input)).pathname === "/projects" && !init?.method && ++projectReads === 1) await oldGate.promise;
    return response;
  });
  const coordinator = hydration.createStartupHydrationCoordinator();
  const old = coordinator.transition("ready", "projects", (lease) => useZeroOS.getState().hydrateProjects(lease));
  while (projectReads < 1) await new Promise<void>((done) => setImmediate(done));

  coordinator.transition("stopping", "projects", async () => undefined);
  useZeroOS.setState({ lifecycle: "stopping" });
  await write([record("new", 2)]);
  useZeroOS.setState({ lifecycle: "ready" });
  await coordinator.transition("ready", "projects", (lease) => useZeroOS.getState().hydrateProjects(lease));
  assert.deepEqual(useZeroOS.getState().projects.map((project) => project.id), ["new"]);

  oldGate.resolve();
  await old;
  assert.deepEqual(useZeroOS.getState().projects.map((project) => project.id), ["new"]);
});

test("H2: old missing-Projects result cannot resume migration in a later lifecycle", async (t) => {
  await integrity.markSessionRunning("new fixture session after the previous clean shutdown");
  calls.length = 0;
  ordinaryOperations.open("running");
  const file = path.join(dataRoot, "projects", "index.json");
  await fs.rm(file, { force: true });
  const local = { id: "local", name: "Local", note: "", updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 };
  useZeroOS.setState({ lifecycle: "ready", projects: [local] });
  const oldGate = barrier<void>();
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await routeFetch(input, init);
    if (new URL(String(input)).pathname === "/projects" && !init?.method) await oldGate.promise;
    return response;
  });
  const coordinator = hydration.createStartupHydrationCoordinator();
  const old = coordinator.transition("ready", "projects", (lease) => useZeroOS.getState().hydrateProjects(lease));
  while (!calls.includes("GET /projects")) await new Promise<void>((done) => setImmediate(done));

  coordinator.transition("stopping", "projects", async () => undefined);
  useZeroOS.setState({ lifecycle: "stopping" });
  await integrity.markCleanShutdown("completed fixture shutdown");
  ordinaryOperations.open("off");
  useZeroOS.setState({ lifecycle: "ready", projects: [] });
  coordinator.transition("ready", "projects", async () => undefined);
  oldGate.resolve();
  await old;

  assert.deepEqual(calls, ["GET /projects"]);
  assert.equal(await fs.stat(file).then(() => true, () => false), false);
  assert.equal((await integrity.inspectPreviousSession()).kind, "clean");
});

test("failed initial hydration retains local work for explicit recovery", async (t) => {
  calls.length = 0;
  const local = conversation("admin-local");
  const state = useZeroOS.getState();
  useZeroOS.setState({
    access: "admin",
    lifecycle: "ready",
    conversations: [local],
    currentId: local.id,
    workspaces: { ...state.workspaces, admin: { conversations: [local], currentId: local.id } },
  });
  let fail = true;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (fail && new URL(String(input)).pathname === "/conversations") throw new Error("synthetic unavailable");
    return routeFetch(input, init);
  });
  const coordinator = hydration.createStartupHydrationCoordinator();
  await coordinator.transition("ready", "conversations:admin", (lease) => useZeroOS.getState().hydrateConversations("admin", lease));
  assert.equal(conversationDurability.get("admin").status, "error");
  assert.ok(conversationDurability.get("admin").candidate);
  assert.match(conversationDurability.export("admin"), /admin-local/);

  fail = false;
  await useZeroOS.getState().resolveConversations("admin");
  assert.equal(conversationDurability.get("admin").status, "saved");
  assert.equal(conversationDurability.get("admin").candidate, null);
  assert.ok(conversationDurability.get("admin").recovery);
  assert.match(conversationDurability.export("admin"), /admin-local/);
});
