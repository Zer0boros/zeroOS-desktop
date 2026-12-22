import assert from 'node:assert/strict';
import test from 'node:test';
import { Input } from '../src/components/ui/input.tsx';
import { elements, harness, settle, words } from './phase2dUiHarness.ts';
import type { Conversation, Project } from '../src/lib/zeroos/types.ts';

const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
} });

const [{ useZeroOS }, { HistoryView, ProjectsView, SettingsView }, { RecentlyDeletedView },
  { PurgeClockNotice }, { RecoveryView }] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'), import('../src/components/zeroos/workspace.tsx'),
  import('../src/components/zeroos/RecentlyDeletedView.tsx'),
  import('../src/components/zeroos/PurgeClockNotice.tsx'),
  import('../src/components/zeroos/system/Recovery.tsx'),
]);

const now = Date.now();
const project = (id: string, state: Project['state']): Project => ({
  id, name: 'Shared name', note: '', state, updatedAt: now, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0,
  ...(state === 'deleted' ? { deletedAt: now, purgeAfter: now + 20 * 86_400_000,
    beforeDeleteState: 'active' as const, deletionReceipt: { members: [] } } : {}),
});
const chat = (id: string, state: Conversation['state'], projectId?: string): Conversation => ({
  id, title: `Orion ${id}`, createdAt: now, updatedAt: now, state, projectId,
  messages: [{ id: `${id}-message`, role: 'user', content: 'Orion synthetic text', createdAt: now }],
  ...(state === 'deleted' ? { deletedAt: now, purgeAfter: now + 6 * 86_400_000,
    beforeDeleteState: 'active' as const } : {}),
  ...(state === 'archived' ? { archivedAt: now, archiveCause: { kind: 'individual' as const } } : {}),
});

function reset() {
  const active = chat('active', 'active');
  useZeroOS.setState({ access: 'user', nav: 'history', currentId: active.id,
    projects: [project('same-name-deleted', 'deleted'), project('same-name-active', 'active')],
    conversations: [active], workspaces: {
      user: { conversations: [active], currentId: active.id },
      advanced: { conversations: [], currentId: '' }, admin: { conversations: [], currentId: '' },
    } });
}

test('Search chats finds active, archived and deleted in the current workspace with truthful lifecycle and deadline', async t => {
  reset();
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input)); requests.push(`${url.searchParams.get('access')}:${url.searchParams.get('view')}`);
    const view = url.searchParams.get('view');
    return Response.json({ ok: true, data: { workspace: { conversations: (view === 'archived'
      ? [chat('archived', 'archived')] : [chat('deleted', 'deleted', 'same-name-active')])
      .map(row => ({ ...row, effectiveState: view })) } } });
  });
  const ui = harness(HistoryView);
  try {
    let tree = ui.render(); ui.flush();
    assert.match(words(tree), /Orion active/);
    assert.doesNotMatch(words(tree), /Orion archived|Orion deleted/);
    assert.doesNotMatch(words(tree), /Active chats|Archived chats/);
    const search = elements(tree).find(item => item.type === Input &&
      (item.props as { placeholder?: string }).placeholder === 'Search chats');
    assert.ok(search);
    (search.props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: 'Orion' } });
    tree = ui.render(); ui.flush(); await settle(); tree = ui.render();
    assert.deepEqual(requests.sort(), ['user:archived', 'user:deleted']);
    assert.match(words(tree), /Orion active/);
    assert.match(words(tree), /Orion archived/);
    assert.match(words(tree), /Orion deleted/);
    assert.match(words(tree), /Recently Deleted · 6 days left/);
    assert.match(words(tree), /Archived/);
    const restores = elements(tree).filter(item => item.props.onClick && words(item.props.children) === 'Restore');
    assert.equal(restores.length, 2);
    assert.equal(restores[1].props.disabled, false, 'active duplicate Project ID permits individual chat Restore');
  } finally { ui.restore(); }
});

test('Settings Data & Storage exposes the combined Recently Deleted recovery surface', () => {
  reset();
  const ui = harness(SettingsView);
  try {
    let tree = ui.render();
    const tab = elements(tree).find(item => item.props.onClick && words(item.props.children) === 'Data & Storage');
    assert.ok(tab, 'Data & Storage exists in Settings');
    tab.props.onClick?.();
    tree = ui.render();
    assert.ok(elements(tree).some(item => item.type === RecentlyDeletedView));
    assert.doesNotMatch(words(tree), /Review current time/);
  } finally { ui.restore(); }
});

