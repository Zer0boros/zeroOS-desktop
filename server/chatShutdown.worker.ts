import assert from 'node:assert/strict';
import os from 'node:os';
import { mock } from 'node:test';
import { fixture, supervisor, ordinary, integrity, fs, path, home } from './codingWorkspaceLifecycle.fixture.js';
import type { ChatReply } from '../shared/contracts/chatRequest.js';
import type { RouteContext } from './routes/types.js';

assert.ok(home.startsWith('/private/tmp/'), 'isolated HOME required');
assert.ok(!home.startsWith(os.userInfo().homedir + '/'), 'never the real account home');
const { dispatchRoutes } = await import('./routes/dispatch.js');
const { handleTransitions } = await import('./routes/lifecycle.js');
const conversations = await import('./conversations.js');
const { runChatRequest, parseChatOrigin, chatRequestSnapshots, chatRequestSessionId, observeChatShutdown } = await import('./chatRequests.js');
const mode = process.argv[2];
const confirmedReply = mode === 'confirmed' || mode === 'research';
const chatRoute = mode === 'research' ? '/ai-runtime/research' : '/ai-runtime/chat';
const f = await fixture();
assert.ok(f.root.startsWith(home + '/'));
let aborts = 0, release!: (reply: ChatReply) => void, entered!: () => void;
const arrived = new Promise<void>(r => { entered = r; });
const answer = new Promise<ChatReply>(r => { release = r; });
const researchFiles = mode === 'research' ? [{
  id: 'notes', name: 'notes.txt', kind: 'file' as const,
  dataUrl: 'data:text/plain;base64,' + Buffer.from('Synthetic notes').toString('base64'),
}] : undefined;
const messages = [{ ...(researchFiles ? { attachments: researchFiles } : {}), id: 'question', role: 'user' as const, content: 'Synthetic question', createdAt: 1 }];
const body = { requestId: 'shutdown_chat', conversationId: 'chat', userMessageId: 'question', access: 'user', capability: mode === 'historical-coding' ? 'coding' : mode === 'image' ? 'image' : mode === 'research' ? 'research' : 'chat',
  ...(researchFiles ? { attachmentSelection: (await import('./chatAttachmentValidation.js')).selectionDescriptor({
    messageId: 'question', current: true, attachments: researchFiles,
  }) } : {}),
  ...(mode === 'image' ? { prompt: 'Synthetic question' } : {}), messages: messages.map(({ id, role, content }) => ({ id, role, content })) };
