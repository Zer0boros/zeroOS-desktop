import assert from 'node:assert/strict';
import { mock, test, type TestContext } from 'node:test';
import * as React from 'react';
import type { AccessLevel, ActiveTask, Attachment, Conversation } from '../src/lib/zeroos/types';
import type { WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import type { SupervisorStatus } from '../src/lib/zeroos/lifecycleApi';
import { deferred, elements, settle, words } from './phase2dUiHarness.ts';

// This local harness commits refs, then layout effects, then passive effects.
// The shared shallow harness intentionally remains unchanged.
function phased<T>(render: () => T) {
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: unknown[] = [];
  type Effect = { deps?: unknown[]; run: () => void | (() => void); cleanup?: () => void; phase: 'layout' | 'passive' };
  const effects = new Map<number, Effect>();
  let cursor = 0;
  let pending: Effect[] = [];
  let phase = 'render';
  const hostRefs = new Set<{ current: unknown }>();
  const scrolls: Array<{ phase: string; behavior?: ScrollBehavior }> = [];
  const schedule = (run: Effect['run'], deps: unknown[] | undefined, phase: Effect['phase']) => {
    const index = cursor++, old = effects.get(index);
    if (!old || !deps || deps.length !== old.deps?.length || deps.some((v, i) => !Object.is(v, old.deps?.[i]))) {
      const effect = { run, deps, phase, cleanup: old?.cleanup }; effects.set(index, effect); pending.push(effect);
    }
  };
  const dispatcher = {
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [slots[index], (value: unknown) => { slots[index] = typeof value === 'function' ? (value as (p: unknown) => unknown)(slots[index]) : value; }];
    },
    useRef(initial: unknown) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
    useEffect(run: Effect['run'], deps?: unknown[]) { schedule(run, deps, 'passive'); },
    useLayoutEffect(run: Effect['run'], deps?: unknown[]) { schedule(run, deps, 'layout'); },
    useMemo(fn: () => unknown) { cursor++; return fn(); },
    useCallback(fn: unknown) { cursor++; return fn; },
    useSyncExternalStore(_subscribe: unknown, get: () => unknown) { cursor++; return get(); },
    useDebugValue() { cursor++; },
  };
  const flush = (kind: Effect['phase']) => {
    phase = kind;
    const work = pending.filter(e => e.phase === kind); pending = pending.filter(e => e.phase !== kind);
    work.forEach(e => { e.cleanup?.(); const cleanup = e.run(); e.cleanup = typeof cleanup === 'function' ? cleanup : undefined; });
  };
  return {
    scrolls,
    render() {
      cursor = 0; pending = []; phase = 'render'; const previous = internals.H; internals.H = dispatcher;
      try {
        const tree = render();
        hostRefs.forEach(ref => { ref.current = null; }); hostRefs.clear();
        for (const node of elements(tree as React.ReactNode)) {
          const ref = (node.props as { ref?: { current: unknown }; children?: React.ReactNode }).ref;
          if (ref && node.type === 'div') { hostRefs.add(ref); ref.current = {
            scrollIntoView: (options: ScrollIntoViewOptions) => scrolls.push({ phase, behavior: options.behavior }),
            querySelectorAll: () => [],
          }; }
        }
        return tree;
      } finally { internals.H = previous; }
    },
    layout: () => flush('layout'), passive: () => flush('passive'),
    replay() { for (const kind of ['layout', 'passive'] as const) { pending.push(...[...effects.values()].filter(e => e.phase === kind)); flush(kind); } },
    close() { effects.forEach(e => e.cleanup?.()); },
  };
}

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, window: {
  localStorage: storage, sessionStorage: storage, performance: { getEntriesByType: () => [{ type: 'reload' }] },
  addEventListener: () => {}, removeEventListener: () => {}, setInterval: () => 1, clearInterval: () => {}, setTimeout, clearTimeout,
}, document: { documentElement: { dataset: {}, style: { setProperty: () => {} } }, addEventListener: () => {}, removeEventListener: () => {} } });
const api = await import('../src/lib/zeroos/conversationApi.ts');
const { ConversationDurability } = await import('../src/lib/zeroos/conversationDurability.ts');
let durability = new ConversationDurability(api.saveConversationWorkspace, storage);
// Fresh real durability per case; production adoption and protection are exercised.
const durabilityProxy = new Proxy(durability, { get: (_target, key) => {
  const value = Reflect.get(durability, key) as unknown;
  return typeof value === 'function' ? value.bind(durability) as unknown : value;
} });
function stub(relative: string, exports: Record<string, unknown>) {
  mock.module(new URL(relative, import.meta.url).href, { exports } as unknown as Parameters<typeof mock.module>[1]);
}
mock.module('sonner', { exports: { Toaster: () => null, toast: { error: () => {} } } } as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL('../src/components/zeroos/RoleSwitcher.tsx', import.meta.url).href, { exports: { useLocalMacSeat: () => true } } as unknown as Parameters<typeof mock.module>[1]);
stub('../src/lib/zeroos/conversationApi.ts', { ...api, conversationDurability: durabilityProxy });
const status: SupervisorStatus = {
  lifecycle: 'ready', message: '', bootIndex: -1, stopIndex: -1, bootStages: [], stopStages: [], acceptingAIRequests: true,
  runtime: { state: 'ready', runtime: 'mlx-lm', model: 'synthetic', loaded: true, visionLoaded: false, imageLoaded: false },
  recovery: { state: 'idle', reason: '', progress: 0, checks: [], events: [] }, sessionMarkerPath: 'synthetic', recoveryLogPath: 'synthetic', lifecycleAuditPath: 'synthetic',
};
// R01-L3: AppShell imports getRuntimeAvailability too; without it this file failed to load at base.
const availability = { schemaVersion: 1 as const, lifecycle: 'ready' as const, acceptingAIRequests: true,
  runtime: { state: 'ready' as const, loaded: true, codingLoaded: false, codingMatchesModel: false, visionLoaded: false, imageLoaded: false, imageAvailable: false, model: 'synthetic', runtime: 'mlx-lm', provider: null, codingModel: null } };