test('Projects retains Active and Archived tabs and moves deleted Project recovery to Settings', () => {
  reset();
  const ui = harness(ProjectsView);
  try {
    const tree = ui.render();
    const labels = elements(tree).filter(item => item.props.role === 'tab').map(item => words(item.props.children));
    assert.equal(labels.length, 2);
    assert.match(labels[0], /Active/);
    assert.match(labels[1], /Archived/);
  } finally { ui.restore(); }
});

test('Settings recovery lists only current workspace chats for User and all three for Admin', async t => {
  reset();
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const scope = url.searchParams.get('access') ?? 'user'; requests.push(scope);
    return Response.json({ ok: true, data: { workspace: { conversations: [chat(`deleted-${scope}`, 'deleted')] } } });
  });
  const user = harness(RecentlyDeletedView);
  try {
    user.render(); user.flush(); await settle();
    const tree = user.render();
    assert.deepEqual(requests, ['user']);
    assert.match(words(tree), /Orion deleted-user/);
    assert.doesNotMatch(words(tree), /Orion deleted-admin|Orion deleted-advanced/);
  } finally { user.restore(); }

  requests.length = 0;
  useZeroOS.setState({ access: 'admin' });
  const admin = harness(RecentlyDeletedView);
  try {
    admin.render(); admin.flush(); await settle();
    const tree = admin.render();
    assert.deepEqual(requests.sort(), ['admin', 'advanced', 'user']);
    for (const scope of ['admin', 'advanced', 'user']) assert.match(words(tree), new RegExp(`Orion deleted-${scope}`));
  } finally { admin.restore(); }
});

test('central recovery filter and title search operate on the visible Chat and Project rows', async t => {
  reset();
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, data: { workspace: {
    conversations: [chat('unique-chat', 'deleted')],
  } } }));
  const ui = harness(RecentlyDeletedView);
  try {
    ui.render(); ui.flush(); await settle();
    let tree = ui.render();
    const filter = (label: string) => elements(tree).find(item => item.props.role === 'tab' && words(item.props.children) === label);
    assert.match(words(tree), /Orion unique-chat/);
    assert.match(words(tree), /Shared name/);
    filter('Chats')?.props.onClick?.(); tree = ui.render();
    assert.match(words(tree), /Orion unique-chat/);
    assert.doesNotMatch(words(tree), /Restore Project only/);
    filter('Projects')?.props.onClick?.(); tree = ui.render();
    assert.doesNotMatch(words(tree), /Orion unique-chat/);
    assert.match(words(tree), /Restore Project only/);
    filter('All')?.props.onClick?.(); tree = ui.render();
    const search = elements(tree).find(item => item.type === Input &&
      (item.props as { 'aria-label'?: string })['aria-label'] === 'Search Recently Deleted');
    assert.ok(search);
    (search.props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: 'unique-chat' } });
    tree = ui.render();
    assert.match(words(tree), /Orion unique-chat/);
    assert.doesNotMatch(words(tree), /Restore Project only/);
  } finally { ui.restore(); }
});

test('central recovery preserves both Project Restore choices and Library routes deleted Projects there', async t => {
  reset();
  const calls: Array<[string, boolean]> = [];
  const original = useZeroOS.getState().restoreProject;
  useZeroOS.setState({ restoreProject: async (id, withChats) => { calls.push([id, withChats ?? true]); return true; } });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, data: {
    confirmationRequired: false, fault: null, workspace: { conversations: [] },
  } }));
  const ui = harness(RecentlyDeletedView);
  try {
    ui.render(); ui.flush(); await settle();
    let tree = ui.render();
    for (const [label, expected] of [['Restore Project only', false], ['Restore Project and chats', true]] as const) {
      const action = elements(tree).find(item => item.props.onClick && words(item.props.children) === label);
      assert.ok(action, `${label} exists`);
      action.props.onClick?.(); await settle(); tree = ui.render();
      assert.deepEqual(calls.at(-1), ['same-name-deleted', expected]);
    }
    useZeroOS.getState().openProjectFromLibrary('same-name-deleted');
    assert.equal(useZeroOS.getState().nav, 'settings');
    assert.equal(useZeroOS.getState().projectNavigationTarget?.id, 'same-name-deleted');
    assert.equal(useZeroOS.getState().projects.find(project => project.id === 'same-name-deleted')?.state, 'deleted');
  } finally { ui.restore(); useZeroOS.setState({ restoreProject: original }); }
});

