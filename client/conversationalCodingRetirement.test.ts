import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mock, test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ReactElement, ReactNode } from 'react';
import type { WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import type { Attachment, Conversation } from '../src/lib/zeroos/types';
import { elements, harness, words } from './phase2dUiHarness';

const child = process.env.ZEROOS_CODING_RELOAD_CHILD === '1';
const home = child ? process.env.HOME! : await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-coding-retirement-')));
process.env.HOME = home;
const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, sessionStorage: storage, innerHeight: 900, innerWidth: 1200, addEventListener() {}, removeEventListener() {} } });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
stub('supervisor', { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest() {}, status: () => ({ lifecycle: 'ready' }) });
stub('modelProvider', { localMlxProvider: { status: () => ({ loaded: true, reasoningAvailable: true, model: 'synthetic-main', runtime: 'fake', contextWindowTokens: 100000 }), countTokens: async () => ({ promptTokens: 1 }), chat: async () => ({ ok: true, text: 'Coding is text, not an activation.', model: 'synthetic-main', runtime: 'fake' }), vision: async () => ({ ok: true, text: 'Synthetic image answer', model: 'synthetic-vision', runtime: 'fake' }) } });
stub('memory', { buildMemoryContext: async () => '' });
stub('knowledge', { resolveExplicitSources: async () => [], retrieve: async () => ({ context: '', sources: [] }) });
stub('continuity', { recordModelSeen: async () => {} });
const { useZeroOS: store } = await import('../src/lib/zeroos/store');
const { persistOptions } = await import('../src/lib/zeroos/store/persistence');
const { conversationDurability: durability } = await import('../src/lib/zeroos/conversationApi');
const { createChatRequestClient } = await import('../src/lib/zeroos/chatRequest');
const service = await import('../server/conversations');
const { handle: ai } = await import('../server/routes/aiRuntime');
const { handle: conversations } = await import('../server/routes/conversations');
const { ordinaryOperations } = await import('../server/ordinaryOperations');
const { Composer } = await import('../src/components/zeroos/Composer');
const { ChatPane } = await import('../src/components/zeroos/ChatPane');
const { MarkdownMessage } = await import('../src/components/zeroos/MarkdownMessage');
const { ADVANCED_WORKSPACE, CAPABILITY_NAV } = await import('../src/lib/zeroos/nav');
const nodes = (tree: ReactNode) => elements(tree) as ReactElement<Record<string, unknown>>[];
const historical: Conversation = { id: 'history', title: 'Synthetic history', createdAt: 1, updatedAt: 2, messages: [
  { id: 'old-user', role: 'user', content: 'Write an add function.', createdAt: 1, capability: 'coding' },
  { id: 'old-assistant', role: 'assistant', content: '```js\nconst add = (a, b) => a + b;\n```', createdAt: 2, capability: 'coding', model: 'synthetic-main', sources: [] },
] };
const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
const fetcher: typeof fetch = async (url, init) => {
  const parsed = new URL(String(url));
  if (parsed.pathname==='/session')return new Response(null,{status:204});
  if (parsed.pathname==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api'});
  if (parsed.pathname==='/identity/context')return Response.json({data:{status:'ready',context:{account:'studio',sessionId:'synthetic',writer:'ok',subcontexts:{content:true,admin:true}}}});
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
  if (parsed.pathname.startsWith('/ai-runtime/') && init?.method === 'POST') posts.push({ path: parsed.pathname, body });
  let response: Response | undefined;
  const context = { req: { method: init?.method ?? 'GET' } as IncomingMessage, res: {} as ServerResponse, url: parsed,
    readJson: async () => body, streamUpload: async () => 0, sessionSecret: 'synthetic', sendJson: (_res: ServerResponse, status: number, value: unknown) => { response = Response.json(value, { status }); } };
  assert.ok(await ai(context) || await conversations(context)); assert.ok(response); return response;
};
globalThis.fetch = fetcher;
const {revalidateStudioAccess,studioContentAllowed}=await import('../src/lib/zeroos/studioAccess');
assert.equal(studioContentAllowed(),false);
await revalidateStudioAccess();
assert.equal(studioContentAllowed(),true);
ordinaryOperations.open('running');
async function fixture() {
  await durability.settle('user'); durability.discardRecovery('user');
  await service.flushConversationWrites(); await fs.rm(path.join(home, 'ZeroOS'), { recursive: true, force: true });
  const remote = await service.saveWorkspace('user', [structuredClone(historical)], 'history', 0);
  const browserRemote = remote as WorkspacePayload;
  await durability.resolve('user', async () => browserRemote);
  store.setState({ access: 'user', conversations: browserRemote.conversations, currentId: 'history', workspaces: { ...store.getState().workspaces, user: { conversations: browserRemote.conversations, currentId: 'history' } }, nav: 'chat', capability: 'auto', reasoningChats: {}, sending: false, activeTask: null, projects: [] });
  values.clear(); posts.length = 0;
}
async function send(text: string, files: Attachment[] = []) {
  const client = createChatRequestClient({ store, durability, fetch: fetcher, storage, pollMs: 1 });
  await client.recoverChatRequest(); const request = client.startChatRequest(text, files); assert.ok(request);
  await request.done; assert.equal(client.chatRequestView.get().terminal?.status, 'completed'); return request.origin;
}

if (!child) {
  test('retired Composer mode is absent even with raw legacy selection; Image and Reasoning remain', async () => {
    await fixture(); store.setState({ capability: 'coding' });
    const view = harness(() => Composer({ onSend: () => false }));
    try {
      const tree = view.render(); assert.doesNotMatch(words(tree), /Coding|\bCode\b/);
      assert.ok(!nodes(tree).some(node => node.props['aria-label'] === 'Exit Coding'));
      assert.equal(nodes(tree).find(node => 'placeholder' in node.props)?.props.placeholder, 'Ask anything');
      assert.match(words(tree), /Add document \/ file.*Add from Library.*Create image.*Reasoning/);
      const reasoning = nodes(tree).find(node => node.props['aria-label'] === 'Reasoning')!;
      (reasoning.props.onClick as () => void)(); assert.equal(store.getState().reasoningChats.history, true);
      assert.ok(!ADVANCED_WORKSPACE.some(item => String(item.id) === 'agents' || item.label === 'Coding Agent'));
      assert.ok(!CAPABILITY_NAV.some(item => item.capability === 'coding'));
    } finally { view.restore(); }
  });
  for (const enabled of [false, true]) test(`legacy setCapability normalizes without losing Reasoning=${enabled} or selection version`, async () => {
    await fixture(); store.setState({ nav: 'projects', reasoningChats: enabled ? { history: true } : {} });
    const before = store.getState().capabilitySelectionVersion;
    store.getState().setCapability('coding');
    assert.equal(store.getState().capability, enabled ? 'reasoning' : 'auto');
    assert.equal(store.getState().capabilitySelectionVersion, before + 1);
    assert.equal(Boolean(store.getState().reasoningChats.history), enabled); assert.equal(store.getState().nav, 'chat');
    store.getState().setNav('projects'); store.getState().setNav('chat');
    assert.equal(store.getState().capability, enabled ? 'reasoning' : 'auto');
  });
  for (const lifecycle of ['ready', 'starting', 'stopping'] as const) test(`legacy browser merge ${lifecycle} cannot restore Coding`, async () => {
    await fixture(); const current = { ...store.getState(), lifecycle, capability: 'auto' as const };
    const merged = persistOptions.merge!({ capability: 'coding', reasoningChats: { history: true } }, current);
    assert.equal(merged.capability, 'auto'); assert.equal(merged.lifecycle, lifecycle);
    assert.deepEqual(merged.conversations, current.conversations);
    assert.equal('capability' in persistOptions.partialize!(current), false);
  });
  // RB3 A5 (Ruling 11): video is not a capability; a legacy browser value cannot restore it either.
  for (const lifecycle of ['ready', 'starting', 'stopping'] as const) test(`RB3 A5: legacy browser merge ${lifecycle} cannot restore Video`, async () => {
    await fixture(); const current = { ...store.getState(), lifecycle, capability: 'auto' as const };
    assert.equal(persistOptions.merge!({ capability: 'video' }, current).capability, 'auto');
  });
  for (const enabled of [false, true]) test(`raw Coding send normalizes NEW message/origin and keeps old records; Reasoning=${enabled}`, async () => {
    await fixture(); const oldBytes = JSON.stringify((await service.loadWorkspace('user')).workspace.conversations[0].messages);
    store.setState({ capability: 'coding', reasoningChats: enabled ? { history: true } : {} });
    const origin = await send('Write a JavaScript function.');
    assert.equal(origin.capability, enabled ? 'reasoning' : 'auto'); assert.equal(origin.mode, enabled ? 'reasoning' : 'chat');
    assert.equal(posts[0].path, enabled ? '/ai-runtime/reason' : '/ai-runtime/chat');
    assert.equal(posts[0].body.capability, origin.capability);
    const final = (await service.loadWorkspace('user')).workspace.conversations[0].messages;
    assert.equal(JSON.stringify(final.slice(0, 2)), oldBytes);
    assert.deepEqual(final.slice(2).map(message => message.capability), [origin.capability, origin.capability]);
    assert.notEqual(store.getState().capability, 'coding');
  });
  test('raw stale Coding with an image uses Vision and model text cannot select Coding', async () => {
    await fixture(); store.setState({ capability: 'coding' });
    const origin = await send('Describe this picture.', [{ id: 'pixel', name: 'pixel.png', kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }]);
    assert.equal(origin.mode, 'vision'); assert.equal(origin.capability, 'vision');
    assert.equal(posts[0].path, '/ai-runtime/vision'); assert.equal(posts[0].body.capability, 'vision');
    store.getState().setCapability('auto'); await send('Write a JavaScript function.');
    assert.equal(store.getState().capability, 'auto');
    assert.equal(store.getState().conversations[0].messages.at(-1)?.content, 'Coding is text, not an activation.');
  });
  test('historical transcript keeps code content and controls while hiding only Coding label', async () => {
    await fixture(); const view = harness(() => ChatPane());
    try {
      const tree = view.render(); assert.ok(!nodes(tree).some(node => node.props.children === 'coding'));
      assert.equal(nodes(tree).find(node => node.type === MarkdownMessage)?.props.content, historical.messages[1].content);
      assert.equal(JSON.stringify(store.getState().conversations[0].messages), JSON.stringify(historical.messages));
    } finally { view.restore(); }
  });
  test('historical load/select/switch/new chat never derives active Coding from tags or answer text', async () => {
    await fixture(); store.setState({ conversations: [], currentId: '', capability: 'auto' });
    assert.equal(await store.getState().hydrateConversations('user'), true); store.getState().selectConversation('history');
    assert.equal(store.getState().capability, 'auto');
    store.getState().setNav('projects'); store.getState().setNav('chat'); assert.equal(store.getState().capability, 'auto');
    store.getState().setCapability('reasoning'); await send('Explain this function.');
    store.getState().newConversation(); assert.equal(store.getState().capability, 'auto');
    store.getState().selectConversation('history'); assert.equal(store.getState().capability, 'reasoning');
    assert.equal(JSON.stringify(store.getState().conversations.find(row => row.id === 'history')!.messages.slice(0, 2)), JSON.stringify(historical.messages));
  });
  test('fresh process reload retains canonical Coding bytes and sends ordinary follow-up without reactivation', async () => {
    await fixture();
    const result = await promisify(execFile)(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', '--test', '--test-timeout=30000', new URL(import.meta.url).pathname],
      { cwd: process.cwd(), env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NODE_TEST_CONTEXT')), HOME: home, ZEROOS_CODING_RELOAD_CHILD: '1' }, timeout: 40000 });
    assert.match(result.stdout, /fresh-process child historical follow-up/); assert.match(result.stdout, /(?:#|ℹ) fail 0/);
    const final = (await service.loadWorkspace('user')).workspace.conversations[0].messages;
    assert.equal(JSON.stringify(final.slice(0, 2)), JSON.stringify(historical.messages));
    assert.deepEqual(final.map(message => message.capability), ['coding', 'coding', 'auto', 'auto']);
  });
} else {
  test('fresh-process child historical follow-up', async () => {
    assert.equal(await store.getState().hydrateConversations('user'), true); store.getState().selectConversation('history');
    assert.equal(store.getState().capability, 'auto');
    assert.equal(JSON.stringify(store.getState().conversations[0].messages), JSON.stringify(historical.messages));
    await send('Explain this function.');
    assert.deepEqual(store.getState().conversations[0].messages.map(message => message.capability), ['coding', 'coding', 'auto', 'auto']);
  });
}
test.after(async () => { await durability.settle('user'); await service.flushConversationWrites(); if (!child) await fs.rm(home, { recursive: true, force: true }); });

if(!child)test('P2 shipped main store, serializer and recovery preserve v5; ZER0 composer is disabled with safe navigation',async()=>{
 await fixture();store.getState().newConversation();const id=store.getState().currentId;
 store.getState().pushUser('Hello',[]);await durability.settle('user');
 assert.equal(store.getState().conversations.find(c=>c.id===id)?.experience,'zeroos');
 store.getState().renameConversation(id,'Renamed');store.getState().pinConversation(id);await durability.settle('user');
 const saved=(await service.loadWorkspace('user')).workspace;const row=saved.conversations.find(c=>c.id===id)!;assert.equal(row.title,'Renamed');assert.equal(row.experience,'zeroos');assert.equal(row.pinned,true);
 const {conversationId}=await service.createConversation({version:1,operationId:'zer0-main-open',access:'user',expectedRevision:saved.revision,experience:'zer0',projectId:null});
 await store.getState().hydrateConversations('user');store.getState().selectConversation(conversationId);
 // Owner amendment 2026-10-16: zeroOS never selects or displays a ZER0 row (superseded: ZER0 badge view in main Chat).
 assert.notEqual(store.getState().currentId,conversationId);
 const {sparseRecovery,materializeRecovery}=await import('../src/lib/zeroos/recoveryDelta');
 const baseline=(await service.loadWorkspace('user')).workspace as WorkspacePayload,changed=structuredClone(baseline.conversations);changed.find(c=>c.id===conversationId)!.title='Keep badge';
 const delta=sparseRecovery('user',baseline.conversations,changed,baseline.revision,1,conversationId);
 assert.deepEqual(materializeRecovery(delta,'user',baseline.revision,baseline.conversations),changed);
 const forged=structuredClone(changed);delete forged.find(c=>c.id===conversationId)!.experience;
 assert.equal(materializeRecovery(sparseRecovery('user',baseline.conversations,forged,baseline.revision,2,conversationId),'user',baseline.revision,baseline.conversations),null);
});
if(!child)test('P2 bootstrap acknowledgement adopts experience and canonical empty rows survive lifecycle responses',async()=>{
 await fixture();await service.flushConversationWrites();await fs.rm(path.join(home,'ZeroOS'),{recursive:true,force:true});
 await durability.resolve('user',async()=>({schemaVersion:1,access:'user',revision:0,currentId:'',conversations:[],savedAt:0}));
 store.setState({conversations:[structuredClone(historical)],currentId:'history',workspaces:{...store.getState().workspaces,user:{conversations:[structuredClone(historical)],currentId:'history'}}});
 assert.equal(await store.getState().hydrateConversations('user'),true);assert.equal(store.getState().conversations[0].experience,'zeroos');
 store.getState().renameConversation('history','After migration');await durability.settle('user');assert.equal(durability.get('user').status,'saved');
 const before=(await service.loadWorkspace('user')).workspace;const empty=await service.createConversation({version:1,operationId:'empty-after-lost-send',access:'user',expectedRevision:before.revision,experience:'zer0',projectId:null});await store.getState().hydrateConversations('user');
 const isolated=async()=>{
  const coding=(await service.loadSectionWorkspace('user','zer0')).workspace;
  const chat=(await service.loadSectionWorkspace('user','zeroos')).workspace;
  assert.equal(coding.conversations.filter(c=>c.id===empty.conversationId && c.messages.length===0).length,1);
  assert.ok(!chat.conversations.some(c=>c.id===empty.conversationId));
  assert.ok(!store.getState().conversations.some(c=>c.id===empty.conversationId));
 };
 await isolated();
 assert.ok(await store.getState().transitionConversation('history','archived'));await isolated();
 assert.ok(await store.getState().transitionConversation('history','active'));await store.getState().continueConversation('history');await isolated();
 store.getState().renameConversation('history','After lifecycle');await durability.settle('user');assert.equal(durability.get('user').status,'saved');
 await isolated();
});
