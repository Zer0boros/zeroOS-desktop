import assert from "node:assert/strict";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import test, {before} from "node:test";
import {disabledIdentityPresentation} from "./runtimeAvailability.fixture";
before(disabledIdentityPresentation);

// The standard test runner supplies no custom home. Keep config, routes and
// data in one new directory before importing any server module.
const fixtureRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "hydration-")));
const oldHome = process.env.HOME;
process.env.HOME = fixtureRoot;
assert.equal(os.homedir(), fixtureRoot);
test.after(async () => {
  if (oldHome === undefined) delete process.env.HOME;
  else process.env.HOME = oldHome;
  await fs.rm(fixtureRoot, { recursive: true, force: true });
});
const dataRoot = path.join(fixtureRoot, "data");
await fs.mkdir(path.join(fixtureRoot, ".zeroos"), { recursive: true });
await fs.mkdir(path.join(dataRoot, "projects"), { recursive: true });
await fs.writeFile(
  path.join(fixtureRoot, ".zeroos", "config.json"),
  `${JSON.stringify({ dataRoot, layoutVersion: 1 })}\n`,
);
await fs.writeFile(
  path.join(dataRoot, "projects", "index.json"),
  `${JSON.stringify({
    schemaVersion: 1,
    projects: [{ id: "p_fixture", name: "Fixture", note: "", updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 }],
    savedAt: 1,
  })}\n`,
);

const browserStorage = new Map<string, string>();
const storage = {
  getItem: (key: string) => browserStorage.get(key) ?? null,
  setItem: (key: string, value: string) => void browserStorage.set(key, value),
  removeItem: (key: string) => void browserStorage.delete(key),
};
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: storage,
});
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { localStorage: storage, sessionStorage: storage, addEventListener: () => undefined },
});

const [{ useZeroOS }, { dispatchRoutes }, projectRoutes, conversationRoutes, stateIntegrity, { ordinaryOperations }, startupHydration] = await Promise.all([
  import("../src/lib/zeroos/store/index.ts"),
  import("../server/routes/dispatch.ts"),
  import("../server/routes/projects.ts"),
  import("../server/routes/conversations.ts"),
  import("../server/stateIntegrity.ts"),
  import("../server/ordinaryOperations.ts"),
  import("../src/lib/zeroos/startupHydration.ts"),
]);

type Sent = { status: number; body: unknown };
const sessionFile = path.join(fixtureRoot, ".zeroos", "last-session.json");
const projectsFile = path.join(dataRoot, "projects", "index.json");
let routeCalls: string[] = [];

async function productionRouteFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const sent: Sent[] = [];
  const url = new URL(String(input));
  routeCalls.push(`${init?.method ?? "GET"} ${url.pathname}`);
  await dispatchRoutes({
    req: { method: init?.method ?? "GET", headers: {} } as IncomingMessage,
    res: {} as ServerResponse,
    url,
    sessionSecret: "fixture",
    sendJson: (_res, status, body) => sent.push({ status, body }),
    readJson: async () => init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {},
    streamUpload: async () => 0,
  }, [projectRoutes.handle, conversationRoutes.handle]);
  assert.equal(sent.length, 1);
  return new Response(JSON.stringify(sent[0].body), { status: sent[0].status });
}

async function writeProjects(exists: boolean) {
  await fs.mkdir(path.dirname(projectsFile), { recursive: true });
  if (!exists) {
    await fs.rm(projectsFile, { force: true });
    return;
  }
  await fs.writeFile(projectsFile, `${JSON.stringify({
    schemaVersion: 1,
    projects: [{ id: "p_fixture", name: "Fixture", note: "", updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 }],
    savedAt: 1,
  })}\n`);
}

function resetClient(lifecycle: "off" | "starting" | "ready" | "active" | "stopping" | "startup_failed" | "recovery" = "off") {
  routeCalls = [];
  useZeroOS.setState({ lifecycle, projects: [] });
}