test('unconfirmed recovery time asks User to contact Admin without attempting Restore', async t => {
  reset();
  const originalHydrate = useZeroOS.getState().hydrateConversations;
  let hydrateCalls = 0;
  useZeroOS.setState({ hydrateConversations: async () => { hydrateCalls++; return true; } });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    return Response.json({ ok: true, data: url.pathname.endsWith('/purge-clock')
      ? { confirmationRequired: true, fault: null }
      : { workspace: { conversations: [chat('deleted', 'deleted')] } } });
  });
  const ui = harness(RecentlyDeletedView);
  try {
    ui.render(); ui.flush(); await settle();
    const action = elements(ui.render()).find(item => item.props.onClick && words(item.props.children) === 'Restore chat');
    assert.ok(action);
    action.props.onClick?.(); await settle();
    assert.match(words(ui.render()), /Restore is paused because the clock on this computer hasn’t been confirmed since zeroOS last started\. Only the Admin can confirm it, in zeroOS → System → Recovery\. Ask them, then restore again\./);
    assert.equal(hydrateCalls, 0);
  } finally { ui.restore(); useZeroOS.setState({ hydrateConversations: originalHydrate }); }
});

test('Search chat Restore also reports unconfirmed timing without exposing clock confirmation', async t => {
  reset();
  const original = useZeroOS.getState().transitionConversation;
  let attempts = 0;
  useZeroOS.setState({ transitionConversation: async () => { attempts++; return true; } });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/purge-clock')) return Response.json({ ok: true, data: { confirmationRequired: true, fault: null } });
    return Response.json({ ok: true, data: { workspace: { conversations: url.searchParams.get('view') === 'deleted'
      ? [{ ...chat('deleted', 'deleted'), effectiveState: 'deleted' }] : [] } } });
  });
  const ui = harness(HistoryView);
  try {
    let tree = ui.render(); ui.flush();
    const search = elements(tree).find(item => item.type === Input);
    assert.ok(search);
    (search.props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: 'Orion' } });
    tree = ui.render(); ui.flush(); await settle(); tree = ui.render();
    const action = elements(tree).find(item => item.props.onClick && words(item.props.children) === 'Restore');
    assert.ok(action);
    action.props.onClick?.(); await settle();
    assert.match(words(ui.render()), /Restore is paused because the clock on this computer hasn’t been confirmed since zeroOS last started\. Only the Admin can confirm it, in zeroOS → System → Recovery\. Ask them, then restore again\./);
    assert.doesNotMatch(words(ui.render()), /Review current time/);
    assert.equal(attempts, 0);
  } finally { ui.restore(); useZeroOS.setState({ transitionConversation: original }); }
});

test('Admin restores a User workspace chat through the existing scoped Restore action', async t => {
  reset();
  useZeroOS.setState({ access: 'admin' });
  const originalHydrate = useZeroOS.getState().hydrateConversations;
  const originalTransition = useZeroOS.getState().transitionConversation;
  const calls: string[] = [];
  useZeroOS.setState({
    hydrateConversations: async scope => { calls.push(`hydrate:${scope}`); return true; },
    transitionConversation: async (id, state, scope) => { calls.push(`transition:${scope}:${id}:${state}`); return true; },
  });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/purge-clock')) return Response.json({ ok: true, data: { confirmationRequired: false, fault: null } });
    return Response.json({ ok: true, data: { workspace: { conversations: url.searchParams.get('access') === 'user'
      ? [chat('remote', 'deleted')] : [] } } });
  });
  const ui = harness(RecentlyDeletedView);
  try {
    ui.render(); ui.flush(); await settle();
    const action = elements(ui.render()).find(item => item.props.onClick && words(item.props.children) === 'Restore chat');
    assert.ok(action);
    action.props.onClick?.(); await settle();
    assert.deepEqual(calls, ['hydrate:user', 'transition:user:remote:active']);
  } finally { ui.restore(); useZeroOS.setState({ hydrateConversations: originalHydrate, transitionConversation: originalTransition }); }
});