stub('../src/lib/zeroos/lifecycleApi.ts', { stopSupervisor: () => assert.fail('Unexpected shutdown'), getSupervisorStatus: async () => status, getRuntimeAvailability: async () => availability });
stub('../src/lib/zeroos/sessionApi.ts', { establishSession: async () => {} });
let request = { active: null as { access: AccessLevel; conversationId: string; id: string; userMessageId: string } | null, cancelling: false, stopAvailable: false, notice: '', preview: null, previewStale: false, context: null };
stub('../src/lib/zeroos/chatRequest.ts', { recoverChatRequest: async () => {}, cancelChatRequest: async () => {}, prepareChatRequest: async () => null, startChatRequest: () => null, dispatchChatScroll: () => {}, setObservationEnabled: () => {},
  chatRequestView: { get: () => request, subscribe: () => () => {} } });
const preview = deferred<string>();
stub('../src/lib/zeroos/pdfAttachmentThumbnail.ts', { renderPdfAttachmentThumbnail: () => preview.promise });
// Unrelated shell panels are left opaque; actual AppShell/ChatPane/SaveNotice and
// canonical hydration/coordinator are used, with I/O replaced at fetch.
for (const [file, names] of [
  ['Sidebar', ['Sidebar']], ['TopBar', ['TopBar']], ['users', ['UsersAccessView']], ['BioVault', ['BioVaultView']],
  ['BootScreen', ['BootScreen']], ['ShutdownScreen', ['ShutdownScreen']], ['LockoutScreen', ['LockoutScreen']],
  ['workspace', ['ActivityView', 'AgentsView', 'AssetsView', 'FilesView', 'HistoryView', 'KnowledgeView', 'MemoryView', 'ModelsView', 'ProjectsView', 'SettingsView']],
  ['admin', ['BackupView', 'DiagnosticsView', 'LogsView', 'NetworkView', 'OverviewView', 'PermissionsView', 'PowerView', 'RamPoliceView', 'RecoveryView', 'SecurityView', 'StorageView', 'SystemView']],
] as const) stub(`../src/components/zeroos/${file}.tsx`, Object.fromEntries(names.map(name => [name, () => React.createElement('div', null, name)])));
const [{ AppShell }, { ChatPane }, { Composer }, { ConversationSaveNotice, SaveNotice }, { PdfAttachmentThumbnail }, { AttachmentFileCard }, { useZeroOS: store }] = await Promise.all([
  import('../src/components/zeroos/AppShell.tsx'), import('../src/components/zeroos/ChatPane.tsx'), import('../src/components/zeroos/Composer.tsx'),
  import('../src/components/zeroos/ConversationSaveNotice.tsx'), import('../src/components/zeroos/PdfAttachmentThumbnail.tsx'),
  import('../src/components/zeroos/AttachmentFileCard.tsx'), import('../src/lib/zeroos/store/index.ts'),
]);
const levels = ['user', 'advanced', 'admin'] as const;
const chat = (id = 'remembered', attachments?: Attachment[]): Conversation => ({ id, title: id, createdAt: 1, updatedAt: 1,
  messages: [{ id: `m-${id}`, role: 'user', content: `Exact transcript ${id}`, createdAt: 1, attachments }] });
