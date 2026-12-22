import {harness,elements,words} from './phase2dUiHarness';
import assert from "node:assert/strict";
import test, { before } from "node:test";
import { disabledIdentityPresentation } from "./runtimeAvailability.fixture";
// The standalone store and its fresh-process checks have no AppShell to initialize presentation.
before(disabledIdentityPresentation);
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { WorkspacePayload } from "../src/lib/zeroos/conversationDurability";
import type { AccessLevel, Conversation } from "../src/lib/zeroos/types";

type Candidate = {
  conversations: Conversation[];
  currentId: string;
  baseRevision: number | null;
};

function conversation(id: string, title = id): Conversation {
  return {
    id,
    title,
    createdAt: 1,
    updatedAt: 1,
    messages: [{ id: `message-${id}`, role: "user", content: title, createdAt: 1 }],
  };
}

function workspace(
  revision: number,
  title: string,
  access: AccessLevel = "user",
): WorkspacePayload {
  const current = conversation("canonical", title);
  return {
    schemaVersion: 1,
    access,
    revision,
    currentId: current.id,
    conversations: [current],
    savedAt: 1,
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    value: (key: string) => values.get(key),
  };
}

function stored(candidate: Candidate | null, recovery: Candidate | null) {
  return JSON.stringify({ candidate, recovery });
}

const previousRecovery: Candidate = {
  conversations: [conversation("recovered", "previous local recovery")],
  currentId: "recovered",
  baseRevision: 4,
};
const recoveryKey = "zeroos-chat-recovery-user";
const rawInvalid = JSON.stringify({ candidate: null, recovery: { ...previousRecovery, baseRevision: "invalid", unique: "untrusted retained bytes" } });
const browserStorage = memoryStorage({
  "zeroos-chat-recovery-advanced": rawInvalid,
  "zeroos-chat-recovery-admin": stored(null, previousRecovery),
  [recoveryKey]: stored(null, previousRecovery),
});
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: browserStorage,
});
Object.defineProperty(globalThis, "sessionStorage", {
  configurable: true,
  value: browserStorage,
});
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    localStorage: browserStorage,
    sessionStorage: browserStorage,
    addEventListener: () => {},
  },
});

const durabilityModule = await import("../src/lib/zeroos/conversationDurability");
const noticeModule = await import("../src/components/zeroos/ConversationSaveNotice");
const { useZeroOS } = await import("../src/lib/zeroos/store/index");
const { conversationDurability } = await import("../src/lib/zeroos/conversationApi");
const { ConversationDurability } = durabilityModule;
const { SaveNotice } = noticeModule;

function notice(state: ReturnType<InstanceType<typeof ConversationDurability>["get"]>) {
  return renderToStaticMarkup(createElement(SaveNotice, {
    state,
    onExport: () => {},
    onLoad: () => {},
    onDiscard: () => {},
  }));
}

test("recovery-only reconstruction waits for canonical adoption without manufacturing a conflict", () => {
  const storage = memoryStorage({ [recoveryKey]: stored(null, previousRecovery) });
  const durability = new ConversationDurability(async () => workspace(6, "unused"), storage);
  const initial = durability.get("user");

  assert.equal(initial.candidate, null);
  assert.deepEqual(initial.recovery, previousRecovery);
  assert.equal(initial.restored, false);
  assert.equal(initial.status, "loading");
  assert.equal(initial.revision, null);
  assert.equal(durability.canEdit("user"), false);
  assert.equal(durability.beginGeneration("user"), null);
  assert.equal(durability.needsUnloadWarning(), true);
  assert.equal(storage.value(recoveryKey), stored(null, previousRecovery));

  const initialNotice = notice(initial);
  assert.match(initialNotice, /Waiting to load the canonical conversation workspace/);
  assert.match(initialNotice, /not confirmed loaded/);
  assert.doesNotMatch(initialNotice, /loaded for this page/);
  assert.doesNotMatch(initialNotice, /Resolve the recovery copy/);
  assert.doesNotMatch(initialNotice, /Load server version/);

  let adopted = false;
  const accepted = durability.accept("user", workspace(6, "canonical after remount"), durability.ticket("user"), () => {
    assert.equal(durability.canEdit("user"), false, "store adoption happens before release");
    assert.equal(durability.get("user").revision, null);
    adopted = true;
  });
  assert.equal(accepted, true);
  assert.equal(adopted, true);
  assert.equal(durability.get("user").status, "saved");
  assert.equal(durability.get("user").revision, 6);
  assert.deepEqual(durability.get("user").recovery, previousRecovery);
  assert.equal(durability.canEdit("user"), true);
  const end = durability.beginGeneration("user");
  assert.ok(end);
  end();

  const loadedNotice = notice(durability.get("user"));
  assert.match(loadedNotice, /canonical conversation workspace was loaded for this page/i);
  assert.match(loadedNotice, /previous recovery copy/);
  assert.match(loadedNotice, /does not restrict ordinary work/i);
  assert.doesNotMatch(loadedNotice, /continuously current|currently fresh/i);
  assert.match(durability.export("user"), /previous local recovery/);

  const repeated = new ConversationDurability(async () => workspace(7, "unused"), storage);
  assert.equal(repeated.get("user").status, "loading");
  assert.equal(repeated.get("user").restored, false);
  assert.equal(repeated.get("user").revision, null);
  assert.equal(repeated.canEdit("user"), false);
  assert.deepEqual(repeated.get("user").recovery, previousRecovery);
  assert.equal(repeated.accept("user", workspace(7, "canonical after second remount"), repeated.ticket("user")), true);
  assert.equal(repeated.canEdit("user"), true);
  assert.deepEqual(repeated.get("user").recovery, previousRecovery);
});

