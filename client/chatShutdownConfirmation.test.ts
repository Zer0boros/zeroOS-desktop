import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatShutdownConfirmation } from '../src/lib/zeroos/shutdownConfirmation.js';
const origin = { access: 'user', conversationId: 'conversation', userMessageId: 'message', id: 'chat', mode: 'chat', capability: 'auto' };
for (const choice of [false, true]) test(`active Chat shutdown confirmation ${choice}`, async () => {
  const events: unknown[] = [];
  const action = createChatShutdownConfirmation({
    fetch: async () => Response.json({ ok: true, sessionId: 'session', requests: [{ origin, status: 'running' }] }),
    eligible: () => true,
    confirm: message => { events.push(message); return choice; },
    beginStop: target => events.push(target), failure: error => { throw error; },
  });
  await action();
  assert.match(String(events[0]), /Stop the response and shut down/);
  assert.equal(events.length, choice ? 2 : 1);
  if (choice) assert.deepEqual(events[1], { requestId: 'chat', sessionId: 'session' });
});
test('no ordinary Chat does not confirm or cancel consequential work', async () => {
  for (const requests of [[], [{ origin: { ...origin, capability: 'coding' }, status: 'running' }], [{ origin: { ...origin, mode: 'image', capability: 'image' }, status: 'running' }]]) {
    const starts: unknown[] = [];
    const action = createChatShutdownConfirmation({ fetch: async () => Response.json({ ok: true, sessionId: 'session', requests }), eligible: () => true,
      confirm: () => { throw new Error('unexpected confirmation'); }, beginStop: value => starts.push(value), failure: error => { throw error; } });
    await action(); assert.deepEqual(starts, [null]);
  }
});
test('rapid actions share observation and cannot duplicate handoff; stale eligibility does nothing', async () => {
  let reply!: (response: Response) => void, reads = 0, starts = 0, eligible = true;
  const action = createChatShutdownConfirmation({ fetch: async () => { reads++; return new Promise(resolve => { reply = resolve; }); }, eligible: () => eligible,
    confirm: () => true, beginStop: () => { starts++; }, failure: error => { throw error; } });
  const a = action(), b = action(); assert.equal(a, b); assert.equal(reads, 1);
  eligible = false; reply(Response.json({ ok: true, sessionId: 'session', requests: [] })); await a;
  assert.equal(starts, 0);
});
test('failed observation offers explicit cancellation without a shutdown request', async () => {
  let confirmations = 0, starts = 0;
  const action = createChatShutdownConfirmation({ fetch: async () => { throw new Error('unavailable'); }, eligible: () => true,
    confirm: () => { confirmations++; return false; }, beginStop: () => { starts++; }, failure: error => { throw error; } });
  await action(); assert.equal(confirmations, 1); assert.equal(starts, 0);
});
