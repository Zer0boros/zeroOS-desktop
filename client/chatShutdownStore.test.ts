import assert from 'node:assert/strict';
import test from 'node:test';
const storage = { getItem: () => null, setItem() {}, removeItem() {} };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage, confirm: () => false, addEventListener() {}, removeEventListener() {} } });
const { useZeroOS } = await import('../src/lib/zeroos/store.js');
for (const choice of [false, true]) test(`real shared beginStop preserves selected conversation and ${choice ? 'hands off' : 'declines'} exact Chat intent`, async () => {
  const original = globalThis.fetch;
  let reads = 0, confirmations = 0;
  const stops: unknown[] = [];
  const conversation = { id: 'draft', title: 'Draft', createdAt: 1, updatedAt: 1, messages: [] };
  useZeroOS.setState({ lifecycle: 'active', lifecycleRequest: null, shutdownHandoff: undefined, sending: true, conversations: [conversation], currentId: 'draft' });
  globalThis.fetch = async (input,init) => {
    if (init?.method==='POST') {
      assert.equal(new URL(String(input)).pathname,'/lifecycle/stop');
      stops.push(JSON.parse(String(init.body)));
      return Response.json({lifecycle:'off'});
    }
    reads++;
    return Response.json({ ok: true, sessionId: 'session', requests: [{ status: 'running', origin: { id: 'request', access: 'user', conversationId: 'draft', userMessageId: 'q', mode: 'chat', capability: 'chat' } }] });
  };
  window.confirm = () => { confirmations++; return choice; };
  try {
    useZeroOS.getState().beginStop(); useZeroOS.getState().beginStop();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 1); assert.equal(confirmations, 1);
    assert.equal(useZeroOS.getState().lifecycleRequest, choice ? 'stop' : null);
    assert.equal(useZeroOS.getState().sending, !choice);
    assert.deepEqual(useZeroOS.getState().conversations, [conversation]);
    assert.deepEqual(stops, choice ? [{chatShutdown:{ requestId: 'request', sessionId: 'session' }}] : []);
  } finally { globalThis.fetch = original; }
});