test("actual API hydration adopts the canonical store before recovery-only gates open", async (t) => {
  const fallback = conversation("fallback", "browser fallback");
  useZeroOS.setState({
    access: "user",
    conversations: [fallback],
    currentId: fallback.id,
    workspaces: {
      ...useZeroOS.getState().workspaces,
      user: { conversations: [fallback], currentId: fallback.id },
    },
  });
  const canonical = workspace(7, "canonical from API");
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    assert.match(String(input), /\/conversations\?access=user$/);
    return new Response(JSON.stringify({
      ok: true,
      data: { exists: true, path: "/synthetic/conversations.json", workspace: canonical },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  let adoptedWhileBlocked = false;
  const unsubscribe = useZeroOS.subscribe((state) => {
    if (state.conversations[0]?.title !== "canonical from API") return;
    adoptedWhileBlocked = true;
    assert.equal(conversationDurability.canEdit("user"), false);
    assert.equal(conversationDurability.get("user").revision, null);
  });
  await useZeroOS.getState().hydrateConversations("user");
  unsubscribe();

  assert.equal(adoptedWhileBlocked, true);
  assert.equal(useZeroOS.getState().conversations[0]?.title, "canonical from API");
  assert.equal(conversationDurability.get("user").revision, 7);
  assert.equal(conversationDurability.canEdit("user"), true);
  assert.match(conversationDurability.export("user"), /previous local recovery/);
});

test("failed recovery-only hydration remains unconfirmed and preserves exact bytes", async () => {
  const storage = memoryStorage({ [recoveryKey]: stored(null, previousRecovery) });
  const durability = new ConversationDurability(async () => workspace(1, "unused"), storage);
  const before = durability.export("user");
  durability.fail("user", new Error("synthetic canonical load failed"));

  assert.equal(durability.canEdit("user"), false);
  assert.equal(durability.beginGeneration("user"), null);
  assert.equal(durability.export("user"), before);
  assert.equal(storage.value(recoveryKey), stored(null, previousRecovery));
  const html = notice(durability.get("user"));
  assert.match(html, /synthetic canonical load failed/);
  assert.match(html, /not confirmed loaded/);
  assert.doesNotMatch(html, /loaded for this page/);

  await assert.rejects(
    durability.resolve("user", async () => { throw new Error("still unavailable"); }),
    /still unavailable/,
  );
  assert.equal(durability.canEdit("user"), false);
  assert.equal(durability.export("user"), before);
});

test("candidate-only and candidate-plus-recovery payloads retain their explicit locks", () => {
  for (const recovery of [null, previousRecovery]) {
    const candidate = {
      conversations: [conversation("candidate", "unresolved current candidate")],
      currentId: "candidate",
      baseRevision: 4,
    };
    const storage = memoryStorage({ [recoveryKey]: stored(candidate, recovery) });
    const durability = new ConversationDurability(async () => workspace(5, "unused"), storage);
    const state = durability.get("user");
    assert.equal(state.restored, true);
    assert.equal(state.status, "conflict");
    assert.equal(durability.canEdit("user"), false);
    assert.equal(durability.accept("user", workspace(5, "late"), durability.ticket("user")), false);
    assert.match(notice(state), /Resolve the unsaved local candidate/);
    assert.match(durability.export("user"), /unresolved current candidate/);
    if (recovery) assert.match(durability.export("user"), /previous local recovery/);
  }
});

test("malformed storage is never classified as a safe recovery-only payload", () => {
  const malformed = JSON.stringify({
    candidate: null,
    recovery: { ...previousRecovery, baseRevision: "not-a-revision" },
  });
  const storage = memoryStorage({ [recoveryKey]: malformed });
  const durability = new ConversationDurability(async () => workspace(1, "unused"), storage);
  const state = durability.get("user");

  assert.equal(state.restored, true);
  assert.equal(state.status, "error");
  assert.equal(state.storageWarning, true);
  assert.equal(durability.canEdit("user"), false);
  assert.equal(durability.accept("user", workspace(1, "late"), durability.ticket("user")), false);
  assert.equal(storage.value(recoveryKey), malformed);
  const html = notice(state);
  assert.match(html, /could not be read/);
  assert.match(html, /unavailable or unreadable/);
  assert.doesNotMatch(html, /Export your copy now/);
});

test("stale and active-request completions cannot release recovery-only hydration", () => {
  const storage = memoryStorage({ [recoveryKey]: stored(null, previousRecovery) });
  const stale = new ConversationDurability(async () => workspace(1, "unused"), storage);
  stale.retain("user", [conversation("new", "new local work")], "new");
  assert.equal(stale.accept("user", workspace(1, "stale"), 0), false);
  assert.match(stale.export("user"), /new local work/);

  const activeStorage = memoryStorage({ [recoveryKey]: stored(null, previousRecovery) });
  const active = new ConversationDurability(async () => workspace(1, "unused"), activeStorage);
  const end = active.attachGeneration("user");
  assert.equal(active.accept("user", workspace(1, "active"), active.ticket("user")), false);
  assert.equal(active.canEdit("user"), false);
  end();
  assert.equal(active.accept("user", workspace(1, "accepted"), active.ticket("user")), true);

  const completionStorage = memoryStorage({ [recoveryKey]: stored(null, previousRecovery) });
  const completion = new ConversationDurability(async () => workspace(2, "unused"), completionStorage);
  const finish = completion.attachGeneration("user");
  let applied = false;
  assert.equal(completion.acceptGeneration("user", workspace(2, "published reply"), () => {
    assert.equal(completion.get("user").revision, null);
    assert.equal(completion.canEdit("user"), false);
    applied = true;
  }), true);
  assert.equal(applied, true);
  assert.equal(completion.get("user").revision, 2);
  assert.deepEqual(completion.get("user").recovery, previousRecovery);
  finish();
});

test("two-copy refusal, export, confirmed discard and unload warning remain unchanged", async () => {
  const candidate: Candidate = {
    conversations: [conversation("candidate", "newer unsaved candidate")],
    currentId: "candidate",
    baseRevision: 4,
  };
  const storage = memoryStorage({ [recoveryKey]: stored(candidate, previousRecovery) });
  const durability = new ConversationDurability(async () => workspace(5, "unused"), storage);
  const exported = durability.export("user");
  assert.match(exported, /newer unsaved candidate/);
  assert.match(exported, /previous local recovery/);
  assert.equal(durability.needsUnloadWarning(), true);
  await assert.rejects(
    durability.resolve("user", async () => workspace(5, "canonical")),
    /discard the previous recovery copy/,
  );
  durability.discardRecovery("user");
  assert.match(durability.export("user"), /newer unsaved candidate/);
  assert.doesNotMatch(durability.export("user"), /previous local recovery/);
  assert.equal(durability.needsUnloadWarning(), true);
});

test("other-view notices distinguish unsaved candidates from retained same-owner recovery", () => {
  const candidate: Candidate = {
    conversations: [conversation("candidate", "unsaved other-view work")],
    currentId: "candidate",
    baseRevision: 4,
  };
  const candidateDurability = new ConversationDurability(
    async () => workspace(5, "unused"),
    memoryStorage({ "zeroos-chat-recovery-admin": stored(candidate, null) }),
  );
  const recoveryDurability = new ConversationDurability(
    async () => workspace(5, "unused"),
    memoryStorage({ "zeroos-chat-recovery-admin": stored(null, previousRecovery) }),
  );

  const candidateHtml = renderToStaticMarkup(createElement(noticeModule.OtherViewSaveNotice, {
    access: "admin",
    state: candidateDurability.get("admin"),
    onOpen: () => {},
  }));
  assert.match(candidateHtml, /Unsaved conversation work/);
  assert.match(candidateHtml, /retained in your admin workspace view/);
  assert.doesNotMatch(candidateHtml, /same-(owner|person)/);
  assert.doesNotMatch(candidateHtml, /permission|granted access/i);

  const recoveryHtml = renderToStaticMarkup(createElement(noticeModule.OtherViewSaveNotice, {
    access: "admin",
    state: recoveryDurability.get("admin"),
    onOpen: () => {},
  }));
  assert.match(recoveryHtml, /previous recovery copy/);
  assert.match(recoveryHtml, /retained in your admin workspace view/);
  assert.doesNotMatch(recoveryHtml, /same-(owner|person)/);
  assert.match(recoveryHtml, /does not restrict the current view/);
  assert.doesNotMatch(recoveryHtml, /Unsaved conversation work/);
});


// Invoke the real notice's event closures with a minimal hook dispatcher;
// markup below still uses React's server renderer. This is not browser focus testing.
function noticeActions() {
 return {
  onExport:()=>{const h=harness(()=>noticeModule.ConversationSaveNotice());try{const tree=h.render();const n=elements(tree).find(node=>node.type===SaveNotice)!;((n.props as unknown as {onExport:()=>void}).onExport)();}finally{h.restore();}},
  onDiscard:(confirm=true)=>{const h=harness(()=>noticeModule.ConversationSaveNotice());try{let tree=h.render();const n=elements(tree).find(node=>node.type===SaveNotice)!;((n.props as unknown as {onDiscard:(e:unknown)=>void}).onDiscard)({currentTarget:{focus(){}}});tree=h.render();const button=elements(tree).find(node=>typeof node.props.onClick==='function'&&words(node)===(confirm?'Discard recovery copy':'Cancel'))!;(button.props.onClick as ()=>void)();}finally{h.restore();}},
 };
}

function selectSyntheticView(access: AccessLevel) {
  const current = conversation(`fallback-${access}`);
  useZeroOS.setState({ access, conversations: [current], currentId: current.id,
    workspaces: { ...useZeroOS.getState().workspaces, [access]: { conversations: [current], currentId: current.id } } });
}

test("malformed raw bytes survive real failed/successful replacement, export, updates and reconstruction until confirmed discard", async (t) => {
  selectSyntheticView("advanced");
  const key = "zeroos-chat-recovery-advanced";
  let failure = true;
  t.mock.method(globalThis, "fetch", async () => {
    if (failure) throw new Error("synthetic unavailable");
    return new Response(JSON.stringify({ ok: true, data: { exists: true, workspace: workspace(8, "adopted", "advanced") } }));
  });
  await assert.rejects(useZeroOS.getState().resolveConversations("advanced"), /unavailable/);
  assert.equal(browserStorage.value(key), rawInvalid);
  failure = false;
  await useZeroOS.getState().resolveConversations("advanced");
  assert.equal(useZeroOS.getState().conversations[0].title, "adopted");
  assert.equal(browserStorage.value(key), rawInvalid, "canonical adoption must preserve untrusted raw bytes");
  assert.equal(conversationDurability.canEdit("advanced"), false, "raw data requires explicit handling");
  const html = notice(conversationDurability.get("advanced"));
  assert.match(html, /untrusted raw/i);
  assert.match(html, /Export untrusted raw/);
  assert.match(html, /Discard recovery copy/);
  assert.equal(conversationDurability.needsUnloadWarning(), true);
  const exported = conversationDurability.export("advanced");
  assert.equal((JSON.parse(exported) as { untrustedRawRecovery: string }).untrustedRawRecovery, rawInvalid);
  assert.equal((JSON.parse(exported) as { unsaved: unknown }).unsaved, null);
  let blob: Blob | undefined;
  t.mock.method(URL, "createObjectURL", (value: Blob) => { blob = value; return "blob:synthetic"; });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({ click() {} }) } });
  noticeActions().onExport();
  assert.equal(await blob!.text(), exported);
  conversationDurability.fail("advanced", new Error("later state update"));
  const end = conversationDurability.attachGeneration("advanced"); end();
  assert.equal(browserStorage.value(key), rawInvalid);
  const reconstructed = new ConversationDurability(async () => workspace(9, "unused"), browserStorage);
  assert.equal((JSON.parse(reconstructed.export("advanced")) as { untrustedRawRecovery: string }).untrustedRawRecovery, rawInvalid);
  assert.equal(reconstructed.canEdit("advanced"), false);
  noticeActions().onDiscard(false);
  assert.equal(browserStorage.value(key), rawInvalid);
  noticeActions().onDiscard(true);
  assert.equal(browserStorage.value(key), undefined);
  assert.equal(conversationDurability.get("advanced").revision, 8);
  assert.equal(conversationDurability.canEdit("advanced"), true);
});