const origin = parseChatOrigin(body, mode === 'image' ? '/ai-runtime/image' : chatRoute);
const remote = (await conversations.loadWorkspace('user')).workspace;
await conversations.saveWorkspace('user', [{ id: 'chat', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages }], 'chat', remote.revision);
function context(pathname: string, input: unknown, send: (value: unknown, status: number) => void): RouteContext {
  return { req: { method: 'POST' } as never, res: {} as never, url: new URL('http://synthetic.invalid' + pathname), readJson: async () => input as Record<string, unknown>, streamUpload: async () => 0,
    sendJson: (_res, status, value) => send(value, status), sessionSecret: 'synthetic' } as RouteContext;
}
let request: Promise<boolean> | undefined;
let chatLeaseReleaseState: string | undefined;
if (mode !== 'idle' && mode !== 'consequential') {
  const acquire = ordinary.ordinaryOperations.acquire.bind(ordinary.ordinaryOperations);
  mock.method(ordinary.ordinaryOperations, 'acquire', () => {
    const lease = acquire();
    if (lease) { const release = lease.release; lease.release = () => { chatLeaseReleaseState = supervisor.status().lifecycle; release(); }; }
    return lease;
  });
  request = dispatchRoutes(context(chatRoute, body, () => {}), [async () => {
    const outcome = await runChatRequest(origin, body, supervisor.canAcceptAIRequests, async signal => {
      supervisor.beginAIRequest('Synthetic Chat'); entered();
      signal.addEventListener('abort', () => {
        aborts++;
        if (mode !== 'blocked') release({ ok: false, cancelled: true });
      }, { once: true });
      try { return await answer; } finally { supervisor.endAIRequest(); }
    });
    if (outcome.status === 'interrupted' && !aborts) assert.fail(outcome.message);
    return true;
  }]);
  await Promise.race([arrived, request.then(() => assert.fail('Chat ended before the reply began'))]);
}
assert.deepEqual(observeChatShutdown(), request && !['historical-coding','image'].includes(mode) ? {requestId:origin.id,sessionId:chatRequestSessionId} : null, 'actual active owner projects only the eligible exact target');
const {hostFixture}=await import('./testSupport/identityHost.js');
const http=await hostFixture(0,false,observeChatShutdown);
const {get}=await import('node:http');
const observed=await new Promise<{status:number;body:unknown}>((resolve,reject)=>{get(http.origin+'/identity/host/chat-shutdown',{headers:{'X-Zeroos-Host-Key':http.key}},res=>{let data='';res.on('data',chunk=>data+=chunk);res.on('end',()=>resolve({status:res.statusCode!,body:JSON.parse(data)}));}).on('error',reject);});
assert.equal(observed.status,200);assert.deepEqual(observed.body,{target:observeChatShutdown()},'real HTTP K lane projects actual Chat owner');
await http.close();
const other = mode === 'consequential' ? ordinary.ordinaryOperations.acquire()! : undefined;
await other?.prepare();
let statusCode = 0, returned: unknown;
const target = mode === 'idle' || mode === 'consequential' ? null : { requestId: origin.id, sessionId: chatRequestSessionId };
const input = { chatShutdown: mode === 'wrong-session' ? { ...target, sessionId: 'stale' } : mode === 'unknown-request' ? { ...target, requestId: 'other' } : mode === 'null-active' ? null : target };
const stopContext = context('/lifecycle/stop?wait=terminal', input, (value, status) => { returned = value; statusCode = status; });
if (mode === 'completed') { release({ ok: true, text: 'Published answer' }); await request; }
if (['wrong-session', 'historical-coding', 'image', 'null-active', 'unknown-request'].includes(mode)) {
  await handleTransitions(stopContext);
  assert.equal(statusCode, 409); assert.equal(aborts, 0); assert.equal(supervisor.status().lifecycle, 'active');
  release({ ok: true, text: 'Preserved answer' }); await request;
  supervisor.stop(); await supervisor.waitForCurrentTransition();
} else {
  const first = handleTransitions(stopContext);
  const duplicate = confirmedReply ? handleTransitions(stopContext) : Promise.resolve();
  if (mode === 'blocked') {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.throws(() => runChatRequest({ ...origin, id: 'replacement' }, body, () => true, async () => ({ ok: true })), /Confirmed shutdown is settling Chat/);
    assert.equal(aborts, 1);
  }
  await Promise.all([first, duplicate]);
  assert.deepEqual((returned as {chatShutdown:unknown}).chatShutdown,input.chatShutdown,'confirmed route receipt retains exact accepted target');
  const status = supervisor.status();
  if (mode === 'blocked' || mode === 'consequential') {
    assert.equal(status.lifecycle, 'recovery'); assert.equal(status.shutdownCompletedAt, null);
    assert.match(status.message, /Ordinary operations did not drain/);
    assert.equal(JSON.parse(await fs.readFile(integrity.sessionMarkerPath(), 'utf8')).state, 'running');
    assert.ok(ordinary.ordinaryOperations.hasWork());
    assert.equal(aborts, mode === 'blocked' ? 1 : 0);
    other?.release(); release?.({ ok: false, cancelled: true }); await request;
    supervisor.stop(); await supervisor.waitForCurrentTransition();
  } else {
    assert.equal(status.lifecycle, 'off', JSON.stringify(returned));
    assert.ok(status.shutdownCompletedAt);
    assert.equal(aborts, confirmedReply ? 1 : 0);
    if (confirmedReply) assert.equal(chatLeaseReleaseState, 'ready', 'original Chat dispatch lease settles before stop closes admission');
    assert.equal(ordinary.ordinaryOperations.hasWork(), false);
  }
}
assert.equal(supervisor.status().lifecycle, 'off');
assert.equal(JSON.parse(await fs.readFile(integrity.sessionMarkerPath(), 'utf8')).state, 'clean');
const saved = (await conversations.loadWorkspace('user')).workspace.conversations[0].messages;
if (confirmedReply || mode === 'blocked') {
  assert.equal(chatRequestSnapshots(origin.id)[0].status, 'cancelled');
  assert.deepEqual(saved.map(m => m.role), ['user'], 'cancelled partial output never published');
}
if (mode === 'completed') { assert.equal(saved[1].content, 'Published answer'); assert.equal(chatRequestSnapshots(origin.id)[0].status, 'completed'); }
console.log(JSON.stringify({ mode, aborts, lifecycle: supervisor.status().lifecycle, clean: true, home, root: f.root }));
await fs.rm(home, { recursive: true, force: true });
