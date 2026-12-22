import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { disabledIdentityPresentation } from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import type { WorkspacePayload } from "../src/lib/zeroos/conversationDurability";
import type { AccessLevel, Conversation, Project } from "../src/lib/zeroos/types";

const values = new Map<string, string>();
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => void values.set(key, value),
  removeItem: (key: string) => void values.delete(key),
};
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { localStorage: storage, sessionStorage: storage, addEventListener: () => undefined },
});

const [{ conversationHasContent, useZeroOS }, { conversationDurability }, navigation] = await Promise.all([
  import("../src/lib/zeroos/store/index.ts"),
  import("../src/lib/zeroos/conversationApi.ts"),
  import("../src/lib/zeroos/chatNavigation.ts"),
]);

const accesses: AccessLevel[] = ["user", "advanced", "admin"];
const emptyWorkspace = (access: AccessLevel, revision = 0): WorkspacePayload => ({
  schemaVersion: 1,
  access,
  revision,
  conversations: [],
  currentId: "",
  savedAt: 1,
});
const contentConversation = (id: string, text: string): Conversation => ({
  id,
  title: text,
  createdAt: 1,
  updatedAt: 1,
  messages: [{ id: `m_${id}`, role: "user", content: text, createdAt: 1 }],
});
const project = (id: string): Project => ({ id, state: "active", name: id, note: "", updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 });

let canonical = Object.fromEntries(accesses.map(access => [access, emptyWorkspace(access)])) as Record<AccessLevel, WorkspacePayload>;
let canonicalProjects: Project[] = [];
let saves: Array<{ access: AccessLevel; conversations: Conversation[]; currentId: string; expectedRevision: number }> = [];

