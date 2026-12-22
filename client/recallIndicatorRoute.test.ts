// Fix 7 (Owner t968u): the Recall indicator reads the REAL route (server/routes/conversations.ts,
// GET /conversations/recall/status served by the real server/conversationRecall.ts on a disposable HOME).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { harness, settle, words } from './phase2dUiHarness.ts';

process.env.HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-recall-indicator-'));
const values = new Map<string, string>();
const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {} } });

const { handleLegacyStudio } = await import('../server/routes/conversations.ts');
const { getConversationRecallStatus } = await import('../src/lib/zeroos/conversationRecallApi.ts');
const { recallIndicator } = await import('../src/lib/zeroos/recallIndicator.ts');
const { RecallIndicatorPanel } = await import('../src/components/zeroos/workspace.tsx');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://127.0.0.1');
  const handled = await handleLegacyStudio({ req, res, url, sessionSecret: 'synthetic', readJson: async () => ({}), streamUpload: async () => 0,
    sendJson: (r: http.ServerResponse, status: number, body: unknown) => { r.writeHead(status, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(body)); } } as never);
  if (!handled) { res.writeHead(404); res.end(); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const port = (server.address() as { port: number }).port;
const realFetch = globalThis.fetch;
let down = false;
let refused = false;
const seen: string[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const target = String(input instanceof Request ? input.url : input);
  seen.push(target);
  if (down) throw new TypeError('fetch failed');
  if (refused) return new Response(JSON.stringify({ ok: false, error: { message: 'Content partition unavailable.' } }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  return realFetch(target.replace('http://127.0.0.1:8787', `http://127.0.0.1:${port}`), init);
}) as typeof fetch;
test.after(() => { globalThis.fetch = realFetch; server.close(); });

test('the client reads the real Recall status route', async () => {
  const status = await getConversationRecallStatus('admin');
  assert.equal(seen.at(-1), 'http://127.0.0.1:8787/conversations/recall/status?access=admin');
  assert.equal(status.indexVersion, 1);
  assert.equal(typeof status.indexedConversations, 'number');
  assert.ok(status.semantic, 'the real route reports semantic state');
  // The box has no embedding model: the real server says semantic is unavailable, so keyword only.
  assert.equal(status.semantic!.available, false);
  assert.equal(recallIndicator({ ok: true, status })!.label, 'Recall: keyword only');
});

test('available / keyword only / off map from server state', () => {
  const base = { path: '', indexVersion: 1 as const, indexedConversations: 2, indexedMessages: 5 };
  const sem = (available: boolean) => ({ available, path: '', indexVersion: 2 as const, modelId: 'm', revision: 'r', dimension: 1, maxSeqLength: 512 as const, pooling: 'mean', normalization: 'l2', relevanceFloor: 0.5, indexedConversations: 2, indexedMessages: 5 });
  assert.equal(recallIndicator({ ok: true, status: { ...base, semantic: sem(true) } })!.state, 'available');
  assert.equal(recallIndicator({ ok: true, status: { ...base, semantic: sem(false) } })!.state, 'keyword-only');
  assert.equal(recallIndicator({ ok: true, status: base })!.state, 'keyword-only');
  assert.equal(recallIndicator({ ok: false, message: 'x' })!.label, 'Recall: off');
  assert.equal(recallIndicator(null), null);
  // L246: plain, friendly details with the same meaning and no raw error text. Review L246 (i): "did not answer" only
  // when no reply came; a reply that carries an error, or an unknown failure, says the check could not be made.
  assert.equal(recallIndicator({ ok: false, message: 'fetch failed: ECONNREFUSED', noAnswer: true })!.detail,
    'zeroOS did not answer the Recall check just now. Open this page again to check again.');
  for (const failed of [{ ok: false as const, message: 'Content partition unavailable.', noAnswer: false }, { ok: false as const, message: 'x' }]) {
    assert.equal(recallIndicator(failed)!.detail, 'Recall could not be checked just now. Open this page again to check again.');
  }
  assert.equal(recallIndicator({ ok: true, status: { ...base, semantic: sem(false) } })!.detail,
    'Recall can match words in earlier chats, but searching by meaning is not available right now · 2 chats indexed');
  assert.doesNotMatch(recallIndicator({ ok: true, status: base })!.detail, /meaning model|did not answer/);
});

test('the Models panel shows the indicator from the route, and "off" when the server does not answer', async () => {
  const view = harness(() => RecallIndicatorPanel());
  try {
    view.render(); view.flush(); await new Promise(r => setTimeout(r, 300)); await settle();
    assert.match(words(view.render()), /Recall: keyword only/);
  } finally { view.restore(); }
  down = true;
  const off = harness(() => RecallIndicatorPanel());
  try {
    off.render(); off.flush(); await settle();
    assert.match(words(off.render()), /Recall: off/);
    assert.match(words(off.render()), /zeroOS did not answer the Recall check just now/);
  } finally { off.restore(); down = false; }
  // The server answered with an error: never "did not answer".
  refused = true;
  const failed = harness(() => RecallIndicatorPanel());
  try {
    failed.render(); failed.flush(); await settle();
    assert.match(words(failed.render()), /Recall could not be checked just now/);
    assert.doesNotMatch(words(failed.render()), /did not answer|did not respond/);
  } finally { failed.restore(); refused = false; }
});