test("confirmed discard during real pending hydration does not enable newConversation before adoption", async (t) => {
  selectSyntheticView("admin");
  let deliver!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => { deliver = resolve; }));
  const pending = useZeroOS.getState().hydrateConversations("admin");
  noticeActions().onDiscard(true);
  const before = useZeroOS.getState().currentId;
  useZeroOS.getState().newConversation();
  assert.equal(useZeroOS.getState().currentId, before, "discard is not canonical adoption");
  assert.equal(conversationDurability.get("admin").revision, null);
  assert.equal(conversationDurability.beginGeneration("admin"), null);
  assert.match(notice(conversationDurability.get("admin")), /not confirmed loaded/);
  deliver(new Response(JSON.stringify({ ok: true, data: { exists: true, workspace: workspace(9, "canonical after discard", "admin") } })));
  await pending;
  assert.equal(conversationDurability.canEdit("admin"), true);
  assert.equal(useZeroOS.getState().conversations[0].title, "canonical after discard");
  useZeroOS.getState().newConversation();
  assert.notEqual(useZeroOS.getState().currentId, "canonical");
});


test("discard before load, failed load and stale completion cannot clear the page hydration gate", async () => {
  for (const raw of [stored(null, previousRecovery), rawInvalid]) {
    const storage = memoryStorage({ [recoveryKey]: raw });
    const d = new ConversationDurability(async () => workspace(1, "unused"), storage);
    d.discardRecovery("user");
    assert.equal(d.canEdit("user"), false);
    assert.equal(d.beginGeneration("user"), null);
    assert.equal(storage.value(recoveryKey), undefined);
    await assert.rejects(d.resolve("user", async () => { throw new Error("load failed"); }), /load failed/);
    assert.equal(d.canEdit("user"), false);
    assert.match(notice(d.get("user")), /not confirmed loaded/);
    let deliver!: (value: WorkspacePayload) => void;
    const pending = d.resolve("user", () => new Promise(resolve => { deliver = resolve; }));
    d.retain("user", [conversation("newer")], "newer");
    deliver(workspace(7, "stale"));
    await assert.rejects(pending, /Local work changed/);
    assert.equal(d.canEdit("user"), false);
    assert.equal(d.get("user").revision, null);
    assert.match(d.export("user"), /newer/);
  }
  const fresh = new ConversationDurability(async () => workspace(0, "unused"), memoryStorage());
  assert.equal(fresh.canEdit("user"), true, "no global gate on legitimate new chat");
});