const workspace = (access: AccessLevel, conversations: Conversation[], currentId = conversations[0]?.id ?? ''): WorkspacePayload => ({ schemaVersion: 1, access, revision: 1, conversations, currentId, savedAt: 1 });
const json = (workspace: WorkspacePayload) => Response.json({ ok: true, data: { exists: true, path: 'synthetic', workspace } });
function reset(access: AccessLevel = 'user', conversations: Conversation[] = []) {
  values.clear(); values.set('zeroos-startup-chat-session', '1'); status.lifecycle = 'ready';
  durability = new ConversationDurability(api.saveConversationWorkspace, storage);
  request = { ...request, active: null };
  const workspaces = Object.fromEntries(levels.map(a => [a, { conversations: a === access ? conversations : [], currentId: a === access ? conversations[0]?.id ?? '' : '' }])) as ReturnType<typeof store.getState>['workspaces'];
  store.setState({ hydrated: true, lifecycle: 'ready', lifecycleRequest: null, access, nav: 'chat', capability: 'auto', projects: [], activeTask: null,
    conversations, currentId: conversations[0]?.id ?? '', workspaces, diagnostics: [] });
}
const hasChat = (tree: React.ReactNode) => elements(tree).some(node => node.type === ChatPane);
function assertInitial(view: ReturnType<typeof phased<React.ReactElement>>) {
  assert.deepEqual(view.scrolls, [], 'no placement during render'); view.layout();
  assert.deepEqual(view.scrolls, [{ phase: 'layout', behavior: 'instant' }]); view.passive();
  assert.equal(view.scrolls.length, 1, 'no passive smooth duplicate');
}
// Keep these legacy presentation tests on the intended synthetic disabled-identity
// seat. A project response cannot stand in for health and identity observations.
function shellFetch(t: TestContext, content: (input: RequestInfo | URL) => Promise<Response>) {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path === '/health') return Response.json({ok:true,service:'zeroos-supervisor-api'});
    if (path === '/identity/context') return Response.json({data:{status:'unavailable',state:'disabled'}});
    return content(input);
  });
}
async function readyShell() {
  await (await import('../src/lib/zeroos/studioAccess')).revalidateStudioAccess();
  const shell = phased(AppShell); shell.render(); shell.layout(); shell.passive(); await settle();
  const tree = shell.render(); shell.layout(); shell.passive(); await settle(); return { shell, tree };
}

test('delayed existing GET never mounts welcome/composer and adopts exact remembered selection', async t => {
  reset(); const load = deferred<Response>();
  api.rememberConversationSelection('user', 'selected');
  shellFetch(t, (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/conversations') { assert.equal(url.searchParams.get('access'), 'user'); return load.promise; }
    if (url.pathname === '/projects') return Promise.resolve(Response.json({ ok: true, data: { exists: true, path: 'synthetic', projects: [] } }));
    throw new Error(`Unexpected transport ${url.pathname}`);
  });
  const { shell, tree } = await readyShell();
  try {
    assert.equal(hasChat(tree), false, 'unresolved canonical load must not mount ChatPane');
    assert.match(words(tree), /loading|restoring/i); assert.ok(elements(tree).some(e => e.type === ConversationSaveNotice));
    load.resolve(json(workspace('user', [chat('other'), chat('selected')], 'other'))); await settle();
    assert.equal(hasChat(shell.render()), true); assert.equal(store.getState().currentId, 'selected');
    const pane = phased(ChatPane);
    try { assert.match(words(pane.render()), /Exact transcript selected/); assertInitial(pane); }
    finally { pane.close(); }
  } finally { shell.close(); }
});
test('frontmost browser catches up with a newer shared reply and mounts the Chat return control in Models', async t => {
  reset();
  const selected = chat('selected');
  api.rememberConversationSelection('user',selected.id);
  let remote=workspace('user',[selected]);
  let focus: (()=>void) | undefined;
  t.mock.method(window,'addEventListener',(event:string,listener:()=>void)=>{ if(event==='focus')focus=listener; });
  shellFetch(t, async (input: RequestInfo | URL) => {
    if(new URL(String(input)).pathname==='/conversations')return json(remote);
    return Response.json({ok:true,data:{exists:true,path:'synthetic',projects:[]}});
  });
  const { shell }=await readyShell();
  try {
    assert.ok(hasChat(shell.render())); shell.layout(); shell.passive(); await settle();
    remote={...remote,revision:2,conversations:[{...selected,messages:[...selected.messages,{id:'second',role:'assistant',content:'From the other app',createdAt:2}]}]};
    focus?.(); await settle();
    assert.equal(store.getState().conversations[0].messages.at(-1)?.content,'From the other app');
    const composer=phased(()=>Composer({chatModelSetup:'choose',onSend:()=>false}));
    try {
      const choose=elements(composer.render()).find(e=>e.props.children==='Choose a Chat model');
      assert.ok(choose?.props.onClick); choose.props.onClick();
      const { ChatSetupReturn } = await import('../src/components/zeroos/ChatSetupReturn');
      assert.ok(elements(shell.render()).some(e=>e.type===ChatSetupReturn));
      const back=phased(ChatSetupReturn);
      try {
        const action=elements(back.render()).find(e=>e.props.children==='Back to Chat');
        assert.ok(action?.props.onClick); action.props.onClick();
        assert.ok(hasChat(shell.render()));
        assert.equal(store.getState().currentId,selected.id);
      } finally { back.close(); }
    } finally { composer.close(); }
  } finally { shell.close(); }
});