test("normal OFF hydration leaves a valid clean marker untouched", async (t) => {
  ordinaryOperations.open("off");
  await writeProjects(true);
  await stateIntegrity.markSessionRunning("fixture starting before shutdown");
  await stateIntegrity.markCleanShutdown("fixture clean shutdown");
  assert.equal((await stateIntegrity.inspectPreviousSession()).kind, "clean");
  resetClient("off");
  t.mock.method(globalThis, "fetch", productionRouteFetch);

  await useZeroOS.getState().hydrateProjects();

  assert.deepEqual(routeCalls, []);
  assert.deepEqual(useZeroOS.getState().projects, []);
  const after = await stateIntegrity.inspectPreviousSession();
  assert.equal(after.kind, "clean");
  assert.equal(after.requiresRecovery, false);
});

test("access changes wait for coordinated READY conversation hydration", async (t) => {
  resetClient("off");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    calls += 1;
    const access = new URL(String(input)).searchParams.get("access");
    return new Response(JSON.stringify({ ok: true, data: {
      exists: true,
      path: "[fixture]",
      workspace: { schemaVersion: 1, revision: 0, access, currentId: "", conversations: [], savedAt: 1 },
    } }));
  });

  useZeroOS.getState().setAccess("advanced");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(calls, 0);

  useZeroOS.setState({ lifecycle: "ready" });
  const coordinator = startupHydration.createStartupHydrationCoordinator();
  await coordinator.transition("ready", "conversations:advanced", () => useZeroOS.getState().hydrateConversations("advanced"));
  assert.equal(calls, 1);
});

test("OFF hydration preserves dirty, malformed and first-run marker truth", async (t) => {
  ordinaryOperations.open("off");
  t.mock.method(globalThis, "fetch", productionRouteFetch);

  await stateIntegrity.markSessionRunning("fixture dirty");
  // This test deliberately corrupts and unlinks its own marker. Restore the exact
  // bytes so subsequent scenarios still own the synthetic session they started.
  const original = await fs.readFile(sessionFile);
  t.after(() => fs.writeFile(sessionFile, original));
  resetClient("off");
  await useZeroOS.getState().hydrateProjects();
  assert.equal((await stateIntegrity.inspectPreviousSession()).kind, "dirty");

  await fs.writeFile(sessionFile, "{malformed fixture");
  resetClient("off");
  await useZeroOS.getState().hydrateProjects();
  assert.equal((await stateIntegrity.inspectPreviousSession()).kind, "invalid");

  await fs.rm(sessionFile, { force: true });
  resetClient("off");
  await useZeroOS.getState().hydrateProjects();
  assert.equal((await stateIntegrity.inspectPreviousSession()).kind, "first_run");
  assert.deepEqual(routeCalls, []);
});

test("a legitimate mutation-capable OFF request still invalidates the clean seal", async () => {
  ordinaryOperations.open("off");
  await writeProjects(true);
  await stateIntegrity.markSessionRunning("fixture starting before shutdown");
  await stateIntegrity.markCleanShutdown("fixture clean shutdown");
  resetClient("off");

  const response = await productionRouteFetch("http://127.0.0.1:8787/projects");

  assert.equal(response.status, 200);
  assert.equal((await stateIntegrity.inspectPreviousSession()).kind, "dirty");
  assert.deepEqual(routeCalls, ["GET /projects"]);
});

test("READY hydration uses the production store action and dispatch exactly once", async (t) => {
  ordinaryOperations.open("running");
  await writeProjects(true);
  await stateIntegrity.markSessionRunning("normal startup marker");
  const before = await fs.readFile(sessionFile, "utf8");
  resetClient("ready");
  t.mock.method(globalThis, "fetch", productionRouteFetch);
  const coordinator = startupHydration.createStartupHydrationCoordinator();

  await coordinator.transition("ready", "projects", () => useZeroOS.getState().hydrateProjects());
  assert.equal(coordinator.transition("active", "projects", () => useZeroOS.getState().hydrateProjects()), null);

  assert.deepEqual(routeCalls, ["GET /projects"]);
  assert.deepEqual(useZeroOS.getState().projects.map((project) => project.id), ["p_fixture"]);
  assert.equal(await fs.readFile(sessionFile, "utf8"), before);
});