test("discard during explicit replacement cannot resurrect recovery, and after adoption does not restrict editing", async () => {
  const storage = memoryStorage({ [recoveryKey]: stored(null, previousRecovery) });
  const d = new ConversationDurability(async () => workspace(5, "unused"), storage);
  let deliver!: (value: WorkspacePayload) => void;
  const pending = d.resolve("user", () => new Promise(resolve => { deliver = resolve; }), () => {
    assert.equal(d.canEdit("user"), false);
  });
  d.discardRecovery("user");
  assert.equal(d.canEdit("user"), false);
  deliver(workspace(5, "adopted"));
  await pending;
  assert.equal(d.get("user").recovery, null);
  assert.equal(storage.value(recoveryKey), undefined);
  assert.equal(d.canEdit("user"), true);
  d.discardRecovery("user");
  assert.equal(d.canEdit("user"), true);
});

test("unreadable storage never authorizes overwrite; malformed data survives active work and other-view disclosure", async () => {
  let writes = 0;
  const d = new ConversationDurability(async () => workspace(1, "unused"), {
    getItem: () => { throw new Error("storage read unavailable"); },
    setItem: () => { writes++; }, removeItem: () => { writes++; },
  });
  await d.resolve("user", async () => workspace(1, "canonical"));
  d.discardRecovery("user");
  assert.equal(writes, 0);
  assert.equal(d.canEdit("user"), false);
  assert.equal(d.needsUnloadWarning(), true);
  const storage = memoryStorage({ [recoveryKey]: rawInvalid });
  const raw = new ConversationDurability(async () => workspace(1, "unused"), storage);
  const end = raw.attachGeneration("user");
  await assert.rejects(raw.resolve("user", async () => workspace(1, "unused")), /outstanding/);
  assert.equal(raw.acceptGeneration("user", workspace(1, "late")), false);
  end();
  assert.equal(storage.value(recoveryKey), rawInvalid);
  const html = renderToStaticMarkup(createElement(noticeModule.OtherViewSaveNotice, {
    access: "user", state: raw.get("user"), onOpen: () => {},
  }));
  assert.match(html, /Untrusted or unreadable recovery/);
  assert.match(html, /retained in your user workspace view/);
  assert.doesNotMatch(html, /same-(owner|person)/);
});