function installFetch(t: TestContext) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/conversations" && !init?.method) {
      const access = url.searchParams.get("access") as AccessLevel;
      return new Response(JSON.stringify({ ok: true, data: { exists: true, path: "fixture", workspace: canonical[access] } }), { status: 200 });
    }
    if (url.pathname === "/conversations/save" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as typeof saves[number];
      assert.equal(body.expectedRevision, canonical[body.access].revision);
      saves.push(structuredClone(body));
      canonical[body.access] = {
        ...canonical[body.access],
        revision: body.expectedRevision + 1,
        conversations: structuredClone(body.conversations),
        currentId: body.currentId,
      };
      return new Response(JSON.stringify({ ok: true, data: { path: "fixture", workspace: canonical[body.access] } }), { status: 200 });
    }
    if (url.pathname === "/projects" && !init?.method) {
      return new Response(JSON.stringify({ ok: true, data: { exists: true, path: "fixture", projects: canonicalProjects } }), { status: 200 });
    }
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url.pathname}`);
  });
}

async function drain(access: AccessLevel) {
  if (!conversationDurability.get(access).pending) return;
  await new Promise<void>(resolve => {
    const unsubscribe = conversationDurability.subscribe(() => {
      if (!conversationDurability.get(access).pending) {
        unsubscribe();
        resolve();
      }
    });
  });
}

async function reset() {
  for (const access of accesses) {
    await drain(access);
    if (conversationDurability.get(access).candidate && conversationDurability.get(access).recovery) {
      conversationDurability.discardRecovery(access);
    }
    await conversationDurability.resolve(access, async () => emptyWorkspace(access));
    conversationDurability.discardRecovery(access);
  }
  values.clear();
  canonical = Object.fromEntries(accesses.map(access => [access, emptyWorkspace(access)])) as Record<AccessLevel, WorkspacePayload>;
  canonicalProjects = [];
  saves = [];
  useZeroOS.setState({
    access: "user",
    lifecycle: "ready",
    projects: [],
    conversations: [],
    currentId: "",
    workspaces: {
      user: { conversations: [], currentId: "" },
      advanced: { conversations: [], currentId: "" },
      admin: { conversations: [], currentId: "" },
    },
    sending: false,
  });
}

function simulateReload(access: AccessLevel, conversations: Conversation[] = [], currentId = "") {
  const workspaces = { ...useZeroOS.getState().workspaces, [access]: { conversations, currentId } };
  useZeroOS.setState({ access, conversations, currentId, workspaces });
}

test("DRAFT-UX reproduction: a selected empty draft keeps its identity across full reload", async (t) => {
  await reset();
  installFetch(t);
  useZeroOS.getState().newConversation();
  const draftId = useZeroOS.getState().currentId;
  assert.ok(draftId);

  simulateReload("user");
  await useZeroOS.getState().hydrateConversations("user");

  assert.equal(useZeroOS.getState().currentId, draftId);
  assert.equal(useZeroOS.getState().conversations[0]?.id, draftId);
});

test('an unsent Imagine keeps its exact blank surface on reload without saving draft content',async t=>{
 await reset();installFetch(t);useZeroOS.getState().setNav('imagine');const id=useZeroOS.getState().currentId;
 simulateReload('user');useZeroOS.setState({nav:'chat'});await useZeroOS.getState().hydrateConversations('user');
 assert.equal(useZeroOS.getState().currentId,id);assert.equal(useZeroOS.getState().nav,'imagine');assert.equal(saves.length,0);
 assert.doesNotMatch(values.get('zeroos-chat-view-v1')??'',/messages|attachments|content|prompt/);
 useZeroOS.getState().newConversation();assert.equal(useZeroOS.getState().nav,'chat');assert.equal(saves.length,0);
});

test("the selected descriptor restores its draft without conflating an unrelated empty draft", async (t) => {
  await reset();
  installFetch(t);
  useZeroOS.getState().newConversation();
  const unrelated = structuredClone(useZeroOS.getState().conversations[0]);
  useZeroOS.getState().newConversation();
  const selectedId = useZeroOS.getState().currentId;

  simulateReload("user", [unrelated], unrelated.id);
  await useZeroOS.getState().hydrateConversations("user");

  assert.equal(useZeroOS.getState().currentId, selectedId);
  assert.deepEqual(new Set(useZeroOS.getState().conversations.map(item => item.id)), new Set([selectedId, unrelated.id]));
});

test("valid project ownership survives reload and a deleted project is detached from the same draft identity", async (t) => {
  await reset();
  installFetch(t);
  canonicalProjects = [project("p_valid")];
  useZeroOS.setState({ projects: canonicalProjects });
  useZeroOS.getState().newConversation("p_valid");
  const draftId = useZeroOS.getState().currentId;
  simulateReload("user");
  await useZeroOS.getState().hydrateConversations("user");
  useZeroOS.setState({ projects: [] });
  assert.equal(useZeroOS.getState().pushUser("must wait for project validation", []), "");
  assert.equal(navigation.selectedNewChatDraft("user")?.projectId, "p_valid");
  await useZeroOS.getState().hydrateProjects();
  assert.equal(useZeroOS.getState().conversations[0]?.id, draftId);
  assert.equal(useZeroOS.getState().conversations[0]?.projectId, "p_valid");
  assert.equal(navigation.selectedNewChatDraft("user")?.projectId, "p_valid");

  canonicalProjects = [];
  await useZeroOS.getState().hydrateProjects();
  assert.equal(useZeroOS.getState().conversations[0]?.id, draftId);
  assert.equal(useZeroOS.getState().conversations[0]?.projectId, undefined);
  assert.equal(navigation.selectedNewChatDraft("user")?.projectId, undefined);
});

test("a draft descriptor is confined to its access context", async (t) => {
  await reset();
  installFetch(t);
  useZeroOS.getState().newConversation();
  const userDraftId = useZeroOS.getState().currentId;

  simulateReload("advanced");
  await useZeroOS.getState().hydrateConversations("advanced");
  assert.equal(useZeroOS.getState().currentId, "");
  assert.equal(useZeroOS.getState().conversations.some(item => item.id === userDraftId), false);
  assert.equal(navigation.selectedNewChatDraft("advanced"), undefined);
  assert.equal(navigation.hasNewChatSelectionForAccess("advanced"), false);
  assert.equal(navigation.hasNewChatSelectionForAccess("user"), true);

  simulateReload("user");
  await useZeroOS.getState().hydrateConversations("user");
  assert.equal(useZeroOS.getState().currentId, userDraftId);
});

test("explicit discard prevents restoration", async (t) => {
  await reset();
  installFetch(t);
  useZeroOS.getState().newConversation();
  const discardedId = useZeroOS.getState().currentId;
  navigation.clearNewChatSelection();

  simulateReload("user");
  await useZeroOS.getState().hydrateConversations("user");
  assert.equal(useZeroOS.getState().conversations.some(item => item.id === discardedId), false);
  assert.equal(useZeroOS.getState().currentId, "");
});

test("invalid and oversized descriptors fail closed", async (t) => {
  await reset();
  installFetch(t);
  values.set("zeroos-chat-selection-user", "");
  const invalid = [
    "{",
    JSON.stringify({ version: 2, id: "c_12345678", access: "user", createdAt: 1 }),
    JSON.stringify({ version: 1, id: "server-conversation", access: "user", createdAt: 1 }),
    JSON.stringify({ version: 1, id: "c_12345678", access: "owner", createdAt: 1 }),
    JSON.stringify({ version: 1, id: "c_12345678", access: "user", createdAt: 1, messages: ["must not be stored"] }),
    "x".repeat(513),
  ];
  for (const value of invalid) {
    values.set(navigation.NEW_CHAT_SESSION_KEY, value);
    simulateReload("user");
    await useZeroOS.getState().hydrateConversations("user");
    assert.equal(navigation.hasNewChatSelection(), false);
    assert.deepEqual(useZeroOS.getState().conversations, []);
  }
});

test("R04 recovery containing older local work remains protected while the draft restores after explicit resolution", async (t) => {
  await reset();
  installFetch(t);
  const older = contentConversation("c_older001", "older local recovery work");
  conversationDurability.retain("user", [older], older.id);
  useZeroOS.getState().newConversation();
  const draftId = useZeroOS.getState().currentId;
  const retained = conversationDurability.export("user");

  simulateReload("user");
  await useZeroOS.getState().hydrateConversations("user");
  assert.equal(conversationDurability.export("user"), retained);
  assert.deepEqual(useZeroOS.getState().conversations, []);

  await useZeroOS.getState().resolveConversations("user");
  assert.equal(useZeroOS.getState().currentId, draftId);
  assert.equal(useZeroOS.getState().conversations[0]?.id, draftId);
  assert.match(conversationDurability.export("user"), /older local recovery work/);
});

test("an empty draft never enters canonical saves or Recents eligibility", async (t) => {
  await reset();
  installFetch(t);
  useZeroOS.getState().newConversation();
  const draft = useZeroOS.getState().conversations[0];
  assert.equal(conversationHasContent(draft), false);
  assert.equal(saves.length, 0);
  const descriptor = values.get(navigation.NEW_CHAT_SESSION_KEY) ?? "";
  assert.doesNotMatch(descriptor, /messages|attachment|content/);

  simulateReload("user");
  await useZeroOS.getState().hydrateConversations("user");
  assert.equal(conversationHasContent(useZeroOS.getState().conversations[0]), false);
  assert.equal(saves.length, 0);
});

test("the first real message promotes the restored identity exactly once", async (t) => {
  await reset();
  installFetch(t);
  useZeroOS.getState().newConversation();
  const draftId = useZeroOS.getState().currentId;
  simulateReload("user");
  await useZeroOS.getState().hydrateConversations("user");

  const messageId = useZeroOS.getState().pushUser("first durable message", []);
  assert.ok(messageId);
  await drain("user");

  assert.equal(saves.length, 1);
  assert.equal(saves[0].conversations.length, 1);
  assert.equal(saves[0].conversations[0].id, draftId);
  assert.deepEqual(saves[0].conversations[0].messages.map(message => message.id), [messageId]);
  assert.equal(useZeroOS.getState().conversations.filter(item => item.id === draftId).length, 1);
  assert.equal(useZeroOS.getState().conversations[0].messages.filter(message => message.id === messageId).length, 1);
  assert.equal(navigation.hasNewChatSelection(), false);
});

test("a stale descriptor cannot resurrect a server conversation that was deleted", async (t) => {
  await reset();
  installFetch(t);
  useZeroOS.getState().newConversation();
  const deletedId = useZeroOS.getState().currentId;
  values.set("zeroos-chat-selection-user", deletedId);

  simulateReload("user");
  await useZeroOS.getState().hydrateConversations("user");

  assert.equal(useZeroOS.getState().conversations.some(item => item.id === deletedId), false);
  assert.equal(navigation.hasNewChatSelection(), false);
});

test("reselecting a saved Chat observes the other app's latest answer without adopting its selection or dropping a draft",async t=>{
  await reset();
  installFetch(t);
  useZeroOS.getState().newConversation();
  const blank=useZeroOS.getState().currentId, prior=contentConversation('c_abcdefgh','First turn');
  canonical.user={...emptyWorkspace('user',1),conversations:[prior],currentId:prior.id};
  await useZeroOS.getState().hydrateConversations('user');
  const extra=contentConversation('c_12345678','Other');
  canonical.user={...canonical.user,revision:2,currentId:extra.id,conversations:[extra,{...prior,messages:[
    ...prior.messages,{id:'m_reply',role:'assistant',content:'Second reply',createdAt:2}]}]};
  const draft={text:'not yet sent',files:[]};
  const key=JSON.stringify(['user',prior.id]);
  useZeroOS.setState({composerDrafts:{[key]:draft},composerDraftIdentity:'disabled'});
  useZeroOS.getState().selectConversation(prior.id);
  await new Promise<void>(resolve=>setImmediate(resolve));
  const state=useZeroOS.getState();
  assert.equal(state.currentId,prior.id);
  assert.equal(state.conversations.find(row=>row.id===prior.id)?.messages.at(-1)?.content,'Second reply');
  assert.equal(state.composerDrafts[key],draft);
  assert.ok(state.conversations.some(row=>row.id===blank));
  assert.equal(conversationDurability.get('user').revision,2);
  assert.equal(saves.length,0);
});

test("an older reselect cannot replace the newer choice or replies, even if the transport ignores cancellation", async t => {
  await reset();
  const a=contentConversation('a','A'), b=contentConversation('b','B');
  const original={...emptyWorkspace('user',1),currentId:'a',conversations:[a,b]};
  assert.ok(conversationDurability.accept('user',original,conversationDurability.ticket('user')));
  simulateReload('user',[a,b],'a');
  const reads:Array<(work:WorkspacePayload)=>void>=[];
  t.mock.method(globalThis,'fetch',async (_input:RequestInfo|URL,init?:RequestInit)=>{
    assert.equal(init?.method ?? 'GET','GET');
    const workspace=await new Promise<WorkspacePayload>(resolve=>reads.push(resolve));
    return Response.json({ok:true,data:{exists:true,workspace}});
  });
  useZeroOS.getState().selectConversation('a');
  useZeroOS.getState().selectConversation('b');
  assert.equal(reads.length,2);
  reads[1]({...original,revision:3,conversations:[a,contentConversation('b','Fresh')]});
  await new Promise<void>(resolve=>setImmediate(resolve));
  reads[0]({...original,revision:2});
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(useZeroOS.getState().currentId,'b');
  assert.equal(useZeroOS.getState().conversations[1].messages[0].content,'Fresh');
  assert.equal(conversationDurability.get('user').revision,3);
});

test("focus ignores unsafe snapshots and leaves retained local work and blank chats alone", async t => {
  await reset();
  const original=contentConversation('a','Original');
  const base={...emptyWorkspace('user',4),currentId:'a',conversations:[original]};
  assert.ok(conversationDurability.accept('user',base,conversationDurability.ticket('user')));
  simulateReload('user',[original],'a');
  useZeroOS.setState({nav:'chat'});
  let calls=0;
  const newer={...base,revision:5,conversations:[contentConversation('a','New')]};
  let candidate:WorkspacePayload=newer;
  t.mock.method(globalThis,'fetch',async ()=>{calls++;return Response.json({ok:true,data:{exists:true,workspace:candidate}});});
  for(const invalid of [{...newer,revision:3},{...newer,access:'admin' as const},{...newer,conversations:[]},
    {...newer,conversations:[{...original,experience:'zer0' as const}]},{...newer,conversations:[{...original,state:'deleted' as const}]}]){
    candidate=invalid;
    await useZeroOS.getState().refreshSelectedConversation();
    assert.equal(useZeroOS.getState().conversations[0],original);
    assert.equal(conversationDurability.get('user').revision,4);
  }
  assert.equal(calls,5);
  const end=conversationDurability.beginGeneration('user'); assert.ok(end);
  await useZeroOS.getState().refreshSelectedConversation(); end();
  candidate=newer;
  const pending=useZeroOS.getState().refreshSelectedConversation();
  conversationDurability.retain('user',[contentConversation('a','Unsaved')],'a');
  await pending;
  await useZeroOS.getState().refreshSelectedConversation();
  assert.equal(calls,6);
  assert.equal(conversationDurability.get('user').candidate?.conversations[0].title,'Unsaved');
  assert.equal(useZeroOS.getState().conversations[0],original);
  await reset();
  useZeroOS.getState().newConversation();
  await useZeroOS.getState().refreshSelectedConversation();
  assert.equal(calls,6);
});

for (const focusFirst of [false, true]) test("required tab hydration wins when focus arrives " +
    (focusFirst ? "before it" : "during it"), async t => {
  await reset();
  const a = contentConversation('a', 'Original');
  const base = {...emptyWorkspace('user', 4), currentId:'a', conversations:[a]};
  assert.ok(conversationDurability.accept('user', base, conversationDurability.ticket('user')));
  simulateReload('user', [a], 'a');
  useZeroOS.setState({nav:'chat'});
  const reads: Array<(workspace: WorkspacePayload) => void> = [];
  t.mock.method(globalThis, 'fetch', async (_input:RequestInfo|URL, init?:RequestInit) => {
    assert.equal(init?.method ?? 'GET', 'GET');
    // Even a transport which ignores abort must not let a refresh steal the hydration ticket.
    const workspace = await new Promise<WorkspacePayload>(resolve => reads.push(resolve));
    return Response.json({ok:true, data:{exists:true, workspace}});
  });
  const { refreshSelectedConversation, hydrateConversations } = useZeroOS.getState();
  const earlier = focusFirst ? refreshSelectedConversation() : undefined;
  const hydration = hydrateConversations('user', { valid: () => true });
  const focus = earlier ?? refreshSelectedConversation();
  if (reads.length > 1) reads[focusFirst ? 0 : 1]({...base, revision:5});
  await focus;
  reads[focusFirst ? 1 : 0]({...base, revision:6, conversations:[contentConversation('a','Required')]});
  assert.equal(await hydration, true);
  assert.equal(reads.length, focusFirst ? 2 : 1);
  assert.equal(useZeroOS.getState().conversations[0].title, 'Required');
  assert.equal(conversationDurability.get('user').revision, 6);
  const resumed = refreshSelectedConversation();
  reads.at(-1)!({...base, revision:7, conversations:[contentConversation('a','After hydration')]});
  await resumed;
  assert.equal(conversationDurability.get('user').revision, 7);
});

for (const trigger of ['models focus', 'open history', 'history focus'] as const) {
  test('ordinary changes from ZER0 refresh the saved Chat list on ' + trigger, async t => {
    await reset();
    const original = contentConversation('c_abcdefgh', 'Arithmetic');
    const base = {...emptyWorkspace('user', 1), currentId: original.id, conversations: [original]};
    assert.ok(conversationDurability.accept('user',base,conversationDurability.ticket('user')));
    simulateReload('user',[original],original.id);
    const incoming = contentConversation('c_12345678', 'Juniper');
    const updated: Conversation = {...original, messages: [...original.messages,
      { id: 'm_4', role: 'assistant', content: 'Fourth reply', createdAt: 2 }]};
    const remote = {...base, revision: 2, currentId: incoming.id, conversations: [updated, incoming]};
    const draft = { text: 'Keep my draft', files: [] };
    const key = JSON.stringify(['user',original.id]);
    useZeroOS.setState({nav:trigger === 'history focus' ? 'history' : 'models',
      composerDrafts:{[key]:draft},composerDraftIdentity:'disabled'});
    const methods: string[] = [];
    t.mock.method(globalThis,'fetch', async (_input:RequestInfo|URL,init?:RequestInit) => {
      methods.push(init?.method ?? 'GET');
      return Response.json({ok:true,data:{exists:true, workspace:remote}});
    });
    if (trigger === 'open history') {
      useZeroOS.getState().setNav('history');
      await new Promise<void>(resolve=>setImmediate(resolve));
    } else await useZeroOS.getState().refreshSelectedConversation();
    const state = useZeroOS.getState();
    assert.equal(state.nav,trigger === 'models focus' ? 'models' : 'history');
    assert.equal(state.currentId,original.id);
    assert.equal(state.composerDrafts[key],draft);
    assert.deepEqual(methods,['GET']);
    assert.equal(state.conversations.find(c=>c.id===original.id)?.messages.at(-1)?.content,'Fourth reply');
    assert.equal(state.conversations.find(c=>c.id===incoming.id)?.title,'Juniper');
    assert.equal(conversationDurability.get('user').revision,2);
  });
}


test('Search shows a Chat saved by ZER0 while Models retains a local-only New chat and unsent text', async t => {
  await reset();
  const original = contentConversation('c_abcdefgh', 'Arithmetic');
  const base = { ...emptyWorkspace('user', 1), currentId: original.id, conversations: [original] };
  assert.ok(conversationDurability.accept('user', base, conversationDurability.ticket('user')));
  simulateReload('user', [original], original.id);
  useZeroOS.getState().newConversation();
  const draftId = useZeroOS.getState().currentId;
  assert.ok(draftId && draftId !== original.id);
  assert.ok(!conversationDurability.canonicalConversationIds('user').has(draftId));
  const key = JSON.stringify(['user', draftId]);
  const draft = { text: 'Do not send or discard this text', files: [] };
  useZeroOS.setState({ composerDrafts: { [key]: draft }, composerDraftIdentity: 'disabled' });
  useZeroOS.getState().setNav('models');
  const incoming = contentConversation('c_12345678', 'Juniper');
  const remote = { ...base, revision: 2, currentId: incoming.id, conversations: [original, incoming] };
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push([init?.method ?? 'GET', url.pathname, url.searchParams.get('access')].join(' '));
    return Response.json({ ok: true, data: { exists: true, workspace: remote } });
  });
  useZeroOS.getState().setNav('history');
  await new Promise<void>(resolve => setImmediate(resolve));
  const state = useZeroOS.getState();
  assert.equal(state.nav, 'history');
  assert.equal(state.currentId, draftId);
  assert.equal(state.composerDrafts[key], draft);
  assert.equal(state.conversations.filter(c => c.id === draftId && c.messages.length === 0).length, 1);
  assert.deepEqual({ requests, title: state.conversations.find(c => c.id === incoming.id)?.title,
    revision: conversationDurability.get('user').revision },
  { requests: ['GET /conversations user'], title: 'Juniper', revision: 2 });
  assert.ok(!conversationDurability.canonicalConversationIds('user').has(draftId));
});

test("Search refresh never adopts a remote row with the local draft ID or a stale draft lease", async t => {
  await reset();
  const original = contentConversation("c_abcdefgh", "Arithmetic");
  const base = { ...emptyWorkspace("user", 1), currentId: original.id, conversations: [original] };
  assert.ok(conversationDurability.accept("user", base, conversationDurability.ticket("user")));
  simulateReload("user", [original], original.id);
  useZeroOS.getState().newConversation();
  const draftId = useZeroOS.getState().currentId;
  const local = useZeroOS.getState().conversations;
  const collision = contentConversation(draftId, "Remote name");
  useZeroOS.getState().setNav("models");
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.method ?? "GET", "GET");
    reads++;
    if (reads === 2) navigation.clearNewChatSelection();
    const rows = reads === 1 ? [original, collision] : [original, contentConversation("c_12345678", "Newer")];
    return Response.json({ok: true, data: {exists: true, workspace: {...base, conversations: rows, revision: 2}}});
  });
  for (let i = 0; i < 3; i++) {
    await useZeroOS.getState().refreshSelectedConversation();
    assert.equal(useZeroOS.getState().currentId, draftId);
    assert.equal(useZeroOS.getState().conversations, local);
    assert.equal(conversationDurability.get("user").revision, 1);
  }
  assert.equal(reads, 2);
});