test("refresh, access changes and a second lifecycle have bounded hydration ownership", async () => {
  let calls = 0;
  const hydrate = async () => { calls += 1; };
  const firstPage = startupHydration.createStartupHydrationCoordinator();

  assert.equal(firstPage.transition("off", "projects", hydrate), null);
  await firstPage.transition("ready", "projects", hydrate);
  assert.equal(firstPage.transition("ready", "projects", hydrate), null);
  assert.equal(firstPage.transition("active", "projects", hydrate), null);
  await firstPage.transition("active", "conversations:user", hydrate);
  assert.equal(firstPage.transition("active", "conversations:user", hydrate), null);
  await firstPage.transition("active", "conversations:admin", hydrate);
  assert.equal(calls, 3, "each access hydrates once without repeating global projects");

  firstPage.transition("stopping", "projects", hydrate);
  firstPage.transition("off", "projects", hydrate);
  await firstPage.transition("ready", "projects", hydrate);
  assert.equal(calls, 4, "a new running lifecycle hydrates once");

  const refreshedPage = startupHydration.createStartupHydrationCoordinator();
  await refreshedPage.transition("active", "projects", hydrate);
  assert.equal(calls, 5, "a refreshed page gets its own one-time hydration");
});

test("deferred callbacks cannot begin after admission closes", async () => {
  let calls = 0;
  const coordinator = startupHydration.createStartupHydrationCoordinator();
  const pending = coordinator.transition("ready", "projects", async () => { calls += 1; });
  coordinator.transition("stopping", "projects", async () => { calls += 1; });
  await pending;
  assert.equal(calls, 0);
});

test("a delayed missing-store read cannot migrate browser projects after shutdown begins", async (t) => {
  ordinaryOperations.open("running");
  await writeProjects(false);
  const local = { id: "p_local", name: "Local", note: "", updatedAt: 2, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 };
  resetClient("ready");
  useZeroOS.setState({ projects: [local] });
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await productionRouteFetch(input, init);
    if (new URL(String(input)).pathname === "/projects" && !init?.method) await barrier;
    return response;
  });

  const hydration = useZeroOS.getState().hydrateProjects();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(routeCalls, ['GET /projects']);
  useZeroOS.setState({ lifecycle: "stopping" });
  ordinaryOperations.close();
  release();
  await hydration;

  assert.deepEqual(routeCalls, ["GET /projects"]);
  assert.deepEqual(useZeroOS.getState().projects, [local]);
  assert.equal(await fs.stat(projectsFile).then(() => true, () => false), false);
});

test("a started conversation hydration cannot migrate after its lifecycle lease closes", async (t) => {
  ordinaryOperations.open("running");
  const conversationFile = path.join(dataRoot, "conversations", "user.json");
  await fs.rm(conversationFile, { force: true });
  resetClient("ready");
  const conversation = {
    id: "c_local",
    title: "Local fixture",
    createdAt: 1,
    updatedAt: 1,
    messages: [{ id: "m_local", role: "user" as const, content: "Synthetic", createdAt: 1 }],
  };
  const state = useZeroOS.getState();
  useZeroOS.setState({
    access: "user",
    conversations: [conversation],
    currentId: conversation.id,
    workspaces: { ...state.workspaces, user: { conversations: [conversation], currentId: conversation.id } },
  });
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await productionRouteFetch(input, init);
    if (new URL(String(input)).pathname === "/conversations" && !init?.method) await barrier;
    return response;
  });

  const coordinator = startupHydration.createStartupHydrationCoordinator();
  const hydration = coordinator.transition(
    "ready",
    "conversations:user",
    (lease) => useZeroOS.getState().hydrateConversations("user", lease),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(routeCalls, ['GET /conversations']);
  coordinator.transition("stopping", "conversations:user", async () => undefined);
  useZeroOS.setState({ lifecycle: "stopping" });
  ordinaryOperations.close();
  release();
  await hydration;

  assert.deepEqual(routeCalls, ["GET /conversations"]);
  assert.equal(await fs.stat(conversationFile).then(() => true, () => false), false);
});

test("a started hydration lease stays invalid in a later eligible lifecycle", async () => {
  const coordinator = startupHydration.createStartupHydrationCoordinator();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let validAfterAwait = true;
  const pending = coordinator.transition("ready", "projects", async (lease) => {
    await gate;
    validAfterAwait = lease.valid();
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  coordinator.transition("stopping", "projects", async () => undefined);
  coordinator.transition("ready", "projects", async () => undefined);
  release();
  await pending;
  assert.equal(validAfterAwait, false);
});
