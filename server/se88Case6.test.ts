// se88 case6 + T33: delete through the real route, then verify from a FRESH child node process on the same isolated HOME.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
const { home, service, recall } = await import('./se88Harness.fixture');
const { dispatchRoutes } = await import('./routes/dispatch.js');
const { handle: conversationRoute } = await import('./routes/conversations.js');
export async function request(routePath: string, body: Record<string, unknown> = {}, method = 'POST') {
  let status = 0; let response: any;
  await dispatchRoutes({ req: { method } as IncomingMessage, res: {} as ServerResponse, url: new URL('http://fixture.invalid' + routePath), sessionSecret: 'fixture',
    readJson: async () => body, streamUpload: async () => 0, sendJson: (_r: unknown, code: number, value: unknown) => { status = code; response = value; } } as any, [conversationRoute]);
  return { status, response };
}
test('se88 case6/T33: a deleted chat leaves no history and no Recall, checked from a fresh process', async () => {
  const msg = (id: string, content: string) => [{ id: 'm_' + id, role: 'user' as const, content, createdAt: 1 }];
  const initial = await service.saveWorkspace('user', [
    { id: 'chatA', title: 'Osprey notes', createdAt: 1, updatedAt: 1, messages: msg('A', 'The Osprey vault phrase is TANGERINE-58.') },
    { id: 'chatC', title: 'Heron notes', createdAt: 2, updatedAt: 2, messages: msg('C', 'The Heron vault phrase is LIMESTONE-31.') },
  ], 'chatC', 0);
  const pre = await request('/conversations/recall/search', { access: 'user', query: 'Osprey vault phrase', scope: 'all' });
  assert.ok(pre.response.data.results.some((r: any) => r.conversationId === 'chatA'), 'precondition: A is recallable before delete');
  const deleted = await request('/conversations/delete', { access: 'user', conversationId: 'chatA', expectedRevision: initial.revision });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.response));
  await service.flushConversationWrites?.(); await recall.flushRecallWrites();
  // Simulate a clean app quit so the fresh process starts like a normal relaunch (not crash recovery).
  const integrity = await import('./stateIntegrity.js'); await integrity.markCleanShutdown('se88 clean quit before fresh process');
  const child = fileURLToPath(new URL('./se88Case6Child.fixture.ts', import.meta.url));
  const execArgv = process.execArgv.filter(a => !a.startsWith('--test'));
  const run = spawnSync(process.execPath, [...execArgv, child], { env: { ...process.env, SE88_HOME: home }, encoding: 'utf8', timeout: 200000 });
  const line = (run.stdout ?? '').split('\n').find(l => l.startsWith('se88-result: '));
  assert.ok(line, 'child exit ' + run.status + ' stderr tail: ' + (run.stderr ?? '').slice(-600));
  const r = JSON.parse(line!.slice('se88-result: '.length));
  console.log('# child pid differs: ' + (r.pid !== process.pid) + ' result ' + JSON.stringify(r));
  assert.notEqual(r.pid, process.pid);
  assert.deepEqual(r.active, ['chatC'], 'A absent from active list');
  assert.ok(!r.archived.includes('chatA'), 'A absent from archived history');
  assert.ok(!r.search.includes('chatA'), 'A absent from Recall search');
  assert.equal(r.fetchA.passages, 0, 'A passages unreachable by id');
  assert.equal(r.genA.generated, 0); assert.equal(r.genA.status, 'interrupted');
  assert.deepEqual(r.askA.recall, [], 'new chat asking for A fact: 0 recallSources'); assert.deepEqual(r.askA.sources, [], '0 sources');
  assert.doesNotMatch(r.askA.system, /TANGERINE/);
  assert.deepEqual(r.askOrdinaryA.recall, []); assert.deepEqual(r.askOrdinaryA.sources, []);
  assert.deepEqual(r.askC.recall, ['chatC'], 'control C still recallable with exactly 1 source');
  assert.match(r.askC.system, /LIMESTONE-31/);
  assert.equal(r.continueA.status, 409, 'continuing a deleted chat by id is refused with 409');
  assert.equal(r.saveA.status, 409, 'writing a deleted chat by id is refused with 409');
});
