import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { archiveProject as archiveProjectApi, restoreProject as restoreProjectApi } from "../src/lib/zeroos/projectsApi.ts";
import { requiresJsonContentType } from "../server/requestGuard.ts";

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => void values.set(key, value),
  removeItem: (key: string) => void values.delete(key) };
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
Object.defineProperty(globalThis, "window", { configurable: true,
  value: { localStorage: storage, sessionStorage: storage, addEventListener: () => undefined } });

const [{ useZeroOS }, navigation, { ProjectsView, projectArchiveLists }] = await Promise.all([
  import("../src/lib/zeroos/store/index.ts"),
  import("../src/lib/zeroos/chatNavigation.ts"),
  import("../src/components/zeroos/workspace.tsx"),
]);
const project = (id: string, state: "active" | "archived") => ({ id, name: id, note: "note", state,
  updatedAt: 1, ...(state === "archived" ? { archivedAt: 2 } : {}),
  chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 });
const chat = (id: string, projectId?: string) => ({ id, title: id, createdAt: 1, updatedAt: 1,
  ...(projectId ? { projectId } : {}), messages: [{ id: `m_${id}`, role: "user" as const, content: "hello", createdAt: 1 }] });

for (const [operation, invoke, resultingState] of [
  ["archive", (id: string) => archiveProjectApi(id, { token: "fixture-review", selected: [] }), "archived"],
  ["restore", restoreProjectApi, "active"],
] as const) {
  test(`Project ${operation} sends JSON admitted by the Supervisor request guard`, async t => {
    let request: Request | undefined;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      request = new Request(input, init);
      return Response.json({ ok: true, data: project("p_fixture", resultingState) });
    });

    assert.equal((await invoke("p_fixture")).state, resultingState);
    assert.ok(request);
    assert.equal(new URL(request.url).pathname, `/projects/p_fixture/${operation}`);
    assert.equal(request.method, "POST");
    assert.equal(request.credentials, "include");
    assert.equal(requiresJsonContentType(new URL(request.url).pathname, request.method), true);
    assert.equal(request.headers.get("content-type"), "application/json");
    assert.deepEqual(await request.json(), operation === "archive" ? { token: "fixture-review", selected: [] } : {});
  });
}

function reset() {
  values.clear();
  const conversations = [chat("archived-chat", "archived"), chat("ordinary")];
  useZeroOS.setState({ access: "user", lifecycle: "ready", projects: [project("active", "active"), project("archived", "archived")],
    conversations, currentId: "ordinary", workspaces: { user: { conversations, currentId: "ordinary" },
      advanced: { conversations: [], currentId: "" }, admin: { conversations: [], currentId: "" } }, sending: false });
}

test("Active Projects view hides archived records and offers an Archived owner list", () => {
  reset();
  const html = renderToStaticMarkup(createElement(ProjectsView));
  assert.match(html, /Active/);
  assert.match(html, /Archived/);
  const lists = projectArchiveLists(useZeroOS.getState().projects);
  assert.deepEqual(lists.active.map(p => p.id), ["active"]);
  assert.deepEqual(lists.archived.map(p => p.id), ["archived"]);
});

test("stale browser state cannot start or move a chat into an archived Project", () => {
  reset();
  const before = useZeroOS.getState().conversations;
  useZeroOS.getState().newConversation("archived");
  assert.deepEqual(useZeroOS.getState().conversations, before);
  useZeroOS.getState().moveConversationToProject("ordinary", "archived");
  assert.equal(useZeroOS.getState().conversations.find(c => c.id === "ordinary")?.projectId, undefined);
  navigation.setNewChatProjectSelection("archived");
  assert.equal(useZeroOS.getState().pushUser("stale request", []), "");
  assert.deepEqual(useZeroOS.getState().conversations, before);
});

test("archived chat remains inspectable while client mutations and continuation are withheld", async () => {
  reset();
  useZeroOS.getState().selectConversation("archived-chat");
  assert.equal(useZeroOS.getState().currentId, "archived-chat");
  const before = structuredClone(useZeroOS.getState().conversations);
  useZeroOS.getState().renameConversation("archived-chat", "changed");
  useZeroOS.getState().pinConversation("archived-chat", true);
  useZeroOS.getState().deleteConversation("archived-chat");
  useZeroOS.getState().moveConversationToProject("archived-chat", null);
  assert.equal(useZeroOS.getState().pushUser("new turn", []), "");
  assert.equal(await useZeroOS.getState().continueConversation("archived-chat"), false);
  assert.deepEqual(useZeroOS.getState().conversations, before);
});

test("Archive clears current Project draft authority; Restore makes the same Project usable again", async t => {
  reset();
  useZeroOS.getState().newConversation("active");
  const oldDraft = useZeroOS.getState().currentId;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const pathname = new URL(String(input)).pathname;
    if(pathname==='/session')return new Response(null,{status:204});
    if(pathname==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api'});
    if(pathname==='/identity/context')return Response.json({data:{status:'ready',context:{account:'studio',sessionId:'synthetic',writer:'ok',subcontexts:{content:true,admin:true}}}});
    if (pathname === "/projects/active/archive-review") return Response.json({ ok: true, data: { project: project("active", "active"), token: "fixture", revisions: {user:0,advanced:0,admin:0}, members: [] } });
    if (pathname === "/conversations") return Response.json({ ok: true, data: { exists: true, workspace: {schemaVersion:1,access:new URL(String(input)).searchParams.get("access"),revision:0,savedAt:1,currentId:"",conversations:[]} } });
    if (pathname === "/projects/active/archive") return new Response(JSON.stringify({ ok: true, data: project("active", "archived") }), { status: 200 });
    if (pathname === "/projects/active/restore") return new Response(JSON.stringify({ ok: true, data: project("active", "active") }), { status: 200 });
    throw new Error(`Unexpected request ${pathname}`);
  });
  const {revalidateStudioAccess,studioContentAllowed}=await import('../src/lib/zeroos/studioAccess');
  await revalidateStudioAccess();
  assert.equal(studioContentAllowed(),true);
  assert.equal(await useZeroOS.getState().archiveProject("active"), true);
  assert.equal(useZeroOS.getState().projects.find(p => p.id === "active")?.state, "archived");
  assert.notEqual(navigation.newChatProjectId(), "active");
  assert.equal(useZeroOS.getState().currentId === oldDraft && useZeroOS.getState().conversations.find(c => c.id === oldDraft)?.projectId === "active", false);
  useZeroOS.getState().newConversation();
  assert.equal(useZeroOS.getState().conversations.find(c => c.id === useZeroOS.getState().currentId)?.projectId, undefined);
  assert.equal(await useZeroOS.getState().restoreProject("active"), true);
  useZeroOS.getState().newConversation("active");
  assert.equal(useZeroOS.getState().conversations.find(c => c.id === useZeroOS.getState().currentId)?.projectId, "active");
});
