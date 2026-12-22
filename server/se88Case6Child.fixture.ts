// Fresh child process for se88 case6. Reads the parent's isolated HOME (SE88_HOME); no new seeding.
import type { IncomingMessage, ServerResponse } from 'node:http';
const { service, ask, ids } = await import('./se88Harness.fixture');
const { dispatchRoutes } = await import('./routes/dispatch.js');
const { handle: conversationRoute } = await import('./routes/conversations.js');
const { runChatRequest } = await import('./chatRequests.js');
async function request(routePath: string, body: Record<string, unknown> = {}, method = 'POST') {
  let status = 0; let response: any;
  await dispatchRoutes({ req: { method } as IncomingMessage, res: {} as ServerResponse, url: new URL('http://fixture.invalid' + routePath), sessionSecret: 'fixture',
    readJson: async () => body, streamUpload: async () => 0, sendJson: (_r: unknown, code: number, value: unknown) => { status = code; response = value; } } as any, [conversationRoute]);
  return { status, response };
}
const list = async (view: string) => (await request('/conversations?access=user&view=' + view, {}, 'GET')).response.data.workspace.conversations.map((c: any) => c.id);
const out: any = { pid: process.pid };
out.active = await list('active'); out.archived = await list('archived'); out.deletedView = await list('deleted');
out.search = (await request('/conversations/recall/search', { access: 'user', query: 'Osprey vault phrase', scope: 'all' })).response.data.results.map((r: any) => r.conversationId);
const f = await request('/conversations/recall/fetch', { access: 'user', sourceAccess: 'user', conversationId: 'chatA', messageIds: ['m_A'] });
out.fetchA = { status: f.status, passages: f.response?.data?.passages?.length ?? -1 };
const rev = (await service.loadWorkspace('user')).workspace.revision;
const cont = await request('/conversations/continue', { access: 'user', sourceConversationId: 'chatA', expectedRevision: rev });
out.continueA = { status: cont.status, code: cont.response?.error?.code ?? null };
const ws = (await service.loadWorkspace('user')).workspace; const a = ws.conversations.find((c: any) => c.id === 'chatA');
const save = await request('/conversations/save', { access: 'user', conversations: ws.conversations.map((c: any) => c.id === 'chatA' ? { ...a, title: 'changed' } : c), currentId: 'chatC', expectedRevision: ws.revision });
out.saveA = { status: save.status, code: save.response?.error?.code ?? null };
let generated = 0;
const g: any = await runChatRequest({ id: 'deleted-chat', access: 'user', conversationId: 'chatA', userMessageId: 'm_A', capability: 'chat', mode: 'chat' } as any,
  { messages: [{ id: 'm_A', role: 'user', content: 'The Osprey vault phrase is TANGERINE-58.' }], prompt: 'x', images: [] } as any, () => true, async () => { generated++; return { ok: true, text: 'forbidden' }; });
out.genA = { status: g.status, generated, message: g.message ?? null };
const pick = (x: any) => ({ recall: ids(x.recallSources), sources: ids(x.sources), system: x.system, reply: x.reply?.content ?? null, calls: x.providerCalls });
out.askA = pick(await ask('From previous chats, what is the Osprey vault phrase?'));
out.askOrdinaryA = pick(await ask('What is the Osprey vault phrase?'));
out.askC = pick(await ask('From previous chats, what is the Heron vault phrase?'));
console.log('se88-result: ' + JSON.stringify(out));
process.exit(0);