test('clock review moves to Admin System Recovery and stays out of User and Advanced', () => {
  for (const access of ['user', 'advanced', 'admin'] as const) {
    useZeroOS.setState({ access, lifecycle: 'ready' });
    const ui = harness(RecoveryView);
    try {
      const visible = elements(ui.render()).some(item => item.type === PurgeClockNotice);
      assert.equal(visible, access === 'admin');
    } finally { ui.restore(); }
  }
});

test('Recovery never reports all-clear or verified progress while status is loading or refused',async t=>{
 const original=useZeroOS.getState();useZeroOS.setState({access:'admin',lifecycle:'recovery'});
 const timers:Array<()=>void>=[];
 Object.assign(window,{setTimeout:(f:()=>void)=>{timers.push(f);return timers.length;},clearTimeout:()=>{}});
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:{message:'Local Admin authority is required.'}},{status:403}));
 const ui=harness(RecoveryView);
 try{
  let tree=ui.render();
  assert.doesNotMatch(words(tree),/Recovery is not currently required|Recovery idle|Supervisor verified|No abnormal or unsealed/);
  ui.flush();await settle();tree=ui.render();
  assert.match(words(tree),/Recovery status unavailable/);
  assert.doesNotMatch(words(tree),/Recovery idle|Supervisor verified|No Recovery events have been recorded|No recovery trigger is recorded/);
 }finally{ui.restore();useZeroOS.setState(original);}
});

test('Recovery clears protected details after a later refused status read',async t=>{
 const original=useZeroOS.getState();useZeroOS.setState({access:'admin',lifecycle:'recovery'});
 const timers:Array<()=>void>=[];
 Object.assign(window,{setTimeout:(f:()=>void)=>{timers.push(f);return timers.length;},clearTimeout:()=>{}});
 let reads=0;
 t.mock.method(globalThis,'fetch',async()=>++reads===1?Response.json({lifecycle:'recovery',recoveryLogPath:null,recovery:{state:'required',progress:0,reason:'Synthetic retained failure detail',checks:[],events:[]}}):Response.json({error:{message:'Local Admin authority is required.'}},{status:403}));
 const ui=harness(RecoveryView);
 try{
  ui.render();ui.flush();await settle();assert.match(words(ui.render()),/Synthetic retained failure detail/);
  assert.equal(timers.length,1);timers.shift()!();await settle();
  assert.doesNotMatch(words(ui.render()),/Synthetic retained failure detail|Supervisor verified/);
  assert.match(words(ui.render()),/Recovery status unavailable/);
 }finally{ui.restore();useZeroOS.setState(original);}
});

test('a delayed recovery action cannot republish details after a later refused status read',async t=>{
 const original=useZeroOS.getState();useZeroOS.setState({access:'admin',localSeat:true,lifecycle:'recovery'});
 const timers:Array<()=>void>=[];
 Object.assign(window,{setTimeout:(f:()=>void)=>{timers.push(f);return timers.length;},clearTimeout:()=>{}});
 let reads=0,finish!:(response:Response)=>void;
 const pending=new Promise<Response>(resolve=>{finish=resolve;});
 const details={lifecycle:'recovery',recoveryLogPath:null,recovery:{state:'required',progress:0,reason:'Synthetic protected recovery detail',checks:[],events:[]}};
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>String(input).endsWith('/lifecycle/recover')?pending:++reads===1?Response.json(details):Response.json({error:{message:'Local Admin authority is required.'}},{status:403}));
 const ui=harness(RecoveryView);
 try{
  ui.render();ui.flush();await settle();
  const action=elements(ui.render()).find(item=>item.props.onClick&&words(item.props.children)==='Review and run recovery');
  assert.ok(action);action.props.onClick?.();await settle();
  timers.shift()!();await settle();
  assert.doesNotMatch(words(ui.render()),/Synthetic protected recovery detail/);
  finish(Response.json(details));await settle();
  assert.doesNotMatch(words(ui.render()),/Synthetic protected recovery detail|Review and run recovery/);
  assert.match(words(ui.render()),/Recovery status unavailable/);
 }finally{finish(Response.json(details));await settle();ui.restore();useZeroOS.setState(original);}
});