test('genuine deliberate blank selection renders normal welcome only after hydration', async t => {
  reset(); api.rememberConversationSelection('user', ''); const load = deferred<Response>();
  shellFetch(t, (input: RequestInfo | URL) => new URL(String(input)).pathname === '/conversations' ? load.promise : Promise.resolve(Response.json({ ok: true, data: { exists: true, path: 'synthetic', projects: [] } })));
  const { shell, tree } = await readyShell();
  try {
    assert.equal(hasChat(tree), false); load.resolve(json(workspace('user', [chat()]))); await settle();
    assert.equal(hasChat(shell.render()), true); assert.equal(store.getState().currentId, '');
    const pane = phased(ChatPane);
    try { const tree = pane.render(); assert.ok(elements(tree).some(e => e.type === 'h1')); assert.ok(elements(tree).some(e => e.type === Composer && !e.props.disabled)); assert.doesNotMatch(words(tree), /Exact transcript/); }
    finally { pane.close(); }
  } finally { shell.close(); }
});
for (const kind of ['plain', 'generic', 'image', 'pdf'] as const) test(`first populated ${kind} transcript places once before paint without passive animation`, () => {
  const attachments: Attachment[] | undefined = kind === 'plain' ? undefined : [{ id: kind, name: kind === 'pdf' ? 'report.pdf' : kind === 'image' ? 'photo.png' : 'notes.txt', kind: kind === 'image' ? 'image' : 'file', dataUrl: kind === 'pdf' ? 'data:application/pdf;base64,JVBERi0=' : 'data:image/png;base64,aA==' }];
  reset('user', [chat(kind, attachments)]); const view = phased(ChatPane);
  try { const tree = view.render(); assertInitial(view); assert.match(words(tree), new RegExp(`Exact transcript ${kind}`)); view.replay(); assert.equal(view.scrolls.length, 1, 'StrictMode effect replay must not animate initial placement'); }
  finally { view.close(); }
});
test('empty to populated transcript initializes once on canonical adoption', () => {
  reset(); const view = phased(ChatPane);
  try { view.render(); view.layout(); view.passive(); assert.equal(view.scrolls.length, 0);
    store.setState({ conversations: [chat()], currentId: 'remembered' }); view.render(); assertInitial(view);
  } finally { view.close(); }
});
test('equal-count A to B to A and User/Advanced/Admin identities each initialize', () => {
  reset('user', [chat('A'), chat('B')]); const view = phased(ChatPane);
  store.setState({ workspaces: Object.fromEntries(levels.map(access => [access, { conversations: [chat('A'), chat('B')], currentId: 'A' }])) as ReturnType<typeof store.getState>['workspaces'] });
  try {
    for (const [access, id] of [['user', 'A'], ['user', 'B'], ['user', 'A'], ['advanced', 'A'], ['admin', 'A'], ['user', 'A']] as const) {
      store.getState().setAccess(access); store.getState().selectConversation(id);
      assert.equal(store.getState().access, access); assert.equal(store.getState().currentId, id);
      const before = view.scrolls.length; view.render(); view.layout(); view.passive();
      assert.deepEqual(view.scrolls.slice(before), [{ phase: 'layout', behavior: 'instant' }], `${access}:${id}`);
    }
  } finally { view.close(); }
});
test('subsequent count, sending and task progress retain passive smooth auto-scroll', () => {
  reset('user', [chat()]); const view = phased(ChatPane);
  const task: ActiveTask = { kind: 'image', title: 'Image', progress: 10, step: 'work', eta: 'soon', steps: [] };
  try {
    view.render(); assertInitial(view);
    const updates = [
      () => store.setState({ conversations: [{ ...chat(), messages: [...chat().messages, { id: 'reply', role: 'assistant', content: 'Reply', createdAt: 2 }] }] }),
      () => { request = { ...request, active: { access: 'user', conversationId: 'remembered', id: 'request', userMessageId: 'm-remembered' } }; },
      () => { request = { ...request, active: null }; },
      () => store.setState({ activeTask: task }),
      () => store.setState({ activeTask: { ...task, progress: 20 } }),
    ];
    for (const update of updates) { update(); const before = view.scrolls.length; view.render(); view.layout(); assert.equal(view.scrolls.length, before); view.passive(); assert.deepEqual(view.scrolls.slice(before), [{ phase: 'passive', behavior: 'smooth' }]); }
  } finally { view.close(); }
});
test('revision and metadata rerenders do not reinitialize or smooth-scroll', () => {
  reset('user', [chat()]); const view = phased(ChatPane);
  try {
    view.render(); assertInitial(view); assert.equal(durability.accept('user', workspace('user', [chat()]), durability.ticket('user')), true);
    store.setState({ conversations: [{ ...chat(), title: 'Renamed' }], projects: [] }); view.render(); view.layout(); view.passive(); assert.equal(view.scrolls.length, 1);
  } finally { view.close(); }
});
test('real late PDF thumbnail completion retains the card and adds no transcript scroll', async () => {
  reset('user', [chat('pdf', [{ id: 'pdf', kind: 'file', name: 'report.pdf', dataUrl: 'data:application/pdf;base64,JVBERi0=' }])]);
  const pane = phased(ChatPane); let thumbnail: ReturnType<typeof phased<React.ReactElement | null>> | undefined;
  try {
    const tree = pane.render(); assertInitial(pane);
    const cardNode = elements(tree).find(e => e.type === AttachmentFileCard)!;
    const card = AttachmentFileCard(cardNode.props as Parameters<typeof AttachmentFileCard>[0]);
    const previewNode = elements(card).find(e => e.type === PdfAttachmentThumbnail)!;
    thumbnail = phased(() => PdfAttachmentThumbnail(previewNode.props as Parameters<typeof PdfAttachmentThumbnail>[0]));
    assert.equal(thumbnail.render(), null); thumbnail.layout(); thumbnail.passive(); preview.resolve('data:image/png;base64,aA=='); await settle();
    assert.equal(thumbnail.render()?.type, 'img');
    assert.match(words(card), /report.pdf/); pane.render(); pane.layout(); pane.passive(); assert.equal(pane.scrolls.length, 1);
  } finally { thumbnail?.close(); pane.close(); }
});
test('failed canonical hydration exposes existing truthful error notice instead of endless loading', async t => {
  reset(); shellFetch(t, (input: RequestInfo | URL) => new URL(String(input)).pathname === '/conversations'
    ? Promise.resolve(Response.json({ error: { message: 'Synthetic load failure' } }, { status: 503 }))
    : Promise.resolve(Response.json({ ok: true, data: { exists: true, path: 'synthetic', projects: [] } })));
  const { shell } = await readyShell();
  try {
    assert.equal(durability.get('user').status, 'error'); assert.equal(hasChat(shell.render()), true);
    const notice = phased(ConversationSaveNotice);
    try { const tree = notice.render(); const save = elements(tree).find(e => e.type === SaveNotice)!;
      const expanded = SaveNotice(save.props as Parameters<typeof SaveNotice>[0]); assert.match(words(expanded), /Synthetic load failure/);
    } finally { notice.close(); }
  } finally { shell.close(); }
});
test('protected retained recovery remains visible and is never adopted by automatic load', async t => {
  reset(); durability.retainUndeliverable('user', [chat('retained')], 'retained');
  shellFetch(t, (input: RequestInfo | URL) => {
    if (new URL(String(input)).pathname === '/conversations') return Promise.resolve(json(workspace('user', [chat('remote')])));
    return Promise.resolve(Response.json({ ok: true, data: { exists: true, path: 'synthetic', projects: [] } }));
  });
  const { shell } = await readyShell();
  try {
    assert.equal(hasChat(shell.render()), true); assert.ok(elements(shell.render()).some(e => e.type === ConversationSaveNotice));
    const notice = SaveNotice({ state: durability.get('user'), onExport: () => {}, onLoad: () => {}, onDiscard: () => {} });
    assert.match(words(notice), /Export local copy/); assert.match(words(notice), /Load server version/);
    assert.equal(durability.get('user').restored, true); assert.equal(store.getState().currentId, ''); assert.equal(durability.get('user').revision, null); assert.match(durability.export('user'), /retained/);
  }
  finally { shell.close(); }
});
test('lifecycle invalidates delayed hydration and stale completion never releases chat', async t => {
  reset(); const load = deferred<Response>();
  shellFetch(t, (input: RequestInfo | URL) => new URL(String(input)).pathname === '/conversations' ? load.promise : Promise.resolve(Response.json({ ok: true, data: { exists: true, path: 'synthetic', projects: [] } })));
  const { shell } = await readyShell();
  try {
    store.setState({ lifecycle: 'stopping' }); shell.render(); shell.layout(); shell.passive();
    load.resolve(json(workspace('user', [chat('stale')]))); await settle();
    assert.equal(store.getState().currentId, ''); assert.equal(durability.get('user').revision, null); assert.equal(hasChat(shell.render()), false);
  } finally { shell.close(); }
});
test('delayed inactive-access completion cannot release the current access presentation', async t => {
  reset(); const loads = { user: deferred<Response>(), advanced: deferred<Response>(), admin: deferred<Response>() };
  shellFetch(t, (input: RequestInfo | URL) => { const url = new URL(String(input)); return url.pathname === '/conversations' ? loads[url.searchParams.get('access') as AccessLevel].promise : Promise.resolve(Response.json({ ok: true, data: { exists: true, path: 'synthetic', projects: [] } })); });
  const { shell } = await readyShell();
  try {
    store.getState().setAccess('advanced'); shell.render(); shell.layout(); shell.passive(); await settle();
    assert.equal(hasChat(shell.render()), false); loads.user.resolve(json(workspace('user', [chat('user-only')]))); await settle();
    assert.equal(hasChat(shell.render()), false); assert.equal(store.getState().access, 'advanced'); assert.equal(store.getState().currentId, '');
    loads.advanced.resolve(json(workspace('advanced', [chat('advanced-only')]))); await settle(); assert.equal(hasChat(shell.render()), true); assert.equal(store.getState().currentId, 'advanced-only');
  } finally { shell.close(); }
});
for (const state of ['archived', 'deleted', 'project'] as const) test(`${state} selected transcript keeps read-only/lifecycle presentation`, () => {
  const selected = { ...chat(), ...(state === 'project' ? { projectId: 'p' } : { state }) };
  reset('user', [selected]); durability.accept('user', workspace('user', [selected]), durability.ticket('user'));
  const pane = phased(ChatPane);
  try {
    let tree = pane.render(); assertInitial(pane); assert.match(words(tree), /Exact transcript remembered/);
    assert.ok(elements(tree).some(e => e.type === Composer && e.props.disabled));
    if (state === 'project') { store.setState({ projects: [{ id: 'p', name: 'P', state: 'active', note: '', updatedAt: 1, chats: 1, files: 0, memory: 0, agents: 0, tasks: 0 }] }); tree = pane.render(); pane.layout(); pane.passive(); assert.ok(elements(tree).some(e => e.type === Composer && !e.props.disabled)); assert.equal(pane.scrolls.length, 1); }
    else assert.match(words(tree), /read-only/);
  } finally { pane.close(); }
});