test("fresh-process reconstruction preserves invalid raw payload after canonical replacement", async () => {
  const { execFileSync } = await import("node:child_process");
  const moduleUrl = new URL("../src/lib/zeroos/conversationDurability.ts", import.meta.url).href;
  const source = `import assert from 'node:assert/strict';
    import { ConversationDurability } from ${JSON.stringify(moduleUrl)};
    const raw = ${JSON.stringify(rawInvalid)};
    const key = 'zeroos-chat-recovery-user';
    const data = new Map([[key, raw]]);
    const storage = { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k) };
    const workspace = ${JSON.stringify(workspace(10, "isolated canonical"))};
    const first = new ConversationDurability(async () => workspace, storage);
    await first.resolve('user', async () => workspace, () => {});
    const second = new ConversationDurability(async () => workspace, storage);
    assert.equal(data.get(key), raw);
    assert.equal(JSON.parse(second.export('user')).untrustedRawRecovery, raw);
    assert.equal(second.canEdit('user'), false);
    assert.equal(second.get('user').revision, null);
    console.log('isolated raw retention passed');`;
  assert.match(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source], { encoding: "utf8" }), /isolated raw retention passed/);
});


async function actualGuardScenario(access: AccessLevel, unreadable: boolean) {
  const { execFileSync } = await import("node:child_process");
  const root = new URL("../", import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    const access = ${JSON.stringify(access)}, unreadable = ${unreadable};
    const key = 'zeroos-chat-recovery-' + access;
    const raw = ${JSON.stringify(rawInvalid)};
    const data = new Map([[key, raw]]);
    const storage = { getItem(k) { if (unreadable && k === key) throw Error('synthetic read failed'); return data.get(k) ?? null; },
      setItem(k,v) { data.set(k,v); }, removeItem(k) { data.delete(k); } };
    globalThis.localStorage = storage; globalThis.sessionStorage = storage;
    globalThis.window = { localStorage: storage, sessionStorage: storage, addEventListener() {} };
    globalThis.fetch = async () => { throw Error('unmocked transport'); };
    const { disabledIdentityPresentation } = await import(${JSON.stringify(root + "client/runtimeAvailability.fixture.ts")});
    await disabledIdentityPresentation();
    const { useZeroOS: store } = await import(${JSON.stringify(root + "src/lib/zeroos/store/index.ts")});
    const { conversationDurability: d } = await import(${JSON.stringify(root + "src/lib/zeroos/conversationApi.ts")});
    const conv = { id:'canonical', title:'synthetic', createdAt:1, updatedAt:1, messages:[{id:'q',role:'user',content:'synthetic',createdAt:1}] };
    const ws = (a, revision = 6) => ({schemaVersion:1,access:a,revision,conversations:[conv],currentId:'canonical',savedAt:1});
    const project = {id:'p1',name:'synthetic',createdAt:1,updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0};
    const deleteReview = {project:{id:'p1',name:'synthetic',state:'active'},token:'fixture',members:[],revisions:{user:0,advanced:0,admin:0}};
    store.setState({access,projects:[project],conversations:[conv],currentId:conv.id,
      workspaces:{...store.getState().workspaces,[access]:{conversations:[conv],currentId:conv.id}}});
    let failed = true, posts = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (init?.method === 'POST') {
        posts.push(u);
        if (u.endsWith('/projects/delete')) return new Response(JSON.stringify({ok:true,data:{id:'p1',state:'deleted'}}));
        const derived={...conv,id:'derived',messages:[]};
        return new Response(JSON.stringify({ok:true,data:{workspace:{...ws(access,7),conversations:[derived,conv],currentId:'derived'},conversation:derived}}));
      }
      if (failed) throw Error('synthetic load failure');
      return new Response(JSON.stringify({ok:true,data:{exists:true,workspace:ws(new URL(u).searchParams.get('access') ?? access)}}));
    };
    await assert.rejects(store.getState().resolveConversations(access), /synthetic load failure/);
    assert.equal(await store.getState().continueConversation('canonical'),false);
    assert.equal(await store.getState().deleteProject('p1',false,deleteReview),false);
    assert.deepEqual(posts,[]); assert.equal(data.get(key),raw);
    failed = false;
    await store.getState().resolveConversations(access);
    assert.equal(d.get(access).status,'saved'); assert.equal(d.get(access).restored,true);
    assert.equal(d.canEdit(access),false); assert.equal(d.beginGeneration(access),null);
    const result = unreadable ? await store.getState().deleteProject('p1',false,deleteReview) : await store.getState().continueConversation('canonical');
    assert.equal(result,false,'retained unsafe recovery must protect actual mutation requests');
    assert.deepEqual(posts,[]); assert.equal(d.protected(access),true); assert.equal(data.get(key),raw);
    assert.equal(await store.getState().continueConversation('canonical'),false);
    assert.equal(await store.getState().deleteProject('p1',false,deleteReview),false);
    assert.deepEqual(posts,[]);
    d.discardRecovery(access);
    if (unreadable) {
      assert.equal(d.protected(access),true);
      assert.equal(await store.getState().deleteProject('p1',false,deleteReview),false);
      assert.equal(await store.getState().continueConversation('canonical'),false);
      assert.deepEqual(posts,[]); assert.equal(data.get(key),raw);
    } else {
      assert.equal(d.protected(access),false); assert.equal(d.canEdit(access),true);
      assert.equal(await store.getState().continueConversation('canonical'),true);
      assert.equal(posts.length,1); assert.match(posts[0],/conversations\\/continue$/);
      assert.equal(await store.getState().deleteProject('p1',false,deleteReview),true);
      assert.equal(posts.length,2); assert.match(posts[1],/projects\\/delete$/);
      assert.equal(data.has(key),false);
    }
    console.log('actual guard scenario passed',access,unreadable);
  `;
  assert.match(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { encoding: "utf8" }), /actual guard scenario passed/);
}

test("retained raw recovery protects real continuation and Project actions in every same-owner view", async () => {
  for (const access of ["user", "advanced", "admin"] as const) await actualGuardScenario(access, false);
});

test("unreadable recovery protects real Project and continuation actions in every same-owner view", async () => {
  for (const access of ["user", "advanced", "admin"] as const) await actualGuardScenario(access, true);
});

test("protected mutation gate releases only handled restrictions without blocking valid recovery hydration", async () => {
  for (const access of ["user", "advanced", "admin"] as const) {
    const key = `zeroos-chat-recovery-${access}`;
    const storage = memoryStorage({ [key]: rawInvalid });
    const d = new ConversationDurability(async () => workspace(5, "unused", access), storage);
    d.discardRecovery(access);
    assert.equal(d.protected(access), true);
    assert.equal(d.canEdit(access), false);
    let deliver!: (value: WorkspacePayload) => void;
    const pending = d.resolve(access, () => new Promise(resolve => { deliver = resolve; }));
    d.discardRecovery(access);
    assert.equal(d.protected(access), true);
    deliver(workspace(5, "adopted", access)); await pending;
    assert.equal(d.protected(access), false);
    assert.equal(d.canEdit(access), true);
    const valid = new ConversationDurability(async () => workspace(5, "unused", access), memoryStorage({ [key]: stored(null, previousRecovery) }));
    assert.equal(valid.protected(access), false, "accept must remain available for valid recovery-only hydration");
    assert.equal(valid.accept(access, workspace(5, "adopted", access), valid.ticket(access)), true);
    assert.equal(valid.canEdit(access), true);
    assert.equal(valid.protected(access), false);
  }
});