for (const aftermath of ['clean', 'unsaved', 'denied', 'pending-save', 'new-session', 'different-set', 'absent-session', 'absent-same-session'] as const)
test('69202 an allowed content refresh after reply settlement: ' + aftermath, async t => {
  const { pauseStudioContent, revalidateStudioAccess, studioAccess } = await import('../src/lib/zeroos/studioAccess.ts');
  const existing = chat('test-pdf');
  reset('user', [existing]);
  values.set('zeroos-startup-chat-session', JSON.stringify(['studio','synthetic']));
  api.rememberConversationSelection('user', existing.id);
  let canonical = workspace('user', [existing]);
  let userReads = 0;
  let advancedReads = 0;
  const heldSecondary = deferred<Response>();
  let withholdSecondary = false;
  const staleSecondary = chat('previous-session-secondary-title');
  store.setState({localSeat:true});
  let identityChecks = 0;
  let held = false;
  let exists = true;
  const writeAttempts: string[] = [];
  const oldProject = {id:'prior-project', name:'Earlier project', note:'', chats:0, files:0, memory:0, agents:0, tasks:0, updatedAt:1};
  let sessionId = 'synthetic';
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (init?.method && init.method !== 'GET') {
      writeAttempts.push(init.method + ' ' + url.pathname);
      throw new Error('Unexpected non-read during fixture');
    }
    if (url.pathname === '/health') return Response.json({ok:true, service:'zeroos-supervisor-api'});
    if (url.pathname === '/identity/context') { identityChecks++; return Response.json({ data: { status:'ready', context:{
      account:'studio', sessionId, writer:'ok', subcontexts:{content:!held,admin:false} } } }); }
    if (url.pathname === '/projects') return Response.json({ok:true,data:{exists,path:'synthetic',projects:exists ? [oldProject] : []}});
    if (url.pathname === '/conversations') {
      const access = url.searchParams.get('access') as AccessLevel;
      if (access === 'user') userReads++;
      if (access === 'advanced') {
        advancedReads++;
        if (withholdSecondary) return heldSecondary.promise;
        if (exists) return json(workspace(access,[staleSecondary]));
      }
      if (!exists) return Response.json({ok:true,data:{exists:false,path:'synthetic',workspace:{...workspace(access, []),revision:0}}});
      return json(access === 'user' ? canonical : workspace(access, []));
    }
    throw new Error('Unexpected fixture request: ' + url.pathname);
  });
  await revalidateStudioAccess();
  assert.equal(studioAccess.get().phase, 'allowed');
  const shell = phased(AppShell);
  async function observe() {
    let tree: React.ReactElement;
    for (let turn=0; turn<6; turn++) {
      tree=shell.render(); shell.layout(); shell.passive(); await settle();
    }
    return tree!;
  }
  let finish: (() => void) | null = null;
  try {
    const initial = await observe();
    assert.ok(hasChat(initial), 'established chat must start visible: ' + words(initial));
    assert.equal(store.getState().currentId, existing.id);
    assert.ok(store.getState().workspaces.advanced.conversations.some(row => row.id === staleSecondary.id),
      'the real local Mac list has an adversarial stale secondary title before recovery');
    finish = durability.beginGeneration('user');
    assert.ok(finish);
    pauseStudioContent(); await revalidateStudioAccess();
    const paused = await observe();
    assert.match(words(paused), /Refreshing your content/);
    assert.equal(hasChat(paused), false);
    const button = elements(paused).find(el => words(el.props.children) === 'Check access again' && typeof el.props.onClick === 'function');
    assert.ok(button?.props.onClick, 'the offered recovery button is reachable');
    const beforeClick = identityChecks;
    button.props.onClick(); const waiting = await observe();
    assert.match(words(waiting), /Refreshing your content/);
    assert.ok(identityChecks > beforeClick, 'button must verify access while the reply is still owned');
    const saved = {...existing, messages:[...existing.messages, {id:'saved-answer',role:'assistant' as const,content:'The synthetic answer is on page 2.',createdAt:2}]};
    canonical = {...workspace('user',[saved]), revision:2};
    const saveResponse = deferred<WorkspacePayload>();
    let pendingSave: Promise<WorkspacePayload | undefined> | undefined;
    if (aftermath === 'unsaved') {
      durability.retain('user',[existing],existing.id);
    } else if (aftermath === 'denied') {
      held = true; await revalidateStudioAccess(); await observe();
      assert.equal(studioAccess.get().phase, 'held');
    } else if (aftermath === 'absent-session' || aftermath === 'absent-same-session') {
      exists = false;
      if (aftermath === 'absent-session') {sessionId = 'replacement'; withholdSecondary = true;}
      await revalidateStudioAccess();
      assert.equal(hasChat(await observe()), false, 'prior session stays gated while its reply is finishing');
    } else if (aftermath === 'different-set') {
      withholdSecondary = true;
      store.getState().setAccess('advanced');
      assert.equal(hasChat(await observe()), false, 'the independently requested target set is still reading');
    } else if (aftermath === 'new-session') {
      withholdSecondary = true;
      sessionId = 'replacement';
      canonical = workspace('user', [chat('different-session-chat')]);
      await revalidateStudioAccess();
      assert.equal(hasChat(await observe()), false, 'a new identity cannot borrow the previous chat');
    } else if (aftermath === 'pending-save') {
      t.mock.method(durability as unknown as {send: () => Promise<WorkspacePayload>}, 'send', () => saveResponse.promise);
      pendingSave = durability.save('user',[existing],existing.id);
      assert.ok(pendingSave); await settle();
      assert.equal(durability.get('user').pending, 1);
    }
    const beforeFinish = userReads;
    const secondaryBeforeFinish = advancedReads;
    finish(); finish=null;
    let after = await observe();
    if (aftermath === 'denied') {
      assert.equal(hasChat(after), false);
      assert.equal(userReads,beforeFinish, 'settlement cannot issue a content read after denial');
      return;
    }
    if (aftermath === 'unsaved') {
      assert.equal(hasChat(after), false);
      assert.ok(durability.get('user').candidate);
      assert.equal(store.getState().conversations[0].messages.length, 1, 'retained local work must survive');
      return;
    }
    if (aftermath === 'new-session' || aftermath === 'absent-session' || aftermath === 'different-set') {
      assert.equal(hasChat(after), false, 'settling the old reply must not admit the new scope or mount its sidebar');
      assert.match(words(after), /Refreshing your content/);
      assert.deepEqual(writeAttempts, [], 'no previous chat or Project is imported');
      assert.equal(userReads, beforeFinish);
      assert.equal(advancedReads, secondaryBeforeFinish, 'the old reply does not start additional reads in another scope');
      return;
    }
    if (aftermath === 'absent-same-session') {
      assert.deepEqual(writeAttempts, [], 'an absent collection must never import prior content during refresh');
      assert.ok(hasChat(after), 'a confirmed empty workspace opens as empty');
      assert.equal(store.getState().conversations.some(row => row.id === existing.id), false);
      assert.equal(store.getState().projects.some(row => row.id === oldProject.id), false);
      return;
    }
    if (aftermath === 'pending-save') {
      assert.equal(hasChat(after), false);
      assert.equal(userReads,beforeFinish,'settlement cannot replace a pending save');
      saveResponse.resolve({...workspace('user',[existing]),revision:2});
      await pendingSave;
      canonical = {...canonical, revision:3};
      after = await observe();
    }
    assert.ok(hasChat(after), 'after settlement a fresh allowed read should reopen the selected saved chat; actual text=' + words(after) + '; new selected-workspace reads=' + (userReads-beforeFinish));
    assert.equal(userReads, beforeFinish + 1, 'one authorized fresh read suffices');
    assert.equal(store.getState().currentId, existing.id);
    assert.equal(store.getState().conversations[0].messages.at(-1)?.content, 'The synthetic answer is on page 2.');
  } finally {
    shell.close(); finish?.(); heldSecondary.resolve(json(workspace('advanced',[]))); await settle();
  }
});

test('69202 an allowed content refresh keeps ordinary first-start migration available', async t => {
  const {revalidateStudioAccess} = await import('../src/lib/zeroos/studioAccess.ts');
  const prior = chat('legacy-startup');
  const project = {id:'legacy-project',name:'Previous project',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0};
  reset('user',[prior]);
  store.setState({projects:[project]});
  const posts: string[] = [];
  t.mock.method(globalThis,'fetch',async (input:RequestInfo | URL, init?:RequestInit) => {
    const route = new URL(String(input)).pathname;
    if (route === '/health') return Response.json({ok:true,service:'zeroos-supervisor-api'});
    if (route === '/identity/context') return Response.json({data:{status:'ready',context:{account:'studio',sessionId:'initial',writer:'ok',subcontexts:{content:true,admin:false}}}});
    if (init?.method === 'POST') {
      posts.push(route);
      if (route === '/conversations/save') return json(workspace('user',[prior]));
      if (route === '/projects/create') return Response.json({ok:true,data:{project}});
    }
    if (route === '/conversations') return Response.json({ok:true,data:{exists:false,workspace:{...workspace('user',[]),revision:0}}});
    if (route === '/projects') return Response.json({ok:true,data:{exists:posts.includes('/projects/create'),projects:posts.includes('/projects/create')?[project]:[]}});
    throw Error('Unexpected synthetic route ' + route);
  });
  await revalidateStudioAccess();
  assert.equal(await store.getState().hydrateConversations('user'),true);
  await store.getState().hydrateProjects();
  assert.deepEqual(posts,['/conversations/save','/projects/create']);
});
